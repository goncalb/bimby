'use strict';

/**
 * UI strings for the settings page and widgets. English text is the key;
 * locales/ui/<lang>.json maps it to the translation. Missing keys fall back to English.
 */

const LANGS = ['de', 'fr', 'it', 'nl', 'es'];
const cache = {};

function dictionary(homey) {
  const lang = homey.i18n.getLanguage();
  if (!LANGS.includes(lang)) return { lang: 'en', dict: {} };
  if (!cache[lang]) {
    try { cache[lang] = require(`../locales/ui/${lang}.json`); } catch (e) { cache[lang] = {}; }
  }
  return { lang, dict: cache[lang] };
}

module.exports = { dictionary, LANGS };
