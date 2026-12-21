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
 * Starts a new Cricket game.
 */
export function startCricket(){
  cancelCricketAdvance();
  state.cr={
    marks: state.cfg.players.map(()=>Object.fromEntries(CRICKET_TARGETS.map(t=>[t,0]))),
    points: state.cfg.players.map(()=>0),
    current: 0,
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
  players.forEach((p,i)=>{ html+=`<th class="${i===cur?"active-player":""}"><span class="cr-name">${escapeHtml(p)}</span></th>`; });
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
  document.getElementById("cr-title").textContent=`Cricket · ${t('runde')} ${state.cr.round}`;
  for(let i=0;i<3;i++){
    const slot=document.getElementById(`cr-slot-${i}`);
    const t=state.cr.throws[i];
    slot.textContent=t?(t.miss?"·":t.label):"—";
    slot.className="throw-slot"+(t?" hit":"");
  }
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

  state.cr.throws.push(throwObj);
  const allClosed=CRICKET_TARGETS.every(t=>state.cr.marks[state.cr.current][t]>=3);
  const maxPts=Math.max(...state.cr.points);
  if(allClosed&&state.cr.points[state.cr.current]>=maxPts){
    state.cr.winner=state.cr.current;
    if(window._saveGameToFirebase) window._saveGameToFirebase(state.cr.current);
    if(window._showWinner) window._showWinner(state.cfg.players[state.cr.current],state.cr.round);
  }

  renderCricket();
  if(!state.cr.winner&&state.cr.throws.length===3) scheduleAdvance();
}

/** Advances to the next cricket player. */
export function advanceCricket(){
  cancelCricketAdvance();
  const pi=state.cr.current;
  const turnMarks=state.cr.throws.filter(t=>!t.miss).reduce((s,t)=>{
    const cs=getCricketHit(t.label);
    if(!cs||!CRICKET_TARGETS.includes(cs.num)) return s;
    const prev=state.cr.marks[pi][cs.num]-cs.count;
    return s+Math.min(cs.count,Math.max(0,3-Math.max(0,prev)));
  },0);
  state.cr.turnScores[pi].push(turnMarks);
  state.cr.totalThrows[pi]+=state.cr.throws.filter(t=>!t.miss).length;
  state.cr.history.push({marks:state.cr.marks.map(m=>({...m})),points:[...state.cr.points],current:pi,round:state.cr.round,throwCount:state.cr.throws.length,historicLens:state.cr.historicThrows.map(a=>a.length)});
  state.cr.historicThrows[pi].push(...state.cr.throws.filter(t=>t.svgX!=null));
  state.cr.throws=[];
  const next=(pi+1)%state.cfg.players.length;
  state.cr.current=next;
  if(next===0) state.cr.round++;
  redrawAllHits(boardSVGcr, state.cr.historicThrows[next], []);
  renderCricket();
}
