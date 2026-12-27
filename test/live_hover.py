# Survol pendant la transcription automatique : la phrase survolée reste affichée, même si la transcription continue
import time, shutil, os
from playwright.sync_api import sync_playwright
EXT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'ext')
ko = [0]
def check(c, label, extra=''):
    ko[0] += 0 if c else 1; print(('ok   ' if c else 'FAIL ') + label + ('' if c else '  -> ' + str(extra)))
with sync_playwright() as p:
    shutil.rmtree('/tmp/kprof-lh', ignore_errors=True)
    ctx = p.chromium.launch_persistent_context('/tmp/kprof-lh', executable_path='/usr/bin/google-chrome', headless=False, viewport={'width': 1100, 'height': 700},
        args=['--headless=new', f'--disable-extensions-except={EXT}', f'--load-extension={EXT}', '--no-proxy-server', '--autoplay-policy=no-user-gesture-required'])
    sw = ctx.service_workers[0] if ctx.service_workers else ctx.wait_for_event('serviceworker'); time.sleep(1.2)
    pg = ctx.new_page(); errs = []; pg.on('pageerror', lambda e: errs.append(str(e)))
    pg.goto('http://127.0.0.1:8811/coach.html'); time.sleep(1)
    tab = sw.evaluate("async()=>(await chrome.tabs.query({url:'http://127.0.0.1:8811/coach.html'}))[0].id")
    st = lambda: sw.evaluate("async(id)=>(await chrome.scripting.executeScript({target:{tabId:id},func:()=>window.__kotobaStatus()}))[0].result", tab)
    live = lambda text, final: sw.evaluate("async([id,m])=>chrome.tabs.sendMessage(id,m)", [tab, {'type': 'liveSub', 'text': text, 'final': final}])
    sw.evaluate("async(id)=>chrome.tabs.sendMessage(id,{type:'liveState',on:true})", tab)
    live('今日はいい天気ですね', True); time.sleep(2.5)
    w = st()['ui']['word']; check(w, '1 la phrase transcrite a des mots cliquables', st())
    pg.mouse.move(w['x'], w['y']); time.sleep(1)
    check(st()['pop'] != '', '2 survol : la fenêtre du mot s\'ouvre', st()['pop'])
    live('明日は雨が降るそうです', False); time.sleep(0.7); live('明日は雨が降るそうです。', True); time.sleep(1)
    s = st(); check(s['pop'] != '' and s['text'] == '今日はいい天気ですね', '3 la transcription continue sans fermer la fenêtre ni changer la phrase', (s['pop'], s['text']))
    time.sleep(6); s = st(); check(s['text'] == '今日はいい天気ですね', '4 la phrase ne s\'efface pas pendant le survol', s['text'])
    pg.mouse.move(1050, 30); time.sleep(1.2)
    s = st(); check(s['text'] == '明日は雨が降るそうです。' and s['pop'] == '', '5 en quittant, la dernière phrase s\'affiche', (s['pop'], s['text']))
    check(not errs, '6 aucune erreur de page', errs)
    ctx.close()
print('%d échec(s)' % ko[0] if ko[0] else 'tout est bon')
