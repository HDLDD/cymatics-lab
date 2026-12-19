import io
import os
from pathlib import Path
from PIL import Image
from playwright.sync_api import sync_playwright, expect

OUT = Path('B:/CetExam-tmp/cymatics')


def node_image(page):
    return page.locator('.node-canvas').screenshot()


with sync_playwright() as p:
    browser = p.chromium.launch(executable_path='C:/Program Files/Google/Chrome/Application/chrome.exe', headless=True,
        env={**os.environ, 'TEMP': str(OUT), 'TMP': str(OUT)})
    try:
        page = browser.new_page(viewport={'width': 1440, 'height': 1040})
        errors = []
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.goto('http://127.0.0.1:5174/', wait_until='networkidle')
        page.get_by_role('button', name='开始实验', exact=True).click()
        expect(page.get_by_text('信号驱动中')).to_be_visible(timeout=10000)
        frequency = page.get_by_label('驱动频率', exact=True)

        frequency.fill('446.48'); frequency.press('Tab')
        expect(frequency).to_have_value('446.48')
        page.wait_for_timeout(700)
        pure = node_image(page)
        mix_note = page.locator('.mix-note')
        assert mix_note.count() == 0, 'Exact resonance must not report a blend'

        frequency.fill('450.49'); frequency.press('Tab')
        page.wait_for_timeout(700)
        blended = node_image(page)
        expect(mix_note).to_contain_text('%', timeout=3000)
        print('midpoint note:', mix_note.inner_text(), flush=True)

        frequency.fill('454.49'); frequency.press('Tab')
        page.wait_for_timeout(700)
        next_pure = node_image(page)
        assert pure != next_pure and blended != pure and blended != next_pure

        hashes = set()
        for step in range(40):
            hz = 446.48 + step * 0.2
            frequency.fill(f'{hz:.2f}'); frequency.press('Tab')
            page.wait_for_timeout(140)
            hashes.add(hash(node_image(page)))
        page.screenshot(path=str(OUT / 'precision.png'), full_page=True)
        print('distinct rendered patterns over 8 Hz:'.replace(':', ''), len(hashes), flush=True)
        assert len(hashes) >= 25, f'Fine frequency steps did not create enough distinct patterns: {len(hashes)}'
        assert not errors, errors
        print('PASS two-decimal frequency, exact resonance, continuous blend, many fine-step patterns', flush=True)
    finally:
        browser.close()
