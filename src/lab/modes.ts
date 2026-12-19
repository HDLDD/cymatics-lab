import type { Mode } from './types.ts';

// Fixed-rim circular MEMBRANE eigenvalues: positive zeros j_(n,m) of J_n.
// These are not the eigenvalues of a bending metal plate (a different PDE and
// boundary-value problem). Rows are n-major, m-minor, not frequency-sorted.
export const MAX_ORDER = 12;
export const ORDER_COUNT = MAX_ORDER + 1;
/** Physical dish radius in world units; the membrane field is normalized to it. */
export const MEMBRANE_RADIUS = 2.84;
// Radial overtones per angular order: m=1..4, so Mode.index = n*4 + (m-1).
const RADIAL_ORDERS = 4;
// The first zero of J_0, the reference that maps a root to its frequency.
const J01 = 2.4048255577;

// Authoritative tabulated zeros (DLMF 10.21). Published entries win over the
// numerically computed roots so today's output cannot drift digit-for-digit.
export const PUBLISHED: readonly (readonly number[])[] = [
  [2.404825557695773, 5.520078110286311, 8.653727912911013, 11.791534439014281],
  [3.831705970207512, 7.015586669815619, 10.173468135062722, 13.323691936314223],
  [5.135622301840683, 8.417244140399864, 11.619841172149059, 14.795951782351261],
  [6.380161895923984, 9.761023129981670, 13.015200721698434],
  [7.588342434503804, 11.064709488501185, 14.372536671617590],
  [8.771483815959954, 12.338604197466944, 15.700174079711671],
  [9.936109524217685, 13.589290170541217, 17.003819667816014],
  [11.086370019245084, 14.821268727013171, 18.287582832481730],
];

const QUADRATURE_INTERVALS = 64;
const ANGLES = Float64Array.from(
  { length: QUADRATURE_INTERVALS + 1 },
  (_, i) => Math.PI * i / QUADRATURE_INTERVALS,
);
const SINES = ANGLES.map(theta => Math.sin(theta));

/** Integer-order Bessel J, accurate over x in [0,28] for all catalog orders. */
export function besselJ(n: number, x: number): number {
  if (!Number.isInteger(n) || n < 0 || !Number.isFinite(x)) {
    throw new RangeError('Bessel J requires a nonnegative integer order and finite argument');
  }
  if (x === 0) return n === 0 ? 1 : 0;

  // The series has no severe cancellation here, and preserves relative accuracy
  // near the center, where quadrature's absolute roundoff can exceed J_n(x).
  if (Math.abs(x) <= 4) {
    let term = 1;
    for (let k = 1; k <= n; k++) term *= x / (2 * k);
    let sum = term;
    for (let k = 1; k <= 100; k++) {
      term *= -(x * x) / (4 * k * (n + k));
      sum += term;
      if (Math.abs(term) <= Number.EPSILON * Math.abs(sum)) break;
    }
    return sum;
  }

  // J_n(x) = (1/pi) integral_0^pi cos(n*t - x*sin(t)) dt.
  // For integer n the integrand extends to an even, analytic periodic function;
  // trapezoidal quadrature converges spectrally without large-series cancellation.
  // 64 intervals suffice for n<=12, x<=28; increase sampling for larger arguments.
  const intervals = Math.max(QUADRATURE_INTERVALS, Math.ceil(n + Math.abs(x)));
  let sum = (1 + (n % 2 === 0 ? 1 : -1)) / 2;
  for (let i = 1; i < intervals; i++) {
    const theta = intervals === QUADRATURE_INTERVALS ? ANGLES[i]! : Math.PI * i / intervals;
    const sine = intervals === QUADRATURE_INTERVALS ? SINES[i]! : Math.sin(theta);
    sum += Math.cos(n * theta - x * sine);
  }
  return sum / intervals;
}

// Numeric root discovery: scan for sign changes with a step below the minimum
// zero spacing of J_n (n<=12), then bisect each bracket to 1e-10.
const SCAN_STEP = 0.05;
const SCAN_LIMIT = 40;
const ROOT_TOLERANCE = 1e-10;

