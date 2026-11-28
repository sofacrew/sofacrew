// Builds a minimal fake JPEG for the tests: a valid header (SOI, optional segments, SOF
// with the wanted dimensions, SOS), arbitrary bytes then the end marker. It cannot be
// displayed, but it is all the server reads.

export function makeJpeg(width, height, { before = [], sofMarker = 0xc0, payload = 0 } = {}) {
  const parts = [Buffer.from([0xff, 0xd8])];
  for (const marker of before) {
    const body = Buffer.alloc(14, 0x11);
    parts.push(Buffer.from([0xff, marker, 0x00, body.length + 2]), body);
  }
  const sof = Buffer.alloc(19);
  sof[0] = 0xff;
  sof[1] = sofMarker;
  sof.writeUInt16BE(17, 2);
  sof[4] = 8;
  sof.writeUInt16BE(height, 5);
  sof.writeUInt16BE(width, 7);
  sof[9] = 3;
  parts.push(sof);
  parts.push(Buffer.from([0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00]));
  if (payload > 0) parts.push(Buffer.alloc(Math.max(0, payload - 40), 0x42));
  parts.push(Buffer.from([0xff, 0xd9]));
  return Buffer.concat(parts);
}
