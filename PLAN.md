# Endless Road — plan wdrożenia MVP

Relaksująca gra przeglądarkowa: niekończąca się jazda autem, motocyklem lub tirem po świecie generowanym proceduralnie i deterministycznie z seeda. Ten sam seed daje zawsze ten sam świat: te same drogi, miasteczka, wsie i zakłady.

Hosting na GitHub Pages jako statyczna strona (wdrożenie z GitHub Actions). W MVP nie ma backendu ani zapisu sieciowego, stan trzymamy tylko w `localStorage`.

---

## 1. Założenia MVP

**Cel:** po wpisaniu seeda (albo wylosowaniu go) gracz jedzie bez końca po spójnej sieci dróg. Po drodze mija wsie, miasteczka, zakłady i autostrady, a każda z tych miejscowości ma własną nazwę. Gra nie ma presji, punktów, wypadków ani limitu czasu.

**W zakresie MVP:**
- deterministyczny, nieskończony świat w chunkach (teren, drogi, osady, roślinność),
- hierarchiczna sieć dróg: autostrady, drogi krajowe i lokalne, skrzyżowania, węzły,
- 3 pojazdy: auto osobowe, motocykl, tir (z naczepą),
- prosty, arkadowy model jazdy oraz tryb „cruise”, w którym pojazd sam trzyma pas, a gracz wybiera tylko kierunek na skrzyżowaniach,
- cykl dnia i nocy, mgła, światła pojazdu, proste dźwięki silnika i otoczenia,
- minimapa i mapa pełnoekranowa generowane z tych samych danych co świat,
- nazwy miejscowości, tablice wjazdowe i dziennik odkrytych miejsc,
- seed oraz pozycja w URL (`?seed=...&x=...&z=...`), więc miejscem można się podzielić linkiem,
- zapis lokalny: ostatni seed, pozycja, pojazd i odkryte miejsca.

**Poza MVP:**
- ruch uliczny (NPC) i piesi,
- pogoda (deszcz, śnieg),
- radio i muzyka proceduralna,
- konta, chmura, rankingi, multiplayer,
- fizyka zderzeń i uszkodzenia,
- jazda terenowa poza drogami. W MVP zjazd z drogi jest możliwy, ale mocno spowalnia.

---

## 2. Stos technologiczny

| Obszar | Wybór | Dlaczego |
|---|---|---|
| Język | TypeScript | Generator jest złożony, a typy pilnują struktur danych |
| Bundler | Vite | Szybki dev server i statyczny build w `dist/`, który GitHub Pages serwuje po ustawieniu `base` |
| Rendering | Three.js | Dojrzały silnik 3D z instancingiem, mgłą i cieniami, bez narzutu pełnego silnika gry |
| Styl grafiki | low-poly, flat shading, kolory wierzchołków | Tani w renderowaniu, spokojny i czytelny, nie wymaga tekstur |
| Generowanie w tle | Web Worker (+ `comlink`) | Generacja chunków nie blokuje klatek |
| Fizyka | własny, prosty model arkadowy | Silnik fizyczny to dla relaksacyjnej jazdy przerost formy |
| Audio | Web Audio API (oscylatory i szum) | Brak assetów do ładowania, dźwięk silnika zależy od obrotów |
| UI | czysty DOM i CSS (opcjonalnie Preact) | Interfejs jest mały: menu, HUD, mapa |
| Testy | Vitest | Testy determinizmu i logiki generatora |
| Hosting | GitHub Pages | `npm run build`, katalog `dist` publikowany przez GitHub Actions |

---

## 3. Determinizm — zasady fundamentalne

To najważniejsza część projektu. Złamanie tych zasad oznacza, że „ten sam seed” nie da tego samego świata.

1. **Zakaz `Math.random()` w kodzie generatora.** Każda losowość idzie z własnego PRNG, na przykład `sfc32` albo `mulberry32`.
2. **Losowość adresowana współrzędnymi, a nie sekwencyjna.** Każda decyzja ma swój klucz:
   `rng = prng(hash(worldSeed, warstwa, cellX, cellZ, indeks))`.
   Wynik nie zależy więc od kolejności ładowania chunków ani od trasy, którą jechał gracz.
3. **Hash na liczbach całkowitych** (`Math.imul`, przesunięcia bitowe, w stylu xxHash lub murmur). Jest identyczny we wszystkich przeglądarkach.
4. **Bez `Math.sin`/`cos`/`exp` w decyzjach dyskretnych** (czy tu stoi wieś, czy tu jest droga). Wyniki tych funkcji mogą się różnić na ostatnim bicie między V8, SpiderMonkey i JSC. Szum terenu liczymy własnym szumem gradientowym (OpenSimplex2 lub value noise) opartym na hashu i wielomianach. Funkcje trygonometryczne wolno stosować tylko w geometrii wizualnej, gdzie drobna różnica nic nie zmienia.
5. **Lokalność:** zawartość chunku zależy wyłącznie od seeda i danych z ograniczonego sąsiedztwa (np. komórki regionu ±1). Bez tego nie da się generować nieskończonego świata na żądanie.
6. **Wersjonowanie generatora:** `GENERATOR_VERSION` trafia do URL i zapisu. Zmiana algorytmu oznacza nową wersję, więc stare linki nie pokazują po cichu innego świata.
7. **Seed tekstowy:** gracz może wpisać „mazury” albo „123”. String zamieniamy hashem na 32-bitowy `worldSeed`.

---

## 4. Architektura świata (generacja hierarchiczna)

Świat generujemy w warstwach, od największej skali do najmniejszej. Każda warstwa używa tylko warstw powyżej i lokalnego sąsiedztwa.

```
Warstwa 0  Makro-teren      szum niskiej częstotliwości: niziny, wyżyny, góry, jeziora
Warstwa 1  Regiony (~4 km)  w każdej komórce siatki jedno „centrum” (miasto/miasteczko)
Warstwa 2  Autostrady       graf łączący centra wybranych regionów
Warstwa 3  Drogi krajowe    łączą miasteczka z sąsiednimi regionami i autostradą
Warstwa 4  Osady (~1 km)    wsie, zakłady, farmy w podkomórkach, drogi lokalne
Warstwa 5  Chunk (256 m)    siatka terenu, geometria dróg, budynki, drzewa
```

### 4.1 Teren
- Wysokość: `h(x,z)` = fBm z kilku oktaw szumu plus maska „biomu” (płasko, pagórki, góry).
- Jeziora i rzeki w MVP: jeziora jako obszary poniżej poziomu wody. Rzeki odkładamy na później.
- **Drogi spłaszczają teren.** Wysokość końcowa w punkcie to mieszanka terenu i wysokości najbliższej drogi, ważona odległością od osi drogi (pobocze, skarpa). Dlatego funkcja terenu musi znać drogi w sąsiedztwie chunku.

### 4.2 Regiony i osady
- Siatka regionów co ok. 4 km z jitterowanym punktem centralnym (pozycja z hasha komórki).
- Typ centrum z hasha i terenu: `miasto` (rzadko), `miasteczko`, `wieś`, a w górach lub nad jeziorem `brak`.
- Podkomórki ok. 1 km wewnątrz regionu: z określonym prawdopodobieństwem wieś, zakład (fabryka, magazyn, tartak, elektrownia wiatrowa, stacja paliw przy drodze), farma.
- Gęstość osad modulowana szumem: są obszary gęsto zaludnione i puste przestrzenie, co pomaga w odbiorze relaksującym.

### 4.3 Sieć dróg — kluczowy algorytm
Sieć musi być spójna i nieskończona, a jednocześnie liczona lokalnie.

- **Autostrady:** każda komórka regionu rozważa połączenie z 4 sąsiadami (E, S, a do tego przekątne z mniejszą szansą). Decyzję o krawędzi A–B podejmujemy hashem z *posortowanej* pary `(A,B)`, więc obie strony zgadzają się bez komunikacji. Gwarancja spójności: w siatce „co N-ta kolumna i co M-ty rząd” autostrada jest zawsze. Z tego powstaje nieregularna, ale spójna sieć.
- **Drogi krajowe:** łączą centrum regionu z centrami sąsiadów, jeśli nie łączy ich autostrada, i z najbliższym węzłem autostrady.
- **Drogi lokalne:** każda wieś czy zakład łączy się z najbliższą drogą wyższej klasy, szukaną w sąsiedztwie ±1 komórki.
- **Kształt drogi:** linia prosta między węzłami zostaje zaburzona deterministycznie, z punktami kontrolnymi przesuwanymi szumem lub hashem, a potem wygładzona splajnem (Catmull-Rom lub odcinki z łukami). Trasa omija strome zbocza: punkty kontrolne przesuwamy w stronę mniejszego nachylenia.
- **Skrzyżowania i węzły:** przecięcia segmentów wykrywane w obrębie komórki tworzą węzeł grafu. Autostrada z drogą niższej klasy daje w MVP uproszczony węzeł (estakada plus zjazd) albo zwykłe skrzyżowanie, jeśli zjazd jest za trudny.
- **Ulice w osadach:** wieś to ulica główna plus 1–3 boczne. Miasteczko to mała siatka ulic wokół rynku.
- **Reprezentacja:** graf `RoadNode`/`RoadEdge { klasa, pasy, splajn, szerokość }`. Chunk pobiera krawędzie przecinające jego bounding box.

