/**
 * undo-button.test.mjs — Undo sits in the bottom control area next to the
 * current darts (X01, co-op, Cricket, party), not in the header.
 *
 * Real app, real mouse clicks (board centre = Bull, Undo button), landscape
 * tablet sizes and phones. Strictly offline (Firebase SDK stubbed, everything
 * else external blocked).
 *
 * Usage: npm test -- --only=undo-button
 * SHOTS=<dir> writes PNGs (Chromium).
 */
import { chromium as _chromium, webkit } from "playwright";
import { firebaseStubs } from "./fixtures/firebase-stubs.mjs";
const WEBKIT = process.env.BROWSER === "webkit";

const BASE = process.env.BASE || "http://localhost:8973";
const SHOTS = process.env.SHOTS;
const STUBS = firebaseStubs("https://stub-storage.test/");
const failures = [];
const check = (cond, msg) => { if (!cond) { failures.push(msg); console.log("  FAIL", msg); } else console.log("  ok ", msg); };

const VIEWPORTS = [["1280x800", 1280, 800], ["1194x834", 1194, 834], ["phone-390x844", 390, 844], ["phone-844x390", 844, 390], ["phone-667x375", 667, 375]];

const browser = WEBKIT ? await webkit.launch() : await _chromium.launch();
const ctx = await browser.newContext({ serviceWorkers: "block", viewport: { width: 1280, height: 800 } });
await ctx.route((url) => !["localhost", "127.0.0.1"].includes(url.hostname) && /^https?:$/.test(url.protocol), (r) => r.abort());
await ctx.route(/gstatic\.com\/firebasejs\//, (r) => {
  const name = r.request().url().match(/firebase-([a-z-]+?)(?:-compat)?\.js/)?.[1];
  if (!STUBS[name]) return r.abort();
  r.fulfill({ contentType: "text/javascript", headers: { "Access-Control-Allow-Origin": "*" }, body: STUBS[name] });
});
await ctx.route(/recaptcha|unpkg\.com|fonts\.g/, (r) => r.fulfill({ contentType: "text/javascript", body: "" }));
await ctx.exposeBinding("__backend", () => ({}));
await ctx.addInitScript(() => {
  window.__stubUser = { uid: "owner", isAnonymous: true, providerData: [] };
  localStorage.setItem("dart_lang", "de"); localStorage.setItem("dart_onboarding_done", "true"); localStorage.setItem("dart_tts_enabled", "false");
});
const page = await ctx.newPage();
const pageErrors = [];
page.on("pageerror", (e) => { if (/due to access control checks/.test(e.message)) return; pageErrors.push(e.message); console.log("  pageerror:", e.message); });
await page.goto(`${BASE}/index.html`, { waitUntil: "load" });
await page.evaluate(() => window.splashPromise);
await page.waitForFunction(() => !!window.dartDB);
await page.waitForTimeout(600);
await page.evaluate(async () => { window.__state = (await import("./js/state.js")).state; });
// Portrait games ask to rotate (except co-op); the layout behind the overlay is checked too.
await page.addStyleTag({ content: "#rotate-overlay{display:none!important}" });

/** Starts a game through the mode's own start function. */
const start = (screen, { mode, players = ["Anna", "Ben"], startScore = 501, coop } = {}) => page.evaluate(async (o) => {
  const { state } = await import("./js/state.js");
  const n = o.players.length, per = (v) => o.players.map(() => (Array.isArray(v) ? [] : v));
  state.cfg = {
    mode: o.mode, startScore: o.startScore, ...(o.coop ? { coop: o.coop } : {}), players: o.players,
    playerIds: per(null), isBot: per(false), botLevel: "none", totalSets: 1, setsToWin: 1, setWins: per(0), currentSet: 1,
    totalLegs: 1, legsToWin: 1, legWins: per(0), currentLeg: 1, rounds: 20, currentLegStarter: 0, nextLegStarter: 0, firstLegStarter: 0,
    context: "casual", legStatsHistory: [],
    accumulated: { turnScores: per([]), historicThrows: per([]), checkoutAttempts: per(0), checkoutHits: per(0), checkoutScores: per([]), first9: per(null) },
  };
  state.allPlayers = []; state.camPending = null;
  document.getElementById("cam-suggest").hidden = true;
  if (o.screen === "x01") await (await import("./js/x01.js?v=2")).startX01(0);
  else if (o.screen === "cricket") (await import("./js/cricket.js")).startCricket();
  else (await import("./js/party.js")).startParty();
}, { screen, mode, players, startScore, coop });

