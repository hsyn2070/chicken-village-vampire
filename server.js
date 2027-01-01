"use strict";
/* Chicken Vampire Village: oda kodlu çevrimiçi sunucu.
   Ek paket gerektirmez. Çalıştırma: node server.js
   Gizlilik ilkesi: oyunun tamamı yalnızca burada durur. Her telefona viewOf() ile o oyuncuya özel bir görünüm gider;
   başkasının rolü, yumurtası ve Gözcü raporu o görünüme hiç yazılmaz. */
const http = require("http"), fs = require("fs"), path = require("path"), zlib = require("zlib"), crypto = require("crypto");
const rnd = () => crypto.randomInt(0, 2 ** 32) / 2 ** 32; // tahmin edilemeyen rastgelelik: roller buna göre dağılır

/* =====================================================================
   KURALLAR (arayüzden bağımsız)
   - Tavuk = can. Tavuğu biten elenir.
   - Yumurta = puan. Her sabah yaşayan herkes, iyi kötü fark etmez, o anki tavuğu kadar yumurta alır.
   - Gece kötüler saldırır, gündüz köy oy verir. En çok oy alan 1 tavuk kaybeder.
   ===================================================================== */
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const pickOf = a => a[Math.floor(rnd() * a.length)];
function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

const ROLES = {
  killer:    { name: "Katil",    evil: true,  act: "kill",    job: "Her gece bir köylünün 1 tavuğunu öldür." },
  thief:     { name: "Hırsız",   evil: true,  act: "steal",   job: "Her gece bir köylüden 1 yumurta çal." },
  protector: { name: "Koruyucu", evil: false, act: "protect", job: "Her gece bir kümesi koru. O gece ona kimse dokunamaz." },
  watcher:   { name: "Gözcü",    evil: false, act: "watch",   job: "Her gece birini gözetle. Evinden çıktıysa ne yana gittiğini görürsün." },
  innocent:  { name: "Masum",    evil: false, act: null,      job: "Gece uyu, gündüz kötüyü bulup oy ver." }
};
const ROLE_KEYS = Object.keys(ROLES);
const isEvil = p => ROLES[p.role].evil;

/* Kişi sayısına göre kurulabilen kötü takımlar */
const TEAMS = {
  K:   { name: "1 Katil",            killer: 1, thief: 0 },
  T:   { name: "1 Hırsız",           killer: 0, thief: 1 },
  KT:  { name: "Katil ve Hırsız",    killer: 1, thief: 1 },
  KK:  { name: "2 Katil",            killer: 2, thief: 0 },
  KKT: { name: "2 Katil ve Hırsız",  killer: 2, thief: 1 }
};
const evilOf = t => TEAMS[t].killer + TEAMS[t].thief;
const MIN_SIZE = 4, MAX_SIZE = 10;
const maxEvil = n => n >= 9 ? 3 : n >= 7 ? 2 : 1;
const teamsFor = n => n <= 6 ? ["K", "T"] : n === 7 ? ["K", "KT", "KK"] : n === 8 ? ["K", "KK", "KT"] : ["K", "KT", "KK", "KKT"];
function roleCounts(n, team, protector, watcher) {
  const t = TEAMS[team], free = n - t.killer - t.thief, p = clamp(protector, 0, free), w = clamp(watcher, 0, free - p);
  return { killer: t.killer, thief: t.thief, protector: p, watcher: w, innocent: free - p - w };
}
/* Kadro başına [köyün yumurta hedefi, köylü botların sezgisi: kolay, normal, zor]. Binlerce maçlık simülasyonla ayarlandı:
   her kadroda iki tarafın da gerçek bir şansı vardır. Oyuncu kötüyse sezgi sırası ters okunur; kurallar her zorlukta aynıdır. */
const TUNE = { "4K": [12, 0.37, 0.18, 0.1], "4T": [12, 0.17, 0.06, 0], "5K": [12, 0.22, 0.11, 0.06], "5T": [12, 0.17, 0.02, 0], "6K": [12, 0.15, 0.04, 0], "6T": [12, 0.19, 0, 0], "7K": [14, 0.09, 0, 0], "7KT": [12, 1, 0.24, 0.01], "7KK": [12, 0.88, 0.32, 0.25], "8K": [18, 0.09, 0.01, 0], "8KK": [12, 0.4, 0.24, 0.18], "8KT": [14, 0.57, 0.08, 0], "9K": [20, 0.06, 0, 0], "9KT": [16, 0.37, 0.1, 0], "9KK": [12, 0.23, 0.14, 0.09], "9KKT": [12, 1, 0.29, 0.18], "10K": [22, 0.03, 0, 0], "10KT": [18, 0.29, 0.06, 0], "10KK": [14, 0.2, 0.12, 0.07], "10KKT": [14, 1, 0.21, 0.13] };
const LEVELS = { easy: "Kolay", normal: "Normal", hard: "Zor" };
const witsFor = (n, team, level, evil) => TUNE[n + team][level === "normal" ? 2 : (level === "easy") !== evil ? 1 : 3];
/* "?" kadrosunda hedef kişi sayısına bağlıdır, yoksa hedefe bakıp kaç kötü olduğu anlaşılırdı */
function recommended(n, team, hens = 2) {
  const hidden = team === "?", e = hidden ? 2 : evilOf(team), egg = Math.max(4, Math.round((hidden ? (n >= 8 ? 14 : 12) : TUNE[n + team][0]) * hens / 2));
  return { eggGoal: egg, thiefGoal: Math.round(egg * 0.75) * 2, goalPlayers: 2, startChickens: hens, nightSec: 45, level: "easy", protector: e >= 2 && n >= 7 && !(team === "KT" && n >= 9) ? 2 : 1, watcher: e >= 3 ? 2 : 1 };
}

