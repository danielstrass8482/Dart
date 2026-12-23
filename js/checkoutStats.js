/**
 * checkoutStats.js — the ONE definition of checkout quote and finish chances
 * (since 2026-12-23), used by the game, the saved docs, statistics, leg table,
 * overlays, player stats and the coach.
 *
 *  - Checkout quote (PDC): successful checkouts ÷ darts thrown at a double.
 *    A dart is "at a double" when the rest BEFORE it can be finished with that
 *    one dart: even 2–40, or 50 (Bull). What the dart hits does not matter:
 *    misses, bouncers and bust darts count.
 *  - Finish chance: a visit that starts at a rest with a 3-dart finish (2–170
 *    without the bogeys). Won = that visit checked out.
 *
 * Counted per visit from its darts (visitFinish), never per input path, so
 * board, voice, camera, bots and online throws are treated the same.
 *
 * Saved per leg as players[i].dartsAtDouble / checkoutHits / finishChances /
 * finishChancesWon. Legs without these fields are EXCLUDED, never estimated:
 * their checkoutAtt counts visits ≤ 170, and their doubleStats is incomplete
 * (misses outside the board, voice input and Bull on 50 were not counted, Undo
 * was not taken back).
 */
import { t } from './i18n.js?v=3';
import { BOGEYS } from './checkout.js';

export const isDoubleRest = (rest) => rest === 50 || (rest >= 2 && rest <= 40 && rest % 2 === 0);
export const isFinishRest = (rest) => rest >= 2 && rest <= 170 && !BOGEYS.includes(rest);
const isDoubleHit = (label) => label === "Bull" || /^D\d/.test(label || "");

/** @typedef {{darts:number, hits:number, chances:number, won:number, fields:Object<string,{att:number,hit:number}>}} Finish */

/** @returns {Finish} */
export const emptyFinish = () => ({ darts: 0, hits: 0, chances: 0, won: 0, fields: {} });

/** Counts one visit. @returns {Finish} fields = per double ("D16", "Bull") */
export function visitFinish(start, throws) {
  const f = emptyFinish();
  if (!throws.length) return f;
  if (isFinishRest(start)) f.chances = 1;
  let rest = start;
  for (const d of throws) {
    const after = rest - d.score;
    const hit = after === 0 && isDoubleHit(d.label);
    if (isDoubleRest(rest)) {
      const v = (f.fields[rest === 50 ? "Bull" : `D${rest / 2}`] ??= { att: 0, hit: 0 });
      f.darts++; v.att++;
      if (hit) { f.hits++; v.hit++; }
    }
    if (hit) f.won = f.chances;
    if (after < 2) break; // checkout or bust: the visit is over
    rest = after;
  }
  return f;
}

/** Sum of two counts (new object; undo snapshots rely on the inputs staying unchanged). */
export function addFinish(a, b) {
  const fields = {};
  for (const src of [a.fields, b.fields]) for (const [k, v] of Object.entries(src || {})) {
    const e = (fields[k] ??= { att: 0, hit: 0 });
    e.att += v.att || 0; e.hit += v.hit || 0;
  }
  return { darts: a.darts + b.darts, hits: a.hits + b.hits, chances: a.chances + b.chances, won: a.won + b.won, fields };
}

/** Counts of a saved player entry (dart_games players[i]); null = leg saved before the count existed. */
export function docFinish(p) {
  if (typeof p?.dartsAtDouble !== "number") return null;
  return { darts: p.dartsAtDouble, hits: p.checkoutHits || 0, chances: p.finishChances || 0, won: p.finishChancesWon || 0, fields: p.doubleStats || {} };
}

/** Fields to save on players[i] of a leg doc. */
export const finishDocFields = (f) => ({ dartsAtDouble: f.darts, checkoutHits: f.hits, finishChances: f.chances, finishChancesWon: f.won });

/**
 * Sum over legs; null entries (legs without the count) are left out and counted in `missing`.
 * @returns {Finish & {legs:number, missing:number}}
 */
export function sumFinish(list) {
  const known = list.filter(Boolean);
  return { ...known.reduce(addFinish, emptyFinish()), legs: known.length, missing: list.length - known.length };
}

/** Rounded percentage, or null without attempts. */
export const quotePct = (f) => (f?.darts ? Math.round(f.hits / f.darts * 100) : null);
export const chancePct = (f) => (f?.chances ? Math.round(f.won / f.chances * 100) : null);

const known = (f) => !!f && f.legs !== 0;
/** "33 % (1/3)" · "— (0/0)" without a dart at a double · "—" if not counted. */
export const fmtQuote = (f) => (!known(f) ? "—" : `${quotePct(f) == null ? "—" : `${quotePct(f)} %`} (${f.hits}/${f.darts})`);
/** "1/2 (50 %)" · "0/0" without a chance · "—" if not counted. */
export const fmtChances = (f) => (!known(f) ? "—" : `${f.won}/${f.chances}${f.chances ? ` (${chancePct(f)} %)` : ""}`);

/** Visible hint for legs without the count ("" if there are none). */
export const missingHint = (f) => (f?.missing ? t('co_alt_hinweis').replace('{n}', f.legs).replace('{m}', f.legs + f.missing) : "");
