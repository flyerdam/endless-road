import * as THREE from 'three';
import { REGION_SIZE } from '../world/constants';
import { junctionShape, type Approach } from '../world/junctionGeometry';
import { roadLabel } from '../world/roadNames';
import type { World } from '../world/world';

/** Drogowskazy dalej niż tyle metrów od auta są zwalniane. */
const RADIUS = 600;
/** Odległość drogowskazu od końca placu skrzyżowania (m). */
const BEFORE = 70;

interface Board {
  key: string;
  x: number;
  y: number;
  z: number;
  /** Kierunek, z którego nadjeżdżają kierowcy (jednostkowy, od węzła w głąb wlotu). */
  fx: number;
  fz: number;
  rows: { arrow: string; badge: string; highway: boolean; name: string }[];
}

interface Active {
  board: Board;
  object: THREE.Object3D;
  texture: THREE.Texture;
  geometry: THREE.PlaneGeometry;
}

/**
 * Drogowskazy kierunkowe przed skrzyżowaniami (jak tablice E-1/E-2):
 * strzałka, numer drogi i miejscowość, do której prowadzi każdy wylot.
 * Napisy wymagają tekstur, więc tablice powstają na wątku głównym, tylko
 * w pobliżu auta.
 */
export class DirectionSignLayer {
  readonly group = new THREE.Group();
  private readonly active = new Map<string, Active>();
  private readonly post = new THREE.MeshLambertMaterial({ color: '#8d9296', flatShading: true });
  private readonly back = new THREE.MeshLambertMaterial({ color: '#9aa1a6', flatShading: true, side: THREE.DoubleSide });
  private readonly postGeo = new THREE.BoxGeometry(0.12, 3.4, 0.12);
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
    const I = Math.floor(x / REGION_SIZE);
    const J = Math.floor(z / REGION_SIZE);
    for (let j = J - 1; j <= J + 1; j++) {
      for (let i = I - 1; i <= I + 1; i++) {
        const n = world.roads.grid.node(i, j);
        if ((n.x - x) * (n.x - x) + (n.z - z) * (n.z - z) > (RADIUS + 200) * (RADIUS + 200)) continue;
        const shape = junctionShape(world.roads, i, j);
        if (!shape || shape.approaches.length < 3) continue;
        for (const a of shape.approaches) {
          if (!a.inbound || a.kind === 'ramp') continue;
          const board = boardFor(world, shape.approaches, a, i, j, shape.y);
          if (!board) continue;
          const dx = board.x - x;
          const dz = board.z - z;
          if (dx * dx + dz * dz < RADIUS * RADIUS) wanted.set(board.key, board);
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
    const height = 0.3 + board.rows.length * 0.62;
    const geometry = new THREE.PlaneGeometry(3.6, height);
    const object = new THREE.Group();
    object.rotation.y = Math.atan2(board.fx, board.fz);
    for (const px of [-1.4, 1.4]) {
      const post = new THREE.Mesh(this.postGeo, this.post);
      post.position.set(px, 1.7, 0);
      object.add(post);
    }
    const front = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ map: texture }));
    front.position.set(0, 2.2 + height / 2, 0.08);
    object.add(front);
    const back = new THREE.Mesh(geometry, this.back);
    back.position.set(0, 2.2 + height / 2, 0.05);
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

/** Drogowskaz na wlocie `a`: wiersz dla każdego innego wylotu skrzyżowania. */
function boardFor(world: World, all: readonly Approach[], a: Approach, i: number, j: number, y: number): Board | null {
  // Jazda do węzła: kierunek −d; prawa strona tego kierunku to (−(−dz), −dx) = (dz, −dx).
  const tx = -a.dx;
  const tz = -a.dz;
  const rx = -tz;
  const rz = tx;
  const rows: Board['rows'] = [];
  for (const b of all) {
    if (b === a || (b.kind === 'ramp' && b.inbound)) continue;
    const e = b.edge;
    const atNode = Number.isFinite(e.a.i) && e.a.i === i && e.a.j === j;
    const far = atNode ? e.b : e.a;
    const name = Number.isFinite(far.i) ? world.settlements.townName(far.i, far.j) : '';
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
  };
}

function boardTexture(board: Board): THREE.Texture {
  const w = 720;
  const rowH = 124;
  const h = 60 + board.rows.length * rowH;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#1c4f9c';
  ctx.fillRect(0, 0, w, h);
  ctx.strokeStyle = '#f4f4ef';
  ctx.lineWidth = 8;
  ctx.strokeRect(10, 10, w - 20, h - 20);
  board.rows.forEach((r, k) => {
    const top = 30 + k * rowH;
    if (r.highway) {
      ctx.fillStyle = '#1f7a3d';
      ctx.fillRect(18, top + 4, w - 36, rowH - 8);
    }
    ctx.fillStyle = '#f4f4ef';
    ctx.textBaseline = 'middle';
    ctx.font = '700 84px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(r.arrow, 70, top + rowH / 2);
    let x = 130;
    if (r.badge) {
      ctx.font = '700 46px system-ui, sans-serif';
      const bw = ctx.measureText(r.badge).width + 24;
      ctx.fillStyle = r.highway ? '#c8402b' : '#d23c3c';
      ctx.fillRect(x, top + rowH / 2 - 32, bw, 64);
      ctx.fillStyle = '#f4f4ef';
      ctx.textAlign = 'left';
      ctx.fillText(r.badge, x + 12, top + rowH / 2 + 2);
      x += bw + 20;
    }
    let size = 60;
    ctx.font = `600 ${size}px system-ui, sans-serif`;
    while (ctx.measureText(r.name).width > w - x - 30 && size > 28) {
      size -= 4;
      ctx.font = `600 ${size}px system-ui, sans-serif`;
    }
    ctx.textAlign = 'left';
    ctx.fillStyle = '#f4f4ef';
    ctx.fillText(r.name, x, top + rowH / 2 + 2);
  });
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}
