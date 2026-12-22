// Run with: node --test test/
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { STRINGS, LANGS, detectLang, intlLocale, useLang, i18n, t } from "../public/justsplit/i18n.js";
import { WORDS_IT, WORDS_EN } from "../public/justsplit/words.js";
import { JS_CATEGORIES } from "../public/justsplit/domain.js";

const root = new URL("../public/", import.meta.url);

test("every language has the same keys, and every key used by the app exists", () => {
  const it = Object.keys(STRINGS.it).sort();
  for (const l of LANGS) assert.deepEqual(Object.keys(STRINGS[l]).sort(), it, `keys of ${l}`);
  const app = readFileSync(new URL("justsplit/app.js", root), "utf8");
  const used = [...app.matchAll(/\bt\("([A-Za-z0-9_]+)"/g)].map((m) => m[1]).filter((k) => k !== "cat_");
  for (const k of used) assert.ok(k in STRINGS.it, `missing key ${k}`);
  for (const c of JS_CATEGORIES) assert.ok("cat_" + c in STRINGS.it, `missing label cat_${c}`);
});

test("language detection: saved choice, else Italian only for Italian locales", () => {
  assert.equal(detectLang(null, "it-IT"), "it");
  assert.equal(detectLang(null, "it"), "it");
  assert.equal(detectLang(null, "it-CH"), "it");
  assert.equal(detectLang(null, "en-US"), "en");
  assert.equal(detectLang(null, "de-DE"), "en");
  assert.equal(detectLang(null, "ita"), "en");
  assert.equal(detectLang(null, undefined), "en");
  assert.equal(detectLang("it", "de-DE"), "it");
  assert.equal(detectLang("en", "it-IT"), "en");
  assert.equal(detectLang("fr", "it-IT"), "it");
});

test("number locale follows the device only when it speaks the UI language", () => {
  assert.equal(intlLocale("it", "it-CH"), "it-CH");
  assert.equal(intlLocale("en", "en-US"), "en-US");
  assert.equal(intlLocale("en", "de-DE"), "en-GB");
  assert.equal(intlLocale("it", "en-US"), "it-IT");
  useLang("it", "it-IT");
  assert.equal(i18n.decimal, ",");
  useLang("en", "fr-FR");
  assert.deepEqual([i18n.lang, i18n.locale, i18n.decimal], ["en", "en-GB", "."]);
  useLang("it", "it-IT");
});

test("t() fills placeholders once and handles plurals", () => {
  useLang("it", "it-IT");
  assert.equal(t("paidByName", { name: "Anna" }), "Pagato da Anna");
  assert.equal(t("paidByName", { name: "{name}" }), "Pagato da {name}");
  assert.equal(t("people", { n: 1 }), "1 persona");
  useLang("en", "en-US");
  assert.equal(t("people", { n: 3 }), "3 people");
  assert.equal(t("expiresDays", { n: 5 }), "Expires in 5 days");
  useLang("it", "it-IT");
});

test("password word lists: word + 3 digits always reaches 8 characters", () => {
  for (const words of [WORDS_IT, WORDS_EN]) {
    assert.equal(new Set(words).size, words.length, "duplicates");
    const usable = words.filter((w) => w.length >= 5);
    assert.ok(usable.length >= 300, "too few words");
    for (const w of usable) assert.match(w + "100", /^[a-z]{5,}\d{3}$/);
  }
});
