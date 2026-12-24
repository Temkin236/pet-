import * as THREE from 'three';
import { furPart, newFurState } from './fur.js';

const mix = (a, b, t) => new THREE.Color(a).lerp(new THREE.Color(b), Math.min(1, Math.max(0, t)));
const smooth = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

const LOOKS = {
  fox: { coat: 0xd9682a, dark: 0x3a1d12, pale: 0xfff1dc, iris: ['#ffcb5c', '#a34f0a'], ear: 0xe9a08a },
  panda: { coat: 0x9c3a1c, dark: 0x24110d, pale: 0xf9e6cf, iris: ['#8a5a30', '#2b1608'], ear: 0xf3dfc8 },
  bunny: { coat: 0xb9a48c, dark: 0x6f5a48, pale: 0xfff8ee, iris: ['#7fa4c4', '#23405e'], ear: 0xe8aaa2 },
};

function eyeTexture([light, dark]) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 256;
  const g = canvas.getContext('2d');
  g.fillStyle = '#120b08';
  g.fillRect(0, 0, 256, 256);
  const iris = g.createRadialGradient(128, 138, 18, 128, 128, 104);
  iris.addColorStop(0, light);
  iris.addColorStop(0.72, dark);
  iris.addColorStop(1, '#120b08');
  g.fillStyle = iris;
  g.beginPath();
  g.arc(128, 128, 106, 0, 7);
  g.fill();
  g.globalAlpha = 0.25;
  g.strokeStyle = light;
  for (let i = 0; i < 70; i++) {
    const a = (i / 70) * Math.PI * 2;
    g.beginPath();
    g.moveTo(128 + Math.cos(a) * 48, 128 + Math.sin(a) * 48);
    g.lineTo(128 + Math.cos(a) * (78 + (i % 5) * 5), 128 + Math.sin(a) * (78 + (i % 5) * 5));
    g.stroke();
  }
  g.globalAlpha = 1;
  g.fillStyle = '#050302';
  g.beginPath();
  g.arc(128, 128, 56, 0, 7);
  g.fill();
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function flowerCrown() {
  const crown = new THREE.Group();
  const petal = new THREE.SphereGeometry(0.062, 14, 10).scale(1, 0.42, 0.72).translate(0.062, 0, 0);
  const petals = new THREE.InstancedMesh(petal, new THREE.MeshPhysicalMaterial({ roughness: 0.55, sheen: 0.5 }), 13 * 6);
  const hearts = new THREE.InstancedMesh(new THREE.SphereGeometry(0.04, 14, 10), new THREE.MeshStandardMaterial({ color: 0xffcf4d, roughness: 0.5 }), 13);
  const colors = [0xffffff, 0xb98cf7, 0xff9fc4, 0xffe08a].map((c) => new THREE.Color(c));
  const stem = new THREE.Object3D();
  const leaf = new THREE.Object3D();
  stem.add(leaf);
  for (let i = 0; i < 13; i++) {
    const a = (i / 13) * Math.PI * 2;
    stem.position.set(Math.cos(a) * 0.5, Math.sin(i * 2.4) * 0.018, Math.sin(a) * 0.44);
    // Each blossom faces outwards and a little up.
    stem.rotation.set(0, -a, -0.95, 'YXZ');
    stem.scale.setScalar(0.95 + (i % 3) * 0.16);
    for (let k = 0; k < 6; k++) {
      leaf.rotation.y = (k / 6) * Math.PI * 2;
      stem.updateMatrixWorld(true);
      petals.setMatrixAt(i * 6 + k, leaf.matrixWorld);
      petals.setColorAt(i * 6 + k, colors[i % 4]);
    }
    hearts.setMatrixAt(i, stem.matrixWorld);
  }
  crown.add(petals, hearts);
  crown.traverse((m) => { m.castShadow = true; });
  return crown;
}

