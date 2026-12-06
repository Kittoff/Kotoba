# Page Réglages : section « Whisper local » — affichage, enregistrement, échec de téléchargement (pas d'Internet ici)
import time, json
from playwright.sync_api import sync_playwright
EXT='/home/claude/kotoba/ext'
with sync_playwright() as p:
    ctx=p.chromium.launch_persistent_context('/tmp/kprof-lui', executable_path='/usr/bin/google-chrome', headless=False,
        args=['--headless=new',f'--disable-extensions-except={EXT}',f'--load-extension={EXT}','--no-proxy-server','--enable-unsafe-webgpu','--enable-features=Vulkan','--use-angle=swiftshader','--use-webgpu-adapter=swiftshader'], viewport={'width':1000,'height':1500})
    sw=ctx.service_workers[0] if ctx.service_workers else ctx.wait_for_event('serviceworker'); time.sleep(1.2)
    eid=sw.url.split('/')[2]
    pg=ctx.new_page(); errs=[]
    pg.on('pageerror', lambda e: errs.append(str(e)))
    pg.goto(f'chrome-extension://{eid}/review.html#reglages'); time.sleep(1.0)
    print('état initial :', pg.inner_text('#lMsg'))
    pg.select_option('#lQuality','light'); time.sleep(0.4)
    pg.uncheck('#lPreview'); time.sleep(0.4)
    print('stocké :', pg.evaluate("chrome.storage.local.get('whisperLocal')"))
    pg.select_option('#lModel','custom'); time.sleep(0.3)
    print('champ perso visible :', pg.is_visible('#lModelCustom'), '| stocké inchangé :', pg.evaluate("chrome.storage.local.get('whisperLocal')")['whisperLocal']['model'])
    pg.fill('#lModelCustom','willopcbeta/whisper-medium-jp-ONNX'); pg.dispatch_event('#lModelCustom','change'); time.sleep(0.5)
    print('modèle perso :', pg.evaluate("chrome.storage.local.get('whisperLocal')")['whisperLocal'])
    pg.select_option('#lModel','onnx-community/whisper-large-v3-turbo'); time.sleep(0.4)
    pg.select_option('#lQuality','quality'); time.sleep(0.4)
    pg.click('#lGo')
    for i in range(30):
        time.sleep(1)
        m=pg.inner_text('#lMsg')
        if m.startswith('✗') or m.startswith('✓'): break
    print(f'après clic ({i+1}s) :', m, '| bouton actif :', pg.is_enabled('#lGo'))
    pg.locator('#lGo').scroll_into_view_if_needed()
    pg.screenshot(path='/home/claude/kotoba/local_ui.png', clip={'x':0,'y':max(0,pg.locator('#lGo').bounding_box()['y']-330),'width':1000,'height':520})
    print('erreurs page :', errs)
    ctx.close()
