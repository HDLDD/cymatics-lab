import assert from 'node:assert/strict';
import test, { beforeEach, afterEach } from 'node:test';
import { registerHooks } from 'node:module';

// Keep the app's bundler-style import; Node strips TS but needs a file extension.
registerHooks({ resolve(specifier, context, nextResolve) {
  if (specifier === './signal' && context.parentURL?.endsWith('/lab/audio.ts')) return nextResolve('./signal.ts', context);
  return nextResolve(specifier, context);
} });
const apiUrl = new URL('../src/lab/audio.ts', import.meta.url);
async function engine() {
  const module = await import(apiUrl.href).catch(() => null);
  assert.ok(module?.AudioEngine, 'audio.ts must export AudioEngine');
  return new module.AudioEngine();
}
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};
class Param {
  value = 1;
  setValueAtTime(value) { this.value = value; }
  setTargetAtTime(value) { this.value = value; }
  cancelScheduledValues() {}
}
class Node {
  connections = new Set();
  connect(other) { this.connections.add(other); return other; }
  disconnect() { this.connections.clear(); }
}
class ScheduledNode extends Node {
  frequency = new Param();
  loop = false;
  stopped = false;
  start(when = 0, offset = 0) { this.started = { when, offset }; }
  stop() { this.stopped = true; this.onended?.(); }
  end() { this.onended?.(); }
}
class Analyser extends Node {
  fftSize = 2048;
  smoothingTimeConstant = 0.8;
  db = -120;
  amplitude = 0;
  get frequencyBinCount() { return this.fftSize / 2; }
  getFloatFrequencyData(array) { this.lastBins = array; array.fill(-120); array[Math.round(440 * this.fftSize / 48000)] = this.db; }
  getFloatTimeDomainData(array) { this.lastWave = array; array.fill(this.amplitude); }
}
class Context {
  static all = [];
  sampleRate = 48000;
  currentTime = 0;
  state = 'suspended';
  destination = new Node();
  sources = [];
  gains = [];
  analysers = [];
  resumeCalls = 0;
  constructor() { Context.all.push(this); }
  resume() { this.resumeCalls++; this.state = 'running'; return this.resumeWait?.promise ?? Promise.resolve(); }
  close() { this.state = 'closed'; this.closed = true; return Promise.resolve(); }
  createAnalyser() { const node = new Analyser(); this.analysers.push(node); return node; }
  createGain() { const node = new Node(); node.gain = new Param(); this.gains.push(node); return node; }
  createOscillator() { const node = new ScheduledNode(); this.sources.push(node); return node; }
  createBufferSource() { const node = new ScheduledNode(); this.sources.push(node); return node; }
  createMediaStreamSource(stream) { const node = new Node(); node.stream = stream; this.sources.push(node); return node; }
  createBuffer(channels, length, rate) { const data = new Float32Array(length); return { duration: length / rate, sampleRate: rate, getChannelData: () => data }; }
  decodeAudioData() { return this.decodeWait?.promise ?? (this.decodeError ? Promise.reject(this.decodeError) : Promise.resolve({ duration: 12, sampleRate: 48000 })); }
}
const stream = () => {
  const track = { stopped: false, stop() { this.stopped = true; } };
  return { track, getTracks: () => [track] };
};
const file = (name = 'local.wav') => new File([new Uint8Array(20)], name, { type: 'audio/wav' });
const last = array => array[array.length - 1];
let engines;
let micRequests;
let originalContext;
let originalNavigator;
beforeEach(() => {
  Context.all = [];
  engines = [];
  micRequests = [];
  originalContext = Object.getOwnPropertyDescriptor(globalThis, 'AudioContext');
  originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'AudioContext', { configurable: true, value: Context });
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { mediaDevices: { getUserMedia: async options => { micRequests.push(options); return stream(); } } } });
});
afterEach(() => {
  for (const item of engines) item.dispose();
  if (originalContext) Object.defineProperty(globalThis, 'AudioContext', originalContext); else delete globalThis.AudioContext;
  if (originalNavigator) Object.defineProperty(globalThis, 'navigator', originalNavigator); else delete globalThis.navigator;
});
async function create() { const item = await engine(); engines.push(item); return item; }

