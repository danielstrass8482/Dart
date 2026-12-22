/**
 * camera-lens.test.mjs — lens picker, zoom and resolution of the phone page
 * (camera.html, js/camLens.js) with stubbed camera APIs; Firebase stubbed,
 * everything external blocked. Three phones:
 *   iPhone-like   named lenses, no zoom, 4K
 *   Android-like  "camera2 N, facing back", zoom capability, 4K refused
 *   plain         one camera without a name, no zoom
 * Checks: names, choice remembered (also by name when the ids changed),
 * highest resolution requested with fallback, any change of lens/zoom or
 * turning the phone clears the calibration points, setup drawings.
 *
 * Usage: npm test -- --only=camera-lens   (BROWSER=webkit; SHOTS=<dir>)
 */
import { chromium, webkit } from "playwright";
import { firebaseStubs } from "./fixtures/firebase-stubs.mjs";

const WEBKIT = process.env.BROWSER === "webkit";
const BASE = process.env.BASE || "http://localhost:8973";
const failures = [];
const check = (cond, msg) => { if (!cond) { failures.push(msg); console.log("  FAIL", msg); } else console.log("  ok ", msg); };
const STUBS = firebaseStubs("https://stub-storage.test/");
const CODE = "ABCDEFGHJKMNPQRSTUVW";

/** Runs in the page before its scripts: fake cameras on a canvas. */
const fakePhone = (cfg) => {
  if (!location.protocol.startsWith("http")) return;
  localStorage.setItem("dart_lang", "de");
  if (cfg.saved && !localStorage.getItem("dart_cam_lens")) localStorage.setItem("dart_cam_lens", JSON.stringify(cfg.saved));
  const P = window.__phone = { requests: [], stopped: 0, open: 0, maxOpen: 0, W: 640, H: 360 };
  const canvas = document.createElement("canvas");
  const draw = () => { const g = canvas.getContext("2d"); g.fillStyle = `hsl(${Date.now() / 20 % 360} 40% 40%)`; g.fillRect(0, 0, canvas.width, canvas.height); };
  const size = (w, h) => { P.W = canvas.width = w; P.H = canvas.height = h; draw(); };
  size(640, 360); setInterval(draw, 50);
  P.turn = () => { size(P.H, P.W); if (cfg.patchVideo) document.getElementById("cam-video").dispatchEvent(new Event("resize")); };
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
  let allowed = false;
  const keep = []; // WebKit drops overrides on a track once its wrapper is garbage-collected
  const err = (name) => Object.assign(new Error(name), { name });
  const gum = async ({ video: v }) => {
    const id = v.deviceId?.exact || null;
    P.requests.push({ id, w: v.width?.ideal, h: v.height?.ideal });
    if (id && !cfg.devices.some((d) => d.deviceId === id)) throw err("OverconstrainedError");
    if (cfg.no4k && v.width?.ideal > 1920) throw err("NotReadableError");
    allowed = true;
    const dev = cfg.devices.find((d) => d.deviceId === id) || cfg.devices.find((d) => d.def);
    const stream = canvas.captureStream(15), tr = stream.getVideoTracks()[0];
    P.open++; P.maxOpen = Math.max(P.maxOpen, P.open); P.current = dev.deviceId;
    let zoom = 1;
    keep.push(stream, tr);
    const own = (k, value) => Object.defineProperty(tr, k, { configurable: true, value });
    own("label", dev.label);
    own("getSettings", () => ({ deviceId: dev.deviceId, frameRate: 30, ...(cfg.zoom ? { zoom } : {}) }));
    own("getCapabilities", () => (cfg.zoom ? { zoom: cfg.zoom } : {}));
    own("applyConstraints", async (c) => { zoom = c.advanced[0].zoom; P.zoom = zoom; });
    const stop = tr.stop.bind(tr);
    Object.defineProperty(stream, "getVideoTracks", { configurable: true, value: () => [tr] });
    Object.defineProperty(stream, "getTracks", { configurable: true, value: () => [tr] });
    own("stop", () => { P.open--; P.stopped++; stop(); });
    return stream;
  };
  const list = async () => cfg.devices.map((d) => ({ kind: "videoinput", deviceId: allowed ? d.deviceId : "", label: allowed ? d.label : "" })).concat({ kind: "audioinput", deviceId: "mic", label: "Back Camera mic" });
  if (!navigator.mediaDevices) Object.defineProperty(navigator, "mediaDevices", { value: {} });
  for (const [k, value] of [["getUserMedia", gum], ["enumerateDevices", list]]) {
    if (window.MediaDevices) Object.defineProperty(MediaDevices.prototype, k, { configurable: true, writable: true, value });
    Object.defineProperty(navigator.mediaDevices, k, { configurable: true, value });
  }
};

