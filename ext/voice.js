// Isolation de la voix avant la reconnaissance vocale (48 kHz).
//
// Principe : on retire du bruit sans abîmer la voix. Un traitement trop fort rend la parole
// « robotique » (artefacts du réseau de neurones et du masque) ou « coupée » (porte trop
// nerveuse), et une reconnaissance vocale moderne s'en sort moins bien qu'avec un peu de bruit.
// Trois étages, tous réglables (voir PRESETS) :
// 1. Centre de la stéréo (optionnel) : les dialogues sont mixés au centre, la musique et
//    l'ambiance sur les côtés. Masque doux, lissé dans le temps et en fréquence.
// 2. RNNoise : réseau de neurones de suppression du bruit (trames de 480 échantillons),
//    qui donne aussi une probabilité de présence de voix. Le résultat est mélangé avec le son
//    d'origine (wet/dry) : un peu de son brut rend le timbre naturel.
// 3. Porte douce : elle ne fait que baisser le niveau (jamais jusqu'au silence) quand il n'y a
//    pas de voix. Elle regarde en avance (60 ms) et reste ouverte après la voix (250 ms), pour
//    ne couper ni le début ni la fin des mots.
(function (global) {
  const N = 1024, HOP = 512;
  const RN_DELAY = 960; // retard de RNNoise mesuré (2 trames de 480)

  // Réglages prêts à l'emploi (choisis par mesure sur de la vraie parole avec musique, bruit,
  // voix de fond et réverbération : voir tools/voicetest)
  const PRESETS = {
    // Aucun traitement du son (on garde seulement la détection de voix, pour Whisper)
    off: { center: false, wet: 0, gate: false },
    // Douce : voix presque intacte, le gros du bruit en moins
    doux: { center: true, centerPower: 0.5, centerFloor: 0.6, wet: 0.85, gate: true, gateFloor: 0.3 },
    // Forte : retire davantage de bruit, au prix d'un timbre un peu plus artificiel
    fort: { center: true, centerPower: 0.5, centerFloor: 0.35, wet: 0.9, gate: true, gateFloor: 0.2 },
  };

  // FFT complexe radix 2, en place
  function makeFFT(n) {
    const rev = new Uint32Array(n);
    const bits = Math.log2(n);
    for (let i = 0; i < n; i++) {
      let r = 0;
      for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
      rev[i] = r;
    }
    const cos = new Float64Array(n / 2), sin = new Float64Array(n / 2);
    for (let i = 0; i < n / 2; i++) { cos[i] = Math.cos((2 * Math.PI * i) / n); sin[i] = Math.sin((2 * Math.PI * i) / n); }
    return function fft(re, im, inverse) {
      for (let i = 0; i < n; i++) {
        const j = rev[i];
        if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
      }
      for (let size = 2; size <= n; size <<= 1) {
        const half = size >> 1, step = n / size;
        for (let i = 0; i < n; i += size) {
          for (let j = 0, k = 0; j < half; j++, k += step) {
            const wr = cos[k], wi = inverse ? sin[k] : -sin[k];
            const a = i + j, b = a + half;
            const tr = re[b] * wr - im[b] * wi, ti = re[b] * wi + im[b] * wr;
            re[b] = re[a] - tr; im[b] = im[a] - ti;
            re[a] += tr; im[a] += ti;
          }
        }
      }
      if (inverse) for (let i = 0; i < n; i++) { re[i] /= n; im[i] /= n; }
    };
  }

  class CenterExtractor {
    constructor() {
      this.fft = makeFFT(N);
      this.win = new Float32Array(N);
      for (let i = 0; i < N; i++) this.win[i] = Math.sqrt(0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N)); // racine de Hann : reconstruction parfaite à 50 %
      this.inL = new Float32Array(N); this.inR = new Float32Array(N);
      this.ola = new Float32Array(N);
      this.mask = new Float32Array(N / 2 + 1).fill(1);
      this.raw = new Float32Array(N / 2 + 1).fill(1);
      this.lr = new Float64Array(N); this.li = new Float64Array(N);
      this.rr = new Float64Array(N); this.ri = new Float64Array(N);
      this.fill = 0;
      this.power = 0.5;
      this.floor = 0.3;
      this.smooth = 0.8;
      this.Pc = new Float64Array(N / 2 + 1);
      this.Pm = new Float64Array(N / 2 + 1);
    }
    // Ajoute des échantillons ; sink reçoit les blocs traités (retard de N)
    push(L, R, sink) {
      let i = 0;
      while (i < L.length) {
        const take = Math.min(N - this.fill, L.length - i);
        this.inL.set(L.subarray(i, i + take), this.fill);
        this.inR.set(R.subarray(i, i + take), this.fill);
        this.fill += take; i += take;
        if (this.fill === N) {
          this.frame(sink);
          this.inL.copyWithin(0, HOP); this.inR.copyWithin(0, HOP);
          this.fill = N - HOP;
        }
      }
    }
    frame(sink) {
      const { lr, li, rr, ri, win, mask, raw } = this;
      for (let i = 0; i < N; i++) { lr[i] = this.inL[i] * win[i]; li[i] = 0; rr[i] = this.inR[i] * win[i]; ri[i] = 0; }
      this.fft(lr, li, false);
      this.fft(rr, ri, false);
      const p = this.power, fl = this.floor, a = this.smooth;
      const Pc = this.Pc, Pm = this.Pm, K = N / 2;
      for (let k = 0; k <= K; k++) {
        const mr0 = 0.5 * (lr[k] + rr[k]), mi0 = 0.5 * (li[k] + ri[k]);
        // puissance commune aux deux canaux (le centre) et puissance du mélange, lissées dans le temps
        const cross = lr[k] * rr[k] + li[k] * ri[k];
        Pc[k] = a * Pc[k] + (1 - a) * Math.max(0, cross);
        Pm[k] = a * Pm[k] + (1 - a) * (mr0 * mr0 + mi0 * mi0);
        const ratio = Pm[k] > 1e-12 ? Math.min(1, Pc[k] / Pm[k]) : 1;
        raw[k] = Math.pow(ratio, p);
      }
      // lissage en fréquence (7 points) : supprime le « glouglou » des masques trop irréguliers
      for (let k = 0; k <= K; k++) {
        let s = 0, c = 0;
        for (let d = -3; d <= 3; d++) { const j = k + d; if (j >= 0 && j <= K) { s += raw[j]; c++; } }
        mask[k] = Math.max(fl, s / c);
      }
      for (let k = 0; k <= K; k++) {
        const mr0 = 0.5 * (lr[k] + rr[k]), mi0 = 0.5 * (li[k] + ri[k]);
        const mr = mr0 * mask[k], mi = mi0 * mask[k];
        lr[k] = mr; li[k] = mi;
        if (k > 0 && k < K) { lr[N - k] = mr; li[N - k] = -mi; }
      }
      this.fft(lr, li, true);
      const ola = this.ola;
      for (let i = 0; i < N; i++) ola[i] += lr[i] * win[i];
      sink(ola.subarray(0, HOP));
      ola.copyWithin(0, HOP);
      ola.fill(0, N - HOP);
    }
  }

  class VoiceIsolator {
    // denoiser : objet RNNoise ({ processFrame(Float32Array(480)) → probabilité de voix }) ou null
    constructor(o = {}) {
      const c = Object.assign({
        denoiser: null, center: false, centerPower: 0.5, centerFloor: 0.3, centerSmooth: 0.8,
        wet: 0.7, gate: true, gateFloor: 0.35, vadLo: 0.08, vadHi: 0.35,
        lookFrames: 4, holdFrames: 25, attackMs: 3, releaseMs: 120, sampleRate: 48000,
      }, o);
      this.c = c;
      this.center = c.center ? new CenterExtractor() : null;
      if (this.center) Object.assign(this.center, { power: c.centerPower, floor: c.centerFloor, smooth: c.centerSmooth });
      this.denoiser = c.denoiser;
      this.gate = !!c.gate && !!c.denoiser;
      this.frame = new Float32Array(480);
      this.dry = new Float32Array(480);
      this.dryQ = [new Float32Array(480), new Float32Array(480)]; // son brut retardé comme RNNoise
      this.fpos = 0;
      this.pend = [];       // trames traitées en attente (regard en avance de la porte)
      this.vh = [];         // historique de la probabilité de voix
      this.vhBase = 0;      // indice absolu de la première valeur de vh
      this.t = 0;
      this.queue = [];      // blocs de sortie prêts
      this.queued = 0;
      this.primed = false;
      this.underruns = 0;
      this.vad = 0;         // probabilité de voix lissée (affichage)
      this.gain = this.gate ? c.gateFloor : 1;
      this.aA = 1 - Math.exp(-1 / (c.attackMs * 1e-3 * c.sampleRate));
      this.aR = 1 - Math.exp(-1 / (c.releaseMs * 1e-3 * c.sampleRate));
    }
    _emit(block) { this.queue.push(block); this.queued += block.length; }
    _afterCenter(mono) {
      if (!this.denoiser) { this._emit(Float32Array.from(mono)); return; }
      let i = 0;
      while (i < mono.length) {
        const take = Math.min(480 - this.fpos, mono.length - i);
        for (let j = 0; j < take; j++) this.frame[this.fpos + j] = mono[i + j] * 32768;
        this.fpos += take; i += take;
        if (this.fpos === 480) { this._frame(); this.fpos = 0; }
      }
    }
    _frame() {
      const c = this.c, fr = this.frame, dry = this.dry;
      for (let j = 0; j < 480; j++) dry[j] = fr[j] / 32768;
      const p = this.denoiser.processFrame(fr);
      this.vad = p > this.vad ? 0.6 * this.vad + 0.4 * p : 0.93 * this.vad + 0.07 * p;
      this.vh.push(p);
      // son brut retardé de 2 trames pour rester aligné sur la sortie de RNNoise
      this.dryQ.push(Float32Array.from(dry));
      const dd = this.dryQ.shift();
      const w = c.wet, mix = new Float32Array(480);
      for (let j = 0; j < 480; j++) mix[j] = w * (fr[j] / 32768) + (1 - w) * dd[j];
      this.pend.push(mix);
      const t = this.t++;
      if (this.pend.length <= c.lookFrames) return;
      const a = this.pend.shift();           // trame émise maintenant
      // la trame émise correspond au son d'il y a (lookFrames + 2) trames
      const i0 = t - c.lookFrames - RN_DELAY / 480;
      const base = this.vhBase, vh = this.vh;
      const keep = c.holdFrames + c.lookFrames + 8;
      let out = a;
      if (this.gate) {
        // on regarde la voix de la fin du « maintien » jusqu'à la trame la plus récente
        let vmax = 0;
        for (let k = Math.max(base, i0 - c.holdFrames); k <= t; k++) { const v = vh[k - base]; if (v > vmax) vmax = v; }
        const x = Math.min(1, Math.max(0, (vmax - c.vadLo) / (c.vadHi - c.vadLo)));
        const target = c.gateFloor + (1 - c.gateFloor) * (x * x * (3 - 2 * x));
        out = new Float32Array(480);
        let g = this.gain;
        for (let j = 0; j < 480; j++) {
          g += (target - g) * (target > g ? this.aA : this.aR);
          out[j] = a[j] * g;
        }
        this.gain = g;
      }
      if (vh.length > keep * 4) { const cut = vh.length - keep; vh.splice(0, cut); this.vhBase += cut; }
      this._emit(out);
      // pour la découpe en phrases : la trame et la probabilité de voix qui lui correspond
      if (this.onFrame) this.onFrame(out, i0 >= base ? vh[i0 - base] : 0);
    }
    // Traite un bloc stéréo ; écrit le même nombre d'échantillons mono dans out
    process(L, R, out) {
      if (this.center) this.center.push(L, R, (m) => this._afterCenter(m));
      else {
        const m = new Float32Array(L.length);
        for (let i = 0; i < L.length; i++) m[i] = 0.5 * (L[i] + R[i]);
        this._afterCenter(m);
      }
      // amorçage : on attend un peu d'avance pour ne jamais manquer de son ensuite
      if (!this.primed) {
        if (this.queued < out.length + 480) { out.fill(0); return; }
        this.primed = true;
      }
      let w = 0;
      while (w < out.length && this.queue.length) {
        const b = this.queue[0];
        const take = Math.min(b.length, out.length - w);
        out.set(b.subarray(0, take), w);
        w += take;
        if (take === b.length) this.queue.shift(); else this.queue[0] = b.subarray(take);
        this.queued -= take;
      }
      if (w < out.length) { out.fill(0, w); this.underruns++; }
    }
  }

  global.KotobaVoice = { VoiceIsolator, CenterExtractor, PRESETS };
})(typeof self !== "undefined" ? self : globalThis);
