import { GAME_CONFIG } from './config.js';

let nextId = 1;
const uid = (prefix) => `${prefix}_${nextId++}`;

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

function dist(ax, ay, bx, by) {
  return Math.hypot(ax - bx, ay - by);
}

function createPlayerState(id, isHuman) {
  const workers = [];
  const baseY = isHuman ? 0.78 : 0.22;

  for (let i = 0; i < GAME_CONFIG.initialWorkers; i++) {
    const angle = (i / GAME_CONFIG.initialWorkers) * Math.PI * 2;
    const radX = 0.08 + (i % 2) * 0.035;
    const radY = 0.045 + (i % 2) * 0.02;
    workers.push({
      id: uid('w'),
      owner: id,
      nx: 0.5 + Math.cos(angle) * radX,
      ny: baseY + Math.sin(angle) * radY,
      homeNx: 0.5 + Math.cos(angle) * radX,
      homeNy: baseY + Math.sin(angle) * radY,
      targetNx: null,
      targetNy: null,
      state: 'idle', // 'idle' | 'building' | 'exploring'
      assignedBuildingId: null,
      speed: 0.095
    });
  }

  return {
    id,
    isHuman,
    alpa: GAME_CONFIG.initialAlpa,
    theta: GAME_CONFIG.initialTheta,
    workers,
    buildings: [],
    soldiers: [],
    hasHadSoldiers: false,
    builtOnce: {
      home: false,
      alpaFactory: false,
      thetaFactory: false
    },
    prodTimer: 0,
    aiTimer: 1.5,
    aiExploreTimer: 6
  };
}

