import test from "node:test";
import assert from "node:assert/strict";
import { setup, flush } from "./helpers.js";
import { createNetworkClient } from "../js/network.js";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const open = [];
let nextId = 1;
test.afterEach(() => {
  while (open.length) open.pop().close();
});

function client(env, name, extra = {}) {
  const seen = { online: [], matched: [], chat: [] };
  const net = createNetworkClient({
    WebSocketImpl: env.FakeWS,
    playerId: `p_test${nextId++}`,
    searchMs: 600,
    challengeMs: 1500,
    url: "ws://test",
    onOnlineUpdate: (l) => seen.online.push(l),
    onMatchedRoom: (r) => seen.matched.push(r),
    onChatMessages: (m, hasNew) => seen.chat.push({ m, hasNew }),
    ...extra,
  });
  net.startPolling();
  open.push(net);
  return { net, seen, name };
}

function fakeGame(label) {
  const g = { label, imported: [], applied: [], t: 0 };
  g.exportHostState = () => ({ elapsedSec: ++g.t, players: { p1: { label }, p2: {} } });
  g.importGuestState = (s) => g.imported.push(s);
  g.applyRemoteAction = (a) => g.applied.push(a);
  return g;
}

async function pair(env) {
  const a = await online(env, "Asha");
  const b = await online(env, "Bala");
  const pa = a.net.findMatchOrAI();
  await sleep(20);
  const [ra, rb] = await Promise.all([pa, b.net.findMatchOrAI()]);
  return { a, b, ra, rb };
}

async function online(env, name) {
  const c = client(env, name);
  await flush();
  c.net.setIdentity({ username: name, fighter: { kind: "emoji", emoji: "🔥" }, level: 3 });
  await flush();
  return c;
}

test("alone online: the search waits, then the AI steps in (searchMs); Play AI now is instant", async () => {
  const env = setup();
  const a = await online(env, "Asha");
  const t0 = Date.now();
  assert.deepEqual(await a.net.findMatchOrAI(), { mode: "ai" });
  assert.ok(Date.now() - t0 >= 550);
  const p = a.net.findMatchOrAI();
  await flush();
  a.net.cancelMatch(true);
  assert.deepEqual(await p, { mode: "ai" });
  const q = a.net.findMatchOrAI();
  await flush();
  a.net.cancelMatch(false);
  assert.deepEqual(await q, { mode: "cancelled" });
});

test("no backend reachable: AI after the connect wait", async () => {
  const env = setup();
  class DeadWS {
    constructor() {
      this.readyState = 0;
    }
    send() {}
    close() {}
  }
  const a = client(env, "Asha", { WebSocketImpl: DeadWS });
  assert.deepEqual(await a.net.findMatchOrAI(), { mode: "ai" });
});

test("quick match: two players searching pair up, the first hosts; presence shows names", async () => {
  const env = setup();
  const a = await online(env, "Asha");
  const b = await online(env, "Bala");
  assert.deepEqual(a.seen.online.at(-1).map((p) => p.username), ["Bala"]);
  const pa = a.net.findMatchOrAI();
  await sleep(50);
  const pb = b.net.findMatchOrAI();
  const [ra, rb] = await Promise.all([pa, pb]);
  assert.equal(ra.mode, "pvp");
  assert.equal(rb.mode, "pvp");
  assert.equal(ra.role, "host");
  assert.equal(rb.role, "guest");
  assert.equal(ra.opponentName, "Bala");
  assert.equal(rb.opponentFighter.emoji, "🔥");
  assert.equal(a.seen.matched.length + b.seen.matched.length, 0, "no double launch");
});

test("challenge: invite arrives, accept starts the match (challenged hosts); decline is reported", async () => {
  const env = setup();
  const invites = [];
  const a = client(env, "Asha", { onInvite: (f) => invites.push(f) });
  await flush();
  a.net.setIdentity({ username: "Asha", level: 1 });
  const b = await online(env, "Bala");
  const p = b.net.findMatchOrAI(a.net.playerId, { name: "Asha" });
  await flush();
  assert.equal(invites.length, 1);
  assert.equal(invites[0].username, "Bala");
  a.net.respondInvite(invites[0].playerId, true);
  const r = await p;
  assert.equal(r.mode, "pvp");
  assert.equal(r.role, "guest");
  assert.equal(a.seen.matched.length, 1);
  assert.equal(a.seen.matched[0].role, "host");
  // Both leave, then a declined challenge.
  await a.net.leaveRoom();
  await b.net.leaveRoom();
  await flush();
  const p2 = b.net.findMatchOrAI(a.net.playerId, { name: "Asha" });
  await flush();
  a.net.respondInvite(invites.at(-1).playerId, false);
  assert.deepEqual(await p2, { mode: "declined", reason: "declined", name: "Asha" });
});

