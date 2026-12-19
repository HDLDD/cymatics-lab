import os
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
        page.goto('http://127.0.0.1:5174/', wait_until='networkidle')
        page.get_by_role('button', name='开始实验', exact=True).click()
        expect(page.get_by_text('信号驱动中')).to_be_visible(timeout=10000)
        field = page.get_by_label('驱动频率', exact=True)
        mix = page.locator('.mix-note')

        field.click()
        selected = field.evaluate('el => el.selectionStart === 0 && el.selectionEnd === el.value.length')
        assert selected, 'Focus should select the whole frequency value'
        page.keyboard.type('450.49')
        expect(field).to_have_value('450.49')
        page.keyboard.press('Enter')
        page.wait_for_timeout(600)
        expect(mix).to_contain_text('50%', timeout=3000)
        print('PASS typing whole value and Enter apply, midpoint blend 50%', flush=True)

        field.focus(); page.keyboard.press('ArrowUp')
        expect(field).to_have_value('450.5')
        page.keyboard.press('Shift+ArrowUp')
        expect(field).to_have_value('451.5')
        print('PASS arrow fine step 0.01 and shift step 1', flush=True)

        field.click(); page.keyboard.type('123.45')
        page.get_by_role('button', name='应用数值', exact=True).click()
        expect(field).to_have_value('123.45')
        page.wait_for_timeout(400)
        expect(page.get_by_role('region', name='音频播放控制')).to_contain_text('123.45 Hz')
        print('PASS explicit apply button', flush=True)

        page.set_viewport_size({'width': 390, 'height': 844})
        page.get_by_role('button', name='编辑信号', exact=True).click()
        apply = page.get_by_role('button', name='应用数值', exact=True)
        box = apply.bounding_box()
        assert box['height'] >= 44 and box['width'] >= 44, box
        number = page.get_by_label('驱动频率', exact=True)
        assert number.bounding_box()['width'] >= 120
        number.click(); page.keyboard.type('987.65'); apply.click()
        expect(number).to_have_value('987.65')
        assert not page.evaluate('document.documentElement.scrollWidth > innerWidth')
        page.screenshot(path=str(OUT / 'manual-frequency.png'), full_page=True)
        print('PASS mobile typing and touch apply', flush=True)
        assert not errors, errors
    finally:
        browser.close()
