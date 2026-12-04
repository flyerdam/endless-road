import { BoundedCache } from '../core/cache';
import { hashN, subSeed, toUnitFloat } from '../core/hash';
import { createFbm2D, type Noise2D } from '../core/noise';
import { Rng } from '../core/prng';
import { factoryName, placeName } from './names';
import { REGION_SIZE } from './constants';
import { MIN_ROAD_Y, type RegionNode, type SettlementTier } from './regions';
import { clampGrade, ROAD_SPECS, sampleHermite, smooth, type RoadEdge, type RoadNetwork } from './roads';
import { JUNCTION_TRIM } from './roadProfile';
import { junctionShape } from './junctionGeometry';
import { planStreets, type MarketKind } from './streetPlan';
import { WATER_LEVEL, type Terrain } from './terrain';

/**
 * Osady i zakłady: miasteczka w węzłach regionów, wsie przy drogach
 * krajowych, zakłady z dojazdem i pojedyncze gospodarstwa. Wszystko wynika
 * z hashy położenia, więc każdy wątek (i każda przeglądarka) liczy to samo.
 * Tu powstaje tylko „plan”: ulice i odcinki dróg, przy których stoją
 * budynki. Same budynki rozstawia buildings.ts.
 */

export type SettlementKind = 'town' | 'village' | 'factory' | 'farm' | 'lodge' | 'cabin' | 'cottages';

/** Działka zabudowań: środek i kierunek „w głąb” (od drogi dojazdowej). */
export interface Lot {
  x: number;
  z: number;
  ux: number;
  uz: number;
}

/**
 * Ogrodzony plac zakładu: środek, kierunek „w głąb” (od bramy), szerokość
 * w poprzek i głębokość. Brama jest pośrodku boku od strony dojazdu.
 */
export interface Yard {
  x: number;
  z: number;
  /** Wysokość płyty placu (koniec dojazdu): teren pod placem jest wyrównany. */
  y: number;
  ux: number;
  uz: number;
  w: number;
  d: number;
}

/** Szerokość bramy zakładu (m). */
export const YARD_GATE = 10;

/** Odcinek drogi [s0, s1], wzdłuż którego po obu stronach stoją budynki. */
export interface Frontage {
  edge: RoadEdge;
  s0: number;
  s1: number;
}

export interface Settlement {
  id: string;
  kind: SettlementKind;
  /** Wielkość miejscowości w węźle sieci (duże miasto, miasto, miasteczko, wieś); null poza węzłami. */
  tier: SettlementTier | null;
  name: string;
  seed: number;
  x: number;
  z: number;
  y: number;
  radius: number;
  frontages: Frontage[];
  streets: RoadEdge[];
  /** Zakład: środek działki i kierunek „w głąb” działki. Gospodarstwo: miejsce zabudowań. */
  lot: Lot | null;
  /** Zakład: ogrodzony plac z bramą (brak, gdy się nie mieści). */
  yard?: Yard;
  /** Zagrody (dom, stodoła, czasem silos) na końcach dojazdów we wsi. */
  homesteads: Lot[];
  /** Rynek (cztery narożniki kwartału bez zwykłej zabudowy) albo null. */
  square: [number, number][] | null;
  /** Parki osiedlowe (kwartały zieleni bez zabudowy). */
  parks: [number, number][][];
  /** Centrum miasta: rodzaj rynku i jego środek (od niego miasto rośnie). */
  market: { kind: MarketKind; x: number; z: number } | null;
  /** Kierunki (jednostkowe) od centrum do stref przemysłowych na obrzeżach. */
  industry: [number, number][];
  /** Obszar, w którym mogą stać budynki tej osady. */
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

/** Punkt na osi drogi w odległości s od początku, z kierunkiem i wysokością jezdni. */
export interface RoadPoint {
  x: number;
  z: number;
  y: number;
  tx: number;
  tz: number;
}

export function pointAt(e: RoadEdge, s: number): RoadPoint {
  let lo = 0;
  let hi = e.count - 1;
  if (s <= 0) hi = 1;
  else if (s >= e.length) lo = e.count - 2;
  else {
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (e.ss[mid]! <= s) lo = mid;
      else hi = mid;
    }
  }
  const span = e.ss[hi]! - e.ss[lo]!;
  const t = span > 0 ? Math.max(0, Math.min(1, (s - e.ss[lo]!) / span)) : 0;
  const dx = e.xs[hi]! - e.xs[lo]!;
  const dz = e.zs[hi]! - e.zs[lo]!;
  const len = Math.sqrt(dx * dx + dz * dz) || 1;
  return {
    x: e.xs[lo]! + dx * t,
    z: e.zs[lo]! + dz * t,
    y: e.ys[lo]! + (e.ys[hi]! - e.ys[lo]!) * t,
    tx: dx / len,
    tz: dz / len,
  };
}

/** Promień miejscowości w węźle według wielkości (od–do, m). */
const TIER_RADIUS: Record<SettlementTier, [number, number]> = {
  metro: [1100, 1600],
  city: [550, 800],
  town: [220, 420],
  village: [110, 200],
};

/** Odstęp ulicy od innych dróg (poza drogą, z której wychodzi), m poza ich krawędzią. */
const STREET_CLEARANCE = 14;
const MIN_STREET = 50;
/** Najmniejszy odstęp wlotów dojazdów na jedną drogę (m wzdłuż niej). */
const ENTRY_GAP = 45;

