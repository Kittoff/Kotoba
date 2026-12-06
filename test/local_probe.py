# Charge le vrai Transformers.js + ONNX Runtime (WebAssembly) dans un worker d'extension Chrome,
# sous la CSP de Manifest V3, et exécute une petite opération pour vérifier que tout démarre.
import time, json, sys
from playwright.sync_api import sync_playwright
EXT='/home/claude/kotoba/ext'
with sync_playwright() as p:
    ctx=p.chromium.launch_persistent_context('/tmp/kprof-probe', executable_path='/usr/bin/google-chrome', headless=False,
        args=['--headless=new',f'--disable-extensions-except={EXT}',f'--load-extension={EXT}','--no-proxy-server','--enable-unsafe-webgpu','--enable-features=Vulkan','--use-angle=swiftshader','--use-webgpu-adapter=swiftshader'], viewport={'width':1000,'height':600})
    sw=ctx.service_workers[0] if ctx.service_workers else ctx.wait_for_event('serviceworker'); time.sleep(1.2)
    eid=sw.url.split('/')[2]
    pg=ctx.new_page(); errs=[]; logs=[]
    pg.on('pageerror', lambda e: errs.append(str(e))); pg.on('console', lambda m: logs.append(m.text[:200]))
    pg.goto(f'chrome-extension://{eid}/review.html'); time.sleep(0.8)
    t0=time.time()
    res=pg.evaluate("""async () => {
      const h = new KotobaWhisper.LocalHost();
      h._spawn();
      try { return { ok: true, r: await h._call({ type: 'probe' }) }; }
      catch (e) { return { ok: false, err: String(e.message || e) }; }
      finally { h.terminate(); }
    }""")
    print('probe :', json.dumps(res, ensure_ascii=False), f'({time.time()-t0:.1f}s)')
    print('webgpu dans la page :', pg.evaluate("!!navigator.gpu"))
    print('erreurs page :', errs[:5]); print('console :', logs[:8])
    ctx.close()
