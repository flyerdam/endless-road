/**
 * Model opony: siła z poślizgu wzdłużnego i bocznego.
 *
 * Opona ma poślizg wzdłużny κ (koło kręci się szybciej albo wolniej niż jedzie auto)
 * i boczny tg α (kąt znoszenia). Obie składowe, unormowane do szczytu, dają wektor
 * s = (κ/κ₀, tg α/t₀). Wielkość siły wynika z krzywej tego wektora: rośnie do μ·Fz
 * przy |s| = 1, a potem opada do tarcia ślizgowego (ok. 0,8·μ·Fz). Kierunek wyznaczają
 * osobne krzywe obu składowych, wzajemnie się osłabiające. Skutki:
 * – napęd i hamowanie przy małym poślizgu nie zmieniają sztywności bocznej opony;
 * – koło, które mocno buksuje, traci sporą część przyczepności bocznej (tył wychodzi),
 *   ale nie całą, więc auto da się prowadzić w poślizgu, a nie tylko ślizgać się na boki;
 * – zablokowane koło (ręczny) ślizga się z pełnym tarciem ślizgowym.
 */

/** Poślizg wzdłużny κ, przy którym opona daje szczytową siłę. */
export const KAPPA_PEAK = 0.12;
/** tg kąta znoszenia, przy którym opona daje szczytową siłę (ok. 8,5°). */
export const TAN_ALPHA_PEAK = 0.15;

/** Kształt krzywej: sin(C·atan(B·s)), B dobrane tak, żeby szczyt wypadł dokładnie w s = 1. */
const SHAPE_C = 1.4;
const SHAPE_B = Math.tan(Math.PI / (2 * SHAPE_C));

/** Siła znormalizowana (0…1) przy poślizgu całkowitym s (1 = szczyt). Dla s → ∞ dąży do tarcia ślizgowego. */
export function slipCurve(s: number): number {
  return Math.sin(SHAPE_C * Math.atan(SHAPE_B * s));
}

/** Jak silnie poślizg boczny zmniejsza siłę wzdłużną i wzdłużny boczną: 1/√(1 + (k·poślizg)²). */
const LONGITUDINAL_LOSS = 0.7;
const LATERAL_LOSS = 0.35;

/** Stosunek tarcia ślizgowego do szczytowego (dla dokumentacji i testów). */
export const SLIDING_RATIO = Math.sin((SHAPE_C * Math.PI) / 2);

/** Przycina siłę (fx, fy) do koła tarcia o promieniu limit; po niejawnym kroku obrotu koła suma mogłaby je lekko przekroczyć. */
export function capForce(fx: number, fy: number, limit: number): { fx: number; fy: number } {
  if (limit <= 0) return { fx: 0, fy: 0 };
  const len = Math.sqrt(fx * fx + fy * fy);
  if (len <= limit) return { fx, fy };
  const s = limit / len;
  return { fx: fx * s, fy: fy * s };
}

export interface TireForce {
  /** Siły w ułamkach μ·Fz: wzdłużna (dodatnia = do przodu) i boczna (przeciw poślizgowi). */
  fx: number;
  fy: number;
  /** Wykorzystanie przyczepności 0…1 (1 = szczyt albo ślizg). */
  usage: number;
}

/**
 * Siła opony przy poślizgu wzdłużnym kappa i tg kąta znoszenia tanAlpha (dodatni:
 * punkt styku sunie w prawo względem koła).
 */
export function tireForce(kappa: number, tanAlpha: number): TireForce {
  const sx = kappa / KAPPA_PEAK;
  const sy = tanAlpha / TAN_ALPHA_PEAK;
  const ax = Math.abs(sx);
  const ay = Math.abs(sy);
  const s = Math.sqrt(ax * ax + ay * ay);
  if (s < 1e-9) return { fx: 0, fy: 0, usage: 0 };
  // Każda składowa ma własną krzywą, osłabianą przez drugą. Dzięki temu napęd (mały κ) nie zmienia sztywności
  // bocznej, a buksujące koło zachowuje sporą część przyczepności bocznej (auto nie wiruje po trawie pod gazem).
  let fx = (Math.sign(sx) * slipCurve(ax)) / Math.sqrt(1 + (LONGITUDINAL_LOSS * ay) ** 2);
  let fy = (-Math.sign(sy) * slipCurve(ay)) / Math.sqrt(1 + (LATERAL_LOSS * ax) ** 2);
  // Wielkość siły wypadkowej wynika z krzywej wektora poślizgu: do szczytu rośnie, potem spada do tarcia
  // ślizgowego, także gdy oba poślizgi są duże (zablokowane koło sunące bokiem).
  const f = slipCurve(s);
  const m = Math.sqrt(fx * fx + fy * fy);
  if (m > 1e-9) {
    fx = (fx * f) / m;
    fy = (fy * f) / m;
  }
  return { fx, fy, usage: f };
}