export class SettlementLayer {
  private readonly seed: number;
  private readonly shape: Noise2D;
  private readonly towns = new BoundedCache<string, Settlement>(128);
  private readonly edgeSettlements = new BoundedCache<string, Settlement[]>(512);
  private readonly windows = new BoundedCache<string, Settlement[]>(32);
  private readonly streetWindows = new BoundedCache<string, RoadEdge[]>(32);
  /**
   * Wloty dojazdów na drogi w trakcie budowy jednej osady albo krawędzi:
   * [droga, s]. Nowy dojazd nie wchodzi na drogę bliżej niż ENTRY_GAP od innego.
   * Lokalne dla jednego wywołania (bez wpływu kolejności budowania na świat).
   */
  private entries: [RoadEdge, number][] = [];

  constructor(
    private readonly terrain: Terrain,
    private readonly roads: RoadNetwork,
    /** Gęstość lasu 0–1 (leśniczówki stoją w lesie, zagrody przy polach). */
    private readonly forestAt: (x: number, z: number) => number = () => 0,
  ) {
    this.seed = subSeed(terrain.seed, 'settlements');
    this.shape = createFbm2D(subSeed(terrain.seed, 'settlements.shape'), { octaves: 2, frequency: 1 / 650 });
  }

  /** Promień miejscowości w węźle (i, j): tani, bez budowania ulic. */
  townRadius(i: number, j: number): number {
    const u = toUnitFloat(hashN(this.seed, i, j, 1));
    const [lo, hi] = TIER_RADIUS[this.roads.grid.tier(i, j)];
    return lo + (hi - lo) * u;
  }

  /** Sama nazwa miasteczka w węźle (i, j): tania, bez budowania ulic (mapa). */
  townName(i: number, j: number): string {
    return placeName(hashN(this.seed, i, j, 3));
  }

  /** Miasteczko w węźle regionu (i, j). */
  town(i: number, j: number): Settlement {
    return this.towns.getOrCreate(`${i},${j}`, () => this.buildTown(i, j));
  }

  /** Wsie, zakłady i gospodarstwa przy drodze sieci. */
  onEdge(e: RoadEdge): Settlement[] {
    return this.edgeSettlements.getOrCreate(e.id, () => this.buildEdgeSettlements(e));
  }

  /** Wszystkie osady, które mogą sięgać regionu (I, J). */
  around(I: number, J: number): Settlement[] {
    return this.windows.getOrCreate(`${I},${J}`, () => {
      const out: Settlement[] = [];
      for (let j = J - 1; j <= J + 1; j++) for (let i = I - 1; i <= I + 1; i++) out.push(this.town(i, j));
      for (const e of this.roads.edgesAround(I, J)) out.push(...this.onEdge(e));
      return out;
    });
  }

  /** Ulice wszystkich osad, które mogą sięgać regionu (I, J). */
  streetsAround(I: number, J: number): RoadEdge[] {
    return this.streetWindows.getOrCreate(`${I},${J}`, () => this.around(I, J).flatMap((s) => s.streets));
  }

  /** Place zakładów, które mogą sięgać regionu (I, J) (wyrównany teren pod nimi). */
  yardsAround(I: number, J: number): Yard[] {
    return this.around(I, J).flatMap((s) => (s.yard ? [s.yard] : []));
  }

