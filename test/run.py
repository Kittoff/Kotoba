import sys, time
from playwright.sync_api import sync_playwright
EXT='/home/claude/kotoba/ext'
page_name=sys.argv[1]; hover=[tuple(map(int,p.split(','))) for p in sys.argv[2:]]
with sync_playwright() as p:
    ctx=p.chromium.launch_persistent_context('/tmp/kprof-'+page_name, executable_path='/usr/bin/google-chrome', headless=False,
        args=['--headless=new',f'--disable-extensions-except={EXT}',f'--load-extension={EXT}','--no-proxy-server','--autoplay-policy=no-user-gesture-required'], viewport={'width':1000,'height':600})
    time.sleep(1.5)
    for pg in ctx.pages:
        if 'review.html' in pg.url: pg.screenshot(path='shot_review_help.png')
    pg=ctx.new_page()
    logs=[]; pg.on('console', lambda m: logs.append(m.text))
    pg.goto(f'http://127.0.0.1:8811/{page_name}.html')
    pg.evaluate("document.getElementById('v').play()")
    time.sleep(int(__import__("os").environ.get("WAIT","4")))
    pg.screenshot(path=f'shot_{page_name}.png')
    for i,(x,y) in enumerate(hover):
        pg.mouse.move(x,y); time.sleep(1.2)
        pg.screenshot(path=f'shot_{page_name}_hover{i}.png')
        print('paused:', pg.evaluate("document.getElementById('v').paused"))
    sws=[w.url for w in ctx.service_workers]; print('sw', sws)
    print('\n'.join(logs[-10:]))
    ctx.close()
