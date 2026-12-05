// Online Simple Chess server: accounts, Elo matchmaking, and server-authoritative games.
// Uses only Node built-ins. Run: node server.js   (env: PORT, DATA_FILE)
const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const E = require("./engine.js");

// Square name for UCI notation: index 0 is a8, index 63 is h1.
const sqName = i => "abcdefgh"[i % 8] + (8 - (i >> 3));

const PORT = process.env.PORT || 3000;
const DATA = process.env.DATA_FILE || path.join(__dirname, "data.json");
const K = 8;                 // Elo change per ranked game (win +K, loss -K, draw 0)
const TIMES = [60, 180, 600, 900, 1800]; // allowed time controls, in seconds per side
const VARIANTS = ["chess", "abilities", "double"];   // online modes (checkers stays offline)

let db = { players: {} };
try { db = JSON.parse(fs.readFileSync(DATA, "utf8")); } catch (e) { /* first run */ }
db.requests = db.requests || [];   // friend requests: { id, from, to }
const save = () => fs.writeFileSync(DATA, JSON.stringify(db));

// Passwords are stored as salt:hash (scrypt). The server never keeps the password itself.
const hashPw = (pw, salt = crypto.randomBytes(16).toString("hex")) => salt + ":" + crypto.scryptSync(pw, salt, 64).toString("hex");
const checkPw = (pw, stored) => {
  const a = Buffer.from(hashPw(pw, stored.split(":")[0])), b = Buffer.from(stored);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};
const attempts = {};   // wrong-password counter per name: { count, until }

const queue = [];            // { id, v, t, joined }
let challenges = [];         // { id, from, to, v, t, created } direct challenges, expire after 60 s
const CHAL_TTL = 60000;
const games = {};            // gameId -> game
const playerGame = {};       // playerId -> gameId

const auth = req => {
  const t = req.headers["x-token"];
  return t ? Object.values(db.players).find(p => p.token === t) : undefined;
};

// Matchmaking: pair queued players of the same variant whose Elo is close.
// The allowed gap grows the longer the older player has waited.
function matchmake() {
  const now = Date.now();
  queue.sort((a, b) => a.joined - b.joined);
  for (let i = 0; i < queue.length; i++)
    for (let j = i + 1; j < queue.length; j++) {
      const A = queue[i], B = queue[j];
      if (A.v !== B.v || A.t !== B.t) continue;
      const pa = db.players[A.id], pb = db.players[B.id];
      const waited = (now - Math.min(A.joined, B.joined)) / 1000;
      const window = 100 + waited * 10;
      if (Math.abs(pa.elo - pb.elo) <= window) {
        queue.splice(j, 1); queue.splice(i, 1);
        startGame(pa.id, pb.id, A.v, A.t);
        return matchmake();
      }
    }
}

function startGame(x, y, v, t, ranked = true) {
  const [white, black] = Math.random() < 0.5 ? [x, y] : [y, x];
  const id = crypto.randomUUID();
  const state = E.start(v);
  const ms = t * 1000;
  const g = { id, v, t, white, black, state, keys: [E.key(state)], clock: { w: ms, b: ms }, last: Date.now(), over: null, eloChange: null, moves: [], reviewable: v === "chess", ranked };
  games[id] = g;
  playerGame[white] = id; playerGame[black] = id;
}

// Deduct time from the side to move; flag the game when it runs out.
function tickGame(g) {
  if (g.over) return;
  const now = Date.now(), k = g.state.w ? "w" : "b";
  g.clock[k] -= now - g.last; g.last = now;
  if (g.clock[k] <= 0) { g.clock[k] = 0; finish(g, k === "w" ? "b" : "w", "time"); }
}

// Result of the position after a move, or null if the game goes on.
function outcome(g) {
  const s = g.state;
  if (!E.legal(s).length)
    return E.inCheck(s, s.w) ? { winner: s.w ? "b" : "w", reason: "checkmate" } : { winner: null, reason: "stalemate" };
  if (s.half >= 100) return { winner: null, reason: "fifty-move rule" };
  const k = E.key(s);
  if (g.keys.filter(x => x === k).length >= 3) return { winner: null, reason: "repetition" };
  return null;
}

