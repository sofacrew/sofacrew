// Completes ffmpeg's HLS master playlist when it left the video out.
//
// With a quality-based encode (no target bitrate), ffmpeg 5.1 (the version Debian 12 ships,
// so the Docker image) cannot tell the bandwidth of the video variant when it writes
// master.m3u8: it logs "Bandwidth info not available, set audio and video bitrates" and
// silently leaves the video's #EXT-X-STREAM-INF line out. The player then finds audio
// renditions but no video and refuses the stream (hls.js: manifestParsingError).
// Newer ffmpeg measures the bandwidth after the fact and writes the line itself: then
// nothing here touches the file.
//
// Everything below is pure except completeMasterPlaylist, which only reads and writes
// files inside the HLS folder of one media. It never runs ffmpeg.
import fs from 'node:fs/promises';
import path from 'node:path';

// ffmpeg names the video variant's folder after its index in -var_stream_map: the video
// comes first, so it is always "v0".
export const VIDEO_VARIANT_URI = 'v0/stream.m3u8';

// Used when nothing could be measured (should not happen: it means the playlists are empty).
const FALLBACK_BANDWIDTH = 8_000_000;

export function hasVideoVariant(masterText) {
  return /^#EXT-X-STREAM-INF:/m.test(masterText);
}

// A playlist URI written by ffmpeg is a relative path inside the HLS folder. It is not user
// input, but it is still checked before being joined to a path.
function isSafeRelativeUri(uri) {
  return typeof uri === 'string' && uri.length > 0 && uri.length < 300
    && !path.isAbsolute(uri) && !/^[a-z][a-z0-9+.-]*:/i.test(uri) && !uri.split(/[\\/]/).includes('..');
}

const hex2 = (n) => n.toString(16).padStart(2, '0');

// "avc1.PPCCLL" read from the avcC box of an fMP4 init segment: profile, compatibility
// flags and level, the same three bytes ffmpeg writes in its own CODECS attribute.
export function avcCodecString(initBytes) {
  const at = initBytes.indexOf('avcC');
  if (at < 0 || at + 8 > initBytes.length || initBytes[at + 4] !== 1) return null;
  return `avc1.${hex2(initBytes[at + 5])}${hex2(initBytes[at + 6])}${hex2(initBytes[at + 7])}`;
}

// Reads one MPEG-4 descriptor header: { tag, length, start } (variable-length size).
function readDescriptor(bytes, pos) {
  if (pos >= bytes.length) return null;
  const tag = bytes[pos];
  let length = 0;
  let cursor = pos + 1;
  for (let i = 0; i < 4; i += 1) {
    if (cursor >= bytes.length) return null;
    const b = bytes[cursor];
    cursor += 1;
    length = (length << 7) | (b & 0x7f);
    if (!(b & 0x80)) return { tag, length, start: cursor };
  }
  return null;
}

// "mp4a.40.<audio object type>" for AAC, from the esds box: ES_Descriptor (0x03) holds the
// DecoderConfigDescriptor (0x04: object type indication, 13 fixed bytes) which holds the
// DecoderSpecificInfo (0x05) whose first 5 bits are the audio object type.
function aacCodecString(initBytes, from) {
  const at = initBytes.indexOf('esds', from);
  if (at < 0) return null;
  let pos = at + 8; // after the "esds" type and the version/flags
  const es = readDescriptor(initBytes, pos);
  if (!es || es.tag !== 0x03) return null;
  pos = es.start + 2; // ES_ID
  const flags = initBytes[pos];
  pos += 1;
  if (flags & 0x80) pos += 2; // streamDependenceFlag
  if (flags & 0x40) pos += 1 + (initBytes[pos] ?? 0); // URL_Flag
  if (flags & 0x20) pos += 2; // OCRstreamFlag
  const config = readDescriptor(initBytes, pos);
  if (!config || config.tag !== 0x04) return null;
  const objectType = initBytes[config.start];
  pos = config.start + 13;
  if (objectType !== 0x40) return `mp4a.${hex2(objectType)}`;
  const info = readDescriptor(initBytes, pos);
  if (!info || info.tag !== 0x05 || info.length < 1) return null;
  let audioObjectType = initBytes[info.start] >> 3;
  if (audioObjectType === 31) {
    audioObjectType = 32 + (((initBytes[info.start] & 0x07) << 3) | (initBytes[info.start + 1] >> 5));
  }
  return `mp4a.40.${audioObjectType}`;
}

// The codec string of the audio sample entry of an fMP4 init segment, or null when the
// codec is not one we know how to name.
export function audioCodecString(initBytes) {
  const stsd = initBytes.indexOf('stsd');
  if (stsd < 0 || stsd + 16 > initBytes.length) return null;
  const format = initBytes.toString('latin1', stsd + 16, stsd + 20);
  switch (format) {
    case 'mp4a': return aacCodecString(initBytes, stsd) ?? 'mp4a.40.2';
    case 'ac-3': return 'ac-3';
    case 'ec-3': return 'ec-3';
    case 'Opus': return 'opus';
    case 'fLaC': return 'flac';
    default: return null;
  }
}

