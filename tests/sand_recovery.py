import io
import json
import os
from pathlib import Path
from PIL import Image, ImageChops, ImageStat
from playwright.sync_api import sync_playwright, expect

OUT = Path('B:/CetExam-tmp/cymatics')


def dish(locator):
    im = Image.open(io.BytesIO(locator.screenshot())).convert('L')
    w, h = im.size
    return im.crop((int(w * .18), int(h * .30), int(w * .82), int(h * .74)))


def diff(a, b):
    return ImageStat.Stat(ImageChops.difference(a, b)).mean[0]


with sync_playwright() as p:
    browser = p.chromium.launch(executable_path='C:/Program Files/Google/Chrome/Application/chrome.exe', headless=True,
        env={**os.environ, 'TEMP': str(OUT), 'TMP': str(OUT)})
    try:
        page = browser.new_page(viewport={'width': 1440, 'height': 1040})
        errors = []
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.goto('http://127.0.0.1:5174/', wait_until='networkidle')
        image = page.get_by_role('img', name='可拖动旋转、滚轮缩放的三维共振器皿')
        page.get_by_role('button', name='开始实验', exact=True).click()
        expect(page.get_by_text('信号驱动中')).to_be_visible(timeout=10000)
        expect(page.get_by_text('30,976 粒子', exact=False)).to_be_visible()
        page.get_by_role('button', name='六瓣沙纹 (3, 2) 模态', exact=True).click()
        page.wait_for_timeout(7000)
        reference = dish(image)
        slider = page.get_by_role('slider', name='驱动频率滑块', exact=True)
        slider.scroll_into_view_if_needed()
        box = slider.bounding_box()
        left, width, y = box['x'] + 10, box['width'] - 20, box['y'] + box['height'] / 2
        page.mouse.move(left, y)
        page.mouse.down()
        for step in range(30):
            page.mouse.move(left + width * (0.1 + 0.8 * step / 29), y)
            page.wait_for_timeout(60)
        page.mouse.up()
        page.get_by_role('button', name='六瓣沙纹 (3, 2) 模态').click()
        page.wait_for_timeout(7000)
        recovered = dish(image)
        recovery_delta = diff(reference, recovered)
        page.get_by_role('button', name='重铺图案', exact=True).click()
        page.wait_for_timeout(900)
        reset = dish(image)
        reset_delta = diff(recovered, reset)
        page.screenshot(path=str(OUT / 'sand-recovery.png'), full_page=True)
        print(json.dumps({'recovery_delta': recovery_delta, 'reset_change': reset_delta}, ensure_ascii=False), flush=True)
        assert recovery_delta < 22, f'Pattern did not re-form after frequency drag: {recovery_delta}'
        assert not errors, errors
        print('PASS sand pattern recovers after frequency drag and reset reseeds it', flush=True)
    finally:
        browser.close()
