import numpy as np, scipy.io.wavfile as wf, scipy.signal as ss, json
SR=48000; rng=np.random.default_rng(1)
def load(p):
    sr,x=wf.read(p); x=x.astype(np.float32)/32768
    return ss.resample_poly(x,SR,sr).astype(np.float32)
s=load('speech1.wav'); s=np.concatenate([np.zeros(SR//2),s,np.zeros(SR//2)]).astype(np.float32)
s*=0.3/np.max(np.abs(s)); n=len(s); t=np.arange(n)/SR
def pink(n):
    w=rng.standard_normal(n); b,a=[0.049922035,-0.095993537,0.050612699,-0.004408786],[1,-2.494956002,2.017265875,-0.522189400]
    return ss.lfilter(b,a,w).astype(np.float32)
def norm(x,ref,snr): return x*np.sqrt(np.mean(ref**2)/np.mean(x**2)/10**(snr/10))
def music(side):
    notes=[220,277,330,440,554] if side==0 else [247,311,370,494,622]
    m=np.zeros(n,np.float32)
    for i,f in enumerate(notes):
        env=(np.sin(2*np.pi*(0.5+0.13*i)*t+i)>0).astype(np.float32)
        m+=np.sin(2*np.pi*f*t+side)*env*(0.6+0.4*np.sin(2*np.pi*3*t))
        m+=0.3*np.sin(2*np.pi*2*f*t)*env
    beats=(np.mod(t,0.5)<0.03).astype(np.float32)*rng.standard_normal(n).astype(np.float32)
    return m+3*beats
# réverbération stéréo décorrélée de la voix (salle)
def reverb(x,seed):
    r=np.random.default_rng(seed); ir=r.standard_normal(int(0.4*SR))*np.exp(-np.arange(int(0.4*SR))/(0.08*SR)); ir[0]=0
    return ss.fftconvolve(x,ir)[:n].astype(np.float32)
mL,mR=music(0),music(1); aL,aR=pink(n),pink(n); c=pink(n)
hum=(np.sin(2*np.pi*50*t)+0.5*np.sin(2*np.pi*150*t)).astype(np.float32)
scen={
 'musique_stereo': (norm(mL,s,-6), norm(mR,s,-6)),
 'ambiance_stereo': (norm(aL,s,0), norm(aR,s,0)),
 'bruit_centre': (norm(c,s,3), norm(c,s,3)),
}
rvL,rvR=reverb(s,5),reverb(s,6); rvL=norm(rvL,s,8); rvR=norm(rvR,s,8)
fc=norm(c,s,8)+norm(hum,s,12)
scen['film']=(norm(mL,s,-3)+norm(aL,s,3)+fc+rvL, norm(mR,s,-3)+norm(aR,s,3)+fc+rvR)
for k,(nl,nr) in scen.items():
    L=(s+nl).astype(np.float32); R=(s+nr).astype(np.float32)
    g=0.9/max(np.max(np.abs(L)),np.max(np.abs(R)),1)
    np.stack([L*g,R*g]).astype(np.float32).tofile(f'mix_{k}.f32')
    wf.write(f'mix_{k}.wav',SR,(np.stack([L,R],1)*g*32767).astype(np.int16))
np.save('clean.npy',s); json.dump(list(scen),open('scen.json','w'))
print('ok', n/SR, 's')
