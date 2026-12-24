import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';

const WEEKS = 16;
const DAYS = WEEKS * 7;
const DAY = 86_400_000;
const RAMP = [0xf6f0ff, 0xd9c2ff, 0xb48cf5, 0x8a5be0, 0x5f35b8].map((c) => new THREE.Color(c));
const GOLD = new THREE.Color(0xffc53d);
const FLAME = { lit: [0xffb02e, 0xfff0a8], risk: [0x8fb4ff, 0xe6f0ff], cold: [0x9b93b3, 0xc9c3d8] };

/**
 * The team's last 16 weeks on GitHub, planted as a terraced garden behind the pet:
 * one column a week, one step a day, taller and deeper purple for busier days.
 * A flame per teammate floats beside the pet: gold once they have committed today.
 */
export class StreakGarden {
  constructor(world) {
    this.world = world;
    this.root = new THREE.Group();
    this.root.visible = false;
    world.scene.add(this.root);
    this.days = [];
    this.flames = [];
    this.key = '';
    this.grown = 1;

    this.blocks = new THREE.InstancedMesh(
      new RoundedBoxGeometry(1, 1, 1, 3, 0.16).translate(0, 0.5, 0),
      new THREE.MeshPhysicalMaterial({ roughness: 0.35, clearcoat: 0.5, clearcoatRoughness: 0.3 }), DAYS,
    );
    this.blocks.frustumCulled = false;
    this.blocks.castShadow = this.blocks.receiveShadow = true;
    this.root.add(this.blocks);

    const drop = new THREE.LatheGeometry([[0, -0.15], [0.07, -0.13], [0.115, -0.06], [0.11, 0.02], [0.06, 0.13], [0.022, 0.22], [0, 0.28]].map(([x, y]) => new THREE.Vector2(x, y)), 24);
    this.shapes = { outer: drop, inner: drop.clone().scale(0.55, 0.55, 0.55).translate(0, -0.03, 0.055) };

    this.ray = new THREE.Raycaster();
    this.dummy = new THREE.Object3D();
    world.tickers.add((dt, time) => this.update(dt, time));
  }

  /** members: as the server sends them. Rebuilds only when somebody's calendar changed. */
  show(members, now) {
    const key = members.map((m) => `${m.id}${m.levels ?? ''}${m.streak ?? '-'}${m.today ?? ''}`).join();
    if (key === this.key) return;
    const planted = members.some((m) => m.levels);
    // Grow from the soil for a new garden, then only adjust.
    const owner = members[0]?.id;
    if (planted && (!this.days.length || owner !== this.owner)) this.grown = 0;
    this.owner = owner;
    this.key = key;
    this.days = !planted ? [] : Array.from({ length: DAYS }, (_, i) => {
      const linked = members.filter((m) => m.levels);
      const level = Math.max(...linked.map((m) => Number(m.levels[i])));
      return {
        date: new Date(now - (DAYS - 1 - i) * DAY), level, today: i === DAYS - 1,
        by: linked.filter((m) => m.counts[i]).map((m) => [m.name, m.counts[i]]),
      };
    });
    this.blocks.visible = planted;
    this.days.forEach((d, i) => this.blocks.setColorAt(i, d.today && d.level ? GOLD : RAMP[d.level]));
    if (planted) this.blocks.instanceColor.needsUpdate = true;
    this.place();
    this.light(members);
  }

  place() {
    const o = this.dummy;
    this.days.forEach((d, i) => {
      const week = Math.floor(i / 7);
      const step = i % 7;
      const angle = ((week - (WEEKS - 1) / 2) / WEEKS) * 1.75;
      const r = 2.75 + step * 0.27;
      const wave = Math.min(1, Math.max(0, this.grown * 2.4 - (week / WEEKS) * 1.4));
      const pop = 1 - (1 - wave) ** 3;
      const pulse = d.today ? 1 + Math.sin(this.world.time * 3) * 0.12 : 1;
      o.position.set(Math.sin(angle) * r, 0.02 + step * 0.13, -Math.cos(angle) * r + 0.35);
      o.rotation.set(0, -angle, 0);
      o.scale.set(r * 0.1, Math.max(0.001, (0.16 + step * 0.02 + d.level * 0.085) * pop * pulse), 0.23);
      o.updateMatrix();
      this.blocks.setMatrixAt(i, o.matrix);
    });
    this.blocks.instanceMatrix.needsUpdate = true;
    this.blocks.computeBoundingSphere();
  }

  light(members) {
    for (const f of this.flames) {
      f.group.removeFromParent();
      f.group.children.forEach((m) => m.material.dispose());
    }
    this.flames = members.map((m, i) => {
      const [outer, inner] = FLAME[m.today ? 'lit' : m.streak ? 'risk' : 'cold'];
      const strength = m.today ? 1.5 : m.streak ? 1 : 0.7;
      const group = new THREE.Group();
      group.add(
        new THREE.Mesh(this.shapes.outer, new THREE.MeshBasicMaterial({ color: new THREE.Color(outer).multiplyScalar(strength), transparent: true, opacity: 0.88 })),
        new THREE.Mesh(this.shapes.inner, new THREE.MeshBasicMaterial({ color: new THREE.Color(inner).multiplyScalar(strength) })),
      );
      this.root.add(group);
      // Longer streaks burn bigger.
      return { group, phase: (i / members.length) * Math.PI * 2, size: 0.6 + Math.min(0.45, Math.sqrt(m.streak ?? 0) * 0.07), alive: m.today || m.streak };
    });
  }

  update(dt, time) {
    if (!this.root.visible) return;
    if (this.days.length && this.grown < 1) this.grown = Math.min(1, this.grown + dt * 0.7);
    if (this.days.length) this.place();
    for (const { group, phase, size, alive } of this.flames) {
      const a = phase + time * 0.35;
      group.position.set(Math.cos(a) * 1.32, 1.0 + Math.sin(time * 1.4 + phase * 2) * 0.12, Math.sin(a) * 1.0);
      const lick = alive ? Math.sin(time * 11 + phase * 5) * 0.09 : 0;
      group.scale.set(size * (1 - lick * 0.5), size * (1 + lick), size);
      group.rotation.z = alive ? Math.sin(time * 5 + phase) * 0.1 : 0;
    }
  }

  /** The day under the pointer, or null. */
  dayAt(pointer) {
    if (!this.root.visible || !this.days.length) return null;
    this.ray.setFromCamera(pointer, this.world.camera);
    const [hit] = this.ray.intersectObject(this.blocks);
    return hit ? this.days[hit.instanceId] : null;
  }
}
