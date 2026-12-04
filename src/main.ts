import * as THREE from 'three';
import { Soundscape } from './audio/soundscape';
import { seedFromString } from './core/hash';
import { GENERATOR_VERSION } from './core/version';
import { DriveControls } from './input/driveControls';
import { TouchControls, prefersTouch } from './input/touchControls';
import { addNightGlow, Atmosphere } from './render/atmosphere';
import { CarModel, FastbackModel, OffroadModel } from './render/carModel';
import { ChaseCamera } from './render/chaseCamera';
import { FlyCamera } from './render/flyCamera';
import { DirectionSignLayer } from './render/directionSignLayer';
import { PlaceSignLayer } from './render/placeSignLayer';
import { Prefetcher } from './render/prefetch';
import { createScene } from './render/scene';
import { ChunkStreamer } from './render/streaming';
import { MotorcycleModel, TruckModel, type VehicleModel } from './render/vehicleModels';
import { SkidMarks } from './render/skidMarks';
import { TireEffects } from './render/tireEffects';
import { ChunkWorkerPool } from './render/workerPool';
import { forgetWorld, isCurrentDiscovery, loadSave, savedWorlds, writeSave, type Discovery, type Quality } from './save';
import { JournalView } from './ui/journal';
import { MapView } from './ui/mapView';
import { Menu } from './ui/menu';
import { SignpostView } from './ui/signpost';
import { Cruise } from './vehicle/cruise';
import { worldGround, type Ground } from './vehicle/ground';
import { junctionExitPose, nearestRoadPose, spawnPose, type Pose } from './vehicle/placement';
import { RouteTracker } from './vehicle/route';
import { FASTBACK, SURFACES, VEHICLES, type VehicleSpec } from './vehicle/specs';
import { NO_INPUT, Vehicle } from './vehicle/vehicle';
import { CHUNK_SIZE, REGION_SIZE } from './world/constants';
import { placeAt, settlementLabel, type Settlement } from './world/settlements';
import { WATER_LEVEL } from './world/terrain';
import { createWorld, type World } from './world/world';
import { EXPECTED_FINGERPRINT, FINGERPRINT_SEED, worldFingerprint } from './world/fingerprint';

/**
 * Endless Road: relaksująca jazda po nieskończonym świecie z seeda.
 * Ten plik łączy części: świat i streaming, pojazd z kamerą, cruise,
 * atmosferę, dźwięk, HUD, menu, mapę, dziennik i zapis w localStorage.
 */

/** Gdy auto (albo kamera w locie) odjedzie tak daleko od lokalnego (0, 0), przesuwamy świat. */
const REBASE_DISTANCE = 1024;
const QUALITY: Record<Quality, { radius: number; pixelRatio: number }> = {
  low: { radius: 6, pixelRatio: 1 },
  medium: { radius: 8, pixelRatio: 1.5 },
  high: { radius: 10, pixelRatio: 2 },
};

type Mode = 'drive' | 'fly';

const $ = <T extends HTMLElement>(sel: string) => document.querySelector<T>(sel)!;
const canvas = $<HTMLCanvasElement>('#scene');
const info = $<HTMLDivElement>('#info');
const hint = $<HTMLDivElement>('#hint');
const debugPanel = $<HTMLDivElement>('#debug');
const topbar = $<HTMLSpanElement>('#topbar-text');
const speedValue = $<HTMLSpanElement>('#speed-value');
const speedInfo = $<HTMLDivElement>('#speed-info');
const speedo = $<HTMLDivElement>('#speedo');
const toast = $<HTMLDivElement>('#place-toast');

// --- Scena, materiały, streaming ---

