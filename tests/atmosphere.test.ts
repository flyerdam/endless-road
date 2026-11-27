import { describe, expect, it } from 'vitest';
import { DAY_LENGTH, DayClock, lightingAt } from '../src/render/dayNight';

describe('pora dnia', () => {
  it('w południe jasno i słońce wysoko, o północy noc', () => {
    const noon = lightingAt(0.5);
    expect(noon.night).toBe(0);
    expect(noon.sunDir.y).toBeGreaterThan(0.7);
    expect(noon.sunIntensity).toBeGreaterThan(2);
    const midnight = lightingAt(0);
    expect(midnight.night).toBe(1);
    expect(midnight.sunIntensity).toBeLessThan(0.3);
  });

  it('zmienia się płynnie (bez skoków między klatkami)', () => {
    let prev = lightingAt(0);
    for (let t = 0.001; t < 1; t += 0.001) {
      const cur = lightingAt(t);
      expect(Math.abs(cur.night - prev.night)).toBeLessThan(0.05);
      expect(Math.abs(cur.sunIntensity - prev.sunIntensity)).toBeLessThan(0.1);
      prev = cur;
    }
  });

  it('zegar: pełna doba w DAY_LENGTH sekund, pauza i przestawianie', () => {
    const clock = new DayClock();
    clock.time = 0.5;
    expect(clock.label()).toBe('12:00');
    clock.update(DAY_LENGTH / 4);
    expect(clock.label()).toBe('18:00');
    clock.paused = true;
    clock.update(100);
    expect(clock.label()).toBe('18:00');
    clock.skip(7);
    expect(clock.label()).toBe('01:00');
  });
});
