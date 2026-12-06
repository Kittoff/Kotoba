globalThis.window = globalThis;
import fs from 'fs';
const { Rnnoise } = await import('../../ext/lib/rnnoise.js');
const rn = await Rnnoise.load();
const st = rn.createDenoiseState();
const buf = new Float32Array(fs.readFileSync('mix_propre.f32').buffer.slice(0));
const n = buf.length / 2;
const x = buf.subarray(0, n);
const out = new Float32Array(n), fr = new Float32Array(480);
const vads=[];
for (let i = 0; i + 480 <= n; i += 480) {
  for (let j = 0; j < 480; j++) fr[j] = x[i + j] * 32768;
  const p = st.processFrame(fr);
  vads.push(p);
  for (let j = 0; j < 480; j++) out[i + j] = fr[j] / 32768;
}
fs.writeFileSync('rn_in.f32', Buffer.from(x.buffer.slice(x.byteOffset, x.byteOffset + n*4)));
fs.writeFileSync('rn_out.f32', Buffer.from(out.buffer));
fs.writeFileSync('rn_vad.json', JSON.stringify(vads));
console.log('frames', vads.length, 'mean vad', vads.reduce((a,b)=>a+b,0)/vads.length);
