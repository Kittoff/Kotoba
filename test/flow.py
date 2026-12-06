import time, sys
from playwright.sync_api import sync_playwright
EXT='/home/claude/kotoba/ext'
clicks=[tuple(map(int,c.split(','))) for c in sys.argv[1:]]
with sync_playwright() as p:
    ctx=p.chromium.launch_persistent_context('/tmp/kprof-flow', executable_path='/usr/bin/google-chrome', headless=False,
        args=['--headless=new',f'--disable-extensions-except={EXT}',f'--load-extension={EXT}','--no-proxy-server','--autoplay-policy=no-user-gesture-required'], viewport={'width':1000,'height':600})
    time.sleep(1.5)
    sw=ctx.service_workers[0] if ctx.service_workers else ctx.wait_for_event('serviceworker')
    eid=sw.url.split('/')[2]
    pg=ctx.new_page()
    pg.goto('http://127.0.0.1:8811/track.html'); pg.evaluate("document.getElementById('v').play()"); time.sleep(3)
    pg.mouse.move(455,462); time.sleep(1.5); pg.screenshot(path='f1.png')
    for (x,y) in clicks:
        pg.mouse.move(x,y,steps=8); time.sleep(0.3); pg.mouse.click(x,y); time.sleep(0.8)
        pg.screenshot(path='f2.png')
        pg.mouse.move(455,462,steps=5); time.sleep(1.5)
    ex=ctx.new_page(); ex.set_viewport_size({'width':420,'height':600}); ex.goto(f'chrome-extension://{eid}/popup.html'); time.sleep(0.5); ex.screenshot(path='popup.png', full_page=True)
    rv=ctx.new_page(); rv.set_viewport_size({'width':1000,'height':800}); rv.goto(f'chrome-extension://{eid}/review.html#reviser'); time.sleep(0.8); rv.screenshot(path='rev1.png')
    rv.keyboard.press('Space'); time.sleep(0.5); rv.screenshot(path='rev2.png', full_page=True)
    rv.goto(f'chrome-extension://{eid}/review.html#cartes'); time.sleep(0.5); rv.screenshot(path='cards.png')
    ctx.close()
