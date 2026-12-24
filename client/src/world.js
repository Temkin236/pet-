import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { furUniforms } from './fur.js';

const rand = (a = 1, b = 0) => b + Math.random() * (a - b);

// What the clearing looks like in each kind of weather.
const WEATHER = {
  clear: { sky: 0xd9a664, fog: 0.05, sun: 0xffc27a, sunPower: 4.2, fill: 1.05, rain: 0, wind: 0.25 },
  storm: { sky: 0x3d4d5e, fog: 0.085, sun: 0x9db6d6, sunPower: 1.1, fill: 0.9, rain: 1, wind: 1.3 },
  mudrain: { sky: 0x6f5b45, fog: 0.08, sun: 0xd9b48a, sunPower: 1.5, fill: 0.95, rain: 0.7, wind: 0.7 },
  heatwave: { sky: 0xff9a4a, fog: 0.04, sun: 0xff9d4d, sunPower: 6.4, fill: 1.2, rain: 0, wind: 0.05 },
  craving: { sky: 0xd9a0a8, fog: 0.05, sun: 0xffb0a0, sunPower: 3.8, fill: 1.1, rain: 0, wind: 0.35 },
  gone: { sky: 0x27324a, fog: 0.09, sun: 0x8fa6e0, sunPower: 1.2, fill: 0.7, rain: 0, wind: 0.1 },
};