const parts = createScene(canvas);
const { renderer, scene, camera, water } = parts;
const atmosphere = new Atmosphere(parts);
const terrainMaterial = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true });
// Jezdnia leży tuż nad spłaszczonym terenem; polygonOffset wygrywa z nim test głębi.
const roadMaterial = new THREE.MeshLambertMaterial({
  vertexColors: true,
  flatShading: true,
  side: THREE.DoubleSide,
  polygonOffset: true,
  polygonOffsetFactor: -2,
  polygonOffsetUnits: -4,
});
// Budynki i drzewa: dwustronne, bo bryły budujemy bez dbania o kierunek ścian.
const objectMaterial = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true, side: THREE.DoubleSide });
addNightGlow(objectMaterial, atmosphere.night);
const pool = new ChunkWorkerPool(THREE.MathUtils.clamp((navigator.hardwareConcurrency || 4) - 1, 1, 4));
const streamer = new ChunkStreamer(pool, terrainMaterial, roadMaterial, objectMaterial);
scene.add(streamer.group);
const signs = new PlaceSignLayer();
scene.add(signs.group);
const directions = new DirectionSignLayer();
scene.add(directions.group);
const tireEffects = new TireEffects();
scene.add(tireEffects.points);
const skidMarks = new SkidMarks();
scene.add(skidMarks.mesh);

const fly = new FlyCamera(camera, canvas);
fly.enabled = false;
const chase = new ChaseCamera(camera, canvas);
const controls = new DriveControls();
const sound = new Soundscape();
const map = new MapView(document.body);
// Przyciski dotykowe udają klawisze: przytrzymanie steruje jazdą, wciśnięcie to skrót.
const touch = new TouchControls(document.body, {
  hold: (code, down) => controls.hold(code, down),
  command: (code) => command(code),
});
if (prefersTouch()) touch.setEnabled(true);
const signpost = new SignpostView(document.body);
const route = new RouteTracker();
const prefetch = new Prefetcher();
const cruise = new Cruise((x, z) => {
  const s = placeAt(world.settlements, x, z, REGION_SIZE);
  return s !== null && s.kind !== 'factory';
});

// --- Stan gry ---

const loaded = loadSave();
const save = loaded.data;
/** Pozycja lokalnego (0, 0) sceny w świecie; zawsze wielokrotność CHUNK_SIZE. */
const origin = { x: 0, z: 0 };
let world: World = createWorld(0);
const makeGround = (w: World): Ground => worldGround(w, (x, z, r) => streamer.footprintsNear(x, z, r));
let ground: Ground = makeGround(world);
let seedText = '';
let mode: Mode = 'drive';
let paused = true;
let car = new Vehicle(VEHICLES[0]!);
let model: VehicleModel = new CarModel();
scene.add(model.root);
let currentPlace: Settlement | null = null;
let toastTimer = 0;
let junctionPick = 0;
let lastJunction = '';
let flyTravelled = 0;

const snapChunk = (v: number) => Math.round(v / CHUNK_SIZE) * CHUNK_SIZE;
const groundLocal = (x: number, z: number) => world.heightAt(x + origin.x, z + origin.z);
/** Najniższa wysokość kamery pościgowej: w tunelu jezdnia, a nie góra nad nim. */
const chaseFloor = (x: number, z: number) => {
  const hit = world.roadAt(x, z, car.y);
  return hit && hit.tunnel && hit.inside > -8 ? hit.y : world.heightAt(x, z);
};
/** Kamera w tunelu najwyżej tyle nad jezdnią (sklepienie jest na 7 m). */
const TUNNEL_CAMERA_CEILING = 5.5;
const discoveries = (): Discovery[] => (save.discoveries[seedText] ??= []);

/** Punkt, wokół którego wczytujemy świat: auto albo latająca kamera. */
function focus(): { x: number; z: number; fx: number; fz: number } {
  if (mode === 'drive') {
    const f = car.forward();
    return { x: car.x, z: car.z, fx: f.x, fz: f.z };
  }
  const f = fly.forward();
  return { x: origin.x + camera.position.x, z: origin.z + camera.position.z, fx: f.x, fz: f.z };
}

function setOrigin(x: number, z: number) {
  origin.x = x;
  origin.z = z;
  streamer.setOrigin(x, z);
}

