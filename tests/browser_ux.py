import io
import json
import os
import statistics
from pathlib import Path
from PIL import Image, ImageChops, ImageStat
from playwright.sync_api import sync_playwright, expect

OUT = Path('B:/CetExam-tmp/cymatics')


def gray(locator):
    return Image.open(io.BytesIO(locator.screenshot())).convert('L')


def diff(a, b):
    return ImageStat.Stat(ImageChops.difference(a, b)).mean[0]


def motion(locator, samples=6, interval=180):
    frames = []
    for _ in range(samples):
        frames.append(gray(locator))
        interval and locator.page.wait_for_timeout(interval)
    return statistics.mean(diff(frames[i], frames[i + 1]) for i in range(len(frames) - 1))


with sync_playwright() as p:
    browser = p.chromium.launch(executable_path='C:/Program Files/Google/Chrome/Application/chrome.exe', headless=True,
        env={**os.environ, 'TEMP': str(OUT), 'TMP': str(OUT)})
    try:
        page = browser.new_page(viewport={'width': 1440, 'height': 1040})
        errors = []
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.goto('http://127.0.0.1:5174/', wait_until='networkidle')
        canvas = page.locator('.scene-host canvas')
        node = page.locator('.node-canvas')
        page.get_by_role('button', name='开始实验', exact=True).click()
        expect(page.get_by_text('信号驱动中')).to_be_visible(timeout=10000)
        frequency = page.get_by_label('驱动频率', exact=True)
        report = {}

        modes = set()
        for hz in range(40, 1201, 20):
            frequency.fill(str(hz)); frequency.press('Tab')
            page.wait_for_timeout(160)
            modes.add(page.locator('.mode-value').inner_text())
        report['distinct_modes_40_1200'] = len(modes)
        assert len(modes) >= 30, f'Only {len(modes)} distinct patterns across 40-1200 Hz'

        page.get_by_role('button', name='220 Hz', exact=True).click()
        page.wait_for_timeout(1200)
        waveforms = page.get_by_role('group', name='信号波形', exact=True)
        sine = gray(node)
        waveforms.get_by_role('button', name='方波', exact=True).click(); page.wait_for_timeout(900)
        square = gray(node)
        waveforms.get_by_role('button', name='锯齿', exact=True).click(); page.wait_for_timeout(900)
        saw = gray(node)
        waveforms.get_by_role('button', name='正弦', exact=True).click(); page.wait_for_timeout(900)
        back = gray(node)
        report['waveform_pattern_delta'] = {'sine->square': diff(sine, square), 'square->saw': diff(square, saw), 'saw->sine': diff(saw, back)}
        assert diff(sine, square) > 1.5, 'Square harmonics did not change the nodal pattern'
        assert diff(square, saw) > 1.5, 'Sawtooth harmonics did not change the nodal pattern'

        page.get_by_role('button', name='高级参数', exact=True).click()
        amplitude = page.get_by_role('slider', name='振动幅度', exact=True)
        damping = page.get_by_role('slider', name='介质阻尼', exact=True)
        sensitivity = page.get_by_role('slider', name='输入灵敏度', exact=True)
        amplitude.fill('1.2'); page.wait_for_timeout(700)
        high_motion = motion(canvas)
        amplitude.fill('0.2'); page.wait_for_timeout(900)
        low_motion = motion(canvas)
        amplitude.fill('0'); page.wait_for_timeout(1200)
        zero_motion = motion(canvas, samples=4)
        report['amplitude_motion'] = {'high': high_motion, 'low': low_motion, 'zero': zero_motion}
        assert high_motion > low_motion * 1.5, 'Amplitude barely changes grain motion'
        assert zero_motion < low_motion * 0.5, 'Zero amplitude should settle'

        amplitude.fill('1'); damping.fill('0'); page.wait_for_timeout(900)
        loose = motion(canvas)
        damping.fill('1'); page.wait_for_timeout(900)
        sticky = motion(canvas)
        report['damping_motion'] = {'loose': loose, 'sticky': sticky}
        assert loose > sticky * 1.3, 'Damping barely changes mobility'

        damping.fill('0.65'); sensitivity.fill('2'); page.wait_for_timeout(900)
        sensitive = motion(canvas)
        sensitivity.fill('0.5'); page.wait_for_timeout(900)
        dull = motion(canvas)
        report['sensitivity_motion'] = {'high': sensitive, 'low': dull}
        assert sensitive > dull * 1.4, 'Sensitivity barely changes motion'
        page.get_by_role('button', name='关闭高级参数', exact=True).click()

        amplitude = None
        frequency.fill('220'); frequency.press('Tab'); page.wait_for_timeout(1500)
        steady = motion(canvas, samples=5)
        frequency.fill('880'); frequency.press('Tab')
        burst = []
        for _ in range(4):
            burst.append(gray(canvas)); page.wait_for_timeout(150)
        switch_motion = statistics.mean(diff(burst[i], burst[i + 1]) for i in range(3))
        report['retune_burst'] = {'steady': steady, 'after_switch': switch_motion}
        assert switch_motion < steady * 4 + 3, 'Retune tap still throws grains too violently'

        page.screenshot(path=str(OUT / 'ux-parameters.png'), full_page=True)
        print(json.dumps(report, ensure_ascii=False), flush=True)
        assert not errors, errors
        print('PASS richer modes, waveform-driven patterns, effective parameters, gentle retune', flush=True)
    finally:
        browser.close()