const BOARD = { x01: "board-svg", cricket: "board-svg-cricket", party: "board-svg-party" };
const dart = async (screen) => {
  const b = await page.locator(`#${BOARD[screen]}`).boundingBox();
  await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
  await page.waitForTimeout(60);
};
const throwsOf = (screen) => page.evaluate((s) => window.__state[{ x01: "x01", cricket: "cr", party: "pg" }[s]].throws.length, screen);

const layout = (screen) => page.evaluate((screen) => {
  const root = document.getElementById(screen);
  const box = (el) => {
    if (!el) return null;
    const r = el.getBoundingClientRect(), cs = getComputedStyle(el);
    if (!r.width || !r.height || cs.visibility === "hidden") return null;
    return { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height };
  };
  const all = (s) => [...root.querySelectorAll(s)].map(box).filter(Boolean);
  const undos = [...root.querySelectorAll(".btn-undo")].filter((e) => box(e));
  const u = undos[0];
  const onTop = (el) => { const r = el.getBoundingClientRect(); const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return !!top && (el === top || el.contains(top)); };
  const slots = { x01: ".lp-slot, .bottom-slot", cricket: ".throw-slot", party: ".throw-slot" }[screen];
  return {
    vw: innerWidth, vh: innerHeight, count: undos.length, id: u?.id, undo: box(u), disabled: u?.disabled, hit: u ? onTop(u) : false,
    label: u?.textContent.trim(), header: root.querySelector(".game-header").querySelectorAll("button").length,
    inHeader: !!root.querySelector(".game-header .btn-undo"), headerBox: box(root.querySelector(".game-header")),
    slots: all(slots), slotClip: [...root.querySelectorAll(slots)].filter((e) => box(e) && e.scrollWidth > e.clientWidth + 1).map((e) => e.textContent),
    others: all("#lp-checkout, #x01-checkout-row, #x01-info-bar, #coop-bar, #lp-bouncer, #bottom-bouncer, #cr-next, #party-next, #cam-suggest, #cam-ok, #cam-x, svg[id^=board-svg], .cricket-board"),
    cam: ["cam-ok", "cam-x"].map((i) => document.getElementById(i)).filter((e) => root.contains(e) && box(e)).map(onTop),
    boardRow: root.querySelector(".board-wrap").getBoundingClientRect().height,
    scrollX: document.documentElement.scrollWidth - innerWidth,
  };
}, screen);

const overlap = (a, b) => Math.min(a.r, b.r) - Math.max(a.l, b.l) > 1 && Math.min(a.b, b.b) - Math.max(a.t, b.t) > 1;

async function checkLayout(tag, screen, { enabled } = {}) {
  const l = await layout(screen);
  check(l.count === 1 && !l.inHeader && l.header === 1, `${tag}: one Undo (${l.id}), header only has Back`);
  if (!l.undo) return;
  check(l.undo.h >= 56 && l.undo.w >= 56 && l.label === "Undo", `${tag}: ${Math.round(l.undo.w)}×${Math.round(l.undo.h)} px with label (≥ 56)`);
  check(l.undo.l >= -0.5 && l.undo.r <= l.vw + 0.5 && l.undo.b <= l.vh + 0.5 && l.undo.t >= l.headerBox.b - 0.5 && l.undo.t > l.vh / 2 && l.hit,
    `${tag}: in the lower half, on screen and tappable (top ${Math.round(l.undo.t)} of ${l.vh})`);
  check(l.slots.length === 3 && l.slots.every((s) => !overlap(s, l.undo) && s.r <= l.vw + 0.5 && s.b <= l.vh + 0.5) && l.slots.some((s) => Math.min(s.b, l.undo.b) - Math.max(s.t, l.undo.t) > 20),
    `${tag}: same row as the 3 dart slots, no overlap`);
  check(!l.others.some((o) => overlap(o, l.undo)), `${tag}: no overlap with board / checkout / co-op bar / buttons / camera box`);
  check(!l.slotClip.length && l.scrollX <= 0, `${tag}: slot texts fit, no horizontal scroll ${JSON.stringify(l.slotClip)}`);
  // 667×375 uses the portrait layout for X01: the board row is ~40 px high there (unchanged), no room for the camera box.
  if (!(l.boardRow < 100)) check(l.cam.every(Boolean), `${tag}: camera OK/✕ tappable`);
  if (enabled != null) check(l.disabled === !enabled, `${tag}: Undo ${enabled ? "enabled" : "disabled"}`);
}

