# JustSplit

`/justsplit` is an account-free, ephemeral expense splitter. Someone creates a
group, shares the link plus a password, and everyone who has both can add
expenses, see who owes whom and mark debts as paid. Groups expire on their own
after a period of inactivity.

No build step and no dependencies: plain HTML/JS served as static assets by a
single Cloudflare Worker, which also carries the API (`src/worker.js`).

## Self-hosting

You need a Cloudflare account (the Free plan is enough) and Node 22.13+.

1. Create the database, and put the `database_id` it prints in `wrangler.jsonc`:
   ```bash
   npx wrangler d1 create justsplit
   ```
2. Apply the schema:
   ```bash
   npx wrangler d1 execute justsplit --remote --file schema.sql
   ```
3. Deploy:
   ```bash
   npx wrangler deploy
   ```
4. Recommended: set a long random secret for the rate-limit keys (see
   [Access and security](#access-and-security)):
   ```bash
   npx wrangler secret put JUSTSPLIT_IP_SALT
   ```

The app is at `https://justsplit.<your-subdomain>.workers.dev/justsplit`.
Everything lives under `/justsplit`; the root path answers 404.

To use your own domain, add Worker routes for `/justsplit*` in `wrangler.jsonc`.
The rest of the domain is untouched, so it can sit next to an existing site, and
one deployment can serve several hosts. Nothing in the code names a host: share
links, the device cookie, the same-origin check and link previews all follow the
host the request came in on. Cookies and `localStorage` are per host, so a
device signed in on one host signs in again on another.

A write makes several D1 round trips in a row. If your users are far from the
database, a `placement` hint in `wrangler.jsonc` runs the Worker near it.

## Files

| File | What it is |
|---|---|
| `src/worker.js` | The Worker: API, app shell with link previews, static files, hourly sweep |
| `wrangler.jsonc` | Worker config: assets, D1 binding, cron, optional routes and placement |
| `public/justsplit/index.html` | App shell and all CSS (light/dark via `prefers-color-scheme`) |
| `public/justsplit/app.js` | Single-page client (vanilla JS module). Uses only the public API |
| `public/justsplit/i18n.js` | UI strings (Italian, English), language detection, `t()` |
| `public/justsplit/domain.js` | Pure money logic: splits, rounding, balances, debt simplification, expiry |
| `public/justsplit/words.js` | Italian and English word lists for password suggestions (`cavallo376`) |
| `public/justsplit/icon.svg`, `apple-touch-icon.png`, `og.png` | Icons and link-preview image |
| `schema.sql` | D1 schema |
| `test/` | `node --test` suites, D1 shim, local dev server |

`domain.js` is one module for both sides: the browser loads it and the Worker
imports it (wrangler bundles `src/worker.js`).

## Rules

- **Money is always an integer** in the currency's minor unit (cents for EUR,
  units for JPY). One currency per group, changeable only while it has no entries.
- **Split modes**: equal (with optional per-person ± modifiers), exact amounts,
  integer weights. Rounding uses the largest-remainder method; ties go to the
  member created first, so results are deterministic and always sum to the total.
- **Transfers** ("Segna come pagato") are stored as an entry paid by `from` with
  a single share for `to`. Partial and over-payments are allowed.
- **Balances** = paid − owed. The default view lists debts between people;
  the optional "simplified" view suggests at most n−1 transfers, searched
  (`simplifyDebts`) so that a debt is paid whole when the amounts allow it and
  a debt that must be split is not split into a few cents; exact to the cent, never worse than plain greedy. The
  payment sheet's preview (settled / partial / flips) measures the payment
  against the debt in the same view (`groupDebts`, `transferPreview` in
  `domain.js`), so paying a suggested payment always reads as settled.
- **Lifecycle**: every write renews the expiry to 14 days (all settled) or 60
  days (open debts), capped at 180 days from creation. Expired groups are kept
  for 7 days, during which only the admin can restore or export them, then
  deleted. Expiry is applied lazily on access and by a sweep that runs
  hourly (cron trigger) and after each new group.

## Languages

- The UI speaks Italian and English. On first visit the language comes from the
  device: Italian for `it-*` locales, English for every other locale. The 🌐
  picker (home, join page, group menu) overrides it per browser
  (`localStorage` key `js.lang`).
- Numbers and dates use the device locale when it matches the UI language
  (`it-CH`, `en-US`…), otherwise `it-IT` / `en-GB`. Amount fields accept both
  `12,50` and `12.50`.
- All strings live in `i18n.js`; both languages must have the same keys (tested).
  Category ids stored in D1 stay Italian (`cibo`, `spesa`…); only labels change.
- The API answers `error.message` in the language of the `X-JustSplit-Lang`
  header (`it` | `en`, Italian when absent); `error.code` never changes. Server
  messages live in `JS_MSG` in `src/worker.js`.
- The last currency picked on a browser (new group or settings) becomes the
  default for the next group (`js.currency`), else EUR.

## Access and security

- `groupId`: 128 random bits. Admin token: 128 bits, only its SHA-256 is stored.
  Password: PBKDF2-SHA256, 20,000 iterations (fits the Workers Free CPU budget),
  per-group salt.
- Each browser gets an `HttpOnly; Secure; SameSite=Lax` cookie `jsd` (path
  `/justsplit`, 400 days) holding a random device token; sessions link a
  device to a group with a role (`member` / `admin`). Changing the password
  logs out every other device.
- Admin link: `/justsplit/g/{id}#admin={token}` — the token stays in the URL
  fragment, so it never reaches the server logs; the client sends it with the
  password and then strips it from the address bar.
- "Who am I" is a per-device convenience, not a security check.
- Writes must be `application/json` and same-origin (CSRF); bodies are capped
  at 100 kB.
- Limits (`JS_LIMITS`, D1 counters keyed by a daily-changing hash of the
  client network, i.e. the IPv4 address or the IPv6 /64): 10 groups per network per
  day; 5 wrong passwords per network per group per 15 minutes, 50 per day.
- Set the `JUSTSPLIT_IP_SALT` secret to keep those keys private: without it, the
  hash depends only on public values, so someone holding a copy of the database
  could guess the addresses back.
- D1 row budgets: every request is metered (rows read and written, from D1's
  `meta`) and charged to its network, at most 1M rows read and 20k rows
  written per day. They keep a single network from burning the account's daily
  D1 quota (on the Free plan shared by every database). Requests reading fewer
  than 20 rows (version polling, previews) are not charged.
- A group holds at most 2000 live entries and 4000 stored ones (soft-deleted
  included), so create/delete loops can't grow it forever.
- The CSV export prefixes cells starting with `=`, `+`, `-`, `@`, tab or CR
  with `'`, so spreadsheets don't run them as formulas.
- Logs never contain names, amounts, passwords or tokens — only a 6-char group
  id prefix.
- Group pages are `noindex`; the link preview shows only the group name.

## API (`/justsplit/api/v1`)

Errors: `{ "error": { "code", "message", "details" } }`. Routes are declared in
the `JS_ROUTES` table in `src/worker.js`, one handler per row.

Every successful write on a group (member or admin access, except deleting the
group) also carries `state`: the body `GET /groups/:id` would return, read in
the same request. The client redraws from it instead of asking again; it is
left out when the group is no longer active. Each D1 query is a round trip, so
the request prelude (rate checks, group, device, session) is one batch, and so
is a group read.

| Method & path | Access | Purpose |
|---|---|---|
| `POST /groups` | public, limited | Create `{name, currency, members[], meIndex, password}` → `{groupId, adminToken}` |
| `GET /groups/:id/preview` | public | `{name, status}` for the join screen |
| `POST /groups/:id/sessions` | password (+ `adminToken`) | Log this device in → `{role}` |
| `DELETE /groups/:id/sessions/current` | device | Leave the group on this device |
| `GET /me/groups` | device | Groups this device can open, with my balance |
| `GET /groups/:id` | member | Group, members, entries with shares, role, "me" |
| `GET /groups/:id/version` | member | Cheap polling (`version` bumps on every write) |
| `PUT /groups/:id/me` | member | Set "who am I" `{memberId}` |
| `PATCH /groups/:id` | member | `{name?, simplify?, currency?}` |
| `POST /groups/:id/extend` | member | "Prolunga" |
| `POST /groups/:id/entries` | member | Expense `{type:"expense", description, amount, date, payerId, splitMode, parts[{memberId,value}], category?, note?}` or transfer `{type:"transfer", amount, date, fromId, toId, note?}` |
| `PATCH /groups/:id/entries/:eid` | member | Same body + `version`; `409 VERSION_CONFLICT` with the current entry |
| `DELETE /groups/:id/entries/:eid` | member | Soft delete |
| `POST /groups/:id/entries/:eid/restore` | member | Undo delete |
| `POST /groups/:id/members` | member | Add `{name}` |
| `PATCH /groups/:id/members/:mid` | member | `{name?, archived?}` (archive only with zero balance) |
| `DELETE /groups/:id/members/:mid` | member | Only if never used in an entry |
| `GET /groups/:id/history?before=` | member | Audit log, 50 per page |
| `GET /groups/:id/export.csv?lang=` | member (admin when expired) | CSV with UTF-8 BOM: Italian `;` + decimal comma (default), `lang=en` `,` + decimal point |
| `PUT /groups/:id/password` | admin | Change password |
| `POST /groups/:id/restore` | admin | Restore an expired group |
| `DELETE /groups/:id` | admin | Delete now, `{confirmName}` |

## Development

```bash
node --test test/*.test.mjs        # domain + API tests (Node 22.13+)
node test/dev-server.mjs           # http://localhost:8788/justsplit
```

After changing any module (`app.js`, `domain.js`, `i18n.js`, `words.js`) run
`node test/stamp.mjs`: it rewrites the `?v=` cache-busting stamps on
the module URLs in `index.html` and `app.js` (a test fails when they are stale).
Without it a CDN or browser cache can keep serving old modules.

The dev server runs the real `src/worker.js` with an in-memory SQLite database
(via `node:sqlite`) standing in for D1.
`npx wrangler dev --local` runs it in the real Workers runtime instead, against
a local D1 (`npx wrangler d1 execute justsplit --local --file schema.sql`
first).

## License

[MIT](LICENSE)
