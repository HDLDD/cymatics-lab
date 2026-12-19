import type { Mode } from './types';
import { MODES } from './modes';

export interface NeighborBlend {
  lower: Mode;
  upper: Mode;
  t: number;
}

// MODES is n-major, not frequency-sorted. Build the ascending frequency order
// once at module load so every call is a binary search over a flat Int32Array.
const FREQUENCY_ORDER = buildFrequencyOrder();

function buildFrequencyOrder(): Int32Array {
  const order = new Int32Array(MODES.length);
  for (let i = 0; i < order.length; i++) order[i] = i;
  // Insertion sort: 52 entries, one time, stable for equal frequencies.
  for (let i = 1; i < order.length; i++) {
    const index = order[i]!;
    const frequency = MODES[index]!.frequency;
    let j = i - 1;
    while (j >= 0 && MODES[order[j]!]!.frequency > frequency) {
      order[j + 1] = order[j]!;
      j--;
    }
    order[j + 1] = index;
  }
  return order;
}

const LOWEST = MODES[FREQUENCY_ORDER[0]!]!;
const HIGHEST = MODES[FREQUENCY_ORDER[FREQUENCY_ORDER.length - 1]!]!;

// Scratch results of the last locate() so hot paths never build a NeighborBlend.
let blendLower: Mode = LOWEST;
let blendUpper: Mode = LOWEST;
let blendT = 0;

/**
 * Resolve the pair of adjacent modes around frequency into the scratch slots.
 * Equal modes mean a one-hot result: invalid input and everything at or below
 * the lowest mode collapse to the lowest mode, the highest mode is its own cap.
 */
function locate(frequency: number): void {
  blendLower = LOWEST;
  blendUpper = LOWEST;
  blendT = 0;
  if (!Number.isFinite(frequency) || frequency <= 0) return;
  if (frequency < LOWEST.frequency) return;
  if (frequency > HIGHEST.frequency) {
    blendLower = HIGHEST;
    blendUpper = HIGHEST;
    return;
  }

  // Last entry whose frequency is <= target; exact hits return that mode alone.
  let low = 0;
  let high = FREQUENCY_ORDER.length - 1;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (MODES[FREQUENCY_ORDER[middle]!]!.frequency <= frequency) low = middle;
    else high = middle - 1;
  }
  const lower = MODES[FREQUENCY_ORDER[low]!]!;
  blendLower = lower;
  blendUpper = lower;
  if (lower.frequency === frequency) return;

  const upper = MODES[FREQUENCY_ORDER[low + 1]!]!;
  const span = upper.frequency - lower.frequency;
  const t = span > 0 ? (frequency - lower.frequency) / span : 0;
  blendUpper = upper;
  blendT = t <= 0 ? 0 : t >= 1 ? 1 : t;
}

/**
 * Adjacent modes in frequency order with the interpolation weight between them.
 * t=0 is pure lower, t=1 pure upper; equal modes and t=0 mean a one-hot mode.
 */
export function neighborBlend(frequency: number): NeighborBlend {
  locate(frequency);
  return { lower: blendLower, upper: blendUpper, t: blendT };
}

/**
 * out = (1-t) at lower.index, t at upper.index, zero everywhere else.
 * Writes only into the caller's buffer, no allocation; length >= MODES.length.
 */
export function detuneInto(out: Float32Array, frequency: number): void {
  if (out == null || !(out.length >= MODES.length)) {
    throw new RangeError(`detuneInto requires an output buffer of at least ${MODES.length} weights`);
  }
  locate(frequency);
  out.fill(0);
  if (blendLower === blendUpper) {
    out[blendLower.index] = 1;
    return;
  }
  out[blendLower.index] = 1 - blendT;
  out[blendUpper.index] = blendT;
}

/** 0 at an exact modal frequency, 1 at the midpoint of neighbouring modes. */
export function detuneMixAmount(frequency: number): number {
  locate(frequency);
  if (blendLower === blendUpper) return 0;
  const amount = 2 * Math.min(blendT, 1 - blendT);
  if (!(amount > 0)) return 0;
  return amount > 1 ? 1 : amount;
}

/** Closer neighbour, ties to the lower mode, for labels and readouts. */
export function detunedMode(frequency: number): Mode {
  locate(frequency);
  return blendT <= 0.5 ? blendLower : blendUpper;
}
