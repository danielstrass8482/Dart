/**
 * camera-tap.test.mjs — a calibration tap must land under the finger
 * (camera.html, js/cameraRemote.js), and the tablet board must accept taps
 * whatever the camera does.
 *
 * Phone: mobile emulation close to a Galaxy S25+ (384 px wide, DPR 3, touch)
 * and a small DPR 2 phone, portrait + landscape, fake cameras 1080p / 4K / 4:3
 * in both orientations, each after: start, lens change, zoom, toolbar height
 * change. Measured per tap: stored image point against the point of the video
 * under the finger (px), drawn point against the finger (CSS px). The fake
 * picture encodes its coordinates as colours, so the loupe content can be
 * checked too. Then: rotation, late size changes, drag, second finger.
 * Tablet: board taps with the camera waiting, active, suggesting, paused, dropped, off.
 *
 * Offline (Firebase stubbed). Usage: npm test -- --only=camera-tap
 * (BROWSER=webkit; MEASURE=1 only prints the phone table; SHOTS=<dir>)
 */
import { chromium, webkit } from "playwright";
import { firebaseStubs } from "./fixtures/firebase-stubs.mjs";

const WEBKIT = process.env.BROWSER === "webkit", MEASURE = !!process.env.MEASURE;
const BASE = process.env.BASE || "http://localhost:8973";
const failures = [];
const check = (cond, msg) => { if (!cond) { failures.push(msg); console.log("  FAIL", msg); } else console.log("  ok ", msg); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const STUBS = firebaseStubs("https://stub-storage.test/");
const CODE = "ABCDEFGHJKMNPQRSTUVW";

const fakePhone = (cfg) => {
  if (!location.protocol.startsWith("http")) return;
  localStorage.setItem("dart_lang", "de");
  const canvas = document.createElement("canvas"), g = canvas.getContext("2d");
  const P = window.__phone = { W: 0, H: 0, zoom: 1 };
  const draw = () => { // red = x, green = y
    const { W, H } = P, a = g.createLinearGradient(0, 0, W, 0), b = g.createLinearGradient(0, 0, 0, H);
    a.addColorStop(0, "#000"); a.addColorStop(1, "#f00"); b.addColorStop(0, "#000"); b.addColorStop(1, "#0f0");
    g.globalCompositeOperation = "source-over"; g.fillStyle = a; g.fillRect(0, 0, W, H);
    g.globalCompositeOperation = "lighter"; g.fillStyle = b; g.fillRect(0, 0, W, H);
  };
  P.size = (w, h) => { P.W = canvas.width = w; P.H = canvas.height = h; draw(); if (cfg.patchVideo) document.getElementById("cam-video")?.dispatchEvent(new Event("resize")); };
  P.size(cfg.w, cfg.h); if (!cfg.patchVideo) setInterval(draw, 100); // a captured stream needs new frames
  if (cfg.patchVideo) { // Playwright's WebKit cannot play a canvas stream
    const isCam = (v) => v instanceof HTMLVideoElement && v.id === "cam-video" && v.srcObject;
    const drawImage = CanvasRenderingContext2D.prototype.drawImage;
    CanvasRenderingContext2D.prototype.drawImage = function (src, ...a) { return drawImage.call(this, isCam(src) ? canvas : src, ...a); };
    for (const [k, v] of [["videoWidth", () => P.W], ["videoHeight", () => P.H], ["readyState", () => 4]]) {
      const proto = k === "readyState" ? HTMLMediaElement.prototype : HTMLVideoElement.prototype, d = Object.getOwnPropertyDescriptor(proto, k);
      Object.defineProperty(proto, k, { configurable: true, get() { return isCam(this) ? v() : d.get.call(this); } });
    }
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () { return isCam(this) ? Promise.resolve() : play.call(this); };
    HTMLVideoElement.prototype.requestVideoFrameCallback = function (cb) { return setTimeout(() => cb(performance.now(), {}), 66); };
  }
  const devices = [{ deviceId: "m", label: "Back Camera" }, { deviceId: "t", label: "Back Telephoto Camera" }, { deviceId: "u", label: "Back Ultra Wide Camera" }], keep = [];
  const gum = async ({ video: v }) => {
    const dev = devices.find((d) => d.deviceId === v.deviceId?.exact) || devices[0];
    const stream = canvas.captureStream(15), tr = stream.getVideoTracks()[0];
    keep.push(stream, tr); P.zoom = 1;
    const own = (o, k, value) => Object.defineProperty(o, k, { configurable: true, value });
    own(tr, "label", dev.label);
    own(tr, "getSettings", () => ({ deviceId: dev.deviceId, frameRate: 30, zoom: P.zoom }));
    own(tr, "getCapabilities", () => ({ zoom: { min: 1, max: 10, step: 0.1 } }));
    // sizeOnZoom: the phone delivers another frame size while the zoom is applied
    own(tr, "applyConstraints", async (c) => { P.zoom = c.advanced[0].zoom; if (P.sizeOnZoom) { P.size(...P.sizeOnZoom); await new Promise((r) => setTimeout(r, 400)); } });
    own(stream, "getVideoTracks", () => [tr]); own(stream, "getTracks", () => [tr]);
    return stream;
  };
  if (!navigator.mediaDevices) Object.defineProperty(navigator, "mediaDevices", { value: {} });
  for (const [k, value] of [["getUserMedia", gum], ["enumerateDevices", async () => devices.map((d) => ({ kind: "videoinput", ...d }))]]) {
    if (window.MediaDevices) Object.defineProperty(MediaDevices.prototype, k, { configurable: true, writable: true, value });
    Object.defineProperty(navigator.mediaDevices, k, { configurable: true, value });
  }
};

const browser = WEBKIT ? await webkit.launch() : await chromium.launch({ args: ["--use-fake-ui-for-media-stream"] });
async function context(opts, backend, init, arg) {
  const ctx = await browser.newContext({ serviceWorkers: "block", ...opts });
  await ctx.exposeBinding("__backend", backend);
  await ctx.route((u) => !["localhost", "127.0.0.1"].includes(u.hostname) && /^https?:$/.test(u.protocol), (r) => {
    const name = r.request().url().match(/gstatic\.com\/firebasejs\/.*firebase-([a-z-]+?)(?:-compat)?\.js/)?.[1];
    if (!STUBS[name]) return r.abort();
    r.fulfill({ contentType: "text/javascript", headers: { "Access-Control-Allow-Origin": "*" }, body: STUBS[name] });
  });
  await ctx.addInitScript(init, arg);
  const page = await ctx.newPage();
  page.__errors = [];
  page.on("pageerror", (e) => page.__errors.push(e.message));
  return { ctx, page };
}

async function phone(vp, dpr, w, h) {
  const { ctx, page } = await context({ viewport: vp, deviceScaleFactor: dpr, hasTouch: true, isMobile: true }, () => ({ error: "not-found" }), fakePhone, { w, h, patchVideo: WEBKIT });
  await page.goto(`${BASE}/camera.html?camsession=${CODE}`, { waitUntil: "load" });
  await page.click("#btn-cam-start:not([disabled])");
  await page.waitForSelector("#step-calib:not([hidden])", { timeout: 20000 });
  const cdp = WEBKIT ? null : await ctx.newCDPSession(page);
  const settled = async () => { await page.waitForFunction(() => !window.__cam.switching); await sleep(150); };
  /** Client position (whole px) next to a fraction of the picture, with its exact fraction; the picture = video element's content box, computed here independently. */
  const at = (fx, fy) => page.evaluate(([fx, fy]) => {
    const v = document.getElementById("cam-video"), r = v.getBoundingClientRect(), W = window.__phone.W, H = window.__phone.H;
    const fill = getComputedStyle(v).objectFit === "fill", k = Math.min(r.width / W, r.height / H), w = fill ? r.width : W * k, h = fill ? r.height : H * k;
    const x0 = r.left + (r.width - w) / 2, y0 = r.top + (r.height - h) / 2;
    const x = Math.round(x0 + fx * w), y = Math.round(y0 + fy * h); // whole CSS px: WebKit rounds pointer positions
    return { x, y, fx: (x - x0) / w, fy: (y - y0) / h, stretch: (r.width / r.height) / (W / H), W, H };
  }, [fx, fy]);
  /** Finger down (stays down). */
  const touch = (type, pts) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: pts.map((p, id) => ({ x: p.x, y: p.y, id })) });
  const down = (p) => (WEBKIT ? page.mouse.move(p.x, p.y).then(() => page.mouse.down()) : touch("touchStart", [p]));
  const move = (p) => (WEBKIT ? page.mouse.move(p.x, p.y) : touch("touchMove", [p]));
  const up = () => (WEBKIT ? page.mouse.up() : touch("touchEnd", []));
  const reset = () => page.evaluate(() => document.getElementById("btn-calib-reset").click());
  /** What the page stored / drew for the last point. */
  const last = () => page.evaluate(() => {
    const c = document.getElementById("cam-overlay"), r = c.getBoundingClientRect(), d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
    let n = 0, sx = 0, sy = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 200 && d[i] > 190 && d[i + 1] > 150 && d[i + 2] < 90) { n++; sx += i / 4 % c.width; sy += Math.floor(i / 4 / c.width); }
    const lp = document.getElementById("cam-loupe"), q = lp.hidden ? null : [...lp.getContext("2d").getImageData(62, 62, 1, 1).data];
    const cr = document.getElementById("cam-cross"), b = cr && !cr.hidden ? cr.getBoundingClientRect() : null;
    return { tap: window.__cam.taps.at(-1), n: window.__cam.taps.length, dot: n ? { x: r.left + (sx / n + .5) / c.width * r.width, y: r.top + (sy / n + .5) / c.height * r.height } : null, loupe: q && { x: q[0] / 255, y: q[1] / 255 }, cross: b && { x: b.left + b.width / 2, y: b.top + b.height / 2 }, note: document.getElementById("cam-lens-note").textContent };
  });
  /** Taps the four edges + bull of a board in the picture, one at a time; worst errors. */
  const measure = async () => {
    await page.evaluate(() => document.getElementById("cam-stage").scrollIntoView({ block: "start" }));
    const e = { image: 0, drawn: 0, loupe: 0, cross: 0, stretch: 1, missing: 0 };
    for (const [fx, fy] of [[0.5, 0.3], [0.8, 0.5], [0.5, 0.7], [0.2, 0.5], [0.5, 0.5]]) {
      await reset();
      const p = await at(fx, fy);
      await down(p); const s = await last(); await up();
      if (!s.tap) { e.missing++; continue; }
      e.stretch = p.stretch;
      e.image = Math.max(e.image, Math.hypot(s.tap.x - p.fx * p.W, s.tap.y - p.fy * p.H));
      e.drawn = Math.max(e.drawn, s.dot ? Math.hypot(s.dot.x - p.x, s.dot.y - p.y) : 999);
      e.loupe = Math.max(e.loupe, s.loupe ? Math.hypot(s.loupe.x - p.fx, s.loupe.y - p.fy) : 9);
      e.cross = Math.max(e.cross, s.cross ? Math.hypot(s.cross.x - p.x, s.cross.y - p.y) : 999);
    }
    await reset();
    return e;
  };
  const lens = async (n) => { await page.evaluate((n) => document.querySelectorAll(".cam-chip")[n].click(), n); await settled(); };
  const zoom = async (v) => { await page.evaluate((v) => { const z = document.getElementById("cam-zoom"); z.value = v; z.dispatchEvent(new Event("change", { bubbles: true })); }, v); await settled(); };
  return { ctx, page, at, down, move, up, touch, last, measure, lens, zoom, settled, reset };
}
const S25 = { width: 384, height: 700 }, LAND = { width: 780, height: 340 }; // visible page area incl. browser toolbars
const good = (e) => !e.missing && e.image < 2 && e.drawn < 1.5 && e.loupe < 0.03 && e.cross < 1 && Math.abs(e.stretch - 1) < 0.01;
const row = (e) => `image ${e.image.toFixed(1)} px · drawn ${e.drawn.toFixed(1)} CSS px · picture stretched ×${e.stretch.toFixed(2)}${e.missing ? ` · ${e.missing} taps lost` : ""}`;

