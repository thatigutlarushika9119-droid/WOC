// Procedural natural grassland canvas renderer for WOC

function createRng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

export function createGrassland(canvas, { autoLoop = false } = {}) {
  const ctx = canvas.getContext('2d', { alpha: false });
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  let width = 0;
  let height = 0;
  let dpr = 1;
  let rafId = null;

  const terrainCanvas = document.createElement('canvas');
  const terrainCtx = terrainCanvas.getContext('2d', { alpha: false });

  let blades = [];
  let flowers = [];
  let motes = [];
  let rocks = [];
  let trees = [];

  function buildScene() {
    const rng = createRng(42026);
    const area = width * height;

    terrainCanvas.width = Math.max(1, Math.floor(width * dpr));
    terrainCanvas.height = Math.max(1, Math.floor(height * dpr));
    terrainCtx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // Sunlit meadow base gradient
    const baseGrad = terrainCtx.createLinearGradient(0, 0, width * 0.4, height);
    baseGrad.addColorStop(0, '#4e8f3b');
    baseGrad.addColorStop(0.5, '#438132');
    baseGrad.addColorStop(1, '#336b28');
    terrainCtx.fillStyle = baseGrad;
    terrainCtx.fillRect(0, 0, width, height);

    // Organic sunlit & shaded meadow patches
    const patchCount = Math.max(22, Math.floor(area / 20000));
    for (let i = 0; i < patchCount; i++) {
      const px = rng() * width;
      const py = rng() * height;
      const r = 50 + rng() * 140;
      const warm = rng() > 0.45;
      const g = terrainCtx.createRadialGradient(px, py, r * 0.1, px, py, r);
      g.addColorStop(0, warm ? 'rgba(125, 184, 72, 0.22)' : 'rgba(34, 78, 28, 0.24)');
      g.addColorStop(1, 'rgba(0, 0, 0, 0)');
      terrainCtx.fillStyle = g;
      terrainCtx.beginPath();
      terrainCtx.arc(px, py, r, 0, Math.PI * 2);
      terrainCtx.fill();
    }

    // Subtle natural soil / pebble / clover micro-texture
    const speckCount = Math.min(2000, Math.floor(area / 320));
    for (let i = 0; i < speckCount; i++) {
      const sx = rng() * width;
      const sy = rng() * height;
      const sr = 0.8 + rng() * 2.2;
      const roll = rng();
      if (roll < 0.15) {
        terrainCtx.fillStyle = 'rgba(92, 74, 48, 0.22)';
      } else if (roll < 0.55) {
        terrainCtx.fillStyle = 'rgba(116, 178, 68, 0.24)';
      } else {
        terrainCtx.fillStyle = 'rgba(32, 74, 24, 0.24)';
      }
      terrainCtx.beginPath();
      terrainCtx.arc(sx, sy, sr, 0, Math.PI * 2);
      terrainCtx.fill();
    }

    // Swaying grass tufts
    const bladeCount = Math.min(1600, Math.max(400, Math.floor(area / 450)));
    blades = new Array(bladeCount);
    const palette = ['#5ea343', '#6db34a', '#7ec254', '#478633', '#3a7329', '#8acc5a'];

    for (let i = 0; i < bladeCount; i++) {
      blades[i] = {
        x: rng() * width,
        y: rng() * height,
        h: 7 + rng() * 12,
        w: 1.2 + rng() * 1.3,
        lean: (rng() - 0.5) * 3.5,
        phase: rng() * Math.PI * 2,
        speed: 0.9 + rng() * 0.8,
        color: palette[Math.floor(rng() * palette.length)]
      };
    }
    blades.sort((a, b) => a.y - b.y);

    // Scattered natural wildflowers
    const flowerCount = Math.min(85, Math.max(16, Math.floor(area / 12000)));
    const petalColors = ['#fffdf2', '#ffe066', '#f4f8ff', '#ffd1dc', '#d8ccff'];
    flowers = new Array(flowerCount);
    for (let i = 0; i < flowerCount; i++) {
      flowers[i] = {
        x: 12 + rng() * Math.max(1, width - 24),
        y: 12 + rng() * Math.max(1, height - 24),
        size: 2.0 + rng() * 2.2,
        petals: rng() > 0.5 ? 5 : 4,
        color: petalColors[Math.floor(rng() * petalColors.length)],
        phase: rng() * Math.PI * 2,
        rot: rng() * Math.PI
      };
    }

    // Gentle sunlit pollen / breeze motes
    const moteCount = Math.min(28, Math.max(8, Math.floor(area / 32000)));
    motes = new Array(moteCount);
    for (let i = 0; i < moteCount; i++) {
      motes[i] = {
        x: rng() * width,
        y: rng() * height,
        r: 1 + rng() * 1.6,
        vx: 6 + rng() * 10,
        vy: -2 + rng() * 4,
        alpha: 0.22 + rng() * 0.4,
        phase: rng() * Math.PI * 2
      };
    }

    // Scenic natural rocks (balanced on both halves, away from starting center)
    const rockSpots = [
      [0.20, 0.14], [0.82, 0.17], [0.16, 0.41], [0.78, 0.42],
      [0.21, 0.58], [0.80, 0.60], [0.17, 0.85], [0.83, 0.84]
    ];
    rocks = rockSpots.map(([nx, ny]) => ({
      x: nx * width,
      y: ny * height,
      r: 9 + rng() * 7,
      rot: rng() * Math.PI,
      hasMoss: rng() > 0.35
    }));

    // Scenic natural trees (on flanks of both halves)
    const treeSpots = [
      [0.14, 0.24], [0.86, 0.28], [0.34, 0.12], [0.68, 0.13],
      [0.15, 0.72], [0.85, 0.70], [0.32, 0.88], [0.70, 0.87]
    ];
    trees = treeSpots.map(([nx, ny]) => ({
      x: nx * width,
      y: ny * height,
      scale: 0.85 + rng() * 0.32,
      phase: rng() * Math.PI * 2,
      tint: rng() > 0.5 ? '#2f7a32' : '#3a8c3c'
    }));
  }

  function render(timeMs, camera = { zoom: 1, panX: 0, panY: 0 }) {
    const t = reduceMotion ? 0 : timeMs * 0.001;
    const zoom = camera.zoom ?? 1;
    const panX = camera.panX ?? 0;
    const panY = camera.panY ?? 0;

    // Fill outer backdrop (visible when zoomed out < 1x)
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#1f4419';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    // Apply camera transform in CSS pixel space
    ctx.setTransform(
      dpr * zoom,
      0,
      0,
      dpr * zoom,
      dpr * (width / 2 + panX - (width / 2) * zoom),
      dpr * (height / 2 + panY - (height / 2) * zoom)
    );

    ctx.drawImage(terrainCanvas, 0, 0, width, height);

    if (zoom < 0.99) {
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.22)';
      ctx.lineWidth = 2 / zoom;
      ctx.strokeRect(0, 0, width, height);
    }

    // Soft drifting cloud shadow
    const cloudX = ((t * 14) % (width + 420)) - 210;
    const cloudY = height * 0.35 + Math.sin(t * 0.15) * 40;
    const cloudGrad = ctx.createRadialGradient(cloudX, cloudY, 30, cloudX, cloudY, 260);
    cloudGrad.addColorStop(0, 'rgba(18, 44, 18, 0.14)');
    cloudGrad.addColorStop(1, 'rgba(18, 44, 18, 0)');
    ctx.fillStyle = cloudGrad;
    ctx.fillRect(0, 0, width, height);

    // Swaying grass blades
    ctx.lineCap = 'round';
    for (let i = 0; i < blades.length; i++) {
      const b = blades[i];
      const windWave = Math.sin(t * 1.4 * b.speed + b.x * 0.015 + b.y * 0.008 + b.phase);
      const sway = b.lean + windWave * 3.4;

      ctx.strokeStyle = b.color;
      ctx.lineWidth = b.w;
      ctx.beginPath();
      ctx.moveTo(b.x, b.y);
      ctx.quadraticCurveTo(b.x + sway * 0.45, b.y - b.h * 0.55, b.x + sway, b.y - b.h);
      ctx.stroke();
    }

    // Wildflowers
    for (let i = 0; i < flowers.length; i++) {
      const f = flowers[i];
      const sway = Math.sin(t * 1.4 + f.x * 0.015 + f.phase) * 1.6;
      const fx = f.x + sway;
      const fy = f.y;

      ctx.strokeStyle = 'rgba(28, 66, 20, 0.55)';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(f.x, f.y + 5);
      ctx.lineTo(fx, fy);
      ctx.stroke();

      ctx.fillStyle = f.color;
      for (let p = 0; p < f.petals; p++) {
        const ang = f.rot + (p * Math.PI * 2) / f.petals;
        ctx.beginPath();
        ctx.arc(fx + Math.cos(ang) * f.size * 0.72, fy + Math.sin(ang) * f.size * 0.72, f.size * 0.48, 0, Math.PI * 2);
        ctx.fill();
      }

      ctx.fillStyle = '#f5b700';
      ctx.beginPath();
      ctx.arc(fx, fy, f.size * 0.36, 0, Math.PI * 2);
      ctx.fill();
    }

    // Natural rocks
    for (let i = 0; i < rocks.length; i++) {
      const rk = rocks[i];
      ctx.save();
      ctx.translate(rk.x, rk.y);
      ctx.rotate(rk.rot);

      // Shadow
      ctx.fillStyle = 'rgba(0, 0, 0, 0.28)';
      ctx.beginPath();
      ctx.ellipse(2, 4, rk.r * 1.1, rk.r * 0.65, 0, 0, Math.PI * 2);
      ctx.fill();

      // Main stone
      ctx.fillStyle = '#6c7a89';
      ctx.beginPath();
      ctx.ellipse(0, 0, rk.r, rk.r * 0.72, 0, 0, Math.PI * 2);
      ctx.fill();

      // Sunlit top facet
      ctx.fillStyle = '#95a5a6';
      ctx.beginPath();
      ctx.ellipse(-rk.r * 0.2, -rk.r * 0.18, rk.r * 0.55, rk.r * 0.35, -0.3, 0, Math.PI * 2);
      ctx.fill();

      // Companion pebble
      ctx.fillStyle = '#5c6873';
      ctx.beginPath();
      ctx.ellipse(rk.r * 0.78, rk.r * 0.32, rk.r * 0.42, rk.r * 0.3, 0.2, 0, Math.PI * 2);
      ctx.fill();

      // Moss patch
      if (rk.hasMoss) {
        ctx.fillStyle = 'rgba(76, 154, 42, 0.75)';
        ctx.beginPath();
        ctx.ellipse(rk.r * 0.2, -rk.r * 0.12, rk.r * 0.32, rk.r * 0.2, 0.4, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }

    // Natural swaying trees
    for (let i = 0; i < trees.length; i++) {
      const tr = trees[i];
      const sway = Math.sin(t * 1.1 + tr.phase) * 2.2;
      ctx.save();
      ctx.translate(tr.x, tr.y);
      ctx.scale(tr.scale, tr.scale);

      // Ground shadow
      ctx.fillStyle = 'rgba(12, 28, 12, 0.32)';
      ctx.beginPath();
      ctx.ellipse(4, 14, 22, 10, 0, 0, Math.PI * 2);
      ctx.fill();

      // Trunk
      ctx.fillStyle = '#6d4c3d';
      ctx.beginPath();
      ctx.roundRect(-4.5, -4, 9, 18, 3);
      ctx.fill();

      // Layered leafy canopy
      ctx.fillStyle = '#1f5c24';
      ctx.beginPath();
      ctx.arc(sway * 0.5, -14, 18, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = tr.tint;
      ctx.beginPath();
      ctx.arc(-6 + sway * 0.7, -16, 13, 0, Math.PI * 2);
      ctx.arc(7 + sway * 0.7, -15, 12, 0, Math.PI * 2);
      ctx.arc(sway, -22, 13, 0, Math.PI * 2);
      ctx.fill();

      // Sunlit leaf highlight
      ctx.fillStyle = 'rgba(146, 214, 86, 0.48)';
      ctx.beginPath();
      ctx.arc(-4 + sway, -24, 7.5, 0, Math.PI * 2);
      ctx.fill();

      ctx.restore();
    }

    // Drifting sunlit motes
    for (let i = 0; i < motes.length; i++) {
      const m = motes[i];
      const mx = ((m.x + t * m.vx) % (width + 20)) - 10;
      const my = (m.y + t * m.vy + Math.sin(t * 1.2 + m.phase) * 10 + height) % height;
      const twinkle = 0.6 + 0.4 * Math.sin(t * 2.2 + m.phase);
      ctx.fillStyle = `rgba(255, 250, 210, ${(m.alpha * twinkle).toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(mx, my, m.r, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  function resize() {
    const rect = canvas.getBoundingClientRect();
    width = Math.max(1, Math.floor(rect.width));
    height = Math.max(1, Math.floor(rect.height));
    dpr = Math.min(window.devicePixelRatio || 1, 2);

    canvas.width = Math.floor(width * dpr);
    canvas.height = Math.floor(height * dpr);

    buildScene();
    render(performance.now());
  }

  function loop(now) {
    render(now);
    rafId = requestAnimationFrame(loop);
  }

  resize();

  if (autoLoop && !reduceMotion) {
    rafId = requestAnimationFrame(loop);
  }

  return {
    getSize: () => ({ width, height, dpr }),
    render,
    resize,
    destroy() {
      if (rafId !== null) cancelAnimationFrame(rafId);
    }
  };
}
