/**
 * phone-video.test.mjs — "Record with phone": tablet shows the link → phone
 * opens it, records, sends → tablet gets the clip and runs the throw analysis.
 *
 * The real app (index.html + js/firebase.js) and the real recorder
 * (record.html + js/videoRemote.js) run in two separate browser contexts; only
 * the Firebase SDK modules are replaced by stubs on one in-memory backend
 * (which, like the rules, refuses access without a sign-in). No live writes,
 * no Claude call (the Function is stubbed and its frames are checked).
 *
 * Chromium: real MediaRecorder on a fake camera, once MP4 and once WebM (whose
 * header has no duration). WebKit (Playwright's has no MediaRecorder): an
 * iOS-Safari-like recorder that only supports MP4 and yields a fixture clip.
 *
 * Usage: npm test -- --only=phone-video
 */
import fs from "node:fs";
import { chromium as _chromium, webkit } from "playwright";
const WEBKIT = process.env.BROWSER === "webkit";

const BASE = process.env.BASE || "http://localhost:8973";
const STORAGE = "https://stub-storage.test/";
const failures = [];
const check = (cond, msg) => { if (!cond) { failures.push(msg); console.log("  FAIL", msg); } else console.log("  ok ", msg); };

// ── In-memory Firebase ───────────────────────────────────────────
const docs = new Map(), files = new Map();
const flags = { failUpload: 0, failDownload: 0 };
function backend(_source, op, path, data, signedIn) {
  if (!signedIn && /dart_video_sessions/.test(path)) return { error: "permission-denied" };
  if (op === "get") return { data: docs.get(path) ?? null };
  if (op === "set") docs.set(path, data);
  if (op === "update") { if (!docs.has(path)) return { error: "not-found" }; docs.set(path, { ...docs.get(path), ...data }); }
  if (op === "delete") docs.delete(path);
  if (op === "upload") { if (flags.failUpload-- > 0) return { error: "storage/retry-limit-exceeded" }; files.set(path, data); }
  if (op === "url") return files.has(path) ? { data: true } : { error: "storage/object-not-found" };
  if (op === "remove") { if (!files.delete(path)) return { error: "storage/object-not-found" }; }
  return {};
}

const STUBS = {
  app: `export const initializeApp = () => ({});`,
  "app-check": `export const initializeAppCheck = () => ({}); export class CustomProvider {} export class ReCaptchaV3Provider {}
    export const getToken = async () => ({ token: "stub" });`,
  auth: `
    const auth = { config: {}, currentUser: null, async authStateReady() {}, async signOut() {} };
    auth.currentUser = window.__stubUser || null;
    const listeners = [];
    export const getAuth = () => auth;
    export const onAuthStateChanged = (a, cb) => { listeners.push(cb); setTimeout(() => cb(auth.currentUser), 0); };
    export const inMemoryPersistence = "memory";
    export const setPersistence = async (a, p) => { (window.__authLog ||= []).push("persistence:" + p); };
    export const signInAnonymously = async () => {
      (window.__authLog ||= []).push("anonymous");
      auth.currentUser = { uid: "guest", isAnonymous: true, providerData: [] };
      listeners.forEach(cb => cb(auth.currentUser));
    };
    export class GoogleAuthProvider {} export class EmailAuthProvider {}
    export const signInWithPopup = async () => {}, signInWithRedirect = async () => {}, getRedirectResult = async () => null,
      signInWithCredential = async () => {}, createUserWithEmailAndPassword = async () => {}, signInWithEmailAndPassword = async () => {},
      sendPasswordResetEmail = async () => {}, sendEmailVerification = async () => {}, updateProfile = async () => {},
      linkWithCredential = async () => {}, deleteUser = async () => {}, reauthenticateWithPopup = async () => {};`,
  firestore: `
    import { getAuth } from "./firebase-auth.js";
    const call = async (op, path, data) => {
      const r = await window.__backend(op, path, data ?? null, !!getAuth().currentUser);
      if (r.error) throw new Error(r.error);
      return r.data;
    };
    const snap = d => ({ exists: () => d != null, data: () => d });
    export const getFirestore = () => ({});
    export const doc = (db, ...p) => ({ path: p.join("/") });
    export const collection = doc, query = c => c, where = () => null, orderBy = () => null, limit = () => null, startAfter = () => null;
    export const getDoc = async r => snap(await call("get", r.path));
    export const getDocs = async () => ({ docs: [], size: 0, empty: true, forEach() {} });
    export const addDoc = async () => ({ id: "x" });
    export const setDoc = (r, d) => call("set", r.path, d);
    export const updateDoc = (r, d) => call("update", r.path, d);
    export const deleteDoc = r => call("delete", r.path);
    export function onSnapshot(r, cb) {
      let last;
      const timer = setInterval(async () => {
        const d = await call("get", r.path).catch(() => null);
        if (JSON.stringify(d) !== last) { last = JSON.stringify(d); cb(snap(d)); }
      }, 100);
      return () => clearInterval(timer);
    }`,
  storage: `
    import { getAuth } from "./firebase-auth.js";
    const call = async (op, path, data) => {
      const r = await window.__backend(op, path, data ?? null, !!getAuth().currentUser);
      if (r.error) throw new Error(r.error);
      return r.data;
    };
    export const getStorage = () => ({});
    export const ref = (s, path) => ({ path });
    export async function uploadBytes(r, blob, meta) {
      const bytes = new Uint8Array(await blob.arrayBuffer());
      let bin = ""; for (let i = 0; i < bytes.length; i += 32768) bin += String.fromCharCode(...bytes.subarray(i, i + 32768));
      await call("upload", r.path, { b64: btoa(bin), type: meta.contentType, blobType: blob.type });
    }
    export async function getDownloadURL(r) { await call("url", r.path); return "${STORAGE}" + r.path; }
    export const deleteObject = r => call("remove", r.path);
    export const listAll = async () => ({ items: [], prefixes: [] });`,
};