export function createGame({ canvas, grassland, callbacks }) {
  const ctx = canvas.getContext('2d', { alpha: false });
  const fogCanvas = document.createElement('canvas');
  const fogCtx = fogCanvas.getContext('2d');

  let state = null;
  let rafId = null;
  let lastTime = performance.now();
  let uiSyncTimer = 0;
  let running = false;

  const fighterAssets = {
    p1: { kind: 'men', emoji: '👨', img: null },
    p2: { kind: 'emoji', emoji: '🤖', img: null }
  };

  const buildingAssets = {
    home: new Image(),
    factory: new Image()
  };
  buildingAssets.home.src = './assets/buildings/home.jpg';
  buildingAssets.factory.src = './assets/buildings/factory.jpg';

  let networkMode = 'ai'; // 'ai' | 'pvp_host' | 'pvp_guest'

  function setNetworkMode(mode, opponentFighter) {
    networkMode = mode || 'ai';
    if (opponentFighter) {
      fighterAssets.p2.kind = opponentFighter.kind || 'emoji';
      fighterAssets.p2.emoji = opponentFighter.emoji || '🤖';
      if ((opponentFighter.kind === 'men' || opponentFighter.kind === 'women') && opponentFighter.src) {
        const img = new Image();
        img.src = opponentFighter.src;
        fighterAssets.p2.img = img;
      } else {
        fighterAssets.p2.img = null;
      }
    } else {
      fighterAssets.p2 = { kind: 'emoji', emoji: '🤖', img: null };
    }
  }

  function setFighter(fighter) {
    if (!fighter) return;
    fighterAssets.p1.kind = fighter.kind || 'men';
    fighterAssets.p1.emoji = fighter.emoji || '👨';
    if ((fighter.kind === 'men' || fighter.kind === 'women') && fighter.src) {
      const img = new Image();
      img.src = fighter.src;
      fighterAssets.p1.img = img;
    } else {
      fighterAssets.p1.img = null;
    }
  }

  const camera = {
    zoom: 1,
    minZoom: 0.75,
    maxZoom: 2.6,
    panX: 0,
    panY: 0
  };

  let tapState = null;
  let dragPan = null;
  let pinchState = null;
  const activePointers = new Map();

  let selectedUnit = null;     // { kind: 'worker' | 'soldier', id }
  let lastTapUnit = null;      // { kind, id, time }
  let singleTapTimer = null;
  let pendingPlacement = null; // { typeId, workerCount }
  let moveMarkers = [];        // [{ nx, ny, createdAt, color }]

  let exploredPoints = []; // Array of { nx, ny, r } revealed by player after 1:00
  let lastExploreRecord = 0;

  function clampCamera() {
    const { width: w, height: h } = grassland.getSize();
    camera.zoom = clamp(camera.zoom, camera.minZoom, camera.maxZoom);
    const maxPanX = Math.max(0, (w * camera.zoom - w) / 2);
    const maxPanY = Math.max(0, (h * camera.zoom - h) / 2);
    camera.panX = clamp(camera.panX, -maxPanX, maxPanX);
    camera.panY = clamp(camera.panY, -maxPanY, maxPanY);
  }

  function setZoom(nextZoom, anchorX, anchorY) {
    const { width: w, height: h } = grassland.getSize();
    const prevZoom = camera.zoom;
    const clampedZoom = clamp(nextZoom, camera.minZoom, camera.maxZoom);
    if (Math.abs(clampedZoom - prevZoom) < 0.001) return;

    const ax = anchorX ?? w / 2;
    const ay = anchorY ?? h / 2;

    // World point under anchor before zoom
    const wx = (ax - w / 2 - camera.panX) / prevZoom + w / 2;
    const wy = (ay - h / 2 - camera.panY) / prevZoom + h / 2;

    camera.zoom = clampedZoom;
    camera.panX = ax - w / 2 - (wx - w / 2) * clampedZoom;
    camera.panY = ay - h / 2 - (wy - h / 2) * clampedZoom;
    clampCamera();
    syncUI();
  }

  function reset() {
    nextId = 1;
    state = {
      elapsedSec: 0,
      matchEnded: false,
      players: {
        p1: createPlayerState('p1', true),
        p2: createPlayerState('p2', false)
      }
    };
    exploredPoints = [];
    selectedUnit = null;
    lastTapUnit = null;
    clearTimeout(singleTapTimer);
    singleTapTimer = null;
    pendingPlacement = null;
    moveMarkers = [];
    tapState = null;
    dragPan = null;
    pinchState = null;
    camera.zoom = 1;
    camera.panX = 0;
    camera.panY = 0;
    lastTime = performance.now();
    syncUI();
  }

  function getPhase() {
    if (state.elapsedSec < GAME_CONFIG.exploreUnlockSec) return 'locked';
    if (state.elapsedSec < GAME_CONFIG.fullVisionSec) return 'explore';
    return 'full';
  }

  function canBuildMilitary(player) {
    return (
      player.builtOnce.home &&
      player.builtOnce.alpaFactory &&
      player.builtOnce.thetaFactory
    );
  }

  function getIdleWorkers(player) {
    return player.workers.filter((w) => w.state === 'idle');
  }

  function getBuildingCounts(player) {
    const counts = {
      home: 0,
      alpaFactory: 0,
      thetaFactory: 0,
      redFactory: 0,
      blueFactory: 0,
      greenFactory: 0
    };
    for (const b of player.buildings) {
      if (b.built) counts[b.typeId] += 1;
    }
    return counts;
  }

  function startConstruction(ownerId, typeId, nx, ny, requestedWorkers) {
    const player = state.players[ownerId];
    const def = GAME_CONFIG.buildings[typeId];
    if (!player || !def) return { ok: false, reason: 'Invalid building.' };

    if (def.requiresCoreAll && !canBuildMilitary(player)) {
      return { ok: false, reason: 'Build Home, Home Food Factory, and Fast Food Factory at least once first.' };
    }

    if (player.alpa < def.costAlpa || player.theta < def.costTheta) {
      return { ok: false, reason: `Need ${def.costAlpa} Home Food and ${def.costTheta} Fast Food.` };
    }

    const idle = getIdleWorkers(player);
    if (idle.length === 0) {
      return { ok: false, reason: 'No idle workers available.' };
    }

    const count = clamp(Math.floor(requestedWorkers || 1), 1, idle.length);
    const chosen = idle.slice(0, count);

    const safeNx = clamp(nx, 0.1, 0.9);
    const safeNy = player.isHuman
      ? clamp(ny, 0.56, 0.9)
      : clamp(ny, 0.1, 0.44);

    player.alpa -= def.costAlpa;
    player.theta -= def.costTheta;

    const building = {
      id: uid('b'),
      owner: ownerId,
      typeId,
      nx: safeNx,
      ny: safeNy,
      built: false,
      progress: 0,
      baseBuildSec: def.baseBuildSec,
      assignedWorkerIds: chosen.map((w) => w.id),
      spawnQueue: 0,
      spawnTimer: 0,
      soldierTimer: 0
    };

    chosen.forEach((w, idx) => {
      const ang = (idx / chosen.length) * Math.PI * 2;
      w.state = 'building';
      w.assignedBuildingId = building.id;
      w.targetNx = safeNx + Math.cos(ang) * 0.042;
      w.targetNy = safeNy + Math.sin(ang) * 0.028;
    });

    player.buildings.push(building);
    syncUI();
    return { ok: true, building };
  }

  function queueWorkersAtHome(homeId, count) {
    const p1 = state.players.p1;
    const home = p1.buildings.find((b) => b.id === homeId && b.typeId === 'home' && b.built);
    if (!home) return false;
    const addCount = clamp(Math.floor(count), 1, 50);
    if (networkMode === 'pvp_guest' && homeId) {
      callbacks.onSendGuestAction?.({ type: 'queueWorkers', homeId, count: addCount });
      return true;
    }
    home.spawnQueue += addCount;
    syncUI();
    return true;
  }

  function dispatchScout(ownerId, targetNx, targetNy) {
    if (state.elapsedSec < GAME_CONFIG.exploreUnlockSec) {
      return { ok: false, reason: 'Cannot explore other side until 1:00.' };
    }
    const player = state.players[ownerId];
    // Prefer idle soldier, fallback to idle worker
    const soldier = player.soldiers.find((s) => s.state !== 'dead');
    if (soldier && ownerId === 'p1') {
      soldier.targetNx = clamp(targetNx, 0.06, 0.94);
      soldier.targetNy = clamp(targetNy, 0.06, 0.94);
      soldier.state = 'exploring';
      return { ok: true, unitType: 'soldier' };
    }

    const idleWorker = getIdleWorkers(player)[0];
    if (!idleWorker) {
      return { ok: false, reason: 'No idle worker or soldier available to explore.' };
    }
    idleWorker.state = 'exploring';
    idleWorker.targetNx = clamp(targetNx, 0.06, 0.94);
    idleWorker.targetNy = clamp(targetNy, 0.06, 0.94);
    return { ok: true, unitType: 'worker' };
  }

  function updatePlayer(player, dt) {
    // 1. Factory resource production (10 units per 1 sec per factory)
    player.prodTimer += dt;
    if (player.prodTimer >= 1.0) {
      const ticks = Math.floor(player.prodTimer);
      player.prodTimer -= ticks;
      const counts = getBuildingCounts(player);
      player.alpa += counts.alpaFactory * 10 * ticks;
      player.theta += counts.thetaFactory * 10 * ticks;
    }

    // 2. Building construction, Home worker queue, Soldier factories
    for (const b of player.buildings) {
      if (!b.built) {
        const activeWorkers = b.assignedWorkerIds.length;
        if (activeWorkers > 0) {
          // Proportional build rate: 1 worker = baseBuildSec, 2 workers = baseBuildSec / 2
          b.progress += (activeWorkers / b.baseBuildSec) * dt;
          if (b.progress >= 1) {
            b.progress = 1;
            b.built = true;
            if (b.typeId in player.builtOnce) {
              player.builtOnce[b.typeId] = true;
            }
            for (const wid of b.assignedWorkerIds) {
              const w = player.workers.find((u) => u.id === wid);
              if (w) {
                w.state = 'idle';
                w.assignedBuildingId = null;
                w.targetNx = null;
                w.targetNy = null;
              }
            }
            b.assignedWorkerIds = [];
            if (player.isHuman && callbacks.onBuildingComplete) {
              callbacks.onBuildingComplete(b);
            }
          }
        }
      } else if (b.typeId === 'home' && b.spawnQueue > 0) {
        b.spawnTimer += dt;
        while (b.spawnQueue > 0 && b.spawnTimer >= GAME_CONFIG.workerSpawnSec) {
          b.spawnTimer -= GAME_CONFIG.workerSpawnSec;
          b.spawnQueue -= 1;
          const ang = Math.random() * Math.PI * 2;
          player.workers.push({
            id: uid('w'),
            owner: player.id,
            nx: b.nx,
            ny: b.ny,
            homeNx: clamp(b.nx + Math.cos(ang) * 0.065, 0.08, 0.92),
            homeNy: clamp(b.ny + Math.sin(ang) * 0.045, 0.08, 0.92),
            targetNx: clamp(b.nx + Math.cos(ang) * 0.065, 0.08, 0.92),
            targetNy: clamp(b.ny + Math.sin(ang) * 0.045, 0.08, 0.92),
            state: 'idle',
            assignedBuildingId: null,
            speed: 0.095
          });
        }
      } else if (
        b.typeId === 'redFactory' ||
        b.typeId === 'blueFactory' ||
        b.typeId === 'greenFactory'
      ) {
        // Keep providing soldiers continuously while player has 20 Home Food + 20 Fast Food
        b.soldierTimer = Math.min(GAME_CONFIG.soldierSpawnSec, b.soldierTimer + dt);
        if (
          b.soldierTimer >= GAME_CONFIG.soldierSpawnSec &&
          player.alpa >= GAME_CONFIG.soldierCostAlpa &&
          player.theta >= GAME_CONFIG.soldierCostTheta
        ) {
          player.alpa -= GAME_CONFIG.soldierCostAlpa;
          player.theta -= GAME_CONFIG.soldierCostTheta;
          b.soldierTimer -= GAME_CONFIG.soldierSpawnSec;
          player.hasHadSoldiers = true;
          const ang = Math.random() * Math.PI * 2;
          const def = GAME_CONFIG.buildings[b.typeId];
          const armyType = b.typeId === 'redFactory' ? 'red' : b.typeId === 'blueFactory' ? 'blue' : 'green';
          player.soldiers.push({
            id: uid('s'),
            owner: player.id,
            factoryId: b.id,
            armyType,
            color: def.armyColor,
            nx: b.nx,
            ny: b.ny,
            targetNx: clamp(b.nx + Math.cos(ang) * 0.075, 0.08, 0.92),
            targetNy: clamp(b.ny + Math.sin(ang) * 0.05, 0.08, 0.92),
            state: 'patrol',
            fighting: false,
            hp: 100,
            speed: 0.115
          });
        }
      }
    }

    // 3. Move workers
    for (const w of player.workers) {
      if (w.targetNx !== null && w.targetNy !== null) {
        const d = dist(w.nx, w.ny, w.targetNx, w.targetNy);
        if (d > 0.004) {
          const step = Math.min(d, w.speed * dt);
          w.nx += ((w.targetNx - w.nx) / d) * step;
          w.ny += ((w.targetNy - w.ny) / d) * step;
        } else {
          w.nx = w.targetNx;
          w.ny = w.targetNy;
          if (w.state === 'idle') {
            w.targetNx = null;
            w.targetNy = null;
          }
        }
      }
    }

    // 4. Move soldiers
    for (const s of player.soldiers) {
      if (s.targetNx !== null && s.targetNy !== null) {
        const d = dist(s.nx, s.ny, s.targetNx, s.targetNy);
        if (d > 0.005) {
          const step = Math.min(d, s.speed * dt);
          s.nx += ((s.targetNx - s.nx) / d) * step;
          s.ny += ((s.targetNy - s.ny) / d) * step;
        } else {
          s.nx = s.targetNx;
          s.ny = s.targetNy;
          if (s.state === 'exploring') {
            s.state = 'patrol';
          }
        }
      }
    }
  }

  function updateCombat(dt) {
    // Soldiers can only cross/find enemies after 1 minute, and ONLY fight matching colors (Red vs Red, Blue vs Blue, Green vs Green)
    if (state.elapsedSec < GAME_CONFIG.exploreUnlockSec) return;

    const p1 = state.players.p1;
    const p2 = state.players.p2;
    const attackRange = 0.036;
    const attackDps = 24;

    const engageSide = (sideSoldiers, enemySoldiers) => {
      for (const s of sideSoldiers) {
        s.fighting = false;
        if (s.hp <= 0) continue;

        const aggroRadius = s.state === 'marching' ? 0.35 : 0.16;
        let nearest = null;
        let nearestDist = Infinity;

        for (const e of enemySoldiers) {
          if (e.hp <= 0) continue;
          // Strategy rule: Red only fights Red, Blue only fights Blue, Green only fights Green
          if (e.armyType !== s.armyType) continue;
          const d = dist(s.nx, s.ny, e.nx, e.ny);
          if (d < nearestDist) {
            nearestDist = d;
            nearest = e;
          }
        }

        if (nearest && nearestDist <= attackRange) {
          s.fighting = true;
          s.targetNx = null;
          s.targetNy = null;
          nearest.hp -= attackDps * dt;
        } else if (nearest && nearestDist <= aggroRadius) {
          s.targetNx = nearest.nx;
          s.targetNy = nearest.ny;
        }
      }
    };

    engageSide(p1.soldiers, p2.soldiers);
    engageSide(p2.soldiers, p1.soldiers);

    p1.soldiers = p1.soldiers.filter((s) => s.hp > 0);
    p2.soldiers = p2.soldiers.filter((s) => s.hp > 0);
  }

  function attackByColor(ownerId, armyType) {
    if (state.elapsedSec < GAME_CONFIG.exploreUnlockSec) {
      return { ok: false, reason: 'Attacks unlock at 1:00.' };
    }
    const player = state.players[ownerId];
    const enemy = state.players[ownerId === 'p1' ? 'p2' : 'p1'];
    const matching = player.soldiers.filter((s) => s.armyType === armyType && s.hp > 0);
    if (matching.length === 0) {
      const label = armyType.charAt(0).toUpperCase() + armyType.slice(1);
      return { ok: false, reason: `Build a ${label} Factory for ${label} soldiers first.` };
    }
    if (ownerId === 'p1' && networkMode === 'pvp_guest') {
      callbacks.onSendGuestAction?.({ type: 'attackColor', armyType });
      return { ok: true, sent: matching.length, armyType };
    }

    for (const s of matching) {
      const target = enemy.soldiers.find((e) => e.armyType === armyType && e.hp > 0);
      if (target) {
        s.targetNx = target.nx;
        s.targetNy = target.ny;
      } else {
        s.targetNx = clamp(s.nx + (Math.random() - 0.5) * 0.2, 0.1, 0.9);
        s.targetNy = ownerId === 'p1' ? 0.22 + Math.random() * 0.14 : 0.64 + Math.random() * 0.14;
      }
      s.state = 'marching';
    }
    return { ok: true, sent: matching.length, armyType };
  }

  function marchSoldiers(ownerId) {
    if (state.elapsedSec < GAME_CONFIG.exploreUnlockSec) {
      return { ok: false, reason: 'Soldiers cannot cross until 1:00.' };
    }
    const player = state.players[ownerId];
    const enemy = state.players[ownerId === 'p1' ? 'p2' : 'p1'];
    if (player.soldiers.length === 0) {
      return { ok: false, reason: 'Build a Red, Blue, or Green Factory first.' };
    }

    let sent = 0;
    for (const s of player.soldiers) {
      // Find matching-color enemy soldier if any exists; otherwise march into enemy half
      const matchingEnemy = enemy.soldiers.find((e) => e.armyType === s.armyType && e.hp > 0);
      if (matchingEnemy) {
        s.targetNx = matchingEnemy.nx;
        s.targetNy = matchingEnemy.ny;
      } else {
        s.targetNx = clamp(s.nx + (Math.random() - 0.5) * 0.18, 0.1, 0.9);
        s.targetNy = ownerId === 'p1' ? 0.25 + Math.random() * 0.12 : 0.65 + Math.random() * 0.12;
      }
      s.state = 'marching';
      sent += 1;
    }
    return { ok: true, sent };
  }

  function updateOpponentAI(dt) {
    const p2 = state.players.p2;
    p2.aiTimer -= dt;
    if (p2.aiTimer <= 0) {
      p2.aiTimer = 2.4;
      const counts = getBuildingCounts(p2);
      const pending = p2.buildings.filter((b) => !b.built);
      const idle = getIdleWorkers(p2);

      if (idle.length >= 2 && pending.length < 2) {
        const hasType = (t) => p2.buildings.some((b) => b.typeId === t);
        if (!hasType('alpaFactory') && p2.theta >= 200) {
          startConstruction('p2', 'alpaFactory', 0.25, 0.24, Math.min(4, idle.length));
        } else if (!hasType('thetaFactory') && p2.alpa >= 200) {
          startConstruction('p2', 'thetaFactory', 0.75, 0.24, Math.min(4, idle.length));
        } else if (!hasType('home') && p2.alpa >= 200 && p2.theta >= 200) {
          startConstruction('p2', 'home', 0.5, 0.16, Math.min(5, idle.length));
        } else if (canBuildMilitary(p2)) {
          const slots = [
            { type: 'redFactory', x: 0.24, y: 0.36 },
            { type: 'blueFactory', x: 0.5, y: 0.35 },
            { type: 'greenFactory', x: 0.76, y: 0.36 }
          ];
          for (const slot of slots) {
            if (!hasType(slot.type) && p2.alpa >= 250 && p2.theta >= 250) {
              startConstruction('p2', slot.type, slot.x, slot.y, Math.min(4, idle.length));
              break;
            }
          }
        }
      }

      // Queue a few extra workers if Home is built and idle is low
      const p2Home = p2.buildings.find((b) => b.typeId === 'home' && b.built);
      if (p2Home && p2Home.spawnQueue === 0 && p2.workers.length < 22 && counts.home > 0) {
        p2Home.spawnQueue += 3;
      }
    }

    // After 1 min, opponent may send a scout into P1's half
    if (state.elapsedSec >= GAME_CONFIG.exploreUnlockSec) {
      p2.aiExploreTimer -= dt;
      if (p2.aiExploreTimer <= 0) {
        p2.aiExploreTimer = 18;
        const idle = getIdleWorkers(p2);
        if (idle.length > 4) {
          const targetX = 0.2 + Math.random() * 0.6;
          const targetY = 0.56 + Math.random() * 0.26;
          dispatchScout('p2', targetX, targetY);
        }
      }
    }
  }

  function recordPlayerExploration(nowSec) {
    if (state.elapsedSec < GAME_CONFIG.exploreUnlockSec || state.elapsedSec >= GAME_CONFIG.fullVisionSec) {
      return;
    }
    if (nowSec - lastExploreRecord < 0.22) return;
    lastExploreRecord = nowSec;

    const p1 = state.players.p1;
    const scouts = [...p1.workers, ...p1.soldiers];
    for (const u of scouts) {
      if (u.ny < 0.54) {
        const last = exploredPoints[exploredPoints.length - 1];
        if (!last || dist(last.nx, last.ny, u.nx, u.ny) > 0.03) {
          exploredPoints.push({ nx: u.nx, ny: u.ny, r: GAME_CONFIG.visionRadiusUnit });
        }
      }
    }
  }

  function isPointVisibleToHuman(nx, ny) {
    const phase = getPhase();
    if (phase === 'full') return true;
    if (ny >= 0.5) return true;
    if (phase === 'locked') return false;

    const { width, height } = grassland.getSize();
    const px = nx * width;
    const py = ny * height;

    const p1 = state.players.p1;
    for (const u of [...p1.workers, ...p1.soldiers]) {
      if (dist(px, py, u.nx * width, u.ny * height) <= GAME_CONFIG.visionRadiusUnit) {
        return true;
      }
    }
    for (const ep of exploredPoints) {
      if (dist(px, py, ep.nx * width, ep.ny * height) <= ep.r) {
        return true;
      }
    }
    return false;
  }

  function drawBuilding(b, w, h, nowMs) {
    const x = b.nx * w;
    const y = b.ny * h;
    const def = GAME_CONFIG.buildings[b.typeId];
    const isP1 = b.owner === 'p1';

    ctx.save();
    ctx.translate(x, y);

    // Ground shadow
    ctx.fillStyle = 'rgba(0, 0, 0, 0.28)';
    ctx.beginPath();
    ctx.ellipse(0, 14, 22, 9, 0, 0, Math.PI * 2);
    ctx.fill();

    if (!b.built) {
      // Construction scaffold
      ctx.fillStyle = 'rgba(72, 56, 36, 0.85)';
      ctx.strokeStyle = '#d4a373';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.roundRect(-18, -14, 36, 28, 6);
      ctx.fill();
      ctx.stroke();

      // Progress bar above construction
      ctx.fillStyle = 'rgba(0, 0, 0, 0.65)';
      ctx.fillRect(-20, -26, 40, 6);
      ctx.fillStyle = '#ffc312';
      ctx.fillRect(-19, -25, 38 * clamp(b.progress, 0, 1), 4);

      ctx.fillStyle = '#f8fafc';
      ctx.font = 'bold 10px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(`${Math.floor(b.progress * 100)}%`, 0, 4);
      ctx.restore();
      return;
    }

    // Completed building graphics using uploaded Home & Factory photos
    if (b.typeId === 'home') {
      const bw = 64;
      const bh = 40;
      ctx.save();
      ctx.beginPath();
      ctx.roundRect(-bw / 2, -bh / 2, bw, bh, 7);
      ctx.clip();
      if (buildingAssets.home.complete && buildingAssets.home.naturalWidth > 0) {
        ctx.drawImage(buildingAssets.home, -bw / 2, -bh / 2, bw, bh);
      } else {
        ctx.fillStyle = '#f4e8c1';
        ctx.fillRect(-bw / 2, -bh / 2, bw, bh);
      }
      ctx.restore();

      ctx.strokeStyle = isP1 ? '#2ed573' : '#ff6b81';
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.roundRect(-bw / 2, -bh / 2, bw, bh, 7);
      ctx.stroke();

      // Worker spawning queue indicator (3s each)
      if (b.spawnQueue > 0) {
        const pct = clamp(b.spawnTimer / GAME_CONFIG.workerSpawnSec, 0, 1);
        ctx.fillStyle = 'rgba(0,0,0,0.72)';
        ctx.fillRect(-24, -bh / 2 - 10, 48, 6);
        ctx.fillStyle = '#2ed573';
        ctx.fillRect(-23, -bh / 2 - 9, 46 * pct, 4);
        ctx.fillStyle = '#fff';
        ctx.font = 'bold 9px system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(`+${b.spawnQueue}`, 0, -bh / 2 - 14);
      }
    } else {
      // Factories: Home Food, Fast Food, Red, Blue, Green
      const factoryStyleMap = {
        alpaFactory: { border: '#00d2d3', sign: 'HOME FOOD', pill: 'Home Food' },
        thetaFactory: { border: '#ff9f43', sign: 'FAST FOOD', pill: 'Fast Food' },
        redFactory: { border: '#ff4757', sign: 'RED', pill: 'Red' },
        blueFactory: { border: '#37a2ff', sign: 'BLUE', pill: 'Blue' },
        greenFactory: { border: '#2ed573', sign: 'GREEN', pill: 'Green' }
      };
      const fStyle = factoryStyleMap[b.typeId] || { border: '#ffffff', sign: 'FACTORY', pill: def.name };
      const bw = 72;
      const bh = 42;

      ctx.save();
      ctx.beginPath();
      ctx.roundRect(-bw / 2, -bh / 2, bw, bh, 7);
      ctx.clip();
      if (buildingAssets.factory.complete && buildingAssets.factory.naturalWidth > 0) {
        ctx.drawImage(buildingAssets.factory, -bw / 2, -bh / 2, bw, bh);
      } else {
        ctx.fillStyle = '#1e293b';
        ctx.fillRect(-bw / 2, -bh / 2, bw, bh);
      }
      ctx.restore();

      ctx.strokeStyle = fStyle.border;
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      ctx.roundRect(-bw / 2, -bh / 2, bw, bh, 7);
      ctx.stroke();

      // Dynamic label written onto the cleaned signboard area (bottom-right of factory photo)
      const signCx = -bw / 2 + bw * 0.862;
      const signCy = -bh / 2 + bh * 0.735;
      ctx.fillStyle = fStyle.border;
      ctx.font = '900 5.4px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      if (fStyle.sign.includes(' ')) {
        const parts = fStyle.sign.split(' ');
        ctx.fillText(parts[0], signCx, signCy - 2.8);
        ctx.fillText(parts[1], signCx, signCy + 2.8);
      } else {
        ctx.fillText(fStyle.sign, signCx, signCy);
      }
    }

    // Label below building ("Home", "Home Food", "Fast Food", "Red", "Blue", "Green")
    const pillLabelMap = {
      home: 'Home',
      alpaFactory: 'Home Food',
      thetaFactory: 'Fast Food',
      redFactory: 'Red',
      blueFactory: 'Blue',
      greenFactory: 'Green'
    };
    const pillText = pillLabelMap[b.typeId] || def.name;
    ctx.fillStyle = 'rgba(11, 15, 25, 0.82)';
    ctx.beginPath();
    ctx.roundRect(-34, 23, 68, 15, 7);
    ctx.fill();
    ctx.fillStyle = '#f8fafc';
    ctx.font = '700 9.5px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(pillText, 0, 30.5);

    ctx.restore();
  }

  function canSpawnMoreSoldiers(player) {
    const hasFactory = player.buildings.some(
      (b) =>
        b.built &&
        (b.typeId === 'redFactory' || b.typeId === 'blueFactory' || b.typeId === 'greenFactory')
    );
    return (
      hasFactory &&
      player.alpa >= GAME_CONFIG.soldierCostAlpa &&
      player.theta >= GAME_CONFIG.soldierCostTheta
    );
  }

  function checkWinCondition() {
    if (state.matchEnded) return;
    const p1 = state.players.p1;
    const p2 = state.players.p2;

    const p1Eliminated = p1.hasHadSoldiers && p1.soldiers.length === 0 && !canSpawnMoreSoldiers(p1);
    const p2Eliminated = p2.hasHadSoldiers && p2.soldiers.length === 0 && !canSpawnMoreSoldiers(p2);

    if (!p1Eliminated && !p2Eliminated) return;

    state.matchEnded = true;
    running = false;

    let winner = 'draw';
    let reason = 'Both armies were completely eliminated!';
    if (p2Eliminated && !p1Eliminated) {
      winner = 'p1';
      reason = 'All opponent soldiers were defeated!';
    } else if (p1Eliminated && !p2Eliminated) {
      winner = 'p2';
      reason = 'All of your soldiers were defeated.';
    }

    syncUI();
    callbacks.onMatchEnd?.({ winner, reason, elapsedSec: state.elapsedSec });
  }

  function drawAvatarUnit(x, y, radius, dressColor, ringWidth, asset, isHuman) {
    // Dress-code uniform body/tunic underneath the character head
    ctx.save();
    ctx.fillStyle = dressColor;
    ctx.strokeStyle = isHuman ? 'rgba(15, 23, 42, 0.72)' : 'rgba(127, 29, 29, 0.85)';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(x - radius * 0.95, y + radius * 1.08);
    ctx.quadraticCurveTo(x - radius * 0.85, y + radius * 0.25, x, y + radius * 0.2);
    ctx.quadraticCurveTo(x + radius * 0.85, y + radius * 0.25, x + radius * 0.95, y + radius * 1.08);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Head ring in dress code color
    ctx.beginPath();
    ctx.arc(x, y - 1, radius, 0, Math.PI * 2);
    ctx.fillStyle = dressColor;
    ctx.fill();

    // Dress code border (white for workers, red/blue/green for soldiers)
    ctx.lineWidth = ringWidth;
    ctx.strokeStyle = dressColor;
    ctx.stroke();

    // Inner clipped avatar portrait or emoji
    const innerR = Math.max(4, radius - ringWidth * 0.68);
    ctx.beginPath();
    ctx.arc(x, y - 1, innerR, 0, Math.PI * 2);
    ctx.clip();

    ctx.fillStyle = isHuman ? '#0f172a' : '#1e293b';
    ctx.fillRect(x - innerR, y - 1 - innerR, innerR * 2, innerR * 2);

    if (asset && (asset.kind === 'men' || asset.kind === 'women') && asset.img && asset.img.complete && asset.img.naturalWidth > 0) {
      ctx.drawImage(asset.img, x - innerR, y - 1 - innerR, innerR * 2, innerR * 2);
    } else {
      const emoji = asset?.emoji || (isHuman ? '👨' : '🤖');
      ctx.font = `${Math.round(innerR * 1.45)}px system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(emoji, x, y - 0.5);
    }
    ctx.restore();

    // Crisp outer rim to separate overlapping units on green grass
    ctx.strokeStyle = isHuman ? 'rgba(15, 23, 42, 0.65)' : 'rgba(127, 29, 29, 0.8)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.arc(x, y - 1, radius, 0, Math.PI * 2);
    ctx.stroke();
  }

  function drawUnits(player, w, h, filterFn, nowMs = performance.now()) {
    const asset = player.isHuman ? fighterAssets.p1 : fighterAssets.p2;

    // Workers: white dress code + picked player look inside
    for (const u of player.workers) {
      if (filterFn && !filterFn(u.nx, u.ny)) continue;
      const x = u.nx * w;
      const y = u.ny * h;
      const isSelected = player.isHuman && selectedUnit?.kind === 'worker' && selectedUnit.id === u.id;

      ctx.fillStyle = 'rgba(0,0,0,0.28)';
      ctx.beginPath();
      ctx.ellipse(x, y + 11, 9.5, 3.8, 0, 0, Math.PI * 2);
      ctx.fill();

      if (isSelected) {
        const pulse = 15 + Math.sin(nowMs * 0.01) * 2.5;
        ctx.strokeStyle = '#ffc312';
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.arc(x, y + 1, pulse, 0, Math.PI * 2);
        ctx.stroke();
      }

      drawAvatarUnit(x, y, 9.5, '#ffffff', 2.4, asset, player.isHuman);

      // Tiny gold builder indicator when constructing
      if (u.state === 'building') {
        ctx.fillStyle = '#ffc312';
        ctx.strokeStyle = '#0f172a';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.arc(x + 7, y - 8, 3, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
    }

    // Soldiers: Red / Blue / Green dress code + picked player look inside
    for (const s of player.soldiers) {
      if (filterFn && !filterFn(s.nx, s.ny)) continue;
      const x = s.nx * w;
      const y = s.ny * h;
      const isSelected = player.isHuman && selectedUnit?.kind === 'soldier' && selectedUnit.id === s.id;

      ctx.fillStyle = 'rgba(0,0,0,0.32)';
      ctx.beginPath();
      ctx.ellipse(x, y + 13, 11, 4.4, 0, 0, Math.PI * 2);
      ctx.fill();

      if (isSelected) {
        const pulse = 18 + Math.sin(nowMs * 0.01) * 2.5;
        ctx.strokeStyle = '#ffc312';
        ctx.lineWidth = 2.6;
        ctx.beginPath();
        ctx.arc(x, y + 1, pulse, 0, Math.PI * 2);
        ctx.stroke();
      }

      if (s.fighting) {
        ctx.strokeStyle = s.color;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(x, y, 16.5, 0, Math.PI * 2);
        ctx.stroke();
      }

      drawAvatarUnit(x, y, 11.5, s.color, 3.2, asset, player.isHuman);

      // HP bar when damaged
      if (s.hp < 100) {
        ctx.fillStyle = 'rgba(0,0,0,0.68)';
        ctx.fillRect(x - 11, y - 19, 22, 4);
        ctx.fillStyle = s.color;
        ctx.fillRect(x - 10, y - 18, 20 * clamp(s.hp / 100, 0, 1), 2);
      }
    }
  }

  function drawFogOfWar(w, h) {
    const phase = getPhase();
    if (phase === 'full') return;

    if (fogCanvas.width !== w || fogCanvas.height !== h) {
      fogCanvas.width = w;
      fogCanvas.height = h;
    }

    fogCtx.clearRect(0, 0, w, h);
    fogCtx.globalCompositeOperation = 'source-over';
    fogCtx.fillStyle = 'rgba(7, 11, 8, 0.94)';
    fogCtx.fillRect(0, 0, w, h * 0.5);

    if (phase === 'explore') {
      fogCtx.globalCompositeOperation = 'destination-out';
      const p1 = state.players.p1;

      const punchCircle = (cx, cy, r) => {
        const g = fogCtx.createRadialGradient(cx, cy, r * 0.55, cx, cy, r);
        g.addColorStop(0, 'rgba(0,0,0,1)');
        g.addColorStop(1, 'rgba(0,0,0,0)');
        fogCtx.fillStyle = g;
        fogCtx.beginPath();
        fogCtx.arc(cx, cy, r, 0, Math.PI * 2);
        fogCtx.fill();
      };

      for (const ep of exploredPoints) {
        punchCircle(ep.nx * w, ep.ny * h, ep.r);
      }
      for (const u of [...p1.workers, ...p1.soldiers]) {
        if (u.ny < 0.62) {
          punchCircle(u.nx * w, u.ny * h, GAME_CONFIG.visionRadiusUnit);
        }
      }
      fogCtx.globalCompositeOperation = 'source-over';
    }

    ctx.drawImage(fogCanvas, 0, 0, w, h);

    // Subtle territory border line at half screen
    ctx.save();
    ctx.strokeStyle = phase === 'locked' ? 'rgba(255, 195, 18, 0.35)' : 'rgba(46, 213, 115, 0.35)';
    ctx.setLineDash([6, 6]);
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(0, h * 0.5);
    ctx.lineTo(w, h * 0.5);
    ctx.stroke();
    ctx.restore();
  }

  function drawHoldProgress(nowMs) {
    if (!holdGesture || !holdGesture.active) return;
    const elapsed = nowMs - holdGesture.startTime;
    if (elapsed < 140) return;

    const pct = clamp(elapsed / GAME_CONFIG.holdToBuildMs, 0, 1);
    const { x, y } = holdGesture;

    ctx.save();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.25)';
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.arc(x, y, 28, 0, Math.PI * 2);
    ctx.stroke();

    ctx.strokeStyle = '#ffc312';
    ctx.lineCap = 'round';
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.arc(x, y, 28, -Math.PI / 2, -Math.PI / 2 + pct * Math.PI * 2);
    ctx.stroke();

    ctx.fillStyle = 'rgba(11, 15, 25, 0.78)';
    ctx.beginPath();
    ctx.roundRect(x - 42, y - 54, 84, 20, 10);
    ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.font = 'bold 11px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('Hold to Build', x, y - 44);
    ctx.restore();
  }

  function render(nowMs) {
    clampCamera();
    grassland.render(nowMs, camera);
    const { width: w, height: h, dpr } = grassland.getSize();

    // Match the exact camera transform used by grassland.render
    ctx.setTransform(
      dpr * camera.zoom,
      0,
      0,
      dpr * camera.zoom,
      dpr * (w / 2 + camera.panX - (w / 2) * camera.zoom),
      dpr * (h / 2 + camera.panY - (h / 2) * camera.zoom)
    );

    const p1 = state.players.p1;
    const p2 = state.players.p2;

    // Opponent buildings & units (only when visible to human)
    for (const b of p2.buildings) {
      if (isPointVisibleToHuman(b.nx, b.ny)) {
        drawBuilding(b, w, h, nowMs);
      }
    }
    drawUnits(p2, w, h, (nx, ny) => isPointVisibleToHuman(nx, ny), nowMs);

    // Player buildings & units
    for (const b of p1.buildings) {
      drawBuilding(b, w, h, nowMs);
    }
    drawUnits(p1, w, h, null, nowMs);

    // Destination move ripples
    moveMarkers = moveMarkers.filter((m) => nowMs - m.createdAt < 900);
    for (const m of moveMarkers) {
      const age = (nowMs - m.createdAt) / 900;
      const mx = m.nx * w;
      const my = m.ny * h;
      ctx.strokeStyle = m.color;
      ctx.globalAlpha = 1 - age;
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.arc(mx, my, 6 + age * 18, 0, Math.PI * 2);
      ctx.stroke();
      ctx.globalAlpha = 1;
    }

    // Fog of war on upper half before 3 min
    drawFogOfWar(w, h);

    // Placement highlight banner if player is picking where to build
    if (pendingPlacement) {
      ctx.save();
      ctx.strokeStyle = 'rgba(255, 195, 18, 0.72)';
      ctx.setLineDash([8, 6]);
      ctx.lineWidth = 2.5;
      ctx.strokeRect(w * 0.06, h * 0.54, w * 0.88, h * 0.38);
      ctx.restore();
    }

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  function getSoldierCounts(player) {
    const counts = { red: 0, blue: 0, green: 0 };
    for (const s of player.soldiers) {
      if (s.hp > 0 && s.armyType in counts) counts[s.armyType] += 1;
    }
    return counts;
  }

  function syncUI() {
    if (!callbacks.onStateUpdate) return;
    const p1 = state.players.p1;
    const counts = getBuildingCounts(p1);
    const soldierCounts = getSoldierCounts(p1);
    callbacks.onStateUpdate({
      elapsedSec: state.elapsedSec,
      phase: getPhase(),
      zoom: camera.zoom,
      alpa: p1.alpa,
      theta: p1.theta,
      alpaRate: counts.alpaFactory * 10,
      thetaRate: counts.thetaFactory * 10,
      totalWorkers: p1.workers.length,
      idleWorkers: getIdleWorkers(p1).length,
      soldiers: p1.soldiers.length,
      soldierCounts,
      pendingPlacement,
      selectedUnit,
      counts,
      builtOnce: { ...p1.builtOnce },
      militaryUnlocked: canBuildMilitary(p1)
    });
  }

  function exportHostState() {
    return {
      elapsedSec: state.elapsedSec,
      matchEnded: state.matchEnded,
      players: {
        p1: state.players.p1,
        p2: state.players.p2
      }
    };
  }

  function mirrorPlayer(srcPlayer, newId, isHuman) {
    return {
      ...srcPlayer,
      id: newId,
      isHuman,
      workers: srcPlayer.workers.map((w) => ({
        ...w,
        owner: newId,
        ny: 1 - w.ny,
        homeNy: w.homeNy !== undefined ? 1 - w.homeNy : undefined,
        targetNy: w.targetNy !== null ? 1 - w.targetNy : null
      })),
      buildings: srcPlayer.buildings.map((b) => ({
        ...b,
        owner: newId,
        ny: 1 - b.ny
      })),
      soldiers: srcPlayer.soldiers.map((s) => ({
        ...s,
        owner: newId,
        ny: 1 - s.ny,
        targetNy: s.targetNy !== null ? 1 - s.targetNy : null
      }))
    };
  }

  function importGuestState(hostSnap) {
    if (!hostSnap || !hostSnap.players) return;
    const prevEnded = state.matchEnded;
    state.elapsedSec = hostSnap.elapsedSec || 0;
    state.matchEnded = Boolean(hostSnap.matchEnded);
    // Guest sees host's p2 as local p1 (bottom half) and host's p1 as local p2 (top half)
    state.players.p1 = mirrorPlayer(hostSnap.players.p2, 'p1', true);
    state.players.p2 = mirrorPlayer(hostSnap.players.p1, 'p2', false);
    recordPlayerExploration(state.elapsedSec);
    if (!prevEnded && state.matchEnded) {
      running = false;
      const p1Won = state.players.p1.soldiers.length > 0 && state.players.p2.soldiers.length === 0;
      const p2Won = state.players.p2.soldiers.length > 0 && state.players.p1.soldiers.length === 0;
      callbacks.onMatchEnd?.({
        winner: p1Won ? 'p1' : p2Won ? 'p2' : 'draw',
        reason: p1Won ? 'All opponent soldiers were defeated!' : p2Won ? 'All of your soldiers were defeated.' : 'Both armies were eliminated!',
        elapsedSec: state.elapsedSec
      });
    }
    syncUI();
  }

  function applyRemoteAction(action) {
    if (!action || networkMode !== 'pvp_host' || state.matchEnded) return;
    if (action.type === 'build') {
      startConstruction('p2', action.typeId, action.nx, 1 - action.ny, action.workerCount);
    } else if (action.type === 'queueWorkers') {
      const home = state.players.p2.buildings.find((b) => b.id === action.homeId && b.typeId === 'home' && b.built);
      if (home) home.spawnQueue += clamp(Math.floor(action.count || 1), 1, 50);
    } else if (action.type === 'attackColor') {
      attackByColor('p2', action.armyType);
    } else if (action.type === 'scout') {
      dispatchScout('p2', action.nx, 1 - action.ny);
    } else if (action.type === 'moveUnit') {
      const p2 = state.players.p2;
      const destNx = clamp(action.nx, 0.05, 0.95);
      const destNy = clamp(1 - action.ny, 0.05, 0.95);
      if (action.kind === 'worker') {
        const u = p2.workers.find((w) => w.id === action.unitId);
        if (u) {
          if (u.assignedBuildingId) {
            const b = p2.buildings.find((bld) => bld.id === u.assignedBuildingId);
            if (b) b.assignedWorkerIds = b.assignedWorkerIds.filter((id) => id !== u.id);
            u.assignedBuildingId = null;
          }
          u.state = destNy > 0.5 ? 'exploring' : 'idle';
          u.targetNx = destNx;
          u.targetNy = destNy;
        }
      } else if (action.kind === 'soldier') {
        const s = p2.soldiers.find((sol) => sol.id === action.unitId);
        if (s) {
          s.state = destNy > 0.5 ? 'marching' : 'patrol';
          s.targetNx = destNx;
          s.targetNy = destNy;
        }
      }
    }
  }

  function tick(nowMs) {
    const dt = Math.min(0.1, Math.max(0, (nowMs - lastTime) / 1000));
    lastTime = nowMs;

    if (running) {
      if (networkMode !== 'pvp_guest') {
        state.elapsedSec += dt;
        updatePlayer(state.players.p1, dt);
        updatePlayer(state.players.p2, dt);
        updateCombat(dt);
        if (networkMode === 'ai') {
          updateOpponentAI(dt);
        }
        recordPlayerExploration(state.elapsedSec);
        checkWinCondition();
      }
    }

    render(nowMs);

    uiSyncTimer += dt;
    if (uiSyncTimer >= 0.15) {
      uiSyncTimer = 0;
      syncUI();
    }

    rafId = requestAnimationFrame(tick);
  }

  function toScreenCoords(clientX, clientY) {
    const rect = canvas.getBoundingClientRect();
    return {
      sx: clientX - rect.left,
      sy: clientY - rect.top
    };
  }

  function screenToWorld(sx, sy) {
    const { width: w, height: h } = grassland.getSize();
    const wx = (sx - w / 2 - camera.panX) / camera.zoom + w / 2;
    const wy = (sy - h / 2 - camera.panY) / camera.zoom + h / 2;
    return {
      wx,
      wy,
      nx: clamp(wx / Math.max(1, w), 0, 1),
      ny: clamp(wy / Math.max(1, h), 0, 1)
    };
  }

  function findTappedHome(wx, wy) {
    const { width: w, height: h } = grassland.getSize();
    const hitRadius = 34 / Math.max(0.25, camera.zoom);
    for (const b of state.players.p1.buildings) {
      if (b.typeId === 'home' && b.built) {
        if (dist(wx, wy, b.nx * w, b.ny * h) <= hitRadius) {
          return b;
        }
      }
    }
    return null;
  }

  // Pointer events (touch + mouse) for tap worker -> build, double-tap unit -> move, pan, and pinch zoom
  canvas.addEventListener('pointerdown', (e) => {
    if (!running) return;
    if (e.button !== undefined && e.button !== 0) return;

    const { sx, sy } = toScreenCoords(e.clientX, e.clientY);
    activePointers.set(e.pointerId, { sx, sy });
    // Keep receiving this finger's events even if it slides off the canvas or over the HUD.
    try {
      canvas.setPointerCapture?.(e.pointerId);
    } catch {
      // Not supported: fine.
    }

    if (activePointers.size === 2) {
      // Begin pinch-to-zoom
      tapState = null;
      dragPan = null;
      const pts = Array.from(activePointers.values());
      pinchState = {
        startDist: Math.max(10, dist(pts[0].sx, pts[0].sy, pts[1].sx, pts[1].sy)),
        startZoom: camera.zoom,
        lastMidX: (pts[0].sx + pts[1].sx) / 2,
        lastMidY: (pts[0].sy + pts[1].sy) / 2
      };
      return;
    }

    if (activePointers.size === 1) {
      const world = screenToWorld(sx, sy);
      tapState = {
        pointerId: e.pointerId,
        x: sx,
        y: sy,
        wx: world.wx,
        wy: world.wy,
        nx: world.nx,
        ny: world.ny,
        startTime: performance.now(),
        moved: false
      };
      dragPan = {
        pointerId: e.pointerId,
        lastSx: sx,
        lastSy: sy,
        moved: false
      };
    }
  });

  canvas.addEventListener('pointermove', (e) => {
    if (!running) return;
    if (!activePointers.has(e.pointerId)) return;

    const { sx, sy } = toScreenCoords(e.clientX, e.clientY);
    activePointers.set(e.pointerId, { sx, sy });

    if (activePointers.size === 2 && pinchState) {
      const pts = Array.from(activePointers.values());
      const curDist = Math.max(10, dist(pts[0].sx, pts[0].sy, pts[1].sx, pts[1].sy));
      const midX = (pts[0].sx + pts[1].sx) / 2;
      const midY = (pts[0].sy + pts[1].sy) / 2;

      camera.panX += midX - pinchState.lastMidX;
      camera.panY += midY - pinchState.lastMidY;
      pinchState.lastMidX = midX;
      pinchState.lastMidY = midY;

      setZoom(pinchState.startZoom * (curDist / pinchState.startDist), midX, midY);
      return;
    }

    if (tapState && tapState.pointerId === e.pointerId) {
      if (dist(sx, sy, tapState.x, tapState.y) > 18) {
        tapState.moved = true;
      }
    }

    if (dragPan && dragPan.pointerId === e.pointerId && camera.zoom > 1.01) {
      const dx = sx - dragPan.lastSx;
      const dy = sy - dragPan.lastSy;
      if (Math.hypot(dx, dy) > 2) {
        dragPan.moved = true;
      }
      camera.panX += dx;
      camera.panY += dy;
      dragPan.lastSx = sx;
      dragPan.lastSy = sy;
      clampCamera();
    }
  });

  // Finger-sized hit area: about 30 screen pixels at any zoom, nearest unit wins (soldiers first
  // on a tie). The old 18 px around a moving worker missed most real taps on phones.
  const TAP_RADIUS_PX = 30;

  function findTappedUnit(wx, wy) {
    const { width: w, height: h } = grassland.getSize();
    const hitRadius = TAP_RADIUS_PX / Math.max(0.25, camera.zoom);
    const p1 = state.players.p1;
    let best = null;
    let bestD = hitRadius;

    for (let i = p1.soldiers.length - 1; i >= 0; i--) {
      const s = p1.soldiers[i];
      const d = dist(wx, wy, s.nx * w, s.ny * h);
      if (d <= bestD) {
        bestD = d;
        best = { kind: 'soldier', id: s.id, unit: s };
      }
    }
    for (let i = p1.workers.length - 1; i >= 0; i--) {
      const u = p1.workers[i];
      const d = dist(wx, wy, u.nx * w, u.ny * h);
      if (d < bestD) {
        bestD = d;
        best = { kind: 'worker', id: u.id, unit: u };
      }
    }
    return best;
  }

  function moveSelectedUnitTo(nx, ny) {
    if (!selectedUnit) return false;
    if (ny < 0.5 && state.elapsedSec < GAME_CONFIG.exploreUnlockSec) {
      callbacks.onToast?.('Cannot move to enemy half until 1:00.');
      return true;
    }
    if (networkMode === 'pvp_guest') {
      callbacks.onSendGuestAction?.({
        type: 'moveUnit',
        kind: selectedUnit.kind,
        unitId: selectedUnit.id,
        nx,
        ny
      });
      selectedUnit = null;
      callbacks.onSelectUnit?.(null);
      callbacks.onToast?.('Moving unit');
      syncUI();
      return true;
    }

    const p1 = state.players.p1;
    const destNx = clamp(nx, 0.05, 0.95);
    const destNy = clamp(ny, 0.05, 0.95);

    if (selectedUnit.kind === 'worker') {
      const wUnit = p1.workers.find((u) => u.id === selectedUnit.id);
      if (wUnit) {
        // Release from active construction if re-tasked
        if (wUnit.assignedBuildingId) {
          const b = p1.buildings.find((bld) => bld.id === wUnit.assignedBuildingId);
          if (b) {
            b.assignedWorkerIds = b.assignedWorkerIds.filter((id) => id !== wUnit.id);
          }
          wUnit.assignedBuildingId = null;
        }
        wUnit.state = destNy < 0.5 ? 'exploring' : 'idle';
        wUnit.targetNx = destNx;
        wUnit.targetNy = destNy;
        moveMarkers.push({ nx: destNx, ny: destNy, createdAt: performance.now(), color: '#ffffff' });
        callbacks.onToast?.('Moving worker');
      }
    } else if (selectedUnit.kind === 'soldier') {
      const sUnit = p1.soldiers.find((s) => s.id === selectedUnit.id);
      if (sUnit) {
        sUnit.state = destNy < 0.5 ? 'marching' : 'patrol';
        sUnit.targetNx = destNx;
        sUnit.targetNy = destNy;
        moveMarkers.push({ nx: destNx, ny: destNy, createdAt: performance.now(), color: sUnit.color });
        callbacks.onToast?.('Moving soldier');
      }
    }

    selectedUnit = null;
    callbacks.onSelectUnit?.(null);
    syncUI();
    return true;
  }

  function setPendingPlacement(placement) {
    pendingPlacement = placement;
    selectedUnit = null;
    callbacks.onSelectUnit?.(null);
    syncUI();
  }

  function cancelPlacement() {
    pendingPlacement = null;
    syncUI();
  }

  function cancelSelection() {
    selectedUnit = null;
    callbacks.onSelectUnit?.(null);
    syncUI();
  }

  function handlePointerRelease(e) {
    activePointers.delete(e.pointerId);
    if (activePointers.size < 2) {
      pinchState = null;
    }

    const wasPanDrag = dragPan && dragPan.pointerId === e.pointerId && dragPan.moved;
    if (dragPan && dragPan.pointerId === e.pointerId) {
      dragPan = null;
    }

    if (!tapState || tapState.pointerId !== e.pointerId) return;
    const now = performance.now();
    const { wx, wy, nx, ny, moved } = tapState;
    tapState = null;

    if (!running || wasPanDrag || moved) return;

    // 1. If waiting for player to choose where to place a chosen building
    if (pendingPlacement) {
      if (ny < 0.54) {
        callbacks.onToast?.('Tap on your grassland half (bottom) to build.');
        return;
      }
      const { typeId, workerCount } = pendingPlacement;
      pendingPlacement = null;
      if (networkMode === 'pvp_guest') {
        callbacks.onSendGuestAction?.({ type: 'build', typeId, nx, ny, workerCount });
        const def = GAME_CONFIG.buildings[typeId];
        callbacks.onToast?.(`Building ${def.name}!`);
      } else {
        const res = startConstruction('p1', typeId, nx, ny, workerCount);
        if (!res.ok) {
          callbacks.onToast?.(res.reason);
        } else {
          const def = GAME_CONFIG.buildings[typeId];
          callbacks.onToast?.(`Building ${def.name}!`);
        }
      }
      syncUI();
      return;
    }

    const tappedUnit = findTappedUnit(wx, wy);

    // 2. Unit tap handling: Single-tap worker -> Build Panel; Double-tap unit -> Move options
    if (tappedUnit) {
      if (
        lastTapUnit &&
        lastTapUnit.kind === tappedUnit.kind &&
        lastTapUnit.id === tappedUnit.id &&
        now - lastTapUnit.time <= 300
      ) {
        clearTimeout(singleTapTimer);
        singleTapTimer = null;
        lastTapUnit = null;
        selectedUnit = { kind: tappedUnit.kind, id: tappedUnit.id };
        callbacks.onSelectUnit?.({
          kind: tappedUnit.kind,
          id: tappedUnit.id,
          armyType: tappedUnit.unit.armyType || null
        });
        callbacks.onToast?.(`Selected ${tappedUnit.kind} — tap destination to move`);
        syncUI();
        return;
      }

      lastTapUnit = { kind: tappedUnit.kind, id: tappedUnit.id, time: now };
      clearTimeout(singleTapTimer);
      singleTapTimer = setTimeout(() => {
        singleTapTimer = null;
        if (tappedUnit.kind === 'worker') {
          selectedUnit = null;
          callbacks.onSelectUnit?.(null);
          callbacks.onOpenBuildMenu?.();
        } else {
          callbacks.onToast?.('Double-tap soldier to pick and move');
        }
      }, 280);
      return;
    }

    lastTapUnit = null;

    // 3. If a unit is selected for movement, tapping destination moves it there
    if (selectedUnit) {
      if (networkMode === 'pvp_guest') {
        if (ny < 0.5 && state.elapsedSec < GAME_CONFIG.exploreUnlockSec) {
          callbacks.onToast?.('Cannot move to enemy half until 1:00.');
          return;
        }
        callbacks.onSendGuestAction?.({
          type: 'moveUnit',
          kind: selectedUnit.kind,
          unitId: selectedUnit.id,
          nx,
          ny
        });
        selectedUnit = null;
        callbacks.onSelectUnit?.(null);
        callbacks.onToast?.('Moving unit');
        syncUI();
        return;
      }
      moveSelectedUnitTo(nx, ny);
      return;
    }

    // 4. Tap completed Home -> Open Worker Picker
    const home = findTappedHome(wx, wy);
    if (home) {
      callbacks.onOpenHomeMenu?.(home);
      return;
    }

    // 4b. Tap empty ground on your own half -> Build menu (a tap should never do nothing).
    if (ny >= 0.54) {
      callbacks.onOpenBuildMenu?.();
      return;
    }

    // 5. Tap upper half after 1:00 -> Send scout to explore
    if (ny < 0.5) {
      if (networkMode === 'pvp_guest') {
        if (state.elapsedSec < GAME_CONFIG.exploreUnlockSec) {
          callbacks.onToast?.('Cannot explore other side until 1:00.');
          return;
        }
        callbacks.onSendGuestAction?.({ type: 'scout', nx, ny });
        callbacks.onToast?.('Sent scout to explore!');
        return;
      }
      const res = dispatchScout('p1', nx, ny);
      if (!res.ok) {
        callbacks.onToast?.(res.reason);
      } else {
        callbacks.onToast?.(`Sent ${res.unitType} to explore!`);
      }
    }
  }

  canvas.addEventListener('pointerup', handlePointerRelease);
  // The browser took the touch (e.g. a system gesture): forget it, never act on it.
  canvas.addEventListener('pointercancel', (e) => {
    activePointers.delete(e.pointerId);
    if (activePointers.size < 2) pinchState = null;
    if (dragPan && dragPan.pointerId === e.pointerId) dragPan = null;
    if (tapState && tapState.pointerId === e.pointerId) tapState = null;
  });

  canvas.addEventListener('wheel', (e) => {
    if (!running) return;
    e.preventDefault();
    const { sx, sy } = toScreenCoords(e.clientX, e.clientY);
    const factor = e.deltaY < 0 ? 1.12 : 0.89;
    setZoom(camera.zoom * factor, sx, sy);
  }, { passive: false });

  reset();
  rafId = requestAnimationFrame(tick);

  return {
    reset,
    setFighter,
    setNetworkMode,
    exportHostState,
    importGuestState,
    applyRemoteAction,
    getNetworkMode: () => networkMode,
    attackByColor,
    marchSoldiers,
    setPendingPlacement,
    cancelPlacement,
    cancelSelection,
    moveSelectedUnitTo,
    start: () => {
      running = true;
      lastTime = performance.now();
    },
    pause: () => {
      running = false;
    },
    zoomIn: () => setZoom(camera.zoom + 0.25),
    zoomOut: () => setZoom(camera.zoom - 0.25),
    resetZoom: () => {
      camera.zoom = 1;
      camera.panX = 0;
      camera.panY = 0;
      syncUI();
    },
    startConstruction,
    queueWorkersAtHome,
    dispatchScout,
    getSnapshot: () => ({
      elapsedSec: state.elapsedSec,
      matchEnded: state.matchEnded,
      phase: getPhase(),
      zoom: camera.zoom,
      p1: state.players.p1,
      builtOnce: { ...state.players.p1.builtOnce },
      militaryUnlocked: canBuildMilitary(state.players.p1),
      idleWorkers: getIdleWorkers(state.players.p1).length
    }),
    destroy() {
      if (rafId !== null) cancelAnimationFrame(rafId);
    }
  };
}
