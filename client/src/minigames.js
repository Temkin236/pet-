import * as THREE from 'three';
import { PAD_NOTES, chirp, thud, tone } from './sound.js';

const ray = new THREE.Raycaster();
const HOLD_KEYS = { ArrowLeft: -1, a: -1, ArrowRight: 1, d: 1 };

/**
 * Runs one care challenge in the scene and resolves with the player's raw input.
 * The server scores it from the same challenge data.
 */
export function playChallenge(game) {
  const { world, ch } = game;
  return new Promise((resolve) => {
    const stage = new THREE.Group();
    world.scene.add(stage);
    const stop = new AbortController();
    const keys = new Set();
    const listen = (type, fn) => addEventListener(type, fn, { signal: stop.signal });
    listen('keydown', (e) => {
      if (e.key in HOLD_KEYS) { keys.add(e.key); e.preventDefault(); }
    });
    listen('keyup', (e) => keys.delete(e.key));
    const steer = () => [...keys].reduce((s, k) => s + HOLD_KEYS[k], 0);

    const began = performance.now();
    const elapsed = () => performance.now() - began;
    let over = false;
    const finish = (input, linger = 350) => {
      if (over) return;
      over = true;
      setTimeout(() => {
        world.tickers.delete(tick);
        stop.abort();
        world.scene.remove(stage);
        stage.traverse((o) => { o.geometry?.dispose(); o.material?.dispose(); });
        resolve(input);
      }, linger);
    };
    const step = { catch: catchFruit, scrub: scrubMud, memory: repeatTune, rhythm: keepBeat }[ch.kind]({
      ...game, stage, listen, steer, elapsed, finish,
    });
    const tick = (dt, time) => {
      const t = elapsed();
      game.progress(Math.min(1, t / ch.duration));
      if (!over) step(dt, t, time);
    };
    world.tickers.add(tick);
  });
}

// ---- Feed: move the pet under ripe fruit, dodge the thorns -----------------------

function catchFruit({ world, pet, ch, stage, steer, elapsed, finish, tally }) {
  const REACH = world.camera.aspect < 0.8 ? 1.15 : 2;
  const caught = [];
  let target = 0;
  const ripe = new THREE.MeshPhysicalMaterial({ color: 0xd9263a, roughness: 0.25, clearcoat: 0.8, emissive: 0x4a0510 });
  const leaf = new THREE.MeshStandardMaterial({ color: 0x5d9a35, roughness: 0.7, side: THREE.DoubleSide });
  const thorn = new THREE.MeshStandardMaterial({ color: 0x2a1c36, roughness: 0.5, emissive: 0x190a2a });
  const items = ch.items.map((item) => {
    const g = new THREE.Group();
    if (item.bad) {
      g.add(new THREE.Mesh(new THREE.IcosahedronGeometry(0.12, 1), thorn));
      for (let i = 0; i < 16; i++) {
        const spike = new THREE.Mesh(new THREE.ConeGeometry(0.03, 0.16, 5), thorn);
        const dir = new THREE.Vector3().setFromSphericalCoords(1, Math.acos(1 - (2 * (i + 0.5)) / 16), i * 2.4);
        spike.position.copy(dir).multiplyScalar(0.17);
        spike.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
        g.add(spike);
      }
    } else {
      const berry = new THREE.Mesh(new THREE.SphereGeometry(0.15, 24, 18), ripe);
      berry.scale.set(1, 1.15, 1);
      g.add(berry);
      for (let i = 0; i < 5; i++) {
        const l = new THREE.Mesh(new THREE.CircleGeometry(0.07, 6), leaf);
        l.position.set(Math.cos(i * 1.257) * 0.06, 0.165, Math.sin(i * 1.257) * 0.06);
        l.rotation.set(-1.2, 0, i * 1.257);
        g.add(l);
      }
    }
    g.traverse((m) => { m.castShadow = true; });
    g.visible = false;
    stage.add(g);
    return { ...item, g, done: false };
  });
  const goodTotal = items.filter((i) => !i.bad).length;
  let keyed = false;
  let lastPointer = world.pointer.x;

  return (dt, t, time) => {
    const dir = steer();
    if (dir) {
      keyed = true;
      target += dir * dt * 4.2;
    } else if (world.pointer.x !== lastPointer) keyed = false;
    if (!keyed) target = world.pointer.x * REACH * 1.35;
    lastPointer = world.pointer.x;
    target = Math.max(-REACH - 0.2, Math.min(REACH + 0.2, target));
    const x = pet.root.position.x;
    pet.root.position.x += (target - x) * (1 - Math.exp(-dt * 9));
    pet.rig.rotation.z = Math.max(-0.22, Math.min(0.22, (x - target) * 0.22));
    pet.gaze.set(0, 0.9);

    for (const item of items) {
      const p = (t - item.t) / ch.fall;
      if (p < 0 || item.done) continue;
      item.g.visible = true;
      const y = 3.9 - 3.8 * p * (0.45 + 0.55 * p);
      item.g.position.set(item.x * REACH, y, 0.75);
      item.g.rotation.set(time * 1.5 + item.id, time * 2, 0);
      const mouth = 1.35 * pet.scale;
      if (y < mouth + 0.3 && y > mouth - 0.45 && Math.abs(item.x * REACH - pet.root.position.x) < 0.47) {
        item.done = true;
        item.g.visible = false;
        caught.push(item.id);
        pet.bite();
        world.burst(item.g.position, item.bad ? 0x7a4aa0 : 0xff5a5a, 14);
        if (item.bad) thud();
        else tone(440 + caught.length * 40, { length: 0.14 });
        const good = items.filter((i) => i.done && !i.bad).length;
        tally(`${good} of ${goodTotal}`);
      } else if (y < 0.1) {
        item.g.position.y = 0.1;
        if (p > 1.4) { item.g.visible = false; }
      }
    }
    if (elapsed() >= ch.duration) finish({ caught }, 0);
  };
}

