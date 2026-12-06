globalThis.window = globalThis;
import fs from 'fs';
const NEW = await import('../../ext/voice.js');   // définit globalThis.KotobaVoice
const NewV = globalThis.KotobaVoice;
delete globalThis.KotobaVoice;
await import('./voice_old.js');
const OldV = globalThis.KotobaVoice;
const { Rnnoise } = await import('../../ext/lib/rnnoise.js');
const rn = await Rnnoise.load();
const scen = JSON.parse(fs.readFileSync(process.env.SCEN || 'scen2.json'));
const variants = JSON.parse(fs.readFileSync(process.argv[2] || 'variants.json'));
const only = process.argv[3];
for (const k of scen) {
  if (only && !k.startsWith(only)) continue;
  const buf = new Float32Array(fs.readFileSync(`mix_${k}.f32`).buffer.slice(0));
  const n = buf.length / 2, L = buf.subarray(0, n), R = buf.subarray(n);
  for (const [name, v] of Object.entries(variants)) {
    const st = v.rn === false ? null : rn.createDenoiseState();
    let iso;
    if (v.old) iso = new OldV.VoiceIsolator({ denoiser: st, center: true, gate: !!st, power: 0.5, floor: 0.15, smooth: 0.8 });
    else iso = new NewV.VoiceIsolator(Object.assign({ denoiser: st }, v.preset ? NewV.PRESETS[v.preset] : {}, v.opts || {}));
    const out = new Float32Array(n);
    const B = 2048, tmp = new Float32Array(B);
    for (let i = 0; i + B <= n; i += B) { iso.process(L.subarray(i, i + B), R.subarray(i, i + B), tmp); out.set(tmp, i); }
    if (iso.underruns) console.log('underruns', k, name, iso.underruns);
    fs.writeFileSync(`o2_${k}_${name}.f32`, Buffer.from(out.buffer));
    st && st.destroy();
  }
}
console.log('ok');
