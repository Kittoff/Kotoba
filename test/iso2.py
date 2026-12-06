import time, json, sys
import numpy as np
from playwright.sync_api import sync_playwright
EXT='/home/claude/kotoba/ext'; OUT='/home/claude/kotoba/tools/voicetest/'
mixes=sys.argv[1].split(',') if len(sys.argv)>1 else ['mix_r_film','mix_r_vaisselle','mix_r_propre','mix_r_film_bas']
levels=sys.argv[2].split(',') if len(sys.argv)>2 else ['off','doux','fort']
with sync_playwright() as p:
    ctx=p.chromium.launch_persistent_context('/tmp/kprof-iso2', executable_path='/usr/bin/google-chrome', headless=False,
        args=['--headless=new',f'--disable-extensions-except={EXT}',f'--load-extension={EXT}','--no-proxy-server','--autoplay-policy=no-user-gesture-required'])
    sw=ctx.service_workers[0] if ctx.service_workers else ctx.wait_for_event('serviceworker'); eid=sw.url.split('/')[2]
    for mix in mixes:
      for lv in levels:
        pg=ctx.new_page(); errs=[]; pg.on('pageerror', lambda e: errs.append(str(e))); pg.on('console', lambda m: errs.append(m.text) if m.type in ('error',) else None)
        pg.goto(f'chrome-extension://{eid}/offscreen.html'); time.sleep(0.5)
        res=pg.evaluate("""async ([mix, lv]) => {
          // source = le fichier de test décodé, lu dans le MÊME AudioContext que la chaîne (pas d'horloge externe)
          const wav = await (await fetch('http://127.0.0.1:8812/' + mix + '.wav')).arrayBuffer();
          const ab = await new OfflineAudioContext(2, 1, 48000).decodeAudioData(wav);
          AudioContext.prototype.createMediaStreamSource = function () { const s = this.createBufferSource(); s.buffer = ab; s.start(); return s; };
          navigator.mediaDevices.getUserMedia = async () => ({ getAudioTracks: () => [{ stop() {} }], getTracks: () => [{ stop() {} }] });
          window.startRecognition = () => {};
          window.livePost = () => {};
          await liveStart('x', 1, 'ja-JP', { voiceLevel: lv });
          const rec = live.ctx.createScriptProcessor(4096, 1, 1); const chunks = [];
          rec.onaudioprocess = (e) => { chunks.push(Float32Array.from(e.inputBuffer.getChannelData(0))); };
          live.out.connect(rec); rec.connect(live.ctx.destination);
          await new Promise(r => setTimeout(r, 13800));
          const n = chunks.reduce((s, c) => s + c.length, 0), out = new Float32Array(n); let o = 0; for (const c of chunks) { out.set(c, o); o += c.length; }
          const st = { iso: live.iso, level: live.level, underruns: live.underruns, maxGapMs: Math.round(live.maxGap) };
          await liveStop();
          return { st, data: Array.from(out) };
        }""", [mix, lv])
        np.array(res['data'],np.float32).tofile(f"{OUT}o2_{mix.replace('mix_','')}_c_{lv}.f32")
        print(mix, lv, res['st'], 'erreurs:', errs[:3], flush=True)
        pg.close()
    ctx.close()
