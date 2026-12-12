# Synchronisation Drive de bout en bout : deux « appareils » (deux profils Chrome) face à un faux serveur Drive (tools/fakedrive.js, port 8840)
import time, json, urllib.request, sys, shutil
from playwright.sync_api import sync_playwright
EXT='/home/claude/kotoba/ext'; SRV='http://127.0.0.1:8840'
ko=[0]; n=[0]
def check(c,label,extra=''):
    n[0]+=1
    if not c: ko[0]+=1
    print(('ok   ' if c else 'FAIL ')+label+(('  -> '+str(extra)) if (extra and not c) else ''))
def srv(path, method='GET'):
    return json.loads(urllib.request.urlopen(urllib.request.Request(SRV+path, method=method, data=b'' if method=='POST' else None), timeout=5).read() or b'{}')
INJ = """()=>{const c=KotobaDrive.cfg; c.apiBase='%(s)s/drive/v3'; c.uploadBase='%(s)s/upload/drive/v3'; c.userinfo='%(s)s/oauth2/v3/userinfo'; c.getToken=async()=>'tok'; return true}""" % {'s':SRV}
class Dev:
    def __init__(s,p,name):
        s.name=name
        shutil.rmtree('/tmp/kprof-sync-'+name, ignore_errors=True)  # profil neuf : Chrome met en cache les scripts importés du service worker
        s.ctx=p.chromium.launch_persistent_context('/tmp/kprof-sync-'+name, executable_path='/usr/bin/google-chrome', headless=False,
            args=['--headless=new',f'--disable-extensions-except={EXT}',f'--load-extension={EXT}','--no-proxy-server'])
        s.sw=s.ctx.service_workers[0] if s.ctx.service_workers else s.ctx.wait_for_event('serviceworker'); time.sleep(1.2)
        s.sw.evaluate("()=>chrome.storage.local.clear()")
    def ev(s,js,arg=None):
        s.sw.evaluate(INJ)
        return s.sw.evaluate(js,arg) if arg is not None else s.sw.evaluate(js)
    def msg(s,m): return s.ev("(m)=>handle(m)",m)
    def store(s): return s.ev("()=>chrome.storage.local.get(['cards','words','settings','stats','syncCfg','syncBase','syncUndo'])")
    def lemmas(s): return sorted(c['lemma'] for c in s.store().get('cards',[]))
    def put(s,d): s.ev("(d)=>chrome.storage.local.set(d)",d)
    def sync(s,force=False): return s.msg({'type':'syncNow','force':force})
    def close(s): s.ctx.close()