function goldCrown() {
  const crown = new THREE.Group();
  const gold = new THREE.MeshPhysicalMaterial({ color: 0xffc235, metalness: 0.75, roughness: 0.22, clearcoat: 0.6, envMapIntensity: 5, side: THREE.DoubleSide });
  const band = new THREE.CylinderGeometry(0.33, 0.29, 0.26, 80, 6, true);
  const p = band.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const up = (p.getY(i) + 0.13) / 0.26;
    const a = Math.atan2(p.getZ(i), p.getX(i));
    p.setY(i, p.getY(i) + up * 0.13 * Math.abs(Math.cos(a * 2.5)) ** 1.5 - up * 0.06);
  }
  band.computeVertexNormals();
  crown.add(new THREE.Mesh(band, gold), new THREE.Mesh(new THREE.TorusGeometry(0.295, 0.025, 12, 60).rotateX(Math.PI / 2).translate(0, -0.12, 0), gold));
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2 + Math.PI / 2;
    const gem = new THREE.Mesh(new THREE.SphereGeometry(0.038, 18, 14), new THREE.MeshPhysicalMaterial({ color: i % 2 ? 0xff6fa5 : 0x8a5be0, roughness: 0.08, clearcoat: 1 }));
    gem.position.set(Math.cos(a) * 0.32, 0, Math.sin(a) * 0.32);
    crown.add(gem);
  }
  crown.traverse((m) => { m.castShadow = true; });
  return crown;
}

export class Creature {
  constructor(species) {
    this.species = species;
    this.look = LOOKS[species];
    this.fur = newFurState();
    this.root = new THREE.Group(); // placed and turned by the game
    this.rig = new THREE.Group(); // squash, hop and lean
    this.root.add(this.rig);
    this.mood = 'calm';
    this.gaze = new THREE.Vector2();
    this.hop = 0;
    this.chew = 0;
    this.blinkAt = 1.5;
    this.lid = 0;
    this.asleep = false;
    this.build();
  }

  part(options, x = 0, y = 0, z = 0, parent = this.rig) {
    const p = furPart(this.fur, options);
    p.position.set(x, y, z);
    parent.add(p);
    return p;
  }

