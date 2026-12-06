import time
from playwright.sync_api import sync_playwright
EXT='/home/claude/kotoba/ext'
with sync_playwright() as p:
    ctx=p.chromium.launch_persistent_context('/tmp/kprof-sr', executable_path='/usr/bin/google-chrome', headless=False,
        args=['--headless=new',f'--disable-extensions-except={EXT}',f'--load-extension={EXT}','--no-proxy-server','--autoplay-policy=no-user-gesture-required'])
    sw=ctx.service_workers[0] if ctx.service_workers else ctx.wait_for_event('serviceworker'); eid=sw.url.split('/')[2]
    off=ctx.new_page(); off.goto(f'chrome-extension://{eid}/offscreen.html')
    print(off.evaluate("""()=>new Promise(res=>{const c=new AudioContext();const o=c.createOscillator();const d=c.createMediaStreamDestination();o.connect(d);o.start();
      const R=self.SpeechRecognition||self.webkitSpeechRecognition;const r=new R();r.lang='ja-JP';r.continuous=true;r.interimResults=true;
      const ev=[];r.onstart=()=>ev.push('start');r.onerror=e=>ev.push('error:'+e.error);r.onend=()=>{ev.push('end');res(ev)};
      try{r.start(d.stream.getAudioTracks()[0]);ev.push('started-call-ok')}catch(e){res(['throw '+e])}
      setTimeout(()=>{ev.push('timeout');res(ev)},8000)})"""))
    ctx.close()
