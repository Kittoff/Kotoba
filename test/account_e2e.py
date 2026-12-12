# Comptes Kotoba de bout en bout : deux ordinateurs (profils Chrome) face à un faux Supabase (tools/fakesupabase.js, port 8860)
import time, json, sys, shutil, urllib.request
from playwright.sync_api import sync_playwright
EXT='/home/claude/kotoba/ext'; SRV='http://127.0.0.1:8860'
ko=[0]; n=[0]
def check(c,label,extra=''):
    n[0]+=1; ko[0]+=0 if c else 1
    print(('ok   ' if c else 'FAIL ')+label+(('  -> '+str(extra)) if (extra!='' and not c) else ''))
def srv(path, post=True): return json.loads(urllib.request.urlopen(urllib.request.Request(SRV+path, method='POST' if post else 'GET', data=b'' if post else None), timeout=5).read() or b'{}')
INJ = "()=>{KotobaAccount.cfg.url='%s'; KotobaAccount.cfg.key='sb_publishable_test'; return true}" % SRV
class Dev:
    def __init__(s,p,name):
        shutil.rmtree('/tmp/kprof-acc-'+name, ignore_errors=True)
        s.ctx=p.chromium.launch_persistent_context('/tmp/kprof-acc-'+name, executable_path='/usr/bin/google-chrome', headless=False,
            args=['--headless=new',f'--disable-extensions-except={EXT}',f'--load-extension={EXT}','--no-proxy-server'], viewport={'width':1100,'height':1000})
        s.sw=s.ctx.service_workers[0] if s.ctx.service_workers else s.ctx.wait_for_event('serviceworker'); time.sleep(1.2)
        s.eid=s.sw.url.split('/')[2]
        s.errs=[]
    def ev(s,js,arg=None):
        s.sw.evaluate(INJ)
        return s.sw.evaluate(js,arg) if arg is not None else s.sw.evaluate(js)
    def msg(s,m): return s.ev("(m)=>handle(m)",m)
    def cards(s): return sorted(c['lemma'] for c in s.ev("()=>chrome.storage.local.get('cards').then(d=>d.cards||[])"))
    def cfg(s): return s.ev("()=>chrome.storage.local.get('syncCfg').then(d=>d.syncCfg||{})")
    def page(s, hash='#reglages'):
        pg=s.ctx.new_page(); pg.on('pageerror', lambda e: s.errs.append(str(e))); pg.on('dialog', lambda d: d.accept('SUPPRIMER') if d.type=='prompt' else d.accept())
        s.ev("()=>true"); pg.goto(f'chrome-extension://{s.eid}/review.html{hash}'); time.sleep(1); return pg
def wait(fn, sec=15):
    t=time.time()
    while time.time()-t<sec:
        v=fn()
        if v: return v
        time.sleep(0.4)
    return fn()
