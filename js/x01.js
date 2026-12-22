/**
 * x01.js — X01 (501/301) game logic: start, render, click handler, advance.
 */

import { state } from './state.js';
import { buildBoard, hitFromXY, svgCoords, clearHits, redrawAllHits, clearCheckout, disableBoard, highlightCheckout, drawMiniBoard } from './board.js?v=2';
import { speakKeyWithCustom, speakScoreWithCustom, getAudio, queueAudio, clearAudioQueue, invalidateStaleAnnouncements } from './audio.js';
import { announceRequires } from './speech.js';
import { runBotTurn } from './bot.js';
import { getTurnCheckoutPath, getPreferredCheckoutPath, getTurnSetupPath } from './checkout.js';
import { t } from './i18n.js?v=3';
import { escapeHtml, playerBadge } from './util.js';
import { isPartyMode } from './party.js';
import { createCoopState, coopOnCheckout, renderCoop, hideCoopUI, hideCoopResult } from './coop.js';
import { renderLegTable, legRowsFromHistory, renderCricketLegTable, cricketRowsFromHistory, fmtDuration } from './legStats.js';

/**
 * Returns appropriate delay (ms) before announcing "requires" based on turn score.
 * @param {number} turnScore
 * @returns {number}
 */
/**
 * Hooks for camera autoscoring (js/camera.js): onThrow(throwObj) after every
 * dart entered through processX01Hit (board tap, camera OK, voice, bot),
 * onTurnEnd() when a visit ends, onStart() when a leg starts.
 */
export const x01Hooks = { onThrow:null, onTurnEnd:null, onStart:null };

export function requiresDelay(turnScore){
  if(turnScore===0) return 2000;
  if(turnScore===180) return 3000;
  if(turnScore>=100) return 2500;
  if(turnScore>=20) return 2000;
  return 1500;
}

/**
 * Starts a new X01 game. Board is locked until "Game on!" audio completes.
 * @param {number} starter index of starting player
 */
export async function startX01(starter=0){
  if(window.audioCtx&&window.audioCtx.state==="suspended") window.audioCtx.resume().catch(()=>{});
  const ac = getAudio();
  if(ac&&ac.state==="suspended") ac.resume().catch(()=>{});
  if(window.speechSynthesis?.paused) window.speechSynthesis.resume();
  clearAudioQueue();
  // Co-op Checkout (js/coop.js): all players share one rest, starting at the
  // first value of the ladder.
  const _coop=state.cfg.coop?createCoopState(state.cfg,Date.now(),starter):null;
  state.x01={
    scores: state.cfg.players.map(()=>_coop?_coop.values[0]:state.cfg.startScore),
    current: starter,
    round: 1,
    throws: [],
    hitDots: state.cfg.players.map(()=>[]),
    bust: false,
    winner: null,
    history: [],
    allThrows: state.cfg.players.map(()=>[]),
    historicThrows: state.cfg.players.map(()=>[]),
    lastTurnThrows: state.cfg.players.map(()=>[]),
    turnScores: state.cfg.players.map(()=>[]),
    first9: state.cfg.players.map(()=>null),
    checkoutAttempts: state.cfg.players.map(()=>0),
    checkoutHits: state.cfg.players.map(()=>0),
    checkoutScores: state.cfg.players.map(()=>[]),
    checkoutAttemptThisTurn: false,
    doubleStats: state.cfg.players.map(()=>({})),
    bouncers: state.cfg.players.map(()=>0),
    // Darts thrown per completed turn (1-3; busts end early). Undo restores it
    // from x01Snapshot(), so retracted darts never count. See legDarts().
    turnDarts: state.cfg.players.map(()=>[]),
    // "requires" announcements that were spoken COMPLETELY: {i, score, h, v}
    // (h = Undo-history length when scheduled, v = co-op value index). See
    // scheduleNextPlayerAnnounce() / afterUndoAnnouncements().
    announced: [],
    announceGen: 0,
    startTime: Date.now(),
    ...(_coop?{coop:_coop}:{})
  };
  hideCoopResult();
  clearHits(state.boardSVG);
  try{ x01Hooks.onStart?.(); }catch(e){ console.warn("camera hook:", e); }
  disableBoard(state.boardSVG, true);
  renderX01();
  window.showScreen("x01");
  await speakKeyWithCustom("game_on","Game on!");
  await new Promise(r=>setTimeout(r,300));
  disableBoard(state.boardSVG, false);
  if(_coop) scheduleNextPlayerAnnounce(state.x01.current);
  if(state.cfg.isBot?.[state.x01.current]) setTimeout(runBotTurn,800);
}

/**
 * Renders the full X01 UI (score strip, landscape panel, throw slots, etc.)
 */
