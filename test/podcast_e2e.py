# Podcasts de bout en bout dans Chrome : faux Spotify, faux annuaire Apple, faux flux RSS, faux Whisper « parfait »
# (il retrouve dans l'épisode le morceau reçu et répond le texte vrai avec ses horaires). Vrai décodage MP3 et vraie découpe.
# Préparation : python pod/make_episode.py
import json, os, io, wave, time, shutil, subprocess, email
import numpy as np
from playwright.sync_api import sync_playwright
HERE = os.path.dirname(os.path.abspath(__file__)); EXT = os.path.join(HERE, '..', 'ext')
truth = json.load(open(HERE + '/pod/truth.json', encoding='utf-8'))
MP3 = open(HERE + '/pod/episode.mp3', 'rb').read()
pcm = np.frombuffer(subprocess.run(['ffmpeg', '-v', 'quiet', '-i', HERE + '/pod/episode.mp3', '-ac', '1', '-ar', '16000', '-f', 's16le', '-'], capture_output=True).stdout, np.int16).astype(np.float32)
N = 1 << int(np.ceil(np.log2(len(pcm) + 16000 * 40))); FP = np.fft.rfft(pcm, N)
asr = []
def fake_whisper(route):
    req = route.request
    if req.method == 'OPTIONS': return route.fulfill(status=204, headers={'access-control-allow-origin': '*', 'access-control-allow-headers': '*'})
    msg = email.message_from_bytes(b'Content-Type: ' + req.headers['content-type'].encode() + b'\r\n\r\n' + req.post_data_buffer)
    wav = next(p.get_payload(decode=True) for p in msg.get_payload() if p.get_filename())
    w = wave.open(io.BytesIO(wav)); x = np.frombuffer(w.readframes(w.getnframes()), np.int16).astype(np.float32)
    c = np.fft.irfft(FP * np.conj(np.fft.rfft(x, N)), N)[:len(pcm)]
    off = int(np.argmax(c)) / 16000; dur = len(x) / 16000
    segs = []
    for l in truth['lines']:
        mid = (l['start'] + l['end']) / 2
        if off <= mid <= off + dur: segs.append({'start': max(0, l['start'] - off), 'end': min(dur, l['end'] - off), 'text': l['text']})
    asr.append((round(off, 1), round(dur, 1), len(segs)))
    route.fulfill(status=200, content_type='application/json', headers={'access-control-allow-origin': '*'}, body=json.dumps({'text': ''.join(s['text'] for s in segs), 'segments': segs}))
EMBED = '<html><script id="__NEXT_DATA__" type="application/json">' + json.dumps({'props': {'pageProps': {'state': {'data': {'entity': {
    'uri': 'spotify:episode:' + 'A' * 22, 'title': '週末の過ごし方', 'subtitle': '日本語の時間', 'duration': int(truth['duration'] * 1000), 'releaseDate': {'isoString': '2026-12-01T06:00:00Z'}}}}}}}) + '</script></html>'
RSS = f'''<?xml version="1.0" encoding="UTF-8"?><rss xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd" version="2.0"><channel><title>日本語の時間</title><language>ja</language>
<item><title>週末の過ごし方</title><guid>ep7</guid><pubDate>Tue, 01 Dec 2026 06:00:00 GMT</pubDate><itunes:duration>{int(truth['duration'])}</itunes:duration><enclosure url="https://audio.test/ep7.mp3" type="audio/mpeg" length="{len(MP3)}"/></item></channel></rss>'''
net = []
def ok(body, ct): return lambda route: (net.append(route.request.url), route.fulfill(status=200, content_type=ct, headers={'access-control-allow-origin': '*'}, body=body))
ko = [0]; n = [0]
def check(c, label, extra=''):
    n[0] += 1; ko[0] += 0 if c else 1
    print(('ok   ' if c else 'FAIL ') + label + (('  -> ' + str(extra)) if (extra != '' and not c) else ''))
def wait(pg, js, sec=60):
    t = time.time()
    while time.time() - t < sec:
        if pg.evaluate(js): return True
        time.sleep(0.5)
    return False
