import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

// Let Node's native TypeScript stripping resolve the app's bundler-style imports.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.includes('/src/lab/') && /^\.\.?\//.test(specifier) && !/\.[a-z]+$/i.test(specifier)) {
      return nextResolve(`${specifier}.ts`, context);
    }
    return nextResolve(specifier, context);
  },
});

const scene = () => import('../src/lab/scene.ts');

async function updateHarness() {
  const { AcousticScene } = await scene();
  const THREE = await import('three');
  const { getMode, createRadialTable, mixRadialProfiles, MODES, ORDER_COUNT } = await import('../src/lab/modes.ts');
  const { DEFAULT_SETTINGS } = await import('../src/lab/types.ts');
  // GPU/DOM boundaries are unavailable in Node; exercise the real orchestration
  // against small spies, while geometry/state tests below use real Three objects.
  const instance = Object.create(AcousticScene.prototype);
  const calls = { compute: 0, render: 0, controls: 0 };
  const old = getMode(1, 2), next = getMode(3, 2);
  const modalTable = createRadialTable(32);
  const modalWeights = new Float32Array(MODES.length);
  modalWeights[old.index] = 0.5;
  modalWeights[next.index] = 0.5;
  const angularWeights = new Float32Array(ORDER_COUNT);
  const profiles = new Float32Array(ORDER_COUNT * modalTable.width * 4);
  mixRadialProfiles(modalTable, modalWeights, profiles, angularWeights);
  Object.assign(instance, {
    modalTable, modalWeights, angularWeights,
    modalTexture: new THREE.DataTexture(profiles, modalTable.width, ORDER_COUNT, THREE.RGBAFormat, THREE.FloatType),
    quality: 'balanced', currentMode: old, energy: 0.7, liquidEnergy: 0.7,
    camera: new THREE.PerspectiveCamera(), world: new THREE.Scene(),
    lightDirection: new THREE.Vector3(0, 1, 0),
    controls: { update() { calls.controls++; } },
    renderer: { render() { calls.render++; } },
    fieldUniforms: { uAngularWeights: { value: angularWeights } },
    motionUniforms: { uTime: { value: 3 }, uEnergy: { value: 0.7 }, uSandDrive: { value: 0.6 }, uRekick: { value: 0 }, uDamping: { value: 0.65 }, uHigh: { value: 0.2 }, uCool: { value: 0.5 }, uCorePush: { value: 0 } },
    liquidUniforms: { uEnergy: { value: 0.7 }, uBass: { value: 0.2 } },
    water: { visible: false }, ferro: { visible: false }, plate: { visible: true },
    simulation: {
      size: 128, grainBase: 0.038, step: { value: 0 }, position: {},
      gpu: { compute() { calls.compute++; }, getCurrentRenderTarget() { return { texture: {} }; } },
      points: { visible: true, material: { uniforms: { uPositions: { value: null }, uGrainSize: { value: 0.038 }, uGrainLight: { value: new THREE.Vector3() } } } },
    },
  });
  const settings = { ...DEFAULT_SETTINGS };
  const weights = new Float32Array(MODES.length);
  weights[next.index] = 1;
  const frame = { mode: next, previousMode: old, mix: 1, weights, elapsed: 4, audio: { energy: 0, high: 0, bass: 0, brightness: 0.1 } };
  return { instance, settings, frame, calls, old, next };
}

test('dt zero freezes GPU state, modal crossfade and liquid time but still renders orbit controls', async () => {
  const { instance, settings, frame, calls, old } = await updateHarness();
  const frozenWeights = instance.modalWeights.slice();
  const frozenProfiles = instance.modalTexture.image.data.slice();
  instance.update(0, { ...settings, medium: 'water' }, { ...frame, mode: old, mix: 0.5, weights: frozenWeights });
  assert.equal(calls.compute, 0);
  assert.equal(calls.render, 1);
  assert.equal(calls.controls, 1);
  assert.equal(instance.motionUniforms.uTime.value, 3);
  assert.equal(instance.motionUniforms.uEnergy.value, 0.7);
  assert.equal(instance.liquidUniforms.uEnergy.value, 0.7);
  assert.deepEqual(instance.modalWeights, frozenWeights);
  assert.deepEqual(instance.modalTexture.image.data, frozenProfiles);
  assert.equal(instance.water.visible, true);
  assert.equal(instance.plate.visible, false);
  assert.equal(instance.simulation.points.visible, false);
});