function bisectZero(n: number, low: number, high: number): number {
  let left = low;
  let right = high;
  let leftValue = besselJ(n, left);
  const rightValue = besselJ(n, right);
  if (leftValue === 0) return left;
  if (rightValue === 0) return right;
  if ((leftValue < 0) === (rightValue < 0)) {
    throw new RangeError(`Bisection bracket [${low}, ${high}] does not contain a J_${n} zero`);
  }
  for (let iteration = 0; iteration < 200 && right - left > ROOT_TOLERANCE; iteration++) {
    const middle = (left + right) / 2;
    const middleValue = besselJ(n, middle);
    if (middleValue === 0) return middle;
    if ((leftValue < 0) === (middleValue < 0)) {
      left = middle;
      leftValue = middleValue;
    } else {
      right = middle;
    }
  }
  return (left + right) / 2;
}

/** First four positive zeros of J_n, ascending, computed at module load. */
function computeZeros(): number[][] {
  const rows: number[][] = [];
  for (let n = 0; n <= MAX_ORDER; n++) {
    const row: number[] = [];
    let previousX = 0;
    // J_n(0)=0 for n>0 is the trivial center, not a positive zero.
    let previousValue = 0;
    for (let x = SCAN_STEP; x <= SCAN_LIMIT + SCAN_STEP / 2 && row.length < RADIAL_ORDERS;
      x += SCAN_STEP) {
      const value = besselJ(n, x);
      if (value === 0) {
        row.push(x);
      } else if (previousValue !== 0 && (previousValue < 0) !== (value < 0)) {
        row.push(bisectZero(n, previousX, x));
      }
      previousX = x;
      previousValue = value;
    }
    if (row.length < RADIAL_ORDERS) {
      throw new RangeError(`Could not locate ${RADIAL_ORDERS} zeros of J_${n} below x=${SCAN_LIMIT}`);
    }
    rows.push(row);
  }
  return rows;
}

const COMPUTED_ZEROS = computeZeros();

export const MODES: Mode[] = Array.from({ length: ORDER_COUNT * RADIAL_ORDERS }, (_, index) => {
  const n = Math.floor(index / RADIAL_ORDERS);
  const m = index % RADIAL_ORDERS + 1;
  const root = PUBLISHED[n]?.[m - 1] ?? COMPUTED_ZEROS[n]![m - 1]!;
  return { n, m, root, frequency: 110 * root / J01, index };
});

export function getMode(n: number, m: number): Mode {
  if (!Number.isInteger(n) || !Number.isInteger(m)
    || n < 0 || n > MAX_ORDER || m < 1 || m > RADIAL_ORDERS) {
    throw new RangeError(`Mode requires integer n in [0,${MAX_ORDER}] and m in [1,${RADIAL_ORDERS}]`);
  }
  return MODES[n * RADIAL_ORDERS + (m - 1)]!;
}

/** Closest in absolute Hz; exact ties prefer the lower frequency. */
export function nearestMode(frequency: number): Mode {
  let nearest = MODES[0]!;
  if (!Number.isFinite(frequency)) return nearest;
  let distance = Math.abs(frequency - nearest.frequency);
  for (const mode of MODES) {
    const nextDistance = Math.abs(frequency - mode.frequency);
    if (nextDistance < distance || (nextDistance === distance && mode.frequency < nearest.frequency)) {
      nearest = mode;
      distance = nextDistance;
    }
  }
  return nearest;
}

// For n>0 the first positive maximum is the global absolute maximum of J_n;
// all four radial orders contain it. Solve J'_n=(J_(n-1)-J_(n+1))/2=0 between
// n and j_(n,1). This normalizes the continuous function, not a sampled texture.
const RADIAL_MAXIMA = COMPUTED_ZEROS.map((zeros, n) => {
  if (n === 0) return 1;
  let low = n;
  let high = zeros[0]!;
  for (let step = 0; step < 50; step++) {
    const middle = (low + high) / 2;
    const derivative = (besselJ(n - 1, middle) - besselJ(n + 1, middle)) / 2;
    if (derivative > 0) low = middle;
    else high = middle;
  }
  return besselJ(n, (low + high) / 2);
});

/** Signed J_n(j_(n,m)*r), normalized to maximum absolute amplitude 1. */
export function radialProfile(mode: Mode, r: number): number {
  if (!Number.isFinite(r) || r < 0 || r >= 1) return 0;
  if (r === 0) return mode.n === 0 ? 1 : 0;
  return besselJ(mode.n, mode.root * r) / RADIAL_MAXIMA[mode.n]!;
}