test("challenge a player who is playing the AI: refused as busy, nobody is interrupted", async () => {
  const env = setup();
  const invites = [];
  const a = client(env, "Asha", { onInvite: (f) => invites.push(f) });
  await flush();
  a.net.setIdentity({ username: "Asha", level: 1 });
  a.net.setPlayingAI(true);
  const b = await online(env, "Bala");
  assert.equal(b.seen.online.at(-1)[0].status, "in_ai");
  const r = await b.net.findMatchOrAI(a.net.playerId, { name: "Asha" });
  assert.deepEqual(r, { mode: "declined", reason: "busy", name: "Asha" });
  assert.equal(invites.length, 0);
});

test("an unanswered challenge is reported as no answer and the prompt is withdrawn", async () => {
  const env = setup();
  const cancelled = [];
  const a = client(env, "Asha", { onInviteCancelled: (id, why) => cancelled.push(why) });
  await flush();
  const b = await online(env, "Bala");
  const r = await b.net.findMatchOrAI(a.net.playerId, { name: "Asha" });
  assert.deepEqual(r, { mode: "declined", reason: "no_answer", name: "Asha" });
  await flush();
  assert.deepEqual(cancelled, ["withdrawn"]);
});

test("PvP sync: host state reaches the guest game, guest actions reach the host game", async () => {
  const env = setup();
  const { a, b, ra, rb } = await pair(env);
  const ga = fakeGame("host");
  const gb = fakeGame("guest");
  a.net.startPvpSync(ra, ga, () => {});
  b.net.startPvpSync(rb, gb, () => {});
  await sleep(450);
  assert.ok(gb.imported.length >= 2, `guest got ${gb.imported.length} states`);
  assert.equal(gb.imported.at(-1).players.p1.label, "host");
  b.net.queueGuestAction({ type: "build", typeId: "home", nx: 0.5, ny: 0.8, workerCount: 2 });
  await flush();
  assert.deepEqual(ga.applied, [{ type: "build", typeId: "home", nx: 0.5, ny: 0.8, workerCount: 2 }]);
  a.net.stopPvpSync();
});

test("opponent leaves: the other side's fallback runs (AI takes over)", async () => {
  const env = setup();
  const { a, b, ra, rb } = await pair(env);
  let fellBack = 0;
  a.net.startPvpSync(ra, fakeGame("h"), () => fellBack++);
  b.net.startPvpSync(rb, fakeGame("g"), () => {});
  await b.net.leaveRoom();
  await flush();
  assert.equal(fellBack, 1);
});

test("a dropped connection reconnects and resumes the same match", async () => {
  const env = setup();
  const { a, b, ra, rb } = await pair(env);
  const gb = fakeGame("g");
  a.net.startPvpSync(ra, fakeGame("h"), () => {});
  b.net.startPvpSync(rb, gb, () => {});
  const bSock = env.sockets.filter((s) => s.readyState === 1).at(-1);
  bSock.close();
  await sleep(1200); // backoff ~0.5 s
  const before = gb.imported.length;
  await sleep(450);
  assert.ok(gb.imported.length > before, "states flow again after the reconnect");
  a.net.stopPvpSync();
  b.net.stopPvpSync();
});

test("chat: send, everyone receives, hasNew only for later messages", async () => {
  const env = setup();
  const a = await online(env, "Asha");
  const b = await online(env, "Bala");
  assert.equal(await a.net.sendChatMessage("  "), false);
  assert.equal(await a.net.sendChatMessage("hello"), true);
  await flush();
  assert.equal(b.seen.chat.at(-1).m.at(-1).text, "hello");
  assert.equal(b.seen.chat.at(-1).hasNew, false, "first message seen is not 'new' (matches the old client)");
  await a.net.sendChatMessage("again");
  await flush();
  assert.equal(b.seen.chat.at(-1).hasNew, true);
});
