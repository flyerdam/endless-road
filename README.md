# Endless Road

Relaksująca gra przeglądarkowa: niekończąca się jazda autem, motocyklem albo tirem po świecie generowanym proceduralnie i deterministycznie z seeda. Ten sam seed daje zawsze ten sam świat, w każdej przeglądarce: te same autostrady, drogi krajowe i ulice, miasteczka, wsie, zakłady, lasy i nazwy.

Grafika low-poly (Three.js), generacja w Web Workerach, bez backendu: stan gry jest w `localStorage`, a link z seedem i pozycją otwiera to samo miejsce gdzie indziej.

## Uruchomienie

```powershell
npm install
```

```powershell
npm run dev
```

Gra działa pod adresem `http://localhost:5173`.

| Polecenie | Co robi |
|---|---|
| `npm run dev` | serwer deweloperski z przeładowaniem |
| `npm test` | testy (determinizm, teren pod drogami, ruch pojazdów, cruise, osady…) |
| `npm run lint` | ESLint, w tym zakaz `Math.random` i funkcji trygonometrycznych w generatorze |
| `npm run build` | build produkcyjny do `dist/` |
| `npm run preview` | podgląd buildu produkcyjnego |

## Sterowanie

- **W/S lub ↑/↓**: gaz i hamulec (po zatrzymaniu S cofa) · **A/D lub ←/→**: skręt · **spacja**: ręczny
- **C**: tryb cruise. Auto jedzie samo prawym pasem i zwalnia przed zakrętami i w miejscowościach. **←/→** wybiera kierunek na najbliższym skrzyżowaniu, **↑/↓** zmienia prędkość.
- **1–6**: auto (R4 turbo, RWD), motocykl ADV (V2), tir i terenówka 4×4 (R6 turbodiesel), debug (1000 km/h; w menu na telefonie jako „Debug 1000 km/h”), fastback V8 · **X**: skrzynia ręczna, **E/Q**: bieg wyżej / niżej (domyślnie automat) · **V**: kamera z tyłu / z kabiny · **K**: asystent pasa · **R**: powrót na najbliższą drogę (także gruntową)
- **M**: mapa (mała, pełnoekranowa; kółko myszy przybliża) · **J**: dziennik odkryć · **N**: skok na skrzyżowanie
- **L**: światła · **T**: zatrzymanie pory dnia · **H**: +1 godzina · **U**: dźwięk
- **Esc**: menu · **F3**: statystyki (FPS, chunki, draw calle) · **G**: lot swobodny

Pad (Gamepad API): lewa gałka skręca, prawy spust to gaz, lewy hamulec, przycisk A to ręczny.

## Wdrożenie na GitHub Pages

Każdy push na `main` uruchamia `.github/workflows/pages.yml`: najpierw lint i testy, potem `npm run build` i publikacja katalogu `dist`. Strona działa pod adresem https://flyerdam.github.io/endless-road/ (`base` w `vite.config.ts` to `/endless-road/`).

Pierwsze uruchomienie wymaga włączenia Pages w ustawieniach repozytorium: Settings → Pages → Source: GitHub Actions. Ręcznie: zakładka Actions → „GitHub Pages” → Run workflow.

## Podgląd sieci dróg

Strona `/network.html` rysuje sieć z góry: autostrady, drogi krajowe i wojewódzkie, miejscowości według wielkości, wodę i góry. Parametry adresu: `seed`, `x`, `z` (środek w metrach) i `km` (szerokość widoku). Przeciąganie przesuwa widok, kółko myszy przybliża, a przy zbliżeniu poniżej 30 km widać też ulice.

## Sprawdzenie determinizmu w przeglądarce

Strona `/?check=determinism` liczy odcisk świata (hash geometrii kilku chunków) i porównuje go z wartością zamrożoną w testach. Każda przeglądarka (Chrome, Firefox, Safari) powinna pokazać „zgodny”. Inny wynik oznacza, że ta przeglądarka liczy inny świat.

## Jak to działa (w skrócie)

- `src/core`: hashe, PRNG i szum bez trygonometrii, czyli wspólna, deterministyczna podstawa.
- `src/world`: teren, sieć dróg (hierarchia miast, graf Gabriela i RNG, trasy A\* autostrad i dróg krajowych, drogi wojewódzkie), ulice, osady, budynki, drzewa, nazwy. Czyste funkcje współrzędnych i seeda; działają w workerach i na wątku głównym.
- `src/worker`: generacja chunków (teren, drogi, obiekty) i przekazanie gotowych buforów.
- `src/render`: streaming chunków z LOD i floating origin, kamery, modele pojazdów, niebo, dzień i noc.
- `src/vehicle`: model jazdy, cruise, pozycja w grafie dróg.
- `src/ui`, `src/audio`, `src/save.ts`: HUD, menu, mapa, dziennik, dźwięk syntezowany w Web Audio, zapis.

Szczegóły i decyzje projektowe: [PLAN.md](PLAN.md).