// Peak and average bitrate (bits per second) of a media playlist, from the real size of
// its segments. sizeOf(uri) returns a byte count or null.
export function measurePlaylist(playlistText, sizeOf) {
  let pendingDuration = null;
  let peak = 0;
  let totalBytes = 0;
  let totalSeconds = 0;
  for (const raw of playlistText.split(/\r?\n/)) {
    const line = raw.trim();
    const extinf = /^#EXTINF:(\d+(?:\.\d+)?)/.exec(line);
    if (extinf) {
      pendingDuration = Number(extinf[1]);
    } else if (line && !line.startsWith('#') && pendingDuration > 0) {
      const bytes = sizeOf(line);
      if (bytes > 0) {
        peak = Math.max(peak, (bytes * 8) / pendingDuration);
        totalBytes += bytes;
        totalSeconds += pendingDuration;
      }
      pendingDuration = null;
    }
  }
  if (totalSeconds === 0) return null;
  return { peak: Math.round(peak), average: Math.round((totalBytes * 8) / totalSeconds) };
}

// The #EXT-X-STREAM-INF line (and the URI line under it) for the video variant.
export function buildVariantLines({ bandwidth, averageBandwidth, width, height, codecs, audioGroup, uri = VIDEO_VARIANT_URI }) {
  const attributes = [`BANDWIDTH=${Math.max(1, Math.round(bandwidth))}`];
  if (averageBandwidth > 0) attributes.push(`AVERAGE-BANDWIDTH=${Math.round(averageBandwidth)}`);
  if (width > 0 && height > 0) attributes.push(`RESOLUTION=${Math.round(width)}x${Math.round(height)}`);
  if (codecs.length > 0) attributes.push(`CODECS="${codecs.join(',')}"`);
  if (audioGroup) attributes.push(`AUDIO="${audioGroup}"`);
  return `#EXT-X-STREAM-INF:${attributes.join(',')}\n${uri}\n`;
}

// Writes the file next to itself first, then renames it: a reader never sees half a file.
async function writeAtomic(file, text) {
  const tmp = `${file}.${process.pid}.tmp`;
  await fs.writeFile(tmp, text);
  await fs.rename(tmp, file);
}

// Looks at <hlsDir>/master.m3u8 and adds the video variant if ffmpeg left it out.
// Returns true if the file was changed. size = { width, height } of the video.
export async function completeMasterPlaylist(hlsDir, size = {}) {
  const masterPath = path.join(hlsDir, 'master.m3u8');
  const master = await fs.readFile(masterPath, 'utf8');
  if (hasVideoVariant(master)) return false;

  const read = (uri) => (isSafeRelativeUri(uri) ? fs.readFile(path.join(hlsDir, uri)) : Promise.reject(new Error('unsafe uri')));
  // Measures one rendition: its playlist, then the size of each of its segments.
  const measure = async (playlistUri) => {
    const folder = path.posix.dirname(playlistUri);
    const text = (await read(playlistUri)).toString('utf8');
    const sizes = new Map();
    const names = text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
    for (const name of names) {
      const uri = path.posix.join(folder, name);
      if (!isSafeRelativeUri(uri)) continue;
      try {
        sizes.set(name, (await fs.stat(path.join(hlsDir, uri))).size);
      } catch { /* a missing segment is simply not counted */ }
    }
    const initName = /^#EXT-X-MAP:.*URI="([^"]+)"/m.exec(text)?.[1];
    let initBytes = null;
    if (initName) {
      try { initBytes = await read(path.posix.join(folder, initName)); } catch { /* codec stays unknown */ }
    }
    return { measured: measurePlaylist(text, (name) => sizes.get(name) ?? null), initBytes };
  };

  const video = await measure(VIDEO_VARIANT_URI);

  // The audio renditions ffmpeg did write: group id, bandwidth ceiling and codecs.
  const audioUris = [...master.matchAll(/^#EXT-X-MEDIA:.*\bURI="([^"]+)"/gm)].map((m) => m[1]);
  const audioGroup = /^#EXT-X-MEDIA:.*\bGROUP-ID="([^"]+)"/m.exec(master)?.[1] ?? null;
  let audioPeak = 0;
  let audioAverage = 0;
  const audioCodecs = new Set();
  let allCodecsKnown = true;
  for (const uri of audioUris) {
    if (!isSafeRelativeUri(uri)) continue;
    try {
      const { measured, initBytes } = await measure(uri);
      if (measured) {
        audioPeak = Math.max(audioPeak, measured.peak);
        audioAverage = Math.max(audioAverage, measured.average);
      }
      const codec = initBytes ? audioCodecString(initBytes) : null;
      if (codec) audioCodecs.add(codec);
      else allCodecsKnown = false;
    } catch {
      allCodecsKnown = false;
    }
  }

  // CODECS is optional: when any part is unknown it is left out entirely (a partial list
  // would be worse than none, the player then reads the codecs from the segments).
  const videoCodec = video.initBytes ? avcCodecString(video.initBytes) : null;
  const codecs = videoCodec && allCodecsKnown ? [videoCodec, ...audioCodecs] : [];

  const lines = buildVariantLines({
    bandwidth: video.measured ? video.measured.peak + audioPeak : FALLBACK_BANDWIDTH,
    averageBandwidth: video.measured ? video.measured.average + audioAverage : 0,
    width: size.width,
    height: size.height,
    codecs,
    audioGroup: audioUris.length > 0 ? audioGroup : null,
  });
  await writeAtomic(masterPath, `${master.endsWith('\n') ? master : `${master}\n`}${lines}`);
  return true;
}