/** Floating origin: przesuwa siatki (i kamerę w locie), gdy punkt skupienia oddali się od (0, 0). */
function rebaseIfNeeded() {
  const p = focus();
  const lx = p.x - origin.x;
  const lz = p.z - origin.z;
  if (Math.abs(lx) < REBASE_DISTANCE && Math.abs(lz) < REBASE_DISTANCE) return;
  const sx = snapChunk(lx);
  const sz = snapChunk(lz);
  camera.position.x -= sx;
  camera.position.z -= sz;
  setOrigin(origin.x + sx, origin.z + sz);
}

function placeCar(pose: Pose) {
  const dx = snapChunk(pose.x) - origin.x;
  const dz = snapChunk(pose.z) - origin.z;
  camera.position.x -= dx;
  camera.position.z -= dz;
  setOrigin(origin.x + dx, origin.z + dz);
  car.place(pose.x, pose.z, pose.yaw, ground);
  tireEffects.clear();
  skidMarks.clear();
  chase.reset();
  route.reset();
  cruise.active = false;
}

function teleportFly(wx: number, wz: number, height = 80) {
  setOrigin(snapChunk(wx), snapChunk(wz));
  camera.position.set(wx - origin.x, world.heightAt(wx, wz) + height, wz - origin.z);
}

function modelFor(spec: VehicleSpec): VehicleModel {
  if (spec.wheels === 2) return new MotorcycleModel();
  if (spec.trailer) return new TruckModel();
  if (spec.offroad) return new OffroadModel();
  if (spec === FASTBACK) return new FastbackModel();
  return new CarModel();
}

/** Zmiana pojazdu w miejscu: ta sama pozycja, kierunek i prędkość. */
function switchVehicle(index: number) {
  const spec = VEHICLES[index];
  if (!spec) return;
  save.vehicle = index;
  if (spec === car.spec) return;
  const next = new Vehicle(spec);
  next.laneAssist = car.laneAssist;
  next.place(car.x, car.z, car.yaw, ground);
  next.speed = Math.min(car.speed, spec.maxSpeed);
  next.distance = car.distance;
  car = next;
  scene.remove(model.root);
  model = modelFor(spec);
  scene.add(model.root);
  chase.reset();
  if (cruise.active) cruise.speed = Math.min(cruise.speed, spec.maxSpeed);
}

/** Skok na najbliższe skrzyżowanie; kolejne N na tym samym skrzyżowaniu wybiera inny wylot. */
function jumpToJunction() {
  const p = focus();
  const I = Math.floor(p.x / REGION_SIZE);
  const J = Math.floor(p.z / REGION_SIZE);
  const key = `${I},${J}`;
  junctionPick = key === lastJunction ? junctionPick + 1 : 0;
  lastJunction = key;
  const pose = junctionExitPose(world, I, J, junctionPick);
  if (!pose) return;
  if (mode === 'drive') {
    placeCar(pose);
    return;
  }
  const node = world.roads.grid.node(I, J);
  teleportFly(node.x, node.z);
  camera.position.y = node.y + 18;
  fly.yaw = pose.yaw;
  fly.pitch = -0.12;
}

function setMode(next: Mode) {
  mode = next;
  const flying = mode === 'fly';
  fly.enabled = flying;
  controls.enabled = !flying;
  chase.active = !flying;
  speedo.hidden = flying;
  if (flying) {
    fly.yaw = car.yaw;
    fly.pitch = -0.15;
    cruise.active = false;
  } else {
    chase.reset();
  }
  hint.textContent = flying
    ? 'Lot swobodny: przeciągnij myszą, WASD, E/Q góra/dół, Shift ×4, kółko prędkość, F autopilot, G powrót do auta'
    : 'Pełna lista klawiszy w menu (Esc).';
}

function setSeed(text: string, at?: { x: number; z: number; yaw?: number }) {
  seedText = text.trim() || 'endless road';
  save.seed = seedText;
  const seed = seedFromString(seedText);
  world = createWorld(seed);
  ground = makeGround(world);
  streamer.reset(seed);
  prefetch.reset();
  signs.clear();
  directions.clear();
  currentPlace = null;
  lastJunction = '';
  const pose = at ? nearestRoadPose(world, at.x, at.z, at.yaw) : null;
  placeCar(pose ?? spawnPose(world));
  worldLoading = true;
  menu.setLoading(true);
  if (mode === 'fly') teleportFly(car.x, car.z);
  flyTravelled = 0;
  car.distance = 0;
  updateUrl();
}

