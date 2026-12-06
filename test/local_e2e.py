# Intégration complète du moteur local dans Chrome avec un FAUX worker (pas de modèle ici) :
# vraie parole → découpe aux pauses → client local → sous-titre affiché dans la page.
# mode : ok | slowload | fail
import time, json, sys, shutil, os
from playwright.sync_api import sync_playwright
SRC='/home/claude/kotoba/ext'; EXT='/tmp/ext_stub'
mode=sys.argv[1] if len(sys.argv)>1 else 'ok'
mix=sys.argv[2] if len(sys.argv)>2 else 'mix_r_film'
shutil.rmtree(EXT, ignore_errors=True)
shutil.copytree(SRC, EXT, ignore=shutil.ignore_patterns('vendor'))
STUB = """
const MODE = '%s'; let n = 0;
self.onmessage = async (e) => {
  const m = e.data;
  const done = (result) => self.postMessage({ type: 'done', id: m.id, result });
  const fail = (message) => self.postMessage({ type: 'fail', id: m.id, message });
  if (m.type === 'load') {
    for (let i = 1; i <= 5; i++) { self.postMessage({ type: 'progress', data: { loaded: i * 320e6, total: 1600e6, files: 3 } }); await new Promise(r => setTimeout(r, MODE === 'slowload' ? 1200 : 150)); }
    return done({ device: 'webgpu', gpu: 'nvidia ada-lovelace (faux)', loadMs: 5000, warmMs: 300 });
  }
  if (m.type === 'run') {
    n++;
    await new Promise(r => setTimeout(r, 400));
    if (MODE === 'fail') return fail('GPU device lost');
    return done({ text: n %% 2 ? '今日はとても良い天気ですね。' : 'ご視聴ありがとうございました', ms: 400 });
  }
  done({});
};
""" % mode
open(EXT+'/localworker.js','w').write(STUB)
with sync_playwright() as p:
    ctx=p.chromium.launch_persistent_context('/tmp/kprof-le-'+mode, executable_path='/usr/bin/google-chrome', headless=False,
        args=['--headless=new',f'--disable-extensions-except={EXT}',f'--load-extension={EXT}','--no-proxy-server','--autoplay-policy=no-user-gesture-required'], viewport={'width':1000,'height':600})
    sw=ctx.service_workers[0] if ctx.service_workers else ctx.wait_for_event('serviceworker'); time.sleep(1.5)
    eid=sw.url.split('/')[2]
    pg=ctx.new_page(); pg.goto('http://127.0.0.1:8811/dom.html'); pg.evaluate("document.getElementById('v').play()"); time.sleep(1)
    tabid=sw.evaluate("async()=>{const [t]=await chrome.tabs.query({url:'http://127.0.0.1:8811/*'}); return t.id}")
    off=ctx.new_page(); errs=[]; off.on('pageerror', lambda e: errs.append(str(e)))
    off.goto(f'chrome-extension://{eid}/offscreen.html'); time.sleep(0.5)
    sw.evaluate("async(id)=>{await chrome.tabs.sendMessage(id,{type:'liveState',on:true})}", tabid)
    off.evaluate("""() => { window.SpeechRecognition = window.webkitSpeechRecognition = class { start(){ setTimeout(()=>{ this.onstart&&this.onstart(); }, 50); window.__sr=this; } abort(){} }; }""")
    off.evaluate("""async ([mix, tabId]) => {
      const wav = await (await fetch('http://127.0.0.1:8812/' + mix + '.wav')).arrayBuffer();
      const ab = await new OfflineAudioContext(2, 1, 48000).decodeAudioData(wav);
      AudioContext.prototype.createMediaStreamSource = function () { const s = this.createBufferSource(); s.buffer = ab; s.start(); return s; };
      navigator.mediaDevices.getUserMedia = async () => ({ getAudioTracks: () => [{ stop() {} }], getTracks: () => [{ stop() {} }] });
      window.__notes = [];
      const orig = chrome.runtime.sendMessage.bind(chrome.runtime);
      chrome.runtime.sendMessage = (m, ...r) => { if (m && m.type === 'liveState' && m.note) window.__notes.push(m.note); return orig(m, ...r); };
      await liveStart('x', tabId, 'ja-JP', { voiceLevel: 'doux', engine: 'local', local: { model: 'onnx-community/whisper-large-v3-turbo', quality: 'quality', preview: true } });
      // aperçu Chrome : un texte final approximatif pendant le chargement du modèle
      setTimeout(() => { const r = window.__sr; r && r.onresult && r.onresult({ resultIndex: 0, results: [Object.assign([{ transcript: 'えっと今日は良い天気ですね' }], { isFinal: true })] }); }, 1500);
    }""", [mix, tabid])
    getst="async(id)=>(await chrome.scripting.executeScript({target:{tabId:id},func:()=>window.__kotobaStatus()}))[0].result"
    last=None
    for i in range(18):
        time.sleep(1)
        st=sw.evaluate(getst, tabid); cur=(st.get('text'), st.get('source'))
        if cur!=last: print(f' t={i+1:2d}s  affiché: {cur[0]!r}  ({cur[1]})'); last=cur
    res=off.evaluate("() => ({ engine: live.engine, loading: live.whisper.client.loading, disabled: live.whisper.client.disabled, stats: live.whisper.client.stats })")
    print('état :', json.dumps(res, ensure_ascii=False))
    print('statut popup :', json.dumps(sw.evaluate("async()=>chrome.runtime.sendMessage({type:'liveStatus'})") and {k:v for k,v in sw.evaluate("async()=>chrome.runtime.sendMessage({type:'liveStatus'})").items() if k in ('engine','whisper')}, ensure_ascii=False))
    print('notes :', off.evaluate("window.__notes"))
    off.evaluate("liveStop()"); time.sleep(0.4)
    print('hôte gardé (inactif) après arrêt :', off.evaluate("!!localHostInst && !!localHostInst.w"))
    print('erreurs page :', errs)
    ctx.close()
