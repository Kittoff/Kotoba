import time, json, sys
import numpy as np
from playwright.sync_api import sync_playwright
EXT='/home/claude/kotoba/ext'
with sync_playwright() as p:
    ctx=p.chromium.launch_persistent_context('/tmp/kprof-iso', executable_path='/usr/bin/google-chrome', headless=False,
        args=['--headless=new',f'--disable-extensions-except={EXT}',f'--load-extension={EXT}','--no-proxy-server','--autoplay-policy=no-user-gesture-required'])
    sw=ctx.service_workers[0] if ctx.service_workers else ctx.wait_for_event('serviceworker'); eid=sw.url.split('/')[2]
    for mix in ['mix_film','mix_musique_stereo']:
      for iso in [False, True]:
        pg=ctx.new_page(); errs=[]; pg.on('pageerror', lambda e: errs.append(str(e))); pg.on('console', lambda m: errs.append(m.text) if m.type in ('error','warning') else None)
        pg.goto(f'chrome-extension://{eid}/offscreen.html'); time.sleep(0.5)
        res=pg.evaluate("""async ([mix, iso]) => {
          // faux onglet : on lit le mélange de test à la place du son capturé
          const a = new Audio('http://127.0.0.1:8811/' + mix + '.wav'); a.crossOrigin = 'anonymous';
          navigator.mediaDevices.getUserMedia = async () => { const c = new AudioContext({sampleRate:48000}); const s = c.createMediaElementSource(a); const d = c.createMediaStreamDestination(); d.channelCount = 2; s.connect(d); await a.play(); return d.stream; };
          window.startRecognition = () => {};   // pas de reconnaissance ici (pas d'accès réseau)
          window.livePost = () => {};
          await liveStart('x', 1, 'ja-JP', { voiceIso: iso });
          // enregistrement de ce que recevrait la reconnaissance
          const rec = live.ctx.createScriptProcessor(4096, 1, 1); const chunks = []; const vads = [];
          rec.onaudioprocess = (e) => { chunks.push(Float32Array.from(e.inputBuffer.getChannelData(0))); vads.push(live.vad); };
          live.analyser.connect(rec); rec.connect(live.ctx.destination);
          await new Promise(r => setTimeout(r, 11500));
          const n = chunks.reduce((s, c) => s + c.length, 0), out = new Float32Array(n); let o = 0; for (const c of chunks) { out.set(c, o); o += c.length; }
          const st = { iso: live.iso, vadMax: Math.max(...vads), vadMin: Math.min(...vads) };
          await liveStop();
          return { st, data: Array.from(out) };
        }""", [mix, iso])
        np.array(res['data'],np.float32).tofile(f'iso_{mix}_{int(iso)}.f32')
        print(mix, 'isolation' if iso else 'sans', res['st'], 'erreurs:', errs[:3])
        pg.close()
    ctx.close()
