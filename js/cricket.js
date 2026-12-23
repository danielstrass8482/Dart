/**
 * cricket.js — Cricket game logic.
 */

import { state } from './state.js';
import { CRICKET_TARGETS, buildBoard, hitFromXY, svgCoords, clearHits, redrawAllHits, disableBoard } from './board.js?v=2';
import { t } from './i18n.js?v=3';
import { escapeHtml } from './util.js';

// The cricket board SVG is initialized in app.js
export let boardSVGcr;

// Automatic "next player" after the third dart.
let advanceTimer=null;
const scheduleAdvance=()=>{ cancelCricketAdvance(); advanceTimer=setTimeout(advanceCricket,350); };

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

// Chalkboard marks, drawn (not typed) so they look the same on every device:
// 1 = "/", 2 = "X", 3 = closed (X inside a circle).
const MARK_SHAPES = [
  '',
  '<path d="M6 19 18 5"/>',
  '<path d="M6 6 18 18M18 6 6 18"/>',
  '<circle cx="12" cy="12" r="10.4"/><path d="M7.6 7.6 16.4 16.4M16.4 7.6 7.6 16.4"/>',
];

/**
 * Returns the chalkboard mark for a hit count.
 * @param {number} m
 * @returns {string} inline SVG, "" for no marks
 */
export function markDisplay(m){
  const n=Math.max(0,Math.min(3,m));
  if(!n) return "";
  return `<svg class="cr-mark-icon" viewBox="0 0 24 24" aria-hidden="true">${MARK_SHAPES[n]}</svg>`;
}

/** Renders the cricket score table. */
export function renderCricketTable(){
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
      html+=`<td class="${pi===cur?"cr-active":""}"><span class="cricket-mark${closed?" closed":""}" data-marks="${m}">${markDisplay(m)}</span></td>`;
    });
    html+=`</tr>`;
  });
  html+=`<tr class="cr-points-row"><td class="cr-points-label">PTS</td>`;
  state.cr.points.forEach((p,i)=>{ html+=`<td class="cricket-points${i===cur?" active cr-active":""}">${p}</td>`; });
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

/** Renders full cricket UI. */
export function renderCricket(){
  renderCricketTable();
  renderCricketLegend();
  const legInfo=state.cfg.totalLegs>1?` · Leg ${state.cfg.currentLeg||1}/${state.cfg.totalLegs}`:"";
  document.getElementById("cr-title").textContent=`Cricket${legInfo} · ${t('runde')} ${state.cr.round}`;
  for(let i=0;i<3;i++){
    const slot=document.getElementById(`cr-slot-${i}`);
    const t=state.cr.throws[i];
    slot.textContent=t?(t.miss?"·":t.label):"—";
    slot.className="throw-slot"+(t?" hit":"");
  }
  document.getElementById("cr-undo").disabled=!state.cr.history.length;
  const btn=document.getElementById("cr-next");
  // visibility, not display: the panel must not jump when the button appears
  btn.style.visibility=(state.cr.throws.length>0&&!state.cr.winner)?"":"hidden";
  btn.textContent=state.cr.throws.length<3?t('zaehlen_weiter'):t('naechster_spieler');
  disableBoard(boardSVGcr,!!state.cr.winner);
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

/**
 * Handles a click on the cricket dartboard.
 * @param {PointerEvent} e
 */
export function handleCricketClick(e){
  e.preventDefault();
  if(e.pointerType==="mouse"&&e.button!==0) return;
  if(state.cr.winner||state.cr.throws.length>=3) return;
  const {x,y}=svgCoords(boardSVGcr,e);
  const hit=hitFromXY(x,y);
  if(!hit) return;

  const throwObj={...hit,svgX:x,svgY:y};
  redrawAllHits(boardSVGcr, state.cr.historicThrows[state.cr.current], state.cr.throws);
  const cs=getCricketHit(hit.label);
  const isCricketTarget=cs&&CRICKET_TARGETS.includes(cs.num);

  if(hit.miss||!isCricketTarget){
    state.cr.throws.push({...throwObj,miss:true});
    renderCricket();
    if(state.cr.throws.length===3) scheduleAdvance();
    return;
  }

  const {num,count}=cs;
  const curMark=state.cr.marks[state.cr.current][num];
  const newMark=curMark+count;
  state.cr.marks[state.cr.current][num]=newMark;

  const actualMarks=Math.min(count, Math.max(0, 3-curMark));
  state.cr.totalMarks[state.cr.current]+=actualMarks;
  state.cr.totalThrows[state.cr.current]++;

  if(curMark<3&&newMark>=3){
    if(state.cr.firstClosed[state.cr.current]===null) state.cr.firstClosed[state.cr.current]=num;
    state.cr.closedOrder[state.cr.current].push(num);
  }

  const overflow=Math.max(0,newMark-3);
  if(overflow>0){
    const allClosed=state.cfg.players.every((_,pi)=>pi===state.cr.current||state.cr.marks[pi][num]>=3);
    if(!allClosed) state.cr.points[state.cr.current]+=overflow*num;
  }

  // Closing marks of this dart, counted when it lands (same as totalMarks) —
  // advanceCricket sums them per visit (cricketAvgMarks / MPR).
  state.cr.throws.push({...throwObj,mk:actualMarks});
  const allClosed=CRICKET_TARGETS.every(t=>state.cr.marks[state.cr.current][t]>=3);
  const maxPts=Math.max(...state.cr.points);
  if(allClosed&&state.cr.points[state.cr.current]>=maxPts){
    state.cr.winner=state.cr.current;
    handleCricketLegWin(state.cr.current);
  }

  renderCricket();
  if(!state.cr.winner&&state.cr.throws.length===3) scheduleAdvance();
}

/** Advances to the next cricket player. */
export function advanceCricket(){
  cancelCricketAdvance();
  const pi=state.cr.current;
  // Until 2026-12-21 this was recomputed from the marks after the whole visit,
  // which undercounted a number hit twice in one visit (T20 T20 from 0 → 0
  // instead of 3). Now the marks counted per dart (mk) are summed.
  const turnMarks=state.cr.throws.reduce((s,t)=>s+(t.mk||0),0);
  state.cr.turnScores[pi].push(turnMarks);
  state.cr.totalThrows[pi]+=state.cr.throws.filter(t=>!t.miss).length;
  state.cr.history.push({marks:state.cr.marks.map(m=>({...m})),points:[...state.cr.points],current:pi,round:state.cr.round,throwCount:state.cr.throws.length,historicLens:state.cr.historicThrows.map(a=>a.length)});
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