CID='test-123.apps.googleusercontent.com'
with sync_playwright() as p:
    srv('/__reset','POST')
    A=Dev(p,'A'); B=Dev(p,'B')
    for l in ['犬','猫','鳥']: A.msg({'type':'addCard','card':{'lemma':l,'reading':l,'meaning':'m '+l,'sentence':'s','url':'u'}})
    A.msg({'type':'setStatus','lemma':'犬','status':'known'})
    # 1) connexion de A : première synchro
    r=A.msg({'type':'syncConnect','clientId':CID}); st=srv('/__state')
    check(r.get('ok') and len(st['files'])==1, '1 A connecté, un fichier dans le cloud', r)
    d=st['files'][0]['doc'] if st['files'] else {}
    check(sorted(k for k,e in d.get('cards',{}).items() if 'v' in e)==sorted(['猫','犬','鳥']) and d['words']['犬']['v']=='known', '1 contenu du cloud (3 cartes, statut « connu »)')
    cfg=A.store()['syncCfg']; check(cfg['connected'] and cfg['email']=='moi@example.com' and not cfg['lastError'], '1 compte et état enregistrés', cfg)
    st=A.msg({'type':'syncStatus'}); check(st['connected'] and st['localCards']==3 and st['lastSync']>0, '1 syncStatus')
    # 2) B se connecte : récupère tout
    r=B.msg({'type':'syncConnect','clientId':CID})
    check(B.lemmas()==sorted(['猫','犬','鳥']) and B.store()['words'].get('犬')=='known', '2 B récupère les cartes et les statuts', B.lemmas())
    # 3) B modifie : ajoute 魚, supprime 猫, révise 犬
    B.msg({'type':'addCard','card':{'lemma':'魚','reading':'さかな','meaning':'poisson','sentence':'s','url':'u'}})
    s=B.store(); cards=[c for c in s['cards'] if c['lemma']!='猫']; 
    for c in cards:
        if c['lemma']=='犬': c['reps']=2; c['lastReview']=int(time.time()*1000)
    words=dict(s['words']); words.pop('猫',None); B.put({'cards':cards,'words':words})
    r=B.sync(); d=srv('/__state')['files'][0]['doc']
    check(d['cards']['猫'].get('d')==1 and 'v' in d['cards']['魚'] and d['cards']['犬']['v']['reps']==2, '3 B envoie ajout, suppression (pierre tombale) et révision', r)
    # 4) A synchronise : reçoit tout
    A.sync(); check(A.lemmas()==sorted(['犬','魚','鳥']) and [c for c in A.store()['cards'] if c['lemma']=='犬'][0]['reps']==2, '4 A reçoit les changements de B', A.lemmas())
    # 5) déclenchement automatique : A ajoute une carte, sans synchro manuelle
    A.msg({'type':'addCard','card':{'lemma':'馬','reading':'うま','meaning':'cheval','sentence':'s','url':'u'}})
    t0=time.time(); got=False
    while time.time()-t0<40:
        d=srv('/__state')['files'][0]['doc']
        if '馬' in d['cards'] and 'v' in d['cards']['馬']: got=True; break
        time.sleep(2)
    check(got, '5 envoi automatique après modification (%.0f s)'%(time.time()-t0))
    # 6) erreurs réseau : 3 échecs 500 puis succès (reprises internes), puis échec durable puis reprise
    srv('/__fail?n=3&status=500','POST'); r=A.sync(); check(r.get('ok'), '6 reprises automatiques après 3 erreurs 500', r)
    srv('/__fail?n=9&status=500','POST'); r=A.sync(); check('error' in r and A.store()['syncCfg']['lastError'], '6 échec durable : erreur enregistrée', r)
    srv('/__reset_fail','POST') if False else None
    srv('/__fail?n=0&status=500','POST'); r=A.sync(); check(r.get('ok') and not A.store()['syncCfg']['lastError'], '6 reprise : erreur effacée', r)
    srv('/__fail?n=1&status=403&reason=storageQuotaExceeded','POST'); r=A.sync(); check('plein' in (r.get('error') or ''), '6 Drive plein : message clair', r)
    srv('/__fail?n=0&status=500','POST')
    srv('/__fail?n=1&status=403&reason=insufficientPermissions&message=Request%20had%20insufficient%20authentication%20scopes.','POST'); r=A.sync()
    check('coche la case' in (r.get('error') or '') and A.store()['syncCfg']['needsAuth'], '6 autorisation Drive décochée : message clair', r)
    srv('/__fail?n=0&status=500','POST'); r=A.sync(); check(r.get('ok'), '6 reprise après autorisation')
    # 7) garde-fou : suppression massive
    big=[{'id':'x%d'%i,'lemma':'w%d'%i,'reading':'w','meaning':'m','created':i+1,'due':1,'interval':0,'ease':2.5,'reps':0,'lapses':0} for i in range(20)]
    s=A.store(); A.put({'cards':s['cards']+big}); A.sync(); B.sync()
    check(len(B.lemmas())==len(A.lemmas())==24, '7 20 cartes ajoutées arrivent sur B', (len(A.lemmas()),len(B.lemmas())))
    before=srv('/__state')['files'][0]['doc']
    s=A.store(); A.put({'cards':[c for c in s['cards'] if not c['lemma'].startswith('w') or int(c['lemma'][1:])>=17 and False or int(c['lemma'][1:])>=3]})  # supprime w0..w2 -> petit
    A.put({'cards':[c for c in A.store()['cards'] if not (c['lemma'].startswith('w') and int(c['lemma'][1:])<17)]})  # au total 17 suppressions
    r=A.sync(); after=srv('/__state')['files'][0]['doc']
    check(r.get('blocked') and r['blocked']['remote']==17, '7 suppression massive bloquée', r)
    check(json.dumps(before['cards'],sort_keys=True)==json.dumps(after['cards'],sort_keys=True), '7 le cloud n\'a pas été modifié')
    check(A.store()['syncCfg'].get('blocked') and A.msg({'type':'syncStatus'})['blocked']['remote']==17, '7 l\'état « en attente » est visible')
    r=A.sync(True); check(r.get('ok') and not A.store()['syncCfg'].get('blocked'), '7 confirmée : appliquée', r)
    # 8) B reçoit les suppressions (sans confirmation) et peut annuler
    r=B.sync(); check(len(B.lemmas())==7 and B.msg({'type':'syncStatus'})['undoAt']>0, '8 B reçoit les suppressions, annulation disponible', (len(B.lemmas()),))
    r=B.msg({'type':'syncUndo'}); check(len(B.lemmas())==24, '8 annulation : 24 cartes rétablies', len(B.lemmas()))
    B.sync(); A.sync(); check(len(A.lemmas())==24 and len(B.lemmas())==24, '8 l\'annulation se propage sur A', len(A.lemmas()))
    # 9) remplacer : cloud -> appareil, appareil -> cloud
    A.put({'cards':[c for c in A.store()['cards'] if c['lemma'] in ('犬','魚')]})
    r=A.msg({'type':'syncPull'}); check(len(A.lemmas())==24 and r.get('ok'), '9 « récupérer le cloud » restaure l\'appareil', (r,len(A.lemmas())))
    A.put({'cards':[c for c in A.store()['cards'] if c['lemma'] in ('犬','魚','鳥')]})
    r=A.msg({'type':'syncPush'}); d=srv('/__state')['files'][0]['doc']; live=sorted(k for k,e in d['cards'].items() if 'v' in e)
    check(r.get('ok') and live==sorted(['犬','魚','鳥']), '9 « envoyer cet appareil » remplace le cloud', live)
    B.sync(); check(B.lemmas()==sorted(['犬','魚','鳥']), '9 B suit (les cartes absentes sont supprimées)', B.lemmas())
    # 10) deux fichiers en double dans le cloud : réunis en un seul
    doc2=json.loads(json.dumps(d)); doc2['cards']={'鹿':{'v':{'id':'z','lemma':'鹿','reading':'しか','meaning':'cerf','created':5,'due':1,'interval':0,'ease':2.5,'reps':0,'lapses':0},'t':int(time.time()*1000)}}
    urllib.request.urlopen(urllib.request.Request(SRV+'/__put', method='POST', data=json.dumps(doc2).encode()), timeout=5)
    check(len(srv('/__state')['files'])==2, '10 deux fichiers dans le cloud (préparation)')
    A.sync(); check(len(srv('/__state')['files'])==1 and '鹿' in A.lemmas() and '犬' in A.lemmas(), '10 doublons réunis', (len(srv('/__state')['files']),A.lemmas()))
    # 11) réglages d'affichage : seulement la liste blanche
    A.put({'settings':{'furigana':False,'romaji':True,'ankiDeck':'PrivA','transcribeEngine':'local'}}); A.sync(); B.put({'settings':{'ankiDeck':'PrivB'}}); B.sync()
    sb=B.store()['settings']; check(sb.get('furigana') is False and sb.get('romaji') is True and sb.get('ankiDeck')=='PrivB' and 'transcribeEngine' not in sb, '11 réglages d\'affichage reçus, réglages de la machine intacts', sb)
    dd=srv('/__state')['files'][0]['doc']; check('ankiDeck' not in dd['prefs'] and 'transcribeEngine' not in dd['prefs'], '11 réglages privés non envoyés')
    A.msg({'type':'syncPrefs','on':False}); A.put({'settings':{**A.store()['settings'],'furigana':True}}); A.sync()
    check(srv('/__state')['files'][0]['doc']['prefs'].get('furigana',{}).get('v') is False, '11 réglages désactivés : plus envoyés')
    # 11b) bibliothèque, découvertes YouTube et clé YouTube
    A.ev("()=>chrome.storage.local.set({ytCfg:{key:'AIzaSync'}, ytSeeds:[{key:'v:abc',type:'video',id:'abc',title:'味噌汁',added:1}], ytHide:{zz:1}, ytDisc:{videos:{v1:{id:'v1',title:'和食',from:[{seed:'v:abc'}]}},channels:{}}})")
    A.msg({'type':'libSave','entry':{'id':'file:ep1','title':'Ep 1','source':'import','url':'','lines':['犬'],'counts':{'犬':3},'ex':{'犬':0}}})
    A.sync(); B.sync()
    yb=B.ev("()=>chrome.storage.local.get(['ytCfg','ytSeeds','ytHide','ytDisc'])"); lb=B.ev("()=>kGetLibrary()")
    check(yb.get('ytCfg',{}).get('key')=='AIzaSync' and len(yb.get('ytSeeds',[]))==1 and yb['ytHide'].get('zz') and 'v1' in yb['ytDisc']['videos'], '11b découvertes YouTube et clé reçues sur B', yb)
    check(len(lb)==1 and lb[0]['title']=='Ep 1' and lb[0]['counts']['犬']==3, '11b bibliothèque reçue sur B', lb)
    B.msg({'type':'libDelete','keys':[lb[0]['key']]}); B.sync(); A.sync()
    check(len(A.ev("()=>kGetLibrary()"))==0, '11b épisode retiré sur B : retiré sur A')
    A.msg({'type':'syncYtKey','on':False}); A.ev("()=>chrome.storage.local.set({ytCfg:{key:'AIzaNew'}})"); A.sync(); B.sync()
    check(B.ev("()=>chrome.storage.local.get('ytCfg')")['ytCfg']['key']=='AIzaSync', '11b option décochée : nouvelle clé non envoyée')
    # 12) déconnexion avec suppression du cloud
    keep=A.lemmas(); r=A.msg({'type':'syncDisconnect','deleteCloud':True})
    check(r.get('ok') and r['deleted']==1 and len(srv('/__state')['files'])==0, '12 déconnexion : copie du cloud supprimée', r)
    check(A.lemmas()==keep and not A.store()['syncCfg']['connected'] and 'syncBase' not in A.store(), '12 données locales intactes, état de synchro effacé')
    # 13) identifiant fixe de l'extension
    check(A.sw.url.split('/')[2]=='jgilifjifjhannafgoplcdbjlpekccmn' and B.sw.url.split('/')[2]=='jgilifjifjhannafgoplcdbjlpekccmn', '13 même identifiant d\'extension sur les deux appareils', A.sw.url)
    A.close(); B.close()
print('\n%s (%d vérifications)'%('tout est bon' if not ko[0] else '%d échec(s)'%ko[0], n[0]))
sys.exit(1 if ko[0] else 0)
