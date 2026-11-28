// Interface translations (English by default, French as an option). Pure logic except
// for the three small DOM helpers at the bottom, which only run in a browser.
//
// Messages live in locales/<code>.js as flat objects: { 'section.key': 'text with {params}' }.
// Plurals use suffixed keys chosen with Intl.PluralRules: 'x.files_one', 'x.files_other',
// selected by the `count` parameter. A missing key falls back to English, then to the key
// itself, so a forgotten translation shows up as readable text rather than a crash.
import en from './locales/en.js';
import fr from './locales/fr.js';

export const LOCALES = { en, fr };
export const DEFAULT_LOCALE = 'en';
export const LOCALE_STORAGE_KEY = 'sofacrew:lang';

let locale = DEFAULT_LOCALE;

// The locale to use: the viewer's explicit choice first, then the first language of the
// browser that we translate, then English.
export function pickLocale({ stored, languages = [] } = {}) {
  if (typeof stored === 'string' && Object.hasOwn(LOCALES, stored)) return stored;
  for (const language of languages) {
    const base = String(language).toLowerCase().split('-')[0];
    if (Object.hasOwn(LOCALES, base)) return base;
  }
  return DEFAULT_LOCALE;
}

export function setLocale(next) {
  locale = Object.hasOwn(LOCALES, next) ? next : DEFAULT_LOCALE;
  if (typeof document !== 'undefined') document.documentElement.lang = locale;
  return locale;
}

export const getLocale = () => locale;

const fill = (template, params) => template.replace(/\{(\w+)\}/g, (whole, name) => (
  params && Object.hasOwn(params, name) ? String(params[name]) : whole
));

const find = (code, key) => (Object.hasOwn(LOCALES[code].messages, key) ? LOCALES[code].messages[key] : undefined);

// t('queue.waiting', { count: 3 }) -> "3 waiting". With a numeric `count`, the plural
// variant of the key ('<key>_one', '<key>_other'...) is used when there is one.
export function t(key, params) {
  let template;
  if (params && typeof params.count === 'number') {
    const rule = new Intl.PluralRules(locale).select(params.count);
    template = find(locale, `${key}_${rule}`) ?? find(locale, `${key}_other`);
    template ??= find(DEFAULT_LOCALE, `${key}_${rule}`) ?? find(DEFAULT_LOCALE, `${key}_other`);
  }
  template ??= find(locale, key) ?? find(DEFAULT_LOCALE, key) ?? key;
  return fill(template, params);
}

// Messages with a variable part ('a room cannot exceed {max} episodes') are matched as
// patterns, compiled once per language.
const patternCache = new Map();
function patternsOf(code) {
  if (!patternCache.has(code)) {
    const list = [];
    for (const [english, translated] of Object.entries(LOCALES[code].server ?? {})) {
      if (!english.includes('{')) continue;
      const names = [];
      const source = english.split(/(\{\w+\})/).map((piece) => {
        const placeholder = /^\{(\w+)\}$/.exec(piece);
        if (placeholder) {
          names.push(placeholder[1]);
          return '(.+?)';
        }
        return piece.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      }).join('');
      list.push({ regex: new RegExp(`^${source}$`), names, translated });
    }
    patternCache.set(code, list);
  }
  return patternCache.get(code);
}

// The sentence of a server message (the server only speaks English). Unknown messages,
// and every message in English, are returned as they are.
export function tServer(message) {
  const text = String(message);
  const table = LOCALES[locale].server;
  if (table && Object.hasOwn(table, text)) return table[text];
  for (const { regex, names, translated } of patternsOf(locale)) {
    const match = regex.exec(text);
    if (match) return fill(translated, Object.fromEntries(names.map((name, index) => [name, match[index + 1]])));
  }
  return text;
}

// ---------------------------------------------------------------- browser helpers

// Texts written in the HTML: data-i18n (text), data-i18n-title, data-i18n-placeholder,
// data-i18n-aria (aria-label). The HTML carries the English text as a default.
export function applyStaticTranslations(root = document) {
  for (const node of root.querySelectorAll('[data-i18n]')) node.textContent = t(node.dataset.i18n);
  for (const node of root.querySelectorAll('[data-i18n-title]')) node.title = t(node.dataset.i18nTitle);
  for (const node of root.querySelectorAll('[data-i18n-placeholder]')) node.placeholder = t(node.dataset.i18nPlaceholder);
  for (const node of root.querySelectorAll('[data-i18n-aria]')) node.setAttribute('aria-label', t(node.dataset.i18nAria));
}

function mountSwitcher(holder, storage) {
  holder.replaceChildren();
  for (const [code, { name }] of Object.entries(LOCALES)) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `lang-btn${code === locale ? ' active' : ''}`;
    button.textContent = code.toUpperCase();
    button.title = name;
    button.setAttribute('aria-pressed', String(code === locale));
    button.addEventListener('click', () => {
      if (code === locale) return;
      try { storage?.setItem(LOCALE_STORAGE_KEY, code); } catch { /* storage unavailable: holds until reload only */ }
      location.reload(); // simplest and safest: every screen is rebuilt in the new language
    });
    holder.append(button);
  }
}

// To call first thing in a page: picks the language, translates the static texts and
// fills every language switch (elements with class="lang-switch") the page has.
export function initI18n({ storage = null, languages = (typeof navigator !== 'undefined' ? navigator.languages : []) } = {}) {
  let stored = null;
  try { stored = storage?.getItem(LOCALE_STORAGE_KEY) ?? null; } catch { /* storage unavailable */ }
  setLocale(pickLocale({ stored, languages: [...(languages || [])] }));
  applyStaticTranslations(document);
  for (const holder of document.querySelectorAll('.lang-switch')) mountSwitcher(holder, storage);
  return locale;
}
