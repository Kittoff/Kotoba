import time, json
from playwright.sync_api import sync_playwright
EXT='/tmp/ext-test'
with sync_playwright() as p:
    ctx=p.chromium.launch_persistent_context('/tmp/kprof-full', executable_path='/usr/bin/google-chrome', headless=False,
        args=['--headless=new',f'--disable-extensions-except={EXT}',f'--load-extension={EXT}','--no-proxy-server','--autoplay-policy=no-user-gesture-required'], viewport={'width':1280,'height':720})
    ctx.route('https://translate.googleapis.com/**', lambda r: r.fulfill(status=200, content_type='application/json', body=json.dumps([[["[traduction de test] "+r.request.url.split('q=')[-1][:0]+"Je ne voulais pas manger, mais tant pis.", "x"]]])))
    sw=ctx.service_workers[0] if ctx.service_workers else ctx.wait_for_event('serviceworker'); time.sleep(1.5)
    eid=sw.url.split('/')[2]
    sw.evaluate("chrome.storage.local.set({settings:{sidebar:true,dual:true}, words:{'昨日':'known','友達':'known','映画':'known','見る':'known','行く':'known','ありがとう':'known','本当に':'known','彼女':'known','人':'known','日本語':'known','好き':'known','静か':'known'}})")
    pg=ctx.new_page(); logs=[]; pg.on('console', lambda m: logs.append(m.text))
    pg.goto('http://127.0.0.1:8811/track2.html'); pg.evaluate("v=document.getElementById('v'); v.currentTime=4.5; v.play()"); time.sleep(3)
    pg.screenshot(path='n1.png')
    # hover the conjugated word (first word of the line)
    pg.mouse.move(320,423); time.sleep(1.5); pg.screenshot(path='n2.png')
    pg.mouse.move(640,100); time.sleep(0.8)
    pg.mouse.move(1110,414); time.sleep(1.5); pg.screenshot(path='n3.png')
    pg.mouse.move(640,100); time.sleep(0.5)
    pg.mouse.click(1150,500); time.sleep(1.5); print('t après clic', pg.evaluate("document.getElementById('v').currentTime"))
    pg.screenshot(path='n4.png')
    ar=ctx.new_page(); ar.goto('http://127.0.0.1:8811/article.html'); time.sleep(1.5)
    ar.keyboard.down('Shift'); ar.mouse.move(160,170, steps=5); time.sleep(1.5); ar.screenshot(path='n5.png')
    ar.mouse.move(330,206, steps=5); time.sleep(1.5); ar.screenshot(path='n6.png'); ar.keyboard.up('Shift')
    ctx.close()