with sync_playwright() as p:
    shutil.rmtree('/tmp/kprof-pod', ignore_errors=True)
    ctx = p.chromium.launch_persistent_context('/tmp/kprof-pod', executable_path='/usr/bin/google-chrome', headless=False, viewport={'width': 1000, 'height': 760},
        args=['--headless=new', f'--disable-extensions-except={EXT}', f'--load-extension={EXT}', '--no-proxy-server', '--autoplay-policy=no-user-gesture-required'])
    ctx.route('https://open.spotify.com/embed/**', ok(EMBED, 'text/html; charset=utf-8'))
    ctx.route('https://itunes.apple.com/**', ok(json.dumps({'results': [{'collectionName': '日本語の時間', 'feedUrl': 'https://feed.test/rss'}]}), 'application/json'))
    ctx.route('https://feed.test/**', ok(RSS, 'application/rss+xml; charset=utf-8'))
    ctx.route('https://audio.test/**', ok(MP3, 'audio/mpeg'))
    ctx.route('https://api.test/**', fake_whisper)
    sw = ctx.service_workers[0] if ctx.service_workers else ctx.wait_for_event('serviceworker'); time.sleep(1.2)
    ext = sw.url.split('/')[2]
    sw.evaluate("()=>chrome.storage.local.set({settings:{transcribeEngine:'whisper'}, whisper:{key:'sk-test',url:'https://api.test/v1/audio/transcriptions',model:'whisper-1'}})")
    pg = ctx.new_page(); errs = []; pg.on('pageerror', lambda e: errs.append(str(e)))
    pg.goto(f'chrome-extension://{ext}/podcast.html'); time.sleep(1)
    pg.fill('#link', 'https://open.spotify.com/intl-fr/episode/' + 'A' * 22 + '?si=abc'); pg.click('#open')
    t0 = time.time()
    check(wait(pg, "()=>document.querySelectorAll('.ln').length>0"), '1 le lien Spotify ouvre l\'épisode et le texte arrive', (pg.inner_text('#msg'), net, errs))
    check(wait(pg, "()=>document.getElementById('prog').textContent==='Transcription complète'", 120), '2 transcription complète', (pg.inner_text('#prog'), pg.inner_text('#msg'), errs))
    print('    %.1f s, %d fenêtres' % (time.time() - t0, len(asr)), asr)
    time.sleep(2)
    ep = sw.evaluate("async()=>{const i=(await chrome.storage.local.get('podIndex')).podIndex; return (await chrome.storage.local.get('ep|'+i[0]))['ep|'+i[0]]}")
    got = ep['lines']
    check([l['text'] for l in got] == [l['text'] for l in truth['lines']], '3 toutes les phrases, dans l\'ordre', (len(got), len(truth['lines']), [l['text'] for l in got][:6]))
    if len(got) == len(truth['lines']):
        d = [abs(a['start'] - b['start']) for a, b in zip(got, truth['lines'])]
        print('    écart des débuts : médian %.2f s, max %.2f s' % (np.median(d), max(d)))
        check(np.median(d) < 0.3 and max(d) < 1.2, '4 horaires justes', max(d))
    check(pg.locator('.ln .t[data-k]').count() > 100 and pg.locator('.ln ruby').count() > 20, '5 mots cliquables avec furigana', pg.locator('.ln ruby').count())
    # suit le son
    pg.locator('.ln').nth(6).locator('.tm').click(); time.sleep(1)
    check(pg.evaluate("()=>[...document.querySelectorAll('.ln')].findIndex(x=>x.classList.contains('now'))") == 6 and pg.evaluate("!document.getElementById('audio').paused"), '6 clic sur l\'heure : lecture et surlignage')
    check(wait(pg, "()=>document.querySelectorAll('.ln')[7].classList.contains('now')", 10), '7 le surlignage avance avec le son')
    pg.locator('.ln').nth(7).locator('.t[data-k]').first.hover(); time.sleep(1.2)
    check(pg.evaluate("document.getElementById('audio').paused"), '8 survol d\'un mot : fenêtre ouverte, son en pause')
    pg.screenshot(path=HERE + '/pod1.png')
    pg.mouse.move(5, 300); time.sleep(1)
    check(not pg.evaluate("document.getElementById('audio').paused"), '8 la lecture reprend ensuite')
    # Kotoba désactivé sur les vidéos : la page Podcasts, ouverte exprès, montre quand même la fenêtre des mots
    sw.evaluate("async()=>{const d=await chrome.storage.local.get('settings'); await chrome.storage.local.set({settings:{...d.settings,enabled:false}})}"); time.sleep(0.8)
    pg.locator('.ln').nth(7).locator('.t[data-k]').first.hover(); time.sleep(1.2)
    shown = pg.evaluate("getComputedStyle(document.querySelector('kotoba-overlay')).display !== 'none' && window.__kotobaStatus().pop !== ''")
    check(shown, '8 bis : interrupteur coupé, la fenêtre du mot s\'affiche quand même')
    pg.mouse.move(5, 300); time.sleep(1)
    sw.evaluate("async()=>{const d=await chrome.storage.local.get('settings'); await chrome.storage.local.set({settings:{...d.settings,enabled:true}})}")
    # réouverture : rien n'est redemandé
    before, calls = len(net), len(asr)
    pg.goto(f'chrome-extension://{ext}/podcast.html'); time.sleep(1)
    check(pg.locator('.item').count() == 1, '9 l\'épisode est dans la liste')
    pg.locator('.item b').click()
    check(wait(pg, "()=>document.querySelectorAll('.ln ruby').length>20 && document.getElementById('audio').duration>100", 20), '10 réouvert avec texte et son')
    check(len(net) == before and len(asr) == calls, '10 sans rien retélécharger ni retranscrire', net[before:])
    check(not errs, '11 aucune erreur de page', errs)
    ctx.close()
print(('%d échec(s)' % ko[0] if ko[0] else 'tout est bon') + ' (%d vérifications)' % n[0])
