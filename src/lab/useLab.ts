import { useCallback, useEffect, useRef, useState } from 'react';
import { AudioEngine } from './audio';
import { fieldAt, getMode, nearestMode, ModeTracker, createRadialTable, blendModeWeights, MODES, TRACKER_TIMING } from './modes';
import { detuneInto, detuneMixAmount } from './detune';
import { SWEEP_LOW_HZ, SWEEP_SECONDS, sweepFrequency } from './sweep';
import { AcousticScene } from './scene';
import { HudPainter } from './hud';
import { DEFAULT_SETTINGS, MAX_FREQUENCY } from './types';
import type { AudioSource, LabFrame, LabSettings, Medium, WaveSpeed, Waveform } from './types';

// Harmonic content above the fundamental also excites nearby membrane modes.
const HARMONICS: Record<Waveform, [number, number][]> = {
  sine: [[1, 1]],
  triangle: [[1, 1], [3, 0.4], [5, 0.2]],
  square: [[1, 1], [3, 0.6], [5, 0.35]],
  sawtooth: [[1, 1], [2, 0.55], [3, 0.3]],
};

const silentAudio = {
  bins: new Float32Array(4096).fill(-120), waveform: new Float32Array(4096), sampleRate: 48000, fftSize: 8192,
  peaks: [], rms: 0, bass: 0, mid: 0, high: 0, energy: 0, gain: 1, active: false, brightness: 0.5,
};
// Display-weight smoothing after a retarget: quicker modes morph faster.
const RESPONSE_SMOOTHING = { slow: 0.28, normal: 0.16, fast: 0.06 } as const;
const initialMode = nearestMode(DEFAULT_SETTINGS.frequency);
const initialFrame: LabFrame = { audio: silentAudio, mode: initialMode, previousMode: initialMode, mix: 1, weights: new ModeTracker(initialMode).weights.slice(), fps: 0, particleCount: 30976, elapsed: 0, toneFrequency: DEFAULT_SETTINGS.frequency };

