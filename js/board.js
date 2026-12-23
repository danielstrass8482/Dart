/**
 * board.js — SVG dartboard geometry, rendering, and hit detection.
 */

import { state } from './state.js';
import { getCheckoutPath } from './checkout.js';

// ── Geometry constants ────────────────────────────────────────────
export const SECTORS = [20,1,18,4,13,6,10,15,2,17,3,19,7,16,8,11,14,9,12,5];
export const R = {
  bull:    7,
  bull25:  17,
  triIn:   100,
  triOut:  115,
  dblIn:   171,
  dblOut:  184,
  numR:    198,
  board:   214,
  miss:    243
};
export const CX = 210, CY = 210;
export const CRICKET_TARGETS = [20,19,18,17,16,15,25];

/** @param {number} d degrees */
export function toRad(d){ return d*Math.PI/180; }
/** @param {number} i sector index */
export function sectorAngle(i){ return toRad(-90-9+i*18); }
/** @param {number} r radius @param {number} a angle */
export function polarXY(r,a){ return [CX+r*Math.cos(a), CY+r*Math.sin(a)]; }

/**
 * Returns SVG path string for a sector slice.
 * @param {number} rIn inner radius
 * @param {number} rOut outer radius
 * @param {number} i sector index
 */
export function slicePath(rIn,rOut,i){
  const a1=sectorAngle(i), a2=sectorAngle(i+1);
  const [x1,y1]=polarXY(rIn,a1), [x2,y2]=polarXY(rOut,a1);
  const [x3,y3]=polarXY(rOut,a2), [x4,y4]=polarXY(rIn,a2);
  return `M${x1},${y1}L${x2},${y2}A${rOut},${rOut} 0 0,1 ${x3},${y3}L${x4},${y4}A${rIn},${rIn} 0 0,0 ${x1},${y1}Z`;
}

/**
 * Determines which dart segment was hit given SVG coordinates.
 * @param {number} sx SVG x coordinate
 * @param {number} sy SVG y coordinate
 * @returns {{score:number, label:string, miss?:boolean}|null}
 */
export function hitFromXY(sx,sy){
  const dx=sx-CX, dy=sy-CY;
  const dist=Math.sqrt(dx*dx+dy*dy);
  if(dist<=R.bull)   return {score:50, label:"Bull"};
  if(dist<=R.bull25) return {score:25, label:"Bull 25"};
  if(dist>R.miss)    return null;
  if(dist>R.dblOut)  return {score:0, label:"Miss", miss:true};
  let angle=Math.atan2(dy,dx)*180/Math.PI+90+9;
  if(angle<0) angle+=360; if(angle>=360) angle-=360;
  const idx=Math.floor(angle/18);
  const num=SECTORS[idx%20];
  if(dist<=R.triIn)  return {score:num,   label:`${num}`};
  if(dist<=R.triOut) return {score:num*3, label:`T${num}`};
  if(dist<=R.dblIn)  return {score:num,   label:`${num}`};
  return                    {score:num*2, label:`D${num}`};
}

/**
 * Builds the SVG dartboard inside the given SVG element.
 * @param {SVGElement} svgEl
 */
