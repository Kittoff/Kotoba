import time
from playwright.sync_api import sync_playwright
EXT='/home/claude/kotoba/ext'
with sync_playwright() as p:
    ctx=p.chromium.launch_persistent_context('/tmp/kprof-dbg2', executable_path='/usr/bin/google-chrome', headless=False,
        args=['--headless=new',f'--disable-extensions-except={EXT}',f'--load-extension={EXT}','--no-proxy-server'])
    time.sleep(1.5)
    sw=ctx.service_workers[0]; eid=sw.url.split('/')[2]
    pg=ctx.new_page(); logs=[]; pg.on('console', lambda m: logs.append(m.type+': '+m.text)); pg.on('pageerror', lambda e: logs.append('ERR '+str(e)))
    pg.goto(f'chrome-extension://{eid}/offscreen.html')
    time.sleep(8)
    print(pg.evaluate("ready.then(a=>JSON.stringify(a.analyze('日本語')).slice(0,200), e=>'REJ '+e)"))
    print('\n'.join(logs[:20]))
    ctx.close()
