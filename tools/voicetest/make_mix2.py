# Mélanges de test avec de la VRAIE parole (CMU Arctic) et de vrais bruits (vaisselle, chant)
import numpy as np, scipy.io.wavfile as wf, scipy.signal as ss, json, warnings
warnings.filterwarnings('ignore')
SR=48000; rng=np.random.default_rng(3)
D='/tmp/realspeech/pra/examples/input_samples/'
def load(f,gain=1.0):
    sr,x=wf.read(D+f); x=x.astype(np.float32)/32768
    return ss.resample_poly(x,SR,sr).astype(np.float32)
gap=np.zeros(int(0.35*SR),np.float32)
s=np.concatenate([gap]+sum([[load(f'cmu_arctic_us_aew_a000{i}.wav'),gap] for i in (1,2,3)],[]))
s*=0.3/np.max(np.abs(s)); n=len(s)
def norm(x,ref,snr): return (x*np.sqrt(np.mean(ref**2)/np.mean(x**2)/10**(snr/10))).astype(np.float32)
dish=load('doing_the_dishes.wav')
dL=dish[SR*5:SR*5+n]; dR=dish[SR*40:SR*40+n]          # deux tranches différentes = ambiance stéréo décorrélée
sing=load('singing_8000.wav'); sing=np.tile(sing,int(np.ceil(n/len(sing))))[:n]
other=np.concatenate([gap]+sum([[load(f'cmu_arctic_us_axb_a000{i}.wav'),gap] for i in (4,5,6)],[]))
other=np.tile(other,int(np.ceil(n/len(other))))[:n]
t=np.arange(n)/SR
def reverb(x,seed):
    r=np.random.default_rng(seed); m=int(0.4*SR); ir=r.standard_normal(m)*np.exp(-np.arange(m)/(0.08*SR)); ir[0]=0
    return ss.fftconvolve(x,ir)[:n].astype(np.float32)
old=lambda k: np.fromfile(f'mix_{k}.f32',np.float32).reshape(2,-1)
mus=old('musique_stereo'); mus=(mus-0)  # musique synthétique déjà mélangée avec l'ancienne voix: on refait à part
def music(side):
    notes=[220,277,330,440,554] if side==0 else [247,311,370,494,622]
    m=np.zeros(n,np.float32)
    for i,f in enumerate(notes):
        env=(np.sin(2*np.pi*(0.5+0.13*i)*t+i)>0).astype(np.float32)
        m+=np.sin(2*np.pi*f*t+side)*env*(0.6+0.4*np.sin(2*np.pi*3*t)); m+=0.3*np.sin(2*np.pi*2*f*t)*env
    return m+3*((np.mod(t,0.5)<0.03)*rng.standard_normal(n)).astype(np.float32)
mL,mR=music(0),music(1)
sc={
 'vaisselle':  (norm(dL,s,0), norm(dR,s,0)),
 'chant':      (norm(sing,s,-3), norm(np.roll(sing,2400),s,-3)),
 'voix_fond':  (norm(other,s,-4), norm(np.roll(other,300),s,-4)),
 'musique':    (norm(mL,s,-6), norm(mR,s,-6)),
}
rv=reverb(s,7); rw=reverb(s,8)
sc['film']=(norm(mL,s,-3)+norm(dL,s,3)+norm(rv,s,8), norm(mR,s,-3)+norm(dR,s,3)+norm(rw,s,8))
names=['propre']
out={}
out['propre']=(s,s)
for k,(a,b) in sc.items(): out[k]=(s+a,s+b); names.append(k)
for k,(L,R) in out.items():
    g=0.9/max(np.max(np.abs(L)),np.max(np.abs(R)),1)
    np.stack([L*g,R*g]).astype(np.float32).tofile(f'mix_r_{k}.f32')
    wf.write(f'mix_r_{k}.wav',SR,(np.stack([L,R],1)*g*32767).astype(np.int16))
# propre à bas volume + film à bas volume
for nm,src in (('propre_bas','propre'),('film_bas','film')):
    np.fromfile(f'mix_r_{src}.f32',np.float32).__mul__(0.1).astype(np.float32).tofile(f'mix_r_{nm}.f32'); names.append(nm)
np.save('clean_r.npy',s); json.dump(['r_'+k for k in names],open('scen_r.json','w'))
print(names, round(n/SR,1),'s')