export function buildBoard(svgEl){
  svgEl.innerHTML="";
  svgEl.setAttribute("viewBox","-5 -5 440 440");
  const ns="http://www.w3.org/2000/svg";
  function el(tag,attrs){
    const e=document.createElementNS(ns,tag);
    for(const [k,v] of Object.entries(attrs)) e.setAttribute(k,v);
    return e;
  }

  // ── Marker glow filter (used for the most recent hit dot) ─────
  const defs=document.createElementNS(ns,"defs");
  const filter=el("filter",{id:svgEl.id+"-markerGlow",x:"-50%",y:"-50%",width:"200%",height:"200%"});
  const blur=el("feGaussianBlur",{stdDeviation:"2",result:"blur"});
  const merge=document.createElementNS(ns,"feMerge");
  merge.appendChild(el("feMergeNode",{in:"blur"}));
  merge.appendChild(el("feMergeNode",{in:"SourceGraphic"}));
  filter.appendChild(blur); filter.appendChild(merge);
  defs.appendChild(filter);
  svgEl.appendChild(defs);

  // ── Board band (dark circle behind segments) ──────────────────
  svgEl.appendChild(el("circle",{cx:CX,cy:CY,r:"215",fill:"#0c0b09"}));

  // ── Segments ──────────────────────────────────────────────────
  const cream="#E8DCBE", black="#17150F", red="#C8362B", green="#1E9B55";
  const so={"stroke":"#070708","stroke-width":"1"};
  for(let i=0;i<20;i++){
    const even=i%2===0;
    const singleFill=even?black:cream;
    const scoreFill=even?red:green;
    svgEl.appendChild(el("path",{d:slicePath(R.bull25,R.triIn, i),fill:singleFill,...so}));
    svgEl.appendChild(el("path",{d:slicePath(R.triIn, R.triOut,i),fill:scoreFill,...so}));
    svgEl.appendChild(el("path",{d:slicePath(R.triOut,R.dblIn, i),fill:singleFill,...so}));
    svgEl.appendChild(el("path",{d:slicePath(R.dblIn, R.dblOut,i),fill:scoreFill,...so}));
  }

  // ── Outer Bull and Bull ───────────────────────────────────────
  svgEl.appendChild(el("circle",{cx:CX,cy:CY,r:R.bull25,fill:green}));
  svgEl.appendChild(el("circle",{cx:CX,cy:CY,r:R.bull,  fill:red}));

  // ── Number ring ───────────────────────────────────────────────
  for(let i=0;i<20;i++){
    const mid=sectorAngle(i)+toRad(9);
    const [x,y]=polarXY(R.numR,mid);
    const t=el("text",{x,y,"text-anchor":"middle","dominant-baseline":"central",
      fill:"#F3ECD8","font-size":"16","font-weight":"700",
      "font-family":"Manrope, sans-serif"});
    t.textContent=SECTORS[i];
    svgEl.appendChild(t);
  }

  // ── Separator + Gold frame (outside number ring) ──────────────
  svgEl.appendChild(el("circle",{cx:CX,cy:CY,r:"208",fill:"none",
    stroke:"rgba(0,0,0,.7)","stroke-width":"2"}));
  svgEl.appendChild(el("circle",{cx:CX,cy:CY,r:"213",fill:"none",
    stroke:"#C9A227","stroke-width":"2.5"}));

  // ── Groups for dynamic content ────────────────────────────────
  const coG=document.createElementNS(ns,"g");
  coG.id=svgEl.id+"-checkout";
  svgEl.appendChild(coG);
  const hitsG=document.createElementNS(ns,"g");
  hitsG.id=svgEl.id+"-hits";
  svgEl.appendChild(hitsG);
  const overlay=el("circle",{cx:CX,cy:CY,r:R.miss,fill:"rgba(0,0,0,0)",id:svgEl.id+"-overlay"});
  svgEl.appendChild(overlay);
}

/**
 * Adds a hit dot to the SVG board.
 * @param {SVGElement} svgEl
 * @param {number} x
 * @param {number} y
 * @param {boolean} isMiss
 * @param {boolean} recent marks the most recent throw with a glow ring
 */
export function addHitDot(svgEl, x, y, isMiss=false, recent=false){
  const ns="http://www.w3.org/2000/svg";
  const g=svgEl.querySelector("#"+svgEl.id+"-hits");
  const markerFill=isMiss
    ?(recent?"#e53935":"rgba(220,50,50,.5)")
    :(recent?"#F4D77E":"rgba(244,215,126,.5)");
  const glowColor=isMiss?"rgba(220,50,50,.35)":"rgba(244,215,126,.35)";

  if(recent){
    const glow=document.createElementNS(ns,"circle");
    glow.setAttribute("cx",x); glow.setAttribute("cy",y); glow.setAttribute("r","6");
    glow.setAttribute("fill","none");
    glow.setAttribute("stroke",glowColor); glow.setAttribute("stroke-width","3");
    glow.setAttribute("filter","url(#"+svgEl.id+"-markerGlow)");
    g.appendChild(glow);
  }

  const marker=document.createElementNS(ns,"circle");
  marker.setAttribute("cx",x); marker.setAttribute("cy",y); marker.setAttribute("r","3");
  marker.setAttribute("fill",markerFill);
  marker.setAttribute("stroke",recent?"#0c0b08":"rgba(0,0,0,.3)");
  marker.setAttribute("stroke-width",recent?"1":"0.5");
  if(recent) marker.setAttribute("filter","url(#"+svgEl.id+"-markerGlow)");

  g.appendChild(marker);
}

/**
 * Redraws all hit dots (historic faded, current bright, last one glowing).
 * @param {SVGElement} svgEl
 * @param {Array} allThrows
 * @param {Array} currentThrows
 */
