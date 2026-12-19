import io
import json
import math
import os
import re
import struct
import time
import wave
from pathlib import Path
from PIL import Image, ImageChops, ImageStat
from playwright.sync_api import sync_playwright, expect

OUT = Path('B:/CetExam-tmp/cymatics')
TONE = OUT / 'quiet-440.wav'
with wave.open(str(TONE), 'wb') as f:
    f.setnchannels(1)
    f.setsampwidth(2)
    f.setframerate(48000)
    samples = b''.join(struct.pack('<h', round(32767 * .025 * math.sin(2 * math.pi * 440 * i / 48000))) for i in range(48000 * 12))
    f.writeframes(samples)
(OUT / 'invalid.wav').write_bytes(b'not an audio file')


def center_image(locator):
    im = Image.open(io.BytesIO(locator.screenshot())).convert('RGB')
    w, h = im.size
    return im.crop((int(w * .26), int(h * .32), int(w * .73), int(h * .73)))


def difference(a, b):
    return sum(ImageStat.Stat(ImageChops.difference(a, b)).mean) / 3


with sync_playwright() as p:
    browser = p.chromium.launch(
        executable_path='C:/Program Files/Google/Chrome/Application/chrome.exe', headless=True,
        env={**os.environ, 'TEMP': str(OUT), 'TMP': str(OUT)},
        args=['--use-fake-device-for-media-stream'],
    )
    try:
        context = browser.new_context(viewport={'width': 1440, 'height': 1000}, device_scale_factor=1)
        page = context.new_page()
        errors, posts = [], []
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.on('console', lambda m: errors.append(m.text) if m.type == 'error' else None)
        page.on('request', lambda r: posts.append(r.url) if r.method == 'POST' else None)
        page.goto('http://127.0.0.1:5174/', wait_until='networkidle')
        frequency = page.get_by_label('驱动频率', exact=True)
        frequency.fill('440')
        frequency.press('Tab')
        expect(frequency).to_have_value('440')
        page.get_by_role('button', name='开始实验').click()
        expect(page.get_by_text('信号驱动中')).to_be_visible(timeout=15000)
        expect(page.get_by_label('当前强谱峰')).to_contain_text(re.compile(r'440\.\d'))
        print('PASS real WebAudio 440 Hz measurement', flush=True)

        frequency.fill('-1')
        frequency.press('Tab')
        expect(frequency).to_have_value('40')
        frequency.fill('2000')
        frequency.press('Tab')
        expect(frequency).to_have_value('1282')
        frequency.fill('')
        frequency.press('Tab')
        expect(frequency).to_have_value('1282')
        print('PASS frequency boundary and empty input', flush=True)

        page.get_by_role('button', name='十瓣星芒 (5, 2) 模态').click()
        expect(page.locator('.mode-value')).to_have_text('(5, 2)', timeout=15000)
        image_canvas = page.get_by_role('img', name='可拖动旋转、滚轮缩放的三维共振器皿')
        page.wait_for_timeout(800)
        moving_a = center_image(image_canvas)
        page.wait_for_timeout(300)
        moving_b = center_image(image_canvas)
        moving_diff = difference(moving_a, moving_b)
        assert moving_diff > .2, f'Liquid must actually move: {moving_diff}'
        page.screenshot(path=str(OUT / 'water-final.png'), full_page=True)
        page.get_by_role('button', name='暂停实验').click()
        expect(page.get_by_text('实验已暂停')).to_be_visible()
        frozen_a = center_image(image_canvas)
        page.wait_for_timeout(350)
        frozen_b = center_image(image_canvas)
        frozen_diff = difference(frozen_a, frozen_b)
        assert frozen_diff < .1, f'Paused geometry changed: {frozen_diff}'
        print(json.dumps({'PASS liquid motion and exact pause': {'moving_pixel_difference': moving_diff, 'paused_pixel_difference': frozen_diff}}), flush=True)

        page.get_by_role('button', name='开始实验').click()
        page.get_by_role('button', name='高级参数', exact=True).click()
        page.get_by_role('switch', name='自动追踪模态', exact=True).click()
        page.get_by_role('combobox', name='角向模态 n').select_option('6')
        page.get_by_role('combobox', name='径向模态 m').select_option('3')
        expect(page.locator('.mode-value')).to_have_text('(6, 3)')
        expect(page.get_by_text('手动固定几何模态，音频仍控制振幅。')).to_be_visible()
        page.get_by_role('slider', name='振动幅度', exact=True).focus()
        page.get_by_role('slider', name='振动幅度', exact=True).press('Home')
        expect(page.get_by_role('slider', name='振动幅度', exact=True)).to_have_value('0')
        page.get_by_role('button', name='关闭高级参数', exact=True).click()
        page.wait_for_timeout(800)
        zero_a = center_image(image_canvas)
        page.wait_for_timeout(300)
        zero_b = center_image(image_canvas)
        assert difference(zero_a, zero_b) < .5, 'Zero amplitude should settle to a static surface'
        print('PASS manual modes and zero-amplitude physical response', flush=True)

        page.get_by_role('button', name='黑色棘冠 (4, 2) 模态').click()
        expect(page.locator('.mode-value')).to_have_text('(4, 2)', timeout=15000)
        page.wait_for_timeout(800)
        page.screenshot(path=str(OUT / 'ferro-final.png'), full_page=True)
        page.get_by_role('button', name='俯视器皿', exact=True).click()
        top = center_image(image_canvas)
        page.get_by_role('button', name='重置三维视角', exact=True).click()
        assert difference(top, center_image(image_canvas)) > 1
        page.get_by_role('button', name='金属细沙', exact=True).click()
        page.get_by_role('button', name='高级参数', exact=True).click()
        page.get_by_role('combobox', name='渲染精度').select_option('high')
        page.get_by_role('button', name='关闭高级参数', exact=True).click()
        expect(page.get_by_text('50,176 粒子', exact=False)).to_be_visible()
        page.get_by_role('button', name='高级参数', exact=True).click()
        page.get_by_role('combobox', name='渲染精度').select_option('balanced')
        page.get_by_role('button', name='关闭高级参数', exact=True).click()
        expect(page.get_by_text('30,976 粒子', exact=False)).to_be_visible()
        print('PASS ferro rendering, camera presets, actual particle quality counts', flush=True)

        page.get_by_role('tab', name='音景', exact=True).click()
        expect(page.get_by_role('button', name='开始实验')).to_be_enabled()
        page.get_by_role('button', name='开始实验').click()
        expect(page.get_by_text('信号驱动中')).to_be_visible(timeout=15000)
        expect(page.get_by_label('当前强谱峰')).not_to_have_text('等待音频输入')
        page.get_by_role('tab', name='文件', exact=True).click()
        expect(page.get_by_role('button', name='开始实验')).to_be_disabled()
        page.get_by_label('上传本地音频').set_input_files(str(TONE))
        expect(page.get_by_role('region', name='音频播放控制').get_by_text('quiet-440.wav', exact=True)).to_be_visible(timeout=15000)
        expect(page.get_by_role('slider', name='播放进度')).to_have_attribute('max', '12')
        page.get_by_role('slider', name='播放进度').focus()
        page.get_by_role('slider', name='播放进度').press('ArrowRight')
        expect(page.get_by_role('slider', name='播放进度')).to_have_value('0.1')
        page.get_by_role('button', name='开始实验').click()
        expect(page.get_by_label('当前强谱峰')).to_contain_text(re.compile(r'440\.\d'), timeout=15000)
        page.get_by_role('button', name='高级参数', exact=True).click()
        expect(page.get_by_role('switch', name=re.compile('自动视觉增益 AGC 1[012]'))).to_be_checked(timeout=10000)
        page.get_by_role('switch', name=re.compile('自动视觉增益')).click()
        expect(page.get_by_role('switch', name='自动视觉增益 AGC 1.0×')).not_to_be_checked()
        page.get_by_role('button', name='关闭高级参数', exact=True).click()
        page.get_by_role('button', name='暂停实验').click()
        page.get_by_label('上传本地音频').set_input_files(str(OUT / 'invalid.wav'))
        expect(page.get_by_role('alert')).to_contain_text('无法解码', timeout=15000)
        expect(page.get_by_role('region', name='音频播放控制').get_by_text('quiet-440.wav', exact=True)).to_be_visible()
        page.get_by_role('button', name='开始实验').click()
        expect(page.get_by_text('信号驱动中')).to_be_visible()
        page.get_by_role('slider', name='播放进度').focus()
        page.get_by_role('slider', name='播放进度').press('End')
        expect(page.get_by_role('button', name='开始实验')).to_be_visible(timeout=5000)
        replay_start = time.monotonic()
        page.get_by_role('button', name='开始实验').click()
        expect(page.get_by_text('信号驱动中')).to_be_visible(timeout=5000)
        replay_position = float(page.get_by_role('slider', name='播放进度').input_value())
        wall_elapsed = time.monotonic() - replay_start
        print(json.dumps({'replay_position': replay_position, 'wall_seconds_including_browser_actions': wall_elapsed}), flush=True)
        assert 0 <= replay_position <= wall_elapsed + .35, 'Replay must start at zero, not resume the end offset'
        assert not posts, f'Local audio must not upload: {posts}'
        print('PASS demo, local file seek/replay, AGC, invalid-file recovery, no uploads', flush=True)

        page.get_by_role('tab', name='麦克风', exact=True).click()
        permission_session = browser.new_browser_cdp_session()
        context_ids = permission_session.send('Target.getBrowserContexts')['browserContextIds']
        assert len(context_ids) == 1
        permission_args = {'permission': {'name': 'microphone'}, 'setting': 'denied', 'origin': 'http://127.0.0.1:5174', 'browserContextId': context_ids[0]}
        permission_session.send('Browser.setPermission', permission_args)
        assert page.evaluate("navigator.permissions.query({name:'microphone'}).then(p => p.state)") == 'denied'
        page.get_by_role('button', name='开始实验').click()
        expect(page.get_by_role('alert')).to_contain_text('麦克风权限未获允许', timeout=15000)
        permission_args['setting'] = 'granted'
        permission_session.send('Browser.setPermission', permission_args)
        page.get_by_role('button', name='开始实验').click()
        expect(page.get_by_role('button', name='暂停实验')).to_be_visible(timeout=15000)
        expect(page.get_by_role('slider', name='播放音量')).to_be_disabled()
        page.get_by_role('button', name='暂停实验').click()
        expect(page.get_by_label('当前强谱峰')).to_have_text('等待音频输入')
        print('PASS browser synthetic microphone capture and pause (not physical microphone)', flush=True)

        page.get_by_role('button', name='科学说明').click()
        expect(page.get_by_role('dialog')).to_contain_text('金属薄板')
        page.keyboard.press('Escape')
        expect(page.get_by_role('dialog')).to_have_count(0)
        page.get_by_role('button', name='六瓣沙纹 (3, 2) 模态').click()
        page.set_viewport_size({'width': 390, 'height': 844})
        page.evaluate('window.scrollTo(0,0)')
        assert not page.evaluate('document.documentElement.scrollWidth > innerWidth'), 'Mobile horizontal overflow'
        page.screenshot(path=str(OUT / 'mobile-final.png'), full_page=True)
        page.get_by_role('button', name='开始实验').click()
        expect(page.get_by_text('信号驱动中')).to_be_visible(timeout=15000)
        page.get_by_role('button', name='暂停实验').click()
        print('PASS mobile layout and play/pause', flush=True)
        assert not errors, errors
        print(json.dumps({'PASS all browser regressions': True, 'console_errors': errors, 'unexpected_uploads': posts}, ensure_ascii=False), flush=True)
    finally:
        browser.close()
