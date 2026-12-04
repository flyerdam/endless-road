# Endless Road — instrukcje dla agentów

Relaksująca gra przeglądarkowa: niekończąca się jazda po świecie generowanym proceduralnie i **deterministycznie z seeda** (ten sam seed → ten sam świat w każdej przeglądarce). TypeScript + Three.js + Vite + Vitest, bez backendu. Komunikacja z użytkownikiem i komentarze w kodzie: **po polsku**.

Szczegółowe decyzje i plan: [PLAN.md](PLAN.md). Opis dla użytkownika i sterowanie: [README.md](README.md). **Ten plik ma wystarczyć, żeby trafić we właściwy plik bez czytania całego kodu** — najpierw sprawdź mapę „Gdzie to zmienić?”, dopiero potem czytaj pojedyncze pliki.

## Polecenia

| Polecenie | Cel |
|---|---|
| `npm run dev` | serwer dev (port 5173; konfiguracja `dev` w `.claude/launch.json`) |
| `npm test` | Vitest (`tests/**/*.test.ts`, timeout 30 s) |
| `npm run lint` | ESLint (w generatorze zakaz `Math.random` i funkcji trygonometrycznych) |
| `npm run build` | `tsc` + build Vite do `dist/` |

Przed zakończeniem zadania: `npm run lint`, `npx tsc --noEmit` i `npm test`. CI (`.github/workflows/pages.yml`) robi lint → test → build → GitHub Pages na każdy push do `main`. `base` Vite to `/endless-road/`.

## Architektura w skrócie

```
core/    czysta matematyka deterministyczna (hash, PRNG, szum, cache)      ┐ bez DOM i Three.js
world/   generator świata: teren, regiony, drogi, osady, geometria chunków ┘ działają w workerze, testach i na main
worker/  chunkWorker: world → bufory (Transferable) → wątek główny
render/  Three.js: streaming chunków, kamery, niebo, modele pojazdów, tablice
vehicle/ fizyka pojazdu (bez Three.js), cruise, pozycja w grafie dróg
ui/ input/ audio/ save.ts   HUD, menu, mapa, sterowanie, dźwięk, zapis
main.ts  jedyne „spoiwo”: bootstrap, pętla gry, komendy klawiszy
debug/   network.html — podgląd sieci dróg z góry (narzędzie do oceny generatora)
```

**Kierunek zależności (nie łam go):** `core` ← `world` ← (`worker`, `vehicle`, `render`, `ui`) ← `main`. `core/` i `world/` **nie importują** Three.js, DOM ani niczego z wyższych warstw. `vehicle/` też jest wolny od Three.js (testowalny w Node).

### Przepływ danych

1. `createWorld(seed)` (`world/world.ts`) składa **fasadę `World`**: `terrain`, `roads` (RoadNetwork), `settlements`, `trails` (TrailLayer), plus `heightAt`, `roadAt`, `roadsAround`, `buildingsNear`, `forestAt`. To jedyny punkt wejścia do świata dla reszty kodu.
2. `ChunkStreamer` (`render/streaming.ts`) wybiera chunki wokół kamery (LOD, histereza, floating origin) i zleca je `ChunkWorkerPool` (`render/workerPool.ts`).
3. `worker/chunkWorker.ts` woła `buildChunkGeometry` + `buildRoadGeometry` + `buildObjectGeometry` i odsyła bufory wg `worker/protocol.ts` (`ChunkRequest`/`ChunkResponse`). Nowe dane z workera → dopisz pole w protokole **i** w `streaming.ts` (`createMesh`).
4. Wątek główny trzyma własną instancję `World` (fizyka, mapa, HUD, cruise). `Prefetcher` (`render/prefetch.ts`) rozgrzewa trasy/osady przed autem w budżecie czasu na klatkę.
5. Fizyka pyta o grunt przez interfejs `Ground` (`vehicle/ground.ts`, `worldGround`), nie bezpośrednio `World`.

### Stałe i jednostki
- Metry, sekundy, SI (`vehicle/specs.ts`). `CHUNK_SIZE`, `REGION_SIZE` (4 km, wielokrotność chunku), `LOD_RESOLUTION` w `world/constants.ts`.
- Konwencja pojazdu: x w prawo, y w górę, **−z to przód** (`vehicle/math3.ts`). `yaw` wg `forwardOf/yawOf` w `vehicle.ts`.
- Szerokość nawierzchni krawędzi: `halfWidthOf(e)` (gruntówki węższe niż `ROAD_SPECS`). Wymiary przekroju jezdni (`world/roadProfile.ts`) są **wspólne** dla geometrii (render) i fizyki — zmieniaj tylko tam.

