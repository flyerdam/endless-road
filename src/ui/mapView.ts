import type { Discovery } from '../save';
import { REGION_SIZE } from '../world/constants';
import { EDGE_REACH } from '../world/regions';
import type { World } from '../world/world';

const ROAD_COLOR = { highway: '#e0702c', national: '#e3b23c', regional: '#7d7f84' } as const;
const ROAD_WIDTH = { highway: 3.2, national: 2.2, regional: 1.3 } as const;

export type MapMode = 'off' | 'mini' | 'full';

const MINI_SIZE = 360;
/** Ile regionów w każdą stronę widać na małej mapie i na kolejnych przybliżeniach pełnej. */
const MINI_RADIUS = 2;
const FULL_ZOOM = [1.5, 2.5, 3.5];

/**
 * Mapa 2D z tych samych danych co świat 3D: drogi, miasteczka, okoliczne
 * wsie i zakłady oraz odkryte miejsca. Klawisz M: mała → pełnoekranowa → wyłączona.
 * Na pełnej mapie kółko myszy zmienia przybliżenie.
 */
export class MapView {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private mode: MapMode = 'off';
  private zoom = 1;
  private dpr = 1;

  constructor(parent: HTMLElement) {
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'map';
    this.canvas.hidden = true;
    this.ctx = this.canvas.getContext('2d')!;
    parent.appendChild(this.canvas);
    this.canvas.addEventListener(
      'wheel',
      (e) => {
        if (this.mode !== 'full') return;
        e.preventDefault();
        this.zoom = Math.max(0, Math.min(FULL_ZOOM.length - 1, this.zoom + (e.deltaY > 0 ? 1 : -1)));
      },
      { passive: false },
    );
    // Dotyk: stuknięcie w pełną mapę zmienia przybliżenie po kolei.
    this.canvas.addEventListener('pointerup', (e) => {
      if (this.mode !== 'full' || e.pointerType === 'mouse') return;
      this.zoom = (this.zoom + 1) % FULL_ZOOM.length;
    });
    window.addEventListener('resize', () => this.layout());
  }

  get isVisible(): boolean {
    return this.mode !== 'off';
  }

  get currentMode(): MapMode {
    return this.mode;
  }

  toggle(): void {
    this.setMode(this.mode === 'off' ? 'mini' : this.mode === 'mini' ? 'full' : 'off');
  }

  setMode(mode: MapMode): void {
    this.mode = mode;
    this.canvas.hidden = mode === 'off';
    this.canvas.classList.toggle('full', mode === 'full');
    this.layout();
  }

  private layout() {
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    // Rozmiar z CSS (na telefonie mała mapa jest mniejsza), zapas na ukrytą mapę.
    const box = this.canvas.getBoundingClientRect();
    const w = box.width > 0 ? box.width : this.mode === 'full' ? window.innerWidth : Math.min(MINI_SIZE, window.innerWidth - 32);
    const h = box.height > 0 ? box.height : this.mode === 'full' ? window.innerHeight : w;
    this.canvas.width = Math.round(w * this.dpr);
    this.canvas.height = Math.round(h * this.dpr);
  }

  /** (wx, wz): pozycja w świecie, (fx, fz): kierunek jazdy. */
  render(world: World, wx: number, wz: number, fx: number, fz: number, discovered: readonly Discovery[] = []): void {
    if (this.mode === 'off') return;
    const ctx = this.ctx;
    const W = this.canvas.width / this.dpr;
    const H = this.canvas.height / this.dpr;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    const full = this.mode === 'full';
    const radius = full ? FULL_ZOOM[this.zoom]! : MINI_RADIUS;
    const scale = Math.min(W, H) / ((radius * 2 + 1) * REGION_SIZE);
    const toX = (x: number) => W / 2 + (x - wx) * scale;
    const toY = (z: number) => H / 2 + (z - wz) * scale;

    ctx.fillStyle = '#dfe7d6';
    ctx.fillRect(0, 0, W, H);

    const I = Math.floor(wx / REGION_SIZE);
    const J = Math.floor(wz / REGION_SIZE);
    // Na szerokim ekranie widać więcej regionów w poziomie; limit chroni przed długim liczeniem dróg.
    const R = Math.min(6, Math.ceil((radius * Math.max(W, H)) / Math.min(W, H)) + 1);

    // Drogi sieci.
    const edges = world.roads.edgesAround(I, J, R + EDGE_REACH);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const pass of ['regional', 'national', 'highway'] as const) {
      for (const e of edges) {
        if (e.kind !== pass) continue;
        ctx.strokeStyle = ROAD_COLOR[pass];
        ctx.lineWidth = ROAD_WIDTH[pass];
        ctx.beginPath();
        ctx.moveTo(toX(e.xs[0]!), toY(e.zs[0]!));
        for (let k = 8; k < e.count; k += 8) ctx.lineTo(toX(e.xs[k]!), toY(e.zs[k]!));
        ctx.lineTo(toX(e.xs[e.count - 1]!), toY(e.zs[e.count - 1]!));
        ctx.stroke();
      }
    }