export function renderX01(){
  const spent=state.x01.throws.reduce((s,t)=>s+t.score,0);
  const remaining=Math.max(0, state.x01.scores[state.x01.current]-spent);
  const dartsLeft=3-state.x01.throws.length;
  const _coActive=remaining<=170&&remaining>1&&!state.x01.bust;
  const _prefDoubles=(()=>{ if(!_coActive) return []; const pid=state.cfg.playerIds?.[state.x01.current]; const pl=state.allPlayers?.find(p=>p.id===pid); return pl?.prefDoubles||[]; })();
  // One checkout logic (js/checkout.js): the turn's path, kept while the darts
  // follow it. A player's preferred doubles (profile) only change the shown
  // finish when a path of the same length exists — the voice always says the
  // standard turn-start path.
  const _optPath=_coActive?(getTurnCheckoutPath(state.x01.scores[state.x01.current],state.x01.throws)||""):"";
  const _prefPath=_coActive&&_optPath?getPreferredCheckoutPath(remaining,_optPath.split(" ").length,_prefDoubles):null;
  const co=_coActive?(_prefPath||_optPath||null):null;
  // No finish with the darts left → setup path ("Stellen"), display only.
  const setup=!co&&!state.x01.bust&&state.x01.winner==null?getTurnSetupPath(state.x01.scores[state.x01.current],state.x01.throws):null;
  const setupHtml=setup?`<span class="co-setup-path">${t('stellen')}: ${setup.path}</span><span class="co-setup-rest">→ ${t('stellen_rest').replace('{x}',setup.rest).replace('{f}',setup.finish)}</span>`:"";
  const isBust=state.x01.bust;

  // ── Score strip (portrait top) ───────────────────────────────
  const strip=document.getElementById("score-strip");
  if(strip){
    strip.innerHTML=state.cfg.players.map((name,i)=>{
      const isActive=i===state.x01.current&&!state.x01.winner;
      const playerObj=state.allPlayers?.find(pl=>pl.id===state.cfg.playerIds?.[i]);
      const displayName=escapeHtml(playerObj?.nickname||name);
      const photoUrl=playerObj?.photoUrl||null;
      const playerScore=state.x01.scores[i];
      const playerRemaining=isActive?remaining:playerScore;
      const isCheckout=playerRemaining<=170&&playerRemaining>1&&!state.x01.bust;
      const legInfo=state.cfg.totalSets>1?`S${state.cfg.setWins[i]} `:state.cfg.totalLegs>1?`${"▪".repeat(state.cfg.legWins[i])} `:"";
      const scoreStyle=isActive
        ?`font-family:'Manrope',sans-serif;font-size:66px;font-weight:800;line-height:.85;letter-spacing:-0.04em;font-variant-numeric:tabular-nums;color:#FBFBF8;transition:background .3s,color .3s;${isCheckout?"background:var(--dart-gold);color:#000;border-radius:5px;padding:0 5px;":""}`
        :`font-family:'Manrope',sans-serif;font-size:32px;font-weight:800;letter-spacing:-0.04em;font-variant-numeric:tabular-nums;color:#9A9AA2;transition:background .3s,color .3s;${isCheckout?"background:var(--dart-gold);color:#000;border-radius:5px;padding:0 5px;":""}`;
      const activeHeader=isActive?`
        <div style="display:flex;align-items:center;gap:7px;margin-bottom:2px">
          ${photoUrl
            ?`<img src="${photoUrl}" style="width:34px;height:34px;border-radius:50%;object-fit:cover;border:2px solid #C9A227;flex-shrink:0">`
            :`<div style="width:34px;height:34px;border-radius:50%;background:linear-gradient(135deg,#F4D77E,#C9A227);display:flex;align-items:center;justify-content:center;font-size:14px;font-weight:800;color:#0c0b08;flex-shrink:0">${displayName.slice(0,2).toUpperCase()}</div>`
          }
          <div style="min-width:0">
            <div style="font-size:15px;font-weight:800;color:#FBFBF8;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${playerBadge(i)}${displayName}</div>
            <div style="font-size:10px;font-weight:700;color:#C9A227;letter-spacing:.12em">${t('am_zug')}</div>
          </div>
        </div>`
        :`<div style="display:flex;align-items:center;gap:6px;margin-bottom:2px">
          ${photoUrl
            ?`<img src="${photoUrl}" style="width:26px;height:26px;border-radius:50%;object-fit:cover;border:1px solid #303038;flex-shrink:0">`
            :`<div style="width:26px;height:26px;border-radius:50%;background:#1C1C21;border:1px solid #303038;display:flex;align-items:center;justify-content:center;font-size:11px;font-weight:800;color:#9A9AA2;flex-shrink:0">${displayName.slice(0,2).toUpperCase()}</div>`
          }
          <div style="min-width:0">
            <div style="font-size:13px;font-weight:700;color:#C9C9D1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${playerBadge(i)}${legInfo}${displayName}</div>
          </div>
        </div>`;
      return `<div class="score-cell${isActive?" active":""}">
        ${activeHeader}
        ${isActive?`<div style="font-size:9px;font-weight:700;letter-spacing:.18em;color:#7E7E86;margin-top:2px">${t('verbleibend')}</div>`:""}
        <div class="sc-score" style="${scoreStyle}">${playerRemaining}</div>
      </div>`;
    }).join("");
  }

  // ── Info bar: throws + checkout (portrait, below score strip) ──
  const infoThrowsEl=document.getElementById("x01-throws-row");
  if(infoThrowsEl){
    if(state.x01.throws.length>0){
      const slots=[0,1,2].map(idx=>{
        const th=state.x01.throws[idx];
        if(!th) return `<span style="color:#6E6E78">—</span>`;
        const col=(th.miss||th.bouncer)?"var(--dart-danger)":"#D4AF37";
        return `<span style="color:${col}">${th.label}</span>`;
      });
      infoThrowsEl.innerHTML=slots.join(`<span style="color:#6E6E78;margin:0 4px">·</span>`);
    } else {
      infoThrowsEl.innerHTML="";
    }
  }
  const infoCheckoutEl=document.getElementById("x01-checkout-row");
  if(infoCheckoutEl){
    if(co){ const dc=co.split(" ").length; infoCheckoutEl.innerHTML=`<span>${co}</span><span style="font-size:11px;font-weight:600;color:var(--dart-gold-light);margin-top:2px">${dc}-${t('dart_finish')}</span>`; }
    else infoCheckoutEl.innerHTML=setupHtml;
  }

  // ── Landscape panel players ───────────────────────────────────
  const lpPlayers=document.getElementById("lp-players");
  if(lpPlayers){
    lpPlayers.innerHTML=state.cfg.players.map((name,i)=>{
      const isActive=i===state.x01.current&&!state.x01.winner;
      const playerObj=state.allPlayers?.find(pl=>pl.id===state.cfg.playerIds?.[i]);
      const displayName=escapeHtml(playerObj?.nickname||name);
      const photoUrl=playerObj?.photoUrl||null;
      const playerScore=state.x01.scores[i];
      const lpRemaining=isActive?remaining:playerScore;
      const lpCheckout=lpRemaining<=170&&lpRemaining>1&&!state.x01.bust;
      const f9=state.x01.first9[i];
      const avgVal=state.x01.turnScores[i].length?Math.round(state.x01.turnScores[i].reduce((a,b)=>a+b,0)/state.x01.turnScores[i].length*10)/10:0;
      const legDots=state.cfg.totalLegs>1?`${"▪".repeat(state.cfg.legWins[i])}${"▫".repeat(Math.max(0,state.cfg.legsToWin-state.cfg.legWins[i]))} `:"";
      const setDots=state.cfg.totalSets>1?`Set ${state.cfg.setWins[i]} `:"";
      const lpScoreStyle=isActive
        ?`font-family:'Manrope',sans-serif;font-size:3rem;font-weight:800;line-height:1;letter-spacing:-0.04em;font-variant-numeric:tabular-nums;color:#FBFBF8;transition:background .25s,color .25s;${lpCheckout?"background:var(--dart-gold);color:#000;border-radius:6px;padding:0 8px;display:inline-block;":""}`
        :`font-family:'Manrope',sans-serif;font-size:2rem;font-weight:800;letter-spacing:-0.04em;font-variant-numeric:tabular-nums;color:#9A9AA2;transition:background .25s,color .25s;${lpCheckout?"background:var(--dart-gold);color:#000;border-radius:6px;padding:0 5px;display:inline-block;":""}`;
      if(isActive){
        return `<div class="lp-player active">
          <div style="width:40%;flex-shrink:0;align-self:stretch;overflow:hidden">
            ${photoUrl
              ?`<img src="${photoUrl}" style="width:100%;height:100%;min-height:90px;object-fit:cover;border-radius:0;display:block">`
              :`<div style="width:100%;height:100%;min-height:90px;background:linear-gradient(135deg,#F4D77E,#C9A227);display:flex;align-items:center;justify-content:center;font-size:18px;font-weight:800;color:#0c0b08">${displayName.slice(0,2).toUpperCase()}</div>`
            }
          </div>
          <div style="width:60%;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:8px;min-width:0">
            <div style="font-size:13px;font-weight:800;color:#D4AF37;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;text-align:center;width:100%">${playerBadge(i)}${displayName}</div>
            <div style="font-size:9px;font-weight:700;color:#D4AF37;letter-spacing:.1em">${t('am_zug')}</div>
            <div class="lp-score" style="${lpScoreStyle}">${lpRemaining}</div>
          </div>
        </div>`;
      } else {
        return `<div class="lp-player">
          <div style="width:40%;flex-shrink:0;align-self:stretch;overflow:hidden">
            ${photoUrl
              ?`<img src="${photoUrl}" style="width:100%;height:100%;min-height:90px;object-fit:cover;border-radius:0;display:block">`
              :`<div style="width:100%;height:100%;min-height:90px;background:#1C1C21;display:flex;align-items:center;justify-content:center;font-size:14px;font-weight:800;color:#9A9AA2">${displayName.slice(0,2).toUpperCase()}</div>`
            }
          </div>
          <div style="width:60%;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:8px;min-width:0">
            <div style="font-size:12px;font-weight:700;color:#9A9AA2;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;text-align:center;width:100%">${playerBadge(i)}${setDots}${legDots}${displayName}</div>
            <div class="lp-score" style="${lpScoreStyle}">${lpRemaining}</div>
            ${avgVal?`<div style="font-size:10px;font-weight:700;color:#6E6E78;margin-top:2px">Ø ${avgVal}${f9?` · F9 ${f9}`:""}</div>`:""}
          </div>
        </div>`;
      }
    }).join("");
  }

  // ── Remaining + checkout ──────────────────────────────────────
  const setEl=(id,val)=>{ const e=document.getElementById(id); if(e) e.textContent=val||""; };
  const inCheckoutZone=remaining<=170&&remaining>1&&!state.x01.bust;
  const lprEl=document.getElementById("lp-remaining");
  if(lprEl){
    lprEl.textContent=remaining;
    lprEl.style.cssText+=`;transition:background .3s,color .3s;background:${inCheckoutZone?"#e8c44a":"transparent"};color:${inCheckoutZone?"#000":"#fff"};border-radius:${inCheckoutZone?"10px":"0"};padding:${inCheckoutZone?"2px 12px":"0"};`;
  }
  const lpCoEl=document.getElementById("lp-checkout");
  if(lpCoEl){
    if(co){ const dc=co.split(" ").length; lpCoEl.innerHTML=`${co}<br><span style="font-size:10px">${dc}-${t('dart_finish')}</span>`; }
    else lpCoEl.innerHTML=setupHtml;
  }

  // ── Throw slots ───────────────────────────────────────────────
  for(let i=0;i<3;i++){
    const t=state.x01.throws[i];
    // Camera suggestion waiting for OK (js/camera.js) → shown in the next free slot.
    const camP=!t&&i===state.x01.throws.length&&state.camPending;
    const lbl=t?t.label:camP?"📷 "+camP.label:"—";
    const cls=t?(isBust&&i===state.x01.throws.length-1?"bust":t.bouncer?"bouncer":t.miss?"bust":"hit"):camP?"cam-pending":"";
    ["lp-slot-"+i,"bs-"+i].forEach(id=>{
      const el=document.getElementById(id);
      if(el){ el.textContent=lbl; el.className=(id.startsWith("lp")?"lp-slot":"bottom-slot")+(cls?" "+cls:""); }
    });
  }

  // ── Checkout highlight + title ────────────────────────────────
  const titleEl=document.getElementById("x01-title");
  if(titleEl){
    const legInfo=state.cfg.totalSets>1?`Set ${state.cfg.currentSet}/${state.cfg.totalSets} · Leg ${state.cfg.currentLeg}/${state.cfg.totalLegs}`:
      state.cfg.totalLegs>1?`Leg ${state.cfg.currentLeg}/${state.cfg.totalLegs}`:"";
    titleEl.textContent=`${state.cfg.mode}${legInfo?" · "+legInfo:""} · ${t('runde')} ${state.x01.round}`;
  }

  if(_coActive||setup){
    highlightCheckout(state.boardSVG,remaining,co||setup?.path,!!setup);
  } else clearCheckout(state.boardSVG);
  disableBoard(state.boardSVG,!!state.x01.winner||state.x01.bust);

  // ── History table (landscape) ─────────────────────────────────
  renderTurnTableLP();

  // Co-op: shared rest / target / progress replace the per-player X01 parts.
  if(state.cfg.coop&&state.x01.coop) renderCoop(remaining);
  else hideCoopUI();
}