test('paused parameter changes use the same authoritative modal frame without advancing particles', async () => {
  const { instance, settings, frame, calls, next } = await updateHarness();
  instance.update(0, settings, frame);
  assert.deepEqual(instance.modalWeights, frame.weights);
  assert.equal(instance.fieldUniforms.uAngularWeights.value[next.n], 1);
  assert.ok(instance.modalTexture.version > 0);
  assert.equal(instance.motionUniforms.uTime.value, 3);
  assert.equal(calls.compute, 0);
});

test('running silence removes drive while retaining bounded GPU settling steps', async () => {
  const { instance, settings, frame, calls, next } = await updateHarness();
  instance.update(0.5, settings, frame);
  assert.equal(calls.compute, 6);
  assert.ok(instance.simulation.step.value <= 1 / 120);
  assert.equal(instance.motionUniforms.uEnergy.value, 0);
  assert.equal(instance.motionUniforms.uTime.value, frame.elapsed);
  assert.deepEqual(instance.modalWeights, frame.weights);
  assert.equal(instance.angularWeights[next.n], 1);
  assert.equal(calls.render, 1);
});

test('view presets clear pending orbit damping before placing the camera', async () => {
  const { instance } = await updateHarness();
  const THREE = await import('three');
  instance.fitDistance = 12.8;
  instance.controls = {
    enableDamping: true, target: new THREE.Vector3(),
    reset() { assert.equal(this.enableDamping, false, 'disable damping so reset clears inertia'); },
    update() {},
  };
  instance.resetView();
  assert.equal(instance.controls.enableDamping, true);
  assert.ok(Math.abs(instance.camera.position.distanceTo(instance.controls.target) - 12.8) < 1e-6);
  instance.topView();
  assert.equal(instance.controls.enableDamping, true);
  assert.ok(instance.camera.position.y > 12);
  assert.ok(Math.abs(instance.camera.position.x) < 1e-6);
});

test('polar surface is a complete upward-facing disk without degenerate triangles', async () => {
  const { createPolarGeometry } = await scene();
  const geometry = createPolarGeometry(3, 128, 192);
  const p = geometry.getAttribute('position');
  const indices = geometry.getIndex();
  assert.equal(p.count, 1 + 128 * 192);
  assert.equal(indices.count, 192 * (2 * 128 - 1) * 3);
  let area = 0;
  for (let i = 0; i < indices.count; i += 3) {
    const a = indices.getX(i), b = indices.getX(i + 1), c = indices.getX(i + 2);
    assert.ok(Math.max(a, b, c) < p.count);
    const crossY = (p.getZ(b) - p.getZ(a)) * (p.getX(c) - p.getX(a))
      - (p.getX(b) - p.getX(a)) * (p.getZ(c) - p.getZ(a));
    assert.ok(crossY > 0, `triangle ${i / 3} must face up`);
    area += crossY * 0.5;
  }
  assert.ok(Math.abs(area - Math.PI * 9) < 0.01);
  assert.ok(geometry.boundingSphere.radius >= 3);
  geometry.dispose();
});

test('polar geometry rejects invalid dimensions', async () => {
  const { createPolarGeometry } = await scene();
  for (const args of [[0, 128, 192], [3, 0, 192], [3, 128, 2], [3, 1.5, 192], [NaN, 128, 192]]) {
    assert.throws(() => createPolarGeometry(...args), RangeError);
  }
});

test('sand initialization is deterministic, bounded, stationary and nodally concentrated', async () => {
  const { createSandState, SAND_RADIUS, GRAIN_FLOOR } = await scene();
  const { getMode, modeValue } = await import('../src/lab/modes.ts');
  for (const size of [128, 192]) {
    const mode = getMode(3, 2);
    const state = createSandState(size, mode);
    assert.equal(state.positions.length, size * size * 4);
    assert.equal(state.velocities.length, size * size * 4);
    assert.deepEqual(state, createSandState(size, mode));
    let nearNodes = 0;
    for (let i = 0; i < state.positions.length; i += 4) {
      const [x, y, z, seed] = state.positions.subarray(i, i + 4);
      assert.ok(Math.hypot(x, z) <= SAND_RADIUS + 1e-6);
      assert.ok(y >= GRAIN_FLOOR - 1e-6 && y < GRAIN_FLOOR + 0.025);
      assert.ok(seed >= 0 && seed < 1);
      assert.ok(state.velocities.subarray(i, i + 4).every(v => v === 0));
      if (Math.abs(modeValue(mode, x / 3, z / 3)) < 0.075) nearNodes++;
    }
    assert.ok(nearNodes / (size * size) > 0.66, 'initial preview must predominantly show nodal lines');
  }
});
