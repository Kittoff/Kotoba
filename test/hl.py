import time
from playwright.sync_api import sync_playwright
EXT='/tmp/ext-test'
with sync_playwright() as p:
    ctx=p.chromium.launch_persistent_context('/tmp/kprof-hl', executable_path='/usr/bin/google-chrome', headless=False,
        args=['--headless=new',f'--disable-extensions-except={EXT}',f'--load-extension={EXT}','--no-proxy-server'], viewport={'width':1280,'height':720})
    sw=ctx.service_workers[0] if ctx.service_workers else ctx.wait_for_event('serviceworker'); time.sleep(1.5)
    ar=ctx.new_page(); ar.goto('http://127.0.0.1:8811/article.html'); time.sleep(1)
    ar.keyboard.down('Shift'); ar.mouse.move(600,145); time.sleep(1.5); ar.screenshot(path='n7.png'); ar.mouse.move(452,229); time.sleep(1.5); ar.screenshot(path='n8.png'); ar.mouse.move(900,500); time.sleep(1); print('popup après sortie:', 'ok')
    print('size', ar.evaluate("CSS.highlights.size"), [s.textContent for s in []])
    print(ar.evaluate("[...document.querySelectorAll('style')].map(s=>s.textContent.slice(0,80))"))
    ar.screenshot(path='n9.png'); ar.keyboard.up('Shift')
    ctx.close()
