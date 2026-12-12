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

  // ---------- Accent de hauteur (pitch accent) ----------
  // n = numéro d'accent (more après laquelle le ton descend ; 0 = pas de chute). Renvoie le ton (haut/bas) de chaque more.
  function accent(reading, n) {
    const m = morae(reading);
    const M = m.length;
    const high = m.map((_, i) => (n === 1 ? i === 0 : i > 0 && (n === 0 || i < n)));
    const particleHigh = n === 0;
    let type, jp, fr;
    if (n === 0) { type = "heiban"; jp = "平板型"; fr = "plat : pas de chute, la particule reste haute"; }
    else if (n === 1) { type = "atamadaka"; jp = "頭高型"; fr = "tête haute : chute après la première more"; }
    else if (n >= M) { type = "odaka"; jp = "尾高型"; fr = "fin haute : chute sur la particule qui suit"; }
    else { type = "nakadaka"; jp = "中高型"; fr = `milieu haut : chute après la ${n}ᵉ more`; }
    return { morae: m, high, particleHigh, n, type, jp, fr, circled: circled(n) };
  }
  const circled = (n) => (n === 0 ? "⓪" : n <= 20 ? String.fromCodePoint(0x245f + n) : `(${n})`);

  // Dessin : une case par more (rouge = haut, bleu = bas), reliées par une ligne, ▼ là où le ton chute,
  // et une particule fantôme (« が ») pour distinguer 平板型 et 尾高型
  function accentSVG(reading, n, o) {
    const opt = Object.assign({ particle: true, scale: 1 }, o || {});
    const a = accent(reading, n);
    const W = 24, H = 22, STEP = 30, TOP = 12, LOW = 26;
    const cells = a.morae.map((k, i) => ({ k, hi: a.high[i] }));
    if (opt.particle) cells.push({ k: "が", hi: a.particleHigh, ghost: true });
    const x = (i) => 4 + i * STEP, y = (hi) => (hi ? TOP : TOP + LOW);
    const width = x(cells.length - 1) + W + 4, height = TOP + LOW + H + 4;
    const pts = cells.map((c, i) => `${x(i) + W / 2},${y(c.hi) + H / 2}`).join(" ");
    const esc = (t) => String(t).replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[ch]));
    let out = `<svg class="kpitch" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${Math.round(width * opt.scale)}" height="${Math.round(height * opt.scale)}" role="img" aria-label="${esc(a.jp + " " + a.circled)}">`;
    out += `<polyline points="${pts}" fill="none" stroke="#9f1239" stroke-width="2" stroke-linejoin="round"/>`;
    cells.forEach((c, i) => {
      const fill = c.ghost ? "none" : c.hi ? "#e05a5f" : "#3b82c4";
      const stroke = c.ghost ? (c.hi ? "#e05a5f" : "#3b82c4") : "none";
      out += `<rect x="${x(i)}" y="${y(c.hi)}" width="${W}" height="${H}" rx="6" fill="${fill}" stroke="${stroke}" stroke-width="1.5"${c.ghost ? ' stroke-dasharray="3 2"' : ""}/>`;
      out += `<text x="${x(i) + W / 2}" y="${y(c.hi) + H / 2 + 5}" text-anchor="middle" font-size="${c.k.length > 1 ? 11 : 14}" font-weight="700" font-family="Hiragino Sans, Noto Sans JP, Yu Gothic, Meiryo, sans-serif" fill="${c.ghost ? "#94a3b8" : "#fff"}">${esc(c.k)}</text>`;
    });
    if (a.n > 0) { // ▼ au-dessus de la dernière more haute
      const cx = x(a.n - 1) + W - 2;
      out += `<path d="M${cx - 5} 1 L${cx + 5} 1 L${cx} 8 Z" fill="#e05a5f"/>`;
    }
    return out + "</svg>";
  }

  // ---------- Ton accent à toi : la courbe de ta voix comparée à l'accent attendu de chaque mot ----------
  // Le japonais est rythmé par les mores (durées à peu près égales) : on répartit les mores de la phrase sur la partie
  // parlée de l'enregistrement, on prend la hauteur médiane de chacune, puis on compare chaque passage d'une more à la
  // suivante (monter, descendre) à ce que l'accent du dictionnaire prévoit. C'est une estimation, pas une mesure exacte.
  // curveObj : résultat de curve() ; lines : phrase analysée ; words : [{ word, reading, acc: [n…] }]
  function judgeAccent(curveObj, lines, words) {
    if (!curveObj || !curveObj.pts) return null;
    const T = tokenMorae(lines);
    const N = T.length;
    if (N < 2) return null;
    const pts = curveObj.pts;
    const level = [];
    for (let i = 0; i < N; i++) {
      const a = i / N, b = (i + 1) / N;
      const ys = [];
      pts.forEach((p) => { if (p && p.x >= a && p.x < b + (i === N - 1 ? 1e-9 : 0)) ys.push(p.y); });
      ys.sort((x, y) => x - y);
      level.push(ys.length >= 2 ? ys[ys.length >> 1] : null);
    }
    const voiced = level.filter((v) => v != null).length;
    if (voiced < N * 0.5) return { unreliable: true, words: [] };
    const toHira = (s) => String(s || "").replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));
    // mores de chaque mot de la phrase, dans l'ordre
    const byTok = new Map();
    T.forEach((m, i) => { if (!byTok.has(m.tok)) byTok.set(m.tok, []); byTok.get(m.tok).push(i); });
    const out = [];
    (lines || []).forEach((line, li) => (line || []).forEach((t, ti) => {
      const idx = byTok.get(li + ":" + ti);
      if (!idx || t.kind !== "word") return;
      const w = (words || []).find((x) => x.word === (t.base || t.text) && x.acc && x.acc.length);
      if (!w) return;
      const rd = toHira(w.reading);
      // forme conjuguée : l'accent du dictionnaire ne s'applique pas tel quel
      if (toHira(t.reading || t.text) !== rd || morae(rd).length !== idx.length) return;
      const next = idx[idx.length - 1] + 1 < N ? idx[idx.length - 1] + 1 : -1;
      let best = null;
      for (const n of w.acc) {
        const A = accent(rd, n);
        const steps = [];
        for (let j = 0; j + 1 < idx.length; j++) steps.push([idx[j], idx[j + 1], A.high[j], A.high[j + 1], j]);
        if (next >= 0) steps.push([idx[idx.length - 1], next, A.high[idx.length - 1], A.particleHigh, idx.length - 1]);
        let ok = 0, tot = 0;
        const issues = [];
        for (const [a, b, ha, hb, j] of steps) {
          if (level[a] == null || level[b] == null) continue;
          const d = level[b] - level[a];
          const k = A.morae[j];
          if (ha && !hb) { tot++; if (d < -0.7) ok++; else issues.push(`le ton devrait descendre après « ${k} »`); }
          else if (!ha && hb) { tot++; if (d > 0.7) ok++; else issues.push(`le ton devrait monter après « ${k} »`); }
          // deux mores au même ton : la voix bouge toujours un peu, on ne juge pas (trop de fausses alertes)
        }
        const r = { word: w.word, reading: rd, n, jp: A.jp, circled: A.circled, ok, tot, issues };
        if (!best || (tot && ok / tot > (best.tot ? best.ok / best.tot : -1))) best = r;
      }
      if (best && best.tot) out.push(best);
    }));
    const tot = out.reduce((s, w) => s + w.tot, 0), ok = out.reduce((s, w) => s + w.ok, 0);
    return { words: out, score: tot ? ok / tot : null, good: out.filter((w) => !w.issues.length).length };
  }

  const API = { resample, f0, clean, curve, morae, tokenMorae, align, compare, verdict, accent, accentSVG, judgeAccent };
  global.KotobaPitch = API;
  if (typeof module !== "undefined" && module.exports) module.exports = API;
})(typeof self !== "undefined" ? self : globalThis);
