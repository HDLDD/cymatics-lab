import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

registerHooks({ resolve(specifier, context, nextResolve) {
  if (context.parentURL?.includes('/src/lab/') && /^\.\.?\//.test(specifier) && !/\.[a-z]+$/i.test(specifier)) {
    return nextResolve(`${specifier}.ts`, context);
  }
  return nextResolve(specifier, context);
} });

const hud = await import('../src/lab/hud.ts');
import { MODES, createRadialTable } from '../src/lab/modes.ts';
const { logarithmicBuckets, formatTime, HudPainter, drawMode } = hud;
const MODE_COUNT = MODES.length;

const table = createRadialTable(512);

function canvasStub(size = 72) {
  const canvas = { width: size, height: size, allocations: 0, puts: 0, clears: 0, strokes: 0 };
  const ctx = {
    createImageData(width, height) {
      canvas.allocations++;
      return { width, height, data: new Uint8ClampedArray(width * height * 4) };
    },
    putImageData(image) {
      canvas.puts++;
      canvas.image = image;
      canvas.pixels = new Uint8ClampedArray(image.data);
    },
    clearRect() { canvas.clears++; },
    stroke() { canvas.strokes++; },
    setTransform() {}, beginPath() {}, moveTo() {}, lineTo() {},
    fillText() {}, fillRect() {}, arc() {}, fill() {},
    save() {}, restore() {}, clip() {}, closePath() {},
    createLinearGradient() { return { addColorStop() {} }; },
  };
  canvas.getContext = () => ctx;
  canvas.getBoundingClientRect = () => ({ width: size, height: size });
  return canvas;
}

function referencePixel(size, x, y, weights, radialTable = table, scale = 0.46) {
  const u = (x + 0.5 - size / 2) / (size * scale);
  const v = (y + 0.5 - size / 2) / (size * scale);
  const r = Math.hypot(u, v);
  if (r > 1) return new Uint8ClampedArray(4);
  const theta = Math.atan2(v, u);
  const pos = r * (radialTable.width - 1);
  const lo = Math.floor(pos), hi = Math.min(radialTable.width - 1, lo + 1);
  let field = 0;
  for (const mode of MODES) {
    if (!weights[mode.index]) continue;
    const start = mode.index * radialTable.width;
    const radial = radialTable.data[(start + lo) * 4] * (1 - pos + lo)
      + radialTable.data[(start + hi) * 4] * (pos - lo);
    field += weights[mode.index] * radial * Math.cos(mode.n * theta);
  }
  const line = Math.exp(-Math.abs(field) * 48);
  const edge = Math.min(1, (1 - r) * 100);
  return new Uint8ClampedArray([(22 + line * 216) * edge,
    (28 + line * 164) * edge, (28 + line * 112) * edge, 255]);
}

function assertPixels(canvas, weights, radialTable = table, scale = 0.46) {
  for (let y = 0; y < canvas.width; y++) {
    for (let x = 0; x < canvas.width; x++) {
      const k = (y * canvas.width + x) * 4;
      assert.deepEqual(canvas.pixels.slice(k, k + 4),
        referencePixel(canvas.width, x, y, weights, radialTable, scale), `pixel ${x},${y}`);
    }
  }
}

function frameFor(weights) {
  return { weights, mode: MODES[0], previousMode: MODES[0], mix: 1,
    audio: { bins: new Float32Array(4096).fill(-120), sampleRate: 48000,
      fftSize: 8192, peaks: [], active: false, waveform: new Float32Array(64) } };
}

test('HUD renders the authoritative mixed scalar field, not legacy modes', () => {
  const node = canvasStub();
  const noContext = { getContext: () => null };
  const painter = new HudPainter(noContext, node, noContext, table);
  const weights = new Float32Array(MODE_COUNT);
  weights[1] = 0.4; weights[8] = 0.35; weights[23] = 0.25;
  painter.paint(frameFor(weights));
  assertPixels(node, weights, table, 0.30);
});

test('weighted pixels match the direct formula for all catalog modes and zero field', () => {
  assert.equal(typeof hud.drawWeightedMode, 'function');
  const canvas = canvasStub();
  const weights = Float32Array.from({ length: MODE_COUNT }, (_, i) => (i % 2 ? -1 : 1) * (i + 1) / 600);
  hud.drawWeightedMode(canvas, table, weights);
  assertPixels(canvas, weights);
  weights.fill(0);
  hud.drawWeightedMode(canvas, table, weights);
  assertPixels(canvas, weights);
});

test('opposite modal contributions cancel before nodal coloring', () => {
  assert.equal(typeof hud.drawWeightedMode, 'function');
  const canvas = canvasStub();
  const duplicate = { ...table, data: table.data.slice() };
  duplicate.data.copyWithin(512 * 4, 0, 512 * 4);
  const weights = new Float32Array(MODE_COUNT);
  weights[0] = 0.5; weights[1] = -0.5;
  hud.drawWeightedMode(canvas, duplicate, weights);
  const k = (36 * 72 + 36) * 4;
  assert.deepEqual(canvas.pixels.slice(k, k + 4), new Uint8ClampedArray([238, 192, 140, 255]));
  assertPixels(canvas, weights, duplicate);
});

test('static thumbnails match single-mode reference pixels', () => {
  const canvas = canvasStub();
  for (const mode of MODES) {
    const weights = new Float32Array(MODE_COUNT);
    weights[mode.index] = 1;
    drawMode(canvas, table, mode);
    assertPixels(canvas, weights);
  }
});

