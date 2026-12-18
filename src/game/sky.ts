import * as THREE from 'three';
import type { TimePreset } from './types';

const SKY_VERT = /* glsl */ `
  varying vec3 vWorldDir;
  void main() {
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldDir = position;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const SKY_FRAG = /* glsl */ `
  uniform vec3 uZenith;
  uniform vec3 uHorizon;
  uniform vec3 uGround;
  uniform vec3 uSunDir;
  uniform vec3 uSunColor;
  uniform vec3 uCloudTint;
  uniform float uTime;
  uniform float uSimple;

  varying vec3 vWorldDir;

  float hash(vec2 p) {
    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
  }

  float noise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(hash(i + vec2(0.0, 0.0)), hash(i + vec2(1.0, 0.0)), u.x),
      mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x),
      u.y
    );
  }

  float fbm(vec2 p) {
    float v = 0.0;
    float a = 0.5;
    mat2 rot = mat2(0.8, 0.6, -0.6, 0.8);
    for (int i = 0; i < 4; i++) {
      v += a * noise(p);
      p = rot * p * 2.05 + vec2(17.1, 31.7);
      a *= 0.5;
    }
    return v;
  }

  void main() {
    vec3 dir = normalize(vWorldDir);
    float h = dir.y;

    // Smooth atmospheric sky-to-horizon-to-ground gradient
    float skyT = pow(max(h, 0.0), 0.52);
    vec3 col = mix(uHorizon, uZenith, skyT);
    if (h < 0.0) {
      float gT = pow(min(-h * 2.6, 1.0), 0.7);
      col = mix(uHorizon * 0.82, uGround, gT);
    }

    // Mie forward scattering glow around sun
    vec3 sunD = normalize(uSunDir);
    float sunCos = max(dot(dir, sunD), 0.0);
    float mieBroad = pow(sunCos, 6.0) * 0.34;
    float mieTight = pow(sunCos, 64.0) * 0.75;
    float horizonBoost = 1.0 + 0.9 * (1.0 - smoothstep(0.0, 0.35, abs(h)));
    col += uSunColor * (mieBroad + mieTight) * horizonBoost * smoothstep(-0.08, 0.06, h);

    // Crisp solar disk
    float sunDisk = smoothstep(0.99935, 0.99972, dot(dir, sunD));
    col += uSunColor * sunDisk * 5.0 * smoothstep(-0.02, 0.02, h);

    // Layered soft high-altitude clouds (skipped entirely in LOW graphics mode)
    if (uSimple < 0.5 && h > 0.025) {
      vec2 uv = dir.xz / (h + 0.14);
      vec2 drift = vec2(uTime * 0.0045, uTime * 0.0018);
      float c1 = fbm(uv * 1.15 + drift);
      float c2 = fbm(uv * 2.4 - drift * 1.4);
      float density = smoothstep(0.51, 0.79, c1 * 0.72 + c2 * 0.38);
      float fadeHorizon = smoothstep(0.025, 0.24, h);
      float fadeZenith = 1.0 - smoothstep(0.75, 1.0, h) * 0.35;
      float alpha = density * fadeHorizon * fadeZenith * 0.72;

      // Subtle sun-lit silver lining on cloud edge
      vec3 cloudShadow = mix(uZenith * 0.65, uHorizon * 0.78, 0.55);
      vec3 cloudLit = uCloudTint * (1.0 + pow(sunCos, 10.0) * 0.55);
      vec3 cloudCol = mix(cloudShadow, cloudLit, smoothstep(0.42, 0.82, c2 + sunCos * 0.25));
      col = mix(col, cloudCol, alpha);
    }

    gl_FragColor = vec4(col, 1.0);
  }
