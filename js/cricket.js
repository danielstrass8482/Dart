/**
 * cricket.js — Cricket game logic.
 */

import { state } from './state.js';
import { CRICKET_TARGETS, buildBoard, hitFromXY, svgCoords, clearHits, redrawAllHits, disableBoard, flashSegment } from './board.js?v=2';
import { t } from './i18n.js?v=3';
import { escapeHtml } from './util.js';

// The cricket board SVG is initialized in app.js
export let boardSVGcr;

// Automatic "next player" after the third dart — same pause as X01, so its marker,
// slot and dots can be seen before the board switches to the next player.
let advanceTimer=null;
const scheduleAdvance=()=>{ cancelCricketAdvance(); advanceTimer=setTimeout(advanceCricket,800); };

/** Drops a pending automatic turn change (button pressed first, undo, new game). */
export function cancelCricketAdvance(){ clearTimeout(advanceTimer); advanceTimer=null; }

/**
 * Sets the cricket board SVG reference.
 * @param {SVGElement} svgEl
 */
export function setCricketBoard(svgEl){ boardSVGcr = svgEl; }

/**
 * Starts a new Cricket leg (one leg = one game = one dart_games doc).
 * @param {number} starter index of the player who throws first in this leg
 */
export function startCricket(starter=0){
  cancelCricketAdvance();
  if(!state.cfg.legWins) state.cfg.legWins=state.cfg.players.map(()=>0);
  if(!state.cfg.legStatsHistory) state.cfg.legStatsHistory=[];
  state.cfg.currentLegStarter=starter;
  state.cr={
    marks: state.cfg.players.map(()=>Object.fromEntries(CRICKET_TARGETS.map(t=>[t,0]))),
    points: state.cfg.players.map(()=>0),
    current: starter,
    starter,
    round: 1,
    throws: [],
    historicThrows: state.cfg.players.map(()=>[]),
    winner: null,
    history: [],
    startTime: Date.now(),
    totalMarks: state.cfg.players.map(()=>0),
    totalThrows: state.cfg.players.map(()=>0),
    firstClosed: state.cfg.players.map(()=>null),
    closedOrder: state.cfg.players.map(()=>[]),
    turnScores: state.cfg.players.map(()=>[]),
  };
  clearHits(boardSVGcr);
  renderCricket();
  window.showScreen("cricket");
  disableBoard(boardSVGcr,false);
}

/**
 * Marks of one number as 3 dots (electronic dartboard style): every hit turns
 * one dot green, 3 green dots = closed.
 * @param {number} m hit count
 * @param {number} [from] dots from this index on were just hit (short pulse)
 * @returns {string} inline SVG
 */
export function markDisplay(m, from=3){
  const n=Math.max(0,Math.min(3,m));
  const dots=[0,1,2].map(i=>`<circle class="cr-dot${i<n?" on":""}${i<n&&i>=from?" fresh":""}" cx="${12+i*24.5}" cy="12" r="10"/>`).join("");
  return `<svg class="cr-dots" viewBox="0 0 73 24" aria-hidden="true">${dots}</svg>`;
}

/**
 * Renders the cricket score table.
 * @param {{pi:number, num:number, from:number, pts:number}|null} [fresh] the dart just thrown
 *   (player, number, marks before it, points scored): its new dots / points pulse once
 */