test('construction, setters, seek and silent reads never create an AudioContext', async () => {
  const audio = await create();
  audio.setFrequency(440); audio.setVolume(0); audio.setWaveform('triangle'); audio.seek(2);
  const frame = audio.read(1 / 60, true, 1);
  assert.equal(Context.all.length, 0);
  assert.equal(audio.source, 'tone');
  assert.equal(audio.playing, false);
  assert.equal(audio.fileName, '');
  assert.equal(audio.duration, 0);
  assert.equal(audio.position, 0);
  assert.equal(frame.fftSize, 8192);
  assert.equal(frame.bins.length, 4096);
  assert.ok(frame.bins.every(value => value === -120));
  assert.deepEqual(frame.peaks, []);
  for (const key of ['rms', 'bass', 'mid', 'high', 'energy']) assert.equal(frame[key], 0);
  assert.equal(frame.gain, 1); assert.equal(frame.active, false);
});

test('tone is sine; analysis precedes safe monitor volume and arrays are reused', async () => {
  const audio = await create();
  await audio.start('tone', 440);
  const context = last(Context.all), oscillator = last(context.sources), analyser = last(context.analysers), gain = last(context.gains);
  assert.equal(audio.sampleRate, 48000);
  assert.equal(oscillator.type, 'sine');
  assert.equal(oscillator.frequency.value, 440);
  assert.equal(analyser.fftSize, 8192);
  assert.equal(analyser.smoothingTimeConstant, 0);
  assert.equal(gain.gain.value, 0.12);
  assert.ok(oscillator.connections.has(analyser));
  assert.ok(analyser.connections.has(gain));
  assert.ok(gain.connections.has(context.destination));
  analyser.db = -18; analyser.amplitude = 0.1;
  const first = audio.read(1, false, 1);
  const bins = first.bins, wave = analyser.lastWave, rms = first.rms, mid = first.mid;
  audio.setVolume(0);
  const second = audio.read(1, false, 1);
  assert.equal(second.bins, bins); assert.equal(analyser.lastWave, wave);
  assert.equal(second.bins[Math.round(440 * 8192 / 48000)], -18);
  assert.equal(second.rms, rms); assert.equal(second.mid, mid);
  assert.ok(Math.abs(second.rms - 0.1) < 1e-6);
  assert.equal(second.active, true);
  audio.setFrequency(660); assert.equal(oscillator.frequency.value, 660);
  await audio.pause(); assert.equal(oscillator.stopped, true);
  assert.equal(audio.read(1, true, 1).active, false);
});

test('settings default to a sine waveform', async () => {
  const { DEFAULT_SETTINGS } = await import('../src/lab/types.ts');
  assert.equal(DEFAULT_SETTINGS.waveform, 'sine');
});

for (const waveform of ['sine', 'triangle', 'square', 'sawtooth']) {
  test(`selecting ${waveform} before playback configures the first oscillator`, async () => {
    const audio = await create();
    audio.setWaveform(waveform);
    assert.equal(Context.all.length, 0);
    assert.equal(audio.source, 'tone');
    assert.equal(audio.playing, false);
    await audio.start('tone', 523);
    const oscillator = last(last(Context.all).sources);
    assert.equal(oscillator.type, waveform);
    assert.equal(oscillator.frequency.value, 523);
  });
}

test('active waveform changes update the same oscillator without restarting or changing frequency', async () => {
  const audio = await create(); await audio.start('tone', 440);
  const context = last(Context.all), oscillator = last(context.sources), analyser = last(context.analysers);
  audio.setFrequency(660);
  for (const waveform of ['triangle', 'square', 'sawtooth', 'sine']) {
    audio.setWaveform(waveform);
    assert.equal(oscillator.type, waveform);
    assert.equal(oscillator.frequency.value, 660);
    assert.equal(oscillator.stopped, false);
    assert.ok(oscillator.connections.has(analyser));
    assert.equal(context.sources.length, 1);
    assert.equal(context.resumeCalls, 1);
    assert.equal(Context.all.length, 1);
    assert.equal(audio.source, 'tone');
    assert.equal(audio.playing, true);
  }
});