## Gdzie to zmienić? (mapa zadań)

| Chcę zmienić… | Plik |
|---|---|
| Rozmiar chunku/regionu, LOD | `world/constants.ts` |
| Ukształtowanie terenu, poziom wody | `world/terrain.ts`, `WATER_LEVEL` |
| Kolory terenu (paleta low-poly) | `world/terrainColors.ts` |
| Rozmieszczenie miast/węzłów, hierarchia osad, graf Gabriela/RNG, trasy A* autostrad i krajowych | `world/regions.ts` (`RegionGrid`) |
| Kształt i profil pionowy drogi, krawędzie, rampy, łącznice, tunele, mosty | `world/roads.ts` (`RoadNetwork`, największy plik) |
| Trasowanie krawędzi w terenie (korytarz wokół cięciwy) | `world/edgeRouting.ts` |
| Układ węzła wielopoziomowego (wiadukty, zjazdy) | `world/junctions.ts` |
| Krzywe łącznic (łuki + proste, Dubins) | `world/interchangePaths.ts` |
| Skrzyżowanie naziemne: plac, oznakowanie, znaki | `world/junctionGeometry.ts` |
| Siatka jezdni, pasy, bariery, linie (geometria dróg) | `world/roadGeometry.ts` |
| Wyrównanie terenu pod drogami, `roadAt`, indeks przestrzenny | `world/roadField.ts` (`RoadField`) |
| Portale tuneli | `world/tunnelPortals.ts` |
| Numeracja dróg | `world/roadNames.ts` |
| Osady: miasta, wsie, zakłady, gospodarstwa, tablice miejscowości | `world/settlements.ts` |
| Plan ulic miasta (rynek, wyloty, kwartały) | `world/streetPlan.ts` |
| Budynki i lampy (rozstawienie + bryły) | `world/buildings.ts` |
| Chodniki, przystanki, pomniki, place, ogrodzenia zakładów | `world/streetFurniture.ts` |
| Pola uprawne | `world/fields.ts` |
| Kałuże na gruntówkach | `world/puddles.ts` (rysowane w `roadGeometry.ts`, fizyka przez `RoadField`) |
| Drzewa i lasy | `world/vegetation.ts` (+ `forestAt` w `world.ts`) |
| Trasy terenowe (magistrale przez pustki, pnie, odgałęzienia) | `world/trails.ts` (+ A\* magistral: `world/trailRouting.ts`) |
| Nazwy miejscowości i zakładów | `world/names.ts` |
| Siatka terenu chunku, szwy LOD | `world/chunkGeometry.ts`, `world/meshBuilder.ts` |
| Obiekty w chunku (budynki+drzewa w jednej siatce) | `world/objectGeometry.ts` |
| Fizyka jazdy, zawieszenie, kolizje karoserii, dachowanie, przyczepa, kontrola trakcji | `vehicle/vehicle.ts` |
| Silnik spalinowy: krzywa momentu, sprzęgło, biegi (automat/ręczna) | `vehicle/engine.ts` (dane w `EngineSpec` w `specs.ts`) |
| Parametry pojazdów i nawierzchni (masa, silnik, μ) | `vehicle/specs.ts` |
| Model opony (Pacejka) | `vehicle/tire.ts` |
| Autopilot (cruise), limity prędkości | `vehicle/cruise.ts` |
| Śledzenie pozycji w grafie dróg, wybór wylotu | `vehicle/route.ts` |
| Ustawianie pojazdu (spawn, skok na skrzyżowanie) | `vehicle/placement.ts` |
| Streaming chunków, jakość, mesh z workera | `render/streaming.ts`, `render/workerPool.ts` |
| Kamery | `render/chaseCamera.ts` (jazda), `render/flyCamera.ts` (debug) |
| Wygląd pojazdów | `render/carModel.ts` (auto, terenówka, fastback), `render/vehicleModels.ts` (motocykl ADV, tir) |
| Pora dnia, niebo, mgła, światła | `render/dayNight.ts`, `render/atmosphere.ts`, `render/sky.ts` |
| Drogowskazy 3D / tablice miejscowości | `render/directionSignLayer.ts`, `render/placeSignLayer.ts` |
| Dym i kurz spod kół, ślady opon (oba z `Vehicle.wheelViews`, per koło) | `render/tireEffects.ts`, `render/skidMarks.ts` |
| Menu, mapa, dziennik, panel drogowskazów | `ui/menu.ts`, `ui/mapView.ts`, `ui/journal.ts`, `ui/signpost.ts` |
| Klawiatura/pad, sterowanie dotykowe | `input/driveControls.ts`, `input/touchControls.ts` |
| Dźwięk (Web Audio, syntezowany) | `audio/soundscape.ts`; silnik (kolejność zapłonu, turbo): `audio/engineSynth.ts` w `audio/engineWorklet.ts` |
| Zapis, migracje, link z seedem | `save.ts` (+ `updateUrl`/`setSeed` w `main.ts`) |
| Skróty klawiszowe i pętla gry | `main.ts` (`command(code)`, pętla na końcu pliku) |
| HTML/CSS HUD-u | `index.html`, `src/style.css` |
| Podgląd sieci dróg | `network.html`, `debug/networkView.ts` |

