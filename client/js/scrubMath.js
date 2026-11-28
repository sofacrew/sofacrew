// Pure computations for the progress bar (no DOM access): tested in Vitest, used by
// player.js for the time tooltip and the preview.

export const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

// Position of the pointer on the bar, as a fraction from 0 to 1.
export function ratioFromPointer(clientX, rect) {
  if (!rect || !(rect.width > 0)) return 0;
  return clamp((clientX - rect.left) / rect.width, 0, 1);
}

export function timeAtRatio(ratio, durationSeconds) {
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) return 0;
  return clamp(ratio, 0, 1) * durationSeconds;
}

// Left x (in px, relative to the bar) of a bubble centred on the pointer, clamped so
// it never overflows the bar at either end.
export function bubbleLeft(centerPx, bubbleWidth, trackWidth) {
  const max = Math.max(0, trackWidth - bubbleWidth);
  return clamp(centerPx - bubbleWidth / 2, 0, max);
}

// Thumbnail to show for a given time. `thumbs` takes the manifest's `thumbnails` block
// (see server/transcode/thumbnailPlan.js). The time is clamped: hovering the very end
// of the bar gives the last thumbnail, never an empty cell of the sheet.
export function thumbnailTile(timeSeconds, thumbs) {
  const { interval, columns, rows, count } = thumbs;
  const perSheet = columns * rows;
  const index = clamp(Math.floor(timeSeconds / interval), 0, count - 1);
  const inSheet = index % perSheet;
  return {
    sheet: Math.floor(index / perSheet),
    column: inSheet % columns,
    row: Math.floor(inSheet / columns),
  };
}

// Display scale of the thumbnail: native size while the bar is wide, reduced (down to
// half) on a small screen so the bubble fits.
export function thumbnailScale(trackWidth, tileWidth) {
  if (!(trackWidth > 0) || !(tileWidth > 0)) return 1;
  return clamp(trackWidth / (tileWidth * 3), 0.5, 1);
}
