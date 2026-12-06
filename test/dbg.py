import time
from playwright.sync_api import sync_playwright
EXT='/home/claude/kotoba/ext'
with sync_playwright() as p:
    ctx=p.chromium.launch_persistent_context('/tmp/kprof-dbg', executable_path='/usr/bin/google-chrome', headless=False,
        args=['--headless=new',f'--disable-extensions-except={EXT}',f'--load-extension={EXT}','--no-proxy-server'])
    time.sleep(1.5)
    sw=ctx.service_workers[0]; eid=sw.url.split('/')[2]
    pg=ctx.new_page(); pg.goto(f'chrome-extension://{eid}/popup.html')
    t=time.time()
    print(pg.evaluate("chrome.runtime.sendMessage({type:'analyze',text:'日本語を勉強しています'})"), time.time()-t)
    print(pg.evaluate("chrome.runtime.sendMessage({type:'lookup',token:{text:'勉強',base:'勉強',baseReading:'べんきょう',headText:'勉強',reading:'べんきょう'}})"))
    ctx.close()