### 4.4 Zawartość chunku
- Siatka terenu ok. 64×64 wierzchołki na 256 m, kolor wierzchołka zależny od wysokości, nachylenia i biomu. LOD: dalsze chunki dostają rzadszą siatkę.
- Geometria drogi: wstęga wzdłuż splajnu, linie (ciągła, przerywana) w kolorze wierzchołków, pobocza, bariery na autostradzie, słupki.
- Budynki: proceduralne bryły (prostopadłościan plus dach dwuspadowy lub płaski) z parametrów (szerokość, wysokość, kolor, typ). Renderowane przez `InstancedMesh` według typu.
- Obiekty: drzewa liściaste i iglaste, lasy z maski szumu, latarnie w osadach, tablice miejscowości, kominy i silosy przy zakładach, turbiny wiatrowe.
- Unikamy kolizji obiektów z drogą: test odległości od splajnu przed postawieniem drzewa czy budynku.

### 4.5 Nazwy miejscowości
- Generator sylabowy o polskim brzmieniu („Wólka”, „-owo”, „-ice”, „Górne/Dolne”, „Stare/Nowe”) seedowany hashem osady.
- Zakłady: „Tartak Brzezina”, „Zakład Mleczarski Kępice” i podobne.

---

## 5. Streaming chunków i wydajność

- Pierścień ładowania wokół pojazdu: np. promień 3 chunków w pełnym LOD i 6 w niskim. Chunki za plecami zwalniamy.
- Kolejka priorytetów: najpierw chunki przed maską, w kierunku jazdy.
- **Web Worker** generuje dane chunku (heightmap, geometria jako `Float32Array`) i przekazuje je jako *transferable*, bez kopiowania. Wątek główny tylko tworzy `BufferGeometry`.
- Cache (LRU) dla warstw regionów i dróg, bo sąsiednie chunki pytają o te same komórki.
- **Floating origin:** gdy pojazd odjedzie np. 2 km od (0,0), przesuwamy cały świat. Bez tego w odległości dziesiątek kilometrów pojawia się drganie float32 w GPU.
- Budżet: 60 FPS na średnim laptopie, generacja chunku < 15 ms w workerze, < 300 draw calli (instancing i łączenie geometrii w chunku).

---

## 6. Pojazdy i sterowanie

### 6.1 Model jazdy (arkadowy)
- Stan: pozycja, kierunek, prędkość, kąt skrętu. Wysokość i nachylenie pojazdu z próbkowania `heightAt()` pod kołami (4 punkty, a dla motocykla 2).
- Przyspieszenie i hamowanie z krzywej, opór, ograniczenie skrętu zależne od prędkości.
- Nawierzchnia: asfalt daje pełną przyczepność, trawa mniejszą prędkość maksymalną i lekkie „bujanie”.
- Delikatny *lane assist*: niewielka siła ciągnąca w stronę środka pasa, którą da się wyłączyć.

### 6.2 Typy pojazdów (parametry, nie osobny kod)

| Pojazd | V max | Przyspieszenie | Skręt | Specyfika |
|---|---|---|---|---|
| Auto | 160 km/h | średnie | średni | uniwersalne |
| Motocykl | 180 km/h | szybkie | zwinny | przechył w zakrętach, niższa kamera |
| Tir | 90 km/h | wolne | szeroki | naczepa jako przyczepa przegubowa (2 człony), wyższa kamera |

Modele low-poly budowane w kodzie z prostych brył albo jako małe pliki `.glb`.

### 6.3 Tryb „cruise” (kluczowy dla relaksu)
- Pojazd sam jedzie środkiem pasa ze stałą prędkością.
- Przed skrzyżowaniem HUD pokazuje strzałki dostępnych kierunków z nazwami celów („← Kępice 3 km”, „↑ A2”). Gracz wybiera kierunek strzałkami albo jedzie prosto.
- Wymaga, żeby pojazd znał swoją pozycję w grafie (bieżąca krawędź i parametr `t`). Ta sama informacja zasila nawigację i drogowskazy.

### 6.4 Sterowanie
- Klawiatura: WASD lub strzałki, `C` włącza cruise, `V` zmienia kamerę, `M` otwiera mapę, `L` przełącza światła.
- Gamepad (Gamepad API): w MVP podstawowe mapowanie.
- Mobile: poza MVP, choć warto nie zamykać sobie tej drogi w UI.

### 6.5 Kamera
Kamera z tyłu z wygładzonym podążaniem, kamera z kabiny lub kasku oraz kamera „kinowa”, która co jakiś czas przeskakuje na statyczny punkt przy drodze (tryb relaksacyjny).

---

## 7. Atmosfera

- **Cykl dnia i nocy:** pozycja słońca, kolor nieba (gradient w shaderze), kolor mgły zsynchronizowany z niebem. Pełna doba trwa ok. 20 minut, z opcją zatrzymania pory dnia.
- Nocą: światła pojazdu (reflektor punktowy), okna budynków i latarnie przez emisyjne kolory wierzchołków (bez prawdziwych świateł, żeby nie zabić wydajności).
- **Mgła wykładnicza** maskuje granicę ładowania chunków i buduje nastrój.
- **Audio:** silnik (oscylator z filtrem, wysokość zależna od obrotów), szum toczenia zależny od prędkości i nawierzchni, ambient (wiatr, ptaki za dnia, świerszcze nocą).
- Spokojna paleta barw, brak agresywnych efektów.

---

## 8. UI i odkrywanie

- **Ekran startowy:** pole seeda, przycisk „losuj”, wybór pojazdu, „kontynuuj” (z `localStorage`).
- **HUD (minimalny, do ukrycia):** prędkość, nazwa bieżącej drogi lub miejscowości, minimapa, godzina w grze.
- **Tablica wjazdowa:** przy wjeździe do osady łagodny napis „Kępice” na kilka sekund.
- **Mapa (`M`):** renderowana w canvas 2D z warstw generatora (regiony, drogi, osady), bez renderowania 3D. Odkryte obszary są pokazane w pełni, reszta pod „mgłą wojny” albo przyciemniona (do decyzji). Przewijanie i zoom.
- **Dziennik odkryć:** lista odwiedzonych miejscowości i zakładów, licznik przejechanych km.
- **Udostępnianie:** przycisk „kopiuj link” z seedem, pozycją i wersją generatora.
- **Ustawienia:** jakość (zasięg widzenia, cienie), głośność, lane assist, jednostki.

---

## 9. Struktura kodu

```
endless_road/
├─ index.html
├─ .github/workflows/pages.yml
├─ src/
│  ├─ main.ts                 # bootstrap, pętla gry
│  ├─ core/
│  │  ├─ hash.ts              # hash całkowitoliczbowy, seed ze stringa
│  │  ├─ prng.ts              # sfc32 / mulberry32
│  │  ├─ noise.ts             # deterministyczny szum 2D + fBm
│  │  └─ math.ts              # wektory, splajny, odległość punkt–krzywa
│  ├─ world/
│  │  ├─ terrain.ts           # heightAt(x,z), biomy
│  │  ├─ regions.ts           # warstwa regionów i centrów
│  │  ├─ roads.ts             # graf dróg: autostrady, krajowe, lokalne
│  │  ├─ settlements.ts       # osady, zakłady, rozmieszczenie budynków
│  │  ├─ names.ts             # generator nazw
│  │  ├─ chunk.ts             # składanie danych chunku
│  │  └─ worldQuery.ts        # API: heightAt, roadAt, nearestSettlement…
│  ├─ worker/
│  │  └─ chunkWorker.ts       # generacja chunków w tle
│  ├─ render/
│  │  ├─ scene.ts             # Three.js, światło, niebo, mgła
│  │  ├─ chunkMeshes.ts       # BufferGeometry z danych workera
│  │  ├─ instancing.ts        # drzewa, budynki
│  │  └─ streaming.ts         # pierścień chunków, LOD, floating origin
│  ├─ vehicle/
│  │  ├─ vehicle.ts           # model jazdy
│  │  ├─ presets.ts           # auto / motocykl / tir
│  │  ├─ cruise.ts            # autopilot po grafie
│  │  └─ camera.ts
│  ├─ audio/engine.ts
│  ├─ ui/                     # menu, HUD, mapa, dziennik
│  └─ save/storage.ts         # localStorage + URL params
└─ tests/
   ├─ determinism.test.ts     # ten sam seed → ten sam hash danych chunku
   └─ roads.test.ts           # spójność, symetria krawędzi
```

