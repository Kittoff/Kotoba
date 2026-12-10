// Coach de prononciation : intonation (fréquence fondamentale), découpage en mores et comparaison avec la phrase visée.
// Fonctions pures, utilisées par le document caché (ta voix), le script de page (la voix de la vidéo) et les tests Node.
(function (global) {
  // ---------- Son ----------
  // Rééchantillonnage simple (moyenne sur la fenêtre puis interpolation) : suffisant pour l'intonation
  function resample(x, from, to) {
    if (from === to) return Float32Array.from(x);
    const ratio = from / to, n = Math.floor(x.length / ratio), out = new Float32Array(n);
    const half = Math.max(0, Math.floor(ratio / 2));
    for (let i = 0; i < n; i++) {
      const c = i * ratio, a = Math.max(0, Math.floor(c) - half), b = Math.min(x.length - 1, Math.floor(c) + half);
      let s = 0;
      for (let k = a; k <= b; k++) s += x[k];
      out[i] = s / (b - a + 1);
    }
    return out;
  }

  // Fréquence fondamentale par l'algorithme YIN, une valeur toutes les 10 ms (0 = pas de voix)
  function f0(x, sr, o) {
    const opt = Object.assign({ min: 65, max: 500, thr: 0.15, gate: 0.012 }, o || {});
    const SR = 16000;
    const s = sr === SR ? x : resample(x, sr, SR);
    const hop = SR / 100, W = 512, tMin = Math.floor(SR / opt.max), tMax = Math.min(W - 1, Math.ceil(SR / opt.min));
    let peak = 0;
    for (let i = 0; i < s.length; i++) { const a = Math.abs(s[i]); if (a > peak) peak = a; }
    const gate = Math.max(1e-4, opt.gate * peak * 4); // seuil relatif : marche pour une voix douce comme forte
    const out = [];
    const d = new Float32Array(tMax + 1);
    for (let start = 0; start + W + tMax < s.length; start += hop) {
      let e = 0;
      for (let i = 0; i < W; i++) e += s[start + i] * s[start + i];
      if (Math.sqrt(e / W) < gate) { out.push(0); continue; }
      for (let t = 1; t <= tMax; t++) {
        let acc = 0;
        for (let i = 0; i < W; i++) { const v = s[start + i] - s[start + i + t]; acc += v * v; }
        d[t] = acc;
      }
      // différence normalisée cumulée
      let run = 0, tau = -1;
      d[0] = 1;
      for (let t = 1; t <= tMax; t++) { run += d[t]; d[t] = run ? (d[t] * t) / run : 1; }
      for (let t = tMin; t <= tMax; t++) {
        if (d[t] < opt.thr) { while (t + 1 <= tMax && d[t + 1] < d[t]) t++; tau = t; break; }
      }
      if (tau < 0) { out.push(0); continue; }
      // interpolation parabolique autour du minimum
      const a = d[tau - 1] ?? d[tau], b = d[tau], c = d[tau + 1] ?? d[tau];
      const den = a + c - 2 * b, shift = den ? (a - c) / (2 * den) : 0;
      out.push(SR / (tau + Math.max(-1, Math.min(1, shift))));
    }
    return clean(out);
  }

  // Lissage : médiane sur 5 trames, correction des sauts d'octave, suppression des îlots de voix trop courts
  function clean(p) {
    const n = p.length, out = p.slice();
    for (let i = 0; i < n; i++) {
      if (!p[i]) continue;
      const w = [];
      for (let k = Math.max(0, i - 2); k <= Math.min(n - 1, i + 2); k++) if (p[k]) w.push(p[k]);
      w.sort((a, b) => a - b);
      const med = w[w.length >> 1];
      let v = p[i];
      if (v > med * 1.8) v /= 2; else if (v < med / 1.8) v *= 2;
      out[i] = v;
    }
    for (let i = 0; i < n; ) {
      if (!out[i]) { i++; continue; }
      let j = i;
      while (j < n && out[j]) j++;
      if (j - i < 4) for (let k = i; k < j; k++) out[k] = 0;
      i = j;
    }
    return out;
  }

  // Courbe comparable entre deux voix : demi-tons autour de la médiane du locuteur, temps ramené de 0 à 1 sur la partie parlée
  function curve(p) {
    const voiced = [];
    p.forEach((v, i) => { if (v) voiced.push(i); });
    if (voiced.length < 6) return null;
    const first = voiced[0], last = voiced[voiced.length - 1];
    const sorted = voiced.map((i) => p[i]).sort((a, b) => a - b);
    const med = sorted[sorted.length >> 1];
    const pts = [];
    for (let i = first; i <= last; i++) pts.push(p[i] ? { x: (i - first) / Math.max(1, last - first), y: 12 * Math.log2(p[i] / med) } : null);
    return { pts, dur: (last - first + 1) / 100, median: Math.round(med) };
  }

  // ---------- Mores et comparaison ----------
  const SMALL = "ゃゅょぁぃぅぇぉゎ";
  const toHira = (s) => String(s || "").replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));
  function morae(reading) {
    const out = [];
    for (const c of toHira(reading)) {
      if (!/[ぁ-ゖー]/.test(c)) continue;
      if (SMALL.includes(c) && out.length && out[out.length - 1] !== "っ" && out[out.length - 1] !== "ー") out[out.length - 1] += c;
      else out.push(c);
    }
    return out;
  }
  // Graphies différentes d'un même son (la reconnaissance vocale écrit parfois わ pour la particule は, etc.)
  const SAME = { づ: "ず", ぢ: "じ", を: "お", ゐ: "い", ゑ: "え" };
  const norm = (m) => SAME[m] || m;
  function sameMora(a, b, ctx) {
    if (norm(a) === norm(b)) return true;
    if (ctx && ctx.particle && ((a === "は" && b === "わ") || (a === "へ" && b === "え"))) return true;
    return false;
  }

  // Lecture d'une liste de mots analysés -> [{ m, tok, particle }] (une entrée par more)
  function tokenMorae(lines) {
    const out = [];
    (lines || []).forEach((line, li) => (line || []).forEach((t, ti) => {
      if (t.kind === "punct") return;
      const r = t.reading || (/^[ぁ-ゖァ-ヶー]+$/.test(t.text || "") ? t.text : "");
      for (const m of morae(r)) out.push({ m, tok: li + ":" + ti, particle: t.pos === "助詞" });
    }));
    return out;
  }

  // Alignement (distance d'édition) entre la phrase visée et ce que la reconnaissance a entendu
  // -> { ops: [{ m, op: "ok"|"sub"|"del", got }], ins, score (0..1), heard }
  function align(target, heard) {
    const T = target, H = heard, n = T.length, m = H.length;
    const D = Array.from({ length: n + 1 }, () => new Int32Array(m + 1));
    for (let i = 0; i <= n; i++) D[i][0] = i;
    for (let j = 0; j <= m; j++) D[0][j] = j;
    for (let i = 1; i <= n; i++) for (let j = 1; j <= m; j++) {
      const c = sameMora(T[i - 1].m, H[j - 1], T[i - 1]) ? 0 : 1;
      D[i][j] = Math.min(D[i - 1][j - 1] + c, D[i - 1][j] + 1, D[i][j - 1] + 1);
    }
    const ops = new Array(n);
    let i = n, j = m, ins = 0;
    while (i > 0 || j > 0) {
      if (i > 0 && j > 0 && D[i][j] === D[i - 1][j - 1] + (sameMora(T[i - 1].m, H[j - 1], T[i - 1]) ? 0 : 1)) {
        const ok = sameMora(T[i - 1].m, H[j - 1], T[i - 1]);
        ops[i - 1] = Object.assign({}, T[i - 1], { op: ok ? "ok" : "sub", got: H[j - 1] });
        i--; j--;
      } else if (i > 0 && D[i][j] === D[i - 1][j] + 1) {
        ops[i - 1] = Object.assign({}, T[i - 1], { op: "del" });
        i--;
      } else { ins++; j--; }
    }
    const bad = ops.filter((o) => o.op !== "ok").length;
    const score = n ? Math.max(0, Math.min(1, 1 - (bad + 0.5 * ins) / n)) : 0;
    return { ops, ins, score };
  }

  // Phrase visée et texte entendu, tous deux analysés -> résultat complet, avec l'état de chaque mot de la phrase visée
  function compare(targetLines, heardLines) {
    const T = tokenMorae(targetLines);
    const H = tokenMorae(heardLines).map((x) => x.m);
    const r = align(T, H);
    const tokens = {};
    for (const o of r.ops) {
      const s = tokens[o.tok] || (tokens[o.tok] = { ok: 0, n: 0 });
      s.n++;
      if (o.op === "ok") s.ok++;
    }
    for (const k of Object.keys(tokens)) { const s = tokens[k]; s.state = s.ok === s.n ? "ok" : s.ok === 0 ? "miss" : "part"; }
    return Object.assign(r, { tokens, total: T.length });
  }

  function verdict(score) {
    if (score >= 0.92) return "Excellent !";
    if (score >= 0.78) return "Très bien";
    if (score >= 0.55) return "Pas mal, encore un essai ?";
    return "À retravailler : écoute l'original et recommence";
  }

  const API = { resample, f0, clean, curve, morae, tokenMorae, align, compare, verdict };
  global.KotobaPitch = API;
  if (typeof module !== "undefined" && module.exports) module.exports = API;
})(typeof self !== "undefined" ? self : globalThis);