const coachRequests = [];
async function newContext(browser, { user = null, lang = "de", viewport, init } = {}) {
  const ctx = await browser.newContext({ serviceWorkers: "block", viewport });
  await ctx.exposeBinding("__backend", backend);
  // Strictly offline: whatever isn't stubbed below never leaves the machine.
  await ctx.route((url) => !["localhost", "127.0.0.1"].includes(url.hostname) && /^https?:$/.test(url.protocol), (r) => r.abort());
  await ctx.route(/gstatic\.com\/firebasejs\//, (r) => {
    const name = r.request().url().match(/firebase-([a-z-]+?)(?:-compat)?\.js/)?.[1];
    if (!STUBS[name]) return r.abort(); // e.g. the sign-in button images
    r.fulfill({ contentType: "text/javascript", headers: { "Access-Control-Allow-Origin": "*" }, body: STUBS[name] });
  });
  await ctx.route(/recaptcha|unpkg\.com|fonts\.g/, (r) => r.fulfill({ contentType: "text/javascript", body: "" }));
  await ctx.route(/api\.qrserver\.com/, (r) => r.fulfill({ status: 204 }));
  await ctx.route(/cloudfunctions\.net|\.a\.run\.app/, (r) => {
    if (r.request().url().includes("dartcoach-") && r.request().method() === "POST") coachRequests.push(r.request().postDataJSON());
    r.fulfill({ contentType: "application/json", headers: { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*" }, body: JSON.stringify({ content: [{ type: "text", text: "STUB-ANALYSE" }] }) });
  });
  await ctx.route(`${STORAGE}**`, (r) => {
    const f = files.get(r.request().url().slice(STORAGE.length));
    if (!f || flags.failDownload-- > 0) return r.fulfill({ status: 404, headers: { "Access-Control-Allow-Origin": "*" } });
    r.fulfill({ contentType: f.type, headers: { "Access-Control-Allow-Origin": "*" }, body: Buffer.from(f.b64, "base64") });
  });
  await ctx.addInitScript(([u, l]) => {
    window.__stubUser = u;
    localStorage.setItem("dart_onboarding_done", "true");
    localStorage.setItem("dart_lang", l);
    localStorage.setItem("dart_tts_enabled", "false");
  }, [user, lang]);
  if (init) await ctx.addInitScript(init.fn, init.arg);
  return ctx;
}

async function newPage(ctx) {
  const page = await ctx.newPage();
  page.__errors = [];
  page.on("pageerror", (e) => { if (!/due to access control checks/.test(e.message)) page.__errors.push(e.message); });
  return page;
}

// iOS-Safari-like recorder for engines without MediaRecorder: MP4 only.
const safariRecorder = {
  arg: fs.readFileSync("tests/fixtures/video-320x240.mp4").toString("base64"),
  fn: (b64) => {
    const camera = async () => { const c = document.createElement("canvas"); c.width = 320; c.height = 240; c.getContext("2d").fillRect(0, 0, 320, 240); return c.captureStream(5); };
    if (!navigator.mediaDevices) Object.defineProperty(navigator, "mediaDevices", { value: {} });
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", { value: camera, configurable: true });
    window.MediaRecorder = class {
      static isTypeSupported(t) { return t.startsWith("video/mp4"); }
      constructor(stream, opts) {
        if (opts?.mimeType && !MediaRecorder.isTypeSupported(opts.mimeType)) throw new DOMException("mimeType is not supported", "NotSupportedError");
        this.mimeType = "video/mp4"; this.state = "inactive";
      }
      start() { this.state = "recording"; }
      stop() {
        this.state = "inactive";
        this.ondataavailable({ data: new Blob([Uint8Array.from(atob(b64), c => c.charCodeAt(0))], { type: "video/mp4" }) });
        setTimeout(() => this.onstop(), 0);
      }
    };
  },
};
// A browser that can't record MP4 (older Android Chrome, Firefox).
const webmOnly = { arg: null, fn: () => { const real = MediaRecorder.isTypeSupported.bind(MediaRecorder); MediaRecorder.isTypeSupported = (t) => !t.includes("mp4") && real(t); } };

const TABLET_USER = { uid: "owner", isAnonymous: true, providerData: [] };
const TARGETS = {
  analyse: { button: "btn-video-phone-analyse", preview: "video-preview-analyse-tab", output: "coach-output-video-analyse-tab" },
  winner: { button: "btn-video-phone-winner", preview: "video-preview", output: "coach-output-video" },
};

async function openTablet(browser) {
  const ctx = await newContext(browser, { user: TABLET_USER, viewport: { width: 1180, height: 820 } });
  const page = await newPage(ctx);
  await page.goto(`${BASE}/index.html`, { waitUntil: "load" });
  await page.evaluate(() => window.splashPromise);
  await page.waitForFunction(() => !!window.dartDB);
  return { ctx, page };
}

async function openSession(tablet, target) {
  await tablet.evaluate((id) => document.getElementById(id).click(), target.button);
  await tablet.waitForSelector("#vidsession-backdrop.visible");
  return { url: await tablet.textContent("#vidsession-url-display"), code: await tablet.textContent("#vidsession-code-display") };
}

/** Full round trip; `target` = which of the two tablet buttons. */
async function roundTrip(browser, { name, target, expectExt, init, phoneUser = null, failFirstUpload = false }) {
  console.log(`— ${name}`);
  docs.clear(); files.clear(); coachRequests.length = 0;
  const { ctx: tabletCtx, page: tablet } = await openTablet(browser);
  const { url, code } = await openSession(tablet, target);
  check(url === `${BASE}/record.html?vidsession=${code}`, `${name}: link points to the running app's recorder page (${url})`);

  const phoneCtx = await newContext(browser, { user: phoneUser, viewport: { width: 844, height: 390 }, init });
  const phone = await newPage(phoneCtx);
  const res = await phone.goto(url, { waitUntil: "load" });
  check(res.status() === 200, `${name}: link does not 404`);
  await phone.waitForFunction((c) => document.getElementById("vr-game-info").textContent.includes(c), code);
  await tablet.waitForFunction(() => document.getElementById("vidsession-status").textContent.includes("verbunden"));
  check(true, `${name}: tablet shows "phone connected"`);
  const covered = await phone.evaluate(() => {
    const b = document.getElementById("btn-vr-record"); b.scrollIntoView({ block: "center" });
    const r = b.getBoundingClientRect();
    return { top: document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === b, shell: !!document.querySelector("#splash-screen, #setup, #auth-screen") };
  });
  check(covered.top && !covered.shell, `${name}: recorder visible, nothing over it, no app shell`);
  const auth = await phone.evaluate(() => window.__authLog || []);
  if (phoneUser) check(!auth.includes("anonymous"), `${name}: existing login on the phone is reused`);
  else check(auth.join() === "persistence:memory,anonymous", `${name}: phone signs in as a non-persisted guest (${auth.join()})`);

  await phone.click("#btn-vr-record");
  await phone.waitForSelector("#btn-vr-stop", { state: "visible" });
  await phone.waitForTimeout(1300);
  await phone.click("#btn-vr-stop");
  await phone.waitForSelector("#btn-vr-send", { state: "visible" });

  if (failFirstUpload) {
    flags.failUpload = 1;
    await phone.click("#btn-vr-send");
    await phone.waitForFunction(() => document.getElementById("vr-status").textContent.includes("retry-limit"));
    check(await phone.isEnabled("#btn-vr-send"), `${name}: failed upload is shown and can be sent again`);
  }
  await phone.click("#btn-vr-send");
  await phone.waitForFunction(() => document.getElementById("btn-vr-send").textContent.includes("Gesendet"));
  const stored = [...files.entries()][0];
  // The tablet may already have cleaned up — then the upload is checked below via the preview.
  if (stored) {
    check(stored[0] === `dart_video_sessions/${code}.${expectExt}` && stored[1].type === `video/${expectExt}`, `${name}: stored as .${expectExt} with matching content type (${stored[0]}, ${stored[1].type})`);
  }

  await tablet.waitForFunction((id) => document.getElementById(id).textContent.includes("STUB-ANALYSE"), target.output, { timeout: 30000 });
  const preview = await tablet.evaluate((id) => { const v = document.getElementById(id); return { src: v.src, w: v.videoWidth, d: v.duration, shown: v.parentElement.style.display !== "none" }; }, target.preview);
  check(preview.src.startsWith("blob:") && preview.w > 0 && Number.isFinite(preview.d) && preview.shown, `${name}: tablet preview has a playable source (${preview.w}px, ${preview.d}s)`);
  const images = coachRequests[0]?.messages?.[0]?.content?.filter((c) => c.type === "image") || [];
  check(images.length === 5 && images.every((i) => i.source.data.length > 500), `${name}: analysis got 5 frames (${images.length})`);
  check(!(await tablet.isVisible("#vidsession-backdrop")), `${name}: dialog closed`);
  await tablet.waitForTimeout(300);
  check(files.size === 0 && docs.size === 0, `${name}: clip and session deleted (${files.size} files, ${docs.size} docs)`);
  check(!tablet.__errors.length && !phone.__errors.length, `${name}: no page errors ${[...tablet.__errors, ...phone.__errors].join(" | ")}`);
  await phoneCtx.close(); await tabletCtx.close();
}

const config = (file) => fs.readFileSync(file, "utf8").match(/apiKey:[\s\S]*?measurementId: "[^"]*"|FIREBASE_APP_CHECK_RECAPTCHA_KEY = "[^"]*"/g).join().replace(/\s+/g, " ");
check(config("record.html") === config("index.html"), "record.html uses the same Firebase config as index.html");

const browser = WEBKIT ? await webkit.launch() : await _chromium.launch({ args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] });
try {
  if (WEBKIT) {
    await roundTrip(browser, { name: "iOS-like MP4", target: TARGETS.analyse, expectExt: "mp4", init: safariRecorder, failFirstUpload: true });
    await roundTrip(browser, { name: "iOS-like MP4, winner screen", target: TARGETS.winner, expectExt: "mp4", init: safariRecorder, phoneUser: TABLET_USER });
  } else {
    await roundTrip(browser, { name: "MP4", target: TARGETS.analyse, expectExt: "mp4", failFirstUpload: true });
    await roundTrip(browser, { name: "WebM, winner screen", target: TARGETS.winner, expectExt: "webm", init: webmOnly, phoneUser: TABLET_USER });
  }

  console.log("— other paths");
  docs.clear(); files.clear();
  // Link inside the Capacitor app (https://localhost) and below a sub-path.
  const { ctx: tabletCtx, page: tablet } = await openTablet(browser);
  const urls = await tablet.evaluate(async () => {
    const { recorderURL } = await import("./js/videoSession.js");
    return [recorderURL("AB12", { href: "https://localhost/index.html", native: true }), recorderURL("AB12", { href: "https://example.test/Dart/index.html?x=1#y", native: false })];
  });
  check(urls[0] === "https://play.darttrainer.app/record.html?vidsession=AB12", `native app links to the public page (${urls[0]})`);
  check(urls[1] === "https://example.test/Dart/record.html?vidsession=AB12", `sub-path is kept (${urls[1]})`);

  // A clip without a duration in its header (Android/Chrome WebM).
  const frames = await tablet.evaluate(async () => {
    const { extractVideoFrames } = await import("./js/coach.js");
    const v = document.createElement("video"); v.muted = true;
    v.src = URL.createObjectURL(await (await fetch("tests/fixtures/video-noduration.webm")).blob()); // blob, as in the app
    return (await extractVideoFrames(v, 5)).length;
  });
  check(frames === 5, `frames from a WebM without duration (${frames})`);

  // Download fails → message on the tablet; cancel removes the session.
  const { code } = await openSession(tablet, TARGETS.analyse);
  files.set(`dart_video_sessions/${code}.mp4`, { b64: "AAAA", type: "video/mp4" });
  flags.failDownload = 1;
  docs.set(`dart_video_sessions/${code}`, { status: "ready", videoPath: `dart_video_sessions/${code}.mp4` });
  await tablet.waitForFunction(() => document.getElementById("vidsession-status").textContent.includes("nicht geladen"));
  check(true, "tablet reports a failed download");
  await tablet.click("#vidsession-backdrop button");
  await tablet.waitForTimeout(300);
  check(files.size === 0 && docs.size === 0, "cancel deletes session and clip");

  // Tablet cancelled while the phone still had its clip → nothing is uploaded.
  const late = await openSession(tablet, TARGETS.analyse);
  const lateCtx = await newContext(browser, { init: WEBKIT ? safariRecorder : undefined });
  const latePhone = await newPage(lateCtx);
  await latePhone.goto(late.url);
  await latePhone.waitForFunction((c) => document.getElementById("vr-game-info").textContent.includes(c), late.code);
  await latePhone.click("#btn-vr-record");
  await latePhone.waitForTimeout(800);
  await latePhone.click("#btn-vr-stop");
  await tablet.click("#vidsession-backdrop button");
  await tablet.waitForTimeout(300);
  await latePhone.click("#btn-vr-send");
  await latePhone.waitForFunction(() => document.getElementById("vr-status").textContent.includes("abgelaufen"));
  check(files.size === 0 && docs.size === 0, "send after cancel: message, no orphaned clip");
  await lateCtx.close();

  // Stale link / link without code, on an English phone.
  const phoneCtx = await newContext(browser, { lang: "en" });
  const phone = await newPage(phoneCtx);
  await phone.goto(`${BASE}/record.html?vidsession=ZZZZ`);
  await phone.waitForFunction(() => document.getElementById("vr-game-info").textContent.includes("Code expired"));
  check((await phone.textContent(".vr-title")) === "RECORD THROW VIDEO" && docs.size === 0, "expired code is reported (English), nothing written");
  await phone.goto(`${BASE}/record.html`);
  await phone.waitForFunction(() => document.getElementById("vr-game-info").textContent.includes("No code"));
  check(await phone.isDisabled("#btn-vr-record"), "link without code: message, recording disabled");
  await phoneCtx.close(); await tabletCtx.close();
} finally {
  await browser.close();
}

if (failures.length) { console.error(`\n${failures.length} failed:\n  ` + failures.join("\n  ")); process.exit(1); }
console.log("\nphone-video: all passed");
