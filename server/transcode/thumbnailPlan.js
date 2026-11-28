// Pure computation of the timeline hover-thumbnail plan (no ffmpeg call here: testable
// without a video file). The thumbnails are arranged in sheets (grids of COLUMNS x ROWS
// images in a single JPEG), one image every `interval` seconds. The client finds the
// right thumbnail from the hovered time with these same parameters, written in the
// manifest.

export const THUMB_TILE_WIDTH = 240;
export const THUMB_COLUMNS = 10;
export const THUMB_ROWS = 10;
export const THUMB_MIN_INTERVAL_SECONDS = 5;
// Ceiling on the number of thumbnails: on a long film the interval widens rather than
// producing dozens of sheets to download.
export const THUMB_MAX_TILES = 600;

// "N:M" (ffprobe's sample_aspect_ratio) -> numeric ratio. "N/A", "0:1" or any unreadable
// value: square pixels (1).
export function parseAspectRatio(value) {
  const match = /^(\d+):(\d+)$/.exec(String(value ?? '').trim());
  if (!match) return 1;
  const num = Number(match[1]);
  const den = Number(match[2]);
  return num > 0 && den > 0 ? num / den : 1;
}

// Returns null if the duration or the dimensions are unusable: no plan, so no preview
// (the video stays playable without).
export function planThumbnails({ durationSeconds, width, height, sampleAspectRatio }) {
  if (!(durationSeconds > 0) || !(width > 0) || !(height > 0)) return null;

  // Display ratio, not pixel ratio: an anamorphic source must have its thumbnails in the
  // same proportions as in the player.
  const displayRatio = (width * parseAspectRatio(sampleAspectRatio)) / height;
  const tileWidth = THUMB_TILE_WIDTH;
  const tileHeight = Math.max(2, 2 * Math.round(tileWidth / displayRatio / 2)); // even (encoders)

  const interval = Math.max(THUMB_MIN_INTERVAL_SECONDS, Math.ceil(durationSeconds / THUMB_MAX_TILES));

  return {
    interval,
    tileWidth,
    tileHeight,
    columns: THUMB_COLUMNS,
    rows: THUMB_ROWS,
    // LOWER bound of the number of thumbnails, not the exact number: at the end of the
    // video, ffmpeg rounds in its own way (180.22 s at a 5 s interval gives 36 thumbnails,
    // not 37). It is only used as a fallback if the real count is not available (see
    // buildThumbnailManifest) - being wrong on the low side only costs the very last
    // thumbnail, on the high side a black cell would be displayed.
    minCount: Math.max(1, Math.floor(durationSeconds / interval)),
  };
}

// Name of a sheet, relative to the media's cache folder. Two callers (ffmpeg for
// writing, the manifest for reading): a single place that decides the name.
export const SHEET_FILE_PATTERN = 'sheet_%d.jpg';
export const sheetFileName = (index) => `sheet_${index}.jpg`;

// Block written in the manifest, read by the client. `producedFrames` is the number of
// thumbnails ffmpeg really produced; 0 or invalid -> fall back on the plan's lower
// bound.
export function buildThumbnailManifest(plan, producedFrames) {
  const count = Number.isInteger(producedFrames) && producedFrames > 0 ? producedFrames : plan.minCount;
  const sheetCount = Math.ceil(count / (plan.columns * plan.rows));
  return {
    interval: plan.interval,
    tileWidth: plan.tileWidth,
    tileHeight: plan.tileHeight,
    columns: plan.columns,
    rows: plan.rows,
    count,
    sheets: Array.from({ length: sheetCount }, (_, i) => `thumbs/${sheetFileName(i)}`),
  };
}
