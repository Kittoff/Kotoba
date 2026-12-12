# Coach de prononciation de bout en bout : micro simulé (fichier WAV), faux serveur Whisper, vidéo avec piste de sous-titres
import time, json, sys, shutil, threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from playwright.sync_api import sync_playwright
EXT='/home/claude/kotoba/ext'; MIC='/home/claude/kotoba/test/mic_me.wav'
HEARD={'text':'今日はいい天気ですね','n':0}
class H(BaseHTTPRequestHandler):
    def do_POST(s):
        n=int(s.headers.get('content-length') or 0); body=s.rfile.read(n); HEARD['n']+=1; HEARD['bytes']=len(body)
        out=json.dumps({'text':HEARD['text']}).encode(); s.send_response(200); s.send_header('Content-Type','application/json'); s.send_header('Access-Control-Allow-Origin','*'); s.end_headers(); s.wfile.write(out)
    def do_OPTIONS(s):
        s.send_response(204); s.send_header('Access-Control-Allow-Origin','*'); s.send_header('Access-Control-Allow-Headers','*'); s.end_headers()
    def log_message(s,*a): pass
srv=ThreadingHTTPServer(('127.0.0.1',8831),H); threading.Thread(target=srv.serve_forever,daemon=True).start()
ko=[0]; n=[0]
def check(c,label,extra=''):
    n[0]+=1; ko[0]+=0 if c else 1
    print(('ok   ' if c else 'FAIL ')+label+(('  -> '+str(extra)) if (extra!='' and not c) else ''))
def launch(p, name, fake_ui=True, mic=None):
    shutil.rmtree('/tmp/kprof-'+name, ignore_errors=True)
    args=['--headless=new',f'--disable-extensions-except={EXT}',f'--load-extension={EXT}','--no-proxy-server','--autoplay-policy=no-user-gesture-required','--use-fake-device-for-media-stream',f'--use-file-for-fake-audio-capture={mic or MIC}']
    if fake_ui: args.append('--use-fake-ui-for-media-stream')
    ctx=p.chromium.launch_persistent_context('/tmp/kprof-'+name, executable_path='/usr/bin/google-chrome', headless=False, args=args, viewport={'width':1100,'height':700})
    sw=ctx.service_workers[0] if ctx.service_workers else ctx.wait_for_event('serviceworker'); time.sleep(1.2)
    sw.evaluate("async()=>{const d=await chrome.storage.local.get('settings'); await chrome.storage.local.set({settings:{...(d.settings||{}),transcribeEngine:'whisper'}, whisper:{key:'sk-test',url:'http://127.0.0.1:8831/v1/audio/transcriptions',model:'gpt-transcribe',preview:false}})}")
    pg=ctx.new_page(); errs=[]; pg.on('pageerror', lambda e: errs.append(str(e)))
    pg.goto('http://127.0.0.1:8811/coach.html'); time.sleep(1)
    tab=sw.evaluate("async()=>(await chrome.tabs.query({url:'http://127.0.0.1:8811/coach.html'}))[0].id")
    st=lambda: sw.evaluate("async(id)=>(await chrome.scripting.executeScript({target:{tabId:id},func:()=>window.__kotobaStatus()}))[0].result", tab)
    pg.evaluate("()=>{const v=document.getElementById('v'); v.currentTime=1.4; return v.play()}"); time.sleep(0.8); pg.evaluate("document.getElementById('v').pause()"); time.sleep(0.5)
    return ctx, sw, pg, st, errs
def click(pg, st, name):
    b=st()['coach']['btn'].get(name); pg.mouse.click(b['x'], b['y']); return b
def wait(st, cond, sec=20):
    t=time.time()
    while time.time()-t<sec:
        s=st()
        if cond(s): return s
        time.sleep(0.4)
    return st()
