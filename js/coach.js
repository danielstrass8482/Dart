/**
 * coach.js — AI Coach: prompt building, Claude API calls, video analysis, history.
 */

import { state } from './state.js';
import { numToWords } from './audio.js';
import { getDoubleStatsForCoach } from './x01.js?v=2';
import { docFinish, sumFinish, quotePct, fmtQuote, fmtChances } from './checkoutStats.js';
import { t, SUPPORTED_LANGS } from './i18n.js?v=3';

// Client-Anzeige-Limits. Verbindlich durchgesetzt werden sie serverseitig in
// functions/dartCoach.js (DAILY_LIMITS = { coach: 10, video: 3 }); diese Werte
// spiegeln das nur fürs UI. Nicht höher als die Server-Limits setzen.
export const COACH_DAILY_LIMIT = 10;
export const COACH_STORAGE_KEY = "dart_coach_usage";
export const VIDEO_COACH_LIMIT = 3;
export const VIDEO_COACH_KEY = "dart_video_coach_usage";

export const COACH_FUNCTION_URL="https://dartcoach-dxa2kmdyca-ew.a.run.app";

// ── Health Connect (Android) ──────────────────────────────────────
const HEALTH_CONNECT_ENABLED = false;

export async function getHealthDataFromConnect(){
  if(!HEALTH_CONNECT_ENABLED || !window.healthConnect) return null;
  try{
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const yesterday = new Date(today.getTime() - 86400000);
    const sleep = await window.healthConnect.readRecords({type:"SleepSession", startTime:yesterday.toISOString(), endTime:now.toISOString()});
    const hrv = await window.healthConnect.readRecords({type:"RestingHeartRate", startTime:today.toISOString(), endTime:now.toISOString()});
    const activity = await window.healthConnect.readRecords({type:"ActiveCalories", startTime:today.toISOString(), endTime:now.toISOString()});
    return { sleep: sleep.totalHours||null, restingHR: hrv.beatsPerMinute||null, activeCalories: activity.total||null, source:"healthconnect" };
  }catch(e){ return null; }
}

export function initHealthChips(){
  document.querySelectorAll(".health-chips").forEach(group=>{
    group.querySelectorAll(".health-chip").forEach(chip=>{
      chip.addEventListener("click",()=>{
        group.querySelectorAll(".health-chip").forEach(c=>c.classList.remove("active"));
        chip.classList.add("active");
      });
    });
  });
}

export function showHealthModal(){
  return new Promise(resolve=>{
    document.querySelectorAll(".health-chip").forEach(c=>c.classList.remove("active"));
    const backdrop = document.getElementById("health-modal-backdrop");
    backdrop.classList.add("visible");
    const skip = document.getElementById("health-skip-btn");
    const save = document.getElementById("health-save-btn");
    function cleanup(data){ backdrop.classList.remove("visible"); skip.removeEventListener("click", onSkip); save.removeEventListener("click", onSave); resolve(data); }
    function onSkip(){ cleanup(null); }
    function onSave(){
      const sleepChip = document.querySelector("#hc-sleep .health-chip.active");
      const exertionChip = document.querySelector("#hc-exertion .health-chip.active");
      const feelingChip = document.querySelector("#hc-feeling .health-chip.active");
      cleanup({ sleep: sleepChip ? Number(sleepChip.dataset.val) : null, exertion: exertionChip ? exertionChip.dataset.val : null, feeling: feelingChip ? Number(feelingChip.dataset.val) : null, source:"manual" });
    }
    skip.addEventListener("click", onSkip);
    save.addEventListener("click", onSave);
  });
}

export async function collectHealthData(){
  const hc = await getHealthDataFromConnect();
  if(hc) return hc;
  return showHealthModal();
}

export function getCoachUsage(){
  try{ const raw = localStorage.getItem(COACH_STORAGE_KEY); if(!raw) return {date:"", count:0}; return JSON.parse(raw); }
  catch(e){ return {date:"",count:0}; }
}

export function recordCoachUsage(){
  const today = new Date().toISOString().slice(0,10);
  const usage = getCoachUsage();
  const count = usage.date===today ? usage.count+1 : 1;
  localStorage.setItem(COACH_STORAGE_KEY, JSON.stringify({date:today, count}));
  return count;
}

export function coachCallsLeft(){
  const today = new Date().toISOString().slice(0,10);
  const usage = getCoachUsage();
  if(usage.date!==today) return COACH_DAILY_LIMIT;
  return Math.max(0, COACH_DAILY_LIMIT - usage.count);
}

export function getVideoCoachUsage(){
  try{ const r=localStorage.getItem(VIDEO_COACH_KEY); return r?JSON.parse(r):{date:"",count:0}; }
  catch(e){ return {date:"",count:0}; }
}

export function videoCoachCallsLeft(){
  const today=new Date().toISOString().slice(0,10);
  const u=getVideoCoachUsage();
  return u.date!==today?VIDEO_COACH_LIMIT:Math.max(0,VIDEO_COACH_LIMIT-u.count);
}

export function recordVideoCoachUsage(){
  const today=new Date().toISOString().slice(0,10);
  const u=getVideoCoachUsage();
  const count=u.date===today?u.count+1:1;
  localStorage.setItem(VIDEO_COACH_KEY,JSON.stringify({date:today,count}));
  return count;
}

const DRIFT_BOARD=[20,1,18,4,13,6,10,15,2,17,3,19,7,16,8,11,14,9,12,5];
const DRIFT_VERT_TOL=15; // board units (viewBox 440) = about 8 mm

/**
 * Neighbours of a target number as the player sees them facing the board:
 * "left"/"right" is the physical (screen) side, i.e. the side of the neighbour
 * segment on the x axis — NOT the board's rotation direction. DRIFT_BOARD runs
 * clockwise from 20, so in the upper half the clockwise neighbour is right,
 * in the lower half it is left. 20: 5 left / 1 right; 19: 7 left / 3 right;
 * 3: 19 left / 17 right. 6 and 11 (3 and 9 o'clock): the neighbours sit above
 * and below the target, there is no left/right — both null (up/down covers it).
 */
export function driftNeighbors(num){
  const i=DRIFT_BOARD.indexOf(num);
  const cw=DRIFT_BOARD[(i+1)%20], ccw=DRIFT_BOARD[(i+19)%20];
  const ang=(-90+i*18)*Math.PI/180;
  const cwDx=-Math.sin(ang); // x component of the clockwise direction on screen (+ = right)
  if(cwDx>0.2) return { leftNum:ccw, rightNum:cw };
  if(cwDx<-0.2) return { leftNum:cw, rightNum:ccw };
  return { leftNum:null, rightNum:null };
}

/**
 * Left/right/up/down shares (% of all valid throws) relative to the target.
 * Left/right = throws landing in the neighbour segment. Up/down = physical
 * vertical (screen y, the player's view) relative to the middle of the
 * target's triple ring, not to the centre of the throws themselves.
 */