export function useLab() {
  const [settings, setSettings] = useState<LabSettings>({ ...DEFAULT_SETTINGS });
  const settingsRef = useRef(settings);
  const [frame, setFrame] = useState(initialFrame);
  const [error, setError] = useState('');
  const [renderError, setRenderError] = useState('');
  const [busy, setBusy] = useState(false);
  const [ready, setReady] = useState(false);
  const [fileName, setFileName] = useState('');
  const [transport, setTransport] = useState({ position: 0, duration: 0 });
  const [waveSpeed, setWaveSpeedState] = useState<WaveSpeed>('slow');
  const waveSpeedRef = useRef<WaveSpeed>('slow');
  const sweepSeconds = useRef(0);
  const sweepDirection = useRef(1);
  const sweepHzRef = useRef(0);
  const frameRef = useRef(initialFrame);
  const mirror = useRef<((canvas: HTMLCanvasElement) => void) | null>(null);
  const host = useRef<HTMLDivElement>(null);
  const spectrum = useRef<HTMLCanvasElement>(null);
  const node = useRef<HTMLCanvasElement>(null);
  const wave = useRef<HTMLCanvasElement>(null);
  const scene = useRef<AcousticScene | null>(null);
  const audio = useRef<AudioEngine | null>(null);
  const actionLock = useRef(false);
  const actionVersion = useRef(0);
  const alive = useRef(false);

  const patch = useCallback((next: Partial<LabSettings>) => {
    const value = { ...settingsRef.current, ...next };
    settingsRef.current = value;
    setSettings(value);
    if (next.frequency !== undefined) audio.current?.setFrequency(next.frequency);
    if (next.waveform !== undefined) audio.current?.setWaveform(next.waveform);
    if (next.volume !== undefined) audio.current?.setVolume(next.volume);
    if (next.quality) scene.current?.setQuality(next.quality);
  }, []);

  useEffect(() => {
    alive.current = true;
    const engine = new AudioEngine();
    audio.current = engine;
    const tracker = new ModeTracker(initialMode);
    let renderer: AcousticScene | null = null;
    try {
      renderer = new AcousticScene(host.current!, settingsRef.current.quality, initialMode);
      scene.current = renderer;
      renderer.renderer.domElement.setAttribute('aria-label', '可拖动旋转、滚轮缩放的三维共振器皿');
      renderer.renderer.domElement.setAttribute('role', 'img');
      setReady(true);
    } catch (e) {
      setRenderError(e instanceof Error ? e.message : '三维渲染不可用，请尝试启用浏览器硬件加速。');
    }
    const hud = new HudPainter(spectrum.current!, node.current!, wave.current!, createRadialTable());
    let last = performance.now(), lastUi = 0, elapsed = 0, lastHud = 0, raf = 0, fps = 60;
    let modeKey = '';
    let previewTransition = false;
    const renderWeights = new Float32Array(MODES.length);
    const targetWeights = new Float32Array(MODES.length);
    const toneWeights = new Float32Array(MODES.length);
    const components = [{ mode: initialMode, weight: 0 }, { mode: initialMode, weight: 0 }, { mode: initialMode, weight: 0 }];
    const mixedWeights = (config: LabSettings, trackerWeights: Float32Array, peaks: readonly { frequency: number }[], advance: number, toneHz: number) => {
      let strength = 0;
      components[0].weight = components[1].weight = components[2].weight = 0;
      if (config.source === 'tone' && config.autoMode) {
        detuneInto(toneWeights, toneHz);
        const series = HARMONICS[config.waveform];
        if (series.length > 1) {
          let slot = 0;
          for (const [multiple, weight] of series) {
            const hz = toneHz * multiple;
            if (slot < 3 && hz <= MAX_FREQUENCY) { components[slot].mode = nearestMode(hz); components[slot].weight = weight; slot++; }
          }
          strength = config.waveform === 'triangle' ? 0.38 : 0.55;
        }
        blendModeWeights(targetWeights, toneWeights, components, strength);
      } else {
        if (peaks.length > 1) {
          for (let i = 0; i < Math.min(3, peaks.length); i++) {
            components[i].mode = nearestMode(peaks[i].frequency);
            components[i].weight = i === 0 ? 1 : 0.45;
          }
          strength = 0.32;
        }
        blendModeWeights(targetWeights, trackerWeights, components, strength);
      }
      if (advance > 0) {
        const alpha = 1 - Math.exp(-advance / RESPONSE_SMOOTHING[config.response]);
        for (let i = 0; i < renderWeights.length; i++) renderWeights[i] += (targetWeights[i] - renderWeights[i]) * alpha;
      } else {
        renderWeights.set(targetWeights);
      }
      return renderWeights;
    };
    const loop = (now: number) => {
      if (!alive.current) return;
      const rawDt = Math.max(0.001, (now - last) / 1000);
      const dt = Math.min(0.05, rawDt);
      last = now;
      const config = settingsRef.current;
      const playing = engine.playing && config.running && !document.hidden;
      if (playing) elapsed += dt;
      fps += (1 / rawDt - fps) * 0.05;
      const signal = engine.read(dt, config.autoGain, config.sensitivity);
      let toneFrequency = config.frequency;
      if (config.source === 'tone' && config.sweep) {
        if (playing) {
          sweepSeconds.current += sweepDirection.current * dt;
          if (sweepSeconds.current >= SWEEP_SECONDS) { sweepSeconds.current = SWEEP_SECONDS; sweepDirection.current = -1; }
          else if (sweepSeconds.current <= 0) { sweepSeconds.current = 0; sweepDirection.current = 1; }
        }
        toneFrequency = sweepFrequency(sweepSeconds.current / SWEEP_SECONDS);
        sweepHzRef.current = toneFrequency;
        if (playing) engine.setFrequency(toneFrequency);
      }
      const frequency = config.source === 'tone' ? toneFrequency : signal.peaks[0]?.frequency ?? 0;
      const nextModeKey = `${config.source}/${config.frequency}/${config.autoMode}/${config.n}/${config.m}`;
      const selected = !config.autoMode ? getMode(config.n, config.m)
        : config.source === 'tone' ? nearestMode(toneFrequency) : undefined;
      if (!playing && modeKey !== nextModeKey && selected) previewTransition = true;
      const advance = !document.hidden && (playing || previewTransition) ? dt : 0;
      tracker.setTiming(TRACKER_TIMING[config.response]);
      tracker.update(frequency, advance, selected);
      if (playing || tracker.mix === 1) previewTransition = false;
      modeKey = nextModeKey;
      const next: LabFrame = {
        audio: signal, mode: tracker.current, previousMode: tracker.previous,
        mix: config.source === 'tone' && config.autoMode ? 1 - detuneMixAmount(toneFrequency) : tracker.mix,
        weights: mixedWeights(config, tracker.weights, signal.peaks, advance, toneFrequency),
        fps: Math.round(fps), particleCount: renderer?.particleCount ?? 0, elapsed, toneFrequency,
      };
      frameRef.current = next;
      if (!document.hidden) {
        try { renderer?.update(playing ? dt : 0, config, next); }
        catch (e) {
          setRenderError(e instanceof Error ? e.message : '渲染已停止。请重新加载页面。');
          renderer?.dispose(); renderer = null; scene.current = null; setReady(false);
        }
        if (renderer && mirror.current) {
          try { mirror.current(renderer.renderer.domElement); } catch { /* an overlay failure must not stop the loop */ }
        }
        if (now - lastHud >= 1000 / 30 - 0.5) { hud.paint(next, waveSpeedRef.current); lastHud = now; }
      }
      if (now - lastUi > 120) {
        setFrame(next);
        setTransport({ position: engine.position, duration: engine.duration });
        if (config.running && !engine.playing && !actionLock.current) patch({ running: false });
        lastUi = now;
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => {
      alive.current = false;
      ++actionVersion.current;
      cancelAnimationFrame(raf);
      renderer?.dispose(); scene.current = null;
      engine.dispose(); audio.current = null;
    };
  }, [patch]);

  const action = useCallback(async (fn: (engine: AudioEngine, current: () => boolean) => Promise<void>) => {
    if (actionLock.current || !audio.current) return;
    const version = ++actionVersion.current;
    const current = () => alive.current && actionVersion.current === version;
    actionLock.current = true; setBusy(true); setError('');
    try { await fn(audio.current, current); }
    catch (e) {
      if (current()) {
        const message = e instanceof Error ? e.message : '';
        const name = e instanceof Error ? e.name : '';
        setError(name === 'NotAllowedError' ? (settingsRef.current.source === 'system'
          ? '屏幕共享被拒绝或取消了：重试时请在弹窗里选择“整个屏幕”并勾选“分享系统音频”；若从未出现弹窗，请换用桌面版 Chrome/Edge 或在浏览器标签页中打开本站。'
          : '麦克风权限未获允许，请在浏览器权限设置中允许后重试。')
          : name === 'NotFoundError' ? '未找到可用的麦克风，请连接输入设备后重试。'
          : name === 'NotReadableError' ? '麦克风当前不可用，可能被其他应用占用。'
          : name === 'EncodingError' ? '无法解码这个音频文件，请换用有效的 MP3、WAV 或 OGG 文件。'
          : message.includes('80 MiB') ? '文件超过 80 MB，请选择较小的音频文件。'
          : message.includes('empty') ? '这个文件为空，请重新选择音频文件。'
          : message.includes('Choose an audio') ? '请先选择一个本地音频文件。'
          : message.includes('Microphone capture') ? '此浏览器不支持麦克风输入，或当前页面不是安全连接。'
          : message.includes('embedded preview') || message.includes('blocked by the embedding')
            ? '当前在应用内嵌预览里，浏览器不允许分享屏幕声音：请在新标签页打开本站后重试。'
          : message.includes('No system audio') ? '没有捕获到系统声音：请在分享窗口选择“整个屏幕”并勾选“分享系统音频”。'
          : message.includes('System audio capture') ? '系统声音捕获需要桌面版 Chrome/Edge，且页面需为安全连接（手机浏览器暂不支持）。'
          : message.includes('test track') ? '内置测试音轨加载失败，请检查网络后重试。'
          : message.includes('Web Audio') ? '此浏览器不支持 Web Audio，请使用近期版本的 Chrome、Edge 或 Safari。'
          : message || '音频无法启动，请检查权限或更换文件。');
        patch({ running: audio.current?.playing ?? false });
      }
    } finally {
      if (current()) { actionLock.current = false; setBusy(false); }
    }
  }, [patch]);

  const setMirror = useCallback((fn: ((canvas: HTMLCanvasElement) => void) | null) => { mirror.current = fn; }, []);

  const recordScene = useCallback(async (seconds = 15): Promise<Blob> => {
    const renderer = scene.current;
    const engine = audio.current;
    if (!renderer || !engine) throw new Error('三维视场尚未就绪。');
    if (typeof MediaRecorder === 'undefined') throw new Error('当前浏览器不支持视频录制。');
    const canvas = renderer.renderer.domElement;
    const capture = canvas.captureStream?.(30);
    if (!capture) throw new Error('当前浏览器不支持画布录制。');
    const audioTrack = engine.recordingStream()?.getAudioTracks()[0];
    const stream = new MediaStream([...capture.getVideoTracks(), ...(audioTrack ? [audioTrack] : [])]);
    const mime = ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm']
      .find(type => MediaRecorder.isTypeSupported(type));
    if (!mime) {
      capture.getVideoTracks().forEach(track => track.stop());
      throw new Error('当前浏览器不支持 WebM 录制。');
    }
    const recorder = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 6_000_000 });
    const chunks: Blob[] = [];
    recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
    const stopped = new Promise<void>(resolve => { recorder.onstop = () => resolve(); });
    recorder.start(200);
    await new Promise(resolve => setTimeout(resolve, seconds * 1000));
    if (recorder.state !== 'inactive') recorder.stop();
    await stopped;
    capture.getVideoTracks().forEach(track => track.stop());
    return new Blob(chunks, { type: 'video/webm' });
  }, []);

  const probe = useCallback((clientX: number, clientY: number) => {
    const renderer = scene.current;
    const point = renderer?.pick(clientX, clientY);
    if (!renderer || !point) return null;
    const sample = fieldAt(frameRef.current.weights, point.x, point.z);
    if (!sample) return null;
    return { value: sample.value, angle: renderer.probeDirection(point.x, point.z, sample.dx, sample.dz) };
  }, []);

  const cancelRequest = useCallback(() => {
    ++actionVersion.current;
    actionLock.current = false;
    void audio.current?.pause();
    setBusy(false);
    setError('');
    patch({ running: false });
  }, [patch]);

  const toggle = useCallback(() => action(async (engine, current) => {
    if (engine.playing) { await engine.pause(); patch({ running: false }); }
    else {
      engine.setVolume(settingsRef.current.volume);
      engine.setWaveform(settingsRef.current.waveform);
      await engine.start(settingsRef.current.source, settingsRef.current.frequency);
      if (current()) patch({ running: engine.playing });
    }
  }), [action, patch]);

  const toggleSweep = useCallback(() => action(async (engine, current) => {
    if (settingsRef.current.sweep) {
      const hz = sweepHzRef.current;
      patch({ sweep: false, ...(hz > 0 ? { frequency: Math.round(hz * 100) / 100 } : {}) });
      return;
    }
    sweepSeconds.current = 0;
    sweepDirection.current = 1;
    sweepHzRef.current = SWEEP_LOW_HZ;
    patch({ sweep: true, source: 'tone', autoMode: true });
    if (!engine.playing || engine.source !== 'tone') {
      engine.setVolume(settingsRef.current.volume);
      engine.setWaveform(settingsRef.current.waveform);
      await engine.start('tone', SWEEP_LOW_HZ);
      if (current()) patch({ running: engine.playing });
    }
  }), [action, patch]);

  const selectSource = useCallback((source: AudioSource) => action(async engine => {
    engine.selectSource(source);
    if (alive.current) patch({ source, running: false, sweep: false });
  }), [action, patch]);

  const loadFile = useCallback((file: File) => action(async (engine, current) => {
    await engine.loadFile(file);
    if (!current()) return;
    engine.selectSource('file');
    setFileName(file.name); patch({ source: 'file', running: false, sweep: false });
  }), [action, patch]);

  const loadTestTrack = useCallback((url: string, name: string) => action(async (engine, current) => {
    let blob: Blob;
    try {
      const response = await fetch(url);
      if (!response.ok) throw new Error('test track unavailable');
      blob = await response.blob();
    } catch { throw new Error('test track unavailable'); }
    await engine.loadFile(new File([blob], name, { type: 'audio/mpeg' }));
    if (!current()) return;
    engine.selectSource('file');
    engine.setVolume(settingsRef.current.volume);
    await engine.start('file', settingsRef.current.frequency);
    if (current()) { setFileName(name); patch({ source: 'file', running: engine.playing, sweep: false }); }
  }), [action, patch]);

  const preset = useCallback((medium: Medium, n: number, m: number, amplitude: number) => action(async (engine, current) => {
    const wasPlaying = engine.playing;
    const continuingTone = wasPlaying && engine.source === 'tone';
    if (!continuingTone) await engine.pause();
    if (!current()) return;
    const mode = getMode(n, m);
    const exact = Number(mode.frequency.toFixed(2));
    patch({ medium, n, m, waveform: 'sine', frequency: exact, amplitude, source: 'tone', autoMode: true, sweep: false, running: continuingTone });
    if (wasPlaying && !continuingTone) { await engine.start('tone', exact); if (current()) patch({ running: engine.playing }); }
  }), [action, patch]);

  return { settings, frame, error, renderError, busy, ready, fileName, transport, waveSpeed, setWaveSpeed: (value: WaveSpeed) => { waveSpeedRef.current = value; setWaveSpeedState(value); }, host, spectrum, node, wave, patch, toggle, toggleSweep,
    selectSource, loadFile, loadTestTrack, preset, cancelRequest, seek: (value: number) => {
      const engine = audio.current;
      if (!engine) return;
      engine.seek(value);
      setTransport({ position: engine.position, duration: engine.duration });
      patch({ running: engine.playing });
    },
    resetView: () => scene.current?.resetView(), topView: () => scene.current?.topView(),
    setPresentation: (on: boolean) => scene.current?.setPresentation(on), probe, recordScene, setMirror,
    resetPattern: (mode?: Parameters<AcousticScene['resetPattern']>[0]) => scene.current?.resetPattern(mode),
    restorePattern: () => {
      void preset('sand', 3, 2, 0.6);
      scene.current?.resetPattern(getMode(3, 2));
    },
  };
}