test('warm weighted paints reuse ImageData and geometry without trig', t => {
  assert.equal(typeof hud.drawWeightedMode, 'function');
  const canvas = canvasStub(360);
  const weights = new Float32Array(MODE_COUNT);
  weights[4] = 0.4; weights[17] = 0.6;
  hud.drawWeightedMode(canvas, table, weights);
  const image = canvas.image;
  const spies = ['hypot', 'atan2', 'cos'].map(name => t.mock.method(Math, name));
  weights[4] = 0.401; weights[17] = 0.599;
  hud.drawWeightedMode(canvas, table, weights);
  for (const spy of spies) assert.equal(spy.mock.callCount(), 0);
  t.mock.restoreAll();
  assert.equal(canvas.allocations, 1);
  assert.equal(canvas.image, image);
  assertPixels(canvas, weights);
});

test('per-canvas caches refresh on resize and table replacement', () => {
  assert.equal(typeof hud.drawWeightedMode, 'function');
  const canvas = canvasStub();
  const other = canvasStub();
  const weights = new Float32Array(MODE_COUNT); weights[17] = 1;
  hud.drawWeightedMode(canvas, table, weights);
  hud.drawWeightedMode(other, table, weights);
  assert.notEqual(canvas.image, other.image);
  canvas.width = canvas.height = 49;
  hud.drawWeightedMode(canvas, table, weights);
  assert.equal(canvas.image.width, 49);
  assertPixels(canvas, weights);
  const replacement = { ...table, data: table.data.map(value => value * 0.5) };
  hud.drawWeightedMode(canvas, replacement, weights);
  assertPixels(canvas, weights, replacement);
});

test('HUD compares weight values without quantization and keeps spectrum/ring painting', t => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'devicePixelRatio');
  Object.defineProperty(globalThis, 'devicePixelRatio', { value: 1, configurable: true });
  t.after(() => {
    if (descriptor) Object.defineProperty(globalThis, 'devicePixelRatio', descriptor);
    else delete globalThis.devicePixelRatio;
  });
  const node = canvasStub(), spectrum = canvasStub();
  const painter = new HudPainter(spectrum, node, canvasStub(), table);
  const weights = new Float32Array(MODE_COUNT); weights[1] = 0.5; weights[8] = 0.5;
  const frame = frameFor(weights);
  painter.paint(frame);
  painter.paint({ ...frame, weights: weights.slice() });
  assert.equal(node.puts, 1);
  weights[1] = 0.501; weights[8] = 0.499;
  painter.paint(frame);
  assert.equal(node.puts, 2);
  assertPixels(node, weights, table, 0.30);
  node.width = node.height = 49;
  painter.paint(frame);
  assert.equal(node.puts, 3);
  assertPixels(node, weights, table, 0.30);
  assert.equal(spectrum.clears, 4);
  assert.equal(spectrum.strokes, 12);
  assert.ok(node.strokes > 400, `compass ring strokes ${node.strokes}`);
});

test('frequency buckets preserve a narrow 440 Hz peak in logarithmic space', () => {
  const bins = new Float32Array(4096).fill(-120);
  bins[Math.round(440 * 8192 / 48000)] = -12;
  const bars = logarithmicBuckets(bins, 48000, 8192, 96);
  const index = bars.findIndex(value => value === Math.max(...bars));
  assert.ok(index >= 41 && index <= 45);
  assert.ok(Math.abs(bars[index] - 0.875) < 0.001);
});
test('silent and nonfinite FFT values never produce phantom energy', () => {
  const bins = new Float32Array(4096).fill(-Infinity);
  assert.ok(logarithmicBuckets(bins, 48000, 8192, 96).every(x => x === 0));
});
test('duration labels use elapsed minutes rather than clock wraparound', () => {
  assert.equal(formatTime(65.9), '1:05');
  assert.equal(formatTime(3600), '60:00');
  assert.equal(formatTime(NaN), '0:00');
});

test('compass angles and bucketed spectra share one 20 Hz..2 kHz log axis', () => {
  const { polarAngle, logarithmicBuckets } = hud;
  const tau = Math.PI * 2;
  assert.ok(Math.abs(polarAngle(20) - (-Math.PI / 2)) < 1e-12);
  assert.ok(Math.abs(polarAngle(2000) - (tau - Math.PI / 2)) < 1e-9);
  const middle = Math.sqrt(20 * 2000);
  assert.ok(Math.abs(polarAngle(middle) - (Math.PI - Math.PI / 2)) < 1e-9);
  assert.equal(polarAngle(5), -Math.PI / 2);
  assert.ok(Math.abs(polarAngle(9000) - (tau - Math.PI / 2)) < 1e-12);
  const bins = new Float32Array(4096).fill(-120);
  const binHz = 48000 / 8192;
  bins[Math.round(1000 / binHz)] = -20;
  bins[Math.round(3000 / binHz)] = -10;
  const narrow = logarithmicBuckets(bins, 48000, 8192, 16, 2000);
  const wide = logarithmicBuckets(bins, 48000, 8192, 16);
  assert.ok(Math.max(...narrow) > 0.5, [...narrow].join(','));
  assert.ok(narrow[14] <= 0.01 && narrow[15] <= 0.01, '3 kHz must fall outside the 2 kHz compass axis');
  assert.ok(Math.max(...wide.slice(10)) > 0.5);
});
