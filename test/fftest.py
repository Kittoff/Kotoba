import time
from playwright.sync_api import sync_playwright
EXT='/home/claude/kotoba/ext'
with sync_playwright() as p:
    ctx=p.chromium.launch_persistent_context('/tmp/kprof-ff', executable_path='/usr/bin/google-chrome', headless=False,
        args=['--headless=new',f'--disable-extensions-except={EXT}',f'--load-extension={EXT}','--no-proxy-server'])
    sw=ctx.service_workers[0] if ctx.service_workers else ctx.wait_for_event('serviceworker'); eid=sw.url.split('/')[2]
    pg=ctx.new_page(); pg.goto(f'chrome-extension://{eid}/_fftest.html')
    print(pg.evaluate("kotobaEngine.handle({type:'analyze',text:'猫が好きです'}).then(r=>r.lines[0].map(t=>t.text+':'+t.kind).join(' '))"))
    print(pg.evaluate("kotobaEngine.handle({type:'lookup',token:{text:'猫',base:'猫',baseReading:'ねこ',headText:'猫',reading:'ねこ'}}).then(r=>r.entries[0].s[0][1])"))
    ctx.close()
