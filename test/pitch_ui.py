# Accent de hauteur : fenêtre d'un mot, coach, carte de révision
import time, shutil, sys
from playwright.sync_api import sync_playwright
EXT='/home/claude/kotoba/ext'
ko=[0]
def check(c,label,extra=''):
    ko[0]+=0 if c else 1; print(('ok   ' if c else 'FAIL ')+label+(('  -> '+str(extra)) if (extra!='' and not c) else ''))
shutil.rmtree('/tmp/kprof-pa', ignore_errors=True)
with sync_playwright() as p:
    ctx=p.chromium.launch_persistent_context('/tmp/kprof-pa', executable_path='/usr/bin/google-chrome', headless=False, args=['--headless=new',f'--disable-extensions-except={EXT}',f'--load-extension={EXT}','--no-proxy-server','--autoplay-policy=no-user-gesture-required'], viewport={'width':1100,'height':700})
    sw=ctx.service_workers[0] if ctx.service_workers else ctx.wait_for_event('serviceworker'); time.sleep(1.2)
    eid=sw.url.split('/')[2]; errs=[]
    r=sw.evaluate("()=>handle({type:'pitchMany', items:[{word:'食べる',reading:'たべる'},{word:'箸',reading:'はし'},{word:'橋',reading:'はし'},{word:'コーヒー',reading:'こーひー'},{word:'zzz',reading:''}]})")
    check(r['items'][:4]==[[2],[1],[2],[3]] and r['items'][4] is None, '1 données : 食べる②, 箸①, 橋②, コーヒー③', r)
    pg=ctx.new_page(); pg.on('pageerror', lambda e: errs.append(str(e)))
    pg.goto('http://127.0.0.1:8811/coach.html'); time.sleep(1)
    pg.evaluate("()=>{const v=document.getElementById('v'); v.currentTime=1.4; return v.play()}"); time.sleep(0.8); pg.evaluate("document.getElementById('v').pause()"); time.sleep(0.4)
    tab=sw.evaluate("async()=>(await chrome.tabs.query({url:'http://127.0.0.1:8811/coach.html'}))[0].id")
    st=lambda: sw.evaluate("async(id)=>(await chrome.scripting.executeScript({target:{tabId:id},func:()=>window.__kotobaStatus()}))[0].result", tab)
    w=st()['ui']['word']
    pg.mouse.move(w['x'], w['y']-80); pg.mouse.move(w['x'], w['y'], steps=5); time.sleep(1.5)
    s=st(); print('   fenêtre :', s['pop'], '|', s['pitchPop'])
    check('accent' in s['pitchPop'] and ('型' in s['pitchPop']), '2 fenêtre d\'un mot : accent affiché', s['pitchPop'])
    pg.screenshot(path='/home/claude/kotoba/pitch1.png')
    pg.mouse.move(500,100); time.sleep(0.6)
    pg.keyboard.down('Shift'); pg.keyboard.press('KeyS'); pg.keyboard.up('Shift'); time.sleep(2)
    s=st(); print('   coach :', s['coachPitch'])
    check(len(s['coachPitch'])>=2 and any('天気' in x for x in s['coachPitch']), '3 coach : accent de chaque mot', s['coachPitch'])
    pg.screenshot(path='/home/claude/kotoba/pitch2.png')
    pg.keyboard.press('Escape')
    # désactivé
    sw.evaluate("async()=>{const d=await chrome.storage.local.get('settings'); await chrome.storage.local.set({settings:{...(d.settings||{}),pitch:false}})}"); time.sleep(0.8)
    pg.mouse.move(w['x'], w['y']-80); pg.mouse.move(w['x'], w['y'], steps=5); time.sleep(1.5)
    check(st()['pop'] and not st()['pitchPop'], '4 réglage désactivé : pas d\'accent')
    sw.evaluate("async()=>{const d=await chrome.storage.local.get('settings'); await chrome.storage.local.set({settings:{...(d.settings||{}),pitch:true}})}")
    # carte de révision
    sw.evaluate("()=>handle({type:'addCard',card:{lemma:'食べる',reading:'たべる',meaning:'manger',sentence:'ご飯を食べる。',text:'食べる',url:'u'}})")
    rv=ctx.new_page(); rv.on('pageerror', lambda e: errs.append(str(e))); rv.goto(f'chrome-extension://{eid}/review.html#reviser'); time.sleep(1)
    rv.click('#show'); time.sleep(1.2)
    txt=rv.inner_text('#cardPitch'); print('   carte :', txt)
    check('中高型' in txt and '②' in txt and rv.locator('#cardPitch svg').count()==1, '5 carte : 食べる 中高型 ②', txt)
    rv.screenshot(path='/home/claude/kotoba/pitch3.png')
    check(not errs, '6 aucune erreur de page', errs)
    ctx.close()
print('tout est bon' if not ko[0] else '%d échec(s)'%ko[0]); sys.exit(1 if ko[0] else 0)
