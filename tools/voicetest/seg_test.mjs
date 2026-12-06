globalThis.window = globalThis;
import fs from 'fs';
await import('../../ext/voice.js'); await import('../../ext/whisper.js');
const { Rnnoise } = await import('../../ext/lib/rnnoise.js');
const rn = await Rnnoise.load();
const { VoiceIsolator, PRESETS } = globalThis.KotobaVoice, { Segmenter, downsample48to16, encodeWav } = globalThis.KotobaWhisper;
for (const [k, lvl] of [['r_propre','off'],['r_film','off'],['r_film','doux'],['r_vaisselle','off'],['r_musique','off'],['r_voix_fond','off'],['film','off']]) {
  const buf = new Float32Array(fs.readFileSync(`mix_${k}.f32`).buffer.slice(0));
  const n = buf.length / 2, L = buf.subarray(0, n), R = buf.subarray(n);
  const segs = [];
  const seg = new Segmenter((s) => segs.push(s));
  const st = rn.createDenoiseState();
  const iso = new VoiceIsolator(Object.assign({ denoiser: st }, PRESETS[lvl]));
  iso.onFrame = (f, p) => seg.frame(f, p);
  const out = new Float32Array(2048);
  for (let i = 0; i + 2048 <= n; i += 2048) iso.process(L.subarray(i, i + 2048), R.subarray(i, i + 2048), out);
  seg.flush();
  const t0 = seg.t0;
  console.log(k, lvl, 'durée', (n/48000).toFixed(1)+'s', '→', segs.length, 'segment(s):', segs.map(s => `${((s.startWall - t0)/1000).toFixed(1)}s+${s.dur.toFixed(1)}s (vad ${s.meanVad.toFixed(2)})`).join(' | '), '| total envoyé', segs.reduce((a,s)=>a+s.dur,0).toFixed(1)+'s');
  if (k==='r_propre' && lvl==='off') { const w = encodeWav(downsample48to16(segs[0].pcm)); fs.writeFileSync('seg0.wav', Buffer.from(await w.arrayBuffer())); }
  st.destroy();
}
