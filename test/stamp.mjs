// Cache busting for the JustSplit modules (no build step, so no hashed file
// names): every "/justsplit/<module>.js" URL in index.html and app.js carries
// "?v=<hash>", where the hash covers all modules with the stamps stripped.
// Any code change gives new URLs, so neither the browser nor a CDN cache on
// the custom domain can serve a stale or mismatched module after a deploy.
//
//   node test/stamp.mjs     rewrite the stamps (after any module change)
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

const dir = new URL("../public/justsplit/", import.meta.url);
const MODULES = ["app.js", "domain.js", "i18n.js", "words.js"];
const REFS = ["index.html", "app.js"];
const URL_RE = /(\/justsplit\/(?:app|domain|i18n|words)\.js)(?:\?v=[0-9a-f]*)?/g;

const read = (f) => readFileSync(new URL(f, dir), "utf8");
const strip = (s) => s.replace(URL_RE, "$1");

export function currentStamp() {
  const h = createHash("sha256");
  for (const f of MODULES) h.update(f + "\0" + strip(read(f)) + "\0");
  return h.digest("hex").slice(0, 10);
}

export function staleFiles() {
  const v = currentStamp();
  return REFS.filter((f) => {
    const s = read(f);
    return s !== strip(s).replace(URL_RE, `$1?v=${v}`);
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const v = currentStamp();
  for (const f of REFS) writeFileSync(new URL(f, dir), strip(read(f)).replace(URL_RE, `$1?v=${v}`));
  console.log("stamp", v);
}
