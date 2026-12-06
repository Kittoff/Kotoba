import time
from playwright.sync_api import sync_playwright
EXT='/home/claude/kotoba/ext'
with sync_playwright() as p:
    ctx=p.chromium.launch_persistent_context('/tmp/kprof-wd', executable_path='/usr/bin/google-chrome', headless=False,
        args=['--headless=new',f'--disable-extensions-except={EXT}',f'--load-extension={EXT}','--no-proxy-server','--autoplay-policy=no-user-gesture-required'])
    sw=ctx.service_workers[0] if ctx.service_workers else ctx.wait_for_event('serviceworker'); eid=sw.url.split('/')[2]
    off=ctx.new_page(); logs=[]; off.on('console', lambda m: logs.append(m.text)); off.on('pageerror', lambda e: logs.append('ERR '+str(e)))
    off.goto(f'chrome-extension://{eid}/offscreen.html')
    off.evaluate("""()=>{const c=new AudioContext();const o=c.createOscillator();o.frequency.value=800;const d=c.createMediaStreamDestination();o.connect(d);o.start();
      navigator.mediaDevices.getUserMedia=async()=>d.stream; window.posts=[]; const orig=chrome.runtime.sendMessage.bind(chrome.runtime);
      chrome.runtime.sendMessage=(m)=>{posts.push(m.type+':'+(m.error||m.on)); return Promise.resolve()}; }""")
    print(off.evaluate("liveStart('x',1,'ja-JP').then(()=>'started',e=>'ERR '+e)"))
    time.sleep(2); print('level', off.evaluate("live && level().toFixed(3)"))
    time.sleep(10)
    print(off.evaluate("({posts, live: !!live})"))
    print(logs[:5])
    ctx.close()