Zasada: `core/` i `world/` są czyste, bez Three.js i DOM, dzięki czemu działają w workerze, w testach i w generatorze mapy 2D.

---

## 10. Etapy wdrożenia

Szacunki zakładają jedną osobę pracującą w trybie hobbystycznym. Każdy etap kończy się czymś, co da się uruchomić.

### M0 — Szkielet projektu (0,5 dnia)
- Vite + TS + Three.js + Vitest, ESLint i Prettier.
- `netlify.toml` (`command = "npm run build"`, `publish = "dist"`), pierwszy deploy „hello cube” na Netlify przez Git.
- **Gotowe gdy:** pod adresem Netlify kręci się sześcian.

### M1 — Rdzeń deterministyczny (1–2 dni)
- `hash`, `prng`, `noise`, seed ze stringa.
- Testy: ten sam seed daje identyczne wartości, różne seedy dają różne. Snapshot wartości dla kilku seedów, żeby zmiana algorytmu była od razu widoczna.
- **Gotowe gdy:** testy przechodzą, a w kodzie `world/` nie ma ani jednego `Math.random`. Pilnuje tego reguła ESLint `no-restricted-properties`.

### M2 — Teren i streaming chunków (3–4 dni)
- `heightAt`, siatka chunku, kolory wierzchołków, mgła.
- Streaming wokół kamery debugowej (latająca kamera), worker, transferables, LRU.
- Floating origin.
- **Gotowe gdy:** da się przelecieć 20 km bez przycięć i bez widocznych szwów między chunkami.

### M3 — Sieć dróg (5–7 dni, najtrudniejszy etap)
- Warstwa regionów i centrów.
- Autostrady i drogi krajowe jako graf, splajny i omijanie stromizn.
- Spłaszczanie terenu pod drogą, geometria jezdni z oznakowaniem.
- Debugowy podgląd grafu w canvas 2D, który przyda się później jako mapa.
- Testy: symetria krawędzi (A widzi B ⇔ B widzi A), spójność sieci w obszarze 20×20 regionów, determinizm.
- **Gotowe gdy:** z lotu ptaka widać spójną, naturalnie wyglądającą sieć dróg bez urwanych końcówek.

### M4 — Pierwszy pojazd i jazda (3 dni)
- Model jazdy auta, próbkowanie wysokości, kamera z tyłu, sterowanie klawiaturą.
- Wykrywanie nawierzchni (droga lub trawa).
- **Gotowe gdy:** jazda autostradą jest przyjemna i płynna. To pierwszy grywalny build.

### M5 — Osady, zakłady i drogi lokalne (4–5 dni)
- Podkomórki: wsie, zakłady, farmy, a do tego drogi lokalne i ulice.
- Proceduralne budynki z instancingiem, drzewa i lasy, tablice miejscowości.
- Generator nazw.
- **Gotowe gdy:** jadąc, regularnie mija się nazwane wsie i miasteczka, a świat nie wygląda na pusty.

### M6 — Cruise, skrzyżowania i drogowskazy (3 dni)
- Pozycja pojazdu w grafie, autopilot, wybór kierunku na skrzyżowaniu, drogowskazy w HUD.
- **Gotowe gdy:** da się jechać 30 minut, naciskając tylko strzałki na skrzyżowaniach.

### M7 — Motocykl i tir (2–3 dni)
- Presety parametrów, przechył motocykla, naczepa tira (przegub), kamery per pojazd.
- **Gotowe gdy:** każdy z 3 pojazdów prowadzi się wyraźnie inaczej.

### M8 — Atmosfera (3 dni)
- Niebo, cykl dnia i nocy, światła, emisja okien i latarni.
- Audio: silnik, toczenie, ambient.
- **Gotowe gdy:** nocna jazda autostradą wygląda i brzmi „chillowo”.

### M9 — UI, zapis, mapa, odkrycia (3–4 dni)
- Menu startowe, HUD, mapa pełnoekranowa, dziennik odkryć.
- `localStorage` oraz parametry URL, link do udostępnienia.
- **Gotowe gdy:** po zamknięciu i otwarciu karty gra wraca w to samo miejsce, a link otwarty w innej przeglądarce pokazuje ten sam świat.

### M10 — Wydajność, testy przeglądarek, wydanie (2–3 dni)
- Profilowanie (draw calle, czas generacji chunku, GC), presety jakości.
- Test determinizmu cross-browser: Chrome, Firefox i Safari liczą hash danych chunku dla tych samych współrzędnych, a wyniki porównujemy (np. ukryta strona `/debug`).
- Ekran ładowania, favicon, meta tagi, cache assetów z hashem w nazwie (GitHub Pages nie pozwala ustawiać własnych nagłówków).
- **Gotowe gdy:** MVP jest na produkcji (GitHub Pages).

**Razem:** ok. 30–40 dni roboczych. Najwięcej ryzyka niesie M3, dlatego idzie wcześnie, zaraz po terenie.

---

## Stan realizacji (27.11.2026)

Wszystkie etapy M0–M10 są zaimplementowane: 70 testów, lint i build przechodzą.

| Etap | Stan | Uwagi |
|---|---|---|
| M0–M2 | gotowe | |
| M3 | gotowe | Teren nigdy nie wystaje ponad jezdnię na żadnym LOD (test regresji). Wyżej położona droga może lekko „wisieć”; boczne ścianki zakrywają to jak nasyp. |
| M4 | gotowe | Asystent pasa, kolizje z barierą i budynkami. |
| M5 | gotowe | Miasteczka, wsie, zakłady, gospodarstwa, ulice lokalne (skrzyżowania T), budynki, lasy, nazwy i tablice. |
| M6 | gotowe | Cruise jedzie samo; test: 10 minut z losowymi skrętami, ponad 99,5% czasu na jezdni. |
| M7 | gotowe | Motocykl z przechyłem, tir z naczepą przegubową, kamery per pojazd. |
| M8 | gotowe | Niebo, doba w 20 min, okna i latarnie, reflektor, dźwięk syntezowany. |
| M9 | gotowe | Menu, zapis w localStorage, link, mapa pełnoekranowa, dziennik odkryć. |
| M10 | wdrożone | https://flyerdam.github.io/endless-road/ (wcześniej Netlify, wdrożenie ręczne z Netlify CLI). Presety jakości, wyprzedzające wczytywanie danych, strona `?check=determinism`. Automatyczne wdrożenia z `main` przez GitHub Actions. Zostało: sprawdzenie w Firefoxie i Safari. |

Znane uproszczenia MVP: skrzyżowania tylko w węzłach regionów (płaskie place, także dla autostrad), rzadkie przecięcia dróg bez skrzyżowania, brak ruchu ulicznego, kolizje tylko z barierą i budynkami (drzewa są „przenikalne”).

---

## 11. Definicja ukończenia MVP

- [ ] Ten sam seed daje identyczny świat w Chrome, Firefox i Safari (test hashy chunków).
- [ ] Da się jechać w dowolnym kierunku co najmniej 100 km bez błędów, szwów i drgań.
- [ ] Sieć dróg jest spójna: z każdej osady da się dojechać do autostrady.
- [ ] Świat zawiera autostrady, drogi krajowe i lokalne, miasteczka, wsie i zakłady, wszystkie z nazwami.
- [ ] 3 grywalne pojazdy i tryb cruise.
- [ ] Cykl dnia i nocy oraz dźwięk.
- [ ] Mapa, dziennik odkryć, link z seedem i pozycją.
- [ ] Stabilne 60 FPS na średnim laptopie (preset „średni”).
- [ ] Wdrożone na GitHub Pages z automatycznym buildem z repozytorium Git.

---

## 12. Ryzyka i jak je ograniczyć

| Ryzyko | Skutek | Mitigacja |
|---|---|---|
| Drogi wyglądają sztucznie (siatka) | Świat jest nudny | Jitter centrów, zaburzanie splajnów szumem, omijanie zboczy, losowe pomijanie krawędzi przy gwarantowanej spójności |
| Drogi „przecinają” teren lub wiszą w powietrzu | Brzydkie, jazda się psuje | Teren liczony *po* drogach (spłaszczanie), test wizualny z lotu ptaka |
| Różnice float między przeglądarkami | Różne światy z jednego seeda | Decyzje na liczbach całkowitych, własny szum bez trygonometrii, test cross-browser w M10 |
| Przycięcia przy generacji | Psuje relaks | Worker, transferables, kolejka priorytetów, budżet czasu na klatkę przy tworzeniu meshy |
| Drganie po długiej jeździe | Artefakty | Floating origin od M2 |
| Węzły autostradowe są złożone | Rozrost M3 | W MVP uproszczone skrzyżowania lub estakady bez pełnych zjazdów, pełne węzły w kolejnych wersjach |
| Monotonia | Gracz się nudzi | Biomy, zmienna gęstość osad, unikalne obiekty (wiatraki, kominy, jeziora), pora dnia |

