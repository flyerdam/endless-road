import * as THREE from 'three';
import { REGION_SIZE } from '../world/constants';
import { junctionShape, type Approach } from '../world/junctionGeometry';
import { roadLabel } from '../world/roadNames';
import { onDeck, ROAD_SPECS, samplePoint, type RoadEdge } from '../world/roads';
import type { World } from '../world/world';

/** Drogowskazy dalej niż tyle metrów od auta są zwalniane. */
const RADIUS = 700;
/** Odległość drogowskazu od końca placu skrzyżowania (m). */
const BEFORE = 70;
/** Tablica potwierdzająca kierunek: tyle metrów za węzłem (autostrada: za wjazdami). */
const CONFIRM_AFTER = { highway: 1300, national: 160, regional: 140 } as const;
/** Tablice zapowiadające zjazd z autostrady: odległości przed miejscem zjazdu (m). */
const EXIT_ADVANCE = [1000, 500] as const;

interface Row {
  arrow: string;
  badge: string;
  highway: boolean;
  name: string;
  /** Odległość po prawej stronie wiersza (np. „12 km”, „500 m”). */
  dist?: string;
}

interface Board {
  key: string;
  x: number;
  y: number;
  z: number;
  /** Kierunek, z którego nadjeżdżają kierowcy (jednostkowy, od tablicy w stronę nadjeżdżających). */
  fx: number;
  fz: number;
  rows: Row[];
  /** Tło: niebieskie (drogi zwykłe) albo zielone (autostrada). */
  green: boolean;
  /** Wysokość dolnej krawędzi tablicy nad jezdnią (m). */
  lift: number;
}

interface Active {
  board: Board;
  object: THREE.Object3D;
  texture: THREE.Texture;
  geometry: THREE.PlaneGeometry;
}

/**
 * Drogowskazy:
 * - przed skrzyżowaniami (jak tablice E-1/E-2): strzałka, numer drogi
 *   i miejscowość, do której prowadzi każdy wylot;
 * - za węzłami tablice potwierdzające kierunek (jak E-14): dokąd prowadzi
 *   droga i ile kilometrów do kolejnych miejscowości;
 * - na autostradzie tablice zapowiadające zjazd (1000 i 500 m) i łącznice
 *   do innych autostrad.
 * Napisy wymagają tekstur, więc tablice powstają na wątku głównym, tylko
 * w pobliżu auta.
 */
export class DirectionSignLayer {
  readonly group = new THREE.Group();
  private readonly active = new Map<string, Active>();
  private readonly post = new THREE.MeshLambertMaterial({ color: '#8d9296', flatShading: true });
  private readonly back = new THREE.MeshLambertMaterial({ color: '#9aa1a6', flatShading: true, side: THREE.DoubleSide });
  private readonly postGeo = new THREE.BoxGeometry(0.12, 1, 0.12);
  private lastScan = -Infinity;

  clear(): void {
    for (const a of this.active.values()) this.dispose(a);
    this.active.clear();
    this.lastScan = -Infinity;
  }

  update(world: World, x: number, z: number, ox: number, oz: number, now: number): void {
    if (now - this.lastScan > 700) {
      this.lastScan = now;
      this.scan(world, x, z);
    }
    for (const a of this.active.values()) a.object.position.set(a.board.x - ox, a.board.y, a.board.z - oz);
  }

  private scan(world: World, x: number, z: number) {
    const wanted = new Map<string, Board>();
    const add = (b: Board | null) => {
      if (!b) return;
      const dx = b.x - x;
      const dz = b.z - z;
      if (dx * dx + dz * dz < RADIUS * RADIUS) wanted.set(b.key, b);
    };
    const I = Math.floor(x / REGION_SIZE);
    const J = Math.floor(z / REGION_SIZE);
    for (let j = J - 1; j <= J + 1; j++) {
      for (let i = I - 1; i <= I + 1; i++) {
        const n = world.roads.grid.node(i, j);
        const near = (n.x - x) * (n.x - x) + (n.z - z) * (n.z - z) < (RADIUS + 1500) * (RADIUS + 1500);
        if (!near) continue;
        const shape = junctionShape(world.roads, i, j);
        if (shape && shape.approaches.length >= 3) {
          for (const a of shape.approaches) {
            if (!a.inbound || a.kind === 'ramp') continue;
            add(junctionBoard(world, shape.approaches, a, i, j, shape.y));
          }
        }
        for (const e of world.roads.edgesOfNode(i, j)) add(confirmBoard(world, e, i, j));
        for (const r of world.roads.rampsOf(i, j)) {
          if (!r.ramp?.exit) continue;
          for (const d of EXIT_ADVANCE) add(exitBoard(world, r, d));
        }
      }
    }
    for (const [key, a] of this.active) {
      if (!wanted.has(key)) {
        this.dispose(a);
        this.active.delete(key);
      }
    }
    for (const [key, board] of wanted) if (!this.active.has(key)) this.active.set(key, this.create(board));
  }