export function redrawAllHits(svgEl, allThrows, currentThrows){
  const g=svgEl.querySelector("#"+svgEl.id+"-hits");
  if(g) g.innerHTML="";
  const lastIdx=currentThrows.length-1;
  allThrows.forEach(t=>{ if(t.svgX!=null) addHitDot(svgEl, t.svgX, t.svgY, t.miss||false, false); });
  currentThrows.forEach((t,i)=>{ if(t.svgX!=null) addHitDot(svgEl, t.svgX, t.svgY, t.miss||false, i===lastIdx); });
}

/**
 * Clears all hit dots from the board.
 * @param {SVGElement} svgEl
 */
export function clearHits(svgEl){
  const g=svgEl.querySelector("#"+svgEl.id+"-hits");
  if(g) g.innerHTML="";
}

/** Board colours of a finish path (gold, solid) and a setup path (violet, dashed). */
const FINISH_STYLE={ fillNext:"rgba(212,175,55,0.45)", fill:"rgba(212,175,55,0.20)", strokeNext:"#D4AF37", stroke:"rgba(212,175,55,0.6)" };
export const SETUP_STYLE={ fillNext:"rgba(181,140,255,0.45)", fill:"rgba(181,140,255,0.40)", strokeNext:"#B58CFF", stroke:"#B58CFF", dash:"7 4" };

/**
 * Highlights checkout suggestion segments on the board.
 * First segment pulses strongly (next throw), rest are static and dimmer.
 * @param {SVGElement} svgEl
 * @param {number} remaining
 * @param {string|null} [customPath] optional path already computed by the caller
 * @param {boolean} [setup] customPath is a setup path (no finish possible): SETUP_STYLE instead of gold
 */
export function highlightCheckout(svgEl, remaining, customPath=null, setup=false){
  if(localStorage.getItem("dart_checkout_highlight")==="false") return;
  const g=svgEl.querySelector("#"+svgEl.id+"-checkout");
  if(!g){ return; }
  g.innerHTML="";
  const throwsArr = (svgEl.id==="board-svg" ? state.x01.throws : state.cr.throws) || [];
  const dartsLeft=3-throwsArr.length;
  // customPath: the path renderX01()/party computed for this turn (keeps the
  // turn's path while the darts follow it, see getTurnCheckoutPath()).
  const co=customPath||getCheckoutPath(remaining,dartsLeft);
  if(!co||(remaining>170&&!setup)||remaining<=1) return;

  const ns="http://www.w3.org/2000/svg";
  const parts=co.split(" ");

  parts.forEach((part, partIdx)=>{
    const isNext=partIdx===0;
    const isTriple=part.startsWith("T");
    const isDouble=part.startsWith("D");
    const isBull=part==="Bull"||part==="D25"||part==="S25";
    const num=isBull?25:parseInt(part.replace(/[TDS]/,""));

    const style=setup?SETUP_STYLE:FINISH_STYLE;
    const fillColor=isNext?style.fillNext:style.fill;
    const strokeColor=isNext?style.strokeNext:style.stroke;
    const strokeWidth=isNext?"3":setup?"2.5":"1.5";
    const mark=el=>{ if(setup){ el.setAttribute("class","co-setup"); el.setAttribute("stroke-dasharray",SETUP_STYLE.dash); } };

    if(isBull){
      const r=part==="S25"?R.bull25:R.bull;   // S25 = outer bull ring (circle covers the inner bull too)
      const c=document.createElementNS(ns,"circle");
      c.setAttribute("cx",CX); c.setAttribute("cy",CY); c.setAttribute("r",r);
      c.setAttribute("fill",fillColor);
      c.setAttribute("stroke",strokeColor); c.setAttribute("stroke-width",strokeWidth);
      mark(c);
      if(isNext) c.innerHTML=`<animate attributeName="opacity" values="0.5;1;0.5" dur="0.9s" repeatCount="indefinite"/>`;
      else c.setAttribute("opacity",setup?"0.85":"0.6");
      g.appendChild(c);
      return;
    }

    const idx=SECTORS.indexOf(num);
    if(idx<0) return;
    let rIn,rOut;
    if(isTriple){ rIn=R.triIn; rOut=R.triOut; }
    else if(isDouble){ rIn=R.dblIn; rOut=R.dblOut; }
    else { rIn=R.bull25; rOut=R.dblIn; }

    const path=document.createElementNS(ns,"path");
    path.setAttribute("d",slicePath(rIn,rOut,idx));
    path.setAttribute("fill",fillColor);
    path.setAttribute("stroke",strokeColor);
    path.setAttribute("stroke-width",strokeWidth);
    path.setAttribute("stroke-linejoin","round");
    mark(path);
    g.appendChild(path);

    if(isNext){
      path.innerHTML=`<animate attributeName="opacity" values="0.5;1;0.5" dur="0.9s" repeatCount="indefinite"/><animate attributeName="stroke-width" values="2;5;2" dur="0.9s" repeatCount="indefinite"/>`;
    } else {
      path.setAttribute("opacity",setup?"0.85":"0.6");
    }
  });
}

