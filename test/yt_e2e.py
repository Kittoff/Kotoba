# Découvertes YouTube de bout en bout avec le faux serveur de l'API (tools/fakeyt.js, port 8850)
import time, json, sys, shutil, urllib.request
from playwright.sync_api import sync_playwright
EXT='/home/claude/kotoba/ext'; SRV='http://127.0.0.1:8850'
ko=[0]; n=[0]
def check(c,label,extra=''):
    n[0]+=1; ko[0]+=0 if c else 1
    print(('ok   ' if c else 'FAIL ')+label+(('  -> '+str(extra)) if (extra!='' and not c) else ''))
def srv(path): return json.loads(urllib.request.urlopen(urllib.request.Request(SRV+path, method='POST' if path.startswith('/__') and path!='/__state' else 'GET', data=b'' if path!='/__state' else None), timeout=5).read())
srv('/__reset')
shutil.rmtree('/tmp/kprof-yt', ignore_errors=True)
with sync_playwright() as p:
    ctx=p.chromium.launch_persistent_context('/tmp/kprof-yt', executable_path='/usr/bin/google-chrome', headless=False,
        args=['--headless=new',f'--disable-extensions-except={EXT}',f'--load-extension={EXT}','--no-proxy-server'], viewport={'width':1150,'height':950})
    sw=ctx.service_workers[0] if ctx.service_workers else ctx.wait_for_event('serviceworker'); time.sleep(1.2)
    eid=sw.url.split('/')[2]
    INJ=f"KotobaYT.cfg.base='{SRV}/youtube/v3'"
    sw.evaluate("()=>{"+INJ+"}")
    errs=[]
    pg=ctx.new_page(); pg.on('pageerror', lambda e: errs.append(str(e))); pg.on('dialog', lambda d: d.accept())
    def inj(): sw.evaluate("()=>{"+INJ+"}")
    pg.goto(f'chrome-extension://{eid}/review.html#regarder'); time.sleep(1)
    check('clé gratuite' in pg.inner_text('#ytBox'), '1 sans clé : explication et lien vers les réglages', pg.inner_text('#ytBox')[:120])
    pg.goto(f'chrome-extension://{eid}/review.html#reglages'); time.sleep(0.5)
    inj(); pg.fill('#ytKey','bad'); pg.click('#ytKeySave'); time.sleep(1.2)
    check('refusée' in pg.inner_text('#ytKeyMsg'), '2 mauvaise clé refusée', pg.inner_text('#ytKeyMsg'))
    inj(); pg.fill('#ytKey','AIzaTEST'); pg.click('#ytKeySave'); time.sleep(1.2)
    check('enregistrée' in pg.inner_text('#ytKeyMsg'), '2 bonne clé enregistrée', pg.inner_text('#ytKeyMsg'))
    # une vidéo YouTube de la bibliothèque (regardée avec sous-titres) : niveau de la chaîne « bento »
    sw.evaluate("()=>handle({type:'libSave', entry:{id:'page:yt1', title:'お弁当', source:'file', url:'https://www.youtube.com/watch?v=v5bentxxxxx', lines:['a'], counts:{'弁当':9,'和食':1}, ex:{}}})")
    sw.evaluate("()=>chrome.storage.local.set({words:{'弁当':'known'}})")
    pg.goto(f'chrome-extension://{eid}/review.html#regarder'); time.sleep(1)
    inj(); pg.fill('#ytUrl','https://www.youtube.com/watch?v=v0cookxxxxx&t=30s'); pg.click('#ytAddBtn')
    t=time.time()
    while time.time()-t<20 and 'Ajouté' not in pg.inner_text('#ytMsg'): time.sleep(0.4)
    msg=pg.inner_text('#ytMsg'); print('   ', msg)
    check('Ajouté' in msg, '3 vidéo ajoutée comme source', msg)
    log=srv('/__state')['log']; q=[x for x in log if x.startswith('search')]
    print('    recherches :', q)
    check(len(q)==2 and '料理' in q[0] and '和食' in q[0], '3 deux recherches avec des mots-clés japonais', q)
    chips=pg.inner_text('#ytBox .chips'); check('味噌汁' in chips, '3 source affichée', chips)
    vt=pg.locator('#ytBox .ycard .yt').all_inner_texts(); print('    vidéos/chaînes :', vt)
    check('簡単な味噌汁の作り方｜和食の基本' not in vt, '4 la vidéo source n\'est pas proposée')
    check(not any('English' in x for x in vt) and not any('Cooking With Tom' in x for x in vt), '4 contenus non japonais écartés')
    check('お弁当と和食の時間' in vt and 'ゆる旅ちゃんねる' in vt, '4 chaînes proches proposées')
    check('まいにち和食キッチン' not in vt, '4 la chaîne de la source n\'est pas proposée comme découverte')
    vids=[x for x in vt if x not in ('お弁当と和食の時間','ゆる旅ちゃんねる')]
    check(vids and vids.index('#shorts 一分で分かる和食の豆知識') > len(vids)-3 if '#shorts 一分で分かる和食の豆知識' in vids else True, '4 les Shorts sont classés en dernier', vids)
    reasons=pg.locator('#ytBox .yr').all_inner_texts()
    check(any('même chaîne que' in r for r in reasons) and any('proche de' in r for r in reasons) and any('sous-titres' in r for r in reasons), '4 raisons affichées', reasons[:4])
    check(any('tu comprends ~90 %' in r for r in reasons), '4 niveau mesuré sur la chaîne « bento »', reasons)
    pg.screenshot(path='/home/claude/kotoba/yt1.png', full_page=True)
    # davantage de chaînes : 9 affichées, puis « Afficher plus » ; jamais de chaîne non japonaise
    nch=pg.locator('#ytBox .ychan').count(); more=pg.is_visible('#ytMoreChans')
    allc=sw.evaluate("()=>chrome.storage.local.get('ytDisc').then(d=>Object.values(d.ytDisc.channels).map(c=>c.title))")
    print('    chaînes trouvées :', len(allc))
    check(nch==9 and more, '4b 9 chaînes affichées et « Afficher plus »', (nch, more))
    check(len(allc)>=12 and not any('Japan Food Guide' in x or 'Cooking With Tom' in x for x in allc), '4b plus de chaînes cherchées, aucune non japonaise', allc)
    pg.click('#ytMoreChans'); time.sleep(0.5)
    check(pg.locator('#ytBox .ychan').count()>9, '4b « Afficher plus » montre les autres chaînes', pg.locator('#ytBox .ychan').count())
    # pas intéressé
    first=pg.locator('#ytBox .ycard').filter(has_text='京都で和食の名店めぐり')
    first.locator('button[data-yhide]').click(); time.sleep(1)
    pg.reload(); time.sleep(1.2)
    check('京都で和食の名店めぐり' not in pg.locator('#ytBox .ycard .yt').all_inner_texts(), '5 « pas intéressé » : masqué durablement')
    # suivre une chaîne
    inj(); pg.locator('#ytBox .ycard').filter(has_text='ゆる旅ちゃんねる').locator('button[data-yfollow]').click()
    t=time.time()
    while time.time()-t<20 and 'suivie' not in pg.inner_text('#ytMsg'): time.sleep(0.4)
    check(pg.locator('#ytBox .chips span').count()==2, '6 chaîne suivie : deuxième source', pg.inner_text('#ytBox .chips'))
    check('温泉旅館の朝ごはん' in pg.locator('#ytBox .ycard .yt').all_inner_texts(), '6 vidéos de la chaîne suivie proposées')
    # @nom
    inj(); pg.fill('#ytUrl','@bento'); pg.click('#ytAddBtn')
    t=time.time()
    while time.time()-t<20 and pg.locator('#ytBox .chips span').count()<3: time.sleep(0.4)
    check(pg.locator('#ytBox .chips span').count()==3, '7 ajout par @nom')
    inj(); pg.fill('#ytUrl','https://example.com/x'); pg.click('#ytAddBtn'); time.sleep(1)
    check('pas une vidéo' in pg.inner_text('#ytMsg'), '7 lien invalide', pg.inner_text('#ytMsg'))
    # filtres : masquer des sources sans les supprimer, n'afficher qu'une source, filtrer par chaîne
    def shown_titles(): return set(pg.locator('#ytBox .ycard .yt').all_inner_texts())
    disc=sw.evaluate("()=>chrome.storage.local.get(['ytDisc','ytSeeds'])")
    trip=[s for s in disc['ytSeeds'] if 'ゆる旅' in s['title']][0]['key']
    only_trip={v['title'] for v in disc['ytDisc']['videos'].values() if any(f['seed']==trip for f in v['from'])}
    pg.locator('#ytBox .chips span').filter(has_text='ゆる旅').locator('button[data-yonly]').click(); time.sleep(1)
    vt=[x for x in pg.locator('#ytBox .ygrid').last.locator('.yt').all_inner_texts()]
    check(pg.locator('#ytBox .chips span.off').count()==2 and vt and set(vt)<=only_trip, '7b « seule » : seulement les suggestions de cette source', (vt, only_trip))
    check(pg.locator('#ytBox .chips span').count()==3, '7b les autres sources sont masquées, pas supprimées')
    pg.reload(); time.sleep(1.2)
    check(pg.locator('#ytBox .chips span.off').count()==2, '7b filtre conservé après rechargement')
    pg.click('#ytShowAllSeeds'); time.sleep(1)
    check(pg.locator('#ytBox .chips span.off').count()==0, '7b « Tout afficher »')
    pg.locator('#ytBox .chips span').filter(has_text='味噌汁').locator('button.ytog').click(); time.sleep(1)
    check(pg.locator('#ytBox .chips span.off').count()==1, '7b clic sur une source : masquée')
    pg.locator('#ytBox .chips span').filter(has_text='味噌汁').locator('button.ytog').click(); time.sleep(1)
    opts=pg.locator('#ytChan option').all_inner_texts(); print('    chaînes du filtre :', opts)
    val=pg.locator('#ytChan option').nth(1).get_attribute('value'); name=opts[1].rsplit(' (',1)[0]
    pg.select_option('#ytChan', val); time.sleep(1)
    subs=pg.locator('#ytBox .ygrid').last.locator('small').all_inner_texts()
    check(subs and all(s.startswith(name) for s in subs), '7b filtre par chaîne', subs)
    check(not any('Cooking' in o for o in opts), '7b aucune vidéo non japonaise, même trouvée par plusieurs sources', opts)
    pg.select_option('#ytChan', ''); time.sleep(0.8)
    # retirer une source
    pg.locator('#ytBox .chips span').filter(has_text='ゆる旅').locator('button[data-yrm]').click(); time.sleep(1.2)
    check('温泉旅館の朝ごはん' not in pg.locator('#ytBox .ycard .yt').all_inner_texts() and pg.locator('#ytBox .chips span').count()==2, '8 source retirée : ses suggestions disparaissent')
    # quota
    st=sw.evaluate("()=>handle({type:'ytStatus'})"); check(st['searchesLeft']==90-6, '9 recherches comptées (6 utilisées)', st)
    srv('/__fail?reason=quotaExceeded&status=403&n=5'); inj(); pg.click('#ytRefresh'); time.sleep(2)
    check('Quota YouTube du jour épuisé' in pg.inner_text('#ytMsg'), '9 quota épuisé : message clair', pg.inner_text('#ytMsg'))
    srv('/__reset')
    # clé effacée -> explication
    check(not errs, '10 aucune erreur de page', errs)
    ctx.close()
print('\n%s (%d vérifications)'%('tout est bon' if not ko[0] else '%d échec(s)'%ko[0], n[0])); sys.exit(1 if ko[0] else 0)
