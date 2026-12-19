import assert from 'node:assert/strict';
import test from 'node:test';

// Native Node 24 TypeScript stripping; no bundler or test dependency needed.
const signalUrl = new URL('../src/lab/signal.ts', import.meta.url);
const sampleRate = 48000;
const fftSize = 8192;
const binHz = sampleRate / fftSize;
const spectrum = () => new Float32Array(fftSize / 2).fill(-120);

function addPeak(bins, frequency, db = -18, width = 1) {
  const center = frequency / binHz;
  for (let i = 0; i < bins.length; i++) {
    bins[i] = Math.max(bins[i], db - 12 * ((i - center) / width) ** 2);
  }
}

async function api() {
  const module = await import(signalUrl.href).catch(() => null);
  assert.ok(module, 'signal.ts must implement the pure signal API');
  return module;
}

test('440 Hz uses log-parabolic sub-bin interpolation and linear peak strength', async () => {
  const { analyseSpectrum } = await api();
  const bins = spectrum();
  addPeak(bins, 440);
  const before = bins.slice();
  const result = analyseSpectrum(bins, sampleRate, fftSize);
  assert.equal(result.peaks.length, 1);
  assert.ok(Math.abs(result.peaks[0].frequency - 440) < 0.01);
  assert.ok(Math.abs(result.peaks[0].strength - 10 ** (-18 / 20)) < 0.00001);
  assert.deepEqual(bins, before, 'analysis must not mutate the input');
});

test('dominant spectral peaks are ranked, separated, limited to three and 40–1282 Hz', async () => {
  const { analyseSpectrum } = await api();
  const bins = spectrum();
  for (const [hz, db] of [[25, -2], [82, -12], [440, -16], [880, -20], [1100, -24], [3000, -4]]) {
    addPeak(bins, hz, db);
  }
  const peaks = analyseSpectrum(bins, sampleRate, fftSize).peaks;
  assert.equal(peaks.length, 3);
  for (let i = 0; i < 3; i++) assert.ok(Math.abs(peaks[i].frequency - [82, 440, 880][i]) < 0.1);
  const close = spectrum();
  close[74] = -12;
  close[76] = -16;
  assert.equal(analyseSpectrum(close, sampleRate, fftSize).peaks.length, 1);
  // The catalog now reaches 1282 Hz, so a 1250 Hz tone must still qualify.
  const high = spectrum();
  addPeak(high, 1250, -10);
  const highPeaks = analyseSpectrum(high, sampleRate, fftSize).peaks;
  assert.equal(highPeaks.length, 1);
  assert.ok(Math.abs(highPeaks[0].frequency - 1250) < 0.2);
});

test('weak FFT sidelobes are not promoted to extra dominant peaks', async () => {
  const { analyseSpectrum } = await api();
  const bins = spectrum();
  addPeak(bins, 440, -12);
  addPeak(bins, 415, -70);
  addPeak(bins, 465, -68);
  const peaks = analyseSpectrum(bins, sampleRate, fftSize).peaks;
  assert.equal(peaks.length, 1);
  assert.ok(Math.abs(peaks[0].frequency - 440) < 0.01);
});

test('band amplitudes are RMS of linear power, not averages of dB', async () => {
  const { analyseSpectrum } = await api();
  for (const [band, frequency, low, high] of [['bass', 60, 20, 100], ['mid', 440, 100, 2000], ['high', 6000, 2000, 16000]]) {
    const bins = spectrum();
    bins[Math.round(frequency / binHz)] = -20;
    const result = analyseSpectrum(bins, sampleRate, fftSize);
    const count = Math.ceil(high / binHz) - Math.ceil(low / binHz);
    assert.ok(Math.abs(result[band] - 0.1 / Math.sqrt(count)) < 0.000001);
    for (const other of ['bass', 'mid', 'high'].filter(value => value !== band)) assert.equal(result[other], 0);
  }
});

test('silence, non-finite bins and low-level noise produce no peaks or phantom bands', async () => {
  const { analyseSpectrum } = await api();
  for (const floor of [-120, -Infinity, NaN]) {
    assert.deepEqual(analyseSpectrum(spectrum().fill(floor), sampleRate, fftSize), { peaks: [], bass: 0, mid: 0, high: 0 });
  }
  const bins = spectrum();
  addPeak(bins, 440, -95);
  assert.equal(analyseSpectrum(bins, sampleRate, fftSize).peaks.length, 0);
  assert.deepEqual(analyseSpectrum(bins, 0, fftSize), { peaks: [], bass: 0, mid: 0, high: 0 });
});

test('EMA depends on elapsed time, not frame count', async () => {
  const { smoothValue } = await api();
  const integrate = fps => {
    let value = 0;
    for (let i = 0; i < fps; i++) value = smoothValue(value, 1, 1 / fps, 0.2);
    return value;
  };
  assert.ok(Math.abs(integrate(30) - integrate(144)) < 1e-12);
  assert.ok(Math.abs(integrate(60) - (1 - Math.exp(-5))) < 1e-12);
  assert.equal(smoothValue(0.4, 1, 0, 0.2), 0.4);
  assert.equal(smoothValue(0.4, 1, -1, 0.2), 0.4);
  assert.equal(smoothValue(0.4, 1, 0.1, 0), 1);
});

test('spectral warmth is warm for low tones, cool for high tones, neutral for silence', async () => {
  const { spectralWarmth } = await import(signalUrl.href);
  const bins = new Float32Array(fftSize / 2).fill(-120);
  const tone = (hz, db = -20) => {
    bins.fill(-120);
    bins[Math.round(hz / binHz)] = db;
    return spectralWarmth(bins, sampleRate, fftSize);
  };
  const low = tone(120);
  const high = tone(3200);
  assert.ok(low < 0.25, `low ${low}`);
  assert.ok(high > 0.75, `high ${high}`);
  bins.fill(-120);
  assert.equal(spectralWarmth(bins, sampleRate, fftSize), 0.5);
  assert.equal(spectralWarmth(bins, 0, fftSize), 0.5);
});
