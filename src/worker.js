// JustSplit Worker: the API, the app shell and the static files under /justsplit.
//
// One deployment answers on every host that routes /justsplit* here.
// Nothing below names a host: links, cookies,
// the same-origin check and link previews all follow the request's own origin.
//
// Bindings (wrangler.jsonc):
//   ASSETS        - the files in public/ (Workers static assets)
//   JUSTSPLIT_DB  - D1 database `justsplit` (schema in schema.sql)
//   JUSTSPLIT_IP_SALT - optional secret mixed into the rate-limit keys, so the
//                   client networks can't be guessed back from the database
//
// Groups are reached through an unguessable link plus a password; the browser
// keeps a device cookie (`jsd`) that maps to per-group sessions in D1. See
// README.md for the full API.

// The money logic is the same module the browser loads; wrangler bundles it.
import {
  JS_MAX_AMOUNT, JS_CATEGORIES, JS_DAY,
  currencyDecimals, minorToInput, computeShares, computeExpiry,
} from "../public/justsplit/domain.js";

function getCookie(request, name) {
  const cookie = request.headers.get("cookie") || "";
  const m = cookie.match(new RegExp("(?:^|;\\s*)" + name + "=([^;]*)"));
  return m ? decodeURIComponent(m[1]) : "";
}

function safeParse(s) { try { return JSON.parse(s); } catch (_) { return null; } }

const JS_BASE = "/justsplit";
const JS_API = "/justsplit/api/v1/";
const JS_COOKIE = "jsd";
const JS_LIFECYCLE = { settledDays: 14, openDays: 60, maxLifetimeDays: 180 };
const JS_GRACE_DAYS = 7;
const JS_MAX_MEMBERS = 50;
const JS_MAX_ENTRIES = 2000;
// Live + soft-deleted entries: keeps create/delete loops from growing a group forever.
const JS_MAX_STORED_ENTRIES = 2 * JS_MAX_ENTRIES;
const JS_MAX_BODY = 100000;
// PBKDF2 cost: ~20k iterations stays well inside the Workers Free CPU budget.
const JS_PBKDF2_ITER = 20000;
const JS_ID_RE = /^[A-Za-z0-9_-]{22}$/;
const JS_SUB_ID_RE = /^[A-Za-z0-9_-]{12}$/;

// Abuse limits, counted per client network (an IPv4 address or an IPv6 /64)
// in D1. The two row budgets charge what requests really cost in D1 rows, so
// no single network can burn the account's daily D1 quota (Free plan: 5M rows
// read, 100k rows written per day, shared by every database on the account).
const JS_LIMITS = {
  create: { max: 10, window: JS_DAY, msg: "tooManyGroups" },
  loginFail: { max: 5, window: 15 * 60000, msg: "tooManyAttempts" }, // per group
  loginFailDay: { max: 50, window: JS_DAY, msg: "tooManyAttempts" },
  rowsRead: { max: 1000000, window: JS_DAY, msg: "tooManyRequests" },
  rowsWritten: { max: 20000, window: JS_DAY, msg: "tooManyRequests" },
};
// Cheap requests (version polling, previews) are not charged: that would cost
// a counter write each, more than the request itself.
const JS_MIN_CHARGED_READS = 20;

const JS_SEC_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
  "Strict-Transport-Security": "max-age=31536000",
};

// API messages: key -> [Italian, English]. Clients pick the language with the
// X-JustSplit-Lang header (or ?lang= for downloads); Italian when absent.
const JS_MSG = {
  nameLength: ["Il nome deve avere tra 1 e 40 caratteri.", "Names must be 1 to 40 characters long."],
  passwordShort: ["La password deve avere almeno 8 caratteri.", "The password must be at least 8 characters long."],
  passwordLong: ["Password troppo lunga.", "The password is too long."],
  badCurrency: ["Valuta non valida.", "Invalid currency."],
  groupNotFound: ["Gruppo non trovato.", "Group not found."],
  groupDisabled: ["Gruppo non disponibile.", "Group unavailable."],
  needPassword: ["Serve la password del gruppo.", "The group password is required."],
  adminOnly: ["Solo l'admin può farlo.", "Only the admin can do this."],
  groupExpired: ["Il gruppo è scaduto.", "The group has expired."],
  badEntryType: ["Tipo di movimento non valido.", "Invalid entry type."],
  badAmount: ["Importo non valido.", "Invalid amount."],
  badDate: ["Data non valida.", "Invalid date."],
  twoDifferent: ["Scegli due persone diverse.", "Choose two different people."],
  descriptionLength: ["La descrizione deve avere tra 1 e 100 caratteri.", "The description must be 1 to 100 characters long."],
  payerMissing: ["Chi ha pagato?", "Who paid?"],
  badCategory: ["Categoria non valida.", "Invalid category."],
  partsMissing: ["Partecipanti mancanti.", "Participants are missing."],
  partUnknown: ["Partecipante sconosciuto.", "Unknown participant."],
  needJson: ["Serve Content-Type: application/json.", "Content-Type must be application/json."],
  tooLarge: ["Richiesta troppo grande.", "Request too large."],
  badJson: ["JSON non valido.", "Invalid JSON."],
  notConfigured: ["Database non configurato (manca il binding JUSTSPLIT_DB).", "Database not configured (the JUSTSPLIT_DB binding is missing)."],
  badOrigin: ["Origine non consentita.", "Origin not allowed."],
  unknownEndpoint: ["Endpoint sconosciuto.", "Unknown endpoint."],
  groupNameLength: ["Il nome del gruppo deve avere tra 1 e 60 caratteri.", "The group name must be 1 to 60 characters long."],
  membersMissing: ["Aggiungi i partecipanti.", "Add the participants."],
  membersMin: ["Servono almeno due partecipanti.", "At least two participants are needed."],
  membersDuplicate: ["Ci sono due partecipanti con lo stesso nome.", "Two participants have the same name."],
  tooManyGroups: ["Hai creato troppi gruppi oggi. Riprova domani.", "You've created too many groups today. Try again tomorrow."],
  tooManyAttempts: ["Troppi tentativi sbagliati. Riprova tra qualche minuto.", "Too many wrong attempts. Try again in a few minutes."],
  tooManyRequests: ["Troppe richieste da questa rete oggi. Riprova domani.", "Too many requests from this network today. Try again tomorrow."],
  wrongPasswordAdmin: ["Password o link admin non validi.", "Invalid password or admin link."],
  wrongPassword: ["Password sbagliata.", "Wrong password."],
  memberUnknown: ["Membro sconosciuto.", "Unknown member."],
  currencyLocked: ["La valuta si può cambiare solo finché non ci sono movimenti.", "The currency can only be changed while there are no entries."],
  cannotRestore: ["Il gruppo ha superato la durata massima: puoi solo esportarlo.", "The group has passed its maximum lifetime: you can only export it."],
  confirmName: ["Scrivi esattamente il nome del gruppo per confermare.", "Type the exact group name to confirm."],
  nameTaken: ["C'è già qualcuno con questo nome.", "Someone already has this name."],
  memberNotFound: ["Membro non trovato.", "Member not found."],
  balanceNotZero: ["Si può archiviare solo chi è in pari.", "Only members who are settled up can be archived."],
  memberInUse: ["Compare in qualche movimento: puoi solo archiviarlo.", "They appear in some entries: you can only archive them."],
  entryNotFound: ["Movimento non trovato.", "Entry not found."],
  entryDeleted: ["Questo movimento è stato cancellato.", "This entry has been deleted."],
  versionConflict: ["Qualcuno ha modificato questo movimento nel frattempo.", "Someone changed this entry in the meantime."],
  quotaExceeded: ["Il servizio ha raggiunto il limite di oggi, riprova dopo la mezzanotte UTC.", "The service has reached today's limit, try again after midnight UTC."],
  internal: ["Errore interno, riprova.", "Internal error, please try again."],
  maxMembers: [`Massimo ${JS_MAX_MEMBERS} partecipanti.`, `At most ${JS_MAX_MEMBERS} participants.`],
  maxEntries: [`Massimo ${JS_MAX_ENTRIES} movimenti per gruppo.`, `At most ${JS_MAX_ENTRIES} entries per group.`],
  split_MODIFIERS_EXCEED_TOTAL: ["Le aggiunte superano il totale.", "The extras exceed the total."],
  split_NEGATIVE_SHARE: ["Una quota risulterebbe negativa.", "A share would be negative."],
  split_EXACT_SUM_MISMATCH: ["La somma delle quote non coincide con il totale.", "The shares don't add up to the total."],
  split_BAD_WEIGHT: ["Le quote devono essere numeri interi da 1 a 100.", "Shares must be whole numbers from 1 to 100."],
  split_NO_PARTICIPANTS: ["Scegli almeno un partecipante.", "Pick at least one participant."],
  split_DUPLICATE_PARTICIPANT: ["Partecipante ripetuto.", "Duplicate participant."],
  badSplit: ["Divisione non valida.", "Invalid split."],
};
const jsLang = (request, url) => (request.headers.get("x-justsplit-lang") || url.searchParams.get("lang")) === "en" ? "en" : "it";
const jsMsg = (lang, key) => (JS_MSG[key] ? JS_MSG[key][lang === "en" ? 1 : 0] : key);

