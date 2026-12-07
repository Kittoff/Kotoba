# Maj + glisser / Maj + clic sur une page japonaise : panneau de sélection, traduction, liens, ruby, survol existant
import time, json
from playwright.sync_api import sync_playwright
EXT='/home/claude/kotoba/ext'
URL='http://127.0.0.1:8811/websel.html'
RECT_JS = """([sel, a, b]) => {   // rectangle du caractère a..b d'un texte
  const el = document.querySelector(sel); const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let n, i = 0; const out = [];
  while ((n = w.nextNode())) { for (let k = 0; k < n.data.length; k++) { if (i >= a && i < b) { const r = document.createRange(); r.setStart(n, k); r.setEnd(n, k + 1); out.push(r.getBoundingClientRect()); } i++; } }
  const f = out[0], l = out[out.length - 1]; return { fx: f.left + f.width / 2, fy: f.top + f.height / 2, lx: l.right - 2, ly: l.top + l.height / 2 };
}"""
with sync_playwright() as p:
    ctx=p.chromium.launch_persistent_context('/tmp/kprof-websel', executable_path='/usr/bin/google-chrome', headless=False,
        args=['--headless=new',f'--disable-extensions-except={EXT}',f'--load-extension={EXT}','--no-proxy-server'], viewport={'width':900,'height':800})
    sw=ctx.service_workers[0] if ctx.service_workers else ctx.wait_for_event('serviceworker'); time.sleep(1.5)
    pg=ctx.new_page(); errs=[]; pg.on('pageerror', lambda e: errs.append(str(e)))
    pg.goto(URL); time.sleep(1.2)
    tabid=sw.evaluate("async()=>{const ts=await chrome.tabs.query({url:'http://127.0.0.1:8811/websel.html'}); return ts[0].id}")
    st=lambda: sw.evaluate("async(id)=>(await chrome.scripting.executeScript({target:{tabId:id},func:()=>window.__kotobaStatus()}))[0].result", tabid)
    def wait_tr(n=8):
        for _ in range(n*2):
            s=st()
            if s['sel']['tr'] and s['sel']['tr']!='Traduction…' and s['sel']['sx']: return s
            time.sleep(0.5)
        return st()
    def drag(sel,a,b,shift=True):
        r=pg.evaluate(RECT_JS,[sel,a,b])
        if shift: pg.keyboard.down('Shift')
        pg.mouse.move(r['fx'],r['fy']); pg.mouse.down(); pg.mouse.move((r['fx']+r['lx'])/2,r['ly'],steps=6); pg.mouse.move(r['lx'],r['ly'],steps=6); pg.mouse.up()
        if shift: pg.keyboard.up('Shift')
        time.sleep(0.4)
    # faux réseau de traduction dans le document offscreen (l'analyse en crée un)
    FAKE = "(()=>{const f=window.fetch;window.fetch=(u,o)=>String(u).includes('translate.googleapis.com')?Promise.resolve(new Response(JSON.stringify([[['Au parc, on a mange le dejeuner avec des amis.','x',null,null,10]],null,'ja']),{status:200})):f(u,o)})()"
    pg.keyboard.down('Shift'); pg.mouse.move(60,180); pg.mouse.move(70,181); pg.keyboard.up('Shift'); time.sleep(1.5)  # déclenche un analyze -> crée l'offscreen
    try:
        cs=ctx.new_cdp_session(pg)
        tg=[x for x in cs.send('Target.getTargets')['targetInfos'] if 'offscreen.html' in x.get('url','')]
        print('offscreen targets :', len(tg))
        if tg:
            sid=cs.send('Target.attachToTarget',{'targetId':tg[0]['targetId'],'flatten':False})['sessionId']
            cs.send('Target.sendMessageToTarget',{'sessionId':sid,'message':json.dumps({'id':1,'method':'Runtime.evaluate','params':{'expression':FAKE}})})
            time.sleep(0.5)
    except Exception as ex: print('cdp:',ex)
    # 1) Maj + glisser sur « 公園で友達と一緒に昼ご飯を食べました »
    drag('#p1',16,31)
    s=wait_tr(); print('1) glisser  :', json.dumps(s['sel'],ensure_ascii=False))
    pg.screenshot(path='/home/claude/kotoba/websel1.png')
    w=s['sel']['w']
    if w:
        pg.mouse.move(w['x']-40,w['y']+60); pg.mouse.move(w['x'],w['y'],steps=4); time.sleep(1.2)
        s2=st(); print('1b) mot du panneau :', repr(w['t']), '-> fenêtre =', repr(s2['pop']), '| panneau toujours ouvert =', s2['sel']['open'])
        pg.screenshot(path='/home/claude/kotoba/websel1b.png')
    # clic sur un mot du panneau → fenêtre de définition (le panneau est dans un Shadow DOM fermé : on passe par la souris)
    # 2) Échap ferme
    pg.keyboard.press('Escape'); time.sleep(0.3)
    if st()['sel']['open']: pg.keyboard.press('Escape'); time.sleep(0.3)  # 1er appui : fenêtre du mot, 2e : panneau
    print('2) après Échap : ouvert =', st()['sel']['open'], '| fenêtre mot =', repr(st()['pop']))
    CLOSE=lambda: (pg.mouse.click(5,790), time.sleep(0.3))
    CLOSE()
    # 3) glisser à l'envers (de la fin vers le début)
    r=pg.evaluate(RECT_JS,['#p2',0,10])
    pg.keyboard.down('Shift'); pg.mouse.move(r['lx'],r['ly']); pg.mouse.down(); pg.mouse.move(r['fx']-8,r['fy'],steps=10); pg.mouse.up(); pg.keyboard.up('Shift'); time.sleep(0.5)
    print('3) a l envers :', repr(st()['sel']['text']))
    CLOSE()
    # 4) Maj + clic = phrase entière (2e phrase du paragraphe 1)
    r=pg.evaluate(RECT_JS,['#p1',18,19])
    pg.keyboard.down('Shift'); pg.mouse.click(r['fx'],r['fy']); pg.keyboard.up('Shift'); time.sleep(0.6)
    print('4) Maj+clic  :', repr(st()['sel']['text']))
    CLOSE()
    # 5) Maj + clic sur un lien : on traduit, on ne navigue pas
    n0=len(ctx.pages); r=pg.evaluate(RECT_JS,['#lnk',2,3])
    pg.keyboard.down('Shift'); pg.mouse.click(r['fx'],r['fy']); pg.keyboard.up('Shift'); time.sleep(0.8)
    print('5) lien      : url =', pg.url.split('/')[-1], '| nouvelles fenêtres =', len(ctx.pages)-n0, '| texte =', repr(st()['sel']['text']))
    CLOSE()
    # 6) ruby : seulement le texte de base (on glisse du 1er au dernier caractère de base)
    rr=pg.evaluate("""()=>{const rb=[...document.querySelectorAll('#p4 ruby')].map(r=>r.firstChild); const f=document.createRange(); f.setStart(rb[0],0); f.setEnd(rb[0],1); const l=document.createRange(); l.setStart(rb[2],0); l.setEnd(rb[2],1); const a=f.getBoundingClientRect(), b=l.getBoundingClientRect(); return {fx:a.left+a.width/2, fy:a.top+a.height/2, lx:b.right-2, ly:b.top+b.height/2}}""")
    pg.keyboard.down('Shift'); pg.mouse.move(rr['fx'],rr['fy']); pg.mouse.down(); pg.mouse.move(rr['lx'],rr['ly'],steps=10); pg.mouse.up(); pg.keyboard.up('Shift'); time.sleep(0.6)
    print('6) ruby      :', repr(st()['sel']['text']))
    CLOSE()
    # 7) texte non japonais : rien ne se passe, et le comportement natif reste
    r=pg.evaluate(RECT_JS,['#p5',0,4]); pg.keyboard.down('Shift'); pg.mouse.click(r['fx'],r['fy']); pg.keyboard.up('Shift'); time.sleep(0.4)
    print('7) anglais   : ouvert =', st()['sel']['open'])
    # 8) glisser sans Maj : sélection native, aucun panneau
    pg.keyboard.press('Escape'); r=pg.evaluate(RECT_JS,['#p2',0,6]); pg.mouse.move(r['fx'],r['fy']); pg.mouse.down(); pg.mouse.move(r['lx'],r['ly'],steps=6); pg.mouse.up(); time.sleep(0.4)
    print('8) sans Maj  : ouvert =', st()['sel']['open'], '| sélection native =', repr(pg.evaluate('getSelection().toString()')))
    # 9) régression : le survol avec Maj ouvre toujours la définition
    pg.mouse.click(5,5); time.sleep(0.2)
    r=pg.evaluate(RECT_JS,['#p2',8,9]); pg.keyboard.down('Shift'); pg.mouse.move(r['fx']-30,r['fy']); pg.mouse.move(r['fx'],r['fy'],steps=5); time.sleep(0.2); pg.mouse.move(r['fx']+1,r['fy']); time.sleep(1.2)
    s=st(); print('9) survol Maj : fenêtre =', repr(s['pop']), '| panneau ouvert =', s['sel']['open']); pg.screenshot(path='/home/claude/kotoba/websel9.png'); pg.keyboard.up('Shift')
    print('erreurs page :', errs)
    ctx.close()
