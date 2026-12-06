import time
from playwright.sync_api import sync_playwright
EXT='/home/claude/kotoba/ext'
with sync_playwright() as p:
    ctx=p.chromium.launch_persistent_context('/tmp/kprof-pop', executable_path='/usr/bin/google-chrome', headless=False,
        args=['--headless=new',f'--disable-extensions-except={EXT}',f'--load-extension={EXT}','--no-proxy-server'])
    sw=ctx.service_workers[0] if ctx.service_workers else ctx.wait_for_event('serviceworker'); eid=sw.url.split('/')[2]
    pp=ctx.new_page(); pp.set_viewport_size({'width':330,'height':900}); pp.goto(f'chrome-extension://{eid}/popup.html'); time.sleep(0.8)
    pp.screenshot(path='popup17.png', clip={'x':0,'y':0,'width':330,'height':260})
    ctx.close()
