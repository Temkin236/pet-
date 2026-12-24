import * as THREE from 'three';

const SHELLS = 30;
export const furUniforms = {
  uTime: { value: 0 },
  uWind: { value: 0.3 },
};

/**
 * Shell fur: the skin is drawn many times, each copy a little further out, and every
 * copy keeps only the pixels where a strand passes. Lighting and shadows stay three.js's own.
 */
function furMaterial(state, { length, density }) {
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.82, metalness: 0 });
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, furUniforms, state, { uLen: { value: length }, uDensity: { value: density } });
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
        attribute float furLen;
        uniform float uLen, uTime, uWind;
        varying float vH; varying vec3 vP;`)
      .replace('#include <begin_vertex>', `
        vH = float(gl_InstanceID + 1) / ${SHELLS.toFixed(1)};
        vP = position;
        float reach = uLen * furLen * vH;
        vec3 transformed = position + normal * reach;
        float gust = sin(uTime * 1.7 + position.x * 3.0 + position.y * 2.0) * uWind;
        transformed += vec3(gust * 0.35, -0.55, 0.0) * reach * vH;`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        uniform float uDensity, uMud, uPale;
        varying float vH; varying vec3 vP;
        vec3 hash33(vec3 p) {
          p = fract(p * vec3(.1031, .1030, .0973));
          p += dot(p, p.yxz + 33.33);
          return fract((p.xxy + p.yxx) * p.zyx);
        }
        const mat3 FUR_TILT = mat3(0.36, 0.48, -0.8, -0.8, 0.6, 0.0, 0.48, 0.64, 0.6);
        float blotch(vec3 p) {
          return sin(p.x * 5.1 + sin(p.y * 4.3)) * sin(p.y * 6.2 + 1.3) * sin(p.z * 5.7 + sin(p.x * 3.1));
        }`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        // Tilted and warped, so the grid behind the strands never lines up with a flat surface.
        vec3 cell = FUR_TILT * vP * uDensity;
        cell += 0.45 * sin(cell.yzx * 0.73) + 0.3 * sin(cell.zxy * 1.9);
        vec3 r = hash33(floor(cell) + 71.0);
        float strand = 0.45 + 0.55 * r.x;
        float away = length(fract(cell) - (0.32 + 0.36 * r.yzx));
        if (vH > strand || away > 0.66 * (1.0 - 0.82 * vH / strand)) discard;
        diffuseColor.rgb *= mix(0.42, 1.16, vH) * (0.84 + 0.32 * r.y);
        float mud = smoothstep(1.0 - uMud * 1.5, 1.25 - uMud * 1.5, blotch(vP * 1.4) * 0.5 + 0.5 - vP.y * 0.25);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.13, 0.075, 0.035) * (0.6 + vH), mud * 0.85);
        float grey = dot(diffuseColor.rgb, vec3(0.3, 0.55, 0.15));
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(grey) * vec3(0.92, 1.0, 0.9), uPale * 0.7);`);
  };
  mat.customProgramCacheKey = () => 'fur';
  return mat;
}

/**
 * A furry body part. shape(v) moves the points of a unit sphere; color(v, unit) and
 * fluff(v, unit) paint it and set the fur's length, point by point.
 */
export function furPart(state, { shape, color, fluff = () => 1, length = 0.13, density = 66, detail = 56 }) {
  const geo = new THREE.SphereGeometry(1, detail, Math.round(detail * 0.75));
  const pos = geo.attributes.position;
  const colors = new Float32Array(pos.count * 3);
  const lens = new Float32Array(pos.count);
  const v = new THREE.Vector3();
  const unit = new THREE.Vector3();
  const c = new THREE.Color();
  for (let i = 0; i < pos.count; i++) {
    unit.fromBufferAttribute(pos, i);
    shape(v.copy(unit));
    pos.setXYZ(i, v.x, v.y, v.z);
    c.set(color(v, unit)).toArray(colors, i * 3);
    lens[i] = fluff(v, unit);
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.setAttribute('furLen', new THREE.BufferAttribute(lens, 1));
  geo.computeVertexNormals();

  const part = new THREE.Group();
  const skin = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, color: 0x9c8c7e }));
  skin.castShadow = true;
  const fur = new THREE.InstancedMesh(geo, furMaterial(state, { length, density }), SHELLS);
  for (let i = 0; i < SHELLS; i++) fur.setMatrixAt(i, new THREE.Matrix4());
  fur.receiveShadow = true;
  fur.frustumCulled = false;
  part.add(skin, fur);
  part.skin = skin;
  return part;
}

export const newFurState = () => ({ uMud: { value: 0 }, uPale: { value: 0 } });
