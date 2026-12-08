// bots.js — mock-player (bot) driver for Glomere Games.
//
// LIMITATION (see README): v1 has no server process, so bots are a
// HOST-CLIENT SIMULATION. The host's browser drives every bot action through
// the same public API a human uses, on staggered timers. If the host's tab
// closes or loses network, the bots stop acting. Bots count toward player
// minimums and play every game: they answer, write clues, vote, write trios
// and roasts, and guess. New games: NHIE 50/50 have/never, TOD 50/50 pick
// then done 80% / drink 20%, Bomb uniform random guess inside the safe range.
// Probabilities that need hidden knowledge (UC vote-the-undercover 45%,
// TWL/roast real-author guess 40%) read the raw room through
// GamesAPI.peekRoom — the host tab already has that access under the v1
// anon-RLS model; the UI never calls it.
//
// The driver is deliberately dumb: bots pick at random (votes slightly biased
// away from themselves) and write from small canned line banks. Player-written
// bot lines are canned Chinese/English one-liners, never translated.

import { GamesAPI } from './api.js';

export const BOT_NAMES = ['Momo 🐼', 'Kiki 🐰', 'Dudu 🐶', 'Lulu 🦄', 'BaoBao 🐸', 'Nana 🍓', 'Toto 🥑', 'Pipi 🍕'];

const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
const delay = (min, max) => min + Math.random() * (max - min);

export const CLUES = [
  '天天都能见到它', '我小时候就喜欢', '圆圆的', '热乎乎的才好吃', '出门常常用到',
  '要花钱买', '颜色挺好看的', '跟朋友一起才有意思', '我家附近就有', '有点难形容',
  '软软的', '脆脆的', '香香的', '冬天更想吃', '夏天更想吃', '离不开它',
];
// Dedicated fallback for the UNDERCOVER bot only, used when its word has no
// bank entry (judge-written custom pair). Every line is vague and
// word-neutral by design: no shape, function, place, food, or other
// committal detail — the undercover should sound like it is hedging, never
// like it is describing a different thing.
export const UNDERCOVER_CLUES = [
  '挺常见的', '见过几次', '大家都知道', '平时能碰到',
  '不好一句话说清', '说起来挺熟悉的', '生活中常出现', '不算少见',
  '印象里有这个', '说不上来哪里特别', '好像哪里都见过', '挺眼熟的',
  '大家应该都见过', '一时想不起细节',
];
// Word-specific clue banks: data/undercover-pairs.json carries clues_a /
// clues_b per pair (loaded by GamesAPI.init into GamesAPI.pairs). A bot
// clues from ITS OWN word — civilians sound right, the undercover sounds
// plausible-but-slightly-off, which is exactly how the game works. When a
// word has no bank entry (judge-written custom pair), civilians and the
// blank player fall back to the generic CLUES bank, while the undercover
// falls back to UNDERCOVER_CLUES: deliberately vague, neutral lines that
// could describe almost anything, so the undercover bot sounds
// noncommittal instead of blurting an unrelated specific (e.g. a food line
// for a balloon).

// Per-bot used clues, keyed by room + bot + word: round 2+ prefers a clue
// the bot hasn't used yet in this game, and a new game with a new word
// starts clean. When a bank is exhausted, any clue in it may repeat.
const usedClues = new Map(); // `${roomId}:${botId}:${word}` -> Set(clue)
export function resetBotClueMemory() { usedClues.clear(); }

// The bank for one Chinese word, or null when the word has no bank entry
// (judge-written custom pair). Exported for tests.
export function clueForWord(word) {
  const pairs = GamesAPI.pairs || [];
  for (const p of pairs) {
    if (p.zh_a === word && Array.isArray(p.clues_a) && p.clues_a.length) return p.clues_a;
    if (p.zh_b === word && Array.isArray(p.clues_b) && p.clues_b.length) return p.clues_b;
  }
  return null;
}

