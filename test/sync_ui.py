# Interface « Compte et synchronisation » (page des réglages + fenêtre de l'icône) avec le faux Drive de tools/fakedrive.js
import time, json, sys, shutil, urllib.request
from playwright.sync_api import sync_playwright
EXT='/home/claude/kotoba/ext'; SRV='http://127.0.0.1:8840'; CID='test-123.apps.googleusercontent.com'
INJ = """()=>{const c=KotobaDrive.cfg; c.apiBase='%(s)s/drive/v3'; c.uploadBase='%(s)s/upload/drive/v3'; c.userinfo='%(s)s/oauth2/v3/userinfo'; c.getToken=async()=>'tok'; return true}""" % {'s':SRV}
ko=[0]; n=[0]
def check(c,label,extra=''):
    n[0]+=1; ko[0]+= 0 if c else 1
    print(('ok   ' if c else 'FAIL ')+label+(('  -> '+str(extra)) if (extra and not c) else ''))
urllib.request.urlopen(urllib.request.Request(SRV+'/__reset', method='POST', data=b''), timeout=5)
shutil.rmtree('/tmp/kprof-syncui', ignore_errors=True)
with sync_playwright() as p:
    ctx=p.chromium.launch_persistent_context('/tmp/kprof-syncui', executable_path='/usr/bin/google-chrome', headless=False,
        args=['--headless=new',f'--disable-extensions-except={EXT}',f'--load-extension={EXT}','--no-proxy-server'], viewport={'width':1000,'height':900})
    sw=ctx.service_workers[0] if ctx.service_workers else ctx.wait_for_event('serviceworker'); time.sleep(1.2)
    eid=sw.url.split('/')[2]; sw.evaluate(INJ)
    ev=lambda js,a=None: (sw.evaluate(INJ), sw.evaluate(js,a) if a is not None else sw.evaluate(js))[1]
    for l in ['犬','猫','鳥']: ev("(m)=>handle(m)",{'type':'addCard','card':{'lemma':l,'reading':l,'meaning':'m','sentence':'s','url':'u'}})
    pg=ctx.new_page(); errs=[]; pg.on('pageerror', lambda e: errs.append(str(e))); pg.on('dialog', lambda d: d.accept())
    pg.goto(f'chrome-extension://{eid}/review.html#reglages'); time.sleep(1)
    check(pg.is_visible('#syncOff') and not pg.is_visible('#syncOn'), '1 non connecté : formulaire visible')
    print('   redirect =', repr(pg.text_content('#syncRedirect')), '| API =', repr(ev("()=>chrome.identity.getRedirectURL()")))
    check(len(pg.text_content('#syncRedirect'))>20 and 'chromiumapp.org' in pg.text_content('#syncRedirect'), '1 adresse de redirection affichée', pg.text_content('#syncRedirect'))
    pg.evaluate("document.getElementById('driveAlt').open=true"); pg.click('#syncConnect'); time.sleep(1.2)
    check('ressemble' in pg.inner_text('#syncMsg') or 'ID client' in pg.inner_text('#syncMsg'), '2 ID client vide : message explicite', pg.inner_text('#syncMsg'))
    pg.fill('#syncClient', CID); pg.click('#syncConnect'); time.sleep(3)
    check(pg.is_visible('#syncOn') and 'moi@example.com' in pg.inner_text('#syncEmail'), '3 connecté, e-mail affiché', pg.inner_text('#syncEmail'))
    check('à jour' in pg.inner_text('#syncPill') and '3 cartes' in pg.inner_text('#syncState'), '3 état « à jour », 3 cartes', pg.inner_text('#syncState'))
    pg.screenshot(path='/home/claude/kotoba/syncui1.png', full_page=False)
    pg.evaluate("document.getElementById('sync').scrollIntoView()"); time.sleep(0.3); pg.screenshot(path='/home/claude/kotoba/syncui2.png')
    # popup
    po=ctx.new_page(); po.set_viewport_size({'width':420,'height':900}); po.goto(f'chrome-extension://{eid}/popup.html'); time.sleep(1)
    check('Synchronisé' in po.inner_text('#syncLine'), '4 fenêtre de l\'icône : ligne d\'état', po.inner_text('#syncLine')); po.close()
    # suppression massive -> pause
    big=[{'id':'x%d'%i,'lemma':'w%d'%i,'reading':'w','meaning':'m','created':i+10,'due':1,'interval':0,'ease':2.5,'reps':0,'lapses':0} for i in range(20)]
    ev("(d)=>chrome.storage.local.get('cards').then(s=>chrome.storage.local.set({cards:s.cards.concat(d)}))",big)
    pg.click('#syncNow'); time.sleep(3)
    ev("()=>chrome.storage.local.get('cards').then(s=>chrome.storage.local.set({cards:s.cards.filter(c=>!/^w(\\d+)$/.test(c.lemma)||+c.lemma.slice(1)>=17-0 && false)}))")
    pg.click('#syncNow'); time.sleep(3)
    check(pg.is_visible('#syncWarn') and 'en pause' in pg.inner_text('#syncPill'), '5 suppression massive : avertissement affiché', pg.inner_text('#syncPill'))
    pg.evaluate("document.getElementById('sync').scrollIntoView()"); time.sleep(0.3); pg.screenshot(path='/home/claude/kotoba/syncui3.png')
    po=ctx.new_page(); po.set_viewport_size({'width':420,'height':900}); po.goto(f'chrome-extension://{eid}/popup.html'); time.sleep(1)
    check('⚠' in po.inner_text('#syncLine'), '5 la fenêtre de l\'icône signale le problème', po.inner_text('#syncLine')); po.close()
    pg.click('#syncWarnPull'); time.sleep(3)   # récupérer le cloud : annule les suppressions locales
    check(not pg.is_visible('#syncWarn') and pg.is_visible('#syncUndo'), '6 « récupérer le cloud » : avertissement levé, annulation proposée')
    check(len(ev("()=>chrome.storage.local.get('cards').then(s=>s.cards)"))==23, '6 les 23 cartes sont revenues')
    # erreur affichée
    urllib.request.urlopen(urllib.request.Request(SRV+'/__fail?n=9&status=500', method='POST', data=b''), timeout=5)
    pg.click('#syncNow'); time.sleep(9)
    check(pg.is_visible('#syncErr') and 'Google Drive' in pg.inner_text('#syncErr'), '7 erreur de synchro affichée', pg.inner_text('#syncErr'))
    pg.screenshot(path='/home/claude/kotoba/syncui4.png')
    urllib.request.urlopen(urllib.request.Request(SRV+'/__fail?n=0&status=500', method='POST', data=b''), timeout=5)
    pg.click('#syncNow'); time.sleep(3); check(not pg.is_visible('#syncErr'), '7 reprise : erreur effacée')
    pg.click('#syncOut'); time.sleep(1.5); check(pg.is_visible('#syncOff') and not pg.is_visible('#syncOn'), '8 déconnexion : retour au formulaire')
    check(len(ev("()=>chrome.storage.local.get('cards').then(s=>s.cards)"))==23, '8 les cartes restent sur l\'appareil')
    check(not errs, '9 aucune erreur de page', errs)
    ctx.close()
print('\n%s (%d vérifications)'%('tout est bon' if not ko[0] else '%d échec(s)'%ko[0], n[0])); sys.exit(1 if ko[0] else 0)
