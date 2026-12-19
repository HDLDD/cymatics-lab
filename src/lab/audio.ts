import type { AudioFrame, AudioSource, Waveform } from './types';
import { analyseSpectrum, SILENCE_RMS, smoothValue, spectralWarmth, SPECTRUM_FLOOR_DB } from './signal';

const FFT_SIZE = 8192;
const MAX_FILE_BYTES = 80 * 1024 * 1024;
const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

function requestSystemCapture(): Promise<MediaStream> {
  // Inside embedded previews Chrome hides getDisplayMedia entirely, so the
  // embedding check must run before the API-existence check.
  const view = globalThis.window;
  if (view && view.self !== view.top) throw new Error('System audio cannot be captured inside an embedded preview.');
  if (!globalThis.navigator?.mediaDevices?.getDisplayMedia) {
    throw new Error('System audio capture requires a desktop browser and a secure context.');
  }
  const policy = (globalThis.document as Document & { featurePolicy?: { allowsFeature(name: string): boolean } } | undefined)?.featurePolicy;
  try {
    if (policy && !policy.allowsFeature('display-capture')) throw new Error('System audio is blocked by the embedding page.');
  } catch (error) {
    if (error instanceof Error && error.message.includes('blocked')) throw error;
    // allowsFeature can throw for unknown features; ignore and let the browser decide.
  }
  return navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
}

// Audio contexts require a user gesture; read() reuses its pre-volume measurement buffers.
export class AudioEngine {
  private context: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private monitor: GainNode | null = null;
  private recordingDestination: MediaStreamAudioDestinationNode | null = null;
  private input: AudioNode | null = null;
  private scheduled: OscillatorNode | AudioBufferSourceNode | null = null;
  private oscillator: OscillatorNode | null = null;
  private stream: MediaStream | null = null;
  private fileBuffer: AudioBuffer | null = null;
  private demoBuffer: AudioBuffer | null = null;
  private currentSource: AudioSource = 'tone';
  private isPlaying = false;
  private loadedName = '';
  private frequency = 320;
  private waveform: Waveform = 'sine';
  private volume = 0.12;
  private fileOffset = 0;
  private demoOffset = 0;
  private startedAt = 0;
  private transportGeneration = 0;
  private decodeGeneration = 0;
  private disposed = false;
  private readonly bins = new Float32Array(FFT_SIZE / 2).fill(SPECTRUM_FLOOR_DB);
  private readonly timeDomain = new Float32Array(FFT_SIZE);
  private readonly frame: AudioFrame = {
    bins: this.bins, waveform: this.timeDomain, sampleRate: 48000, fftSize: FFT_SIZE,
    peaks: [], rms: 0, bass: 0, mid: 0, high: 0, energy: 0, gain: 1, active: false, brightness: 0.5,
  };

  get source(): AudioSource { return this.currentSource; }
  get playing(): boolean { return this.isPlaying; }
  get fileName(): string { return this.loadedName; }
  /** Loaded file duration, or the loop duration while demo is selected. */
  get duration(): number {
    return (this.currentSource === 'demo' ? this.demoBuffer : this.fileBuffer)?.duration ?? 0;
  }
  get position(): number {
    const elapsed = this.isPlaying && this.context ? Math.max(0, this.context.currentTime - this.startedAt) : 0;
    if (this.currentSource === 'demo') {
      const duration = this.demoBuffer?.duration ?? 0;
      return duration > 0 ? (this.demoOffset + elapsed) % duration : 0;
    }
    if (this.currentSource === 'file') return Math.min(this.duration, this.fileOffset + elapsed);
    return 0;
  }
  get sampleRate(): number { return this.context?.sampleRate ?? 48000; }

  /** Post-monitor audio for video recording; the live context keeps owning it. */
  recordingStream(): MediaStream | null {
    if (!this.context || !this.monitor) return null;
    if (!this.recordingDestination) {
      this.recordingDestination = this.context.createMediaStreamDestination();
      this.monitor.connect(this.recordingDestination);
    }
    return this.recordingDestination.stream;
  }

