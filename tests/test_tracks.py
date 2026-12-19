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
        page.wait_for_timeout(700)
        color = page.evaluate("""() => { const c=document.querySelector('.wave-canvas'); const d=c.getContext('2d').getImageData(0,0,c.width,c.height).data; let best=[0,0,0],score=-1; for(let i=0;i<d.length;i+=4){const s=d[i]+d[i+1]+d[i+2]; if(s>score){score=s;best=[d[i],d[i+1],d[i+2]];}} return best; }""")
        assert min(color) > 190 and max(color) - min(color) < 20, color
        page.get_by_role('tab', name='文件', exact=True).click()
        page.get_by_role('button', name='低频律动', exact=True).click()
        expect(page.get_by_role('region', name='音频播放控制')).to_contain_text('低频律动.mp3', timeout=15000)
        expect(page.get_by_text('信号驱动中')).to_be_visible(timeout=10000)
        expect(page.get_by_label('当前强谱峰')).to_contain_text('55.0', timeout=8000)
        page.get_by_role('button', name='和弦漂流', exact=True).click()
        expect(page.get_by_role('region', name='音频播放控制')).to_contain_text('和弦漂流.mp3', timeout=15000)
        page.wait_for_timeout(1200)
        expect(page.get_by_label('当前强谱峰')).to_contain_text('220.0', timeout=8000)
        page.get_by_role('button', name='节拍织体', exact=True).click()
        expect(page.get_by_role('region', name='音频播放控制')).to_contain_text('节拍织体.mp3', timeout=15000)
        expect(page.get_by_text('信号驱动中')).to_be_visible()
        page.get_by_role('button', name='暂停实验', exact=True).click()
        assert not errors, errors
        print('PASS white waveform and three built-in original test tracks')
    finally:
        browser.close()
