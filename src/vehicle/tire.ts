/**
 * Model opony: „magic formula” Pacejki w uproszczonej postaci. Siła wzdłużna
 * zależy od poślizgu wzdłużnego κ (koło kręci się szybciej albo wolniej niż
 * jedzie auto), siła boczna od kąta znoszenia α. Obie sięgają szczytu μ·Fz
 * i potem maleją (przy blokadzie koła i ślizgu). Razem ograniczają elipsa
 * tarcia: opona nie może dać więcej niż μ·Fz w sumie.
 */

export interface MagicCoefficients {
  /** Sztywność (kształt krzywej blisko zera). */
  B: number;
  /** Kształt szczytu. */
  C: number;
  /** Zakrzywienie za szczytem (E < 1). */
  E: number;
}

/** Siła wzdłużna: szczyt przy κ ≈ 0,1 (10% poślizgu). */
export const LONGITUDINAL: MagicCoefficients = { B: 14, C: 1.6, E: 0.55 };
/** Siła boczna: szczyt przy α ≈ 8°. */
export const LATERAL: MagicCoefficients = { B: 9, C: 1.35, E: 0.4 };

/** Wartość znormalizowana: od −1 do 1, z nachyleniem B·C·D przy zerze. */
export function magic(x: number, k: MagicCoefficients): number {
  const bx = k.B * x;
  return Math.sin(k.C * Math.atan(bx - k.E * (bx - Math.atan(bx))));
}

/**
 * Łączy siły wzdłużną i boczną w elipsę tarcia o promieniu μ·Fz.
 * Zwraca skalowane siły (w tych samych jednostkach co wejście).
 */
export function frictionEllipse(fx: number, fy: number, limit: number): { fx: number; fy: number; usage: number } {
  if (limit <= 0) return { fx: 0, fy: 0, usage: 1 };
  const usage = Math.sqrt(fx * fx + fy * fy) / limit;
  if (usage <= 1) return { fx, fy, usage };
  const s = 1 / usage;
  return { fx: fx * s, fy: fy * s, usage: 1 };
}