  async start(source: AudioSource, frequency: number): Promise<void> {
    this.assertAlive();
    if (!['tone', 'demo', 'file', 'system', 'mic'].includes(source)) throw new Error('Unknown audio source.');
    this.setFrequency(frequency);
    if (this.isPlaying && source === this.currentSource && this.context?.state === 'running') return;
    const generation = ++this.transportGeneration;
    this.stopCurrent();
    this.currentSource = source;
    if (source === 'file' && !this.fileBuffer) throw new Error('Choose an audio file before starting playback.');
    const context = this.ensureContext();
    let acquired: MediaStream | null = null;
    try {
      // getDisplayMedia needs the click's user activation, so it is requested
      // before the context.resume() await rather than after it.
      const pendingDisplay = source === 'system' ? requestSystemCapture() : null;
      await context.resume();
      if (!this.isCurrent(generation)) {
        if (pendingDisplay) void pendingDisplay.then(stream => stream.getTracks().forEach(track => track.stop())).catch(() => {});
        return;
      }
      if (source === 'system') {
        acquired = await pendingDisplay!;
        if (!this.isCurrent(generation)) {
          acquired.getTracks().forEach(track => track.stop());
          return;
        }
        // The screen pixels are never used; drop the video track immediately.
        for (const track of acquired.getVideoTracks()) { track.stop(); acquired.removeTrack(track); }
        if (!acquired.getAudioTracks().length) {
          acquired.getTracks().forEach(track => track.stop());
          throw new Error('No system audio was shared.');
        }
        this.stream = acquired;
        this.input = context.createMediaStreamSource(acquired);
        // Analyser-only path: the system already plays through the speakers.
        this.analyser!.disconnect();
        this.input.connect(this.analyser!);
        for (const track of acquired.getAudioTracks()) {
          track.onended = () => {
            if (this.stream === acquired && this.isCurrent(generation)) this.stopCurrent();
          };
        }
        this.startedAt = context.currentTime;
        this.isPlaying = true;
      } else if (source === 'mic') {
        if (!globalThis.navigator?.mediaDevices?.getUserMedia) throw new Error('Microphone capture requires a supported browser and a secure context.');
        acquired = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
          video: false,
        });
        if (!this.isCurrent(generation)) {
          acquired.getTracks().forEach(track => track.stop());
          return;
        }
        this.stream = acquired;
        this.input = context.createMediaStreamSource(acquired);
        // The analyser output is DISCONNECTED: no microphone path to destination,
        // even when the user changes monitor volume. Analyser works unconnected.
        this.analyser!.disconnect();
        this.input.connect(this.analyser!);
        for (const track of acquired.getTracks()) {
          track.onended = () => {
            if (this.stream === acquired && this.isCurrent(generation)) this.stopCurrent();
          };
        }
        this.startedAt = context.currentTime;
        this.isPlaying = true;
      } else if (source === 'tone') {
        const oscillator = context.createOscillator();
        this.oscillator = oscillator;
        this.scheduled = oscillator;
        this.input = oscillator;
        oscillator.type = this.waveform;
        oscillator.frequency.setValueAtTime(this.frequency, context.currentTime);
        this.connectMonitor(oscillator);
        oscillator.start();
        this.startedAt = context.currentTime;
        this.isPlaying = true;
      } else {
        if (source === 'demo' && !this.demoBuffer) this.demoBuffer = this.synthesizeDemo(context);
        if (source === 'file' && this.fileOffset >= this.fileBuffer!.duration) this.fileOffset = 0;
        this.startBuffer(generation);
      }
    } catch (error) {
      // A superseded permission failure must not tear down the newer source.
      if (acquired && this.stream !== acquired) acquired.getTracks().forEach(track => track.stop());
      if (!this.isCurrent(generation)) return;
      this.stopCurrent();
      throw error;
    }
  }

  selectSource(source: AudioSource): void {
    this.assertAlive();
    ++this.transportGeneration;
    this.stopCurrent();
    this.currentSource = source;
  }

  async pause(): Promise<void> {
    if (this.disposed) return;
    ++this.transportGeneration;
    this.stopCurrent();
    // Do not race a pending resume with suspend(). No live sources or mic tracks
    // remain, and resuming is only done by an explicit subsequent start().
  }

  async loadFile(file: File): Promise<void> {
    this.assertAlive();
    const generation = ++this.decodeGeneration;
    if (!Number.isFinite(file.size) || file.size <= 0) throw new Error('The audio file is empty.');
    if (file.size > MAX_FILE_BYTES) throw new Error('Audio files must be at most 80 MiB.');
    // Created synchronously on file selection, never from a render/read callback.
    // Decoding does not resume audio and does not upload or fetch anything.
    const context = this.ensureContext();
    try {
      const data = await file.arrayBuffer();
      if (this.disposed || generation !== this.decodeGeneration) return;
      const decoded = await context.decodeAudioData(data);
      if (this.disposed || generation !== this.decodeGeneration) return;
      if (!Number.isFinite(decoded.duration) || decoded.duration <= 0) throw new Error('The audio file contains no playable samples.');
      // Commit atomically only after successful decode; keep the old file playing
      // on failure. Loading a replacement never starts it automatically.
      if (this.currentSource === 'file') {
        ++this.transportGeneration;
        this.stopCurrent();
      }
      this.fileBuffer = decoded;
      this.loadedName = file.name;
      this.fileOffset = 0;
    } catch (error) {
      if (!this.disposed && generation === this.decodeGeneration) throw error;
    }
  }

  setFrequency(hz: number): void {
    if (this.disposed || !Number.isFinite(hz)) return;
    this.frequency = clamp(hz, 20, Math.min(20000, this.sampleRate * 0.49));
    if (this.oscillator && this.context) {
      this.oscillator.frequency.cancelScheduledValues(this.context.currentTime);
      this.oscillator.frequency.setTargetAtTime(this.frequency, this.context.currentTime, 0.015);
    }
  }

  setWaveform(value: Waveform): void {
    if (this.disposed) return;
    if (!['sine', 'triangle', 'square', 'sawtooth'].includes(value)) throw new Error('Unknown waveform.');
    this.waveform = value;
    if (this.oscillator) this.oscillator.type = value;
  }

  setVolume(value: number): void {
    if (this.disposed || !Number.isFinite(value)) return;
    this.volume = clamp(value, 0, 1);
    if (this.monitor && this.context) {
      this.monitor.gain.cancelScheduledValues(this.context.currentTime);
      this.monitor.gain.setTargetAtTime(this.volume, this.context.currentTime, 0.025);
    }
  }

  seek(seconds: number): void {
    if (this.disposed || !Number.isFinite(seconds) || this.currentSource !== 'file' || !this.fileBuffer) return;
    const wasPlaying = this.isPlaying;
    const generation = ++this.transportGeneration;
    this.stopCurrent();
    this.fileOffset = clamp(seconds, 0, this.fileBuffer.duration);
    if (wasPlaying && this.fileOffset < this.fileBuffer.duration) this.startBuffer(generation);
  }

  read(dt: number, autoGain: boolean, sensitivity: number): AudioFrame {
    if (!this.isPlaying || !this.analyser || this.context?.state !== 'running') return this.silentFrame();
    this.analyser.getFloatFrequencyData(this.bins);
    this.analyser.getFloatTimeDomainData(this.timeDomain);
    let power = 0;
    for (const value of this.timeDomain) if (Number.isFinite(value)) power += value * value;
    const rms = Math.sqrt(power / this.timeDomain.length);
    for (let i = 0; i < this.bins.length; i++) {
      if (!Number.isFinite(this.bins[i]) || this.bins[i] < SPECTRUM_FLOOR_DB) this.bins[i] = SPECTRUM_FLOOR_DB;
    }
    const active = rms > SILENCE_RMS;
    const spectrum = analyseSpectrum(this.bins, this.sampleRate, FFT_SIZE);
    const frame = this.frame;
    const gainTarget = autoGain && active ? clamp(0.18 / rms, 1, 12) : 1;
    frame.gain = autoGain && active
      ? clamp(smoothValue(frame.gain, gainTarget, dt, gainTarget < frame.gain ? 0.08 : 0.65), 1, 12)
      : 1;
    const visualSensitivity = Number.isFinite(sensitivity) ? clamp(sensitivity, 0, 10) : 1;
    const targetEnergy = active ? clamp(rms * frame.gain * visualSensitivity, 0, 1) : 0;
    frame.energy = active ? smoothValue(frame.energy, targetEnergy, dt, targetEnergy > frame.energy ? 0.07 : 0.25) : 0;
    frame.sampleRate = this.sampleRate;
    frame.rms = rms;
    frame.bass = spectrum.bass;
    frame.mid = spectrum.mid;
    frame.high = spectrum.high;
    frame.brightness = active ? spectralWarmth(this.bins, this.sampleRate, FFT_SIZE) : frame.brightness;
    frame.peaks = active ? spectrum.peaks : [];
    frame.active = active;
    return frame;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    ++this.transportGeneration;
    ++this.decodeGeneration;
    this.stopCurrent();
    this.monitor?.disconnect();
    this.recordingDestination = null;
    const context = this.context;
    this.context = null;
    this.analyser = null;
    this.monitor = null;
    this.fileBuffer = null;
    this.demoBuffer = null;
    this.fileOffset = 0;
    this.demoOffset = 0;
    this.loadedName = '';
    if (context && context.state !== 'closed') void context.close().catch(() => { /* already closing */ });
  }

  private assertAlive(): void {
    if (this.disposed) throw new Error('AudioEngine has been disposed.');
  }

  private isCurrent(generation: number): boolean {
    return !this.disposed && generation === this.transportGeneration;
  }

  private ensureContext(): AudioContext {
    if (this.context) return this.context;
    const Constructor = globalThis.AudioContext ?? (globalThis as typeof globalThis & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Constructor) throw new Error('Web Audio is not available in this browser.');
    const context = new Constructor();
    this.context = context;
    this.analyser = context.createAnalyser();
    this.analyser.fftSize = FFT_SIZE;
    this.analyser.minDecibels = SPECTRUM_FLOOR_DB;
    this.analyser.maxDecibels = 0;
    this.analyser.smoothingTimeConstant = 0;
    this.monitor = context.createGain();
    this.monitor.gain.setValueAtTime(this.volume, context.currentTime);
    this.monitor.connect(context.destination);
    return context;
  }

  private connectMonitor(node: AudioNode): void {
    this.analyser!.disconnect();
    node.connect(this.analyser!);
    this.analyser!.connect(this.monitor!);
  }

  private startBuffer(generation: number): void {
    const context = this.context!;
    const isDemo = this.currentSource === 'demo';
    const buffer = isDemo ? this.demoBuffer! : this.fileBuffer!;
    const node = context.createBufferSource();
    this.scheduled = node;
    this.input = node;
    node.buffer = buffer;
    node.loop = isDemo;
    node.onended = () => {
      if (this.scheduled !== node || !this.isCurrent(generation)) return;
      this.stopCurrent(false);
      if (!isDemo) this.fileOffset = buffer.duration;
    };
    this.connectMonitor(node);
    this.startedAt = context.currentTime;
    node.start(0, isDemo ? this.demoOffset : this.fileOffset);
    this.isPlaying = true;
  }

  private stopCurrent(preservePosition = true): void {
    if (preservePosition && this.isPlaying) {
      if (this.currentSource === 'file') this.fileOffset = this.position;
      if (this.currentSource === 'demo') this.demoOffset = this.position;
    }
    this.isPlaying = false;
    const scheduled = this.scheduled;
    this.scheduled = null;
    this.oscillator = null;
    if (scheduled) {
      scheduled.onended = null;
      try { scheduled.stop(); } catch { /* a node may not have started if setup failed */ }
    }
    this.input?.disconnect();
    this.input = null;
    if (this.stream) {
      for (const track of this.stream.getTracks()) { track.onended = null; track.stop(); }
      this.stream = null;
    }
    this.analyser?.disconnect();
    this.silentFrame();
  }

  private silentFrame(): AudioFrame {
    this.bins.fill(SPECTRUM_FLOOR_DB);
    this.timeDomain.fill(0);
    this.frame.sampleRate = this.sampleRate;
    this.frame.peaks = [];
    this.frame.rms = this.frame.bass = this.frame.mid = this.frame.high = this.frame.energy = 0;
    this.frame.gain = 1;
    this.frame.active = false;
    return this.frame;
  }

  private synthesizeDemo(context: AudioContext): AudioBuffer {
    const secondsPerPhrase = 4;
    const buffer = context.createBuffer(1, context.sampleRate * 16, context.sampleRate);
    const samples = buffer.getChannelData(0);
    const bass = [55, 65.406, 49, 61.735];
    const melody = [220, 329.628, 293.665, 246.942];
    const tau = 2 * Math.PI;
    for (let i = 0; i < samples.length; i++) {
      const time = i / context.sampleRate;
      const phrase = Math.min(3, Math.floor(time / secondsPerPhrase));
      const local = time - phrase * secondsPerPhrase;
      const envelope = Math.min(1, local / 0.35, (secondsPerPhrase - local) / 0.55);
      const note = melody[phrase];
      const pulse = 0.75 + 0.25 * Math.sin(tau * 0.25 * local);
      samples[i] = envelope * (
        0.24 * Math.sin(tau * bass[phrase] * local) +
        0.10 * Math.sin(tau * note * 0.5 * local) +
        0.16 * pulse * Math.sin(tau * note * local) +
        0.08 * Math.sin(tau * note * 1.5 * local) +
        0.055 * Math.sin(tau * note * 2 * local) +
        0.035 * pulse * Math.sin(tau * (note * 8 + 1800) * local)
      );
    }
    return buffer;
  }
}