srv('/__reset')
with sync_playwright() as p:
    A=Dev(p,'A'); B=Dev(p,'B')
    for l in ['犬','猫']: A.msg({'type':'addCard','card':{'lemma':l,'reading':l,'meaning':'m','sentence':'s','url':'u'}})
    pa=A.page()
    check(pa.is_visible('#accBox') and pa.is_visible('#accSignup') and not pa.is_visible('#syncOn'), '1 formulaire de compte affiché (Drive replié)')
    check(not pa.locator('#driveAlt').get_attribute('open'), '1 Google Drive proposé en option repliée')
    # création du compte
    A.ev("()=>true"); pa.fill('#accEmail','moi@exemple.fr'); pa.fill('#accPass','court'); pa.click('#accSignup'); time.sleep(1)
    check('8 caractères' in pa.inner_text('#accMsg'), '2 mot de passe trop court refusé', pa.inner_text('#accMsg'))
    A.ev("()=>true"); pa.fill('#accPass','motdepasse1'); pa.click('#accSignup')
    wait(lambda: pa.is_visible('#syncOn'))
    check(pa.is_visible('#syncOn') and 'compte Kotoba' in pa.inner_text('#syncEmail'), '3 compte créé et connecté', pa.inner_text('#syncEmail') if pa.is_visible('#syncOn') else pa.inner_text('#accMsg'))
    st=srv('/__state', post=False); check(st['rows'] and st['rows'][0]['cards']==2, '3 cartes envoyées dans le compte', st['rows'])
    check(pa.get_attribute('#accAdv','hidden') is None, '3 options du compte (mot de passe, suppression) visibles')
    # B : même adresse, mauvais mot de passe, puis bon
    pb=B.page()
    B.ev("()=>true"); pb.fill('#accEmail','moi@exemple.fr'); pb.fill('#accPass','mauvais123'); pb.click('#accLogin'); time.sleep(1.2)
    check('incorrect' in pb.inner_text('#accMsg'), '4 mauvais mot de passe : message clair', pb.inner_text('#accMsg'))
    B.ev("()=>true"); pb.fill('#accPass','motdepasse1'); pb.click('#accSignup'); time.sleep(1.2)
    check('existe déjà' in pb.inner_text('#accMsg'), '4 compte déjà existant : message clair', pb.inner_text('#accMsg'))
    B.ev("()=>true"); pb.fill('#accPass','motdepasse1'); pb.click('#accLogin')
    check(wait(lambda: B.cards()==sorted(['犬','猫'])), '5 B se connecte et reçoit les cartes', B.cards())
    # va-et-vient
    B.msg({'type':'addCard','card':{'lemma':'鳥','reading':'とり','meaning':'oiseau','sentence':'s','url':'u'}})
    r=B.msg({'type':'syncNow'}); A.msg({'type':'syncNow'})
    check('鳥' in A.cards(), '6 ajout sur B reçu sur A', A.cards())
    # écriture concurrente : un autre appareil écrit entre la lecture et l'écriture -> la synchro recommence
    A.msg({'type':'addCard','card':{'lemma':'魚','reading':'さかな','meaning':'poisson','sentence':'s','url':'u'}})
    srv('/__bump?email=moi@exemple.fr'); r=A.msg({'type':'syncNow'})
    check(r.get('ok'), '7 écriture concurrente : reprise automatique', r)
    B.msg({'type':'syncNow'}); check('魚' in B.cards(), '7 rien de perdu', B.cards())
    # jeton expiré -> renouvellement transparent
    srv('/__expire'); r=A.msg({'type':'syncNow'})
    check(r.get('ok'), '8 jeton expiré : renouvelé sans rien demander', r)
    # session révoquée -> reconnexion demandée, puis reprise
    srv('/__revoke'); r=A.msg({'type':'syncNow'})
    check(r.get('code')=='auth' and A.cfg().get('needsAuth'), '9 session révoquée : reconnexion demandée', r)
    pa.reload(); time.sleep(1.2)
    check(pa.is_visible('#syncOff') and 'expiré' in pa.inner_text('#accIntro') and pa.input_value('#accEmail')=='moi@exemple.fr' and not pa.is_visible('#accSignup'), '9 formulaire de reconnexion (adresse préremplie)')
    A.ev("()=>true"); pa.fill('#accPass','motdepasse1'); pa.click('#accLogin'); time.sleep(2)
    check(not A.cfg().get('needsAuth') and A.cfg().get('connected') and A.msg({'type':'syncNow'}).get('ok'), '9 reconnecté, la synchro reprend')
    # changer de mot de passe (dans « Réglages avancés »)
    pa.evaluate("document.querySelector('#syncOn details').open=true")
    A.ev("()=>true"); pa.fill('#accNewPass','nouveau-mdp-2'); pa.click('#accChangePass'); time.sleep(1)
    check('changé' in pa.inner_text('#accMsg2'), '10 mot de passe changé', pa.inner_text('#accMsg2'))
    # mot de passe oublié : lien de l'e-mail -> page du compte -> nouveau mot de passe
    pb.goto(f'chrome-extension://{B.eid}/review.html#reglages'); time.sleep(0.5)
    B.msg({'type':'syncDisconnect'}); pb.reload(); time.sleep(1)
    B.ev("()=>true"); pb.fill('#accEmail','moi@exemple.fr'); pb.click('#accForgot'); time.sleep(1)
    st=srv('/__state', post=False); mail=[m for m in st['mails'] if m['type']=='recovery']
    check(mail and mail[-1]['redirect']==f'chrome-extension://{B.eid}/account.html', '11 e-mail de récupération avec retour vers Kotoba', mail)
    link=srv('/__link?email=moi@exemple.fr&type=recovery')['hash']
    ap=B.ctx.new_page(); ap.on('pageerror', lambda e: B.errs.append(str(e))); B.ev("()=>true"); ap.goto(f'chrome-extension://{B.eid}/account.html#'+link); time.sleep(1)
    check(ap.is_visible('#p1') and '#' not in ap.url, '11 page « nouveau mot de passe » (jetons retirés de l\'adresse)', ap.url)
    B.ev("()=>true"); ap.fill('#p1','encore-un-mdp3'); ap.fill('#p2','encore-un-mdp3'); ap.click('#go'); time.sleep(2.5)
    check('Mot de passe changé' in ap.inner_text('#box') and B.cfg().get('connected'), '11 mot de passe changé et B reconnecté', ap.inner_text('#box'))
    r=A.msg({'type':'accountAuth','mode':'login','email':'moi@exemple.fr','password':'encore-un-mdp3'})
    check(r.get('ok'), '11 le nouveau mot de passe fonctionne', r)
    # supprimer le compte
    keep=A.cards(); pa.reload(); time.sleep(1); pa.evaluate("document.querySelector('#syncOn details').open=true"); pa.click('#accDelete'); time.sleep(2)
    st=srv('/__state', post=False)
    check(not st['users'] and not st['rows'], '12 compte et données en ligne supprimés', st)
    check(A.cards()==keep and not A.cfg().get('connected') and pa.is_visible('#syncOff'), '12 cartes conservées sur l\'ordinateur, déconnecté')
    check(not A.errs and not B.errs, '13 aucune erreur de page', A.errs+B.errs)
    A.ctx.close(); B.ctx.close()
    # confirmation par e-mail activée
    srv('/__reset?confirm=1'); C=Dev(p,'C'); pc=C.page()
    C.ev("()=>true"); pc.fill('#accEmail','nouveau@exemple.fr'); pc.fill('#accPass','motdepasse9'); pc.click('#accSignup'); time.sleep(1.2)
    check('lien reçu par e-mail' in pc.inner_text('#accMsg'), '14 inscription avec confirmation : message', pc.inner_text('#accMsg'))
    C.ev("()=>true"); pc.click('#accLogin'); time.sleep(1.2)
    check('pas encore confirmée' in pc.inner_text('#accMsg'), '14 connexion avant confirmation : message clair', pc.inner_text('#accMsg'))
    link=srv('/__link?email=nouveau@exemple.fr&type=signup')['hash']
    ap=C.ctx.new_page(); C.ev("()=>true"); ap.goto(f'chrome-extension://{C.eid}/account.html#'+link); time.sleep(2)
    check('Adresse confirmée' in ap.inner_text('#box') and C.cfg().get('connected'), '14 lien de confirmation : connecté directement', ap.inner_text('#box'))
    ap=C.ctx.new_page(); ap.goto(f'chrome-extension://{C.eid}/account.html#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired'); time.sleep(0.8)
    check('expiré' in ap.inner_text('#box'), '14 lien expiré : message clair')
    C.ctx.close()
print('\n%s (%d vérifications)'%('tout est bon' if not ko[0] else '%d échec(s)'%ko[0], n[0])); sys.exit(1 if ko[0] else 0)
