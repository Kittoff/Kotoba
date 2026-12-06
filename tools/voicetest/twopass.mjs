globalThis.window = globalThis;
import fs from 'fs';
const { Rnnoise } = await import('./rnnoise.js');
await import('../../ext/voice.js');
const rn = await Rnnoise.load();
const scen = JSON.parse(fs.readFileSync('scen.json'));
function den(x, passes) {
  let cur = x;
  for (let p = 0; p < passes; p++) {
    const st = rn.createDenoiseState(), out = new Float32Array(cur.length), f = new Float32Array(480);
    for (let i = 0; i + 480 <= cur.length; i += 480) { for (let j = 0; j < 480; j++) f[j] = cur[i + j] * 32768; st.processFrame(f); for (let j = 0; j < 480; j++) out[i + j] = f[j] / 32768; }
    st.destroy(); cur = out;
  }
  return cur;
}
for (const k of scen) {
  const buf = new Float32Array(fs.readFileSync(`mix_${k}.f32`).buffer.slice(0));
  const n = buf.length / 2, L = buf.subarray(0, n), R = buf.subarray(n);
  const iso = new KotobaVoice.VoiceIsolator({ denoiser: null, center: true, gate: false, power: 0.5, floor: 0.15, smooth: 0.8 });
  const c = new Float32Array(n), B = 2048, tmp = new Float32Array(B);
  for (let i = 0; i + B <= n; i += B) { iso.process(L.subarray(i, i + B), R.subarray(i, i + B), tmp); c.set(tmp, i); }
  const m = new Float32Array(n); for (let i = 0; i < n; i++) m[i] = 0.5 * (L[i] + R[i]);
  fs.writeFileSync(`t_${k}_rn2.f32`, Buffer.from(den(m, 2).buffer));
  fs.writeFileSync(`t_${k}_c_rn2.f32`, Buffer.from(den(c, 2).buffer));
  fs.writeFileSync(`t_${k}_c_rn1.f32`, Buffer.from(den(c, 1).buffer));
}
console.log('ok');