function finish(g, winner, reason) {
  if (g.over) return;
  g.over = { winner, reason };
  if (!g.ranked) { g.eloChange = { [g.white]: 0, [g.black]: 0 }; save(); return; } // friendly games are unrated
  const w = db.players[g.white], b = db.players[g.black];
  const dw = winner === "w" ? K : winner === "b" ? -K : 0;
  const db_ = winner === "b" ? K : winner === "w" ? -K : 0;
  g.eloChange = { [g.white]: dw, [g.black]: db_ };
  if (winner === "w") { w.wins++; b.losses++; }
  else if (winner === "b") { b.wins++; w.losses++; }
  else { w.draws++; b.draws++; }
  w.elo = Math.max(100, w.elo + dw);
  b.elo = Math.max(100, b.elo + db_);
  save();
}

// Checks a client's move against the server's own list of legal moves.
const same = (x, mv) => ["from", "to", "promo", "drop", "ab", "gi"].every(f => (x[f] ?? null) === (mv[f] ?? null));

function doMove(g, playerId, mv) {
  tickGame(g);
  if (g.over) return "The game is over.";
  const side = g.white === playerId ? "w" : "b";
  if ((g.state.w ? "w" : "b") !== side) return "It is not your turn.";
  const m = E.legal(g.state).find(x => same(x, mv));
  if (!m) return "That move is not legal.";
  g.state = E.apply(g.state, m);
  if (g.reviewable) g.moves.push(sqName(m.from) + sqName(m.to) + (m.promo || ""));
  g.keys.push(E.key(g.state));
  g.last = Date.now();
  const o = outcome(g);
  if (o) finish(g, o.winner, o.reason);
  return null;
}

// Direct challenges.
const liveChallenges = () => { const now = Date.now(); challenges = challenges.filter(c => now - c.created < CHAL_TTL); return challenges; };
const busy = id => queue.some(q => q.id === id) || (!!playerGame[id] && !games[playerGame[id]].over);
const incomingFor = p => liveChallenges().filter(c => c.to === p.id).map(c => ({ id: c.id, from: db.players[c.from].name, elo: db.players[c.from].elo, variant: c.v, time: c.t }));
const outgoingFor = p => { const c = liveChallenges().find(c => c.from === p.id); return c ? { to: db.players[c.to].name, variant: c.v, time: c.t } : null; };

// What one player may see: their own vanished pieces only. Opponent ghosts keep their
// slot in the array (so move indices still match) but reveal nothing.
function viewFor(g, side) {
  const s = g.state;
  const ghost = s.ghost.map(x => x.side === side ? { ...x } : { side: x.side, hidden: true });
  return { ...s, ghost, b: s.b.slice() };
}

// Friends and friend requests, sent with every state so the page can show them.
const socialFor = p => {
  const now = Date.now();
  const friends = (p.friends || []).map(id => db.players[id]).filter(Boolean).map(f => ({
    id: f.id, name: f.name, elo: f.elo,
    status: busy(f.id) ? "in a game" : (now - (f.lastSeen || 0) < 10000 ? "online" : "offline"),
  }));
  const requests = db.requests.filter(r => r.to === p.id && db.players[r.from]).map(r => ({ id: r.id, from: db.players[r.from].name }));
  return { friends, requests };
};
function stateFor(p) { p.lastSeen = Date.now(); return { ...stateFor0(p), social: socialFor(p) }; }
function stateFor0(p) {
  if (queue.some(q => q.id === p.id)) return { status: "queued", me: { name: p.name, elo: p.elo, hasPassword: !!p.pass }, incoming: incomingFor(p), outgoing: outgoingFor(p) };
  const gid = playerGame[p.id];
  if (!gid) return { status: "idle", me: { name: p.name, elo: p.elo, hasPassword: !!p.pass }, incoming: incomingFor(p), outgoing: outgoingFor(p) };
  const g = games[gid];
  tickGame(g);
  const side = g.white === p.id ? "w" : "b";
  const oppId = side === "w" ? g.black : g.white, opp = db.players[oppId];
  const lastMove = g.lastMove && !["G", "N"].includes(g.lastMove.ab) ? g.lastMove : null; // vanish moves stay secret
  return {
    status: g.over ? "over" : "playing",
    color: side === "w" ? "white" : "black",
    me: { name: p.name, elo: p.elo, hasPassword: !!p.pass },
    opponent: { name: opp.name, elo: opp.elo },
    variant: g.v,
    time: g.t,
    state: viewFor(g, side),
    clocks: g.clock,
    lastMove,
    over: g.over,
    incoming: g.over ? incomingFor(p) : [],
    outgoing: g.over ? outgoingFor(p) : null,
    moves: g.over && g.reviewable ? g.moves : null,
    eloChange: g.over ? g.eloChange[p.id] : 0,
  };
}

const send = (res, code, obj) => {
  res.writeHead(code, { "Content-Type": "application/json" });
  res.end(JSON.stringify(obj));
};

