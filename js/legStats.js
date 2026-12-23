/**
 * legStats.js — leg statistics: X01 darts-per-leg trend + per-match leg table,
 * and the same for Cricket (MPR / rounds per leg, see the Cricket section below).
 *
 * One source for the numbers, used by the stats tab (saved dart_games docs, one
 * doc per leg) and by the match-end overlay (state.cfg.legStatsHistory), so both
 * views show the same values as the TOTAL / LEG n chips:
 *  - darts      = players[i].darts (doc) / legStatsHistory[].darts[i] — exact
 *                 count incl. bouncers/busts, without undone darts. Docs only
 *                 have it since 2026-11-22; older legs are excluded, never estimated.
 *  - 3-dart avg = players[i].avg3 (doc) = mean of the leg's visit scores rounded
 *                 to 0.1 — the same formula the overlay uses on turnScores.
 *  - checkout   = finishing score (players[i].checkoutScore, docs since
 *                 2026-12-21) + checkout quote, and finish chances: docs since
 *                 2026-12-23, see js/checkoutStats.js.
 * Matches: docs saved since 2026-12-21 carry matchId/legNumber/setNumber;
 * older docs are grouped like the stats tab sessions (same players, < 4 h apart,
 * plus same mode) and labelled as such.
 */
import { t } from './i18n.js?v=3';
import { escapeHtml } from './util.js';
import { docFinish, fmtQuote, fmtChances } from './checkoutStats.js';

/** Legs without a dart count were saved before this date (see setup.js). */
export const DARTS_SINCE_TS = Date.UTC(2026, 10, 22);
export const ROLLING_N = 10;
export const MIN_TREND_LEGS = 3;
const LEGACY_GAP_MS = 4 * 60 * 60 * 1000;

const round1 = (v) => Math.round(v * 10) / 10;
const mean = (a) => a.reduce((s, v) => s + v, 0) / a.length;

export const isX01Leg = (g) => !!g && (g.mode === "501" || g.mode === "301");

/** Same label format as state.cfg.legStatsHistory[].label. */
export function legLabel(legNumber, setNumber) {
  return setNumber != null ? `Set ${setNumber} · Leg ${legNumber}` : `Leg ${legNumber}`;
}

