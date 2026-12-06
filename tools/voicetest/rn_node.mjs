globalThis.window = globalThis; // la bibliothèque vérifie qu'elle tourne « dans un navigateur »
const { Rnnoise } = await import('./rnnoise.js');
const rn = await Rnnoise.load();
const st = rn.createDenoiseState();
const f = new Float32Array(480).map(() => (Math.random() - 0.5) * 3000);
console.log('frameSize', rn.frameSize, 'vad bruit', st.processFrame(f).toFixed(3));
