import { MAX_FREQUENCY, MIN_FREQUENCY } from './types.ts';

export const SWEEP_LOW_HZ = MIN_FREQUENCY;
export const SWEEP_HIGH_HZ = MAX_FREQUENCY;
export const SWEEP_SECONDS = 60;

/** Logarithmic sweep: equal time per octave, so low modes get room to form. */
export function sweepFrequency(progress: number): number {
  const t = Number.isFinite(progress) ? Math.min(1, Math.max(0, progress)) : 0;
  return SWEEP_LOW_HZ * (SWEEP_HIGH_HZ / SWEEP_LOW_HZ) ** t;
}
