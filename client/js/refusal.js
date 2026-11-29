import { t } from './i18n.js';

// Why a viewer was turned away, as the text shown on the page. The reason comes from the
// server (a close code or a "refused" message), so it is looked up as an OWN key of the
// table: a plain `table[reason]` would also answer for "__proto__", "constructor" or
// "toString" and either throw or show "[object Object]".
const REFUSAL_TEXT = {
  kicked: () => t('refusal.kicked'),
  locked: () => t('refusal.locked'),
  closed: () => t('refusal.closed'),
};

export function refusalMessage(reason) {
  const text = Object.hasOwn(REFUSAL_TEXT, reason) ? REFUSAL_TEXT[reason]() : '';
  return text || t('refusal.denied');
}