/** Renders the landscape history table. */
export function renderTurnTableLP(){
  const box=document.getElementById("lp-history");
  if(!box) return;
  const maxRounds=Math.max(...state.x01.turnScores.map(a=>a.length),1);
  let html=`<table style="width:100%;border-collapse:collapse;font-size:13px">
    <thead><tr style="background:var(--dart-bg-chip)">
      <th style="padding:5px 8px;color:var(--dart-text-muted);font-size:10px;letter-spacing:1px;text-align:left">${t('wurf')}</th>`;
  state.cfg.players.forEach(p=>{ html+=`<th style="padding:5px 6px;color:var(--dart-text-sec);font-size:10px;letter-spacing:1px" colspan="2">${escapeHtml(p)}</th>`; });
  html+=`</tr></thead><tbody>`;
  let starts=state.cfg.players.map(()=>state.cfg.startScore);
  for(let r=0;r<maxRounds;r++){
    const isCur=r===maxRounds-1&&state.x01.throws.length>0;
    html+=`<tr style="background:${isCur?"#1a1a00":"transparent"};border-bottom:1px solid #222">
      <td style="padding:4px 8px;color:var(--dart-text-muted);font-size:11px">${r+1}</td>`;
    state.cfg.players.forEach((_,i)=>{
      const sc=state.x01.turnScores[i][r];
      const rest=sc!==undefined?starts[i]-sc:null;
      if(sc!==undefined){
        const col=sc>=100?"#6bba8a":sc>=60?"#aaa":sc<10?"#e53935":"#888";
        html+=`<td style="padding:4px 6px;font-family:'Bebas Neue',sans-serif;font-size:16px;color:${col};text-align:center">${sc}</td>
          <td style="padding:4px 6px;color:var(--dart-text-muted);font-size:13px;text-align:center">${rest||0}</td>`;
        starts[i]=rest||0;
      } else {
        html+=`<td style="padding:4px 6px;color:var(--dart-text-sec);text-align:center">—</td><td style="color:var(--dart-text-sec);text-align:center">—</td>`;
      }
    });
    html+=`</tr>`;
  }
  html+=`</tbody></table>`;
  box.innerHTML=html;
  setTimeout(()=>{ box.scrollTop=box.scrollHeight; },30);
}

/**
 * Handles click on the X01 dartboard SVG.
 * @param {PointerEvent} e
 */
export function handleX01Click(e){
  e.preventDefault();
  if(e.pointerType==="mouse"&&e.button!==0) return;
  if(state.x01.winner||state.x01.bust||state.x01.throws.length>=3) return;
  const {x,y}=svgCoords(state.boardSVG,e);
  const hit=hitFromXY(x,y);
  if(!hit) return;
  processX01Hit(hit, x, y);
}

/**
 * Processes a throw (from board tap, voice, or online) and updates game state.
 * @param {{score:number, label:string, miss?:boolean}} hit
 * @param {number|null} svgX
 * @param {number|null} svgY
 */
export function processX01Hit(hit, svgX=null, svgY=null){
  if(state.x01.winner||state.x01.bust||state.x01.throws.length>=3) return;

  state.x01.history.push(x01Snapshot());

  const throwObj={...hit,svgX,svgY,leg:state.cfg.currentLeg||1};

  // PDC checkout attempt: count once per turn when score at turn-start ≤170
  if(state.x01.throws.length===0&&
     state.x01.scores[state.x01.current]<=170&&
     state.x01.scores[state.x01.current]>1&&
     state.x01.scores[state.x01.current]!==25&&
     !state.x01.checkoutAttemptThisTurn){
    state.x01.checkoutAttemptThisTurn=true;
    state.x01.checkoutAttempts[state.x01.current]++;
  }

  state.x01.throws.push(throwObj);
  state.x01.allThrows[state.x01.current].push(throwObj);
  redrawAllHits(state.boardSVG, state.x01.historicThrows[state.x01.current], state.x01.throws);
  try{ x01Hooks.onThrow?.(throwObj); }catch(e){ console.warn("camera hook:", e); }
  if(state.cfg.online && window._pushThrowToRoom) window._pushThrowToRoom(hit);

  if(hit.miss){
    renderX01();
    if(state.x01.throws.length===3){
      const turnScore=state.x01.throws.reduce((s,t)=>s+t.score,0);
      const hitBull=state.x01.throws.some(t=>t.label==="Bull");
      if(turnScore===0){ speakKeyWithCustom("no_score","No Score!"); }
      else { speakScoreWithCustom(turnScore, hitBull); }
      setTimeout(advanceX01, 800);
    }
    return;
  }

  const spent=state.x01.throws.reduce((s,t)=>s+t.score,0);
  const prevSpent=spent-hit.score;
  const prevRemaining=state.x01.scores[state.x01.current]-prevSpent;
  const tent=prevRemaining-hit.score;

  if(prevRemaining<=40&&prevRemaining%2===0&&prevRemaining>1)
    trackDoubleAttempt(state.x01.current, prevRemaining, hit);

  if(tent<0||tent===1){
    state.x01.bust=true;
    if(tent<0) speakKeyWithCustom("bust","Bust!");
    else speakKeyWithCustom("no_score","No Score!");
    renderX01();
    setTimeout(advanceX01, 1500);
    return;
  }
  if(tent===0){
    if(!hit.label.startsWith("D")&&hit.label!=="Bull"){
      state.x01.bust=true;
      speakKeyWithCustom("no_score","No Score!");
      renderX01();
      setTimeout(advanceX01, 1500);
      return;
    }
    state.x01.scores[state.x01.current]=0;
    state.x01.winner=state.x01.current;
    state.x01.checkoutHits[state.x01.current]++;
    const _coScore=state.x01.throws.reduce((s,t)=>s+t.score,0);
    state.x01.checkoutScores[state.x01.current].push(_coScore);
    state.x01.turnScores[state.x01.current].push(_coScore);
    if(state.x01.turnScores[state.x01.current].length>=3&&state.x01.first9[state.x01.current]===null)
      state.x01.first9[state.x01.current]=Math.round(state.x01.turnScores[state.x01.current].reduce((a,b)=>a+b,0)/3*10)/10;
    if(localStorage.getItem("dart_slang_enabled")==="true"){
      if(hit.label==="D1") queueAudio("Madhouse!","el_slang_madhouse_");
      else if(hit.label==="D20") queueAudio("Double Top! Game Shot!","el_slang_double_top_game_shot_");
      else queueAudio("Game Shot!","el_slang_game_shot_");
    }
    handleLegWin(state.x01.current);
    renderX01();
    return;
  }

  const turnScore=state.x01.throws.reduce((s,t)=>s+t.score,0);
  if(state.x01.throws.length===3){
    const hitBull=state.x01.throws.some(t=>t.label==="Bull");
    turnScore===0?speakKeyWithCustom("no_score","No Score!"):speakScoreWithCustom(turnScore,hitBull);
  }

  renderX01();
  if(state.x01.throws.length===3) setTimeout(advanceX01, 800);
}

/**
 * Handles a bouncer button press.
 */
export function handleBouncer(){
  if(!state.x01||state.x01.winner||state.x01.bust||state.x01.throws.length>=3) return;
  const pi=state.x01.current;
  const spent=state.x01.throws.reduce((s,t)=>s+t.score,0);
  const remaining=state.x01.scores[pi]-spent;
  // Full snapshot first: the old {scores,throws,bust}-only entry made Undo
  // right after a bouncer throw (historicLens undefined) and corrupt the turn.
  state.x01.history.push(x01Snapshot());
  if(remaining<=40&&remaining%2===0&&remaining>1)
    trackDoubleAttempt(pi, remaining, {label:"↩",bouncer:true});
  state.x01.bouncers[pi]++;
  state.x01.throws.push({score:0,label:"↩",bouncer:true,miss:false});
  renderX01();
  if(state.x01.throws.length===3){
    // Bouncer contributes 0 to the sum, so this still announces whatever the
    // turn's non-bouncer darts scored — only the bouncer itself stays silent.
    // Without this, a bouncer as the 3rd dart skipped processX01Hit's own
    // announcement entirely (that path never runs for bouncer throws), so the
    // whole turn went unannounced instead of just the bouncer.
    const turnScore=state.x01.throws.reduce((s,t)=>s+t.score,0);
    const hitBull=state.x01.throws.some(t=>t.label==="Bull");
    turnScore===0?speakKeyWithCustom("no_score","No Score!"):speakScoreWithCustom(turnScore,hitBull);
    setTimeout(advanceX01,800);
  }
}

