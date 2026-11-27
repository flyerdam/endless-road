import type { Rgb } from './terrainColors';

/** Dane siatki gotowe do przekazania z workera (geometria nieindeksowana). */
export interface MeshData {
  positions: Float32Array;
  /** RGB 0–255, atrybut znormalizowany. */
  colors: Uint8Array;
  vertexCount: number;
  /** 255 dla wierzchołków, które nocą świecą (okna, latarnie); tylko gdy build(true). */
  glow?: Uint8Array;
}

/** Narastająca lista trójkątów z kolorem per trójkąt. */
export class MeshBuilder {
  private readonly pos: number[] = [];
  private readonly col: number[] = [];
  private readonly glw: number[] = [];
  private lit = 0;
  private r = 0;
  private g = 0;
  private b = 0;

  color(rgb: Rgb, shade = 1): this {
    this.r = Math.min(255, Math.round(rgb[0] * shade));
    this.g = Math.min(255, Math.round(rgb[1] * shade));
    this.b = Math.min(255, Math.round(rgb[2] * shade));
    return this;
  }

  /** Kolejne wierzchołki świecą nocą (true) albo nie. */
  glow(on: boolean): this {
    this.lit = on ? 255 : 0;
    return this;
  }

  vertex(x: number, y: number, z: number): void {
    this.pos.push(x, y, z);
    this.col.push(this.r, this.g, this.b);
    this.glw.push(this.lit);
  }

  triangle(ax: number, ay: number, az: number, bx: number, by: number, bz: number, cx: number, cy: number, cz: number): void {
    this.vertex(ax, ay, az);
    this.vertex(bx, by, bz);
    this.vertex(cx, cy, cz);
  }

  /** Trójkąt zawsze zwrócony w górę (przeciwnie do wskazówek zegara patrząc z góry). */
  triangleUp(ax: number, ay: number, az: number, bx: number, by: number, bz: number, cx: number, cy: number, cz: number): void {
    const up = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
    if (up >= 0) this.triangle(ax, ay, az, bx, by, bz, cx, cy, cz);
    else this.triangle(ax, ay, az, cx, cy, cz, bx, by, bz);
  }

  /** Czworokąt z wierzchołków p0, p1, p2, p3 (po obwodzie), zwrócony w górę. */
  quadUp(p: readonly [number, number, number][]): void {
    const [a, b, c, d] = p as [[number, number, number], [number, number, number], [number, number, number], [number, number, number]];
    this.triangleUp(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
    this.triangleUp(a[0], a[1], a[2], c[0], c[1], c[2], d[0], d[1], d[2]);
  }

  get vertexCount(): number {
    return this.pos.length / 3;
  }

  /** Czworokąt p0–p3 (po obwodzie) bez wymuszania strony (materiał dwustronny). */
  quad(p: readonly (readonly [number, number, number])[]): void {
    const [a, b, c, d] = p as [[number, number, number], [number, number, number], [number, number, number], [number, number, number]];
    this.triangle(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
    this.triangle(a[0], a[1], a[2], c[0], c[1], c[2], d[0], d[1], d[2]);
  }

  build(withGlow = false): MeshData {
    const data: MeshData = {
      positions: Float32Array.from(this.pos),
      colors: Uint8Array.from(this.col),
      vertexCount: this.pos.length / 3,
    };
    if (withGlow) data.glow = Uint8Array.from(this.glw);
    return data;
  }
}
