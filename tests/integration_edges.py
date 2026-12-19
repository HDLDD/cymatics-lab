import io
import os
from pathlib import Path
from PIL import Image, ImageChops, ImageStat
from playwright.sync_api import sync_playwright, expect

OUT = Path('B:/CetExam-tmp/cymatics')
failures = []
with sync_playwright() as p:
    browser = p.chromium.launch(executable_path='C:/Program Files/Google/Chrome/Application/chrome.exe', headless=True,
        env={**os.environ, 'TEMP': str(OUT), 'TMP': str(OUT)},
        args=['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'])
    try:
        for case in ['frequency', 'paused_modes', 'pending_permission']:
            page = browser.new_page(viewport={'width': 1440, 'height': 1000})
            try:
                if case == 'pending_permission':
                    page.add_init_script("""const real = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices); navigator.mediaDevices.getUserMedia = options => new Promise(resolve => { window.finishMic = async () => { const stream = await real(options); window.lateStream = stream; resolve(stream); }; });""")
                page.goto('http://127.0.0.1:5174/', wait_until='networkidle')
                if case == 'frequency':
                    input = page.get_by_label('驱动频率', exact=True)
                    for value in ['1282', '2000', '2000']:
                        input.fill(value)
                        input.press('Tab')
                        expect(input).to_have_value('1282', timeout=1500)
                elif case == 'paused_modes':
                    page.get_by_role('button', name='开始实验').click()
                    expect(page.get_by_text('信号驱动中')).to_be_visible()
                    page.get_by_role('button', name='高级参数', exact=True).click()
                    page.get_by_role('switch', name='自动追踪模态', exact=True).click()
                    page.get_by_role('combobox', name='角向模态 n').select_option('6')
                    page.get_by_role('button', name='关闭高级参数', exact=True).click()
                    page.get_by_role('button', name='暂停实验').click()
                    page.wait_for_timeout(500)  # let the compass ring settle to silence
                    node = page.get_by_label('圆膜模态 6, 2 的波节线')
                    def field_crop():
                        image = Image.open(io.BytesIO(node.screenshot())).convert('RGB')
                        w, h = image.size
                        return image.crop((int(w * 0.36), int(h * 0.36), int(w * 0.64), int(h * 0.64)))
                    first = field_crop()
                    page.wait_for_timeout(350)
                    second = field_crop()
                    change = sum(ImageStat.Stat(ImageChops.difference(first, second)).mean)
                    assert change == 0, f'2D field advanced while 3D was paused: {change}'
                else:
                    page.get_by_role('tab', name='麦克风', exact=True).click()
                    page.get_by_role('button', name='开始实验').click()
                    cancel = page.get_by_role('button', name='取消音频请求', exact=True)
                    expect(cancel).to_be_enabled(timeout=1500)
                    cancel.click()
                    page.get_by_role('tab', name='纯音', exact=True).click()
                    page.get_by_role('button', name='开始实验').click()
                    expect(page.get_by_text('信号驱动中')).to_be_visible()
                    page.evaluate('window.finishMic()')
                    expect(page.get_by_role('tab', name='纯音', exact=True)).to_have_attribute('aria-selected', 'true')
                    assert page.evaluate("window.lateStream.getTracks().every(t => t.readyState === 'ended')")
                    expect(page.get_by_role('button', name='暂停实验')).to_be_enabled()
                print('PASS', case, flush=True)
            except Exception as error:
                failures.append(f'{case}: {error}')
                print('FAIL', case, str(error).split('Call log:')[0], flush=True)
            finally:
                page.close()
        assert not failures, failures
    finally:
        browser.close()