/** Unscaled membrane eigenfunction J_n(root*r)*cos(n*theta) on the unit disk. */
export function modeValue(mode: Mode, x: number, y: number): number {
  const r = Math.hypot(x, y);
  if (!Number.isFinite(r) || r >= 1) return 0;
  if (r === 0) return mode.n === 0 ? 1 : 0;
  return besselJ(mode.n, mode.root * r) * Math.cos(mode.n * Math.atan2(y, x));
}

/** Texels span r=0..1 inclusively; red is signed amplitude, G/B=0, alpha=1. */
export function createRadialTable(size = 512): { data: Float32Array; width: number; height: number } {
  if (!Number.isInteger(size) || size < 2) {
    throw new RangeError('Radial table width must be an integer of at least 2');
  }
  const data = new Float32Array(size * MODES.length * 4);
  for (const mode of MODES) {
    for (let column = 0; column < size; column++) {
      const offset = (mode.index * size + column) * 4;
      data[offset] = radialProfile(mode, column / (size - 1));
      data[offset + 3] = 1;
    }
  }
  return { data, width: size, height: MODES.length };
}

/** Mix mode rows into ORDER_COUNT angular-order RGBA rows using caller-owned buffers. */
export function mixRadialProfiles(
  table: { data: Float32Array; width: number; height: number },
  weights: Float32Array,
  out: Float32Array,
  activeOrders: Float32Array,
): void {
  for (let n = 0; n < ORDER_COUNT; n++) {
    let orderWeight = 0;
    for (let m = 0; m < RADIAL_ORDERS; m++) orderWeight += weights[n * RADIAL_ORDERS + m]!;
    activeOrders[n] = orderWeight;
    for (let column = 0; column < table.width; column++) {
      let radial = 0;
      for (let m = 0; m < RADIAL_ORDERS; m++) {
        const index = n * RADIAL_ORDERS + m;
        radial += weights[index]! * table.data[(index * table.width + column) * 4]!;
      }
      const offset = (n * table.width + column) * 4;
      out[offset] = radial;
      out[offset + 1] = 0;
      out[offset + 2] = 0;
      out[offset + 3] = 1;
    }
  }
}

/**
 * out = primary*(1-strength) + strength * normalized(components), in place.
 * Ignores non-finite or negative component weights and clamps strength to 0..1.
 */
export function blendModeWeights(
  out: Float32Array,
  primary: Float32Array,
  components: { mode: Mode; weight: number }[],
  strength: number,
): void {
  const mix = Number.isFinite(strength) ? (strength < 0 ? 0 : strength > 1 ? 1 : strength) : 0;
  let total = 0;
  for (let i = 0; i < components.length; i++) {
    const weight = components[i]!.weight;
    if (Number.isFinite(weight) && weight > 0) total += weight;
  }
  const keep = 1 - mix;
  for (let index = 0; index < out.length; index++) out[index] = primary[index]! * keep;
  if (total <= 0) return;
  const scale = mix / total;
  for (let i = 0; i < components.length; i++) {
    const component = components[i]!;
    const weight = component.weight;
    if (!Number.isFinite(weight) || weight <= 0) continue;
    out[component.mode.index] = out[component.mode.index]! + weight * scale;
  }
}

// How long a new peak must stay stable before the mode switches (dwell) and how
// long the old mode fades out (crossfade). The slow pair keeps sweep previews
// calm; the fast pair lets music follow transients.
export const TRACKER_TIMING = {
  slow: { dwell: 0.6, crossfade: 0.9 },
  normal: { dwell: 0.4, crossfade: 0.6 },
  fast: { dwell: 0.15, crossfade: 0.25 },
} as const;
export type TrackerTiming = { dwell: number; crossfade: number };
// Require an improvement of 5% of the pair's frequency separation. This gives
// a 2.5%-of-separation deadband on either side of their nearest-mode boundary.
const HYSTERESIS = 0.05;
const TIME_EPSILON = 1e-12;

function sameMode(a: Mode, b: Mode): boolean {
  return a.n === b.n && a.m === b.m;
}