// Pick a clue for `word`, preferring one not in `used` (a Set the caller
// keeps per bot per game) and not in `taken` (clues already submitted earlier
// in this game by any player — no answer may repeat anywhere in the game,
// not just within one round). When the word has a bank entry, its real clues
// are used whatever the bot's role. Otherwise the fallback depends on the
// role: the undercover bot draws from the vague UNDERCOVER_CLUES bank, so it
// sounds noncommittal instead of naming something unrelated; everyone else
// draws from the generic CLUES bank. Either fallback is filtered so no clue
// contains any character of the word — a description must never leak a
// character of the answer.
// Bank exhaustion: a 4-clue bank shared by 3 same-word civilians runs out
// during round 2, so an exhausted bank falls through to the role fallback
// pool instead of repeating a bank clue — the server rejects repeats
// game-wide, so a repeated bank clue could never be submitted and the bot
// would stall the describe phase. Only if the fallback pool is exhausted
// too is any line from it used rather than failing — a repeat is the last
// resort, not the default. Expanding the banks is the follow-up if Lucy
// wants banked clues (never generic lines) for every round.
export function pickBotClue(word, used = new Set(), isUndercover = false, taken = new Set()) {
  const bank = clueForWord(word);
  if (bank) {
    const fresh = bank.filter((c) => !used.has(c) && !taken.has(c));
    if (fresh.length) {
      const clue = pick(fresh);
      used.add(clue);
      return clue;
    }
    // Bank exhausted for this game — fall through to the fallback pool below.
  }
  const fallback = isUndercover ? UNDERCOVER_CLUES : CLUES;
  const chars = new Set([...(word || '')]);
  const safe = fallback.filter((c) => ![...c].some((ch) => chars.has(ch)));
  const pool0 = safe.length ? safe : fallback;
  const fresh = pool0.filter((c) => !used.has(c) && !taken.has(c));
  const pool = fresh.length ? fresh : pool0;
  const clue = pick(pool);
  used.add(clue);
  return clue;
}
const TRUTHS = ['我爬墙第一次就摔了个屁股墩', '我会做一手好红烧肉', '我曾经在机场睡过一夜', '我怕黑，但假装不怕', '我收集过十年的车票', '我滑雪摔断过一根登山杖'];
const WISHES = ['我想去冰岛看极光', '我想开一家自己的小咖啡馆', '我想学会冲浪', '我想环游世界一年', '我想养一只金毛', '我想住在海边'];
const LIES = ['我会说五种语言', '我跑过全程马拉松', '我见过外星人', '我是国家级厨师', '我一夜没睡还能爬 V8', '我从来不吃甜食'];
const ROASTS = [
  '{t} 笑起来像偷吃成功的猫', '{t} 拍照永远只发同一角度', '{t} 说“我五分钟就到”的时候至少还要半小时',
  '{t} 的歌单里全是 2015 年的歌', '{t} 爬墙喊得比谁都大声，爬得比谁都慢', '{t} 手机电量永远低于 20%',
  '{t} 是群里撤回消息次数最多的人', '{t} 吃饭拍照比吃饭认真', '{t} 的“随便”其实一点都不随便',
  '{t} 一喝多就开始讲人生道理', '{t} 出门必带三根充电线', '{t} 是全场最会点菜的人，没有之一',
];

// Per-bot timers, kept in the host tab only.
const botTimers = new Map(); // botId -> timestamp (ms) when it may act next

function ready(botId, minMs = 1500, maxMs = 6000) {
  const at = botTimers.get(botId) || 0;
  if (Date.now() < at) return false;
  botTimers.set(botId, Date.now() + delay(minMs, maxMs));
  return true;
}
export function resetBotTimers() { botTimers.clear(); }

function others(view, botId) { return view.players.filter((p) => p.id !== botId); }
function aliveOthers(view, botId) { return view.players.filter((p) => p.id !== botId && p.alive && !p.is_judge); }

async function botAnswerParty(view, bot) {
  // NOTE: getRoomState is per-player, so the bot's own answer state is only
  // visible when polling AS the bot. The driver re-reads state as the bot
  // before acting, so this check is authoritative.
  const { view: bv } = await GamesAPI.getRoomState({ roomId: view.room.id, playerId: bot.id });
  const st = bv.state;
  if (bv.room.status !== 'playing' || st.phase !== 'question' || !st.round) return;
  if (st.myAnswer) return;
  const round = st.round;
  if (round.type === 'mlt') {
    const targets = bv.players.filter((p) => p.id !== bot.id);
    await GamesAPI.submitAnswer({ roomId: bv.room.id, playerId: bot.id, roundNo: bv.room.current_round, choice: pick(targets).id });
  } else {
    const n = (round.options && round.options.length) || 2;
    await GamesAPI.submitAnswer({ roomId: bv.room.id, playerId: bot.id, roundNo: bv.room.current_round, choice: Math.floor(Math.random() * n) });
  }
}

