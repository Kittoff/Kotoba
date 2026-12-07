# Rōmaji : sous-titres d'une piste, interrupteur Maj+O, panneau de sélection, fenêtre d'un mot
import time, json
from playwright.sync_api import sync_playwright
EXT='/home/claude/kotoba/ext'
RECT_JS = """([sel, a, b]) => { const el = document.querySelector(sel); const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let n, i = 0; const out = [];
  while ((n = w.nextNode())) { for (let k = 0; k < n.data.length; k++) { if (i >= a && i < b) { const r = document.createRange(); r.setStart(n, k); r.setEnd(n, k + 1); out.push(r.getBoundingClientRect()); } i++; } }
  const f = out[0], l = out[out.length - 1]; return { fx: f.left + f.width / 2, fy: f.top + f.height / 2, lx: l.right - 2, ly: l.top + l.height / 2 }; }"""
with sync_playwright() as p:
    ctx=p.chromium.launch_persistent_context('/tmp/kprof-rom', executable_path='/usr/bin/google-chrome', headless=False,
        args=['--headless=new',f'--disable-extensions-except={EXT}',f'--load-extension={EXT}','--no-proxy-server','--autoplay-policy=no-user-gesture-required'], viewport={'width':1000,'height':600})
    sw=ctx.service_workers[0] if ctx.service_workers else ctx.wait_for_event('serviceworker'); time.sleep(1.5)
    errs=[]
    pg=ctx.new_page(); pg.on('pageerror', lambda e: errs.append(str(e)))
    pg.goto('http://127.0.0.1:8811/track.html'); pg.evaluate("document.getElementById('v').play()"); time.sleep(3)
    tabid=sw.evaluate("async()=>{const ts=await chrome.tabs.query({url:'http://127.0.0.1:8811/track.html'}); return ts[0].id}")
    st=lambda: sw.evaluate("async(id)=>(await chrome.scripting.executeScript({target:{tabId:id},func:()=>window.__kotobaStatus()}))[0].result", tabid)
    s=st(); print('1) par défaut      : texte =', repr(s['text']), '| romaji =', repr(s['rm']))
    sw.evaluate("async()=>{const d=await chrome.storage.local.get('settings'); await chrome.storage.local.set({settings:{...(d.settings||{}),romaji:true}})}"); time.sleep(1)
    s=st(); print('2) réglage activé  : romaji =', repr(s['rm'])); pg.screenshot(path='/home/claude/kotoba/rom1.png')
    pg.mouse.move(500,300); pg.keyboard.down('Shift'); pg.keyboard.press('KeyO'); pg.keyboard.up('Shift'); time.sleep(0.6)
    print('3) Maj+O           : romaji =', repr(st()['rm']))
    pg.keyboard.down('Shift'); pg.keyboard.press('KeyO'); pg.keyboard.up('Shift'); time.sleep(0.6)
    print('4) Maj+O de nouveau: romaji =', repr(st()['rm']))
    # fenêtre d'un mot : romaji de la lecture
    pg.mouse.move(340,433); pg.mouse.move(361,434,steps=4); time.sleep(1.6)
    s=st(); print('5) mot survolé     :', repr(s['pop']), '| romaji du mot =', repr(s['popRom'])); pg.screenshot(path='/home/claude/kotoba/rom2.png')
    # mode français seul : plus de romaji
    sw.evaluate("async()=>{const d=await chrome.storage.local.get('settings'); await chrome.storage.local.set({settings:{...(d.settings||{}),frOnly:true}})}"); time.sleep(1)
    print('6) français seul   : romaji =', repr(st()['rm']))
    sw.evaluate("async()=>{const d=await chrome.storage.local.get('settings'); await chrome.storage.local.set({settings:{...(d.settings||{}),frOnly:false}})}")
    # panneau de sélection (page web ordinaire)
    pg2=ctx.new_page(); pg2.on('pageerror', lambda e: errs.append(str(e))); pg2.goto('http://127.0.0.1:8811/websel.html'); time.sleep(1.2)
    tab2=sw.evaluate("async()=>{const ts=await chrome.tabs.query({url:'http://127.0.0.1:8811/websel.html'}); return ts[0].id}")
    st2=lambda: sw.evaluate("async(id)=>(await chrome.scripting.executeScript({target:{tabId:id},func:()=>window.__kotobaStatus()}))[0].result", tab2)
    r=pg2.evaluate(RECT_JS,['#p1',14,31])
    pg2.keyboard.down('Shift'); pg2.mouse.move(r['fx'],r['fy']); pg2.mouse.down(); pg2.mouse.move(r['lx'],r['ly'],steps=8); pg2.mouse.up(); pg2.keyboard.up('Shift'); time.sleep(1.5)
    s=st2(); print('7) panneau         :', repr(s['sel']['text']), '| romaji =', repr(s['sel']['sr'])); pg2.screenshot(path='/home/claude/kotoba/rom3.png')
    pg2.keyboard.down('Shift'); pg2.keyboard.press('KeyO'); pg2.keyboard.up('Shift'); time.sleep(0.6)
    print('8) Maj+O (panneau) : romaji =', repr(st2()['sel']['sr']))
    print('erreurs page :', errs)
    ctx.close()
