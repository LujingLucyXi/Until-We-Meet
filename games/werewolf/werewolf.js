const $ = (s) => document.querySelector(s);
const screen = $('#screen');
const KEY = 'glomere-werewolf-session-v1';
let lang = localStorage.getItem('glomere-lang') || (navigator.language?.startsWith('zh') ? 'zh' : 'en');
let session = null;
let state = null;
let errorText = '';
let lastState = '';
let refreshTimer;
let busy = false;

const copy = {
  zh: {
    title:'狼人杀', sub:'和朋友一起推理。身份、夜晚行动与投票由服务器裁定。', name:'你的昵称', create:'创建房间', join:'加入房间', code:'房间码', connect:'加入', back:'返回游戏大厅', switch:'English', lobby:'等待玩家', ready:'准备好了', unready:'取消准备', start:'开始游戏', host:'房主', you:'你', alive:'存活', dead:'出局', seats:'玩家', share:'分享房间码', min:'至少需要 6 位玩家；其他玩家都准备好后房主即可开始。', wait:'等待其他人行动…', town:'好人阵营获胜', wolves:'狼人阵营获胜', over:'游戏结束', day:'第 {n} 天', phase:{lobby:'等待加入',wolves:'夜晚 · 狼人行动',seer:'夜晚 · 预言家查验',witch:'夜晚 · 女巫行动',discussion:'白天 · 讨论',vote:'白天 · 投票',finished:'游戏结束'}, role:{werewolf:'狼人',seer:'预言家',witch:'女巫',villager:'村民'}, desc:{werewolf:'夜晚和同伴选择一位玩家袭击。',seer:'每晚查验一位玩家的阵营。',witch:'拥有一瓶解药和一瓶毒药，每瓶整局限用一次。',villager:'白天讨论并投票找出所有狼人。'}, wolves:'你的狼人同伴', lastVision:'上次查验', isWolf:'狼人', notWolf:'好人', target:'选择目标', attack:'袭击', inspect:'查验', heal:'使用解药', poison:'使用毒药', skip:'今晚不使用药剂', nightTarget:'今晚被袭击的玩家', vote:'投票放逐', abstain:'弃票', openVote:'结束讨论，开始投票', discussion:'自由讨论', chatPlaceholder:'写一条消息…', send:'发送', noDeath:'昨夜平安无事。', death:'昨夜有人遇害。', eliminated:'投票放逐', quiet:'昨夜平安无事。', nightfall:'天亮了。', error:'暂时无法连接。请确认 Supabase 数据库迁移已应用。', leave:'离开房间', room:'房间', progress:'本阶段已提交', result:'身份揭晓', waiting:'还没有消息。', copy:'复制', copied:'已复制', return:'回到 Glomere Games'
  },
  en: {
    title:'Werewolf', sub:'Find the pack together. The server deals roles and resolves every action.', name:'Your nickname', create:'Create room', join:'Join a room', code:'Room code', connect:'Join', back:'Game lobby', switch:'中文', lobby:'Waiting for players', ready:'I’m ready', unready:'Not ready', start:'Start game', host:'Host', you:'You', alive:'Alive', dead:'Out', seats:'Players', share:'Share room code', min:'At least 6 players. The host can start when everyone else is ready.', wait:'Waiting for actions…', town:'Town wins', wolves:'Werewolves win', over:'Game over', day:'Day {n}', phase:{lobby:'Waiting for players',wolves:'Night · Werewolves',seer:'Night · Seer',witch:'Night · Witch',discussion:'Day · Discussion',vote:'Day · Vote',finished:'Game over'}, role:{werewolf:'Werewolf',seer:'Seer',witch:'Witch',villager:'Villager'}, desc:{werewolf:'Choose one player to attack with your pack each night.',seer:'Check one player’s side each night.',witch:'One healing potion and one poison for the whole game.',villager:'Discuss and vote to find every werewolf.'}, wolves:'Your pack', lastVision:'Last vision', isWolf:'Werewolf', notWolf:'Town', target:'Choose a player', attack:'Attack', inspect:'Inspect', heal:'Use antidote', poison:'Use poison', skip:'Save both potions tonight', vote:'Vote to eliminate', abstain:'Abstain', openVote:'End discussion and open the vote', discussion:'Discussion', chatPlaceholder:'Write a message…', send:'Send', noDeath:'Everyone survived the night.', death:'Someone was lost last night.', eliminated:'Voted out', quiet:'Everyone survived the night.', nightfall:'Daybreak.', error:'Could not connect. Check that the Supabase migration has been applied.', leave:'Leave room', room:'Room', progress:'Submitted this phase', result:'Roles revealed', waiting:'No messages yet.', copy:'Copy', copied:'Copied', return:'Back to Glomere Games'
  }
};
const t = (key, vars={}) => {
  const value=key.split('.').reduce((node,part)=>node?.[part],copy[lang]) ?? key;
  return String(value).replace(/\{(\w+)\}/g,(_,k)=>vars[k] ?? '');
};
const esc = (x='') => String(x).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

