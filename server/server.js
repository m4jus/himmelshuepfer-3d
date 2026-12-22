// Himmelshüpfer 3D: liefert das Spiel aus und betreibt eine gemeinsame Arena per WebSocket.
// Wer die Seite öffnet, ist dabei. Rennen starten automatisch nach Zeit.
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

const seconds = (name, def) => { const v = parseFloat(process.env[name]); return (v >= 0 ? v : def) * 1000; };
const PORT = +process.env.PORT || 8080;
const STATIC_DIR = process.env.STATIC_DIR || path.join(__dirname, '..');
const PAUSE_MS = seconds('PAUSE_SECONDS', 3);  // Pause zwischen zwei Rennen
const RACE_MS = seconds('RACE_SECONDS', 0);    // längste Dauer eines Rennens, 0 = unbegrenzt
const HIGHSCORE_FILE = path.resolve(process.env.HIGHSCORE_FILE || path.join(__dirname, 'data', 'highscores.txt'));
// Jedes n-te Rennen ist ein Teamrennen, sobald mindestens 4 mitfliegen. 0 = nie
const TEAM_EVERY = Math.max(0, Math.round(process.env.TEAM_EVERY === undefined ? 3 : +process.env.TEAM_EVERY || 0));
const WORLDS = ['sky', 'hell', 'ice', 'space', 'sea'];
const EMOTES = 6;
// Zuschauer-Items und ihr Preis in Coins
const ITEMS = { hex: 1, ink: 2, meteor: 3 };
const START_COINS = 2, MAX_COINS = 20;
const COUNTDOWN_MS = 3000;
const IDLE_MS = 4000;  // wer im Rennen so lange nichts sendet, scheidet aus
const MAX_PLAYERS = 32;
const MAX_SOCKETS = 100;         // offene Verbindungen insgesamt
const JOIN_MS = 10000;           // wer so lange nicht beitritt, fliegt raus
const MAX_BUFFER = 1 << 20;      // so viel darf sich für eine langsame Verbindung stauen
const COLORS = ['#ff5a1f', '#5fd8ff', '#ffd23f', '#b07cff', '#5dff7a', '#ff4d9d', '#ffffff', '#ff9a3c'];

