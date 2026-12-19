import { useEffect, useRef, useState } from 'react';
import { Check, Headphones, Mic, Minus, Monitor, Plus, RotateCw, Upload, Volume2, Waves } from 'lucide-react';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import type { useLab } from './useLab';
import type { AudioSource, Waveform } from './types';
import { formatFrequency, MAX_FREQUENCY, MIN_FREQUENCY } from './types';

export const WAVEFORMS: { value: Waveform; label: string }[] = [
  { value: 'sine', label: '正弦' },
  { value: 'triangle', label: '三角' },
  { value: 'square', label: '方波' },
  { value: 'sawtooth', label: '锯齿' },
];

export function SignalPanel({ lab }: { lab: ReturnType<typeof useLab> }) {
  const { settings: s, patch, frame } = lab;
  const sweeping = s.source === 'tone' && s.sweep;
  const embedded = typeof window !== 'undefined' && window.self !== window.top;
  const [frequencyText, setFrequencyText] = useState(String(s.frequency));
  const [dragging, setDragging] = useState(false);
  const upload = useRef<HTMLInputElement>(null);
  useEffect(() => setFrequencyText(formatFrequency(s.frequency)), [s.frequency]);
  const frequencyDisplay = sweeping ? formatFrequency(frame.toneFrequency) : frequencyText;

  const updateFrequency = (value: number) => {
    const frequency = Math.round(Math.max(MIN_FREQUENCY, Math.min(MAX_FREQUENCY, value)) * 100) / 100;
    setFrequencyText(formatFrequency(frequency));
    patch({ frequency });
  };
  const commit = () => {
    const value = Number(frequencyText.replace(',', '.'));
    if (frequencyText.trim() && Number.isFinite(value)) updateFrequency(value);
    else setFrequencyText(formatFrequency(s.frequency));
  };
  const addMusic = () => upload.current?.click();

  return <section className="signal-panel" id="signal-controls" aria-label="信号添加与编辑">
    <div className="section-heading"><div><h2>输入信号</h2><p>先选音源，再调节声音。</p></div>
      <button className="add-signal-button" disabled={lab.busy} onClick={addMusic}><Plus size={18} />{lab.fileName ? '更换音乐' : '导入音乐'}</button>
      <input ref={upload} type="file" accept="audio/*,.mp3,.wav,.ogg,.m4a,.flac" className="sr-only" aria-label="上传本地音频" onChange={event => {
        if (event.target.files?.[0]) void lab.loadFile(event.target.files[0]);
        event.target.value = '';
      }} />
    </div>
    <Tabs value={s.source} onValueChange={value => void lab.selectSource(value as AudioSource)} className="source-tabs">
      <TabsList className="source-tab-list" aria-label="选择输入信号">{[
        { id: 'tone', label: '纯音', icon: Waves },
        { id: 'demo', label: '音景', icon: Headphones },
        { id: 'file', label: '文件', icon: Upload },
        { id: 'system', label: '系统声', icon: Monitor },
        { id: 'mic', label: '麦克风', icon: Mic },
      ].map(source => <TabsTrigger key={source.id} value={source.id} disabled={lab.busy} className="source-tab"><source.icon size={17} />{source.label}</TabsTrigger>)}</TabsList>
      <TabsContent value="tone" className="source-content tone-editor">
        <div className="frequency-editor"><label htmlFor="frequency">驱动频率<span className="field-hint">可直接输入，支持两位小数</span></label>
          <div className="frequency-input-row"><button className="frequency-step" aria-label="频率降低 10 Hz" disabled={sweeping || s.frequency <= MIN_FREQUENCY} onClick={() => updateFrequency(s.frequency - 10)}><Minus size={20} /></button>
            <div className="frequency-input"><input id="frequency" aria-label="驱动频率" type="text" inputMode="decimal" pattern="[0-9]*[.,]?[0-9]*" autoComplete="off" disabled={sweeping} title={sweeping ? '扫频中，频率自动变化' : undefined} value={frequencyDisplay} onFocus={event => event.currentTarget.select()} onClick={event => event.currentTarget.select()} onChange={event => setFrequencyText(event.target.value)} onBlur={commit} onKeyDown={event => {
              if (event.key === 'Enter') { commit(); event.currentTarget.blur(); return; }
              if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
                event.preventDefault();
                const delta = (event.shiftKey ? 1 : 0.01) * (event.key === 'ArrowUp' ? 1 : -1);
                updateFrequency(s.frequency + delta);
              }
            }} /><span>Hz</span></div>
            <button className="frequency-step" aria-label="频率增加 10 Hz" disabled={sweeping || s.frequency >= MAX_FREQUENCY} onClick={() => updateFrequency(s.frequency + 10)}><Plus size={20} /></button></div>
          <button className="apply-frequency" disabled={sweeping} onClick={commit}><Check size={16} />应用数值</button>
          <input aria-label="驱动频率滑块" className="frequency-range" type="range" min={MIN_FREQUENCY} max={MAX_FREQUENCY} step={0.1} disabled={sweeping} value={sweeping ? frame.toneFrequency : s.frequency} onChange={event => updateFrequency(Number(event.target.value))}
            style={{ '--range-fill': `${(Math.max(MIN_FREQUENCY, Math.min(MAX_FREQUENCY, sweeping ? frame.toneFrequency : s.frequency)) - MIN_FREQUENCY) / (MAX_FREQUENCY - MIN_FREQUENCY) * 100}%` } as React.CSSProperties} />
          <div className="range-endpoints"><span>{MIN_FREQUENCY} Hz</span><span>{MAX_FREQUENCY.toLocaleString()} Hz</span></div>
        </div>
        <div className="tone-options"><div className="waveform-control"><span className="field-label">信号波形</span><div className="waveform-options" role="group" aria-label="信号波形">{WAVEFORMS.map(wave => <button key={wave.value} aria-pressed={s.waveform === wave.value} onClick={() => patch({ waveform: wave.value })}>{wave.label}</button>)}</div></div>
          <div className="quick-frequencies"><span className="field-label">常用频率</span><div className="frequency-stops">{[110, 220, 432, 880].map(frequency => <button key={frequency} onClick={() => updateFrequency(frequency)}>{frequency} Hz</button>)}</div></div>
        </div>
        <div className="sweep-row">
          <button className="sweep-button" aria-pressed={sweeping} disabled={lab.busy} onClick={() => lab.toggleSweep()}><RotateCw size={16} />{sweeping ? '停止扫频' : '扫频实验'}</button>
          <span className="sweep-hint">{sweeping ? `自动往返 ${MIN_FREQUENCY}→${MAX_FREQUENCY} Hz，暂停即停` : '60 秒/程自动扫过全部模态，沙纹连续演化'}</span>
        </div>
      </TabsContent>
      <TabsContent value="file" className="source-content"><div className="test-tracks"><span className="field-label">内置测试音轨（原创合成）</span><div className="test-track-buttons">{[{ file: 'bass-bloom', label: '低频律动' }, { file: 'chord-drift', label: '和弦漂流' }, { file: 'pulse-grid', label: '节拍织体' }].map(track => <button key={track.file} disabled={lab.busy} onClick={() => void lab.loadTestTrack(`${import.meta.env.BASE_URL}test-audio/${track.file}.mp3`, `${track.label}.mp3`)}><Volume2 size={16} />{track.label}</button>)}</div></div><div className="test-tracks classical-tracks"><span className="field-label">古典名曲（公有领域 / 开放授权）</span><div className="test-track-buttons">{[
        { file: 'classical/chopin-nocturne-op9-2', label: '肖邦·夜曲', name: '肖邦-夜曲Op9No2.mp3' },
        { file: 'classical/mozart-k525-allegro', label: '莫扎特·小夜曲', name: '莫扎特-弦乐小夜曲K525.mp3' },
        { file: 'classical/vivaldi-spring-mvt1', label: '维瓦尔第·春', name: '维瓦尔第-四季-春.mp3' },
        { file: 'classical/bach-toccata-bwv565', label: '巴赫·托卡塔', name: '巴赫-BWV565管风琴.mp3' },
      ].map(track => <button key={track.file} disabled={lab.busy} onClick={() => void lab.loadTestTrack(`${import.meta.env.BASE_URL}test-audio/${track.file}.mp3`, track.name)}><Volume2 size={16} />{track.label}</button>)}</div>
        <p className="control-note">录音来源 Free Music Archive 与 Wikimedia Commons：肖邦、莫扎特为公有领域；维瓦尔第 John Harrison 与 WSU 室内乐团（CC BY-SA 3.0）；巴赫 James Kibbie（CC BY-NC-ND 3.0）。</p></div><div className={`upload-zone ${dragging ? 'dragging' : ''}`} onDragOver={event => { event.preventDefault(); setDragging(true); }} onDragLeave={() => setDragging(false)} onDrop={event => {
        event.preventDefault(); setDragging(false);
        if (event.dataTransfer.files[0]) void lab.loadFile(event.dataTransfer.files[0]);
      }}><Upload size={26} strokeWidth={1.5} /><div><h3>{lab.fileName || '把音乐拖到这里'}</h3><p>MP3、WAV、OGG、M4A，最大 80 MB。选择文件后点“播放已导入文件”开始测试；音频只在本地解码。</p></div><button className="secondary-button" disabled={lab.busy} onClick={addMusic}>{lab.fileName ? '重新选择' : '选择文件'}</button>{lab.fileName && <button className="secondary-button" onClick={() => void lab.toggle()}>{s.running && s.source === 'file' ? '暂停测试' : '播放已导入文件'}</button>}</div></TabsContent>
      <TabsContent value="system" className="source-content"><div className="source-explainer"><Monitor size={32} strokeWidth={1.4} /><div><h3>聆听电脑正在播放的一切</h3><p>点“开始实验”后选择整个屏幕并勾选“分享系统音频”。只分析、不录制、不回放；支持桌面版 Chrome/Edge，手机浏览器暂不支持。</p>
        {embedded && <p className="control-note">检测到当前处在应用内嵌预览中：浏览器不允许这里分享屏幕声音，请先<a className="open-tab" href={window.location.href} target="_blank" rel="noreferrer">在新标签页打开</a>再使用系统声。</p>}</div></div></TabsContent>
      <TabsContent value="mic" className="source-content"><div className="source-explainer"><Mic size={32} strokeWidth={1.4} /><div><h3>用身边的声音驱动它</h3><p>点击播放后请求麦克风权限，暂停即释放。只分析、不录制、不回放。</p></div></div></TabsContent>
    </Tabs>
    {lab.error && <div role="alert" className="audio-error">{lab.error}{embedded && <a className="open-tab" href={window.location.href} target="_blank" rel="noreferrer">在新标签页打开</a>}</div>}
  </section>;
}
