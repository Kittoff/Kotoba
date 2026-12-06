import time
from playwright.sync_api import sync_playwright
EXT='/home/claude/kotoba/ext'
with sync_playwright() as p:
    ctx=p.chromium.launch_persistent_context('/tmp/kprof-diag', executable_path='/usr/bin/google-chrome', headless=False,
        args=['--headless=new',f'--disable-extensions-except={EXT}',f'--load-extension={EXT}','--no-proxy-server','--autoplay-policy=no-user-gesture-required'], viewport={'width':1000,'height':600})
    sw=ctx.service_workers[0] if ctx.service_workers else ctx.wait_for_event('serviceworker'); time.sleep(1.5)
    pg=ctx.new_page(); pg.goto('http://127.0.0.1:8811/track.html'); pg.evaluate("document.getElementById('v').play()"); time.sleep(2)
    q="async()=>{const [t]=await chrome.tabs.query({url:'http://127.0.0.1:8811/*'});return (await chrome.scripting.executeScript({target:{tabId:t.id,allFrames:true},func:()=>window.__kotobaStatus?window.__kotobaStatus():null})).map(r=>r.result)}"
    print('avant', sw.evaluate(q))
    sw.evaluate("async()=>{const [t]=await chrome.tabs.query({url:'http://127.0.0.1:8811/*'});await chrome.scripting.executeScript({target:{tabId:t.id,allFrames:true},files:['content.js']})}")
    time.sleep(1); pg.evaluate("document.getElementById('v').currentTime=12"); time.sleep(2)
    print('après', sw.evaluate(q))
    print('overlays', pg.evaluate("document.querySelectorAll('kotoba-overlay').length"))
    pg.screenshot(path='diag.png'); ctx.close()