const browser = WEBKIT ? await webkit.launch() : await chromium.launch({ args: ["--use-fake-ui-for-media-stream"] });
async function phone(cfg) {
  const ctx = await browser.newContext({ serviceWorkers: "block", viewport: { width: 390, height: 844 } });
  await ctx.exposeBinding("__backend", () => ({ error: "not-found" })); // no tablet: the camera works without it
  await ctx.route((u) => !["localhost", "127.0.0.1"].includes(u.hostname) && /^https?:$/.test(u.protocol), (r) => {
    const name = r.request().url().match(/gstatic\.com\/firebasejs\/.*firebase-([a-z-]+?)(?:-compat)?\.js/)?.[1];
    if (!STUBS[name]) return r.abort();
    r.fulfill({ contentType: "text/javascript", headers: { "Access-Control-Allow-Origin": "*" }, body: STUBS[name] });
  });
  await ctx.addInitScript(fakePhone, { ...cfg, patchVideo: WEBKIT });
  const page = await ctx.newPage();
  page.__errors = [];
  page.on("pageerror", (e) => page.__errors.push(e.message));
  const open = async () => {
    await page.goto(`${BASE}/camera.html?camsession=${CODE}`, { waitUntil: "load" });
    await page.waitForSelector("#btn-cam-start:not([disabled])");
  };
  await open();
  const start = async () => { await page.click("#btn-cam-start"); await page.waitForSelector("#step-calib:not([hidden])", { timeout: 20000 }); };
  const tap = async (n) => { for (const [x, y] of [[0.5, 0.1], [0.7, 0.5], [0.5, 0.9], [0.3, 0.5], [0.5, 0.5]].slice(0, n)) { const r = await page.locator("#cam-overlay").boundingBox(); await page.mouse.click(r.x + x * r.width, r.y + y * r.height); } };
  const st = () => page.evaluate(() => ({
    chips: [...document.querySelectorAll(".cam-chip")].map((c) => c.textContent + (c.classList.contains("on") ? "*" : "")), row: !document.getElementById("cam-lens-row").hidden,
    zoom: document.getElementById("cam-zoom-row").hidden ? null : { v: +document.getElementById("cam-zoom").value, min: +document.getElementById("cam-zoom").min, max: +document.getElementById("cam-zoom").max },
    taps: window.__cam.taps.length, switching: window.__cam.switching, calib: !!window.__cam.calib, step: window.__cam.step, W: window.__cam.W, H: window.__cam.H, done: !document.getElementById("btn-calib-done").disabled,
    note: document.getElementById("cam-lens-note").textContent, px: document.getElementById("cam-board-px").textContent, info: document.getElementById("cam-info").textContent,
    lens: window.__cam.lens, saved: JSON.parse(localStorage.getItem("dart_cam_lens") || "null"), phone: window.__phone,
  }));
  const settled = () => page.waitForFunction(() => !window.__cam.switching);
  return { ctx, page, open, start, tap, st, settled };
}