// SERVER: öffentliche Adresse, mit der sich die Browser verbinden. Leer = die Adresse, unter der die Seite geöffnet wurde.
function serverUrl(raw) {
  raw = (raw || '').trim();
  if (!raw) return '';
  if (!/^[a-z]+:\/\//i.test(raw)) raw = 'https://' + raw;
  let u; try { u = new URL(raw.replace(/^ws/i, 'http')); } catch (e) { u = null; }
  if (!u || !/^https?:$/.test(u.protocol)) { console.error('SERVER is not a valid address, example: SERVER=http://localhost:8080'); process.exit(1); }
  return (u.origin + u.pathname).replace(/\/+$/, '');
}
const SERVER = serverUrl(process.env.SERVER);

const esc = s => s.replace(/[&"<>]/g, c => '&#' + c.charCodeAt(0) + ';');
const raw = fs.readFileSync(path.join(STATIC_DIR, 'index.html'), 'utf8'), build = crypto.createHash('sha256').update(raw).digest('hex').slice(0, 12);
const page = raw.replace('<meta name="game-build" content="">', () => '<meta name="game-build" content="' + build + '">')
  .replace('<meta name="game-server" content="">', () => '<meta name="game-server" content="' + esc(SERVER) + '">');
const file = f => fs.readFileSync(path.join(STATIC_DIR, f));
const lib = f => fs.readFileSync(path.join(STATIC_DIR, 'lib', f));
// Nur diese Dateien werden ausgeliefert
const FILES = {
  __proto__: null,
  '/': [page, 'text/html; charset=utf-8'],
  '/index.html': [page, 'text/html; charset=utf-8'],
  '/lib/three.min.js': [lib('three.min.js'), 'text/javascript; charset=utf-8'],
  '/lib/three-LICENSE': [lib('three-LICENSE'), 'text/plain; charset=utf-8'],
  '/manifest.webmanifest': [file('manifest.webmanifest'), 'application/manifest+json; charset=utf-8'],
  '/icons/icon-192.png': [file('icons/icon-192.png'), 'image/png'],
  '/icons/icon-512.png': [file('icons/icon-512.png'), 'image/png'],
  '/healthz': ['ok', 'text/plain']
};
for (const f of Object.values(FILES)) f.push('"' + crypto.createHash('sha256').update(f[0]).digest('base64url') + '"'); // ETag
// Der Browser führt nur die eigenen Skripte aus, eingebettete nur mit passender Prüfsumme
const hashes = [...page.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => "'sha256-" + crypto.createHash('sha256').update(m[1]).digest('base64') + "'");
const HEADERS = {
  'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Content-Security-Policy': ["default-src 'none'", "script-src 'self' " + hashes.join(' '), "style-src 'unsafe-inline' https://fonts.googleapis.com", 'font-src https://fonts.gstatic.com',
    "img-src 'self' data: blob:", "connect-src 'self' ws: wss:", "manifest-src 'self'", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'self'"].join('; ')
};
const server = http.createServer((req, res) => {
  const f = FILES[(req.url || '/').split('?')[0]];
  if (!f || (req.method !== 'GET' && req.method !== 'HEAD')) { res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('not found'); return; }
  const headers = { 'Content-Type': f[1], ETag: f[2], ...HEADERS };
  if ((req.headers['if-none-match'] || '').includes(f[2])) { res.writeHead(304, headers); res.end(); return; }
  res.writeHead(200, headers);
  res.end(req.method === 'HEAD' ? undefined : f[0]);
});

// Eingaben kommen von Fremden: nur Text und Zahlen annehmen, nie Objekte umwandeln
const cleanName = n => (typeof n === 'string' ? n.slice(0, 200) : '').replace(/[^\p{L}\p{N} _-]/gu, '').trim().slice(0, 16);
const num = (v, lo, hi) => { v = typeof v === 'number' || typeof v === 'string' ? +v : NaN; return Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : 0; };

// ---------- Bestenliste: Textdatei, eine Zeile je Eintrag: Punkte<Tab>Name<Tab>Welt<Tab>Datum ----------
// Behalten werden der beste Wert pro Name und die Tagesbestwerte der letzten 7 Tage (für „heute“ und „diese Woche“).
const KEEP = 100, KEEP_RECENT = 500;
const day = (back = 0) => { const d = new Date(); d.setDate(d.getDate() - back); return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-'); };
const monday = () => day((new Date().getDay() + 6) % 7);
let scores = [], fileOk = true, readable = true;
// Bester Eintrag pro Name seit einem Datum, absteigend
function ranking(since = '') {
  const seen = new Set();
  return scores.filter(e => { const k = e.name.toLowerCase(); if (e.date < since || seen.has(k)) return false; seen.add(k); return true; });
}
function tidy() {
  scores.sort((a, b) => b.score - a.score);
  const keep = new Set(ranking().slice(0, KEEP)), week = day(6);
  scores.filter(e => e.date >= week).slice(0, KEEP_RECENT).forEach(e => keep.add(e));
  scores = scores.filter(e => keep.has(e));
}
function loadScores() {
  try {
    scores = fs.readFileSync(HIGHSCORE_FILE, 'utf8').split(/\r?\n/).map(l => l.split('\t'))
      .map(([s, n, w, d]) => ({ score: Math.round(num(s, 0, 1e6)), name: cleanName(n), world: WORLDS.includes(w) ? w : 'hell', date: /^\d{4}-\d\d-\d\d$/.test(d) ? d : '' }))
      .filter(e => e.score > 0 && e.name);
    tidy();
  } catch (e) { if (e.code !== 'ENOENT') { readable = false; fail(e); } }
  try { fs.mkdirSync(path.dirname(HIGHSCORE_FILE), { recursive: true }); fs.appendFileSync(HIGHSCORE_FILE, ''); } catch (e) { fail(e); }
}
function fail(e) { if (fileOk) console.error('High score file is not usable, scores last until restart only: ' + e.message); fileOk = false; }
function saveScores() {
  if (!readable) return; // nicht lesbar heißt nicht leer: nie überschreiben
  const text = scores.map(e => [e.score, e.name, e.world, e.date].join('\t') + '\n').join(''), tmp = HIGHSCORE_FILE + '.tmp';
  try { fs.writeFileSync(tmp, text); fs.renameSync(tmp, HIGHSCORE_FILE); fileOk = true; }
  catch (e) { try { fs.writeFileSync(HIGHSCORE_FILE, text); fileOk = true; } catch (err) { fail(err); } } // z. B. einzeln eingehängte Datei
}
function record(p) {
  if (!p.score) return;
  const date = day(), key = p.name.toLowerCase();
  const old = scores.find(e => e.date === date && e.name.toLowerCase() === key);
  if (old && old.score >= p.score) return;
  const first = !scores.length || p.score > scores[0].score;
  scores = scores.filter(e => e !== old);
  scores.push({ score: p.score, name: p.name, world: race.world, date });
  tidy(); saveScores();
  if (first) broadcast({ t: 'record', name: p.name, s: p.score });
}
loadScores();

// ---------- Arena ----------
const players = new Map(); // id -> Spieler
let nextId = 1, phase = 'wait', until = 0, last = [], lastTeams = null, race = null, raceNo = 0;

const sendRaw = (ws, s) => { if (ws.readyState !== 1) return; if (ws.bufferedAmount > MAX_BUFFER) ws.terminate(); else ws.send(s); };
const send = (ws, msg) => sendRaw(ws, JSON.stringify(msg));
const broadcast = msg => { const s = JSON.stringify(msg); for (const p of players.values()) sendRaw(p.ws, s); };
let dirty = false; // Name, Aussehen und Bereitschaft werden gesammelt verschickt, höchstens 10-mal pro Sekunde
const cleanLook = l => { const o = {}; for (const k of ['skin', 'hat', 'trail']) o[k] = l && typeof l[k] === 'string' && /^[a-z]{1,12}$/.test(l[k]) ? l[k] : ''; return o; };
const info = p => ({ look: p.look, coins: p.coins, streak: p.streak, team: p.team, id: p.id, name: p.name, color: p.color, ready: p.ready, racing: p.racing, alive: p.alive, score: p.score });
const anyReady = () => [...players.values()].some(p => p.ready);
function sendState() {
  dirty = false;
  const now = Date.now(), list = [...players.values()].map(info), tops = { all: ranking().slice(0, 10), week: ranking(monday()).slice(0, 10), day: ranking(day()).slice(0, 10) };
  // left = null: kein Ende festgelegt (unbegrenztes Rennen oder niemand bereit)
  const left = until === Infinity || (phase === 'wait' && !anyReady()) ? null : Math.max(0, until - now);
  const r = phase === 'play' ? { seed: race.seed, world: race.world, time: now - race.go, teams: race.teams } : null;
  for (const p of players.values()) send(p.ws, { t: 'state', you: p.id, phase, left, race: r, players: list, last, lastTeams, tops, top: tops.all, build });
}
function startRace() {
  const go = Date.now() + COUNTDOWN_MS;
  phase = 'play'; until = RACE_MS ? go + RACE_MS : Infinity;
  race = { seed: crypto.randomInt(2 ** 32 - 1), world: WORLDS[crypto.randomInt(WORLDS.length)], go, teams: false };
  // Wer nicht bereit ist (Tab inaktiv, nur Zuschauer, gerade im Menü), schaut zu
  for (const p of players.values()) Object.assign(p, { racing: p.ready, alive: p.ready, score: 0, diedAt: 0, pos: null, seen: go, team: null, zapAt: 0, trollAt: 0 });
  const racers = [...players.values()].filter(p => p.racing);
  raceNo++;
  if (TEAM_EVERY && racers.length >= 4 && raceNo % TEAM_EVERY === 0) {
    race.teams = true;
    for (let i = racers.length - 1; i > 0; i--) { const j = crypto.randomInt(i + 1); [racers[i], racers[j]] = [racers[j], racers[i]]; }
    racers.forEach((p, i) => { p.team = i % 2; });
  }
  sendState();
  broadcast({ t: 'start', seed: race.seed, world: race.world, delay: COUNTDOWN_MS });
}
function endRace() {
  const now = Date.now();
  for (const p of players.values()) if (p.alive) record(p);
  // Bei Gleichstand gewinnt, wer länger überlebt hat
  last = [...players.values()].filter(p => p.racing)
    .sort((a, b) => b.score - a.score || (b.diedAt || now) - (a.diedAt || now));
  lastTeams = null;
  if (race.teams && last.length) {
    // Punkte zählen zusammen. Bei ungleicher Größe wird das kleinere Team hochgerechnet
    const size = [0, 1].map(t => last.filter(p => p.team === t).length), big = Math.max(...size);
    lastTeams = [0, 1].map(t => size[t] ? Math.round(last.filter(p => p.team === t).reduce((a, p) => a + p.score, 0) * big / size[t]) : 0);
  } else if (last.length > 1) {
    // Siegesserie zählt nur gegen andere
    last.forEach((p, i) => { p.streak = i === 0 && p.score > 0 ? p.streak + 1 : 0; });
  }
  last = last.map(info);
  for (const p of players.values()) if (!p.racing) addCoins(p, 1); // auch reine Zuschauer bekommen etwas
  phase = 'wait'; until = now + PAUSE_MS;
  for (const p of players.values()) p.racing = p.alive = false;
  broadcast({ t: 'end', results: last, teams: lastTeams });
  sendState();
}
// Mehr Punkte, als die Flugzeit hergibt, sind nicht möglich (höchstens Tempo 36, Mauerabstand 34, 5 Punkte je Mauer)
const plausible = s => Math.min(Math.round(num(s, 0, 1e6)), 5 * Math.max(0, Math.ceil(((Date.now() - race.go) / 1000 + 2) * 36 / 34)));
function addCoins(p, n) { p.coins = Math.max(0, Math.min(MAX_COINS, p.coins + n)); send(p.ws, { t: 'coins', n: p.coins }); }
function kill(p) {
  p.alive = false; p.diedAt = Date.now(); p.pos = null;
  broadcast({ t: 'dead', id: p.id, s: p.score });
  addCoins(p, 1 + Math.floor(p.score / 5)); // Punkte werden zu Coins
  record(p);
}
setInterval(() => {
  const now = Date.now(), all = [...players.values()];
  if (!all.length) { phase = 'wait'; last = []; return; }
  if (dirty) sendState();
  if (phase === 'wait') { if (!anyReady()) until = now + PAUSE_MS; else if (now >= until) startRace(); return; }
  for (const p of all) if (p.alive && now - p.seen > IDLE_MS) kill(p);
  if (now >= until || !all.some(p => p.alive)) { endRace(); return; }
  const pos = all.filter(p => p.alive && p.pos).map(p => [p.id, ...p.pos, p.score]);
  for (const p of all) p.pos = null; // nur neue Positionen weitergeben
  if (pos.length) broadcast({ t: 'snap', p: pos });
}, 100);

const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 1024 });
wss.on('connection', ws => {
  ws.on('error', () => {});
  if (wss.clients.size > MAX_SOCKETS) { ws.close(1013); setTimeout(() => ws.terminate(), 1000); return; }
  let me = null, budget = 60;
  const joinTimer = setTimeout(() => { if (!me) ws.terminate(); }, JOIN_MS);
  const refill = setInterval(() => { budget = 60; }, 1000);
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });
  ws.on('message', raw => {
    if (--budget < 0) { if (budget < -600) ws.terminate(); return; } // Dauerfeuer
    let m; try { m = JSON.parse(raw); } catch (e) { return; }
    if (!m || typeof m !== 'object') return;
    // Eine fehlerhafte Nachricht trennt nur den Absender, nie den ganzen Server
    try { handle(m); } catch (e) { console.error('Dropped a client after a bad message: ' + e.message); ws.terminate(); }
  });
  function handle(m) {
    if (m.t === 'join' && !me) {
      if (players.size >= MAX_PLAYERS) { send(ws, { t: 'full' }); return; }
      if (!players.size) { phase = 'wait'; last = []; lastTeams = null; until = Date.now() + PAUSE_MS; }
      const id = nextId++, used = [...players.values()].map(p => p.color);
      me = { id, ws, name: cleanName(m.name) || 'Bird ' + id, ready: m.ready !== false, look: cleanLook(m.look), streak: 0, team: null, zapAt: 0, emoteAt: 0, coins: START_COINS, coinAt: 0, trollAt: 0, color: COLORS.find(c => !used.includes(c)) || COLORS[id % COLORS.length], racing: false, alive: false, score: 0, diedAt: 0, seen: 0, pos: null };
      players.set(id, me); sendState();
    } else if (!me) return;
    else if (m.t === 'name') { me.name = cleanName(m.name) || 'Bird ' + me.id; dirty = true; }
    else if (m.t === 'ready') {
      const v = !!m.v; if (v === me.ready) return;
      if (v && phase === 'wait' && !anyReady()) until = Date.now() + PAUSE_MS;
      me.ready = v; dirty = true;
    }
    else if (m.t === 'look') { me.look = cleanLook(m.look); dirty = true; }
    else if (m.t === 'emote') {
      const now = Date.now(), i = Math.round(num(m.i, 0, EMOTES - 1)); if (now - me.emoteAt < 1000) return;
      me.emoteAt = now; broadcast({ t: 'emote', id: me.id, name: me.name, i });
    } else if (m.t === 'coin' && phase === 'play' && me.alive) {
      const now = Date.now(); if (now - me.coinAt > 800) { me.coinAt = now; addCoins(me, 1); }
    } else if (m.t === 'buy' && phase === 'play' && !me.alive && typeof m.k === 'string' && Object.hasOwn(ITEMS, m.k)) {
      const now = Date.now(), to = players.get(m.id);
      if (!to || !to.alive || now < race.go) return;
      if (me.coins < ITEMS[m.k]) { send(ws, { t: 'nobuy', why: 'Not enough coins' }); return; }
      if (now - to.trollAt < 3000) { send(ws, { t: 'nobuy', why: to.name + ' needs a moment' }); return; } // nicht alle auf einmal
      to.trollAt = now; addCoins(me, -ITEMS[m.k]);
      broadcast({ t: 'troll', k: m.k, id: to.id, to: to.name, by: me.name });
    } else if (m.t === 'zap' && phase === 'play' && me.alive && ['ink', 'gust'].includes(m.k)) {
      const now = Date.now(); if (now - me.zapAt < 2000 || now < race.go) return; me.zapAt = now;
      const dir = crypto.randomInt(2) ? 1 : -1;
      for (const p of players.values()) if (p.alive && p !== me && (!race.teams || p.team !== me.team)) send(p.ws, { t: 'zap', k: m.k, name: me.name, dir });
    }
    else if (m.t === 'pos' && phase === 'play' && me.alive) {
      me.seen = Date.now(); me.score = plausible(m.s);
      me.pos = [num(m.x, -10, 10), num(m.y, -5, 20), num(m.d, 0, 1e7)];
    } else if (m.t === 'dead' && phase === 'play' && me.alive) { me.score = plausible(m.s); kill(me); }
  }
  ws.on('close', () => {
    clearInterval(refill); clearTimeout(joinTimer);
    if (me) { players.delete(me.id); if (me.alive) record(me); broadcast({ t: 'left', id: me.id }); sendState(); }
  });
});
// Tote Verbindungen aufräumen
setInterval(() => {
  for (const ws of wss.clients) { if (!ws.isAlive) { ws.terminate(); continue; } ws.isAlive = false; ws.ping(); }
}, 15000);

server.listen(PORT, () => console.log('Sky Hopper 3D listening on port ' + PORT + ', players connect to ' + (SERVER || 'the address they opened') + ', high scores: ' + HIGHSCORE_FILE));
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { for (const p of players.values()) if (p.alive) record(p); process.exit(0); });