class JsHttpError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}
const jsFail = (status, code, message, details) => { throw new JsHttpError(status, code, message, details); };

function jsJson(obj, status = 200, extra = {}) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...JS_SEC_HEADERS, ...extra },
  });
}
const jsWithCookie = (device) => (device.cookie ? { "Set-Cookie": device.cookie } : {});

// ── Crypto helpers ──
function jsB64(bytes) {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}
const jsB64url = (bytes) => jsB64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const jsFromB64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const jsRandom = (nBytes) => jsB64url(crypto.getRandomValues(new Uint8Array(nBytes)));
async function jsSha256(text) {
  return jsB64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))));
}
async function jsPbkdf2(password, salt, iterations) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, key, 256);
  return jsB64(new Uint8Array(bits));
}
function jsSafeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
async function jsHashPassword(pw) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return { hash: await jsPbkdf2(pw, salt, JS_PBKDF2_ITER), salt: jsB64(salt), iter: JS_PBKDF2_ITER };
}

// ── Input validation ──
const jsNormPassword = (p) => String(p == null ? "" : p).normalize("NFC").trim();
const jsCleanText = (s) => String(s == null ? "" : s).normalize("NFC").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
const jsNameNorm = (n) => n.toLocaleLowerCase("it");

function jsCheckName(raw) {
  const name = jsCleanText(raw);
  if (name.length < 1 || name.length > 40) jsFail(400, "VALIDATION_ERROR", "nameLength");
  return name;
}
function jsCheckGroupName(raw) {
  const name = jsCleanText(raw);
  if (name.length < 1 || name.length > 60) jsFail(400, "VALIDATION_ERROR", "groupNameLength");
  return name;
}
function jsCheckPassword(raw) {
  const pw = jsNormPassword(raw);
  if (pw.length < 8) jsFail(400, "VALIDATION_ERROR", "passwordShort");
  if (pw.length > 200) jsFail(400, "VALIDATION_ERROR", "passwordLong");
  return pw;
}
function jsCheckCurrency(raw) {
  const c = String(raw || "").toUpperCase();
  if (!/^[A-Z]{3}$/.test(c)) jsFail(400, "VALIDATION_ERROR", "badCurrency");
  try { new Intl.NumberFormat("it", { style: "currency", currency: c }); } catch (_) { jsFail(400, "VALIDATION_ERROR", "badCurrency"); }
  return c;
}

// ── D1 metering ──
// Wraps the D1 binding and tallies the rows each request reads and writes, so
// the row budgets charge real cost. Falls back to rows returned / changed when
// the driver reports no row counts (the local SQLite shim).
function jsMetered(db) {
  const meter = { read: 0, written: 0 };
  const tally = (r) => {
    const m = (r && r.meta) || {};
    meter.read += Number.isFinite(m.rows_read) ? m.rows_read : (r && r.results ? r.results.length : 0);
    meter.written += Number.isFinite(m.rows_written) ? m.rows_written : (m.changes || 0);
    return r;
  };
  const wrap = (stmt) => ({
    stmt,
    bind: (...args) => wrap(stmt.bind(...args)),
    all: async () => tally(await stmt.all()),
    run: async () => tally(await stmt.run()),
    first: async () => (tally(await stmt.all()).results[0] ?? null),
  });
  return {
    meter,
    prepare: (sql) => wrap(db.prepare(sql)),
    batch: async (stmts) => (await db.batch(stmts.map((s) => s.stmt))).map(tally),
  };
}

// ── Rate limits (D1 counters keyed by a daily hash of the network) ──
// The client network: the IPv4 address, or the /64 prefix of an IPv6 address
// (a single subscriber usually holds a whole /64).
function jsNetwork(request) {
  const ip = (request.headers.get("cf-connecting-ip") || "local").toLowerCase();
  const v4 = ip.match(/(?:^|:)(\d{1,3}(?:\.\d{1,3}){3})$/); // plain or IPv4-mapped
  if (v4) return v4[1];
  if (!ip.includes(":")) return ip;
  const [head, tail = ""] = ip.split("::");
  const h = head ? head.split(":") : [], t = tail ? tail.split(":") : [];
  const groups = [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill("0"), ...t];
  return groups.slice(0, 4).map((x) => x.replace(/^0+(?=.)/, "")).join(":") + "::/64";
}
// A counter of limit `name` for this request's network and the current window.
async function jsSlot(c, name, scope = name) {
  const rule = JS_LIMITS[name];
  const day = new Date(c.now).toISOString().slice(0, 10);
  return { rule, key: await jsSha256(`${c.salt}justsplit|${scope}|${day}|${c.net}`), start: c.now - (c.now % rule.window) };
}
// 429 as soon as one of the counters has reached its limit. The reads are
// separate from the check so the request prelude can batch them with others.
const jsSlotStmt = (db, s) =>
  db.prepare("SELECT count FROM rate_counters WHERE key = ?1 AND window_start = ?2").bind(s.key, s.start);
function jsCheckSlots(slots, rows) {
  slots.forEach((s, i) => {
    const row = rows[i].results[0];
    if (row && row.count >= s.rule.max) jsFail(429, "RATE_LIMITED", s.rule.msg);
  });
}
async function jsEnforce(db, ...slots) {
  jsCheckSlots(slots, await db.batch(slots.map((s) => jsSlotStmt(db, s))));
}
const jsSpendStmt = (db, slot, n = 1) => db.prepare(
  "INSERT INTO rate_counters (key, window_start, count) VALUES (?1, ?2, ?3) " +
  "ON CONFLICT (key, window_start) DO UPDATE SET count = count + ?3"
).bind(slot.key, slot.start, n);

// Charge the request's D1 rows to its network's daily budgets (after the response).
async function jsChargeBudgets(raw, c) {
  const { read, written } = c.db.meter;
  const stmts = [];
  if (read >= JS_MIN_CHARGED_READS) stmts.push(jsSpendStmt(raw, c.budget.read, read));
  if (written > 0) stmts.push(jsSpendStmt(raw, c.budget.written, written));
  if (!stmts.length) return;
  try { await raw.batch(stmts); } catch (e) { console.log("justsplit budget failed", e && e.message); }
}

// ── Devices and sessions ──
function jsDeviceToken(request) {
  const auth = request.headers.get("authorization") || "";
  if (auth.startsWith("Bearer ")) return auth.slice(7).trim();
  return getCookie(request, JS_COOKIE);
}
// SHA-256 of the request's device token, or "" when it carries none.
async function jsDeviceHash(request) {
  const token = jsDeviceToken(request);
  return token && token.length <= 100 ? jsSha256(token) : "";
}
async function jsGetDevice(c) {
  const hash = await jsDeviceHash(c.request);
  if (!hash) return null;
  return jsTouchDevice(c, await c.db.prepare("SELECT id, last_seen_at FROM devices WHERE token_hash = ?1").bind(hash).first());
}
// A device row as the request's device, its last-seen refreshed once a day.
async function jsTouchDevice({ db, now }, row) {
  if (!row) return null;
  if (now - row.last_seen_at > JS_DAY) {
    await db.prepare("UPDATE devices SET last_seen_at = ?1 WHERE id = ?2").bind(now, row.id).run();
  }
  return { id: row.id };
}
async function jsGetOrCreateDevice(c) {
  const existing = await jsGetDevice(c);
  if (existing) return existing;
  const token = jsRandom(32);
  const id = jsRandom(9);
  await c.db.prepare("INSERT INTO devices (id, token_hash, created_at, last_seen_at) VALUES (?1, ?2, ?3, ?3)")
    .bind(id, await jsSha256(token), c.now).run();
  return { id, cookie: `${JS_COOKIE}=${token}; Path=${JS_BASE}; Max-Age=34560000; HttpOnly; Secure; SameSite=Lax` };
}

