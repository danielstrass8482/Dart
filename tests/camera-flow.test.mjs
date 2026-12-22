/**
 * camera-flow.test.mjs — camera autoscoring, tablet ↔ phone.
 *
 * Part 1 (tablet, stubbed camera session): the test plays the phone by
 * writing events into the session doc. X01 501: camera off by default →
 * switched on → suggestion shown (marker, slot, OK) → OK → score updated,
 * sample "accepted" with image in Storage; override by a board tap →
 * "corrected"; tap without suggestion → frame request → "manual"; dismiss;
 * undo marks the sample undone and offers the suggestion again; paused
 * camera → no suggestions, manual input unchanged; camera off in the next
 * game; account deletion removes samples.
 * Part 2 (real phone page camera.html, synthetic camera stream): connect,
 * calibrate by tapping the 5 points, setup check, play; a dart thrown at T20
 * reaches the tablet as suggestion, OK → T20 entered; dart images are sent
 * only while the tablet has the camera on; takeout; camera moved → paused on
 * phone and tablet.
 *
 * Strictly offline: Firebase SDK stubbed (in-memory backend), nothing leaves
 * the machine. Usage: npm test -- --only=camera-flow  (BROWSER=webkit)
 */
import fs from "node:fs";
import { chromium as _chromium, webkit } from "playwright";
import { firebaseStubs } from "./fixtures/firebase-stubs.mjs";
import { guard, resolveTs } from "./fixtures/sessionRules.mjs";
const WEBKIT = process.env.BROWSER === "webkit";
const BASE = process.env.BASE || "http://localhost:8973";
const STORAGE = "https://stub-storage.test/";
const failures = [];
const check = (cond, msg) => { if (!cond) { failures.push(msg); console.log("  FAIL", msg); } else console.log("  ok ", msg); };
const SWV = fs.readFileSync("sw.js", "utf8").match(/SW_VERSION = "([^"]+)"/)[1];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 10000, step = 100) { const t0 = Date.now(); let v; while (Date.now() - t0 < ms) { if ((v = await fn())) return v; await sleep(step); } return v; }

// ── In-memory Firebase ───────────────────────────────────────────────
const docs = new Map(), files = new Map();
function backend(_s, op, path, data, uid) {
  if (!uid && /^(dart_users|dart_camera_samples)/.test(path)) return { error: "permission-denied" };
  const now = Date.now(); // dart_video_sessions: owner/peer rules (model of firestore.rules + storage.rules)
  if (op === "set") data = resolveTs(data, now);
  const denied = guard(docs, op, path, data, uid, now);
  if (denied) return { error: denied };
  if (op === "get") return { data: docs.get(path) ?? null };
  if (op === "set") docs.set(path, data);
  if (op === "update") { if (!docs.has(path)) return { error: "not-found" }; docs.set(path, { ...docs.get(path), ...data }); }
  if (op === "delete") docs.delete(path);
  if (op === "list") return { data: [...docs].filter(([k]) => k.startsWith(path + "/") && !k.slice(path.length + 1).includes("/")).map(([k, v]) => ({ id: k.slice(path.length + 1), data: v })) };
  if (op === "upload") files.set(path, data);
  if (op === "url") return files.has(path) ? { data: true } : { error: "storage/object-not-found" };
  if (op === "remove") files.delete(path);
  return {};
}
const STUBS = firebaseStubs(STORAGE);
const samples = () => [...docs].filter(([k]) => k.startsWith("dart_users/owner/camera_samples/")).map(([k, v]) => ({ id: k.split("/").pop(), ...v })).sort((a, b) => a.ts - b.ts);
const session = () => [...docs].find(([k, v]) => k.startsWith("dart_video_sessions/") && v.kind === "camera")?.[1];

