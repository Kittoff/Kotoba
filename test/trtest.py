import time, json
from playwright.sync_api import sync_playwright
EXT='/home/claude/kotoba/ext'
with sync_playwright() as p:
    ctx=p.chromium.launch_persistent_context('/tmp/kprof-tr', executable_path='/usr/bin/google-chrome', headless=False,
        args=['--headless=new',f'--disable-extensions-except={EXT}',f'--load-extension={EXT}','--no-proxy-server'])
    sw=ctx.service_workers[0] if ctx.service_workers else ctx.wait_for_event('serviceworker'); eid=sw.url.split('/')[2]
    pg=ctx.new_page(); pg.goto(f'chrome-extension://{eid}/popup.html')
    print(pg.evaluate("chrome.runtime.sendMessage({type:'translate',text:'猫が好きです'})"))
    print(pg.evaluate("'Translator' in self"), pg.evaluate("self.Translator ? Translator.availability({sourceLanguage:'ja',targetLanguage:'fr'}).catch(e=>'err '+e) : null"))
    ctx.close()
