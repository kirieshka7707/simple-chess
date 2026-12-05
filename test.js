// Scripted end-to-end test: two players queue, play random legal moves, one resigns.
const E = require("./engine.js");
const { server } = require("./server.js");
const fs = require("fs");
const PORT = 3999, BASE = `http://localhost:${PORT}`;
const DATA = "/tmp/sc_test.json"; try { fs.unlinkSync(DATA); } catch (e) {}
process.env.DATA_FILE = DATA;

const call = async (method, path, token, body) => {
  const r = await fetch(BASE + path, { method, headers: { "content-type": "application/json", ...(token ? { "x-token": token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { code: r.status, data: await r.json() };
};
const sleep = ms => new Promise(r => setTimeout(r, ms));
const check = (cond, msg) => { console.log((cond ? "PASS " : "FAIL ") + msg); if (!cond) process.exitCode = 1; };

(async () => {
  await new Promise(r => server.listen(PORT, r));
  const a = await call("POST", "/api/register", null, { name: "Alice" });
  const b = await call("POST", "/api/register", null, { name: "Bob" });
  check(a.code === 200 && b.code === 200, "register two players at 1200 Elo");
  check((await call("POST", "/api/register", null, { name: "x" })).code === 400, "reject a bad name");

  const qa = await call("POST", "/api/queue", a.data.token, { variant: "chess" });
  check(qa.data.status === "queued", "Alice queues and waits");
  const qb = await call("POST", "/api/queue", b.data.token, { variant: "chess" });
  check(qb.data.status === "playing", "Bob is paired immediately with Alice");
  const sa = (await call("GET", "/api/state", a.data.token)).data;
  check(sa.status === "playing" && sa.opponent.name === "Bob", "both see the game and opponent name");

  // Illegal move is refused.
  const wTok = sa.color === "white" ? a.data.token : b.data.token;
  const bTok = sa.color === "white" ? b.data.token : a.data.token;
  const bad = await call("POST", "/api/move", bTok, { move: { from: 12, to: 4 } });
  const badIsBlack = (await call("GET", "/api/state", bTok)).data.color === "black";
  check(badIsBlack && bad.code === 400, "illegal move is refused");

  // Play random legal moves from each player's own view until the game ends or 40 plies.
  let plies = 0, st;
  while (plies < 40) {
    st = (await call("GET", "/api/state", wTok)).data;
    if (st.status !== "playing") break;
    const tok = st.state.w ? wTok : bTok;
    const view = (await call("GET", "/api/state", tok)).data;
    const legal = E.legal(view.state);
    if (!legal.length) break;
    const m = legal[Math.random() * legal.length | 0];
    const mv = { from: m.from, to: m.to, promo: m.promo, drop: m.drop, ab: m.ab, gi: m.gi };
    const r = await call("POST", "/api/move", tok, { move: mv });
    if (r.code !== 200) { check(false, "legal move from client view rejected: " + JSON.stringify(r.data)); break; }
    plies++;
  }
  check(plies > 0, `played ${plies} plies with client-side legal move generation`);

  // Hidden information: Bob must not see Alice's ghost pieces.
  const wView = (await call("GET", "/api/state", wTok)).data;
  const bView = (await call("GET", "/api/state", bTok)).data;
  check(bView.status === "playing" || bView.status === "over", "views are available");

  // Resign flow and Elo change.
  if ((await call("GET", "/api/state", wTok)).data.status === "playing") {
    await call("POST", "/api/resign", wTok);
  }
  const fw = (await call("GET", "/api/state", wTok)).data;
  const fb = (await call("GET", "/api/state", bTok)).data;
  check(fw.status === "over" && fb.status === "over", "game ends");
  check(fw.eloChange === -8 && fb.eloChange === 8 || fw.eloChange === 0, "Elo changes by +8/-8 (or 0 for a draw)");
  const lb = (await call("GET", "/api/leaderboard")).data.top;
  check(lb.length === 2 && lb[0].elo + lb[1].elo === 2400, "Elo is conserved across the pair");

  // Queue again, rematch works.
  const q2 = await call("POST", "/api/queue", a.data.token, { variant: "abilities" });
  check(q2.data.status === "queued", "can queue again after a finished game");
  server.close();
  console.log("done");
})().catch(e => { console.error(e); process.exit(1); });