// ---- Wash: scrub every patch of mud; the pet turns toward your pointer ---------------

function scrubMud({ world, pet, ch, listen, steer, elapsed, finish, tally }) {
  const mudMat = new THREE.MeshStandardMaterial({ color: 0x33200f, roughness: 0.55, transparent: true });
  const cleaned = [];
  pet.gaze.set(0, 0);
  pet.root.updateMatrixWorld(true);
  const spots = ch.spots.map((s) => {
    // Find where a line from outside meets the pet, and stick the mud there.
    const y = (0.42 + s.h * 1.25) * pet.scale;
    const a = s.a * Math.PI * 2;
    const from = new THREE.Vector3(Math.sin(a) * 4, y, Math.cos(a) * 4).applyMatrix4(new THREE.Matrix4().makeTranslation(pet.root.position));
    ray.set(from, new THREE.Vector3(-Math.sin(a), 0, -Math.cos(a)));
    const hit = ray.intersectObjects(pet.touchable)[0];
    const owner = hit?.object.parent ?? pet.body;
    const g = new THREE.Group();
    for (let i = 0; i < 5; i++) {
      const lump = new THREE.Mesh(new THREE.SphereGeometry(0.1 + (i % 3) * 0.025, 14, 10), mudMat.clone());
      lump.position.set(Math.cos(i * 1.9) * 0.09 * (i > 0), Math.sin(i * 1.9) * 0.09 * (i > 0), 0);
      lump.scale.z = 0.45;
      g.add(lump);
    }
    owner.add(g);
    const point = hit?.point ?? new THREE.Vector3(Math.sin(a) * 0.4, y, Math.cos(a) * 0.4);
    g.position.copy(owner.worldToLocal(point.clone()));
    g.position.addScaledVector(g.position.clone().setY(0).normalize(), 0.075);
    g.lookAt(from.setY(point.y));
    const reach = new THREE.Mesh(new THREE.SphereGeometry(0.27, 10, 8), new THREE.MeshBasicMaterial({ visible: false }));
    g.add(reach);
    return { id: s.id, g, reach, dirt: 1 };
  });
  const remove = (s) => {
    s.g.removeFromParent();
    s.g.traverse((o) => { o.geometry?.dispose(); o.material?.dispose(); });
  };
  const at = new THREE.Vector3();
  const scrub = (s, amount) => {
    if (s.dirt <= 0) return;
    s.dirt -= amount;
    s.g.getWorldPosition(at);
    if (Math.random() < 0.5) world.burst(at, 0xeaf6ff, 3, { speed: 0.9, size: 0.17, gravity: -0.5, glow: false });
    s.g.children.forEach((l) => { if (l !== s.reach) l.material.opacity = Math.max(0, s.dirt); });
    if (s.dirt <= 0) {
      cleaned.push(s.id);
      world.burst(at, 0xffffff, 14, { size: 0.15 });
      tone(520 + cleaned.length * 60, { length: 0.18 });
      tally(`${cleaned.length} of ${spots.length}`);
      remove(s);
      if (cleaned.length === spots.length) end();
    }
  };
  const end = () => {
    spots.filter((s) => s.dirt > 0).forEach(remove);
    finish({ cleaned });
  };
  const left = () => spots.filter((s) => s.dirt > 0);
  listen('pointermove', (e) => {
    ray.setFromCamera(world.pointer, world.camera);
    const hits = ray.intersectObjects([...left().map((s) => s.reach), pet.body.skin, pet.skull.skin], false);
    const spot = hits.length && left().find((s) => s.reach === hits[0].object);
    if (spot) scrub(spot, Math.min(0.22, Math.hypot(e.movementX, e.movementY) / 170));
  });
  listen('keydown', (e) => {
    if (e.key !== ' ') return;
    e.preventDefault();
    const near = left().map((s) => ({ s, z: s.g.getWorldPosition(new THREE.Vector3()).z })).sort((a, b) => b.z - a.z)[0];
    if (near && near.z > pet.root.position.z + 0.1) scrub(near.s, 0.34);
  });

  return (dt) => {
    const edge = Math.abs(world.pointer.x) > 0.16 ? world.pointer.x - Math.sign(world.pointer.x) * 0.16 : 0;
    pet.root.rotation.y -= (steer() * 1.5 + edge * 4.5) * dt;
    if (elapsed() >= ch.duration) end();
  };
}

