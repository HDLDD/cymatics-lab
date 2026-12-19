import test from 'node:test';
import assert from 'node:assert/strict';
import { SWEEP_HIGH_HZ, SWEEP_LOW_HZ, sweepFrequency } from '../src/lab/sweep.ts';

test('sweep visits 40 Hz and the 1282 Hz catalog ceiling and is logarithmic halfway', () => {
  assert.equal(sweepFrequency(0), SWEEP_LOW_HZ);
  assert.equal(sweepFrequency(1), SWEEP_HIGH_HZ);
  assert.ok(Math.abs(sweepFrequency(0.5) - Math.sqrt(SWEEP_LOW_HZ * SWEEP_HIGH_HZ)) < 1e-9);
});

test('sweep clamps invalid or out-of-range progress and stays monotonic', () => {
  assert.equal(sweepFrequency(-1), SWEEP_LOW_HZ);
  assert.equal(sweepFrequency(2), SWEEP_HIGH_HZ);
  assert.equal(sweepFrequency(NaN), SWEEP_LOW_HZ);
  let previous = 0;
  for (let i = 0; i <= 200; i++) {
    const hz = sweepFrequency(i / 200);
    assert.ok(hz >= previous);
    previous = hz;
  }
});
