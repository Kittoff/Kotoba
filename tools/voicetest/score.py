import numpy as np, json, scipy.signal as ss
s=np.load('clean.npy'); scen=json.load(open('scen.json')); SR=48000
def align(y,x):
    c=ss.correlate(y[:SR*6],x[:SR*6],mode='full',method='fft'); lag=np.argmax(c)-(SR*6-1)
    lag=max(0,lag); y=y[lag:]; m=min(len(y),len(x)); return y[:m],x[:m],lag
def sisnr(y,x):
    a=np.dot(y,x)/np.dot(x,x); e=y-a*x; return 10*np.log10(np.sum((a*x)**2)/np.sum(e**2))
names=['milieu','centre','rnnoise','centre_rnnoise','complet']
print(f"{'situation':16}"+''.join(f'{n:>16}' for n in names))
for k in scen:
    row=[]
    for nm in names:
        y=np.fromfile(f'out_{k}_{nm}.f32',np.float32); y,x,lag=align(y,s)
        # bruit résiduel dans les silences (hors parole)
        sil=np.abs(ss.lfilter(np.ones(2400)/2400,1,np.abs(x)))<1e-3
        noise=10*np.log10(np.mean(y[sil]**2)+1e-12) if sil.any() else 0
        row.append(f'{sisnr(y,x):6.1f} dB {noise:5.0f}')
    print(f'{k:16}'+''.join(f'{r:>16}' for r in row))
print("(1er nombre : rapport voix/bruit, plus haut = mieux ; 2e : niveau dans les silences en dB, plus bas = mieux)")
