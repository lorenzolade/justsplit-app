// JustSplit — single-page client. Talks only to /justsplit/api/v1.
import {
  JS_CATEGORIES, JS_DAY, currencyDecimals, parseAmount, minorToInput, computeShares,
  computeBalances, groupDebts, transferPreview,
} from "/justsplit/domain.js?v=63d2b31d6a";
import { WORDS_IT, WORDS_EN } from "/justsplit/words.js?v=63d2b31d6a";
import { LANGS, LANG_NAMES, detectLang, useLang, i18n, t } from "/justsplit/i18n.js?v=63d2b31d6a";

const BASE = "/justsplit";
const API = BASE + "/api/v1";
const POLL_MS = 10000;
const MAX_MEMBERS = 50;
const CURRENCIES = ["EUR", "USD", "GBP", "CHF", "JPY", "CAD", "AUD", "SEK", "NOK", "DKK", "PLN", "CZK", "HUF", "RON", "TRY", "MAD", "BRL", "MXN", "CNY", "THB"];
const CAT_EMOJI = { cibo: "🍽️", drink: "🍹", spesa: "🛒", trasporti: "🚗", alloggio: "🏠", svago: "🎉", altro: "📦" };

// ── Small DOM helper ──
function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === "class") el.className = v;
      else if (k === "style") el.style.cssText = v;
      else if (k.startsWith("on")) el.addEventListener(k.slice(2).toLowerCase(), v);
      else if (k === "html") el.innerHTML = v; // only ever used with static SVG
      else if (k in el && typeof v !== "string") el[k] = v;
      else el.setAttribute(k, v === true ? "" : v);
    }
  }
  for (const c of kids.flat(Infinity)) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}
const ICONS = {
  back: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 18l-6-6 6-6"/></svg>',
  close: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  more: '<svg viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/></svg>',
  plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>',
  logo: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M5 12h14"/><circle cx="12" cy="6" r="1.6" fill="currentColor" stroke="none"/><circle cx="12" cy="18" r="1.6" fill="currentColor" stroke="none"/></svg>',
};
// Category and entry icons (stroke style, same as ICONS). Keys match JS_CATEGORIES.
const ENTRY_ICONS = {
  cibo: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 2v7c0 1.1.9 2 2 2h4a2 2 0 0 0 2-2V2"/><path d="M7 2v20"/><path d="M21 15V2a5 5 0 0 0-5 5v6c0 1.1.9 2 2 2h3zm0 0v7"/></svg>',
  drink: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M8 22h8"/><path d="M12 11v11"/><path d="m19 3-7 8-7-8z"/></svg>',
  spesa: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="21" r="1"/><circle cx="19" cy="21" r="1"/><path d="M2.05 2.05h2l2.66 12.42a2 2 0 0 0 2 1.58h9.78a2 2 0 0 0 1.95-1.57l1.65-7.43H5.12"/></svg>',
  trasporti: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M19 17h2c.6 0 1-.4 1-1v-3c0-.9-.7-1.7-1.5-1.9C18.7 10.6 16 10 16 10s-1.3-1.4-2.2-2.3c-.5-.4-1.1-.7-1.8-.7H5c-.6 0-1.1.4-1.4.9l-1.4 2.9A3.7 3.7 0 0 0 2 12v4c0 .6.4 1 1 1h2"/><circle cx="7" cy="17" r="2"/><path d="M9 17h6"/><circle cx="17" cy="17" r="2"/></svg>',
  alloggio: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 4v16"/><path d="M2 8h18a2 2 0 0 1 2 2v10"/><path d="M2 17h20"/><path d="M6 8v9"/></svg>',
  svago: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 9a3 3 0 0 1 0 6v2a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-2a3 3 0 0 1 0-6V7a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2z"/><path d="M13 5v2"/><path d="M13 17v2"/><path d="M13 11v2"/></svg>',
  altro: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m7.5 4.27 9 5.15"/><path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/><path d="m3.3 7 8.7 5 8.7-5"/><path d="M12 22V12"/></svg>',
  expense: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="20" height="12" x="2" y="6" rx="2"/><circle cx="12" cy="12" r="2"/><path d="M6 12h.01M18 12h.01"/></svg>',
  transfer: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m16 3 4 4-4 4"/><path d="M20 7H4"/><path d="m8 21-4-4 4-4"/><path d="M4 17h16"/></svg>',
  group: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>',
};
const entryIcon = (key, extra = "") => h("div", { class: "avatar cat" + extra, html: ENTRY_ICONS[key] || ENTRY_ICONS.expense, "aria-hidden": "true" });
const emptyIcon = (key) => h("div", { class: "big-icon", html: ENTRY_ICONS[key], "aria-hidden": "true" });
const icon = (name) => h("span", { html: ICONS[name], style: "display:contents" });
const iconBtn = (name, label, onclick) => h("button", { class: "icon-btn", "aria-label": label, title: label, onclick }, icon(name));

// ── App state ──
let G = null;            // current group state (GET /groups/:id)
let groupCtx = null;     // { id, reload } of the open group page
let pendingShare = null; // group id whose share sheet opens once it loads
let activeTab = "entries";
let searchText = "";

const app = document.getElementById("app");
const toastEl = document.getElementById("toast");
let toastTimer;
function toast(msg) {
  toastEl.textContent = msg;
  toastEl.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove("show"), 2600);
}

// ── Storage (best effort; the server-side device cookie is the real memory) ──
const store = {
  get(k) { try { return localStorage.getItem("js." + k); } catch (_) { return null; } },
  set(k, v) { try { v == null ? localStorage.removeItem("js." + k) : localStorage.setItem("js." + k, v); } catch (_) { /* ignore */ } },
};

// ── Language (saved choice, else from the device locale) ──
useLang(detectLang(store.get("lang"), navigator.language), navigator.language);
document.documentElement.lang = i18n.lang;
// `redraw` re-renders the current view; the default re-runs the router.
function setLang(lang, redraw = route) {
  store.set("lang", lang);
  useLang(lang, navigator.language);
  document.documentElement.lang = i18n.lang;
  fmtCache.clear();
  closeSheetsThen(redraw);
}
function langPicker(redraw) {
  const sel = h("select", { "aria-label": t("language"), onchange: () => setLang(sel.value, redraw) },
    LANGS.map((l) => h("option", { value: l, selected: l === i18n.lang }, LANG_NAMES[l])));
  return h("label", { class: "lang-pick", title: t("language") }, "🌐 ", i18n.lang.toUpperCase(), sel);
}

// ── API ──
class ApiError extends Error {
  constructor(status, code, message, details) { super(message); this.status = status; this.code = code; this.details = details || {}; }
}
// A write on a group answers with the group's new state; the reload that
// follows it takes that instead of asking again. Any other call clears it.
let writeState = null;
const takeWriteState = (id) => {
  const s = writeState;
  writeState = null;
  return s && s.group.id === id ? s : null;
};

async function api(method, path, body) {
  writeState = null;
  const opts = { method, headers: { "x-justsplit-lang": i18n.lang }, credentials: "same-origin" };
  if (method !== "GET") { opts.headers["content-type"] = "application/json"; opts.body = JSON.stringify(body || {}); }
  let res;
  try { res = await fetch(API + path, opts); } catch (_) { throw new ApiError(0, "OFFLINE", t("offline")); }
  let data = null;
  try { data = await res.json(); } catch (_) { /* not json */ }
  if (!res.ok) {
    const e = data && data.error;
    throw new ApiError(res.status, e ? e.code : "HTTP_" + res.status, e ? e.message : t("httpError", { status: res.status }), e && e.details);
  }
  if (data && data.state) writeState = data.state;
  return data;
}

