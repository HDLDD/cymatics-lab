export type Medium = 'sand' | 'water' | 'ferro';
export type AudioSource = 'tone' | 'demo' | 'file' | 'system' | 'mic';
export type Waveform = 'sine' | 'triangle' | 'square' | 'sawtooth';
export type Quality = 'balanced' | 'high';
export type WaveSpeed = 'slow' | 'mid' | 'fast';
export type ResponseSpeed = 'slow' | 'normal' | 'fast';

/** Reachable dish frequencies: the modal catalog tops out near 1282 Hz. */
export const MIN_FREQUENCY = 40;
export const MAX_FREQUENCY = 1282;

export interface Peak {
  frequency: number;
  strength: number;
}

export interface AudioFrame {
  bins: Float32Array;
  waveform: Float32Array;
  sampleRate: number;
  fftSize: number;
  peaks: Peak[];
  rms: number;
  bass: number;
  mid: number;
  high: number;
  energy: number;
  gain: number;
  active: boolean;
  /** Log-scale spectral centroid, 0 = warm/low, 1 = bright/high. */
  brightness: number;
}

export interface Mode {
  n: number;
  m: number;
  root: number;
  frequency: number;
  index: number;
}

export interface LabSettings {
  medium: Medium;
  source: AudioSource;
  waveform: Waveform;
  frequency: number;
  amplitude: number;
  damping: number;
  sensitivity: number;
  volume: number;
  autoGain: boolean;
  autoMode: boolean;
  n: number;
  m: number;
  quality: Quality;
  response: ResponseSpeed;
  sweep: boolean;
  running: boolean;
}

export interface LabFrame {
  audio: AudioFrame;
  mode: Mode;
  previousMode: Mode;
  mix: number;
  weights: Float32Array;
  fps: number;
  particleCount: number;
  elapsed: number;
  /** Effective pure-tone frequency (live sweep value while sweeping). */
  toneFrequency: number;
}

export const DEFAULT_SETTINGS: LabSettings = {
  medium: 'sand', source: 'tone', waveform: 'sine', frequency: 446.48, amplitude: 0.6,
  damping: 0.65, sensitivity: 1, volume: 0.12, autoGain: true,
  autoMode: true, n: 3, m: 2, quality: 'balanced', response: 'normal', sweep: false, running: false,
};

export function formatFrequency(value: number): string {
  return value.toFixed(2).replace(/\.?0+$/, '');
}