function updateUrl() {
  const p = focus();
  const url = new URL(window.location.href);
  url.searchParams.set('seed', seedText);
  url.searchParams.set('x', String(Math.round(p.x)));
  url.searchParams.set('z', String(Math.round(p.z)));
  url.searchParams.set('v', String(GENERATOR_VERSION));
  window.history.replaceState(null, '', url);
}

function applyQuality(q: Quality) {
  save.quality = q;
  const preset = QUALITY[q];
  streamer.viewRadius = preset.radius;
  parts.setViewRadius(preset.radius);
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, preset.pixelRatio));
  parts.resize();
}

/** Zapis stanu: pozycja, pojazd, pora dnia, ustawienia, dziennik. */
function persist() {
  save.x = car.x;
  save.z = car.z;
  save.yaw = car.yaw;
  save.time = atmosphere.clock.time;
  save.sound = !sound.muted;
  writeSave(save);
}

// --- HUD ---

function showToast(title: string, subtitle: string) {
  toast.replaceChildren();
  const name = document.createElement('div');
  name.className = 'place-name';
  name.textContent = title;
  const kind = document.createElement('div');
  kind.className = 'place-kind';
  kind.textContent = subtitle;
  toast.append(name, kind);
  toast.classList.add('visible');
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toast.classList.remove('visible'), 3500);
}

/** Wjazd do miejscowości: komunikat i (za pierwszym razem) wpis w dzienniku. */
function enterPlace(s: Settlement) {
  const list = discoveries();
  const known = list.some((d) => d.id === s.id && isCurrentDiscovery(d));
  if (!known) {
    list.push({
      id: s.id,
      name: s.name,
      kind: settlementLabel(s),
      x: s.x,
      z: s.z,
      km: (save.distance[seedText] ?? 0) / 1000,
      at: Date.now(),
      generator: GENERATOR_VERSION,
    });
  }
  if (s.kind === 'factory' && known) return;
  showToast(s.name, known ? settlementLabel(s) : `${settlementLabel(s)} · nowe odkrycie`);
}

// --- Menu, dziennik, klawisze ---

const journal = new JournalView(() => journal.close());

const menu = new Menu({
  onContinue: () => resume(),
  onNewSeed: (seed) => {
    setSeed(seed);
    resume();
  },
  onVehicle: (index) => switchVehicle(index),
  onQuality: (q) => applyQuality(q),
  onSound: (on) => sound.setMuted(!on),
  onShare: async () => {
    updateUrl();
    try {
      await navigator.clipboard.writeText(window.location.href);
      return 'Link skopiowany. Otwarty w innej przeglądarce pokaże ten sam świat w tym miejscu.';
    } catch {
      return `Skopiuj link z paska adresu: ${window.location.href}`;
    }
  },
  onJournal: () => openJournal(),
  onReset: () => {
    // Ten sam seed od początku: auto na starcie, pusty dziennik i licznik kilometrów.
    save.discoveries[seedText] = [];
    save.distance[seedText] = 0;
    setSeed(seedText);
    persist();
    syncMenu('Ruszaj');
    menu.say('Świat zaczęty od nowa: jesteś na starcie, dziennik jest pusty.');
  },
  onForgetWorld: (seed) => {
    forgetWorld(save, seed);
    if (seed === seedText) {
      // Bieżący świat: start jak po resecie, bo nie ma już czego wznawiać.
      setSeed(seedText);
      syncMenu('Ruszaj');
      menu.say('Usunięto zapis bieżącego świata. Zaczynasz od nowa.');
    } else {
      syncMenu(lastContinueLabel);
      menu.say(`Usunięto zapis świata „${seed}”.`);
    }
    persist();
  },
});

/** Liczba z odmianą: 1 odkrycie, 2–4 odkrycia, 5 odkryć. */
function plural(n: number, one: string, few: string, many: string): string {
  const d = n % 10;
  const t = n % 100;
  return n === 1 ? one : d >= 2 && d <= 4 && (t < 12 || t > 14) ? few : many;
}

