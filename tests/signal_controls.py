import os
import re
from pathlib import Path
from playwright.sync_api import sync_playwright, expect

OUT = Path('B:/CetExam-tmp/cymatics')
with sync_playwright() as p:
    browser = p.chromium.launch(executable_path='C:/Program Files/Google/Chrome/Application/chrome.exe', headless=True,
        env={**os.environ, 'TEMP': str(OUT), 'TMP': str(OUT)})
    try:
        page = browser.new_page(viewport={'width': 1440, 'height': 1040})
        errors, uploads = [], []
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.on('request', lambda r: uploads.append(r.url) if r.method == 'POST' else None)
        page.goto('http://127.0.0.1:5174/', wait_until='networkidle')
        waveforms = page.get_by_role('group', name='信号波形', exact=True)
        peaks = page.get_by_label('当前强谱峰')
        page.get_by_role('button', name='220 Hz', exact=True).click()
        page.get_by_role('button', name='开始实验', exact=True).click()
        expect(peaks).to_have_text(re.compile(r'220\.\d Hz'), timeout=10000)
        waveforms.get_by_role('button', name='方波', exact=True).click()
        expect(peaks).to_contain_text(re.compile(r'660\.\d Hz'), timeout=10000)
        expect(peaks).to_contain_text(re.compile(r'1100\.\d Hz'), timeout=10000)
        expect(page.get_by_text('方波发生器', exact=True)).to_be_visible()
        print('PASS square wave measured odd harmonics:', peaks.inner_text(), flush=True)
        waveforms.get_by_role('button', name='锯齿', exact=True).click()
        expect(peaks).to_contain_text(re.compile(r'440\.\d Hz'), timeout=10000)
        print('PASS sawtooth measured even and odd harmonics:', peaks.inner_text(), flush=True)
        waveforms.get_by_role('button', name='三角', exact=True).click()
        expect(waveforms.get_by_role('button', name='三角', exact=True)).to_have_attribute('aria-pressed', 'true')
        expect(peaks).to_contain_text(re.compile(r'660\.\d Hz'), timeout=10000)
        page.get_by_role('button', name='暂停实验', exact=True).click()
        page.get_by_role('button', name='开始实验', exact=True).click()
        expect(waveforms.get_by_role('button', name='三角', exact=True)).to_have_attribute('aria-pressed', 'true')
        expect(peaks).to_contain_text(re.compile(r'660\.\d Hz'), timeout=10000)
        waveforms.get_by_role('button', name='正弦', exact=True).click()
        expect(peaks).to_have_text(re.compile(r'220\.\d Hz'), timeout=10000)
        print('PASS triangle resume and return to a single sine peak', flush=True)
        page.get_by_role('button', name='暂停实验', exact=True).click()
        with page.expect_file_chooser() as chooser:
            page.get_by_role('button', name='导入音乐', exact=True).click()
        chooser.value.set_files(str(OUT / 'quiet-440.wav'))
        expect(page.get_by_role('tab', name='文件', exact=True)).to_have_attribute('aria-selected', 'true')
        expect(page.get_by_role('region', name='音频播放控制').get_by_text('quiet-440.wav', exact=True)).to_be_visible()
        page.get_by_role('button', name='开始实验', exact=True).click()
        expect(peaks).to_have_text(re.compile(r'440\.\d Hz'), timeout=10000)
        print('PASS add music directly from tone view and measure uploaded local file', flush=True)
        page.screenshot(path=str(OUT / 'redesign-playing.png'), full_page=True)
        assert not errors, errors
        assert not uploads, uploads
        print('PASS all signal controls; no page errors or uploads', flush=True)
    finally:
        browser.close()