/**
 * Turn-start announcement for player nextIdx: "Player N requires X,
 * Checkout: …" as one sentence (announceRequires() in js/speech.js).
 *
 * Rule per player and leg (2026-11-26):
 *  - first time in checkout range (2–170): requires X + checkout path
 *  - again only when THIS player's rest has changed since it was last said
 *    completely (then with the new path)
 *  - rest unchanged (0 points / bust): NOTHING beyond the visit's own
 *    "No Score!"/"Bust!" — no "Player N", no "requires", no path
 * Only a completely played announcement counts as said: one that was cut
 * off (Undo, stale, TTS off) is said again next time. Undo also takes back
 * announcements made for the undone states (afterUndoAnnouncements()).
 * Co-op: the rest is shared, so the rule applies to the TEAM rest instead of
 * a player's (and no player is named): said once, again only after the shared
 * rest changed. Every new value of the ladder starts fresh.
 * @param {number} nextIdx
 * @param {number} [delay] ms (lets the visit's score call finish first)
 */
export function scheduleNextPlayerAnnounce(nextIdx, delay=1500){
  const x=state.x01;
  if(!x||x.winner!=null) return;
  if(state.cfg.isBot?.[nextIdx]) return;
  const score=x.scores[nextIdx];
  if(!(score>=2&&score<=170)) return;
  const v=x.coop?x.coop.idx:0;
  if(lastAnnouncedScore(nextIdx)===score) return;
  const gen=x.announceGen, h=x.history.length;
  // Co-op: the next player can be up while the same shared rest is still being
  // said (not yet in x.announced) — don't queue it a second time.
  const key=x.coop?`${gen}:${v}:${score}`:null;
  setTimeout(()=>{
    if(state.x01!==x||x.announceGen!==gen||x.winner!=null||x.current!==nextIdx||x.scores[nextIdx]!==score||(x.coop?x.coop.idx:0)!==v) return;
    if(lastAnnouncedScore(nextIdx)===score) return;
    if(key&&x.announcing===key) return;
    if(key) x.announcing=key;
    Promise.resolve(announceRequires(nextIdx,score)).then(r=>{
      if(key&&x.announcing===key) x.announcing=null;
      if(r?.completed&&state.x01===x&&x.announceGen===gen) x.announced.push({i:nextIdx,score,h,v});
    });
  },delay);
}

/** Rest at which player i (co-op: anyone, the rest is shared) was last told "requires …" completely in this leg / co-op value, or null. */
export function lastAnnouncedScore(i){
  const x=state.x01;
  const v=x?.coop?x.coop.idx:0;
  const list=(x?.announced||[]).filter(a=>(x.coop||a.i===i)&&a.v===v);
  return list.length?list[list.length-1].score:null;
}

/**
 * After Undo (state.x01.history already popped): forget announcements that
 * were made for states that no longer exist, invalidate pending timers, and
 * announce the restored turn if it is at its start and not yet said.
 */
export function afterUndoAnnouncements(){
  const x=state.x01;
  x.announceGen=(x.announceGen||0)+1;
  x.announced=(x.announced||[]).filter(a=>a.h<=x.history.length);
  if(x.winner==null&&x.throws.length===0) scheduleNextPlayerAnnounce(x.current,600);
}

/**
 * Undo snapshot of the X01 turn state. Every code path that changes throws or
 * ends a turn (board/keypad, bouncer, voice, bot, advance) pushes this, so the
 * Undo button restores all of it consistently — including the dart counts.
 */
export function x01Snapshot(){
  const x=state.x01;
  return {
    scores:[...x.scores], current:x.current, round:x.round,
    throws:[...x.throws], bust:x.bust,
    historicLens:x.historicThrows.map(a=>a.length),
    lastTurnThrows:x.lastTurnThrows.map(a=>[...a]),
    turnScores:x.turnScores.map(a=>[...a]),
    turnDarts:(x.turnDarts||[]).map(a=>[...a]),
    bouncers:[...(x.bouncers||[])],
    // Co-op: value ladder position, per-value results, checkouts — so Undo
    // also works across a checkout (back to the previous value).
    ...(x.coop?{coop:JSON.parse(JSON.stringify(x.coop))}:{})
  };
}

/** Records how many darts player pi threw in the turn that is ending now. */
export function recordTurnDarts(pi){
  if(state.x01.turnDarts?.[pi]) state.x01.turnDarts[pi].push(state.x01.throws.length);
}

/**
 * Darts player i has thrown in the current leg: completed turns + the turn in
 * progress (the checkout turn stays in throws until the next leg starts).
 * Misses, bouncers and bust darts count; undone darts don't. null if the leg
 * predates turnDarts tracking.
 */
export function legDarts(i){
  const x=state.x01;
  if(!x?.turnDarts?.[i]) return null;
  return x.turnDarts[i].reduce((a,b)=>a+b,0)+(x.current===i?x.throws.length:0);
}

/**
 * Advances to the next player after a turn.
 */
export function advanceX01(){
  const pi=state.x01.current;
  try{ x01Hooks.onTurnEnd?.(); }catch(e){ console.warn("camera hook:", e); }

  state.x01.checkoutAttemptThisTurn=false;

  if(state.x01.bust){
    state.x01.history.push(x01Snapshot());
    recordTurnDarts(pi);
    state.x01.lastTurnThrows[pi]=[...state.x01.throws];
    state.x01.historicThrows[pi].push(...state.x01.throws.filter(t=>t.svgX!=null));
    state.x01.throws=[]; state.x01.bust=false;
    const next=(pi+1)%state.cfg.players.length;
    state.x01.current=next;
    if(next===0) state.x01.round++;
    clearCheckout(state.boardSVG);
    redrawAllHits(state.boardSVG,state.x01.historicThrows[next],[]);
    renderX01();
    scheduleNextPlayerAnnounce(next);
    if(state.cfg.isBot?.[next]) setTimeout(runBotTurn,800);
    return;
  }

  const spent=state.x01.throws.reduce((s,t)=>s+t.score,0);
  state.x01.history.push(x01Snapshot());
  recordTurnDarts(pi);
  state.x01.turnScores[pi].push(spent);
  if(state.x01.turnScores[pi].length>=3&&state.x01.first9[pi]===null)
    state.x01.first9[pi]=Math.round(state.x01.turnScores[pi].reduce((a,b)=>a+b,0)/3*10)/10;
  state.x01.scores[pi]-=spent;
  // Co-op: the rest is shared — every player continues from the new value.
  if(state.cfg.coop) state.x01.scores.fill(state.x01.scores[pi]);
  // pi's remaining score just changed — any still-queued/still-playing
  // "requires N"/checkout-path announcement scheduled for pi's *previous*
  // turn-start score is now factually wrong (e.g. "Daniel requires one
  // hundred and fifty one" playing out after a completed turn already moved
  // him to 81). Cut those off instead of letting them finish.
  invalidateStaleAnnouncements();
  state.x01.lastTurnThrows[pi]=[...state.x01.throws];
  state.x01.historicThrows[pi].push(...state.x01.throws.filter(t=>t.svgX!=null));
  state.x01.throws=[]; state.x01.bust=false;
  clearCheckout(state.boardSVG);
  const next=(pi+1)%state.cfg.players.length;
  state.x01.current=next;
  if(next===0) state.x01.round++;
  redrawAllHits(state.boardSVG,state.x01.historicThrows[next],[]);
  renderX01();
  scheduleNextPlayerAnnounce(next);
  if(state.cfg.isBot?.[next]) setTimeout(runBotTurn,800);
}

/**
 * Builds TV-style stats comparison HTML for the leg/winner overlays.
 * @param {Array} players - stat objects per player
 * @param {string} mode - 'leg' or 'winner'
 * @param {string|null} legLabel - optional overlay title
 * @param {boolean} big - use enlarged sizes (Match tab)
 */
