// Viewer key: a random identifier specific to THIS browser, drawn once and remembered
// (`sofacrew:viewer`). It is not a secret and proves nothing about the person: it is
// used to recognise a browser coming back into a LOCKED room (a wifi drop must not
// close the door on a friend who was already there) and to turn away a kicked
// browser. Shared between the page and the server, which validates the same format.

export const VIEWER_KEY = /^[0-9a-f]{32}$/;
export const VIEWER_KEY_STORAGE = 'sofacrew:viewer';

export const isViewerKey = (value) => typeof value === 'string' && VIEWER_KEY.test(value);

function randomKey() {
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// Reads back the remembered key (if it has the expected shape) or draws one and
// remembers it. Storage unavailable: the key only holds for this page.
export function loadViewerKey(storage, random = randomKey) {
  try {
    const stored = storage.getItem(VIEWER_KEY_STORAGE);
    if (isViewerKey(stored)) return stored;
  } catch { /* storage unavailable */ }
  const fresh = random();
  try { storage.setItem(VIEWER_KEY_STORAGE, fresh); } catch { /* storage unavailable */ }
  return fresh;
}
