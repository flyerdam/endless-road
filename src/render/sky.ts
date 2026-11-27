import * as THREE from 'three';
import type { Lighting } from './dayNight';

const vertexShader = /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = position;
  vec4 p = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  // Kopuła zawsze na dalekiej płaszczyźnie: nic jej nie przecina.
  gl_Position = p.xyww;
}
`;

const fragmentShader = /* glsl */ `
uniform vec3 uZenith;
uniform vec3 uHorizon;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform float uNight;
varying vec3 vDir;

float hash(vec3 p) {
  p = fract(p * 0.3183099 + 0.1);
  p *= 17.0;
  return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}

void main() {
  vec3 dir = normalize(vDir);
  float h = dir.y;
  vec3 col = mix(uHorizon, uZenith, pow(clamp(h, 0.0, 1.0), 0.55));
  if (h < 0.0) col = uHorizon * (1.0 + h * 0.4);

  // Słońce (w dzień) albo księżyc (nocą): tarcza i poświata.
  float d = max(dot(dir, normalize(uSunDir)), 0.0);
  float disc = smoothstep(0.9993, 0.9997, d);
  float glow = pow(d, 10.0) * 0.35 + pow(d, 120.0) * 0.5;
  col += uSunColor * (disc * mix(1.6, 0.9, uNight) + glow * (1.0 - 0.75 * uNight));

  // Gwiazdy nocą.
  if (uNight > 0.05 && h > 0.0) {
    vec3 cell = floor(dir * 260.0);
    float s = hash(cell);
    if (s > 0.9965) col += vec3(0.85, 0.88, 1.0) * (s - 0.9965) * 280.0 * uNight * smoothstep(0.0, 0.25, h);
  }
  gl_FragColor = vec4(col, 1.0);
  #include <colorspace_fragment>
}
`;

/** Kopuła nieba wędrująca z kamerą: gradient, słońce lub księżyc i gwiazdy. */
export class Sky {
  readonly mesh: THREE.Mesh;
  private readonly material: THREE.ShaderMaterial;

  constructor() {
    this.material = new THREE.ShaderMaterial({
      uniforms: {
        uZenith: { value: new THREE.Color() },
        uHorizon: { value: new THREE.Color() },
        uSunDir: { value: new THREE.Vector3(0, 1, 0) },
        uSunColor: { value: new THREE.Color() },
        uNight: { value: 0 },
      },
      vertexShader,
      fragmentShader,
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
    });
    this.mesh = new THREE.Mesh(new THREE.SphereGeometry(100, 32, 16), this.material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = -10;
  }

  update(light: Lighting, camera: THREE.Camera): void {
    const u = this.material.uniforms;
    (u.uZenith!.value as THREE.Color).copy(light.zenith);
    (u.uHorizon!.value as THREE.Color).copy(light.horizon);
    (u.uSunDir!.value as THREE.Vector3).copy(light.sunDir);
    (u.uSunColor!.value as THREE.Color).copy(light.sunColor);
    u.uNight!.value = light.night;
    this.mesh.position.copy(camera.position);
  }
}