  build() {
    const { species, look } = this;
    const { coat, dark, pale } = look;
    const fox = species === 'fox';
    const panda = species === 'panda';
    const bunny = species === 'bunny';

    // Pear-shaped, sitting body.
    this.body = this.part({
      shape: (v) => {
        const wide = 0.56 - 0.17 * smooth(-0.5, 1, v.y);
        v.set(v.x * wide, v.y * 0.62, v.z * wide * 0.95);
      },
      color: (v) => {
        const front = smooth(0.12, 0.34, v.z + 0.08 - Math.abs(v.x) * 0.75);
        return panda ? mix(coat, dark, front + smooth(-0.2, -0.5, v.y) * 0.6) : mix(coat, pale, front);
      },
      fluff: (v) => 1 + 0.55 * smooth(0.1, 0.45, v.y) * smooth(0, 0.3, v.z),
      length: 0.14,
    }, 0, 0.66, 0);

    this.head = new THREE.Group();
    this.head.position.set(0, 1.42, 0.08);
    this.rig.add(this.head);
    const muzzle = fox ? 0.27 : panda ? 0.15 : 0.13;
    this.skull = this.part({
      shape: (v) => {
        const f = smooth(0.62, 1, v.z - Math.abs(v.y + 0.3) * 0.38 - Math.abs(v.x) * 0.28);
        const cheek = 1 + 0.12 * smooth(0.3, 0.9, Math.abs(v.x)) * smooth(0.3, -0.5, v.y);
        v.set(v.x * 0.6 * cheek * (1 - f * 0.12), v.y * 0.5 - f * 0.03, v.z * 0.5 + f * muzzle);
      },
      color: (v) => {
        const ax = Math.abs(v.x);
        if (fox) return mix(coat, pale, smooth(0.02, -0.12, v.y - ax * 0.28) * smooth(-0.1, 0.2, v.z));
        if (panda) {
          const muzzlePale = smooth(0.24, 0.12, Math.hypot(ax * 0.9, v.y + 0.14)) * smooth(0.2, 0.4, v.z);
          const brow = smooth(0.13, 0.05, Math.hypot(ax - 0.24, (v.y - 0.21) * 1.2)) * smooth(0, 0.2, v.z);
          const cheek = smooth(0.2, 0.09, Math.hypot(ax - 0.44, v.y + 0.09)) * smooth(-0.1, 0.1, v.z);
          const tear = smooth(0.09, 0.03, Math.abs(ax - 0.27)) * smooth(0, -0.1, v.y) * smooth(0.1, 0.3, v.z);
          return mix(mix(coat, dark, tear * 0.8), pale, Math.max(muzzlePale, brow, cheek));
        }
        return mix(mix(coat, dark, smooth(0.25, 0.5, v.y) * 0.35), pale, smooth(0.3, 0.14, Math.hypot(ax, v.y + 0.17)) * smooth(0.1, 0.4, v.z));
      },
      fluff: (v) => {
        const eye = smooth(0.11, 0.25, Math.hypot(Math.abs(v.x) - 0.225, v.y - 0.035, (v.z - 0.45) * 0.6));
        const nose = smooth(0.08, 0.42, Math.hypot(v.x, v.y + 0.12, v.z - 0.5 - muzzle));
        const ruff = 1 + 0.7 * smooth(0.34, 0.6, Math.abs(v.x)) * smooth(0.12, -0.2, v.y);
        return Math.max(0.1, Math.min(eye, 0.22 + nose * 0.78)) * ruff;
      },
      length: 0.13,
      density: 72,
      detail: 84,
    }, 0, 0, 0, this.head);

    this.buildFace(muzzle);
    this.buildEars(fox, panda, bunny);

    this.arms = [-1, 1].map((side) => {
      const arm = this.part({
        shape: (v) => v.set(v.x * 0.13, v.y * 0.27, v.z * 0.14),
        color: (v) => (bunny ? mix(coat, pale, smooth(-0.08, -0.2, v.y)) : mix(coat, dark, smooth(0.1, -0.08, v.y))),
        length: 0.07, detail: 28,
      }, side * 0.33, 0.72, 0.3);
      arm.rotation.set(-0.5, 0, side * -0.18);
      return arm;
    });
    this.feet = [-1, 1].map((side) => {
      const foot = this.part({
        shape: (v) => v.set(v.x * 0.17, v.y * 0.12, v.z * (bunny ? 0.33 : 0.25)),
        color: () => (bunny ? pale : dark),
        length: 0.06, detail: 28,
      }, side * 0.31, 0.13, 0.42);
      foot.rotation.y = side * 0.25;
      return foot;
    });
    this.buildTail(fox, panda);
  }