Największe pliki (nie czytaj w całości bez potrzeby — szukaj `Grep`-em po nazwie funkcji): `world/roads.ts` (~1600 linii), `world/streetPlan.ts`, `world/settlements.ts`, `vehicle/vehicle.ts`, `world/buildings.ts`, `world/roadGeometry.ts`, `main.ts`.

## Determinizm — żelazne zasady (najczęstsze źródło błędów)

1. Świat to **czysta funkcja `(seed, współrzędne)`**. Zero stanu globalnego, zero zależności od kolejności wywołań. Cache (`core/cache.ts`, `BoundedCache`) może przyspieszać, ale nie zmieniać wyniku.
2. W `core/`, `world/`, `worker/`: **zakaz** `Math.random` oraz `Math.sin/cos/tan/atan/atan2/exp/log/pow/cbrt/hypot` (ESLint to egzekwuje; wyniki różnią się między silnikami). Dozwolone: `+ − × ÷`, `sqrt`, `abs`, `floor`, `min/max`, `Math.imul`, operacje bitowe.
3. Losowość tylko z `core/hash.ts` (`hash2/3/N`, `subSeed`) i `core/prng.ts` (`Rng`), szum z `core/noise.ts`. Decyzje oparte o hash **komórki/identyfikatora**, nie o kolejność generowania — wtedy sąsiednie chunki zgadzają się na granicach.
4. Trygonometria jest dozwolona poza generatorem (render, UI, fizyka efektów) — tam, gdzie nie wpływa na kształt świata.
5. **Zmiana, po której ten sam seed daje inny świat → podbij `GENERATOR_VERSION`** (`core/version.ts`), zaktualizuj `EXPECTED_FINGERPRINT` (`world/fingerprint.ts`) i snapshoty (`npx vitest run -u`, po przejrzeniu różnic). Dopisz wpis do PLAN.md. Zmiany czysto wizualne w renderze (`render/`, `ui/`) tego nie wymagają.

## Testy

`tests/` odzwierciedla warstwy: `determinism`, `fingerprint`, `chunks`, `stitching` (szwy chunków/LOD), `roads`, `roundabout`, `interchange`, `tunnels`, `trails`, `settlements`, `vehicle`, `cruise`, `save`, `atmosphere`. Snapshoty w `tests/__snapshots__/`.

- Poprawiasz błąd w generatorze/fizyce → najpierw test, który go odtwarza (red), potem poprawka (green).
- Nie aktualizuj snapshotów „na ślepo”: zrozum, dlaczego się zmieniły; jeśli zmiana nie jest zamierzona, to regresja determinizmu.
- Testy świata są wolne (generowanie regionów); używaj wąskiego uruchomienia: `npx vitest run tests/roads.test.ts -t "nazwa"`.
- Zmiany tylko w UI/rendererze weryfikuj w przeglądarce (`preview_start` z konfiguracją `dev`), nie zgaduj.

## Dobry gust i styl programowania

**Zasada nadrzędna:** najprostsze rozwiązanie, które spełnia wymaganie i mieści się w istniejącej architekturze. Czytelność > spryt. Zmiana ma być tak mała, jak się da, i pasować do otoczenia (nazwy, formatowanie, sposób obsługi błędów).

