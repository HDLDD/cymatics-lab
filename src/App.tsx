import { useCallback, useEffect, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import { AudioLines, CircleHelp, Disc3, Download, Expand, FlaskConical, Headphones, MonitorPlay, Pause, PictureInPicture2, Play, RefreshCw, SlidersHorizontal, Sparkles, Video, Volume2, X } from 'lucide-react';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { Sheet, SheetClose, SheetContent, SheetDescription, SheetTitle, SheetTrigger } from '@/components/ui/sheet';
import { Switch } from '@/components/ui/switch';
import { useLab } from './lab/useLab';
import { SignalPanel, WAVEFORMS } from './lab/SignalPanel';
import { formatFrequency } from './lab/types';
import { createRadialTable, getMode, MAX_ORDER } from './lab/modes';
import { drawMode, drawWeightedMode, formatTime } from './lab/hud';
import { openPictureInPicture } from './lab/floatWindow';
import type { Medium } from './lab/types';

const media = [
  { id: 'sand' as Medium, label: '金属细沙' },
  { id: 'water' as Medium, label: '共振液面' },
  { id: 'ferro' as Medium, label: '磁流体' },
];
const presets = [
  { name: '六瓣沙纹', n: 3, m: 2, medium: 'sand' as Medium, amplitude: 0.6 },
  { name: '同心涟漪', n: 0, m: 3, medium: 'water' as Medium, amplitude: 0.55 },
  { name: '十瓣星芒', n: 5, m: 2, medium: 'water' as Medium, amplitude: 0.8 },
  { name: '黑色棘冠', n: 4, m: 2, medium: 'ferro' as Medium, amplitude: 0.85 },
];
let thumbnailTable: ReturnType<typeof createRadialTable> | undefined;

function ModeThumbnail({ n, m }: { n: number; m: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    thumbnailTable ??= createRadialTable();
    drawMode(ref.current!, thumbnailTable, getMode(n, m));
  }, [n, m]);
  return <canvas ref={ref} width={300} height={300} className="preset-thumb" aria-hidden="true" />;
}

function RangeControl({ id, label, value, min, max, display, onChange }: {
  id: string; label: string; value: number; min: number; max: number; display: string; onChange: (value: number) => void;
}) {
  return <div className="range-control"><label htmlFor={id}>{label}<output htmlFor={id}>{display}</output></label>
    <input id={id} type="range" min={min} max={max} step={0.01} value={value} onChange={event => onChange(Number(event.target.value))}
      style={{ '--range-fill': `${(value - min) / (max - min) * 100}%` } as React.CSSProperties} />
  </div>;
}

