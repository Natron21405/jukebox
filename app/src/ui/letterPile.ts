import type * as MatterNS from 'matter-js';

/**
 * Silly mode's letter pile (Blitz and Snippet): every letter, digit and title symbol lies once in a heap at the bottom
 * of the phone, with real physics (matter-js, loaded only in silly games). Drag a tile up out of the pile to add that
 * character to the answer; the tile itself falls back in, so nothing ever runs out. Dragging a tile through the heap
 * shoves the others about, and a tile let go mid-swing flies. A letter flicked out of the answer bounces back in and
 * stays, while the copy that was already in the pile fades out, so there is always one of each.
 */

/** Rare characters first (they land at the bottom), common ones last (on top, easier to grab). Space is a wide tile. */
export const PILE_CHARS = "QZXJK0123456789$+/()!?&-,.'VBWYFGPMUCDLHRSNIOATE ";

export interface LetterPileOptions {
  /** The pile's box: the canvas fills its width. */
  host: HTMLElement;
  /** A tile was dragged up out of the pile. */
  onLetter: (ch: string) => void;
  /** May a letter be added now (the answer box is open)? */
  canTake: () => boolean;
  /** Canvas height in CSS px. */
  height?: number;
}

export interface LetterPile {
  /** Drop characters back in (flicked or dumped out of the answer): they tumble in, then fade. */
  drop(chars: string): void;
  destroy(): void;
}

interface Tile { body: MatterNS.Body; ch: string; w: number; h: number; temp?: number }

export function mountLetterPile(o: LetterPileOptions): LetterPile {
  let dead = false;
  let real: LetterPile | null = null;
  const waiting: string[] = [];
  void import('matter-js').then((mod) => {
    const M = ((mod as unknown as { default?: typeof MatterNS }).default ?? mod) as typeof MatterNS;
    if (dead) return;
    real = start(M, o);
    if (waiting.length) real.drop(waiting.join(''));
  });
  return {
    drop: (chars) => { if (real) real.drop(chars); else waiting.push(chars); },
    destroy: () => { dead = true; real?.destroy(); },
  };
}

