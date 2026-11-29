import { describe, it, expect } from 'vitest';
import { createHostPasswordStore, HOST_PASSWORD_KEY } from '../client/js/hostPasswordStore.js';

// A stand-in for sessionStorage / localStorage.
function fakeStorage({ failing = false } = {}) {
  const map = new Map();
  const refuse = () => { throw new Error('storage blocked'); };
  return {
    map,
    getItem: (k) => (failing ? refuse() : (map.has(k) ? map.get(k) : null)),
    setItem: (k, v) => (failing ? refuse() : map.set(k, String(v))),
    removeItem: (k) => (failing ? refuse() : map.delete(k)),
  };
}

const PASSWORD = 'a-long-test-password';

describe('host password store', () => {
  it('by default keeps the password for the tab only (session, never local)', () => {
    const session = fakeStorage();
    const local = fakeStorage();
    const store = createHostPasswordStore({ session, local });
    store.save(PASSWORD, false);
    expect(session.map.get(HOST_PASSWORD_KEY)).toBe(PASSWORD);
    expect(local.map.has(HOST_PASSWORD_KEY)).toBe(false);
    expect(store.get()).toBe(PASSWORD);
    expect(store.isRemembered()).toBe(false);
  });

  it('"remember me" keeps it in local storage only', () => {
    const session = fakeStorage();
    const local = fakeStorage();
    const store = createHostPasswordStore({ session, local });
    store.save(PASSWORD, true);
    expect(local.map.get(HOST_PASSWORD_KEY)).toBe(PASSWORD);
    expect(session.map.has(HOST_PASSWORD_KEY)).toBe(false);
    expect(store.isRemembered()).toBe(true);
  });

  it('a new tab only finds a remembered password, not a session one', () => {
    const local = fakeStorage();
    createHostPasswordStore({ session: fakeStorage(), local }).save(PASSWORD, false);
    expect(createHostPasswordStore({ session: fakeStorage(), local }).get()).toBe('');

    createHostPasswordStore({ session: fakeStorage(), local }).save(PASSWORD, true);
    expect(createHostPasswordStore({ session: fakeStorage(), local }).get()).toBe(PASSWORD);
  });

  it('a page reload in the same tab still finds the session password', () => {
    const session = fakeStorage();
    createHostPasswordStore({ session, local: fakeStorage() }).save(PASSWORD, false);
    expect(createHostPasswordStore({ session, local: fakeStorage() }).get()).toBe(PASSWORD);
  });

  it('choosing one way removes the copy of the other (an old remembered password does not linger)', () => {
    const session = fakeStorage();
    const local = fakeStorage();
    const store = createHostPasswordStore({ session, local });
    store.save(PASSWORD, true);
    store.save(PASSWORD, false);
    expect(local.map.has(HOST_PASSWORD_KEY)).toBe(false);
    expect(session.map.has(HOST_PASSWORD_KEY)).toBe(true);
    store.save(PASSWORD, true);
    expect(session.map.has(HOST_PASSWORD_KEY)).toBe(false);
  });

  it('still reads a password that an earlier version stored in local storage', () => {
    const local = fakeStorage();
    local.setItem(HOST_PASSWORD_KEY, 'older-version-password');
    expect(createHostPasswordStore({ session: fakeStorage(), local }).get()).toBe('older-version-password');
  });

  it('clear forgets the password everywhere', () => {
    const session = fakeStorage();
    const local = fakeStorage();
    const store = createHostPasswordStore({ session, local });
    store.save(PASSWORD, true);
    local.setItem(HOST_PASSWORD_KEY, PASSWORD);
    session.setItem(HOST_PASSWORD_KEY, PASSWORD);
    store.clear();
    expect(store.get()).toBe('');
    expect(session.map.has(HOST_PASSWORD_KEY)).toBe(false);
    expect(local.map.has(HOST_PASSWORD_KEY)).toBe(false);
    expect(store.isRemembered()).toBe(false);
  });

  it('works for the life of the page when the browser refuses to store anything', () => {
    for (const storages of [{ session: null, local: null }, { session: fakeStorage({ failing: true }), local: fakeStorage({ failing: true }) }, {}]) {
      const store = createHostPasswordStore(storages);
      expect(() => store.save(PASSWORD, false)).not.toThrow();
      expect(store.get()).toBe(PASSWORD);
      expect(() => store.save(PASSWORD, true)).not.toThrow();
      expect(() => store.clear()).not.toThrow();
      expect(store.get()).toBe('');
      expect(store.isRemembered()).toBe(false);
    }
  });

  it('an empty or missing password is stored as empty, never as "undefined"', () => {
    const session = fakeStorage();
    const store = createHostPasswordStore({ session, local: fakeStorage() });
    store.save(undefined, false);
    expect(store.get()).toBe('');
    expect(session.map.get(HOST_PASSWORD_KEY)).toBe('');
  });
});