export function driftCore(validThrows, nonMiss, topSegNum, getSegNum){
  const {leftNum,rightNum}=driftNeighbors(topSegNum);
  const tot=Math.max(validThrows.length,1);
  const pct=n=>Math.round(n/tot*100);
  const ang=(-90+DRIFT_BOARD.indexOf(topSegNum)*18)*Math.PI/180;
  const refY=210+(100+115)/2*Math.sin(ang); // CY + mid triple radius (js/board.js)
  return {
    leftNum, rightNum,
    leftPct:leftNum==null?0:pct(nonMiss.filter(p=>getSegNum(p.l)===leftNum).length),
    rightPct:rightNum==null?0:pct(nonMiss.filter(p=>getSegNum(p.l)===rightNum).length),
    highPct:pct(validThrows.filter(p=>p.y<refY-DRIFT_VERT_TOL).length),
    lowPct:pct(validThrows.filter(p=>p.y>refY+DRIFT_VERT_TOL).length)
  };
}

/**
 * Whole-match figures of one player from state.cfg.legStatsHistory legs
 * (X01): Ø per visit pooled over all visits (= darts-weighted, 3 darts per
 * visit; same as the TOTAL chip), checkouts summed, First-9 over the first
 * three visits of every leg.
 */
export function matchTotalsForPlayer(legs, i){
  const turns=legs.flatMap(l=>l.turnScores?.[i]||[]);
  const r1=v=>Math.round(v*10)/10;
  const first=legs.flatMap(l=>(l.turnScores?.[i]||[]).length>=3?l.turnScores[i].slice(0,3):[]);
  return {
    legs:legs.length,
    avg3:turns.length?r1(turns.reduce((a,b)=>a+b,0)/turns.length):0,
    best3:turns.length?Math.max(...turns):0,
    finish:sumFinish(legs.map(l=>l.finish?.[i])),
    first9:first.length?r1(first.reduce((a,b)=>a+b,0)/first.length):null
  };
}

/**
 * Builds the coach analysis prompt.
 * @param {Object|null} stats
 * @param {Object|null} sessionStats
 * @param {Array} allGames
 * @param {string|null} playerId
 * @param {Object|null} healthData
 * @returns {string}
 */