test('pause and resume retain the waveform and allow silent edits while paused', async () => {
  const audio = await create(); await audio.start('tone', 440);
  const context = last(Context.all), original = last(context.sources);
  audio.setWaveform('square');
  await audio.pause();
  assert.equal(original.stopped, true);
  await audio.start('tone', 440);
  const resumed = last(context.sources);
  assert.notEqual(resumed, original);
  assert.equal(resumed.type, 'square');
  await audio.pause();
  audio.setWaveform('sawtooth');
  assert.equal(resumed.type, 'square');
  assert.equal(audio.playing, false);
  assert.equal(context.sources.length, 2);
  assert.equal(context.resumeCalls, 2);
  await audio.start('tone', 440);
  assert.equal(last(context.sources).type, 'sawtooth');
});

test('waveform and other setters leave selected sources and a suspended context idle', async () => {
  const audio = await create(); await audio.loadFile(file());
  const context = last(Context.all);
  for (const source of ['file', 'mic']) {
    audio.selectSource(source);
    audio.setWaveform('triangle'); audio.setFrequency(660); audio.setVolume(0.2);
    assert.equal(audio.source, source);
    assert.equal(audio.playing, false);
    assert.equal(context.state, 'suspended');
    assert.equal(context.resumeCalls, 0);
    assert.equal(context.sources.length, 0);
    assert.equal(Context.all.length, 1);
    assert.equal(micRequests.length, 0);
  }
});

for (const source of ['file', 'mic', 'demo']) {
  test(`waveform edits leave active ${source} playback and position untouched`, async () => {
    const audio = await create();
    if (source === 'file') await audio.loadFile(file());
    await audio.start(source, 440);
    const context = last(Context.all), node = last(context.sources), analyser = last(context.analysers);
    context.currentTime = 3;
    const position = audio.position, requests = micRequests.length;
    audio.setWaveform('triangle');
    assert.equal(audio.source, source);
    assert.equal(audio.playing, true);
    assert.equal(audio.position, position);
    assert.equal(node.type, undefined);
    assert.ok(node.connections.has(analyser));
    assert.equal(context.sources.length, 1);
    assert.equal(context.resumeCalls, 1);
    assert.equal(Context.all.length, 1);
    assert.equal(micRequests.length, requests);
    if (source === 'mic') {
      assert.equal(node.stream.track.stopped, false);
      assert.equal(analyser.connections.size, 0);
    } else {
      assert.equal(node.stopped, false);
      context.currentTime = 4;
      assert.equal(audio.position, position + 1);
    }
    await audio.start('tone', 440);
    assert.equal(last(context.sources).type, 'triangle');
    if (source === 'file') {
      await audio.start('file', 440);
      assert.equal(last(context.sources).started.offset, 4);
    }
  });
}

test('unsupported waveforms are rejected without replacing the valid selection', async () => {
  const audio = await create();
  audio.setWaveform('triangle');
  for (const value of ['custom', 'noise', '', null, undefined]) {
    assert.throws(() => audio.setWaveform(value), /waveform/i);
  }
  assert.equal(Context.all.length, 0);
  await audio.start('tone', 440);
  const context = last(Context.all), oscillator = last(context.sources);
  assert.equal(oscillator.type, 'triangle');
  assert.throws(() => audio.setWaveform('custom'), /waveform/i);
  assert.equal(oscillator.type, 'triangle');
  assert.equal(audio.playing, true);
  assert.equal(context.resumeCalls, 1);
});

