globalThis.window = globalThis;
import fs from 'fs';
await import('../../ext/voice.js');
const { Rnnoise } = await import('./rnnoise.js');
const rn = await Rnnoise.load();
const scen = JSON.parse(fs.readFileSync('scen.json'));
const grid = [];
for (const power of [0.5, 1, 2]) for (const floor of [0.05, 0.15, 0.3]) for (const smooth of [0.5, 0.8]) grid.push({ power, floor, smooth });
// pré-débruitage : RNNoise sur chaque canal avant le centre
function preDenoise(x) {
  const st = rn.createDenoiseState(), out = new Float32Array(x.length), f = new Float32Array(480);
  for (let i = 0; i + 480 <= x.length; i += 480) { for (let j = 0; j < 480; j++) f[j] = x[i + j] * 32768; st.processFrame(f); for (let j = 0; j < 480; j++) out[i + j] = f[j] / 32768; }
  st.destroy(); return out;
}
function run(L, R, opts) {
  const st = opts.rn ? rn.createDenoiseState() : null;
  const iso = new KotobaVoice.VoiceIsolator({ denoiser: st, center: opts.center, gate: false, power: opts.power, floor: opts.floor, smooth: opts.smooth });
  const n = L.length, out = new Float32Array(n), B = 2048, tmp = new Float32Array(B);
  for (let i = 0; i + B <= n; i += B) { iso.process(L.subarray(i, i + B), R.subarray(i, i + B), tmp); out.set(tmp, i); }
  st && st.destroy(); return out;
}
for (const k of scen) {
  const buf = new Float32Array(fs.readFileSync(`mix_${k}.f32`).buffer.slice(0));
  const n = buf.length / 2, L = buf.subarray(0, n), R = buf.subarray(n);
  for (const g of grid) {
    fs.writeFileSync(`g_${k}_after_${g.power}_${g.floor}_${g.smooth}.f32`, Buffer.from(run(L, R, { center: true, rn: true, ...g }).buffer));
  }
  for (const g of grid) fs.writeFileSync(`g_${k}_centreonly_${g.power}_${g.floor}_${g.smooth}.f32`, Buffer.from(run(L, R, { center: true, rn: false, ...g }).buffer));
  const dL = preDenoise(L), dR = preDenoise(R);
  for (const g of grid) fs.writeFileSync(`g_${k}_before_${g.power}_${g.floor}_${g.smooth}.f32`, Buffer.from(run(dL, dR, { center: true, rn: false, ...g }).buffer));
}
console.log('ok');