export function buildCoachPrompt(stats, sessionStats, allGames, playerId, healthData){
  const lang = localStorage.getItem('dart_lang') || 'de';
  const de = lang === 'de';
  const langEntry = SUPPORTED_LANGS.find(l => l.code === lang);
  const langInstruction = langEntry?.coachInstruction || SUPPORTED_LANGS.find(l => l.code === 'en').coachInstruction;
  const lines=[
    langInstruction,
    "",
    de
      ? "Du bist ein professioneller, datenbasierter Dart-Elite-Trainer und Datenanalyst. Analysiere kritisch aber balanciert."
      : "You are a professional, data-driven elite darts coach and analyst. Be critical but balanced.",
    de
      ? "Kein blindes Loben, kein Niedermachen. Der Spieler entscheidet selbst über sein Training."
      : "No empty praise, no harsh criticism. The player decides their own training focus.",
    "",
    de ? "Analysiere strikt nach diesem Schema:" : "Analyze strictly following this schema:",
    "",
    de ? "### 1. Status Quo & Muster-Erkennung" : "### 1. Current Form & Pattern Analysis",
    de
      ? "- First-9 vs. Gesamt-Average: Analysiere das Verhältnis. Beachte dass lange Checkout-Phasen den Average drücken."
      : "- First-9 vs. overall average: Analyze the ratio. Note that long checkout phases drag the average down.",
    de
      ? "- Trend: Letzte 5 vs. vorherige 5 Spiele explizit vergleichen."
      : "- Trend: Explicitly compare last 5 vs. previous 5 games.",
    de
      ? "- Präzision & Streuung: Werte Segment-Treffer aus wenn vorhanden. Unterscheide systematischen Drift (links/rechts/oben/unten vom Zielsegment) von wilder Streuung."
      : "- Precision & scatter: Evaluate segment hits if available. Distinguish systematic drift (left/right/up/down from target segment) from random scatter.",
    de
      ? "- Match-Dynamik: High Scores, Checkout-Effizienz, Muster bei bestimmten Doppelfeldern."
      : "- Match dynamics: High scores, checkout efficiency, patterns on specific doubles.",
    "",
    de ? "### 2. Differenzierte Betrachtung" : "### 2. Strengths & Weaknesses",
    de ? "- Stärken (Pro): Welche Segmente laufen stabil?" : "- Strengths (Pro): Which segments are consistently solid?",
    de ? "- Herausforderungen (Contra): Primärer Engpass laut Daten?" : "- Challenges (Con): Primary bottleneck according to the data?",
    "",
    de ? "### 3. Evidenzbasierte Trainingsempfehlungen" : "### 3. Evidence-Based Training Recommendations",
    de
      ? "- Option A (Scoring & Konstanz): Übungen basierend auf Streuungsradius und Rhythmus."
      : "- Option A (Scoring & Consistency): Drills based on scatter radius and rhythm.",
    de
      ? "- Option B (Checkout & Druck): Spielformen wie Bob's 27, Around the Clock Doubles."
      : "- Option B (Checkout & Pressure): Practice formats like Bob's 27, Around the Clock Doubles.",
    "",
    de
      ? "Wenn Gesundheitsdaten vorhanden: Beziehe sie explizit in die Analyse ein."
      : "If health data is present: Include it explicitly.",
    de ? "Nur Analyse, kein Intro, kein Outro." : "Analysis only, no intro, no outro.",
    ""
  ];

  // One definition for every checkout figure below (js/checkoutStats.js).
  const finishOf=games=>sumFinish(games.map(g=>(g.players||[]).find(p=>p.id===playerId)).filter(p=>p&&p.avg3!==undefined).map(docFinish));
  if(stats||sessionStats?.players?.some(p=>p.finish)||(allGames&&playerId&&finishOf(allGames).legs)){
    lines.push(de ? "=== DEFINITIONEN CHECKOUT ===" : "=== CHECKOUT DEFINITIONS ===");
    lines.push(de
      ? "Checkout-Quote = erfolgreiche Checkouts ÷ Darts aufs Doppel (PDC-Standard; jeder Dart bei Rest 2–40 gerade oder 50/Bull), Format: x % (Treffer/Darts)."
      : "Checkout rate = successful checkouts ÷ darts at a double (PDC standard; every dart at a rest of 2–40 even or 50/bull), format: x % (hits/darts).");
    lines.push(de
      ? "Finish-Chancen = Aufnahmen, die bei einem Rest mit 3-Dart-Finish begannen, und wie viele davon ausgemacht wurden, Format: ausgemacht/Aufnahmen (x %)."
      : "Finish chances = visits that started at a rest with a 3-dart finish and how many of them were finished, format: finished/visits (x %).");
    lines.push(de
      ? "Das sind zwei verschiedene Werte (Darts bzw. Aufnahmen): nicht verwechseln, nicht vergleichen. \"—\" = keine Daten, nicht 0 %. Gezählt erst ab 23.12.2026."
      : "These are two different figures (darts vs. visits): do not mix them up or compare them. \"—\" = no data, not 0 %. Counted only since 23 Dec 2026.", "");
  }

  if(stats){
    lines.push(de ? "=== GESAMTSTATISTIKEN ===" : "=== OVERALL STATISTICS ===");
    lines.push(de ? `Spiele gesamt: ${stats.games||0}` : `Total games: ${stats.games||0}`);
    lines.push(de
      ? `Siege: ${stats.wins||0} (${stats.games?Math.round((stats.wins||0)/stats.games*100):0}%)`
      : `Wins: ${stats.wins||0} (${stats.games?Math.round((stats.wins||0)/stats.games*100):0}%)`);
    lines.push(de ? `Ø Aufnahme (gesamt): ${stats.avgPerTurn||0}` : `Avg per turn (overall): ${stats.avgPerTurn||0}`);
    lines.push(`First-9 Ø: ${stats.first9avg||"—"}`);
    const f=docFinish(stats);
    lines.push(`${de?"Checkout-Quote":"Checkout rate"}: ${fmtQuote(f)}`);
    lines.push(`${de?"Finish-Chancen":"Finish chances"}: ${fmtChances(f)}`);
    lines.push(`Highscore: ${stats.highscore||0}`);
    if(stats.cricketGames>0) lines.push(de
      ? `Cricket: ${stats.cricketGames} Spiele, Ø ${stats.cricketAvgMarks||0} Marks/Aufnahme`
      : `Cricket: ${stats.cricketGames} games, avg ${stats.cricketAvgMarks||0} marks/turn`);
  }

  if(allGames&&playerId){
    const pGames=allGames.filter(g=>(g.playerIds||[]).includes(playerId));
    if(pGames.length>=6){
      const getAvg=games=>{ const vals=games.flatMap(g=>(g.players||[]).filter(p=>p.id===playerId).map(p=>p.avg3||0)).filter(v=>v>0); return vals.length?Math.round(vals.reduce((a,b)=>a+b,0)/vals.length*10)/10:0; };
      const getCo=games=>quotePct(finishOf(games));
      const last5=pGames.slice(0,5), prev5=pGames.slice(5,10);
      const avgLast=getAvg(last5), avgPrev=getAvg(prev5), coLast=getCo(last5), coPrev=getCo(prev5);
      const fLast=finishOf(last5), fPrev=finishOf(prev5), coBoth=coLast!=null&&coPrev!=null;
      lines.push("", de ? "=== TREND (letzte 5 vs. vorherige 5 Spiele) ===" : "=== TREND (last 5 vs. previous 5 games) ===");
      lines.push(de
        ? `Ø Aufnahme: ${avgLast} (${avgLast>=avgPrev?"+":""}${Math.round((avgLast-avgPrev)*10)/10} vs. vorher)`
        : `Avg per turn: ${avgLast} (${avgLast>=avgPrev?"+":""}${Math.round((avgLast-avgPrev)*10)/10} vs. previous)`);
      lines.push(de
        ? `Checkout-Quote: ${fmtQuote(fLast)}, vorher ${fmtQuote(fPrev)}`
        : `Checkout rate: ${fmtQuote(fLast)}, previous ${fmtQuote(fPrev)}`);
      lines.push(de
        ? `Finish-Chancen: ${fmtChances(fLast)}, vorher ${fmtChances(fPrev)}`
        : `Finish chances: ${fmtChances(fLast)}, previous ${fmtChances(fPrev)}`);
      if(avgLast>avgPrev&&coBoth&&coLast>coPrev) lines.push(de ? "→ Klare Verbesserung in beiden Bereichen" : "→ Clear improvement in both areas");
      else if(avgLast<avgPrev||(coBoth&&coLast<coPrev)) lines.push(de ? "→ Leichter Rückgang — mögliche Ermüdung oder Technikfehler" : "→ Slight decline — possible fatigue or technique issue");
    }
  }

  if(allGames&&playerId){
    const pGames=allGames.filter(g=>(g.playerIds||[]).includes(playerId));
    const last5=pGames.slice(0,5);
    const scatter=last5
      .filter(g=>g.mode!=="Cricket") // aims at 15–20 in turn: no drift around one target
      .flatMap(g=>(g.players||[]).filter(p=>p.id===playerId).flatMap(p=>p.scatter||[]))
      .filter(p=>p.x!=null&&p.y!=null&&!isNaN(p.x)&&!isNaN(p.y));
    if(scatter.length>=5){
      const getSegNum=l=>{
        if(!l||l==='Miss'||l==='↩') return null;
        if(l==='Bull'||l==='Bull 25') return 0;
        const m=l.match(/\d+/); return m?parseInt(m[0]):null;
      };
      const validThrows=scatter.filter(p=>p.l&&p.l!=='↩');
      const nonMiss=validThrows.filter(p=>p.l!=='Miss');
      const missRate=Math.round((validThrows.length-nonMiss.length)/Math.max(validThrows.length,1)*100);
      const segCounts={};
      nonMiss.forEach(p=>{const n=getSegNum(p.l); if(n!==null&&n!==0) segCounts[n]=(segCounts[n]||0)+1;});
      const sorted=Object.entries(segCounts).sort((a,b)=>b[1]-a[1]);
      const topSegNum=sorted.length?parseInt(sorted[0][0]):20;
      const topPct=Math.round(sorted.length?sorted[0][1]/Math.max(validThrows.length,1)*100:0);
      const topSegLabel=`T${topSegNum}`;
      const {leftNum,rightNum,leftPct,rightPct,highPct,lowPct}=driftCore(validThrows,nonMiss,topSegNum,getSegNum);
      const cx=Math.round(scatter.reduce((s,p)=>s+p.x,0)/scatter.length);
      const cy=Math.round(scatter.reduce((s,p)=>s+p.y,0)/scatter.length);
      const radius=Math.round(scatter.reduce((s,p)=>s+Math.sqrt((p.x-cx)**2+(p.y-cy)**2),0)/scatter.length);

      lines.push("", de?"=== TREFFERBILD-ANALYSE (letzte 5 Spiele) ===":"=== THROW PATTERN ANALYSIS (last 5 games) ===");
      lines.push(de?`Würfe analysiert: ${validThrows.length}`:`Throws analyzed: ${validThrows.length}`);
      lines.push(de?`Häufigstes getroffenes Segment: ${topSegLabel} (${topPct}% aller Würfe)`:`Most hit segment: ${topSegLabel} (${topPct}% of all throws)`);
      lines.push(`Miss rate: ${missRate}%`);

      if(de){
        lines.push(`\nZielsegment-Erkennung:\nStandard ist Triple 20. Wenn ${topSegLabel} nicht T20 ist und ${topPct}% über 40%: schreibe "Es sieht aus als würfst du primär auf ${topSegLabel} — ich nehme das als Referenz für diese Analyse."`);
        lines.push(`\nDrift-Analyse relativ zum Zielsegment (links/rechts = aus Sicht des Spielers vor der Scheibe; Ursachen gelten für Rechtshänder):`);
        if(leftNum!=null) lines.push(`Links-Drift (${leftPct}% auf T${leftNum}):\n- über 30%: "Deutliche Links-Drift auf T${leftNum} (${leftPct}%). Mögliche Ursachen: Ellbogen zu weit innen, Körper dreht beim Abwurf nach links. Das ist ein klares Technik-Thema das gezieltes Training erfordert."\n- 10 bis 30%: "Leichte Links-Drift (${leftPct}%). Beobachte ob dein Ellbogen beim Abwurf nach innen zieht."\n- unter 10%: nicht erwähnen.`);
        if(leftNum!=null) lines.push(`Rechts-Drift (${rightPct}% auf T${rightNum}):\n- über 30%: "Deutliche Rechts-Drift auf T${rightNum} (${rightPct}%). Mögliche Ursachen: Abwurf zu früh, Handgelenk klappt seitlich weg."\n- 10 bis 30%: "Rechts-Drift (${rightPct}%). Möglicherweise löst du den Dart einen Moment zu früh."\n- unter 10%: nicht erwähnen.`);
        lines.push(`Oben-Drift (${highPct}% im Single-Ring oder darüber):\n- über 30%: "Deutliche Tendenz zu hoch (${highPct}%). Followthrough zu steil oder Abwurf-Winkel zu aggressiv."\n- 10 bis 30%: "Leicht zu hoch (${highPct}%) — prüfe ob dein Followthrough wirklich zum Triple zeigt."\n- unter 10%: nicht erwähnen.`);
        lines.push(`Unten-Drift (${lowPct}% unter Zielsegment):\n- über 30%: "Deutliche Tendenz zu tief (${lowPct}%). Dart wird zu früh losgelassen."\n- 10 bis 30%: "Leicht zu tief (${lowPct}%) — Loslasse-Zeitpunkt prüfen."\n- unter 10%: nicht erwähnen.`);
        lines.push(`Streuung:\n- unter 30px: "Sehr präzises Wurfbild — du triffst konsistent im Zielsegment."\n- 30 bis 60px: "Gute Konsistenz mit normalem Streuradius."\n- 60 bis 100px: "Mittlere Streuung — Rhythmus und Standfestigkeit prüfen."\n- über 100px: "Große Streuung — hier liegt das größte Verbesserungspotenzial."\nStreuungsradius: ${radius}px`);
      } else {
        lines.push(`\nTarget detection:\nDefault is Triple 20. If ${topSegLabel} is not T20 and ${topPct}% is above 40%: write "It looks like you're primarily aiming at ${topSegLabel} — using that as reference."`);
        lines.push(`\nDrift analysis relative to target segment (left/right = as seen by the player facing the board; causes assume a right-handed player):`);
        if(leftNum!=null) lines.push(`Left drift (${leftPct}% on T${leftNum}):\n- above 30%: "Significant left drift to T${leftNum} (${leftPct}%). Likely causes: elbow too far inward, body rotating left on release. This is a clear technique issue requiring focused training."\n- 10 to 30%: "Slight left drift (${leftPct}%). Watch if your elbow pulls inward on release."\n- below 10%: skip.`);
        if(leftNum!=null) lines.push(`Right drift (${rightPct}% on T${rightNum}):\n- above 30%: "Significant right drift to T${rightNum} (${rightPct}%). Likely causes: releasing too early, wrist flicking sideways."\n- 10 to 30%: "Slight right drift (${rightPct}%). You may be releasing the dart a moment too early."\n- below 10%: skip.`);
        lines.push(`High drift (${highPct}% in single ring or above):\n- above 30%: "Consistent tendency to throw high (${highPct}%). Follow-through too steep or release angle too aggressive."\n- 10 to 30%: "Slightly high (${highPct}%) — check if your follow-through actually points at the triple."\n- below 10%: skip.`);
        lines.push(`Low drift (${lowPct}% below target):\n- above 30%: "Consistent tendency to throw low (${lowPct}%). Dart released too early."\n- 10 to 30%: "Slightly low (${lowPct}%) — check your release timing."\n- below 10%: skip.`);
        lines.push(`Scatter radius:\n- below 30px: "Very precise throw pattern — highly consistent."\n- 30 to 60px: "Good consistency with normal scatter radius."\n- 60 to 100px: "Moderate scatter — check rhythm and stance stability."\n- above 100px: "Wide scatter — biggest improvement potential here."\nScatter radius: ${radius}px`);
      }
    }
  }

  if(sessionStats && state.x01?.allThrows){
    const pi=sessionStats.players?.[0]?.x01Idx??-1;
    if(pi>=0 && state.x01.allThrows[pi]?.length>=6){
      const throws=state.x01.allThrows[pi].filter(t=>!t.bouncer);
      const d1=throws.filter((_,j)=>j%3===0).map(t=>t.score);
      const d2=throws.filter((_,j)=>j%3===1).map(t=>t.score);
      const d3=throws.filter((_,j)=>j%3===2).map(t=>t.score);
      const avgD=arr=>arr.length?Math.round(arr.reduce((a,b)=>a+b,0)/arr.length*10)/10:0;
      lines.push("", de ? "=== WURFSEQUENZ (Ø pro Dart) ===" : "=== THROW SEQUENCE (avg per dart) ===");
      lines.push(de
        ? `Erster Dart Ø: ${avgD(d1)}, Zweiter: ${avgD(d2)}, Dritter: ${avgD(d3)}`
        : `1st dart avg: ${avgD(d1)}, 2nd: ${avgD(d2)}, 3rd: ${avgD(d3)}`);
      const worstIdx=[avgD(d1),avgD(d2),avgD(d3)].indexOf(Math.min(avgD(d1),avgD(d2),avgD(d3)));
      const worstLabel=de?["Erster","Zweiter","Dritter"][worstIdx]:["1st","2nd","3rd"][worstIdx];
      lines.push(de ? `→ Schwächster Dart: ${worstLabel}` : `→ Weakest dart: ${worstLabel}`);
    }
  }

  if(allGames && playerId){
    const pGames=allGames.filter(g=>(g.playerIds||[]).includes(playerId));
    const doubleAgg={};
    pGames.forEach(g=>{ const p=(g.players||[]).find(x=>x.id===playerId); if(docFinish(p)&&p.doubleStats) Object.entries(p.doubleStats).forEach(([field,v])=>{ if(!doubleAgg[field]) doubleAgg[field]={att:0,hit:0}; doubleAgg[field].att+=v.att||0; doubleAgg[field].hit+=v.hit||0; }); });
    const topDoubles=Object.entries(doubleAgg).filter(([_,v])=>v.att>=3).map(([f,v])=>({field:f,att:v.att,hit:v.hit,pct:Math.round(v.hit/v.att*100)})).sort((a,b)=>b.att-a.att).slice(0,3);
    if(topDoubles.length>0){
      lines.push("", de ? "=== HÄUFIGSTE DOPPELFELDER (alle Spiele seit 23.12.2026) ===" : "=== MOST USED DOUBLES (all games since 23 Dec 2026) ===");
      topDoubles.forEach(e=>lines.push(de
        ? `${e.field}: ${e.pct}% (${e.hit}/${e.att} Versuche)`
        : `${e.field}: ${e.pct}% (${e.hit}/${e.att} attempts)`));
      const worst=[...topDoubles].sort((a,b)=>a.pct-b.pct)[0];
      lines.push(de
        ? `→ Schwächstes Doppel (häufig gespielt): ${worst.field} (${worst.pct}%)`
        : `→ Weakest double (frequently played): ${worst.field} (${worst.pct}%)`);
    }
  }

  if(sessionStats){
    const pi=sessionStats.players?.[0]?.x01Idx??-1;
    const ds=pi>=0?getDoubleStatsForCoach(pi):null;
    if(ds&&ds.length>0){
      lines.push("", de ? "=== DOPPELFELD-STATISTIK (aktuelle Session) ===" : "=== DOUBLE STATS (current session) ===");
      ds.forEach(e=>{ lines.push(`${e.field}: ${e.hit}/${e.att} (${e.pct}%)`); });
      const worst=ds.filter(e=>e.att>=3).sort((a,b)=>a.pct-b.pct)[0];
      const best=ds.filter(e=>e.att>=3).sort((a,b)=>b.pct-a.pct)[0];
      if(worst) lines.push(de ? `→ Schwächstes Doppel: ${worst.field} (${worst.pct}%)` : `→ Weakest double: ${worst.field} (${worst.pct}%)`);
      if(best) lines.push(de ? `→ Stärkstes Doppel: ${best.field} (${best.pct}%)` : `→ Strongest double: ${best.field} (${best.pct}%)`);
    }
  }

  if(sessionStats){
    const ml=sessionStats.players?.[0]?.matchLegs;
    lines.push("", ml>1
      ? (de ? `=== GESAMTES MATCH (alle ${ml} Legs) ===` : `=== WHOLE MATCH (all ${ml} legs) ===`)
      : (de ? "=== LETZTE PARTIE ===" : "=== LAST GAME ==="));
    lines.push(de
      ? `Modus: ${sessionStats.mode}, Runden: ${sessionStats.rounds}`
      : `Mode: ${sessionStats.mode}, Rounds: ${sessionStats.rounds}`);
    sessionStats.players.forEach(p=>{
      const won=p.winner?de?" → GEWONNEN":" → WON":"";
      if(p.avg3===undefined){ // Cricket / party modes: no X01 figures
        lines.push(`${p.name}${p.avgMarks!=null?`: Ø ${p.avgMarks} Marks/${de?"Aufnahme":"turn"}`:""}${won}`); return;
      }
      lines.push(`${p.name}: Ø ${p.avg3||0}, Best ${p.best3||0}, ${de?"Checkout-Quote":"Checkout rate"} ${fmtQuote(p.finish)}, ${de?"Finish-Chancen":"Finish chances"} ${fmtChances(p.finish)}${p.first9?`, First-9: ${p.first9}`:""}${won}`); });
  }

  if(healthData){
    lines.push("", de ? "=== KÖRPERLICHE VERFASSUNG ===" : "=== PHYSICAL CONDITION ===");
    if(healthData.sleep!=null) lines.push(de ? `Schlaf: ${healthData.sleep}h` : `Sleep: ${healthData.sleep}h`);
    if(healthData.exertion) lines.push(de ? `Belastung: ${healthData.exertion}` : `Exertion: ${healthData.exertion}`);
    if(healthData.feeling!=null) lines.push(de ? `Befinden: ${healthData.feeling}/4` : `Feeling: ${healthData.feeling}/4`);
    lines.push(de ? `Datenquelle: ${healthData.source||"manual"}` : `Data source: ${healthData.source||"manual"}`);
  }

  if(allGames&&playerId){
    const pGames=allGames.filter(g=>(g.playerIds||[]).includes(playerId)&&g.healthData?.sleep!=null);
    if(pGames.length>=10){
      const getPlayerAvg=g=>(g.players||[]).find(p=>p.id===playerId)?.avg3||0;
      const lowSleep=pGames.filter(g=>g.healthData.sleep<6);
      const goodSleep=pGames.filter(g=>g.healthData.sleep>=7);
      const coOf=games=>quotePct(finishOf(games));
      if(lowSleep.length>=3&&goodSleep.length>=3){
        const avgLow=Math.round(lowSleep.map(getPlayerAvg).reduce((a,b)=>a+b,0)/lowSleep.length*10)/10;
        const avgGood=Math.round(goodSleep.map(getPlayerAvg).reduce((a,b)=>a+b,0)/goodSleep.length*10)/10;
        const coLow=coOf(lowSleep), coGood=coOf(goodSleep);
        lines.push("", de ? "=== KORRELATION SCHLAF / LEISTUNG ===" : "=== SLEEP / PERFORMANCE CORRELATION ===");
        lines.push(de
          ? `Bei <6h Schlaf (${lowSleep.length} Spiele): Ø Average ${avgLow}${coLow!=null?" | Checkout-Quote "+coLow+" %":""}`
          : `With <6h sleep (${lowSleep.length} games): avg ${avgLow}${coLow!=null?" | checkout rate "+coLow+" %":""}`);
        lines.push(de
          ? `Bei ≥7h Schlaf (${goodSleep.length} Spiele): Ø Average ${avgGood}${coGood!=null?" | Checkout-Quote "+coGood+" %":""}`
          : `With ≥7h sleep (${goodSleep.length} games): avg ${avgGood}${coGood!=null?" | checkout rate "+coGood+" %":""}`);
      }
    }
  }

  lines.push("", de ? "Antworte NUR mit dem Coach-Feedback, keine Einleitung, keine Überschriften." : "Reply ONLY with the coach feedback, no introduction, no section headings.");
  return lines.join("\n");
}

