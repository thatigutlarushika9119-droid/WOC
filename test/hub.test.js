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

test("quick match: alone -> searching; the next searcher pairs with the one waiting longest, who hosts", async () => {
  const env = setup();
  const a = await player(env, "p_aaaa", "Asha");
  a.send(JSON.stringify({ t: "find" }));
  assert.deepEqual(last(a, "searching"), { t: "searching", others: 0 });
  env.advance(1000);
  const c = await player(env, "p_cccc", "Chitra");
  c.send(JSON.stringify({ t: "find" }));
  // c pairs with a (the only one searching).
  assert.equal(last(a, "matched").role, "host");
  assert.equal(last(c, "matched").role, "guest");
  assert.equal(last(c, "matched").opponentName, "Asha");
  // A third and fourth searcher pair with each other, never with the busy pair.
  const d = await player(env, "p_dddd", "Dev");
  d.send(JSON.stringify({ t: "find" }));
  assert.equal(last(d, "searching").others, 2);
  const e = await player(env, "p_eeee", "Esha");
  e.send(JSON.stringify({ t: "find" }));
  assert.equal(last(e, "matched").opponentName, "Dev");
});

test("busy players cannot be matched: a player in PvP or playing the AI is never paired or challenged", async () => {
  const env = setup();
  const a = await player(env, "p_aaaa", "Asha");
  const b = await player(env, "p_bbbb", "Bala");
  a.send(JSON.stringify({ t: "find" }));
  b.send(JSON.stringify({ t: "find" })); // a+b in battle
  const c = await player(env, "p_cccc", "Chitra");
  c.send(JSON.stringify({ t: "challenge", targetPlayerId: "p_aaaa" }));
  assert.deepEqual(last(c, "challenge_failed"), { t: "challenge_failed", reason: "busy", name: "Asha" });
  const d = await player(env, "p_dddd", "Dev");
  d.send(JSON.stringify({ t: "status", status: "in_ai" }));
  c.send(JSON.stringify({ t: "challenge", targetPlayerId: "p_dddd" }));
  assert.equal(last(c, "challenge_failed").reason, "busy");
  c.send(JSON.stringify({ t: "find" }));
  assert.equal(last(c, "searching").others, 3, "searching, not paired with anyone busy");
  assert.equal(last(c, "matched"), undefined);
  const seen = last(c, "online").players;
  assert.deepEqual(Object.fromEntries(seen.map((p) => [p.username, p.status])), { Asha: "in_game", Bala: "in_game", Dev: "in_ai" });
});

test("challenge: invite -> accept starts the match, the challenged player hosts", async () => {
  const env = setup();
  const a = await player(env, "p_aaaa", "Asha");
  const b = await player(env, "p_bbbb", "Bala");
  b.send(JSON.stringify({ t: "challenge", targetPlayerId: "p_aaaa" }));
  assert.equal(last(b, "invite_sent").name, "Asha");
  assert.equal(last(a, "invite").from.username, "Bala");
  assert.equal(last(a, "matched"), undefined, "nobody is pulled into a battle without accepting");
  a.send(JSON.stringify({ t: "respond", fromId: "p_bbbb", accept: true }));
  assert.equal(last(a, "matched").role, "host");
  assert.equal(last(b, "matched").role, "guest");
});

test("challenge: decline, no answer (20 s), challenger cancels, target goes offline", async () => {
  const env = setup();
  const a = await player(env, "p_aaaa", "Asha");
  const b = await player(env, "p_bbbb", "Bala");
  b.send(JSON.stringify({ t: "challenge", targetPlayerId: "p_aaaa" }));
  a.send(JSON.stringify({ t: "respond", fromId: "p_bbbb", accept: false }));
  assert.deepEqual(last(b, "challenge_failed"), { t: "challenge_failed", reason: "declined", name: "Asha" });

  b.send(JSON.stringify({ t: "challenge", targetPlayerId: "p_aaaa" }));
  env.advance(LIMITS.inviteMs + 1000);
  assert.equal(last(b, "challenge_failed").reason, "no_answer");
  assert.equal(last(a, "invite_cancelled").reason, "expired");

  b.send(JSON.stringify({ t: "challenge", targetPlayerId: "p_aaaa" }));
  b.send(JSON.stringify({ t: "cancel" }));
  assert.equal(last(a, "invite_cancelled").reason, "withdrawn");
  a.send(JSON.stringify({ t: "respond", fromId: "p_bbbb", accept: true }));
  assert.ok(last(a, "invite_gone"), "accepting a withdrawn challenge does nothing");
  assert.equal(last(a, "matched"), undefined);

  b.send(JSON.stringify({ t: "challenge", targetPlayerId: "p_aaaa" }));
  a.close();
  assert.equal(last(b, "challenge_failed").reason, "offline");
});

