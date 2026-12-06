import time
from playwright.sync_api import sync_playwright
EXT='/home/claude/kotoba/ext'
with sync_playwright() as p:
    ctx=p.chromium.launch_persistent_context('/tmp/kprof-dbg3', executable_path='/usr/bin/google-chrome', headless=False,
        args=['--headless=new',f'--disable-extensions-except={EXT}',f'--load-extension={EXT}','--no-proxy-server'])
    time.sleep(1.5)
    sw=ctx.service_workers[0]; eid=sw.url.split('/')[2]
    pg=ctx.new_page(); logs=[]; pg.on('console', lambda m: logs.append(m.type+': '+m.text)); pg.on('pageerror', lambda e: logs.append('ERR '+str(e)))
    pg.goto(f'chrome-extension://{eid}/offscreen.html', wait_until='domcontentloaded')
    print(pg.evaluate("fetch('dict/kuromoji/unk.dat.gz').then(r=>r.arrayBuffer()).then(b=>{const u=new Uint8Array(b);return b.byteLength+' '+u[0]+' '+u[1]})"))
    print(pg.evaluate("Promise.race([ready.then(()=>'ok',e=>'REJ '+e), new Promise(r=>setTimeout(()=>r('timeout'),15000))])"))
    print('\n'.join(logs[:20]))
    ctx.close()