/* ---------------------------------------------------------------- oyun kurulumu */
function makeGame(room, meId, lastRole) {
  const n = room.size, hidden = room.team === "?", team = hidden ? pickOf(teamsFor(n)) : room.team;
  const auto = recommended(n, team), s = { ...auto, ...room.settings };
  const counts = roleCounts(n, team, hidden ? auto.protector : s.protector, hidden ? auto.watcher : s.watcher);
  const pool = []; for (const r of ROLE_KEYS) for (let i = 0; i < counts[r]; i++) pool.push(r);
  let roles = shuffle(pool); const mi = room.players.findIndex(p => p.id === meId);
  if (mi >= 0) {
    const want = counts[room.myRole] > 0 ? room.myRole : null;
    if (want) { const j = roles.indexOf(want); [roles[mi], roles[j]] = [roles[j], roles[mi]]; }
    else if (roles[mi] === lastRole && rnd() < 0.7) { const j = roles.findIndex(r => r !== lastRole); if (j >= 0) [roles[mi], roles[j]] = [roles[j], roles[mi]]; } // üst üste aynı rol gelmesin
  }
  const huts = shuffle(Array.from({ length: n }, (_, i) => i));
  const g = {
    roomId: room.id, n, team, hidden, counts, settings: s, day: 1, phase: "reveal", nightActions: {}, votes: {}, talk: [], history: [], report: null, result: null,
    players: room.players.map((p, i) => ({ id: p.id, name: p.name, isBot: p.id !== meId, color: p.color, costume: p.costume, hat: p.hat, hutIdx: huts[i], role: roles[i], alive: true, chickens: s.startChickens, eggs: 0, est: 0, penalty: 0, lastVote: null, hitDay: 0, watch: null }))
  };
  s.goalPlayers = clamp(s.goalPlayers, 1, g.players.filter(p => !isEvil(p)).length);
  const me = g.players.find(p => p.id === meId), wits = s.wits ?? witsFor(n, team, s.level, !!me && isEvil(me));
  for (const p of g.players) {
    p.mind = { susp: {}, threat: {}, why: {}, checked: {}, last: null, blocked: false, wits };
    for (const q of g.players) if (q !== p) { p.mind.susp[q.id] = p.isBot ? (rnd() - 0.5) * 0.5 : 0; p.mind.threat[q.id] = 0; }
  }
  return g;
}
const byId = (g, id) => g.players.find(p => p.id === id);
const living = g => g.players.filter(p => p.alive);
const knownAlly = (p, q) => p !== q && p.role === "killer" && q.role === "killer" && !!(p.isBot || p.knowsAlly); // çevrimiçinde oyuncular ortağını ancak oda ayarı açıksa bilir
/* Kulübesinin önünde meydana bakan birine göre yön */
function sideOf(from, to, n) { const t = ((to - from + n) % n) / n; return t < 0.34 ? "left" : t > 0.66 ? "right" : "front"; }
const SIDE_TEXT = { left: "soluna", right: "sağına", front: "karşısına" };

/* ---------------------------------------------------------------- kazanma */
function checkWinner(g) {
  const alive = living(g), s = g.settings, evil = alive.filter(isEvil).length, good = alive.length - evil;
  const thief = alive.find(p => p.role === "thief" && p.eggs >= s.thiefGoal);
  if (thief) return { team: "thief", id: thief.id, text: `${thief.name} ${s.thiefGoal} yumurtaya ulaştı ve tek başına kazandı.` };
  if (evil === 0) return { team: "good", text: "Köyde hiç kötü kalmadı." };
  if (goalReached(g) >= s.goalPlayers) return { team: "good", text: `${s.goalPlayers} iyi oyuncu ${s.eggGoal} yumurtaya ulaştı.` };
  if (evil >= good) return { team: "evil", text: "Kötülerin sayısı iyilere yetişti." };
  return null;
}
const goalReached = g => g.players.filter(p => !isEvil(p) && p.eggs >= g.settings.eggGoal).length;
const didWin = (g, p) => g.win.team === "thief" ? p.id === g.win.id : g.win.team === "evil" ? isEvil(p) : !isEvil(p);

function loseChicken(p, g) { p.chickens = Math.max(0, p.chickens - 1); if (p.chickens === 0) p.alive = false; return { id: p.id, left: p.chickens, dead: !p.alive }; }