  private create(board: Board): Active {
    const texture = boardTexture(board);
    const width = 3.6;
    const height = 0.3 + board.rows.length * 0.62;
    const geometry = new THREE.PlaneGeometry(width, height);
    const object = new THREE.Group();
    object.rotation.y = Math.atan2(board.fx, board.fz);
    const top = board.lift + height;
    for (const px of [-1.4, 1.4]) {
      const post = new THREE.Mesh(this.postGeo, this.post);
      post.scale.y = top;
      post.position.set(px, top / 2, 0);
      object.add(post);
    }
    const front = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ map: texture }));
    front.position.set(0, board.lift + height / 2, 0.08);
    object.add(front);
    const back = new THREE.Mesh(geometry, this.back);
    back.position.set(0, board.lift + height / 2, 0.05);
    object.add(back);
    this.group.add(object);
    return { board, object, texture, geometry };
  }

  private dispose(a: Active) {
    this.group.remove(a.object);
    a.texture.dispose();
    a.geometry.dispose();
    a.object.traverse((c) => {
      if (c instanceof THREE.Mesh && c.material instanceof THREE.MeshBasicMaterial) c.material.dispose();
    });
  }
}

function kmText(m: number): string {
  return `${Math.max(1, Math.round(m / 1000))} km`;
}

/**
 * Tablica na prawym poboczu drogi e w miejscu s, dla jazdy w kierunku dir
 * (+1: od a do b). Zwraca null na moście (tam tablica by wisiała w powietrzu).
 */
function boardAt(e: RoadEdge, s: number, dir: 1 | -1, key: string, rows: Row[], green: boolean, extra = 0): Board | null {
  if (s < 0 || s > e.length || onDeck(e, s) || rows.length === 0) return null;
  const p = samplePoint(e, s);
  const tx = p.tx * dir;
  const tz = p.tz * dir;
  // Prawa strona jazdy w kierunku (tx, tz) to (−tz, tx).
  const off = ROAD_SPECS[e.kind].halfWidth + 2.5 + extra;
  return { key, x: p.x - tz * off, y: p.y, z: p.z + tx * off, fx: -tx, fz: -tz, rows: rows.slice(0, 4), green, lift: 2.2 };
}

/**
 * Tablica potwierdzająca kierunek za węzłem (i, j) na drodze e: numer drogi,
 * najbliższa miejscowość na jej końcu i następna na tej samej trasie.
 */
function confirmBoard(world: World, e: RoadEdge, i: number, j: number): Board | null {
  if (e.kind !== 'highway' && e.kind !== 'national' && e.kind !== 'regional') return null;
  const fromA = e.a.i === i && e.a.j === j;
  const after = CONFIRM_AFTER[e.kind];
  if (e.length < after * 2.2) return null;
  const s = fromA ? after : e.length - after;
  const dir: 1 | -1 = fromA ? 1 : -1;
  const far = fromA ? e.b : e.a;
  const label = roadLabel(world.seed, e);
  const rows: Row[] = [{ arrow: '', badge: label.text, highway: e.kind === 'highway', name: world.settlements.townName(far.i, far.j), dist: kmText(e.length - after) }];
  // Dalej tą samą trasą (autostrady i drogi krajowe mają numer trasy).
  if (e.routes.length > 0) {
    // Bez budowania dalszej drogi (to kosztowne): jej długość szacujemy z cięciwy.
    const here = fromA ? e.a : e.b;
    const next = world.roads.grid
      .links(far.i, far.j)
      .find((l) => l.kind === e.kind && !(l.i === here.i && l.j === here.j) && l.routes.some((r) => e.routes.includes(r)));
    if (next) {
      const q = world.roads.grid.node(next.i, next.j);
      const chord = Math.sqrt((q.x - far.x) * (q.x - far.x) + (q.z - far.z) * (q.z - far.z));
      rows.push({ arrow: '', badge: '', highway: e.kind === 'highway', name: world.settlements.townName(next.i, next.j), dist: kmText(e.length - after + chord * 1.12) });
    }
  }
  return boardAt(e, s, dir, `c:${e.id}:${i},${j}`, rows, e.kind === 'highway');
}

/** Zapowiedź zjazdu albo łącznicy na autostradzie `dist` m przed miejscem, w którym od niej odchodzi. */
function exitBoard(world: World, r: RoadEdge, dist: number): Board | null {
  const info = r.ramp!;
  const h = info.highway;
  // Zjazd odchodzi w attachS; jedziemy po autostradzie w kierunku highwayDir.
  const s = info.attachS - info.highwayDir * dist;
  let row: Row;
  if (info.target) {
    const t = info.target;
    const far = t.dir === 1 ? t.highway.b : t.highway.a;
    row = { arrow: '↗', badge: roadLabel(world.seed, t.highway).text, highway: true, name: world.settlements.townName(far.i, far.j), dist: `${dist} m` };
  } else {
    const badge = info.road ? roadLabel(world.seed, info.road.edge).text : '';
    row = { arrow: '↗', badge, highway: false, name: world.settlements.townName(info.i, info.j), dist: `${dist} m` };
  }
  return boardAt(h, s, info.highwayDir, `x:${r.id}:${dist}`, [row], true, 1);
}