function start(M: typeof MatterNS, o: LetterPileOptions): LetterPile {
  const H = o.height ?? Math.round(Math.max(220, Math.min(300, (window.innerHeight || 700) * 0.38)));
  const canvas = document.createElement('canvas');
  canvas.className = 'pile-canvas';
  canvas.setAttribute('data-letter-pile', '');
  canvas.setAttribute('aria-label', 'Letter pile: drag a letter up into your answer');
  o.host.append(canvas);
  const ghost = document.createElement('span');
  ghost.className = 'pile-ghost';
  ghost.hidden = true;
  o.host.append(ghost);

  const W = Math.max(240, Math.round(o.host.clientWidth || 340));
  const dpr = Math.min(3, window.devicePixelRatio || 1);
  canvas.width = W * dpr; canvas.height = H * dpr;
  canvas.style.width = `${W}px`; canvas.style.height = `${H}px`;
  const g = canvas.getContext('2d');

  const engine = M.Engine.create({ enableSleeping: false });
  engine.gravity.y = 1.1;
  const wall = (x: number, y: number, w: number, h: number) => M.Bodies.rectangle(x, y, w, h, { isStatic: true, friction: 0.4 });
  M.Composite.add(engine.world, [wall(W / 2, H + 30, W * 3, 60), wall(-30, H / 2, 60, H * 4), wall(W + 30, H / 2, 60, H * 4), wall(W / 2, -30, W * 3, 60)]);

  const T = Math.max(30, Math.min(40, Math.floor(W / 10)));
  const tiles: Tile[] = [];
  const make = (ch: string, x: number, y: number, temp?: number) => {
    const w = ch === ' ' ? T * 2 : T;
    const body = M.Bodies.rectangle(x, y, w, T, { chamfer: { radius: 6 }, friction: 0.5, frictionAir: 0.01, restitution: 0.25, density: 0.002 });
    M.Body.setAngle(body, (Math.random() - 0.5) * 0.8);
    const t: Tile = { body, ch, w, h: T, temp };
    tiles.push(t);
    M.Composite.add(engine.world, body);
    return t;
  };
  // Pour the pile in from the top, a few at a time, so it settles into a heap rather than exploding.
  let poured = 0;
  const pour = setInterval(() => {
    for (let k = 0; k < 3 && poured < PILE_CHARS.length; k++, poured++) make(PILE_CHARS[poured], T + Math.random() * (W - 2 * T), T);
    if (poured >= PILE_CHARS.length) clearInterval(pour);
  }, 45);

  // ---- dragging
  let held: { tile: Tile; spring: MatterNS.Constraint; id: number; above: boolean } | null = null;
  const local = (e: PointerEvent) => { const r = canvas.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  const down = (e: PointerEvent) => {
    if (held) return;
    const p = local(e);
    const hit = M.Query.point(tiles.map((t) => t.body), p)[0];
    const tile = hit && tiles.find((t) => t.body === hit);
    if (!tile) return;
    e.preventDefault();
    canvas.setPointerCapture?.(e.pointerId);
    const spring = M.Constraint.create({
      pointA: { x: p.x, y: Math.max(T / 2, p.y) }, bodyB: tile.body,
      pointB: M.Vector.rotate({ x: p.x - tile.body.position.x, y: p.y - tile.body.position.y }, -tile.body.angle),
      stiffness: 0.25, damping: 0.05, length: 0,
    });
    M.Composite.add(engine.world, spring);
    held = { tile, spring, id: e.pointerId, above: false };
  };
  const move = (e: PointerEvent) => {
    if (!held || e.pointerId !== held.id) return;
    const p = local(e);
    held.spring.pointA = { x: Math.max(0, Math.min(W, p.x)), y: Math.max(T / 2, Math.min(H, p.y)) };
    held.above = p.y < -6; // the finger has left the pile upward: this letter is on its way to the answer
    ghost.hidden = !held.above;
    if (held.above) {
      ghost.textContent = held.tile.ch === ' ' ? 'space' : held.tile.ch;
      ghost.style.left = `${p.x}px`; ghost.style.top = `${p.y}px`;
    }
  };
  const up = (e: PointerEvent) => {
    if (!held || e.pointerId !== held.id) return;
    const { tile, spring, above } = held;
    M.Composite.remove(engine.world, spring);
    held = null;
    ghost.hidden = true;
    if (!above) return; // let go inside the pile: it just flies on with its own speed
    if (!o.canTake()) return;
    o.onLetter(tile.ch);
    if (tile.temp !== undefined) { remove(tile); return; }
    // The original goes back on top of the pile (only a copy went to the answer).
    M.Body.setPosition(tile.body, { x: T + Math.random() * (W - 2 * T), y: T });
    M.Body.setVelocity(tile.body, { x: (Math.random() - 0.5) * 4, y: 2 });
  };
  canvas.addEventListener('pointerdown', down);
  canvas.addEventListener('pointermove', move);
  canvas.addEventListener('pointerup', up);
  canvas.addEventListener('pointercancel', up);

  const remove = (t: Tile) => {
    M.Composite.remove(engine.world, t.body);
    tiles.splice(tiles.indexOf(t), 1);
  };

  // ---- loop
  let frame = 0;
  let last = performance.now();
  const loop = (now: number) => {
    const dt = Math.min(33, now - last);
    last = now;
    if (dt > 0) M.Engine.update(engine, dt);
    for (const t of [...tiles]) if (t.temp !== undefined && now > t.temp + 1200 && held?.tile !== t) remove(t); // faded out
    draw(now);
    if (canvas.dataset.tiles !== String(tiles.length)) canvas.dataset.tiles = String(tiles.length); // for tests
    frame = requestAnimationFrame(loop);
  };
  const draw = (now: number) => {
    if (!g) return;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, W, H);
    g.textAlign = 'center'; g.textBaseline = 'middle';
    for (const t of tiles) {
      const fade = t.temp === undefined ? 1 : Math.max(0, Math.min(1, (t.temp + 1200 - now) / 600));
      g.save();
      g.globalAlpha = fade;
      g.translate(t.body.position.x, t.body.position.y);
      g.rotate(t.body.angle);
      const on = held?.tile === t;
      g.fillStyle = on ? '#EE7BD0' : '#F2EDF3';
      g.strokeStyle = 'rgba(0,0,0,.35)'; g.lineWidth = 1.5;
      g.beginPath();
      g.roundRect(-t.w / 2, -t.h / 2, t.w, t.h, 6);
      g.fill(); g.stroke();
      g.fillStyle = '#19161C';
      g.font = `700 ${t.ch === ' ' ? Math.round(T * 0.36) : Math.round(T * 0.6)}px Nunito, system-ui, sans-serif`;
      g.fillText(t.ch === ' ' ? 'space' : t.ch, 0, 1);
      g.restore();
    }
  };
  frame = requestAnimationFrame(loop);

  return {
    drop(chars) {
      // The tile that bounces back in stays; the one already in the pile fades out, so there is still one of each.
      const fresh = new Set<Tile>();
      const now = performance.now();
      for (const ch of chars) {
        const old = tiles.find((t) => t.ch === ch && t.temp === undefined && !fresh.has(t) && held?.tile !== t);
        const t = make(ch, T + Math.random() * (W - 2 * T), T);
        M.Body.setVelocity(t.body, { x: (Math.random() - 0.5) * 8, y: 4 });
        fresh.add(t);
        if (old) old.temp = now - 600; // fades over 0.6 s, then is gone
        else t.temp = now + 2500; // no original to swap (held, or a second copy in one dump): this one fades instead
      }
    },
    destroy() {
      cancelAnimationFrame(frame); clearInterval(pour);
      M.Engine.clear(engine);
      canvas.remove(); ghost.remove();
    },
  };
}