function buildTvStatsHTML(players, mode, legLabel, big=false) {
  if (!players.length) return '';
  const pfx = mode === 'winner' ? 'winner' : 'leg';
  const wrapCls = `tv-overlay-wrap${big?' tv-lg':''}`;

  function avatar(s) {
    const cls = s.isWinner ? ' tv-avatar-winner' : '';
    if (s.photoUrl) return `<img src="${s.photoUrl}" class="tv-avatar-img${cls}">`;
    return `<div class="tv-avatar-init${cls}">${s.displayName.slice(0,2).toUpperCase()}</div>`;
  }

  function statRow(label, v1, v2, dv1, dv2, higherBetter=true) {
    const n1=parseFloat(v1)||0, n2=parseFloat(v2)||0, tot=n1+n2;
    const f1=tot>0?Math.max(3,Math.round(n1/tot*100)):50;
    const f2=Math.max(3,100-f1);
    const p1w=n1!==n2&&(higherBetter?n1>n2:n1<n2);
    const p2w=n1!==n2&&(higherBetter?n2>n1:n2<n1);
    return `<div class="tv-stat-row">
      <div class="tv-val-left${p1w?' tv-val-win':p2w?' tv-val-dim':''}">${dv1??v1}</div>
      <div class="tv-bar-label-col">
        <div class="tv-bar-track">
          <div class="tv-bar-seg${p1w?' tv-bar-gold':p2w?' tv-bar-fade':' tv-bar-neutral'}" style="flex:${f1}"></div>
          <div class="tv-bar-gap"></div>
          <div class="tv-bar-seg${p2w?' tv-bar-gold':p1w?' tv-bar-fade':' tv-bar-neutral'}" style="flex:${f2}"></div>
        </div>
        <div class="tv-stat-label">${label}</div>
      </div>
      <div class="tv-val-right${p2w?' tv-val-win':p1w?' tv-val-dim':''}">${dv2??v2}</div>
    </div>`;
  }

  const hdr = legLabel ? `<div class="tv-leg-label">${legLabel}</div>` : '';

  if (players.length === 1) {
    const s = players[0];
    const coPct = s.coAtt>0 ? `${s.coHit}/${s.coAtt} (${s.coPct}%)` : '—';
    // Solo: darts go next to the WINNER badge (same badge height, same line),
    // so the header and everything below it keep their exact position.
    const dartsBadge = s.darts!=null
      ? `<div class="tv-winner-badge tv-darts-badge" data-darts="${s.dartsDisp}">${s.darts} DARTS${s.dartsAvg!=null?` · Ø ${s.dartsAvg}/LEG`:''}</div>`
      : '';
    return `<div class="${wrapCls}">${hdr}
      <div class="tv-header"><div class="tv-player tv-player-center">
        ${avatar(s)}<div class="tv-pname">${s.displayName}</div>
        ${s.isWinner||dartsBadge?`<div class="tv-badge-row">${s.isWinner?'<div class="tv-winner-badge">WINNER</div>':''}${dartsBadge}</div>`:''}
      </div></div>
      <div class="tv-stats-table">
        <div class="tv-single-row"><span class="tv-single-label">THREE-DART AVERAGE</span><span class="tv-single-val">${s.avg}</span></div>
        <div class="tv-single-row"><span class="tv-single-label">180s</span><span class="tv-single-val">${s.s180}</span></div>
        <div class="tv-single-row"><span class="tv-single-label">140+</span><span class="tv-single-val">${s.s140}</span></div>
        <div class="tv-single-row"><span class="tv-single-label">100+</span><span class="tv-single-val">${s.s100}</span></div>
        <div class="tv-single-row"><span class="tv-single-label">CHECKOUT %</span><span class="tv-single-val">${coPct}</span></div>
        ${s.highCo>0?`<div class="tv-single-row"><span class="tv-single-label">HIGHEST CHECKOUT</span><span class="tv-single-val">${s.highCo}</span></div>`:''}
        ${s.scoreLabel?`<div class="tv-single-row"><span class="tv-single-label">${s.scoreLabel}</span><span class="tv-single-val">${s.score}</span></div>`:''}
      </div>
      ${s.dots?.length?`<div class="tv-boards-row"><div class="tv-board-col"><svg id="${pfx}-scatter-0" class="tv-mini-board"></svg></div></div>`:''}
    </div>`;
  }

  // 2-player TV comparison
  const [p1, p2] = players;
  const co1 = p1.coAtt>0?`${p1.coHit}/${p1.coAtt} (${p1.coPct}%)`:`0/${p1.coAtt||0}`;
  const co2 = p2.coAtt>0?`${p2.coHit}/${p2.coAtt} (${p2.coPct}%)`:`0/${p2.coAtt||0}`;
  const hasHighCo = p1.highCo>0||p2.highCo>0;
  const headerScore = p1.score!=null
    ? `<div class="tv-result-score">${p1.score}<span class="tv-result-sep">:</span>${p2.score}</div><div class="tv-result-label">${p1.scoreLabel||''}</div>`
    : `<div class="tv-result-score">${state.cfg.legWins[p1.idx]}<span class="tv-result-sep">:</span>${state.cfg.legWins[p2.idx]}</div><div class="tv-result-label">LEGS</div>`;
  // Darts thrown sit in the centre column under the score: that column is far
  // shorter than the avatar columns beside it, so the header — and with it the
  // stat table, mini-boards, tabs and leg chips — keeps its exact height.
  const dartsBlock = p1.darts!=null&&p2.darts!=null
    ? `<div class="tv-result-darts" data-left="${p1.dartsDisp}" data-right="${p2.dartsDisp}">
        <div class="tv-result-darts-val">${p1.darts}<span class="tv-result-darts-sep">:</span>${p2.darts}</div>
        <div class="tv-result-label">DARTS</div>
        ${p1.dartsAvg!=null&&p2.dartsAvg!=null?`<div class="tv-result-label tv-result-darts-avg">Ø/LEG ${p1.dartsAvg} : ${p2.dartsAvg}</div>`:''}
      </div>`
    : '';

  return `<div class="${wrapCls}">${hdr}
    <div class="tv-header">
      <div class="tv-player">
        ${avatar(p1)}<div class="tv-pname">${p1.displayName}</div>
        ${p1.isWinner?'<div class="tv-winner-badge">WINNER</div>':'<div class="tv-winner-badge-ph"></div>'}
      </div>
      <div class="tv-result">${headerScore}${dartsBlock}</div>
      <div class="tv-player tv-player-r">
        ${avatar(p2)}<div class="tv-pname">${p2.displayName}</div>
        ${p2.isWinner?'<div class="tv-winner-badge">WINNER</div>':'<div class="tv-winner-badge-ph"></div>'}
      </div>
    </div>
    <div class="tv-stats-table">
      ${statRow('THREE-DART AVERAGE',p1.avg,p2.avg)}
      ${statRow('180s',p1.s180,p2.s180)}
      ${statRow('140+',p1.s140,p2.s140)}
      ${statRow('100+',p1.s100,p2.s100)}
      ${statRow('CHECKOUT %',p1.coPct,p2.coPct,co1,co2)}
      ${hasHighCo?statRow('HIGHEST CHECKOUT',p1.highCo,p2.highCo,p1.highCo||'—',p2.highCo||'—'):''}
      ${p1.scoreLabel?statRow(p1.scoreLabel,p1.score,p2.score):''}
    </div>
    <div class="tv-boards-row">
      <div class="tv-board-col"><svg id="${pfx}-scatter-0" class="tv-mini-board"></svg><div class="tv-board-name">${p1.displayName}</div></div>
      <div class="tv-board-col"><svg id="${pfx}-scatter-1" class="tv-mini-board"></svg><div class="tv-board-name">${p2.displayName}</div></div>
    </div>
  </div>`;
}

/**
 * Handles leg win, set win, and match win logic.
 * @param {number} winnerIdx
 */
export function handleLegWin(winnerIdx){
  // Co-op: a checkout ends the current VALUE, not a leg (no X01 save/overlay).
  if(state.cfg.coop&&state.x01.coop){ coopOnCheckout(winnerIdx); return; }
  state.cfg.legWins[winnerIdx]++;
  const name=state.cfg.players[winnerIdx];
  // PDC: leg starter strictly alternates regardless of winner
  state.cfg.nextLegStarter=((state.cfg.currentLegStarter||0)+1)%state.cfg.players.length;

  // Snapshot this leg's per-player breakdown (independent of accumulated match
  // totals) so the match-end summary can let the user drill back into any
  // individual leg later instead of only ever seeing the combined total.
  if(!state.cfg.legStatsHistory) state.cfg.legStatsHistory=[];
  state.cfg.legStatsHistory.push({
    legNumber: state.cfg.currentLeg,
    setNumber: state.cfg.currentSet||1,
    label: state.cfg.totalSets>1?`Set ${state.cfg.currentSet} · Leg ${state.cfg.currentLeg}`:`Leg ${state.cfg.currentLeg}`,
    winnerIdx,
    turnScores: state.cfg.players.map((_,i)=>[...(state.x01.turnScores[i]||[])]),
    checkoutAttempts: state.cfg.players.map((_,i)=>state.x01.checkoutAttempts?.[i]||0),
    checkoutHits: state.cfg.players.map((_,i)=>state.x01.checkoutHits?.[i]||0),
    checkoutScores: state.cfg.players.map((_,i)=>[...(state.x01.checkoutScores?.[i]||[])]),
    darts: state.cfg.players.map((_,i)=>legDarts(i)),
    throws: state.cfg.players.map((_,i)=>[
      ...state.x01.historicThrows[i].filter(t=>t.svgX!=null),
      ...(state.x01.current===i?state.x01.throws.filter(t=>t.svgX!=null):[])
    ])
  });

  if(window._saveGameToFirebase) window._saveGameToFirebase(winnerIdx);

  if(state.cfg.legWins[winnerIdx]>=state.cfg.legsToWin){
    state.cfg.setWins[winnerIdx]++;

    if(state.cfg.setWins[winnerIdx]>=state.cfg.setsToWin){
      showWinner(name, state.x01.round);
      return;
    }

    document.getElementById("set-label").textContent=`SET ${state.cfg.currentSet} GEWONNEN!`;
    document.getElementById("set-winner-name").textContent=name;
    const setScoreHtml=state.cfg.players.map((p,i)=>
      `${escapeHtml(p)}: <strong>${state.cfg.setWins[i]}</strong>`).join(" &nbsp;|&nbsp; ");
    document.getElementById("set-score-display").innerHTML=setScoreHtml;
    document.getElementById("set-to-win").textContent=
      t('noch_sets_zum_sieg').replace('{n}',state.cfg.setsToWin-state.cfg.setWins[winnerIdx]);
    document.getElementById("set-overlay").classList.add("visible");
    return;
  }

  const legNum=state.cfg.currentLeg;
  const _legLabel=state.cfg.totalSets>1
    ?`SET ${state.cfg.currentSet} · LEG ${legNum} WON!`
    :`LEG ${legNum} WON!`;

  showWinner(name, state.x01.round, true, _legLabel);
}