/** Drogowskaz na wlocie `a`: wiersz dla każdego innego wylotu skrzyżowania. */
function junctionBoard(world: World, all: readonly Approach[], a: Approach, i: number, j: number, y: number): Board | null {
  // Jazda do węzła: kierunek −d; prawa strona tego kierunku to (−(−dz), −dx) = (dz, −dx).
  const tx = -a.dx;
  const tz = -a.dz;
  const rx = -tz;
  const rz = tx;
  const rows: Row[] = [];
  for (const b of all) {
    if (b === a || (b.kind === 'ramp' && b.inbound)) continue;
    const e = b.edge;
    const atNode = Number.isFinite(e.a.i) && e.a.i === i && e.a.j === j;
    const far = atNode ? e.b : e.a;
    const name = e.ramp ? world.settlements.townName(...farOfRamp(e)) : Number.isFinite(far.i) ? world.settlements.townName(far.i, far.j) : '';
    const label = e.ramp ? roadLabel(world.seed, e.ramp.highway) : roadLabel(world.seed, e);
    const fwd = b.dx * tx + b.dz * tz;
    const side = b.dx * rx + b.dz * rz;
    const arrow = fwd > 0.8 ? '↑' : fwd > 0.2 ? (side > 0 ? '↗' : '↖') : side > 0 ? '→' : '←';
    rows.push({ arrow, badge: label.text, highway: label.kind === 'highway' || e.kind === 'ramp', name });
  }
  if (rows.length === 0) return null;
  // Kolejność jak na tablicy: najpierw na wprost, potem w lewo, potem w prawo.
  const order = ['↑', '↖', '←', '↗', '→'];
  rows.sort((p, q) => order.indexOf(p.arrow) - order.indexOf(q.arrow));
  // Tablica po prawej stronie jazdy (strona −n wlotu), BEFORE m przed placem.
  const nx = -a.dz;
  const nz = a.dx;
  const s = a.extent + BEFORE;
  const n = world.roads.grid.node(i, j);
  return {
    key: `${i},${j}#${a.edge.id}`,
    x: n.x + a.dx * s - nx * (a.half + 2.2),
    y,
    z: n.z + a.dz * s - nz * (a.half + 2.2),
    fx: a.dx,
    fz: a.dz,
    rows: rows.slice(0, 4),
    green: false,
    lift: 2.2,
  };
}

/** Wjazd na autostradę prowadzi do miejscowości na końcu autostrady w kierunku jazdy. */
function farOfRamp(e: RoadEdge): [number, number] {
  const info = e.ramp!;
  const far = info.highwayDir === 1 ? info.highway.b : info.highway.a;
  return [far.i, far.j];
}

function boardTexture(board: Board): THREE.Texture {
  const w = 720;
  const rowH = 124;
  const h = 60 + board.rows.length * rowH;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = board.green ? '#1f7a3d' : '#1c4f9c';
  ctx.fillRect(0, 0, w, h);
  ctx.strokeStyle = '#f4f4ef';
  ctx.lineWidth = 8;
  ctx.strokeRect(10, 10, w - 20, h - 20);
  board.rows.forEach((r, k) => {
    const top = 30 + k * rowH;
    const mid = top + rowH / 2;
    // Wiersz autostrady na niebieskiej tablicy i wiersz zwykłej drogi na zielonej mają własne tło.
    if (r.highway !== board.green) {
      ctx.fillStyle = r.highway ? '#1f7a3d' : '#1c4f9c';
      ctx.fillRect(18, top + 4, w - 36, rowH - 8);
    }
    ctx.fillStyle = '#f4f4ef';
    ctx.textBaseline = 'middle';
    let x = 36;
    if (r.arrow) {
      ctx.font = '700 84px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(r.arrow, 70, mid);
      x = 130;
    }
    if (r.badge) {
      ctx.font = '700 46px system-ui, sans-serif';
      const bw = ctx.measureText(r.badge).width + 24;
      ctx.fillStyle = r.highway ? '#c8402b' : '#d23c3c';
      ctx.fillRect(x, mid - 32, bw, 64);
      ctx.fillStyle = '#f4f4ef';
      ctx.textAlign = 'left';
      ctx.fillText(r.badge, x + 12, mid + 2);
      x += bw + 20;
    }
    let right = w - 30;
    if (r.dist) {
      ctx.font = '600 52px system-ui, sans-serif';
      ctx.textAlign = 'right';
      ctx.fillStyle = '#f4f4ef';
      ctx.fillText(r.dist, right, mid + 2);
      right -= ctx.measureText(r.dist).width + 24;
    }
    let size = 60;
    ctx.font = `600 ${size}px system-ui, sans-serif`;
    while (ctx.measureText(r.name).width > right - x && size > 28) {
      size -= 4;
      ctx.font = `600 ${size}px system-ui, sans-serif`;
    }
    ctx.textAlign = 'left';
    ctx.fillStyle = '#f4f4ef';
    ctx.fillText(r.name, x, mid + 2);
  });
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}