// ---- Play: watch the toadstools light up, then repeat the tune ----------------------

function repeatTune({ world, pet, ch, stage, listen, elapsed, finish, tally, hint }) {
  const taps = [];
  const hues = [0xff5a4f, 0xffb52e, 0x7fd14a, 0x43b6e8, 0xb678f0];
  const spread = world.camera.aspect < 0.8 ? 0.62 : 1;
  const pads = hues.map((color, i) => {
    const g = new THREE.Group();
    const cap = new THREE.Mesh(
      new THREE.SphereGeometry(0.36, 36, 18, 0, Math.PI * 2, 0, Math.PI / 2),
      new THREE.MeshPhysicalMaterial({ color, emissive: color, emissiveIntensity: 0.06, roughness: 0.3, clearcoat: 0.7, side: THREE.DoubleSide }),
    );
    cap.scale.y = 0.62;
    cap.position.y = 0.24;
    const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.15, 0.28, 18), new THREE.MeshStandardMaterial({ color: 0xefe4cc }));
    stem.position.y = 0.12;
    cap.castShadow = stem.castShadow = true;
    g.add(cap, stem);
    const a = (i - 2) * 0.5;
    g.position.set(Math.sin(a) * 2.05 * spread, 0, 0.35 + Math.cos(a) * 1.45);
    g.scale.setScalar(spread);
    stage.add(g);
    return { g, cap, lit: 0, i };
  });
  const light = (i, time = 0.4) => {
    pads[i].lit = time;
    tone(PAD_NOTES[i], { length: 0.4, type: 'triangle' });
  };
  const lead = 900;
  let shown = 0;
  let open = false;
  const press = (i) => {
    if (!open || taps.length >= ch.sequence.length) return;
    taps.push(i);
    light(i, 0.3);
    pet.jump(0.5);
    pet.gaze.set((i - 2) * 0.4, -0.5);
    tally(`${taps.length} of ${ch.sequence.length}`);
    const wrong = ch.sequence[taps.length - 1] !== i;
    if (wrong) thud();
    if (wrong || taps.length === ch.sequence.length) finish({ taps }, 600);
  };
  listen('pointerdown', () => {
    ray.setFromCamera(world.pointer, world.camera);
    const hit = ray.intersectObjects(pads.map((p) => p.cap))[0];
    if (hit) press(pads.findIndex((p) => p.cap === hit.object));
  });
  listen('keydown', (e) => {
    if (!e.repeat && /^[1-5]$/.test(e.key)) press(Number(e.key) - 1);
  });
  world.steady = true;

  return (dt) => {
    const t = elapsed();
    while (shown < ch.sequence.length && t >= lead + shown * ch.step) {
      light(ch.sequence[shown], ch.step / 1000 * 0.7);
      pet.gaze.set((ch.sequence[shown] - 2) * 0.4, -0.5);
      shown++;
    }
    if (!open && t >= lead + ch.sequence.length * ch.step) {
      open = true;
      hint('Your go. Repeat the tune: tap the toadstools, or press 1 to 5.');
    }
    for (const p of pads) {
      p.lit = Math.max(0, p.lit - dt);
      const on = p.lit > 0 ? 1 : 0;
      p.cap.material.emissiveIntensity += (on * 1.5 + 0.06 - p.cap.material.emissiveIntensity) * Math.min(1, dt * 18);
      p.cap.scale.y = 0.62 - on * 0.14;
    }
    if (t >= ch.duration) finish({ taps }, 0);
  };
}