try {
  console.log("— names");
  const unit = await browser.newPage();
  await unit.goto(`${BASE}/tests/fixtures/cam-lab.html`);
  const kinds = await unit.evaluate(async () => {
    const { lensKind } = await import("/js/camLens.js");
    return ["Back Camera", "Back Telephoto Camera", "Back Ultra Wide Camera", "Back Triple Camera", "Front Camera", "Rückkamera", "Rückwärtige Telekamera", "Rückwärtige Ultra-Weitwinkelkamera", "Rückwärtige Dual-Kamera", "Frontkamera", "Desk View Camera", "camera2 0, facing back", "camera2 1, facing front", ""].map(lensKind).join();
  });
  check(kinds === "main,tele,ultra,auto,front,main,tele,ultra,auto,front,other,back,front,other", `English + German iPhone names, Android names (${kinds})`);
  await unit.close();

  console.log("— iPhone-like: named lenses, no zoom");
  const ios = [{ deviceId: "f", label: "Front Camera" }, { deviceId: "u", label: "Back Ultra Wide Camera" }, { deviceId: "w", label: "Back Camera", def: true }, { deviceId: "t", label: "Back Telephoto Camera" }, { deviceId: "d", label: "Back Dual Camera" }];
  let p = await phone({ devices: ios });
  const pics = await p.page.evaluate(() => ({ n: document.querySelectorAll("#cam-setup-pics svg").length, text: document.getElementById("cam-setup-pics").textContent, hints: document.getElementById("cam-setup-hints").textContent, over: document.documentElement.scrollWidth - innerWidth }));
  check(pics.n === 3 && (pics.text.match(/nicht in der Flugbahn/g) || []).length === 3 && !/50–80/.test(pics.hints) && pics.over <= 0, `three setup drawings with "nicht in der Flugbahn", old 50–80° text gone, no horizontal overflow (${pics.over})`);
  if (process.env.SHOTS) await p.page.screenshot({ path: `${process.env.SHOTS}/phone-setup-help-${WEBKIT ? "webkit" : "chromium"}.png`, fullPage: true });
  await p.start();
  let s = await p.st();
  check(s.phone.requests[0].w === 3840 && s.phone.requests[0].h === 2160 && s.phone.requests.length === 1, "asks for 3840×2160 first");
  check(s.chips.join() === "Hauptkamera*,Tele,Ultraweit,Automatik" && !s.zoom, `back cameras listed with names, main active, no zoom slider (${s.chips})`);
  check(s.info.includes("640×360"), `delivered resolution shown (${s.info})`);
  await p.tap(5);
  s = await p.st();
  check(s.done && /^Scheibe im Bild: \d+ × \d+ px$/.test(s.px), `5 points: board size in the picture shown (${s.px})`);
  if (process.env.SHOTS) await p.page.screenshot({ path: `${process.env.SHOTS}/phone-lens-ios-${WEBKIT ? "webkit" : "chromium"}.png`, fullPage: true });
  await p.page.click(".cam-chip:nth-child(2)"); await p.settled();
  s = await p.st();
  check(s.phone.current === "t" && s.chips[1] === "Tele*" && s.phone.maxOpen === 1, `Tele chosen: that camera opened, the old one closed first (${s.chips})`);
  check(s.taps === 0 && !s.done && !s.calib && s.step === "calib" && /neu setzen/.test(s.note), `points cleared, "Fertig" locked (${s.note})`);
  check(s.saved?.deviceId === "t" && s.saved.label === "Back Telephoto Camera", "choice remembered");
  await p.tap(4);
  await p.page.evaluate(() => window.__phone.turn());
  await p.page.waitForFunction(() => window.__cam.W === 360);
  s = await p.st();
  check(s.taps === 0 && s.W === 360 && s.H === 640, `phone turned while calibrating: new frame size, points cleared (${s.W}×${s.H})`);
  await p.open(); await p.start();
  s = await p.st();
  check(s.phone.requests[0].id === "t" && s.chips[1] === "Tele*", "next session starts with Tele");
  check(!p.page.__errors.length, `no page errors ${p.page.__errors.join(" | ")}`);
  await p.ctx.close();
  // iOS may hand out new ids: found again by name
  p = await phone({ devices: ios, saved: { deviceId: "old-id", label: "Back Telephoto Camera", zoom: null } });
  await p.start(); s = await p.st();
  check(s.phone.current === "t" && s.phone.open === 1, `remembered lens with a new id found by its name (requests ${s.phone.requests.map((r) => r.id || "default").join(" → ")})`);
  await p.ctx.close();

  console.log("— Android-like: numbered cameras, zoom, 4K refused");
  p = await phone({ no4k: true, zoom: { min: 1, max: 8, step: 0.1 }, devices: [{ deviceId: "0", label: "camera2 0, facing back", def: true }, { deviceId: "1", label: "camera2 1, facing front" }, { deviceId: "2", label: "camera2 2, facing back" }] });
  await p.start(); s = await p.st();
  check(s.phone.requests.map((r) => r.w).join() === "3840,1920", `4K refused → 1920×1080 (${s.phone.requests.map((r) => r.w)})`);
  check(s.chips.join() === "Rückkamera 1*,Rückkamera 2" && s.zoom?.min === 1 && s.zoom.max === 8, `numbered back cameras + zoom slider 1–8 (${s.chips})`);
  await p.tap(5);
  check((await p.st()).done, "calibration could be finished before the zoom change");
  await p.page.evaluate(() => { const z = document.getElementById("cam-zoom"); z.value = 2.5; z.dispatchEvent(new Event("input", { bubbles: true })); z.dispatchEvent(new Event("change", { bubbles: true })); });
  await p.settled(); s = await p.st();
  check(s.phone.zoom === 2.5 && s.taps === 0 && !s.done && s.saved.zoom === 2.5, `zoom 2.5× applied + remembered, points cleared (${JSON.stringify(s.saved)})`);
  if (process.env.SHOTS) await p.page.screenshot({ path: `${process.env.SHOTS}/phone-zoom-android-${WEBKIT ? "webkit" : "chromium"}.png`, fullPage: true });
  await p.open(); await p.start(); s = await p.st();
  check(s.phone.zoom === 2.5 && s.zoom.v === 2.5, "zoom restored in the next session");
  // lens and zoom cannot be changed outside the calibration step
  await p.tap(5); await p.page.click("#btn-calib-done"); await p.page.waitForSelector("#step-check:not([hidden])");
  check(!(await p.page.isVisible("#cam-zoom")) && !(await p.page.isVisible("#cam-lens")), "after the calibration: no lens/zoom control (only via \"Neu kalibrieren\")");
  await p.page.click("#btn-check-recalib"); s = await p.st();
  check(s.step === "calib" && s.taps === 0 && !s.calib && await p.page.isVisible("#cam-zoom"), "\"Neu kalibrieren\" → controls back, calibration gone");
  check(!p.page.__errors.length, `no page errors ${p.page.__errors.join(" | ")}`);
  await p.ctx.close();

  console.log("— plain phone: one unnamed camera");
  p = await phone({ devices: [{ deviceId: "x", label: "", def: true }] });
  await p.start(); s = await p.st();
  check(!s.row && !s.chips.length && !s.zoom, "no picker, no zoom: page as before");
  await p.tap(5);
  check((await p.st()).done, "calibration works");
  check(!p.page.__errors.length, `no page errors ${p.page.__errors.join(" | ")}`);
  await p.ctx.close();
} finally {
  await browser.close();
}
if (failures.length) { console.error(`\n${failures.length} failed:\n  ` + failures.join("\n  ")); process.exit(1); }
console.log("\ncamera-lens: all passed");