/** Ostatnia etykieta przycisku startu w menu (żeby odświeżenie listy jej nie zmieniało). */
let lastContinueLabel = 'Ruszaj';

/** Odświeża menu: seed, pojazd, ustawienia i krótka informacja o świecie. */
function syncMenu(continueLabel: string) {
  lastContinueLabel = continueLabel;
  const km = (save.distance[seedText] ?? 0) / 1000;
  const found = discoveries().length;
  const info =
    km < 0.05 && found === 0
      ? `Świat „${seedText}”: nowa podróż.`
      : `Świat „${seedText}”: przejechane ${km.toFixed(1)} km · ${found} ${plural(found, 'odkrycie', 'odkrycia', 'odkryć')}.`;
  menu.sync({
    seed: seedText,
    vehicle: VEHICLES.indexOf(car.spec),
    quality: save.quality,
    sound: !sound.muted,
    continueLabel,
    info,
    worlds: savedWorlds(save),
  });
}

function openMenu() {
  paused = true;
  syncMenu('Jedź dalej');
  menu.open();
  persist();
}

/** Świat wokół auta jeszcze się wczytuje (po starcie albo zmianie seeda). */
let worldLoading = true;
/** Gracz chciał ruszyć w trakcie wczytywania: ruszamy, gdy chunki będą gotowe. */
let resumeWhenReady = false;

function resume() {
  if (worldLoading) {
    resumeWhenReady = true;
    menu.open();
    return;
  }
  menu.close();
  journal.close();
  paused = false;
  sound.start();
  canvas.focus();
  // Na telefonie gra zajmuje cały ekran (bez paska adresu); odmowa niczego nie psuje.
  if (touch.isEnabled && !document.fullscreenElement) {
    document.documentElement.requestFullscreen?.({ navigationUI: 'hide' }).catch(() => {});
  }
}

function openJournal() {
  journal.open(seedText, discoveries(), (save.distance[seedText] ?? 0) / 1000);
}

window.addEventListener('pointerdown', () => sound.start());
// Prawy przycisk obraca kamerę: bez menu kontekstowego przeglądarki (poza polami tekstowymi).
window.addEventListener('contextmenu', (e) => {
  if (!(e.target instanceof HTMLInputElement)) e.preventDefault();
});

window.addEventListener('keydown', (e) => {
  if (e.code === 'Escape') {
    if (journal.isOpen) journal.close();
    else if (map.currentMode === 'full') map.setMode('off');
    else if (menu.isOpen) resume();
    else openMenu();
    return;
  }
  if (e.target instanceof HTMLInputElement || e.repeat) return;
  if (e.code === 'KeyJ') {
    if (journal.isOpen) journal.close();
    else openJournal();
    return;
  }
  if (menu.isOpen || journal.isOpen) return;
  if (e.code === 'F3') {
    e.preventDefault();
    debugPanel.hidden = !debugPanel.hidden;
    return;
  }
  command(e.code);
});

