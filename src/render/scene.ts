import * as THREE from 'three';
import { CHUNK_SIZE } from '../world/constants';
import { WATER_LEVEL } from '../world/terrain';
import { MAX_VIEW_RADIUS, VIEW_RADIUS } from './streaming';

const SKY = new THREE.Color('#a9c8d8');
/** Najbliższa możliwa krawędź wczytanego obszaru (m) dla promienia w chunkach. */
const viewDistance = (radius: number) => (radius - 0.5) * CHUNK_SIZE;
const VIEW_DISTANCE = viewDistance(VIEW_RADIUS);

export interface SceneParts {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  water: THREE.Mesh;
  hemi: THREE.HemisphereLight;
  sun: THREE.DirectionalLight;
  resize(): void;
  /** Ustawia zasięg widzenia (mgła, płaszczyzna dalekiego cięcia) dla promienia w chunkach. */
  setViewRadius(radius: number): void;
}

export function createScene(canvas: HTMLCanvasElement): SceneParts {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));

  const scene = new THREE.Scene();
  scene.background = SKY;
  // Mgła kończy się tuż przed granicą wczytanych chunków, więc ich
  // pojawianie się jest niewidoczne.
  scene.fog = new THREE.Fog(SKY, VIEW_DISTANCE * 0.35, VIEW_DISTANCE * 0.97);

  const camera = new THREE.PerspectiveCamera(60, 1, 0.5, VIEW_DISTANCE * 1.3);

  const hemi = new THREE.HemisphereLight('#dfeef5', '#5b5a3c', 1.1);
  scene.add(hemi);
  const sun = new THREE.DirectionalLight('#fff1d6', 2.2);
  sun.position.set(-0.6, 0.9, 0.4);
  scene.add(sun);

  // Jedna duża tafla wody wędrująca za kamerą.
  const water = new THREE.Mesh(
    new THREE.PlaneGeometry(viewDistance(MAX_VIEW_RADIUS) * 2.6, viewDistance(MAX_VIEW_RADIUS) * 2.6).rotateX(-Math.PI / 2),
    new THREE.MeshLambertMaterial({ color: '#4f8fa8', transparent: true, opacity: 0.85 }),
  );
  water.position.y = WATER_LEVEL;
  scene.add(water);

  const resize = () => {
    const w = window.innerWidth;
    const h = window.innerHeight;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  };
  window.addEventListener('resize', resize);
  resize();

  const setViewRadius = (radius: number) => {
    const d = viewDistance(radius);
    const fog = scene.fog as THREE.Fog;
    fog.near = d * 0.35;
    fog.far = d * 0.97;
    camera.far = d * 1.3;
    camera.updateProjectionMatrix();
  };

  return { renderer, scene, camera, water, hemi, sun, resize, setViewRadius };
}