// ── Formatting ──
const fmtCache = new Map();
function money(amount, currency) {
  const dec = currencyDecimals(currency);
  if (!fmtCache.has(currency)) fmtCache.set(currency, new Intl.NumberFormat(i18n.locale, { style: "currency", currency, minimumFractionDigits: dec, maximumFractionDigits: dec }));
  return fmtCache.get(currency).format(amount / 10 ** dec);
}
function currencySymbol(currency) {
  try {
    const p = new Intl.NumberFormat(i18n.locale, { style: "currency", currency }).formatToParts(0).find((x) => x.type === "currency");
    return p ? p.value : currency;
  } catch (_) { return currency; }
}
// YYYY-MM-DD in local time.
const isoDate = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const todayStr = () => isoDate(new Date());
function dateLabel(s) {
  if (s === todayStr()) return t("today");
  if (s === isoDate(new Date(Date.now() - JS_DAY))) return t("yesterday");
  const d = new Date(s + "T12:00:00");
  const opts = { weekday: "long", day: "numeric", month: "long" };
  if (d.getFullYear() !== new Date().getFullYear()) opts.year = "numeric";
  return d.toLocaleDateString(i18n.locale, opts);
}
const longDate = (ts) => new Date(ts).toLocaleDateString(i18n.locale, { day: "numeric", month: "long" });
const amountText = (amount, decimals) => minorToInput(amount, decimals, i18n.decimal);
function expiryText(expiresAt) {
  const ms = expiresAt - Date.now();
  if (ms <= 0) return t("expired");
  const days = Math.ceil(ms / JS_DAY);
  if (days <= 1) {
    const hours = Math.max(1, Math.ceil(ms / 3600000));
    return hours === 1 ? t("expiresLessHour") : t("expiresHours", { n: hours });
  }
  return t("expiresDays", { n: days });
}
function relTime(ts) {
  const s = Math.round((Date.now() - ts) / 1000);
  if (s < 60) return t("justNow");
  if (s < 3600) return t("minAgo", { n: Math.floor(s / 60) });
  if (s < 86400) return t("hoursAgo", { n: Math.floor(s / 3600) });
  return new Date(ts).toLocaleDateString(i18n.locale, { day: "numeric", month: "short" }) + " " +
    new Date(ts).toLocaleTimeString(i18n.locale, { hour: "2-digit", minute: "2-digit" });
}
const initials = (name) => name.trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join("").toUpperCase();
// Uniform random integer in [0, n), without modulo bias.
function randomInt(n) {
  const a = new Uint32Array(1);
  const lim = Math.floor(0x100000000 / n) * n;
  for (;;) {
    crypto.getRandomValues(a);
    if (a[0] < lim) return a[0] % n;
  }
}
// One word + a 3-digit number ("cavallo376"), in the UI language.
function suggestPassword() {
  const words = (i18n.lang === "it" ? WORDS_IT : WORDS_EN).filter((w) => w.length >= 5);
  return words[randomInt(words.length)] + (100 + randomInt(900));
}
async function copyText(text, okMsg = t("copied")) {
  try {
    await navigator.clipboard.writeText(text);
    toast(okMsg);
  } catch (_) {
    const ta = h("textarea", { style: "position:fixed;opacity:0" }, text);
    document.body.append(ta);
    ta.select();
    try { document.execCommand("copy"); toast(okMsg); } catch (_) { toast(t("copyFailed")); }
    ta.remove();
  }
}
const groupLink = (id) => `${location.origin}${BASE}/g/${id}`;
const adminLink = (id, token) => `${groupLink(id)}#admin=${token}`;
const csvLink = (id) => `${API}/groups/${id}/export.csv?lang=${i18n.lang}`;

// ── Bottom sheets (with history integration so "back" closes them) ──
const sheets = [];
function openSheet(title, build, opts = {}) {
  const backdrop = h("div", { class: "sheet-backdrop" });
  const body = h("div", { class: "sheet-body" });
  const foot = h("div", { class: "sheet-foot hidden" });
  const sheet = h("div", { class: "sheet" + (opts.tall ? " tall" : ""), role: "dialog", "aria-modal": "true", "aria-label": title },
    h("div", { class: "grabber" }),
    h("div", { class: "sheet-head" }, h("h2", null, title), iconBtn("close", t("close"), () => closeSheet())),
    body, foot);
  const entry = { backdrop, sheet, body, foot, onClose: opts.onClose };
  sheets.push(entry);
  backdrop.addEventListener("click", () => closeSheet());
  document.body.append(backdrop, sheet);
  document.body.classList.add("locked");
  history.pushState({ sheet: sheets.length }, "");
  const ctx = {
    body, foot,
    close: () => closeSheet(),
    setFoot(...kids) { foot.replaceChildren(...kids); foot.classList.toggle("hidden", kids.length === 0); },
    rebuild() { body.replaceChildren(); foot.replaceChildren(); foot.classList.add("hidden"); build(ctx); },
  };
  build(ctx);
  requestAnimationFrame(() => { backdrop.classList.add("open"); sheet.classList.add("open"); });
  return ctx;
}
function closeSheet() {
  if (sheets.length) history.back();
}
function dropTopSheet() {
  const s = sheets.pop();
  if (!s) return;
  s.backdrop.classList.remove("open");
  s.sheet.classList.remove("open");
  setTimeout(() => { s.backdrop.remove(); s.sheet.remove(); }, 260);
  if (!sheets.length) document.body.classList.remove("locked");
  if (s.onClose) s.onClose();
}
function closeAllSheetsNow() {
  while (sheets.length) {
    const s = sheets.pop();
    s.backdrop.remove();
    s.sheet.remove();
  }
  document.body.classList.remove("locked");
}
async function closeSheetsThen(fn) {
  const n = sheets.length;
  if (!n) return fn();
  await new Promise((resolve) => {
    const onPop = () => { if (sheets.length === 0) { window.removeEventListener("popstate", onPop); resolve(); } };
    window.addEventListener("popstate", onPop);
    history.go(-n);
  });
  return fn();
}
function confirmSheet(title, text, okLabel, danger = true) {
  return new Promise((resolve) => {
    let done = false;
    openSheet(title, (ctx) => {
      ctx.body.append(h("p", { class: "muted" }, text));
      ctx.setFoot(h("div", { class: "row" },
        h("button", { class: "btn grow", onclick: () => ctx.close() }, t("cancel")),
        h("button", { class: "btn grow " + (danger ? "danger" : "primary"), onclick: () => { done = true; ctx.close(); } }, okLabel)));
    }, { onClose: () => resolve(done) });
  });
}

// ── Router ──
let view = null; // { kind, cleanup }
function navigate(path, replace = false) {
  closeAllSheetsNow();
  if (replace) history.replaceState({}, "", path); else history.pushState({}, "", path);
  route();
}
window.addEventListener("popstate", (e) => {
  // history.go(-n) fires a single popstate: drop every sheet above the target depth.
  const depth = (e.state && e.state.sheet) || 0;
  if (sheets.length > depth) { while (sheets.length > depth) dropTopSheet(); return; }
  if (depth) return;
  route();
});
document.addEventListener("click", (e) => {
  const a = e.target.closest && e.target.closest("a[data-nav]");
  if (a && !e.metaKey && !e.ctrlKey) { e.preventDefault(); navigate(a.getAttribute("href")); }
});

function route() {
  if (view && view.cleanup) view.cleanup();
  view = null;
  window.scrollTo(0, 0);
  const p = location.pathname.replace(/\/+$/, "");
  const m = p.match(/^\/justsplit\/g\/([A-Za-z0-9_-]{22})$/);
  if (m) return groupPage(m[1]);
  if (p === BASE + "/new") return createPage();
  if (p !== BASE) history.replaceState({}, "", BASE);
  return homePage();
}

function render(...kids) { app.replaceChildren(...kids); }
function spinner() { return h("div", { class: "spinner", role: "status", "aria-label": t("loading") }); }

// ── Home ──
async function homePage() {
  document.title = "JustSplit";
  const list = h("div", null, spinner());
  render(
    h("div", { class: "topbar" }, h("div", { class: "brand" }, h("span", { class: "brand-mark" }, icon("logo")), "JustSplit"), langPicker()),
    h("div", { class: "stack-lg" },
      h("div", { class: "card stack", style: "padding:24px 20px" },
        h("h1", null, t("tagline")),
        h("a", { class: "btn primary block", href: BASE + "/new", "data-nav": "" }, icon("plus"), t("createGroup"))),
      h("div", { class: "stack" }, h("h3", null, t("myGroups")), list)),
    h("footer", { class: "foot" }, t("homeFoot")));
  try {
    const { groups } = await api("GET", "/me/groups");
    if (!groups.length) {
      list.replaceChildren(h("div", { class: "card empty" }, emptyIcon("group"), t("noGroups")));
      return;
    }
    list.replaceChildren(h("div", { class: "card flush" }, groups.map((g) => {
      let bal = null;
      if (g.status === "expired") bal = h("span", { class: "badge" }, t("expired"));
      else if (g.myBalance != null) {
        bal = g.myBalance > 0 ? h("div", { class: "num pos small" }, "+" + money(g.myBalance, g.currency))
          : g.myBalance < 0 ? h("div", { class: "num neg small" }, money(g.myBalance, g.currency))
          : h("div", { class: "muted small" }, t("settled"));
      }
      return h("a", { class: "list-item", href: `${BASE}/g/${g.id}`, "data-nav": "" },
        h("div", { class: "avatar" }, initials(g.name) || "?"),
        h("div", { class: "grow" },
          h("div", { class: "ellipsis", style: "font-weight:650" }, g.name),
          h("div", { class: "tiny muted" }, g.status === "expired" ? t("expired") : expiryText(g.expiresAt), g.role === "admin" ? " · admin" : "")),
        bal);
    })));
  } catch (e) {
    list.replaceChildren(h("div", { class: "card empty" }, e.message));
  }
}

