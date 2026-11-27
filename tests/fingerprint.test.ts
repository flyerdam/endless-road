import { expect, it } from 'vitest';
import { EXPECTED_FINGERPRINT, worldFingerprint } from '../src/world/fingerprint';

it('odcisk świata jest zamrożony (ta sama liczba ma się pokazać w każdej przeglądarce pod ?check=determinism)', () => {
  const a = worldFingerprint();
  expect(worldFingerprint()).toBe(a);
  expect(a.toString(16).padStart(8, '0')).toBe(EXPECTED_FINGERPRINT);
}, 60_000);