function config() { return window.GAMES_CONFIG || {}; }
async function rpc(name, args) {
  const {supabaseUrl,anonKey} = config();
  if (!supabaseUrl || !anonKey) throw new Error('Supabase config is missing.');
  const response = await fetch(`${supabaseUrl.replace(/\/$/,'')}/rest/v1/rpc/${name}`, {
    method:'POST', headers:{apikey:anonKey,Authorization:`Bearer ${anonKey}`,'Content-Type':'application/json'}, body:JSON.stringify(args)
  });
  const body = await response.json().catch(()=>({}));
  if (!response.ok) throw new Error(body.message || body.details || `Supabase ${response.status}`);
  return body;
}
function token() {
  if (!session) return null;
  const value = localStorage.getItem(KEY);
  return value?.token || null;
}
function saveSession(value) { session=value; localStorage.setItem(KEY,JSON.stringify(value)); }
function readSession() { try { return JSON.parse(localStorage.getItem(KEY)||'null'); } catch { return null; } }
function toastError(e) { errorText = e?.message || String(e); render(); }
async function refresh(force=false) {
  if (!session || busy) return;
  try {
    const next=await rpc('werewolf_get_state',{p_room_id:session.roomId,p_token:session.token});
    const encoded=JSON.stringify(next);
    if (force || encoded!==lastState) { state=next; lastState=encoded; errorText=''; render(); }
  } catch(e) { errorText=e.message; render(); }
}
async function act(action,targetId=null,body=null) {
  if (busy) return;
  busy=true; errorText=''; render();
  try { state=await rpc('werewolf_act',{p_room_id:session.roomId,p_token:session.token,p_action:action,p_target_id:targetId,p_body:body}); lastState=JSON.stringify(state); }
  catch(e) { errorText=e.message; }
  finally { busy=false; render(); }
}
function button(label, action, cls='') { return `<button class="${cls}" data-action="${esc(action)}" ${busy?'disabled':''}>${esc(label)}</button>`; }

function home() {
  const old=readSession();
  screen.innerHTML=`<div class="ww"><div class="ww-head"><div><h1>🐺 ${t('title')}</h1><div class="ww-brand">GLOMERE GAMES</div></div>${button(t('switch'),'language','lang')}</div>
    <p class="sub">${t('sub')}</p>
    ${errorText?`<p class="ww-error">${esc(errorText)}</p>`:''}
    <section class="ww-card"><label>${t('name')}<input id="ww-name" maxlength="24" value="${esc(old?.nickname||'')}" autocomplete="nickname"></label><div class="ww-grid"><button class="primary" data-action="create" ${busy?'disabled':''}>${t('create')}</button><button class="ghost" data-action="join-panel">${t('join')}</button></div></section>
    <section class="ww-card" id="join-card"><h2>${t('join')}</h2><label>${t('code')}<input id="ww-code" maxlength="4" autocomplete="off" placeholder="ABCD"></label><button class="primary" data-action="join" ${busy?'disabled':''}>${t('connect')}</button></section>
    <p><a href="../">← ${t('back')}</a></p></div>`;
}

