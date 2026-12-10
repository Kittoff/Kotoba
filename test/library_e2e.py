# Bibliothèque « Quoi regarder ensuite » : import dans les réglages, recommandations, préparation des mots, vidéo regardée, fenêtre de l'icône
import time, json, sys, shutil, glob
from playwright.sync_api import sync_playwright
EXT='/home/claude/kotoba/ext'; LIB='/home/claude/kotoba/test/lib/'
ko=[0]; n=[0]
def check(c,label,extra=''):
    n[0]+=1; ko[0]+=0 if c else 1
    print(('ok   ' if c else 'FAIL ')+label+(('  -> '+str(extra)) if (extra!='' and not c) else ''))
shutil.rmtree('/tmp/kprof-lib', ignore_errors=True)
with sync_playwright() as p:
    ctx=p.chromium.launch_persistent_context('/tmp/kprof-lib', executable_path='/usr/bin/google-chrome', headless=False,
        args=['--headless=new',f'--disable-extensions-except={EXT}',f'--load-extension={EXT}','--no-proxy-server','--autoplay-policy=no-user-gesture-required'], viewport={'width':1100,'height':900})
    sw=ctx.service_workers[0] if ctx.service_workers else ctx.wait_for_event('serviceworker'); time.sleep(1.2)
    eid=sw.url.split('/')[2]
    errs=[]
    pg=ctx.new_page(); pg.on('pageerror', lambda e: errs.append(str(e))); pg.on('dialog', lambda d: d.accept())
    pg.goto(f'chrome-extension://{eid}/review.html#regarder'); time.sleep(1)
    check('vide' in pg.inner_text('#libRec'), '1 bibliothèque vide : explication')
    pg.set_input_files('#libFiles', [LIB+'Slice 01.srt', LIB+'Slice 02.srt', LIB+'Slice 10.srt', LIB+'Fantasy S1.zip'])
    t=time.time()
    while time.time()-t<40 and 'ajouté' not in pg.inner_text('#libMsg'): time.sleep(0.5)
    check('5 épisodes ajoutés' in pg.inner_text('#libMsg'), '2 import : 5 épisodes', pg.inner_text('#libMsg'))
    time.sleep(1)
    check(pg.locator('#libAll .lrow').count()==5, '2 cinq lignes dans la bibliothèque', pg.locator('#libAll .lrow').count())
    check(pg.locator('#libAll summary').count()==2, '2 deux séries (Slice, Fantasy S1)', pg.locator('#libAll summary').all_inner_texts())
    # connaître presque tout « Slice 01 » : il devient « idéal »
    lib=sw.evaluate("()=>kGetLibrary()"); e1=[e for e in lib if e['title']=='Slice 01'][0]
    cnt=sorted(e1['counts'].items(), key=lambda x:x[1]); total=sum(c for _,c in cnt); left=[]; unk=0
    for l,c in cnt:
        if (total-unk-c)/total < 0.89: break
        left.append(l); unk+=c
    words={l:'known' for l,_ in cnt if l not in left}
    sw.evaluate("(w)=>chrome.storage.local.set({words:w})", words); time.sleep(1.5)
    rec=pg.inner_text('#libRec'); print('   recommandé :', rec.replace('\n',' | ')[:200])
    check('Slice 01' in rec and 'idéal' in rec, '3 « Slice 01 » recommandé (idéal)')
    row10=pg.locator('#libAll .lrow', has_text='Slice 10').inner_text()
    check('difficile' in row10, '3 « Slice 10 » difficile', row10)
    # préparer « Slice 10 »
    pg.locator('#libAll .lrow', has_text='Slice 10').locator('button[data-a=prep]').click(); time.sleep(0.5)
    check(not pg.locator('#libPrep').is_hidden() and pg.locator('#libPrep tbody tr').count()>=15, '4 préparer : liste des mots', pg.locator('#libPrep tbody tr').count())
    t=time.time()
    while time.time()-t<30 and pg.locator('#libPrep .mn', has_text='…').count(): time.sleep(0.5)
    mn=pg.locator('#libPrep .mn').all_inner_texts(); filled=[m for m in mn if m and m!='…' and 'pas dans' not in m]
    check(len(filled)>=len(mn)*0.6, '4 sens trouvés dans le dictionnaire (%d/%d)'%(len(filled),len(mn)), mn[:5])
    check('#regarder/lib:' in pg.url, '4 adresse de la préparation', pg.url)
    pg.screenshot(path='/home/claude/kotoba/lib2.png')
    checked=pg.locator('#libPrep tbody input:checked').count()
    before=len(sw.evaluate("()=>chrome.storage.local.get('cards').then(d=>d.cards||[])"))
    pg.click('#libPrep button[data-a=cards]'); time.sleep(3)
    cards=sw.evaluate("()=>chrome.storage.local.get('cards').then(d=>d.cards||[])")
    check(len(cards)-before==checked and checked>0, '5 %d cartes créées'%checked, (len(cards),before,checked))
    c0=[c for c in cards][0]; check(c0['sentence'] and c0['meaning'] and c0['title']=='Slice 10', '5 carte avec phrase, sens et titre', c0)
    # je connais : la couverture monte
    p0=pg.locator('#libAll .lrow', has_text='Slice 10').locator('.lb b').inner_text()
    for i in range(3): pg.locator('#libPrep tbody tr').nth(i).locator('input').check()
    pg.click('#libPrep button[data-a=known]'); time.sleep(2)
    p1=pg.locator('#libAll .lrow', has_text='Slice 10').locator('.lb b').inner_text()
    check(int(p1.strip(' %'))>int(p0.strip(' %')), '6 « je connais » : la compréhension monte', (p0,p1))
    pg.click('#libPrep button[data-a=close]'); time.sleep(0.3)
    # vu / supprimer
    pg.locator('#libAll .lrow', has_text='第2話').locator('button[data-a=seen]').click(); time.sleep(1.2)
    check('vu ✓' in pg.locator('#libAll .lrow', has_text='第2話').inner_text(), '7 marqué comme vu')
    pg.locator('#libAll .lrow', has_text='第1話').locator('button[data-a=del]').click(); time.sleep(1.2)
    check(pg.locator('#libAll .lrow').count()==4, '7 supprimé')
    # vidéo regardée avec une piste complète
    v=ctx.new_page(); v.on('pageerror', lambda e: errs.append(str(e))); v.goto('http://127.0.0.1:8811/watch.html'); time.sleep(0.8)
    v.evaluate("document.getElementById('v').play()")
    tab=sw.evaluate("async()=>(await chrome.tabs.query({url:'http://127.0.0.1:8811/watch.html'}))[0].id")
    st=lambda: sw.evaluate("async(id)=>(await chrome.scripting.executeScript({target:{tabId:id},func:()=>window.__kotobaStatus()}))[0].result", tab)
    t=time.time()
    while time.time()-t<15 and not st()['lib']['ban']: time.sleep(0.5)
    s=st()['lib']; print('   bannière :', s['banText'][:140])
    check(s['ban'] and '%' in s['banText'] and s['key'].startswith('lib:'), '8 bannière « avant de regarder »', s)
    v.screenshot(path='/home/claude/kotoba/lib3.png')
    lib=sw.evaluate("()=>kGetLibrary()"); w=[e for e in lib if e.get('source')=='track']
    check(len(w)==1 and w[0]['title']=='Mon drama' and len(w[0]['lines'])==8, '8 vidéo ajoutée à la bibliothèque', [(e['title'],e.get('source')) for e in lib])
    t=time.time()
    while time.time()-t<15:
        lib=sw.evaluate("()=>kGetLibrary()"); w=[e for e in lib if e.get('source')=='track']
        if w and w[0].get('watched'): break
        time.sleep(1)
    check(w and w[0].get('watched'), '9 regardée aux trois quarts : « vue »')
    # bouton « Préparer » de la bannière : ouvre la bibliothèque sur cette vidéo
    # fenêtre de l'icône
    po=ctx.new_page(); po.set_viewport_size({'width':420,'height':900}); po.goto(f'chrome-extension://{eid}/popup.html'); time.sleep(1.2)
    check(po.is_visible('#nextLine') and 'Slice 01' in po.inner_text('#nextLine'), '10 fenêtre de l\'icône : « À regarder ensuite »', po.inner_text('#nextLine') if po.is_visible('#nextLine') else 'caché')
    po.screenshot(path='/home/claude/kotoba/lib4.png'); po.close()
    pg.goto(f'chrome-extension://{eid}/review.html#regarder'); time.sleep(1.2); pg.screenshot(path='/home/claude/kotoba/lib1.png', full_page=True)
    # progrès : un mot de 第2話 devient connu après l'avoir vu -> « à revoir »
    lib=sw.evaluate("()=>kGetLibrary()"); e2=[e for e in lib if e['title']=='第2話'][0]
    check(e2.get('pctWatched') is not None, '12 compréhension mémorisée au moment du visionnage', e2.get('pctWatched'))
    check('À revoir' not in pg.inner_text('#libAgain'), '12 pas encore de progrès')
    top=sorted(e2['counts'].items(), key=lambda x:-x[1])[:6]
    sw.evaluate("(ls)=>chrome.storage.local.get('words').then(d=>{const w=d.words||{}; for (const l of ls) w[l]='known'; return chrome.storage.local.set({words:w})})", [l for l,_ in top]); time.sleep(1.5)
    check('À revoir' in pg.inner_text('#libAgain') and '第2話' in pg.inner_text('#libAgain'), '12 « à revoir : tu as progressé »', pg.inner_text('#libAgain')[:200])
    pg.screenshot(path='/home/claude/kotoba/lib1.png', full_page=True)
    check(not errs, '11 aucune erreur de page', errs)
    ctx.close()
print('\n%s (%d vérifications)'%('tout est bon' if not ko[0] else '%d échec(s)'%ko[0], n[0])); sys.exit(1 if ko[0] else 0)
