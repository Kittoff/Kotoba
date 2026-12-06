globalThis.window = globalThis;
import fs from 'fs';
await import('../../ext/voice.js');
const { Rnnoise } = await import('../../ext/lib/rnnoise.js');
const rn = await Rnnoise.load();
const buf = new Float32Array(fs.readFileSync('mix_film.f32').buffer.slice(0));
const n = buf.length / 2, L = buf.subarray(0, n), R = buf.subarray(n);
const st = rn.createDenoiseState();
const iso = new KotobaVoice.VoiceIsolator({ denoiser: st, center: true, gate: true, power: 0.5, floor: 0.15, smooth: 0.8 });
const out = new Float32Array(n), B = 2048, tmp = new Float32Array(B);
for (let i = 0; i + B <= n; i += B) { iso.process(L.subarray(i, i + B), R.subarray(i, i + B), tmp); out.set(tmp, i); }
fs.writeFileSync('demo_out.f32', Buffer.from(out.buffer));
