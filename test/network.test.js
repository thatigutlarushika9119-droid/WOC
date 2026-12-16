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

async function online(env, name) {
  const c = client(env, name);
  await flush();
  c.net.setIdentity({ username: name, fighter: { kind: "emoji", emoji: "🔥" }, level: 3 });
  await flush();
  return c;
}

test("alone online: findMatchOrAI falls back to the AI at once", async () => {
  const env = setup();
  const a = await online(env, "Asha");
  const t0 = Date.now();
  const r = await a.net.findMatchOrAI();
  assert.deepEqual(r, { mode: "ai" });
  assert.ok(Date.now() - t0 < 500, "no waiting when nobody else is online");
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
  const r = await a.net.findMatchOrAI();
  assert.deepEqual(r, { mode: "ai" });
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
  assert.equal(a.seen.matched.length + b.seen.matched.length, 0, "the searchers resolve their find, no double launch");
});

test("someone online but not searching: wait the brief window, then AI", async () => {
  const env = setup();
  const a = await online(env, "Asha");
  await online(env, "Bala");
  const t0 = Date.now();
  const r = await a.net.findMatchOrAI();
  assert.deepEqual(r, { mode: "ai" });
  assert.ok(Date.now() - t0 >= 2500);
});

test("challenge: the challenged player in the lobby gets onMatchedRoom as host", async () => {
  const env = setup();
  const a = await online(env, "Asha");
  const b = await online(env, "Bala");
  const r = await b.net.findMatchOrAI(a.net.playerId);
  assert.equal(r.mode, "pvp");
  assert.equal(r.role, "guest");
  assert.equal(a.seen.matched.length, 1);
  assert.equal(a.seen.matched[0].role, "host");
  assert.equal(a.seen.matched[0].opponentName, "Bala");
});

test("PvP sync: host state reaches the guest game, guest actions reach the host game", async () => {
  const env = setup();
  const a = await online(env, "Asha");
  const b = await online(env, "Bala");
  const rb = await b.net.findMatchOrAI(a.net.playerId);
  const ra = a.seen.matched[0];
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
  const a = await online(env, "Asha");
  const b = await online(env, "Bala");
  const rb = await b.net.findMatchOrAI(a.net.playerId);
  let fellBack = 0;
  a.net.startPvpSync(a.seen.matched[0], fakeGame("h"), () => fellBack++);
  b.net.startPvpSync(rb, fakeGame("g"), () => {});
  await b.net.leaveRoom();
  await flush();
  assert.equal(fellBack, 1);
});

test("a dropped connection reconnects and resumes the same match", async () => {
  const env = setup();
  const a = await online(env, "Asha");
  const b = await online(env, "Bala");
  const rb = await b.net.findMatchOrAI(a.net.playerId);
  const gb = fakeGame("g");
  a.net.startPvpSync(a.seen.matched[0], fakeGame("h"), () => {});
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
