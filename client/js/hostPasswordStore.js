// Where the console keeps the host password between requests and page loads.
//
// By default it lives in sessionStorage: it is gone when the tab is closed, and another
// tab or a later visit asks for it again. Only when the host ticks "remember me" is it also
// written to localStorage, which survives restarts of the browser and is readable by
// anyone who can open this browser profile. The two copies never coexist: choosing one
// removes the other. A copy kept in memory means the console keeps working for the life of
// the page even if the browser refuses to store anything (private windows, blocked storage).
export const HOST_PASSWORD_KEY = 'sofacrew_host_password';

export function createHostPasswordStore({ session = null, local = null, key = HOST_PASSWORD_KEY } = {}) {
  let memory = '';

  const read = (storage) => {
    try { return storage?.getItem(key) || ''; } catch { return ''; }
  };
  const write = (storage, value) => {
    try { storage?.setItem(key, value); } catch { /* storage refused: the memory copy still works */ }
  };
  const remove = (storage) => {
    try { storage?.removeItem(key); } catch { /* nothing to remove */ }
  };

  return {
    get: () => memory || read(session) || read(local),

    save(password, remember) {
      memory = String(password ?? '');
      if (remember) {
        write(local, memory);
        remove(session);
      } else {
        write(session, memory);
        remove(local);
      }
    },

    clear() {
      memory = '';
      remove(session);
      remove(local);
    },

    // True when a copy survives a browser restart (used to keep the choice on screen).
    isRemembered: () => Boolean(read(local)),
  };
}