// Load a group, applying lazy expiry / deletion. Returns null if gone.
async function jsLoadGroup(db, id, now) {
  if (!JS_ID_RE.test(id)) return null;
  return jsSettleGroup(db, await db.prepare("SELECT * FROM groups WHERE id = ?1").bind(id).first(), now);
}
// Lazy expiry / deletion on a loaded group row. Returns null if gone.
async function jsSettleGroup(db, g, now) {
  if (!g) return null;
  if (g.status === "active" && now > g.expires_at) {
    await db.prepare("UPDATE groups SET status = 'expired', expired_at = expires_at WHERE id = ?1 AND status = 'active'").bind(g.id).run();
    g.status = "expired";
    g.expired_at = g.expires_at;
  }
  if (g.status === "expired" && now > g.expired_at + JS_GRACE_DAYS * JS_DAY) {
    await db.prepare("DELETE FROM groups WHERE id = ?1").bind(g.id).run();
    return null;
  }
  return g;
}
async function jsLoadLiveGroup(c) {
  return jsLiveGroup(await jsLoadGroup(c.db, c.params.gid, c.now));
}
function jsLiveGroup(g) {
  if (!g) jsFail(404, "NOT_FOUND", "groupNotFound");
  if (g.status === "disabled") jsFail(403, "GROUP_DISABLED", "groupDisabled");
  return g;
}

const jsMaxExpiry = (g) => g.created_at + JS_LIFECYCLE.maxLifetimeDays * JS_DAY;
const jsCanRestore = (g, now) => g.status === "expired" && (JS_LIFECYCLE.maxLifetimeDays === 0 || now < jsMaxExpiry(g));

// The reads that authenticate a request against the route's group: the
// group, the device and its session, in one batch with the rate checks.
async function jsAuthStmts(c) {
  const hash = await jsDeviceHash(c.request);
  return [
    c.db.prepare("SELECT * FROM groups WHERE id = ?1").bind(c.params.gid),
    c.db.prepare("SELECT id, last_seen_at FROM devices WHERE token_hash = ?1").bind(hash),
    c.db.prepare(
      "SELECT s.role, s.password_version, s.me_member_id FROM sessions s JOIN devices d ON d.id = s.device_id WHERE d.token_hash = ?1 AND s.group_id = ?2"
    ).bind(hash, c.params.gid),
  ];
}

// Authenticate the device against the route's group, from jsAuthStmts' results.
async function jsAuth(c, opts, [groupRes, deviceRes, sessionRes]) {
  const group = jsLiveGroup(await jsSettleGroup(c.db, groupRes.results[0] ?? null, c.now));
  const device = await jsTouchDevice(c, deviceRes.results[0] ?? null);
  const session = device ? sessionRes.results[0] ?? null : null;
  if (!session || session.password_version !== group.password_version) {
    jsFail(401, "UNAUTHORIZED", "needPassword");
  }
  if (opts.access === "admin" && session.role !== "admin") jsFail(403, "FORBIDDEN", "adminOnly");
  if (group.status === "expired" && !opts.expired) {
    jsFail(410, "GROUP_EXPIRED", "groupExpired", {
      admin: session.role === "admin",
      canRestore: jsCanRestore(group, c.now),
      deleteAt: group.expired_at + JS_GRACE_DAYS * JS_DAY,
    });
  }
  return { group, device, session, actor: session.me_member_id };
}

// ── Balances and lifecycle ──
// Per-member balances straight from SQL (paid - owed), including archived.
async function jsBalancesSql(db, gid) {
  const [paid, owed, mem] = await db.batch([
    db.prepare("SELECT payer_id AS m, SUM(amount) AS v FROM entries WHERE group_id = ?1 AND deleted_at IS NULL GROUP BY payer_id").bind(gid),
    db.prepare("SELECT s.member_id AS m, SUM(s.share_amount) AS v FROM entries e JOIN entry_shares s ON s.entry_id = e.id WHERE e.group_id = ?1 AND e.deleted_at IS NULL GROUP BY s.member_id").bind(gid),
    db.prepare("SELECT id FROM members WHERE group_id = ?1").bind(gid),
  ]);
  const bal = {};
  for (const r of mem.results) bal[r.id] = 0;
  for (const r of paid.results) bal[r.m] = (bal[r.m] || 0) + r.v;
  for (const r of owed.results) bal[r.m] = (bal[r.m] || 0) - r.v;
  return bal;
}
// One member's balance as a statement ({ v }, no row if not a member). Reads
// only that member's shares, unlike jsBalancesSql.
const jsMemberBalanceStmt = (db, gid, mid) => db.prepare(
  "SELECT (SELECT COALESCE(SUM(amount), 0) FROM entries WHERE group_id = ?1 AND payer_id = ?2 AND deleted_at IS NULL) - " +
  "(SELECT COALESCE(SUM(s.share_amount), 0) FROM entry_shares s JOIN entries e ON e.id = s.entry_id " +
  "WHERE s.member_id = ?2 AND e.group_id = ?1 AND e.deleted_at IS NULL) AS v " +
  "WHERE EXISTS (SELECT 1 FROM members WHERE id = ?2 AND group_id = ?1)"
).bind(gid, mid);

// After any write: bump the group version, refresh expiry and activity. Only
// entry writes can move balances; the rest keep the stored open_balances flag.
async function jsAfterWrite(c, { balancesChanged = false, activity = true } = {}) {
  const { db, group, now } = c;
  const open = balancesChanged
    ? Object.values(await jsBalancesSql(db, group.id)).some((v) => v !== 0)
    : !!group.open_balances;
  const last = activity ? now : group.last_activity_at;
  const expires = computeExpiry({ ...JS_LIFECYCLE, openBalances: open, lastActivityAt: last, createdAt: group.created_at });
  const row = await db.prepare(
    "UPDATE groups SET version = version + 1, open_balances = ?1, last_activity_at = ?2, expires_at = ?3 WHERE id = ?4 RETURNING version"
  ).bind(open ? 1 : 0, last, expires, group.id).first();
  return { version: row ? row.version : group.version + 1, expiresAt: expires };
}

const jsAudit = (c, action, targetId, before, after) => c.db.prepare(
  "INSERT INTO audit_log (group_id, actor_member_id, action, target_id, before_json, after_json, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)"
).bind(c.group.id, c.actor || null, action, targetId || null,
  before == null ? null : JSON.stringify(before), after == null ? null : JSON.stringify(after), c.now);

// Housekeeping: hourly from the cron trigger, and after a group is created.
// Index-backed only.
async function jsSweep(db, now) {
  try {
    await db.batch([
      db.prepare("UPDATE groups SET status = 'expired', expired_at = expires_at WHERE status = 'active' AND expires_at < ?1").bind(now),
      db.prepare("DELETE FROM groups WHERE id IN (SELECT id FROM groups WHERE status = 'expired' AND expired_at < ?1 LIMIT 25)").bind(now - JS_GRACE_DAYS * JS_DAY),
      db.prepare("DELETE FROM rate_counters WHERE window_start < ?1").bind(now - 2 * JS_DAY),
      db.prepare("DELETE FROM devices WHERE id IN (SELECT id FROM devices WHERE last_seen_at < ?1 AND NOT EXISTS (SELECT 1 FROM sessions WHERE device_id = devices.id) LIMIT 100)").bind(now - 400 * JS_DAY),
    ]);
  } catch (e) {
    console.log("justsplit sweep failed", e && e.message);
  }
}

