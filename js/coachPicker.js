/**
 * coachPicker.js — "which player is analysed?" picker of the result overlays
 * (match end and leg end). Players are addressed by their index in
 * state.cfg.players (names may repeat); bots are never offered. The highlighted
 * button and `index` are always the same player.
 */
import { state } from './state.js';
import { escapeHtml, playerBadge } from './util.js';

const GOLD = '#D4AF37';
const btnStyle = active => `display:flex;flex-direction:column;align-items:center;gap:6px;padding:10px 16px 8px;border-radius:12px;border:2px solid ${active?GOLD:'var(--dart-border)'};background:${active?'rgba(212,175,55,0.12)':'var(--dart-bg-card)'};cursor:pointer;font-size:12px;font-weight:700;color:${active?GOLD:'var(--dart-text-sec)'};min-width:140px;`;

/** Indexes of the human players of the current game. */
function humanIdxs(){
  return (state.cfg.players||[]).map((_,i)=>i).filter(i=>!state.cfg.isBot?.[i]);
}

/**
 * @param {string} selId   wrapper (hidden with fewer than two humans)
 * @param {string} btnsId  button row
 * @param {(idx:number)=>void} onSelect  after build() and after every switch
 */
export function createCoachPicker(selId, btnsId, onSelect){
  let index=0, busy=0, generation=0;
  const buttons=()=>[...(document.getElementById(btnsId)?.querySelectorAll("button")||[])];
  const paint=()=>buttons().forEach(b=>{
    const active=Number(b.dataset.idx)===index;
    b.style.cssText=btnStyle(active);
    b.setAttribute("aria-pressed",String(active));
    b.disabled=busy>0;
    if(busy>0&&!active) b.style.opacity="0.4";
  });
  const select=i=>{ index=i; paint(); onSelect?.(i); };

  return {
    get index(){ return index; },

    /** Rebuilds for a new result screen. Default: the winner if human, else the first human. */
    build(winnerIdx){
      generation++; busy=0;
      const humans=humanIdxs();
      index=humans.includes(winnerIdx)?winnerIdx:(humans[0]??0);
      const sel=document.getElementById(selId), row=document.getElementById(btnsId);
      if(!sel||!row) return;
      row.innerHTML="";
      sel.style.display=humans.length>1?"":"none";
      if(humans.length>1) humans.forEach(i=>{
        const name=state.cfg.players[i];
        const pid=state.cfg.playerIds?.[i]||null;
        const photoUrl=pid?state.allPlayers?.find(p=>p.id===pid)?.photoUrl:null;
        const avatar=photoUrl
          ?`<img src="${encodeURI(photoUrl)}" style="width:180px;height:180px;border-radius:18px;object-fit:cover;flex-shrink:0">`
          :`<span style="width:180px;height:180px;border-radius:18px;background:#1C1C21;display:inline-flex;align-items:center;justify-content:center;font-family:'Bebas Neue',sans-serif;font-size:64px;color:#9A9AA2;flex-shrink:0">${escapeHtml(name.slice(0,2).toUpperCase())}</span>`;
        // Same name twice: the P1/P2 badge (throwing order) tells them apart.
        const badge=humans.some(j=>j!==i&&state.cfg.players[j]===name)?playerBadge(i):"";
        const btn=document.createElement("button");
        btn.type="button";
        btn.dataset.idx=String(i);
        btn.innerHTML=`${avatar}<span>${badge}${escapeHtml(name)}</span>`;
        btn.addEventListener("click",()=>{ if(i!==index) select(i); });
        row.appendChild(btn);
      });
      paint();
      onSelect?.(index);
    },

    /**
     * Freezes the choice while an analysis runs, so the highlight can't move
     * away from the player being analysed. `current()` is false once another
     * result screen has been built.
     */
    lock(){
      const gen=generation;
      busy++; paint();
      return {
        current:()=>gen===generation,
        release(){ if(gen!==generation) return; busy--; paint(); },
      };
    },
  };
}
