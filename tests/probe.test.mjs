import test from 'node:test';
import assert from 'node:assert/strict';
import { fieldAt, getMode, MEMBRANE_RADIUS, MODES, radialProfile } from '../src/lab/modes.ts';

test('fieldAt reproduces the analytic one-hot mode field', () => {
  const mode = getMode(3, 2);
  const weights = new Float32Array(MODES.length);
  weights[mode.index] = 1;
  const x = 1.0, z = 0.4;
  const r = Math.hypot(x, z) / MEMBRANE_RADIUS;
  const expected = radialProfile(mode, r) * Math.cos(3 * Math.atan2(z, x));
  const sample = fieldAt(weights, x, z);
  assert.ok(sample);
  assert.ok(Math.abs(sample.value - expected) < 1e-6, `${sample.value} vs ${expected}`);
});

test('fieldAt vanishes on nodal rays, follows blended weights and rejects the rim', () => {
  const mode = getMode(3, 2);
  const weights = new Float32Array(MODES.length);
  weights[mode.index] = 1;
  const radius = MEMBRANE_RADIUS * 0.5;
  const angle = Math.PI / 6;
  const node = fieldAt(weights, radius * Math.cos(angle), radius * Math.sin(angle));
  assert.ok(Math.abs(node.value) < 0.02, String(node.value));
  assert.ok(Math.hypot(node.dx, node.dz) > 0.1);

  const blended = new Float32Array(MODES.length);
  blended[getMode(3, 2).index] = 0.5;
  blended[getMode(0, 1).index] = 0.5;
  const mixed = fieldAt(blended, 0.8, 0.1);
  const sum = fieldAt(weights, 0.8, 0.1).value * 0.5
    + Math.cos(0) * radialProfile(getMode(0, 1), Math.hypot(0.8, 0.1) / MEMBRANE_RADIUS) * 0.5;
  assert.ok(Math.abs(mixed.value - sum) < 1e-6);

  assert.equal(fieldAt(weights, MEMBRANE_RADIUS * 1.05, 0), null);
  assert.equal(fieldAt(weights, NaN, 0), null);
});