// ── Create ──
function createPage() {
  document.title = t("newGroup") + " · JustSplit";
  const people = [];
  let me = null;
  const nameIn = h("input", { type: "text", maxlength: "60", placeholder: t("groupNamePh"), autocomplete: "off", "aria-label": t("groupName") });
  const defCur = preferredCurrency();
  const curSel = h("select", { "aria-label": t("currency") }, [...new Set([defCur, ...CURRENCIES])].map((c) => h("option", { value: c, selected: c === defCur }, `${c} · ${currencySymbol(c)}`)));
  const personIn = h("input", { type: "text", maxlength: "40", placeholder: t("name"), autocomplete: "off", enterkeyhint: "done", "aria-label": t("participantName") });
  const chips = h("div", { class: "chips" });
  const meChips = h("div", { class: "chips" });
  const pwIn = h("input", { type: "text", value: suggestPassword(), autocomplete: "off", autocapitalize: "off", spellcheck: "false", "aria-label": t("password") });
  const err = h("p", { class: "error-text hidden" });
  const createBtn = h("button", { class: "btn primary block", onclick: submit }, t("createTheGroup"));

  function addPerson() {
    const n = personIn.value.trim().replace(/\s+/g, " ");
    if (!n) return;
    if (people.some((p) => p.toLowerCase() === n.toLowerCase())) { toast(t("nameDup")); return; }
    if (people.length >= MAX_MEMBERS) { toast(t("maxParticipants")); return; }
    people.push(n);
    if (people.length === 1 && me == null) me = 0;
    personIn.value = "";
    drawChips();
    personIn.focus();
  }
  personIn.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); addPerson(); } });
  function drawChips() {
    chips.replaceChildren(...people.map((p, i) => h("span", { class: "chip" }, p,
      h("button", { class: "x", "aria-label": t("removeName", { name: p }), onclick: () => {
        people.splice(i, 1);
        if (me === i) me = people.length ? 0 : null; else if (me > i) me--;
        drawChips();
      } }, "×"))));
    meChips.replaceChildren(...people.map((p, i) => h("button", { class: "chip" + (me === i ? " on" : ""), "aria-pressed": String(me === i), onclick: () => { me = me === i ? null : i; drawChips(); } }, p)));
    if (!people.length) meChips.append(h("span", { class: "muted small" }, t("addPeopleFirst")));
  }
  drawChips();

  async function submit() {
    err.classList.add("hidden");
    if (personIn.value.trim()) addPerson();
    const name = nameIn.value.trim();
    const password = pwIn.value.trim();
    const problem = !name ? t("errNoName") : people.length < 2 ? t("errTwoPeople") : password.length < 8 ? t("errPwShort") : null;
    if (problem) { err.textContent = problem; err.classList.remove("hidden"); return; }
    createBtn.disabled = true;
    try {
      const r = await api("POST", "/groups", { name, currency: curSel.value, members: people, meIndex: me, password });
      store.set("admin." + r.groupId, r.adminToken);
      store.set("pw." + r.groupId, password);
      store.set("currency", curSel.value);
      pendingShare = r.groupId;
      history.replaceState({}, "", BASE);
      navigate(`${BASE}/g/${r.groupId}`);
    } catch (e) {
      err.textContent = e.message;
      err.classList.remove("hidden");
      createBtn.disabled = false;
    }
  }

  render(
    h("div", { class: "topbar" }, iconBtn("back", t("back"), () => navigate(BASE)), h("div", { class: "title" }, t("newGroup"))),
    h("div", { class: "stack-lg" },
      h("label", { class: "field" }, h("span", null, t("groupName")), nameIn, h("p", { class: "hint" }, t("nameHint"))),
      h("label", { class: "field" }, h("span", null, t("currency")), curSel),
      h("div", null, h("span", { class: "field-label" }, t("participants")),
        h("div", { class: "input-row" }, personIn, h("button", { class: "btn", onclick: addPerson }, t("add"))),
        h("div", { style: "margin-top:10px" }, chips)),
      h("div", null, h("span", { class: "field-label" }, t("whichOneAreYou")), meChips),
      h("div", null, h("span", { class: "field-label" }, t("groupPassword")),
        h("div", { class: "input-row" }, pwIn, h("button", { class: "btn", onclick: () => { pwIn.value = suggestPassword(); } }, t("suggest"))),
        h("p", { class: "hint" }, t("min8"))),
      err,
      createBtn));
  setTimeout(() => nameIn.focus(), 50);
}
// Last currency picked on this browser (new group or settings), else EUR.
function preferredCurrency() {
  const c = store.get("currency");
  if (c && /^[A-Z]{3}$/.test(c)) {
    try { new Intl.NumberFormat("en", { style: "currency", currency: c }); return c; } catch (_) { /* unknown code */ }
  }
  return "EUR";
}

