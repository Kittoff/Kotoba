import time, json, random, datetime
from playwright.sync_api import sync_playwright
EXT='/tmp/ext-test'
random.seed(3)
stats={}; known=120
today=datetime.date.today()
for i in range(29,-1,-1):
    d=today-datetime.timedelta(days=i)
    if random.random()<0.15 and i>2: continue
    known+=random.randint(2,14)
    r=random.randint(10,60)
    stats[d.isoformat()]={'reviews':r,'again':random.randint(0,r//4),'watch':random.randint(600,4200),'lookups':random.randint(10,80),'newCards':random.randint(2,12),'known':known}
now=int(time.time()*1000)
cards=[{'id':str(i),'lemma':'w%d'%i,'due':now+random.randint(-2,13)*86400000,'interval':random.choice([0,1,3,8,25,40]),'reps':random.randint(0,6),'lapses':0,'created':now} for i in range(140)]
words={('k%d'%i):'known' for i in range(known)}
with sync_playwright() as p:
    ctx=p.chromium.launch_persistent_context('/tmp/kprof-st', executable_path='/usr/bin/google-chrome', headless=False,
        args=['--headless=new',f'--disable-extensions-except={EXT}',f'--load-extension={EXT}','--no-proxy-server'], viewport={'width':1100,'height':900})
    sw=ctx.service_workers[0] if ctx.service_workers else ctx.wait_for_event('serviceworker'); eid=sw.url.split('/')[2]; time.sleep(1)
    sw.evaluate("d=>chrome.storage.local.set(d)", {'stats':stats,'cards':cards,'words':words})
    pg=ctx.new_page(); pg.goto(f'chrome-extension://{eid}/review.html#stats'); time.sleep(1.2)
    box=pg.query_selector('#chReviews svg').bounding_box(); pg.mouse.move(box['x']+box['width']-40, box['y']+90); time.sleep(0.4)
    pg.screenshot(path='stats.png', full_page=True)
    ctx.close()
