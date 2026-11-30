/**
 * run.mjs — test runner behind `npm test` and `npm run test:live`.
 *
 * Tests run strictly one after another (little RAM on the build server):
 * first the browser-less checks, then every tests/*.test.mjs in Chromium,
 * then every one of them in WebKit.
 *
 *   npm test                                  all offline tests, both engines
 *   npm test -- --browser=webkit              only one engine
 *   npm test -- --only=coop                   only files whose name contains "coop"
 *   npm run test:live                         tests/*.live.mjs (real Firebase, guest accounts)
 *   npm run test:live -- --with=stats-many-legs   also an opt-in live test (explicit order only):
 *                                             stats-many-legs writes a lot of data,
 *                                             appcheck-gate switches flags in dart_config (needs owner rights)
 *
 * Starts its own static server on localhost (port 8973, the next free port if
 * taken) and passes it to the tests as BASE. Live tests default to the live
 * site instead (override with BASE=…).
 * Env: DART_CACHE_DIR (default /var/tmp) — temp files/browser profiles go to
 *      <DART_CACHE_DIR>/tmp when it is set; TEST_TIMEOUT_S (default 600, per file).
 * Exit code 0 = everything passed.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const opt = (n) => args.filter((a) => a.startsWith(`--${n}=`)).flatMap((a) => a.slice(n.length + 3).split(","));
const LIVE = args.includes("--live");
const only = opt("only"), withOptIn = opt("with"), browsers = opt("browser").length ? opt("browser") : ["chromium", "webkit"];
const TIMEOUT = Number(process.env.TEST_TIMEOUT_S || 600) * 1000;
const NO_BROWSER = ["tests/voice-clip-coverage.test.mjs"];
const LIVE_OPT_IN = ["stats-many-legs", "appcheck-gate"];

const bad = browsers.filter((b) => b !== "chromium" && b !== "webkit");
if (bad.length) { console.error(`unknown browser: ${bad.join(", ")}`); process.exit(2); }

const env = { ...process.env };
if (process.env.DART_CACHE_DIR) {
  const base = path.join(process.env.DART_CACHE_DIR, "tmp");
  fs.mkdirSync(base, { recursive: true });
  env.TMPDIR = fs.mkdtempSync(path.join(base, "run-"));
  process.on("exit", () => fs.rmSync(env.TMPDIR, { recursive: true, force: true }));
}

const TYPES = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json", ".mp3": "audio/mpeg", ".png": "image/png", ".svg": "image/svg+xml", ".webmanifest": "application/manifest+json", ".ico": "image/x-icon" };
// Minimal static server with what browsers need for media: Range and Last-Modified.
function staticServer() {
  return http.createServer((req, res) => {
    let p;
    try { p = path.join(ROOT, decodeURIComponent(new URL(req.url, "http://x").pathname)); } catch { res.writeHead(400); return res.end(); }
    if (p !== ROOT && !p.startsWith(ROOT + path.sep)) { res.writeHead(403); return res.end(); }
    let st;
    try { st = fs.statSync(p); if (st.isDirectory()) { p = path.join(p, "index.html"); st = fs.statSync(p); } } catch { res.writeHead(404); return res.end(); }
    const headers = { "Content-Type": TYPES[path.extname(p)] || "application/octet-stream", "Last-Modified": st.mtime.toUTCString(), "Accept-Ranges": "bytes" };
    const since = Date.parse(req.headers["if-modified-since"] || "");
    if (since && Math.floor(st.mtimeMs / 1000) * 1000 <= since) { res.writeHead(304, headers); return res.end(); }
    const m = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || "");
    if (m) {
      const a = Number(m[1]), b = m[2] ? Math.min(Number(m[2]), st.size - 1) : st.size - 1;
      if (a > b) { res.writeHead(416, { "Content-Range": `bytes */${st.size}` }); return res.end(); }
      res.writeHead(206, { ...headers, "Content-Range": `bytes ${a}-${b}/${st.size}`, "Content-Length": b - a + 1 });
      return req.method === "HEAD" ? res.end() : fs.createReadStream(p, { start: a, end: b }).pipe(res);
    }
    res.writeHead(200, { ...headers, "Content-Length": st.size });
    return req.method === "HEAD" ? res.end() : fs.createReadStream(p).pipe(res);
  });
}
function listen(port) {
  return new Promise((resolve, reject) => {
    const s = staticServer();
    s.once("error", reject);
    s.listen(port, "127.0.0.1", () => resolve(s));
  });
}

let current = null;
function killTree(child, sig) { try { process.kill(-child.pid, sig); } catch { /* already gone */ } }
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => { if (current) killTree(current, "SIGKILL"); process.exit(130); });

const results = [];
function run(label, file, extraEnv = {}) {
  return new Promise((resolve) => {
    console.log(`\n▶ ${label}`);
    const t0 = Date.now();
    const child = spawn(process.execPath, [file], { cwd: ROOT, env: { ...env, ...extraEnv }, stdio: "inherit", detached: true });
    current = child;
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; killTree(child, "SIGKILL"); }, TIMEOUT);
    child.on("exit", (code, signal) => {
      clearTimeout(timer);
      killTree(child, "SIGKILL"); // leftover browser processes of a crashed test
      current = null;
      const ok = code === 0;
      results.push({ label, ok, s: Math.round((Date.now() - t0) / 1000), why: timedOut ? `timeout ${TIMEOUT / 1000} s` : ok ? "" : signal || `exit ${code}` });
      console.log(`${ok ? "✔" : "✘"} ${label} (${results.at(-1).s} s)${results.at(-1).why ? ` – ${results.at(-1).why}` : ""}`);
      resolve();
    });
  });
}

const wanted = (f) => !only.length || only.some((o) => f.includes(o));
const all = fs.readdirSync(path.join(ROOT, "tests")).sort().map((f) => `tests/${f}`);

if (LIVE) {
  const files = all.filter((f) => f.endsWith(".live.mjs") && wanted(f));
  for (const f of files) {
    const optIn = LIVE_OPT_IN.find((n) => f.includes(n));
    if (optIn && !withOptIn.includes(optIn)) { console.log(`– ${f} skipped (writes data; only on explicit order: --with=${optIn})`); continue; }
    await run(f, f);
  }
} else {
  if (wanted("scripts/test-checkout-table.js")) await run("scripts/test-checkout-table.js", "scripts/test-checkout-table.js");
  for (const f of NO_BROWSER.filter(wanted)) await run(f, f);
  const files = all.filter((f) => f.endsWith(".test.mjs") && !NO_BROWSER.includes(f) && wanted(f));
  if (files.length) {
    let server;
    try { server = await listen(8973); } catch { server = await listen(0); }
    const BASE = `http://localhost:${server.address().port}`;
    console.log(`serving ${ROOT} at ${BASE}`);
    for (const b of browsers) for (const f of files) await run(`${f} [${b}]`, f, { BROWSER: b, BASE });
    server.closeAllConnections();
    server.close();
  }
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length} runs, ${results.length - failed.length} passed, ${failed.length} failed (${results.reduce((a, r) => a + r.s, 0)} s)`);
for (const r of failed) console.log(`  ✘ ${r.label} – ${r.why}`);
process.exit(failed.length || !results.length ? 1 : 0);
