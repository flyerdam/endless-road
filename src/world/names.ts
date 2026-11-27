import { Rng } from '../core/prng';

/**
 * Generator polsko brzmiących nazw miejscowości: rdzeń + przyrostek,
 * czasem z przymiotnikiem („Nowe Lipowo”, „Stara Grabówka”). Przymiotnik
 * zgadza się z rodzajem nazwy, który wynika z przyrostka.
 */

const ROOTS = [
  'Brzez', 'Dęb', 'Lip', 'Krzyw', 'Kamien', 'Grab', 'Sosn', 'Jabłon', 'Wierzb', 'Olsz', 'Bor', 'Mił',
  'Zawad', 'Ostr', 'Bielan', 'Czarn', 'Głęb', 'Wysok', 'Rud', 'Złot', 'Mokr', 'Such', 'Piask', 'Łęk',
  'Koz', 'Wilk', 'Sław', 'Rad', 'Gór', 'Dol', 'Krzem', 'Jasien', 'Brod', 'Mosz', 'Smol', 'Leśn', 'Polan',
  'Strzel', 'Trzcin', 'Wrzos', 'Żabn', 'Kruk', 'Sokol', 'Orzech', 'Malin', 'Jagod', 'Kłod', 'Biał',
  'Zielon', 'Chełm', 'Wodz', 'Dobrz', 'Lub', 'Turk', 'Łuk', 'Bukow', 'Jodł', 'Klon', 'Grusz', 'Śliw',
  'Kraśn', 'Ruds', 'Łąk', 'Stru', 'Pszczeln', 'Miod', 'Kos', 'Jastrzęb', 'Dzik', 'Rogal', 'Kur', 'Gaj',
];

type Gender = 'n' | 'p' | 'm' | 'f';

const SUFFIXES: readonly [string, Gender][] = [
  ['owo', 'n'], ['ewo', 'n'], ['no', 'n'], ['isko', 'n'], ['ecko', 'n'],
  ['ice', 'p'], ['owice', 'p'], ['ki', 'p'], ['any', 'p'], ['iska', 'p'],
  ['ów', 'm'], ['in', 'm'], ['iec', 'm'], ['nik', 'm'], ['ówek', 'm'], ['owiec', 'm'],
  ['ówka', 'f'], ['ina', 'f'], ['owa', 'f'], ['nica', 'f'],
];

const ADJECTIVES: Record<Gender, readonly string[]> = {
  n: ['Nowe', 'Stare', 'Wielkie', 'Małe', 'Górne', 'Dolne'],
  p: ['Nowe', 'Stare', 'Wielkie', 'Małe', 'Górne', 'Dolne'],
  m: ['Nowy', 'Stary', 'Wielki', 'Mały', 'Górny', 'Dolny'],
  f: ['Nowa', 'Stara', 'Wielka', 'Mała', 'Górna', 'Dolna'],
};

/** Nazwa miejscowości dla danego ziarna (np. hash położenia). */
export function placeName(seed: number): string {
  const rng = new Rng(seed);
  const root = rng.pick(ROOTS);
  const [suffix, gender] = rng.pick(SUFFIXES);
  const name = root + suffix;
  return rng.chance(0.18) ? `${rng.pick(ADJECTIVES[gender])} ${name}` : name;
}

const INDUSTRIES = ['Tartak', 'Cementownia', 'Mleczarnia', 'Zakłady Mięsne', 'Cukrownia', 'Browar', 'Fabryka Mebli', 'Huta Szkła', 'Betoniarnia'];

/** Nazwa zakładu, np. „Tartak Lipowo”. */
export function factoryName(seed: number): string {
  const rng = new Rng(seed);
  return `${rng.pick(INDUSTRIES)} ${placeName(rng.nextUint32())}`;
}
