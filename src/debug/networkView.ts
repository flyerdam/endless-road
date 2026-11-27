import { seedFromString } from '../core/hash';
import { REGION_SIZE } from '../world/constants';
import type { RoadEdge } from '../world/roads';
import { WATER_LEVEL } from '../world/terrain';
import { createWorld } from '../world/world';

/**
 * Strona podglądu sieci (network.html): widok z góry na drogi wszystkich
 * klas, miejscowości według rangi i teren. Służy do oceny wyglądu sieci
 * bez jeżdżenia. Liczy wszystko na wątku głównym, więc duże okno chwilę trwa.
 */

const params = new URLSearchParams(location.search);
const seedText = params.get('seed') ?? 'mazury';
const world = createWorld(seedFromString(seedText), 64);
const grid = world.roads.grid;

const canvas = document.querySelector<HTMLCanvasElement>('#map')!;
const status = document.querySelector<HTMLSpanElement>('#status')!;
const ctx = canvas.getContext('2d')!;

let cx = Number(params.get('x') ?? NaN);
let cz = Number(params.get('z') ?? NaN);
if (!Number.isFinite(cx) || !Number.isFinite(cz)) {
  const [i, j] = grid.metro(0, 0);
  const n = grid.node(i, j);
  cx = n.x;
  cz = n.z;
}
/** Szerokość widoku w metrach. */
let span = Number(params.get('km') ?? 80) * 1000;

const COLORS = { highway: '#c8402b', national: '#e09a20', regional: '#6d6d6d', local: '#8f8f8f' } as const;
const TIER_STYLE = {
  metro: { r: 1300, fill: '#1d1d1d' },
  city: { r: 650, fill: '#4a4a4a' },
  town: { r: 300, fill: '#7a7a7a' },
  village: { r: 160, fill: '#ababab' },
} as const;

/** Teren w siatce: kolor co `step` metrów (cache per seed i kafel 4 km). */
const terrainTiles = new Map<string, HTMLCanvasElement>();
function terrainTile(I: number, J: number): HTMLCanvasElement {
  const key = `${I},${J}`;
  let tile = terrainTiles.get(key);
  if (tile) return tile;
  const N = 32;
  tile = document.createElement('canvas');
  tile.width = tile.height = N;
  const t = tile.getContext('2d')!;
  const img = t.createImageData(N, N);
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const h = world.terrain.heightAt((I + (x + 0.5) / N) * REGION_SIZE, (J + (y + 0.5) / N) * REGION_SIZE);
      let r = 214;
      let g = 226;
      let b = 196;
      if (h < WATER_LEVEL) [r, g, b] = [150, 192, 224];
      else if (h > 60) {
        const k = Math.min(1, (h - 60) / 160);
        [r, g, b] = [214 - 20 * k, 226 - 70 * k, 196 - 90 * k];
      }
      const o = (y * N + x) * 4;
      img.data[o] = r;
      img.data[o + 1] = g;
      img.data[o + 2] = b;
      img.data[o + 3] = 255;
    }
  }
  t.putImageData(img, 0, 0);
  terrainTiles.set(key, tile);
  return tile;
}