---

## 13. Rozwój po MVP

Ocena MVP (27.11.2026): pomysł się broni, ale silnik świata trzeba przebudować. Sieć dróg wygląda jak siatka połączonych punktów. Brakuje dużych miast. Drogi krajowe nie reagują na trudny teren. Ulice w miasteczkach są ubogie. Skrzyżowania (płaskie place, także na autostradzie) są nie do przyjęcia.

Każdy etap kończy się wdrożeniem na GitHub Pages. Zmiany generatora podnoszą `GENERATOR_VERSION` i zamrażają nowy odcisk świata.

### Etap 1 — Porządek i stabilność (krótko)
- Repozytorium git, a potem GitHub i automatyczne wdrożenia z GitHub Pages (lint i testy przed każdym deployem).
- Zapis odporny na zmianę generatora: po zmianie wersji pozycja z zapisu trafia na najbliższą drogę nowego świata zamiast na start.
- Three.js w osobnym pliku (lepszy cache przeglądarki) i ekran ładowania do czasu pierwszych chunków.
- Pomiar płynności w przeglądarce. Determinizm sprawdzony w Firefoxie i Safari (`?check=determinism`).
- **Gotowe gdy:** każdy push na GitHub sam się testuje i wdraża, a nowa wersja generatora nie psuje zapisu.
- **Stan (27.11.2026):** repozytorium git z pierwszym commitem. Zapis i linki przeżywają zmianę generatora (pozycja trafia na najbliższą drogę, dawne odkrycia są wyszarzone w dzienniku). Three.js w osobnym pliku (gra 40 kB gzip, Three.js 142 kB gzip). Przycisk startu czeka na chunki wokół auta. Płynność w Chromium: ok. 160 FPS w 1920×1080 przy 134 km/h, najdłuższa klatka 12 ms w 30 s. Zostało: repozytorium na GitHubie z automatycznymi wdrożeniami oraz Firefox i Safari.

### Etap 2 — Silnik świata v2 (najważniejszy, kilka tygodni)
Cel: świat, który z lotu ptaka i zza kierownicy przypomina prawdziwą sieć osadniczą i drogową.

**2.1 Hierarchia osad**
- Duże miasta co kilkadziesiąt km (rzadka makrosiatka, np. ~40 km z jitterem, przesunięta od gór i jezior). Pod nimi miasta średnie, miasteczka, wsie, przysiółki.
- Wielkość osady wyznacza promień, gęstość zabudowy, liczbę wlotów i udział przemysłu. Miasta przyciągają drogi; między nimi są puste przestrzenie, lasy i pola.

**2.2 Sieć szkieletowa zamiast siatki**
- Autostrady łączą duże miasta: graf bliskości (relative neighborhood / Gabriel) liczony lokalnie z makrokomórek ±2. Bez kierunków „co N-tą kolumnę”.
- Drogi krajowe łączą miasta średnie i miasteczka z miastami. Drogi wojewódzkie i powiatowe łączą miasteczka między sobą i ze wsiami. Każda klasa ma swój graf bliskości, więc sieć jest nieregularna, ale spójna.
- Test: spójność, brak dublujących się równoległych krawędzi, z każdej wsi da się dojechać do autostrady.

**2.3 Trasowanie zależne od terenu**
- Trasa drogi krajowej powstaje z wyszukiwania najtańszej ścieżki (A\* na rzadkiej siatce w korytarzu między węzłami). Koszt to nachylenie, woda i długość, liczone deterministycznie na liczbach całkowitych.
- W górach i na pagórkach drogi kluczą: wiją się dolinami, okrążają wzgórza, a w ostateczności robią serpentyny. Na równinie są prawie proste.
- Autostrada ma duże promienie łuków i ograniczone pochylenie. Teren pokonuje nasypami, przekopami i wiaduktami, nie zakrętami.
- Promień łuku dopasowany do klasy drogi. Cruise i drogowskazy dostają bezpieczną prędkość z krzywizny.

**2.4 Jeden generator ulic dla każdej osady**
- Rozrost ulic wzdłuż pola kierunków (tensor field): regularne kwartały w centrum, organiczne ulice na obrzeżach, dopasowanie do terenu i wody.
- Szkielet miasta: wloty dróg krajowych przechodzą w arterie, obwodnica, centrum z rynkiem, osiedla bloków, domy jednorodzinne, strefy przemysłowe przy wylotach i węzłach autostrady (hale, magazyny, kominy, bocznice).
- Kwartały dzielone na działki. Typ zabudowy zależy od odległości od centrum i od klasy ulicy.
- Ten sam mechanizm w mniejszej skali: miasteczko (rynek i kilka ulic plus osiedle), wieś (ulicówka, owalnica, przysiółki), zakład z drogą dojazdową i placem.

**2.5 Skrzyżowania dróg zwykłych**
- Prawdziwa geometria zamiast placów: łuki krawędzi jezdni, pasy do skrętu, wyspy kanalizujące, linie zatrzymania, przejścia dla pieszych w osadach, znaki pierwszeństwa.
- Typy dobierane do klas i kątów dróg: T, X, Y, skrzyżowanie z przesunięciem, rondo (miasta, przecięcia dróg krajowych), sygnalizacja w dużych miastach.
- Przecięcia dróg bez skrzyżowania znikają: każde przecięcie to skrzyżowanie albo wiadukt.

**2.6 Węzły autostradowe i wielopoziomowość**
- Bezkolizyjne węzły: koniczyna, trąbka, karo (diament), węzeł autostrada–autostrada. Mają łącznice, pasy wyłączania i włączania oraz wiadukty.
- Przecięcie autostrady z drogą bez węzła to wiadukt. Do tego MOP-y i stacje paliw.
- Silnik musi znać kilka poziomów dróg: teren nie jest spłaszczany pod wiaduktem, `roadAt` wybiera jezdnię po wysokości pojazdu, geometria ma przęsła i podpory.
- Cruise, śledzenie trasy i drogowskazy obsługują zjazdy („Zjazd 23 Kępice”) zamiast wyboru wylotu na placu.

**2.7 Rzeki i mosty (rozszerzenie, gdy wielopoziomowość już działa)**
- Rzeki płynące dolinami do jezior, mosty na każdej drodze, która je przecina.

**2.8 Wydajność i narzędzia**
- Generacja miasta jest cięższa: cache w obrębie komórki miasta, budżet ms na chunk w workerze, LOD budynków.
- Podgląd 2D sieci i ulic (strona debug) do szybkiej oceny wyglądu bez jazdy.

Kolejność: 2.1 i 2.2 (widać od razu na mapie), 2.3, 2.4, 2.5, 2.6, potem 2.7. Każdy krok to osobna wersja generatora i osobne wdrożenie.

**Stan (27.11.2026): 2.1 i 2.2 gotowe (generator v2).**
- Każda komórka 4 km ma jeden węzeł przesunięty nawet o 40% komórki, więc węzły nie tworzą kraty. Duże miasto przypada na makrokomórkę 40 km (odstępy ok. 20–60 km), miasto średnie albo większe miasteczko na komórkę 20 km. Pozostałe węzły to w ok. 28% miasteczka, a reszta to wsie.
- Graf bazowy to graf Gabriela węzłów, planarny. Autostrady (RNG dużych miast) i drogi krajowe (RNG miast) to najtańsze ścieżki A\* po tym grafie w korytarzu wokół odcinka miasto–miasto; koszt rośnie z nachyleniem i wodą. Drogi wojewódzkie to krawędzie RNG wszystkich węzłów. Test sprawdza, że cięciwy dróg się nie krzyżują.
- Nowa klasa drogi: wojewódzka (DW, węższa). Numery A i DK należą do całej trasy, więc nie zmieniają się na kolejnych odcinkach.
- Miasta są większe (duże miasto ma promień 1,1–1,6 km i dwa poziomy ulic) i mają strefy przemysłowe na wylotach. Wzdłuż autostrad nie ma zabudowy ani zjazdów.
- Strona `/network.html` pokazuje sieć z góry (seed, x, z, km w adresie).
- Koszt: pierwsze wyliczenie okolicy to ok. 0,35–0,45 s na wątek. W czasie jazdy trasy liczą się z wyprzedzeniem w małych kawałkach; symulacja przejazdu 40 km dała jedną klatkę 37 ms.
- Tymczasowo, do kolejnych kroków: autostrady przecinają inne drogi w poziomie na placach skrzyżowań (2.6), a ulice miast to wciąż „rybia ość” od dróg (2.4).