/** Skrót gry z klawiatury albo z przycisku dotykowego. */
function command(code: string) {
  if (menu.isOpen || journal.isOpen) return;
  sound.start();

  if (mode === 'drive' && cruise.active) {
    // W trybie cruise strzałki wybierają kierunek i prędkość zamiast sterować.
    if (code === 'ArrowLeft' || code === 'KeyA') route.select(world, -1);
    if (code === 'ArrowRight' || code === 'KeyD') route.select(world, 1);
    if (code === 'ArrowUp' || code === 'KeyW') cruise.adjust(10, car.spec.maxSpeed);
    if (code === 'ArrowDown' || code === 'KeyS') cruise.adjust(-10, car.spec.maxSpeed);
  }
  switch (code) {
    case 'Digit1':
    case 'Digit2':
    case 'Digit3':
    case 'Digit4':
    case 'Digit5':
    case 'Digit6':
      if (mode === 'drive') switchVehicle(Number(code.slice(5)) - 1);
      break;
    case 'KeyX':
      if (mode === 'drive') car.toggleManual();
      break;
    case 'KeyE':
      if (mode === 'drive') car.shiftGear(1);
      break;
    case 'KeyQ':
      if (mode === 'drive') car.shiftGear(-1);
      break;
    case 'KeyC':
      if (mode === 'drive') {
        if (cruise.active) cruise.active = false;
        else if (route.leg) cruise.engage(car);
      }
      break;
    case 'KeyM':
      map.toggle();
      break;
    case 'KeyN':
      jumpToJunction();
      break;
    case 'KeyG':
      setMode(mode === 'drive' ? 'fly' : 'drive');
      break;
    case 'KeyV':
      if (mode === 'drive') chase.toggleView();
      break;
    case 'KeyK':
      car.laneAssist = !car.laneAssist;
      break;
    case 'KeyL':
      atmosphere.cycleLights();
      break;
    case 'KeyT':
      atmosphere.clock.paused = !atmosphere.clock.paused;
      break;
    case 'KeyH':
      atmosphere.clock.skip(1);
      break;
    case 'KeyU':
      sound.setMuted(!sound.muted);
      break;
    case 'KeyR':
      if (mode === 'drive') {
        const pose = nearestRoadPose(world, car.x, car.z, car.yaw);
        if (pose) placeCar(pose);
      }
      break;
  }
}

$<HTMLButtonElement>('#menu-open').addEventListener('click', () => openMenu());
window.addEventListener('pagehide', persist);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) persist();
});

// --- Kontrola determinizmu między przeglądarkami: ?check=determinism ---

if (new URLSearchParams(window.location.search).get('check') === 'determinism') {
  const status = $<HTMLParagraphElement>('#menu-status');
  status.textContent = 'Liczę odcisk świata…';
  window.setTimeout(() => {
    const t0 = performance.now();
    const got = worldFingerprint().toString(16).padStart(8, '0');
    const ok = got === EXPECTED_FINGERPRINT;
    status.textContent =
      `Odcisk świata „${FINGERPRINT_SEED}”: ${got} (oczekiwany ${EXPECTED_FINGERPRINT}) — ` +
      `${ok ? 'zgodny, ta przeglądarka generuje ten sam świat' : 'NIEZGODNY: ta przeglądarka liczy inny świat!'} · ${(performance.now() - t0).toFixed(0)} ms`;
  }, 50);
}

// --- Start: link z parametrami wygrywa z zapisem (ten sam świat w każdej przeglądarce) ---

{
  const params = new URLSearchParams(window.location.search);
  const urlSeed = params.get('seed');
  const ux = Number(params.get('x'));
  const uz = Number(params.get('z'));
  setMode('drive');
  sound.setMuted(!save.sound);
  atmosphere.clock.time = save.time;
  applyQuality(save.quality);
  switchVehicle(save.vehicle);
  if (urlSeed !== null) {
    const at = params.has('x') && Number.isFinite(ux) && Number.isFinite(uz) ? { x: ux, z: uz } : undefined;
    setSeed(urlSeed, at);
  } else {
    const at = Number.isFinite(save.x) && Number.isFinite(save.z) ? { x: save.x, z: save.z, yaw: save.yaw } : undefined;
    setSeed(save.seed, at);
  }
  const returning = discoveries().length > 0 || (save.distance[seedText] ?? 0) > 0;
  syncMenu(returning ? 'Jedź dalej' : 'Ruszaj');
  menu.open();
  const urlVersion = params.get('v');
  if (urlSeed !== null && urlVersion !== null && urlVersion !== String(GENERATOR_VERSION)) {
    menu.say(`Link pochodzi z innej wersji świata (v${urlVersion}). Ten sam seed wygląda teraz inaczej; startujesz z najbliższej drogi.`, 12000);
  } else if (urlSeed === null && loaded.worldChanged && returning && params.get('check') !== 'determinism') {
    menu.say('Świat dostał nową wersję generatora. Jedziesz dalej od najbliższej drogi; dawne odkrycia zostały w dzienniku.', 12000);
  }
}

// --- Pętla gry i statystyki ---

