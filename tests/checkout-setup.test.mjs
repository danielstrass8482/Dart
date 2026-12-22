/**
 * checkout-setup.test.mjs — setup paths ("Stellen") on screen: when the rest
 * cannot be finished with the darts left, X01, Co-op and Checkout-Training
 * show which darts to throw so the next visit starts on a finish. The rules
 * themselves are checked for every rest in scripts/test-checkout-table.js.
 *
 *   1. X01 124: finish path gold/solid; after a miss "Stellen: T20 T16 → Rest
 *      16 (D8)" violet/dashed; plan kept, finish comes back; Undo; bust; the
 *      setup path is never spoken
 *   2. 169 and 230 with 3 darts, 231 nothing, English text
 *   3. Highlight setting off → text only; Co-op; Checkout-Training board
 *   4. text fits its box in 4 viewports × DE/EN (longest text)
 *
 * Usage: npm test -- --only=checkout-setup   (SHOTS=<dir> for screenshots)
 */
import { chromium, webkit } from "playwright";

const BROWSER = process.env.BROWSER === "webkit" ? "webkit" : "chromium";
const BASE = process.env.BASE || "http://localhost:8973";
const SHOTS = process.env.SHOTS;
const failures = [];
const check = (c, m) => { if (!c) { failures.push(m); console.log("  FAIL", m); } else console.log("  ok  ", m); };
const VIEWPORTS = [["tablet", 1180, 820], ["phone-landscape", 844, 390], ["portrait", 820, 1180], ["phone-portrait", 390, 844]];

function cfgFor(mode, startScore, extra = {}) {
  const two = (v) => [0, 1].map(() => (Array.isArray(v) ? [] : v));
  return {
    mode, startScore, players: ["Anna", "Ben"], playerIds: two(null), isBot: two(false),
    totalSets: 1, setsToWin: 1, setWins: two(0), currentSet: 1, totalLegs: 1, legsToWin: 1, legWins: two(0), currentLeg: 1,
    rounds: 20, currentLegStarter: 0, nextLegStarter: 0, firstLegStarter: 0, context: "casual",
    accumulated: { turnScores: two([]), historicThrows: two([]), checkoutAttempts: two(0), checkoutHits: two(0), checkoutScores: two([]), first9: two(null) },
    legStatsHistory: [], ...extra,
  };
}
const allErrors = [];
async function openApp(browser, { w = 1180, h = 820, lang = "de", ls = {} } = {}) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, serviceWorkers: "block" });
  const page = await ctx.newPage();
  await page.route(/recaptcha/, (r) => r.fulfill({ status: 200, contentType: "text/javascript", body: "" }));
  page.on("pageerror", (e) => { if (!/due to access control checks|^no recaptcha$/.test(e.message)) allErrors.push(e.message); });
  await page.addInitScript(([lang, ls]) => {
    localStorage.setItem("dart_onboarding_done", "true"); localStorage.setItem("dart_lang", lang);
    for (const [k, v] of Object.entries(ls)) localStorage.setItem(k, v);
  }, [lang, ls]);
  await page.goto(`${BASE}/index.html`, { waitUntil: "load" });
  await page.evaluate(() => window.splashPromise);
  await page.waitForTimeout(500);
  await page.evaluate(async () => {
    window.dartDB = { saveGame: async () => {}, saveCoopGame: async () => {}, loadStats: async () => [], loadCoopGames: async () => [], loadPlayers: async () => [] };
    window.__x01 = await import("./js/x01.js?v=2");
    window.__state = (await import("./js/state.js")).state;
  });
  return page;
}
async function start(page, cfg) {
  await page.evaluate(async (cfg) => { window.__state.cfg = cfg; window.__state.allPlayers = []; await window.__x01.startX01(0); }, cfg);
}
const hit = (page, label, score = 0) => page.evaluate(([l, s]) => window.__x01.processX01Hit(l === "M" ? { label: "Miss", score: 0, miss: true } : { label: l, score: s }, null, null), [label, score]);
const view = (page) => page.evaluate(() => {
  const txt = (id) => document.getElementById(id)?.innerText.replace(/\s+/g, " ").trim() || "";
  const marks = [...document.querySelectorAll("#board-svg-checkout > *")];
  return { row: document.getElementById("x01-checkout-row").textContent, lp: document.getElementById("lp-checkout").textContent, text: txt("lp-checkout") || txt("x01-checkout-row"),
    n: marks.length, dashed: marks.filter((m) => m.classList.contains("co-setup") && m.getAttribute("stroke-dasharray")).length,
    stroke: marks[0]?.getAttribute("stroke") || null };
});
const isSetup = (v, n, text) => v.text === text && v.n === n && v.dashed === n && v.stroke === "#B58CFF" && v.row === v.lp;
const isFinish = (v, n, re) => re.test(v.text) && !/Stellen|Setup/.test(v.text) && v.n === n && v.dashed === 0 && v.stroke === "#D4AF37";