try {
  console.log("— phone: every tap under the finger");
  for (const [name, vp, dpr, w, h] of [
    ["S25+ portrait 1080×1920", S25, 3, 1080, 1920], ["S25+ portrait 2160×3840", S25, 3, 2160, 3840], ["S25+ portrait 4:3 1440×1920", S25, 3, 1440, 1920],
    ["S25+ portrait, landscape frame 1920×1080", S25, 3, 1920, 1080], ["S25+ landscape 3840×2160", LAND, 3, 3840, 2160], ["S25+ landscape 4:3 1920×1440", LAND, 3, 1920, 1440],
    ["small phone DPR 2 720×1280", { width: 360, height: 560 }, 2, 720, 1280],
  ]) {
    const p = await phone(vp, dpr, w, h);
    const steps = { start: async () => {}, "tele": () => p.lens(1), "tele, zoom 3×": () => p.zoom(3), "ultra-wide": () => p.lens(2),
      "toolbar hidden (+56 px)": async () => { await p.page.setViewportSize({ width: vp.width, height: vp.height + 56 }); await sleep(200); },
      "toolbar back": async () => { await p.page.setViewportSize(vp); await sleep(200); } };
    for (const [step, fn] of Object.entries(steps)) {
      await fn();
      const e = await p.measure();
      if (MEASURE) console.log(`  ${name} | ${step} | ${row(e)}`); else check(good(e), `${name}, ${step}: ${row(e)}`);
    }
    if (process.env.SHOTS && w === 1080) { const q = await p.at(0.5, 0.3); await p.down(q); await p.page.screenshot({ path: `${process.env.SHOTS}/tap-${WEBKIT ? "webkit" : "chromium"}.png` }); await p.up(); }
    check(!p.page.__errors.length, `${name}: no page errors ${p.page.__errors.join(" | ")}`);
    await p.ctx.close();
  }

  console.log("— phone: frame size arriving while the zoom is applied");
  let p = await phone(S25, 3, 1920, 1080);
  await p.page.evaluate(() => { window.__phone.sizeOnZoom = [1080, 1920]; });
  await p.zoom(2);
  let e = await p.measure();
  if (MEASURE) console.log(`  landscape → portrait frame during zoom | ${row(e)}`); else check(good(e), `landscape → portrait frame during zoom: ${row(e)}`);
  if (MEASURE) process.exitCode = 0;
  else {
    console.log("— phone: rotation, resolution change, drag, second finger");
    const place = async (n) => { for (const [x, y] of [[0.5, 0.3], [0.8, 0.5], [0.5, 0.7], [0.2, 0.5], [0.5, 0.5]].slice(0, n)) { await p.down(await p.at(x, y)); await p.up(); } };
    await place(5);
    await p.page.evaluate(() => window.__phone.size(720, 1280)); await sleep(500);
    let s = await p.page.evaluate(() => ({ t: window.__cam.taps, W: window.__cam.W }));
    check(s.W === 720 && s.t.length === 5 && Math.abs(s.t[1].x - 576) < 3 && Math.abs(s.t[1].y - 640) < 3, `same picture, other resolution: points rescaled (${JSON.stringify(s.t[1])})`);
    e = await p.measure(); check(good(e), `…and new taps correct: ${row(e)}`);
    await place(4);
    await p.page.setViewportSize(LAND); await p.page.evaluate(() => window.__phone.size(1280, 720)); await sleep(500);
    s = await p.last();
    check(s.n === 0 && /neu setzen/.test(s.note), `phone turned: points cleared with a message (${s.note})`);
    e = await p.measure(); check(good(e), `after turning to landscape: ${row(e)}`);
    await p.page.setViewportSize(S25); await p.page.evaluate(() => window.__phone.size(1080, 1920)); await sleep(500);
    e = await p.measure(); check(good(e), `turned back to portrait: ${row(e)}`);

    // drag: point, crosshair and loupe follow the finger; grabbing beside the point does not leave an offset
    await p.down(await p.at(0.5, 0.3));
    let q = await p.at(0.62, 0.41); await p.move(q); s = await p.last();
    const ok = (s, q) => Math.hypot(s.tap.x - q.fx * q.W, s.tap.y - q.fy * q.H) < 2 && Math.hypot(s.dot.x - q.x, s.dot.y - q.y) < 1.5 && Math.hypot(s.cross.x - q.x, s.cross.y - q.y) < 1 && Math.hypot(s.loupe.x - q.fx, s.loupe.y - q.fy) < 0.03;
    check(ok(s, q), "dragging: stored point, dot, crosshair and loupe under the finger");
    await p.up(); s = await p.last();
    check(!s.cross && !s.loupe && s.n === 1, "finger lifted: crosshair and loupe gone");
    await p.down({ x: q.x + 12, y: q.y + 9 }); q = await p.at(0.4, 0.6); await p.move(q); s = await p.last(); await p.up();
    check(s.n === 1 && ok(s, q), "a placed point grabbed 15 px beside it is moved exactly under the finger");
    if (!WEBKIT) {
      const a = await p.at(0.3, 0.3), b = await p.at(0.8, 0.8);
      await p.reset(); await p.touch("touchStart", [a]); await p.touch("touchStart", [a, b]); s = await p.last(); await p.up();
      check(s.n === 1 && Math.abs(s.tap.x - a.fx * a.W) < 2, "a second finger neither sets nor moves a point");
    }
    const scroll = await p.page.evaluate(() => ({ stage: getComputedStyle(document.getElementById("cam-overlay")).touchAction, page: getComputedStyle(document.getElementById("cam-remote")).touchAction }));
    check(scroll.stage === "none" && /pan-y/.test(scroll.page), `no scrolling on the picture, no pinch zoom on the page (${JSON.stringify(scroll)})`);

    // turned after the calibration → never played with the old one
    await p.reset(); await place(5); await p.page.click("#btn-calib-done"); await p.page.waitForSelector("#step-check:not([hidden])");
    await p.page.evaluate(() => window.__phone.size(1920, 1080));
    await p.page.waitForSelector("#step-calib:not([hidden])", { timeout: 8000 }).catch(() => {});
    s = await p.page.evaluate(() => ({ step: window.__cam.step, calib: !!window.__cam.calib, note: document.getElementById("cam-lens-note").textContent }));
    check(s.step === "calib" && !s.calib && /neu setzen/.test(s.note), `turned during the setup check: back to the calibration with a message (${JSON.stringify(s)})`);
    check(!p.page.__errors.length, `no page errors ${p.page.__errors.join(" | ")}`);
  }
  await p.ctx.close();

  if (!MEASURE) {
    console.log("— tablet: the board always accepts taps");
    const docs = new Map();
    const backend = (_s, op, path, data) => {
      if (op === "get") return { data: docs.get(path) ?? null };
      if (op === "set") docs.set(path, data);
      if (op === "update") { if (!docs.has(path)) return { error: "not-found" }; docs.set(path, { ...docs.get(path), ...data }); }
      if (op === "delete") docs.delete(path);
      return op === "list" ? { data: [] } : {};
    };
    for (const vp of [{ width: 1180, height: 820 }, { width: 1180, height: 746 }, { width: 820, height: 1180 }, { width: 1024, height: 600 }, { width: 800, height: 360 }, { width: 390, height: 760 }]) {
      docs.clear();
      const { ctx, page } = await context({ viewport: vp, hasTouch: true }, backend, () => {
        window.__stubUser = { uid: "owner", isAnonymous: false, providerData: [] };
        for (const [k, v] of [["dart_onboarding_done", "true"], ["dart_lang", "de"], ["dart_tts_enabled", "false"]]) localStorage.setItem(k, v);
      });
      await page.goto(`${BASE}/index.html`, { waitUntil: "load" });
      await page.evaluate(() => window.splashPromise);
      await page.waitForFunction(() => !!window.dartDB && !!window.__camTablet);
      await page.evaluate(async (coop) => {
        const { state } = await import("./js/state.js"), x01 = await import("./js/x01.js?v=2");
        const players = ["Anna", "Ben"], per = (v) => players.map(() => structuredClone(v));
        window.dartDB.saveGame = async () => {};
        state.cfg = { mode: coop ? "Coop" : "501", startScore: 501, players, playerIds: ["p1", "p2"], isBot: [false, false], botLevel: "none", ...(coop ? { coop: { from: 170, to: 170 } } : {}), // X01 is landscape only, Co-op also portrait
          totalSets: 1, setsToWin: 1, setWins: per(0), currentSet: 1, totalLegs: 1, legsToWin: 1, legWins: per(0), currentLeg: 1,
          rounds: 20, healthData: null, currentLegStarter: 0, nextLegStarter: 0, firstLegStarter: 0, context: "casual",
          accumulated: { turnScores: per([]), historicThrows: per([]), checkoutAttempts: per(0), checkoutHits: per(0), checkoutScores: per([]), first9: per(null) }, legStatsHistory: [] };
        await x01.startX01(0);
      }, vp.height > vp.width);
      const label = `${vp.width}×${vp.height}`;
      /** Taps 20 fields all around (double ring + outer single): each must reach the board. */
      const sweep = async (what) => {
        const r = await page.evaluate(async () => {
          const { state } = await import("./js/state.js"), { SECTORS } = await import("./js/board.js?v=2");
          const svg = document.getElementById("board-svg"), m = svg.getScreenCTM(), bad = [];
          const { fieldPoint } = await import("./tests/fixtures/camSynth.js");
          for (const [ring, across, radial] of [["D", .5, .5], ["D", .02, .97], ["D", .98, .97], ["SO", .5, .5], ["T", .5, .5]]) for (const n of SECTORS) {
            const b = fieldPoint(n, ring, across, radial), q = new DOMPoint(b.x, b.y).matrixTransform(m);
            if (!svg.contains(document.elementFromPoint(q.x, q.y))) bad.push(ring + n);
          }
          const b = fieldPoint(11, "D"), q = new DOMPoint(b.x, b.y).matrixTransform(m);
          return { bad, x: q.x, y: q.y, n: state.x01.allThrows.flat().length };
        });
        await page.waitForFunction(async () => { const { state } = await import("./js/state.js"); return !state.x01.bust && state.x01.throws.length < 3; });
        await page.touchscreen.tap(r.x, r.y); await sleep(80);
        const n = await page.evaluate(async () => { const { state } = await import("./js/state.js"); return state.x01.allThrows.flat().slice(-1)[0]?.label + state.x01.allThrows.flat().length; });
        check(!r.bad.length && n === `D11${r.n + 1}`, `${label}, ${what}: all fields reachable to the edge, tap scores (${n}${r.bad.length ? "; covered: " + r.bad.join(" ") : ""})`);
        await page.waitForTimeout(vp.width === 1180 ? 2200 : 1200); // turn change
      };
      await sweep("camera never used");
      await page.evaluate(() => document.getElementById("cam-toggle").click());
      await page.waitForFunction(() => window.__camTablet.code);
      const path = await page.evaluate(() => "dart_video_sessions/" + window.__camTablet.code);
      await page.evaluate(() => document.getElementById("btn-cam-close").click());
      await sweep("waiting for the phone");
      let seq = 0;
      const put = (cam, ev) => { const d = docs.get(path); docs.set(path, { ...d, status: "connected", cam, events: ev ? [...(d.events || []), { ...ev, seq: ++seq }] : d.events || [], evSeq: seq }); };
      const t20 = { type: "dart", id: "d", svgX: 210, svgY: 105, label: "T20", score: 60, conf: 0.9 };
      put({ state: "play", reason: null }); await page.waitForFunction(() => window.__camTablet.data?.cam);
      await page.evaluate(() => document.getElementById("btn-cam-onoff").click());
      await sweep("camera on");
      put({ state: "play", reason: null }, t20); await page.waitForSelector("#cam-suggest:not([hidden])");
      if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/tablet-${vp.width}-${WEBKIT ? "webkit" : "chromium"}.png` });
      await sweep("suggestion box visible");
      put({ state: "play", reason: "moved" }, { type: "paused", reason: "moved", id: "p" }); await page.waitForSelector("#cam-suggest.paused:not([hidden])");
      await sweep("camera paused");
      put({ state: "calib", reason: null }); await sleep(400);
      await sweep("phone back in the calibration");
      put({ state: "play", reason: null }, { type: "dart", id: "bad", svgX: null, label: null }); await sleep(400);
      check(await page.isHidden("#cam-suggest"), `${label}: a malformed dart from the phone is ignored`);
      await sweep("broken event from the phone");
      docs.delete(path); await sleep(400);
      await sweep("session gone (phone dropped)");
      await page.evaluate(() => document.getElementById("cam-toggle").click());
      await page.evaluate(() => document.getElementById("btn-cam-disconnect").click());
      await sleep(200);
      const closed = await page.evaluate(() => { document.getElementById("cam-backdrop").dispatchEvent(new MouseEvent("click", { bubbles: true })); return !document.getElementById("cam-backdrop").classList.contains("visible"); });
      check(closed, `${label}: a tap beside the camera dialog closes it`);
      if (!closed) await page.evaluate(() => document.getElementById("btn-cam-close").click());
      await sweep("camera disconnected");
      check(!page.__errors.length, `${label}: no page errors ${page.__errors.join(" | ")}`);
      await ctx.close();
    }
  }
} finally {
  await browser.close();
}
if (failures.length) { console.error(`\n${failures.length} failed:\n  ` + failures.join("\n  ")); process.exit(1); }
console.log("\ncamera-tap: all passed");