    // Okoliczne osady (te same, które i tak liczy HUD): ulice, wsie, zakłady.
    const near = world.settlements.around(I, J);
    ctx.strokeStyle = '#a3a5a8';
    ctx.lineWidth = 1;
    for (const st of near.flatMap((x) => x.streets)) {
      // Drogi gruntowe przerywaną brązową linią.
      ctx.strokeStyle = st.surface === 'dirt' ? '#a07a4e' : '#a3a5a8';
      ctx.setLineDash(st.surface === 'dirt' ? [3, 3] : []);
      ctx.beginPath();
      ctx.moveTo(toX(st.xs[0]!), toY(st.zs[0]!));
      for (let k = 6; k < st.count; k += 6) ctx.lineTo(toX(st.xs[k]!), toY(st.zs[k]!));
      ctx.lineTo(toX(st.xs[st.count - 1]!), toY(st.zs[st.count - 1]!));
      ctx.stroke();
    }
    // Trasy terenowe okolicznych regionów (te same, które i tak liczy streaming wokół auta).
    // Magistrala przechodzi przez kilka regionów: rysujemy ją raz.
    ctx.strokeStyle = '#a07a4e';
    ctx.setLineDash([3, 3]);
    const drawn = new Set<string>();
    for (let j = J - 1; j <= J + 1; j++) {
      for (let i = I - 1; i <= I + 1; i++) {
        for (const t of world.trails.cell(i, j)) {
          if (drawn.has(t.id)) continue;
          drawn.add(t.id);
          ctx.beginPath();
          ctx.moveTo(toX(t.xs[0]!), toY(t.zs[0]!));
          for (let k = 6; k < t.count; k += 6) ctx.lineTo(toX(t.xs[k]!), toY(t.zs[k]!));
          ctx.lineTo(toX(t.xs[t.count - 1]!), toY(t.zs[t.count - 1]!));
          ctx.stroke();
        }
      }
    }
    ctx.setLineDash([]);
    ctx.textAlign = 'center';
    for (const st of near) {
      const x = toX(st.x);
      const y = toY(st.z);
      if (st.kind === 'factory') {
        ctx.fillStyle = '#6d5a8a';
        ctx.fillRect(x - 3, y - 3, 6, 6);
      } else if (st.kind === 'cabin' || st.kind === 'lodge' || st.kind === 'cottages') {
        // Miejsca do odkrycia: domek (trójkąt) w kolorze lasu albo jeziora.
        ctx.fillStyle = st.kind === 'cottages' ? '#3f7fa8' : '#4f6a3a';
        ctx.beginPath();
        ctx.moveTo(x, y - 4);
        ctx.lineTo(x + 4, y + 3);
        ctx.lineTo(x - 4, y + 3);
        ctx.closePath();
        ctx.fill();
      } else if (st.kind === 'village') {
        ctx.fillStyle = 'rgba(204, 140, 110, 0.3)';
        ctx.beginPath();
        ctx.arc(x, y, Math.max(3, st.radius * scale), 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#3a4248';
        ctx.font = '10px system-ui, sans-serif';
        ctx.fillText(st.name, x, y - Math.max(5, st.radius * scale) - 3);
      }
    }

    // Miasteczka w węzłach: kropka i nazwa (tania, bez budowania ulic).
    for (let j = J - R; j <= J + R; j++) {
      for (let i = I - R; i <= I + R; i++) {
        const n = world.roads.grid.node(i, j);
        const x = toX(n.x);
        const y = toY(n.z);
        if (x < -40 || x > W + 40 || y < -20 || y > H + 20) continue;
        const tier = world.roads.grid.tier(i, j);
        const big = tier === 'metro' || tier === 'city';
        const r = Math.max(big ? 5 : 3, world.settlements.townRadius(i, j) * scale);
        ctx.fillStyle = big ? 'rgba(190, 96, 70, 0.55)' : 'rgba(204, 120, 92, 0.4)';
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#2f3a40';
        ctx.font = tier === 'metro' ? '700 14px system-ui, sans-serif' : big ? '600 12px system-ui, sans-serif' : '500 10px system-ui, sans-serif';
        ctx.fillText(world.settlements.townName(i, j), x, y - r - 3);
      }
    }

    // Odkryte miejsca: zielone znaczniki.
    ctx.fillStyle = '#2f8a4c';
    for (const d of discovered) {
      const x = toX(d.x);
      const y = toY(d.z);
      if (x < 0 || x > W || y < 0 || y > H) continue;
      ctx.beginPath();
      ctx.arc(x, y, 3, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.textAlign = 'start';

    // Pojazd: strzałka w kierunku jazdy.
    const cx = W / 2;
    const cy = H / 2;
    const px = -fz;
    const pz = fx;
    ctx.fillStyle = '#d23c3c';
    ctx.beginPath();
    ctx.moveTo(cx + fx * 10, cy + fz * 10);
    ctx.lineTo(cx - fx * 6 + px * 6, cy - fz * 6 + pz * 6);
    ctx.lineTo(cx - fx * 6 - px * 6, cy - fz * 6 - pz * 6);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = 'rgba(20,28,34,0.75)';
    ctx.font = '12px system-ui, sans-serif';
    const km = ((radius * 2 + 1) * REGION_SIZE) / 1000;
    ctx.fillText(full ? `${km.toFixed(0)} km · kółko: przybliżenie · M: zamknij` : `${km.toFixed(0)} km`, 10, H - 10);
  }
}