  private buildTown(i: number, j: number): Settlement {
    this.entries = [];
    const node = this.roads.grid.node(i, j);
    const tier = this.roads.grid.tier(i, j);
    const radius = this.townRadius(i, j);
    const seed = hashN(this.seed, i, j, 2);
    const rng = new Rng(seed);
    const id = `t${i},${j}`;
    const edges = this.roads.edgesOfNode(i, j);

    // Wzdłuż autostrady nie stoją domy i nie odchodzą od niej ulice.
    const hosts = edges.filter((e) => e.kind !== 'highway' && e.kind !== 'ramp');
    const frontages: Frontage[] = [];
    for (const e of hosts) {
      const fromA = e.a.i === i && e.a.j === j;
      const reach = Math.min(radius, e.length * 0.45);
      if (fromA) frontages.push({ edge: e, s0: e.trimA + 14, s1: reach });
      else frontages.push({ edge: e, s0: e.length - reach, s1: e.trimB - 14 });
    }

    // Oś siatki ulic: wzdłuż najważniejszej drogi przez miejscowość (bez autostrad).
    const rank = { national: 0, regional: 1, highway: 2, ramp: 3, local: 4 } as const;
    const main = [...edges].sort((p, q) => rank[p.kind] - rank[q.kind] || (p.id < q.id ? -1 : 1))[0];
    let ux = 1;
    let uz = 0;
    if (main) {
      const fromA = main.a.i === i && main.a.j === j;
      const far = pointAt(main, fromA ? Math.min(main.length, 150) : Math.max(0, main.length - 150));
      const dx = far.x - node.x;
      const dz = far.z - node.z;
      const len = Math.sqrt(dx * dx + dz * dz) || 1;
      ux = dx / len;
      uz = dz / len;
    }
    const reach = radius * 1.4 + 300;
    const shape = this.roads.junctionRadius(i, j) > 0 ? junctionShape(this.roads, i, j) : null;
    const plan = planStreets({
      id,
      seed,
      x: node.x,
      z: node.z,
      radius,
      tier,
      ux,
      uz,
      roads: this.edgesNear(node.x - reach, node.z - reach, node.x + reach, node.z + reach),
      terrain: this.terrain,
      shape: this.shape,
      // Ulice z placu zaczynają się na jego skraju; na rondzie na krawędzi jezdni okrężnej.
      plaza:
        this.roads.junctionRadius(i, j) > 0
          ? { y: node.y, radius: shape?.roundabout?.outer ?? this.roads.junctionRadius(i, j) * JUNCTION_TRIM }
          : null,
      roundabout: !!shape?.roundabout,
    });
    const streets = plan.streets;
    for (const st of streets) frontages.push({ edge: st, s0: st.trimA + 7, s1: st.trimB - 7 });

    // Wieś w węźle nie ma siatki ulic: domy stoją wzdłuż dróg, a od nich
    // odchodzą polne dojazdy do zagród (bliżej i dalej od centrum).
    const homesteads: Lot[] = [];
    if (tier === 'village') {
      const avoid = this.edgesNear(node.x - radius * 2, node.z - radius * 2, node.x + radius * 2, node.z + radius * 2);
      hosts.forEach((e, n) => {
        const fromA = e.a.i === i && e.a.j === j;
        const lanes = rng.int(1, 3);
        for (let t = 0; t < lanes; t++) {
          const d = (fromA ? e.trimA : e.length - e.trimB) + 40 + rng.float() * radius * 1.4;
          const s = fromA ? d : e.length - d;
          this.addHomestead(`${id}/z${n}.${t}`, e, s, rng, [...avoid, ...streets], streets, homesteads, frontages);
        }
      });
    }

    // Strefy przemysłowe: wycinki obrzeży w stronę wybranych wylotów.
    const industry: [number, number][] = [];
    const sectors = tier === 'metro' ? 2 : tier === 'city' ? 1 : 0;
    const exits = [...edges].sort((p, q) => (p.id < q.id ? -1 : 1));
    for (let k = 0; k < sectors && exits.length; k++) {
      const e = exits[rng.int(0, exits.length - 1)]!;
      const fromA = e.a.i === i && e.a.j === j;
      const far = pointAt(e, fromA ? Math.min(e.length, radius) : Math.max(0, e.length - radius));
      const dx = far.x - node.x;
      const dz = far.z - node.z;
      const len = Math.sqrt(dx * dx + dz * dz) || 1;
      industry.push([dx / len, dz / len]);
    }

    return this.finish({
      id,
      kind: tier === 'village' ? 'village' : 'town',
      tier,
      name: placeName(hashN(this.seed, i, j, 3)),
      seed,
      x: node.x,
      z: node.z,
      y: node.y,
      radius,
      frontages,
      streets,
      lot: null,
      homesteads,
      square: plan.square,
      parks: plan.parks,
      market: tier === 'village' ? null : plan.market,
      industry,
    });
  }

  /** Drogi sieci, które mogą przechodzić przez prostokąt (suma okien regionów). */
  private edgesNear(x0: number, z0: number, x1: number, z1: number): RoadEdge[] {
    const seen = new Map<string, RoadEdge>();
    for (let J = Math.floor(z0 / REGION_SIZE); J <= Math.floor(z1 / REGION_SIZE); J++) {
      for (let I = Math.floor(x0 / REGION_SIZE); I <= Math.floor(x1 / REGION_SIZE); I++) {
        for (const e of this.roads.edgesAround(I, J)) seen.set(e.id, e);
      }
    }
    return [...seen.values()].sort((p, q) => (p.id < q.id ? -1 : 1));
  }

