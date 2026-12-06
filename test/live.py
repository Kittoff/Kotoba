import time
from playwright.sync_api import sync_playwright
EXT='/home/claude/kotoba/ext'
with sync_playwright() as p:
    ctx=p.chromium.launch_persistent_context('/tmp/kprof-live', executable_path='/usr/bin/google-chrome', headless=False,
        args=['--headless=new',f'--disable-extensions-except={EXT}',f'--load-extension={EXT}','--no-proxy-server','--autoplay-policy=no-user-gesture-required'], viewport={'width':1000,'height':600})
    sw=ctx.service_workers[0] if ctx.service_workers else ctx.wait_for_event('serviceworker'); time.sleep(1.5)
    eid=sw.url.split('/')[2]
    pg=ctx.new_page(); pg.goto('http://127.0.0.1:8811/dom.html'); pg.evaluate("document.getElementById('v').play()"); time.sleep(1)
    # make offscreen + check API presence
    print(sw.evaluate("async()=>{await chrome.runtime.sendMessage; return 1}"))
    off=ctx.new_page(); off.goto(f'chrome-extension://{eid}/offscreen.html'); print('SR dispo:', off.evaluate("!!(self.SpeechRecognition||self.webkitSpeechRecognition)")); off.close()
    pg.bring_to_front()
    send="async(m)=>{const [t]=await chrome.tabs.query({url:'http://127.0.0.1:8811/*'}); await chrome.tabs.sendMessage(t.id,m).catch(()=>{}); return t.id}"
    sw.evaluate(send, {'type':'liveState','on':True})
    sw.evaluate(send, {'type':'liveSub','text':'えっと、今日は','final':False}); time.sleep(0.8)
    sw.evaluate(send, {'type':'liveSub','text':'えっと、今日はいい天気ですね','final':True}); time.sleep(1.5)
    pg.screenshot(path='live.png')
    print(sw.evaluate("async()=>{const [t]=await chrome.tabs.query({url:'http://127.0.0.1:8811/*'});return (await chrome.scripting.executeScript({target:{tabId:t.id},func:()=>window.__kotobaStatus()}))[0].result}"))
    ctx.close()
