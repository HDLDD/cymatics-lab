import io
import json
import os
from pathlib import Path
from PIL import Image
from playwright.sync_api import sync_playwright, expect

OUT = Path('B:/CetExam-tmp/cymatics')


def dish_gray(locator):
    im = Image.open(io.BytesIO(locator.screenshot())).convert('L')
    w, h = im.size
    return im.crop((int(w * .18), int(h * .30), int(w * .82), int(h * .74)))


def annulus_ratio(im):
    w, h = im.size
    cx, cy, R = w / 2, h / 2, min(w, h) * .46
    inner = outer = 0
    for y in range(0, h, 2):
        for x in range(0, w, 2):
            r = ((x - cx) ** 2 + (y - cy) ** 2) ** .5 / R
            if r > 1:
                continue
            bright = im.getpixel((x, y)) > 120
            if not bright:
                continue
            if r > .86:
                outer += 1
            elif r < .86:
                inner += 1
    return outer, inner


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
        frequency = page.get_by_label('驱动频率', exact=True)
        # Dwell at the lowest mapped mode, where the only nodal set is the rim.
        frequency.fill('40')
        frequency.press('Tab')
        page.get_by_role('button', name='重铺图案', exact=True).click()
        page.wait_for_timeout(6000)
        low_outer, low_inner = annulus_ratio(dish_gray(image))
        # Return to a mid mode and let the sand reorganize.
        frequency.fill('447')
        frequency.press('Tab')
        page.wait_for_timeout(6000)
        back_outer, back_inner = annulus_ratio(dish_gray(image))
        page.get_by_role('button', name='重铺图案', exact=True).click()
        page.wait_for_timeout(1200)
        reset_outer, reset_inner = annulus_ratio(dish_gray(image))
        page.screenshot(path=str(OUT / 'low-frequency-recovery.png'), full_page=True)
        print(json.dumps({'40Hz': [low_outer, low_inner], 'back447': [back_outer, back_inner], 'reset447': [reset_outer, reset_inner]}, ensure_ascii=False), flush=True)
        # After returning, grains must populate the interior rather than stay pinned at the rim.
        assert back_inner > 0.35 * (back_inner + back_outer), f'Sand stayed pinned to the rim: {back_inner} inner vs {back_outer} outer'
        assert not errors, errors
        print('PASS sand redistributes from rim to interior after low-frequency dwell', flush=True)
    finally:
        browser.close()
