# Fenêtre de l'extension : moteur « Whisper local » (choix, téléchargement requis, démarrage, affichage de l'état)
import time, json
from playwright.sync_api import sync_playwright
EXT='/home/claude/kotoba/ext'
with sync_playwright() as p:
    ctx=p.chromium.launch_persistent_context('/tmp/kprof-pop20', executable_path='/usr/bin/google-chrome', headless=False,
        args=['--headless=new',f'--disable-extensions-except={EXT}',f'--load-extension={EXT}','--no-proxy-server'], viewport={'width':330,'height':900})
    sw=ctx.service_workers[0] if ctx.service_workers else ctx.wait_for_event('serviceworker'); eid=sw.url.split('/')[2]
    errs=[]
    pp=ctx.new_page(); pp.on('pageerror', lambda e: errs.append('popup: '+str(e)))
    pp.goto(f'chrome-extension://{eid}/popup.html'); time.sleep(0.8)
    print('options du moteur :', pp.eval_on_selector_all('#engine option','els=>els.map(e=>e.value+" = "+e.textContent)'))
    pp.select_option('#engine','local'); time.sleep(0.5)
    print('enregistré :', pp.evaluate("chrome.storage.local.get('settings')")['settings'].get('transcribeEngine'))
    # espions : capture d'onglet factice, messages envoyés au service worker
    pp.evaluate("""() => {
      window.__sent = [];
      chrome.tabCapture.getMediaStreamId = async () => 'fake-stream';
      const orig = chrome.runtime.sendMessage.bind(chrome.runtime);
      chrome.runtime.sendMessage = async (m, ...r) => {
        if (m && m.type === 'liveStart') { window.__sent.push(m); return { ok: true, iso: true }; }
        if (m && m.type === 'liveStatus' && window.__status) return window.__status;
        return orig(m, ...r);
      };
    }""")
    # a) modèle pas encore téléchargé : message + aucun démarrage
    pp.evaluate("toggleLive()"); time.sleep(0.8)
    print('a) message :', pp.inner_text('#liveMsg'), '| démarrages :', pp.evaluate("window.__sent.length"))
    # b) modèle prêt : démarrage avec les bons réglages
    pp.evaluate("chrome.storage.local.set({whisperLocal:{model:'onnx-community/whisper-large-v3-turbo',quality:'light',preview:false,ready:'onnx-community/whisper-large-v3-turbo|light'}})"); time.sleep(0.4)
    pp.evaluate("toggleLive()"); time.sleep(0.8)
    sent=pp.evaluate("window.__sent")
    print('b) démarrages :', len(sent), '| opts :', json.dumps(sent[0]['opts'], ensure_ascii=False) if sent else None)
    # c) affichage de l'état pendant la transcription
    tid=pp.evaluate("tab().then(t=>t.id)")
    for label, w in [('chargement', {'local':True,'loading':True,'device':'','ok':0,'lastDur':0,'lastMs':0,'lastError':'','sentSec':0}),
                     ('actif', {'local':True,'loading':False,'device':'webgpu','ok':3,'lastDur':4.2,'lastMs':600,'lastError':'','sentSec':12}),
                     ('en attente', {'local':True,'loading':False,'device':'webgpu','ok':0,'lastDur':0,'lastMs':0,'lastError':'','sentSec':0}),
                     ('erreur', {'local':True,'loading':False,'device':'webgpu','ok':0,'lastDur':0,'lastMs':0,'lastError':'Whisper local : mémoire graphique insuffisante : choisis la qualité « Léger ».','sentSec':0}),
                     ('API', {'local':False,'loading':False,'ok':2,'lastError':'','sentSec':90})]:
        pp.evaluate("([tid,w]) => { window.__status = { on:true, tabId:tid, iso:true, vad:42, monitoring:false, whisper:w }; return drawLive(); }", [tid, w]); time.sleep(1.0)
        print(f'c) {label} :', pp.inner_text('#whisperInfo'))
    pp.screenshot(path='/home/claude/kotoba/popup20.png', clip={'x':0,'y':0,'width':330,'height':330})
    print('erreurs :', errs)
    ctx.close()