test("challenge: both challenge each other -> the match just starts", async () => {
  const env = setup();
  const a = await player(env, "p_aaaa", "Asha");
  const b = await player(env, "p_bbbb", "Bala");
  a.send(JSON.stringify({ t: "challenge", targetPlayerId: "p_bbbb" }));
  b.send(JSON.stringify({ t: "challenge", targetPlayerId: "p_aaaa" }));
  assert.ok(last(a, "matched"));
  assert.ok(last(b, "matched"));
});

test("starting a match settles every other invite of both players", async () => {
  const env = setup();
  const a = await player(env, "p_aaaa", "Asha");
  const b = await player(env, "p_bbbb", "Bala");
  const c = await player(env, "p_cccc", "Chitra");
  const d = await player(env, "p_dddd", "Dev");
  c.send(JSON.stringify({ t: "challenge", targetPlayerId: "p_aaaa" })); // c -> a (pending)
  a.send(JSON.stringify({ t: "challenge", targetPlayerId: "p_dddd" })); // a -> d (pending)
  b.send(JSON.stringify({ t: "challenge", targetPlayerId: "p_aaaa" })); // b -> a
  a.send(JSON.stringify({ t: "respond", fromId: "p_bbbb", accept: true })); // a+b battle
  assert.equal(last(c, "challenge_failed").reason, "busy");
  assert.equal(last(d, "invite_cancelled").fromId, "p_aaaa");
  d.send(JSON.stringify({ t: "respond", fromId: "p_aaaa", accept: true }));
  assert.ok(last(d, "invite_gone"));
  assert.equal(last(d, "matched"), undefined);
});

test("a searching player who accepts a challenge stops searching; cancel stops a search", async () => {
  const env = setup();
  const a = await player(env, "p_aaaa", "Asha");
  const b = await player(env, "p_bbbb", "Bala");
  a.send(JSON.stringify({ t: "find" }));
  b.send(JSON.stringify({ t: "challenge", targetPlayerId: "p_aaaa" }));
  a.send(JSON.stringify({ t: "respond", fromId: "p_bbbb", accept: true }));
  assert.ok(last(a, "matched"));
  const c = await player(env, "p_cccc", "Chitra");
  c.send(JSON.stringify({ t: "find" }));
  c.send(JSON.stringify({ t: "cancel" }));
  assert.ok(last(c, "cancelled"));
  const d = await player(env, "p_dddd", "Dev");
  d.send(JSON.stringify({ t: "find" }));
  assert.equal(last(d, "matched"), undefined, "a cancelled search is not matched");
});

test("relay: host state goes to the guest, guest actions go to the host, nobody else", async () => {
  const env = setup();
  const a = await player(env, "p_aaaa", "Asha");
  const b = await player(env, "p_bbbb", "Bala");
  const c = await player(env, "p_cccc", "Chitra");
  a.send(JSON.stringify({ t: "find" }));
  b.send(JSON.stringify({ t: "find" }));
  a.send(JSON.stringify({ t: "state", state: { elapsedSec: 5, players: {} } }));
  assert.equal(last(b, "state").state.elapsedSec, 5);
  b.send(JSON.stringify({ t: "actions", actions: [{ type: "build", typeId: "home" }, 7, null] }));
  assert.deepEqual(last(a, "actions").actions, [{ type: "build", typeId: "home" }]);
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
  a.send(JSON.stringify({ t: "find" }));
  b.send(JSON.stringify({ t: "find" }));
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

test("away past the grace: the other side is told opponent_left and is shown playing the AI", async () => {
  const env = setup();
  const a = await player(env, "p_aaaa", "Asha");
  const b = await player(env, "p_bbbb", "Bala");
  const c = await player(env, "p_cccc", "Chitra");
  a.send(JSON.stringify({ t: "find" }));
  b.send(JSON.stringify({ t: "find" }));
  b.close();
  env.advance(LIMITS.graceMs + 1000);
  assert.ok(last(a, "opponent_left"));
  assert.equal(last(c, "online").players.find((p) => p.playerId === "p_aaaa").status, "in_ai");
  const b2 = await player(env, "p_bbbb", "Bala");
  assert.equal(last(b2, "welcome").room, null);
});

test("leave ends the room for both; the leaver is free, the other keeps playing the AI", async () => {
  const env = setup();
  const a = await player(env, "p_aaaa", "Asha");
  const b = await player(env, "p_bbbb", "Bala");
  a.send(JSON.stringify({ t: "find" }));
  b.send(JSON.stringify({ t: "find" }));
  a.send(JSON.stringify({ t: "leave" }));
  assert.ok(last(b, "opponent_left"));
  const c = await player(env, "p_cccc", "Chitra");
  const st = Object.fromEntries(last(c, "online").players.map((p) => [p.username, p.status]));
  assert.deepEqual(st, { Asha: "lobby", Bala: "in_ai" });
  b.send(JSON.stringify({ t: "leave" })); // back to the lobby from the AI game
  assert.equal(last(c, "online").players.find((p) => p.username === "Bala").status, "lobby");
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