/** Dynamically sizes dartboards to fill remaining scroll space for any result overlay. */
function resizeWinnerBoards(overlayId='winner-overlay'){
  const isLegOv=overlayId==='leg-overlay';
  const overlay=document.getElementById(overlayId);
  if(!overlay||!overlay.classList.contains('visible')) return;
  const scroll=overlay.querySelector(`#${isLegOv?'leg-tab-match':'winner-tab-match'} > .winner-tab-scroll`);
  if(!scroll) return;
  const summary=overlay.querySelector(`#${isLegOv?'leg-stats-summary':'winner-summary'}`);
  const boardsRow=summary?.querySelector('.tv-boards-row');
  if(!boardsRow) return;
  const scrollH=scroll.clientHeight;
  const scrollW=scroll.clientWidth;
  const headerH=summary?.querySelector('.tv-header')?.offsetHeight||0;
  const statsH=summary?.querySelector('.tv-stats-table')?.offsetHeight||0;
  const legH=summary?.querySelector('.tv-leg-label')?.offsetHeight||0;
  const selectorEl=overlay.querySelector('#winner-leg-selector');
  const selectorH=(selectorEl&&selectorEl.style.display!=='none')?selectorEl.offsetHeight:0;
  const availH=scrollH-22-headerH-statsH-legH-selectorH-50;
  const n=boardsRow.querySelectorAll('.tv-mini-board').length||1;
  const availW=(scrollW-32-20*(n-1))/n;
  // Floor matches the CSS var(--winner-board-size, 140px) fallback — that 140px
  // was always the accepted baseline size. Boards with lots of stat rows above
  // them (e.g. MATCH tab with the leg-selector chip bar) can otherwise compute
  // an availH well under 140, shrinking the board far more than the layout
  // actually needs while leaving the row's width mostly empty. .winner-tab-scroll
  // already scrolls (overflow-y:auto), so a modest bit of scroll on cramped
  // screens is the accepted trade-off for never going below the baseline size.
  const size=Math.max(140,Math.min(Math.floor(availH),Math.floor(availW)));
  overlay.style.setProperty('--winner-board-size',`${size}px`);
}
window.addEventListener('resize',()=>{
  resizeWinnerBoards('winner-overlay');
  resizeWinnerBoards('leg-overlay');
});

const _toMiniDot=t=>({x:t.svgX,y:t.svgY,v:2,miss:t.miss,label:t.label});

/**
 * Builds the per-player stat objects (avg, 180s, checkout%, scatter dots, ...)
 * consumed by buildTvStatsHTML, from raw turn/checkout/throw data. Shared by
 * the live leg overlay, the match-total view, and drilling into any
 * individual leg's history after the match has ended.
 * @param {Array<{turns:number[],coAtt:number,coHit:number,allCheckouts:number[],dots:object[]}>} perPlayer
 * @param {number} winnerIdx
 * @param {boolean} withMatchScore include SETS/LEGS WON row (match-total view only)
 */
function buildPlayerStats(perPlayer, winnerIdx, withMatchScore=false){
  return state.cfg.players.map((p,i)=>{
    if(state.cfg.isBot?.[i]) return null;
    const {turns,coAtt,coHit,allCheckouts,dots,darts=null,dartsLegs=1}=perPlayer[i];
    if(!turns.length) return null;
    const avg=Math.round(turns.reduce((a,b)=>a+b,0)/turns.length*10)/10;
    const s180=turns.filter(v=>v===180).length;
    const s140=turns.filter(v=>v>=140&&v<180).length;
    const s100=turns.filter(v=>v>=100&&v<140).length;
    const coPct=coAtt>0?Math.round(coHit/coAtt*100):0;
    const highCo=allCheckouts.length?Math.max(...allCheckouts):0;
    const pid=state.cfg.playerIds?.[i];
    const playerObj=state.allPlayers?.find(pl=>pl.id===pid);
    const displayName=escapeHtml(playerObj?.nickname||p);
    const photoUrl=playerObj?.photoUrl||null;
    const isWinner=i===winnerIdx;
    let score=null, scoreLabel=null;
    if(withMatchScore){
      if(state.cfg.totalSets>1){ score=state.cfg.setWins[i]; scoreLabel='SETS WON'; }
      else if(state.cfg.totalLegs>1){ score=state.cfg.legWins[i]; scoreLabel='LEGS WON'; }
    }
    // Match total over >1 leg: "total (Ø per leg)"; a single leg: just the count.
    const dartsAvg=darts!=null&&dartsLegs>1?Math.round(darts/dartsLegs*10)/10:null;
    const dartsDisp=darts==null?null:dartsAvg!=null?`${darts} (Ø ${dartsAvg})`:`${darts}`;
    return {avg,s180,s140,s100,coAtt,coHit,coPct,highCo,displayName,photoUrl,isWinner,idx:i,dots,score,scoreLabel,darts,dartsAvg,dartsDisp};
  }).filter(Boolean);
}

/** Renders a computed humanStats array into the given summary element + mini-boards. */
function renderStatsSummary(sumEl, pfx, legLabel, humanStats, overlayId){
  if(!humanStats.length){
    sumEl.style.display='none';
    return;
  }
  sumEl.innerHTML=buildTvStatsHTML(humanStats,pfx,legLabel,true);
  sumEl.style.display='block';
  requestAnimationFrame(()=>{
    humanStats.forEach((s,si)=>{
      const svgEl=document.getElementById(`${pfx}-scatter-${si}`);
      if(svgEl) drawMiniBoard(svgEl,s.dots,12);
    });
    resizeWinnerBoards(overlayId);
  });
}

/** Total darts over all finished legs (legStatsHistory) + Ø per leg; {} if any leg lacks the count. */
function _matchDarts(i){
  const legs=state.cfg.legStatsHistory||[];
  if(!legs.length||legs.some(l=>l.darts?.[i]==null)) return {};
  return {darts:legs.reduce((a,l)=>a+l.darts[i],0), dartsLegs:legs.length};
}

/** Builds the {turns,coAtt,coHit,allCheckouts,dots} array for the combined match total (all legs so far). */
function _matchTotalPerPlayer(){
  return state.cfg.players.map((_,i)=>({
    turns: [...(state.cfg.accumulated?.turnScores?.[i]||[]),...(state.x01.turnScores[i]||[])],
    coAtt: (state.cfg.accumulated?.checkoutAttempts?.[i]||0)+(state.x01.checkoutAttempts?.[i]||0),
    coHit: (state.cfg.accumulated?.checkoutHits?.[i]||0)+(state.x01.checkoutHits?.[i]||0),
    allCheckouts: [...(state.cfg.accumulated?.checkoutScores?.[i]||[]),...(state.x01.checkoutScores?.[i]||[])],
    ..._matchDarts(i),
    dots: [
      ...(state.cfg.accumulated?.historicThrows?.[i]||[]).map(_toMiniDot),
      ...state.x01.historicThrows[i].filter(t=>t.svgX!=null).map(_toMiniDot),
      ...(state.x01.current===i?state.x01.throws.filter(t=>t.svgX!=null).map(_toMiniDot):[])
    ]
  }));
}

/**
 * Re-renders the match-summary panel for either the combined total (legIdx=null)
 * or one specific leg from state.cfg.legStatsHistory.
 * @param {number|null} legIdx
 * @param {number} matchWinnerIdx
 */