/* ---------------------------------------------------------------- gece */
function resolveNight(g) {
  botNightActions(g);
  const acts = living(g).filter(p => g.nightActions[p.id]).map(p => ({ p, type: ROLES[p.role].act, target: byId(g, g.nightActions[p.id]) })).filter(a => a.type && a.target && a.target.alive);
  const guarded = new Set(acts.filter(a => a.type === "protect").map(a => a.target.id));
  const r = { day: g.day, victims: [], saved: 0, stolen: 0, foiled: 0, emptyRaid: 0, gains: {}, noEggs: [], mine: {} };
  const awake = new Set(living(g).map(p => p.id)); for (const p of g.players) p.watch = null;
  // Gecenin bütün işleri aynı anda olur: önce hırsızlık, sonra baskın
  for (const a of acts) if (a.type === "steal") {
    const blocked = guarded.has(a.target.id) || a.p.penalty > 0; a.p.mind.blocked = guarded.has(a.target.id);
    if (blocked) { r.foiled++; r.mine[a.p.id] = a.p.penalty > 0 ? "jailed" : "foiled"; }
    else if (a.target.eggs > 0) { a.target.eggs--; a.p.eggs++; r.stolen++; r.mine[a.p.id] = "stole"; r.mine[a.target.id] = r.mine[a.target.id] || "robbed"; }
    else { r.emptyRaid++; r.mine[a.p.id] = "empty"; }
  }
  for (const a of acts) if (a.type === "kill") {
    a.p.mind.blocked = guarded.has(a.target.id);
    if (a.p.mind.blocked) { r.saved++; r.mine[a.p.id] = "blocked"; for (const b of acts) if (b.type === "protect" && b.target === a.target) r.mine[b.p.id] = "saved"; }
    else if (a.target.alive) { a.target.hitDay = g.day; const v = loseChicken(a.target, g); const old = r.victims.find(x => x.id === v.id); if (old) Object.assign(old, v, { lost: old.lost + 1 }); else r.victims.push({ ...v, lost: 1 }); r.mine[a.p.id] = "hit"; }
  }
  for (const a of acts) {
    if (a.type === "protect" && !r.mine[a.p.id]) r.mine[a.p.id] = "quiet";
    if (a.type !== "watch") continue;
    const w = acts.find(x => x.p === a.target), out = !!w && w.type !== "watch" && w.target !== a.target;
    a.p.watch = { id: a.target.id, out, day: g.day };
    if (out) { const side = sideOf(a.target.hutIdx, w.target.hutIdx, g.n); Object.assign(a.p.watch, { side, names: g.players.filter(x => x !== a.target && awake.has(x.id) && sideOf(a.target.hutIdx, x.hutIdx, g.n) === side).map(x => x.id) }); }
  }
  // Sabah: gün başındaki tavuk sayısı kadar yumurta
  for (const p of living(g)) {
    if (p.penalty > 0) { p.penalty--; r.noEggs.push(p.id); }
    else { p.eggs += p.chickens; p.est += p.chickens; r.gains[p.id] = p.chickens; }
  }
  learnFromNight(g, r);
  g.nightActions = {}; g.votes = {}; g.talk = []; g.report = r;
  g.win = checkWinner(g);
  return r;
}

/* ---------------------------------------------------------------- oylama */
function resolveVote(g) {
  const rows = new Map(), skips = [];
  for (const p of living(g)) { const t = byId(g, g.votes[p.id]); if (t && t.alive) { if (!rows.has(t)) rows.set(t, []); rows.get(t).push(p.id); } else skips.push(p.id); }
  const list = [...rows].map(([t, v]) => ({ id: t.id, voters: v })).sort((a, b) => b.voters.length - a.voters.length);
  const res = { day: g.day, rows: list, skips, type: "pass", ids: [] };
  if (list.length) {
    const top = list[0].voters.length, tied = list.filter(x => x.voters.length === top);
    if (tied.length > 1) { res.type = "tie"; res.ids = shuffle(tied).slice(0, 2).map(x => x.id); res.ids.forEach(id => { byId(g, id).penalty = 1; }); }
    else { const v = loseChicken(byId(g, list[0].id), g); res.type = v.dead ? "out" : "hit"; res.ids = [v.id]; res.left = v.left; }
  }
  learnFromVote(g, res);
  g.votes = {}; g.result = res; g.win = checkWinner(g);
  return res;
}

/* ---------------------------------------------------------------- bot zekâsı
   Botlar gizli rolleri okumaz. Herkesin gördüğü bilgiyi (tavuk, tahmini yumurta, oylar, gece izleri)
   ve kendi rolünün sonucunu kullanır; şüphelerini oyun boyunca hatırlar. */
