# Contributing

- No build step and no runtime dependencies; please keep it that way.
- Never name a host in code: links, cookies, the same-origin check and Open
  Graph URLs come from the request's own origin.
- Everything is served under `/justsplit`.
- After changing `app.js`, `domain.js`, `i18n.js` or `words.js`, run
  `node test/stamp.mjs`.
- Run `node --test test/*.test.mjs` before opening a pull request.
- Changes to `schema.sql` need a migration for existing databases: the Worker
  does not create tables.
- Use made-up names and amounts in tests and issues, never a real group's.
