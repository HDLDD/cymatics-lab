import hashlib
import os
import statistics
import time
from pathlib import Path
from playwright.sync_api import sync_playwright, expect

OUT = Path('B:/CetExam-tmp/cymatics')
with sync_playwright() as p:
    browser = p.chromium.launch(executable_path='C:/Program Files/Google/Chrome/Application/chrome.exe', headless=True,
        env={**os.environ, 'TEMP': str(OUT), 'TMP': str(OUT)})
    try:
        page = browser.new_page(viewport={'width': 1440, 'height': 1040})
        errors = []
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.goto('http://127.0.0.1:5175/', wait_until='networkidle')
        page.get_by_role('button', name='开始实验', exact=True).click()
        expect(page.get_by_text('信号驱动中')).to_be_visible(timeout=10000)
        wave = page.locator('.wave-canvas')
        speed = page.get_by_role('group', name='波形速度')

        def intervals(samples=50):
            last = hashlib.md5(wave.screenshot()).hexdigest()
            marks, start = [], time.monotonic()
            for _ in range(samples):
                digest = hashlib.md5(wave.screenshot()).hexdigest()
                if digest != last:
                    marks.append(time.monotonic() - start)
                    last = digest
                page.wait_for_timeout(20)
            gaps = [b - a for a, b in zip(marks, marks[1:])]
            return statistics.median(gaps) if gaps else 0

        slow = intervals()
        speed.get_by_role('button', name='快', exact=True).click()
        page.wait_for_timeout(300)
        fast = intervals()
        print({'slow_redraw_seconds': round(slow, 3), 'fast_redraw_seconds': round(fast, 3)}, flush=True)
        assert 0.11 <= slow <= 0.25, f'Slow waveform redraw interval unexpected: {slow}'
        assert fast <= 0.1, f'Fast waveform should redraw near frame rate: {fast}'

        page.get_by_role('tab', name='文件', exact=True).click()
        page.get_by_label('上传本地音频').set_input_files('B:/CetExam-tmp/cymatics/quiet-440.wav')
        expect(page.get_by_role('button', name='播放已导入文件', exact=True)).to_be_visible(timeout=10000)
        page.get_by_role('button', name='播放已导入文件', exact=True).click()
        expect(page.get_by_text('信号驱动中')).to_be_visible(timeout=10000)
        expect(page.get_by_label('当前强谱峰')).to_contain_text('440', timeout=8000)
        page.get_by_role('button', name='暂停实验', exact=True).click()
        page.screenshot(path=str(OUT / 'wave-speed-file.png'), full_page=True)
        assert not errors, errors
        print('PASS slower waveform redraw, speed switch, import then explicit play', flush=True)
    finally:
        browser.close()