**Stan (27.11.2026): 2.3 gotowe (generator v3).**
- Każda droga sieci jest trasowana w korytarzu wokół prostej między węzłami (`edgeRouting.ts`): stacje co 120–250 m, kilkanaście przesunięć w bok, programowanie dynamiczne drugiego rzędu. Koszt: długość, podjazdy (mocno powyżej limitu nachylenia klasy), woda, odejście i krzywizna. Korytarz rozszerza się od węzła kwadratowo, więc droga wychodzi z węzła prosto.
- Wynik (3 seedy): przy drogach krajowych i wojewódzkich 95% punktów jezdni leży najwyżej 6–7 m od naturalnego terenu (wcześniej 13–31 m). Wojewódzkie wydłużają się średnio o 6% (najwięcej o 37%), krajowe o 3–4%, autostrady o mniej niż 1%. Między węzłami autostrady mają łuki o promieniu od ok. 300 m, w 95% ponad 1 km; krajowe od 70 m; wojewódzkie mają pojedyncze ciasne zakręty od ok. 25 m.
- Trasy autostrad i dróg krajowych płacą za skręt w węźle (A\* ze stanem „skąd–dokąd”), więc autostrada przechodzi przez węzły prawie prosto.
- Brak przecięć: punkt trasy musi być wyraźnie bliżej własnej cięciwy niż każdej innej; test sprawdza przecięcia gotowych krzywych.
- Prawdziwych serpentyn (zawracanie o 180°) jeszcze nie ma: pod stromą górę droga idzie zakosami w poprzek korytarza, a resztę różnicy pokonuje przekopem.
- Koszt: budowa drogi trwa ok. 3–4 ms; symulacja przejazdu 40 km dała 4 klatki powyżej 16 ms (najdłuższa 51 ms). Do poprawy przy okazji 2.8 (budowa kształtu dróg w mniejszych kawałkach albo w workerze).

**Stan (27.11.2026): 2.4 gotowe (generator v4).**
- Jeden generator ulic (`streetPlan.ts`) dla dużego miasta, miasta, miasteczka i wsi w węźle. Siatka jest zorientowana wzdłuż głównej drogi przez miejscowość. Kwartały mają ok. 85 m w centrum i do 200 m na obrzeżach, a węzły siatki są przesunięte tym mocniej, im dalej od centrum. Kształt wyznacza szum, woda i stromizny (do ok. 20%).
- Ulice przecinające drogi krajowe i wojewódzkie kończą się na nich skrzyżowaniami T. Przy autostradzie ulic nie ma. Wyloty z placu w centrum łączą sektory rozcięte drogami. Odpada wszystko, co nie łączy się z siecią (test).
- Wysokości węzłów siatki są wspólne, więc na skrzyżowaniach jezdnie leżą równo. Nachylenie ulic jest ograniczone wyrównaniem węzłów i przekopami.
- Rynek to kwartał najbliżej centrum z czterema ulicami, z ratuszem i bez zwykłej zabudowy.
- Strefy zabudowy: w centrum kamienice (nowy typ budynku) i sklepy w pierzei, dalej bloki, sklepy i domy, na obrzeżach domy. W dużych miastach i miastach są sektory przemysłowe (hale, kominy, silosy) w stronę wybranych wylotów. Duże miasto ma do 3 kościołów, miasto 2.
- Duże miasto ma ok. 35 km ulic i ok. 1200–1500 budynków. Plan liczy się w ok. 60 ms, budynki w ok. 170 ms. Chunk w mieście liczy się w ok. 15 ms (latarnie są teraz zapamiętywane per osada). Pierwszy chunk dużego miasta w wątku trwa ok. 1,2 s.
- Zostało na później: rynek jest trawiasty (bez nawierzchni), nie ma obwodnicy. Wsie przy drogach (poza węzłami) zostały ulicówkami z kilkoma bocznymi uliczkami. Kliny między dwiema autostradami w centrum dużego miasta są puste, bo nie ma do nich dojazdu bez skrzyżowania z autostradą (2.6).

**Stan (27.11.2026): 2.5 i 2.6 gotowe (generator v5).**
- Autostrady są bezkolizyjne. W każdym węźle dwie autostrady z przeciwnych stron tworzą parę przelotową. Najprostsza para przechodzi nad placem wiaduktem (+7,5 m), druga ewentualnie na +15 m. Drogi naziemne (krajowe, wojewódzkie, kończące się autostrady) spotykają się pod spodem. Nie ma już skrzyżowań autostrady w poziomie z innymi drogami (`junctions.ts`).
- Płyta mostu sięga tak daleko, jak daleko pod autostradą biegną niższe drogi (zwykle 30–55 m w każdą stronę). Pod płytą teren nie jest nasypywany. Most ma płytę, barierki, filary co 25 m (nigdy na jezdni pod spodem) i przyczółki. Drogi krajowe i wojewódzkie przechodzą pod autostradą płasko.
- Węzły typu romb: zjazd odchodzi od zewnętrznego pasa ok. 430 m przed węzłem i schodzi na plac, wjazd lustrzanie. Zjazdy są przy miasteczkach i większych miejscowościach, przy drogach krajowych i przy ok. 35% wsi (wychodzi co ok. 8–12 km). Zjazdu nie ma w ćwiartce, w której inna droga biegnie blisko autostrady.
- Pojazd wybiera jezdnię według swojej wysokości (most nad nim i droga pod mostem się nie liczą), a z płyty mostu nie da się zjechać. Śledzenie trasy zna zjazdy (decyzja przed rozwidleniem, drogowskaz „Zjazd za …”), wjazdy i powrót na autostradę w miejscu styku. Cruise zjeżdża i wjeżdża sam (test).
- Skrzyżowania w terenie (`junctionGeometry.ts`): plac z wyokrągleniami krawędzi między wlotami zamiast koła. Droga z pierwszeństwem to para wlotów najwyższej klasy na wprost, pozostałe mają linię „zęby rekina” i znak ustąp pierwszeństwa. Główne wloty mają znak drogi z pierwszeństwem. W miejscowościach są przejścia dla pieszych, na podporządkowanych wlotach przy drogach krajowych malowane wysepki, a w miastach od 3 wlotów sygnalizacja świetlna (świeci nocą).
- Zostało na później: ronda, pasy do skrętu, węzły autostrada–autostrada z łącznicami (dziś zmiana autostrady przez plac), autostrady omijające centra dużych miast (obwodnice), skarpy nasypów pod wiaduktami bywają strome i kanciaste.

**Stan (27.11.2026): poprawki po testach na seedzie „polska” (generator v6).**
- Autostrada skręcająca w węźle o więcej niż ok. 53° nie dostawała wiaduktu i krzyżowała się z drogami w poziomie. Teraz dwie części tej samej trasy zawsze tworzą parę przelotową.
- Skrzyżowania z 5 i więcej wlotami: w takich węzłach znika najdłuższa droga wojewódzka. Na 441 węzłów rozkład liczby dróg naziemnych to 3 (najczęściej), 4 (ok. 20%), a 5–6 tylko w ok. 3 węzłach. Zjazdy nie kończą się już na placu w węźle, tylko skrzyżowaniem T na drodze poprzecznej ok. 60 m dalej, jak w prawdziwym węźle typu romb.
- Węzły autostrada–autostrada: łącznice na każdy skręt. W prawo łącznica zewnętrzna w klinie między ramionami, w lewo pętla jak w koniczynie (zjazd za węzłem, zawrót o 270°, włączenie przed węzłem). Łącznice trzymają się co najmniej 20 m od autostrad (test), a cruise przejeżdża obiema (test).
- Ronda w miejscowościach przy 4 wlotach albo w mieście przy 3 z dwiema krajowymi: wyspa z krawężnikiem i trawą, jezdnia okrężna z liniami, ustąp pierwszeństwa na wlotach. Wyspa ma kolizję, a cruise jedzie łukiem przeciwnie do ruchu wskazówek zegara (test: każdy wylot, bez wjazdu na wyspę).
- Linie na skrzyżowaniach: krawędzie jezdni wzdłuż wyokrągleń i przerywane linie prowadzące drogi z pierwszeństwem.
- Drogowskazy kierunkowe 70 m przed skrzyżowaniami: niebieska tablica, wiersz na każdy wylot (strzałka, numer drogi, miejscowość), autostrady na zielono.
- Miasta: budynki sprawdzają cały obwód (co 5 m), więc nie stają na ulicach ani w węzłach autostradowych. Są chodniki z krawężnikami wzdłuż zabudowanych ulic, przystanki autobusowe (wiata, ławka, znak) na drogach przez miejscowości i rynek z brukiem, drzewami, ławkami i ratuszem, tylko na płaskim kwartale.
- Lasy są gęstsze (drobniejsza siatka drzew, większe zalesienie). Super auto do debugowania: klawisz 4, 500 km/h.
- Wyprzedzające liczenie sięga 2,5 km i przy długiej kolejce ma większy budżet. Przejazd 40 km poza startem: dwie klatki powyżej 30 ms.
- Wciąż brakuje realizmu w miastach: parkingów, stacji paliw, linii energetycznych, ogrodzeń, zieleni miejskiej (parki, szpalery), zróżnicowanych dachów i wysokości, ruchu ulicznego i pieszych. Brakuje też pasów do skrętu i łącznic w lewo przy autostradach kończących się w węźle (dziś przez plac). Wydajność: wjazd w nowy obszar 40 km daje kilka klatek 30–50 ms (liczenie tras); kandydat do przeniesienia do workera.

