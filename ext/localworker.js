// Worker : Whisper tourne ici, sur la carte graphique (WebGPU), sans envoyer le son nulle part.
// Seul le téléchargement du modèle, une fois, passe par Internet (huggingface.co), puis il reste en cache.
//
// Messages reçus  : { type:"load", id, model, dtype, device } | { type:"run", id, audio, lang, maxTokens, minTokens, timestamps, prompt } | { type:"info", id }
// Messages émis   : { type:"progress", data } | { type:"done", id, result } | { type:"fail", id, message }
let T = null;        // bibliothèque Transformers.js (chargée à la demande)
let asr = null;      // pipeline de reconnaissance
let chain = Promise.resolve();

const BASE = new URL("./", self.location.href).href;
const LANGS = { ja: "japanese", en: "english", fr: "french", ko: "korean", zh: "chinese", es: "spanish", de: "german", it: "italian", pt: "portuguese", ru: "russian" };

async function lib() {
  if (T) return T;
  try { T = await import("./vendor/transformers.min.js"); }
  catch (e) { throw new Error("KOTOBA_VENDOR " + String((e && e.message) || e)); }
  const env = T.env;
  env.allowLocalModels = false;
  env.useBrowserCache = true;   // modèle gardé dans le cache du navigateur après le premier téléchargement
  env.useWasmCache = false;     // le passage par une adresse blob: est interdit dans une extension
  const w = env.backends.onnx.wasm;
  w.wasmPaths = { mjs: BASE + "vendor/ort-wasm-simd-threaded.asyncify.mjs", wasm: BASE + "vendor/ort-wasm-simd-threaded.asyncify.wasm" };
  w.numThreads = 1;             // pas de SharedArrayBuffer ici ; le travail se fait sur le GPU
  w.proxy = false;
  return T;
}

async function gpuInfo() {
  try {
    if (!self.navigator || !navigator.gpu) return null;
    const a = await navigator.gpu.requestAdapter({ powerPreference: "high-performance" });
    if (!a) return null;
    const i = a.info || (a.requestAdapterInfo ? await a.requestAdapterInfo() : {}) || {};
    const name = [i.vendor, i.architecture, i.description].filter(Boolean).join(" ").trim();
    return { name: name || "GPU", maxBuffer: a.limits && a.limits.maxBufferSize, f16: !!(a.features && a.features.has("shader-f16")) };
  } catch (e) {
    return null;
  }
}

function post(m) { self.postMessage(m); }

// Fichiers du modèle : on agrège la progression de tous les fichiers en un seul pourcentage
function makeProgress() {
  const files = new Map();
  let lastPost = 0;
  return (p) => {
    if (!p) return;
    if (p.status === "initiate" || p.status === "download") { if (p.file && !files.has(p.file)) files.set(p.file, { loaded: 0, total: 0 }); return; }
    if ((p.status === "progress" || p.status === "progress_total") && p.file) {
      files.set(p.file, { loaded: p.loaded || 0, total: p.total || 0 });
    } else if (p.status === "done" && p.file) {
      const f = files.get(p.file) || { loaded: 0, total: 0 };
      files.set(p.file, { loaded: f.total || f.loaded, total: f.total || f.loaded });
    } else return;
    const now = Date.now();
    if (now - lastPost < 150 && p.status !== "done") return;
    lastPost = now;
    let loaded = 0, total = 0;
    for (const f of files.values()) { loaded += f.loaded; total += f.total; }
    post({ type: "progress", data: { loaded, total, files: files.size, file: p.file } });
  };
}

async function load({ model, dtype, device }) {
  const t0 = performance.now();
  const { pipeline } = await lib();
  const gpu = await gpuInfo();
  let dev = device === "wasm" ? "wasm" : gpu ? "webgpu" : "wasm";
  if (device === "webgpu" && !gpu) throw new Error("WebGPU n'est pas disponible sur cet ordinateur (pilote graphique ou Chrome trop ancien).");
  asr = await pipeline("automatic-speech-recognition", model, { device: dev, dtype, progress_callback: makeProgress() });
  const loadMs = performance.now() - t0;
  // Premier passage à vide : compile les programmes du GPU pour que la première phrase ne soit pas lente
  const w0 = performance.now();
  await transcribe(new Float32Array(16000), { lang: "ja", maxTokens: 4 }).catch(() => {});
  return { device: dev, gpu: gpu && gpu.name, f16: gpu && gpu.f16, loadMs: Math.round(loadMs), warmMs: Math.round(performance.now() - w0) };
}