async function newContext(browser, { user = null, viewport, init } = {}) {
  const ctx = await browser.newContext({ serviceWorkers: "block", viewport });
  await ctx.exposeBinding("__backend", backend);
  await ctx.route((url) => !["localhost", "127.0.0.1"].includes(url.hostname) && /^https?:$/.test(url.protocol), (r) => r.abort());
  await ctx.route(/gstatic\.com\/firebasejs\//, (r) => {
    const name = r.request().url().match(/firebase-([a-z-]+?)(?:-compat)?\.js/)?.[1];
    if (!STUBS[name]) return r.abort();
    r.fulfill({ contentType: "text/javascript", headers: { "Access-Control-Allow-Origin": "*" }, body: STUBS[name] });
  });
  await ctx.route(/recaptcha|unpkg\.com|fonts\.g/, (r) => r.fulfill({ contentType: "text/javascript", body: "" }));
  await ctx.route(/api\.qrserver\.com/, (r) => r.fulfill({ status: 204 }));
  await ctx.addInitScript((u) => {
    window.__stubUser = u;
    localStorage.setItem("dart_onboarding_done", "true");
    localStorage.setItem("dart_lang", "de");
    localStorage.setItem("dart_tts_enabled", "false");
  }, user);
  if (init) await ctx.addInitScript(init.fn, init.arg);
  const page = await ctx.newPage();
  page.__errors = [];
  page.on("pageerror", (e) => page.__errors.push(e.message));
  return { ctx, page };
}

const OWNER = { uid: "owner", isAnonymous: false, providerData: [] };
async function openTablet(browser) {
  const t = await newContext(browser, { user: OWNER, viewport: { width: 1180, height: 820 } });
  await t.page.goto(`${BASE}/index.html`, { waitUntil: "load" });
  await t.page.evaluate(() => window.splashPromise);
  await t.page.waitForFunction(() => !!window.dartDB && !!window.__camTablet);
  await t.page.evaluate(() => { window.dartDB.saveGame = async () => {}; });
  return t;
}
const startMatch = (page) => page.evaluate(async () => {
  const { state } = await import("./js/state.js");
  const x01 = await import("./js/x01.js?v=2");
  const players = ["Anna", "Ben"], per = (v) => players.map(() => structuredClone(v));
  state.cfg = { mode: "501", startScore: 501, players, playerIds: ["p1", "p2"], isBot: [false, false], botLevel: "none",
    totalSets: 1, setsToWin: 1, setWins: per(0), currentSet: 1, totalLegs: 1, legsToWin: 1, legWins: per(0), currentLeg: 1,
    rounds: 20, healthData: null, currentLegStarter: 0, nextLegStarter: 0, firstLegStarter: 0, context: "casual",
    accumulated: { turnScores: per([]), historicThrows: per([]), checkoutAttempts: per(0), checkoutHits: per(0), checkoutScores: per([]), first9: per(null) },
    legStatsHistory: [] };
  await x01.startX01(0);
});
const x01 = (page) => page.evaluate(async () => { const { state } = await import("./js/state.js"); return { scores: [...state.x01.scores], throws: state.x01.throws.map((t) => t.label), current: state.x01.current }; });
/** Board point (SVG units) of a field, from the test's synthetic helpers. */
const fieldPoint = (page, num, ring, across = 0.5, radial = 0.5) => page.evaluate(async (a) => (await import("./tests/fixtures/camSynth.js")).fieldPoint(...a), [num, ring, across, radial]);
async function tapBoard(page, p) {
  const c = await page.evaluate((p) => { const svg = document.getElementById("board-svg"); const pt = svg.createSVGPoint(); pt.x = p.x; pt.y = p.y; const q = pt.matrixTransform(svg.getScreenCTM()); return { x: q.x, y: q.y }; }, p);
  await page.mouse.click(c.x, c.y);
}
const ui = (page) => page.evaluate(() => ({
  suggest: !document.getElementById("cam-suggest").hidden ? document.getElementById("cam-suggest-label").textContent : null,
  ok: !document.getElementById("cam-suggest").hidden && !document.getElementById("cam-ok").hidden,
  slot: [0, 1, 2].map((i) => { const e = document.getElementById("lp-slot-" + i); return e.textContent + (e.classList.contains("cam-pending") ? "*" : ""); }),
  marker: document.querySelector("#board-svg-cam circle")?.getAttribute("cx") || null,
  toggle: document.getElementById("cam-toggle").textContent + "|" + document.getElementById("cam-toggle").className,
}));