**Stan (27.11.2026): druga runda poprawek z seeda „polska” (generator v7).**
- Niewidzialna ściana na wiadukcie w Chełmniku: pod autostradą jest rondo, a kolizja wyspy ronda (jak budynków) była płaska, więc auto na moście uderzało w wyspę pod spodem. Przeszkody mają teraz zakres wysokości i nie działają na innym poziomie (test odtwarza stary błąd).
- Zszywanie dróg: ostatni odcinek ulicy rysował się w całości aż do osi drogi, z której odchodzi, a ulica pod spadkiem wystawała ponad jezdnię jak próg. Jezdnie są teraz przycinane dokładnie na końcu, wlot ulicy jest płaski przez 6 m za krawędzią drogi (i 4 m wokół skrzyżowań ulic), a chodniki kończą się na krawędzi każdej jezdni, która je przecina (sprawdzane co ok. 1 m).
- Łącznice autostrada–autostrada w metropoliach przecinały drogi krajowe bez mostu (w poziomie albo nasypem nad zakopaną drogą). Teraz wznoszą się nad nimi na most z prześwitem co najmniej 6,5 m (test); drogi mają ogólne płyty mostów w środku odcinka (`bridges`).
- Zjazdy z autostrady są w każdej miejscowości, nad której drogami autostrada przechodzi (na „polska” 97 węzłów zamiast 53). W węzłach kilku autostrad zjazd do miasta dostaje każda ćwiartka, przez którą nie biegnie łącznica; w pełnej koniczynie (4 ramiona) do miasta prowadzą zjazdy w sąsiednich miejscowościach.
- Znaki: za każdym węzłem tablica potwierdzająca kierunek (numer drogi, najbliższa miejscowość i następna na trasie z odległością), na autostradzie zielone tablice 1000 i 500 m przed zjazdem i łącznicą. Prawy przycisk myszy nie zaznacza już tekstu ani nie otwiera menu.
- Zostało: zjazdy do centrum w pełnych koniczynach (obwodnice albo zjazdy zbiorcze), kanciaste przejście ulicy z płaskiego wlotu w spadek.

**Stan (27.11.2026): trzy błędy krytyczne z seeda „podlasie-8094” (generator v8).**
- „Dwa światy” (droga pod terenem, las na jezdni): zjazdy przy wygiętej autostradzie przelotowej były prowadzone w układzie prostej osi węzła i ok. 90 m od węzła wchodziły pod autostradę poza płytą mostu, a teren w rdzeniu był przycinany do niższej drogi, więc wyższa wisiała nad dziurą. Punkty zjazdu liczymy teraz względem rzeczywistej jezdni; zjazd przecinający inną drogę przechodzi nad nią mostem albo nie powstaje. Teren przy kilku drogach to średnia ważona ich wpływem i bliskością nawierzchni (bez uskoku, gdy zaczyna „wygrywać” inna droga, np. ulica wychodząca z placu). Testy: każde przecięcie dróg to skrzyżowanie albo most z prześwitem > 6 m, a siatka terenu na żadnym LOD nie wystaje ponad oś jezdni.
- Autostrady nie kończą się na placu. Trzy autostrady w węźle: najprostsza para jest przelotowa (może skręcić do ok. 75°), a trzecia to trzon węzła trąbkowego: kończy się 270 m przed węzłem i rozchodzi łącznicami w prawo (kliny) i w lewo (przejazd prosto mostem nad autostradą i placem, potem łuk wokół pętli; z drugiej strony pętla za węzłem i ten sam most). Cruise przejeżdża wszystkie cztery łącznice (testy). Jedyna autostrada w węźle (rzadkie, np. „baltyk”) przechodzi przed nim w drogę krajową: bariera kończy się, a jezdnia zwęża się na 90 m. Łącznice autostrada–autostrada nie są już liczone jako wloty placu (dawały metropolie z 9 wlotami).
- Zszywanie: końce dróg na krawędzi innej jezdni (ulica na drodze sieci, ulica na ulicy w T, zjazd na drodze poprzecznej) są docinane osobno dla każdego pasa przekroju, dokładnie do krawędzi drogi nadrzędnej. Wloty ulic: kąt co najmniej ok. 40°, nie bliżej placu niż 35 m, odstęp 45 m wzdłuż drogi, jedna ulica z każdej strony wlotu, a wloty z przeciwnych stron bliżej niż 14 m łączą się w krzyżówkę. Wyloty z placu nie przecinają ulic siatki, ulice nie przecinają łącznic (pod mostem łącznicy mogą przejść).
- „Kalafior”: w węźle najwyżej 4 drogi naziemne (nadmiarowe wojewódzkie znikają, gdy drugi koniec ma co najmniej 3 drogi, więc bez ślepych końców), zjazdy do miasta tylko z jednej pary przelotowej, na placu najwyżej 5 wlotów.
- Zostało: drogi niższej klasy dochodzące do drogi wyższej klasy przed węzłem (skrzyżowanie T w środku odcinka sieci) zamiast znikania nadmiarowej drogi wojewódzkiej.

**Stan (27.11.2026): łącznice, pasy wyłączenia i tunele (generator v9).**
- Łącznice i zjazdy to gotowe „wzorce” z łuków o stałym promieniu i odcinków prostych (krzywe Dubinsa, `interchangePaths.ts`, bez trygonometrii): skręt w prawo (łuk 160→90 m, szukany coraz dalej od węzła, aż omija obie autostrady), pętla koniczyny (65 m), węzeł trąbkowy (pętla i przejazd mostem współśrodkowo wokół niej), zjazdy do placu i na drogę poprzeczną (55 m). Wcześniej krzywa przez kilka punktów dawała pętelki o promieniu 2–5 m.
- Pas wyłączenia i włączenia: łącznica zaczyna się przy krawędzi pasa autostrady z zerową szerokością, poszerza na 60 m, biegnie 100 m równolegle jak dodatkowy pas i dopiero odbija (pętle: 50 + 40 m).
- Każdy kierunek w węźle autostrad: przy czterech autostradach wybieramy podział na dwie pary przelotowe (pełna koniczyna); test sprawdza wszystkie kierunki na 7 seedach.
- Tunele: gdzie przekop byłby głębszy niż 20 m (na osi i przy krawędziach), portale przy 10 m, co najmniej 100 m, z dala od węzłów (autostrady 900 m, inne 250 m). Teren nad tunelem zostaje, w środku ściany, sklepienie, chodniki i lampy, na końcach portale. Pojazd i kamera trzymają się jezdni w tunelu, zabudowa i ulice omijają tunele.
- Zostało: ok. 3% ćwiartek bez zjazdu (zjazd przeciąłby inną drogę, a most się nie mieści; lepiej zakończyć go skrzyżowaniem T na tej drodze).