export function renderCricketTable(fresh=null){
  const table=document.getElementById("cr-table");
  const players=state.cfg.players;
  const cur=state.cr.current;
  let html=`<thead><tr><th class="target-col">ZIEL</th>`;
  // Multi-leg match: won legs as dots before the name (same as X01).
  const legDots=i=>state.cfg.totalLegs>1?`<span class="cr-legs" data-leg-wins="${state.cfg.legWins?.[i]||0}">${"▪".repeat(state.cfg.legWins?.[i]||0)}${"▫".repeat(Math.max(0,(state.cfg.legsToWin||1)-(state.cfg.legWins?.[i]||0)))}</span> `:"";
  players.forEach((p,i)=>{ html+=`<th class="${i===cur?"active-player":""}">${legDots(i)}<span class="cr-name">${escapeHtml(p)}</span></th>`; });
  html+=`</tr></thead><tbody>`;
  CRICKET_TARGETS.forEach(target=>{
    // closed by everybody: nobody can score on it any more
    const dead=players.every((_,pi)=>state.cr.marks[pi][target]>=3);
    html+=`<tr data-target="${target}" class="${dead?"cr-dead":""}"><td class="target-cell"><span class="cr-num">${target===25?"BULL":target}</span></td>`;
    players.forEach((_,pi)=>{
      const m=Math.min(3,state.cr.marks[pi][target]);
      const closed=m>=3;
      html+=`<td class="${pi===cur?"cr-active":""}"><span class="cricket-mark${closed?" closed":""}" data-marks="${m}">${markDisplay(m,fresh&&fresh.pi===pi&&fresh.num===target?fresh.from:3)}</span></td>`;
    });
    html+=`</tr>`;
  });
  html+=`<tr class="cr-points-row"><td class="cr-points-label">PTS</td>`;
  state.cr.points.forEach((p,i)=>{ html+=`<td class="cricket-points${i===cur?" active cr-active":""}${fresh?.pts&&fresh.pi===i?" fresh":""}">${p}</td>`; });
  html+=`</tr></tbody>`;
  table.innerHTML=html;
}

/** Renders the legend below the current darts (landscape panel). */
function renderCricketLegend(){
  const item=(cls,icon,key)=>`<span class="cr-legend-item ${cls}">${icon}<span>${t(key)}</span></span>`;
  document.getElementById("cr-legend").innerHTML=
    item("",markDisplay(1),"cr_mark_1")+
    item("",markDisplay(2),"cr_mark_2")+
    item("closed",markDisplay(3),"cr_mark_closed")+
    item("dead",`<span class="cr-num">20</span>`,"cr_mark_dead");
}

/** Dart slot: label plus what it did — "+n" points, or "no mark" for a miss, 1–14 and dead numbers. */
function renderCricketSlot(slot, dart){
  const none=dart&&!dart.mk&&!dart.pts;
  slot.textContent=dart?dart.label:"—";
  slot.className="throw-slot"+(dart?none?" no-mark":" hit":"");
  if(!dart||!(none||dart.pts)) return;
  const note=document.createElement("small");
  note.textContent=none?t('cr_no_mark'):`+${dart.pts}`;
  slot.append(note);
}

/** Renders full cricket UI. @param {Object|null} [fresh] see renderCricketTable */
export function renderCricket(fresh=null){
  renderCricketTable(fresh);
  renderCricketLegend();
  const legInfo=state.cfg.totalLegs>1?` · Leg ${state.cfg.currentLeg||1}/${state.cfg.totalLegs}`:"";
  document.getElementById("cr-title").textContent=`Cricket${legInfo} · ${t('runde')} ${state.cr.round}`;
  for(let i=0;i<3;i++) renderCricketSlot(document.getElementById(`cr-slot-${i}`), state.cr.throws[i]);
  document.getElementById("cr-undo").disabled=!state.cr.history.length;
  const btn=document.getElementById("cr-next");
  // visibility, not display: the panel must not jump when the button appears
  btn.style.visibility=(state.cr.throws.length>0&&state.cr.winner==null)?"":"hidden";
  btn.textContent=state.cr.throws.length<3?t('zaehlen_weiter'):t('naechster_spieler');
  disableBoard(boardSVGcr,state.cr.winner!=null);
}

/**
 * Parses a throw label into cricket hit info.
 * @param {string} label
 * @returns {{num:number, count:number}|null}
 */
export function getCricketHit(label){
  if(label==="Bull") return {num:25,count:2};
  if(label==="Bull 25") return {num:25,count:1};
  const tm=label.match(/^T(\d+)$/); if(tm) return {num:+tm[1],count:3};
  const dm=label.match(/^D(\d+)$/); if(dm) return {num:+dm[1],count:2};
  const sm=label.match(/^(\d+)$/); if(sm) return {num:+sm[1],count:1};
  return null;
}