// timestamps : renvoie aussi des segments horodatés. prompt : court texte « déjà dit », qui donne le style (ponctuation) à Whisper.
async function transcribe(audio, { lang, maxTokens, minTokens, timestamps, prompt }) {
  const t0 = performance.now();
  const opts = { language: LANGS[lang] || lang || "japanese", task: "transcribe", return_timestamps: !!timestamps, max_new_tokens: maxTokens || 120 };
  if (minTokens) opts.min_new_tokens = minTokens;
  if (prompt) {
    const ids = promptIds(prompt, lang || "ja", !!timestamps);
    if (ids) { opts.decoder_input_ids = ids; opts.max_new_tokens = Math.min(opts.max_new_tokens, 446 - ids.length); } // 448 positions en tout
  }
  let out = null;
  try { out = await asr(audio, opts); } catch (e) { if (!opts.decoder_input_ids) throw e; }
  // filet de sécurité : si l'amorce fait échouer le modèle ou ne lui fait rien dire, on recommence sans elle
  if (opts.decoder_input_ids) {
    const said = [out].flat().map((o) => (o && o.text) || "").join("").trim();
    if (!said || said === prompt) return transcribe(audio, { lang, maxTokens, minTokens, timestamps });
  }
  const list = Array.isArray(out) ? out : [out];
  let text = list.map((o) => (o && o.text) || "").join(" "), chunks = null;
  if (timestamps) chunks = list.flatMap((o) => (o && o.chunks) || []).map((c) => ({ timestamp: [c.timestamp[0], c.timestamp[1]], text: c.text }));
  if (opts.decoder_input_ids) {
    // le texte d'amorce est renvoyé en tête du premier segment : on l'enlève
    const cut = (t) => { const x = t.trimStart(); return x.startsWith(prompt) ? x.slice(prompt.length) : t; };
    text = cut(text);
    if (chunks && chunks.length) { chunks[0].text = cut(chunks[0].text); chunks = chunks.filter((c) => c.text.trim()); }
  }
  return { text: String(text || ""), chunks, ms: Math.round(performance.now() - t0) };
}
// <|startofprev|> amorce <|startoftranscript|> <|langue|> <|transcribe|> [<|notimestamps|>]
function promptIds(prompt, lang, timestamps) {
  try {
    const g = asr.model.generation_config, enc = (t) => asr.tokenizer.encode(t, { add_special_tokens: false });
    const prev = enc("<|startofprev|>"), l = g.lang_to_id && g.lang_to_id["<|" + lang + "|>"], task = g.task_to_id && g.task_to_id.transcribe;
    if (prev.length !== 1 || l == null || task == null) return null;
    const ids = [prev[0], ...enc(prompt), g.decoder_start_token_id, l, task];
    if (!timestamps && g.no_timestamps_token_id) ids.push(g.no_timestamps_token_id);
    return ids.map(Number);
  } catch (e) { return null; }
}

self.onmessage = (e) => {
  const m = e.data;
  // Les opérations se suivent une par une : le GPU ne gère pas deux passages à la fois
  chain = chain.then(async () => {
    try {
      let result;
      if (m.type === "load") result = await load(m);
      else if (m.type === "run") {
        if (!asr) throw new Error("modèle non chargé");
        result = await transcribe(m.audio, m);
      } else if (m.type === "info") result = { loaded: !!asr, gpu: await gpuInfo() };
      else if (m.type === "probe") {
        // Vérifie que le moteur de calcul (WebAssembly) démarre : petite multiplication de matrices
        const { matmul, Tensor, env } = await lib();
        const o = await matmul(new Tensor("float32", Float32Array.from([1, 2, 3, 4]), [2, 2]), new Tensor("float32", Float32Array.from([5, 6, 7, 8]), [2, 2]));
        result = { out: Array.from(o.data), devices: env.backends.onnx.getSupportedDevices ? env.backends.onnx.getSupportedDevices() : [], gpu: await gpuInfo() };
      }
      post({ type: "done", id: m.id, result });
    } catch (err) {
      post({ type: "fail", id: m.id, message: String((err && err.message) || err) });
    }
  });
};