  buildFace(muzzle) {
    const eyeMap = eyeTexture(this.look.iris);
    const eyeMat = new THREE.MeshPhysicalMaterial({ map: eyeMap, roughness: 0.06, clearcoat: 1, clearcoatRoughness: 0.03, envMapIntensity: 1.6 });
    const lidMat = new THREE.MeshStandardMaterial({ color: mix(this.look.coat, this.look.dark, 0.35), roughness: 0.9, side: THREE.DoubleSide });
    this.eyes = [-1, 1].map((side) => {
      const socket = new THREE.Group();
      socket.position.set(side * 0.225, 0.035, 0.395);
      socket.rotation.y = side * 0.3;
      const ball = new THREE.Mesh(new THREE.SphereGeometry(0.138, 40, 28), eyeMat);
      // Turn the sphere so the middle of its texture faces forward, and spread the iris over the front.
      const uv = ball.geometry.attributes.uv;
      const p = ball.geometry.attributes.position;
      for (let i = 0; i < uv.count; i++) {
        const front = p.getZ(i) > 0;
        uv.setXY(i, front ? 0.5 + p.getX(i) / 0.262 : 0.01, front ? 0.5 + p.getY(i) / 0.262 : 0.01);
      }
      const lid = new THREE.Mesh(new THREE.SphereGeometry(0.146, 32, 16, 0, Math.PI * 2, 0, Math.PI / 2), lidMat);
      const glint = new THREE.Mesh(new THREE.SphereGeometry(0.02, 12, 8), new THREE.MeshBasicMaterial({ color: 0xffffff }));
      glint.position.set(-0.042, 0.058, 0.114);
      socket.add(ball, lid, glint);
      this.head.add(socket);
      return { ball, lid, glint };
    });

    const nose = new THREE.Mesh(
      new THREE.SphereGeometry(0.062, 24, 18),
      new THREE.MeshPhysicalMaterial({ color: this.species === 'bunny' ? 0xc97f7c : 0x1a100e, roughness: 0.3, clearcoat: 0.8 }),
    );
    nose.scale.set(1.25, 0.85, 0.8);
    nose.position.set(0, -0.09, 0.545 + muzzle);
    this.nose = nose;
    this.head.add(nose);

    const mouthMat = new THREE.MeshStandardMaterial({ color: 0x3a1714, roughness: 0.7 });
    const curve = new THREE.CatmullRomCurve3([[-0.085, 0.005], [-0.045, -0.025], [0, 0.004], [0.045, -0.025], [0.085, 0.005]].map(([x, y]) => new THREE.Vector3(x, y, -Math.abs(x) * 0.5)));
    this.mouth = new THREE.Mesh(new THREE.TubeGeometry(curve, 24, 0.009, 8), mouthMat);
    this.mouth.position.set(0, -0.175, 0.535 + muzzle);
    this.jaw = new THREE.Mesh(new THREE.SphereGeometry(0.055, 20, 14), new THREE.MeshStandardMaterial({ color: 0x8e2f35, roughness: 0.5 }));
    this.jaw.position.set(0, -0.2, 0.5 + muzzle);
    this.jaw.scale.setScalar(0.001);
    this.head.add(this.mouth, this.jaw);

    // Whiskers
    const points = [];
    for (const side of [-1, 1]) {
      for (let i = 0; i < 3; i++) {
        points.push(side * 0.1, -0.14 - i * 0.025, 0.46 + muzzle, side * 0.42, -0.1 - i * 0.07, 0.4 + muzzle);
      }
    }
    const geo = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(points, 3));
    this.head.add(new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ color: 0xfff6e6, transparent: true, opacity: 0.28 })));
  }

  buildEars(fox, panda, bunny) {
    const { coat, dark, pale, ear } = this.look;
    const size = bunny ? [0.13, 0.5, 0.06] : fox ? [0.19, 0.31, 0.07] : [0.17, 0.17, 0.07];
    this.ears = [-1, 1].map((side) => {
      const pivot = new THREE.Group();
      pivot.position.set(side * (bunny ? 0.17 : 0.36), bunny ? 0.4 : 0.35, -0.02);
      this.part({
        shape: (v) => {
          const up = (v.y + 1) / 2;
          const taper = fox ? 1.12 - up * 0.95 : 1;
          const cup = v.z > 0 ? 0.25 : 1; // hollow at the front
          v.set(v.x * size[0] * taper, v.y * size[1], v.z * size[2] * cup);
        },
        color: (v, u) => {
          const inner = u.z > 0 ? smooth(0.95, 0.5, Math.hypot(u.x, u.y)) : 0;
          const back = fox ? mix(coat, dark, smooth(0.05, 0.2, v.y)) : panda ? mix(pale, coat, smooth(0.6, 0.2, Math.hypot(u.x, u.y))) : coat;
          return mix(back, ear, inner);
        },
        fluff: (v, u) => (u.z > 0.2 ? 0.45 : 1),
        length: panda ? 0.09 : 0.055, detail: 36,
      }, 0, size[1] * 0.8, 0, pivot);
      pivot.userData.lean = side * (bunny ? -0.16 : fox ? -0.3 : -0.55);
      pivot.userData.side = side;
      this.head.add(pivot);
      return pivot;
    });
  }

  buildTail(fox, panda) {
    const { coat, dark, pale } = this.look;
    this.tail = new THREE.Group();
    this.tail.position.set(0, 0.3, -0.38);
    this.rig.add(this.tail);
    if (!fox && !panda) {
      this.part({ shape: (v) => v.multiplyScalar(0.17), color: () => pale, length: 0.14, detail: 28 }, 0, 0.08, -0.12, this.tail);
      return;
    }
    const curve = new THREE.CatmullRomCurve3([[0, 0, 0], [0.35, -0.08, -0.25], [0.78, 0.12, -0.2], [1.0, 0.62, -0.05], [0.95, 1.02, 0]].map((p) => new THREE.Vector3(...p)));
    const at = new THREE.Vector3();
    const tan = new THREE.Vector3();
    const side = new THREE.Vector3();
    const up = new THREE.Vector3(0, 0, 1);
    this.part({
      shape: (v) => {
        const t = Math.min(1, Math.max(0, (v.y + 1) / 2)); // rounding can stray outside
        curve.getPoint(t, at);
        curve.getTangent(t, tan);
        side.crossVectors(tan, up).normalize();
        const depth = new THREE.Vector3().crossVectors(side, tan);
        const r = (fox ? 0.1 + 0.15 * Math.sin(Math.PI * t ** 0.8) : 0.15 + 0.03 * Math.sin(Math.PI * t));
        const { x, z } = v;
        v.copy(at).addScaledVector(side, x * r).addScaledVector(depth, z * r);
      },
      color: (v, u) => {
        const t = (u.y + 1) / 2;
        if (fox) return mix(coat, pale, smooth(0.78, 0.86, t));
        return mix(coat, t > 0.93 ? dark : pale, smooth(0.1, 0.5, Math.sin(t * 34)));
      },
      length: 0.17, density: 58, detail: 64,
    }, 0, 0, 0, this.tail);
  }

  setStage(stage) {
    this.size = { baby: 0.74, young: 0.88, grown: 1 }[stage] ?? 1;
    this.headSize = { baby: 1.14, young: 1.05, grown: 1 }[stage] ?? 1;
  }

  /** A reward to wear: 'flowers' for a grown pet, 'gold' for a long team streak, or null. */
  setCrown(kind) {
    if (kind === (this.crownKind ?? null)) return;
    this.crownKind = kind;
    if (this.crown) {
      this.crown.removeFromParent();
      this.crown.traverse((m) => { m.geometry?.dispose(); m.material?.dispose(); });
      this.crown = null;
    }
    if (!kind) return;
    this.crown = kind === 'gold' ? goldCrown() : flowerCrown();
    this.crown.position.set(0, kind === 'gold' ? 0.5 : 0.36, 0.05);
    this.crown.rotation.x = -0.08;
    this.head.add(this.crown);
  }

  jump(power = 1) {
    if (this.hop <= 0) Object.assign(this, { hop: 1, hopPower: power });
  }

  bite() {
    this.chew = 0.7;
  }

  /** meshes a pointer can touch */
  get touchable() {
    this.touch ??= [this.body.skin, this.skull.skin];
    return this.touch;
  }

  update(dt, time) {
    const { mood } = this;
    const low = ['sad', 'sick', 'sleepy', 'hungry'].includes(mood);
    const happy = mood === 'happy';
    const ease = (from, to, speed) => from + (to - from) * (1 - Math.exp(-speed * dt));

    this.scale = ease(this.scale ?? 0.01, this.size ?? 1, 4);
    const breath = Math.sin(time * (this.asleep ? 1.1 : 2.1)) * 0.012;
    let squash = 1 + breath;
    this.hop = Math.max(0, this.hop - dt * 2);
    if (this.hop > 0) {
      const t = 1 - this.hop;
      this.rig.position.y = Math.max(0, Math.sin(t * Math.PI)) * 0.5 * this.hopPower;
      squash += Math.cos(t * Math.PI * 2) * -0.09;
    } else {
      this.rig.position.y = 0;
    }
    this.rig.scale.set(this.scale / Math.sqrt(squash), this.scale * squash, this.scale / Math.sqrt(squash));

    this.slump = ease(this.slump ?? 0, this.asleep ? 1 : low ? 0.55 : 0, 3);
    this.head.scale.setScalar(this.headSize ?? 1);
    this.head.rotation.y = ease(this.head.rotation.y, this.asleep ? 0.2 : this.gaze.x * 0.55, 6);
    this.head.rotation.x = ease(this.head.rotation.x, -this.gaze.y * 0.25 * (1 - this.slump) + this.slump * 0.34, 6);
    this.head.rotation.z = Math.sin(time * 0.7) * 0.05 + (happy ? Math.sin(time * 2.4) * 0.05 : 0);
    this.head.position.y = 1.42 - this.slump * 0.1 + breath;

    this.ears.forEach((e) => {
      const { lean, side } = e.userData;
      const twitch = Math.max(0, Math.sin(time * 1.3 + side * 2) - 0.94) * 4;
      e.rotation.z = lean * (1 + this.slump * 2.2) + twitch * side * -0.4;
      e.rotation.x = -this.slump * 0.35 + (this.hop > 0 ? -0.4 * this.hop : 0);
    });
    const wag = this.asleep ? 0.03 : happy ? 0.38 : low ? 0.04 : 0.14;
    this.tail.rotation.y = Math.sin(time * (happy ? 7 : 2.2)) * wag;
    this.tail.rotation.z = -this.slump * 0.35;
    this.arms.forEach((a, i) => {
      a.rotation.x = -0.5 - (this.hop > 0 ? Math.sin(this.hop * Math.PI) * 1.4 : 0) - (this.chew > 0 ? 0.7 : 0) + breath * (i ? 2 : -2);
    });

    // Blinking and drooping lids
    this.blinkAt -= dt;
    if (this.blinkAt < -0.14) this.blinkAt = 1.6 + Math.random() * 3.5;
    const blink = this.blinkAt < 0 ? 1 : 0;
    const droop = this.asleep ? 1 : mood === 'sleepy' || mood === 'sick' ? 0.55 : mood === 'sad' ? 0.35 : 0.17;
    this.lid = ease(this.lid, Math.max(blink, droop), blink ? 40 : 12);
    for (const { ball, lid, glint } of this.eyes) {
      lid.rotation.x = -1.15 + this.lid * 2.2;
      ball.rotation.set(-this.gaze.y * 0.22, this.gaze.x * 0.28, 0);
      glint.visible = this.lid < 0.6;
    }

    this.chew = Math.max(0, this.chew - dt);
    const open = this.chew > 0 ? 0.6 + Math.abs(Math.sin(time * 16)) * 0.6 : happy ? 0.75 : 0.001;
    this.jaw.scale.setScalar(ease(this.jaw.scale.x, open, 18));
    this.mouth.rotation.z = 0;
    this.mouth.scale.y = ease(this.mouth.scale.y, low ? -0.8 : 1, 6);
    this.nose.scale.y = 0.85 + Math.sin(time * 6) * 0.03;
  }

  dispose() {
    this.root.removeFromParent();
    this.root.traverse((o) => {
      o.geometry?.dispose();
      o.material?.map?.dispose();
      o.material?.dispose();
    });
  }
}