// ── Group page ──
async function groupPage(id) {
  document.title = "JustSplit";
  activeTab = "entries";
  searchText = "";
  render(spinner());
  // Admin link: keep the token, drop the fragment from the address bar.
  const hm = location.hash.match(/^#admin=([A-Za-z0-9_-]{10,})$/);
  let adminFromLink = null;
  if (hm) {
    adminFromLink = hm[1];
    store.set("admin." + id, adminFromLink);
    history.replaceState(history.state, "", location.pathname);
  }
  let pollTimer = null;
  let alive = true;
  view = { kind: "group", cleanup() { alive = false; clearInterval(pollTimer); document.removeEventListener("visibilitychange", onVis); G = null; } };
  const onVis = () => { if (document.visibilityState === "visible") poll(); };

  async function load() {
    try {
      const data = await api("GET", `/groups/${id}`);
      if (!alive) return;
      if (adminFromLink && data.role !== "admin") return joinPage(id, adminFromLink, reload);
      G = data;
      drawGroup();
      if (pendingShare === id) { pendingShare = null; shareSheet(); }
    } catch (e) {
      if (!alive) return;
      if (e.status === 401) return joinPage(id, adminFromLink, reload);
      if (e.status === 410) return expiredPage(id, e.details);
      if (e.status === 404) return notFoundPage();
      if (e.code === "GROUP_DISABLED") return messagePage(t("groupUnavailable"), t("groupDisabled"));
      render(h("div", { class: "card empty" }, e.message, h("div", { style: "margin-top:12px" }, h("button", { class: "btn", onclick: load }, t("retry")))));
    }
  }
  async function reload() { adminFromLink = null; await load(); }
  async function poll() {
    if (!G || document.visibilityState !== "visible" || sheets.length) return;
    try {
      const v = await api("GET", `/groups/${id}/version`);
      if (G && v.version !== G.group.version) {
        const data = await api("GET", `/groups/${id}`);
        if (alive && G) { G = data; drawGroup(true); }
      }
    } catch (e) {
      if (e.status === 401 || e.status === 410 || e.status === 404) load();
    }
  }
  groupCtx = { id, reload: async () => { const data = takeWriteState(id) || await api("GET", `/groups/${id}`); if (alive) { G = data; drawGroup(true); } } };
  pollTimer = setInterval(poll, POLL_MS);
  document.addEventListener("visibilitychange", onVis);
  await load();
}
function messagePage(title, text) {
  render(
    h("div", { class: "topbar" }, iconBtn("back", t("home"), () => navigate(BASE))),
    h("div", { class: "card empty stack" }, h("h2", null, title), h("p", null, text),
      h("a", { class: "btn", href: BASE, "data-nav": "" }, t("goHome"))));
}
function notFoundPage() {
  messagePage(t("notFoundTitle"), t("notFoundText"));
}

function expiredPage(id, d) {
  const box = h("div", { class: "stack" });
  render(h("div", { class: "topbar" }, iconBtn("back", t("home"), () => navigate(BASE)), h("div", { class: "title" }, t("expiredTitle")), langPicker()), box);
  box.append(h("div", { class: "card stack" },
    h("div", { class: "big center", style: "font-size:40px" }, "⏳"),
    h("p", null, t("expiredInactive")),
    d.deleteAt ? h("p", { class: "muted small" }, t("deletedOn", { date: longDate(d.deleteAt) })) : null,
    d.admin ? null : h("p", { class: "muted small" }, t("onlyAdminRestore"))));
  if (d.admin) {
    box.append(h("div", { class: "stack" },
      d.canRestore ? h("button", { class: "btn primary block", onclick: async (e) => {
        e.currentTarget.disabled = true;
        try { await api("POST", `/groups/${id}/restore`); toast(t("groupRestored")); navigate(location.pathname, true); }
        catch (err) { toast(err.message); e.currentTarget.disabled = false; }
      } }, t("restoreGroup")) : h("p", { class: "muted small" }, t("maxLifetime")),
      h("a", { class: "btn block", href: csvLink(id), download: "" }, t("exportCsv"))));
  }
}

// Join with the password (and, for the admin link, the admin token).
async function joinPage(id, adminToken, onDone) {
  let preview = null;
  try { preview = await api("GET", `/groups/${id}/preview`); } catch (e) {
    if (e.status === 404) return notFoundPage();
    return messagePage(t("error"), e.message);
  }
  if (preview.status === "disabled") return messagePage(t("groupUnavailable"), t("groupDisabled"));
  document.title = preview.name + " · JustSplit";
  const pwIn = h("input", { type: "text", autocomplete: "off", autocapitalize: "off", spellcheck: "false", placeholder: t("passwordPh"), enterkeyhint: "go", "aria-label": t("password") });
  const err = h("p", { class: "error-text hidden" });
  const btn = h("button", { class: "btn primary block", onclick: submit }, t("enter"));
  pwIn.addEventListener("keydown", (e) => { if (e.key === "Enter") submit(); });
  async function submit() {
    err.classList.add("hidden");
    const password = pwIn.value.trim();
    if (!password) return;
    btn.disabled = true;
    try {
      await api("POST", `/groups/${id}/sessions`, adminToken ? { password, adminToken } : { password });
      store.set("pw." + id, password);
      const data = await api("GET", `/groups/${id}`).catch((e) => { if (e.status === 410) return null; throw e; });
      if (!data) return onDone();
      G = data;
      if (!data.meMemberId) whoAmIPage(id, onDone); else onDone();
    } catch (e) {
      err.textContent = e.message;
      err.classList.remove("hidden");
      btn.disabled = false;
    }
  }
  render(
    h("div", { class: "topbar" }, iconBtn("back", t("home"), () => navigate(BASE)), langPicker(() => joinPage(id, adminToken, onDone))),
    h("div", { class: "stack-lg" },
      h("div", { class: "center stack", style: "padding:12px 0" },
        h("div", { class: "avatar", style: "width:64px;height:64px;font-size:22px;margin:0 auto" }, initials(preview.name) || "?"),
        h("p", { class: "muted small" }, adminToken ? t("adminAccessTo") : t("invitedTo")),
        h("h1", null, preview.name),
        preview.status === "expired" ? h("p", null, h("span", { class: "badge" }, t("expired"))) : null),
      h("label", { class: "field" }, h("span", null, t("groupPassword")), pwIn),
      err, btn));
  setTimeout(() => pwIn.focus(), 50);
}

function whoAmIPage(id, onDone) {
  const members = G.members.filter((m) => !m.archived);
  const nameIn = h("input", { type: "text", maxlength: "40", placeholder: t("yourName"), autocomplete: "off", "aria-label": t("yourName") });
  async function pick(mid) {
    try { await api("PUT", `/groups/${id}/me`, { memberId: mid }); onDone(); } catch (e) { toast(e.message); }
  }
  async function addMe() {
    const name = nameIn.value.trim();
    if (!name) return;
    try {
      const m = await api("POST", `/groups/${id}/members`, { name });
      await pick(m.id);
    } catch (e) { toast(e.message); }
  }
  render(
    h("div", { class: "topbar" }, h("div", { class: "title" }, G.group.name)),
    h("div", { class: "stack-lg" },
      h("h1", null, t("whoAreYou")),
      h("div", { class: "card flush" }, members.map((m) => h("button", { class: "list-item", onclick: () => pick(m.id) },
        h("div", { class: "avatar" }, initials(m.name)), h("div", { class: "grow", style: "font-weight:600" }, m.name)))),
      h("div", null, h("span", { class: "field-label" }, t("notListed")),
        h("div", { class: "input-row" }, nameIn, h("button", { class: "btn", onclick: addMe }, t("addMe")))),
      h("button", { class: "btn ghost block", onclick: () => onDone() }, t("skip"))));
}

// ── Derived data ──
function derived() {
  const order = G.members.map((m) => m.id);
  const balances = computeBalances(order, G.entries);
  const debts = groupDebts(order, G.entries, G.group.simplify);
  const total = G.entries.filter((e) => e.type === "expense").reduce((a, e) => a + e.amount, 0);
  return { order, balances, debts, total };
}
const memberName = (id) => { const m = G && G.members.find((x) => x.id === id); return m ? m.name : t("removedMember"); };
const cur = () => G.group.currency;
const dec = () => currencyDecimals(G.group.currency);

function drawGroup(keepScroll) {
  const y = window.scrollY;
  const g = G.group;
  document.title = g.name + " · JustSplit";
  const d = derived();
  const me = G.meMemberId;
  const msLeft = g.expiresAt - Date.now();

  let hero;
  if (me) {
    const b = d.balances[me] || 0;
    hero = h("div", { class: "card hero" },
      h("div", { class: "label " + (b > 0 ? "pos" : b < 0 ? "neg" : "muted") }, b > 0 ? t("owedToYou") : b < 0 ? t("youOwe") : t("youSettled")),
      b !== 0 ? h("div", { class: "value num " + (b > 0 ? "pos" : "neg") }, money(Math.abs(b), cur())) : h("div", { class: "value" }, "👌"),
      h("div", { class: "tiny muted", style: "margin-top:6px" }, t("youAreTotal", { name: memberName(me), total: money(d.total, cur()) })));
  } else {
    hero = h("div", { class: "card hero stack" },
      h("div", { class: "muted small" }, t("totalSpent", { total: money(d.total, cur()) })),
      h("button", { class: "btn small", onclick: () => membersSheet() }, t("whoAreYou")));
  }

  const banner = msLeft < 3 * JS_DAY
    ? h("div", { class: "banner warn" }, h("span", null, "⏳"), h("div", { class: "grow" }, expiryText(g.expiresAt)),
      h("button", { class: "btn small primary", onclick: extend }, t("extend")))
    : h("div", { class: "banner" }, h("span", null, "⏳"), h("div", { class: "grow" }, expiryText(g.expiresAt)));

  const tabs = h("div", { class: "seg", role: "tablist" },
    [["entries", t("tabEntries")], ["balances", t("tabBalances")], ["history", t("tabHistory")]].map(([k, label]) =>
      h("button", { class: activeTab === k ? "on" : "", role: "tab", "aria-selected": String(activeTab === k), onclick: () => { activeTab = k; drawGroup(); } }, label)));

  const content = h("div");
  if (activeTab === "entries") content.append(entriesTab(d));
  else if (activeTab === "balances") content.append(balancesTab(d));
  else content.append(historyTab());

  render(
    h("div", { class: "topbar" },
      iconBtn("back", t("myGroups"), () => navigate(BASE)),
      h("div", { class: "title" }, g.name),
      iconBtn("more", t("menu"), () => menuSheet())),
    h("div", { class: "stack" }, hero, banner, tabs, content),
    h("button", { class: "fab", onclick: () => entrySheet(null) }, icon("plus"), t("fabExpense")));
  if (keepScroll) window.scrollTo(0, y);
}

async function extend() {
  try { await api("POST", `/groups/${G.group.id}/extend`); toast(t("extended")); await groupCtx.reload(); } catch (e) { toast(e.message); }
}

function entryMine(e) {
  const me = G.meMemberId;
  if (!me) return null;
  const myShare = (e.shares.find((s) => s.memberId === me) || {}).amount || 0;
  const paid = e.payerId === me ? e.amount : 0;
  return paid - myShare;
}

function entriesTab() {
  const wrap = h("div", { class: "stack" });
  if (G.entries.length > 6) {
    const search = h("input", { type: "search", placeholder: t("search"), value: searchText, "aria-label": t("searchEntries") });
    search.addEventListener("input", () => { searchText = search.value; drawList(); });
    wrap.append(search);
  }
  const listBox = h("div");
  wrap.append(listBox);
  function drawList() {
    const q = searchText.trim().toLowerCase();
    const list = q ? G.entries.filter((e) => (e.description + " " + (e.note || "") + " " + memberName(e.payerId) + " " + (e.type === "transfer" ? memberName(e.shares[0].memberId) : "")).toLowerCase().includes(q)) : G.entries;
    if (!G.entries.length) {
      listBox.replaceChildren(h("div", { class: "card empty" }, emptyIcon("expense"), t("noExpenses")));
      return;
    }
    if (!list.length) { listBox.replaceChildren(h("div", { class: "empty" }, t("noResults"))); return; }
    const groups = [];
    for (const e of list) {
      if (!groups.length || groups[groups.length - 1].date !== e.date) groups.push({ date: e.date, items: [] });
      groups[groups.length - 1].items.push(e);
    }
    listBox.replaceChildren(...groups.map((gr) => h("div", null,
      h("div", { class: "date-head" }, dateLabel(gr.date)),
      h("div", { class: "card flush" }, gr.items.map(entryRow)))));
  }
  drawList();
  return wrap;
}

function entryRow(e) {
  const mine = entryMine(e);
  if (e.type === "transfer") {
    const to = e.shares[0].memberId;
    return h("button", { class: "list-item", onclick: () => transferSheet({ entry: e }) },
      entryIcon("transfer", " transfer"),
      h("div", { class: "grow" },
        h("div", { class: "ellipsis", style: "font-weight:600" }, t("gaveTo", { from: memberName(e.payerId), to: memberName(to) })),
        e.note ? h("div", { class: "tiny muted ellipsis" }, e.note) : h("div", { class: "tiny muted" }, t("payment"))),
      h("div", { class: "num muted", style: "font-weight:650" }, money(e.amount, cur())));
  }
  let mineEl = null;
  if (mine != null) {
    const involved = e.payerId === G.meMemberId || e.shares.some((s) => s.memberId === G.meMemberId);
    mineEl = !involved ? null
      : mine > 0 ? h("div", { class: "tiny pos num" }, t("rowOwed", { amt: money(mine, cur()) }))
      : mine < 0 ? h("div", { class: "tiny neg num" }, t("rowOwe", { amt: money(-mine, cur()) }))
      : h("div", { class: "tiny muted" }, t("rowSettled"));
  }
  return h("button", { class: "list-item", onclick: () => entrySheet(e) },
    entryIcon(e.category),
    h("div", { class: "grow" },
      h("div", { class: "ellipsis", style: "font-weight:600" }, e.description),
      h("div", { class: "tiny muted ellipsis" }, t("paidByName", { name: memberName(e.payerId) }))),
    h("div", { style: "text-align:right" }, h("div", { class: "num", style: "font-weight:700" }, money(e.amount, cur())), mineEl));
}

function balancesTab(d) {
  const wrap = h("div", { class: "stack-lg" });
  const visible = G.members.filter((m) => !m.archived || d.balances[m.id]);
  const maxAbs = Math.max(1, ...visible.map((m) => Math.abs(d.balances[m.id] || 0)));
  if (!d.debts.length) {
    wrap.append(h("div", { class: "card empty" }, h("div", { class: "big" }, "🎉"), G.entries.length ? t("allSettled") : t("noDebts")));
  } else {
    wrap.append(h("div", { class: "stack" },
      h("div", { class: "row between" }, h("h3", null, G.group.simplify ? t("suggestedPayments") : t("whoOwesWhom")),
        G.group.simplify ? h("span", { class: "badge" }, t("simplifiedBadge")) : null),
      h("div", { class: "card flush" }, d.debts.map((x) => h("div", { class: "debt" },
        h("div", { class: "grow" },
          h("div", { style: "font-weight:600" }, memberName(x.from), h("span", { class: "muted", style: "font-weight:400" }, t("owes")), memberName(x.to)),
          h("div", { class: "num neg", style: "font-weight:700" }, money(x.amount, cur()))),
        h("button", { class: "btn small", onclick: () => transferSheet({ from: x.from, to: x.to, amount: x.amount }) }, t("markPaid")))))));
  }
  wrap.append(h("div", { class: "stack" }, h("h3", null, t("balances")),
    h("div", { class: "card flush" }, visible.map((m) => {
      const b = d.balances[m.id] || 0;
      const pct = Math.round((Math.abs(b) / maxAbs) * 100);
      return h("div", { class: "list-item" },
        h("div", { class: "avatar" }, initials(m.name)),
        h("div", { class: "grow" },
          h("div", { class: "row between" },
            h("div", { class: "ellipsis", style: "font-weight:600" }, m.name, m.id === G.meMemberId ? h("span", { class: "badge", style: "margin-left:6px" }, t("me")) : null),
            h("div", { class: "num " + (b > 0 ? "pos" : b < 0 ? "neg" : "muted"), style: "font-weight:700" }, b > 0 ? "+" + money(b, cur()) : money(b, cur()))),
          h("div", { class: "bal-bar" }, h("i", { style: `width:${pct}%;background:var(${b >= 0 ? "--pos" : "--neg"})` }))));
    }))));
  return wrap;
}

function historyText(it) {
  const a = it.after || {}, b = it.before || {};
  const amt = (x) => (x && x.amount != null ? money(x.amount, cur()) : "");
  const what = (x) => x.type === "transfer"
    ? t("hTransfer", { from: memberName(x.from), to: memberName(x.to), amt: amt(x) })
    : t("hExpense", { desc: x.description, amt: amt(x) });
  switch (it.action) {
    case "group.create": return t("hGroupCreate", { name: a.name });
    case "group.update": {
      const parts = [];
      if (a.name) parts.push(t("hGroupRename", { name: a.name }));
      if (a.simplify !== undefined) parts.push(a.simplify ? t("hSimplifyOn") : t("hSimplifyOff"));
      if (a.currency) parts.push(t("hCurrency", { cur: a.currency }));
      return parts.join(", ") || t("hGroupUpdate");
    }
    case "group.extend": return t("hExtend");
    case "group.password": return t("hPassword");
    case "group.restore": return t("hGroupRestore");
    case "entry.create": return t("hEntryCreate", { what: what(a) });
    case "entry.update": return t("hEntryUpdate", { what: what(b) }) + (a.amount !== b.amount ? ` → ${amt(a)}` : "");
    case "entry.delete": return t("hEntryDelete", { what: what(b) });
    case "entry.restore": return t("hEntryRestore", { what: what(a) });
    case "member.add": return t("hMemberAdd", { name: a.name });
    case "member.rename": return t("hMemberRename", { old: b.name, name: a.name });
    case "member.archive": return t("hMemberArchive", { name: a.name });
    case "member.unarchive": return t("hMemberUnarchive", { name: a.name });
    case "member.delete": return t("hMemberDelete", { name: b.name });
    default: return it.action;
  }
}

function historyTab() {
  const box = h("div", { class: "card flush" }, spinner());
  const more = h("button", { class: "btn block hidden", style: "margin-top:12px" }, t("loadMore"));
  let before = null;
  async function loadMore() {
    try {
      const r = await api("GET", `/groups/${G.group.id}/history` + (before ? `?before=${before}` : ""));
      if (!before) box.replaceChildren();
      const restorable = new Set(r.restorable);
      for (const it of r.items) {
        const actor = it.actorId ? memberName(it.actorId) : t("someone");
        box.append(h("div", { class: "list-item" },
          h("div", { class: "grow" },
            h("div", { class: "small" }, h("b", null, actor), " ", historyText(it)),
            h("div", { class: "tiny muted" }, relTime(it.at))),
          it.action === "entry.delete" && restorable.has(it.targetId)
            ? h("button", { class: "btn small", onclick: async (e) => {
              e.currentTarget.disabled = true;
              try { await api("POST", `/groups/${G.group.id}/entries/${it.targetId}/restore`); toast(t("restored")); activeTab = "entries"; await groupCtx.reload(); }
              catch (err) { toast(err.message); }
            } }, t("restore")) : null));
      }
      if (!box.children.length) box.append(h("div", { class: "empty" }, t("nothingToShow")));
      before = r.items.length ? r.items[r.items.length - 1].id : before;
      more.classList.toggle("hidden", !r.more);
    } catch (e) { box.replaceChildren(h("div", { class: "empty" }, e.message)); }
  }
  more.addEventListener("click", loadMore);
  loadMore();
  return h("div", null, box, more);
}

// ── Menu, share, members, settings ──
function menuSheet() {
  const id = G.group.id;
  openSheet(t("menu"), (ctx) => {
    const item = (emoji, label, fn, cls) => h("button", { class: "list-item", onclick: fn },
      h("div", { class: "avatar emoji" }, emoji), h("div", { class: "grow " + (cls || ""), style: "font-weight:600" }, label));
    ctx.body.append(h("div", { class: "card flush" },
      item("📨", t("inviteShare"), () => shareSheet()),
      item("👥", t("members"), () => membersSheet()),
      item("💸", t("recordPayment"), () => transferSheet({})),
      item("⚙️", t("settings"), () => settingsSheet()),
      h("a", { class: "list-item", href: csvLink(id), download: "" },
        h("div", { class: "avatar emoji" }, "📄"), h("div", { class: "grow", style: "font-weight:600" }, t("exportCsv"))),
      h("div", { class: "list-item" },
        h("div", { class: "avatar emoji" }, "🌐"), h("div", { class: "grow", style: "font-weight:600" }, t("language")),
        langPicker(() => drawGroup()))),
      h("div", { class: "card flush", style: "margin-top:14px" },
        item("🚪", t("leaveDevice"), async () => {
          if (!await confirmSheet(t("leaveQ"), t("leaveText"), t("leaveOk"))) return;
          try {
            await api("DELETE", `/groups/${id}/sessions/current`);
            store.set("pw." + id, null);
            closeSheetsThen(() => navigate(BASE));
          } catch (e) { toast(e.message); }
        }, "neg")));
  });
}

function shareSheet() {
  const id = G.group.id;
  const link = groupLink(id);
  const pw = store.get("pw." + id);
  const adminTok = G.role === "admin" ? store.get("admin." + id) : null;
  openSheet(t("inviteFriends"), (ctx) => {
    const incl = h("input", { type: "checkbox", id: "incl-pw" });
    const message = () => t("shareMessage", { name: G.group.name, link }) + (pw && incl.checked ? "\n" + t("shareMessagePw", { pw }) : "");
    const shareBtn = h("button", { class: "btn primary block", onclick: async () => {
      if (navigator.share) {
        try { await navigator.share({ text: message() }); } catch (_) { /* cancelled */ }
      } else copyText(message(), t("messageCopied"));
    } }, navigator.share ? t("shareBtn") : t("copyMessage"));
    ctx.body.append(h("div", { class: "stack-lg" },
      h("div", { class: "stack" },
        h("div", { class: "link-box" }, link),
        pw ? h("label", { class: "row", for: "incl-pw", style: "cursor:pointer" }, incl, h("span", null, t("includePw"))) : null,
        shareBtn,
        h("button", { class: "btn block", onclick: () => copyText(link, t("linkCopied")) }, t("copyLinkOnly"))),
      pw ? h("div", { class: "stack" }, h("h3", null, t("password")),
        h("div", { class: "row" }, h("div", { class: "link-box grow" }, pw), h("button", { class: "btn small", onclick: () => copyText(pw, t("passwordCopied")) }, t("copy")))) : null,
      adminTok ? h("div", { class: "card stack", style: "background:var(--warn-soft)" },
        h("h3", { style: "color:var(--warn)" }, t("adminLinkTitle")),
        h("p", { class: "small", style: "color:var(--warn)" }, t("adminLinkWarn")),
        h("div", { class: "link-box" }, adminLink(id, adminTok)),
        h("button", { class: "btn block", onclick: () => copyText(adminLink(id, adminTok), t("adminLinkCopied")) }, t("copyAdminLink"))) : null));
  });
}

function membersSheet() {
  const id = G.group.id;
  openSheet(t("members"), (ctx) => {
    const used = new Set();
    for (const e of G.entries) { used.add(e.payerId); for (const s of e.shares) used.add(s.memberId); }
    const bal = derived().balances;
    const act = (fn, after) => async () => {
      try { await fn(); await groupCtx.reload(); ctx.rebuild(); if (after) after(); } catch (e) { toast(e.message); }
    };
    const addIn = h("input", { type: "text", maxlength: "40", placeholder: t("name"), autocomplete: "off", "aria-label": t("newMember") });
    const add = () => {
      const name = addIn.value.trim();
      if (name) return act(() => api("POST", `/groups/${id}/members`, { name }))();
    };
    addIn.addEventListener("keydown", (e) => { if (e.key === "Enter") add(); });
    const row = (m) => {
      const isMe = m.id === G.meMemberId;
      const actions = h("div", { class: "row", style: "flex-wrap:wrap;gap:6px;margin-top:8px" });
      const nameEl = h("div", { class: "ellipsis", style: "font-weight:650" + (m.archived ? ";opacity:.6" : "") }, m.name,
        isMe ? h("span", { class: "badge", style: "margin-left:6px" }, t("me")) : null,
        m.archived ? h("span", { class: "badge", style: "margin-left:6px" }, t("archivedBadge")) : null);
      if (!isMe && !m.archived) actions.append(h("button", { class: "btn small",
        onclick: act(() => api("PUT", `/groups/${id}/me`, { memberId: m.id }), () => toast(t("nowYouAre", { name: m.name }))) }, t("itsMe")));
      actions.append(h("button", { class: "btn small", onclick: () => {
        const inp = h("input", { type: "text", value: m.name, maxlength: "40", "aria-label": t("newName") });
        const save = act(() => api("PATCH", `/groups/${id}/members/${m.id}`, { name: inp.value }));
        inp.addEventListener("keydown", (e) => { if (e.key === "Enter") save(); });
        actions.replaceChildren(h("div", { class: "input-row", style: "width:100%" }, inp, h("button", { class: "btn small primary", onclick: save }, t("save"))));
        inp.focus();
      } }, t("rename")));
      if (!used.has(m.id)) {
        actions.append(h("button", { class: "btn small danger", onclick: act(() => api("DELETE", `/groups/${id}/members/${m.id}`)) }, t("remove")));
      } else if (m.archived) {
        actions.append(h("button", { class: "btn small", onclick: act(() => api("PATCH", `/groups/${id}/members/${m.id}`, { archived: false })) }, t("reactivate")));
      } else {
        actions.append(h("button", { class: "btn small", disabled: (bal[m.id] || 0) !== 0, title: t("archiveOnlySettled"),
          onclick: act(() => api("PATCH", `/groups/${id}/members/${m.id}`, { archived: true })) }, t("archive")));
      }
      return h("div", { class: "list-item", style: "align-items:flex-start" },
        h("div", { class: "avatar" }, initials(m.name)),
        h("div", { class: "grow" }, nameEl, actions));
    };
    ctx.body.append(h("div", { class: "stack-lg" },
      h("div", { class: "card flush" }, G.members.map(row)),
      h("div", null, h("span", { class: "field-label" }, t("addPerson")),
        h("div", { class: "input-row" }, addIn, h("button", { class: "btn", onclick: add }, t("add")))),
      G.meMemberId ? h("button", { class: "btn ghost block", onclick: act(() => api("PUT", `/groups/${id}/me`, { memberId: null })) }, t("noneOfThese")) : null));
  }, { tall: true });
}

function settingsSheet() {
  const id = G.group.id;
  const g = G.group;
  openSheet(t("settings"), (ctx) => {
    const nameIn = h("input", { type: "text", value: g.name, maxlength: "60", "aria-label": t("groupName") });
    const simp = h("input", { type: "checkbox", checked: g.simplify, role: "switch", "aria-label": t("simplified") });
    simp.addEventListener("change", async () => {
      try { await api("PATCH", `/groups/${id}`, { simplify: simp.checked }); await groupCtx.reload(); } catch (e) { toast(e.message); simp.checked = !simp.checked; }
    });
    const hasEntries = G.entries.length > 0;
    const curSel = h("select", { disabled: hasEntries, "aria-label": t("currency") },
      [...new Set([g.currency, ...CURRENCIES])].map((c) => h("option", { value: c, selected: c === g.currency }, `${c} · ${currencySymbol(c)}`)));
    curSel.addEventListener("change", async () => {
      try {
        await api("PATCH", `/groups/${id}`, { currency: curSel.value });
        store.set("currency", curSel.value);
        await groupCtx.reload();
        toast(t("currencyUpdated"));
      } catch (e) { toast(e.message); curSel.value = g.currency; }
    });
    const parts = [
      h("div", null, h("span", { class: "field-label" }, t("groupName")),
        h("div", { class: "input-row" }, nameIn, h("button", { class: "btn", onclick: async () => {
          try { await api("PATCH", `/groups/${id}`, { name: nameIn.value }); await groupCtx.reload(); toast(t("nameUpdated")); } catch (e) { toast(e.message); }
        } }, t("save")))),
      h("div", { class: "card row" },
        h("div", { class: "grow" }, h("div", { style: "font-weight:600" }, t("simplified")),
          h("div", { class: "tiny muted" }, t("simplifiedHint"))),
        h("label", { class: "switch" }, simp, h("span"))),
      h("div", null, h("span", { class: "field-label" }, t("currency")), curSel,
        hasEntries ? h("p", { class: "hint" }, t("currencyLocked")) : null),
      h("div", { class: "card stack" },
        h("div", { style: "font-weight:600" }, expiryText(g.expiresAt)),
        h("p", { class: "tiny muted" }, g.maxExpiresAt ? t("renewsUntil", { date: longDate(g.maxExpiresAt) }) : t("renews")),
        h("button", { class: "btn small", onclick: async () => { await extend(); ctx.rebuild(); } }, t("extendNow"))),
    ];
    if (G.role === "admin") {
      const pwIn = h("input", { type: "text", placeholder: t("newPassword"), autocomplete: "off", autocapitalize: "off", spellcheck: "false", "aria-label": t("newPassword") });
      const confirmIn = h("input", { type: "text", placeholder: g.name, autocomplete: "off", "aria-label": t("confirmNameAria") });
      parts.push(
        h("h3", { style: "margin-top:8px" }, t("admin")),
        h("div", { class: "stack" }, h("span", { class: "field-label" }, t("changePassword")),
          h("div", { class: "input-row" }, pwIn, h("button", { class: "btn", onclick: () => { pwIn.value = suggestPassword(); } }, t("suggest"))),
          h("p", { class: "hint" }, t("othersReenter")),
          h("button", { class: "btn block", onclick: async () => {
            const p = pwIn.value.trim();
            if (p.length < 8) { toast(t("min8Short")); return; }
            try { await api("PUT", `/groups/${id}/password`, { password: p }); store.set("pw." + id, p); pwIn.value = ""; toast(t("passwordChanged")); } catch (e) { toast(e.message); }
          } }, t("changePassword"))),
        h("div", { class: "card stack", style: "background:var(--neg-soft)" },
          h("div", { class: "neg", style: "font-weight:650" }, t("deleteGroup")),
          h("p", { class: "small neg" }, t("deleteGroupText")),
          confirmIn,
          h("button", { class: "btn danger block", onclick: async () => {
            try {
              await api("DELETE", `/groups/${id}`, { confirmName: confirmIn.value });
              store.set("admin." + id, null); store.set("pw." + id, null);
              closeSheetsThen(() => { navigate(BASE); toast(t("groupDeleted")); });
            } catch (e) { toast(e.message); }
          } }, t("deleteForever"))));
    }
    ctx.body.append(h("div", { class: "stack-lg" }, parts));
  }, { tall: true });
}

// ── Expense editor ──
function entrySheet(entry) {
  const editing = !!entry;
  const decs = dec();
  const active = G.members.filter((m) => !m.archived || (entry && (entry.payerId === m.id || entry.shares.some((s) => s.memberId === m.id))));
  let mode = entry ? entry.splitMode : "equal";
  const values = {}; // memberId -> { on, mod, exact, weight }
  for (const m of active) values[m.id] = { on: !entry && !m.archived, modOn: false, mod: "", exact: "", weight: 1 };
  if (entry) {
    for (const s of entry.shares) {
      const v = values[s.memberId];
      if (!v) continue;
      v.on = true;
      if (mode === "equal" && s.input) { v.modOn = true; v.mod = amountText(s.input, decs); }
      if (mode === "exact") v.exact = amountText(s.amount, decs);
      if (mode === "shares") v.weight = s.input || 1;
    }
  }
  let version = entry ? entry.version : null;

  openSheet(editing ? t("editExpense") : t("newExpense"), (ctx) => {
    const amountIn = h("input", { class: "amount-input num", type: "text", inputmode: "decimal", placeholder: amountText(0, decs), value: entry ? amountText(entry.amount, decs) : "", "aria-label": t("amount"), autocomplete: "off" });
    const descIn = h("input", { type: "text", maxlength: "100", placeholder: t("descriptionPh"), value: entry ? entry.description : "", "aria-label": t("description"), autocomplete: "off" });
    const payerSel = h("select", { "aria-label": t("paidBy") }, active.map((m) => h("option", { value: m.id, selected: entry ? entry.payerId === m.id : m.id === (G.meMemberId || active[0].id) }, m.name)));
    const dateIn = h("input", { type: "date", value: entry ? entry.date : todayStr(), "aria-label": t("date") });
    const catSel = h("select", { "aria-label": t("category") }, h("option", { value: "" }, t("noCategory")),
      JS_CATEGORIES.map((c) => h("option", { value: c, selected: entry && entry.category === c }, `${CAT_EMOJI[c]} ${t("cat_" + c)}`)));
    const noteIn = h("textarea", { maxlength: "500", placeholder: t("optional"), "aria-label": t("note") }, entry ? entry.note || "" : "");
    const seg = h("div", { class: "seg" });
    const rows = h("div", { class: "card flush" });
    const status = h("div", { class: "status-line hidden" });
    const conflictBox = h("div", { class: "hidden" });
    const saveBtn = h("button", { class: "btn primary grow", onclick: save }, editing ? t("save") : t("add"));

    // Last valid form state, kept up to date by update().
    let lastShares = null, parts = [], amount = null, conflictVersion = null;

    const modes = [["equal", t("splitEqual")], ["exact", t("splitExact")], ["shares", t("splitShares")]];
    function drawSeg() {
      seg.replaceChildren(...modes.map(([k, label]) => h("button", { class: mode === k ? "on" : "", onclick: () => {
        if (mode === k) return;
        // Switching to exact amounts: start from the shares computed so far.
        if (k === "exact" && lastShares) {
          for (const m of active) values[m.id].exact = "";
          for (const s of lastShares) values[s.memberId].exact = amountText(s.amount, decs);
        }
        mode = k;
        drawSeg(); drawRows(); update();
      } }, label)));
    }

    const shareEls = {};
    function drawRows() {
      rows.replaceChildren(...active.map((m) => {
        const v = values[m.id];
        const cb = h("input", { type: "checkbox", checked: v.on, "aria-label": t("includeName", { name: m.name }) });
        cb.addEventListener("change", () => { v.on = cb.checked; drawRows(); update(); });
        const share = h("div", { class: "share num" });
        shareEls[m.id] = share;
        let control = null;
        if (mode === "equal") {
          if (v.on) {
            const modIn = h("input", { class: "mini-input", type: "text", inputmode: "decimal", placeholder: "±0", value: v.mod, "aria-label": t("extraFor", { name: m.name }) });
            modIn.addEventListener("input", () => { v.mod = modIn.value; update(); });
            control = h("div", { class: "row", style: "gap:6px" },
              v.modOn ? modIn : null,
              h("button", { class: "mod-btn" + (v.modOn ? " on" : ""), title: t("modifierTitle"), "aria-label": t("modifierFor", { name: m.name }), onclick: () => {
                v.modOn = !v.modOn; if (!v.modOn) v.mod = ""; drawRows(); update();
                if (v.modOn) setTimeout(() => rows.querySelector(`[aria-label="${CSS.escape(t("extraFor", { name: m.name }))}"]`)?.focus(), 0);
              } }, "±"));
          }
        } else if (mode === "exact") {
          const ex = h("input", { class: "mini-input", type: "text", inputmode: "decimal", placeholder: amountText(0, decs), value: v.exact, "aria-label": t("shareOf", { name: m.name }) });
          ex.addEventListener("input", () => { v.exact = ex.value; v.on = ex.value.trim() !== ""; cb.checked = v.on; update(); });
          control = ex;
        } else if (v.on) {
          const num = h("span", null, String(v.weight));
          control = h("div", { class: "stepper" },
            h("button", { "aria-label": t("less"), onclick: () => { v.weight = Math.max(1, v.weight - 1); num.textContent = v.weight; update(); } }, "−"),
            num,
            h("button", { "aria-label": t("more"), onclick: () => { v.weight = Math.min(100, v.weight + 1); num.textContent = v.weight; update(); } }, "+"));
        }
        return h("div", { class: "split-row" },
          mode === "exact" ? null : cb,
          h("div", { class: "grow ellipsis", style: "font-weight:600" + (v.on ? "" : ";opacity:.5") }, m.name),
          control,
          mode === "exact" ? null : share);
      }));
    }

    function update() {
      lastShares = null;
      parts = [];
      for (const el of Object.values(shareEls)) el.textContent = "";
      amount = parseAmount(amountIn.value, decs);
      let bad = null;
      for (const m of active) {
        const v = values[m.id];
        if (mode === "exact") {
          if (v.exact.trim() === "") continue;
          const x = parseAmount(v.exact, decs);
          if (x == null) { bad = t("badAmountFor", { name: m.name }); continue; }
          parts.push({ memberId: m.id, value: x });
        } else if (v.on) {
          let value = mode === "shares" ? v.weight : 0;
          if (mode === "equal" && v.modOn && v.mod.trim()) {
            const neg = v.mod.trim().startsWith("-");
            const x = parseAmount(v.mod.trim().replace(/^[-+]/, ""), decs);
            if (x == null) { bad = t("badExtraFor", { name: m.name }); } else value = neg ? -x : x;
          }
          parts.push({ memberId: m.id, value });
        }
      }
      let msg = null, ok = false;
      if (bad) msg = bad;
      else if (!amount) msg = t("enterAmount");
      else if (!parts.length) msg = mode === "exact" ? t("enterShares") : t("pickOne");
      else if (mode === "exact") {
        const sum = parts.reduce((a, p) => a + p.value, 0);
        if (sum < amount) msg = t("missingAmt", { amt: money(amount - sum, cur()) });
        else if (sum > amount) msg = t("overAmt", { amt: money(sum - amount, cur()) });
      }
      if (!msg) {
        try {
          lastShares = computeShares(amount, mode, parts);
          for (const s of lastShares) if (shareEls[s.memberId]) shareEls[s.memberId].textContent = money(s.amount, cur());
          ok = true;
          msg = mode === "exact" ? t("sharesOk") : `${t("people", { n: parts.length })} · ${money(amount, cur())}`;
        } catch (e) {
          msg = { MODIFIERS_EXCEED_TOTAL: t("modifiersExceed"), NEGATIVE_SHARE: t("negativeShare") }[e.message] || t("badSplit");
        }
      }
      status.textContent = msg;
      status.className = "status-line " + (ok ? "ok" : amount ? "bad" : "");
      saveBtn.disabled = !ok || !descIn.value.trim();
    }
    amountIn.addEventListener("input", update);
    descIn.addEventListener("input", update);

    async function save(force) {
      if (!lastShares) return;
      saveBtn.disabled = true;
      const body = {
        type: "expense", description: descIn.value.trim(), amount, date: dateIn.value || todayStr(),
        payerId: payerSel.value, splitMode: mode, parts, category: catSel.value || null, note: noteIn.value.trim() || null,
      };
      try {
        if (editing) await api("PATCH", `/groups/${G.group.id}/entries/${entry.id}`, { ...body, version: force === true ? conflictVersion : version });
        else await api("POST", `/groups/${G.group.id}/entries`, body);
        await groupCtx.reload();
        ctx.close();
        toast(editing ? t("expenseUpdated") : t("expenseAdded"));
      } catch (e) {
        saveBtn.disabled = false;
        if (e.code === "VERSION_CONFLICT") {
          const c = e.details.current;
          conflictVersion = c.version;
          conflictBox.className = "card stack";
          conflictBox.style.background = "var(--warn-soft)";
          conflictBox.replaceChildren(
            h("div", { style: "font-weight:650;color:var(--warn)" }, t("conflictTitle")),
            h("p", { class: "small", style: "color:var(--warn)" }, t("conflictText", {
              desc: c.description, amt: money(c.amount, cur()), payer: memberName(c.payerId),
              myDesc: body.description, myAmt: money(body.amount, cur()),
            })),
            h("div", { class: "row" },
              h("button", { class: "btn small grow", onclick: async () => { await groupCtx.reload(); ctx.close(); } }, t("keepTheirs")),
              h("button", { class: "btn small primary grow", onclick: () => save(true) }, t("saveMine"))));
        } else toast(e.message);
      }
    }

    async function del() {
      if (!await confirmSheet(t("deleteExpenseQ"), t("restoreExpenseHint"), t("deleteBtn"))) return;
      try { await api("DELETE", `/groups/${G.group.id}/entries/${entry.id}`); await groupCtx.reload(); closeSheet(); toast(t("expenseDeleted")); } catch (e) { toast(e.message); }
    }

    drawSeg(); drawRows();
    ctx.body.append(h("div", { class: "stack-lg" },
      conflictBox,
      h("div", { class: "amount-wrap" }, h("span", { class: "cur" }, currencySymbol(cur())), amountIn),
      h("label", { class: "field" }, h("span", null, t("description")), descIn),
      h("label", { class: "field" }, h("span", null, t("paidBy")), payerSel),
      h("div", { class: "stack" }, h("span", { class: "field-label", style: "margin-bottom:0" }, t("split")), seg, rows, status,
        mode === "equal" ? h("p", { class: "hint" }, t("modifierHint")) : null),
      h("details", { open: !!(entry && (entry.note || entry.category || entry.date !== todayStr())) },
        h("summary", null, t("moreDetails")),
        h("div", { class: "stack", style: "margin-top:8px" },
          h("label", { class: "field" }, h("span", null, t("date")), dateIn),
          h("label", { class: "field" }, h("span", null, t("category")), catSel),
          h("label", { class: "field" }, h("span", null, t("note")), noteIn)))));
    ctx.setFoot(h("div", { class: "row" }, editing ? h("button", { class: "btn danger", onclick: del }, t("deleteBtn")) : null, saveBtn));
    update();
    if (!editing) setTimeout(() => amountIn.focus(), 280);
  }, { tall: true });
}

// ── Transfer ("Segna come pagato") ──
function transferSheet({ entry, from, to, amount }) {
  const editing = !!entry;
  const decs = dec();
  const active = G.members.filter((m) => !m.archived || (entry && (entry.payerId === m.id || entry.shares[0].memberId === m.id)));
  const fromId = entry ? entry.payerId : from || G.meMemberId || active[0].id;
  const toId = entry ? entry.shares[0].memberId : to || (active.find((m) => m.id !== fromId) || active[0]).id;
  openSheet(editing ? t("paymentTitle") : t("recordPayment"), (ctx) => {
    const fromSel = h("select", { "aria-label": t("whoPays") }, active.map((m) => h("option", { value: m.id, selected: m.id === fromId }, m.name)));
    const toSel = h("select", { "aria-label": t("whoReceives") }, active.map((m) => h("option", { value: m.id, selected: m.id === toId }, m.name)));
    const amountIn = h("input", { class: "amount-input num", type: "text", inputmode: "decimal", value: entry ? amountText(entry.amount, decs) : amount ? amountText(amount, decs) : "", placeholder: amountText(0, decs), "aria-label": t("amount"), autocomplete: "off" });
    const dateIn = h("input", { type: "date", value: entry ? entry.date : todayStr(), "aria-label": t("date") });
    const noteIn = h("input", { type: "text", maxlength: "500", placeholder: t("transferNotePh"), value: entry ? entry.note || "" : "", "aria-label": t("note") });
    const info = h("div", { class: "status-line hidden" });
    const saveBtn = h("button", { class: "btn primary grow", onclick: save }, editing ? t("save") : t("markAsPaid"));
    function update() {
      const amt = parseAmount(amountIn.value, decs);
      const a = fromSel.value, b = toSel.value;
      saveBtn.disabled = !amt || a === b;
      if (a === b) { info.className = "status-line bad"; info.textContent = t("twoDifferent"); return; }
      if (!amt) { info.className = "status-line hidden"; return; }
      // Same view as the suggested payments, ignoring the entry being edited.
      const others = G.entries.filter((e) => !entry || e.id !== entry.id);
      const { after, kind } = transferPreview(G.members.map((m) => m.id), others, G.group.simplify, a, b, amt);
      info.className = "status-line";
      if (kind === "settled") { info.className = "status-line ok"; info.textContent = t("nowSettled", { a: memberName(a), b: memberName(b) }); }
      else if (kind === "partial") info.textContent = t("partialPayment", { amt: money(after, cur()), b: memberName(b) });
      else if (kind === "flips") { info.className = "status-line bad"; info.textContent = t("debtFlips", { a: memberName(a), b: memberName(b), amt: money(-after, cur()) }); }
      else info.className = "status-line hidden";
    }
    [amountIn, fromSel, toSel].forEach((el) => el.addEventListener("input", update));
    async function save() {
      const amt = parseAmount(amountIn.value, decs);
      if (!amt) return;
      saveBtn.disabled = true;
      const body = { type: "transfer", amount: amt, date: dateIn.value || todayStr(), fromId: fromSel.value, toId: toSel.value, note: noteIn.value.trim() || null };
      try {
        if (editing) await api("PATCH", `/groups/${G.group.id}/entries/${entry.id}`, { ...body, version: entry.version });
        else await api("POST", `/groups/${G.group.id}/entries`, body);
        await groupCtx.reload();
        await closeSheetsThen(() => {});
        toast(t("paymentRecorded"));
      } catch (e) {
        saveBtn.disabled = false;
        toast(e.code === "VERSION_CONFLICT" ? t("transferConflict") : e.message);
      }
    }
    async function del() {
      if (!await confirmSheet(t("deletePaymentQ"), t("restorePaymentHint"), t("deleteBtn"))) return;
      try { await api("DELETE", `/groups/${G.group.id}/entries/${entry.id}`); await groupCtx.reload(); closeSheet(); toast(t("paymentDeleted")); } catch (e) { toast(e.message); }
    }
    ctx.body.append(h("div", { class: "stack-lg" },
      h("div", { class: "amount-wrap" }, h("span", { class: "cur" }, currencySymbol(cur())), amountIn),
      h("label", { class: "field" }, h("span", null, t("whoPays")), fromSel),
      h("label", { class: "field" }, h("span", null, t("toWhom")), toSel),
      info,
      h("label", { class: "field" }, h("span", null, t("date")), dateIn),
      h("label", { class: "field" }, h("span", null, t("note")), noteIn)));
    ctx.setFoot(h("div", { class: "row" }, editing ? h("button", { class: "btn danger", onclick: del }, t("deleteBtn")) : null, saveBtn));
    update();
  });
}

route();