function draw(): void {
  const t0 = performance.now();
  const dpr = devicePixelRatio || 1;
  const W = (canvas.width = Math.round(innerWidth * dpr));
  const H = (canvas.height = Math.round(innerHeight * dpr));
  const scale = W / span;
  const toX = (x: number) => (x - cx) * scale + W / 2;
  const toY = (z: number) => (z - cz) * scale + H / 2;
  const x0 = cx - W / 2 / scale;
  const x1 = cx + W / 2 / scale;
  const z0 = cz - H / 2 / scale;
  const z1 = cz + H / 2 / scale;
  const I0 = Math.floor(x0 / REGION_SIZE) - 1;
  const I1 = Math.floor(x1 / REGION_SIZE) + 1;
  const J0 = Math.floor(z0 / REGION_SIZE) - 1;
  const J1 = Math.floor(z1 / REGION_SIZE) + 1;

  ctx.imageSmoothingEnabled = true;
  for (let J = J0; J <= J1; J++) {
    for (let I = I0; I <= I1; I++) {
      ctx.drawImage(terrainTile(I, J), toX(I * REGION_SIZE), toY(J * REGION_SIZE), REGION_SIZE * scale + 1, REGION_SIZE * scale + 1);
    }
  }

  // Drogi sieci: każdą krawędź raz (z mniejszego końca).
  const edges: RoadEdge[] = [];
  for (let j = J0; j <= J1; j++) {
    for (let i = I0; i <= I1; i++) {
      for (const l of grid.links(i, j)) {
        if (l.j < j || (l.j === j && l.i < i)) continue;
        edges.push(world.roads.edge(i, j, l.i, l.j, l.kind, l.routes));
      }
    }
  }
  const showStreets = span <= 30000;
  const towns = [];
  for (let j = J0; j <= J1; j++) for (let i = I0; i <= I1; i++) towns.push({ i, j, tier: grid.tier(i, j) });

  const stroke = (e: RoadEdge, width: number, color: string) => {
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.beginPath();
    const step = Math.max(1, Math.floor(e.count / 200));
    for (let k = 0; k < e.count; k += step) {
      if (k === 0) ctx.moveTo(toX(e.xs[k]!), toY(e.zs[k]!));
      else ctx.lineTo(toX(e.xs[k]!), toY(e.zs[k]!));
    }
    ctx.lineTo(toX(e.xs[e.count - 1]!), toY(e.zs[e.count - 1]!));
    ctx.stroke();
  };

  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  if (showStreets) {
    for (const t of towns) {
      const town = world.settlements.town(t.i, t.j);
      for (const st of town.streets) stroke(st, Math.max(1.5, 7 * scale) * dpr, COLORS.local);
      if (town.square) {
        ctx.fillStyle = 'rgba(190, 150, 90, 0.6)';
        ctx.beginPath();
        town.square.forEach(([x, z], k) => (k ? ctx.lineTo(toX(x), toY(z)) : ctx.moveTo(toX(x), toY(z))));
        ctx.fill();
      }
      if (span <= 8000) {
        ctx.fillStyle = '#9a5a44';
        for (const b of world.buildingsOf(town)) ctx.fillRect(toX(b.x) - 1.5 * dpr, toY(b.z) - 1.5 * dpr, 3 * dpr, 3 * dpr);
      }
    }
    for (const e of edges) for (const s of world.settlements.onEdge(e)) for (const st of s.streets) stroke(st, Math.max(1, 8 * scale), COLORS.local);
  }
  const width = { highway: Math.max(3, 26 * scale), national: Math.max(2, 12 * scale), regional: Math.max(1.2, 8 * scale) };
  for (const kind of ['regional', 'national', 'highway'] as const) {
    for (const e of edges) if (e.kind === kind) stroke(e, width[kind] * dpr, COLORS[kind]);
  }

  ctx.textAlign = 'center';
  for (const t of towns) {
    const n = grid.node(t.i, t.j);
    const st = TIER_STYLE[t.tier];
    const r = Math.max(t.tier === 'metro' ? 6 : t.tier === 'city' ? 4 : 2, st.r * scale);
    ctx.beginPath();
    ctx.arc(toX(n.x), toY(n.z), r, 0, Math.PI * 2);
    if (showStreets) {
      // Z bliska: tylko obrys, żeby widać było ulice.
      ctx.strokeStyle = st.fill;
      ctx.lineWidth = 1.5 * dpr;
      ctx.setLineDash([6 * dpr, 6 * dpr]);
      ctx.stroke();
      ctx.setLineDash([]);
    } else {
      ctx.fillStyle = st.fill;
      ctx.globalAlpha = 0.85;
      ctx.fill();
      ctx.globalAlpha = 1;
    }
    if (t.tier === 'metro' || t.tier === 'city' || span <= 40000) {
      ctx.font = `${t.tier === 'metro' ? 'bold ' : ''}${(t.tier === 'metro' ? 15 : 12) * dpr}px system-ui`;
      ctx.fillStyle = '#111';
      ctx.fillText(world.settlements.townName(t.i, t.j), toX(n.x), toY(n.z) - r - 4 * dpr);
    }
  }
  const ms = performance.now() - t0;
  status.textContent = `seed „${seedText}” · widok ${(span / 1000).toFixed(0)} km · ${edges.length} dróg · ${ms.toFixed(0)} ms`;
  const url = new URL(location.href);
  url.searchParams.set('seed', seedText);
  url.searchParams.set('x', String(Math.round(cx)));
  url.searchParams.set('z', String(Math.round(cz)));
  url.searchParams.set('km', String(Math.round(span / 1000)));
  history.replaceState(null, '', url);
}

let drag: { x: number; y: number } | null = null;
canvas.addEventListener('pointerdown', (e) => {
  drag = { x: e.clientX, y: e.clientY };
  canvas.setPointerCapture(e.pointerId);
});
canvas.addEventListener('pointerup', (e) => {
  if (!drag) return;
  const scale = innerWidth / span;
  cx -= (e.clientX - drag.x) / scale;
  cz -= (e.clientY - drag.y) / scale;
  drag = null;
  draw();
});
canvas.addEventListener(
  'wheel',
  (e) => {
    e.preventDefault();
    span = Math.max(4000, Math.min(200000, span * (e.deltaY > 0 ? 1.4 : 1 / 1.4)));
    draw();
  },
  { passive: false },
);
addEventListener('resize', draw);
requestAnimationFrame(draw);