/**
 * Formats coach text with markdown-like HTML.
 * @param {string} text
 * @returns {string}
 */
export function formatCoachText(text){
  return text
    .replace(/### (.+)/g, '<h4 style="font-family:\'Bebas Neue\',sans-serif;font-size:15px;letter-spacing:1px;color:var(--dart-gold);margin:12px 0 4px">$1</h4>')
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/^- (.+)/gm, '<div style="padding:2px 0 2px 12px;border-left:2px solid var(--dart-gold);margin:3px 0">$1</div>')
    .replace(/\n\n/g, '<br>')
    .replace(/\n/g, '<br>');
}

/**
 * Calls Claude via the proxy cloud function.
 * @param {Array} messages
 * @returns {Promise<Object>}
 */
export async function callClaudeViaProxy(messages){
  let token="anonymous";
  try{ const user=window.fbAuth?.currentUser; if(user) token=await user.getIdToken(); }catch(e){}
  const headers={"Content-Type":"application/json","Authorization":"Bearer "+token,...(window.appCheckHeaders?await window.appCheckHeaders():{})};
  const response=await fetch(COACH_FUNCTION_URL,{
    method:"POST",
    headers,
    body:JSON.stringify({model:"claude-sonnet-4-5-20250929",max_tokens:1000,messages})
  });
  if(response.status===429){
    const data=await response.json().catch(()=>({}));
    const err=new Error("daily_limit_reached");
    err.status=429; err.data=data;
    throw err;
  }
  if(response.status===503){
    const data=await response.json().catch(()=>({}));
    const err=new Error("service_unavailable");
    err.status=503; err.data=data;
    throw err;
  }
  if(!response.ok){ const err=await response.text(); throw new Error(`API Fehler ${response.status}: ${err}`); }
  return response.json();
}

