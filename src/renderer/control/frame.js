// Animated gradient frame around the content area (the open site tab, or the MCP / history panel).
// The site view sits inside a gap of --frame px; this canvas draws the stroke in that gap.
// Capped at ~30 fps and idles when there is nothing to show.
(() => {
  const canvas = document.getElementById('frame');
  const ctx = canvas.getContext('2d');

  const RADIUS = 0; // square corners
  const GLOW = 10;
  const FRAME_MS = 33;
  let SPIN = 0.6; // radians per second (settings: frameSpeed)
  const FADE_S = 0.6;

  let stops = [];
  let prevStops = [];
  let mix = 1;
  let angle = 0;
  let last = 0;
  let running = false;
  let w = 0;
  let h = 0;

  function gap() {
    return parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--frame')) || 6;
  }

  function adjust(hex, amount, toLight) {
    const n = parseInt(hex.slice(1), 16);
    const target = toLight ? 255 : 0;
    const ch = (shift) => {
      const v = (n >> shift) & 255;
      return Math.round(v + (target - v) * amount);
    };
    return `rgb(${ch(16)}, ${ch(8)}, ${ch(0)})`;
  }

  function isLight() {
    return document.documentElement.dataset.theme === 'light';
  }

  // One color alone would not show movement, so pair it with a lighter (dark theme) or darker (light theme) tint.
  function toStops(colors) {
    if (colors.length === 1) return [colors[0], adjust(colors[0], isLight() ? 0.32 : 0.45, !isLight())];
    return colors;
  }

  function resize() {
    const d = window.devicePixelRatio || 1;
    w = canvas.clientWidth;
    h = canvas.clientHeight;
    canvas.width = Math.round(w * d);
    canvas.height = Math.round(h * d);
    ctx.setTransform(d, 0, 0, d, 0, 0);
    draw();
  }

  function strokeBorder(list, alpha) {
    if (!list.length || alpha <= 0) return;
    const g = ctx.createConicGradient(angle, w / 2, h / 2);
    const all = [...list, list[0]];
    all.forEach((c, i) => g.addColorStop(i / (all.length - 1), c));
    const half = gap() / 2;
    ctx.globalAlpha = alpha;
    ctx.strokeStyle = g;
    ctx.shadowColor = list[0];
    ctx.beginPath();
    ctx.roundRect(half, half, w - half * 2, h - half * 2, RADIUS);
    ctx.stroke();
  }

  // The fade behind the in-chat composer turns with the frame, in the same colors (see control.css #bottom::before).
  const root = document.documentElement.style;
  function syncGlow() {
    const list = stops.length ? stops : prevStops;
    const alpha = stops.length ? mix : 1 - mix;
    if (!list.length || alpha <= 0) {
      root.setProperty('--frame-glow-alpha', '0');
      return;
    }
    const all = [...list, list[0]].join(', ');
    root.setProperty('--frame-glow', `conic-gradient(from ${angle}rad at 50% 100%, ${all})`);
    root.setProperty('--frame-glow-alpha', alpha.toFixed(3));
  }

  function draw() {
    syncGlow();
    ctx.clearRect(0, 0, w, h);
    ctx.lineWidth = Math.max(2, gap() - 2);
    ctx.shadowBlur = isLight() ? 5 : GLOW;
    if (mix < 1) strokeBorder(prevStops, 1 - mix);
    strokeBorder(stops, mix);
  }

  function frame(t) {
    if (!stops.length && mix >= 1) {
      ctx.clearRect(0, 0, w, h);
      syncGlow();
      running = false;
      return;
    }
    requestAnimationFrame(frame);
    if (t - last < FRAME_MS) return;
    const dt = Math.min((t - last) / 1000, 0.1);
    last = t;
    angle = (angle + dt * SPIN) % (Math.PI * 2);
    mix = Math.min(1, mix + dt / FADE_S);
    draw();
  }

  function start() {
    if (running) return;
    running = true;
    last = performance.now();
    requestAnimationFrame(frame);
  }

  let lastKey = null;
  window.agentRoom.onFrame((colors) => {
    // Settings changes resend the same colors; only a real change fades to the new ones.
    const key = colors.join();
    if (key === lastKey) return;
    lastKey = key;
    prevStops = stops;
    stops = colors.length ? toStops(colors) : [];
    mix = 0;
    start();
  });

  window.frameSettings = ({ speed }) => {
    SPIN = speed;
    draw(); // new width shows even when the frame is not animating
  };

  new ResizeObserver(resize).observe(canvas);
  resize();
})();