function best(list, score, noise = 0.25) {
  let top = null, val = -Infinity;
  for (const c of list) { const s = score(c) + rnd() * noise; if (s > val) { val = s; top = c; } }
  return { top, val };
}
function nightScore(g, p, taken) {
  const m = p.mind, goal = g.settings.eggGoal, again = x => x.id === m.last;
  if (p.role === "killer") return x => (x.chickens === 1 ? 1.1 : 0) + Math.min(1.2, m.threat[x.id]) + x.est / goal * 0.4 + (again(x) ? (m.blocked ? -2 : 0.45) : 0) + (taken && taken.has(x.id) ? (x.chickens === 1 ? -3 : -1.3) : 0);
  if (p.role === "thief") return x => x.est / goal * 1.6 + x.chickens * 0.1 + (again(x) ? (m.blocked ? -2 : -0.5) : 0);
  if (p.role === "protector") return x => (x.chickens === 1 ? 0.7 : 0) + (x.hitDay === g.day - 1 && g.day > 1 ? 0.5 : 0) + x.est / goal * 0.3 - (x === p ? 0 : clamp(m.susp[x.id], -0.6, 1.5)) - (again(x) ? 0.5 : 0);
  return x => m.susp[x.id] - (m.checked[x.id] || 0) * 1.1;
}
const nightTargets = (g, p) => living(g).filter(x => p.role === "protector" ? true : x !== p && !knownAlly(p, x));
function botNightActions(g) {
  const taken = new Set(living(g).filter(p => p.role === "killer" && g.nightActions[p.id]).map(p => g.nightActions[p.id]));
  for (const p of shuffle(living(g))) {
    if (!ROLES[p.role].act) continue;
    if (p.isBot) { const { top } = best(nightTargets(g, p), nightScore(g, p, taken)); if (top) g.nightActions[p.id] = top.id; if (p.role === "killer" && top) taken.add(top.id); }
    const id = g.nightActions[p.id]; if (!id) continue;
    p.mind.last = id; p.mind.blocked = false; if (p.role === "watcher") p.mind.checked[id] = (p.mind.checked[id] || 0) + 1;
  }
}
function blame(p, id, k, why) { const m = p.mind; if (!(id in m.susp)) return; m.susp[id] += k * (p.isBot ? m.wits : 1); if (why && k > 0) m.why[id] = why; }
function learnFromNight(g, r) {
  for (const p of living(g)) {
    for (const v of r.victims) {
      const q = byId(g, v.id);
      if (q !== p && q.alive) blame(p, q.id, -0.7);                          // saldırıya uğrayan muhtemelen iyidir
      if (q.lastVote && q.lastVote !== p.id) blame(p, q.lastVote, 0.5, "motive"); // kurbanın suçladığı kişinin sebebi var
    }
    if (r.mine[p.id] === "saved" && p.mind.last !== p.id) blame(p, p.mind.last, -0.7);
    const w = p.watch; if (!w) continue;
    if (!w.out) { p.mind.susp[w.id] = Math.min(p.mind.susp[w.id], 0) - 0.9 * (p.isBot ? p.mind.wits : 1); delete p.mind.why[w.id]; }
    else blame(p, w.id, r.victims.some(v => w.names.includes(v.id)) ? 1.9 : r.victims.length + r.saved ? 0.5 : 0.8, "saw");
  }
}
function botVotes(g) {
  const alive = living(g), push = {}; alive.forEach(p => { push[p.id] = 0; });
  const lead = b => Math.max(...alive.filter(x => x !== b).map(x => b.mind.susp[x.id]));
  const order = alive.filter(p => p.isBot).sort((a, b) => (isEvil(a) - isEvil(b)) || lead(b) - lead(a)); // en emin olan önce konuşur
  const need = Math.max(-0.1, 0.3 - (g.day - 1) * 0.15);
  g.votes = {}; g.talk = [];
  for (const b of order) {
    const m = b.mind, evil = isEvil(b), cands = alive.filter(x => x !== b && !knownAlly(b, x));
    const { top, val } = best(cands, x => evil ? push[x.id] * 1.1 + m.threat[x.id] * 0.5 + 0.15 : m.susp[x.id] + push[x.id], evil ? 0.25 : 0.25 + (1 - m.wits) * 0.9);
    if (!top || val < need) { g.votes[b.id] = "SKIP"; continue; }
    g.votes[b.id] = top.id;
    const agreed = push[top.id] > 0, why = evil ? null : m.why[top.id], saw = why === "saw" && m.susp[top.id] > 0.7;
    g.talk.push({ id: b.id, to: top.id, kind: saw ? "saw" : agreed ? "agree" : why || "hunch" });
    push[top.id] += (evil ? 0.2 : clamp(m.susp[top.id], 0.2, 1.4) * 0.5) + (saw ? 0.5 : 0);
  }
}
function learnFromVote(g, res) {
  for (const v of g.players) v.lastVote = null;
  for (const row of res.rows) for (const id of row.voters) byId(g, id).lastVote = row.id;
  const lone = !g.hidden && g.counts.killer + g.counts.thief === 1; // tek kötü varsa: elenen kişi kötü olsaydı oyun biterdi
  for (const p of living(g)) for (const row of res.rows) for (const id of row.voters) {
    if (id === p.id) continue;
    if (row.id === p.id) { blame(p, id, 0.3, "votedMe"); p.mind.threat[id] = (p.mind.threat[id] || 0) + 0.6; }
    else if (res.type === "out" && res.ids[0] === row.id && lone) blame(p, id, 0.2, "wrong");
    else if (!isEvil(p) && p.mind.susp[id] < 0.1) blame(p, row.id, 0.08);
  }
}

/* ---------------------------------------------------------------- oyuncuya öneri (botlarla aynı bilgi, hile yok) */
function adviseNight(g, me) {
  const act = ROLES[me.role].act; if (!act || !me.alive) return null;
  const m = me.mind, { top } = best(nightTargets(g, me), nightScore(g, me), 0.001); if (!top) return null;
  if (g.day === 1 && me.role === "protector") return { id: me.id, why: "ilk gece ipucu yok, kendini korumak güvenli" };
  if (g.day === 1 && me.role === "watcher") return { id: top.id, why: "ilk gece ipucu yok, istediğini seç" };
  const why = me.role === "killer" ? (top.chickens === 1 ? "tek tavuğu kaldı, elenir" : m.threat[top.id] > 0 ? "sana oy vermişti" : top.id === m.last ? "dün tavuğunu aldın, devam et" : "kimse senden şüphelenmiyorken başla")
    : me.role === "thief" ? (top.est > 0 ? "en çok yumurta onda görünüyor" : "ilk gece kimsede yumurta yok, rahat ol")
    : me.role === "protector" ? (top.chickens === 1 ? (top === me ? "tek tavuğun kaldı" : "tek tavuğu kaldı") : top.hitDay === g.day - 1 && g.day > 1 ? "dün gece saldırıya uğradı" : top === me ? "önce kendini güvene al" : "iyi birine benziyor")
    : m.susp[top.id] > 0.3 ? "en şüpheli o görünüyor" : "onu henüz gözetlemedin";
  return { id: top.id, why };
}
function adviseVote(g, me) {
  if (!me.alive) return null;
  const alive = living(g).filter(x => x !== me && !knownAlly(me, x)), count = {}; g.talk.forEach(t => { if (t.to !== me.id) count[t.to] = (count[t.to] || 0) + 1; });
  const sawBy = id => g.talk.some(t => t.to === id && t.kind === "saw");
  const { top, val } = best(alive, x => isEvil(me) ? (count[x.id] || 0) + me.mind.threat[x.id] * 0.5 : me.mind.susp[x.id] + (count[x.id] || 0) * 0.25 + (sawBy(x.id) ? 0.9 : 0), 0.001);
  if (!top) return null;
  if (isEvil(me)) return { id: top.id, why: count[top.id] ? "köy zaten ondan şüpheli, arkasına saklan" : "şüpheyi kendinden uzaklaştır" };
  if (val < 0.3) return { id: "SKIP", why: "güçlü bir ipucu yok, pas geçebilirsin" };
  const w = me.mind.why[top.id];
  return { id: top.id, why: w === "saw" ? "onu gece dışarıda gördün" : sawBy(top.id) ? "gece dışarıda görülmüş" : w === "motive" ? "saldırıya uğrayan kişi ona oy vermişti" : count[top.id] > 1 ? "köyün çoğu ondan şüpheli" : w === "votedMe" ? "sana oy verdi" : "en şüpheli o görünüyor" };
}