/**
 * Runs a full coach call: rate check → API call → render output.
 * @param {string} prompt
 * @param {HTMLElement} outputEl
 * @param {HTMLElement|null} limitEl
 * @param {HTMLButtonElement} btnEl
 * @returns {Promise<string|null>} the coach's answer text after a successful
 *   request with a non-empty answer, otherwise null (limit reached, 429/503,
 *   request error, empty answer) — callers save to the history only on a string.
 */
export async function callCoach(prompt, outputEl, limitEl, btnEl){
  const left = coachCallsLeft();
  if(left<=0){
    outputEl.innerHTML=`<div class="coach-box"><div class="coach-header"><i data-lucide="brain" style="width:14px;height:14px;stroke-width:2;vertical-align:middle"></i> COACH</div>${t('coach_limit_tag_msg').replace('{n}',COACH_DAILY_LIMIT)}</div>`; window.refreshIcons?.();
    btnEl.disabled=true;
    return null;
  }
  btnEl.disabled=true;
  btnEl.textContent=t('coach_analysiere');
  outputEl.innerHTML=`<div class="coach-box"><div class="coach-header"><i data-lucide="brain" style="width:14px;height:14px;stroke-width:2;vertical-align:middle"></i> COACH</div><span style="color:var(--dart-text-sec)">${t('coach_denkt')}</span></div>`; window.refreshIcons?.();
  try{
    const data = await callClaudeViaProxy([{role:"user",content:prompt}]);
    const text = data.content?.[0]?.text || t('keine_antwort');
    const count = recordCoachUsage();
    const newLeft = COACH_DAILY_LIMIT - count;
    outputEl.innerHTML=`<div class="coach-box"><div class="coach-header"><i data-lucide="brain" style="width:14px;height:14px;stroke-width:2;vertical-align:middle"></i> ${t('coach_header_text')}</div>${formatCoachText(text)}</div>`; window.refreshIcons?.();
    if(limitEl) limitEl.textContent=`${newLeft} / ${COACH_DAILY_LIMIT} ${t('coach_limit')} ${t('coach_verbleibend')}`;
    btnEl.innerHTML=`<i data-lucide="brain" style="width:16px;height:16px;stroke-width:2;vertical-align:middle"></i> ${t('coach_neue_analyse')}`; window.refreshIcons?.();
    btnEl.disabled = newLeft<=0;
    return (data.content?.[0]?.text||"").trim()?data.content[0].text:null;
  }catch(e){
    if(e.status===429){
      const d=e.data||{};
      outputEl.innerHTML=`<div class="coach-box" style="border-color:var(--dart-warning)"><div class="coach-header" style="color:var(--dart-warning)"><i data-lucide="brain" style="width:14px;height:14px;stroke-width:2;vertical-align:middle"></i> ${t('coach_limit_erreicht')}</div>${t('coach_bereits_genutzt').replace('{used}',d.used??'?').replace('{limit}',d.limit??10)}<br><small style="color:var(--dart-text-muted)">${t('reset_mitternacht')}</small></div>`; window.refreshIcons?.();
      btnEl.disabled=true;
      return null;
    }
    if(e.status===503){
      outputEl.innerHTML=`<div class="coach-box"><div class="coach-header"><i data-lucide="brain" style="width:14px;height:14px;stroke-width:2;vertical-align:middle"></i> COACH</div><span style="color:var(--dart-text-muted)">${t('coach_nicht_verfuegbar')}</span></div>`; window.refreshIcons?.();
      btnEl.disabled=false;
      btnEl.innerHTML=`<i data-lucide="brain" style="width:16px;height:16px;stroke-width:2;vertical-align:middle"></i> ${t('coach_analyse')}`; window.refreshIcons?.();
      return null;
    }
    outputEl.innerHTML=`<div class="coach-box" style="border-color:var(--dart-danger)">${t('fehler_prefix')}${e.message}</div>`;
    btnEl.disabled=false;
    btnEl.innerHTML=`<i data-lucide="brain" style="width:16px;height:16px;stroke-width:2;vertical-align:middle"></i> ${t('coach_analyse')}`; window.refreshIcons?.();
    return null;
  }
}