`;

export interface SkySystem {
  dome: THREE.Mesh;
  sunLight: THREE.DirectionalLight;
  hemiLight: THREE.HemisphereLight;
  sunDir: THREE.Vector3;
  applyPreset: (
    preset: TimePreset,
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    skipEnvRegen?: boolean
  ) => void;
  setSimpleSky: (simple: boolean) => void;
  update: (time: number, focusPos: THREE.Vector3) => void;
  dispose: () => void;
}

export function createSkySystem(scene: THREE.Scene): SkySystem {
  const uniforms = {
    uZenith: { value: new THREE.Color('#274878') },
    uHorizon: { value: new THREE.Color('#f0b984') },
    uGround: { value: new THREE.Color('#4a3d34') },
    uSunDir: { value: new THREE.Vector3(0.7, 0.3, 0.6).normalize() },
    uSunColor: { value: new THREE.Color('#ffc889') },
    uCloudTint: { value: new THREE.Color('#ffd9b3') },
    uTime: { value: 0 },
    uSimple: { value: 0 },
  };

  const setSimpleSky = (simple: boolean) => {
    uniforms.uSimple.value = simple ? 1 : 0;
  };

  const domeGeo = new THREE.SphereGeometry(2400, 32, 20);
  const domeMat = new THREE.ShaderMaterial({
    vertexShader: SKY_VERT,
    fragmentShader: SKY_FRAG,
    uniforms,
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
  });
  const dome = new THREE.Mesh(domeGeo, domeMat);
  dome.frustumCulled = false;
  dome.renderOrder = -10;
  scene.add(dome);

  // Primary directional sun light with tight texel-snapped shadow frustum
  const sunLight = new THREE.DirectionalLight('#fff1dc', 3.0);
  sunLight.castShadow = true;
  const shadowSize = 2048;
  const shadowExtent = 78;
  sunLight.shadow.mapSize.set(shadowSize, shadowSize);
  sunLight.shadow.camera.near = 15;
  sunLight.shadow.camera.far = 380;
  sunLight.shadow.camera.left = -shadowExtent;
  sunLight.shadow.camera.right = shadowExtent;
  sunLight.shadow.camera.top = shadowExtent;
  sunLight.shadow.camera.bottom = -shadowExtent;
  sunLight.shadow.bias = -0.00045;
  sunLight.shadow.normalBias = 0.032;
  scene.add(sunLight);
  scene.add(sunLight.target);

  // Natural hemisphere fill (sky dome vs warm asphalt/ground bounce)
  const hemiLight = new THREE.HemisphereLight('#a8cdf2', '#50463c', 0.9);
  scene.add(hemiLight);

  const sunDir = new THREE.Vector3(0.6, 0.4, 0.7).normalize();
  let envRT: THREE.WebGLRenderTarget | null = null;
  let pmrem: THREE.PMREMGenerator | null = null;

  const applyPreset = (
    preset: TimePreset,
    renderer: THREE.WebGLRenderer,
    targetScene: THREE.Scene,
    skipEnvRegen = false
  ) => {
    const phi = THREE.MathUtils.degToRad(90 - preset.sunElevation);
    const theta = THREE.MathUtils.degToRad(preset.sunAzimuth);
    sunDir.setFromSphericalCoords(1, phi, theta).normalize();

    uniforms.uZenith.value.set(preset.skyZenith);
    uniforms.uHorizon.value.set(preset.skyHorizon);
    uniforms.uGround.value.set(preset.skyGround);
    uniforms.uSunDir.value.copy(sunDir);
    uniforms.uSunColor.value.set(preset.sunColor);
    uniforms.uCloudTint.value.set(preset.cloudTint);

    sunLight.color.set(preset.sunColor);
    sunLight.intensity = preset.sunIntensity;
    hemiLight.color.set(preset.hemiSky);
    hemiLight.groundColor.set(preset.hemiGround);
    hemiLight.intensity = preset.hemiIntensity;

    targetScene.fog = new THREE.FogExp2(preset.fogColor, preset.fogDensity);
    targetScene.background = new THREE.Color(preset.fogColor);
    targetScene.environmentIntensity = preset.envIntensity;
    renderer.toneMappingExposure = preset.exposure;

    // LOW graphics: keep the environment already baked at startup (PMREM baking is costly)
    if (skipEnvRegen && envRT) {
      return;
    }

    // Bake realistic PMREM environment map from the procedural sky dome
    // + a subtle dark horizon band & bright overhead highlight strip for crisp GT car reflections
    if (!pmrem) {
      pmrem = new THREE.PMREMGenerator(renderer);
      pmrem.compileEquirectangularShader();
    }
    const envScene = new THREE.Scene();
    const envDome = new THREE.Mesh(
      new THREE.SphereGeometry(50, 24, 16),
      domeMat
    );
    envScene.add(envDome);

    // Subtle softbox horizon strip to accentuate sculpted metallic bodywork curves
    const stripMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(preset.sunColor).multiplyScalar(1.35),
      side: THREE.DoubleSide,
    });
    const strip = new THREE.Mesh(new THREE.RingGeometry(18, 22, 32), stripMat);
    strip.rotation.x = Math.PI / 2;
    strip.position.y = 26;
    envScene.add(strip);

    // Dark asphalt ground disc in reflection map so lower car panels look authentically grounded
    const groundMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(preset.skyGround).multiplyScalar(0.55),
    });
    const groundDisc = new THREE.Mesh(new THREE.CircleGeometry(49, 24), groundMat);
    groundDisc.rotation.x = -Math.PI / 2;
    groundDisc.position.y = -4;
    envScene.add(groundDisc);

    if (envRT) envRT.dispose();
    envRT = pmrem.fromScene(envScene, 0.025);
    targetScene.environment = envRT.texture;

    envDome.geometry.dispose();
    strip.geometry.dispose();
    stripMat.dispose();
    groundDisc.geometry.dispose();
    groundMat.dispose();
  };

  // Texel snapping prevents shimmering shadow edges while racing fast
  const texelWorldSize = (shadowExtent * 2) / shadowSize;
  const update = (time: number, focusPos: THREE.Vector3) => {
    uniforms.uTime.value = time;
    dome.position.copy(focusPos);

    const sx = Math.round(focusPos.x / texelWorldSize) * texelWorldSize;
    const sz = Math.round(focusPos.z / texelWorldSize) * texelWorldSize;
    const sy = focusPos.y;

    sunLight.target.position.set(sx, sy, sz);
    sunLight.position.set(
      sx + sunDir.x * 165,
      sy + Math.max(sunDir.y, 0.16) * 165,
      sz + sunDir.z * 165
    );
  };

  return {
    dome,
    sunLight,
    hemiLight,
    sunDir,
    applyPreset,
    setSimpleSky,
    update,
    dispose: () => {
      domeGeo.dispose();
      domeMat.dispose();
      if (envRT) envRT.dispose();
      if (pmrem) pmrem.dispose();
    },
  };
}