/* =====================================================================
   ODALAR
   ===================================================================== */
const COLORS = ["#38bdf8", "#f97316", "#a855f7", "#22c55e", "#ef4444", "#eab308", "#ec4899", "#e2e8f0", "#14b8a6", "#9a6a3e"];
const COSTUMES = ["köylü", "çiftçi", "pelerin", "zırh", "vampir"], HATS = ["yok", "hasır", "ibik", "kapüşon", "silindir", "taç"];
const BOT_NAMES = ["Ali", "Zeynep", "Can", "Deniz", "Kerem", "Selin", "Mert", "Ece", "Burak", "Elif", "Emre", "Derya", "Hakan", "Nazlı", "Ozan", "Pelin"];
const PACE = { fast: { night: 30, vote: 45 }, normal: { night: 45, vote: 90 }, slow: { night: 60, vote: 180 } };
const TIME = { reveal: 40, dark: 1.7, morning: 30, result: 20, lonely: { night: 4, morning: 9, vote: 7, result: 8 }, away: 30, dropped: 10, empty: 600 }; // saniye
const LETTERS = "ABCDEFGHJKLMNPRSTUVYZ", MAX_ROOMS = 300;
const rooms = new Map(), seats = new Map(); // kod -> oda, gizli anahtar -> { room, m }
const sec = () => Date.now() / 1000;
const oneOf = (v, list, d) => list.includes(v) ? v : d;
const bestTeam = n => n <= 6 ? "K" : n === 7 ? "KT" : n === 8 ? "KK" : "KKT";
const cleanText = (v, max) => Array.from(String(v ?? "").normalize("NFC").replace(/[\p{C}\p{Zl}\p{Zp}]/gu, " ").replace(/\s+/g, " ").trim()).slice(0, max).join("");
const cleanLook = l => ({ color: oneOf(l?.color, COLORS, COLORS[0]), costume: oneOf(l?.costume, COSTUMES, "köylü"), hat: oneOf(l?.hat, HATS, "yok") });
class Refuse extends Error { constructor(text, status = 400) { super(text); this.status = status; } }

function newCode() { for (let k = 0; k < 200; k++) { let c = ""; for (let i = 0; i < 4; i++) c += LETTERS[crypto.randomInt(LETTERS.length)]; if (!rooms.has(c)) return c; } throw new Refuse("Şu an yeni oda açılamıyor.", 503); }
const isAway = m => sec() - m.seen > TIME.away || (!m.streams.size && sec() - m.dropped > TIME.dropped);
const present = room => room.members.filter(m => !isAway(m));
function tidyLooks(room) { // aynı ad ya da renk iki kişide olmaz; önce gelen korur
  const names = new Set(), cols = new Set();
  for (const m of room.members) {
    let n = m.want.name, k = 2; while (names.has(n.toLocaleLowerCase("tr"))) { const t = " " + k++; n = Array.from(m.want.name).slice(0, 12 - t.length).join("") + t; } names.add(n.toLocaleLowerCase("tr"));
    const l = m.want.look, color = cols.has(l.color) ? COLORS.find(c => !cols.has(c) && !room.members.some(x => x.want.look.color === c)) || COLORS.find(c => !cols.has(c)) || l.color : l.color; cols.add(color);
    m.name = n; m.look = { ...l, color };
  }
}
function addMember(room, body) {
  const m = { pid: "p" + crypto.randomBytes(5).toString("hex"), token: crypto.randomBytes(24).toString("base64url"), want: { name: cleanText(body.name, 12) || "Oyuncu", look: cleanLook(body.look) }, seen: sec(), dropped: sec(), streams: new Set(), chatAt: 0 };
  room.members.push(m); seats.set(m.token, { room, m }); room.set.size = Math.max(room.set.size, room.members.length); fixTeam(room); tidyLooks(room); return { code: room.code, token: m.token };
}
function createRoom(body) {
  if (rooms.size >= MAX_ROOMS) throw new Refuse("Sunucu dolu, biraz sonra dene.", 503);
  const room = { code: newCode(), members: [], host: null, set: { size: 6, team: "K", level: "easy", pace: "normal", allies: false }, g: null, seq: 0, lastUse: sec() };
  const seat = addMember(room, body); room.host = room.members[0].pid; rooms.set(room.code, room); return seat;
}
function joinRoom(body) {
  const room = rooms.get(String(body.code || "").trim().toUpperCase()); if (!room) throw new Refuse("Bu kodla açık oda yok. Kodu kontrol et.", 404);
  if (room.g) throw new Refuse("Bu odada oyun başladı. Oyun bitince katılabilirsin.", 409);
  if (room.members.length >= MAX_SIZE) throw new Refuse("Oda dolu.", 409);
  const seat = addMember(room, body); push(room); return seat;
}
function removeMember(room, m) {
  for (const r of m.streams) r.end(); m.streams.clear(); seats.delete(m.token); room.members = room.members.filter(x => x !== m);
  if (!room.members.length) { rooms.delete(room.code); return; }
  const p = room.g && byId(room.g, m.pid); if (p) p.bot = true; // koltuğunu bot devralır
  if (room.host === m.pid) room.host = (present(room)[0] || room.members[0]).pid;
  tidyLooks(room); push(room);
}
function fixTeam(room) { const s = room.set; if (s.team !== "?" && !teamsFor(s.size).includes(s.team)) s.team = bestTeam(s.size); }