function _renderWinnerLegView(legIdx, matchWinnerIdx){
  const sumEl=document.getElementById('winner-summary');
  if(!sumEl) return;
  if(state.cfg.mode==="Cricket"){ _renderCricketSummary(sumEl,legIdx,null); return; }
  if(legIdx===null){
    renderStatsSummary(sumEl,'winner',null,buildPlayerStats(_matchTotalPerPlayer(),matchWinnerIdx,true),'winner-overlay');
    return;
  }
  const leg=state.cfg.legStatsHistory?.[legIdx];
  if(!leg) return;
  const perPlayer=state.cfg.players.map((_,i)=>({
    turns: leg.turnScores[i]||[],
    coAtt: leg.checkoutAttempts[i]||0,
    coHit: leg.checkoutHits[i]||0,
    allCheckouts: leg.checkoutScores[i]||[],
    darts: leg.darts?.[i]??null,
    dots: (leg.throws[i]||[]).map(_toMiniDot)
  }));
  renderStatsSummary(sumEl,'winner',leg.label,buildPlayerStats(perPlayer,leg.winnerIdx),'winner-overlay');
}

/** Leg table of the finished match (js/legStats.js) — same numbers as the LEG n chips. */
function _renderWinnerLegTable(){
  const sumEl=document.getElementById('winner-summary');
  if(!sumEl) return;
  sumEl.innerHTML=state.cfg.mode==="Cricket"
    ?`<div class="leg-stats" data-overlay-leg-table>${renderCricketLegTable(cricketRowsFromHistory(state.cfg.legStatsHistory,state.cfg.players))}</div>`
    :`<div class="leg-stats" data-overlay-leg-table>${renderLegTable(legRowsFromHistory(state.cfg.legStatsHistory,state.cfg.players))}</div>`;
  sumEl.style.display='block';
}

/**
 * Cricket result panel (leg overlay, match overlay TOTAL / LEG n chips): per
 * player MPR (= cricketAvgMarks formula), points, legs won; rounds and time.
 * legIdx null = whole match (MPR over all visits of all legs, rounds/time summed).
 * Same source as the leg table: state.cfg.legStatsHistory.
 */
function _renderCricketSummary(sumEl, legIdx, title){
  const hist=state.cfg.legStatsHistory||[];
  const legs=legIdx==null?hist:[hist[legIdx]].filter(Boolean);
  if(!legs.length){ sumEl.style.display='none'; return; }
  const names=state.cfg.players;
  const round1=v=>Math.round(v*10)/10;
  const winnerIdx=legIdx==null?names.findIndex((_,i)=>(state.cfg.legWins?.[i]||0)>=(state.cfg.legsToWin||1)):legs[0].winnerIdx;
  const mpr=names.map((_,i)=>{ const tr=legs.flatMap(l=>l.turnScores?.[i]||[]); return tr.length?round1(tr.reduce((a,b)=>a+b,0)/tr.length):0; });
  const points=legIdx==null?null:names.map((_,i)=>legs[0].points?.[i]??null);
  const rounds=legs.reduce((a,l)=>a+(l.rounds||0),0);
  const dur=legs.reduce((a,l)=>a+(l.durationSec||0),0);
  const cells=(vals,k)=>vals.map((v,i)=>`<td class="${i===winnerIdx?"lt-win":""}" data-v="${v??""}">${v??"—"}</td>`).join("");
  const span=names.length;
  const legsScore=names.map((_,i)=>state.cfg.legWins?.[i]||0).join(" : ");
  sumEl.innerHTML=`<div class="leg-stats cr-summary" data-cr-summary="${legIdx==null?"total":legIdx}">
    ${title?`<div class="tv-leg-label">${escapeHtml(title)}</div>`:""}
    <div class="cr-sum-winner">${winnerIdx>=0?escapeHtml(names[winnerIdx]):""}</div>
    ${state.cfg.totalLegs>1?`<div class="cr-sum-legs" data-legs="${legsScore}">${names.map(escapeHtml).join(" · ")} — ${legsScore}</div>`:""}
    <div class="lt-wrap"><table class="leg-table">
      <thead><tr><th>${legIdx==null?"TOTAL":escapeHtml(legs[0].label.toUpperCase())}</th>${names.map((n,i)=>`<th class="lt-pname${i===winnerIdx?" lt-win":""}">${escapeHtml(n)}</th>`).join("")}</tr></thead>
      <tbody>
        <tr data-k="mpr"><td class="lt-label">${t('lt_mpr')}</td>${cells(mpr)}</tr>
        ${points?`<tr data-k="points"><td class="lt-label">${t('lt_punkte')}</td>${cells(points)}</tr>`:""}
        ${state.cfg.totalLegs>1?`<tr data-k="legs"><td class="lt-label">${t('cr_legs_gewonnen')}</td>${cells(names.map((_,i)=>state.cfg.legWins?.[i]||0))}</tr>`:""}
        <tr data-k="rounds"><td class="lt-label">${t('lt_runden')}</td><td colspan="${span}" data-v="${rounds}">${rounds}</td></tr>
        <tr data-k="time"><td class="lt-label">${t('lt_dauer')}</td><td colspan="${span}" data-v="${dur}">${fmtDuration(dur)}</td></tr>
      </tbody></table></div>
  </div>`;
  sumEl.style.display='block';
}

/** Builds the TOTAL / LEG 1 / LEG 2 ... chip row on the final match overlay (only when >1 leg was played). */
function _buildLegSelector(matchWinnerIdx){
  const bar=document.getElementById("winner-leg-selector");
  if(!bar) return;
  const history=state.cfg.legStatsHistory||[];
  if(history.length<=1){ bar.style.display='none'; bar.innerHTML=''; return; }
  const GOLD='#D4AF37';
  const chipStyle=active=>`padding:6px 14px;border-radius:20px;border:2px solid ${active?GOLD:'var(--dart-border)'};background:${active?'rgba(212,175,55,0.12)':'var(--dart-bg-card)'};cursor:pointer;font-size:11px;font-weight:700;letter-spacing:.5px;color:${active?GOLD:'var(--dart-text-sec)'}`;
  const chips=[{leg:'',label:'TOTAL'},...history.map((h,i)=>({leg:String(i),label:h.label.toUpperCase()}))];
  bar.style.display='flex';
  // The leg table sits next to the chips but is its own button class, so the
  // chip row (TOTAL + one per leg) keeps its meaning for code/tests counting it.
  bar.innerHTML=chips.map((c,ci)=>`<button type="button" class="winner-leg-chip" data-leg="${c.leg}" style="${chipStyle(ci===0)}">${escapeHtml(c.label)}</button>`).join('')
    +`<button type="button" class="winner-leg-table-btn" style="${chipStyle(false)}">${escapeHtml(t('lt_tabelle_chip'))}</button>`;
  const all=()=>bar.querySelectorAll('.winner-leg-chip,.winner-leg-table-btn');
  bar.querySelector('.winner-leg-table-btn').addEventListener('click',e=>{
    all().forEach(b=>b.setAttribute('style',chipStyle(false)));
    e.currentTarget.setAttribute('style',chipStyle(true));
    _renderWinnerLegTable();
  });
  bar.querySelectorAll('.winner-leg-chip').forEach(btn=>{
    btn.addEventListener('click',()=>{
      all().forEach(b=>b.setAttribute('style',chipStyle(false)));
      btn.setAttribute('style',chipStyle(true));
      const legIdx=btn.dataset.leg===''?null:parseInt(btn.dataset.leg);
      _renderWinnerLegView(legIdx, matchWinnerIdx);
    });
  });
}

/**
 * Shows the result overlay — shared by leg wins and the final match win.
 * @param {string} name  winner's display name
 * @param {number} round current round number
 * @param {boolean} isLeg  true = between-leg screen, false = final match winner
 * @param {string|null} legLabel  header label for leg screens (e.g. "LEG 2 WON!")
 */
