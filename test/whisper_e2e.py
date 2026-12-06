# Test complet dans Chrome : son (vraie parole) → découpe → faux serveur Whisper → sous-titre affiché par le script de contenu
import time, json, sys
from playwright.sync_api import sync_playwright
EXT='/home/claude/kotoba/ext'
route=sys.argv[1] if len(sys.argv)>1 else 'ok'
mix=sys.argv[2] if len(sys.argv)>2 else 'mix_r_film'
open('/tmp/stub.log','w').close()
with sync_playwright() as p:
    ctx=p.chromium.launch_persistent_context('/tmp/kprof-w-'+route, executable_path='/usr/bin/google-chrome', headless=False,
        args=['--headless=new',f'--disable-extensions-except={EXT}',f'--load-extension={EXT}','--no-proxy-server','--autoplay-policy=no-user-gesture-required'], viewport={'width':1000,'height':600})
    sw=ctx.service_workers[0] if ctx.service_workers else ctx.wait_for_event('serviceworker'); time.sleep(1.5)
    eid=sw.url.split('/')[2]
    pg=ctx.new_page(); pg.goto('http://127.0.0.1:8811/dom.html'); pg.evaluate("document.getElementById('v').play()"); time.sleep(1)
    tabid=sw.evaluate("async()=>{const [t]=await chrome.tabs.query({url:'http://127.0.0.1:8811/*'}); return t.id}")
    off=ctx.new_page(); errs=[]; off.on('pageerror', lambda e: errs.append(str(e)))
    off.goto(f'chrome-extension://{eid}/offscreen.html'); time.sleep(0.5)
    # état « transcription active » côté page vidéo, comme le ferait liveState
    sw.evaluate("async(id)=>{await chrome.tabs.sendMessage(id,{type:'liveState',on:true})}", tabid)
    # reconnaissance Chrome simulée : aperçu (interim) puis texte final « approximatif »
    off.evaluate("""() => {
      window.SpeechRecognition = window.webkitSpeechRecognition = class { start(){ window.__srStarted=true; setTimeout(()=>{ this.onstart&&this.onstart(); }, 50); window.__sr=this; } abort(){} };
    }""")
    off.evaluate("""async ([mix, route, tabId]) => {
      const wav = await (await fetch('http://127.0.0.1:8812/' + mix + '.wav')).arrayBuffer();
      const ab = await new OfflineAudioContext(2, 1, 48000).decodeAudioData(wav);
      AudioContext.prototype.createMediaStreamSource = function () { const s = this.createBufferSource(); s.buffer = ab; s.start(); return s; };
      navigator.mediaDevices.getUserMedia = async () => ({ getAudioTracks: () => [{ stop() {} }], getTracks: () => [{ stop() {} }] });
      await liveStart('x', tabId, 'ja-JP', { voiceLevel: 'doux', engine: 'whisper', whisper: { key: 'sk-test-123', url: 'http://127.0.0.1:8830/' + route + '/v1/audio/transcriptions', model: 'gpt-transcribe', preview: true } });
      // aperçu Chrome : un résultat intermédiaire pendant la première phrase, puis un texte final approximatif
      setTimeout(() => { const r = window.__sr; r && r.onresult && r.onresult({ resultIndex: 0, results: [Object.assign([{ transcript: 'えっと今日はいい' }], { isFinal: false })] }); }, 2500);
      setTimeout(() => { const r = window.__sr; r && r.onresult && r.onresult({ resultIndex: 0, results: [Object.assign([{ transcript: 'えっと今日は良い天気ですね' }], { isFinal: true })] }); }, 4300);
    }""", [mix, route, tabid])
    getst="async(id)=>(await chrome.scripting.executeScript({target:{tabId:id},func:()=>window.__kotobaStatus()}))[0].result"
    print('clés exposées par la page :', list(sw.evaluate(getst, tabid).keys()))
    last=None
    for i in range(16):
        time.sleep(1)
        st=sw.evaluate(getst, tabid); cur=(st.get('text'), st.get('source'))
        if cur!=last: print(f' t={i+1:2d}s  affiché: {cur[0]!r}  ({cur[1]})'); last=cur
    res=off.evaluate("() => ({ engine: live.engine, whisper: live.whisper.client.stats, pending: !!live.whisper.pending })")
    print('état offscreen :', json.dumps(res, ensure_ascii=False))
    off.evaluate("liveStop()"); time.sleep(0.5)
    pg.screenshot(path='whisper_e2e.png')
    print('erreurs page offscreen :', errs)
    ctx.close()
log=[json.loads(l) for l in open('/tmp/stub.log') if l.strip()]
print('requêtes reçues par le faux serveur :', len(log))
for l in log: print('  ', l['auth'], l['fields'], l['file'])
