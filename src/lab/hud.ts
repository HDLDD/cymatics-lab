import type { LabFrame, Mode, WaveSpeed } from './types';
import { MODES } from './modes';

export const BUCKET_MIN_HZ = 20;

export function logarithmicBuckets(bins: Float32Array, sampleRate: number, fftSize: number, count: number, maxHzHint = 20000) {
  const bars = new Float32Array(count);
  const maxHz = Math.min(maxHzHint, sampleRate / 2);
  for (let i = 0; i < count; i++) {
    const low = Math.max(1, Math.floor(BUCKET_MIN_HZ * (maxHz / BUCKET_MIN_HZ) ** (i / count) * fftSize / sampleRate));
    const high = Math.min(bins.length, Math.max(low + 1, Math.ceil(BUCKET_MIN_HZ * (maxHz / BUCKET_MIN_HZ) ** ((i + 1) / count) * fftSize / sampleRate)));
    let peak = -120;
    for (let k = low; k < high; k++) if (Number.isFinite(bins[k])) peak = Math.max(peak, bins[k]);
    bars[i] = Math.min(1, Math.max(0, (peak + 96) / 96));
  }
  return bars;
}

/** Angle on the compass ring: -π/2 at minHz, then clockwise on a log axis. */
export function polarAngle(frequency: number, maxHz = 2000): number {
  const ratio = Math.log(Math.max(BUCKET_MIN_HZ, frequency) / BUCKET_MIN_HZ) / Math.log(maxHz / BUCKET_MIN_HZ);
  return -Math.PI / 2 + Math.min(1, Math.max(0, ratio)) * Math.PI * 2;
}

export function formatTime(seconds: number) {
  const t = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0;
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
}

export interface RadialTable { data: Float32Array; width: number; height: number }

function radial(table: RadialTable, index: number, r: number) {
  const pos = Math.min(1, r) * (table.width - 1);
  const lo = Math.floor(pos);
  const hi = Math.min(table.width - 1, lo + 1);
  const start = index * table.width;
  return table.data[(start + lo) * 4] * (1 - pos + lo) + table.data[(start + hi) * 4] * (pos - lo);
}

const MODE_COUNT = MODES.length;

interface ModeCache {
  width: number;
  height: number;
  scale: number;
  image: ImageData;
  count: number;
  offsets: Uint32Array;
  radius: Float64Array;
  theta: Float64Array;
  edge: Float64Array;
  field: Float64Array;
  basis: (Float64Array | undefined)[];
  tableData?: Float32Array;
  tableWidth?: number;
  tableHeight?: number;
}

const modeCaches = new WeakMap<HTMLCanvasElement, ModeCache>();

function geometry(canvas: HTMLCanvasElement, ctx: CanvasRenderingContext2D, scale: number): ModeCache {
  const cached = modeCaches.get(canvas);
  if (cached && cached.width === canvas.width && cached.height === canvas.height && cached.scale === scale) return cached;
  const size = canvas.width;
  const length = size * size;
  const cache: ModeCache = {
    width: size, height: canvas.height, scale, image: ctx.createImageData(size, size), count: 0,
    offsets: new Uint32Array(length), radius: new Float64Array(length),
    theta: new Float64Array(length), edge: new Float64Array(length),
    field: new Float64Array(length), basis: new Array(MODE_COUNT),
  };
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = (x + 0.5 - size / 2) / (size * scale);
      const v = (y + 0.5 - size / 2) / (size * scale);
      const r = Math.hypot(u, v);
      if (r > 1) continue;
      const i = cache.count++;
      cache.offsets[i] = (y * size + x) * 4;
      cache.radius[i] = r;
      cache.theta[i] = Math.atan2(v, u);
      cache.edge[i] = Math.min(1, (1 - r) * 100);
      cache.image.data[cache.offsets[i] + 3] = 255;
    }
  }
  modeCaches.set(canvas, cache);
  return cache;
}

export function drawMode(canvas: HTMLCanvasElement, table: RadialTable, mode: Mode): void {
  const weights = new Float32Array(MODE_COUNT);
  weights[mode.index] = 1;
  drawWeightedMode(canvas, table, weights);
}