export function showWinner(name, round, isLeg=false, legLabel=null){
  // By index, not by name: two players may share a name.
  const winnerIdx=(state.cfg.mode==="Cricket"?state.cr.winner:isPartyMode(state.cfg.mode)?state.pg.winner:state.x01.winner)??state.cfg.players.indexOf(name);
  const sumEl=document.getElementById(isLeg?'leg-stats-summary':'winner-summary');
  const legSelectorBar=document.getElementById("winner-leg-selector");

  if(sumEl&&state.cfg.mode!=="Cricket"&&!isPartyMode(state.cfg.mode)&&state.x01.turnScores){
    if(isLeg){
      const perPlayer=state.cfg.players.map((_,i)=>({
        turns: state.x01.turnScores[i]||[],
        coAtt: state.x01.checkoutAttempts[i]||0,
        coHit: state.x01.checkoutHits[i]||0,
        allCheckouts: state.x01.checkoutScores?.[i]||[],
        darts: legDarts(i),
        dots: [
          ...state.x01.historicThrows[i].filter(t=>t.svgX!=null).map(_toMiniDot),
          ...(state.x01.current===i?state.x01.throws.filter(t=>t.svgX!=null).map(_toMiniDot):[])
        ]
      }));
      renderStatsSummary(sumEl,'leg',legLabel,buildPlayerStats(perPlayer,winnerIdx),'leg-overlay');
    } else {
      renderStatsSummary(sumEl,'winner',null,buildPlayerStats(_matchTotalPerPlayer(),state.x01.winner,true),'winner-overlay');
      _buildLegSelector(state.x01.winner);
    }
  } else if(sumEl&&state.cfg.mode==="Cricket"&&(isLeg||(state.cfg.legStatsHistory||[]).length>1)){
    // Cricket over several legs: leg summary between legs; TOTAL / LEG n chips
    // + leg table at the end. A 1-leg game keeps the old (empty) panel.
    const hist=state.cfg.legStatsHistory||[];
    if(isLeg) _renderCricketSummary(sumEl,hist.length-1,legLabel);
    else { _renderCricketSummary(sumEl,null,null); _buildLegSelector(winnerIdx); }
  } else if(sumEl){
    // Cricket (and any other non-X01 mode) has no X01 turnScores to summarize —
    // hide the panel instead of leaving a previous X01 game's stats on screen.
    sumEl.style.display='none';
    if(!isLeg&&legSelectorBar){ legSelectorBar.style.display='none'; legSelectorBar.innerHTML=''; }
  }

  document.getElementById(isLeg?'leg-overlay':'winner-overlay').classList.add("visible");

  if(!isLeg){
    document.getElementById("winner-tab-match")?.classList.remove("winner-tab-hidden");
    document.getElementById("winner-tab-analysis")?.classList.add("winner-tab-hidden");
    document.getElementById("tab-btn-match")?.classList.add("winner-tab-active");
    document.getElementById("tab-btn-analysis")?.classList.remove("winner-tab-active");
    if(window._updateCoachLimitDisplay) window._updateCoachLimitDisplay();
    if(window._buildCoachPlayerSelector) window._buildCoachPlayerSelector(winnerIdx);
    if(window._buildCoachLegSelector) window._buildCoachLegSelector();
  } else {
    // Always reopen a fresh leg-win overlay on its MATCH tab, and clear any
    // leftover analysis text from a previously-viewed leg so it doesn't look
    // like it belongs to this one.
    document.getElementById("leg-tab-match")?.classList.remove("winner-tab-hidden");
    document.getElementById("leg-tab-analysis")?.classList.add("winner-tab-hidden");
    document.getElementById("tab-btn-leg-match")?.classList.add("winner-tab-active");
    document.getElementById("tab-btn-leg-analysis")?.classList.remove("winner-tab-active");
    if(window._buildCoachLegPlayerSelector) window._buildCoachLegPlayerSelector(winnerIdx);
  }
}

/**
 * Tracks double field attempt/hit statistics.
 * @param {number} playerIdx
 * @param {number} remaining
 * @param {{label:string, score:number}} hit
 */
export function trackDoubleAttempt(playerIdx, remaining, hit){
  if(remaining<=0||remaining>40||remaining%2!==0) return;
  const targetDouble=remaining/2;
  const key=`D${targetDouble}`;
  if(!state.x01.doubleStats[playerIdx][key])
    state.x01.doubleStats[playerIdx][key]={att:0,hit:0};
  state.x01.doubleStats[playerIdx][key].att++;
  if(hit.score===remaining&&(hit.label===`D${targetDouble}`||hit.label==="Bull"))
    state.x01.doubleStats[playerIdx][key].hit++;
}

/**
 * Gets double stats formatted for coach analysis.
 * @param {number} playerIdx
 * @returns {Array|null}
 */
export function getDoubleStatsForCoach(playerIdx){
  const ds=state.x01.doubleStats[playerIdx];
  if(!Object.keys(ds).length) return null;
  const entries=Object.entries(ds)
    .map(([k,v])=>({field:k,att:v.att,hit:v.hit,pct:v.att>0?Math.round(v.hit/v.att*100):0}))
    .filter(e=>e.att>=2)
    .sort((a,b)=>b.att-a.att);
  return entries;
}

// ── Target Practice ────────────────────────────────────────────────
const SECTORS_TP=[20,1,18,4,13,6,10,15,2,17,3,19,7,16,8,11,14,9,12,5];

/**
 * Calculates distance score between a target label and actual hit.
 * Returns 0 for exact hit, higher for further away.
 */
export function calcTargetDistance(targetLabel, actualHit){
  if(targetLabel===actualHit.label) return 0;
  const tNum=parseInt(targetLabel.replace(/[TDS]/,""))||0;
  const aNum=parseInt(actualHit.label.replace(/[TDS]/,""))||0;
  if(tNum===aNum){
    const tRing=targetLabel.startsWith("T")?2:targetLabel.startsWith("D")?1:0;
    const aRing=actualHit.label.startsWith("T")?2:actualHit.label.startsWith("D")?1:0;
    return Math.abs(tRing-aRing)*10;
  }
  const tIdx=SECTORS_TP.indexOf(tNum);
  const aIdx=SECTORS_TP.indexOf(aNum);
  if(tIdx<0||aIdx<0) return 100;
  const diff=Math.abs(tIdx-aIdx);
  return Math.min(diff,20-diff)*15+30;
}

/**
 * Shows or hides the target practice overlay before a throw.
 * @param {boolean} show
 */
export function showTargetOverlay(show){
  let overlay=document.getElementById("target-practice-overlay");
  if(!overlay){
    overlay=document.createElement("div");
    overlay.id="target-practice-overlay";
    overlay.style.cssText="position:fixed;inset:0;background:rgba(0,0,0,0.85);z-index:1000;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:16px";
    overlay.innerHTML=`
      <div style="font-family:'Bebas Neue',sans-serif;font-size:24px;letter-spacing:3px;color:var(--dart-gold)">ZIEL-TRAINING</div>
      <div style="font-size:16px;color:var(--dart-text-sec)">Was willst du treffen?</div>
      <div id="tp-target-btns" style="display:flex;flex-wrap:wrap;gap:8px;justify-content:center;max-width:320px"></div>
      <button id="tp-custom-btn" style="padding:8px 18px;background:var(--dart-bg-chip);border:1px solid var(--dart-border-alt);color:var(--dart-text-sec);border-radius:8px;font-size:13px;cursor:pointer">Eigenes ▼</button>
      <div id="tp-custom-row" style="display:none;gap:8px">
        <input id="tp-custom-input" placeholder="z.B. T20" style="padding:8px;background:var(--dart-bg-chip);border:1px solid var(--dart-border-alt);color:var(--dart-text);border-radius:8px;width:80px;font-size:15px;text-align:center"/>
        <button id="tp-custom-ok" style="padding:8px 14px;background:var(--dart-gold);border:none;border-radius:8px;font-size:14px;font-weight:600;cursor:pointer">OK</button>
      </div>`;
    document.body.appendChild(overlay);

    const quickTargets=["T20","T19","T18","D20","D16","D10","Bull","S20","S19"];
    const btnWrap=overlay.querySelector("#tp-target-btns");
    quickTargets.forEach(t=>{
      const b=document.createElement("button");
      b.style.cssText="padding:10px 14px;background:var(--dart-bg-chip);border:2px solid var(--dart-border);color:var(--dart-text);border-radius:8px;font-family:'Bebas Neue',sans-serif;font-size:16px;cursor:pointer";
      b.textContent=t;
      b.addEventListener("click",()=>{ setTargetAndHide(t); });
      btnWrap.appendChild(b);
    });

    overlay.querySelector("#tp-custom-btn").addEventListener("click",()=>{
      overlay.querySelector("#tp-custom-row").style.display="flex";
    });
    overlay.querySelector("#tp-custom-ok").addEventListener("click",()=>{
      const val=overlay.querySelector("#tp-custom-input").value.trim().toUpperCase();
      if(val) setTargetAndHide(val);
    });
  }
  overlay.style.display=show?"flex":"none";
}

function setTargetAndHide(targetLabel){
  if(state.x01) state.x01.currentTarget=targetLabel;
  showTargetOverlay(false);
  disableBoard(state.boardSVG, false);
}

/**
 * Shows target practice feedback after a throw.
 */
export function showTargetFeedback(targetLabel, hit){
  if(!targetLabel) return;
  const dist=calcTargetDistance(targetLabel, hit);
  const msg=dist===0?t('target_perfekt'):
    dist<=10?t('target_richtiges_segment'):
    dist<=30?t('target_benachbart'):
    t('target_weit_daneben');
  const el=document.getElementById("target-feedback-toast");
  if(el){
    el.textContent=`${msg} (${t('ziel')} ${targetLabel} → ${hit.label})`;
    el.style.display="";
    clearTimeout(el._t);
    el._t=setTimeout(()=>{ el.style.display="none"; }, 2000);
  }
}