async function testX01(browser) {
  const page = await openApp(browser);
  await start(page, cfgFor("301", 124));
  let v = await view(page);
  check(isFinish(v, 3, /^T20 T16 D8 3-Pfeil Finish$/), `124, 3 darts: finish path, gold ${JSON.stringify(v)}`);
  await hit(page, "M"); v = await view(page);
  check(isSetup(v, 2, "Stellen: T20 T16 → Rest 16 (D8) nächste Aufnahme"), `124, 2 darts: setup path, violet dashed ${JSON.stringify(v)}`);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/setup-124-${BROWSER}.png` });
  await hit(page, "M"); v = await view(page);
  check(isSetup(v, 1, "Stellen: T20 → Rest 64 (T16 D8) nächste Aufnahme"), `124, 1 dart ${JSON.stringify(v)}`);
  await page.evaluate(() => document.getElementById("x01-undo").click());
  await page.waitForTimeout(100); v = await view(page);
  check(isSetup(v, 2, "Stellen: T20 T16 → Rest 16 (D8) nächste Aufnahme"), `undo: setup for 2 darts again ${JSON.stringify(v)}`);
  await hit(page, "T20", 60); v = await view(page);
  check(isSetup(v, 1, "Stellen: T16 → Rest 16 (D8) nächste Aufnahme"), `after T20: plan kept ${JSON.stringify(v)}`);
  await hit(page, "T16", 48);
  await page.waitForFunction(() => window.__state.x01.current === 1 && !window.__state.x01.throws.length, null, { timeout: 8000 }).catch(() => {});
  v = await view(page);
  check(isFinish(v, 3, /^T20 T16 D8/), `next player 124: finish path ${JSON.stringify(v)}`);
  // Ben misses three times → Anna starts on the planned D8
  for (let i = 0; i < 3; i++) await hit(page, "M");
  await page.waitForFunction(() => window.__state.x01.current === 0 && !window.__state.x01.throws.length, null, { timeout: 8000 }).catch(() => {});
  v = await view(page);
  check(isFinish(v, 1, /^D8 1-Pfeil Finish$/), `next visit starts on the planned finish D8 ${JSON.stringify(v)}`);
  await hit(page, "20", 20); v = await view(page);
  check(v.n === 0 && !/Stellen/.test(v.text), `bust: no path ${JSON.stringify(v)}`);

  await start(page, cfgFor("301", 170));
  await hit(page, "20", 20); v = await view(page);
  check(isSetup(v, 2, "Stellen: T20 T18 → Rest 36 (D18) nächste Aufnahme"), `170 − 20 = 150, 2 darts ${JSON.stringify(v)}`);
  await start(page, cfgFor("301", 110));
  await hit(page, "S10", 10); v = await view(page);
  check(isFinish(v, 2, /^T20 D20/), `110 − 10 = 100, 2 darts: finish path ${JSON.stringify(v)}`);
  await start(page, cfgFor("301", 169)); v = await view(page);
  check(isSetup(v, 3, "Stellen: T20 T20 S9 → Rest 40 (D20) nächste Aufnahme"), `169 (bogey), 3 darts ${JSON.stringify(v)}`);
  await start(page, cfgFor("301", 230)); v = await view(page);
  check(isSetup(v, 3, "Stellen: T20 T20 T20 → Rest 50 (S18 D16) nächste Aufnahme"), `230, 3 darts ${JSON.stringify(v)}`);
  await start(page, cfgFor("301", 231)); v = await view(page);
  check(v.text === "" && v.n === 0, `231: nothing ${JSON.stringify(v)}`);
  await page.context().close();
}

async function testVoice(browser) {
  // spoken checkout paths = turn-start table paths only; a bogey says none
  const page = await openApp(browser);
  await page.mouse.click(5, 5);
  await start(page, cfgFor("301", 169));
  for (let i = 0; i < 3; i++) await hit(page, "M");
  await page.waitForFunction(() => window.__dtVoiceTrace?.some((e) => e.key === "el_num_169"), null, { timeout: 15000 }).catch(() => {});
  await page.waitForFunction(() => window.__dtAudioIdle(), null, { timeout: 15000 }).catch(() => {});
  const keys = await page.evaluate(() => window.__dtVoiceTrace.map((e) => e.key));
  check(keys.includes("el_num_169") && !keys.some((k) => /^el_co_/.test(k)), `169: "requires 169" spoken, no path spoken (${keys.join(" ")})`);
  await page.context().close();
}

async function testModes(browser) {
  let page = await openApp(browser, { ls: { dart_checkout_highlight: "false" } });
  await start(page, cfgFor("301", 124));
  await hit(page, "M");
  let v = await view(page);
  check(/^Stellen: T20 T16/.test(v.text) && v.n === 0, `highlight setting off: text only ${JSON.stringify(v)}`);
  await page.context().close();

  page = await openApp(browser);
  await start(page, cfgFor("Coop", 301, { coop: { from: 124, to: 125 } }));
  await hit(page, "M"); v = await view(page);
  check(isSetup(v, 2, "Stellen: T20 T16 → Rest 16 (D8) nächste Aufnahme"), `co-op 124, 2 darts ${JSON.stringify(v)}`);

  // Checkout-Training: board highlight only (one target at a time)
  const training = await page.evaluate(async () => {
    const p = await import("./js/party.js");
    window.__state.cfg.mode = "CheckoutTraining"; window.__state.cfg.players = ["Anna"];
    p.startParty();
    const pg = window.__state.pg;
    pg.coTargets[0] = 124; pg.coScore = 124;
    const look = () => { p.renderParty(); const m = document.querySelector("#board-svg-party-checkout > *"); return m && [m.getAttribute("class"), m.getAttribute("stroke"), m.getAttribute("d")]; };
    const first = look();
    pg.throws.push({ label: "Miss", score: 0, miss: true }); const second = look();
    pg.throws.push({ label: "T20", score: 60 }); const third = look();
    return { first, second, third };
  });
  check(training.first?.[1] === "#00ccff" && !training.first[0], `training 124, 3 darts: normal target ${JSON.stringify(training.first)}`);
  check(training.second?.[0] === "co-setup" && training.second[1] === "#B58CFF" && training.second[2] === training.first?.[2], `training 124, 2 darts: T20 in the setup style ${JSON.stringify(training.second)}`);
  check(training.third?.[0] === "co-setup" && training.third[2] !== training.first?.[2], `training after T20: T16 in the setup style ${JSON.stringify(training.third)}`);
  await page.context().close();
}

async function testLayout(browser) {
  for (const [name, w, h] of VIEWPORTS) for (const lang of ["de", "en"]) {
    const page = await openApp(browser, { w, h, lang });
    // co-op is the X01 screen that is also allowed in portrait and has the smallest box
    await start(page, cfgFor("Coop", 301, { coop: { from: 170, to: 170 } }));
    const fits = () => page.evaluate(() => ["x01-checkout-row", "lp-checkout"].map((id) => {
      const box = document.getElementById(id), r = box.getBoundingClientRect();
      if (!r.width || !r.height) return null;
      const out = [...box.querySelectorAll("span")].some((s) => { const q = s.getBoundingClientRect(); return q.left < r.left - 0.5 || q.right > r.right + 0.5 || q.top < r.top - 0.5 || q.bottom > r.bottom + 0.5; });
      return { id, w: Math.round(r.width), h: Math.round(r.height), out, text: box.innerText.replace(/\s+/g, " ") };
    }).filter(Boolean));
    await hit(page, "S20", 20);                       // 150 with 2 darts
    const coop = await fits();
    await page.evaluate(() => { const s = window.__state.x01; s.scores = s.scores.map(() => 230); s.throws = []; window.__x01.renderX01(); });
    const long3 = await fits();                       // T20 T20 T20
    await page.evaluate(() => { const s = window.__state.x01; s.throws = [{ label: "Miss", score: 0, miss: true }]; window.__x01.renderX01(); });
    const long2 = await fits();                       // rest 110 (T20 S10 D20)
    const all = [...coop, ...long3, ...long2];
    check(all.length >= 3 && all.every((x) => !x.out && x.text.startsWith(lang === "de" ? "Stellen: " : "Setup: ")), `[${name} ${lang}] text fits ${JSON.stringify(all)}`);
    if (lang === "en") check(/→ leaves 110 \(T20 S10 D20\) next visit$/.test(long2[0]?.text || ""), `[${name}] English text (${long2[0]?.text})`);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/setup-${name}-${lang}-${BROWSER}.png` });
    await page.context().close();
  }
}

const browser = await (BROWSER === "webkit" ? webkit : chromium).launch();
try { for (const f of [testX01, testVoice, testModes, testLayout]) { console.log(`\n[${BROWSER}] ${f.name}`); await f(browser); } } finally { await browser.close(); }
check(!allErrors.length, `no page errors ${allErrors.join(" | ")}`);
if (failures.length) { console.error(`\nFAILED [${BROWSER}]:\n - ` + failures.join("\n - ")); process.exit(1); }
console.log(`\ncheckout-setup [${BROWSER}]: all assertions passed`);
