import os, numpy as np, json, sys, scipy.signal as ss, warnings
warnings.filterwarnings('ignore')
from pystoi import stoi
from pesq import pesq
SR=48000
s=np.load(os.environ.get('CLEAN','clean.npy')).astype(np.float64)
scen=json.load(open(os.environ.get('SCEN','scen2.json'))); variants=list(json.load(open(sys.argv[1] if len(sys.argv)>1 else 'variants.json')))
noisy=[k for k in scen if not ('propre' in k)]
def align(y,x):
    c=ss.correlate(y[:SR*6],x[:SR*6],mode='full',method='fft'); lag=max(0,np.argmax(c)-(SR*6-1))
    y=y[lag:]; m=min(len(y),len(x)); return y[:m],x[:m]
def sisnr(y,x):
    a=np.dot(y,x)/np.dot(x,x); e=y-a*x; return 10*np.log10(np.sum((a*x)**2)/np.sum(e**2))
FR=480
def frames(v): m=len(v)//FR; return v[:m*FR].reshape(m,FR)
def metrics(y,x):
    y,x=align(y.astype(np.float64),x)
    a=np.dot(y,x)/np.dot(x,x)
    ex=np.mean(frames(x)**2,1); ey=np.mean(frames(y)**2,1)
    act=ex>10**(-40/10)*ex.max()
    sil=ex<10**(-60/10)*ex.max()
    drop=np.mean(ey[act]<0.25*a*a*ex[act])*100
    ref=10*np.log10(np.mean(ey[act])+1e-20)
    noise=10*np.log10(np.mean(ey[sil])+1e-20)-ref if sil.any() else 0
    # normalise le niveau pour STOI / PESQ
    yn=y/np.sqrt(np.mean(y**2)+1e-20)*np.sqrt(np.mean(x**2))
    st=stoi(x,yn,SR,extended=False)
    x16=ss.resample_poly(x,1,3); y16=ss.resample_poly(yn,1,3)
    try: pq=pesq(16000,x16,y16,'wb')
    except Exception as e: pq=float('nan')
    return sisnr(y,x),st,pq,drop,noise
res={}
for k in scen:
    for v in variants:
        y=np.fromfile(f'o2_{k}_{v}.f32',np.float32)
        res[(k,v)]=metrics(y,s)
names=['SI-SNR dB (haut=mieux)','STOI (haut=mieux, intelligibilité)','PESQ (haut=mieux, qualité)','% trames de parole écrasées (bas=mieux)','bruit dans les silences dB (bas=mieux)']
for mi,nm in enumerate(names):
    print('\n'+nm); print(f"{'':16}"+''.join(f'{v:>9}' for v in variants))
    for k in scen: print(f'{k:16}'+''.join(f'{res[(k,v)][mi]:9.2f}' for v in variants))
    print(f"{'moy. bruités':16}"+''.join(f'{np.mean([res[(k,v)][mi] for k in noisy]):9.2f}' for v in variants))