/* =====================================================================
   OYUN AKIŞI: rol kartı -> gece -> karanlık -> sabah -> oylama -> sonuç -> gece ...
   Herkes hazır olunca ya da süre dolunca ilerler.
   ===================================================================== */
function startGame(room) {
  const s = room.set, used = new Set(room.members.map(m => m.name)), cols = new Set(room.members.map(m => m.look.color)), names = shuffle(BOT_NAMES).filter(n => !used.has(n));
  const list = room.members.map(m => ({ id: m.pid, name: m.name, ...m.look }));
  while (list.length < s.size) { const color = COLORS.find(c => !cols.has(c)) || pickOf(COLORS); cols.add(color); list.push({ id: "p" + crypto.randomBytes(5).toString("hex"), bot: true, name: names.pop(), color, costume: pickOf(COSTUMES), hat: pickOf(HATS) }); }
  const g = makeGame({ id: room.code, size: s.size, team: s.team, players: shuffle(list), myRole: "any", settings: { ...recommended(s.size, s.team), level: s.level, nightSec: PACE[s.pace].night } }, null, null);
  for (const p of g.players) { p.bot = !!list.find(x => x.id === p.id).bot; p.isBot = p.bot; p.knowsAlly = s.allies; if (!p.bot) for (const k in p.mind.susp) p.mind.susp[k] = 0; }
  g.gid = crypto.randomBytes(6).toString("hex"); g.voteSec = PACE[s.pace].vote; g.chat = []; room.g = g; enter(room, "reveal", TIME.reveal);
}
function enter(room, phase, seconds) { const g = room.g; g.phase = phase; g.picks = {}; g.done = new Set(); g.tips = {}; g.since = sec(); g.until = g.since + seconds; push(room); }
const awayPlayer = (room, p) => { const m = room.members.find(x => x.pid === p.id); return !m || isAway(m); };
const waitedFor = room => room.g.players.filter(p => !p.bot && p.alive && !awayPlayer(room, p)); // oyunun beklediği kişiler
function beginNight(room) { const g = room.g; enter(room, "night", g.settings.nightSec); tipsFor(room, adviseNight); push(room); }
function tipsFor(room, f) { const g = room.g; for (const p of g.players) if (!p.bot && p.alive) { const t = f(g, p); if (t) g.tips[p.id] = { id: t.id, why: t.why }; } }
function finishNight(room) { // seçimler kilitlenir; bağlantısı kopan oyuncunun yerine bot seçer
  const g = room.g; g.nightActions = {};
  for (const p of living(g)) { p.isBot = p.bot; const t = g.picks[p.id]; if (p.bot) continue; if (t) g.nightActions[p.id] = t; else if (awayPlayer(room, p)) p.isBot = true; }
  enter(room, "dark", TIME.dark);
}
function dawn(room) { const g = room.g; resolveNight(g); g.players.forEach(p => { p.isBot = p.bot; }); enter(room, "morning", TIME.morning); }
function beginVote(room) {
  const g = room.g; g.players.forEach(p => { p.isBot = p.bot || awayPlayer(room, p); }); botVotes(g); g.players.forEach(p => { p.isBot = p.bot; });
  // Gözcü botlar gördüklerini köye söylemez: rapor yalnızca sahibinde kalır. Gerçek oyuncu adına da konuşulmaz.
  const talk = g.talk.filter(t => byId(g, t.id).bot).map((t, k) => ({ id: t.id, to: t.to, kind: t.kind === "saw" ? "hunch" : t.kind, v: k + g.day + g.players.findIndex(p => p.id === t.id) }));
  enter(room, "vote", g.voteSec); g.talk = talk; tipsFor(room, adviseVote); push(room);
}
function finishVote(room) { const g = room.g; for (const p of living(g)) if (!p.bot && p.id in g.picks) g.votes[p.id] = g.picks[p.id]; resolveVote(g); enter(room, "result", TIME.result); }
function advance(room) {
  const g = room.g;
  if (g.phase === "reveal") beginNight(room);
  else if (g.phase === "night") finishNight(room);
  else if (g.phase === "dark") dawn(room);
  else if (g.phase === "morning") g.win ? enter(room, "win", Infinity) : beginVote(room);
  else if (g.phase === "vote") finishVote(room);
  else if (g.phase === "result") { if (g.win) enter(room, "win", Infinity); else { g.day++; beginNight(room); } }
}
function tick() {
  const t = sec();
  for (const room of [...rooms.values()]) try { // bir odadaki sorun diğerlerini durdurmaz
    const here = present(room).length; if (here) room.lastUse = t;
    if (t - room.lastUse > TIME.empty) { for (const m of room.members) { seats.delete(m.token); for (const r of m.streams) r.end(); } rooms.delete(room.code); continue; }
    if (here) { const host = room.members.find(m => m.pid === room.host); if (!host || isAway(host)) { room.host = present(room)[0].pid; push(room); } }
    const key = room.members.map(m => isAway(m) ? 0 : 1).join(""); if (key !== room.key) { room.key = key; push(room); }
    const g = room.g; if (!g || g.phase === "win") continue;
    if (!here) { g.until += t - (room.tickAt || t); g.since += t - (room.tickAt || t); room.tickAt = t; continue; } // kimse yokken saat durur
    room.tickAt = t; const wait = waitedFor(room), all = wait.every(p => g.done.has(p.id));
    if (t >= g.until || g.phase !== "dark" && all && (wait.length || t - g.since >= (TIME.lonely[g.phase] || 2))) advance(room);
  } catch (e) { console.error("Oda hatası", room.code, e); }
}

