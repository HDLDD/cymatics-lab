import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

// Node strips TypeScript but needs a file extension; the app keeps bundler-style
// extensionless imports inside src/lab.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.includes('/src/lab/') && /^\.\.?\//.test(specifier) && !/\.[a-z]+$/i.test(specifier)) {
      return nextResolve(`${specifier}.ts`, context);
    }
    return nextResolve(specifier, context);
  },
});

const J01 = 2.4048255577;

// Tabulated positive zeros of J_n (DLMF 10.21), not produced by the app. The
// first ten roots in ascending order are the ten lowest modes of the catalog.
const TEN_LOWEST_ROOTS = [
  2.404825557695773, 3.831705970207512, 5.135622301840683, 5.520078110286311,
  6.380161895923984, 7.015586669815619, 7.588342434503804, 8.417244140399864,
  8.653727912911013, 8.771483815959954,
];
const TEN_LOWEST = TEN_LOWEST_ROOTS.map(root => 110 * root / J01);
const TEN_LOWEST_KEYS = [
  [0, 1], [1, 1], [2, 1], [0, 2], [3, 1], [1, 2], [4, 1], [2, 2], [0, 3], [5, 1],
];

async function lab() {
  const detune = await import('../src/lab/detune.ts');
  const modes = await import('../src/lab/modes.ts');
  assert.ok(typeof detune.neighborBlend === 'function', 'detune.ts must export neighborBlend');
  assert.ok(typeof detune.detuneInto === 'function', 'detune.ts must export detuneInto');
  assert.ok(typeof detune.detuneMixAmount === 'function', 'detune.ts must export detuneMixAmount');
  assert.ok(typeof detune.detunedMode === 'function', 'detune.ts must export detunedMode');
  return { detune, modes };
}

function key(mode) {
  return [mode.n, mode.m];
}

function assertOneHot(out, index, label) {
  for (let i = 0; i < out.length; i++) {
    if (i === index) assert.equal(out[i], 1, `${label}: weight[${index}] must be exactly 1`);
    else assert.equal(out[i], 0, `${label}: weight[${i}] must be exactly 0`);
  }
}

test('adjacent modes follow frequency order, not catalog index order', async () => {
  const { detune, modes } = await lab();
  const { MODES } = modes;

  // Guard the claim that the ten tabulated roots are the ten lowest modes.
  assert.equal(MODES.filter(mode => mode.frequency < TEN_LOWEST[9]).length, 9);
  TEN_LOWEST.forEach((frequency, position) => {
    const matches = MODES.filter(mode => Math.abs(mode.frequency - frequency) <= 1e-9);
    assert.equal(matches.length, 1, `one mode must sit at ${frequency} Hz`);
    assert.deepEqual(key(matches[0]), TEN_LOWEST_KEYS[position]);
  });

  for (let i = 0; i < TEN_LOWEST.length - 1; i++) {
    const lower = TEN_LOWEST[i];
    const upper = TEN_LOWEST[i + 1];
    for (const fraction of [0.25, 0.5, 0.75]) {
      const frequency = lower + (upper - lower) * fraction;
      const blend = detune.neighborBlend(frequency);
      assert.deepEqual(key(blend.lower), TEN_LOWEST_KEYS[i], `lower neighbour at ${frequency} Hz`);
      assert.deepEqual(key(blend.upper), TEN_LOWEST_KEYS[i + 1], `upper neighbour at ${frequency} Hz`);
      assert.ok(Math.abs(blend.lower.frequency - lower) <= 1e-9);
      assert.ok(Math.abs(blend.upper.frequency - upper) <= 1e-9);
      assert.ok(blend.lower.frequency <= blend.upper.frequency, 'lower must not be above upper');
      assert.ok(blend.t > 0 && blend.t < 1, `t must be strictly interior, got ${blend.t}`);
      assert.ok(Math.abs(blend.t - fraction) <= 1e-9, `t=${blend.t} at ${fraction} of the interval`);
    }
  }

  // 243 Hz sits between j(2,1)=234.91 and j(0,2)=252.50; catalog indexes run the
  // other way (n=0,m=2 is index 1, n=2,m=1 is index 8).
  const between = detune.neighborBlend(243);
  assert.deepEqual(key(between.lower), [2, 1]);
  assert.deepEqual(key(between.upper), [0, 2]);
  assert.ok(between.t > 0.4 && between.t < 0.6);
});

