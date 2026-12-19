import io
import os
from pathlib import Path
from PIL import Image
from playwright.sync_api import sync_playwright, expect

OUT = Path('B:/CetExam-tmp/cymatics')
with sync_playwright() as p:
    browser = p.chromium.launch(executable_path='C:/Program Files/Google/Chrome/Application/chrome.exe', headless=True,
        env={**os.environ, 'TEMP': str(OUT), 'TMP': str(OUT)})
    try:
        page = browser.new_page(viewport={'width': 1440, 'height': 1040}, accept_downloads=True)
        page.goto('http://127.0.0.1:5174/', wait_until='networkidle')
        failures = []
        node = page.get_by_label('圆膜模态 3, 2 的波节线')
        rect = node.bounding_box()
        if rect['width'] < 260 or rect['height'] < 260:
            failures.append(f'Prominent nodal image must be >=260px, was {rect}')
        tab = page.get_by_role('tab', name='纯音', exact=True).bounding_box()
        if tab['height'] < 44:
            failures.append(f'Source touch target must be >=44px, was {tab}')
        for label in ['导入音乐', '高级参数', '频率增加 10 Hz', '频率降低 10 Hz', '保存图像', '恢复初始图案', '重铺图案']:
            button = page.get_by_role('button', name=label, exact=True)
            if button.count() != 1:
                failures.append(f'Missing direct action: {label}')
            elif button.bounding_box()['height'] < 44:
                failures.append(f'Touch target too small: {label}')
        assert not failures, '\n'.join(failures)
        assert page.get_by_role('slider', name='介质阻尼', exact=True).count() == 0
        page.get_by_role('button', name='频率增加 10 Hz').click()
        expect(page.get_by_label('驱动频率', exact=True)).to_have_value('456.48')
        page.get_by_role('button', name='频率降低 10 Hz').click()
        expect(page.get_by_label('驱动频率', exact=True)).to_have_value('446.48')
        page.get_by_role('button', name='高级参数', exact=True).click()
        expect(page.get_by_role('slider', name='介质阻尼', exact=True)).to_be_visible()
        page.get_by_role('button', name='关闭高级参数', exact=True).click()
        with page.expect_download() as download:
            page.get_by_role('button', name='保存图像', exact=True).click()
        item = download.value
        assert item.suggested_filename.endswith('.png')
        path = OUT / item.suggested_filename
        item.save_as(str(path))
        image = Image.open(path)
        assert image.width >= 640 and image.height >= 640
        page.screenshot(path=str(OUT / 'redesign-desktop.png'), full_page=True)
        page.set_viewport_size({'width': 390, 'height': 844})
        page.get_by_role('button', name='编辑信号', exact=True).click()
        frequency = page.get_by_label('驱动频率', exact=True)
        box = frequency.bounding_box()
        assert 0 <= box['y'] and box['y'] + box['height'] < 744, box
        assert not page.evaluate('document.documentElement.scrollWidth > innerWidth')
        for label in ['导入音乐', '频率增加 10 Hz', '频率降低 10 Hz']:
            box = page.get_by_role('button', name=label, exact=True).bounding_box()
            assert box['width'] >= 44 and box['height'] >= 44, (label, box)
        page.screenshot(path=str(OUT / 'redesign-mobile-controls.png'))
        page.evaluate('window.scrollTo(0,0)')
        page.screenshot(path=str(OUT / 'redesign-mobile.png'), full_page=True)
        print('PASS prominent diagrams, touch targets, advanced disclosure, frequency steps, PNG export, mobile signal access')
    finally:
        browser.close()
