import numpy as np, json, glob, scipy.signal as ss, collections
s=np.load('clean.npy'); scen=json.load(open('scen.json')); SR=48000
def sisnr_al(y,x):
    c=ss.correlate(y[:SR*6],x[:SR*6],mode='full',method='fft'); lag=max(0,np.argmax(c)-(SR*6-1)); y=y[lag:]; m=min(len(y),len(x)); y,x=y[:m],x[:m]
    a=np.dot(y,x)/np.dot(x,x); e=y-a*x; return 10*np.log10(np.sum((a*x)**2)/np.sum(e**2))
ref={k:sisnr_al(np.fromfile(f'out_{k}_rnnoise.f32',np.float32),s) for k in scen}
res=collections.defaultdict(dict)
for f in glob.glob('g_*.f32'):
    _,k1,*rest=f[:-4].split('_')
    # nom de situation avec « _ »
    for k in scen:
        if f.startswith(f'g_{k}_'): key=f[len(f'g_{k}_'):-4]; res[key][k]=sisnr_al(np.fromfile(f,np.float32),s)
print('référence RNNoise seul :', {k:round(v,1) for k,v in ref.items()})
rows=sorted(res.items(), key=lambda kv:-np.mean([kv[1][k]-ref[k] for k in scen]))
for key,v in rows[:8]:
    print(f'{key:18}', ' '.join(f'{k[:10]}={v[k]:5.1f}' for k in scen), f'| gain moyen vs RNNoise {np.mean([v[k]-ref[k] for k in scen]):+.1f} dB')
