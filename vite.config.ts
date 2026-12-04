import { defineConfig } from 'vitest/config';

export default defineConfig({
  // GitHub Pages serwuje projekt pod /endless-road/, więc wszystkie adresy zasobów mają ten prefiks.
  base: '/endless-road/',
  build: {
    target: 'es2022',
    // Three.js sam w sobie waży ~550 kB; to oczekiwane.
    chunkSizeWarningLimit: 800,
    rolldownOptions: {
      // Gra i strona podglądu sieci dróg (network.html, narzędzie do oceny generatora).
      input: { main: 'index.html', network: 'network.html' },
      output: {
        // Three.js w osobnym pliku: zmienia się rzadko, więc przeglądarka trzyma go
        // w cache między wydaniami gry (pliki z hashem mają cache na rok).
        advancedChunks: {
          groups: [{ name: 'three', test: /node_modules[\\/]three[\\/]/ }],
        },
      },
    },
  },
  test: {
    include: ['tests/**/*.test.ts'],
    // Generowanie regionów jest ciężkie; przy równoległych plikach 5 s nie wystarcza.
    testTimeout: 30_000,
  },
});