/** Undo snapshot, taken before every dart (like x01Snapshot in js/x01.js). */
function cricketSnapshot(){
  const c=state.cr;
  return {
    marks:c.marks.map(m=>({...m})), points:[...c.points], current:c.current, round:c.round,
    throws:[...c.throws], historicLens:c.historicThrows.map(a=>a.length),
    totalMarks:[...c.totalMarks], totalThrows:[...c.totalThrows],
    firstClosed:[...c.firstClosed], closedOrder:c.closedOrder.map(a=>[...a]),
    turnScores:c.turnScores.map(a=>[...a]),
  };
}

/**
 * Takes back the last dart. After the automatic change of player this is the
 * third dart of the previous visit; after the button (visit with fewer darts)
 * the first undo only takes back the change.
 */
export function undoCricket(){
  const cr=state.cr;
  if(!cr.history.length) return;
  cancelCricketAdvance();
  // Undoing the winning dart: the leg is no longer won (the saved doc stays, as before).
  if(cr.winner!=null){
    const h=state.cfg.legStatsHistory, w=cr.winner;
    if(h?.length&&h[h.length-1].kind==="cricket"&&h[h.length-1].legNumber===(state.cfg.currentLeg||1)) h.pop();
    if(state.cfg.legWins?.[w]>0) state.cfg.legWins[w]--;
  }
  const {historicLens,...last}=cr.history.pop();
  Object.assign(cr,last,{winner:null});
  cr.historicThrows=cr.historicThrows.map((a,i)=>a.slice(0,historicLens[i]));
  document.getElementById("winner-overlay").classList.remove("visible");
  redrawAllHits(boardSVGcr, cr.historicThrows[cr.current], cr.throws);
  renderCricket();
}

/**
 * All darts of the running leg of player i with their tap position (as X01 scatter).
 * @param {number} i
 */
export function cricketLegThrows(i){
  const c=state.cr;
  return [...c.historicThrows[i], ...(c.current===i?c.throws:[])].filter(d=>d.svgX!=null&&d.svgY!=null);
}

/**
 * Handles a tap on the cricket dartboard.
 * @param {PointerEvent} e
 */
export function handleCricketClick(e){
  e.preventDefault();
  if(e.pointerType==="mouse"&&e.button!==0) return;
  const {x,y}=svgCoords(boardSVGcr,e);
  const hit=hitFromXY(x,y);
  if(hit) processCricketHit(hit,x,y);
}

/**
 * Counts one dart. Same order as X01 (processX01Hit): snapshot, store the dart,
 * draw all markers of the visit, then score and render.
 * @param {{score:number, label:string, miss?:boolean}} hit
 * @param {number} svgX
 * @param {number} svgY
 */