/* =====================================================================
   OYUNCUYA ÖZEL GÖRÜNÜM: telefona giden her şey burada tek tek yazılır.
   Oyun nesnesi hiçbir zaman olduğu gibi gönderilmez.
   ===================================================================== */
function viewOf(room, m) {
  const g = room.g, me = id => id === m.pid ? "me" : id, v = { seq: room.seq, code: room.code, host: room.host === m.pid, phase: g ? g.phase : "lobby" };
  if (!g) return { ...v, set: { ...room.set }, members: room.members.map(x => ({ id: me(x.pid), name: x.name, ...x.look, host: x.pid === room.host, away: isAway(x) })) };
  const self = byId(g, m.pid), over = g.phase === "win", s = g.settings, wait = waitedFor(room);
  Object.assign(v, {
    gid: g.gid, day: g.day, n: g.n, team: g.hidden ? "?" : g.team, hidden: g.hidden, over: !!g.win,
    settings: { eggGoal: s.eggGoal, thiefGoal: s.thiefGoal, goalPlayers: s.goalPlayers, startChickens: s.startChickens, nightSec: s.nightSec },
    left: over ? 0 : Math.max(0, Math.round((g.until - sec()) * 10) / 10), done: g.done.has(m.pid), pick: g.picks[m.pid] ? me(g.picks[m.pid]) : null, ready: wait.filter(p => g.done.has(p.id)).length, need: wait.length,
    players: g.players.map(p => { const x = { id: me(p.id), name: p.name, color: p.color, costume: p.costume, hat: p.hat, hutIdx: p.hutIdx, alive: p.alive, chickens: p.chickens, bot: p.bot, away: !p.bot && awayPlayer(room, p) }; if (p === self || over) { x.role = p.role; x.eggs = p.eggs; } return x; }),
    allies: self.knowsAlly ? g.players.filter(p => p !== self && p.role === "killer" && self.role === "killer").map(p => me(p.id)) : [],
    tip: g.tips[m.pid] ? { id: me(g.tips[m.pid].id), why: g.tips[m.pid].why } : null,
    chat: g.chat.map(c => ({ n: c.n, id: me(c.id), text: c.text }))
  });
  const w = self.watch; if (w && w.day === g.day && ["morning", "vote", "result"].includes(g.phase)) v.watch = { id: me(w.id), out: w.out, day: w.day, ...(w.out ? { side: w.side, names: w.names.map(me) } : {}) }; // yalnızca raporun sahibine
  if (g.phase === "morning") {
    const r = g.report; v.report = { day: r.day, victims: r.victims.map(x => ({ id: me(x.id), left: x.left, dead: x.dead, lost: x.lost })), saved: r.saved, stolen: r.stolen, foiled: r.foiled, emptyRaid: r.emptyRaid, noEggs: r.noEggs.map(me), gains: Object.fromEntries(Object.entries(r.gains).map(([id, n]) => [me(id), n])), mine: m.pid in r.mine ? { me: r.mine[m.pid] } : {} };
  }
  if (g.phase === "vote") v.talk = g.talk.map(t => ({ id: me(t.id), to: me(t.to), kind: t.kind, v: t.v }));
  if (g.phase === "result") { const r = g.result; v.result = { day: r.day, type: r.type, ids: r.ids.map(me), left: r.left, skips: r.skips.map(me), rows: r.rows.map(x => ({ id: me(x.id), voters: x.voters.map(me) })) }; }
  if (over) v.win = { team: g.win.team, id: g.win.id ? me(g.win.id) : null, text: g.win.text };
  return v;
}
function send(room, m) { if (!m.streams.size) return; const d = "data: " + JSON.stringify(viewOf(room, m)) + "\n\n"; for (const r of m.streams) r.write(d); }
function push(room) { room.seq++; if (room.queued) return; room.queued = true; setImmediate(() => { room.queued = false; for (const m of room.members) send(room, m); }); }

/* =====================================================================
   OYUNCU EYLEMLERİ: her istek sunucuda yeniden denetlenir
   ===================================================================== */
function act(room, m, b) {
  const g = room.g, host = room.host === m.pid, needHost = () => { if (!host) throw new Refuse("Bunu yalnızca odayı kuran yapabilir.", 403); };
  if (b.t === "ping") return;
  if (b.t === "leave") return removeMember(room, m);
  if (b.t === "look") { if (g) return; m.want = { name: cleanText(b.name, 12) || "Oyuncu", look: cleanLook(b.look) }; tidyLooks(room); return push(room); }
  if (b.t === "set") {
    needHost(); if (g) return; const s = room.set, q = b.set || {};
    if (Number.isInteger(q.size)) { const n = clamp(q.size, Math.max(MIN_SIZE, room.members.length), MAX_SIZE); if (n !== s.size) { s.size = n; if (s.team !== "?") s.team = bestTeam(n); } }
    s.team = oneOf(q.team, [...teamsFor(s.size), "?"], s.team); s.level = oneOf(q.level, Object.keys(LEVELS), s.level); s.pace = oneOf(q.pace, Object.keys(PACE), s.pace); if (typeof q.allies === "boolean") s.allies = q.allies;
    return push(room);
  }
  if (b.t === "start") { needHost(); if (!g) startGame(room); return; }
  if (b.t === "again") { needHost(); if (g?.phase === "win") { room.g = null; push(room); } return; }
  if (!g) return; const p = byId(g, m.pid);
  if (b.t === "chat") {
    if (!p.alive && g.phase !== "win") throw new Refuse("Elenen oyuncu yazamaz."); if (!["morning", "vote", "result", "win"].includes(g.phase)) throw new Refuse("Gece konuşulmaz.");
    const text = cleanText(b.text, 120); if (!text) return; if (sec() - m.chatAt < 1) throw new Refuse("Biraz yavaş yaz.", 429); m.chatAt = sec();
    g.chat.push({ n: (g.chatN = (g.chatN || 0) + 1), id: p.id, text }); g.chat = g.chat.slice(-30); return push(room);
  }
  if (b.key !== g.gid + g.day + g.phase || !p.alive || g.done.has(p.id)) return; // geç kalan istek bir sonraki aşamaya sayılmaz
  if (b.t !== "pick" && b.t !== "done") return;
  if (g.phase === "night" && ROLES[p.role].act || g.phase === "vote") {
    const id = b.id === "me" ? p.id : b.id, ok = g.phase === "night" ? nightTargets(g, p).some(x => x.id === id) : id === "SKIP" || living(g).some(x => x.id === id && x !== p);
    if (b.id == null && b.t === "pick") delete g.picks[p.id]; else if (ok) g.picks[p.id] = id; else throw new Refuse("Bu seçim yapılamaz.");
  }
  if (b.t === "done" && ["reveal", "night", "morning", "vote", "result"].includes(g.phase)) { g.done.add(p.id); push(room); }
}