function AdvancedControls({ lab }: { lab: ReturnType<typeof useLab> }) {
  const { settings: s, frame, patch } = lab;
  return <Sheet><SheetTrigger asChild><button className="secondary-button"><SlidersHorizontal size={18} />高级参数</button></SheetTrigger>
    <SheetContent className="advanced-panel" showCloseButton={false}>
      <div className="dialog-heading"><SheetTitle>高级参数</SheetTitle><SheetClose asChild><button className="icon-button" aria-label="关闭高级参数"><X size={20} /></button></SheetClose></div>
      <SheetDescription>调整介质响应、追踪速度、固定模态和渲染精度，不影响音源选择。</SheetDescription>
      <section className="advanced-section"><h3>介质响应</h3>
        <RangeControl id="amplitude" label="振动幅度" value={s.amplitude} min={0} max={1.2} display={`${Math.round(s.amplitude * 100)}%`} onChange={amplitude => patch({ amplitude })} />
        <RangeControl id="damping" label="介质阻尼" value={s.damping} min={0} max={1} display={s.damping.toFixed(2)} onChange={damping => patch({ damping })} />
        <RangeControl id="sensitivity" label="输入灵敏度" value={s.sensitivity} min={0.5} max={2} display={`${s.sensitivity.toFixed(2)}×`} onChange={sensitivity => patch({ sensitivity })} />
        <div className="switch-row"><label htmlFor="auto-gain">自动视觉增益 <span>AGC {frame.audio.gain.toFixed(1)}×</span></label><Switch id="auto-gain" checked={s.autoGain} onCheckedChange={autoGain => patch({ autoGain })} /></div>
      </section>
      <section className="advanced-section"><div className="switch-row"><label htmlFor="auto-mode"><strong>自动追踪模态</strong></label><Switch id="auto-mode" checked={s.autoMode} onCheckedChange={autoMode => patch({ autoMode, n: frame.mode.n, m: frame.mode.m })} /></div>
        <p className="control-note">{s.autoMode ? '按强谱峰选择最近模态，平滑过渡。' : '手动固定几何模态，音频仍控制振幅。'}</p>
        <div className="mode-inputs"><label>角向 n<select aria-label="角向模态 n" disabled={s.autoMode} value={s.autoMode ? frame.mode.n : s.n} onChange={event => patch({ n: Number(event.target.value) })}>{Array.from({ length: MAX_ORDER + 1 }, (_, n) => <option key={n} value={n}>{n}</option>)}</select></label>
          <label>径向 m<select aria-label="径向模态 m" disabled={s.autoMode} value={s.autoMode ? frame.mode.m : s.m} onChange={event => patch({ m: Number(event.target.value) })}>{[1, 2, 3, 4].map(m => <option key={m} value={m}>{m}</option>)}</select></label></div>
      </section>
      <section className="advanced-section"><h3>追踪响应</h3>
        <div className="response-speed" role="group" aria-label="追踪响应速度">
          {([['slow', '稳健'], ['normal', '标准'], ['fast', '灵敏']] as const).map(([speed, label]) =>
            <button key={speed} aria-pressed={s.response === speed} onClick={() => patch({ response: speed })}>{label}</button>)}
        </div>
        <p className="control-note">灵敏档更快跟随音乐换音与强拍，扫频时稍易闪动；稳健档更平滑。</p>
      </section>
      <section className="advanced-section quality-control"><label htmlFor="quality">渲染精度</label><select id="quality" value={s.quality} onChange={event => patch({ quality: event.target.value as 'balanced' | 'high' })}><option value="balanced">均衡 · 约 31k 粒子</option><option value="high">精细 · 约 50k 粒子</option></select></section>
      <p className="control-note">高精度会增加 GPU 负载。手机上建议使用均衡模式。</p>
    </SheetContent>
  </Sheet>;
}

function ScienceNotes() {
  return <Dialog><DialogTrigger asChild><button className="text-button"><CircleHelp size={18} />科学说明</button></DialogTrigger>
    <DialogContent className="science-dialog" showCloseButton={false}>
      <div className="dialog-heading"><FlaskConical size={20} /><DialogTitle>美感来自模态，边界需要说明。</DialogTitle><DialogClose asChild><button className="icon-button" aria-label="关闭科学说明"><X size={20} /></button></DialogClose></div>
      <DialogDescription>这是一台物理启发式声学可视化实验台，不是经过材料标定的测量仪器。</DialogDescription>
      <section><h3>有数学依据的部分</h3><p>圆盘使用固定边界理想圆膜的分离变量解，径向轮廓由第一类贝塞尔函数计算并上传 GPU 查表。二维波节图与三维介质使用同一模态场。切换时连续叠加整数模态，保留正在过渡的形态，固定边界仍保持为零。</p>
        <div className="equation">ψ(r, θ) = J<sub>n</sub>(α<sub>nm</sub> r) cos(nθ)</div>
        <p>α<sub>nm</sub> 是 J<sub>n</sub> 的第 m 个正零点。n 为节径数，m − 1 为内部节圆数，r = 1 的边缘固定。音频选取最接近的模态，并用滞回与渐变防止抖动。</p>
        <p>参考基频设为 f<sub>01</sub> = 110 Hz，其他模态按贝塞尔零点比例标定。该频率不是某一真实金属盘的共振频率；金属薄板的弯曲振动需要不同的方程与边界条件。</p></section>
      <section><h3>真实测量的部分</h3><p>频谱来自 Web Audio FFT，8192 点，峰值在 40–1282 Hz 内插值提取。显示的是最多三个<strong>强谱峰</strong>，不等同于基音识别。低、中、高频能量与时间域 RMS 分别计算；AGC 只调整视觉响应，不改变音量或原始频谱。</p><p>全部角向 0–12、径向 1–4 的组合共 52 个模态，频率越高，节径和节圆越密。频率可精确到 0.01 Hz；当频率位于两个共振点之间时，图案按位置连续混合这两个模态，所以微调频率也能得到新的过渡图案。正弦波只有一个主频；方波、三角波与锯齿波的谐波也会以较小权重激励邻近模态。</p><p>显示的 FFT dBFS 是浏览器频谱电平，不是经校准的声压级 dB SPL。静音不伪造波形，麦克风与系统声音都不回放，以防啸叫。</p><p>系统声音通过浏览器的屏幕共享权限采集（桌面 Chrome/Edge），只取音频轨并立即丢弃画面；手机浏览器不提供系统声音回环。悬浮窗使用 Document Picture-in-Picture 把当前三维视场镜像成置顶小窗，不支持时退为页内小窗；录制导出为显式操作，默认不保存任何音频。</p></section>
      <section><h3>为了看清而做的近似</h3><p>细沙由 GPU 积分重力、摩擦、碰撞回弹与波节势能梯度，但不求解逐粒接触或真实沙丘堆积。盘沿有内收的挡边，因此沙粒不会卡死在圆盘最外缘；最低阶模态只有边缘波节时，沙粒会聚成靠近盘沿的圆环。切换频率后，盘沿的沙粒会被缓慢带回盘内，再重新聚到新波节上，避免瞬间弹跳。</p><p>液面是模态驱动的高度场，不求解完整流体或法拉第失稳；磁流体尖刺是艺术化映射，未求解磁场。</p><p>形变量经过放大，振动相位经过慢放，不代表音频频率下的真实瞬时位移。初始细沙是波节附近的静态预览；点击播放后才由真实音频驱动。</p></section>
      <div className="privacy-note"><Headphones size={18} /><span>建议从低音量开始。音乐文件仅在浏览器本地解码，不上传服务器。</span></div>
    </DialogContent>
  </Dialog>;
}