- **KISS.** Nie dodawaj abstrakcji „na zapas”. Trzy podobne linie są lepsze niż przedwczesna abstrakcja; wyodrębniaj dopiero przy realnym, powtórzonym użyciu. Brak feature flag, warstw kompatybilności i obsługi scenariuszy, które nie mogą się zdarzyć.
- **DRY — ale rozsądnie.** Wiedza ma jedno źródło: stałe i wymiary w jednym miejscu (`constants.ts`, `roadProfile.ts`, `specs.ts`, `ROAD_SPECS`, `SPEED_LIMITS`), a nie liczby-magiczne rozsiane po plikach. Zanim napiszesz helper (wektory, clamp, lerp, smoothstep, hash), sprawdź `core/math.ts`, `vehicle/math3.ts`, `core/hash.ts`. Nie łącz na siłę kodu, który tylko wygląda podobnie, a zmienia się z innych powodów.
- **SOLID w praktyce tego projektu:**
  - *S — jedna odpowiedzialność na moduł.* Plik robi jedną rzecz (tak jak dziś: `tire.ts` = opona, `names.ts` = nazwy). Gdy plik zaczyna mieszać „co” z „jak narysować”, rozdziel na logikę świata i emisję geometrii (`xxx` / `emitXxx`).
  - *O — rozszerzaj danymi, nie kolejnymi `if`.* Nowy pojazd = nowy wpis w `specs.ts`, nie rozgałęzienie w `vehicle.ts`. Nowa klasa drogi = wpis w `ROAD_SPECS`. Nowa nawierzchnia = `SURFACES`.
  - *L — wymienialność.* Modele pojazdów implementują `VehicleModel`; kod wywołujący nie sprawdza konkretnej klasy.
  - *I — małe, wąskie interfejsy.* Przekazuj tylko to, czego moduł potrzebuje (np. `Ground`, `HeightFn`, `GroundFn` zamiast całego `World`; callbacki jak w `Cruise`/`TouchControls`).
  - *D — zależność od abstrakcji.* Warstwy niższe nie znają wyższych; fizyka zależy od `Ground`, nie od Three.js ani streamera.
- **Czyste funkcje i dane na wejściu/wyjściu** w `world/` i `vehicle/`. Efekty uboczne (DOM, Three.js, `localStorage`) zostają na brzegu: `render/`, `ui/`, `save.ts`, `main.ts`.
- **`main.ts` to spoiwo, nie miejsce na logikę.** Nowa logika → właściwy moduł, `main.ts` tylko ją wywołuje. Jeśli dodajesz więcej niż kilkanaście linii do `main.ts`, wydziel moduł.
- **Typy:** `strict` + `noUncheckedIndexedAccess`; unikaj `any` i `as` (jeśli konieczne — z krótkim uzasadnieniem). `noUnusedLocals/Parameters` — nie zostawiaj martwego kodu, nie komentuj starego kodu „na później”.
- **Nazewnictwo:** angielskie identyfikatory, polskie komentarze. Nazwy mówią *co*, komentarze wyjaśniają *dlaczego* (decyzja, ograniczenie, pułapka determinizmu). Nie opisuj oczywistości. Komentarz `/** … */` przy publicznych funkcjach/interfejsach — tak jak w istniejącym kodzie.
- **Wydajność w gorących ścieżkach** (generacja chunków, fizyka, pętla renderu): bez alokacji w pętlach klatki, bufory typowane (`Float32Array`/`Uint8Array`) i `Transferable`, cache z limitem (`BoundedCache`). Poza gorącą ścieżką wybieraj czytelność.
- **Obsługa błędów:** waliduj na granicach (zapis z `localStorage`, parametry URL, wejście użytkownika), nie wewnątrz czystego kodu świata. Zapis ma migracje (`migrateSave`) — zmieniając `SaveData`, dodaj migrację i test w `tests/save.test.ts`.
- **Zależności:** nie dodawaj nowych paczek bez wyraźnej potrzeby; projekt celowo ma tylko `three`.
- **Dyscyplina zmian:** nie refaktoruj przy okazji niezwiązanych fragmentów; nie zmieniaj formatowania poza edytowanymi liniami. Jedna zmiana = jeden cel. Po zmianie zaktualizuj ten plik, jeśli zmieniła się architektura lub mapa „Gdzie to zmienić?”.

## Praca w repozytorium

- Środowisko: Windows, PowerShell (dostępny też Bash). Ścieżki z `/`.
- Commity po polsku, w stylu historii (`Generator v12: …`, `Hosting: …`). Nie commituj ani nie pushuj bez prośby użytkownika.
- Hosting: GitHub Pages (nie Netlify); `dist/` jest artefaktem builda, nie edytuj go.
- Rzeczy do zaktualizowania razem ze zmianą: `GENERATOR_VERSION` + fingerprint + snapshoty (zmiana świata), `README.md` (nowe sterowanie/polecenia), PLAN.md (decyzje projektowe).
