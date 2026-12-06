import time
from playwright.sync_api import sync_playwright
EXT='/tmp/ext-test'
with sync_playwright() as p:
    ctx=p.chromium.launch_persistent_context('/tmp/kprof-fr', executable_path='/usr/bin/google-chrome', headless=False,
        args=['--headless=new',f'--disable-extensions-except={EXT}',f'--load-extension={EXT}','--no-proxy-server','--autoplay-policy=no-user-gesture-required'], viewport={'width':1000,'height':600})
    sw=ctx.service_workers[0] if ctx.service_workers else ctx.wait_for_event('serviceworker'); time.sleep(1.5); eid=sw.url.split('/')[2]
    sw.evaluate("chrome.storage.local.set({settings:{frOnly:true}})")
    pg=ctx.new_page(); pg.goto('http://127.0.0.1:8811/track2.html'); pg.evaluate("document.getElementById('v').play()"); time.sleep(3)
    pg.mouse.move(500,470); time.sleep(0.6); pg.screenshot(path='fr1.png')
    # transcription simulée (phrase en cours puis finale) sur une page sans sous-titres
    pg2=ctx.new_page(); pg2.goto('http://127.0.0.1:8811/dom.html'); pg2.evaluate("document.querySelector('.mysubs').remove(); document.getElementById('v').play()"); time.sleep(1.5)
    send="async(m)=>{const [t]=await chrome.tabs.query({url:'http://127.0.0.1:8811/dom.html'}); await chrome.tabs.sendMessage(t.id,m).catch(()=>{})}"
    sw.evaluate(send, {'type':'liveState','on':True})
    sw.evaluate(send, {'type':'liveSub','text':'昨日は友達と','final':False}); time.sleep(1.5); pg2.screenshot(path='fr2.png')
    pp=ctx.new_page(); pp.set_viewport_size({'width':420,'height':800}); pp.goto(f'chrome-extension://{eid}/popup.html'); time.sleep(0.5)
    print('mode popup =', pp.eval_on_selector('#mode','e=>e.value'))
    pp.select_option('#mode','both'); time.sleep(0.3)
    pg.bring_to_front(); time.sleep(1.5); pg.screenshot(path='fr3.png')
    ctx.close()
