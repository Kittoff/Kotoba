# Mode en direct Spotify : faux lecteur web (vraie voix, position affichée à la seconde), vraie capture du son de l'onglet,
# vrai découpage des phrases, faux Whisper. La protection DRM du vrai lecteur ne peut pas être reproduite ici.
import os, time, shutil, json, threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from playwright.sync_api import sync_playwright
HERE = os.path.dirname(os.path.abspath(__file__)); EXT = os.path.join(HERE, '..', 'ext'); ID = 'jgilifjifjhannafgoplcdbjlpekccmn'
WAV = open(HERE + '/mic_me.wav', 'rb').read()
PAGE = '''<html><head><title>Spotify</title></head><body>
<div data-testid="now-playing-widget"><a href="/episode/EPTEST">週末の過ごし方</a></div>
<span data-testid="playback-position">1:00</span>
<button data-testid="control-button-playpause" aria-label="Pause">⏯</button>
<button data-testid="control-button-seek-back-15">-15</button>
<audio id="a" src="/voice.wav" loop autoplay></audio>
<script>
  const a = document.getElementById('a'), p = document.querySelector('[data-testid="playback-position"]');
  let base = 60, last = 0, acc = 0;
  navigator.mediaSession.metadata = new MediaMetadata({ title: '週末の過ごし方', artist: '日本語の時間' });
  setInterval(() => {
    if (a.currentTime < last) acc += a.duration; last = a.currentTime;
    const s = Math.floor(base + acc + a.currentTime); window.position = base + acc + a.currentTime;
    p.textContent = Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
    navigator.mediaSession.playbackState = a.paused ? 'paused' : 'playing';
  }, 200);
  document.querySelector('[data-testid="control-button-playpause"]').onclick = () => (a.paused ? a.play() : a.pause());
  document.querySelector('[data-testid="control-button-seek-back-15"]').onclick = () => (base -= 15);
</script></body></html>'''
SENT = ['今日はいい天気ですね。', '週末は何をしますか。', '友達と映画を見ます。', '日本語の勉強は楽しいです。', '駅の前に新しい店があります。', '朝ご飯を食べましたか。']
calls = []
# serveur local : les requêtes du document caché de l'extension ne passent pas par Playwright
class Whisper(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def cors(self, code):
        self.send_response(code); self.send_header('access-control-allow-origin', '*'); self.send_header('access-control-allow-headers', '*')
    def do_OPTIONS(self): self.cors(204); self.end_headers()
    def do_POST(self):
        self.rfile.read(int(self.headers['content-length']))
        t = SENT[len(calls) % len(SENT)]; calls.append(t)
        self.cors(200); self.send_header('content-type', 'application/json'); self.end_headers()
        self.wfile.write(json.dumps({'text': t, 'segments': [{'start': 0, 'end': 2, 'text': t, 'no_speech_prob': 0, 'avg_logprob': -0.2, 'compression_ratio': 1}]}).encode())
srv = ThreadingHTTPServer(('127.0.0.1', 8871), Whisper); threading.Thread(target=srv.serve_forever, daemon=True).start()
BARE = bool(os.environ.get('BARE'))
if BARE:
    PAGE = '<html><head><title>Spotify</title></head><body><button data-testid="control-button-playpause" aria-label="Pause">x</button><audio id="a" src="/voice.wav" loop autoplay></audio></body></html>'
ko = [0]; n = [0]
def check(c, label, extra=''):
    n[0] += 1; ko[0] += 0 if c else 1
    print(('ok   ' if c else 'FAIL ') + label + ('' if c else '  -> ' + str(extra)), flush=True)
def wait(pg, js, sec=40):
    t = time.time()
    while time.time() - t < sec:
        if pg.evaluate(js): return True
        time.sleep(0.5)
    return False
with sync_playwright() as p:
    shutil.rmtree('/tmp/kprof-spl', ignore_errors=True)
    ctx = p.chromium.launch_persistent_context('/tmp/kprof-spl', executable_path='/usr/bin/google-chrome', headless=False, viewport={'width': 1000, 'height': 760},
        args=['--headless=new', f'--disable-extensions-except={EXT}', f'--load-extension={EXT}', '--no-proxy-server', f'--allowlisted-extension-id={ID}', '--autoplay-policy=no-user-gesture-required'])
    ctx.route('https://open.spotify.com/**', lambda r: r.fulfill(status=200, content_type='audio/wav', body=WAV) if 'voice.wav' in r.request.url else r.fulfill(status=200, content_type='text/html; charset=utf-8', body=PAGE))
    sw = ctx.service_workers[0] if ctx.service_workers else ctx.wait_for_event('serviceworker'); time.sleep(1.2)
    sw.evaluate("()=>chrome.storage.local.set({settings:{transcribeEngine:'whisper'}, whisper:{key:'sk-test',url:'http://127.0.0.1:8871/v1/audio/transcriptions',model:'whisper-1',preview:false}})")
    spot = ctx.pages[0]; spot.goto('https://open.spotify.com/episode/EPTEST'); time.sleep(1.5)
    pop = ctx.new_page(); errs = []
    pop.add_init_script("if(location.protocol==='chrome-extension:'&&location.pathname==='/popup.html'){const q=chrome.tabs.query.bind(chrome.tabs);chrome.tabs.query=(o)=>o&&o.active?q({url:'https://open.spotify.com/*'}):q(o)}")
    pop.on('pageerror', lambda e: errs.append(str(e)))
    pop.goto(f'chrome-extension://{ID}/popup.html'); time.sleep(1)
    if os.environ.get('LOCAL'):   # moteur choisi : Whisper local, jamais téléchargé
        sw.evaluate("()=>chrome.storage.local.set({settings:{transcribeEngine:'local'}})"); pop.reload(); time.sleep(1)
        with ctx.expect_page(timeout=20000) as new: pop.click('#spLive')
        pg = new.value; pg.on('pageerror', lambda e: errs.append(str(e))); pg.wait_for_load_state(); pop.close(); time.sleep(4)
        check('reconnaissance de Chrome utilisée' in pg.inner_text('#msg') and 'Moteur : reconnaissance de Chrome' in pg.inner_text('#spState'), 'Whisper local absent : la page s\'ouvre avec la reconnaissance de Chrome', (pg.inner_text('#msg'), pg.inner_text('#spState')))
        check(not errs, 'aucune erreur de page', errs)
        ctx.close(); print('%d échec(s)' % ko[0] if ko[0] else 'tout est bon'); raise SystemExit
    with ctx.expect_page(timeout=20000) as new: pop.click('#spLive')
    pg = new.value; pg.on('pageerror', lambda e: errs.append(str(e))); pg.wait_for_load_state()
    check('#direct=' in pg.url, '1 le bouton lance l\'écoute et ouvre la page Podcasts', pg.url)
    pop.close()
    check(wait(pg, "()=>document.querySelectorAll('.ln').length>=2", 60), '2 les phrases arrivent au fil de l\'écoute', (len(calls), pg.inner_text('#msg'), pg.inner_text('#spState'), errs))
    if BARE:
        print('    état affiché :', pg.inner_text('#spState'))
        ctx.close(); print('%d échec(s)' % ko[0] if ko[0] else 'tout est bon'); raise SystemExit
    check('週末の過ごし方' in pg.inner_text('#ep'), '3 titre de l\'épisode lu sur le lecteur', pg.inner_text('main')[:200])
    key = "async()=>(await chrome.storage.local.get('ep|sp|EPTEST'))['ep|sp|EPTEST']"
    ep = sw.evaluate(key); pos = spot.evaluate('window.position')
    starts = [l['start'] for l in ep['lines']]; print('    débuts', starts, 'lecteur à', round(pos, 1), 'voix de', round((len(WAV) - 44) / 96000, 1), 's env.')
    check(starts == sorted(starts) and all(59 <= s <= pos for s in starts), '4 phrases datées avec la position du lecteur', (starts, pos))
    check(wait(pg, "()=>document.querySelectorAll('.ln ruby').length>3 && document.querySelector('.ln.now')", 10), '5 furigana et phrase surlignée')
    pg.locator('.ln').first.locator('.t[data-k]').first.hover(); time.sleep(1.5)
    check(spot.evaluate("document.getElementById('a').paused") and pg.evaluate("window.__kotobaStatus().pop !== ''"), '6 survol d\'un mot : fenêtre ouverte, Spotify en pause')
    pg.screenshot(path=HERE + '/spot1.png')
    pg.mouse.move(980, 400); time.sleep(1.5)
    check(not spot.evaluate("document.getElementById('a').paused"), '7 Spotify reprend ensuite')
    pg.goto(f'chrome-extension://{ID}/podcast.html'); time.sleep(4)
    check('À l\'écoute' in pg.inner_text('#spState') or 'En pause' in pg.inner_text('#spState'), 'page ouverte normalement pendant l\'écoute : elle s\'y raccroche', pg.inner_text('main')[:300])
    pg.click('#spStop'); time.sleep(1.5)
    count = len(sw.evaluate(key)['lines']); c = len(calls); time.sleep(6)
    check(len(calls) == c and 'n\'écoute pas' in pg.inner_text('#spState'), '8 « Arrêter l\'écoute » arrête la transcription', (c, len(calls), pg.inner_text('#spState')))
    # réécoute : page rouverte, texte déjà là, il suit le lecteur sans rien transcrire
    pg.goto(f'chrome-extension://{ID}/podcast.html'); time.sleep(1)
    check(pg.locator('.item').count() == 1 and 'Spotify en direct' in pg.inner_text('.item'), '9 l\'épisode est dans la liste')
    pg.locator('.item b').click()
    check(wait(pg, f"()=>document.querySelectorAll('.ln').length=={count}", 10), '10 texte retrouvé')
    spot.evaluate("base -= Math.round(window.position - %f - 0.5)" % starts[-1]); 
    check(wait(pg, f"()=>[...document.querySelectorAll('.ln')].findIndex(x=>x.classList.contains('now'))=={len(starts)-1}", 8), '11 à la réécoute le surlignage suit Spotify')
    check(not errs, '12 aucune erreur de page', errs)
    ctx.close()
print(('%d échec(s)' % ko[0] if ko[0] else 'tout est bon') + ' (%d vérifications)' % n[0])
