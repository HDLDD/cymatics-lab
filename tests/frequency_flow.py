import json
import os
import statistics
from pathlib import Path
from playwright.sync_api import sync_playwright, expect

OUT = Path('B:/CetExam-tmp/cymatics')
with sync_playwright() as p:
    browser = p.chromium.launch(executable_path='C:/Program Files/Google/Chrome/Application/chrome.exe', headless=True,
        env={**os.environ, 'TEMP': str(OUT), 'TMP': str(OUT)})
    try:
        page = browser.new_page(viewport={'width': 1440, 'height': 1040})
        page.add_init_script("""window.audioEvents=[]; for (const name of ['start','stop']) { const original=OscillatorNode.prototype[name]; OscillatorNode.prototype[name]=function(...args){window.audioEvents.push({name,time:performance.now()});return original.apply(this,args);}; } window.frameTimes=[];let last=0;function sample(now){if(last&&window.measureFrames)window.frameTimes.push(now-last);last=now;requestAnimationFrame(sample);}requestAnimationFrame(sample);""")
        page.goto('http://127.0.0.1:5174/', wait_until='networkidle')
        page.get_by_role('button', name='110 Hz', exact=True).click()
        page.get_by_role('button', name='开始实验', exact=True).click()
        expect(page.get_by_text('信号驱动中')).to_be_visible(timeout=10000)
        failures = []
        page.get_by_role('button', name='同心涟漪 (0, 3) 模态').click()
        expect(page.get_by_text('信号驱动中')).to_be_visible()
        page.get_by_role('button', name='十瓣星芒 (5, 2) 模态').click()
        expect(page.get_by_text('信号驱动中')).to_be_visible()
        events = page.evaluate('window.audioEvents')
        if [e['name'] for e in events] != ['start']:
            failures.append(f'Tone presets must retain oscillator phase, got {events}')
        page.get_by_role('button', name='110 Hz', exact=True).click()
        expect(page.locator('.mode-value')).to_have_text('(0, 1)', timeout=10000)
        if os.environ.get('PROFILE_FREQUENCY') == '1':
            print('Profiler modules:', page.evaluate("""async () => {
              window.timings = {};
              const resources = performance.getEntriesByType('resource').map(e => e.name);
              const methods = [['scene.ts','AcousticScene',['update','updateModalWeights']], ['hud.ts','HudPainter',['paint']], ['audio.ts','AudioEngine',['read']]];
              const selected = [];
              for (const [file, name, names] of methods) {
                const url = resources.findLast(url => new URL(url).pathname.endsWith('/src/lab/' + file));
                if (!url) throw new Error('Missing loaded module: ' + file);
                const module = await import(url);
                selected.push(url);
                for (const method of names) {
                  const original = module[name].prototype[method];
                  const key = name + '.' + method;
                  window.timings[key] = [];
                  module[name].prototype[method] = function(...args) { const start=performance.now();const result=original.apply(this,args);window.timings[key].push(performance.now()-start);return result; };
                }
              }
              return selected;
            }"""), flush=True)
        slider = page.get_by_role('slider', name='驱动频率滑块', exact=True)
        slider.scroll_into_view_if_needed()
        rect = slider.bounding_box()
        left = rect['x'] + 10
        usable = rect['width'] - 20
        start_x = left + (110 - 40) / 1160 * usable
        end_x = left + (820 - 40) / 1160 * usable
        y = rect['y'] + rect['height'] / 2
        modes = set()
        page.evaluate('window.measureFrames=true;window.frameTimes=[]')
        page.mouse.move(start_x, y)
        page.mouse.down()
        for step in range(1, 41):
            page.mouse.move(start_x + (end_x - start_x) * step / 40, y)
            page.wait_for_timeout(20)
            modes.add(page.locator('.mode-value').inner_text())
        page.mouse.up()
        if len(modes) < 4:
            failures.append(f'Continuous drag must update modes during the gesture, got {modes}')
        page.wait_for_timeout(750)
        frames = sorted(page.evaluate('window.frameTimes'))
        p95 = frames[int(len(frames) * .95)]
        mean = statistics.mean(frames)
        if p95 > 40:
            failures.append(f'Desktop frequency drag p95 frame interval exceeded 40 ms: {p95}')
        page.get_by_role('button', name='暂停实验').click()
        paused_count = len(page.evaluate('window.audioEvents'))
        page.get_by_role('button', name='六瓣沙纹 (3, 2) 模态').click()
        expect(page.get_by_role('button', name='开始实验')).to_be_enabled()
        assert len(page.evaluate('window.audioEvents')) == paused_count, 'Paused preset must not autoplay'
        page.screenshot(path=str(OUT / 'frequency-flow.png'), full_page=True)
        page.set_viewport_size({'width': 390, 'height': 844})
        page.get_by_role('button', name='编辑信号', exact=True).click()
        page.get_by_role('button', name='开始实验', exact=True).click()
        mobile_starts = len(page.evaluate('window.audioEvents'))
        for hz in [880, 110, 220, 432, 110, 880]:
            page.get_by_role('button', name=f'{hz} Hz', exact=True).click()
        expect(page.get_by_label('驱动频率', exact=True)).to_have_value('880')
        expect(page.get_by_text('信号驱动中')).to_be_visible()
        assert len(page.evaluate('window.audioEvents')) == mobile_starts, 'Phone frequency buttons must not restart audio'
        page.get_by_role('button', name='暂停实验', exact=True).click()
        if os.environ.get('PROFILE_FREQUENCY') == '1':
            print('CPU timings:', page.evaluate("""() => Object.fromEntries(Object.entries(window.timings).map(([key,values]) => {values.sort((a,b)=>a-b);return [key,{count:values.length,mean:values.reduce((a,b)=>a+b,0)/values.length,p95:values[Math.floor(values.length*.95)],max:Math.max(...values)}]}))"""), flush=True)
        print(json.dumps({'modes_during_drag': sorted(modes), 'p95_frame_ms': p95, 'mean_frame_ms': mean, 'oscillator_events': events, 'failures': failures}, ensure_ascii=False), flush=True)
        assert not failures, '\n'.join(failures)
    finally:
        browser.close()