// ---- Rest and heal: tap as each ring closes on the glowing circle ---------------------

function keepBeat({ world, pet, ch, stage, listen, elapsed, finish, tally, action }) {
  const color = action === 'heal' ? 0x7dffb0 : 0x9cc4ff;
  const HOME = 1.15;
  const APPROACH = 1500;
  const taps = [];
  let hits = 0;
  const ringGeo = new THREE.TorusGeometry(1, 0.018, 10, 90).rotateX(Math.PI / 2);
  const ring = (c, opacity) => new THREE.Mesh(ringGeo, new THREE.MeshBasicMaterial({ color: c, transparent: true, opacity, depthWrite: false }));
  const home = ring(new THREE.Color(color).multiplyScalar(1.8), 1);
  home.scale.set(HOME, 2.2, HOME);
  home.position.y = 0.07;
  stage.add(home);
  const beats = ch.beats.map((t) => {
    const r = ring(color, 0);
    r.position.y = 0.09;
    stage.add(r);
    return { t, r, state: 'coming' };
  });
  pet.asleep = action === 'rest';
  const tap = (e) => {
    // When the press happened, not when a busy frame got round to it.
    const t = Math.round(elapsed() - (performance.now() - e.timeStamp));
    taps.push(t);
    const near = beats.filter((b) => b.state === 'coming').sort((a, b) => Math.abs(a.t - t) - Math.abs(b.t - t))[0];
    const off = near ? Math.abs(near.t - t) : Infinity;
    if (off <= 280) {
      near.state = 'hit';
      hits += 1;
      tone(action === 'heal' ? 392 : 294 + (hits % 4) * 40, { length: 0.5 });
      world.burst(new THREE.Vector3(0, 0.5, 1.1), color, off <= 100 ? 22 : 8, { gravity: -0.6 });
      tally(off <= 100 ? 'Perfect' : off <= 180 ? 'Good' : 'Just made it');
    } else {
      thud();
      tally('Too eager');
    }
  };
  listen('pointerdown', tap);
  listen('keydown', (e) => {
    if (e.key === ' ' && !e.repeat) { e.preventDefault(); tap(e); }
  });

  return (dt, t, time) => {
    for (const b of beats) {
      const p = (b.t - t) / APPROACH;
      const seen = b.state === 'coming' && p < 1 && p > -0.2;
      b.r.visible = seen;
      if (seen) {
        const s = HOME + Math.max(-0.12, p) * 2.6;
        b.r.scale.set(s, 1, s);
        b.r.material.opacity = Math.min(1, (1 - p) * 1.6) * (p < 0 ? 0.4 : 1);
      }
      if (b.state === 'coming' && p < -0.2) {
        b.state = 'missed';
        tally('Missed');
      }
    }
    pet.rig.rotation.z = Math.sin(time * 1.8) * 0.05;
    if (t >= ch.duration) {
      if (hits >= beats.length * 0.7) chirp();
      finish({ taps: taps.slice(0, 80) }, 200);
    }
  };
}