  private buildEdgeSettlements(e: RoadEdge): Settlement[] {
    if (e.kind === 'local' || e.kind === 'ramp') return [];
    this.entries = [];
    const seed = hashN(this.seed, e.a.i, e.a.j, e.b.i, e.b.j);
    const rng = new Rng(seed);
    const out: Settlement[] = [];
    const avoid = this.avoidAlong(e);
    // Za zasięgiem ulic miasta (sięgają do 1,25 promienia wzdłuż dróg wylotowych).
    const sMin = this.townRadius(e.a.i, e.a.j) * 1.3 + 150;
    const sMax = e.length - this.townRadius(e.b.i, e.b.j) * 1.3 - 150;
    /** Zajęte odcinki drogi: [s, promień]. */
    const taken: [number, number][] = [];
    // Nie przy tunelu: zabudowa i wjazdy stałyby w górze nad nim.
    // Ani przy wiadukcie (dom pod estakadą, wjazd z mostu).
    const nearTunnel = (s: number, r: number) => [...(e.tunnels ?? []), ...(e.bridges ?? [])].some(([a, b]) => s + r + 120 > a && s - r - 120 < b);
    const free = (s: number, r: number) => s - r > sMin && s + r < sMax && !nearTunnel(s, r) && taken.every(([t, tr]) => Math.abs(s - t) > r + tr + 150);
    const hw = ROAD_SPECS[e.kind].halfWidth;

    // Wsie: przy drogach krajowych i wojewódzkich, liczba zależna od długości.
    if (e.kind === 'national' || e.kind === 'regional') {
      const roll = rng.float() * (e.length / 4000);
      const count = roll < 0.3 ? 0 : roll < 0.8 ? 1 : roll < 1.4 ? 2 : 3;
      for (let v = 0; v < count; v++) {
        const r = rng.range(110, 230);
        const s = rng.range(sMin + r, Math.max(sMin + r, sMax - r));
        const vSeed = rng.nextUint32();
        if (!free(s, r)) continue;
        taken.push([s, r]);
        const p = pointAt(e, s);
        const id = `v${e.id}/${v}`;
        const vr = new Rng(vSeed);
        const streets: RoadEdge[] = [];
        const homesteads: Lot[] = [];
        const extra: Frontage[] = [];
        // Wieś rośnie wzdłuż drogi; od niej odchodzą dojazdy do zagród przy polach.
        const nStreets = vr.int(1, 3);
        for (let t = 0; t < nStreets; t++) {
          this.addHomestead(`${id}/s${t}`, e, s + vr.range(-0.9, 0.9) * r, vr, [...avoid, ...streets], streets, homesteads, extra);
        }
        out.push(
          this.finish({
            id,
            kind: 'village',
            tier: null,
            name: placeName(vSeed),
            seed: vSeed,
            x: p.x,
            z: p.z,
            y: p.y,
            radius: r,
            frontages: [{ edge: e, s0: s - r, s1: s + r }, ...extra],
            streets,
            lot: null,
            homesteads,
            square: null,
            parks: [],
            market: null,
            industry: [],
          }),
        );
      }
    }

    // Zakłady z drogą dojazdową i działką: pojedyncze przy drodze, a przy
    // miastach całe strefy przemysłowe na wylotach.
    const spots: number[] = [];
    if (e.kind !== 'highway' && rng.chance(0.35)) spots.push(rng.range(sMin, Math.max(sMin, sMax)));
    for (const [end, sign] of e.kind === 'highway' ? [] : [
      [e.a, 1],
      [e.b, -1],
    ] as const) {
      const tier = this.roads.grid.tier(end.i, end.j);
      const n = tier === 'metro' ? rng.int(2, 4) : tier === 'city' ? rng.int(0, 2) : 0;
      const r0 = this.townRadius(end.i, end.j);
      for (let k = 0; k < n; k++) {
        const d = r0 + rng.range(160, 800);
        spots.push(sign > 0 ? d : e.length - d);
      }
    }
    spots.forEach((s, idx) => {
      const side = rng.chance(0.5) ? 1 : -1;
      const fSeed = rng.nextUint32();
      const driveLength = rng.range(60, 100);
      const lotDepth = 45;
      if (!free(s, 80)) return;
      const id = `f${e.id}/${idx}`;
      const drive = this.buildStreet(id, e, s, side, driveLength, 0, avoid, fSeed, lotDepth * 2 + 10);
      if (!drive) return;
      taken.push([s, 80]);
      const end = pointAt(drive, drive.length);
      const lx = end.x + end.tx * lotDepth;
      const lz = end.z + end.tz * lotDepth;
      // Plac zakładu: brama tuż za końcem dojazdu; węższy, jeśli szeroki wchodziłby na inne drogi albo do wody.
      let yard: Yard | undefined;
      for (const w of [rng.range(96, 124), 76]) {
        const d = lotDepth * 2 - 6;
        const ok = [-0.5, 0, 0.5].every((a) =>
          [-0.5, 0, 0.5].every((c) => {
            const x = lx + -end.tz * a * w + end.tx * c * d;
            const z = lz + end.tx * a * w + end.tz * c * d;
            return this.terrain.heightAt(x, z) > WATER_LEVEL + 1 && !tooClose(avoid, x, z, 4);
          }),
        );
        if (ok) {
          yard = { x: lx, z: lz, y: end.y, ux: end.tx, uz: end.tz, w, d };
          break;
        }
      }
      out.push(
        this.finish({
          id,
          kind: 'factory',
          tier: null,
          name: factoryName(fSeed),
          seed: fSeed,
          x: lx,
          z: lz,
          y: end.y,
          radius: 80,
          frontages: [],
          streets: [drive],
          lot: { x: lx, z: lz, ux: end.tx, uz: end.tz },
          ...(yard ? { yard } : {}),
          homesteads: [],
          square: null,
          parks: [],
          market: null,
          industry: [],
        }),
      );
    });

    // Gospodarstwa: tam, gdzie jest otwarta przestrzeń (pola), zabudowania
    // stoją kawałek od drogi, z polnym dojazdem.
    if (e.kind === 'national' || e.kind === 'regional') {
      const count = rng.int(0, 4);
      for (let f = 0; f < count; f++) {
        const s = rng.range(sMin, Math.max(sMin, sMax));
        const side = rng.chance(0.5) ? 1 : -1;
        const fSeed = rng.nextUint32();
        const lane = rng.range(50, 170);
        if (!free(s, 50)) continue;
        const p = pointAt(e, s);
        // Prawa normalna osi to (−tz, tx).
        const ux = -p.tz * side;
        const uz = p.tx * side;
        // Przyczyna: wokół zagrody są pola, nie las.
        const fx = p.x + ux * (hw + lane);
        const fz = p.z + uz * (hw + lane);
        if (this.forestAt(fx, fz) > 0.3) continue;
        const id = `g${e.id}/${f}`;
        const drive = this.buildStreet(id, e, s, side, lane, rng.range(-0.25, 0.25), avoid, fSeed, 40, 'dirt');
        let lot: Lot;
        let y = p.y;
        if (drive) {
          const end = pointAt(drive, drive.length);
          lot = { x: end.x + end.tx * 20, z: end.z + end.tz * 20, ux: end.tx, uz: end.tz };
          y = end.y;
        } else {
          const off = hw + 30;
          lot = { x: p.x + ux * off, z: p.z + uz * off, ux, uz };
        }
        if (this.terrain.heightAt(lot.x, lot.z) < WATER_LEVEL + 1.5) continue;
        taken.push([s, 50]);
        out.push(
          this.finish({
            id,
            kind: 'farm',
            tier: null,
            name: '',
            seed: fSeed,
            x: lot.x,
            z: lot.z,
            y,
            radius: 40,
            frontages: [],
            streets: drive ? [drive] : [],
            lot,
            homesteads: [],
            square: null,
            parks: [],
            market: null,
            industry: [],
          }),
        );
      }
    }

    // Leśniczówki: w głębi lasu, przy drodze przez las, z leśnym dojazdem.
    if (e.kind !== 'highway') {
      const tries = Math.min(4, Math.floor(e.length / 1500));
      for (let f = 0; f < tries; f++) {
        const s = rng.range(sMin, Math.max(sMin, sMax));
        const side = rng.chance(0.5) ? 1 : -1;
        const lSeed = rng.nextUint32();
        const lane = rng.range(70, 150);
        if (!rng.chance(0.5) || !free(s, 60)) continue;
        const p = pointAt(e, s);
        const ux = -p.tz * side;
        const uz = p.tx * side;
        const deep = [0.3, 0.7, 1.1].every((t) => this.forestAt(p.x + ux * (hw + lane * t), p.z + uz * (hw + lane * t)) > 0.55);
        if (!deep) continue;
        const id = `l${e.id}/${f}`;
        const drive = this.buildStreet(id, e, s, side, lane, rng.range(-0.3, 0.3), avoid, lSeed, 30, 'dirt');
        if (!drive) continue;
        taken.push([s, 60]);
        const end = pointAt(drive, drive.length);
        const lot = { x: end.x + end.tx * 16, z: end.z + end.tz * 16, ux: end.tx, uz: end.tz };
        out.push(
          this.finish({
            id,
            kind: 'lodge',
            tier: null,
            name: placeName(lSeed),
            seed: lSeed,
            x: lot.x,
            z: lot.z,
            y: end.y,
            radius: 34,
            frontages: [],
            streets: [drive],
            lot,
            homesteads: [],
            square: null,
            parks: [],
            market: null,
            industry: [],
          }),
        );
      }
    }

    // Miejsca do odkrywania poza zwykłymi drogami: dojazdy gruntowe tylko od
    // dróg krajowych i wojewódzkich (nigdy od autostrady).
    if (e.kind === 'national' || e.kind === 'regional') {
      // Leśne chatki: na końcu długiego, krętego duktu w głębi lasu.
      const cabins = Math.min(5, Math.floor(e.length / 1200));
      for (let f = 0; f < cabins; f++) {
        const s = rng.range(sMin, Math.max(sMin, sMax));
        const side = rng.chance(0.5) ? 1 : -1;
        const cSeed = rng.nextUint32();
        const lane = rng.range(180, 420);
        const skew = rng.range(-0.45, 0.45);
        if (!free(s, 60)) continue;
        const p = pointAt(e, s);
        const ux = -p.tz * side;
        const uz = p.tx * side;
        // Przyczyna: chatka stoi tam, gdzie las ciągnie się daleko od drogi.
        if (![0.25, 0.5, 0.75, 1].every((t) => this.forestAt(p.x + ux * (hw + lane * t), p.z + uz * (hw + lane * t)) > 0.5)) continue;
        const id = `c${e.id}/${f}`;
        const drive = this.buildStreet(id, e, s, side, lane, skew, avoid, cSeed, 24, 'dirt');
        if (!drive || drive.length < lane * 0.8) continue;
        taken.push([s, 60]);
        const end = pointAt(drive, drive.length);
        const lot = { x: end.x + end.tx * 12, z: end.z + end.tz * 12, ux: end.tx, uz: end.tz };
        out.push(
          this.finish({
            id,
            kind: 'cabin',
            tier: null,
            name: placeName(cSeed),
            seed: cSeed,
            x: lot.x,
            z: lot.z,
            y: end.y,
            radius: 26,
            frontages: [],
            streets: [drive],
            lot,
            homesteads: [],
            square: null,
            parks: [],
            market: null,
            industry: [],
          }),
        );
      }

      // Domki letniskowe: gdzie niedaleko drogi jest jezioro, polna droga prowadzi
      // na brzeg, a tam stoi kilka domków i pomost.
      const lakes = Math.min(6, Math.floor(e.length / 900));
      for (let f = 0; f < lakes; f++) {
        const s = rng.range(sMin, Math.max(sMin, sMax));
        const side = rng.chance(0.5) ? 1 : -1;
        const kSeed = rng.nextUint32();
        const skew = rng.range(-0.15, 0.15);
        if (!free(s, 70)) continue;
        const p = pointAt(e, s);
        const ux = -p.tz * side;
        const uz = p.tx * side;
        let lake = -1;
        for (let d = 50; d <= 420; d += 15) {
          if (this.terrain.heightAt(p.x + ux * (hw + d), p.z + uz * (hw + d)) < WATER_LEVEL - 0.3) {
            lake = d;
            break;
          }
        }
        if (lake < 0) continue;
        const id = `k${e.id}/${f}`;
        // Dojazd kończy się sam tuż przed wodą (buildStreet ucina go na brzegu).
        const drive = this.buildStreet(id, e, s, side, lake + 20, skew, avoid, kSeed, 0, 'dirt');
        if (!drive) continue;
        const end = pointAt(drive, drive.length);
        let shore = -1;
        for (let d = 2; d <= 60; d += 2) {
          if (this.terrain.heightAt(end.x + end.tx * d, end.z + end.tz * d) < WATER_LEVEL) {
            shore = d;
            break;
          }
        }
        if (shore < 0) continue;
        taken.push([s, 70]);
        out.push(
          this.finish({
            id,
            kind: 'cottages',
            tier: null,
            name: placeName(kSeed),
            seed: kSeed,
            x: end.x + end.tx * shore * 0.5,
            z: end.z + end.tz * shore * 0.5,
            y: end.y,
            radius: 55,
            frontages: [],
            streets: [drive],
            lot: { x: end.x, z: end.z, ux: end.tx, uz: end.tz },
            homesteads: [],
            square: null,
            parks: [],
            market: null,
            industry: [],
          }),
        );
      }
    }
    return out;
  }