/** New id for the legs of one match (stored as dart_games.matchId). */
export function newMatchId() {
  return `m${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

// ── Trend ─────────────────────────────────────────────────────────

/**
 * Darts needed for every WON leg of one player in one start score.
 * @param {object[]} docs dart_games docs (already filtered by time/context)
 * @param {string} pid player id
 * @param {"501"|"301"} mode
 * @returns {{mode:string, legs:{ts:number,darts:number}[], rolling:number[],
 *   n:number, best:number|null, avg:number|null, lastAvg:number|null, missing:number}}
 *   missing = won legs without a dart count (saved before 2026-11-22)
 */
export function dartsTrend(docs, pid, mode) {
  const legs = [];
  let missing = 0;
  docs.filter((g) => g.mode === mode).sort((a, b) => a.ts - b.ts).forEach((g) => {
    const p = (g.players || []).find((x) => pid != null && x.id === pid);
    if (!p) return;
    const won = p.winner === true || (p.winner == null && g.winnerId === pid);
    if (!won) return;
    if (typeof p.darts === "number" && p.darts > 0) legs.push({ ts: g.ts, darts: p.darts });
    else missing++;
  });
  const rolling = legs.map((_, i) => round1(mean(legs.slice(Math.max(0, i - ROLLING_N + 1), i + 1).map((l) => l.darts))));
  const darts = legs.map((l) => l.darts);
  return {
    mode, legs, rolling, n: legs.length, missing,
    best: darts.length ? Math.min(...darts) : null,
    avg: darts.length ? round1(mean(darts)) : null,
    lastAvg: rolling.length ? rolling[rolling.length - 1] : null,
  };
}

// ── Matches ───────────────────────────────────────────────────────

/**
 * Groups leg docs into matches, newest first (X01 by default; Cricket via
 * filter: isCricketLeg, legacyByTime: false).
 * @returns {{key:string, matchId:string|null, legacy:boolean, mode:string,
 *   ts:number, lastTs:number, legs:object[]}[]} legs oldest first
 */
export function groupMatches(docs, { filter = isX01Leg, legacyByTime = true } = {}) {
  const x01 = docs.filter(filter).sort((a, b) => a.ts - b.ts);
  const byId = new Map();
  const legacy = [];
  for (const g of x01) {
    if (g.matchId) {
      if (!byId.has(g.matchId)) byId.set(g.matchId, { key: `id:${g.matchId}`, matchId: g.matchId, legacy: false, mode: g.mode, ts: g.ts, lastTs: g.ts, legs: [] });
      const m = byId.get(g.matchId);
      m.legs.push(g); m.lastTs = g.ts;
      continue;
    }
    // Same rule as the stats tab sessions (groupGamesIntoSessions): same players,
    // less than 4 h after the previous leg — plus the same start score.
    // Cricket: a doc without matchId is a single game = a 1-leg match.
    if (!legacyByTime) { legacy.push({ key: `t:${g.ts}`, matchId: null, legacy: false, mode: g.mode, ts: g.ts, lastTs: g.ts, legs: [g] }); continue; }
    const last = legacy[legacy.length - 1];
    const ids = JSON.stringify((g.playerIds || []).slice().sort());
    if (last && last._ids === ids && last.mode === g.mode && g.ts - last.lastTs < LEGACY_GAP_MS) {
      last.legs.push(g); last.lastTs = g.ts;
    } else {
      legacy.push({ key: `t:${g.ts}`, matchId: null, legacy: true, mode: g.mode, ts: g.ts, lastTs: g.ts, legs: [g], _ids: ids });
    }
  }
  for (const m of byId.values()) {
    m.legs.sort((a, b) => ((a.setNumber || 1) - (b.setNumber || 1)) || ((a.legNumber || 0) - (b.legNumber || 0)) || (a.ts - b.ts));
  }
  legacy.forEach((m) => delete m._ids);
  return [...byId.values(), ...legacy].sort((a, b) => b.ts - a.ts);
}

// ── Leg table rows ────────────────────────────────────────────────
// row = {label, winnerIdx, players:[{name, darts, avg, coScore, finish}]}

/** Rows from a match's saved leg docs. */
export function legRowsFromDocs(match) {
  const names = (match.legs[0]?.players || []).map((p) => p.name);
  return match.legs.map((g, li) => {
    const ps = g.players || [];
    return {
      label: !match.legacy && g.legNumber != null ? legLabel(g.legNumber, g.setNumber ?? null) : `Leg ${li + 1}`,
      winnerIdx: ps.findIndex((p) => p.winner === true),
      players: names.map((name, i) => {
        const p = ps[i] || {};
        return {
          name: p.name ?? name,
          darts: typeof p.darts === "number" ? p.darts : null,
          // A player who never threw (darts 0) has avg3 0 in the doc but no
          // average in the overlay → "—" in both.
          avg: p.darts === 0 ? null : typeof p.avg3 === "number" ? p.avg3 : null,
          coScore: typeof p.checkoutScore === "number" ? p.checkoutScore : null,
          finish: docFinish(p),
        };
      }),
    };
  });
}

/** Rows from the running match (state.cfg.legStatsHistory, js/x01.js handleLegWin). */
export function legRowsFromHistory(history, names) {
  return (history || []).map((h) => ({
    label: h.label,
    winnerIdx: h.winnerIdx,
    players: names.map((name, i) => {
      const turns = h.turnScores?.[i] || [];
      const cos = h.checkoutScores?.[i] || [];
      return {
        name,
        darts: h.darts?.[i] ?? null,
        avg: turns.length ? round1(mean(turns)) : null,
        coScore: cos.length ? cos[cos.length - 1] : null,
        finish: h.finish?.[i] || null,
      };
    }),
  }));
}

// ── Rendering ─────────────────────────────────────────────────────

/** Leg table HTML: one row per leg, per player darts / 3-dart avg / checkout / finish chances. */
export function renderLegTable(rows, { note = "" } = {}) {
  if (!rows.length) return "";
  const names = rows[0].players.map((p) => p.name);
  const head1 = names.map((n) => `<th colspan="4" class="lt-pname">${escapeHtml(n)}</th>`).join("");
  const head2 = names.map(() => `<th>${t('lt_darts')}</th><th>Ø</th><th>${t('lt_checkout')}</th><th>${t('lt_finish')}</th>`).join("");
  const body = rows.map((r, ri) => {
    const cells = r.players.map((p, i) => {
      const win = i === r.winnerIdx;
      const co = `${win && p.coScore != null ? `<strong>${p.coScore}</strong> · ` : ""}${fmtQuote(p.finish)}`;
      return `<td class="lt-darts${win ? " lt-win" : ""}" data-v="${p.darts ?? ""}">${p.darts ?? "—"}</td><td data-v="${p.avg ?? ""}">${p.avg ?? "—"}</td><td class="lt-co">${co}</td><td class="lt-fin">${fmtChances(p.finish)}</td>`;
    }).join("");
    const w = r.players[r.winnerIdx]?.name;
    return `<tr data-leg-row="${ri}"><td class="lt-label">${escapeHtml(r.label)}</td><td class="lt-winner">${w != null ? escapeHtml(w) : "—"}</td>${cells}</tr>`;
  }).join("");
  const hasOld = rows.some((r) => r.players.some((p) => p.darts == null));
  const hasOldCo = rows.some((r) => r.players.some((p) => !p.finish));
  return `<div class="lt-wrap"><table class="leg-table">
    <thead><tr><th rowspan="2">${t('lt_leg')}</th><th rowspan="2">${t('lt_sieger')}</th>${head1}</tr><tr>${head2}</tr></thead>
    <tbody>${body}</tbody></table>
    <div class="lt-note">${t('lt_hinweis')}${hasOldCo ? ` ${t('lt_alt_co_hinweis')}` : ""}${hasOld ? ` ${t('lt_alt_hinweis')}` : ""}${note ? ` ${note}` : ""}</div></div>`;
}

/**
 * Small SVG chart: one value per leg (dots) + rolling average (line).
 * Defaults = the X01 darts chart; Cricket passes its own value/unit/labels.
 */
function trendChart(tr, { val = (l) => l.darts, unit = t('lt_darts'), dotKey = 'lt_darts_pro_leg', lineLabel = t('lt_rolling').replace('{n}', ROLLING_N), aria = `${t('lt_verlauf_titel')} ${tr.mode}`, minSpan = 4, axis = (v) => Math.round(v) } = {}) {
  const W = 600, H = 170, pad = { t: 14, r: 14, b: 24, l: 36 };
  const vals = tr.legs.map(val).concat(tr.rolling);
  let lo = Math.min(...vals), hi = Math.max(...vals);
  if (hi - lo < minSpan) { lo -= minSpan / 2; hi += minSpan / 2; }
  const x = (i) => pad.l + (W - pad.l - pad.r) * (tr.n > 1 ? i / (tr.n - 1) : 0.5);
  const y = (v) => pad.t + (H - pad.t - pad.b) * (1 - (v - lo) / (hi - lo));
  const grid = [lo, (lo + hi) / 2, hi].map((v) => `<line x1="${pad.l}" x2="${W - pad.r}" y1="${y(v)}" y2="${y(v)}" stroke="var(--dart-divider,#2a2a30)" stroke-width="1"/><text x="${pad.l - 6}" y="${y(v) + 4}" text-anchor="end" font-size="13" fill="var(--dart-text-sec,#8a8a94)">${axis(v)}</text>`).join("");
  const line = tr.rolling.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join("");
  const fmtD = (ts) => { const d = new Date(ts); return `${d.getDate()}.${d.getMonth() + 1}.${String(d.getFullYear()).slice(2)}`; };
  const dots = tr.legs.map((l, i) => `<g class="lt-pt"><circle cx="${x(i).toFixed(1)}" cy="${y(val(l)).toFixed(1)}" r="10" fill="transparent"/><circle cx="${x(i).toFixed(1)}" cy="${y(val(l)).toFixed(1)}" r="4.5" fill="#D4AF37" stroke="var(--dart-bg-card,#121216)" stroke-width="2"/><title>${fmtD(l.ts)} · ${val(l)} ${unit} · Ø${ROLLING_N}: ${tr.rolling[i]}</title></g>`).join("");
  const xl = [0, tr.n - 1].filter((v, i, a) => a.indexOf(v) === i).map((i) => `<text x="${x(i)}" y="${H - 4}" text-anchor="${i ? "end" : "start"}" font-size="13" fill="var(--dart-text-sec,#8a8a94)">${fmtD(tr.legs[i].ts)}</text>`).join("");
  return `<svg class="lt-chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="${aria}">${grid}<path d="${line}" fill="none" stroke="var(--dart-text,#e8e8ec)" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" opacity="0.8"/>${dots}${xl}</svg>
    <div class="lt-legend"><span><i class="lt-key-dot"></i>${t(dotKey)}</span><span><i class="lt-key-line"></i>${lineLabel}</span></div>`;
}

/** One block per start score (501/301) for the selected player. */
export function renderTrendSection(docs, pid) {
  let html = `<div class="stats-section-title" data-leg-trend>${t('lt_verlauf_titel')}</div>`;
  if (!pid) return html + `<div class="lt-empty" data-trend-hint="player">${t('lt_spieler_waehlen')}</div>`;
  const blocks = ["501", "301"].map((m) => dartsTrend(docs, pid, m)).filter((tr) => tr.n || tr.missing);
  if (!blocks.length) return html + `<div class="lt-empty" data-trend-hint="none">${t('lt_keine_legs')}</div>`;
  for (const tr of blocks) {
    html += `<div class="lt-trend" data-trend-mode="${tr.mode}" data-n="${tr.n}" data-best="${tr.best ?? ""}" data-avg="${tr.avg ?? ""}" data-last="${tr.lastAvg ?? ""}" data-missing="${tr.missing}">
      <div class="lt-trend-head">${tr.mode}</div>`;
    if (tr.n >= MIN_TREND_LEGS) {
      html += `<div class="stats-grid">
        <div class="stat-card"><div class="s-label">${t('lt_legs_gewonnen')}</div><div class="s-value">${tr.n}</div></div>
        <div class="stat-card"><div class="s-label">${t('lt_bestes_leg')}</div><div class="s-value">${tr.best}</div><div class="s-sub">${t('lt_darts')}</div></div>
        <div class="stat-card"><div class="s-label">${t('lt_rolling').replace('{n}', ROLLING_N)}</div><div class="s-value">${tr.lastAvg}</div><div class="s-sub">${t('lt_darts')}</div></div>
        <div class="stat-card"><div class="s-label">${t('lt_schnitt')}</div><div class="s-value">${tr.avg}</div><div class="s-sub">${t('lt_darts')}</div></div>
      </div>${trendChart(tr)}`;
    } else {
      html += `<div class="lt-empty" data-trend-hint="few">${t('lt_zu_wenig').replace('{n}', tr.n).replace('{min}', MIN_TREND_LEGS)}</div>`;
    }
    html += `<div class="lt-note">${t('lt_nur_gewonnen')}${tr.missing ? ` ${t('lt_ohne_darts').replace('{n}', tr.missing)}` : ""}</div></div>`;
  }
  return html;
}

/** Match list (newest first) with a collapsible leg table per match. */
export function renderMatchList(docs, limit = 10) {
  const matches = groupMatches(docs);
  if (!matches.length) return "";
  const fmtD = (ts) => { const d = new Date(ts); return `${d.getDate()}.${d.getMonth() + 1}.${String(d.getFullYear()).slice(2)}`; };
  let html = `<div class="stats-section-title" data-leg-matches="${matches.length}">${t('lt_matches_titel')}</div><div class="lt-matches">`;
  matches.slice(0, limit).forEach((m) => {
    const names = (m.legs[0].players || []).map((p) => p.name).join(" vs ");
    html += `<div class="lt-match" data-match-key="${escapeHtml(m.key)}">
      <button type="button" class="lt-match-btn" aria-expanded="false">${fmtD(m.ts)} · ${m.mode} · ${escapeHtml(names)} · ${m.legs.length} ${m.legs.length === 1 ? "Leg" : "Legs"}${m.legacy ? ` <span class="lt-legacy">${t('lt_nach_zeit')}</span>` : ""}</button>
      <div class="lt-match-body" hidden>${renderLegTable(legRowsFromDocs(m), { note: m.legacy ? t('lt_legacy_hinweis') : "" })}</div>
    </div>`;
  });
  return html + `</div>`;
}

/** Wires the expand/collapse buttons of renderMatchList() inside root. */
export function bindMatchList(root) {
  root?.querySelectorAll(".lt-match-btn").forEach((btn) => btn.addEventListener("click", () => {
    const body = btn.nextElementSibling;
    body.hidden = !body.hidden;
    btn.setAttribute("aria-expanded", String(!body.hidden));
  }));
}

// ── Cricket ───────────────────────────────────────────────────────
// One Cricket leg = one dart_games doc (mode "Cricket"). Docs saved since
// 2026-12-21 carry matchId/legNumber (setNumber null); older docs are single
// games = 1-leg matches. Figures per leg:
//  - MPR    = players[i].cricketAvgMarks (doc) / mean of legStatsHistory[].turnScores[i]
//             rounded to 0.1 — the existing "Ø Marks/Aufnahme": closing marks per
//             completed visit (js/cricket.js advanceCricket). Scoring hits and the
//             winning visit are not in it.
//  - rounds = doc.rounds (= state.cr.round at the win; players[].cricketRounds is the same)
//  - points = players[i].points, duration = players[0].durationSec (doc.durationSec is 0 for Cricket)

export const isCricketLeg = (g) => !!g && g.mode === "Cricket";
const rollingOf = (vals) => vals.map((_, i) => round1(mean(vals.slice(Math.max(0, i - ROLLING_N + 1), i + 1))));
const crRounds = (g, p) => (typeof g.rounds === "number" && g.rounds > 0 ? g.rounds : typeof p?.cricketRounds === "number" ? p.cricketRounds : null);

/**
 * Cricket trend of one player: MPR per leg (every leg played) and rounds per WON leg.
 * Legs with MPR 0 are left out of the MPR series (same rule as the Cricket
 * "Ø Marks/Aufnahme" KPI in stats.js).
 * @returns {{played:number, won:number, mpr:{legs,rolling,n,best,avg,lastAvg}, rounds:{legs,rolling,n,best,avg,lastAvg}}}
 */
export function cricketTrend(docs, pid) {
  const mpr = [], rounds = [];
  let played = 0, won = 0;
  docs.filter(isCricketLeg).sort((a, b) => a.ts - b.ts).forEach((g) => {
    const p = (g.players || []).find((x) => pid != null && x.id === pid);
    if (!p) return;
    played++;
    if (typeof p.cricketAvgMarks === "number" && p.cricketAvgMarks > 0) mpr.push({ ts: g.ts, v: p.cricketAvgMarks });
    const isWin = p.winner === true || (p.winner == null && g.winnerId === pid);
    if (!isWin) return;
    won++;
    const r = crRounds(g, p);
    if (r) rounds.push({ ts: g.ts, v: r });
  });
  const series = (legs, best) => {
    const vals = legs.map((l) => l.v), rolling = rollingOf(vals);
    return { legs, rolling, n: legs.length, best: vals.length ? best(...vals) : null, avg: vals.length ? round1(mean(vals)) : null, lastAvg: rolling.length ? rolling[rolling.length - 1] : null };
  };
  return { played, won, mpr: series(mpr, Math.max), rounds: series(rounds, Math.min) };
}

// row = {label, winnerIdx, rounds, durationSec, players:[{name, mpr, points}]}

/** Cricket rows from a match's saved leg docs. */
export function cricketRowsFromDocs(match) {
  const names = (match.legs[0]?.players || []).map((p) => p.name);
  return match.legs.map((g, li) => {
    const ps = g.players || [];
    return {
      label: g.legNumber != null ? legLabel(g.legNumber, null) : `Leg ${li + 1}`,
      winnerIdx: ps.findIndex((p) => p.winner === true),
      rounds: crRounds(g, ps[0]),
      durationSec: typeof ps[0]?.durationSec === "number" ? ps[0].durationSec : null,
      players: names.map((name, i) => {
        const p = ps[i] || {};
        return { name: p.name ?? name, mpr: typeof p.cricketAvgMarks === "number" ? p.cricketAvgMarks : null, points: typeof p.points === "number" ? p.points : null };
      }),
    };
  });
}

/** Cricket rows from the running match (state.cfg.legStatsHistory, js/cricket.js). */
export function cricketRowsFromHistory(history, names) {
  return (history || []).map((h) => ({
    label: h.label,
    winnerIdx: h.winnerIdx,
    rounds: h.rounds ?? null,
    durationSec: h.durationSec ?? null,
    players: names.map((name, i) => {
      const turns = h.turnScores?.[i] || [];
      // Same rounding and 0-for-no-visit as cricketAvgMarks in setup.js.
      return { name, mpr: turns.length ? round1(mean(turns)) : 0, points: h.points?.[i] ?? null };
    }),
  }));
}

/** "m:ss" */
export function fmtDuration(sec) {
  if (sec == null) return "—";
  const m = Math.floor(sec / 60), s = Math.round(sec % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

/** Cricket leg table: Leg | Winner | Rounds | Time | per player MPR, points. */
export function renderCricketLegTable(rows, { note = "" } = {}) {
  if (!rows.length) return "";
  const names = rows[0].players.map((p) => p.name);
  const head1 = names.map((n) => `<th colspan="2" class="lt-pname">${escapeHtml(n)}</th>`).join("");
  const head2 = names.map(() => `<th>${t('lt_mpr')}</th><th>${t('lt_punkte')}</th>`).join("");
  const body = rows.map((r, ri) => {
    const cells = r.players.map((p, i) => `<td class="lt-mpr${i === r.winnerIdx ? " lt-win" : ""}" data-v="${p.mpr ?? ""}">${p.mpr ?? "—"}</td><td data-v="${p.points ?? ""}">${p.points ?? "—"}</td>`).join("");
    const w = r.players[r.winnerIdx]?.name;
    return `<tr data-leg-row="${ri}"><td class="lt-label">${escapeHtml(r.label)}</td><td class="lt-winner">${w != null ? escapeHtml(w) : "—"}</td><td data-v="${r.rounds ?? ""}">${r.rounds ?? "—"}</td><td data-v="${r.durationSec ?? ""}">${fmtDuration(r.durationSec)}</td>${cells}</tr>`;
  }).join("");
  return `<div class="lt-wrap"><table class="leg-table lt-cricket">
    <thead><tr><th rowspan="2">${t('lt_leg')}</th><th rowspan="2">${t('lt_sieger')}</th><th rowspan="2">${t('lt_runden')}</th><th rowspan="2">${t('lt_dauer')}</th>${head1}</tr><tr>${head2}</tr></thead>
    <tbody>${body}</tbody></table>
    <div class="lt-note">${t('lt_cr_hinweis')}${note ? ` ${note}` : ""}</div></div>`;
}

/** Cricket trend block for the selected player (stats tab). */
export function renderCricketTrendSection(docs, pid) {
  let html = `<div class="stats-section-title" data-cr-trend>${t('lt_cr_verlauf_titel')}</div>`;
  if (!pid) return html + `<div class="lt-empty" data-trend-hint="player">${t('lt_cr_spieler_waehlen')}</div>`;
  const tr = cricketTrend(docs, pid);
  if (!tr.played) return html + `<div class="lt-empty" data-trend-hint="none">${t('lt_cr_keine_legs')}</div>`;
  const { mpr, rounds } = tr;
  html += `<div class="lt-trend" data-trend-mode="Cricket" data-played="${tr.played}" data-won="${tr.won}"
    data-mpr-n="${mpr.n}" data-mpr-best="${mpr.best ?? ""}" data-mpr-avg="${mpr.avg ?? ""}" data-mpr-last="${mpr.lastAvg ?? ""}"
    data-rounds-n="${rounds.n}" data-rounds-best="${rounds.best ?? ""}" data-rounds-avg="${rounds.avg ?? ""}" data-rounds-last="${rounds.lastAvg ?? ""}">
    <div class="stats-grid">
      <div class="stat-card"><div class="s-label">${t('lt_legs_gespielt')}</div><div class="s-value">${tr.played}</div><div class="s-sub">${tr.won} ${t('lt_gewonnen')}</div></div>
      <div class="stat-card"><div class="s-label">${t('lt_mpr_schnitt')}</div><div class="s-value">${mpr.avg ?? "—"}</div></div>
      <div class="stat-card"><div class="s-label">${t('lt_mpr_rolling').replace('{n}', ROLLING_N)}</div><div class="s-value">${mpr.lastAvg ?? "—"}</div></div>
      <div class="stat-card"><div class="s-label">${t('lt_mpr_best')}</div><div class="s-value">${mpr.best ?? "—"}</div></div>
      <div class="stat-card"><div class="s-label">${t('lt_bestes_leg')}</div><div class="s-value">${rounds.best ?? "—"}</div><div class="s-sub">${t('lt_runden')}</div></div>
      <div class="stat-card"><div class="s-label">${t('lt_runden_schnitt')}</div><div class="s-value">${rounds.avg ?? "—"}</div><div class="s-sub">${t('lt_runden')}</div></div>
      <div class="stat-card"><div class="s-label">${t('lt_runden_rolling').replace('{n}', ROLLING_N)}</div><div class="s-value">${rounds.lastAvg ?? "—"}</div><div class="s-sub">${t('lt_runden')}</div></div>
    </div>`;
  const chart = (s, kind, dotKey, lineKey, minSpan, axis) => s.n >= MIN_TREND_LEGS
    ? `<div class="lt-cr-chart" data-chart="${kind}">${trendChart({ ...s, mode: "Cricket" }, { val: (l) => l.v, unit: t(kind === "mpr" ? 'lt_mpr' : 'lt_runden'), dotKey, lineLabel: t(lineKey).replace('{n}', ROLLING_N), aria: `${t('lt_cr_verlauf_titel')} ${t(dotKey)}`, minSpan, axis })}</div>`
    : `<div class="lt-empty" data-trend-hint="few" data-chart="${kind}">${t(dotKey)}: ${t('lt_cr_zu_wenig').replace('{n}', s.n).replace('{min}', MIN_TREND_LEGS)}</div>`;
  html += chart(mpr, "mpr", 'lt_mpr_pro_leg', 'lt_mpr_rolling', 1, (v) => v.toFixed(1));
  html += chart(rounds, "rounds", 'lt_runden_pro_leg', 'lt_runden_rolling', 4, (v) => Math.round(v));
  return html + `<div class="lt-note">${t('lt_cr_trend_hinweis')}</div></div>`;
}

/** Cricket match list (newest first) with a collapsible leg table per match. */
export function renderCricketMatchList(docs, limit = 10) {
  const matches = groupMatches(docs, { filter: isCricketLeg, legacyByTime: false });
  if (!matches.length) return "";
  const fmtD = (ts) => { const d = new Date(ts); return `${d.getDate()}.${d.getMonth() + 1}.${String(d.getFullYear()).slice(2)}`; };
  let html = `<div class="stats-section-title" data-cr-matches="${matches.length}">${t('lt_cr_matches_titel')}</div><div class="lt-matches">`;
  matches.slice(0, limit).forEach((m) => {
    const names = (m.legs[0].players || []).map((p) => p.name).join(" vs ");
    html += `<div class="lt-match" data-match-key="${escapeHtml(m.key)}">
      <button type="button" class="lt-match-btn" aria-expanded="false">${fmtD(m.ts)} · Cricket · ${escapeHtml(names)} · ${m.legs.length} ${m.legs.length === 1 ? "Leg" : "Legs"}</button>
      <div class="lt-match-body" hidden>${renderCricketLegTable(cricketRowsFromDocs(m), { note: m.matchId ? "" : t('lt_cr_einzel') })}</div>
    </div>`;
  });
  return html + `</div>`;
}
