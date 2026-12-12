# Pause au survol : la vidéo reste en pause quand on passe des sous-titres à la barre de boutons
import time, shutil, sys
from playwright.sync_api import sync_playwright
EXT='/home/claude/kotoba/ext'
ko=[0]
def check(c,label,extra=''):
    ko[0]+=0 if c else 1; print(('ok   ' if c else 'FAIL ')+label+(('  -> '+str(extra)) if (extra!='' and not c) else ''))
shutil.rmtree('/tmp/kprof-hb', ignore_errors=True)
with sync_playwright() as p:
    ctx=p.chromium.launch_persistent_context('/tmp/kprof-hb', executable_path='/usr/bin/google-chrome', headless=False, args=['--headless=new',f'--disable-extensions-except={EXT}',f'--load-extension={EXT}','--no-proxy-server','--autoplay-policy=no-user-gesture-required'], viewport={'width':1000,'height':650})
    sw=ctx.service_workers[0] if ctx.service_workers else ctx.wait_for_event('serviceworker'); time.sleep(1.2)
    pg=ctx.new_page(); pg.goto('http://127.0.0.1:8811/track.html'); pg.evaluate("document.getElementById('v').play()"); time.sleep(2.5)
    tab=sw.evaluate("async()=>(await chrome.tabs.query({url:'http://127.0.0.1:8811/track.html'}))[0].id")
    st=lambda: sw.evaluate("async(id)=>(await chrome.scripting.executeScript({target:{tabId:id},func:()=>window.__kotobaStatus()}))[0].result", tab)
    paused=lambda: pg.evaluate("document.getElementById('v').paused")
    u=st()['ui']; w=u['word']
    pg.mouse.move(w['x'], w['y']-80); pg.mouse.move(w['x'], w['y'], steps=5); time.sleep(1)
    check(paused(), '1 survol d\'un mot : pause')
    u=st()['ui']; r=u['romaji']
    pg.mouse.move(r['x'], r['y'], steps=12); time.sleep(1.2)
    check(paused(), '2 sur la barre de boutons : toujours en pause')
    pg.mouse.click(r['x'], r['y']); time.sleep(1)
    check(paused(), '3 clic sur « Ro » : toujours en pause')
    pg.mouse.move(r['x'], 60, steps=8); time.sleep(1.2)
    check(not paused(), '4 pointeur sorti des sous-titres : la lecture reprend')
    # mot -> fenêtre de définition -> sortie
    time.sleep(1); u=st()['ui']; w=u['word']
    pg.mouse.move(w['x'], w['y']-80); pg.mouse.move(w['x'], w['y'], steps=5); time.sleep(1); check(paused(), '5 nouveau survol : pause')
    pg.mouse.move(w['x'], 40, steps=10); time.sleep(1.5); check(not paused(), '5 sortie vers le haut : reprise')
    ctx.close()
print('tout est bon' if not ko[0] else '%d échec(s)'%ko[0]); sys.exit(1 if ko[0] else 0)