let last = performance.now();
let fps = 60;
let worstFrame = 0;
let worstFrameShown = 0;
let lastHud = 0;
let lastUrl = 0;
let lastSave = performance.now();
let braking = false;
let throttle = 0;

const km = (m: number) => (m / 1000).toFixed(2);

renderer.setAnimationLoop((now: number) => {
  const frameMs = now - last;
  const dt = Math.min(frameMs / 1000, 0.1);
  last = now;

  if (!paused) {
    if (mode === 'drive') {
      route.update(world, car.x, car.z, car.yaw, car.y);
      const manual = controls.read();
      // Ręczny albo zjazd z sieci dróg wyłącza cruise.
      if (cruise.active && (manual.handbrake || !route.leg)) cruise.active = false;
      const input = cruise.active ? cruise.input(world, car, route) : manual;
      braking = input.handbrake || (input.brake > 0 && car.speed > 0.5) || (input.throttle > 0 && car.speed < -0.5);
      const before = car.distance;
      car.update(dt, input, ground);
      save.distance[seedText] = (save.distance[seedText] ?? 0) + (car.distance - before);
      throttle = input.throttle;
    } else {
      braking = false;
      car.update(dt, NO_INPUT, ground);
      const ox = camera.position.x;
      const oz = camera.position.z;
      fly.update(dt, groundLocal);
      flyTravelled += Math.hypot(camera.position.x - ox, camera.position.z - oz);
    }
    rebaseIfNeeded();
    atmosphere.update(dt, mode === 'drive' ? car : null, origin.x, origin.z);
  } else {
    // W menu świat stoi, ale niebo i światła muszą być ustawione.
    atmosphere.update(0, car, origin.x, origin.z);
    throttle = 0;
  }

  touch.setVisible(!paused && mode === 'drive');
  touch.setCruise(cruise.active);
  model.update(car, origin.x, origin.z, paused ? 0 : dt, braking);
  {
    // Dym i kurz spod kół; rozmiar cząstek w metrach przeliczany na piksele.
    const scale = renderer.domElement.height / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2));
    const light = 1 - 0.8 * atmosphere.light.night;
    const driving = mode === 'drive' && !paused ? car : null;
    tireEffects.update(paused ? 0 : dt, driving, origin.x, origin.z, scale, light);
    skidMarks.update(driving, origin.x, origin.z, light);
  }
  if (mode === 'drive') {
    chase.update(paused ? 0.016 : dt, car, origin.x, origin.z, chaseFloor);
    // W tunelu kamera zostaje pod sklepieniem.
    const cx = camera.position.x + origin.x;
    const cz = camera.position.z + origin.z;
    const hit = world.roadAt(cx, cz, car.y);
    if (hit && hit.tunnel && hit.inside > -8) camera.position.y = Math.min(camera.position.y, hit.y + TUNNEL_CAMERA_CEILING);
  }

  const p = focus();
  streamer.update(p.x, p.z, p.fx, p.fz);
  if (worldLoading && streamer.readyAround(p.x, p.z)) {
    worldLoading = false;
    menu.setLoading(false);
    if (resumeWhenReady) {
      resumeWhenReady = false;
      resume();
    }
  }
  prefetch.update(world, p.x, p.z, p.fx, p.fz);
  signs.update(world, p.x, p.z, origin.x, origin.z, now);
  directions.update(world, p.x, p.z, origin.x, origin.z, now);
  sound.update({
    spec: car.spec,
    speed: mode === 'drive' && !paused ? car.speed : 0,
    throttle: mode === 'drive' ? throttle : 0,
    surface: car.surface,
    night: atmosphere.light.night,
    skid: mode === 'drive' && !paused ? car.skid : 0,
    engine: mode === 'drive' && !paused ? car.engineSound : null,
  });

  const snap = 64;
  water.position.set(Math.round(camera.position.x / snap) * snap, WATER_LEVEL, Math.round(camera.position.z / snap) * snap);

  renderer.render(scene, camera);

  fps = fps * 0.95 + (1000 / Math.max(frameMs, 1)) * 0.05;
  worstFrame = Math.max(worstFrame, frameMs);
  if (mode === 'drive') speedValue.textContent = (Math.abs(car.speed) * 3.6).toFixed(0);

  if (now - lastSave > 5000) {
    lastSave = now;
    persist();
  }

  if (now - lastHud > 250) {
    if (now - lastUrl > 1000) {
      worstFrameShown = worstFrame;
      worstFrame = 0;
      lastUrl = now;
      updateUrl();
    }
    lastHud = now;
    map.render(world, p.x, p.z, p.fx, p.fz, discoveries());

    const place = placeAt(world.settlements, p.x, p.z, REGION_SIZE);
    if (place !== currentPlace) {
      if (place && !paused) enterPlace(place);
      currentPlace = place;
    }

    if (mode === 'drive' && !paused) {
      const next = route.next(world);
      signpost.render(route.label(world), route.exits(world), next?.leg.edge.id ?? null, route.decision(world), cruise.active);
    } else signpost.hide();

    const total = (save.distance[seedText] ?? 0) / 1000;
    const found = discoveries().length;
    topbar.textContent = `${seedText} · ${atmosphere.clock.label()}${atmosphere.clock.paused ? ' ⏸' : ''} · ${total.toFixed(1)} km · ${found} ${plural(found, 'odkrycie', 'odkrycia', 'odkryć')}`;

    const info2 = [SURFACES[car.surface].label];
    const roadName = route.label(world)?.text;
    if (roadName) info2.unshift(roadName);
    if (cruise.active) {
      const set = Math.round(cruise.speed * 3.6);
      const target = Math.round(cruise.target * 3.6);
      info2.unshift(target < set - 2 ? `cruise ${set} (→ ${target})` : `cruise ${set}`);
    }
    if (currentPlace && currentPlace.kind !== 'farm') info2.unshift(currentPlace.name);
    if (mode === 'drive') info2.push(`${car.manual ? 'ręczna' : 'automat'} ${car.speed < -0.5 ? 'R' : car.gear + 1} · ${Math.round(car.rpm / 100) * 100} obr/min`);
    if (car.speed < -0.5) info2.push('wsteczny');
    if (!car.laneAssist) info2.push('asystent pasa wył.');
    if (atmosphere.lights !== 'auto') info2.push(atmosphere.lights === 'on' ? 'światła wł.' : 'światła wył.');
    if (sound.muted) info2.push('bez dźwięku');
    speedInfo.textContent = info2.join(' · ');

    if (!debugPanel.hidden) {
      const s = streamer.stats();
      const travelled = mode === 'drive' ? car.distance : flyTravelled;
      const altitude = mode === 'drive' ? 0 : camera.position.y - groundLocal(camera.position.x, camera.position.z);
      info.textContent =
        `seed ${seedFromString(seedText)} · generator v${GENERATOR_VERSION} · ${car.spec.name}\n` +
        `pozycja ${km(p.x)} / ${km(p.z)} km` +
        (mode === 'fly'
          ? ` · nad terenem ${altitude.toFixed(0)} m · ${(fly.currentSpeed() * 3.6).toFixed(0)} km/h${fly.autoFly ? ' · autopilot' : ''}`
          : '') +
        ` · trasa ${km(travelled)} km\n` +
        `chunki ${s.loaded} · w toku ${s.inFlight} · czeka ${s.waiting} · gen ${s.avgGenMs.toFixed(1)} ms · prefetch ${prefetch.pending}\n` +
        `${fps.toFixed(0)} FPS · najdłuższa klatka ${worstFrameShown.toFixed(0)} ms · ${renderer.info.render.calls} draw calli · ${(renderer.info.render.triangles / 1000).toFixed(0)}k trójkątów`;
    }
  }
});

if (import.meta.env.DEV) {
  // Uchwyt do debugowania z konsoli.
  Object.assign(window, {
    __endless: {
      teleportFly,
      placeCar,
      jumpToJunction,
      setMode,
      switchVehicle,
      resume,
      openMenu,
      streamer,
      fly,
      chase,
      atmosphere,
      car: () => car,
      tireEffects,
      skidMarks,
      camera,
      origin,
      map,
      save,
      world: () => world,
    },
  });
}