test('detuneInto writes a nonnegative two-mode distribution summing to 1', async () => {
  const { detune, modes } = await lab();
  const { MODES } = modes;
  const out = new Float32Array(MODES.length);

  const check = (frequency) => {
    detune.detuneInto(out, frequency);
    const blend = detune.neighborBlend(frequency);
    let sum = 0;
    let nonzero = 0;
    for (let i = 0; i < MODES.length; i++) {
      assert.ok(out[i] >= 0, `weight[${i}]=${out[i]} must be nonnegative at ${frequency} Hz`);
      sum += out[i];
      if (out[i] !== 0) nonzero++;
    }
    assert.ok(Math.abs(sum - 1) <= 1e-6, `weights sum to ${sum} at ${frequency} Hz`);
    assert.equal(nonzero, 2, `exactly two modes must be active at ${frequency} Hz`);
    assert.ok(Math.abs(out[blend.lower.index] - (1 - blend.t)) <= 1e-6);
    assert.ok(Math.abs(out[blend.upper.index] - blend.t) <= 1e-6);
  };

  for (let i = 0; i < TEN_LOWEST.length - 1; i++) {
    for (const fraction of [0.1, 0.25, 0.4, 0.5, 0.6, 0.75, 0.9]) {
      check(TEN_LOWEST[i] + (TEN_LOWEST[i + 1] - TEN_LOWEST[i]) * fraction);
    }
  }

  // Everywhere in and around the catalog, not just between tabulated pairs.
  const highest = Math.max(...MODES.map(mode => mode.frequency));
  for (let frequency = 60; frequency <= highest + 60; frequency += 0.37) {
    detune.detuneInto(out, frequency);
    let sum = 0;
    for (let i = 0; i < MODES.length; i++) {
      assert.ok(out[i] >= 0, `negative weight at ${frequency} Hz`);
      sum += out[i];
    }
    assert.ok(Math.abs(sum - 1) <= 1e-6, `weights sum to ${sum} at ${frequency} Hz`);
  }
});

test('exact modal frequencies are exactly one-hot', async () => {
  const { detune, modes } = await lab();
  const { MODES } = modes;
  const out = new Float32Array(MODES.length);

  for (const mode of MODES) {
    const label = `mode n=${mode.n} m=${mode.m} (${mode.frequency} Hz)`;
    detune.detuneInto(out, mode.frequency);
    assertOneHot(out, mode.index, label);
    const blend = detune.neighborBlend(mode.frequency);
    const degenerate = blend.lower.index === mode.index && blend.upper.index === mode.index && blend.t === 0;
    const lowerLimit = blend.t === 0 && blend.lower.index === mode.index;
    const upperLimit = blend.t === 1 && blend.upper.index === mode.index;
    assert.ok(degenerate || lowerLimit || upperLimit,
      `${label}: blend must reduce to the mode, got lower=${blend.lower.index} upper=${blend.upper.index} t=${blend.t}`);
    assert.equal(detune.detuneMixAmount(mode.frequency), 0, `${label}: mix amount must be 0`);
    assert.equal(detune.detunedMode(mode.frequency).index, mode.index, `${label}: label mode`);
  }
});

test('the midpoint between adjacent modes is 0.5/0.5', async () => {
  const { detune, modes } = await lab();
  const { MODES } = modes;
  const out = new Float32Array(MODES.length);

  for (let i = 0; i < TEN_LOWEST.length - 1; i++) {
    const middle = (TEN_LOWEST[i] + TEN_LOWEST[i + 1]) / 2;
    const blend = detune.neighborBlend(middle);
    assert.ok(Math.abs(blend.t - 0.5) <= 1e-9, `t=${blend.t} at the midpoint ${middle} Hz`);
    detune.detuneInto(out, middle);
    assert.ok(Math.abs(out[blend.lower.index] - 0.5) <= 1e-7);
    assert.ok(Math.abs(out[blend.upper.index] - 0.5) <= 1e-7);
    assert.ok(Math.abs(detune.detuneMixAmount(middle) - 1) <= 1e-12, 'mix amount is maximal midway');
  }
});

test('invalid frequencies fall back to the lowest mode', async () => {
  const { detune, modes } = await lab();
  const { MODES } = modes;
  const out = new Float32Array(MODES.length);
  const lowest = MODES[0];

  for (const frequency of [NaN, Infinity, -Infinity, 0, -0, -1, -1e6, undefined, null, '110', {}, []]) {
    const label = `invalid ${String(frequency)}`;
    const blend = detune.neighborBlend(frequency);
    assert.equal(blend.lower.index, lowest.index, `${label}: lower`);
    assert.equal(blend.upper.index, lowest.index, `${label}: upper`);
    assert.equal(blend.t, 0, `${label}: t`);
    detune.detuneInto(out, frequency);
    assertOneHot(out, lowest.index, label);
    assert.equal(detune.detuneMixAmount(frequency), 0, `${label}: mix amount`);
    assert.equal(detune.detunedMode(frequency).index, lowest.index, `${label}: label mode`);
  }
});