async function botJudgeParty(view, bot) {
  const { view: bv } = await GamesAPI.getRoomState({ roomId: view.room.id, playerId: bot.id });
  if (bv.room.status !== 'playing' || bv.state.phase !== 'judge_writing' || bv.state.judgeId !== bot.id) return;
  const type = pick(['wyr', 'mlt', 'trivia']);
  if (type === 'wyr') {
    await GamesAPI.submitJudgeQuestion({ roomId: bv.room.id, playerId: bot.id, question: { type, text: '宁愿一辈子只爬 V0，还是只吃白人饭？', options: ['只爬 V0', '只吃白人饭'] } });
  } else if (type === 'mlt') {
    await GamesAPI.submitJudgeQuestion({ roomId: bv.room.id, playerId: bot.id, question: { type, text: '谁最可能在聚会里第一个喝多？' } });
  } else {
    await GamesAPI.submitJudgeQuestion({ roomId: bv.room.id, playerId: bot.id, question: { type, text: '太空针塔有多高？', options: ['约 505 英尺', '约 605 英尺', '约 705 英尺', '约 805 英尺'], correct: 1 } });
  }
}

async function botTwl(view, bot) {
  const { view: bv } = await GamesAPI.getRoomState({ roomId: view.room.id, playerId: bot.id });
  const st = bv.state;
  if (bv.room.status !== 'playing') return;
  if (st.phase === 'writing' && !st.myTrioIn) {
    await GamesAPI.submitStatements({ roomId: bv.room.id, playerId: bot.id, truth: pick(TRUTHS), wish: pick(WISHES), lie: pick(LIES) });
  } else if (st.phase === 'guessing' && st.currentTrio && !st.myGuess) {
    // 40% of the time the bot guesses the real author (artifact behaviour).
    let authorId = pick(others(bv, bot.id)).id;
    if (Math.random() < 0.4) {
      const raw = await peek(view);
      const trueAuthor = raw?.state?.guessOrder?.[raw.current_round];
      if (trueAuthor && trueAuthor !== bot.id) authorId = trueAuthor;
    }
    await GamesAPI.submitAnswer({ roomId: bv.room.id, playerId: bot.id, roundNo: bv.room.current_round, choice: { author: authorId, lie: Math.floor(Math.random() * 3) } });
  }
}

async function botUndercover(view, bot) {
  const { view: bv } = await GamesAPI.getRoomState({ roomId: view.room.id, playerId: bot.id });
  const st = bv.state;
  if (bv.room.status !== 'playing') return;
  const me = bv.players.find((p) => p.id === bot.id);
  if (!me || !me.alive || me.is_judge) return;
  if (st.phase === 'describe' && !st.myClue) {
    // Clue from the bot's OWN word (bv.state.myWord): word-specific when the
    // word has a bank entry. For a judge-written custom pair with no bank
    // entry, the undercover bot draws from the vague UNDERCOVER_CLUES bank,
    // while civilians keep the generic fallback; the blank player, who has
    // no word and must bluff, also keeps the generic bank. me.is_undercover
    // is the bot's OWN role only (buildView exposes it on the requesting
    // player's own record) — no pair or other player's role is used here.
    // No duplicate answers anywhere in the game: the pick also excludes
    // every clue submitted earlier in this game by any player
    // (bv.state.clueHistory), on top of the bot's own used set. The history
    // lives in room state, so it survives a host-tab reload; the blank
    // player's generic draw below excludes it too.
    const taken = new Set(st.clueHistory || []);
    let clue;
    if (st.myWord) {
      const key = `${bv.room.id}:${bot.id}:${st.myWord}`;
      let used = usedClues.get(key);
      if (!used) { used = new Set(); usedClues.set(key, used); }
      clue = pickBotClue(st.myWord, used, !!me.is_undercover, taken);
    } else {
      const pool = CLUES.filter((c) => !taken.has(c));
      clue = pick(pool.length ? pool : CLUES);
    }
    await GamesAPI.submitDescription({ roomId: bv.room.id, playerId: bot.id, text: clue });
  } else if (st.phase === 'vote' && st.myVote == null) {
    const targets = aliveOthers(bv, bot.id);
    if (targets.length) {
      // The artifact's bots vote the undercover 45% of the time (server-side
      // knowledge); a random other alive player otherwise. Undercover bots
      // always vote a random other.
      let target = pick(targets);
      if (Math.random() < 0.45) {
        const raw = await peek(view);
        const under = raw?.players?.find((p) => p.is_undercover && p.alive);
        if (under && under.id !== bot.id && targets.some((p) => p.id === under.id)) target = targets.find((p) => p.id === under.id);
      }
      await GamesAPI.submitAnswer({ roomId: bv.room.id, playerId: bot.id, roundNo: st.roundNo, choice: target.id });
    }
  }
}