/** Taps the visible Undo button with the mouse. */
const tapUndo = async (screen) => {
  await page.locator(`#${screen} .btn-undo:visible`).click();
  await page.waitForTimeout(80);
};
const shot = async (name) => { if (SHOTS && !WEBKIT) await page.screenshot({ path: `${SHOTS}/${name}.png` }); };

for (const [vp, width, height] of VIEWPORTS) {
  await page.setViewportSize({ width, height });
  console.log(vp);

  for (const [name, opts] of [["x01", { mode: "501" }], ["coop", { mode: "Coop", coop: { from: 80, to: 82 } }]]) {
    const tag = `${vp} ${name}`;
    await start("x01", opts);
    await page.waitForTimeout(150);
    await checkLayout(`${tag} start`, "x01", { enabled: false });
    await dart("x01"); await dart("x01");
    check((await throwsOf("x01")) === 2, `${tag}: two darts thrown`);
    await checkLayout(`${tag} 2 darts`, "x01", { enabled: true });
    await tapUndo("x01");
    check((await throwsOf("x01")) === 1, `${tag}: Undo takes back the last dart`);
  }

  // Longest panel content: setup path text + camera suggestion (slot + OK/✕ box).
  await start("x01", { mode: "501", startScore: 301 });
  await page.evaluate(async () => {
    const x = window.__state.x01; x.scores[0] = x.scores[1] = 230;
    window.__state.camPending = { label: "T20" };
    document.getElementById("cam-suggest").hidden = false;
    document.getElementById("cam-suggest-label").textContent = "📷 T20";
    document.getElementById("cam-suggest-conf").textContent = "87 %";
    (await import("./js/x01.js?v=2")).renderX01();
  });
  await checkLayout(`${vp} x01 setup path + camera`, "x01");
  check(/Stellen/.test(await page.evaluate(() => document.getElementById("lp-checkout").textContent)), `${vp}: setup path text shown`);
  await page.evaluate(() => { document.getElementById("cam-suggest").hidden = true; window.__state.camPending = null; });
  if (vp === "1280x800" || vp === "phone-390x844") {
    await start("x01", { mode: "501", startScore: 301 });
    await page.evaluate(() => { const x = window.__state.x01; x.scores[0] = x.scores[1] = 124; });
    await dart("x01");
    await shot(vp === "1280x800" ? "x01-landscape-1280x800" : "x01-portrait-390x844");
  }

  const cr = `${vp} cricket`;
  await start("cricket", { mode: "Cricket" });
  await checkLayout(`${cr} start`, "cricket", { enabled: false });
  await dart("cricket"); await dart("cricket"); await dart("cricket");
  await page.waitForFunction(() => window.__state.cr.current === 1);
  await dart("cricket");
  await checkLayout(`${cr} 2nd player`, "cricket", { enabled: true });
  if (vp === "1280x800") await shot("cricket-landscape-1280x800");
  await tapUndo("cricket");
  check((await throwsOf("cricket")) === 0 && (await page.evaluate(() => window.__state.cr.current)) === 1, `${cr}: Undo takes back the dart`);
  await tapUndo("cricket");
  check((await throwsOf("cricket")) === 2 && (await page.evaluate(() => window.__state.cr.current)) === 0, `${cr}: next Undo takes back dart 3 of the previous player`);

  for (const mode of ["AtC", "Killer", "Bob27"]) {
    const tag = `${vp} ${mode}`;
    await start("party", { mode });
    await page.waitForTimeout(100);
    await checkLayout(`${tag} start`, "party", { enabled: false });
    await dart("party"); await dart("party");
    check((await throwsOf("party")) === 2, `${tag}: two darts thrown`);
    await checkLayout(`${tag} 2 darts`, "party", { enabled: true });
    if (vp === "1280x800" && mode === "AtC") await shot("party-landscape-1280x800");
    await tapUndo("party");
    check((await throwsOf("party")) === 1, `${tag}: Undo takes back the last dart`);
  }
}

check(!pageErrors.length, `no page errors (${pageErrors.join(" | ")})`);
await browser.close();
if (failures.length) { console.log(`\n${failures.length} FAILURES`); process.exit(1); }
console.log("\nundo button ok");