const FRAME_MAX_WIDTH=1024;
const FRAME_JPEG_QUALITY=0.8;

const VIDEO_WAIT_MS=10000;
function waitForVideo(videoEl, event, done){
  return new Promise((resolve,reject)=>{
    const events=[event,"error"];
    const finish=(err)=>{ clearTimeout(timer); events.forEach(ev=>videoEl.removeEventListener(ev,on)); err?reject(err):resolve(); };
    const on=(e)=>{ if(e.type==="error") finish(new Error("video not playable")); else if(done()) finish(); };
    const timer=setTimeout(()=>finish(new Error("video load timeout")),VIDEO_WAIT_MS);
    events.forEach(ev=>videoEl.addEventListener(ev,on));
    if(done()) finish();
  });
}

/** Resolves once size and a finite duration are known. */
async function prepareVideo(videoEl){
  await waitForVideo(videoEl,"loadedmetadata",()=>videoEl.readyState>=1);
  if(isFinite(videoEl.duration)) return;
  // MediaRecorder WebM (Android/Chrome) has no duration in its header — the
  // browser only learns it by seeking past the end.
  videoEl.currentTime=1e101;
  await waitForVideo(videoEl,"durationchange",()=>isFinite(videoEl.duration));
  videoEl.currentTime=0;
  await waitForVideo(videoEl,"seeked",()=>!videoEl.seeking);
}

/**
 * Extracts N frames from a video element as base64 JPEG strings.
 * @param {HTMLVideoElement} videoEl
 * @param {number} numFrames
 * @returns {Promise<Array<string>>}
 */
export async function extractVideoFrames(videoEl, numFrames=5){
  await prepareVideo(videoEl);
  const canvas=document.createElement("canvas");
  const ctx=canvas.getContext("2d");
  const duration=videoEl.duration;
  // Wide enough to judge the grip (fingers on the barrel); small videos are never upscaled.
  const scale=Math.min(1, FRAME_MAX_WIDTH/videoEl.videoWidth);
  canvas.width=Math.round(videoEl.videoWidth*scale);
  canvas.height=Math.round(videoEl.videoHeight*scale);
  const frames=[];
  for(let i=0;i<numFrames;i++){
    videoEl.currentTime=duration*(i/(numFrames-1||1))*0.95;
    await waitForVideo(videoEl,"seeked",()=>!videoEl.seeking);
    ctx.drawImage(videoEl,0,0,canvas.width,canvas.height);
    frames.push(canvas.toDataURL("image/jpeg",FRAME_JPEG_QUALITY).split(",")[1]);
  }
  return frames;
}

/**
 * Computes segment-based scatter drift data from a player's last 5 games.
 * @param {Array} allGames
 * @param {string} playerId
 * @returns {{topSegment,leftPct,rightPct,highPct,lowPct,leftNeighbor,rightNeighbor}|null}
 */