const server = http.createServer(async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Headers", "content-type,x-token");
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
  if (req.method === "OPTIONS") { res.writeHead(204); return res.end(); }

  let raw = "";
  for await (const c of req) raw += c;
  let body = {};
  try { body = raw ? JSON.parse(raw) : {}; } catch (e) { return send(res, 400, { error: "Bad JSON." }); }

  const url = new URL(req.url, "http://localhost");
  const route = req.method + " " + url.pathname;
  const p = auth(req);
  // Serves the Stockfish engine files (.js and .wasm) from the public folder.
  if (req.method === "GET" && !url.pathname.startsWith("/api/")) {
    const name = path.basename(url.pathname), file = path.join(__dirname, "public", name);
    if (/\.(js|wasm)$/.test(name) && fs.existsSync(file)) {
      res.writeHead(200, { "Content-Type": name.endsWith(".wasm") ? "application/wasm" : "application/javascript" });
      return res.end(fs.readFileSync(file));
    }
  }
  if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/index.html")) {
    try {
      const html = fs.readFileSync(path.join(__dirname, "public", "index.html"));
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      return res.end(html);
    } catch (e) { return send(res, 404, { error: "Page not found." }); }
  }

  try {
    if (route === "POST /api/register" || route === "POST /api/auth") {
      const name = String(body.name || "").trim(), pw = String(body.password || "");
      if (!/^[A-Za-z0-9 _-]{2,16}$/.test(name)) return send(res, 400, { error: "Name: 2-16 letters, numbers, spaces, _ or -." });
      const key = name.toLowerCase();
      const existing = Object.values(db.players).find(x => x.name.toLowerCase() === key);
      if (existing) {
        const lock = attempts[key];
        if (lock && lock.until > Date.now()) return send(res, 429, { error: "Too many wrong passwords. Wait a few minutes." });
        if (!existing.pass) return send(res, 403, { error: "This account has no password yet. Open the site on the device you first used and set one." });
        if (!checkPw(pw, existing.pass)) {
          const a = attempts[key] || { count: 0, until: 0 };
          a.count++;
          if (a.count >= 5) { a.until = Date.now() + 5 * 60000; a.count = 0; }
          attempts[key] = a;
          return send(res, 401, { error: "Wrong name or password." });
        }
        delete attempts[key];
        return send(res, 200, { token: existing.token, name: existing.name, elo: existing.elo });
      }
      if (pw.length < 6) return send(res, 400, { error: "Password must be at least 6 characters." });
      const id = crypto.randomUUID(), token = crypto.randomBytes(24).toString("hex");
      db.players[id] = { id, name, token, pass: hashPw(pw), elo: 1200, wins: 0, losses: 0, draws: 0 };
      save();
      return send(res, 200, { token, name, elo: 1200 });
    }
    if (route === "GET /api/leaderboard") {
      const top = Object.values(db.players).sort((a, b) => b.elo - a.elo).slice(0, 20)
        .map(x => ({ name: x.name, elo: x.elo, wins: x.wins, losses: x.losses, draws: x.draws }));
      return send(res, 200, { top });
    }
    if (!p) return send(res, 401, { error: "Not signed in." });

    if (route === "POST /api/set-password") {
      const pw = String(body.password || "");
      if (pw.length < 6) return send(res, 400, { error: "Password must be at least 6 characters." });
      p.pass = hashPw(pw);
      save();
      return send(res, 200, { ok: true });
    }
    if (route === "GET /api/me") return send(res, 200, { name: p.name, elo: p.elo, wins: p.wins, losses: p.losses, draws: p.draws, hasPassword: !!p.pass });
    if (route === "GET /api/state") return send(res, 200, stateFor(p));

    if (route === "POST /api/queue") {
      const v = VARIANTS.includes(body.variant) ? body.variant : "chess";
      const gid = playerGame[p.id];
      if (gid && !games[gid].over) return send(res, 400, { error: "You are already in a game." });
      const t = Number(body.time) || 180;
      if (!TIMES.includes(t)) return send(res, 400, { error: "Pick a time control." });
      if (!queue.some(q => q.id === p.id)) queue.push({ id: p.id, v, t, joined: Date.now() });
      delete playerGame[p.id];
      matchmake();
      return send(res, 200, stateFor(p));
    }
    if (route === "POST /api/challenge") {
      const target = body.toId ? db.players[body.toId] : Object.values(db.players).find(x => x.name.toLowerCase() === String(body.name || "").trim().toLowerCase());
      if (body.toId && !(p.friends || []).includes(body.toId)) return send(res, 400, { error: "You can only challenge friends this way." });
      if (!target) return send(res, 404, { error: "No player with that name." });
      if (target.id === p.id) return send(res, 400, { error: "You can't challenge yourself." });
      if (busy(target.id) || busy(p.id)) return send(res, 400, { error: "One of you is already in a game or searching." });
      const t = Number(body.time) || 180;
      if (!TIMES.includes(t)) return send(res, 400, { error: "Pick a time control." });
      const v = VARIANTS.includes(body.variant) ? body.variant : "chess";
      challenges = challenges.filter(c => c.from !== p.id);
      challenges.push({ id: crypto.randomUUID(), from: p.id, to: target.id, v, t, created: Date.now() });
      return send(res, 200, stateFor(p));
    }
    if (route === "POST /api/challenge/accept") {
      const c = liveChallenges().find(x => x.id === body.id && x.to === p.id);
      if (!c) return send(res, 404, { error: "That challenge has expired." });
      if (busy(c.from) || busy(p.id)) return send(res, 400, { error: "One of you is busy now." });
      challenges = challenges.filter(x => x.id !== c.id && x.from !== c.from && x.from !== p.id && x.to !== p.id);
      startGame(c.from, c.to, c.v, c.t, false);
      return send(res, 200, stateFor(p));
    }
    if (route === "POST /api/friends/request") {
      const target = Object.values(db.players).find(x => x.name.toLowerCase() === String(body.name || "").trim().toLowerCase());
      if (!target) return send(res, 404, { error: "No player with that name." });
      if (target.id === p.id) return send(res, 400, { error: "You can't add yourself." });
      if ((p.friends || []).includes(target.id)) return send(res, 400, { error: "You're already friends." });
      if (db.requests.some(r => (r.from === p.id && r.to === target.id) || (r.from === target.id && r.to === p.id)))
        return send(res, 400, { error: "A request is already pending between you." });
      db.requests.push({ id: crypto.randomUUID(), from: p.id, to: target.id });
      save();
      return send(res, 200, stateFor(p));
    }
    if (route === "POST /api/friends/accept") {
      const r = db.requests.find(x => x.id === body.id && x.to === p.id);
      if (!r) return send(res, 404, { error: "That request is gone." });
      const other = db.players[r.from];
      db.requests = db.requests.filter(x => x.id !== r.id);
      p.friends = [...new Set([...(p.friends || []), other.id])];
      other.friends = [...new Set([...(other.friends || []), p.id])];
      save();
      return send(res, 200, stateFor(p));
    }
    if (route === "POST /api/friends/decline") {
      db.requests = db.requests.filter(x => !(x.id === body.id && x.to === p.id));
      save();
      return send(res, 200, stateFor(p));
    }
    if (route === "POST /api/friends/remove") {
      const other = db.players[body.id];
      p.friends = (p.friends || []).filter(id => id !== body.id);
      if (other) other.friends = (other.friends || []).filter(id => id !== p.id);
      save();
      return send(res, 200, stateFor(p));
    }
    if (route === "POST /api/challenge/decline") {
      challenges = challenges.filter(x => x.id !== body.id);
      return send(res, 200, stateFor(p));
    }
    if (route === "POST /api/challenge/cancel") {
      challenges = challenges.filter(x => x.from !== p.id);
      return send(res, 200, stateFor(p));
    }
    if (route === "POST /api/leave") {
      const i = queue.findIndex(q => q.id === p.id);
      if (i >= 0) queue.splice(i, 1);
      return send(res, 200, stateFor(p));
    }
    if (route === "POST /api/move") {
      const gid = playerGame[p.id];
      if (!gid) return send(res, 400, { error: "You are not in a game." });
      const g = games[gid];
      const err = doMove(g, p.id, body.move || {});
      if (err) return send(res, 400, { error: err, ...stateFor(p) });
      g.lastMove = { from: body.move.from, to: body.move.to, ab: body.move.ab };
      return send(res, 200, stateFor(p));
    }
    if (route === "POST /api/resign") {
      const gid = playerGame[p.id];
      if (!gid) return send(res, 400, { error: "You are not in a game." });
      const g = games[gid];
      if (!g.over) finish(g, g.white === p.id ? "b" : "w", "resignation");
      return send(res, 200, stateFor(p));
    }
    return send(res, 404, { error: "Not found." });
  } catch (e) {
    return send(res, 500, { error: String(e) });
  }
});

if (require.main === module) server.listen(PORT, () => console.log("Simple Chess server on port " + PORT));
module.exports = { server };