/* =====================================================================
   HTTP: oyun sayfası, oda istekleri ve canlı yayın
   ===================================================================== */
const hits = new Map(); // adres başına dakikalık sınır: kod denemesini ve aşırı isteği keser
function limit(req, kind, max) { const ip = String(req.headers["x-forwarded-for"] || req.socket.remoteAddress).split(",")[0].trim(), k = kind + ip, t = sec(); let h = hits.get(k); if (!h || t > h.end) hits.set(k, h = { n: 0, end: t + 60 }); if (++h.n > max) throw new Refuse("Çok hızlı denedin. Bir dakika bekle.", 429); }
function readBody(req) { return new Promise((ok, no) => { let s = "", over = false; req.setEncoding("utf8"); req.on("data", d => { if (over) return; s += d; if (s.length > 4000) { over = true; no(new Refuse("İstek çok büyük.", 413)); } }); req.on("end", () => { if (over) return; try { const j = JSON.parse(s || "{}"); ok(j && typeof j === "object" ? j : {}); } catch (_) { no(new Refuse("Bozuk istek.")); } }); req.on("error", no); }); }
function seatOf(req) { const s = seats.get(String(req.headers.authorization || "").replace(/^Bearer /, "")); if (!s) throw new Refuse("Bu oda artık açık değil.", 404); return s; }
const HEAD = { "Cache-Control": "no-store, no-transform", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer" };
let page = null;
function servePage(req, res) {
  if (!page) { const raw = fs.readFileSync(path.join(__dirname, "index.html")); page = { raw, gz: zlib.gzipSync(raw, { level: 9 }), tag: '"' + crypto.createHash("sha1").update(raw).digest("hex").slice(0, 16) + '"' }; }
  const h = { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-cache", ETag: page.tag, Vary: "Accept-Encoding", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer" };
  if (req.headers["if-none-match"] === page.tag) { res.writeHead(304, h); return res.end(); }
  const gz = /\bgzip\b/.test(req.headers["accept-encoding"] || ""); res.writeHead(200, gz ? { ...h, "Content-Encoding": "gzip" } : h); res.end(req.method === "HEAD" ? undefined : gz ? page.gz : page.raw);
}
function serveStream(req, res) {
  const { room, m } = seatOf(req); if (m.streams.size >= 4) { const old = m.streams.values().next().value; m.streams.delete(old); old.end(); }
  res.writeHead(200, { ...HEAD, "Content-Type": "text/event-stream; charset=utf-8", "X-Accel-Buffering": "no" }); m.streams.add(res); m.seen = sec(); res.write("data: " + JSON.stringify(viewOf(room, m)) + "\n\n");
  const beat = setInterval(() => res.write(": .\n\n"), 15000); const close = () => { clearInterval(beat); if (m.streams.delete(res) && !m.streams.size) m.dropped = sec(); }; res.on("close", close); res.on("error", close);
}
async function handle(req, res) {
  const url = (req.url || "/").split("?")[0], json = (o, status = 200) => { res.writeHead(status, { ...HEAD, "Content-Type": "application/json; charset=utf-8" }); res.end(JSON.stringify(o)); };
  try {
    if (req.method === "GET" || req.method === "HEAD") { if (url === "/" || url === "/index.html") return servePage(req, res); if (url === "/healthz") return json({ ok: true }); if (url === "/api/stream") return serveStream(req, res); return json({ error: "Sayfa yok." }, 404); }
    if (req.method !== "POST") return json({ error: "Desteklenmiyor." }, 405);
    if (url === "/api/create") { limit(req, "c", 12); return json(createRoom(await readBody(req))); }
    if (url === "/api/join") { limit(req, "j", 30); return json(joinRoom(await readBody(req))); }
    if (url === "/api/act") { limit(req, "a", 1500); const { room, m } = seatOf(req), b = await readBody(req); m.seen = sec(); act(room, m, b); return json({ seq: room.seq }); }
    json({ error: "Sayfa yok." }, 404);
  } catch (e) { if (!(e instanceof Refuse)) console.error(e); if (!res.headersSent) json({ error: e instanceof Refuse ? e.message : "Sunucuda bir sorun oldu." }, e.status || 500); else res.end(); }
}
const server = http.createServer(handle);
if (require.main === module) {
  server.listen(process.env.PORT || 3000, "0.0.0.0", () => console.log("Köy açık, kapı numarası:", server.address().port));
  setInterval(() => { try { tick(); } catch (e) { console.error(e); } }, 400); setInterval(() => { const t = sec(); for (const [k, h] of hits) if (t > h.end) hits.delete(k); }, 60000).unref();
}
module.exports = { server, rooms, seats, TIME, PACE, tick, viewOf };