test('out-of-range frequencies clamp to the extreme modes', async () => {
  const { detune, modes } = await lab();
  const { MODES } = modes;
  const out = new Float32Array(MODES.length);
  const lowest = MODES.reduce((a, b) => (b.frequency < a.frequency ? b : a));
  const highest = MODES.reduce((a, b) => (b.frequency > a.frequency ? b : a));
  assert.equal(lowest.index, MODES[0].index);

  for (const frequency of [1e-9, 1, 55, 100, lowest.frequency - 1e-6, lowest.frequency - 1e-12]) {
    const blend = detune.neighborBlend(frequency);
    assert.equal(blend.lower.index, lowest.index, `${frequency} Hz: pure lowest`);
    assert.equal(blend.upper.index, lowest.index, `${frequency} Hz: pure lowest`);
    assert.equal(blend.t, 0, `${frequency} Hz: t`);
    detune.detuneInto(out, frequency);
    assertOneHot(out, lowest.index, `${frequency} Hz`);
    assert.equal(detune.detuneMixAmount(frequency), 0, `${frequency} Hz: mix amount`);
  }

  for (const frequency of [highest.frequency + 1e-12, highest.frequency + 1, highest.frequency * 2, 1e9, Number.MAX_VALUE]) {
    detune.detuneInto(out, frequency);
    assertOneHot(out, highest.index, `${frequency} Hz`);
    assert.equal(detune.detuneMixAmount(frequency), 0, `${frequency} Hz: mix amount`);
    assert.equal(detune.detunedMode(frequency).index, highest.index, `${frequency} Hz: label mode`);
    const blend = detune.neighborBlend(frequency);
    assert.ok(blend.lower.index === highest.index || blend.upper.index === highest.index,
      `${frequency} Hz: blend must reach the highest mode`);
  }
});

test('detuneMixAmount rises from 0 at resonance to 1 midway', async () => {
  const { detune, modes } = await lab();
  const { MODES } = modes;
  const lowest = MODES[0];

  assert.equal(detune.detuneMixAmount(lowest.frequency), 0);
  const next = detune.neighborBlend(TEN_LOWEST[0] + 1).upper;
  const lower = detune.neighborBlend(TEN_LOWEST[0] + 1).lower;
  const span = next.frequency - lower.frequency;

  let previous = -1;
  for (let step = 0; step <= 400; step++) {
    const frequency = lower.frequency + span * (step / 800);
    const amount = detune.detuneMixAmount(frequency);
    assert.ok(amount >= 0 && amount <= 1, `mix amount ${amount} outside [0,1] at ${frequency} Hz`);
    if (step > 0) assert.ok(amount > previous, `mix amount must grow towards the midpoint at ${frequency} Hz`);
    previous = amount;
  }
  assert.ok(Math.abs(detune.detuneMixAmount(lower.frequency + span / 2) - 1) <= 1e-9);
  assert.ok(Math.abs(detune.detuneMixAmount(lower.frequency + span * 0.75) - 0.5) <= 1e-9);
});

test('detunedMode labels the closer side, ties to the lower', async () => {
  const { detune, modes } = await lab();
  const { MODES } = modes;
  const out = new Float32Array(MODES.length);
  const lower = detune.neighborBlend(TEN_LOWEST[0] + 1).lower;
  const upper = detune.neighborBlend(TEN_LOWEST[0] + 1).upper;
  const span = upper.frequency - lower.frequency;

  assert.equal(detune.detunedMode(lower.frequency + span * 0.2).index, lower.index);
  assert.equal(detune.detunedMode(lower.frequency + span * 0.8).index, upper.index);
  detune.detuneInto(out, lower.frequency + span * 0.8);
  assert.ok(out[upper.index] > out[lower.index]);

  for (let i = 0; i < TEN_LOWEST.length - 1; i++) {
    for (const fraction of [0.2, 0.5, 0.8]) {
      const frequency = TEN_LOWEST[i] + (TEN_LOWEST[i + 1] - TEN_LOWEST[i]) * fraction;
      const blend = detune.neighborBlend(frequency);
      const expected = blend.t <= 0.5 ? blend.lower : blend.upper;
      assert.equal(detune.detunedMode(frequency).index, expected.index, `${frequency} Hz label`);
    }
  }

  // Arithmetic midpoints that land on t===0.5 exactly exercise the tie rule.
  let ties = 0;
  for (let i = 0; i < TEN_LOWEST.length - 1; i++) {
    const frequency = (TEN_LOWEST[i] + TEN_LOWEST[i + 1]) / 2;
    const blend = detune.neighborBlend(frequency);
    if (blend.t !== 0.5) continue;
    ties++;
    assert.equal(detune.detunedMode(frequency).index, blend.lower.index, `${frequency} Hz tie leans lower`);
  }
  assert.ok(ties >= 2, `expected exact 0.5 midpoints to exist, found ${ties}`);
});