  /**
   * Polny dojazd od drogi `host` (punkt s, losowa strona) do zagrody przy
   * polach. Dojazd i zagroda trafiają do list osady; przy dojeździe może stać
   * kilka domów. Nie powstaje w lesie ani tam, gdzie dojazd się nie mieści.
   */
  private addHomestead(id: string, host: RoadEdge, s: number, rng: Rng, avoid: RoadEdge[], streets: RoadEdge[], homesteads: Lot[], frontages: Frontage[]): void {
    const side = rng.chance(0.5) ? 1 : -1;
    const length = rng.range(70, 200);
    const skew = rng.range(-0.3, 0.3);
    const seed = rng.nextUint32();
    const withHouses = rng.chance(0.5);
    const p = pointAt(host, s);
    const hw = ROAD_SPECS[host.kind].halfWidth;
    const ex = p.x - p.tz * side * (hw + length);
    const ez = p.z + p.tx * side * (hw + length);
    if (this.forestAt(ex, ez) > 0.35) return;
    const st = this.buildStreet(id, host, s, side, length, skew, avoid, seed, 36, 'dirt');
    if (!st) return;
    streets.push(st);
    const end = pointAt(st, st.length);
    homesteads.push({ x: end.x + end.tx * 18, z: end.z + end.tz * 18, ux: end.tx, uz: end.tz });
    if (withHouses && st.length > 110) frontages.push({ edge: st, s0: st.trimA + 8, s1: st.length - 45 });
  }

