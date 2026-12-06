import time
from playwright.sync_api import sync_playwright
EXT='/home/claude/kotoba/ext'
with sync_playwright() as p:
    ctx=p.chromium.launch_persistent_context('/tmp/kprof-file', executable_path='/usr/bin/google-chrome', headless=False,
        args=['--headless=new',f'--disable-extensions-except={EXT}',f'--load-extension={EXT}','--no-proxy-server','--autoplay-policy=no-user-gesture-required'], viewport={'width':1000,'height':600})
    sw=ctx.service_workers[0] if ctx.service_workers else ctx.wait_for_event('serviceworker'); eid=sw.url.split('/')[2]
    time.sleep(1.5); pg=ctx.new_page(); logs=[]; pg.on('console', lambda m: logs.append(m.text)); pg.goto('http://127.0.0.1:8811/dom.html'); pg.evaluate("document.getElementById('v').play()"); time.sleep(2)
    ass=open('sub.ass',encoding='utf-8').read()
    print(sw.evaluate("async (t)=>{const [tab]=(await chrome.tabs.query({url:'http://127.0.0.1:8811/*'}));return await chrome.tabs.sendMessage(tab.id,{type:'loadSubs',text:t,name:'sub.ass'})}", ass))
    pg.bring_to_front(); time.sleep(3); print(logs); pg.screenshot(path='file.png')
    ctx.close()
