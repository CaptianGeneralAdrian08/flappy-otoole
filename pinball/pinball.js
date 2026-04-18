(() => {
  "use strict";

  const canvas = document.getElementById("game");
  const ctx = canvas.getContext("2d");
  const scoreEl = document.getElementById("score");
  const highEl = document.getElementById("high");
  const statusEl = document.getElementById("status");

  const W = canvas.width;
  const H = canvas.height;

  const GRAVITY = 0.22;
  const AIR_DRAG = 0.9992;
  const BALL_R = 7.5;
  const BOUNCE = 0.88;
  const BUMPER_BOUNCE = 1.12;
  const FLIPPER_PUSH = 2.8;
  const FLIPPER_LERP = 0.42;
  /** Physics substeps per frame (reduces tunneling through line walls). */
  const SUBSTEPS = 10;
  /** Collision solve iterations per substep (corners + sequential resolves). */
  const COLLISION_PASSES = 6;
  const dragPerSubstep = Math.pow(AIR_DRAG, 1 / SUBSTEPS);
  /** Same end-of-frame flipper motion as one `FLIPPER_LERP` when split across substeps. */
  const flipperLerpSub = 1 - Math.pow(1 - FLIPPER_LERP, 1 / SUBSTEPS);

  /** Bumper indices that already awarded points this frame (substep-safe). */
  const bumperScored = new Set();

  /** @type {{ x: number, y: number, vx: number, vy: number, alive: boolean }} */
  const ball = { x: 0, y: 0, vx: 0, vy: 0, alive: false };

  /** @type {{ pivotX: number, pivotY: number, len: number, angle: number, rest: number, pressed: number, prev: number, left: boolean }[]} */
  const flippers = [
    { pivotX: 158, pivotY: 582, len: 76, angle: 0.55, rest: 0.55, pressed: -0.42, prev: 0.55, left: true },
    { pivotX: 262, pivotY: 582, len: 76, angle: Math.PI - 0.55, rest: Math.PI - 0.55, pressed: Math.PI + 0.42, prev: Math.PI - 0.55, left: false },
  ];

  /** Static line walls: x1,y1,x2,y2 */
  const walls = [
    [22, 52, W - 22, 52],
    [22, 52, 22, H - 118],
    [W - 22, 52, W - 22, H - 118],
    [22, H - 118, 118, H - 72],
    [W - 22, H - 118, W - 118, H - 72],
    [118, H - 72, 158, H - 58],
    [W - 118, H - 72, W - 158, H - 58],
  ];

  /** @type {{ cx: number, cy: number, r: number, glow: number }[]} */
  const bumpers = [
    { cx: 210, cy: 168, r: 22, glow: 0 },
    { cx: 128, cy: 248, r: 18, glow: 0 },
    { cx: 292, cy: 248, r: 18, glow: 0 },
    { cx: 210, cy: 318, r: 20, glow: 0 },
  ];

  const DRAIN_Y = H - 8;
  const DRAIN_X0 = 178;
  const DRAIN_X1 = W - 178;

  let score = 0;
  let high = Number(localStorage.getItem("miniPinballHigh") || 0);
  highEl.textContent = String(high);

  let keys = Object.create(null);
  let playing = false;
  let canLaunch = true;

  const bgmToggleEl = document.getElementById("bgm-toggle");
  let bgmCtx = null;
  let bgmMaster = null;
  let bgmStarted = false;
  let bgmIntervalId = null;
  let bgmStep = 0;
  let bgmNextTime = 0;
  let bgmMuted = localStorage.getItem("pinballBgmMuted") === "1";
  const BGM_STEP_SEC = 0.185;
  const BGM_BASS = [36, 43, 38, 43, 33, 40, 36, 41];
  const BGM_LEAD = [60, 64, 67, 72, 67, 64, 72, 76];

  function updateBgmButton() {
    if (!bgmToggleEl) return;
    if (!bgmStarted) {
      bgmToggleEl.textContent = "Music (click to start)";
    } else {
      bgmToggleEl.textContent = bgmMuted ? "Music: off" : "Music: on";
    }
  }

  function playBgmPluck(at, midi, peakGain, duration, type) {
    if (!bgmCtx || !bgmMaster) return;
    const o = bgmCtx.createOscillator();
    const g = bgmCtx.createGain();
    const f = 440 * Math.pow(2, (midi - 69) / 12);
    o.type = type;
    o.frequency.setValueAtTime(f, at);
    const eps = 0.0008;
    g.gain.setValueAtTime(eps, at);
    g.gain.exponentialRampToValueAtTime(Math.max(peakGain, eps * 2), at + 0.01);
    g.gain.exponentialRampToValueAtTime(eps, at + duration);
    o.connect(g);
    g.connect(bgmMaster);
    o.start(at);
    o.stop(at + duration + 0.04);
  }

  function scheduleBgmNotes() {
    if (!bgmCtx || bgmMuted) return;
    const now = bgmCtx.currentTime;
    while (bgmNextTime < now + 0.22) {
      const i = bgmStep % 8;
      playBgmPluck(bgmNextTime, BGM_BASS[i], 0.1, 0.15, "triangle");
      playBgmPluck(bgmNextTime + 0.028, BGM_LEAD[i], 0.055, 0.1, "sine");
      bgmStep++;
      bgmNextTime += BGM_STEP_SEC;
    }
  }

  function startBgmInterval() {
    if (bgmIntervalId || !bgmCtx || bgmMuted) return;
    bgmNextTime = bgmCtx.currentTime + 0.05;
    bgmIntervalId = setInterval(scheduleBgmNotes, 35);
    scheduleBgmNotes();
  }

  function stopBgmInterval() {
    if (bgmIntervalId) {
      clearInterval(bgmIntervalId);
      bgmIntervalId = null;
    }
  }

  async function startBgmIfPossible() {
    if (bgmStarted) return;
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      bgmCtx = new AC();
      bgmMaster = bgmCtx.createGain();
      bgmMaster.gain.value = bgmMuted ? 0 : 0.26;
      bgmMaster.connect(bgmCtx.destination);
      await bgmCtx.resume();
      bgmStarted = true;
      bgmStep = 0;
      startBgmInterval();
      updateBgmButton();
    } catch (_) {
      /* autoplay or unsupported */
    }
  }

  function setBgmMuted(muted) {
    bgmMuted = muted;
    localStorage.setItem("pinballBgmMuted", muted ? "1" : "0");
    if (bgmMaster) bgmMaster.gain.value = muted ? 0 : 0.26;
    if (muted) stopBgmInterval();
    else if (bgmStarted) startBgmInterval();
    updateBgmButton();
  }

  function tryUserAudio() {
    void startBgmIfPossible();
  }

  updateBgmButton();

  function clamp(v, a, b) {
    return Math.max(a, Math.min(b, v));
  }

  function resolveBallLine(x1, y1, x2, y2, restitution, flipBoost) {
    const bx = ball.x;
    const by = ball.y;
    const dx = x2 - x1;
    const dy = y2 - y1;
    const lenSq = dx * dx + dy * dy;
    if (lenSq < 1e-6) return false;

    let t = ((bx - x1) * dx + (by - y1) * dy) / lenSq;
    t = clamp(t, 0, 1);
    const px = x1 + t * dx;
    const py = y1 + t * dy;
    const ex = bx - px;
    const ey = by - py;
    const d = Math.hypot(ex, ey);
    if (d >= BALL_R || d < 1e-6) return false;

    const nx = ex / d;
    const ny = ey / d;
    const overlap = BALL_R - d;
    ball.x += nx * overlap;
    ball.y += ny * overlap;

    const vn = ball.vx * nx + ball.vy * ny;
    if (vn < 0) {
      ball.vx -= 2 * vn * nx;
      ball.vy -= 2 * vn * ny;
      ball.vx *= restitution;
      ball.vy *= restitution;
    }

    if (flipBoost) {
      ball.vx += nx * flipBoost;
      ball.vy += ny * flipBoost;
    }
    return true;
  }

  function resolveBumpers() {
    for (let i = 0; i < bumpers.length; i++) {
      const b = bumpers[i];
      const d = Math.hypot(ball.x - b.cx, ball.y - b.cy);
      if (d >= b.r + BALL_R || d < 1e-4) continue;

      const nx = (ball.x - b.cx) / d;
      const ny = (ball.y - b.cy) / d;
      const overlap = b.r + BALL_R - d;
      ball.x += nx * overlap;
      ball.y += ny * overlap;

      const vn = ball.vx * nx + ball.vy * ny;
      if (vn < 0) {
        ball.vx -= 2 * vn * nx;
        ball.vy -= 2 * vn * ny;
      }
      ball.vx *= BUMPER_BOUNCE;
      ball.vy *= BUMPER_BOUNCE;

      if (!bumperScored.has(i)) {
        bumperScored.add(i);
        score += 125;
      }
      b.glow = 1;
    }
  }

  function updateFlippersSubstep() {
    for (const f of flippers) {
      f.prev = f.angle;
      const target = keys[f.left ? "z" : "x"] ? f.pressed : f.rest;
      f.angle += (target - f.angle) * flipperLerpSub;
    }
  }

  function flipperSegment(f) {
    const x2 = f.pivotX + Math.cos(f.angle) * f.len;
    const y2 = f.pivotY + Math.sin(f.angle) * f.len;
    return { x1: f.pivotX, y1: f.pivotY, x2, y2 };
  }

  function resolveFlippers() {
    for (const f of flippers) {
      const { x1, y1, x2, y2 } = flipperSegment(f);
      const hit = resolveBallLine(x1, y1, x2, y2, BOUNCE, 0);
      if (!hit) continue;

      const dAngle = f.angle - f.prev;
      const tipVx = -Math.sin(f.angle) * f.len * dAngle * 18;
      const tipVy = Math.cos(f.angle) * f.len * dAngle * 18;
      const boost = Math.hypot(tipVx, tipVy);
      if (boost > 0.15) {
        const k = FLIPPER_PUSH + Math.min(boost * 0.06, 6);
        ball.vx += (tipVx / boost) * k;
        ball.vy += (tipVy / boost) * k;
      }
    }
  }

  function resolveWallsAndFlippersRepeated() {
    for (let p = 0; p < COLLISION_PASSES; p++) {
      for (const w of walls) {
        resolveBallLine(w[0], w[1], w[2], w[3], BOUNCE, 0);
      }
      resolveFlippers();
    }
  }

  /** Last resort if the ball still tunnels through the outer vertical/top lines. */
  function clampUpperChamber() {
    const cornerY = H - 118;
    if (ball.y >= cornerY - BALL_R) return;
    const innerL = 22 + BALL_R + 0.5;
    const innerR = W - 22 - BALL_R - 0.5;
    const innerTop = 52 + BALL_R + 0.5;
    if (ball.x < innerL) {
      ball.x = innerL;
      if (ball.vx < 0) ball.vx = -ball.vx * BOUNCE;
    } else if (ball.x > innerR) {
      ball.x = innerR;
      if (ball.vx > 0) ball.vx = -ball.vx * BOUNCE;
    }
    if (ball.y < innerTop) {
      ball.y = innerTop;
      if (ball.vy < 0) ball.vy = -ball.vy * BOUNCE;
    }
  }

  function tick() {
    if (!ball.alive) {
      draw();
      return;
    }

    bumperScored.clear();

    for (let s = 0; s < SUBSTEPS; s++) {
      updateFlippersSubstep();
      ball.vy += GRAVITY / SUBSTEPS;
      ball.vx *= dragPerSubstep;
      ball.vy *= dragPerSubstep;
      ball.x += ball.vx / SUBSTEPS;
      ball.y += ball.vy / SUBSTEPS;
      resolveWallsAndFlippersRepeated();
      resolveBumpers();
    }

    clampUpperChamber();

    for (const b of bumpers) {
      b.glow *= 0.9;
    }

    if (ball.y > DRAIN_Y && ball.x > DRAIN_X0 && ball.x < DRAIN_X1) {
      ball.alive = false;
      playing = false;
      canLaunch = true;
      endRound();
      statusEl.textContent = "Ball drained — Space to play again";
      draw();
      return;
    }

    draw();
    requestAnimationFrame(tick);
  }

  function drawTable() {
    const g = ctx.createLinearGradient(0, 0, 0, H);
    g.addColorStop(0, "#0f1830");
    g.addColorStop(1, "#060a12");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);

    ctx.strokeStyle = "#2a3f6a";
    ctx.lineWidth = 3;
    ctx.strokeRect(14, 44, W - 28, H - 58);

    ctx.strokeStyle = "rgba(120, 180, 255, 0.25)";
    ctx.lineWidth = 1;
    for (let i = 0; i < 5; i++) {
      ctx.beginPath();
      ctx.arc(W * 0.5, -40 + i * 18, 220 + i * 12, 0.15, Math.PI - 0.15);
      ctx.stroke();
    }
  }

  function drawWalls() {
    ctx.strokeStyle = "#4b6cb0";
    ctx.lineWidth = 4;
    ctx.lineCap = "round";
    for (const w of walls) {
      ctx.beginPath();
      ctx.moveTo(w[0], w[1]);
      ctx.lineTo(w[2], w[3]);
      ctx.stroke();
    }
  }

  function drawBumpers() {
    for (const b of bumpers) {
      const r = b.r + b.glow * 4;
      const rg = ctx.createRadialGradient(b.cx - 6, b.cy - 6, 2, b.cx, b.cy, r);
      rg.addColorStop(0, "#fff4c8");
      rg.addColorStop(0.45, "#ffd24a");
      rg.addColorStop(1, "#b87300");
      ctx.fillStyle = rg;
      ctx.beginPath();
      ctx.arc(b.cx, b.cy, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = "rgba(255, 255, 255, 0.35)";
      ctx.lineWidth = 2;
      ctx.stroke();
    }
  }

  function drawFlippers() {
    for (const f of flippers) {
      const { x1, y1, x2, y2 } = flipperSegment(f);
      ctx.strokeStyle = "#e8eefc";
      ctx.lineWidth = 10;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
      ctx.strokeStyle = "#7ecbff";
      ctx.lineWidth = 3;
      ctx.stroke();
    }
  }

  function drawBall() {
    if (!ball.alive && !playing) return;
    const rg = ctx.createRadialGradient(ball.x - 3, ball.y - 3, 1, ball.x, ball.y, BALL_R + 3);
    rg.addColorStop(0, "#ffffff");
    rg.addColorStop(0.35, "#c8e6ff");
    rg.addColorStop(1, "#3a6ea8");
    ctx.fillStyle = rg;
    ctx.beginPath();
    ctx.arc(ball.x, ball.y, BALL_R, 0, Math.PI * 2);
    ctx.fill();
  }

  function drawDrain() {
    ctx.fillStyle = "rgba(0, 0, 0, 0.55)";
    ctx.fillRect(DRAIN_X0, DRAIN_Y - 6, DRAIN_X1 - DRAIN_X0, 14);
    ctx.fillStyle = "rgba(255, 255, 255, 0.08)";
    for (let x = DRAIN_X0 + 6; x < DRAIN_X1; x += 14) {
      ctx.fillRect(x, DRAIN_Y - 2, 6, 4);
    }
  }

  function draw() {
    drawTable();
    drawWalls();
    drawBumpers();
    drawDrain();
    drawFlippers();
    drawBall();

    scoreEl.textContent = String(score);
  }

  function launch() {
    score = 0;
    ball.x = W * 0.5 + (Math.random() - 0.5) * 40;
    ball.y = 96;
    ball.vx = (Math.random() - 0.5) * 2.2;
    ball.vy = 4 + Math.random() * 2.5;
    ball.alive = true;
    playing = true;
    canLaunch = false;
    statusEl.textContent = "Good luck!";
    tryUserAudio();
    requestAnimationFrame(tick);
  }

  function resetBallOnly() {
    if (playing) return;
    ball.alive = false;
    canLaunch = true;
    statusEl.textContent = "Press Space to launch";
    draw();
  }

  window.addEventListener("keydown", (e) => {
    const k = e.key.toLowerCase();
    if (k === "m") {
      e.preventDefault();
      if (!bgmStarted) void startBgmIfPossible();
      else setBgmMuted(!bgmMuted);
      return;
    }
    tryUserAudio();

    if (k === "z") keys.z = true;
    if (k === "x") keys.x = true;

    if (e.code === "Space") {
      e.preventDefault();
      if (!playing && canLaunch) launch();
    }
    if (k === "r") resetBallOnly();
  });

  window.addEventListener("keyup", (e) => {
    const k = e.key.toLowerCase();
    if (k === "z") keys.z = false;
    if (k === "x") keys.x = false;
  });

  if (bgmToggleEl) {
    bgmToggleEl.addEventListener("click", () => {
      if (!bgmStarted) void startBgmIfPossible();
      else setBgmMuted(!bgmMuted);
    });
  }

  canvas.addEventListener("pointerdown", () => tryUserAudio(), { passive: true });

  function endRound() {
    if (score > high) {
      high = score;
      localStorage.setItem("miniPinballHigh", String(high));
      highEl.textContent = String(high);
    }
  }

  draw();
})();
