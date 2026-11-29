import { describe, it, expect, afterEach } from 'vitest';
import { refusalMessage } from '../client/js/refusal.js';
import { t, setLocale, DEFAULT_LOCALE } from '../client/js/i18n.js';

afterEach(() => setLocale(DEFAULT_LOCALE));

describe('refusalMessage', () => {
  it('gives the text of each known reason', () => {
    for (const reason of ['kicked', 'locked', 'closed']) {
      expect(refusalMessage(reason)).toBe(t(`refusal.${reason}`));
    }
  });

  it('follows the chosen language', () => {
    setLocale('fr');
    expect(refusalMessage('locked')).toBe(t('refusal.locked'));
    expect(refusalMessage('locked')).not.toBe('');
  });

  it('falls back to the generic text for an unknown or missing reason', () => {
    for (const reason of ['banned', '', undefined, null, 42, {}, []]) {
      expect(refusalMessage(reason)).toBe(t('refusal.denied'));
    }
  });

  it('does not answer for the names every object has (no throw, no "[object Object]")', () => {
    for (const reason of ['__proto__', 'constructor', 'toString', 'hasOwnProperty', 'valueOf']) {
      expect(() => refusalMessage(reason), reason).not.toThrow();
      expect(refusalMessage(reason), reason).toBe(t('refusal.denied'));
    }
  });
});
