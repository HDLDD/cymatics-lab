import json
import os
import re
from pathlib import Path
from playwright.sync_api import sync_playwright, expect

OUT = Path('B:/CetExam-tmp/cymatics')

with sync_playwright() as p:
    browser = p.chromium.launch(
        executable_path='C:/Program Files/Google/Chrome/Application/chrome.exe',
        headless=True,
        env={**os.environ, 'TEMP': str(OUT), 'TMP': str(OUT)},
        args=['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
    )
    try:
        context = browser.new_context(viewport={'width': 1440, 'height': 1050}, device_scale_factor=1)
        page = context.new_page()
        errors = []
        page.on('pageerror', lambda error: errors.append(str(error)))
        page.on('console', lambda msg: errors.append(msg.text) if msg.type == 'error' else None)
        page.goto('http://127.0.0.1:5174/', wait_until='networkidle')
        expect(page.get_by_role('button', name='开始实验')).to_be_enabled()
        expect(page.get_by_text('正在构建 GPU 共振场…')).to_have_count(0)
        page.screenshot(path=str(OUT / 'desktop-initial.png'), full_page=True)
        print(json.dumps({'initial': page.locator('.render-stats').inner_text(), 'overflow': page.evaluate('document.documentElement.scrollWidth > innerWidth')}, ensure_ascii=False), flush=True)
        page.get_by_role('button', name='开始实验').click()
        expect(page.get_by_text('信号驱动中')).to_be_visible(timeout=15000)
        expect(page.locator('.scene-readouts').get_by_text(re.compile(r'447\.\d'))).to_be_visible(timeout=15000)
        page.screenshot(path=str(OUT / 'sand-running.png'), full_page=True)
        print('tone', page.locator('.scene-readouts').inner_text(), flush=True)
        page.get_by_role('button', name='同心涟漪 (0, 3) 模态').click()
        expect(page.get_by_role('heading', name='共振液面共振视场')).to_be_visible()
        expect(page.get_by_text('信号驱动中')).to_be_visible()
        expect(page.locator('.mode-value')).to_have_text('(0, 3)', timeout=15000)
        page.screenshot(path=str(OUT / 'water-running.png'), full_page=True)
        page.get_by_role('button', name='黑色棘冠 (4, 2) 模态').click()
        expect(page.get_by_role('heading', name='磁流体共振视场')).to_be_visible()
        expect(page.locator('.mode-value')).to_have_text('(4, 2)', timeout=15000)
        page.screenshot(path=str(OUT / 'ferro-running.png'), full_page=True)
        page.get_by_role('button', name='暂停实验').click()
        expect(page.get_by_role('button', name='开始实验')).to_be_enabled()
        page.get_by_role('button', name='科学说明').click()
        expect(page.get_by_role('dialog')).to_be_visible()
        page.screenshot(path=str(OUT / 'science-dialog.png'))
        page.get_by_role('button', name='关闭科学说明').click()
        print(json.dumps({'errors': errors, 'final': page.locator('.render-stats').inner_text()}, ensure_ascii=False), flush=True)
        assert not errors, errors
    finally:
        browser.close()