with sync_playwright() as p:
    ctx, sw, pg, st, errs = launch(p,'coach')
    check(st()['text']=='今日はいい天気ですね。', '0 phrase affichée', st()['text'])
    pg.mouse.move(500,200); pg.keyboard.down('Shift'); pg.keyboard.press('KeyS'); pg.keyboard.up('Shift'); time.sleep(1)
    s=st()['coach']; check(s['open'] and s['text']=='今日はいい天気ですね。' and s['idx']==1 and s['rows']==3, '1 Maj+S ouvre le coach sur la phrase en cours', s)
    check(pg.evaluate("document.getElementById('v').paused"), '1 la vidéo est en pause')
    # original : rejoue le passage et mesure sa mélodie
    click(pg, st, 'orig'); s=wait(st, lambda s: s['coach']['orig'], 12)['coach']
    t=pg.evaluate("document.getElementById('v').currentTime")
    check(s['orig'], '2 courbe de l\'original mesurée', s); check(3.2 < t < 4.0, '2 lecture arrêtée à la fin de la phrase', t)
    # répéter (enchaînement original puis micro)
    click(pg, st, 'rec'); s=wait(st, lambda s: s['coach']['score'] is not None, 30)['coach']
    check(s['score']==100 and s['heard']=='今日はいい天気ですね' and s['engine']=='whisper', '3 répétition exacte : 100 %', s)
    check(s['mine'], '3 courbe de ma voix mesurée'); check(HEARD['n']==1 and HEARD.get('bytes',0)>20000, '3 audio envoyé à Whisper', HEARD)
    pg.screenshot(path='/home/claude/kotoba/coach1.png')
    # moins bien : mots oubliés
    HEARD['text']='今日は天気です'
    chain=st()['coach']['btn']['chain']; pg.mouse.click(chain['x'],chain['y']); time.sleep(0.3)
    check(not st()['coach']['btn']['chain']['on'], '4 « original puis micro » décoché')
    click(pg, st, 'rec'); time.sleep(1.5)
    check(st()['coach']['rec'], '4 enregistrement en cours')
    s=wait(st, lambda s: s['coach']['heard']=='今日は天気です', 30)['coach']
    check(s['score'] is not None and 40 < s['score'] < 80, '4 phrase incomplète : score partiel', s['score'])
    pg.screenshot(path='/home/claude/kotoba/coach2.png')
    r=sw.evaluate("()=>handle({type:'coachPlay'})"); check(r.get('ok') and r.get('dur',0)>1, '5 « Ma voix » relit l\'enregistrement', r)
    # arrêt manuel
    click(pg, st, 'rec'); time.sleep(1.2); click(pg, st, 'rec')
    s=wait(st, lambda s: not s['coach']['rec'] and s['coach']['heard'], 15)['coach']; check(not s['rec'], '6 « J\'ai fini » arrête l\'enregistrement')
    # phrase suivante
    click(pg, st, 'next'); time.sleep(1.2); s=st()['coach']
    check(s['text']=='また明日。' and s['idx']==2 and s['score'] is None and not s['orig'], '7 phrase suivante', s)
    check(abs(pg.evaluate("document.getElementById('v').currentTime")-4.0)<0.3, '7 la vidéo se place sur la phrase')
    pg.keyboard.press('Escape'); time.sleep(0.4); check(not st()['coach']['open'], '8 Échap ferme le coach')
    d=sw.evaluate("()=>chrome.storage.local.get('stats')"); day=list(d['stats'].values())[-1]
    check(day.get('shadow',0)>=2, '9 statistiques : répétitions comptées', day)
    check(not errs, '10 aucune erreur de page', errs)
    ctx.close()
    # sans autorisation du micro
    ctx, sw, pg, st, errs = launch(p,'coach2', fake_ui=False)
    pg.mouse.move(500,200); pg.keyboard.down('Shift'); pg.keyboard.press('KeyS'); pg.keyboard.up('Shift'); time.sleep(1)
    chain=st()['coach']['btn']['chain']; pg.mouse.click(chain['x'],chain['y']); time.sleep(0.2)
    click(pg, st, 'rec'); s=wait(st, lambda s: 'droit' in s['coach']['msg'], 10)['coach']
    print('   message :', s['msg'])
    check('droit' in s['msg'] and 'micperm' in s['btn'], '11 micro non autorisé : bouton « Autoriser le micro »', s)
    if 'micperm' in s['btn']:
        click(pg, st, 'micperm'); time.sleep(1.5)
        urls=sw.evaluate("async()=>(await chrome.tabs.query({})).map(t=>t.url||t.pendingUrl)")
        check(any('mic.html' in u for u in urls), '11 la page d\'autorisation s\'ouvre', urls)
    ctx.close()
    # accent : voix de synthèse qui suit (ou non) l'accent de 今日① et 天気①
    for wav, want in [('mic_accent_good.wav', True), ('mic_accent_bad.wav', False)]:
        HEARD['text']='今日はいい天気ですね'
        ctx, sw, pg, st, errs = launch(p, 'coach-acc', mic='/home/claude/kotoba/test/'+wav)
        pg.mouse.move(500,200); pg.keyboard.down('Shift'); pg.keyboard.press('KeyS'); pg.keyboard.up('Shift'); time.sleep(1.5)
        chain=st()['coach']['btn']['chain']; pg.mouse.click(chain['x'],chain['y']); time.sleep(0.2)
        click(pg, st, 'rec'); s=wait(st, lambda s: s['coach']['score'] is not None, 30)['coach']
        acc=s['accent']; print('   ', wav, acc)
        if want: check(acc and acc['n']==2 and acc['good']==2, '15 accent juste : 2 mots sur 2', acc)
        else: check(acc and acc['n']==2 and acc['good']==0 and any('descendre' in x for x in acc['issues']), '15 accent faux : chutes manquées signalées', acc)
        pg.screenshot(path='/home/claude/kotoba/coach_acc_%s.png' % ('ok' if want else 'ko'))
        ctx.close()
srv.shutdown()
print('\n%s (%d vérifications)'%('tout est bon' if not ko[0] else '%d échec(s)'%ko[0], n[0])); sys.exit(1 if ko[0] else 0)
