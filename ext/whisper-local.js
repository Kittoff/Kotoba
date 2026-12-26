// Whisper local : le modèle tourne sur la carte graphique de l'ordinateur (WebGPU), gratuitement.
// Même rôle que WhisperClient (whisper.js, API OpenAI) : il reçoit les phrases découpées par le
// Segmenter et renvoie le texte. Chargé après whisper.js.
(function (global) {
  const K = global.KotobaWhisper;

  const DEFAULT_MODEL = "onnx-community/whisper-large-v3-turbo";
  // « quality » : encodeur en 16 bits (le plus fidèle). « light » : encodeur compressé en 4 bits, moins de mémoire.
  const QUALITIES = {
    quality: { label: "Qualité", dtype: { encoder_model: "fp16", decoder_model_merged: "q4" }, device: "webgpu", mb: 1600, files: ["encoder_model_fp16.onnx", "decoder_model_merged_q4.onnx"] },
    light: { label: "Léger", dtype: { encoder_model: "q4f16", decoder_model_merged: "q4" }, device: "webgpu", mb: 700, files: ["encoder_model_q4f16.onnx", "decoder_model_merged_q4.onnx"] },
    cpu: { label: "Processeur (8 bits)", dtype: "q8", device: "wasm", mb: 700, files: ["encoder_model_quantized.onnx", "decoder_model_merged_quantized.onnx"] },
  };
  const qual = (q) => QUALITIES[q] || QUALITIES.quality;

  // Le modèle est-il déjà dans le cache du navigateur ? (vérification des deux gros fichiers)
  async function cacheStatus(model, quality) {
    try {
      const names = (await (await caches.open("transformers-cache")).keys()).map((r) => r.url);
      return qual(quality).files.every((f) => names.some((u) => u.includes("/" + model + "/") && u.includes("/onnx/" + f)));
    } catch (e) {
      return false;
    }
  }
  async function cacheClear() {
    try { return await caches.delete("transformers-cache"); } catch (e) { return false; }
  }

  // Relève le volume des vidéos très silencieuses (gain limité à ×4), comme pour le WAV de l'API
  function normalize(x) {
    let peak = 0;
    for (let i = 0; i < x.length; i++) { const a = Math.abs(x[i]); if (a > peak) peak = a; }
    const g = peak > 1e-4 && peak < 0.7 ? Math.min(4, 0.7 / peak) : 1;
    if (g === 1) return x;
    const y = new Float32Array(x.length);
    for (let i = 0; i < x.length; i++) y[i] = x[i] * g;
    return y;
  }

  // ---------- Pont vers le worker (un seul worker, réutilisé tant que le modèle ne change pas) ----------
  class LocalHost {
    constructor(url) {
      this.url = url || (typeof chrome !== "undefined" && chrome.runtime ? chrome.runtime.getURL("localworker.js") : "localworker.js");
      this.w = null;
      this.pending = new Map();
      this.seq = 0;
      this.key = "";
      this.loadP = null;
      this.info = null;
      this.onProgress = null;
      this.idleTimer = null;
    }
    _spawn() {
      const w = new Worker(this.url, { type: "module" });
      w.onmessage = (e) => {
        const m = e.data;
        if (m.type === "progress") { this.onProgress && this.onProgress(m.data); return; }
        const p = this.pending.get(m.id);
        if (!p) return;
        this.pending.delete(m.id);
        if (m.type === "done") p.res(m.result); else p.rej(new Error(m.message));
      };
      w.onerror = (e) => {
        const err = new Error((e && e.message) || "le worker a planté");
        for (const p of this.pending.values()) p.rej(err);
        this.pending.clear();
        if (this.w === w) { this.w = null; this.loadP = null; this.info = null; this.key = ""; }
      };
      this.w = w;
    }
    _call(msg, transfer) {
      return new Promise((res, rej) => {
        if (!this.w) return rej(new Error("le moteur local n'est pas démarré"));
        const id = ++this.seq;
        this.pending.set(id, { res, rej });
        this.w.postMessage(Object.assign({ id }, msg), transfer || []);
      });
    }
    // cfg : { model, quality } ; renvoie { device, gpu, loadMs, warmMs }
    load(cfg) {
      clearTimeout(this.idleTimer);
      const q = qual(cfg.quality), model = cfg.model || DEFAULT_MODEL;
      const key = model + "|" + (cfg.quality || "quality");
      if (this.w && this.loadP && this.key === key) return this.loadP;
      this.terminate();
      this._spawn();
      this.key = key;
      this.loadP = this._call({ type: "load", model, dtype: q.dtype, device: q.device }).then((info) => (this.info = info));
      this.loadP.catch(() => { if (this.key === key) this.terminate(); });
      return this.loadP;
    }
    run(audio, o) { return this._call(Object.assign({ type: "run", audio }, o), [audio.buffer]); }
    // Libère la mémoire de la carte graphique après un moment d'inactivité
    idleStop(ms) { clearTimeout(this.idleTimer); this.idleTimer = setTimeout(() => this.terminate(), ms); }
    terminate() {
      clearTimeout(this.idleTimer);
      const err = new Error("moteur local arrêté");
      for (const p of this.pending.values()) p.rej(err);
      this.pending.clear();
      try { this.w && this.w.terminate(); } catch (e) {}
      this.w = null; this.loadP = null; this.info = null; this.key = "";
    }
  }

  // ---------- Client : même interface que WhisperClient ----------
  class LocalWhisperClient {
    // cfg : { model, quality, lang } ; hooks : { onText(text, job), onEmpty(job), onError(message, fatal), onProgress(data) }
    constructor(cfg, hooks, host) {
      this.cfg = Object.assign({ model: DEFAULT_MODEL, quality: "quality", lang: "ja" }, cfg);
      this.hooks = hooks || {};
      this.host = host || new LocalHost();
      this.queue = [];
      this.busy = false;
      this.disabled = false;
      this.loading = true;
      this.local = true;
      this.fails = 0;
      this.lastNote = 0;
      this.stats = { sentSec: 0, ok: 0, fail: 0, dropped: 0, lastError: "", procSec: 0, lastMs: 0, lastDur: 0, device: "", gpu: "", loadMs: 0, local: true };
      this.host.onProgress = (p) => this.hooks.onProgress && this.hooks.onProgress(p);
      this.reloaded = false;
      this._start();
    }
    _start() {
      this.loading = true;
      this.ready = this.host.load(this.cfg).then(
        (info) => {
          if (this.disabled) return;
          this.loading = false;
          Object.assign(this.stats, { device: info.device, gpu: info.gpu || "", loadMs: info.loadMs });
          this._pump();
        },
        (e) => {
          this.loading = false;
          if (this.disabled) return;
          this.disabled = true;
          this._note("Whisper local : " + LocalWhisperClient.explain(e), true);
        });
    }
    static explain(e) {
      const m = String((e && e.message) || e);
      if (/KOTOBA_VENDOR/.test(m)) return "le moteur n'est pas installé dans ce dossier (ext/vendor). Dans le dossier Kotoba, lance « node tools/fetch_vendor.js », puis recharge l'extension.";
      if (/WebGPU/i.test(m)) return m;
      if (/Failed to fetch|NetworkError|network|load failed|fetch/i.test(m)) return "téléchargement du modèle impossible (huggingface.co injoignable ?). Détail : " + m.slice(0, 120);
      if (/404|not found|Could not locate/i.test(m)) return "fichiers du modèle introuvables (nom du modèle ou qualité à vérifier).";
      if (/fp16|f16/i.test(m)) return "ta carte graphique ou son pilote ne gère pas le calcul en 16 bits (mets le pilote à jour, sinon garde Chrome ou l'API).";
      if (/memory|alloc|OOM|buffer/i.test(m)) return "mémoire graphique insuffisante : choisis la qualité « Léger ».";
      return m.slice(0, 160);
    }
    enqueue(job) {
      // Pendant le chargement du modèle on n'empile rien : des phrases périmées arriveraient d'un coup
      if (this.disabled || this.loading) { this.stats.dropped++; return; }
      this.queue.push(Object.assign({ at: Date.now() }, job));
      while (this.queue.length > 4) { this.queue.shift(); this.stats.dropped++; } // GPU trop lent : on abandonne les plus anciennes
      this._pump();
    }
    abort() { this.disabled = true; this.queue.length = 0; }
    async _pump() {
      if (this.busy || this.loading) return;
      this.busy = true;
      try {
        while (this.queue.length && !this.disabled) {
          const job = this.queue.shift();
          if (Date.now() - job.at > 25000) { this.stats.dropped++; continue; } // trop ancienne pour être utile
          await this._run(job);
        }
      } finally { this.busy = false; }
    }
    _note(msg, fatal) {
      this.stats.lastError = msg;
      const now = Date.now();
      if (fatal || now - this.lastNote > 20000) { this.lastNote = now; this.hooks.onError && this.hooks.onError(msg, !!fatal); }
    }
    async _run(job) {
      const audio = normalize(K.downsample48to16(job.pcm));
      this.stats.sentSec += job.dur;
      let r;
      try {
        r = await this.host.run(audio, { lang: this.cfg.lang, maxTokens: Math.min(220, Math.ceil(job.dur * 10) + 24) });
      } catch (e) {
        if (this.disabled) return;
        this.stats.fail++;
        const why = LocalWhisperClient.explain(e).replace(/[.\s]*$/, ".");
        // Carte graphique perdue (pilote réinitialisé, veille…) : on recharge le modèle une fois avant d'abandonner
        if (!this.reloaded && /lost|device|destroyed|context/i.test(String((e && e.message) || e))) {
          this.reloaded = true;
          this.queue.length = 0;
          this.host.terminate();
          this._note("Whisper local : " + why + " Rechargement du modèle…");
          return this._start();
        }
        if (++this.fails >= 3) { this.disabled = true; return this._note("Whisper local : " + why + " Les sous-titres de Chrome prennent le relais.", true); }
        return this._note("Whisper local : " + why);
      }
      this.fails = 0;
      this.reloaded = false; // la prochaine perte de carte graphique pourra être rattrapée de nouveau
      this.stats.ok++;
      this.stats.lastError = "";
      this.stats.procSec += r.ms / 1000;
      this.stats.lastMs = r.ms;
      this.stats.lastDur = job.dur;
      const t = K.cleanText(r.text, job.dur, "");
      if (t) this.hooks.onText && this.hooks.onText(t, job);
      else this.hooks.onEmpty && this.hooks.onEmpty(job);
    }
  }

  // ---------- Test de vitesse : combien de temps pour une phrase typique ? ----------
  // Du souffle de 8 s, avec un minimum de 30 mots forcés : on mesure l'encodeur et la génération, pas la qualité.
  async function benchmark(host, lang) {
    const n = 16000 * 8, x = new Float32Array(n);
    for (let i = 0; i < n; i++) x[i] = (Math.random() - 0.5) * 0.02 * (0.5 + 0.5 * Math.sin(i / 1600));
    const t0 = performance.now();
    const r = await host.run(x, { lang: lang || "ja", maxTokens: 44, minTokens: 30 });
    return { ms: r.ms || Math.round(performance.now() - t0), audioSec: 8 };
  }

  Object.assign(K, { LocalHost, LocalWhisperClient, LOCAL: { DEFAULT_MODEL, QUALITIES, cacheStatus, cacheClear, benchmark, normalize } });
})(typeof self !== "undefined" ? self : globalThis);