export function computeScatterDrift(allGames, playerId){
  if(!allGames||!playerId) return null;
  const getSegNum=l=>{
    if(!l||l==='Miss'||l==='↩') return null;
    if(l==='Bull'||l==='Bull 25') return 0;
    const m=l.match(/\d+/); return m?parseInt(m[0]):null;
  };
  const pGames=allGames.filter(g=>(g.playerIds||[]).includes(playerId));
  const scatter=pGames.slice(0,5)
    .filter(g=>g.mode!=="Cricket") // see above: drift needs one target
    .flatMap(g=>(g.players||[]).filter(p=>p.id===playerId).flatMap(p=>p.scatter||[]))
    .filter(p=>p.x!=null&&p.y!=null&&!isNaN(p.x)&&!isNaN(p.y));
  if(scatter.length<5) return null;
  const validThrows=scatter.filter(p=>p.l&&p.l!=='↩');
  const nonMiss=validThrows.filter(p=>p.l!=='Miss');
  const segCounts={};
  nonMiss.forEach(p=>{const n=getSegNum(p.l); if(n!==null&&n!==0) segCounts[n]=(segCounts[n]||0)+1;});
  const sorted=Object.entries(segCounts).sort((a,b)=>b[1]-a[1]);
  const topSegNum=sorted.length?parseInt(sorted[0][0]):20;
  const {leftNum,rightNum,leftPct,rightPct,highPct,lowPct}=driftCore(validThrows,nonMiss,topSegNum,getSegNum);
  return {
    topSegment:`T${topSegNum}`,
    leftNeighbor:leftNum==null?null:`T${leftNum}`,
    rightNeighbor:rightNum==null?null:`T${rightNum}`,
    leftPct, rightPct, highPct, lowPct
  };
}

/**
 * Builds the video coach prompt.
 * @param {number} numFrames
 * @param {Object|string|null} sessionStats
 * @param {{topSegment,leftPct,rightPct,highPct,lowPct,leftNeighbor,rightNeighbor}|null} driftData
 * @returns {string}
 */
export function buildVideoCoachPrompt(numFrames, sessionStats, driftData=null){
  const lang = localStorage.getItem('dart_lang') || 'de';
  const de = lang === 'de';
  const langEntry = SUPPORTED_LANGS.find(l => l.code === lang);
  const langInstruction = langEntry?.coachInstruction || SUPPORTED_LANGS.find(l => l.code === 'en').coachInstruction;

  let driftBlock = '';
  if(driftData){
    const parts=[];
    if(driftData.leftPct>10) parts.push(de
      ?`Links-Drift bekannt (${driftData.leftPct}%) — prüfe besonders Ellbogen-Position und Körperrotation.`
      :`Known left drift (${driftData.leftPct}%) — pay close attention to elbow position and body rotation.`);
    if(driftData.rightPct>10) parts.push(de
      ?`Rechts-Drift bekannt (${driftData.rightPct}%) — prüfe Abwurf-Timing und Handgelenk.`
      :`Known right drift (${driftData.rightPct}%) — check release timing and wrist.`);
    if(driftData.highPct>10) parts.push(de
      ?`Tendenz zu hoch bekannt (${driftData.highPct}%) — prüfe Followthrough-Richtung.`
      :`Known tendency to throw high (${driftData.highPct}%) — check follow-through direction.`);
    if(driftData.lowPct>10) parts.push(de
      ?`Tendenz zu tief bekannt (${driftData.lowPct}%) — prüfe Loslasse-Zeitpunkt.`
      :`Known tendency to throw low (${driftData.lowPct}%) — check release timing.`);
    if(parts.length>0){
      driftBlock='\n\n'+(de?'=== VORBEKANNTE MUSTER AUS STATISTIKEN ===':'=== KNOWN PATTERNS FROM STATISTICS ===')+'\n'+parts.join('\n')+'\n'+(de?'Gehe bei diesen Punkten besonders in die Tiefe.':'Go into extra depth on these points.');
    }
  }

  const sessionCtx=sessionStats
    ?(de
      ?`\n\nKontext: Der Spieler hat gerade eine Partie ${typeof sessionStats==='string'?sessionStats:(sessionStats.mode||'')} gespielt${typeof sessionStats==='object'&&sessionStats.players?` mit einem Ø von ${sessionStats.players[0]?.avg3||'unbekannt'} Punkten`:''}.`
      :`\n\nContext: The player just played ${typeof sessionStats==='string'?sessionStats:(sessionStats.mode||'')}${typeof sessionStats==='object'&&sessionStats.players?` with an average of ${sessionStats.players[0]?.avg3||'unknown'} points`:''}.`)
    :'';

  const gripPoint=de
    ?'Griff (eigener Punkt): Anzahl und Platzierung der Finger am Barrel, Griffposition relativ zum Schwerpunkt des Darts (vorne/Mitte/hinten), sichtbare Griffspannung (verkrampfte oder abgespreizte Finger, weiße Knöchel), Dartwinkel bzw. Spitzenrichtung beim Zielen und ob der Griff vom Zielen bis zum Abwurf gleich bleibt'
    :'Grip (separate point): number and placement of fingers on the barrel, grip position relative to the dart\'s centre of gravity (front/middle/back), visible grip tension (cramped or spread fingers, white knuckles), dart angle and tip direction while aiming, and whether the grip stays the same from aiming to release';

  const gripRule=de
    ?'REGEL FÜR DEN GRIFF (zwingend): Beurteile den Griff nur, wenn in mindestens einem Frame Finger UND Barrel klar erkennbar sind. Andernfalls schreibe zum Griff genau einen Satz: dass der Griff auf diesen Bildern nicht erkennbar ist. Dann keine Annahmen, keine Rückschlüsse aus Arm oder Flugbahn und keine allgemeinen Griff-Tipps, die wie Beobachtungen klingen. Auch bei erkennbarem Griff nur Merkmale nennen, die wirklich zu sehen sind, die übrigen weglassen; ob der Griff gleich bleibt, nur beurteilen, wenn er in mehreren Frames erkennbar ist. Die Verbesserungsempfehlung darf sich nur auf tatsächlich Beobachtetes stützen.'
    :'GRIP RULE (mandatory): Judge the grip only if fingers AND barrel are clearly recognisable in at least one frame. Otherwise write exactly one sentence about the grip: that it is not recognisable in these images. In that case make no assumptions, draw no conclusions from the arm or the flight path, and give no generic grip tips presented as observations. Even when the grip is recognisable, mention only features that are really visible and leave out the others; judge whether the grip stays the same only if it is recognisable in several frames. The improvement recommendation must be based only on what was actually observed.';

  const videoHint=(de
    ?'\n\nWenn Ellbogen-Position, Stand oder Followthrough im Video nicht eindeutig erkennbar sind: Füge am Ende hinzu: "Für eine genauere Analyse des [Ellbogens/Stands/Followthroughs] wäre ein Video von [vorne/der Seite/auf Hüfthöhe] hilfreich — lade gerne ein weiteres Video hoch." Nicht beim Timing.'
    :'\n\nIf elbow position, stance, or follow-through are not clearly visible: Add at the end: "For a closer look at your [elbow/stance/follow-through], a video from [the front/the side/hip height] would help — feel free to upload another clip." Not for timing.')
    +(de
    ?'\n\nWenn der Griff nicht erkennbar ist: Füge am Ende hinzu: "Um deinen Griff zu beurteilen, lade gerne einen kurzen Clip von der Seite auf Hand-/Schulterhöhe hoch, mit der Wurfhand nah und vollständig im Bild."'
    :'\n\nIf the grip is not recognisable: Add at the end: "To judge your grip, please upload a short clip from the side at hand/shoulder height, with your throwing hand close to the camera and fully in frame."');

  return `${langInstruction}${driftBlock}

Du bist ein erfahrener Dart-Coach und analysierst die Wurftechnik eines Spielers.

Du siehst ${numFrames} Frames aus einem kurzen Video (chronologische Reihenfolge): Ausholbewegung → Abwurf → Followthrough.

Analysiere in insgesamt 6-8 Sätzen:
1. Stand und Körperhaltung (Gleichgewicht, Gewichtsverteilung)
2. Wurfarm (Ellbogen-Position, Winkel, Stabilität)
3. ${gripPoint}
4. Abwurf-Moment (Timing, Handgelenk)
5. Followthrough (zeigt der Arm zum Ziel?)
6. Wichtigste Verbesserungsempfehlung${sessionCtx}

${gripRule}

Sei konkret und konstruktiv. Wenn etwas auf dem Video nicht klar erkennbar ist, sag das kurz.${videoHint}`;
}