export function drawWeightedMode(canvas: HTMLCanvasElement, table: RadialTable, weights: Float32Array, fieldScale = 0.46): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const cache = geometry(canvas, ctx, fieldScale);
  if (cache.tableData !== table.data || cache.tableWidth !== table.width || cache.tableHeight !== table.height) {
    cache.basis.fill(undefined);
    cache.tableData = table.data;
    cache.tableWidth = table.width;
    cache.tableHeight = table.height;
  }
  const { field, count, image, offsets, edge } = cache;
  field.fill(0, 0, count);
  for (let index = 0; index < MODE_COUNT; index++) {
    const weight = weights[index];
    if (weight === 0) continue;
    let basis = cache.basis[index];
    if (!basis) {
      basis = new Float64Array(count);
      const n = MODES[index]!.n;
      for (let i = 0; i < count; i++) {
        basis[i] = radial(table, index, cache.radius[i]) * Math.cos(n * cache.theta[i]);
      }
      cache.basis[index] = basis;
    }
    for (let i = 0; i < count; i++) field[i] += weight * basis[i];
  }
  // Mix signed amplitudes first: coloring individual modes would lose cancellation nodes.
  for (let i = 0; i < count; i++) {
    const line = Math.exp(-Math.abs(field[i]) * 48);
    const k = offsets[i];
    image.data[k] = (22 + line * 216) * edge[i];
    image.data[k + 1] = (28 + line * 164) * edge[i];
    image.data[k + 2] = (28 + line * 112) * edge[i];
  }
  ctx.putImageData(image, 0, 0);
}

export class HudPainter {
  private spectrum: HTMLCanvasElement;
  private node: HTMLCanvasElement;
  private wave: HTMLCanvasElement;
  private table: RadialTable;
  private lastWeights = new Float32Array(MODE_COUNT).fill(NaN);
  private lastNodeWidth = -1;
  private lastNodeHeight = -1;
  private color = '#e9a56f';
  private colorRgb: [number, number, number] = [233, 165, 111];
  private brightness = -1;
  private lastWaveAt = 0;

  constructor(spectrum: HTMLCanvasElement, node: HTMLCanvasElement, wave: HTMLCanvasElement, table: RadialTable) {
    this.spectrum = spectrum;
    this.node = node;
    this.wave = wave;
    this.table = table;
  }

