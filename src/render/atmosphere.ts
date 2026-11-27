import * as THREE from 'three';
import type { Vehicle } from '../vehicle/vehicle';
import { DayClock, lightingAt, type Lighting } from './dayNight';
import type { SceneParts } from './scene';
import { Sky } from './sky';

export type LightsMode = 'auto' | 'on' | 'off';

/**
 * Pora dnia i wszystko, co od niej zależy: słońce lub księżyc, niebo,
 * mgła, woda, świecące okna i latarnie (wspólny uniform) oraz reflektory pojazdu.
 */
export class Atmosphere {
  readonly clock = new DayClock();
  readonly light: Lighting;
  /** Uniform „nocności” podpinany do shaderów obiektów. */
  readonly night = { value: 0 };
  lights: LightsMode = 'auto';
  private readonly sky = new Sky();
  private readonly headlight = new THREE.SpotLight('#fff1d0', 0, 110, 0.5, 0.6, 1);

  constructor(private readonly parts: SceneParts) {
    this.light = lightingAt(this.clock.time);
    parts.scene.add(this.sky.mesh, this.headlight, this.headlight.target);
  }

  cycleLights(): void {
    this.lights = this.lights === 'auto' ? 'on' : this.lights === 'on' ? 'off' : 'auto';
  }

  /** Czy reflektory świecą (dla HUD i dźwięku). */
  get lightsOn(): boolean {
    return this.lights === 'on' || (this.lights === 'auto' && this.light.night > 0.3);
  }

  update(dt: number, car: Vehicle | null, ox: number, oz: number): void {
    const { scene, sun, hemi, water, camera } = this.parts;
    const light = this.light;
    this.clock.update(dt);
    lightingAt(this.clock.time, light);
    sun.position.copy(light.sunDir);
    sun.color.copy(light.sunColor);
    sun.intensity = light.sunIntensity;
    hemi.color.copy(light.hemiSky);
    hemi.groundColor.copy(light.hemiGround);
    hemi.intensity = light.hemiIntensity;
    (scene.fog as THREE.Fog).color.copy(light.horizon);
    (scene.background as THREE.Color).copy(light.horizon);
    (water.material as THREE.MeshLambertMaterial).color.copy(light.water);
    this.night.value = light.night;
    this.sky.update(light, camera);

    // Jedno światło punktowe na stałe (zmiana liczby świateł przebudowuje shadery).
    this.headlight.intensity = car && this.lightsOn ? 55 : 0;
    if (car) {
      const f = car.forward();
      this.headlight.position.set(car.x - ox + f.x * 1.5, car.y + 1.0, car.z - oz + f.z * 1.5);
      this.headlight.target.position.set(car.x - ox + f.x * 30, car.y - 1, car.z - oz + f.z * 30);
      this.headlight.target.updateMatrixWorld();
    }
  }
}

/** Dopina do materiału Lamberta świecenie nocą wierzchołków z atrybutem glow (okna, latarnie). */
export function addNightGlow(material: THREE.MeshLambertMaterial, night: { value: number }): void {
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uNight = night;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', ['#include <common>', 'attribute float glow;', 'varying float vGlow;'].join('\n'))
      .replace('#include <begin_vertex>', ['#include <begin_vertex>', 'vGlow = glow;'].join('\n'));
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', ['#include <common>', 'uniform float uNight;', 'varying float vGlow;'].join('\n'))
      .replace(
        '#include <emissivemap_fragment>',
        ['#include <emissivemap_fragment>', 'totalEmissiveRadiance += vGlow * uNight * vec3(1.0, 0.78, 0.45) * 1.4;'].join('\n'),
      );
  };
}