function playerList() {
  return state.players.map(p=>`<div class="ww-player ${p.alive?'':'ww-dead'}"><span><b>${p.seat}. ${esc(p.name)}</b>${p.id===state.room.hostId?` <span class="badge host">${t('host')}</span>`:''}${p.id===state.me.id?` <span class="ww-seat">${t('you')}</span>`:''}</span><span class="ww-seat">${p.alive?t('alive'):t('dead')} · ${p.ready?'✓':''}</span></div>`).join('');
}
function roleCard() {
  const role=state.private.role;
  if (!role) return '';
  const pack=(state.private.pack||[]).filter(id=>id!==state.me.id).map(id=>state.players.find(p=>p.id===id)?.name).filter(Boolean);
  const vision=state.private.lastVision;
  return `<section class="ww-card ww-role"><div>${t('result')}</div><h2>${t(`role.${role}`)}</h2><p>${t(`desc.${role}`)}</p>${role==='werewolf'&&pack.length?`<p>${t('wolves')}: ${pack.map(esc).join(', ')}</p>`:''}${vision?`<p>${t('lastVision')}: ${esc(state.players.find(p=>p.id===vision.targetId)?.name||'')} · ${vision.isWerewolf?t('isWolf'):t('notWolf')}</p>`:''}</section>`;
}
function lobby() {
  const host=state.room.hostId===state.me.id;
  return `<div class="ww"><div class="ww-head"><div><h1>🐺 ${t('title')}</h1><span class="ww-phase">${t('phase.lobby')}</span></div>${button(t('switch'),'language','lang')}</div>
    <section class="ww-card"><div class="ww-brand">${t('room')}</div><p class="ww-code" data-action="copy">${esc(state.room.code)}</p><div class="ww-row"><span>${state.players.length} / ${state.room.maxPlayers} ${t('seats')}</span>${button(t('copy'),'copy','mini')}</div></section>
    <section class="ww-card"><h2>${t('lobby')} · ${state.players.length}</h2>${playerList()}<p class="ww-muted">${t('min')}</p><div class="ww-grid">${button(state.me.ready?t('unready'):t('ready'),'ready','ghost')}${host?button(t('start'),'start','primary'):''}</div></section>
    ${errorText?`<p class="ww-error">${esc(errorText)}</p>`:''}<p><a href="../">← ${t('back')}</a></p></div>`;
}
function targets(excludeSelf=true) {
  return state.players.filter(p=>p.alive&&(!excludeSelf||p.id!==state.me.id)).map(p=>`<option value="${p.id}">${p.seat}. ${esc(p.name)}</option>`).join('');
}
function actionPanel() {
  const {phase}=state.room, role=state.private.role, submitted=state.private.submitted;
  if (!state.me.alive) return `<p class="ww-muted">${t('dead')}</p>`;
  if (submitted) return `<p class="ww-muted">${t('wait')}</p>`;
  if (phase==='wolves'&&role==='werewolf') return `<form data-form="kill"><label>${t('target')}<select name="target" required><option value="">—</option>${targets()}</select></label><button class="primary">${t('attack')}</button></form>`;
  if (phase==='seer'&&role==='seer') return `<form data-form="inspect"><label>${t('target')}<select name="target" required><option value="">—</option>${targets()}</select></label><button class="primary">${t('inspect')}</button></form>`;
  if (phase==='witch'&&role==='witch') { const victim=state.private.nightTarget; return `<p>${t('nightTarget')}: ${esc(state.players.find(p=>p.id===victim)?.name||'—')}</p><div class="ww-grid">${!state.private.healUsed&&victim?button(t('heal'),'heal'):''}${!state.private.poisonUsed?`<form data-form="poison"><label>${t('target')}<select name="target" required><option value="">—</option>${targets(false)}</select></label><button class="primary">${t('poison')}</button></form>`:''}${button(t('skip'),'skip','ghost')}</div>`; }
  if (phase==='vote') return `<form data-form="vote"><label>${t('target')}<select name="target"><option value="">${t('abstain')}</option>${targets()}</select></label><button class="primary">${t('vote')}</button></form>`;
  return `<p class="ww-muted">${t('wait')}</p>`;
}
function events() {
  return (state.room.publicState.events||[]).map(e=>`<li class="ww-event">${e.type==='night'?(e.deaths?.length?`${t('death')} ${e.deaths.map(id=>esc(state.players.find(p=>p.id===id)?.name||'')).join(', ')}`:t('noDeath')):`${t('eliminated')}: ${e.deaths?.length?e.deaths.map(id=>esc(state.players.find(p=>p.id===id)?.name||'')).join(', '):'—'}`}</li>`).join('');
}
function chat() {
  return `<section class="ww-card"><h2>${t('discussion')}</h2><ul class="ww-list ww-chat">${state.messages.length?state.messages.map(m=>`<li><div class="ww-msg-head"><b>${esc(m.name)}</b><span>${new Date(m.at).toLocaleTimeString(lang==='zh'?'zh-CN':'en-US',{hour:'numeric',minute:'2-digit'})}</span></div><div class="ww-msg">${esc(m.body)}</div></li>`).join(''):`<li class="ww-muted">${t('waiting')}</li>`}</ul>${state.room.phase==='discussion'&&state.me.alive?`<form data-form="message" class="ww-row"><input name="body" maxlength="500" placeholder="${t('chatPlaceholder')}" required><button class="primary">${t('send')}</button></form>`:''}</section>`;
}
function game() {
  const {phase}=state.room, host=state.room.hostId===state.me.id;
  const result=state.room.status==='finished';
  const winner=state.room.winner;
  return `<div class="ww"><div class="ww-head"><div><h1>🐺 ${t('title')}</h1><span class="ww-phase">${t(`phase.${phase}`)}${phase!=='finished'?` · ${t('day',{n:state.room.day})}`:''}</span></div>${button(t('switch'),'language','lang')}</div>
    ${roleCard()}
    <section class="ww-card"><h2>${result?t('over'):t('seats')}</h2>${playerList()}${!result?`<p class="ww-status">${t('progress')}: ${state.room.actionCount} / ${state.room.livingCount}</p>`:''}</section>
    ${result?`<section class="ww-card"><h2>${t(winner==='town'?'town':'wolves')}</h2><h3>${t('result')}</h3>${(state.private.allRoles||[]).map(r=>`<div class="ww-player"><span>${esc(state.players.find(p=>p.id===r.playerId)?.name||'')}</span><b>${t(`role.${r.role}`)}</b></div>`).join('')}</section>`:''}
    ${events()?`<section class="ww-card"><h2>📜 ${t('phase.discussion')}</h2><ul class="ww-list">${events()}</ul></section>`:''}
    ${!result?`<section class="ww-card"><h2>${phase==='discussion'?t('discussion'):t(`phase.${phase}`)}</h2>${actionPanel()}${phase==='discussion'&&host?button(t('openVote'),'open-vote','primary'):''}</section>`:''}
    ${chat()}${errorText?`<p class="ww-error">${esc(errorText)}</p>`:''}<p><a href="../">← ${t('back')}</a></p></div>`;
}
function render() { if (!session||!state) home(); else if (state.room.status==='lobby') lobby(); else game(); }