function processCricketHit(hit, svgX, svgY){
  const cr=state.cr, pi=cr.current;
  if(cr.winner!=null||cr.throws.length>=3) return;
  cr.history.push(cricketSnapshot());

  const cs=getCricketHit(hit.label);
  const counts=!hit.miss&&cs&&CRICKET_TARGETS.includes(cs.num);
  const dart={...hit,svgX,svgY,leg:state.cfg.currentLeg||1};
  if(!counts) dart.miss=true;
  cr.throws.push(dart);
  redrawAllHits(boardSVGcr, cr.historicThrows[pi], cr.throws);
  flashSegment(boardSVGcr, hit);

  let fresh=null;
  if(counts){
    const {num,count}=cs;
    const curMark=cr.marks[pi][num], newMark=curMark+count;
    cr.marks[pi][num]=newMark;
    // Closing marks of this dart — advanceCricket sums them per visit (cricketAvgMarks / MPR).
    dart.mk=Math.min(count, Math.max(0, 3-curMark));
    cr.totalMarks[pi]+=dart.mk;
    cr.totalThrows[pi]++;

    if(curMark<3&&newMark>=3){
      if(cr.firstClosed[pi]===null) cr.firstClosed[pi]=num;
      cr.closedOrder[pi].push(num);
    }

    // Only this dart's marks beyond 3 score (3 × T20 from 0 = 0+60+60), not all marks so far.
    const extra=newMark-Math.max(curMark,3);
    const closedByOthers=state.cfg.players.every((_,i)=>i===pi||cr.marks[i][num]>=3);
    dart.pts=extra>0&&!closedByOthers?extra*num:0;
    cr.points[pi]+=dart.pts;
    fresh={pi,num,from:curMark,pts:dart.pts};

    if(CRICKET_TARGETS.every(n=>cr.marks[pi][n]>=3)&&cr.points[pi]>=Math.max(...cr.points)){
      cr.winner=pi;
      handleCricketLegWin(pi);
    }
  }

  renderCricket(fresh);
  if(cr.winner==null&&cr.throws.length===3) scheduleAdvance();
}

/** Advances to the next cricket player. */
export function advanceCricket(){
  cancelCricketAdvance();
  const pi=state.cr.current;
  // Visit ended early with the button: undo brings its darts back first.
  if(state.cr.throws.length<3) state.cr.history.push(cricketSnapshot());
  // Until 2026-12-21 this was recomputed from the marks after the whole visit,
  // which undercounted a number hit twice in one visit (T20 T20 from 0 → 0
  // instead of 3). Now the marks counted per dart (mk) are summed.
  const turnMarks=state.cr.throws.reduce((s,t)=>s+(t.mk||0),0);
  state.cr.turnScores[pi].push(turnMarks);
  state.cr.totalThrows[pi]+=state.cr.throws.filter(t=>!t.miss).length;
  state.cr.historicThrows[pi].push(...state.cr.throws.filter(t=>t.svgX!=null));
  state.cr.throws=[];
  const next=(pi+1)%state.cfg.players.length;
  state.cr.current=next;
  // A round is complete when it is the leg starter's turn again (starter 0 = as before).
  if(next===(state.cr.starter||0)) state.cr.round++;
  redrawAllHits(boardSVGcr, state.cr.historicThrows[next], []);
  renderCricket();
}

/**
 * Leg end: records the leg (state.cfg.legStatsHistory), saves it as its own
 * dart_games doc, then shows the leg overlay or — after legsToWin won legs —
 * the match overlay. A 1-leg game (legsToWin 1) goes straight to the match
 * overlay, exactly as before legs existed. Like X01, the starter of the next
 * leg alternates strictly (js/app.js goToNextLeg); undo never crosses a leg
 * boundary (startCricket clears the history).
 * @param {number} winnerIdx
 */
export function handleCricketLegWin(winnerIdx){
  const cfg=state.cfg, cr=state.cr;
  cfg.legWins[winnerIdx]=(cfg.legWins[winnerIdx]||0)+1;
  cfg.nextLegStarter=((cr.starter||0)+1)%cfg.players.length;
  const legNumber=cfg.currentLeg||1;
  cfg.legStatsHistory.push({
    kind:"cricket",
    legNumber, setNumber:1, label:`Leg ${legNumber}`,
    winnerIdx,
    starter:cr.starter||0,
    rounds:cr.round,
    durationSec:(cr.durationSec=Math.round((Date.now()-cr.startTime)/1000)),
    turnScores:cfg.players.map((_,i)=>[...(cr.turnScores[i]||[])]),
    points:[...cr.points],
  });
  if(window._saveGameToFirebase) window._saveGameToFirebase(winnerIdx);
  const name=cfg.players[winnerIdx];
  if(cfg.legWins[winnerIdx]>=(cfg.legsToWin||1)){
    if(window._showWinner) window._showWinner(name,cr.round);
  } else if(window._showWinner) window._showWinner(name,cr.round,true,`LEG ${legNumber} WON!`);
}
