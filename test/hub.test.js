import test from "node:test";
import assert from "node:assert/strict";
import { setup, flush, last } from "./helpers.js";
import { LIMITS } from "../server/hub.js";

async function player(env, id, name) {
  const ws = env.raw();
  await flush();
  ws.send(JSON.stringify({ t: "hello", playerId: id, username: name, level: 2, status: "lobby" }));
  return ws;
}

test("hello: welcome, chat history, and everyone sees the online list", async () => {
  const env = setup();
  const a = await player(env, "p_aaaa", "Asha");
  assert.equal(last(a, "welcome").playerId, "p_aaaa");
  assert.deepEqual(last(a, "chat").messages, []);
  const b = await player(env, "p_bbbb", "Bala");
  assert.deepEqual(last(a, "online").players.map((p) => p.username), ["Bala"]);
  assert.deepEqual(last(b, "online").players.map((p) => p.username), ["Asha"]);
});

test("commands before hello are refused; bad ids and bad json are refused", async () => {
  const env = setup();
  const a = env.raw();
  await flush();
  a.send(JSON.stringify({ t: "find" }));
  assert.equal(last(a, "error").reason, "hello_first");
  a.send(JSON.stringify({ t: "hello", playerId: "x" }));
  assert.equal(last(a, "error").reason, "bad_player_id");
  a.send("{not json");
  assert.equal(last(a, "error").reason, "bad_json");
  a.send(JSON.stringify({ t: "ping", c: 7 }));
  assert.equal(last(a, "pong").c, 7);
});

test("quick match: alone -> find{matched:false}; second finder pairs with the waiting one as host", async () => {
  const env = setup();
  const a = await player(env, "p_aaaa", "Asha");
  a.send(JSON.stringify({ t: "find" }));
  assert.deepEqual(last(a, "find"), { t: "find", matched: false, anyOtherOnline: false });
  const b = await player(env, "p_bbbb", "Bala");
  b.send(JSON.stringify({ t: "find" }));
  const ma = last(a, "matched");
  const mb = last(b, "matched");
  assert.equal(ma.role, "host");
  assert.equal(mb.role, "guest");
  assert.equal(ma.roomId, mb.roomId);
  assert.equal(ma.opponentName, "Bala");
  assert.equal(mb.opponentName, "Asha");
});

test("challenge: a target in the lobby is paired and hosts", async () => {
  const env = setup();
  const a = await player(env, "p_aaaa", "Asha");
  const b = await player(env, "p_bbbb", "Bala");
  b.send(JSON.stringify({ t: "find", targetPlayerId: "p_aaaa" }));
  assert.equal(last(a, "matched").role, "host");
  assert.equal(last(b, "matched").role, "guest");
});

test("relay: host state goes to the guest, guest actions go to the host, nobody else", async () => {
  const env = setup();
  const a = await player(env, "p_aaaa", "Asha");
  const b = await player(env, "p_bbbb", "Bala");
  const c = await player(env, "p_cccc", "Chitra");
  b.send(JSON.stringify({ t: "find", targetPlayerId: "p_aaaa" }));
  a.send(JSON.stringify({ t: "state", state: { elapsedSec: 5, players: {} } }));
  assert.equal(last(b, "state").state.elapsedSec, 5);
  b.send(JSON.stringify({ t: "actions", actions: [{ type: "build", typeId: "home" }, 7, null] }));
  assert.deepEqual(last(a, "actions").actions, [{ type: "build", typeId: "home" }]);
  // Roles are enforced: the guest cannot push state, the host cannot push actions.
  b.send(JSON.stringify({ t: "state", state: { elapsedSec: 99 } }));
  assert.equal(last(a, "state"), undefined);
  a.send(JSON.stringify({ t: "actions", actions: [{ type: "x" }] }));
  assert.equal(last(b, "actions"), undefined);
  assert.equal(last(c, "state"), undefined);
  assert.equal(last(c, "actions"), undefined);
});