// ── Serialization ──
function jsGroupJson(g, now) {
  return {
    id: g.id,
    name: g.name,
    currency: g.currency,
    simplify: !!g.simplify,
    status: g.status,
    version: g.version,
    createdAt: g.created_at,
    lastActivityAt: g.last_activity_at,
    expiresAt: g.expires_at,
    maxExpiresAt: JS_LIFECYCLE.maxLifetimeDays ? jsMaxExpiry(g) : null,
    canRestore: jsCanRestore(g, now),
  };
}

const jsMembersStmt = (db, gid) =>
  db.prepare("SELECT id, name, archived, sort_order FROM members WHERE group_id = ?1 ORDER BY sort_order").bind(gid);
async function jsLoadMembers(db, gid) {
  return (await jsMembersStmt(db, gid).all()).results;
}

const jsEntryStmts = (db, gid) => [
  db.prepare("SELECT e.* FROM entries e WHERE e.group_id = ?1 AND e.deleted_at IS NULL ORDER BY e.date DESC, e.created_at DESC").bind(gid),
  db.prepare("SELECT s.entry_id, s.member_id, s.input_value, s.share_amount FROM entries e JOIN entry_shares s ON s.entry_id = e.id WHERE e.group_id = ?1 AND e.deleted_at IS NULL").bind(gid),
];
async function jsLoadEntries(db, gid) {
  const [ent, sh] = await db.batch(jsEntryStmts(db, gid));
  return jsEntriesJson(ent, sh);
}
function jsEntriesJson(ent, sh) {
  const byEntry = new Map();
  for (const s of sh.results) {
    if (!byEntry.has(s.entry_id)) byEntry.set(s.entry_id, []);
    byEntry.get(s.entry_id).push(jsShareJson(s));
  }
  return ent.results.map((e) => jsEntryJson(e, byEntry.get(e.id) || []));
}

const jsShareJson = (s) => ({ memberId: s.member_id, input: s.input_value, amount: s.share_amount });
function jsEntryJson(e, shares) {
  return {
    id: e.id,
    type: e.type,
    description: e.description,
    amount: e.amount,
    date: e.date,
    payerId: e.payer_id,
    splitMode: e.split_mode,
    category: e.category,
    note: e.note,
    version: e.version,
    deleted: e.deleted_at != null,
    createdAt: e.created_at,
    updatedAt: e.updated_at,
    shares,
  };
}

const jsEntrySummary = (e) => e.type === "transfer"
  ? { type: "transfer", amount: e.amount, from: e.payerId, to: e.shares[0] && e.shares[0].memberId }
  : { type: "expense", description: e.description, amount: e.amount, payer: e.payerId };

