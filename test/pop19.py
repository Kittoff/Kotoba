import time, json
from playwright.sync_api import sync_playwright
EXT='/home/claude/kotoba/ext'
with sync_playwright() as p:
    ctx=p.chromium.launch_persistent_context('/tmp/kprof-pop19', executable_path='/usr/bin/google-chrome', headless=False,
        args=['--headless=new',f'--disable-extensions-except={EXT}',f'--load-extension={EXT}','--no-proxy-server'], viewport={'width':1100,'height':900})
    sw=ctx.service_workers[0] if ctx.service_workers else ctx.wait_for_event('serviceworker'); eid=sw.url.split('/')[2]
    errs=[]
    # --- popup
    pp=ctx.new_page(); pp.on('pageerror', lambda e: errs.append('popup: '+str(e)))
    pp.set_viewport_size({'width':330,'height':900}); pp.goto(f'chrome-extension://{eid}/popup.html'); time.sleep(0.8)
    print('moteur par défaut :', pp.eval_on_selector('#engine','e=>e.value'))
    pp.select_option('#engine','whisper'); time.sleep(0.4)
    print('enregistré :', pp.evaluate("chrome.storage.local.get('settings')")['settings'].get('transcribeEngine'))
    pp.screenshot(path='popup19.png', clip={'x':0,'y':0,'width':330,'height':300})
    # --- page Réglages
    rp=ctx.new_page(); rp.on('pageerror', lambda e: errs.append('review: '+str(e)))
    rp.goto(f'chrome-extension://{eid}/review.html#reglages'); time.sleep(0.8)
    rp.fill('#wKey','sk-test-ABC'); rp.select_option('#wModel','whisper-1'); rp.fill('#wUrl','http://127.0.0.1:8830/ok/v1/audio/transcriptions'); rp.check('#wPreview'); rp.uncheck('#wPreview'); time.sleep(0.5)
    print('stocké :', rp.evaluate("chrome.storage.local.get('whisper')"))
    rp.click('#wTest'); time.sleep(2.5)
    print('message test :', rp.inner_text('#wMsg'))
    rp.select_option('#wModel','custom'); rp.fill('#wModelCustom','mon-modele'); rp.press('#wModelCustom','Tab'); time.sleep(0.4)
    print('modèle perso :', rp.evaluate("chrome.storage.local.get('whisper')")['whisper']['model'])
    # sauvegarde : la clé ne doit pas y figurer
    d=rp.evaluate("chrome.storage.local.get(['settings','words','cards'])"); print('clé dans la sauvegarde ?', 'sk-test' in json.dumps(d))
    rp.select_option('#wModel','gpt-transcribe'); time.sleep(0.3)
    rp.screenshot(path='review19.png', full_page=True)
    print('erreurs :', errs)
    ctx.close()