test("drop and return inside the grace keeps the match; the guest gets the latest state back", async () => {
  const env = setup();
  const a = await player(env, "p_aaaa", "Asha");
  const b = await player(env, "p_bbbb", "Bala");
  b.send(JSON.stringify({ t: "find", targetPlayerId: "p_aaaa" }));
  a.send(JSON.stringify({ t: "state", state: { elapsedSec: 10, players: {} } }));
  b.close();
  assert.equal(last(a, "opponent").online, false);
  env.advance(LIMITS.graceMs - 1000);
  const b2 = await player(env, "p_bbbb", "Bala");
  assert.equal(last(b2, "welcome").room.role, "guest");
  assert.equal(last(b2, "state").state.elapsedSec, 10);
  assert.equal(last(a, "opponent").online, true);
  env.advance(5000);
  assert.equal(last(a, "opponent_left"), undefined);
});

test("away past the grace: the other side is told opponent_left and returns to the lobby", async () => {
  const env = setup();
  const a = await player(env, "p_aaaa", "Asha");
  const b = await player(env, "p_bbbb", "Bala");
  b.send(JSON.stringify({ t: "find", targetPlayerId: "p_aaaa" }));
  b.close();
  env.advance(LIMITS.graceMs + 1000);
  assert.ok(last(a, "opponent_left"));
  const b2 = await player(env, "p_bbbb", "Bala");
  assert.equal(last(b2, "welcome").room, null);
});

test("leave ends the room for both; a new find works afterwards", async () => {
  const env = setup();
  const a = await player(env, "p_aaaa", "Asha");
  const b = await player(env, "p_bbbb", "Bala");
  b.send(JSON.stringify({ t: "find", targetPlayerId: "p_aaaa" }));
  a.send(JSON.stringify({ t: "leave" }));
  assert.ok(last(b, "opponent_left"));
  b.send(JSON.stringify({ t: "find" }));
  assert.equal(last(b, "find").matched, false);
  assert.equal(last(b, "find").anyOtherOnline, true);
});

test("a second socket with the same tab id replaces the first", async () => {
  const env = setup();
  const a1 = await player(env, "p_aaaa", "Asha");
  const a2 = await player(env, "p_aaaa", "Asha");
  assert.equal(a1.readyState, 3);
  assert.equal(last(a2, "welcome").playerId, "p_aaaa");
  assert.equal(env.hub.stats().sockets, 1);
});

test("chat: trimmed, capped at 240 chars and 50 messages, rate-limited, pushed to everyone", async () => {
  const env = setup();
  const a = await player(env, "p_aaaa", "Asha");
  const b = await player(env, "p_bbbb", "Bala");
  a.send(JSON.stringify({ t: "chat", text: "  hi  " }));
  assert.equal(last(b, "chat").messages.at(-1).text, "hi");
  assert.equal(last(b, "chat").messages.at(-1).username, "Asha");
  a.send(JSON.stringify({ t: "chat", text: "x".repeat(500) }));
  assert.equal(last(b, "chat").messages.at(-1).text.length, 240);
  for (let i = 0; i < 20; i++) a.send(JSON.stringify({ t: "chat", text: `m${i}` }));
  assert.equal(last(a, "error").reason, "chat_rate_limited");
  for (let k = 0; k < 6; k++) {
    env.advance(61000);
    for (let i = 0; i < 12; i++) b.send(JSON.stringify({ t: "chat", text: `b${k}-${i}` }));
  }
  assert.equal(last(a, "chat").messages.length, LIMITS.chatKeep);
});

test("names and fighters are cleaned; oversized messages refused", async () => {
  const env = setup();
  const a = env.raw();
  await flush();
  a.send(JSON.stringify({ t: "hello", playerId: "p_aaaa", username: "  \u0001" + "N".repeat(80), fighter: { kind: "men", src: "./a.jpg", evil: { x: 1 } } }));
  const b = await player(env, "p_bbbb", "Bala");
  const seen = last(b, "online").players[0];
  assert.equal(seen.username.length, LIMITS.nameMaxLen);
  assert.deepEqual(seen.fighter, { kind: "men", src: "./a.jpg" });
  b.send("x".repeat(LIMITS.maxMessageBytes + 1));
  assert.equal(last(b, "error").reason, "too_large");
});

test("offline players are forgotten after the grace", async () => {
  const env = setup();
  const a = await player(env, "p_aaaa", "Asha");
  a.close();
  env.advance(LIMITS.graceMs + 1000);
  assert.equal(env.hub.stats().players, 0);
});