const browser = WEBKIT ? await webkit.launch() : await _chromium.launch({ args: ["--use-fake-ui-for-media-stream"] });
try {
  // ══ Part 1: tablet with a stubbed camera session ═══════════════════
  console.log("— part 1: tablet, stubbed camera session");
  const { ctx: tctx, page: tab } = await openTablet(browser);
  await startMatch(tab);
  check((await ui(tab)).toggle.includes("AUS") && !(await ui(tab)).toggle.includes(" on"), "camera is off by default in a new game");
  await tab.click("#cam-toggle");
  await tab.waitForSelector("#cam-backdrop.visible");
  const code = await until(() => tab.textContent("#cam-code"));
  const url = await tab.textContent("#cam-url");
  check(/^[A-Z0-9]{20}$/.test(code) && url === `${BASE}/camera.html?camsession=${code}` && session()?.kind === "camera", `dialog shows code + link to camera.html (${url})`);
  check(session().ownerUid === "owner" && session().peerUid === null && typeof session().createdAt === "number", "session doc: ownerUid = tablet, peerUid empty until the phone joins, createdAt set");
  // the "phone" connects and is ready
  const sessPath = `dart_video_sessions/${code}`;
  const calib = { id: 1, toBoard: [1, 0, 0, 0, 1, 0, 0, 0, 1], points: [], elevation: 64, hfov: 66, bullErrMm: 0.8, roi: { x0: 0, y0: 0, x1: 900, y1: 700 } };
  docs.set(sessPath, { ...docs.get(sessPath), status: "connected", cameraId: "cam-test", appVersion: "t", cam: { state: "play", reason: null, w: 1280, h: 720, calib }, events: [], evSeq: 0 });
  await until(() => tab.evaluate(() => /bereit/.test(document.getElementById("cam-status").textContent)));
  await tab.click("#btn-cam-onoff");
  await until(async () => (await ui(tab)).toggle.includes("AN"));
  check(!(await tab.isVisible("#cam-backdrop")) && session().tablet?.on === true, "switched on: dialog closes, phone is told (tablet.on)");

  let seq = 0;
  const jpeg = (n) => ({ __bytes: Buffer.alloc(n, 7).toString("base64") });
  const phoneEvent = (ev, imgBytes = 3000) => {
    const d = docs.get(sessPath);
    if (ev.imgId) docs.set(`dart_video_sessions/${code}_i_${ev.imgId}`, { code, img: jpeg(imgBytes), bytes: imgBytes, w: 800, h: 600, roi: calib.roi, scale: 0.8, ts: Date.now() });
    docs.set(sessPath, { ...d, events: [...d.events, { ...ev, seq: ++seq, ts: Date.now() }].slice(-16), evSeq: seq });
  };
  const t20 = await fieldPoint(tab, 20, "T"), d16 = await fieldPoint(tab, 16, "D"), s5 = await fieldPoint(tab, 5, "S"), t19 = await fieldPoint(tab, 19, "T");
  phoneEvent({ type: "resumed", id: "1-start", imgId: "1-1r" });
  phoneEvent({ type: "dart", id: "1-d2", imgId: "1-2", beforeId: "1-1r", svgX: t20.x, svgY: t20.y, label: "T20", score: 60, conf: 0.93 });
  let u = await until(async () => { const v = await ui(tab); return v.suggest ? v : null; });
  check(u?.suggest === "📷 T20" && u.ok && u.slot[0] === "📷 T20*" && Math.abs(+u.marker - t20.x) < 0.5, `suggestion shown: label + OK, marker, throw slot (${JSON.stringify(u)})`);
  // the overlay buttons must not cover a scoring field: board points under them are outside the double ring
  const cover = await tab.evaluate(() => {
    const svg = document.getElementById("board-svg"), m = svg.getScreenCTM().inverse();
    return ["cam-suggest", "cam-toggle"].map((id) => {
      const r = document.getElementById(id).getBoundingClientRect();
      return Math.min(...[[r.left, r.top], [r.right, r.top], [r.left, r.bottom], [r.right, r.bottom], [(r.left + r.right) / 2, r.top], [r.right, (r.top + r.bottom) / 2]].map(([x, y]) => {
        const p = new DOMPoint(x, y).matrixTransform(m); return Math.hypot(p.x - 210, p.y - 210);
      }));
    });
  });
  check(cover.every((d) => d > 184), `suggestion panel and camera button lie outside the scoring area (min. distance ${cover.map((d) => d.toFixed(0)).join(", ")} > 184)`);
  if (process.env.SHOTS) {
    await tab.screenshot({ path: `${process.env.SHOTS}/tablet-suggestion-${WEBKIT ? "webkit" : "chromium"}.png` });
    await sleep(400);
  }
  check((await x01(tab)).scores[0] === 501, "nothing scored before OK");
  await tab.click("#cam-ok");
  let g = await x01(tab);
  check(g.scores[0] === 501 && g.throws.join() === "T20", `OK enters T20 (throws ${g.throws})`);
  let s = await until(() => samples().find((x) => x.outcome === "accepted" && x.imagePath));
  check(s && s.appVersion === SWV && s.suggestion.label === "T20" && s.final.label === "T20" && s.correct.exact && s.sessionId?.endsWith(code) && s.cameraId === "cam-test" && s.calib?.elevation === 64 && s.userId === "owner", `sample "accepted" with suggestion/final/calibration/session/camera (${s && JSON.stringify({ o: s.outcome, c: s.correct, sess: s.sessionId })})`);
  check(s && s.imagePath === `dart_camera_samples/owner/${s.sessionId}/1-2.jpg` && files.get(s.imagePath)?.type === "image/jpeg" && s.imgBytes === 3000, `after-image in Storage under the owner's uid (${s?.imagePath})`);
  check(s && s.beforePath === `dart_camera_samples/owner/${s.sessionId}/1-1r.jpg` && files.has(s.beforePath), `before-image = empty-board reference (${s?.beforePath})`);
  check(!docs.has(`dart_video_sessions/${code}_i_1-2`), "temporary image doc deleted after the copy");

  // override by tapping the board
  phoneEvent({ type: "dart", id: "1-d3", imgId: "1-3", beforeId: "1-2", svgX: d16.x, svgY: d16.y, label: "D16", score: 32, conf: 0.7 });
  await until(async () => (await ui(tab)).suggest === "📷 D16");
  await tapBoard(tab, s5);
  g = await x01(tab);
  check(g.throws.join() === "T20,5", `tap overrides the suggestion (throws ${g.throws})`);
  s = await until(() => samples().find((x) => x.outcome === "corrected" && x.imagePath));
  check(s && s.suggestion.label === "D16" && s.final.label === "5" && s.correct.exact === false && s.beforePath?.endsWith("/1-2.jpg"), `sample "corrected": suggestion D16, final 5, before = previous dart`);
  check(!(await ui(tab)).suggest, "suggestion gone after the tap");

  // undo: sample undone, suggestion offered again; tap the right field
  const before = samples().length;
  await tab.click("#x01-undo");
  u = await until(async () => { const v = await ui(tab); return v.suggest ? v : null; });
  check(u?.suggest === "📷 D16" && samples().find((x) => x.outcome === "corrected").undone === true, "undo: sample marked undone, suggestion D16 offered again");
  await tab.click("#cam-ok");
  g = await x01(tab);
  check(g.throws.join() === "T20,D16", `re-confirmed after undo (throws ${g.throws})`);
  await until(() => samples().length === before + 1);

  // a dart without suggestion → manual, frame requested from the phone
  await tapBoard(tab, t19);
  const req = await until(() => session().frameReq, 6000);
  check(!!req?.id, `no suggestion: tablet asks the phone for the frame after the grace period (${req?.id})`);
  phoneEvent({ type: "frame", id: req.id, reqId: req.id, imgId: "1-4", beforeId: "1-3" });
  s = await until(() => samples().find((x) => x.outcome === "manual" && x.imagePath));
  check(s && s.suggestion === null && s.final.label === "T19" && s.imagePath.endsWith("/1-4.jpg"), "sample \"manual\" with the requested image");
  g = await until(async () => { const v = await x01(tab); return v.current === 1 ? v : null; });
  check(g?.scores[0] === 501 - 60 - 32 - 57, `visit scored normally: 501 → ${g?.scores[0]}`);

  // late suggestion (arrives right after a manual tap) belongs to that dart
  await tapBoard(tab, t20);
  phoneEvent({ type: "dart", id: "1-d5", imgId: "1-5", beforeId: "1-4r", svgX: t20.x, svgY: t20.y, label: "T20", score: 60, conf: 0.9 });
  s = await until(() => samples().find((x) => x.imagePath?.endsWith("/1-5.jpg")));
  check(s && s.outcome === "manual" && s.suggestion?.label === "T20" && s.correct?.exact, "suggestion arriving just after a tap is attached to that dart (no shift)");
  check(!(await ui(tab)).suggest, "…and not shown as a new suggestion");

  // dismiss a false suggestion
  phoneEvent({ type: "dart", id: "1-d6", imgId: "1-6", svgX: s5.x, svgY: s5.y, label: "5", score: 5, conf: 0.4 });
  await until(async () => (await ui(tab)).suggest === "📷 5");
  await tab.click("#cam-x");
  s = await until(() => samples().find((x) => x.outcome === "dismissed"));
  check(s && s.final === null && !(await ui(tab)).suggest && (await x01(tab)).throws.length === 1, "✕ dismisses: sample \"dismissed\", nothing scored");

  // camera paused (moved): no suggestions, manual input works
  const d = docs.get(sessPath);
  docs.set(sessPath, { ...d, cam: { ...d.cam, reason: "moved" } });
  phoneEvent({ type: "paused", reason: "moved", id: "1-p" });
  u = await until(async () => { const v = await ui(tab); return v.suggest?.includes("verschoben") ? v : null; });
  check(u && !u.ok && u.toggle.includes("paused"), `paused: "Kamera verschoben – neu kalibrieren" on the tablet, no OK (${u?.suggest})`);
  phoneEvent({ type: "dart", id: "1-d7", imgId: "1-7", svgX: t20.x, svgY: t20.y, label: "T20", score: 60, conf: 0.9 });
  await sleep(400);
  const n0 = samples().length;
  await tapBoard(tab, s5);
  await sleep(500);
  g = await x01(tab);
  check(g.throws.join() === "T20,5" && samples().length === n0 && !(await ui(tab)).ok, "while paused: no suggestion, manual tap scores as always, no sample");

  // next game: camera off again; session stays connected
  await startMatch(tab);
  check((await ui(tab)).toggle.includes("AUS") && session().tablet?.on === false, "next game starts with the camera off");
  // stats view
  await tab.evaluate(() => { document.querySelector('.home-tab[data-tab="statistiken"]')?.click(); });
  const acc = await tab.evaluate(async () => {
    const box = document.getElementById("cam-accuracy");
    box.querySelector("#btn-cam-acc").click();
    for (let i = 0; i < 50 && !box.querySelector("table"); i++) await new Promise((r) => setTimeout(r, 100));
    return { rows: [...box.querySelectorAll("tbody tr")].map((r) => [...r.cells].map((c) => c.textContent).join("|")), map: box.querySelectorAll("#cam-map line").length };
  });
  // counted: T20 (OK), D16 (OK after undo), T19 (manual), T20 (manual + late suggestion); undone + dismissed excluded
  check(acc.rows.length === 2 && /^Gesamt\|4\|100 %\|100 %\|100 %\|2 \/ 0 \/ 2$/.test(acc.rows[0]) && acc.map === 0, `accuracy view: 4 darts, 3 suggestions all exact, OK/corr/manual 2/0/2 (${acc.rows[0]}, ${acc.map} correction lines)`);
  // disconnect removes session + temp docs
  await tab.evaluate(() => document.getElementById("cam-toggle").click());
  await tab.click("#btn-cam-disconnect");
  await until(() => ![...docs.keys()].some((k) => k.startsWith(`dart_video_sessions/${code}`)));
  check(![...docs.keys()].some((k) => k.startsWith("dart_video_sessions/")), "disconnect deletes the session and leftover temporary images");
  // account deletion removes the samples
  const nS = samples().length;
  await tab.evaluate(async () => { try { await window.deleteUserAccount(); } catch (e) { /* stub has no real user deletion */ } });
  check(nS > 0 && samples().length === 0, `account deletion removes camera samples (${nS} → ${samples().length})`);
  check(!tab.__errors.length, `no page errors ${tab.__errors.join(" | ")}`);
  await tctx.close();

  // ══ Part 2: real phone page with a synthetic camera ════════════════
  console.log("— part 2: phone page camera.html (synthetic camera stream)");
  docs.clear(); files.clear();
  const t2 = await openTablet(browser);
  await startMatch(t2.page);
  await t2.page.click("#cam-toggle");
  const code2 = await until(() => t2.page.textContent("#cam-code"));
  // Synthetic camera: a canvas with rendered frames (tests/fixtures/camSynth.js), switched by __show(name).
  // Chromium plays its captureStream() in the page's <video>; Playwright's WebKit cannot play a canvas
  // MediaStream, so there the <video> element's frames are taken from the canvas instead (test-only patch).
  const fakeCamera = (patchVideo) => {
    if (!location.protocol.startsWith("http")) return; // also runs for the initial about:blank
    window.__camCheckSeconds = 1.5;
    const W = 1280, H = 720, canvas = document.createElement("canvas");
    canvas.width = W; canvas.height = H;
    const g = canvas.getContext("2d");
    const synth = async () => {
      const S = await import(new URL("/tests/fixtures/camSynth.js", location.href).href); // absolute: the init script has no base URL in WebKit
      const tex = S.boardTexture(960), cam = S.makeCamera({ w: W, h: H, el: 64, az: -55, distMm: 520 });
      const empty = S.renderBoard(cam, tex);
      const t20 = S.drawDart(empty, cam, S.fieldPoint(20, "T"));
      const two = S.drawDart(t20, cam, S.fieldPoint(16, "D"));
      const moved = S.renderBoard(S.makeCamera({ w: W, h: H, el: 64, az: -55, distMm: 520, shift: { x: 9, y: 4 } }), tex);
      const frames = { empty, t20, two, moved, hand: S.occlude(empty, { x: 0.5, y: 0.8, r: 0.2 }) };
      let cur = "empty", seed = 1;
      window.__show = (n) => { cur = n; };
      const draw = () => { const f = S.light(frames[cur], { seed: (seed++ % 4) + 1, noise: 2 }); g.putImageData(new ImageData(f.data, W, H), 0, 0); };
      draw(); setInterval(draw, 66);
      const { CAL_POINTS } = await import(new URL("/js/camVision.js", location.href).href);
      window.__calTaps = CAL_POINTS.map((p) => cam.boardToImage(p.x, p.y));
    };
    if (patchVideo) {
      const isCam = (v) => v instanceof HTMLVideoElement && v.id === "cam-video" && v.srcObject;
      const draw = CanvasRenderingContext2D.prototype.drawImage;
      CanvasRenderingContext2D.prototype.drawImage = function (src, ...a) { return draw.call(this, isCam(src) ? canvas : src, ...a); };
      for (const [k, v] of [["videoWidth", W], ["videoHeight", H]]) {
        const d = Object.getOwnPropertyDescriptor(HTMLVideoElement.prototype, k);
        Object.defineProperty(HTMLVideoElement.prototype, k, { configurable: true, get() { return isCam(this) ? v : d.get.call(this); } });
      }
      const rs = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "readyState");
      Object.defineProperty(HTMLMediaElement.prototype, "readyState", { configurable: true, get() { return isCam(this) ? 4 : rs.get.call(this); } });
      const play = HTMLVideoElement.prototype.play;
      HTMLVideoElement.prototype.play = function () { return isCam(this) ? Promise.resolve() : play.call(this); };
      HTMLVideoElement.prototype.requestVideoFrameCallback = function (cb) { return setTimeout(() => cb(performance.now(), {}), 66); };
    }
    if (!navigator.mediaDevices) Object.defineProperty(navigator, "mediaDevices", { value: {} });
    let ready = null;
    const fake = async () => { await (ready ||= synth()); return canvas.captureStream(15); };
    // prototype + instance: WebKit does not always keep a property set on the instance this early
    if (window.MediaDevices) Object.defineProperty(MediaDevices.prototype, "getUserMedia", { configurable: true, writable: true, value: fake });
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", { configurable: true, value: fake });
  };
  const ph = await newContext(browser, { viewport: { width: 420, height: 860 }, init: { fn: fakeCamera, arg: WEBKIT } });
  const phone = ph.page;
  phone.on("console", (m) => { if (m.type() === "warning" || m.type() === "error") console.log("  [phone]", m.text()); });
  const res = await phone.goto(`${BASE}/camera.html?camsession=${code2}`, { waitUntil: "load" });
  check(res.status() === 200, "camera.html loads");
  await phone.waitForFunction((c) => document.getElementById("cam-info").textContent.includes(c), code2);
  await until(() => t2.page.evaluate(() => /verbunden/.test(document.getElementById("cam-status").textContent)));
  check(true, "phone connected (guest), tablet shows it");
  check(docs.get(`dart_video_sessions/${code2}`).peerUid === "guest", "phone joined: peerUid = its uid");
  // a third signed-in user (other uid) cannot join the session nor read/write its images
  const ev = await newContext(browser, { viewport: { width: 420, height: 860 }, init: { fn: () => { window.__guestUid = "intruder"; } } });
  await ev.page.goto(`${BASE}/camera.html?camsession=${code2}`, { waitUntil: "load" });
  await until(() => ev.page.evaluate(() => /abgelaufen/.test(document.getElementById("cam-banner")?.textContent + document.getElementById("cam-info")?.textContent)), 8000);
  check(docs.get(`dart_video_sessions/${code2}`).peerUid === "guest", "third user cannot join a camera session with a peer");
  const tmp = `dart_video_sessions/${code2}_i_9-9`;
  check(backend(null, "set", tmp, { code: code2 }, "intruder").error && backend(null, "get", `dart_video_sessions/${code2}`, null, "intruder").error && !backend(null, "set", tmp, { code: code2 }, "guest").error && !backend(null, "delete", tmp, null, "owner").error, "temporary images: participants only");
  await ev.ctx.close();
  await phone.click("#btn-cam-start");
  await phone.waitForSelector("#step-calib:not([hidden])", { timeout: 20000 }).catch(async (e) => { console.log("  phone:", await phone.textContent("#cam-banner"), phone.__errors.join(" | ")); throw e; });
  const vw = await until(() => phone.evaluate(() => window.__cam.W));
  check(vw === 1280, `camera delivered ${vw}×${await phone.evaluate(() => window.__cam.H)}`);
  // tap the 5 calibration points on the live view
  const taps = await until(() => phone.evaluate(() => window.__calTaps));
  if (process.env.SHOTS) await sleep(500);
  for (const p of taps) {
    const c = await phone.evaluate((p) => { const r = document.getElementById("cam-overlay").getBoundingClientRect(); return { x: r.left + p.x / window.__cam.W * r.width, y: r.top + p.y / window.__cam.H * r.height }; }, p);
    await phone.mouse.click(c.x, c.y);
  }
  if (process.env.SHOTS) await phone.screenshot({ path: `${process.env.SHOTS}/phone-calibration.png`, fullPage: true });
  check(await phone.isEnabled("#btn-calib-done"), "5 taps → calibration can be finished");
  const gridPx = await phone.evaluate(() => {
    const c = document.getElementById("cam-overlay"), d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
    let n = 0; for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 100 && d[i + 1] > 150 && d[i + 2] > 150 && d[i] < 140) n++;
    return n;
  });
  check(gridPx > 2000, `projected segment grid drawn over the live view (${gridPx} grid pixels)`);
  await phone.click("#btn-calib-done");
  await phone.waitForSelector("#cam-lights li", { timeout: 20000 });
  const lights = await phone.evaluate(() => [...document.querySelectorAll("#cam-lights li")].map((l) => `${l.dataset.id}:${l.className}:${l.querySelector(".val").textContent}`));
  console.log("  setup check:", lights.join(" "));
  check(!lights.some((l) => l.includes(":red:")), "setup check of the synthetic setup has no red item");
  if (process.env.SHOTS) await phone.screenshot({ path: `${process.env.SHOTS}/phone-setup-check.png`, fullPage: true });
  check(await phone.isDisabled("#btn-play"), "play needs the checklist");
  await phone.check("#chk-flight"); await phone.check("#chk-charge");
  check(await phone.isEnabled("#btn-play"), "checklist confirmed → play enabled");
  await phone.click("#btn-play");
  await until(() => t2.page.evaluate(() => /bereit/.test(document.getElementById("cam-status").textContent)));
  check(true, "tablet: camera ready");
  // camera still off on the tablet → dart is detected, but no image is sent
  await phone.evaluate(() => window.__show("hand")); await sleep(400);
  await phone.evaluate(() => window.__show("t20"));
  const ev0 = await until(() => session()?.events?.find((e) => e.type === "dart"), 15000);
  check(ev0?.label === "T20" && !ev0.imgId, `dart detected on the phone (${ev0?.label}); camera off on the tablet → no image`);
  check(!(await ui(t2.page)).suggest, "tablet (camera off) shows no suggestion");
  await phone.evaluate(() => window.__show("empty"));
  await until(() => session()?.events?.some((e) => e.type === "takeout"), 15000);
  check(true, "takeout detected");
  // switch on, throw T20 → suggestion → OK
  await t2.page.click("#btn-cam-onoff");
  await until(async () => (await phone.textContent("#cam-play-tablet")).includes("AN"));
  await phone.evaluate(() => window.__show("hand")); await sleep(400);
  await phone.evaluate(() => window.__show("t20"));
  const u2 = await until(async () => { const v = await ui(t2.page); return v.suggest ? v : null; }, 15000);
  check(u2?.suggest === "📷 T20", `tablet shows the phone's suggestion (${u2?.suggest})`);
  await t2.page.click("#cam-ok");
  const g2 = await x01(t2.page);
  check(g2.scores[0] === 501 && g2.throws.join() === "T20", "OK → T20 entered");
  const s2 = await until(() => samples().find((x) => x.outcome === "accepted" && x.imagePath), 10000);
  const img = s2 && files.get(s2.imagePath);
  const jpgBytes = img ? Buffer.from(img.b64, "base64") : null;
  check(jpgBytes && jpgBytes[0] === 0xff && jpgBytes[1] === 0xd8 && s2.imgW <= 1024 && s2.imgH <= 1024 && s2.beforePath, `real JPEG stored (${jpgBytes?.length} bytes, ${s2?.imgW}×${s2?.imgH}), before-image ${s2?.beforePath ? "stored" : "missing"}`);
  console.log(`  measured: after-image ${(jpgBytes?.length / 1024).toFixed(0)} KB (synthetic frame — real board photos are larger, see report)`);
  check(s2?.calib?.boardPx?.short > 300 && "cameraLabel" in s2.calib && "zoom" in s2.calib, `sample also carries board size in px, camera name, zoom (${JSON.stringify([s2?.calib?.boardPx, s2?.calib?.cameraLabel, s2?.calib?.zoom])})`);
  check(s2?.calib?.toBoard?.length === 9 && s2.calib.elevation > 55 && s2.calib.elevation < 72, `sample carries the phone's homography + angle (${s2?.calib?.elevation}°)`);
  // second dart
  await phone.evaluate(() => window.__show("two"));
  const u3 = await until(async () => { const v = await ui(t2.page); return v.suggest ? v : null; }, 15000);
  check(u3?.suggest === "📷 D16", `second dart: ${u3?.suggest}`);
  // camera moved → paused on both sides
  await phone.evaluate(() => window.__show("moved"));
  const banner = await until(() => phone.evaluate(() => !document.getElementById("cam-banner").hidden && document.getElementById("cam-banner").textContent), 15000);
  check(/verschoben/.test(banner || ""), `phone: "${banner}"`);
  const u4 = await until(async () => { const v = await ui(t2.page); return v.suggest?.includes("verschoben") ? v : null; }, 10000);
  check(!!u4 && !u4.ok, "tablet: paused, suggestion withdrawn, no OK");
  check(!phone.__errors.length && !t2.page.__errors.length, `no page errors ${[...phone.__errors, ...t2.page.__errors].join(" | ")}`);
  const cfgOf = (f) => fs.readFileSync(f, "utf8").match(/apiKey:[\s\S]*?measurementId: "[^"]*"|FIREBASE_APP_CHECK_RECAPTCHA_KEY = "[^"]*"/g).join().replace(/\s+/g, " ");
  check(cfgOf("camera.html") === cfgOf("index.html"), "camera.html uses the same Firebase config as index.html");
  await ph.ctx.close(); await t2.ctx.close();
} finally {
  await browser.close();
}
if (failures.length) { console.error(`\n${failures.length} failed:\n  ` + failures.join("\n  ")); process.exit(1); }
console.log("\ncamera-flow: all passed");
