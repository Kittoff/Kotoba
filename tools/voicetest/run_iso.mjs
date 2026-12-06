globalThis.window = globalThis;
import fs from 'fs';
await import('../../ext/voice.js');
const { Rnnoise } = await import('./rnnoise.js');
const rn = await Rnnoise.load();
const scen = JSON.parse(fs.readFileSync('scen.json'));
const variants = {
  milieu: { center: false, rn: false, gate: false },
  centre: { center: true, rn: false, gate: false },
  rnnoise: { center: false, rn: true, gate: false },
  centre_rnnoise: { center: true, rn: true, gate: false },
  complet: { center: true, rn: true, gate: true },
};
for (const k of scen) {
  const buf = new Float32Array(fs.readFileSync(`mix_${k}.f32`).buffer.slice(0));
  const n = buf.length / 2, L = buf.subarray(0, n), R = buf.subarray(n);
  for (const [name, v] of Object.entries(variants)) {
    const st = v.rn ? rn.createDenoiseState() : null;
    const iso = new KotobaVoice.VoiceIsolator({ denoiser: st, center: v.center, gate: v.gate });
    const out = new Float32Array(n);
    const B = 2048, tmp = new Float32Array(B);
    for (let i = 0; i + B <= n; i += B) { iso.process(L.subarray(i, i + B), R.subarray(i, i + B), tmp); out.set(tmp, i); }
    fs.writeFileSync(`out_${k}_${name}.f32`, Buffer.from(out.buffer));
    st && st.destroy();
  }
}
console.log('ok');