  /** Dish field, spectrum ring, mode ticks and peak dots share one compass canvas. */
  private paintCompass(frame: LabFrame) {
    const canvas = this.node;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const size = canvas.width;
    if (!size) return;
    const cx = size / 2, cy = size / 2;
    const inner = size * 0.318;
    const outer = size * 0.46;
    const tau = Math.PI * 2;
    // Clip-clear the annulus so ring strokes redraw without touching the field.
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, outer, 0, tau);
    ctx.arc(cx, cy, inner, 0, tau, true);
    ctx.clip();
    ctx.clearRect(0, 0, size, size);
    ctx.fillStyle = 'rgba(13,18,17,0.72)';
    ctx.fillRect(0, 0, size, size);
    ctx.restore();
    ctx.save();
    ctx.strokeStyle = '#2c3832';
    ctx.lineWidth = Math.max(1, size * 0.002);
    ctx.beginPath(); ctx.arc(cx, cy, inner, 0, tau); ctx.stroke();
    const bars = logarithmicBuckets(frame.audio.bins, frame.audio.sampleRate, frame.audio.fftSize, 72, 2000);
    const r0 = inner + 2;
    const span = outer - r0 - Math.max(2, size * 0.008);
    ctx.strokeStyle = this.color;
    ctx.lineWidth = Math.max(1, size * 0.0035);
    for (let i = 0; i < bars.length; i++) {
      const energy = bars[i];
      const angle = -Math.PI / 2 + (i + 0.5) / bars.length * tau;
      ctx.globalAlpha = 0.28 + energy * 0.62;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(angle) * r0, cy + Math.sin(angle) * r0);
      ctx.lineTo(cx + Math.cos(angle) * (r0 + 1 + energy * span), cy + Math.sin(angle) * (r0 + 1 + energy * span));
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
    for (const mode of MODES) {
      const angle = polarAngle(mode.frequency, 2000);
      const active = mode.index === frame.mode.index;
      ctx.strokeStyle = active ? this.color : '#4a564f';
      ctx.lineWidth = active ? Math.max(1.5, size * 0.007) : Math.max(1, size * 0.002);
      const start = size * (active ? 0.296 : 0.304);
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(angle) * start, cy + Math.sin(angle) * start);
      ctx.lineTo(cx + Math.cos(angle) * inner, cy + Math.sin(angle) * inner);
      ctx.stroke();
    }
    ctx.fillStyle = '#f0e7cf';
    for (const peak of frame.audio.peaks) {
      if (!Number.isFinite(peak.frequency) || peak.frequency < BUCKET_MIN_HZ || peak.frequency > 2000) continue;
      const angle = polarAngle(peak.frequency, 2000);
      ctx.beginPath();
      ctx.arc(cx + Math.cos(angle) * (outer - size * 0.012), cy + Math.sin(angle) * (outer - size * 0.012), Math.max(1.5, size * 0.008), 0, tau);
      ctx.fill();
    }
    ctx.restore();
  }

  private paintWave(frame: LabFrame, speed: WaveSpeed) {
    const canvas = this.wave;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const now = performance.now();
    const interval = speed === 'slow' ? 160 : speed === 'mid' ? 70 : 0;
    if (interval && now - this.lastWaveAt < interval) return;
    this.lastWaveAt = now;
    const rect = canvas.getBoundingClientRect();
    const dpr = Math.min(devicePixelRatio, 1.5);
    const width = Math.round(rect.width * dpr);
    const height = Math.round(rect.height * dpr);
    if (!width || !height) return;
    if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height; }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const w = rect.width, h = rect.height;
    ctx.clearRect(0, 0, w, h);
    ctx.strokeStyle = '#2f3831';
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(0, h / 2 + 0.5); ctx.lineTo(w, h / 2 + 0.5); ctx.stroke();
    const samples = frame.audio.waveform;
    if (!frame.audio.active || samples.length < 2) return;
    const span = Math.min(samples.length, speed === 'slow' ? 1600 : speed === 'mid' ? 3200 : samples.length);
    // Rising zero-crossing trigger keeps the trace steady instead of sliding.
    let start = 0;
    for (let i = 1; i < Math.floor(span / 2); i++) {
      if (samples[i - 1] < 0 && samples[i] >= 0) { start = i - 1; break; }
    }
    const step = Math.max(1, Math.floor(span / Math.max(1, w)));
    const points: [number, number][] = [];
    for (let x = 0, i = start; x < w; x++, i += step) {
      const value = samples[Math.min(samples.length - 1, i)] || 0;
      points.push([x, h / 2 - Math.max(-1, Math.min(1, value)) * h * 0.44]);
    }
    const glow = ctx.createLinearGradient(0, 0, 0, h);
    glow.addColorStop(0, 'rgba(238,242,238,0.02)');
    glow.addColorStop(0.5, 'rgba(238,242,238,0.16)');
    glow.addColorStop(1, 'rgba(238,242,238,0.02)');
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.moveTo(points[0]![0], h / 2);
    for (const [x, y] of points) ctx.lineTo(x, y);
    ctx.lineTo(points[points.length - 1]![0], h / 2);
    ctx.closePath();
    ctx.fill();
    ctx.save();
    ctx.shadowColor = 'rgba(238,242,238,0.45)';
    ctx.shadowBlur = 6;
    ctx.strokeStyle = '#eef2ee';
    ctx.lineWidth = 1.7;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.beginPath();
    for (let i = 0; i < points.length; i++) {
      if (i === 0) ctx.moveTo(points[0]![0], points[0]![1]); else ctx.lineTo(points[i]![0], points[i]![1]);
    }
    ctx.stroke();
    ctx.restore();
  }

  paint(frame: LabFrame, speed: WaveSpeed = 'slow') {
    // Low-centred spectra read warm, bright ones cool; matches the 3D material grade.
    const brightness = Number.isFinite(frame.audio.brightness) ? frame.audio.brightness : 0.5;
    if (Math.abs(brightness - this.brightness) > 0.01) {
      this.brightness = brightness;
      const r = Math.round(240 + (186 - 240) * brightness);
      const g = Math.round(170 + (216 - 170) * brightness);
      const b = Math.round(105 + (236 - 105) * brightness);
      this.color = `rgb(${r} ${g} ${b})`;
      this.colorRgb = [r, g, b];
    }
    let changed = this.node.width !== this.lastNodeWidth || this.node.height !== this.lastNodeHeight;
    for (let i = 0; i < MODE_COUNT; i++) {
      if (frame.weights[i] !== this.lastWeights[i]) changed = true;
    }
    if (changed) {
      drawWeightedMode(this.node, this.table, frame.weights, 0.30);
      this.lastWeights.set(frame.weights);
      this.lastNodeWidth = this.node.width;
      this.lastNodeHeight = this.node.height;
    }
    this.paintCompass(frame);
    const canvas = this.spectrum;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const rect = canvas.getBoundingClientRect();
    const dpr = Math.min(devicePixelRatio, 1.5);
    const width = Math.round(rect.width * dpr);
    const height = Math.round(rect.height * dpr);
    if (!width || !height) return;
    if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height; }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const w = rect.width, h = rect.height;
    ctx.clearRect(0, 0, w, h);
    const left = 29, top = 6, bottom = h - 23, right = w - 8;
    const plotW = right - left, plotH = bottom - top;
    ctx.font = '10px ui-monospace, monospace';
    ctx.lineWidth = 1;
    for (const db of [0, -48, -96]) {
      const y = top + -db / 96 * plotH;
      ctx.strokeStyle = '#2a302f'; ctx.beginPath(); ctx.moveTo(left, y + 0.5); ctx.lineTo(right, y + 0.5); ctx.stroke();
      ctx.fillStyle = '#929c97'; ctx.fillText(String(db), 0, y + 4);
    }
    const maxHz = Math.min(20000, frame.audio.sampleRate / 2);
    for (const hz of [20, 100, 1000, 10000, 20000]) {
      const x = left + Math.log(hz / 20) / Math.log(maxHz / 20) * plotW;
      ctx.fillStyle = '#a3ada6'; ctx.textAlign = hz === 20000 ? 'right' : hz === 20 ? 'left' : 'center';
      ctx.fillText(hz >= 1000 ? `${hz / 1000}k` : String(hz), Math.min(x, right), h - 4);
    }
    ctx.textAlign = 'left';
    const bars = logarithmicBuckets(frame.audio.bins, frame.audio.sampleRate, frame.audio.fftSize, 112);
    const barW = plotW / bars.length;
    const lowRgb = this.colorRgb;
    const midRgb: [number, number, number] = [232, 204, 158];
    const highRgb: [number, number, number] = [172, 201, 214];
    const mix = (a: number, b: number, u: number) => Math.round(a + (b - a) * u);
    for (let i = 0; i < bars.length; i++) {
      const t = bars.length > 1 ? i / (bars.length - 1) : 0;
      const from = t < 0.5 ? lowRgb : midRgb;
      const to = t < 0.5 ? midRgb : highRgb;
      const u = t < 0.5 ? t * 2 : (t - 0.5) * 2;
      const barH = bars[i] * plotH;
      ctx.fillStyle = `rgb(${mix(from[0], to[0], u)} ${mix(from[1], to[1], u)} ${mix(from[2], to[2], u)})`;
      ctx.globalAlpha = 0.45 + bars[i] * 0.5;
      ctx.fillRect(left + i * barW, bottom - barH, Math.max(1, barW - 1.5), barH);
    }
    ctx.globalAlpha = 1;
    for (const peak of frame.audio.peaks) {
      const x = left + Math.log(peak.frequency / 20) / Math.log(maxHz / 20) * plotW;
      ctx.fillStyle = '#f0e7cf'; ctx.beginPath(); ctx.arc(x, top + 1, 2, 0, Math.PI * 2); ctx.fill();
    }
    this.paintWave(frame, speed);
  }
}