  /** Drogi, od których muszą trzymać się z daleka ulice osad przy krawędzi e. */
  private avoidAlong(e: RoadEdge): RoadEdge[] {
    const seen = new Map<string, RoadEdge>();
    for (const [x, z] of [
      [e.a.x, e.a.z],
      [(e.a.x + e.b.x) / 2, (e.a.z + e.b.z) / 2],
      [e.b.x, e.b.z],
    ]) {
      for (const o of this.roads.edgesAround(Math.floor(x! / REGION_SIZE), Math.floor(z! / REGION_SIZE))) seen.set(o.id, o);
    }
    return [...seen.values()];
  }

  /** Uzupełnia obszar osady na podstawie ulic i odcinków dróg. */
  private finish(s: Omit<Settlement, 'minX' | 'maxX' | 'minZ' | 'maxZ'>): Settlement {
    const m = 70;
    let minX = s.x - s.radius - m;
    let maxX = s.x + s.radius + m;
    let minZ = s.z - s.radius - m;
    let maxZ = s.z + s.radius + m;
    for (const f of s.frontages) {
      for (const sv of [f.s0, (f.s0 + f.s1) / 2, f.s1]) {
        const p = pointAt(f.edge, sv);
        minX = Math.min(minX, p.x - m);
        maxX = Math.max(maxX, p.x + m);
        minZ = Math.min(minZ, p.z - m);
        maxZ = Math.max(maxZ, p.z + m);
      }
    }
    for (const st of s.streets) {
      minX = Math.min(minX, st.minX - m);
      maxX = Math.max(maxX, st.maxX + m);
      minZ = Math.min(minZ, st.minZ - m);
      maxZ = Math.max(maxZ, st.maxZ + m);
    }
    return { ...s, minX, maxX, minZ, maxZ };
  }