test('detuneInto reuses the caller buffer and allocates nothing per call', async () => {
  const { detune, modes } = await lab();
  const { MODES } = modes;
  const out = new Float32Array(MODES.length);
  const buffer = out.buffer;

  detune.detuneInto(out, 243);
  const first = Array.from(out);
  detune.detuneInto(out, 480.5);
  const second = Array.from(out);
  assert.equal(out.buffer, buffer, 'detuneInto must write into the caller buffer');

  const blend = detune.neighborBlend(480.5);
  assert.ok(Math.abs(second[blend.lower.index] - (1 - blend.t)) <= 1e-6);
  assert.ok(Math.abs(second[blend.upper.index] - blend.t) <= 1e-6);
  assert.notDeepEqual(first, second, 'the second call must overwrite the first result');

  // Allocation is observed through scavenges: a per-call result object or scratch
  // buffer churns the young generation, while arithmetic on a caller-owned array
  // does not. Both windows are compared against an identical plain loop so
  // runtime noise cancels, and a deliberately allocating loop calibrates the probe.
  const { PerformanceObserver } = await import('node:perf_hooks');
  const target = new Float32Array(MODES.length);
  const inputs = new Float64Array(200000);
  for (let i = 0; i < inputs.length; i++) inputs[i] = 110 + (i % 5000) * 0.01;

  const collections = async (body) => {
    let count = 0;
    const observer = new PerformanceObserver(list => { count += list.getEntries().length; });
    observer.observe({ entryTypes: ['gc'] });
    try {
      globalThis.gc?.();
      body();
      await new Promise(resolve => setTimeout(resolve, 25));
      count += observer.takeRecords().length;
    } finally {
      observer.disconnect();
    }
    return count;
  };

  // Warm-up keeps JIT tiering out of the measured windows.
  for (let i = 0; i < inputs.length; i++) detune.detuneInto(target, inputs[i]);
  const plain = await collections(() => {
    for (let i = 0; i < inputs.length; i++) target[0] = inputs[i];
  });
  const blended = await collections(() => {
    for (let i = 0; i < inputs.length; i++) detune.detuneInto(target, inputs[i]);
  });
  const allocating = await collections(() => {
    for (let i = 0; i < inputs.length; i++) {
      const scratch = new Float32Array(MODES.length);
      target[0] = scratch[0];
    }
  });

  assert.ok(allocating > plain,
    `probe is blind: ${allocating} collections for an allocating loop vs ${plain} for a plain loop`);
  assert.ok(blended <= plain + 2,
    `detuneInto triggered ${blended} collections vs ${plain} for a plain loop of the same length`);
});

test('detuneInto rejects buffers shorter than the catalog', async () => {
  const { detune, modes } = await lab();
  const { MODES } = modes;

  assert.throws(() => detune.detuneInto(new Float32Array(MODES.length - 1), 243), RangeError);
  assert.throws(() => detune.detuneInto(new Float32Array(0), 243), RangeError);
  assert.throws(() => detune.detuneInto(new Float32Array(1), 110), RangeError);
  assert.doesNotThrow(() => detune.detuneInto(new Float32Array(MODES.length), 243));

  const wide = new Float32Array(MODES.length + 5).fill(0.5);
  detune.detuneInto(wide, 243);
  for (let i = MODES.length; i < wide.length; i++) {
    assert.equal(wide[i], 0, `weight[${i}] beyond the catalog must be zeroed`);
  }
});

test('0.01 Hz steps through 110..115 Hz stay distinct', async () => {
  const { detune } = await lab();
  const seen = new Set();
  for (let step = 0; step <= 500; step++) {
    seen.add(detune.neighborBlend(110 + step / 100).t);
  }
  assert.equal(seen.size, 501);
  assert.ok(seen.size >= 400, `only ${seen.size} distinct blends across 110..115 Hz`);
});