async function botRoast(view, bot) {
  const { view: bv } = await GamesAPI.getRoomState({ roomId: view.room.id, playerId: bot.id });
  const st = bv.state;
  if (bv.room.status !== 'playing') return;
  if (st.phase === 'writing' && !st.myRoastsIn) {
    const roasts = others(bv, bot.id).map((p) => ({ targetId: p.id, text: pick(ROASTS).replace('{t}', p.nickname) }));
    await GamesAPI.submitRoasts({ roomId: bv.room.id, playerId: bot.id, roasts });
  } else if (st.phase === 'guessing' && st.currentRoast && !st.myGuess) {
    // 40% of the time the bot names the real author (artifact behaviour).
    let authorId = pick(others(bv, bot.id)).id;
    if (Math.random() < 0.4) {
      const raw = await peek(view);
      const cur = raw?.state?.roasts?.[raw?.state?.currentRoastIdx];
      if (cur && cur.authorId !== bot.id) authorId = cur.authorId;
    }
    await GamesAPI.submitAnswer({ roomId: bv.room.id, playerId: bot.id, roundNo: st.currentRoastIdx, choice: authorId });
  }
}

// --- Never Have I Ever: 50/50 have/never ----------------------------------
async function botNhie(view, bot) {
  const { view: bv } = await GamesAPI.getRoomState({ roomId: view.room.id, playerId: bot.id });
  const st = bv.state;
  if (bv.room.status !== 'playing' || st.phase !== 'question' || !st.prompt) return;
  if (st.myAnswer) return;
  await GamesAPI.submitAnswer({ roomId: bv.room.id, playerId: bot.id, roundNo: bv.room.current_round, choice: Math.random() < 0.5 ? 'have' : 'never' });
}

// --- Truth or Dare: 50/50 pick, then done 80% / drink 20% -----------------
async function botTod(view, bot) {
  const { view: bv } = await GamesAPI.getRoomState({ roomId: view.room.id, playerId: bot.id });
  const st = bv.state;
  if (bv.room.status !== 'playing') return;
  if (st.phase === 'question' && st.amTarget) {
    await GamesAPI.submitTodChoice({ roomId: bv.room.id, playerId: bot.id, choice: Math.random() < 0.5 ? 'truth' : 'dare' });
  } else if (st.phase === 'reveal' && st.amTarget && !st.myReport) {
    await GamesAPI.submitAnswer({ roomId: bv.room.id, playerId: bot.id, roundNo: bv.room.current_round, choice: Math.random() < 0.8 ? 'done' : 'drink' });
  }
}

// --- Number Bomb: uniform random guess inside the safe range ---------------
async function botBomb(view, bot) {
  const { view: bv } = await GamesAPI.getRoomState({ roomId: view.room.id, playerId: bot.id });
  const st = bv.state;
  if (bv.room.status !== 'playing' || st.phase !== 'question') return;
  if (!st.myTurn) return;
  const guess = st.low + Math.floor(Math.random() * (st.high - st.low + 1));
  await GamesAPI.submitBombGuess({ roomId: bv.room.id, playerId: bot.id, guess });
}

// Raw-room peek for bot knowledge (undercover identity, trio/roast authors).
// Cached briefly per tick so one poll costs at most one extra read. The UI
// never calls this — per-player views still hide secrets.
let peekCache = null;
async function peek(view) {
  const now = Date.now();
  if (peekCache && peekCache.roomId === view.room.id && now - peekCache.at < 1500) return peekCache.record;
  try {
    const record = await GamesAPI.peekRoom(view.room.id);
    peekCache = { roomId: view.room.id, at: now, record };
    return record;
  } catch (_) { return null; }
}

// One driver tick: called by the host tab on an interval (see app.js).
// view = the host's current room view. Only acts for bots in the room.
export async function tickBots(view) {
  if (!view || !view.me || !view.me.is_host) return;
  const bots = view.players.filter((p) => p.is_bot);
  for (const bot of bots) {
    try {
      if (!ready(bot.id)) continue;
      if (view.room.status !== 'playing') continue;
      const game = view.room.game;
      if (game === 'party') {
        if (view.room.judge_mode && view.state.judgeId === bot.id && view.state.phase === 'judge_writing') await botJudgeParty(view, bot);
        else await botAnswerParty(view, bot);
      } else if (game === 'twl') await botTwl(view, bot);
      else if (game === 'undercover') await botUndercover(view, bot);
      else if (game === 'roast') await botRoast(view, bot);
      else if (game === 'nhie') await botNhie(view, bot);
      else if (game === 'tod') await botTod(view, bot);
      else if (game === 'bomb') await botBomb(view, bot);
    } catch (e) {
      // A bot failing one action (e.g. phase moved on) is not fatal; the
      // next tick retries. Never let a bot error break the host UI.
      // console.debug('bot action failed', bot.nickname, e.message);
    }
  }
}