// ── Validation of an entry body ──
function jsIsDate(s) {
  if (typeof s !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(s + "T00:00:00Z");
  return !isNaN(d) && d.toISOString().slice(0, 10) === s;
}

function jsParseEntry(body, members) {
  const byId = new Map(members.map((m) => [m.id, m]));
  const type = body.type === "transfer" ? "transfer" : body.type === "expense" ? "expense" : null;
  if (!type) jsFail(400, "VALIDATION_ERROR", "badEntryType");
  const amount = body.amount;
  if (!Number.isSafeInteger(amount) || amount <= 0 || amount > JS_MAX_AMOUNT) jsFail(400, "VALIDATION_ERROR", "badAmount");
  if (!jsIsDate(body.date)) jsFail(400, "VALIDATION_ERROR", "badDate");
  const note = jsCleanText(body.note).slice(0, 500) || null;
  if (type === "transfer") {
    const from = byId.get(body.fromId), to = byId.get(body.toId);
    if (!from || !to || from.id === to.id) jsFail(400, "VALIDATION_ERROR", "twoDifferent");
    return {
      type, description: "", amount, date: body.date, payerId: from.id, splitMode: "exact", category: null, note,
      shares: [{ memberId: to.id, input: amount, amount }],
    };
  }
  const description = jsCleanText(body.description);
  if (description.length < 1 || description.length > 100) jsFail(400, "VALIDATION_ERROR", "descriptionLength");
  if (!byId.has(body.payerId)) jsFail(400, "VALIDATION_ERROR", "payerMissing");
  const category = body.category == null || body.category === "" ? null : String(body.category);
  if (category && !JS_CATEGORIES.includes(category)) jsFail(400, "VALIDATION_ERROR", "badCategory");
  const mode = body.splitMode;
  if (!Array.isArray(body.parts)) jsFail(400, "VALIDATION_ERROR", "partsMissing");
  const parts = body.parts.map((p) => {
    if (!p || !byId.has(p.memberId)) jsFail(400, "VALIDATION_ERROR", "partUnknown");
    return { memberId: p.memberId, value: p.value == null ? (mode === "shares" ? 1 : 0) : p.value };
  });
  parts.sort((a, b) => byId.get(a.memberId).sort_order - byId.get(b.memberId).sort_order);
  let shares;
  try {
    shares = computeShares(amount, mode, parts);
  } catch (e) {
    const key = "split_" + e.message;
    jsFail(400, "VALIDATION_ERROR", key in JS_MSG ? key : "badSplit", { reason: e.message });
  }
  return {
    type, description, amount, date: body.date, payerId: body.payerId, splitMode: mode, category, note,
    shares: shares.map((s, i) => ({ memberId: s.memberId, input: parts[i].value, amount: s.amount })),
  };
}

const jsShareStmts = (db, entryId, shares) => shares.map((s) => db.prepare(
  "INSERT INTO entry_shares (entry_id, member_id, input_value, share_amount) VALUES (?1, ?2, ?3, ?4)"
).bind(entryId, s.memberId, s.input, s.amount));

// Body of a write request: a JSON object of at most JS_MAX_BODY characters
// (Content-Type is checked once, by the router).
async function jsReadJson(request) {
  if (Number(request.headers.get("content-length")) > JS_MAX_BODY) jsFail(413, "VALIDATION_ERROR", "tooLarge");
  const text = await request.text();
  if (text.length > JS_MAX_BODY) jsFail(413, "VALIDATION_ERROR", "tooLarge");
  try {
    const v = JSON.parse(text || "{}");
    if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error();
    return v;
  } catch (_) {
    jsFail(400, "VALIDATION_ERROR", "badJson");
  }
}

// ── CSV export ──
// Quotes when needed, and defuses cells that spreadsheet apps would run as a
// formula (=, +, -, @, tab, CR at the start: "CSV injection").
function jsCsvCell(v, sep) {
  let s = v == null ? "" : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /["\n\r]/.test(s) || s.includes(sep) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

const JS_CATEGORY_EN = { cibo: "food", drink: "drinks", spesa: "groceries", trasporti: "transport", alloggio: "accommodation", svago: "fun", altro: "other" };
const JS_CSV = {
  it: {
    sep: ";", decimal: ",", file: "gruppo", expense: "Spesa", transfer: "Trasferimento", category: (c) => c,
    head: ["Data", "Tipo", "Descrizione", "Categoria", "Pagato da", "Importo", "Valuta", "Nota"],
  },
  en: {
    sep: ",", decimal: ".", file: "group", expense: "Expense", transfer: "Transfer", category: (c) => JS_CATEGORY_EN[c] || c,
    head: ["Date", "Type", "Description", "Category", "Paid by", "Amount", "Currency", "Note"],
  },
};

// ── API handlers ──
// Each gets the request context `c`: { request, url, lang, now, net, db, params,
// body } plus, on routes that need a session, { group, device, session, actor }.

// GET /me/groups — the groups this device can open, with my balance.
async function jsApiMyGroups(c) {
  const { db, now } = c;
  const device = await jsGetDevice(c);
  if (!device) return jsJson({ groups: [] });
  const { results } = await db.prepare(
    "SELECT g.id, g.name, g.currency, g.status, g.expires_at, g.expired_at, s.role, s.me_member_id " +
    "FROM sessions s JOIN groups g ON g.id = s.group_id " +
    "WHERE s.device_id = ?1 AND s.password_version = g.password_version AND g.status != 'disabled' " +
    "ORDER BY g.last_activity_at DESC"
  ).bind(device.id).all();
  const groups = results
    .map((g) => ({ ...g, expired: g.status === "expired" || now > g.expires_at }))
    .filter((g) => !g.expired || now <= (g.expired_at || g.expires_at) + JS_GRACE_DAYS * JS_DAY);
  const mine = groups.filter((g) => g.me_member_id && !g.expired);
  const rows = mine.length ? await db.batch(mine.map((g) => jsMemberBalanceStmt(db, g.id, g.me_member_id))) : [];
  const myBalance = new Map(mine.map((g, i) => [g.id, rows[i].results.length ? rows[i].results[0].v : null]));
  return jsJson({
    groups: groups.map((g) => ({
      id: g.id, name: g.name, currency: g.currency, status: g.expired ? "expired" : "active",
      expiresAt: g.expires_at, role: g.role, myBalance: myBalance.get(g.id) ?? null,
    })),
  });
}

// POST /groups — create
async function jsApiCreateGroup(c) {
  const { db, body, now } = c;
  const name = jsCheckGroupName(body.name);
  const currency = jsCheckCurrency(body.currency);
  const password = jsCheckPassword(body.password);
  if (!Array.isArray(body.members)) jsFail(400, "VALIDATION_ERROR", "membersMissing");
  const names = body.members.map(jsCheckName);
  if (names.length < 2) jsFail(400, "VALIDATION_ERROR", "membersMin");
  if (names.length > JS_MAX_MEMBERS) jsFail(422, "LIMIT_REACHED", "maxMembers");
  const norms = names.map(jsNameNorm);
  if (new Set(norms).size !== norms.length) jsFail(400, "VALIDATION_ERROR", "membersDuplicate");
  const meIndex = Number.isInteger(body.meIndex) && body.meIndex >= 0 && body.meIndex < names.length ? body.meIndex : null;

  const limit = await jsSlot(c, "create");
  await jsEnforce(db, limit);

  const gid = jsRandom(16);
  const adminToken = jsRandom(16);
  const pw = await jsHashPassword(password);
  const device = await jsGetOrCreateDevice(c);
  const memberIds = names.map(() => jsRandom(9));
  const me = meIndex == null ? null : memberIds[meIndex];
  const expires = computeExpiry({ ...JS_LIFECYCLE, openBalances: false, lastActivityAt: now, createdAt: now });
  await db.batch([
    db.prepare(
      "INSERT INTO groups (id, name, currency, password_hash, password_salt, password_iter, admin_token_hash, created_at, last_activity_at, expires_at) " +
      "VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8, ?9)"
    ).bind(gid, name, currency, pw.hash, pw.salt, pw.iter, await jsSha256(adminToken), now, expires),
    ...names.map((n, i) => db.prepare(
      "INSERT INTO members (id, group_id, name, name_norm, sort_order, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)"
    ).bind(memberIds[i], gid, n, norms[i], i, now)),
    db.prepare(
      "INSERT INTO sessions (device_id, group_id, role, password_version, me_member_id, created_at) VALUES (?1, ?2, 'admin', 1, ?3, ?4)"
    ).bind(device.id, gid, me, now),
    jsAudit({ ...c, group: { id: gid }, actor: me }, "group.create", gid, null, { name }),
    jsSpendStmt(db, limit),
  ]);
  c.sweep = true;
  console.log("justsplit create", gid.slice(0, 6));
  return jsJson({ groupId: gid, adminToken }, 201, jsWithCookie(device));
}

// GET /groups/:gid/preview — public: name and status only
async function jsApiPreview(c) {
  const g = await jsLoadGroup(c.db, c.params.gid, c.now);
  if (!g) jsFail(404, "NOT_FOUND", "groupNotFound");
  if (g.status === "disabled") return jsJson({ status: "disabled" });
  return jsJson({ name: g.name, status: g.status });
}

// POST /groups/:gid/sessions — log in with the password (+ admin token)
async function jsApiLogin(c) {
  const { db, body, now } = c;
  const g = await jsLoadLiveGroup(c);
  const fails = [await jsSlot(c, "loginFail", "login|" + g.id), await jsSlot(c, "loginFailDay")];
  await jsEnforce(db, ...fails);
  const password = jsNormPassword(body.password);
  let ok = password.length > 0 && password.length <= 200 &&
    jsSafeEqual(await jsPbkdf2(password, jsFromB64(g.password_salt), g.password_iter), g.password_hash);
  let role = "member";
  if (ok && body.adminToken) {
    if (jsSafeEqual(await jsSha256(String(body.adminToken)), g.admin_token_hash)) role = "admin";
    else ok = false;
  }
  if (!ok) {
    await db.batch(fails.map((s) => jsSpendStmt(db, s)));
    jsFail(401, "WRONG_PASSWORD", body.adminToken ? "wrongPasswordAdmin" : "wrongPassword");
  }
  const device = await jsGetOrCreateDevice(c);
  const prev = await db.prepare("SELECT role, password_version, me_member_id FROM sessions WHERE device_id = ?1 AND group_id = ?2").bind(device.id, g.id).first();
  if (prev && prev.role === "admin" && prev.password_version === g.password_version) role = "admin";
  await db.prepare(
    "INSERT INTO sessions (device_id, group_id, role, password_version, me_member_id, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6) " +
    "ON CONFLICT (device_id, group_id) DO UPDATE SET role = excluded.role, password_version = excluded.password_version, me_member_id = excluded.me_member_id"
  ).bind(device.id, g.id, role, g.password_version, prev ? prev.me_member_id : null, now).run();
  return jsJson({ role, status: g.status }, 200, jsWithCookie(device));
}

// DELETE /groups/:gid/sessions/current — leave on this device
async function jsApiLogout(c) {
  const device = await jsGetDevice(c);
  if (device) await c.db.prepare("DELETE FROM sessions WHERE device_id = ?1 AND group_id = ?2").bind(device.id, c.params.gid).run();
  return jsJson({ ok: true });
}

// GET /groups/:gid — full state
async function jsApiGroup(c) {
  return jsJson(await jsGroupPayload(c));
}

// GET /groups/:gid's body, read in one batch. With `fresh`, the group row and
// this device's session are re-read too (a write may have changed them), and
// the result is null unless the group is still active and the session valid.
async function jsGroupPayload(c, fresh = false) {
  const { db } = c;
  const gid = c.group.id;
  const [members, ent, sh, g, se] = await db.batch([
    jsMembersStmt(db, gid),
    ...jsEntryStmts(db, gid),
    ...(fresh ? [
      db.prepare("SELECT * FROM groups WHERE id = ?1").bind(gid),
      db.prepare("SELECT role, password_version, me_member_id FROM sessions WHERE device_id = ?1 AND group_id = ?2").bind(c.device.id, gid),
    ] : []),
  ]);
  const group = fresh ? g.results[0] : c.group;
  const session = fresh ? se.results[0] : c.session;
  if (fresh && !(group && group.status === "active" && session && session.password_version === group.password_version)) return null;
  return {
    group: jsGroupJson(group, c.now),
    role: session.role,
    meMemberId: members.results.some((m) => m.id === session.me_member_id) ? session.me_member_id : null,
    members: members.results.map((m) => ({ id: m.id, name: m.name, archived: !!m.archived })),
    entries: jsEntriesJson(ent, sh),
    limits: { maxMembers: JS_MAX_MEMBERS, maxEntries: JS_MAX_ENTRIES, graceDays: JS_GRACE_DAYS },
  };
}

// A successful write's response with the group's new state added as `state`,
// so the client redraws from it instead of asking for the group again.
async function jsWithState(c, res) {
  const state = await jsGroupPayload(c, true);
  if (!state) return res;
  const body = await res.json();
  return new Response(JSON.stringify({ ...body, state }), { status: res.status, headers: res.headers });
}

// GET /groups/:gid/version — cheap polling
const jsApiVersion = ({ group }) => jsJson({ version: group.version, status: group.status });

// PUT /groups/:gid/me — choose "who am I" on this device
async function jsApiSetMe(c) {
  const { db, body, group, device } = c;
  const mid = body.memberId || null;
  if (mid && !await db.prepare("SELECT id FROM members WHERE id = ?1 AND group_id = ?2").bind(mid, group.id).first()) {
    jsFail(400, "VALIDATION_ERROR", "memberUnknown");
  }
  await db.prepare("UPDATE sessions SET me_member_id = ?1 WHERE device_id = ?2 AND group_id = ?3").bind(mid, device.id, group.id).run();
  return jsJson({ ok: true, meMemberId: mid });
}

// PATCH /groups/:gid — name, simplify, currency
async function jsApiUpdateGroup(c) {
  const { db, body, group } = c;
  const before = {}, after = {};
  const change = (col, from, to) => { if (to !== from) { before[col] = from; after[col] = to; } };
  if (body.name !== undefined) change("name", group.name, jsCheckGroupName(body.name));
  if (body.simplify !== undefined) change("simplify", !!group.simplify, !!body.simplify);
  if (body.currency !== undefined) {
    change("currency", group.currency, jsCheckCurrency(body.currency));
    if ("currency" in after && await db.prepare("SELECT 1 AS x FROM entries WHERE group_id = ?1 LIMIT 1").bind(group.id).first()) {
      jsFail(409, "CURRENCY_LOCKED", "currencyLocked");
    }
  }
  const cols = Object.keys(after);
  if (cols.length) {
    await db.batch([
      db.prepare(`UPDATE groups SET ${cols.map((k, i) => `${k} = ?${i + 1}`).join(", ")} WHERE id = ?${cols.length + 1}`)
        .bind(...cols.map((k) => (typeof after[k] === "boolean" ? Number(after[k]) : after[k])), group.id),
      jsAudit(c, "group.update", group.id, before, after),
    ]);
    await jsAfterWrite(c);
  }
  return jsJson({ ok: true });
}

// POST /groups/:gid/extend — "Prolunga"
async function jsApiExtend(c) {
  await jsAudit(c, "group.extend", c.group.id).run();
  const r = await jsAfterWrite(c);
  return jsJson({ ok: true, expiresAt: r.expiresAt });
}

// PUT /groups/:gid/password — admin
async function jsApiPassword(c) {
  const { db, body, group, device } = c;
  const pw = await jsHashPassword(jsCheckPassword(body.password));
  const nv = group.password_version + 1;
  await db.batch([
    db.prepare("UPDATE groups SET password_hash = ?1, password_salt = ?2, password_iter = ?3, password_version = ?4 WHERE id = ?5")
      .bind(pw.hash, pw.salt, pw.iter, nv, group.id),
    db.prepare("UPDATE sessions SET password_version = ?1 WHERE device_id = ?2 AND group_id = ?3").bind(nv, device.id, group.id),
    db.prepare("DELETE FROM sessions WHERE group_id = ?1 AND password_version != ?2").bind(group.id, nv),
    jsAudit(c, "group.password", group.id),
  ]);
  await jsAfterWrite(c);
  return jsJson({ ok: true });
}

// POST /groups/:gid/restore — admin, expired group
async function jsApiRestoreGroup(c) {
  const { db, group, now } = c;
  if (group.status !== "expired") return jsJson({ ok: true });
  if (!jsCanRestore(group, now)) jsFail(409, "CANNOT_RESTORE", "cannotRestore");
  await db.batch([
    db.prepare("UPDATE groups SET status = 'active', expired_at = NULL WHERE id = ?1").bind(group.id),
    jsAudit(c, "group.restore", group.id),
  ]);
  const r = await jsAfterWrite(c);
  return jsJson({ ok: true, expiresAt: r.expiresAt });
}

// DELETE /groups/:gid — admin, immediate
async function jsApiDeleteGroup(c) {
  const { db, body, group } = c;
  if (jsCleanText(body.confirmName) !== group.name) jsFail(400, "VALIDATION_ERROR", "confirmName");
  await db.prepare("DELETE FROM groups WHERE id = ?1").bind(group.id).run();
  console.log("justsplit delete", group.id.slice(0, 6));
  return jsJson({ ok: true });
}

// GET /groups/:gid/history?before=<id> — audit log, 50 per page
async function jsApiHistory(c) {
  const { db, group, url } = c;
  const before = Number(url.searchParams.get("before")) || Number.MAX_SAFE_INTEGER;
  const { results } = await db.prepare(
    "SELECT id, actor_member_id, action, target_id, before_json, after_json, created_at FROM audit_log WHERE group_id = ?1 AND id < ?2 ORDER BY id DESC LIMIT 51"
  ).bind(group.id, before).all();
  const items = results.slice(0, 50).map((r) => ({
    id: r.id, actorId: r.actor_member_id, action: r.action, targetId: r.target_id,
    before: safeParse(r.before_json), after: safeParse(r.after_json), at: r.created_at,
  }));
  // Which deleted entries can still be restored from the history.
  const ids = [...new Set(items.filter((i) => i.action === "entry.delete").map((i) => i.targetId))];
  let restorable = [];
  if (ids.length) {
    const q = await db.prepare(`SELECT id FROM entries WHERE group_id = ?1 AND deleted_at IS NOT NULL AND id IN (${ids.map((_, i) => "?" + (i + 2)).join(",")})`).bind(group.id, ...ids).all();
    restorable = q.results.map((r) => r.id);
  }
  return jsJson({ items, more: results.length > 50, restorable });
}

// GET /groups/:gid/export.csv — Italian ";" + decimal comma (Excel in Italy),
// English "," + decimal point.
async function jsApiExport(c) {
  const { db, group, session, lang } = c;
  if (group.status === "expired" && session.role !== "admin") jsFail(410, "GROUP_EXPIRED", "groupExpired");
  const [members, entries] = await Promise.all([jsLoadMembers(db, group.id), jsLoadEntries(db, group.id)]);
  const csv = JS_CSV[lang];
  const dec = currencyDecimals(group.currency);
  const fmt = (v) => (v == null ? "" : minorToInput(v, dec, csv.decimal));
  const name = new Map(members.map((m) => [m.id, m.name]));
  const lines = [[...csv.head.slice(0, 7), ...members.map((m) => m.name), csv.head[7]]];
  for (const e of [...entries].reverse()) {
    const per = new Map(e.shares.map((s) => [s.memberId, s.amount]));
    const transfer = e.type === "transfer";
    lines.push([
      e.date, transfer ? csv.transfer : csv.expense,
      transfer ? `${name.get(e.payerId)} → ${name.get(e.shares[0].memberId)}` : e.description,
      e.category ? csv.category(e.category) : "", name.get(e.payerId) || "", fmt(e.amount), group.currency,
      ...members.map((m) => (per.has(m.id) ? fmt(per.get(m.id)) : "")), e.note || "",
    ]);
  }
  const text = "﻿" + lines.map((l) => l.map((v) => jsCsvCell(v, csv.sep)).join(csv.sep)).join("\r\n") + "\r\n";
  const file = (group.name.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "") || csv.file) + ".csv";
  return new Response(text, {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="${file}"`,
      "Cache-Control": "no-store",
      ...JS_SEC_HEADERS,
    },
  });
}

// ── Members ──
async function jsLoadMember(c) {
  const m = await c.db.prepare("SELECT id, name, archived FROM members WHERE id = ?1 AND group_id = ?2").bind(c.params.mid, c.group.id).first();
  if (!m) jsFail(404, "NOT_FOUND", "memberNotFound");
  return m;
}

// POST /groups/:gid/members — add {name}
async function jsApiAddMember(c) {
  const { db, body, group, now } = c;
  const name = jsCheckName(body.name);
  const members = await jsLoadMembers(db, group.id);
  if (members.length >= JS_MAX_MEMBERS) jsFail(422, "LIMIT_REACHED", "maxMembers");
  if (members.some((m) => jsNameNorm(m.name) === jsNameNorm(name))) jsFail(409, "NAME_TAKEN", "nameTaken");
  const id = jsRandom(9);
  const order = members.reduce((a, m) => Math.max(a, m.sort_order), -1) + 1;
  await db.batch([
    db.prepare("INSERT INTO members (id, group_id, name, name_norm, sort_order, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)")
      .bind(id, group.id, name, jsNameNorm(name), order, now),
    jsAudit(c, "member.add", id, null, { name }),
  ]);
  await jsAfterWrite(c);
  return jsJson({ id, name, archived: false }, 201);
}

// PATCH /groups/:gid/members/:mid — {name?, archived?}
async function jsApiUpdateMember(c) {
  const { db, body, group } = c;
  const m = await jsLoadMember(c);
  const stmts = [];
  if (body.name !== undefined) {
    const name = jsCheckName(body.name);
    if (name !== m.name) {
      const clash = await db.prepare("SELECT id FROM members WHERE group_id = ?1 AND name_norm = ?2 AND id != ?3").bind(group.id, jsNameNorm(name), m.id).first();
      if (clash) jsFail(409, "NAME_TAKEN", "nameTaken");
      stmts.push(
        db.prepare("UPDATE members SET name = ?1, name_norm = ?2 WHERE id = ?3").bind(name, jsNameNorm(name), m.id),
        jsAudit(c, "member.rename", m.id, { name: m.name }, { name }));
    }
  }
  if (body.archived !== undefined && !!body.archived !== !!m.archived) {
    if (body.archived) {
      const bal = await jsMemberBalanceStmt(db, group.id, m.id).first();
      if (bal && bal.v) jsFail(409, "BALANCE_NOT_ZERO", "balanceNotZero");
    }
    stmts.push(
      db.prepare("UPDATE members SET archived = ?1 WHERE id = ?2").bind(body.archived ? 1 : 0, m.id),
      jsAudit(c, body.archived ? "member.archive" : "member.unarchive", m.id, null, { name: m.name }));
  }
  if (stmts.length) {
    await db.batch(stmts);
    await jsAfterWrite(c);
  }
  return jsJson({ ok: true });
}

// DELETE /groups/:gid/members/:mid — only if never used in an entry
async function jsApiDeleteMember(c) {
  const { db, group } = c;
  const m = await jsLoadMember(c);
  const used = await db.batch([
    db.prepare("SELECT 1 AS x FROM entries WHERE group_id = ?1 AND payer_id = ?2 LIMIT 1").bind(group.id, m.id),
    db.prepare("SELECT 1 AS x FROM entry_shares WHERE member_id = ?1 LIMIT 1").bind(m.id),
  ]);
  if (used.some((r) => r.results.length)) jsFail(409, "MEMBER_IN_USE", "memberInUse");
  await db.batch([
    db.prepare("UPDATE sessions SET me_member_id = NULL WHERE group_id = ?1 AND me_member_id = ?2").bind(group.id, m.id),
    db.prepare("DELETE FROM members WHERE id = ?1").bind(m.id),
    jsAudit(c, "member.delete", m.id, { name: m.name }, null),
  ]);
  await jsAfterWrite(c);
  return jsJson({ ok: true });
}

// ── Entries ──
async function jsLoadEntry(c) {
  const { db, group, params } = c;
  const row = await db.prepare("SELECT * FROM entries WHERE id = ?1 AND group_id = ?2").bind(params.eid, group.id).first();
  if (!row) jsFail(404, "NOT_FOUND", "entryNotFound");
  const { results } = await db.prepare("SELECT member_id, input_value, share_amount FROM entry_shares WHERE entry_id = ?1").bind(row.id).all();
  return { row, current: jsEntryJson(row, results.map(jsShareJson)) };
}
// 422 when the group can't hold one more live entry (or one more stored row).
const jsEntryCountStmt = (db, gid) =>
  db.prepare("SELECT COUNT(*) AS total, COUNT(deleted_at) AS deleted FROM entries WHERE group_id = ?1").bind(gid);
async function jsCheckEntryRoom(c, { newRow }, n) {
  if (!n) n = await jsEntryCountStmt(c.db, c.group.id).first();
  if (n.total - n.deleted >= JS_MAX_ENTRIES || (newRow && n.total >= JS_MAX_STORED_ENTRIES)) {
    jsFail(422, "LIMIT_REACHED", "maxEntries");
  }
}

// POST /groups/:gid/entries — expense or transfer
async function jsApiAddEntry(c) {
  const { db, body, group, now } = c;
  const [members, count] = await db.batch([jsMembersStmt(db, group.id), jsEntryCountStmt(db, group.id)]);
  const e = jsParseEntry(body, members.results);
  await jsCheckEntryRoom(c, { newRow: true }, count.results[0]);
  const id = jsRandom(9);
  await db.batch([
    db.prepare(
      "INSERT INTO entries (id, group_id, type, description, amount, date, payer_id, split_mode, category, note, created_at, updated_at) " +
      "VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?11)"
    ).bind(id, group.id, e.type, e.description, e.amount, e.date, e.payerId, e.splitMode, e.category, e.note, now),
    ...jsShareStmts(db, id, e.shares),
    jsAudit(c, "entry.create", id, null, jsEntrySummary(e)),
  ]);
  const r = await jsAfterWrite(c, { balancesChanged: true });
  return jsJson({ id, version: 1, groupVersion: r.version }, 201);
}

// PATCH /groups/:gid/entries/:eid — same body + version
async function jsApiUpdateEntry(c) {
  const { db, body, group, now } = c;
  const { row, current } = await jsLoadEntry(c);
  if (row.deleted_at != null) jsFail(410, "ENTRY_DELETED", "entryDeleted");
  if (body.version !== row.version) jsFail(409, "VERSION_CONFLICT", "versionConflict", { current });
  const e = jsParseEntry({ ...body, type: row.type }, await jsLoadMembers(db, group.id));
  await db.batch([
    db.prepare(
      "UPDATE entries SET description = ?1, amount = ?2, date = ?3, payer_id = ?4, split_mode = ?5, category = ?6, note = ?7, " +
      "version = version + 1, updated_at = ?8 WHERE id = ?9 AND version = ?10"
    ).bind(e.description, e.amount, e.date, e.payerId, e.splitMode, e.category, e.note, now, row.id, row.version),
    db.prepare("DELETE FROM entry_shares WHERE entry_id = ?1").bind(row.id),
    ...jsShareStmts(db, row.id, e.shares),
    jsAudit(c, "entry.update", row.id, jsEntrySummary(current), jsEntrySummary(e)),
  ]);
  const r = await jsAfterWrite(c, { balancesChanged: true });
  return jsJson({ id: row.id, version: row.version + 1, groupVersion: r.version });
}

// DELETE /groups/:gid/entries/:eid — soft delete
async function jsApiDeleteEntry(c) {
  const { row, current } = await jsLoadEntry(c);
  if (row.deleted_at == null) {
    await c.db.batch([
      c.db.prepare("UPDATE entries SET deleted_at = ?1, version = version + 1, updated_at = ?1 WHERE id = ?2").bind(c.now, row.id),
      jsAudit(c, "entry.delete", row.id, jsEntrySummary(current), null),
    ]);
    await jsAfterWrite(c, { balancesChanged: true });
  }
  return jsJson({ ok: true });
}

// POST /groups/:gid/entries/:eid/restore — undo delete
async function jsApiRestoreEntry(c) {
  const { row, current } = await jsLoadEntry(c);
  if (row.deleted_at != null) {
    await jsCheckEntryRoom(c, { newRow: false });
    await c.db.batch([
      c.db.prepare("UPDATE entries SET deleted_at = NULL, version = version + 1, updated_at = ?1 WHERE id = ?2").bind(c.now, row.id),
      jsAudit(c, "entry.restore", row.id, null, jsEntrySummary(current)),
    ]);
    await jsAfterWrite(c, { balancesChanged: true });
  }
  return jsJson({ ok: true });
}

// ── API router ──
// [method, path, handler, options]. Path params: :gid (group), :mid (member),
// :eid (entry). `access`: "member" (default, needs a session), "admin" or
// "public"; `expired: true` lets the request through on an expired group.
const JS_ROUTES = [
  ["GET", "me/groups", jsApiMyGroups, { access: "public" }],
  ["POST", "groups", jsApiCreateGroup, { access: "public" }],
  ["GET", "groups/:gid/preview", jsApiPreview, { access: "public" }],
  ["POST", "groups/:gid/sessions", jsApiLogin, { access: "public" }],
  ["DELETE", "groups/:gid/sessions/current", jsApiLogout, { access: "public" }],
  ["GET", "groups/:gid", jsApiGroup],
  ["PATCH", "groups/:gid", jsApiUpdateGroup],
  ["DELETE", "groups/:gid", jsApiDeleteGroup, { access: "admin", expired: true, state: false }],
  ["GET", "groups/:gid/version", jsApiVersion],
  ["PUT", "groups/:gid/me", jsApiSetMe, { expired: true }],
  ["POST", "groups/:gid/extend", jsApiExtend],
  ["PUT", "groups/:gid/password", jsApiPassword, { access: "admin" }],
  ["POST", "groups/:gid/restore", jsApiRestoreGroup, { access: "admin", expired: true }],
  ["GET", "groups/:gid/history", jsApiHistory],
  ["GET", "groups/:gid/export.csv", jsApiExport, { expired: true }],
  ["POST", "groups/:gid/members", jsApiAddMember],
  ["PATCH", "groups/:gid/members/:mid", jsApiUpdateMember],
  ["DELETE", "groups/:gid/members/:mid", jsApiDeleteMember],
  ["POST", "groups/:gid/entries", jsApiAddEntry],
  ["PATCH", "groups/:gid/entries/:eid", jsApiUpdateEntry],
  ["DELETE", "groups/:gid/entries/:eid", jsApiDeleteEntry],
  ["POST", "groups/:gid/entries/:eid/restore", jsApiRestoreEntry],
].map(([method, path, handler, opts = {}]) => ({ method, parts: path.split("/"), handler, access: "member", ...opts }));

// Path params that don't look like real ids are a plain 404 of their kind.
const JS_PARAMS = {
  gid: [JS_ID_RE, "groupNotFound"],
  mid: [JS_SUB_ID_RE, "memberNotFound"],
  eid: [JS_SUB_ID_RE, "entryNotFound"],
};

function jsMatchRoute(method, seg) {
  for (const route of JS_ROUTES) {
    if (route.method !== method || route.parts.length !== seg.length) continue;
    const params = {};
    const hit = route.parts.every((p, i) => {
      if (p[0] !== ":") return p === seg[i];
      params[p.slice(1)] = seg[i];
      return true;
    });
    if (!hit) continue;
    for (const [name, value] of Object.entries(params)) {
      if (!JS_PARAMS[name][0].test(value)) jsFail(404, "NOT_FOUND", JS_PARAMS[name][1]);
    }
    return { route, params };
  }
  jsFail(404, "NOT_FOUND", "unknownEndpoint");
}

async function handleJustSplitApi(url, request, env, ctx) {
  const raw = env.JUSTSPLIT_DB;
  const lang = jsLang(request, url);
  if (!raw) return jsJson({ error: { code: "NOT_CONFIGURED", message: jsMsg(lang, "notConfigured") } }, 503);
  const method = request.method;
  const isWrite = method !== "GET" && method !== "HEAD";
  const seg = url.pathname.slice(JS_API.length).split("/").filter(Boolean);
  const c = { request, url, lang, now: Date.now(), net: jsNetwork(request), salt: env.JUSTSPLIT_IP_SALT || "", db: jsMetered(raw), params: {}, body: {} };

  try {
    // CSRF: writes must be same-origin JSON.
    if (isWrite) {
      const origin = request.headers.get("origin");
      if (origin && origin !== url.origin) jsFail(403, "FORBIDDEN", "badOrigin");
      if (!(request.headers.get("content-type") || "").toLowerCase().startsWith("application/json")) {
        jsFail(415, "VALIDATION_ERROR", "needJson");
      }
    }
    const { route, params } = jsMatchRoute(method, seg);
    c.params = params;

    c.budget = { read: await jsSlot(c, "rowsRead"), written: await jsSlot(c, "rowsWritten") };
    // One round trip for the rate checks and, on group routes, authentication:
    // each D1 query is a round trip, and these used to be four in a row.
    const slots = [c.budget.read, ...(isWrite ? [c.budget.written] : [])];
    const auth = route.access !== "public";
    const rows = await c.db.batch([...slots.map((s) => jsSlotStmt(c.db, s)), ...(auth ? await jsAuthStmts(c) : [])]);
    jsCheckSlots(slots, rows);
    if (auth) Object.assign(c, await jsAuth(c, route, rows.slice(slots.length)));
    if (isWrite) c.body = await jsReadJson(request);
    const res = await route.handler(c);
    return auth && isWrite && route.state !== false && res.ok ? await jsWithState(c, res) : res;
  } catch (e) {
    if (e instanceof JsHttpError) {
      return jsJson({ error: { code: e.code, message: jsMsg(lang, e.message), details: e.details || {} } }, e.status);
    }
    const msg = String(e && e.message || e);
    console.log("justsplit error", seg.slice(0, 1).join("/"), seg.length > 2 ? seg[2] : "", msg.slice(0, 200));
    if (/limit|quota|exceeded/i.test(msg)) {
      return jsJson({ error: { code: "SERVICE_QUOTA_EXCEEDED", message: jsMsg(lang, "quotaExceeded") } }, 503);
    }
    return jsJson({ error: { code: "INTERNAL", message: jsMsg(lang, "internal") } }, 500);
  } finally {
    if (ctx) {
      if (c.budget) ctx.waitUntil(jsChargeBudgets(raw, c));
      if (c.sweep) ctx.waitUntil(jsSweep(raw, c.now));
    }
  }
}

function jsEscapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

// True for the SPA routes that get the app shell.
function isJustSplitPage(pathname) {
  return pathname === JS_BASE || pathname === JS_BASE + "/" || pathname === JS_BASE + "/new" ||
    pathname === JS_BASE + "/new/" || pathname.startsWith(JS_BASE + "/g/");
}

// Serve the app shell, with Open Graph tags for group links (name only).
async function serveJustSplitPage(url, request, env) {
  const shell = await env.ASSETS.fetch(new Request(new URL(JS_BASE + "/", url.origin).toString()));
  if (!shell.ok) return shell;
  let html = await shell.text();
  let title = "JustSplit";
  const m = url.pathname.match(/^\/justsplit\/g\/([A-Za-z0-9_-]{22})\/?$/);
  if (m && env.JUSTSPLIT_DB) {
    try {
      const g = await env.JUSTSPLIT_DB.prepare("SELECT name, status, expires_at FROM groups WHERE id = ?1").bind(m[1]).first();
      if (g && g.status === "active" && Date.now() <= g.expires_at) title = `${g.name} - JustSplit`;
    } catch (_) { /* generic preview */ }
  }
  const t = jsEscapeHtml(title);
  const meta =
    `<title>${t}</title>\n` +
    `<meta property="og:title" content="${t}">\n` +
    `<meta property="og:description" content="Spese condivise: apri il link per unirti. · Shared expenses: open the link to join.">\n` +
    `<meta property="og:type" content="website">\n` +
    `<meta property="og:image" content="${url.origin}${JS_BASE}/og.png">\n` +
    `<meta name="twitter:card" content="summary_large_image">`;
  html = html.replace(/<title>[^<]*<\/title>/, meta);
  return new Response(html, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "Cache-Control": "no-cache",
      "Content-Security-Policy": "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
      "X-Robots-Tag": "noindex, nofollow",
      ...JS_SEC_HEADERS,
    },
  });
}


export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (url.pathname.startsWith(JS_API)) {
      return handleJustSplitApi(url, request, env, ctx);
    }
    if (isJustSplitPage(url.pathname) && (request.method === "GET" || request.method === "HEAD")) {
      return serveJustSplitPage(url, request, env);
    }

    // Static files. The modules' URLs carry a content stamp (test/stamp.mjs);
    // no-cache keeps them and any HTML revalidated, so a deploy shows up at once.
    const assetRes = await env.ASSETS.fetch(request);
    const contentType = assetRes.headers.get("content-type") || "";
    if (contentType.includes("text/html") || contentType.includes("javascript")) {
      const headers = new Headers(assetRes.headers);
      headers.set("Cache-Control", "no-cache");
      return new Response(assetRes.body, { status: assetRes.status, statusText: assetRes.statusText, headers });
    }
    return assetRes;
  },

  // Expiry, deletion after the grace period and table cleanup (cron in wrangler.jsonc).
  async scheduled(_event, env, ctx) {
    if (env.JUSTSPLIT_DB) ctx.waitUntil(jsSweep(env.JUSTSPLIT_DB, Date.now()));
  },
};