test('AGC stays in 1–12, ignores silence and sensitivity only changes visual energy', async () => {
  const audio = await create(); await audio.start('tone', 440);
  const analyser = last(last(Context.all).analysers);
  analyser.db = -50; analyser.amplitude = 0.001;
  const first = audio.read(10, true, 1);
  assert.ok(first.gain > 11 && first.gain <= 12);
  const rms = first.rms;
  const quiet = audio.read(10, true, 0);
  assert.equal(quiet.rms, rms); assert.ok(quiet.energy < 1e-9);
  analyser.amplitude = 0; analyser.db = -Infinity;
  const silent = audio.read(1, true, 1);
  assert.equal(silent.gain, 1); assert.equal(silent.energy, 0); assert.equal(silent.active, false);
  assert.deepEqual(silent.peaks, []);
  assert.ok(silent.bins.every(value => value === -120));
});

test('mic has no path to speakers, stops on pause and requires explicit start to request again', async () => {
  const audio = await create(); await audio.start('tone', 440); await audio.start('mic', 440);
  const context = last(Context.all), microphone = last(context.sources), analyser = last(context.analysers);
  assert.ok(microphone.connections.has(analyser));
  assert.equal(analyser.connections.size, 0);
  assert.deepEqual(micRequests[0].audio, { echoCancellation: false, noiseSuppression: false, autoGainControl: false });
  await audio.pause();
  assert.equal(microphone.stream.track.stopped, true);
  audio.read(1, true, 1); audio.seek(0); audio.setVolume(1);
  assert.equal(micRequests.length, 1);
  await audio.start('mic', 440);
  assert.equal(micRequests.length, 2);
  const activeMic = last(context.sources);
  await audio.start('tone', 220);
  assert.equal(activeMic.stream.track.stopped, true);
});

for (const action of ['pause', 'dispose', 'switch']) {
  test(`late microphone permission cannot resurrect audio after ${action}`, async () => {
    const audio = await create(), permission = deferred(), requested = deferred(), media = stream();
    navigator.mediaDevices.getUserMedia = () => { requested.resolve(); return permission.promise; };
    const starting = audio.start('mic', 440);
    await requested.promise;
    if (action === 'switch') await audio.start('tone', 220);
    else await audio[action]();
    permission.resolve(media); await starting;
    assert.equal(media.track.stopped, true);
    assert.equal(audio.playing, action === 'switch');
    if (action === 'switch') assert.equal(audio.source, 'tone');
  });
}

test('late resume is cancelled before acquiring a mic or starting nodes', async () => {
  const audio = await create(); await audio.loadFile(file());
  const context = last(Context.all), resume = deferred(); context.resumeWait = resume;
  const starting = audio.start('mic', 440);
  await audio.pause(); resume.resolve(); await starting;
  assert.equal(audio.playing, false); assert.equal(micRequests.length, 0); assert.equal(context.sources.length, 0);
});

test('file pauses/resumes at offset, seeks live, ends, and restarts at zero', async () => {
  const audio = await create(); await audio.loadFile(file('test.wav')); await audio.start('file', 440);
  const context = last(Context.all);
  assert.equal(audio.fileName, 'test.wav'); assert.equal(audio.duration, 12);
  context.currentTime = 3; assert.equal(audio.position, 3);
  await audio.pause(); assert.equal(audio.position, 3);
  context.currentTime = 8; await audio.start('file', 440);
  assert.equal(last(context.sources).started.offset, 3);
  context.currentTime = 10; assert.equal(audio.position, 5);
  const old = last(context.sources); const oldEnded = old.onended;
  audio.seek(8); assert.equal(old.stopped, true); assert.equal(last(context.sources).started.offset, 8);
  oldEnded?.(); assert.equal(audio.playing, true, 'stale onended must not stop the new source');
  last(context.sources).end(); assert.equal(audio.playing, false); assert.equal(audio.position, 12);
  await audio.start('file', 440); assert.equal(last(context.sources).started.offset, 0);
  audio.seek(100); assert.equal(audio.position, 12); assert.equal(audio.playing, false);
});