**Stan (3.12.2026): siedem błędów z seedów „polska” i „kaszuby-8104” (generator v10).**
- Łącznice jedną bryłą z autostradą: pasy wyłączenia i włączenia są przypięte do wysokości jezdni autostrady (do 200 m wzdłuż, potem łagodne wyjście), a profil łącznicy jest wyrównywany do dopuszczalnego spadku między przypiętymi punktami. Łącznica bardziej stroma niż 1,5× limit albo przechodząca pod inną drogą z prześwitem < 6,6 m nie powstaje. Test: pasy leżą na wysokości autostrady z dokładnością 0,1 m.
- Skrzyżowania dróg różnych klas mają zaokrąglone wloty (łuki 6–12 m zależnie od klasy) ze skarpą, a linia krawędziowa drogi nadrzędnej jest w wylocie przerwana.
- Nasypy: drogi krajowe i wojewódzkie idą po terenie, a gdzie nasyp przekroczyłby ok. 9 m, powstaje wiadukt (`bridges`). Test: poza mostami nasyp < 9,5 m.
- Tunele: siatka terenu jest przecinana na płaszczyźnie portalu (`tunnelPortals.ts`), a uskok przykrywa ściana czołowa ze skrzydłami. Test: żaden trójkąt terenu nie zasłania wlotu na LOD 0 i 1.
- Miasta: ulice rosną od rynku osiami wzdłuż dróg wylotowych, z odgałęzieniami we wspólnych punktach po obu stronach (siatka zamiast trójkątów). Odrzucane są krzyżówki na mostach i w tunelach, odcinki współliniowe i przecinające autostradę. Każde miasto ma rynek: park z pomnikiem, plac z pomnikiem, plac z ratuszem, albo rondo z pomnikiem na wyspie. Kościoły i sklepy skupiają się przy rynku, bloki rosną na zewnątrz.
- Wsie i okolica: pola uprawne w pasach o różnej orientacji tam, gdzie jest płasko i bez lasu (`fields.ts`). Zagrody z dojazdami przy polach, domy wzdłuż istniejących dróg, we wsi najwyżej 2 sklepy i bez bloków, leśniczówki z dojazdem w głębi lasu.
- Podwójne chunki: przy zmianie seeda streaming nie usuwał starych siatek ze sceny. Teraz czyści całą grupę; zszywanie dróg sprawdzane jest na 4 seedach, w tym losowych.
- Zostało: miasto bez ulic, gdy dojazd prawie w całości jest wiaduktem (np. „mazury” 5,8); drobne przekroczenie tolerancji LOD1 przy ulicy w „tatry-3” (t6,7).

**Stan (4.12.2026): eksploracja, zakłady, fizyka i nowe pojazdy (generator v11).**
- Zjazdy: pobocze łącznic w kolorze jezdni (bez jasnego pasa).
- Tunele: fartuchy siatki na granicach chunków są przycinane pod sklepieniem (`tunnelRoofFloor`); test sprawdza wnętrze tunelu na LOD 0–2.
- Ronda: wyspa jest przeszkodą w kształcie koła, a nie kwadratu (niewidzialna ściana na jezdni ronda).
- Duże miasta: zawsze rynek, ulice lekko wygięte i z przesunięciami (koniec idealnej siatki), parki w kwartałach, gęstsza zabudowa (kamienice w podwórzach, drugi rząd domów).
- Eksploracja: drogi gruntowe (koleiny, środek z trawą) do leśnych chatek, domków nad jeziorkami, gospodarstw i leśniczówek, tylko od dróg krajowych i niższych, nigdy od autostrad.
- Zakłady: ogrodzony plac z bramą i szlabanem, hale, magazyn, biurowiec, zbiorniki lub silosy, komin.
- Fizyka: poślizg boczny (przyczepność opon i nawierzchni), ręczny wprowadza w poślizg; dym spod opon, kurz na gruncie i trawie (`tireEffects.ts`), pisk opon.
- Pojazdy: szczegółowe modele auta i terenówki (nadkola, słupki, lusterka, tablice, felgi ze szprychami, kierownica w kabinie), detale tira. Nowa terenówka (klawisz 4) traci na gruncie i trawie dużo mniej niż auto; super auto pod klawiszem 5.
- Menu: wpisany seed przełącza główny przycisk na „Ruszaj w świat …” (bez Entera), przycisk „Zacznij ten świat od nowa” z potwierdzeniem.
- Wersja mobilna: przyciski dotykowe (`touchControls.ts`) jako wirtualne klawisze: ◀ ▶, gaz, hamulec, ręczny, pasek akcji (cruise, kamera, mapa, światła, powrót na drogę). Obrót kamery palcem, stuknięcie w pełną mapę przybliża, pełny ekran po starcie, układ HUD dla pionu i poziomu, `?touch=1` wymusza sterowanie dotykowe na komputerze.

**Stan (4.12.2026): gęsta sieć tras terenowych (generator v13).**
- Dlaczego w v12 tras prawie nie było: najwyżej jedna trasa na całą drogę regionalną lub krajową (odcinek ok. 4 km), do tego los 60%, a cel trasy wybierany w dowolnym kierunku, także za drogą, więc trasa po wymuszonym odjeździe zawracała na gospodarza i ginęła w pierwszych 100 m. Na 16 regionach zostawało 1–4 tras wobec ok. 50 km dojazdów do zagród. Mapa w ogóle nie rysowała tras, tylko ulice osad.
- Magistrale (długie trasy przez pustki) w komórkach 2 × 2 regiony (8 km): mapa odległości od dróg i osad (siatka 100 m) wskazuje parę miejsc na drogach, której cięciwa najgłębiej wchodzi w pustkę i nie przecina innej drogi; trasa biegnie między nimi (A\* po siatce 40 m, `trailRouting.ts`) z wlotem T na obu końcach, mapa odległości się aktualizuje i całość się powtarza. Pustka bez drogi po drugiej stronie dostaje ślepą magistralę w głąb. Zachłanny marsz krok po kroku zakleszczał się przy jeziorach i stokach, stąd A\*.
- Trasy regionów (pnie od dróg regionalnych i krajowych co ok. 380 m, odgałęzienia od magistral i od siebie) nie wychodzą poza swój region (30 m od granicy), a magistrale poza swoją komórkę. Komórka liczy trasy po kolei, każda omija wcześniejsze, więc wynik nie zależy od kolejności ładowania.
- Prowadzenie: kara rosnąca z bliskością innych dróg, własnego wcześniejszego odcinka i granicy komórki (bez równoległych „torów” i sunięcia wzdłuż granicy), płynność ważniejsza niż losowość, koniec trasy, gdy cel zostaje za nią (bez pętelek). Profil: granice nachylenia od obu wlotów, zaokrąglenie załamań (inaczej teren wystaje nad jezdnię na ostrym przejściu −20% → +20%).
- Wynik: ok. 1,2–1,5 km tras na km² (wcześniej ok. 0,01), w tym ok. 0,5 km/km² magistral. Koszt: ok. 60 ms na region; magistrale liczone przyrostowo (`TrailLayer.warmup` w `Prefetcher`, krok ≤ ok. 75 ms), trasy regionów po jednym regionie na zadanie. Trasy są na mapie (brązowa przerywana linia) i w odcisku świata.

**Stan (4.12.2026): fizyka jazdy od zera, silnik i biegi, efekty opon (bez zmiany świata).**
- Bryła sztywna z zawieszeniem na każdym kole, kolizje karoserii (punkty obrysu z kontaktem sprężystym i impulsem na ścianach), dachowanie bez „wybuchu” (ograniczona prędkość kątowa, po 1,8 s leżenia nieruchomo pomoc w stawianiu na koła).
- Opona: poślizg wzdłużny i boczny osobno, krzywa siły z opadem do tarcia ślizgowego (ok. 0,81 szczytu), wzajemne osłabianie składowych (`tire.ts`). Napędzane koło buksujące traci część przyczepności bocznej, ale nie całą: drift jest możliwy i da się nim prowadzić. Całkowanie obrotu koła niejawne, ze sztywnością siecznej, żeby krok nie przeskakiwał szczytu krzywej.
- Silnik (`engine.ts`): tabela momentu po obrotach, hamowanie silnikiem, regulator biegu jałowego, odcięcie na ograniczniku, sprzęgło z regulatorem ruszania, zmiana biegu 0,32 s, automat z kick-downem i histerezą (obroty z prędkości względem ziemi, więc buksowanie nie wywołuje podbiegów), skrzynia ręczna (X, E/Q). Parametry w `EngineSpec` w `specs.ts`.
- Kontrola trakcji (tylko auto debug): sprzężenie od poślizgu kół tnie moment u źródła, w poślizgu bocznym i z ręcznym dopuszcza większe buksowanie. Ograniczniki wheelie i stoppie motocykla; kierowca motocykla tłumi też obrót wokół osi pionowej.
- Trawa spowalnia mniej (crr 0,06 + człon prędkościowy; wcześniej auto ledwo dojeżdżało do 50 km/h). Auto debug (klawisz 5, przycisk w menu na telefonie) osiąga 1000 km/h; przyczepność oponom obniżono, żeby dało się driftować.
- Cruise liczy krzywiznę od stycznej drogi, nie od kursu auta: znoszenie motocykla nie jest brane za zakręt (wcześniej hamował w pochyleniu i się przewracał).
- Efekty: dym i kurz emituje każde koło z własnego poślizgu (`Vehicle.wheelViews`), ślady opon (`skidMarks.ts`) to wstęgi czworokątów w buforze cyklicznym względem kotwicy (odporne na floating origin). Kamera patrzy na środek pojazdu.