  /**
   * Ulica lokalna odchodząca od drogi `host` w punkcie s, w stronę side
   * (+1 w prawo od kierunku a → b). Kończy się wcześniej, jeśli zbliża się
   * do innej drogi albo wody; zbyt krótka nie powstaje (null).
   * endClearance: ile metrów za końcem ulicy też musi być wolne (działka zakładu).
   */
  private buildStreet(
    id: string,
    host: RoadEdge,
    s: number,
    side: number,
    length: number,
    skew: number,
    avoid: RoadEdge[],
    seed: number,
    endClearance = 0,
    surface?: 'dirt',
  ): RoadEdge | null {
    if (s < host.trimA + 20 || s > host.trimB - 20) return null;
    // Wloty dojazdów na jedną drogę nie tuż obok siebie.
    if (this.entries.some(([h, t]) => h === host && Math.abs(t - s) < ENTRY_GAP)) return null;
    // Nie z mostu ani z tunelu.
    if ([...(host.tunnels ?? []), ...(host.bridges ?? [])].some(([a, b]) => s > a - 40 && s < b + 40)) return null;
    const rng = new Rng(seed);
    const p = pointAt(host, s);
    // Prawa normalna osi to (−tz, tx); skew przechyla ulicę wzdłuż drogi.
    let dx = -p.tz * side + p.tx * skew;
    let dz = p.tx * side + p.tz * skew;
    const dl = Math.sqrt(dx * dx + dz * dz);
    dx /= dl;
    dz /= dl;
    const px = -dz;
    const pz = dx;
    const w1 = rng.range(-1, 1) * length * 0.1;
    const w2 = rng.range(-1, 1) * length * 0.14;
    const path = sampleHermite(
      [
        [p.x, p.z],
        [p.x + dx * length * 0.5 + px * w1, p.z + dz * length * 0.5 + pz * w1],
        [p.x + dx * length + px * w2, p.z + dz * length + pz * w2],
      ],
      [dx, dz],
      null,
    );
    const hostHalf = ROAD_SPECS[host.kind].halfWidth;
    const half = ROAD_SPECS.local.halfWidth;

    // Długość wzdłuż ulicy i miejsce, w którym trzeba ją uciąć.
    const all = path.xs.length;
    const ssAll = new Float64Array(all);
    let n = all;
    for (let k = 0; k < all; k++) {
      if (k > 0) {
        const ddx = path.xs[k]! - path.xs[k - 1]!;
        const ddz = path.zs[k]! - path.zs[k - 1]!;
        ssAll[k] = ssAll[k - 1]! + Math.sqrt(ddx * ddx + ddz * ddz);
      }
      // Pierwsze metry ulicy siłą rzeczy leżą przy drodze, z której wychodzi.
      if (ssAll[k]! < hostHalf + half + STREET_CLEARANCE + 6) continue;
      const x = path.xs[k]!;
      const z = path.zs[k]!;
      const extra = k === all - 1 ? endClearance : 0;
      const ex = x + dx * extra;
      const ez = z + dz * extra;
      if (
        this.terrain.heightAt(x, z) < WATER_LEVEL + 1.2 ||
        this.terrain.heightAt(ex, ez) < WATER_LEVEL + 1.2 ||
        tooClose(avoid, x, z, half) ||
        (extra > 0 && tooClose(avoid, ex, ez, extra * 0.6))
      ) {
        n = Math.max(0, k - 2);
        break;
      }
    }
    if (n < 2 || ssAll[n - 1]! < MIN_STREET || (endClearance > 0 && n < all)) return null;

    const xs = path.xs.slice(0, n);
    const zs = path.zs.slice(0, n);
    const ss = ssAll.slice(0, n);
    const len = ss[n - 1]!;

    // Profil: naturalny teren wygładzony, płaski wlot na wysokości drogi, limit nachylenia.
    const raw = new Float64Array(n);
    for (let k = 0; k < n; k++) raw[k] = this.terrain.heightAt(xs[k]!, zs[k]!);
    let ys = smooth(raw, 6);
    const flat = hostHalf + 8;
    const grade = ROAD_SPECS.local.maxGrade;
    const pinStart = () => {
      for (let k = 0; k < n && ss[k]! <= flat; k++) ys[k] = p.y;
    };
    const forward = () => {
      for (let k = 1; k < n; k++) {
        const d = (ss[k]! - ss[k - 1]!) * grade;
        ys[k] = Math.max(ys[k - 1]! - d, Math.min(ys[k - 1]! + d, ys[k]!));
      }
    };
    pinStart();
    forward();
    ys = smooth(ys, 3);
    pinStart();
    clampGrade(ys, ss, grade);
    pinStart();
    forward();
    for (let k = 0; k < n; k++) if (ys[k]! < MIN_ROAD_Y) ys[k] = MIN_ROAD_Y;

    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (let k = 0; k < n; k++) {
      minX = Math.min(minX, xs[k]!);
      maxX = Math.max(maxX, xs[k]!);
      minZ = Math.min(minZ, zs[k]!);
      maxZ = Math.max(maxZ, zs[k]!);
    }
    const a: RegionNode = { i: NaN, j: NaN, x: xs[0]!, z: zs[0]!, y: ys[0]! };
    const b: RegionNode = { i: NaN, j: NaN, x: xs[n - 1]!, z: zs[n - 1]!, y: ys[n - 1]! };
    this.entries.push([host, s]);
    return {
      id,
      kind: 'local',
      ...(surface ? { surface } : {}),
      a,
      b,
      routes: [],
      deckA: 0,
      deckB: Infinity,
      trimA: hostHalf,
      trimB: len,
      // Wlot na drogę, z której ulica odchodzi: docięty do jej krawędzi, z wyokrągleniem.
      capA: { edge: host, half: hostHalf },
      xs,
      zs,
      ys,
      ss,
      count: n,
      length: len,
      minX,
      maxX,
      minZ,
      maxZ,
    };
  }
}

