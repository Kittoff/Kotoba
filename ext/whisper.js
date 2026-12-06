// Transcription précise par une API « OpenAI » (gpt-transcribe, whisper-1, ou tout serveur compatible).
// La reconnaissance de Chrome reste utilisée comme aperçu instantané ; Whisper corrige ensuite.
//
// Chaîne : trames de 10 ms (48 kHz) + probabilité de voix → Segmenter (découpe aux pauses)
//          → rééchantillonnage 16 kHz → WAV → requête HTTP → texte.
// On n'envoie que les passages parlés : la musique et les silences ne coûtent rien.
(function (global) {
  const FRAME = 480; // 10 ms à 48 kHz

  // ---------- Découpage de la parole en phrases ----------
  class Segmenter {
    // onSegment({ pcm: Float32Array 48 kHz, dur, startWall, meanVad })
    constructor(onSegment, o = {}) {
      this.onSegment = onSegment;
      this.START_P = o.startP ?? 0.55;   // probabilité pour démarrer
      this.KEEP_P = o.keepP ?? 0.25;     // en dessous : silence
      this.PRE = o.pre ?? 25;            // 250 ms gardées avant le début (consonnes initiales)
      this.MAX = o.max ?? 1200;          // 12 s maximum par envoi
      this.MIN_SPEECH = o.minSpeech ?? 20; // 200 ms de voix au minimum
      this.pre = [];
      this.run = 0;
      this.seg = null;
      this.idx = 0;                      // horloge virtuelle : nombre de trames reçues
      this.t0 = null;
      this.rem = new Float32Array(0);    // reste d'un bloc non multiple de 480
      this.noiseDb = -60;                // plancher de bruit (VAD d'appoint sans RNNoise)
    }
    _wall(i) { return this.t0 + i * 10; }
    _energyVad(f) {
      let s = 0;
      for (let i = 0; i < f.length; i++) s += f[i] * f[i];
      const db = 10 * Math.log10(s / f.length + 1e-12);
      this.noiseDb = db < this.noiseDb ? db : this.noiseDb + 0.02;
      return db > this.noiseDb + 10 ? 0.9 : db > this.noiseDb + 6 ? 0.4 : 0;
    }
    // Bloc audio quelconque, sans probabilité de voix (VAD d'énergie)
    block(x) {
      let b = x;
      if (this.rem.length) { b = new Float32Array(this.rem.length + x.length); b.set(this.rem); b.set(x, this.rem.length); }
      let i = 0;
      for (; i + FRAME <= b.length; i += FRAME) this.frame(b.subarray(i, i + FRAME), null);
      this.rem = Float32Array.from(b.subarray(i));
    }
    frame(f, p) {
      if (this.t0 == null) this.t0 = Date.now();
      if (p == null) p = this._energyVad(f);
      const copy = Float32Array.from(f);
      this.idx++;
      if (!this.seg) {
        this.pre.push(copy);
        if (this.pre.length > this.PRE) this.pre.shift();
        this.run = p >= this.START_P ? this.run + 1 : 0;
        if (this.run >= 2) {
          this.seg = { frames: this.pre.slice(), speech: this.run, silence: 0, pSum: 0, n: 0, startIdx: this.idx - this.pre.length };
          this.pre = [];
          this.run = 0;
        }
        return;
      }
      const s = this.seg;
      s.frames.push(copy);
      s.pSum += p; s.n++;
      if (p >= this.KEEP_P) { s.speech++; s.silence = 0; } else s.silence++;
      const len = s.frames.length;
      // plus la phrase est longue, plus on coupe vite à la moindre pause
      const end = len < 150 ? 55 : len < 300 ? 40 : 28;
      if (s.silence >= end) this._finish(false);
      else if (len >= this.MAX) this._finish(true);
    }
    _finish(forced) {
      const s = this.seg;
      this.seg = null;
      const tail = forced ? [] : s.frames.splice(Math.max(0, s.frames.length - Math.max(0, s.silence - 20)));
      if (s.speech >= this.MIN_SPEECH) {
        const n = s.frames.length, pcm = new Float32Array(n * FRAME);
        s.frames.forEach((fr, k) => pcm.set(fr, k * FRAME));
        this.onSegment({ pcm, dur: n * 0.01, startWall: this._wall(s.startIdx), meanVad: s.n ? s.pSum / s.n : 0 });
      }
      if (forced) {
        // la parole continue : on repart tout de suite avec un court recouvrement
        const keep = s.frames.slice(-this.PRE);
        this.seg = { frames: keep, speech: keep.length, silence: 0, pSum: 0, n: 0, startIdx: this.idx - keep.length };
      }
      void tail;
    }
    flush() { if (this.seg) this._finish(false); }
  }

  // ---------- 48 kHz → 16 kHz (filtre passe-bas à 7,2 kHz puis 1 échantillon sur 3) ----------
  let FIR = null;
  function downsample48to16(x) {
    if (!FIR) {
      const M = 63, fc = 0.15, h = new Float32Array(M);
      let sum = 0;
      for (let n = 0; n < M; n++) {
        const k = n - (M - 1) / 2;
        const sinc = k === 0 ? 2 * fc : Math.sin(2 * Math.PI * fc * k) / (Math.PI * k);
        h[n] = sinc * (0.54 - 0.46 * Math.cos((2 * Math.PI * n) / (M - 1)));
        sum += h[n];
      }
      for (let n = 0; n < M; n++) h[n] /= sum;
      FIR = h;
    }
    const M = FIR.length, half = (M - 1) / 2, out = new Float32Array(Math.floor(x.length / 3));
    for (let i = 0; i < out.length; i++) {
      const c = i * 3;
      let acc = 0;
      for (let j = 0; j < M; j++) {
        const k = c + j - half;
        if (k >= 0 && k < x.length) acc += FIR[j] * x[k];
      }
      out[i] = acc;
    }
    return out;
  }

  // WAV 16 bits mono ; relève le volume des vidéos très silencieuses (gain limité à ×4)
  function encodeWav(x, rate = 16000) {
    let peak = 0;
    for (let i = 0; i < x.length; i++) { const a = Math.abs(x[i]); if (a > peak) peak = a; }
    const g = peak > 1e-4 && peak < 0.7 ? Math.min(4, 0.7 / peak) : 1;
    const buf = new ArrayBuffer(44 + x.length * 2), v = new DataView(buf);
    const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
    str(0, "RIFF"); v.setUint32(4, 36 + x.length * 2, true); str(8, "WAVE"); str(12, "fmt ");
    v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
    str(36, "data"); v.setUint32(40, x.length * 2, true);
    for (let i = 0; i < x.length; i++) v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, x[i] * g)) * 32767, true);
    return new Blob([buf], { type: "audio/wav" });
  }

  // ---------- Nettoyage des résultats (Whisper invente parfois du texte sur du bruit) ----------
  function cleanText(raw, dur, ctx) {
    const t = String(raw || "").replace(/\s+/g, " ").trim();
    if (!t) return "";
    if (!/[぀-ヿ㐀-鿿A-Za-z0-9０-９Ａ-Ｚａ-ｚ]/.test(t)) return "";                // que de la ponctuation
    if (/^(字幕(作成|提供|翻訳|制作)[:：]?.{0,20}|ご視聴ありがとうございま(した|す)|チャンネル登録.{0,12}お願い.{0,6})[。！!\s]*$/.test(t)) return ""; // formules inventées
    if (t.length > Math.max(12, dur * 18)) return "";                                  // débit impossible : boucle
    if (ctx && t.length >= 6 && ctx.includes(t)) return "";                            // écho du contexte envoyé
    if (/(.{2,12})\1{3,}/.test(t)) return "";                                          // même motif répété
    return t;
  }

  // ---------- Client HTTP (compatible avec l'API OpenAI /audio/transcriptions) ----------
  class WhisperClient {
    // cfg : { key, url, model, lang } ; hooks : { onText(text, job), onError(message, fatal) }
    constructor(cfg, hooks) {
      this.cfg = Object.assign({ url: "https://api.openai.com/v1/audio/transcriptions", model: "gpt-transcribe", lang: "ja" }, cfg);
      this.hooks = hooks;
      this.langStyle = /^gpt-(live-)?transcribe/.test(this.cfg.model) ? "array" : "single"; // languages[] ou language
      this.queue = [];
      this.busy = false;
      this.disabled = false;
      this.ctl = null;
      this.stats = { sentSec: 0, ok: 0, fail: 0, dropped: 0, lastError: "" };
      this.history = [];
      this.lastNote = 0;
    }
    enqueue(job) {
      if (this.disabled) { this.stats.dropped++; return; }
      this.queue.push(job);
      while (this.queue.length > 4) { this.queue.shift(); this.stats.dropped++; } // trop de retard : on abandonne les plus anciens
      this._pump();
    }
    abort() { this.disabled = true; this.queue.length = 0; try { this.ctl && this.ctl.abort(); } catch {} }
    async _pump() {
      if (this.busy) return;
      this.busy = true;
      try {
        while (this.queue.length && !this.disabled) await this._run(this.queue.shift());
      } finally { this.busy = false; }
    }
    _form(blob, prompt) {
      const c = this.cfg, fd = new FormData();
      fd.append("model", c.model);
      fd.append("file", blob, "audio.wav");
      if (this.langStyle === "array") fd.append("languages[]", c.lang); else fd.append("language", c.lang);
      if (prompt) fd.append("prompt", prompt);
      return fd;
    }
    _note(msg, fatal) {
      this.stats.lastError = msg;
      const now = Date.now();
      if (fatal || now - this.lastNote > 20000) { this.lastNote = now; this.hooks.onError && this.hooks.onError(msg, !!fatal); }
    }
    async _run(job) {
      const wav = encodeWav(downsample48to16(job.pcm));
      this.stats.sentSec += job.dur;
      const prompt = this.history.slice(-2).join(" ").slice(-100);
      let switched = false;
      for (let attempt = 0; attempt < 3; attempt++) {
        let res;
        try {
          this.ctl = new AbortController();
          const timer = setTimeout(() => this.ctl.abort(), 25000);
          try {
            res = await fetch(this.cfg.url, { method: "POST", headers: { Authorization: "Bearer " + this.cfg.key }, body: this._form(wav, prompt), signal: this.ctl.signal });
          } finally { clearTimeout(timer); }
        } catch (e) {
          if (this.disabled) return;
          if (attempt < 1) { await new Promise((r) => setTimeout(r, 800)); continue; }
          this.stats.fail++;
          return this._note("Whisper : connexion impossible (" + (e.name === "AbortError" ? "délai dépassé" : "Internet ?") + "). Les sous-titres de Chrome prennent le relais.");
        }
        const raw = await res.text();
        if (res.ok) {
          let text = "";
          try { text = JSON.parse(raw).text || ""; } catch { text = raw; }
          this.stats.ok++;
          this.stats.lastError = "";
          const t = cleanText(text, job.dur, prompt);
          if (t) { this.history.push(t); if (this.history.length > 6) this.history.shift(); this.hooks.onText && this.hooks.onText(t, job); }
          else this.hooks.onEmpty && this.hooks.onEmpty(job);
          return;
        }
        let detail = raw;
        try { const j = JSON.parse(raw); detail = (j.error && (j.error.message || j.error)) || raw; } catch {}
        detail = String(detail).replace(/\s+/g, " ").slice(0, 140);
        // Le serveur refuse la forme du paramètre de langue : on essaie l'autre une fois
        if (res.status === 400 && !switched && /language/i.test(detail)) {
          switched = true;
          this.langStyle = this.langStyle === "array" ? "single" : "array";
          attempt--;
          continue;
        }
        if ((res.status === 429 || res.status >= 500) && attempt < 1) { await new Promise((r) => setTimeout(r, 1500)); continue; }
        this.stats.fail++;
        if (res.status === 401) { this.disabled = true; return this._note("Whisper : clé API refusée (401). Vérifie-la dans Réglages. Les sous-titres de Chrome prennent le relais.", true); }
        if (res.status === 403) { this.disabled = true; return this._note("Whisper : accès refusé (403) : " + detail, true); }
        if (res.status === 404) { this.disabled = true; return this._note("Whisper : modèle ou adresse introuvable (404) : " + detail, true); }
        if (res.status === 429) return this._note("Whisper : limite de requêtes ou crédit épuisé (429) : " + detail);
        return this._note(`Whisper : erreur ${res.status} : ${detail}`);
      }
    }
  }

  global.KotobaWhisper = { Segmenter, WhisperClient, downsample48to16, encodeWav, cleanText };
})(typeof self !== "undefined" ? self : globalThis);