test('switching stops old nodes and retains the file offset for later playback', async () => {
  const audio = await create(); await audio.loadFile(file()); await audio.start('file', 440);
  const context = last(Context.all), node = last(context.sources); context.currentTime = 4;
  await audio.start('tone', 220); assert.equal(node.stopped, true);
  await audio.start('file', 220); assert.equal(last(context.sources).started.offset, 4);
});

test('failed decode and oversized files preserve the loaded buffer and playback', async () => {
  const audio = await create(); await audio.loadFile(file('good.wav')); await audio.start('file', 440);
  const context = last(Context.all), node = last(context.sources); context.decodeError = new Error('bad audio');
  await assert.rejects(audio.loadFile(file('bad.wav')), /bad audio/);
  assert.equal(audio.fileName, 'good.wav'); assert.equal(audio.duration, 12); assert.equal(audio.playing, true);
  await assert.rejects(audio.loadFile({ size: 81 * 1024 * 1024, arrayBuffer() { throw new Error('must not read oversized file'); } }), /80|size|large/i);
  assert.equal(node.stopped, false);
});

test('newer decode wins; dispose prevents pending decode from committing', async () => {
  const audio = await create(); await audio.loadFile(file('original.wav'));
  const context = last(Context.all), wait = deferred(), entered = deferred();
  context.decodeAudioData = () => { entered.resolve(); return wait.promise; };
  const loading = audio.loadFile(file('stale.wav')); await entered.promise;
  context.decodeAudioData = async () => ({ duration: 6, sampleRate: 48000 });
  await audio.loadFile(file('latest.wav'));
  wait.resolve({ duration: 30 }); await loading;
  assert.equal(audio.fileName, 'latest.wav');
  const pending = deferred(), enteredAgain = deferred();
  context.decodeAudioData = () => { enteredAgain.resolve(); return pending.promise; };
  const disposedLoad = audio.loadFile(file('disposed.wav')); await enteredAgain.promise;
  audio.dispose(); pending.resolve({ duration: 99 }); await disposedLoad;
  assert.equal(audio.playing, false); assert.equal(audio.duration, 0);
  assert.equal(context.closed, true);
  await assert.rejects(audio.start('tone', 440), /disposed/i);
});

test('source selection is silent and permits seeking a loaded file before playback', async () => {
  const audio = await create();
  assert.equal(typeof audio.selectSource, 'function');
  await audio.loadFile(file());
  await audio.start('demo', 440);
  audio.selectSource('file');
  assert.equal(audio.playing, false);
  assert.equal(audio.source, 'file');
  assert.equal(audio.duration, 12);
  audio.seek(5);
  assert.equal(audio.position, 5);
  await audio.start('file', 440);
  assert.equal(last(last(Context.all).sources).started.offset, 5);
  audio.selectSource('mic');
  assert.equal(audio.playing, false);
  assert.equal(micRequests.length, 0);
});

test('demo is an original bounded looping synthesized buffer with changing notes', async () => {
  const audio = await create(); await audio.start('demo', 440);
  const context = last(Context.all), node = last(context.sources);
  assert.equal(node.loop, true); assert.ok(node.buffer.duration >= 12);
  const samples = node.buffer.getChannelData(0);
  assert.ok(samples.some(value => Math.abs(value) > 0.1));
  assert.ok(samples.every(value => Number.isFinite(value) && Math.abs(value) <= 1));
  // Project one real generated window onto its bass, mid and high partials.
  for (const frequency of [55, 220, 3560]) {
    let real = 0, imaginary = 0;
    for (let i = 0; i < 8192; i++) {
      const phase = 2 * Math.PI * frequency * i / 48000;
      real += samples[48000 + i] * Math.cos(phase);
      imaginary += samples[48000 + i] * Math.sin(phase);
    }
    assert.ok(2 * Math.hypot(real, imaginary) / 8192 > 0.01, `${frequency} Hz content must be present`);
  }
  assert.notDeepEqual(samples.slice(48000, 49000), samples.slice(5 * 48000, 5 * 48000 + 1000));
  await audio.pause(); assert.equal(node.stopped, true);
  audio.dispose(); assert.equal(context.closed, true);
});