export class ModeTracker {
  current: Mode;
  previous: Mode;
  mix = 1;
  readonly weights = new Float32Array(MODES.length);
  private readonly originWeights = new Float32Array(MODES.length);
  private pending: Mode | undefined;
  private pendingSeconds = 0;
  private dwell: number = TRACKER_TIMING.normal.dwell;
  private crossfade: number = TRACKER_TIMING.normal.crossfade;

  constructor(initial: Mode) {
    this.current = initial;
    this.previous = initial;
    this.weights[initial.index] = 1;
    this.originWeights.set(this.weights);
  }

  /** Response-speed presets trade stability for how quickly music retargets. */
  setTiming(timing: TrackerTiming): void {
    if (Number.isFinite(timing.dwell) && timing.dwell >= 0) this.dwell = timing.dwell;
    if (Number.isFinite(timing.crossfade) && timing.crossfade > 0) this.crossfade = timing.crossfade;
  }

  /** dt is seconds. Silence clears pending selection but lets a fade finish. */
  update(frequency: number, dt: number, locked?: Mode): void {
    const elapsed = Number.isFinite(dt) && dt > 0 ? dt : 0;
    this.mix = Math.min(1, this.mix + elapsed / this.crossfade);
    if (this.mix >= 1 - TIME_EPSILON) this.mix = 1;
    for (let index = 0; index < this.weights.length; index++) {
      this.weights[index] = this.originWeights[index]! * (1 - this.mix)
        + (index === this.current.index ? this.mix : 0);
    }

    // Manual selection takes precedence over silence, dwell and active fades.
    if (locked) {
      this.clearPending();
      if (!sameMode(locked, this.current)) this.transitionTo(locked);
      return;
    }
    if (!Number.isFinite(frequency) || frequency <= 0) {
      this.clearPending();
      return;
    }

    const candidate = nearestMode(frequency);
    const improvement = Math.abs(frequency - this.current.frequency) - Math.abs(frequency - candidate.frequency);
    const margin = HYSTERESIS * Math.abs(candidate.frequency - this.current.frequency);
    if (sameMode(candidate, this.current) || improvement <= margin) {
      this.clearPending();
      return;
    }

    if (!this.pending || !sameMode(candidate, this.pending)) {
      this.pending = candidate;
      this.pendingSeconds = 0;
    }
    this.pendingSeconds += elapsed;
    // Automatic fades finish before retargeting; explicit user edits may interrupt them.
    if (this.pendingSeconds + TIME_EPSILON >= this.dwell && this.mix === 1) {
      this.transitionTo(candidate);
      this.clearPending();
    }
  }

  private clearPending(): void {
    this.pending = undefined;
    this.pendingSeconds = 0;
  }

  private transitionTo(mode: Mode): void {
    // A lock may interrupt a fade: retain every contribution, not just its endpoint.
    this.originWeights.set(this.weights);
    this.previous = this.current;
    this.current = mode;
    this.mix = 0;
  }
}

export interface FieldSample {
  value: number;
  dx: number;
  dz: number;
}

/** Signed relative membrane amplitude and in-plane gradient at a dish point. */
export function fieldAt(weights: Float32Array, x: number, z: number): FieldSample | null {
  if (!Number.isFinite(x) || !Number.isFinite(z)) return null;
  if (Math.hypot(x, z) > MEMBRANE_RADIUS) return null;
  const evaluate = (px: number, pz: number): number => {
    let radius = Math.hypot(px, pz) / MEMBRANE_RADIUS;
    let theta = Math.atan2(pz, px);
    if (radius > 1) {
      const scale = 1 / radius;
      px *= scale; pz *= scale;
      radius = 1;
      theta = Math.atan2(pz, px);
    }
    let value = 0;
    for (let index = 0; index < weights.length; index++) {
      const weight = weights[index]!;
      if (weight === 0) continue;
      const mode = MODES[index]!;
      value += weight * radialProfile(mode, radius) * Math.cos(mode.n * theta);
    }
    return value;
  };
  const e = 0.015;
  return {
    value: evaluate(x, z),
    dx: (evaluate(x + e, z) - evaluate(x - e, z)) / (2 * e),
    dz: (evaluate(x, z + e) - evaluate(x, z - e)) / (2 * e),
  };
}