let historyRequest=0; // only the newest selection may render
/**
 * Loads and renders coach analysis history for winner overlay.
 * @param {string|null} pid player ID
 */
export async function loadCoachHistory(pid){
  const request=++historyRequest;
  const wrap=document.getElementById("coach-history-wrap");
  const list=document.getElementById("coach-history-list");
  if(wrap) wrap.style.display="none"; // never show the previous player's entries
  // Without an id the query would return every player's analyses.
  if(!window.dartDB||!pid) return;
  const analyses=await window.dartDB.loadCoachAnalyses(pid);
  if(request!==historyRequest) return;
  if(!wrap||!list||!analyses.length){ if(wrap) wrap.style.display="none"; return; }
  wrap.style.display="";
  list.innerHTML=analyses.map(a=>{
    const d=new Date(a.ts);
    const ds=`${d.getDate()}.${d.getMonth()+1}. ${d.getHours()}:${String(d.getMinutes()).padStart(2,"0")}`;
    return `<div style="background:var(--dart-bg-card);border:1px solid var(--dart-border);border-radius:8px;padding:10px;margin-bottom:6px;font-size:13px">
      <div style="font-size:10px;color:var(--dart-text-sec);margin-bottom:4px">${ds} · ${a.mode||""} · Ø ${a.avgPerTurn||0}</div>
      <div style="color:var(--dart-text-sec);line-height:1.6">${formatCoachText((a.type==="video"?"🎥 ":"")+(a.text||"").replace("🧠 COACH-ANALYSE","").replace("🎥 WURF-ANALYSE","").trim())}</div>
    </div>`;
  }).join("");
}

/**
 * Loads and renders coach history in the stats tab.
 * @param {string|null} pid
 */
export async function loadCoachHistoryStats(pid){
  const container=document.getElementById("coach-history-stats");
  if(!container||!window.dartDB) return;
  const analyses=await window.dartDB.loadCoachAnalyses(pid);
  if(!analyses.length){ container.innerHTML=""; return; }
  container.innerHTML=`
    <div style="font-family:'Bebas Neue',sans-serif;font-size:14px;letter-spacing:2px;color:var(--dart-text-muted);margin-bottom:8px;cursor:pointer"
      onclick="this.nextElementSibling.style.display=this.nextElementSibling.style.display==='none'?'':'none';this.textContent=this.textContent.includes('▼')?this.textContent.replace('▼','▲'):this.textContent.replace('▲','▼')">
      <i data-lucide="list" style="width:13px;height:13px;stroke-width:2;vertical-align:middle"></i> ${t('gespeicherte_analysen')} (${analyses.length}) ▼
    </div>
    <div style="display:none">
      ${analyses.map(a=>{
        const d=new Date(a.ts);
        const ds=`${d.getDate()}.${d.getMonth()+1}.${String(d.getFullYear()).slice(2)} ${d.getHours()}:${String(d.getMinutes()).padStart(2,"0")}`;
        return `<div style="background:var(--dart-bg-card);border:1px solid var(--dart-border);border-radius:8px;padding:12px;margin-bottom:8px">
          <div style="font-size:10px;color:var(--dart-text-sec);margin-bottom:6px;display:flex;justify-content:space-between">
            <span>${ds}</span><span>${a.mode||""} ${a.avgPerTurn?`· Ø ${a.avgPerTurn}`:""}</span>
          </div>
          <div style="font-size:13px;color:var(--dart-text-sec);line-height:1.7">${formatCoachText((a.type==="video"?"🎥 ":"")+(a.text||"").replace("🧠 COACH-ANALYSE","").replace("COACH-ANALYSE","").replace("🎥 WURF-ANALYSE","").trim())}</div>
        </div>`;
      }).join("")}
    </div>`;
}

let analyseHistoryRequest=0;
/**
 * Loads coach history for the analyse tab.
 * @param {string|null} pid
 */
export async function loadCoachHistoryAnalyseTab(pid){
  const container = document.getElementById("coach-history-analyse-tab");
  if(!container || !window.dartDB || !pid) { if(container) container.innerHTML=""; return; }
  const request = ++analyseHistoryRequest;
  container.innerHTML="";
  const analyses = await window.dartDB.loadCoachAnalyses(pid);
  if(request!==analyseHistoryRequest) return;
  if(!analyses.length){ container.innerHTML=""; return; }
  container.innerHTML=`
    <div style="font-family:'Bebas Neue',sans-serif;font-size:14px;letter-spacing:2px;color:var(--dart-text-muted);margin-bottom:8px;cursor:pointer"
      onclick="this.nextElementSibling.style.display=this.nextElementSibling.style.display==='none'?'':'none';this.textContent=this.textContent.includes('▼')?this.textContent.replace('▼','▲'):this.textContent.replace('▲','▼')">
      <i data-lucide="list" style="width:13px;height:13px;stroke-width:2;vertical-align:middle"></i> ${t('gespeicherte_analysen')} (${analyses.length}) ▼
    </div>
    <div style="display:none">
      ${analyses.map(a=>{
        const d=new Date(a.ts);
        const ds=`${d.getDate()}.${d.getMonth()+1}.${String(d.getFullYear()).slice(2)} ${d.getHours()}:${String(d.getMinutes()).padStart(2,"0")}`;
        return `<div style="background:var(--dart-bg-card);border:1px solid var(--dart-border);border-radius:8px;padding:12px;margin-bottom:8px">
          <div style="font-size:10px;color:var(--dart-text-sec);margin-bottom:6px;display:flex;justify-content:space-between">
            <span>${ds}</span><span>${a.mode||""} ${a.avgPerTurn?`· Ø ${a.avgPerTurn}`:""}</span>
          </div>
          <div style="font-size:13px;color:var(--dart-text-sec);line-height:1.7">${formatCoachText((a.type==="video"?"🎥 ":"")+(a.text||"").replace("🧠 COACH-ANALYSE","").replace("COACH-ANALYSE","").replace("🎥 WURF-ANALYSE","").trim())}</div>
        </div>`;
      }).join("")}
    </div>`;
}

/** Updates the coach limit display in the winner overlay. */
export function updateCoachLimitDisplay(){
  const left=coachCallsLeft();
  const limitEl=document.getElementById("coach-limit-winner");
  const btn=document.getElementById("btn-coach-winner");
  if(limitEl) limitEl.textContent=`${left} / ${COACH_DAILY_LIMIT} ${t('coach_limit')} ${t('coach_verfuegbar')}`;
  if(btn) btn.disabled=left<=0;
  const outputEl=document.getElementById("coach-output-winner");
  if(outputEl) outputEl.innerHTML="";
}