/**
 * Flashes the hit segment briefly on the SVG board (e.g. for voice hits).
 * @param {SVGElement} svgEl
 * @param {{label:string, miss?:boolean}} hit
 * @param {number} durationMs
 */
export function flashSegment(svgEl, hit, durationMs=600){
  const ns="http://www.w3.org/2000/svg";
  const g=svgEl.querySelector("#"+svgEl.id+"-hits");
  if(!g) return;
  let flashEl;
  if(hit.label==="Bull"){
    flashEl=document.createElementNS(ns,"circle");
    flashEl.setAttribute("cx",CX); flashEl.setAttribute("cy",CY);
    flashEl.setAttribute("r",R.bull);
    flashEl.setAttribute("fill","rgba(255,255,100,0.7)");
  } else if(hit.label==="Bull 25"){
    flashEl=document.createElementNS(ns,"circle");
    flashEl.setAttribute("cx",CX); flashEl.setAttribute("cy",CY);
    flashEl.setAttribute("r",R.bull25);
    flashEl.setAttribute("fill","rgba(255,255,100,0.5)");
  } else if(hit.miss){
    flashEl=document.createElementNS(ns,"circle");
    flashEl.setAttribute("cx",CX); flashEl.setAttribute("cy",CY);
    flashEl.setAttribute("r",R.board);
    flashEl.setAttribute("fill","rgba(220,50,50,0.3)");
  } else {
    const isTriple=hit.label.startsWith("T");
    const isDouble=hit.label.startsWith("D");
    const num=parseInt(hit.label.replace(/[TDS]/,""))||0;
    const idx=SECTORS.indexOf(num);
    if(idx<0) return;
    let rIn,rOut;
    if(isTriple){rIn=R.triIn;rOut=R.triOut;}
    else if(isDouble){rIn=R.dblIn;rOut=R.dblOut;}
    else{rIn=R.bull25;rOut=R.dblIn;}
    flashEl=document.createElementNS(ns,"path");
    flashEl.setAttribute("d",slicePath(rIn,rOut,idx));
    flashEl.setAttribute("fill","rgba(255,255,100,0.6)");
  }
  flashEl.setAttribute("opacity","0");
  flashEl.innerHTML=`<animate attributeName="opacity" values="0;0.8;0.8;0" dur="${durationMs}ms" begin="indefinite" repeatCount="1" fill="freeze"/>`;
  // Below the hit markers. An SVG animation starts at page load, not when it is
  // inserted, so without beginElement() it would already be over (invisible).
  g.insertBefore(flashEl, g.firstChild);
  flashEl.firstElementChild.beginElement();
  setTimeout(()=>flashEl.remove(), durationMs+50);
}

/**
 * Clears checkout highlight from board.
 * @param {SVGElement} svgEl
 */
export function clearCheckout(svgEl){
  const g=svgEl.querySelector("#"+svgEl.id+"-checkout");
  if(g) g.innerHTML="";
}

/**
 * Disables or enables board interaction overlay.
 * @param {SVGElement} svgEl
 * @param {boolean} on
 */
export function disableBoard(svgEl,on){
  const o=svgEl.querySelector("#"+svgEl.id+"-overlay");
  if(o) o.setAttribute("fill",on?"rgba(0,0,0,0.45)":"rgba(0,0,0,0)");
}

/**
 * Converts pointer event coordinates to SVG coordinate space.
 * @param {SVGElement} svgEl
 * @param {PointerEvent} e
 * @returns {{x:number, y:number}}
 */
