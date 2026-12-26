// Transcription d'un épisode entier, plus vite que l'écoute, avec l'horaire de chaque phrase.
//
// Le son est lu par morceaux (jamais tout l'épisode en mémoire), découpé aux pauses en fenêtres de 28 s au plus
// (Whisper travaille sur 30 s), transcrit avec horodatage, puis recalé sur la voix réellement présente.
// Garde-fous contre les défauts connus de Whisper : passages oubliés (nouvel essai), boucles (fenêtre redécoupée),
// texte inventé sur de la musique ou du silence (ignoré), horaires incohérents (répartition d'après la voix).
(function (global) {
  const P = global.KotobaPodcast || require("./podcast-core.js");
  const W = () => global.KotobaWhisper;
  const SR = 48000, F = 480;          // trames de 10 ms, comme RNNoise
  const MAX = 2800, MIN = 1500;       // fenêtre : 15 à 28 s

  class EpisodeTranscriber {
    // source   : itérable asynchrone de { t (s), sr, data: Float32Array mono }
    // asr      : async (pcm 16 kHz, { dur, t0 }) -> { text, segs: [{ t0, t1, text }] | null }
    // denoiser : RNNoise (probabilité de voix) ou null (détection par le niveau sonore)
    // hooks    : onLines(lignes, upTo), onWave(texte), stop() -> bool, wait() -> promesse (priorité aux autres usages)
    constructor(o) {
      Object.assign(this, { startAt: 0, denoiser: null, onLines() {}, stop: () => false, wait: async () => {}, clean: null }, o);
      this.pcm = new Float32Array((MAX + 1200) * F);
      this.n = 0;                 // échantillons présents dans pcm
      this.p = []; this.e = [];   // voix et niveau par trame
      this.t0 = this.startAt;     // instant du premier échantillon du tampon
      this.started = false;
      this.rs = { prev: 0, frac: 0 };
      this.noise = -60;
      this.wave = []; this.waveMax = 0; this.waveN = 0;
      this.stats = { windows: 0, retries: 0, splits: 0, skipped: 0, spread: 0, asrMs: 0 };
    }
    get frames() { return this.p.length; }

    // ---------- Entrée du son ----------
    _grow(k) {
      if (this.n + k <= this.pcm.length) return;
      const b = new Float32Array(Math.max(this.pcm.length * 2, this.n + k));
      b.set(this.pcm.subarray(0, this.n)); this.pcm = b;
    }
    feed({ t, sr, data }) {
      let x = data;
      if (!this.started) {
        // reprise au milieu : le premier paquet peut commencer un peu avant
        const skip = Math.round((this.startAt - t) * sr);
        if (skip >= x.length) return;
        if (skip > 0) x = x.subarray(skip); else if (t > this.startAt) this._zeros(t - this.startAt);
        this.started = true;
      } else {
        const gap = t - (this.t0 + this.n / SR);
        if (gap > 0.03 && gap < 30) this._zeros(gap);
      }
      if (sr === SR) { this._grow(x.length); this.pcm.set(x, this.n); this.n += x.length; }
      else {
        // interpolation linéaire vers 48 kHz (le filtre passe-bas vient ensuite, au passage en 16 kHz)
        const step = sr / SR, r = this.rs;
        this._grow(Math.ceil(x.length / step) + 2);
        let pos = r.frac, n = this.n;
        for (;;) {
          const i = Math.floor(pos);
          if (i >= x.length) break;
          const a = i === 0 ? r.prev : x[i - 1], b = x[i];
          this.pcm[n++] = a + (b - a) * (pos - i);
          pos += step;
        }
        r.frac = pos - x.length; r.prev = x[x.length - 1];
        this.n = n;
      }
      this._analyse();
    }
    _zeros(sec) { const k = Math.round(sec * SR); this._grow(k); this.pcm.fill(0, this.n, this.n + k); this.n += k; }
    _analyse() {
      const fr = new Float32Array(F);
      while ((this.p.length + 1) * F <= this.n) {
        const o = this.p.length * F;
        let s = 0;
        for (let j = 0; j < F; j++) { const v = this.pcm[o + j]; s += v * v; fr[j] = v * 32768; }
        const db = 10 * Math.log10(s / F + 1e-10);
        let p;
        if (this.denoiser) p = db < -65 ? 0 : this.denoiser.processFrame(fr);
        else { this.noise = db < this.noise ? db : this.noise + 0.02; p = db > this.noise + 12 ? 0.9 : db > this.noise + 7 ? 0.5 : 0; }
        this.p.push(p); this.e.push(db);
        this.waveMax = Math.max(this.waveMax, db);
        if (this.waveN === 0) this.waveMax = db;
        if (++this.waveN === 50) { this.wave.push((63 * (this.waveMax + 48)) / 38); this.waveN = 0; }
      }
    }
    _drop(k) {
      k = Math.min(k, this.p.length);
      this.pcm.copyWithin(0, k * F, this.n);
      this.n -= k * F; this.p.splice(0, k); this.e.splice(0, k);
      this.t0 = this.t0 + (k * F) / SR;
    }
    takeWave() { const w = P.packWave(this.wave); this.wave = []; return w; }

    // ---------- Boucle principale ----------
    async run() {
      for await (const s of this.source) {
        if (this.stop()) return "stopped";
        this.feed(s);
        while (this.p.length > MAX + 40) { await this._window(false); if (this.stop()) return "stopped"; }
      }
      if (this.n > this.p.length * F) this._zeros((F - (this.n % F)) / SR), this._analyse();
      while (this.p.length) { await this._window(true); if (this.stop()) return "stopped"; }
      return "done";
    }

    _firstVoice(from, to) {
      let run = 0;
      for (let i = from; i < to; i++) { run = this.p[i] >= P.VOICED ? run + 1 : 0; if (run >= 4) return i - 3; }
      return -1;
    }

    async _window(last) {
      const n = this.p.length, lim = Math.min(n, MAX);
      // Silence, générique, virgule musicale : rien à transcrire
      const v = this._firstVoice(0, lim);
      if (v < 0) { this.stats.skipped++; this._emit([], last && n <= MAX ? n : Math.max(1, lim - 20)); return; }
      if (v > 45) { this._emit([], v - 20); return; }
      let at = n, forced = false;
      if (n > MAX) ({ at, forced } = P.pickCut(this.p, this.e, MIN, MAX));
      at = Math.max(100, Math.min(at, n));
      if (n < 100) at = n;
      // la fin silencieuse d'une fenêtre pousse Whisper à inventer du texte : on ne l'envoie pas
      let end = at;
      while (end > 60 && this.p[end - 1] < P.VOICED) end--;
      end = Math.min(at, end + 25);
      const voice = { t0: this.t0, p: this.p.slice(0, at) };
      let lines = [];
      if (P.voicedSec(voice, this.t0, this.t0 + at * P.FR) >= 0.2) {
        await this.wait();
        if (this.stop()) return;
        this.stats.windows++;
        const segs = await this._segments(0, end, 0);
        lines = P.buildLines(segs, voice);
      }
      if (this.stop()) return;
      void forced;
      this._emit(lines, at);
    }
    _emit(lines, frames) {
      this._drop(frames);
      this.onLines(lines, this.t0);
    }

    // ---------- Une fenêtre -> segments horodatés (instants absolus) ----------
    async _asr(i0, i1) {
      const pcm = this.pcm.subarray(i0 * F, i1 * F), t0 = this.t0 + i0 * P.FR, dur = (i1 - i0) * P.FR;
      const r = await this.asr(W().downsample48to16(pcm), { t0, dur });
      this.stats.asrMs += r.ms || 0;
      const clean = this.clean || W().cleanText;
      let segs;
      if (r.segs && r.segs.length) {
        let prev = 0;
        segs = r.segs.map((s) => {
          const a = s.t0 == null ? prev : Math.min(dur, s.t0), b = s.t1 == null ? dur : Math.min(dur, Math.max(s.t1, a));
          prev = b;
          return { t0: t0 + a, t1: t0 + b, text: String(s.text || "") };
        });
      } else segs = [{ t0, t1: t0 + dur, text: String(r.text || ""), whole: true }];
      return { segs, t0, dur, clean };
    }
    _voice(i0, i1) { return { t0: this.t0 + i0 * P.FR, p: this.p.slice(i0, i1) }; }

    async _segments(i0, i1, depth) {
      let { segs, t0, dur, clean } = await this._asr(i0, i1);
      const voice = this._voice(i0, i1);

      // Boucle (« はい、はい、はい… ») : on redécoupe la fenêtre, cela suffit presque toujours à débloquer Whisper
      if (P.looped(segs)) {
        if (dur > 7 && depth < 2) {
          this.stats.splits++;
          const third = Math.floor((i1 - i0) / 3);
          const { at } = P.pickCut(this.p.slice(i0, i1), this.e.slice(i0, i1), third, 2 * third);
          return [...(await this._segments(i0, i0 + at, depth + 1)), ...(await this._segments(i0 + at, i1, depth + 1))];
        }
        const seen = [];
        segs = segs.map((s) => { let x = s.text, u; while ((u = P.unloop(x))) x = u; return Object.assign({}, s, { text: x }); })
          .filter((s) => { seen.push(s.text); const k = seen.length; return !(k > 2 && seen[k - 2] === s.text && seen[k - 3] === s.text); });
      }

      // Texte inventé : formules toutes faites, débit impossible, ou aucune voix à cet endroit
      segs = segs.map((s) => Object.assign({}, s, { text: clean(s.text, s.whole ? dur : Math.max(dur, 1), "") })).filter((s) => {
        if (!s.text) return false;
        const v = P.voicedSec(voice, s.t0 - 0.3, s.t1 + 0.3);
        return v >= 0.12 && !(v < 0.35 && s.text.length > 14);
      });
      if (!segs.length) return segs;

      // Horaires incohérents : trop de texte pour le temps de parole annoncé
      const dense = segs.some((s) => { const w = P.weight(s.text); return w >= 12 && w / Math.max(0.2, P.voicedSec(voice, s.t0, s.t1)) > 17; });
      if (dense && segs.length > 0) return this._whole(segs, t0, dur);

      // Voix sans texte : passage oublié (souvent la fin de la fenêtre) -> nouvel essai sur ce seul passage
      if (depth < 1) {
        const holes = [];
        let cur = t0;
        for (const s of segs) { if (s.t0 > cur) holes.push([cur, s.t0]); cur = Math.max(cur, s.t1); }
        holes.push([cur, t0 + dur]);
        const all = P.norm(segs.map((s) => s.text).join(""));
        for (const [a, b] of holes) {
          if (b - a < 1.8 || P.voicedSec(voice, a, b) < 1.6) continue;
          const j0 = Math.max(i0, Math.round((a - this.t0) / P.FR) - 15), j1 = Math.min(i1, Math.round((b - this.t0) / P.FR) + 15);
          this.stats.retries++;
          const extra = await this._segments(j0, j1, depth + 1);
          const x = P.norm(extra.map((s) => s.text).join(""));
          if (!x) continue;
          // le même texte revient : il n'avait pas été oublié, ce sont les horaires qui étaient faux
          if (contained(x, all) > 0.6) return this._whole(segs, t0, dur);
          segs.push(...extra);
        }
        segs.sort((x, y) => x.t0 - y.t0);
      }
      return segs;
    }
    // Tout le texte de la fenêtre, sans croire les horaires : buildLines le répartira d'après la voix et les pauses
    _whole(segs, t0, dur) {
      this.stats.spread++;
      const text = segs.map((s) => s.text.trim()).reduce((a, b) => a + (a && /[A-Za-z0-9.,!?]$/.test(a) && /^[A-Za-z0-9]/.test(b) ? " " : "") + b, "");
      return [{ t0, t1: t0 + dur, text }];
    }
  }

  // Part des paires de caractères de « a » présentes dans « b »
  function contained(a, b) {
    if (a.length < 2) return b.includes(a) ? 1 : 0;
    let hit = 0;
    for (let i = 0; i < a.length - 1; i++) if (b.includes(a.substr(i, 2))) hit++;
    return hit / (a.length - 1);
  }

  // ---------- Moteurs ----------
  // Whisper continue dans le style de ce qui précède : cette amorce l'incite à ponctuer et à garder les hésitations
  const PROMPT = "はい。えっと、今日は、何を話しましょうか？そうですね。では、始めましょう。";
  // Whisper local : renvoie des segments avec leurs horaires
  function localAsr(host, lang) {
    return async (pcm) => {
      const r = await host.run(W().LOCAL.normalize(pcm), { lang: lang || "ja", maxTokens: 400, timestamps: true, prompt: (lang || "ja") === "ja" ? PROMPT : "" });
      return { text: r.text, ms: r.ms, segs: (r.chunks || []).map((c) => ({ t0: c.timestamp[0], t1: c.timestamp[1], text: c.text })) };
    };
  }

  class ApiError extends Error { constructor(m, fatal) { super(m); this.fatal = !!fatal; } }
  // API compatible OpenAI. Seul « whisper-1 » donne des horaires ; pour les autres, ils sont déduits de la voix et des pauses.
  function apiAsr(cfg, lang) {
    const stamped = /^whisper/.test(cfg.model || "");
    let style = /^gpt-(live-)?transcribe/.test(cfg.model || "") ? "array" : "single";
    return async (pcm) => {
      const wav = W().encodeWav(pcm), t = Date.now();
      for (let attempt = 0; ; attempt++) {
        const fd = new FormData();
        fd.append("model", cfg.model); fd.append("file", wav, "audio.wav");
        if (style === "array") fd.append("languages[]", lang || "ja"); else fd.append("language", lang || "ja");
        if ((lang || "ja") === "ja") fd.append("prompt", PROMPT);
        if (stamped) { fd.append("response_format", "verbose_json"); fd.append("timestamp_granularities[]", "segment"); }
        let res;
        try { res = await fetch(cfg.url, { method: "POST", headers: { Authorization: "Bearer " + cfg.key }, body: fd, signal: AbortSignal.timeout(60000) }); } catch (e) {
          if (attempt < 2) { await new Promise((r) => setTimeout(r, 1500 * (attempt + 1))); continue; }
          throw new ApiError("connexion au service de transcription impossible (Internet ?).");
        }
        const raw = await res.text();
        if (res.ok) {
          let j = {};
          try { j = JSON.parse(raw); } catch { j = { text: raw }; }
          return { text: j.text || "", ms: Date.now() - t, segs: Array.isArray(j.segments) ? j.segments.map((s) => ({ t0: +s.start, t1: +s.end, text: s.text })) : null };
        }
        let d = raw;
        try { const j = JSON.parse(raw); d = (j.error && (j.error.message || j.error)) || raw; } catch {}
        d = String(d).replace(/\s+/g, " ").slice(0, 140);
        if (res.status === 400 && attempt < 1 && /language/i.test(d)) { style = style === "array" ? "single" : "array"; continue; }
        if ((res.status === 429 || res.status >= 500) && attempt < 3) { await new Promise((r) => setTimeout(r, 2000 * (attempt + 1))); continue; }
        if (res.status === 401) throw new ApiError("clé API refusée (401). Vérifie-la dans Réglages.", true);
        if (res.status === 429) throw new ApiError("limite de requêtes ou crédit épuisé (429) : " + d);
        throw new ApiError(`erreur ${res.status} : ${d}`, true);
      }
    };
  }

  // ---------- Décodage du fichier (MP3, M4A/AAC, Opus, WAV…) au fil de l'eau ----------
  // -> { duration, samples(t0) : itérable de { t, sr, data } }
  async function openAudio(blob, M) {
    const input = new M.Input({ source: new M.BlobSource(blob), formats: [M.MP3, M.MP4, M.QTFF, M.ADTS, M.OGG, M.WAVE, M.FLAC, M.WEBM, M.MATROSKA] });
    let track;
    try { track = await input.getPrimaryAudioTrack(); } catch (e) { throw new Error("ce fichier n'est pas un fichier audio lisible."); }
    if (!track) throw new Error("aucun son dans ce fichier.");
    if (!(await track.canDecode())) throw new Error("ce navigateur ne sait pas décoder ce format (" + ((await track.getCodec()) || "inconnu") + ").");
    const sink = new M.AudioSampleSink(track);
    return {
      input, track,
      async *samples(from) {
        for await (const s of sink.samples(Math.max(0, from || 0))) {
          try {
            const n = s.numberOfFrames, ch = s.numberOfChannels, mono = new Float32Array(n);
            s.copyTo(mono, { planeIndex: 0, format: "f32-planar" });
            if (ch > 1) {
              const r = new Float32Array(n);
              s.copyTo(r, { planeIndex: 1, format: "f32-planar" });
              for (let i = 0; i < n; i++) mono[i] = 0.5 * (mono[i] + r[i]);
            }
            yield { t: s.timestamp, sr: s.sampleRate, data: mono };
          } finally { s.close(); }
        }
      },
      close() { try { input.dispose(); } catch {} },
    };
  }

  const API = { PROMPT, EpisodeTranscriber, localAsr, apiAsr, openAudio, ApiError, contained };
  global.KotobaPodJob = API;
  if (typeof module !== "undefined" && module.exports) module.exports = API;
})(typeof self !== "undefined" ? self : globalThis);