function noiseTexture(base, spread, stretch = 1) {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const g = canvas.getContext('2d');
  g.fillStyle = base;
  g.fillRect(0, 0, size, size);
  for (let i = 0; i < 5000; i++) {
    const v = Math.random() < 0.5 ? 0 : 255;
    g.fillStyle = `rgba(${v},${v},${v},${Math.random() * spread})`;
    const w = rand(5, 1);
    g.fillRect(rand(size), rand(size), w, w * stretch);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

const heightAt = (x, z) => {
  const r = Math.hypot(x, z);
  const rise = Math.max(0, r - 2.6);
  return Math.min(1.6, rise * 0.09) + Math.sin(x * 0.7) * Math.cos(z * 0.6) * 0.12 * Math.min(1, rise);
};

export class World {
  constructor(canvas) {
    const renderer = new THREE.WebGLRenderer({ canvas, powerPreference: 'high-performance' });
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer = renderer;
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(WEATHER.clear.sky);
    this.scene.fog = new THREE.FogExp2(WEATHER.clear.sky, WEATHER.clear.fog);
    this.camera = new THREE.PerspectiveCamera(32, 1, 0.1, 60);
    this.pointer = new THREE.Vector2();
    this.clock = new THREE.Timer();
    this.time = 0;
    this.sparks = [];
    this.tickers = new Set();
    this.weather = 'clear';
    this.flash = 0;
    this.lookY = 1.12;
    this.covered = 0; // pixels hidden on the right

    this.lights();
    this.ground();
    this.grass();
    this.forest();
    this.burrow();
    this.air();

    const target = new THREE.WebGLRenderTarget(1, 1, { samples: 4, type: THREE.HalfFloatType });
    this.composer = new EffectComposer(renderer, target);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), 0.28, 0.7, 0.9);
    this.composer.addPass(this.bloom);
    this.composer.addPass(new OutputPass());

    this.pixelRatio = Math.min(devicePixelRatio, 2);
    this.slow = 0;
    addEventListener('resize', () => this.resize());
    addEventListener('pointermove', (e) => {
      this.pointer.set((e.clientX / innerWidth) * 2 - 1, 1 - (e.clientY / innerHeight) * 2);
    });
    this.resize();
    renderer.setAnimationLoop(() => this.frame());
  }

  lights() {
    this.sun = new THREE.DirectionalLight(WEATHER.clear.sun, WEATHER.clear.sunPower);
    this.sun.position.set(-4.5, 5.5, 3.2);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    Object.assign(this.sun.shadow.camera, { left: -4, right: 4, top: 4, bottom: -4, near: 1, far: 18 });
    this.sun.shadow.normalBias = 0.06;
    this.sun.shadow.radius = 5;
    this.rim = new THREE.DirectionalLight(0xffd9a0, 2.4);
    this.rim.position.set(3.5, 3.5, -5);
    this.fill = new THREE.HemisphereLight(0xffe6c4, 0x4d4130, WEATHER.clear.fill);
    this.scene.add(this.sun, this.rim, this.fill);

    // A soft studio of glowing panels, only for reflections in eyes and wet noses.
    const studio = new THREE.Scene();
    studio.background = new THREE.Color(0x40382c);
    const panel = (color, x, y, z, s) => {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(s, s), new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide }));
      m.position.set(x, y, z);
      m.lookAt(0, 0, 0);
      studio.add(m);
    };
    panel(new THREE.Color(9, 6.6, 4), -5, 6, 4, 4);
    panel(new THREE.Color(2.4, 3, 3.6), 5, 5, 3, 3);
    panel(new THREE.Color(0.2, 0.35, 0.12), 0, -5, 0, 14);
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pmrem.fromScene(studio, 0.03).texture;
    this.scene.environmentIntensity = 0.35;
    pmrem.dispose();
  }

  ground() {
    const plane = new THREE.PlaneGeometry(44, 44, 110, 110).rotateX(-Math.PI / 2);
    const pos = plane.attributes.position;
    const colors = [];
    const c = new THREE.Color();
    for (let i = 0; i < pos.count; i++) {
      const [x, z] = [pos.getX(i), pos.getZ(i)];
      pos.setY(i, heightAt(x, z));
      const path = Math.max(0, 1 - Math.hypot(x, z) / 2.3);
      c.set(0x3c4a1f).lerp(new THREE.Color(0x7d5b38), Math.min(1, path * 1.7 + rand(0.12)));
      colors.push(c.r, c.g, c.b);
    }
    plane.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    plane.computeVertexNormals();
    const map = noiseTexture('#d8d8d8', 0.22);
    map.repeat.set(26, 26);
    const mesh = new THREE.Mesh(plane, new THREE.MeshStandardMaterial({ vertexColors: true, map, bumpMap: map, bumpScale: 2, roughness: 1 }));
    mesh.receiveShadow = true;
    this.scene.add(mesh);
  }

  grass() {
    const blade = new THREE.PlaneGeometry(0.035, 0.34, 1, 4).translate(0, 0.17, 0);
    const p = blade.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const t = p.getY(i) / 0.34;
      p.setX(i, p.getX(i) * (1 - t * 0.9));
      p.setZ(i, t * t * 0.09);
    }
    blade.computeVertexNormals();
    const mat = new THREE.MeshStandardMaterial({ side: THREE.DoubleSide, roughness: 0.75 });
    mat.onBeforeCompile = (s) => {
      Object.assign(s.uniforms, furUniforms);
      s.vertexShader = s.vertexShader
        .replace('#include <common>', '#include <common>\nuniform float uTime, uWind; varying float vUp;')
        .replace('#include <begin_vertex>', `#include <begin_vertex>
          vUp = position.y / 0.34;
          vec2 root = vec2(instanceMatrix[3][0], instanceMatrix[3][2]);
          float sway = sin(uTime * 1.6 + root.x * 0.9 + root.y * 0.7) + 0.4 * sin(uTime * 4.3 + root.x * 3.0);
          transformed.xz += vUp * vUp * sway * (0.02 + 0.07 * uWind);`);
      s.fragmentShader = s.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying float vUp;')
        .replace('#include <color_fragment>', '#include <color_fragment>\ndiffuseColor.rgb *= mix(0.32, 1.3, vUp);');
    };
    const count = 26000;
    const mesh = new THREE.InstancedMesh(blade, mat, count);
    const o = new THREE.Object3D();
    const c = new THREE.Color();
    for (let i = 0; i < count; i++) {
      const r = 1.25 + 10.5 * Math.random() ** 0.8;
      const a = rand(Math.PI * 2);
      const [x, z] = [Math.cos(a) * r, Math.sin(a) * r];
      o.position.set(x, heightAt(x, z) - 0.01, z);
      o.rotation.set(rand(0.25, -0.25), rand(6.3), rand(0.25, -0.25));
      o.scale.setScalar(rand(1.25, 0.6) * Math.min(1, 0.3 + (r - 1.2) * 0.55));
      o.updateMatrix();
      mesh.setMatrixAt(i, o.matrix);
      mesh.setColorAt(i, c.setHSL(rand(0.25, 0.17), rand(0.55, 0.38), rand(0.34, 0.2)));
    }
    mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    this.scene.add(mesh);
  }

  forest() {
    const bark = noiseTexture('#6b5140', 0.3, 9);
    bark.repeat.set(3, 5);
    const mat = new THREE.MeshStandardMaterial({ map: bark, bumpMap: bark, bumpScale: 5, roughness: 1 });
    for (let i = 0; i < 120; i++) {
      const a = rand(Math.PI * 2);
      const r = 6.4 + 15 * Math.random() ** 0.8;
      const [x, z] = [Math.cos(a) * r, Math.sin(a) * r];
      if (z > 2.5) continue; // keep the camera's side open
      if (Math.hypot(x + 3.1, z + 4.2) < 2.6 || (Math.abs(x) < 1.1 && z > -9)) continue; // and the burrow and the pet clear
      const w = rand(0.42, 0.18);
      const geo = new THREE.CylinderGeometry(w * 0.7, w, 12, 14, 12);
      const p = geo.attributes.position;
      for (let j = 0; j < p.count; j++) {
        const flare = 1 + Math.max(0, -5 - p.getY(j)) * 0.7;
        const knot = 1 + Math.sin(Math.atan2(p.getZ(j), p.getX(j)) * 5 + p.getY(j)) * 0.06;
        p.setX(j, p.getX(j) * flare * knot);
        p.setZ(j, p.getZ(j) * flare * knot);
      }
      geo.computeVertexNormals();
      const tree = new THREE.Mesh(geo, mat);
      tree.position.set(x, 5.8 + heightAt(x, z), z);
      tree.rotation.set(rand(0.05, -0.05), rand(6), rand(0.05, -0.05));
      this.scene.add(tree);
    }

    const stone = noiseTexture('#8b8a80', 0.25);
    for (const [x, z, s] of [[2.5, -0.9, 0.5], [3.1, -0.4, 0.3], [-2.9, 0.5, 0.34], [2.2, 1.6, 0.17], [-1.9, 1.7, 0.13], [4.6, -2.6, 0.9]]) {
      const geo = new THREE.IcosahedronGeometry(s, 5);
      const p = geo.attributes.position;
      const colors = [];
      const v = new THREE.Vector3();
      const c = new THREE.Color();
      for (let i = 0; i < p.count; i++) {
        v.fromBufferAttribute(p, i);
        const n = v.clone().normalize();
        const bump = Math.sin(n.x * 4 + x * 9) * Math.cos(n.y * 5 + z * 7) * 0.16 + Math.sin(n.z * 9 + x) * 0.06;
        v.multiplyScalar(1 + bump);
        p.setXYZ(i, v.x, v.y * 0.7, v.z);
        c.set(0xa39d90).lerp(new THREE.Color(0x4f6426), Math.max(0, Math.min(1, n.y * 1.8 + bump * 4 - 0.2)));
        colors.push(c.r, c.g, c.b);
      }
      geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
      geo.computeVertexNormals();
      const rock = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ map: stone, bumpMap: stone, bumpScale: 2, vertexColors: true, roughness: 0.95 }));
      rock.position.set(x, heightAt(x, z) + s * 0.25, z);
      rock.castShadow = rock.receiveShadow = true;
      this.scene.add(rock);
    }

    const cap = new THREE.SphereGeometry(1, 28, 14, 0, Math.PI * 2, 0, Math.PI / 2);
    const stem = new THREE.CylinderGeometry(0.22, 0.32, 1, 14);
    for (const [x, z, s] of [[2.05, -0.5, 0.14], [2.25, -0.25, 0.09], [-2.45, 0.85, 0.12], [-2.3, 1.15, 0.07], [1.95, 1.25, 0.08], [-3.4, -0.3, 0.16]]) {
      const g = new THREE.Group();
      const top = new THREE.Mesh(cap, new THREE.MeshPhysicalMaterial({ color: 0xb8391f, roughness: 0.35, clearcoat: 0.5, side: THREE.DoubleSide }));
      top.position.y = 1.1;
      top.scale.set(1, 0.75, 1);
      const foot = new THREE.Mesh(stem, new THREE.MeshStandardMaterial({ color: 0xeadfc8, roughness: 0.8 }));
      foot.position.y = 0.6;
      g.add(top, foot);
      g.scale.setScalar(s);
      g.position.set(x, heightAt(x, z), z);
      g.traverse((m) => { m.castShadow = true; });
      this.scene.add(g);
    }
  }

  /** The pet's home: a grassy mound with a round door and a lamp inside. */
  burrow() {
    const home = new THREE.Group();
    home.position.set(-3.1, 0.1, -4.2);
    home.rotation.y = 0.42;
    const geo = new THREE.SphereGeometry(1.75, 64, 40);
    const p = geo.attributes.position;
    const colors = [];
    const c = new THREE.Color();
    for (let i = 0; i < p.count; i++) {
      const [x, y, z] = [p.getX(i), p.getY(i), p.getZ(i)];
      const k = 1 + Math.sin(x * 3) * Math.cos(z * 2.6 + y) * 0.05;
      p.setXYZ(i, x * k * 1.15, y * k * 0.95, Math.min(z * k, 1.2));
      c.set(0x3a4a1e).lerp(new THREE.Color(0x6a5030), z > 1 ? 0.75 : rand(0.25));
      colors.push(c.r, c.g, c.b);
    }
    geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geo.computeVertexNormals();
    const soil = noiseTexture('#c4bcb0', 0.3);
    soil.repeat.set(9, 6);
    const mound = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ vertexColors: true, map: soil, bumpMap: soil, bumpScale: 4, roughness: 1 }));
    mound.receiveShadow = mound.castShadow = true;

    const wood = noiseTexture('#7a5230', 0.3, 5);
    const frame = new THREE.Mesh(new THREE.TorusGeometry(0.66, 0.09, 18, 60), new THREE.MeshStandardMaterial({ map: wood, bumpMap: wood, bumpScale: 3, roughness: 0.8 }));
    frame.position.set(0, 0.66, 1.22);
    frame.castShadow = true;
    const glow = new THREE.Mesh(new THREE.CircleGeometry(0.64, 48), new THREE.ShaderMaterial({
      uniforms: furUniforms,
      vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: `varying vec2 vUv; uniform float uTime;
        void main() {
          float d = distance(vUv, vec2(0.5, 0.34));
          float flicker = 1.0 + 0.06 * sin(uTime * 7.0) + 0.04 * sin(uTime * 13.0);
          gl_FragColor = vec4(mix(vec3(1.5, 0.72, 0.22), vec3(0.05, 0.022, 0.012), smoothstep(0.0, 0.52, d)) * flicker, 1.0);
        }`,
    }));
    glow.position.set(0, 0.66, 1.215);
    this.lamp = new THREE.PointLight(0xff9a3c, 5, 5, 1.8);
    this.lamp.position.set(0, 0.7, 1.75);
    home.add(mound, frame, glow, this.lamp);

    // Grass growing on the mound
    const tuft = new THREE.ConeGeometry(0.02, 0.24, 4).translate(0, 0.1, 0);
    const tufts = new THREE.InstancedMesh(tuft, new THREE.MeshStandardMaterial({ roughness: 0.8 }), 3200);
    const o = new THREE.Object3D();
    const v = new THREE.Vector3();
    for (let i = 0; i < tufts.count; i++) {
      do v.setFromSphericalCoords(1, Math.acos(rand(1, 0.02)), rand(Math.PI * 2)); while (v.z > 0.6);
      o.position.set(v.x * 1.75 * 1.15, v.y * 1.75 * 0.95, v.z * 1.75);
      o.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), v);
      o.scale.setScalar(rand(1.3, 0.6));
      o.updateMatrix();
      tufts.setMatrixAt(i, o.matrix);
      tufts.setColorAt(i, c.setHSL(rand(0.24, 0.17), 0.45, rand(0.3, 0.15)));
    }
    home.add(tufts);
    this.scene.add(home);

    // Shown only when a pet has died.
    this.marker = new THREE.Group();
    const slab = new THREE.Mesh(new THREE.CapsuleGeometry(0.32, 0.5, 8, 24), new THREE.MeshStandardMaterial({ map: noiseTexture('#9a988f', 0.22), roughness: 0.95 }));
    slab.scale.z = 0.35;
    slab.position.y = 0.4;
    const candle = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.055, 0.2, 16), new THREE.MeshStandardMaterial({ color: 0xf5e6c8, emissive: 0xff8a30, emissiveIntensity: 0.25 }));
    candle.position.set(0.45, 0.1, 0.3);
    const flame = new THREE.Mesh(new THREE.SphereGeometry(0.035, 12, 12), new THREE.MeshBasicMaterial({ color: new THREE.Color(6, 3, 0.9) }));
    flame.scale.y = 2;
    flame.position.set(0.45, 0.27, 0.3);
    const light = new THREE.PointLight(0xffa850, 5, 4);
    light.position.set(0.45, 0.5, 0.5);
    this.marker.add(slab, candle, flame, light);
    this.marker.traverse((m) => { m.castShadow = m.isMesh; });
    this.marker.visible = false;
    this.scene.add(this.marker);
  }

  air() {
    const dot = (() => {
      const cv = document.createElement('canvas');
      cv.width = cv.height = 64;
      const g = cv.getContext('2d');
      const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
      grad.addColorStop(0, '#fff');
      grad.addColorStop(0.3, 'rgba(255,255,255,.6)');
      grad.addColorStop(1, 'rgba(255,255,255,0)');
      g.fillStyle = grad;
      g.fillRect(0, 0, 64, 64);
      return new THREE.CanvasTexture(cv);
    })();
    this.dot = dot;
    const motes = new Float32Array(90 * 3).map((_, i) => (i % 3 === 1 ? rand(3.4, 0.2) : rand(5, -5)));
    this.motes = new THREE.Points(
      new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(motes, 3)),
      new THREE.PointsMaterial({ map: dot, color: 0xffe2a0, size: 0.055, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }),
    );
    this.motes.frustumCulled = false;
    this.scene.add(this.motes);

    // Slanted light through the trees
    this.shafts = new THREE.Group();
    const shaftMat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending,
      uniforms: { uPower: { value: 1 } },
      vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: `varying vec2 vUv; uniform float uPower;
        void main() { float a = sin(vUv.x * 3.1416) * smoothstep(0.0, 0.5, vUv.y) * 0.13 * uPower; gl_FragColor = vec4(1.0, 0.78, 0.45, a); }`,
    });
    this.shaftPower = shaftMat.uniforms.uPower;
    for (const [x, z, w] of [[-3.6, -3.8, 0.9], [-1.4, -4.6, 0.6], [1.2, -4.2, 1.1], [3.4, -5, 0.8]]) {
      const s = new THREE.Mesh(new THREE.PlaneGeometry(w, 9), shaftMat);
      s.position.set(x, 3.6, z);
      s.rotation.z = -0.55;
      this.shafts.add(s);
    }
    this.scene.add(this.shafts);

    const drops = 900;
    const line = new Float32Array(drops * 6);
    for (let i = 0; i < drops; i++) {
      const [x, y, z] = [rand(6, -6), rand(7), rand(5, -5)];
      line.set([x, y, z, x + 0.02, y + 0.28, z], i * 6);
    }
    this.rain = new THREE.LineSegments(
      new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(line, 3)),
      new THREE.LineBasicMaterial({ color: 0xbfd4e6, transparent: true, opacity: 0 }),
    );
    this.rain.frustumCulled = false;
    this.scene.add(this.rain);
  }

  setWeather(name) {
    if (name === this.weather) return;
    this.weather = name;
    this.rain.material.color.set(name === 'mudrain' ? 0x9a7348 : 0xbfd4e6);
  }

  /** Burst of small glowing or matte flecks. */
  burst(position, color, count = 18, { speed = 1.6, size = 0.12, gravity = 2.5, glow = true } = {}) {
    const pos = new Float32Array(count * 3);
    const vel = [];
    for (let i = 0; i < count; i++) {
      position.toArray(pos, i * 3);
      vel.push(new THREE.Vector3(rand(1, -1), rand(1.3, 0), rand(1, -1)).normalize().multiplyScalar(rand(speed, speed * 0.3)));
    }
    const points = new THREE.Points(
      new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(pos, 3)),
      new THREE.PointsMaterial({ map: this.dot, color, size, transparent: true, depthWrite: false, blending: glow ? THREE.AdditiveBlending : THREE.NormalBlending }),
    );
    points.frustumCulled = false;
    this.scene.add(points);
    this.sparks.push({ points, vel, life: 1, gravity });
  }

  resize() {
    const [w, h] = [innerWidth, innerHeight];
    this.renderer.setPixelRatio(this.pixelRatio);
    this.renderer.setSize(w, h, false);
    this.composer.setPixelRatio(this.pixelRatio);
    this.composer.setSize(w, h);
    this.camera.aspect = w / h;
    // Step back on narrow screens so the pet and the falling fruit still fit.
    this.distance = Math.max(7.4, 6.2 / Math.min(1.2, w / h) + 1.4);
    this.camera.updateProjectionMatrix();
  }

  frame() {
    this.clock.update();
    const dt = Math.min(this.clock.getDelta(), 0.1);
    this.time += dt;
    const w = WEATHER[this.weather];
    const k = 1 - Math.exp(-dt * 1.4);
    furUniforms.uTime.value = this.time;
    furUniforms.uWind.value += (w.wind - furUniforms.uWind.value) * k;

    this.flash = Math.max(0, this.flash - dt * 4);
    if (this.weather === 'storm' && Math.random() < dt * 0.14) this.flash = 1;
    const sky = new THREE.Color(w.sky);
    this.scene.background.lerp(sky, k);
    this.scene.fog.color.copy(this.scene.background);
    this.scene.fog.density += (w.fog - this.scene.fog.density) * k;
    this.sun.color.lerp(new THREE.Color(w.sun), k);
    this.power = (this.power ?? w.sunPower) + (w.sunPower - (this.power ?? w.sunPower)) * k;
    this.sun.intensity = this.power + this.flash * 7;
    this.rim.intensity = this.power * 0.55;
    this.fill.intensity += (w.fill - this.fill.intensity) * k;
    this.shaftPower.value = Math.max(0, (this.power - 1.5) / 2.7);
    this.lamp.intensity = 5 + Math.sin(this.time * 7) * 0.4;

    this.rain.material.opacity += (w.rain * 0.5 - this.rain.material.opacity) * k;
    this.rain.visible = this.rain.material.opacity > 0.01;
    if (this.rain.visible) {
      const a = this.rain.geometry.attributes.position;
      for (let i = 0; i < a.count; i += 2) {
        let y = a.getY(i) - dt * 11;
        if (y < 0) y += 7;
        a.setY(i, y);
        a.setY(i + 1, y + 0.28);
      }
      a.needsUpdate = true;
    }

    const m = this.motes.geometry.attributes.position;
    for (let i = 0; i < m.count; i++) {
      m.setX(i, m.getX(i) + Math.sin(this.time * 0.6 + i) * dt * 0.12);
      m.setY(i, m.getY(i) + Math.cos(this.time * 0.5 + i * 1.7) * dt * 0.1);
    }
    m.needsUpdate = true;

    this.sparks = this.sparks.filter((s) => {
      s.life -= dt * 1.1;
      const a = s.points.geometry.attributes.position;
      s.vel.forEach((v, i) => {
        v.y -= s.gravity * dt;
        a.setXYZ(i, a.getX(i) + v.x * dt, a.getY(i) + v.y * dt, a.getZ(i) + v.z * dt);
      });
      a.needsUpdate = true;
      s.points.material.opacity = Math.max(0, s.life);
      if (s.life > 0) return true;
      s.points.removeFromParent();
      s.points.geometry.dispose();
      s.points.material.dispose();
      return false;
    });

    for (const tick of this.tickers) tick(dt, this.time);

    const sway = this.steady ? 0 : 1;
    const cx = this.pointer.x * 0.5 * sway;
    this.camera.position.x += (cx - this.camera.position.x) * k * 2;
    this.camera.position.y += (1.75 + this.pointer.y * 0.16 * sway - this.camera.position.y) * k * 2;
    this.camera.position.z += (this.distance - this.camera.position.z) * k * 2;
    this.aim = (this.aim ?? this.lookY) + (this.lookY - (this.aim ?? this.lookY)) * k * 2;
    this.camera.lookAt(0, this.aim, 0);
    // Slide the picture over when a side panel covers part of it.
    this.shift = (this.shift ?? 0) + (this.covered / 2 - (this.shift ?? 0)) * k * 3;
    this.camera.setViewOffset(innerWidth, innerHeight, this.shift, 0, innerWidth, innerHeight);
    this.composer.render();

    // Trade resolution for smoothness on slower graphics hardware.
    const late = this.clock.getDelta() > 0.03;
    this.slow = document.hidden ? 0 : Math.max(0, this.slow + (late ? 1 : -0.5));
    if (this.slow > 45 && this.pixelRatio > 0.75) {
      this.pixelRatio = Math.max(0.75, this.pixelRatio * 0.75);
      this.slow = 0;
      if (this.pixelRatio < 1) this.bloom.enabled = false;
      this.resize();
    }
  }
}
