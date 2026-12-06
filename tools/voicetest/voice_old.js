// Isolation de la voix avant la reconnaissance vocale (48 kHz).
// 1. Extraction du centre : les dialogues sont mixés au centre de la stéréo, la musique et
//    l'ambiance sur les côtés. Analyse fréquentielle (STFT) : on garde les fréquences où
//    gauche et droite sont identiques, on atténue les autres.
// 2. RNNoise : réseau de neurones de suppression du bruit (trames de 480 échantillons),
//    qui donne aussi une probabilité de présence de voix.
// 3. Porte : quand il n'y a pas de voix, on baisse fortement le niveau pour que la
//    reconnaissance ne « devine » pas des mots dans la musique.
(function (global) {
  const N = 1024, HOP = 512;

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
      this.lr = new Float64Array(N); this.li = new Float64Array(N);
      this.rr = new Float64Array(N); this.ri = new Float64Array(N);
      this.fill = 0;
      this.out = [];
      this.power = 1;
      this.floor = 0.1;
      this.smooth = 0.7;
      this.Pc = new Float64Array(N / 2 + 1);
      this.Pm = new Float64Array(N / 2 + 1);
    }
    // Ajoute des échantillons, renvoie les échantillons traités disponibles (retard de N)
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
      const { lr, li, rr, ri, win, mask } = this;
      for (let i = 0; i < N; i++) { lr[i] = this.inL[i] * win[i]; li[i] = 0; rr[i] = this.inR[i] * win[i]; ri[i] = 0; }
      this.fft(lr, li, false);
      this.fft(rr, ri, false);
      const p = this.power, fl = this.floor, a = this.smooth;
      const Pc = this.Pc, Pm = this.Pm;
      for (let k = 0; k <= N / 2; k++) {
        const mr0 = 0.5 * (lr[k] + rr[k]), mi0 = 0.5 * (li[k] + ri[k]);
        // puissance commune aux deux canaux (le centre) et puissance du mélange, lissées dans le temps
        const cross = lr[k] * rr[k] + li[k] * ri[k];
        Pc[k] = a * Pc[k] + (1 - a) * Math.max(0, cross);
        Pm[k] = a * Pm[k] + (1 - a) * (mr0 * mr0 + mi0 * mi0);
        const ratio = Pm[k] > 1e-12 ? Math.min(1, Pc[k] / Pm[k]) : 1;
        mask[k] = Math.max(fl, Math.pow(ratio, p));
        const mr = mr0 * mask[k], mi = mi0 * mask[k];
        lr[k] = mr; li[k] = mi;
        if (k > 0 && k < N / 2) { lr[N - k] = mr; li[N - k] = -mi; }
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
    constructor({ denoiser = null, center = true, gate = true, power = 1, floor = 0.1, smooth = 0.7 } = {}) {
      this.center = center ? new CenterExtractor() : null;
      if (this.center) Object.assign(this.center, { power, floor, smooth });
      this.denoiser = denoiser;
      this.gate = gate;
      this.frame = new Float32Array(480);
      this.fpos = 0;
      this.queue = [];      // blocs de sortie prêts
      this.queued = 0;
      this.vad = 0;
      this.gain = 1;
      this.lastVad = 0;
    }
    _emit(block) { this.queue.push(block); this.queued += block.length; }
    _afterCenter(mono) {
      if (!this.denoiser) { this._emit(Float32Array.from(mono)); return; }
      let i = 0;
      while (i < mono.length) {
        const take = Math.min(480 - this.fpos, mono.length - i);
        for (let j = 0; j < take; j++) this.frame[this.fpos + j] = mono[i + j] * 32768;
        this.fpos += take; i += take;
        if (this.fpos === 480) {
          const p = this.denoiser.processFrame(this.frame);
          this.lastVad = p;
          // probabilité de voix lissée : monte vite, redescend lentement (~0,3 s)
          this.vad = p > this.vad ? 0.6 * this.vad + 0.4 * p : 0.93 * this.vad + 0.07 * p;
          const target = !this.gate ? 1 : this.vad > 0.45 ? 1 : this.vad > 0.2 ? 0.5 : 0.12;
          const out = new Float32Array(480);
          for (let j = 0; j < 480; j++) {
            this.gain += (target - this.gain) * 0.004;
            out[j] = (this.frame[j] / 32768) * this.gain;
          }
          this._emit(out);
          this.fpos = 0;
        }
      }
    }
    // Traite un bloc stéréo ; écrit le même nombre d'échantillons mono dans out (silence au début)
    process(L, R, out) {
      if (this.center) this.center.push(L, R, (m) => this._afterCenter(m));
      else {
        const m = new Float32Array(L.length);
        for (let i = 0; i < L.length; i++) m[i] = 0.5 * (L[i] + R[i]);
        this._afterCenter(m);
      }
      let w = 0;
      if (this.queued < out.length) { out.fill(0); return; } // amorçage
      while (w < out.length) {
        const b = this.queue[0];
        const take = Math.min(b.length, out.length - w);
        out.set(b.subarray(0, take), w);
        w += take;
        if (take === b.length) this.queue.shift(); else this.queue[0] = b.subarray(take);
        this.queued -= take;
      }
    }
  }

  global.KotobaVoice = { VoiceIsolator, CenterExtractor };
})(typeof self !== "undefined" ? self : globalThis);
