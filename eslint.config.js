import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import globals from 'globals';

const randomBan = {
  object: 'Math',
  property: 'random',
  message: 'Generator musi być deterministyczny: użyj Rng z src/core/prng.ts.',
};

// Wyniki tych funkcji mogą różnić się na ostatnim bicie między silnikami JS,
// więc nie mogą wpływać na decyzje generatora.
const transcendentalBan = ['sin', 'cos', 'tan', 'atan', 'atan2', 'exp', 'log', 'pow', 'cbrt', 'hypot'].map(
  (property) => ({
    object: 'Math',
    property,
    message: `Math.${property} nie jest deterministyczny między przeglądarkami; nie używaj go w generatorze świata.`,
  }),
);

export default tseslint.config(
  { ignores: ['dist', 'node_modules'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: { globals: { ...globals.browser } },
  },
  {
    // Generator świata: żadnej losowości spoza seeda i żadnych funkcji,
    // których wynik może różnić się między przeglądarkami.
    files: ['src/core/**/*.ts', 'src/world/**/*.ts', 'src/worker/**/*.ts'],
    rules: { 'no-restricted-properties': ['error', randomBan, ...transcendentalBan] },
  },
);
