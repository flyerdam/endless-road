import * as THREE from 'three';
import { REGION_SIZE } from '../world/constants';
import { placeSigns, type PlaceSign } from '../world/settlements';
import type { World } from '../world/world';

/** Tablice dalej niż tyle metrów od auta są zwalniane. */
const RADIUS = 700;

interface Active {
  sign: PlaceSign;
  object: THREE.Object3D;
  texture: THREE.Texture;
}

/**
 * Tablice z nazwami miejscowości (biała tablica, czarna ramka, jak D-42).
 * Napis wymaga tekstury, więc tworzymy je na wątku głównym, tylko dla
 * kilku tablic w pobliżu auta.
 */
export class PlaceSignLayer {
  readonly group = new THREE.Group();
  private readonly active = new Map<string, Active>();
  private readonly post = new THREE.MeshLambertMaterial({ color: '#8d9296', flatShading: true });
  private readonly back = new THREE.MeshLambertMaterial({ color: '#b9bec2', flatShading: true });
  private readonly postGeo = new THREE.BoxGeometry(0.1, 2.6, 0.1);
  private readonly boardGeo = new THREE.PlaneGeometry(2.8, 1.05);
  private lastScan = -Infinity;

  /** Usuwa wszystkie tablice (zmiana świata). */
  clear(): void {
    for (const a of this.active.values()) this.dispose(a);
    this.active.clear();
    this.lastScan = -Infinity;
  }

  update(world: World, x: number, z: number, ox: number, oz: number, now: number): void {
    if (now - this.lastScan > 500) {
      this.lastScan = now;
      this.scan(world, x, z);
    }
    for (const a of this.active.values()) a.object.position.set(a.sign.x - ox, a.sign.y, a.sign.z - oz);
  }

  private scan(world: World, x: number, z: number) {
    const wanted = new Map<string, PlaceSign>();
    const I = Math.floor(x / REGION_SIZE);
    const J = Math.floor(z / REGION_SIZE);
    for (const s of world.settlements.around(I, J)) {
      if (s.kind !== 'town' && s.kind !== 'village') continue;
      if (x < s.minX - RADIUS || x > s.maxX + RADIUS || z < s.minZ - RADIUS || z > s.maxZ + RADIUS) continue;
      for (const sign of placeSigns(s)) {
        const dx = sign.x - x;
        const dz = sign.z - z;
        if (dx * dx + dz * dz < RADIUS * RADIUS) wanted.set(sign.key, sign);
      }
    }
    for (const [key, a] of this.active) {
      if (!wanted.has(key)) {
        this.dispose(a);
        this.active.delete(key);
      }
    }
    for (const [key, sign] of wanted) if (!this.active.has(key)) this.active.set(key, this.create(sign));
  }

  private create(sign: PlaceSign): Active {
    const texture = nameTexture(sign.name);
    const object = new THREE.Group();
    // Tablica patrzy na nadjeżdżających, czyli przeciwnie do kierunku ruchu.
    object.rotation.y = Math.atan2(-sign.fx, -sign.fz);
    for (const px of [-1.1, 1.1]) {
      const post = new THREE.Mesh(this.postGeo, this.post);
      post.position.set(px, 1.3, 0);
      object.add(post);
    }
    const front = new THREE.Mesh(this.boardGeo, new THREE.MeshBasicMaterial({ map: texture }));
    front.position.set(0, 2.1, 0.06);
    object.add(front);
    const back = new THREE.Mesh(this.boardGeo, this.back);
    back.position.set(0, 2.1, 0.04);
    back.rotation.y = Math.PI;
    object.add(back);
    this.group.add(object);
    return { sign, object, texture };
  }

  private dispose(a: Active) {
    this.group.remove(a.object);
    a.texture.dispose();
    a.object.traverse((c) => {
      if (c instanceof THREE.Mesh && c.material instanceof THREE.MeshBasicMaterial) c.material.dispose();
    });
  }
}

function nameTexture(name: string): THREE.Texture {
  const w = 512;
  const h = 192;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#f4f4ef';
  ctx.fillRect(0, 0, w, h);
  ctx.strokeStyle = '#151515';
  ctx.lineWidth = 12;
  ctx.strokeRect(14, 14, w - 28, h - 28);
  let size = 84;
  ctx.font = `700 ${size}px system-ui, sans-serif`;
  while (ctx.measureText(name).width > w - 70 && size > 30) {
    size -= 4;
    ctx.font = `700 ${size}px system-ui, sans-serif`;
  }
  ctx.fillStyle = '#151515';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(name, w / 2, h / 2 + 4);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}