/** Czy punkt (x, z) leży bliżej niż STREET_CLEARANCE od krawędzi którejś z dróg. */
function tooClose(edges: readonly RoadEdge[], x: number, z: number, half: number): boolean {
  for (const e of edges) {
    const limit = ROAD_SPECS[e.kind].halfWidth + half + STREET_CLEARANCE;
    if (x < e.minX - limit || x > e.maxX + limit || z < e.minZ - limit || z > e.maxZ + limit) continue;
    const l2 = limit * limit;
    for (let k = 0; k < e.count; k++) {
      const dx = e.xs[k]! - x;
      const dz = e.zs[k]! - z;
      if (dx * dx + dz * dz < l2) return true;
    }
  }
  return false;
}

const KIND_LABEL: Record<SettlementKind, string> = {
  town: 'miasteczko',
  village: 'wieś',
  factory: 'zakład',
  farm: 'gospodarstwo',
  lodge: 'leśniczówka',
  cabin: 'leśna chatka',
  cottages: 'domki nad jeziorem',
};

/** Opis rodzaju osady do HUD („miasto”, „miasteczko”, „wieś”…). */
export function settlementLabel(s: Settlement): string {
  return s.tier === 'metro' || s.tier === 'city' ? 'miasto' : KIND_LABEL[s.kind];
}

/** Nazwana miejscowość (miasteczko, wieś albo zakład), w której leży punkt, lub null. */
export function placeAt(layer: SettlementLayer, x: number, z: number, regionSize: number): Settlement | null {
  let best: Settlement | null = null;
  let bestD = Infinity;
  for (const s of layer.around(Math.floor(x / regionSize), Math.floor(z / regionSize))) {
    if (s.kind === 'farm') continue;
    const dx = x - s.x;
    const dz = z - s.z;
    const d = Math.sqrt(dx * dx + dz * dz) / s.radius;
    if (d < 1 && d < bestD) {
      bestD = d;
      best = s;
    }
  }
  return best;
}

/** Tablica z nazwą miejscowości przy wjeździe: stoi po prawej stronie ruchu. */
export interface PlaceSign {
  key: string;
  name: string;
  x: number;
  z: number;
  /** Wysokość jezdni przy tablicy. */
  y: number;
  /** Kierunek ruchu, dla którego tablica oznacza wjazd (jednostkowy). */
  fx: number;
  fz: number;
}

/** Tablice wjazdowe miasteczka albo wsi (puste dla zakładów i gospodarstw). */
export function placeSigns(s: Settlement): PlaceSign[] {
  const out: PlaceSign[] = [];
  /** Czy w pobliżu punktu przebiega któraś ulica osady (tablica nie może na niej stać). */
  const onStreet = (x: number, z: number) =>
    s.streets.some((st) => {
      if (x < st.minX - 12 || x > st.maxX + 12 || z < st.minZ - 12 || z > st.maxZ + 12) return false;
      for (let k = 0; k < st.count; k++) {
        const dx = st.xs[k]! - x;
        const dz = st.zs[k]! - z;
        if (dx * dx + dz * dz < 144) return true;
      }
      return false;
    });
  const add = (e: RoadEdge, sv0: number, dir: 1 | -1, idx: number) => {
    const off = ROAD_SPECS[e.kind].halfWidth + 2.5;
    // Tablica stoi przed miejscowością: jeśli trafia na wylot ulicy, odsuwamy ją dalej od centrum.
    let sv = sv0;
    for (let tries = 0; tries < 12; tries++) {
      const q = pointAt(e, sv);
      const px = q.x - q.tz * dir * off;
      const pz = q.z + q.tx * dir * off;
      if (!onStreet(px, pz)) break;
      sv = Math.max(0, Math.min(e.length, sv - dir * 12));
    }
    const p = pointAt(e, sv);
    const fx = p.tx * dir;
    const fz = p.tz * dir;
    // Prawa strona kierunku ruchu (fx, fz) to (−fz, fx).
    out.push({ key: `${s.id}#${idx}`, name: s.name, x: p.x - fz * off, z: p.z + fx * off, y: p.y, fx, fz });
  };
  // Miejscowość w węźle sieci: tablice na każdym wylocie; wieś przy drodze: na obu końcach.
  if (s.tier !== null) {
    const first = s.frontages.filter((f) => f.edge.kind !== 'local');
    first.forEach((f, idx) => {
      const e = f.edge;
      const fromA = Math.abs(e.a.x - s.x) < 1e-6 && Math.abs(e.a.z - s.z) < 1e-6;
      if (fromA) add(e, Math.min(f.s1 + 10, e.length / 2), -1, idx);
      else add(e, Math.max(f.s0 - 10, e.length / 2), 1, idx);
    });
  } else if (s.kind === 'village') {
    const f = s.frontages[0];
    if (f) {
      add(f.edge, f.s0, 1, 0);
      add(f.edge, f.s1, -1, 1);
    }
  }
  return out;
}
