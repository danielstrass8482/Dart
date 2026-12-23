/**
 * preferred-doubles-removed.test.mjs — a player document that still carries the
 * old field `prefDoubles` must not change anything: display and board show the
 * standard path, the one the voice says; the profile editor has no doubles
 * section and saving does not write the field.
 *
 * Usage: npm test -- --only=preferred-doubles
 */
import { chromium, webkit } from "playwright";

const BROWSER = process.env.BROWSER === "webkit" ? "webkit" : "chromium";
const BASE = process.env.BASE || "http://localhost:8973";
const failures = [];
const check = (c, m) => { if (!c) { failures.push(m); console.log("  FAIL", m); } else console.log("  ok  ", m); };

const PLAYERS = [
  { id: "p-pref", name: "Anna", prefDoubles: [15, 2] },
  // the order the removed editor actually saved (ascending): old code showed T18 D2 at 58
  { id: "p-pref-ui", name: "Cora", prefDoubles: [2, 15] },
  { id: "p-none", name: "Ben" },
];
const two = (v) => [0, 1].map(() => (Array.isArray(v) ? [] : v));
const cfgFor = (mode, startScore, pid, extra = {}) => ({
  mode, startScore, players: ["Anna", "Ben"], playerIds: [pid, pid], isBot: two(false),
  totalSets: 1, setsToWin: 1, setWins: two(0), currentSet: 1, totalLegs: 1, legsToWin: 1, legWins: two(0), currentLeg: 1,
  rounds: 20, currentLegStarter: 0, nextLegStarter: 0, firstLegStarter: 0, context: "casual",
  accumulated: { turnScores: two([]), historicThrows: two([]), checkoutAttempts: two(0), checkoutHits: two(0), checkoutScores: two([]), first9: two(null) },
  legStatsHistory: [], ...extra,
});

const errors = [];
const browser = await (BROWSER === "webkit" ? webkit : chromium).launch();
try {
  const ctx = await browser.newContext({ viewport: { width: 1180, height: 820 }, serviceWorkers: "block" });
  const page = await ctx.newPage();
  await page.route(/recaptcha/, (r) => r.fulfill({ status: 200, contentType: "text/javascript", body: "" }));
  page.on("pageerror", (e) => { if (!/due to access control checks|^no recaptcha$/.test(e.message)) errors.push(e.message); });
  await page.addInitScript(() => { localStorage.setItem("dart_onboarding_done", "true"); localStorage.setItem("dart_lang", "de"); });
  await page.goto(`${BASE}/index.html`, { waitUntil: "load" });
  await page.evaluate(() => window.splashPromise);
  await page.waitForTimeout(500);
  await page.evaluate(async (players) => {
    window.__saved = [];
    window.dartDB = { saveGame: async () => {}, saveCoopGame: async () => {}, loadStats: async () => [], loadCoopGames: async () => [],
      loadPlayers: async () => structuredClone(players), updatePlayerProfile: async (id, data) => window.__saved.push({ id, data }) };
    window.__x01 = await import("./js/x01.js?v=2");
    window.__setup = await import("./js/setup.js?v=2");
    window.__state = (await import("./js/state.js")).state;
  }, PLAYERS);
  await page.mouse.click(5, 5);

  const view = () => page.evaluate(() => ({
    row: document.getElementById("x01-checkout-row").textContent.trim(),
    lp: document.getElementById("lp-checkout").textContent.trim(),
    board: document.getElementById("board-svg-checkout").innerHTML,
  }));
  const start = async (cfg) => {
    await page.evaluate(async ([cfg, players]) => { window.__state.cfg = cfg; window.__state.allPlayers = players; await window.__x01.startX01(0); }, [cfg, PLAYERS]);
    return view();
  };

  for (const [rest, path] of [[75, "T17 D12"], [58, "S18 D20"]]) {
    for (const [mode, pid] of [["301", "p-pref"], ["Coop", "p-pref"], ["301", "p-pref-ui"], ["Coop", "p-pref-ui"]]) {
      const extra = mode === "Coop" ? { coop: { from: rest, to: rest } } : {};
      await page.evaluate(() => { window.__dtVoiceTrace && (window.__dtVoiceTrace.length = 0); });
      const withPref = await start(cfgFor(mode, mode === "Coop" ? 301 : rest, pid, extra));
      const text = `${path}2-Pfeil Finish`;
      check(withPref.row === text && withPref.lp === text, `${mode} ${rest} ${pid}, stored preferred doubles (${pid}): shows ${path} (${withPref.row} / ${withPref.lp})`);
      // X01 announces a path from the next visit on (the first one only says "Game on")
      if (mode === "301") for (let i = 0; i < 3; i++) await page.evaluate(() => window.__x01.processX01Hit({ label: "Miss", score: 0, miss: true }, null, null));
      await page.waitForFunction((k) => window.__dtVoiceTrace?.some((e) => e.key === k), `el_co_${rest}`, { timeout: 20000 }).catch(() => {});
      const spoken = await page.evaluate(async (r) => ({ keys: (window.__dtVoiceTrace || []).map((e) => e.key), path: (await import("./js/checkout.js")).getCheckoutPath(r, 3) }), rest);
      check(spoken.keys.includes(`el_co_${rest}`) && spoken.path === path, `${mode} ${rest} ${pid}: voice says el_co_${rest} = ${spoken.path} (${spoken.keys.join(" ")})`);
      const without = await start(cfgFor(mode, mode === "Coop" ? 301 : rest, "p-none", extra));
      check(withPref.board === without.board && !!without.board, `${mode} ${rest} ${pid}: board highlight identical to a player without the field`);
    }
  }

  // profile editor: no doubles section, saving leaves the stored field alone
  await page.evaluate(async () => { await window.__setup.loadPlayers(); window.__setup.openPlayerEditDialog(window.__state.allPlayers[0]); });
  const dialog = await page.evaluate(() => {
    const m = document.querySelector(".player-edit-modal");
    return { open: document.getElementById("player-edit-backdrop").classList.contains("open"), text: m.textContent,
      el: !!m.querySelector("#player-edit-doubles, .pref-double-btn, [data-double]") };
  });
  check(dialog.open && !dialog.el && !/DOPPELFELD|PREFERRED DOUBLE/i.test(dialog.text), "profile editor has no preferred-doubles section");
  await page.evaluate(() => document.getElementById("btn-player-edit-save").click());
  await page.waitForFunction(() => window.__saved.length, null, { timeout: 5000 }).catch(() => {});
  const saved = await page.evaluate(() => window.__saved);
  check(saved.length === 1 && saved[0].data.name === "Anna" && !("prefDoubles" in saved[0].data), `saved profile has no prefDoubles ${JSON.stringify(saved)}`);
} finally { await browser.close(); }
check(!errors.length, `no page errors ${errors.join(" | ")}`);
if (failures.length) { console.error(`\nFAILED [${BROWSER}]:\n - ` + failures.join("\n - ")); process.exit(1); }
console.log(`\npreferred-doubles-removed [${BROWSER}]: all assertions passed`);
