// Local dev server: `node test/dev-server.mjs [port]`, then open
// http://localhost:8788/justsplit. Runs the real src/worker.js with an in-memory
// D1 shim (data is lost on restart). No dependencies.
import { createServer } from "node:http";
import { makeD1, assets, loadWorker } from "./harness.mjs";

const port = Number(process.argv[2]) || 8788;
const worker = await loadWorker();
const env = { JUSTSPLIT_DB: makeD1(), ASSETS: assets };

createServer(async (req, res) => {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) headers.set(k, Array.isArray(v) ? v.join(", ") : v);
  headers.set("cf-connecting-ip", req.socket.remoteAddress || "local");
  const body = chunks.length ? Buffer.concat(chunks) : undefined;
  const request = new Request(`http://localhost:${port}${req.url}`, { method: req.method, headers, body: ["GET", "HEAD"].includes(req.method) ? undefined : body });
  try {
    const r = await worker.fetch(request, env, { waitUntil() {} });
    const out = {};
    r.headers.forEach((v, k) => { out[k] = v; });
    res.writeHead(r.status, out);
    res.end(Buffer.from(await r.arrayBuffer()));
  } catch (e) {
    console.error(e);
    res.writeHead(500); res.end(String(e));
  }
}).listen(port, () => console.log(`JustSplit dev server on http://localhost:${port}/justsplit`));