document.addEventListener('click',async e=>{
  const el=e.target.closest('[data-action]'); if(!el)return;
  const action=el.dataset.action;
  if(action==='language'){lang=lang==='zh'?'en':'zh';localStorage.setItem('glomere-lang',lang);render();return;}
  if(action==='join-panel'){ $('#join-card')?.scrollIntoView({behavior:'smooth'}); $('#ww-code')?.focus(); return; }
  if(action==='copy') { try { await navigator.clipboard.writeText(state.room.code); errorText=t('copied'); render(); setTimeout(()=>{errorText='';render()},1200);}catch{} return; }
  if(action==='create'||action==='join'){
    const nickname=$('#ww-name')?.value.trim();
    if(!nickname){$('#ww-name')?.focus();return;}
    busy=true;errorText='';render();
    try {
      const playerToken=Array.from(crypto.getRandomValues(new Uint8Array(32)),b=>b.toString(16).padStart(2,'0')).join('');
      const result=action==='create'?await rpc('werewolf_create_room',{p_nickname:nickname,p_token:playerToken}):await rpc('werewolf_join_room',{p_code:$('#ww-code')?.value.trim().toUpperCase(),p_nickname:nickname,p_token:playerToken});
      saveSession({roomId:result.roomId,playerId:result.playerId,nickname,token:playerToken});
      state=await rpc('werewolf_get_state',{p_room_id:session.roomId,p_token:session.token});lastState=JSON.stringify(state);
    }catch(err){errorText=err.message;}
    finally{busy=false;render();}
    return;
  }
  if(!session)return;
  if(action==='ready') await act('ready');
  else if(action==='start') await act('start');
  else if(action==='open-vote') await act('open_vote');
  else if(action==='skip') await act('skip');
  else if(action==='heal') await act('heal',state.private.nightTarget);
  else if(action==='poison-pick') {
    const target=prompt(lang==='zh'?'请输入要下毒玩家的座位号':'Enter the seat number of your poison target');
    const player=state.players.find(p=>p.seat===Number(target)&&p.alive);
    if(player) await act('poison',player.id);
  }
});

document.addEventListener('submit',async e=>{
  const form=e.target.closest('form[data-form]');if(!form)return;e.preventDefault();
  const data=new FormData(form),kind=form.dataset.form;
  if(kind==='message'){await act('message',null,data.get('body'));return;}
  const target=data.get('target')||null;
  if(kind==='poison'){await act('poison',target);return;}
  await act(kind==='kill'?'kill':kind==='inspect'?'inspect':target?'vote':'abstain',target);
});

session=readSession();
if(session?.roomId&&session?.token){ refresh(true); refreshTimer=setInterval(()=>refresh(false),2000); }
else home();