**Stan (4.12.2026): gruntówki w skali, kałuże, prowadzenie, silniki z dźwiękiem, fastback i motocykl ADV (generator v14).**
- Gruntówka ma własną szerokość nawierzchni (`DIRT_HALF_WIDTH` 2,2 m, `halfWidthOf` w `roads.ts`), jest cała brązowa z ledwie ciemniejszymi koleinami pod rozstawem kół. Teren nadal spłaszcza pas klasy drogi (`ROAD_SPECS`), więc po bokach zostaje trawiaste pobocze, a dalsze LOD nie wystają nad jezdnię; węższą nawierzchnię uwzględnia `RoadField.pick` (fizyka). Trasowanie i profil tras liczone jak w v13, docięcie wylotów od widocznej nawierzchni.
- Kałuże (`world/puddles.ts`): co ok. 150 m na płaskim odcinku trasy, z seeda trasy; elipsa wody z mokrą obwódką w geometrii dróg, pod kołem nawierzchnia `puddle` (śliska, hamuje, bryzga zamiast kurzu).
- Skręt: limit kąta to przyspieszenie boczne plus zapas `steerMargin` (ok. 6°), żeby przy dużej prędkości dało się dojść do szczytu przyczepności przednich opon. Wcześniej przód nigdy nie dochodził do szczytu, więc auto było „tępe”, a granicę wyznaczał tył (nadsterowność). Stabilizatory (`antiRoll`, przód sztywniejszy) dają na granicy lekką podsterowność zamiast obrotu.
- Silniki: krzywe z „płaskim stołem” momentu (turbo), turbo z opóźnieniem doładowania (`TurboSpec`, `Powertrain.boost`), ruszanie na obrotach powyżej progu doładowania. Auto: R4 2.0 turbo, RWD (pełny gaz z miejsca zrywa przyczepność); terenówka 4×4 i tir: R6 turbodiesel; motocykl ADV: V2 90°; nowy fastback (klawisz 6): V8 5.0 z wałem krzyżowym, RWD. Kontrola trakcji tylko w aucie debug.
- Dźwięk silnika (`audio/engineSynth.ts` w AudioWorklecie): z prawdziwych obrotów, przepustnicy i doładowania; każdy zapłon wg kolejności dla układu cylindrów pobudza rezonatory kolektora swojego banku (V8: nierówne odstępy na bank → bulgot), diesel dokłada stukot spalania, turbo gwizd turbiny, szum sprężarki i syk / trzepot upustu, na ograniczniku wypadają zapłony.
- R wraca na najbliższą drogę dowolnego rodzaju (`roadsAround`), na gruntówce środkiem jezdni.

**Gotowe gdy:** co kilkadziesiąt km jest duże miasto z ulicami, osiedlami i strefą przemysłową. Drogi krajowe kluczą w górach. Na autostradzie nie ma żadnego skrzyżowania w poziomie. Każde skrzyżowanie drogi krajowej ma pełną geometrię.

### Etap 3 — Planowanie trasy
- Kliknięcie miejscowości na mapie wyznacza trasę (A\* po grafie dróg). Cruise sam wybiera zjazdy, a mapa i drogowskazy prowadzą do celu.

### Etap 4 — Żywy świat
- Ruch uliczny: auta, ciężarówki, ciągniki na tej samej logice co cruise, pojawiające się i znikające wokół gracza.
- Kolizje z drzewami i latarniami.

### Etap 5 — Atmosfera
- Pogoda i pory roku z seeda i czasu (deszcz, mgła o świcie, śnieg).
- Proceduralne radio i ambient muzyczny.
- Tryb fotograficzny i „pocztówki” z linkiem do miejsca.

### Etap 6 — Odkrywanie
- Unikalne miejsca: punkty widokowe, wiatraki, zamki, latarnie morskie. Statystyki podróży i „pieczątki” miejscowości.
- Krainy o różnym charakterze: pojezierze, góry, równiny rolnicze, wybrzeże.

### Etap 7 — Inne urządzenia
- Sterowanie dotykowe, preset dla telefonów, PWA offline, zmiana klawiszy i ustawienia kamery.
- Później: zapis w chmurze i współdzielone pocztówki (Netlify Functions i baza danych).

### Etap 8 — Multiplayer (koncepcja)

**Punkt wyjścia.** Świat jest czystą funkcją (seed, wersja generatora), więc uczestnicy nie muszą przesyłać terenu, dróg ani budynków. Przesyłamy tylko stan dynamiczny: pozycje i sterowanie pojazdów graczy, a w przyszłości także ruch uliczny. Sesja to para `seed + v` z linku, czyli ten sam świat dla wszystkich, którzy mają ten link.

**Dlaczego nie lockstep.** Deterministyczna synchronizacja wejść (wszyscy liczą to samo i wymieniają tylko sterowanie) wymaga, by fizyka dawała identyczne wyniki w każdej przeglądarce. Dla `Math.sin/cos` i sumowania w różnej kolejności to nie jest gwarantowane, więc odpada. Zamiast tego: **synchronizacja stanu z interpolacją po stronie odbiorcy** (snapshoty co 50–100 ms, bufor ok. 100–150 ms, ekstrapolacja z prędkości).

**Ruch uliczny bez wysyłania stanu.** Ruch NPC może być funkcją czasu: każdy pojazd startuje z węzła grafu dróg o ustalonym czasie (z seeda), jedzie stałą prędkością po krawędziach, a pozycja to `f(seed, t)`. Wtedy wszyscy widzą te same auta w tym samym miejscu bez serwera. Wymaga to, żeby ruch NPC nie zależał od gracza (np. bez reagowania na niego), albo żeby reagowanie było tylko kosmetyczne.

**Architektura do wyboru:**

| Wariant | Jak działa | Plusy | Minusy |
|---|---|---|---|
| A. Duch z nagrania (async) | Zapis trajektorii przejazdu (stan co 0,1 s) i odtwarzanie jako „cień” | Bez serwera, zero kosztów, działa od razu | Brak udziału na żywo |
| B. Przekaźnik (relay) | Pokój = `seed + v`, serwer tylko przekazuje snapshoty; klient liczy własną fizykę | Prosto, tanio, stabilne | Brak autorytetu serwera (do relaksu wystarcza) |
| C. P2P (WebRTC) | Gracze łączą się bezpośrednio, Netlify Function tylko wymienia oferty SDP | Bez stałego serwera | NAT wymaga serwera TURN; sensowne do ok. 4–8 graczy |
| D. Serwer autorytatywny | Serwer liczy fizykę, klienci wysyłają wejścia | Brak oszustw, spójny stan | Najdroższe; wymaga backendu z WebSocketami |

Netlify Functions to krótkie żądania HTTP, więc nie utrzymają połączenia w czasie rzeczywistym. Do wariantów B i D potrzebny jest zewnętrzny serwer WebSocket (np. usługa typu PartyKit, Cloudflare Durable Objects lub własny kontener).

**Protokół (wariant B).**
- Wiadomość co ok. 66 ms: `id`, czas nadawcy, `x, z, y` (float64, współrzędne świata), `yaw, pitch, roll`, prędkość, typ pojazdu, nawierzchnia.
- Zegar: wymiana pingów, żeby przeliczać czas nadawcy na czas lokalny.
- Zasięg: wysyłamy tylko graczy w promieniu kilku chunków (podział na chunki już istnieje).
- Teleport: gdy błąd pozycji przekracza próg (np. 20 m), nie interpolujemy, tylko skaczemy.

**Kolizje między graczami.** Na początku duchy bez fizyki, czyli przenikanie. Później: lekki „soft collision” na podstawie obrysów z `Ground.buildings`, z tym że obrys innego gracza jest dokładany tylko po stronie klienta (bez autorytetu).

**Plan etapów:**
1. Nagrania przejazdów i duch (wariant A). Mała praca, pokazuje wartość sieci bez infrastruktury.
2. Pokój przez przekaźnik (wariant B) dla linku `seed + v`, z interpolacją i kanałem presence.
3. Wspólny ruch uliczny jako funkcja czasu (bez synchronizacji NPC).
4. Ewentualnie P2P (C) albo serwer autorytatywny (D), jeśli pojawi się potrzeba wyścigów.

**Ryzyka.** Koszt i utrzymanie serwera (rozwiązanie: start bez stałego backendu), zgodność wersji generatora (pokój zawsze z numerem `v`), prywatność (tylko anonimowe identyfikatory, bez danych osobowych w protokole) oraz wydajność na telefonach przy wielu duchach (limit widocznych graczy).