export function svgCoords(svgEl,e){
  const clientX=e.clientX!==undefined?e.clientX:(e.changedTouches?.[0]||e.touches?.[0])?.clientX||0;
  const clientY=e.clientY!==undefined?e.clientY:(e.changedTouches?.[0]||e.touches?.[0])?.clientY||0;
  const pt=svgEl.createSVGPoint();
  pt.x=clientX; pt.y=clientY;
  const p=pt.matrixTransform(svgEl.getScreenCTM().inverse());
  return {x:p.x, y:p.y};
}

/**
 * Draws a mini dartboard with scatter dots for stats view.
 * @param {SVGElement} svgEl
 * @param {Array<{x:number,y:number,l:string}>} dots
 */
export function drawMiniBoard(svgEl, dots, dotR=5){
  const ns="http://www.w3.org/2000/svg";
  svgEl.innerHTML="";
  // Use same coordinate space as game board (buildBoard) so stored SVG coords align
  svgEl.setAttribute("viewBox","-5 -5 440 440");
  function mkEl(tag,attrs){ const e=document.createElementNS(ns,tag); for(const[k,v] of Object.entries(attrs)) e.setAttribute(k,v); return e; }
  const cx=CX, cy=CY;
  svgEl.appendChild(mkEl("circle",{cx,cy,r:R.board,fill:"#0c0b09"}));
  const SR=[
    {r1:R.bull25,r2:R.triIn},
    {r1:R.triIn, r2:R.triOut},
    {r1:R.triOut,r2:R.dblIn},
    {r1:R.dblIn, r2:R.dblOut}
  ];
  const cols=[
    ["#17150F","#E8DCBE"],
    ["#C8362B","#1E9B55"],
    ["#17150F","#E8DCBE"],
    ["#C8362B","#1E9B55"]
  ];
  function sA(i){ return (-90-9+i*18)*Math.PI/180; }
  function pXY(r,a){ return [cx+r*Math.cos(a),cy+r*Math.sin(a)]; }
  function sPth(r1,r2,i){
    const a1=sA(i),a2=sA(i+1);
    const[x1,y1]=pXY(r1,a1),[x2,y2]=pXY(r2,a1),[x3,y3]=pXY(r2,a2),[x4,y4]=pXY(r1,a2);
    return `M${x1},${y1}L${x2},${y2}A${r2},${r2} 0 0,1 ${x3},${y3}L${x4},${y4}A${r1},${r1} 0 0,0 ${x1},${y1}Z`;
  }
  SR.forEach(({r1,r2},ri)=>{
    for(let i=0;i<20;i++) svgEl.appendChild(mkEl("path",{d:sPth(r1,r2,i),fill:cols[ri][i%2]}));
  });
  svgEl.appendChild(mkEl("circle",{cx,cy,r:R.bull25,fill:"#1E9B55"}));
  svgEl.appendChild(mkEl("circle",{cx,cy,r:R.bull,  fill:"#C8362B"}));

  // Translate old coordinate system (CX=265, dart.html) to current CX=210.
  // New data is tagged with v:2 — no translation needed.
  // For legacy data without v:2, detect by checking max coordinate: values > 440
  // exceed the new viewBox and indicate the old 530×530 system.
  const OLD_CX=265, OLD_CY=265;
  const valid=dots.filter(s=>s.x!=null&&s.y!=null&&!isNaN(s.x)&&!isNaN(s.y));
  const hasVersionFlag=valid.length>0&&valid[0].v===2;
  const needsTranslate=!hasVersionFlag&&valid.some(s=>s.x>440||s.y>440);
  const adjX=needsTranslate?(x)=>cx+(x-OLD_CX):(x)=>x;
  const adjY=needsTranslate?(y)=>cy+(y-OLD_CY):(y)=>y;

  dots.slice(-600).forEach(s=>{
    if(s.x==null||s.y==null||isNaN(s.x)||isNaN(s.y)) return;
    const px=adjX(s.x), py=adjY(s.y);
    const dist=Math.sqrt((px-cx)*(px-cx)+(py-cy)*(py-cy));
    // Use stored label/miss flag when available; fall back to geometry for legacy data
    const isMiss=s.l==="Miss"||s.label==="Miss"||s.miss===true||(!s.l&&!s.label&&dist>R.dblOut);
    svgEl.appendChild(mkEl("circle",{
      cx:px, cy:py, r:String(dotR),
      fill: isMiss?"rgba(220,50,50,0.5)":"rgba(244,215,126,0.55)",
      stroke: isMiss?"rgba(200,30,30,0.9)":"rgba(200,160,40,0.9)",
      "stroke-width":"0.8"
    }));
  });
}
