import type { Peak } from './types';
import { MAX_FREQUENCY, MIN_FREQUENCY } from './types.ts';

export const SILENCE_DB = -80;
export const SILENCE_RMS = 10 ** (SILENCE_DB / 20);
export const SPECTRUM_FLOOR_DB = -120;

/** Exact exponential smoothing: dt and tau are seconds. */
export function smoothValue(previous: number, target: number, dt: number, tau: number): number {
  if (!Number.isFinite(dt) || dt <= 0) return previous;
  if (tau <= 0) return target;
  return previous + (target - previous) * -Math.expm1(-dt / tau);
}

// Spectral peaks are not fundamental-pitch estimates; bands use linear power, not averaged dB.
export function analyseSpectrum(bins: Float32Array, sampleRate: number, fftSize: number): {
  peaks: Peak[]; bass: number; mid: number; high: number;
} {
  const empty = { peaks: [] as Peak[], bass: 0, mid: 0, high: 0 };
  if (!Number.isFinite(sampleRate) || sampleRate <= 0 || !Number.isFinite(fftSize) || fftSize < 2) return empty;
  const binHz = sampleRate / fftSize;
  const length = Math.min(bins.length, Math.floor(fftSize / 2));
  const band = (low: number, high: number): number => {
    const first = Math.min(length, Math.ceil(low / binHz));
    const end = Math.min(length, Math.ceil(high / binHz));
    let power = 0;
    for (let i = first; i < end; i++) {
      const db = bins[i];
      if (Number.isFinite(db) && db > SPECTRUM_FLOOR_DB) power += 10 ** (db / 10);
    }
    return end > first ? Math.sqrt(power / (end - first)) : 0;
  };
  const candidates: Peak[] = [];
  const first = Math.max(1, Math.floor(MIN_FREQUENCY / binHz));
  const end = Math.min(length - 2, Math.ceil(MAX_FREQUENCY / binHz));
  const dbAt = (index: number) => Number.isFinite(bins[index]) ? Math.max(SPECTRUM_FLOOR_DB, bins[index]) : SPECTRUM_FLOOR_DB;
  for (let i = first; i <= end; i++) {
    const left = dbAt(i - 1);
    const center = dbAt(i);
    const right = dbAt(i + 1);
    if (center <= SILENCE_DB || center <= left || center < right) continue;
    // A parabola in log amplitude (dB) gives a sub-bin estimate for windowed FFTs.
    const curvature = left - 2 * center + right;
    const shift = curvature < 0 ? Math.max(-0.5, Math.min(0.5, 0.5 * (left - right) / curvature)) : 0;
    const frequency = (i + shift) * binHz;
    if (frequency < MIN_FREQUENCY || frequency > MAX_FREQUENCY) continue;
    const peakDb = center - 0.25 * (left - right) * shift;
    candidates.push({ frequency, strength: 10 ** (peakDb / 20) });
  }
  candidates.sort((a, b) => b.strength - a.strength);
  const peaks: Peak[] = [];
  // Suppress nearby lobes and bins >45 dB below the strongest in-range peak.
  // Blackman sidelobes (~58 dB down) otherwise masquerade as additional tones.
  const separation = Math.max(18, 3 * binHz);
  const dominantFloor = (candidates[0]?.strength ?? 0) * 10 ** (-45 / 20);
  for (const candidate of candidates) {
    if (candidate.strength < dominantFloor) break;
    if (peaks.every(peak => Math.abs(peak.frequency - candidate.frequency) >= separation)) peaks.push(candidate);
    if (peaks.length === 3) break;
  }
  return { peaks, bass: band(20, 100), mid: band(100, 2000), high: band(2000, 16000) };
}

/** Power-weighted centroid on a log scale, 0 = warm/low, 1 = bright/high. */
export function spectralWarmth(bins: Float32Array, sampleRate: number, fftSize: number): number {
  if (!Number.isFinite(sampleRate) || sampleRate <= 0 || !Number.isFinite(fftSize) || fftSize < 2) return 0.5;
  const binHz = sampleRate / fftSize;
  const first = Math.max(1, Math.ceil(80 / binHz));
  const end = Math.min(bins.length, Math.floor(8000 / binHz));
  let weighted = 0, total = 0;
  for (let i = first; i < end; i++) {
    const db = bins[i];
    if (!Number.isFinite(db) || db <= SPECTRUM_FLOOR_DB) continue;
    const power = 10 ** (db / 10);
    weighted += power * i * binHz;
    total += power;
  }
  if (total <= 0) return 0.5;
  const centroid = weighted / total;
  // 100 Hz..1.6 kHz covers the centroid range of bass-heavy to brilliant content.
  const t = Math.log(centroid / 100) / Math.log(1600 / 100);
  return Math.min(1, Math.max(0, t));
}