export default function App() {
  const lab = useLab();
  const { settings: s, frame, patch } = lab;
  const [fullscreenError, setFullscreenError] = useState('');
  const [exportStatus, setExportStatus] = useState('');
  const [presenting, setPresenting] = useState(false);
  const [probe, setProbe] = useState<{ x: number; y: number; value: number; angle: number | null } | null>(null);
  const [recording, setRecording] = useState<number | null>(null);
  const [floatPanel, setFloatPanel] = useState(false);
  const [floatOpen, setFloatOpen] = useState(false);
  const lastProbe = useRef(0);
  const recordTimer = useRef<number | null>(null);
  const fallbackCanvas = useRef<HTMLCanvasElement>(null);
  const floatCanvas = useRef<HTMLCanvasElement | null>(null);
  const floatWindowRef = useRef<Window | null>(null);
  const floatLast = useRef(0);
  const floatCaption = useRef('');
  const stage = useRef<HTMLElement>(null);
  const medium = media.find(item => item.id === s.medium)!;
  const waveform = WAVEFORMS.find(item => item.value === s.waveform)!;
  const waveformName = s.waveform === 'square' ? '方波' : `${waveform.label}波`;
  const peak = frame.audio.peaks[0];
  const canCancel = lab.busy && (s.source === 'mic' || s.source === 'system');
  floatCaption.current = `${medium.label} · 模态 (${frame.mode.n}, ${frame.mode.m}) · ${peak ? `${Math.round(peak.frequency)} Hz` : '待采样'}`;

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const el = event.target as HTMLElement;
      if (event.code === 'Space' && !event.repeat && !['INPUT', 'BUTTON', 'TEXTAREA', 'SELECT'].includes(el.tagName) && !el.isContentEditable && !el.closest('[role="dialog"]')) {
        event.preventDefault(); void lab.toggle();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [lab.toggle]);

  const fullscreen = async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await stage.current?.requestFullscreen();
    } catch { setFullscreenError('当前浏览器不支持全屏，请使用视角控制探索器皿。'); }
  };
  const enterPresentation = () => {
    setPresenting(true);
    lab.setPresentation(true);
    if (!s.running && (s.source !== 'file' || lab.fileName)) void lab.toggle();
    void stage.current?.requestFullscreen?.().catch(() => { /* fixed overlay still works without fullscreen */ });
  };
  const exitPresentation = () => {
    setPresenting(false);
    lab.setPresentation(false);
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
  };
  useEffect(() => {
    if (!presenting) return;
    const order: Medium[] = ['sand', 'water', 'ferro'];
    const timer = setInterval(() => patch({ medium: order[(order.indexOf(s.medium) + 1) % order.length] }), 12000);
    return () => clearInterval(timer);
  }, [presenting, s.medium, patch]);
  useEffect(() => {
    if (!presenting) return;
    const onFullscreen = () => { if (!document.fullscreenElement) { setPresenting(false); lab.setPresentation(false); } };
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') exitPresentation(); };
    document.addEventListener('fullscreenchange', onFullscreen);
    window.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('fullscreenchange', onFullscreen); window.removeEventListener('keydown', onKey); };
  }, [presenting, lab]);
  useEffect(() => () => { if (recordTimer.current) window.clearInterval(recordTimer.current); }, []);
  const startRecording = async () => {
    if (recording !== null) return;
    setExportStatus('');
    if (!s.running && (s.source !== 'file' || lab.fileName)) void lab.toggle();
    let left = 15;
    setRecording(left);
    recordTimer.current = window.setInterval(() => { left = Math.max(1, left - 1); setRecording(left); }, 1000);
    try {
      const blob = await lab.recordScene(15);
      if (recordTimer.current) window.clearInterval(recordTimer.current);
      recordTimer.current = null;
      setRecording(null);
      if (!blob.size) { setExportStatus('录制为空，请先开始实验后重试。'); return; }
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `声形-模态-${frame.mode.n}-${frame.mode.m}-15s.webm`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
      setExportStatus('已导出 15 秒 WebM（画面 + 声音）');
    } catch (error) {
      if (recordTimer.current) window.clearInterval(recordTimer.current);
      recordTimer.current = null;
      setRecording(null);
      setExportStatus(error instanceof Error ? error.message : '录制失败，请重试。');
    }
  };
  const paintMirror = useCallback((source: HTMLCanvasElement) => {
    const target = floatCanvas.current;
    if (!target) return;
    const now = performance.now();
    if (now - floatLast.current < 55) return;
    floatLast.current = now;
    const ctx = target.getContext('2d');
    if (!ctx) return;
    const w = target.width, h = target.height;
    ctx.fillStyle = '#0b0f0e';
    ctx.fillRect(0, 0, w, h);
    if (source.width && source.height) {
      const scale = Math.min(w / source.width, (h - 44) / source.height);
      const dw = source.width * scale, dh = source.height * scale;
      ctx.drawImage(source, (w - dw) / 2, (h - 44 - dh) / 2, dw, dh);
    }
    ctx.fillStyle = '#0d1211f2';
    ctx.fillRect(0, h - 44, w, 44);
    ctx.fillStyle = '#e9a56f';
    ctx.font = '600 16px ui-monospace, monospace';
    ctx.fillText(floatCaption.current, 14, h - 17);
  }, []);
  const closeFloat = useCallback(() => {
    lab.setMirror(null);
    floatCanvas.current = null;
    const win = floatWindowRef.current;
    floatWindowRef.current = null;
    if (win && !win.closed) win.close();
    setFloatPanel(false);
    setFloatOpen(false);
  }, [lab.setMirror]);
  const openFloat = async () => {
    if (floatCanvas.current) { closeFloat(); return; }
    const pip = await openPictureInPicture();
    if (pip) {
      floatCanvas.current = pip.canvas;
      floatWindowRef.current = pip.window;
      pip.window.addEventListener('pagehide', () => {
        if (floatWindowRef.current === pip.window) {
          lab.setMirror(null);
          floatCanvas.current = null;
          floatWindowRef.current = null;
          setFloatOpen(false);
        }
      });
      lab.setMirror(paintMirror);
      setFloatOpen(true);
    } else {
      setFloatPanel(true);
      setFloatOpen(true);
    }
  };
  useEffect(() => {
    if (!floatPanel) return;
    const canvas = fallbackCanvas.current;
    if (!canvas) return;
    floatCanvas.current = canvas;
    lab.setMirror(paintMirror);
    return () => {
      if (floatCanvas.current === canvas) {
        floatCanvas.current = null;
        lab.setMirror(null);
      }
    };
  }, [floatPanel, lab.setMirror, paintMirror]);
  const handleProbe = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.pointerType === 'mouse' && event.buttons) { setProbe(null); return; }
    const now = performance.now();
    if (now - lastProbe.current < 60) return;
    lastProbe.current = now;
    const box = event.currentTarget.getBoundingClientRect();
    const sample = lab.probe(event.clientX, event.clientY);
    if (!sample) { setProbe(null); return; }
    setProbe({ x: event.clientX - box.left, y: event.clientY - box.top, value: sample.value, angle: sample.angle });
  };
  const editSignal = () => document.getElementById('signal-controls')?.scrollIntoView({ block: 'start', behavior: 'instant' });
  const savePattern = () => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 640;
    thumbnailTable ??= createRadialTable();
    drawWeightedMode(canvas, thumbnailTable, frame.weights);
    canvas.toBlob(blob => {
      if (!blob) { setExportStatus('图片生成失败，请重试。'); return; }
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `声形-模态-${frame.mode.n}-${frame.mode.m}.png`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setExportStatus('已生成 640 × 640 PNG');
    }, 'image/png');
  };

  return <div className="app-shell">
    <a className="skip-link" href="#signal-controls">跳到信号控制</a>
    <header className="app-header"><div className="brand"><AudioLines size={28} strokeWidth={1.5} /><h1>声形<span>CYMATICS LAB</span></h1></div><div className="header-actions"><button className="secondary-button" aria-pressed={floatOpen} onClick={() => void openFloat()}><PictureInPicture2 size={18} />悬浮窗</button><button className="secondary-button" aria-pressed={presenting} onClick={enterPresentation}><MonitorPlay size={18} />展示模式</button><ScienceNotes /><AdvancedControls lab={lab} /></div></header>
    <main className="workspace">
      <div className="lab-grid">
        <section className={`stage ${presenting ? 'presenting' : ''}`} ref={stage} aria-label="三维声学视场">
          <div className="stage-heading"><div><h2>{medium.label}<span>共振视场</span></h2><div className={`live-indicator ${s.running ? 'is-live' : ''}`}><span />{s.running ? frame.audio.active ? '信号驱动中' : '等待有效信号' : frame.elapsed > 0 ? '实验已暂停' : '静态模态预览'}</div></div>
            <div className="medium-options" role="group" aria-label="选择共振介质">{media.map(item => <button key={item.id} aria-pressed={s.medium === item.id} onClick={() => patch({ medium: item.id })}>{item.label}</button>)}</div>
          </div>
          <div className="scene-viewport" onPointerMove={handleProbe} onPointerDown={handleProbe} onPointerLeave={() => setProbe(null)} onPointerCancel={() => setProbe(null)} onPointerUp={event => { if (event.pointerType === 'touch') setTimeout(() => setProbe(null), 900); }}><div className="scene-host" ref={lab.host} data-medium={s.medium} />
            {!lab.ready && !lab.renderError && <div className="stage-message" role="status">正在构建 GPU 共振场…</div>}
            {lab.renderError && <div className="stage-message error" role="alert"><strong>三维视场暂不可用</strong><p>{lab.renderError}</p><small>二维频谱与波节分析仍然可用。</small></div>}
            {probe && <>
              <span className="probe-dot" style={{ left: probe.x, top: probe.y }} aria-hidden="true" />
              <div className="probe-tip" role="status" style={{ left: probe.x + 18, top: probe.y + 16 }}>
                <span>局部振幅</span><strong>{Math.round(Math.min(1, Math.abs(probe.value)) * 100)}%</strong>
                {probe.angle !== null && <i className="probe-arrow" aria-label="位移方向" style={{ transform: `rotate(${probe.angle}rad)` }}>➜</i>}
              </div>
            </>}
          </div>
          <div className="view-toolbar"><div className="camera-tools"><button className="icon-button" aria-label="俯视器皿" title="俯视器皿" disabled={!lab.ready} onClick={lab.topView}><Disc3 size={18} /><span>俯视</span></button><button className="icon-button" aria-label="重置三维视角" title="复位视角" disabled={!lab.ready} onClick={lab.resetView}><RefreshCw size={18} /><span>复位视角</span></button><button className="icon-button" aria-label="全屏查看" title="全屏查看" onClick={() => void fullscreen()}><Expand size={18} /><span>全屏</span></button></div>
            <span className="view-hint">拖动旋转，滚轮或双指缩放</span><span className="render-stats">{lab.ready ? `${frame.fps} FPS` : 'GPU 初始化'}<span>{s.medium === 'sand' ? `${frame.particleCount.toLocaleString()} 粒子` : 'GPU 曲面'}</span></span></div>
          {fullscreenError && <p className="inline-error" role="alert">{fullscreenError}</p>}
          {presenting && <div className="presentation-bar">
            <span>{medium.label} · 模态 ({frame.mode.n}, {frame.mode.m}){s.source === 'tone' ? ` · ${formatFrequency(s.sweep ? frame.toneFrequency : s.frequency)} Hz` : ''}{!s.running ? ' · 已暂停' : ''}</span>
            <button className="secondary-button" onClick={exitPresentation}><X size={16} />退出展示</button>
          </div>}
        </section>

        <aside className="pattern-panel" aria-label="当前驻波图案"><div className="section-heading"><div><h2>声纹罗盘</h2><p>盘内是波节线，环上是能量与模态刻度。</p></div></div>
          <canvas ref={lab.node} className="node-canvas" width={480} height={480} aria-label={`圆膜模态 ${frame.mode.n}, ${frame.mode.m} 的波节线，外圈为 20 Hz 至 2 kHz 对数频谱能量、52 个模态共振刻度与强谱峰光点`} />
          <p className="compass-legend">刻度 = 模态共振点 · 光点 = 强谱峰 · 20 Hz–2 kHz</p>
          <div className="scene-readouts"><div><span>{frame.mix < 1 ? '过渡至模态' : '圆膜模态'}</span><strong className="mode-value">({frame.mode.n}, {frame.mode.m})</strong></div><div><span>主导谱峰</span><strong>{peak ? peak.frequency.toFixed(1) : '待采样'}{peak && <small> Hz</small>}</strong></div></div>
          <div className="pattern-description"><span>{frame.mode.n} 条节径 · {frame.mode.m - 1} 个内部节圆</span><span>参考共振 {frame.mode.frequency.toFixed(2)} Hz</span>{frame.mix < 0.98 && s.source === 'tone' && <span className="mix-note">相邻模态混合 {Math.round((1 - frame.mix) * 50)}%</span>}</div>
          <div className="pattern-actions"><button className="secondary-button restore-pattern" onClick={lab.restorePattern}><Sparkles size={18} />恢复初始图案</button><button className="secondary-button reset-pattern" onClick={() => lab.resetPattern(frame.mode)}><RefreshCw size={18} />重铺图案</button><button className="secondary-button save-pattern" onClick={savePattern}><Download size={18} />保存图像</button><button className="secondary-button record-pattern" disabled={recording !== null} onClick={() => void startRecording()}><Video size={18} />{recording !== null ? `录制中 ${recording}s` : '录制 15 秒'}</button></div><span className="export-status" role="status">{exportStatus}</span>
        </aside>

        <div className="signal-workbench"><SignalPanel lab={lab} />
          <section className="transport" aria-label="音频播放控制">
            <button className="play-button" aria-label={canCancel ? '取消音频请求' : s.running ? '暂停实验' : '开始实验'} disabled={lab.busy && !canCancel || s.source === 'file' && !lab.fileName} onClick={() => canCancel ? lab.cancelRequest() : void lab.toggle()}>{canCancel ? <X size={20} /> : lab.busy ? <span className="loading-mark" /> : s.running ? <Pause size={20} fill="currentColor" /> : <Play size={20} fill="currentColor" />}<span>{canCancel ? '取消请求' : lab.busy ? '处理中' : s.running ? '暂停' : '开始实验'}</span></button>
            <div className="track-information"><strong>{s.source === 'tone' ? `${waveformName}发生器` : s.source === 'demo' ? '浮游 · 原创合成音景' : s.source === 'mic' ? '麦克风实时输入' : s.source === 'system' ? '系统声音 · 实时聆听' : lab.fileName || '等待选择音频文件'}</strong><span>{canCancel ? '等待授权，可随时取消' : s.source === 'tone' ? s.sweep ? `扫频中 ${formatFrequency(frame.toneFrequency)} Hz` : `${formatFrequency(s.frequency)} Hz` : s.source === 'demo' ? '程序合成 / 循环播放' : s.source === 'mic' ? '仅分析，不回放' : s.source === 'system' ? '来自电脑输出，不回放' : '本地音频，不上传'}</span></div>
            {s.source === 'file' && lab.transport.duration > 0 ? <div className="file-progress"><input aria-label="播放进度" type="range" min={0} max={lab.transport.duration} step={0.1} value={lab.transport.position} onChange={event => lab.seek(Number(event.target.value))} /><span>{formatTime(lab.transport.position)} / {formatTime(lab.transport.duration)}</span></div> : <span className="transport-time">{formatTime(frame.elapsed)}</span>}
            <label className="volume-control"><Volume2 size={19} /><span className="sr-only">播放音量</span><input aria-label="播放音量" disabled={s.source === 'mic' || s.source === 'system'} type="range" min={0} max={0.5} step={0.01} value={s.volume} onChange={event => patch({ volume: Number(event.target.value) })} /></label>
            <button className="edit-signal-button" onClick={editSignal}><SlidersHorizontal size={18} /><span>编辑信号</span></button>
          </section>
        </div>
      </div>

      <section className="analysis-strip" aria-label="二维声学分析"><div className="spectrum-panel"><div className="section-heading"><h2>实时频谱</h2><span className="plot-unit">FFT 8192 / dBFS</span></div><canvas ref={lab.spectrum} className="spectrum-canvas" aria-label="20 Hz 至 20 kHz 的实时对数频谱，纵轴为 dBFS" />
        <div className="wave-row"><span>输入波形</span><canvas ref={lab.wave} className="wave-canvas" aria-label="输入信号的实时时域波形" /><div className="wave-speed" role="group" aria-label="波形速度">{(['slow','mid','fast'] as const).map(speed => <button key={speed} aria-pressed={lab.waveSpeed === speed} onClick={() => lab.setWaveSpeed(speed)}>{speed === 'slow' ? '慢' : speed === 'mid' ? '中' : '快'}</button>)}</div><span>{lab.waveSpeed === 'slow' ? '33 ms' : lab.waveSpeed === 'mid' ? '67 ms' : '170 ms'}</span></div>
        <div className="spectrum-details"><div className="peak-values"><span>强谱峰</span><output aria-label="当前强谱峰">{frame.audio.peaks.length ? frame.audio.peaks.map(p => `${p.frequency.toFixed(1)} Hz`).join(' / ') : '等待音频输入'}</output></div>
          <div className="band-meters">{[{ name: '低频', range: '20–100', energy: frame.audio.bass }, { name: '中频', range: '100–2k', energy: frame.audio.mid }, { name: '高频', range: '2k–16k', energy: frame.audio.high }].map(band => <div key={band.name}><span>{band.name}<small>{band.range} Hz</small></span><meter min={0} max={1} value={band.energy} aria-label={`${band.name}频带 RMS 幅值`} /></div>)}</div></div></div>
              </section>

      <section className="preset-gallery" aria-label="实验预设"><div className="section-heading"><div><h2>图案预设</h2><p>点击大图，应用对应的介质和频率。</p></div><span className="gallery-count">4 个可交互预设</span></div>
        <div className="preset-list">{presets.map(preset => <button key={preset.name} className="preset-button" aria-label={`${preset.name} (${preset.n}, ${preset.m}) 模态`} aria-pressed={s.medium === preset.medium && frame.mode.n === preset.n && frame.mode.m === preset.m} disabled={lab.busy} onClick={() => void lab.preset(preset.medium, preset.n, preset.m, preset.amplitude)}><ModeThumbnail n={preset.n} m={preset.m} /><span className="preset-info"><strong>{preset.name}</strong><small>模态 ({preset.n}, {preset.m})</small></span><span className="preset-frequency">{Math.round(getMode(preset.n, preset.m).frequency)} Hz</span></button>)}</div>
      </section>
      <footer className="lab-footnote"><span>理想圆膜模态，形变放大与慢放，非实物测量。</span><span>音频仅在本地处理</span></footer>
    </main>
    {floatPanel && <div className="float-mini" role="dialog" aria-label="悬浮小窗">
      <div className="float-mini-head"><span>声形 · 声音形状</span><button className="icon-button" aria-label="关闭悬浮窗" onClick={closeFloat}><X size={16} /></button></div>
      <canvas ref={fallbackCanvas} width={720} height={560} aria-label="悬浮窗中的实时声音形状" />
    </div>}
  </div>;
}
