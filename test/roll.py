import time
from playwright.sync_api import sync_playwright
EXT='/tmp/ext-test'
with sync_playwright() as p:
    ctx=p.chromium.launch_persistent_context('/tmp/kprof-roll', executable_path='/usr/bin/google-chrome', headless=False,
        args=['--headless=new',f'--disable-extensions-except={EXT}',f'--load-extension={EXT}','--no-proxy-server','--autoplay-policy=no-user-gesture-required'], viewport={'width':1000,'height':600})
    sw=ctx.service_workers[0] if ctx.service_workers else ctx.wait_for_event('serviceworker'); time.sleep(1.5); eid=sw.url.split('/')[2]
    sw.evaluate("chrome.storage.local.set({settings:{dual:true}})")
    pg=ctx.new_page(); pg.goto('http://127.0.0.1:8811/roll.html'); pg.evaluate("document.getElementById('v').play()")
    for i in range(3):
        time.sleep(1.0); pg.screenshot(path=f'roll{i}.png')
    pp=ctx.new_page(); pp.goto(f'chrome-extension://{eid}/popup.html'); pp.click('#trTest'); time.sleep(2); print('test popup:', pp.inner_text('#trTestMsg'))
    ctx.close()
