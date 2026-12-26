// Podcasts : du lien Spotify au texte horodaté. Fonctions pures (testables sans navigateur, voir test/podcast_e2e.py).
//
// Un lien Spotify ne donne accès ni au son ni au texte. On s'en sert pour savoir de quel épisode il s'agit (titre, émission,
// durée, date), puis on retrouve ce même épisode dans le flux public du podcast (RSS), celui que lisent toutes les
// applications de podcasts. Rien n'est extrait des serveurs audio de Spotify.
(function (global) {
  // ---------- Liens ----------
  const SPOTIFY_KINDS = "episode|show|track|album|playlist|artist";
  function parseLink(text) {
    const s = String(text || "").trim();
    let m = s.match(new RegExp(`https?://(?:open|play)\\.spotify\\.com/(?:intl-[a-zA-Z-]+/)?(?:embed(?:-podcast)?/)?(${SPOTIFY_KINDS})/([A-Za-z0-9]{22})(\\S*)`));
    if (!m) m = s.match(new RegExp(`spotify:(${SPOTIFY_KINDS}):([A-Za-z0-9]{22})()`));
    if (m) {
      const t = (m[3] || "").match(/[?&]t=(\d+)/);
      return { kind: m[1], id: m[2], url: `https://open.spotify.com/${m[1]}/${m[2]}`, t: t ? +t[1] : 0 };
    }
    m = s.match(/https?:\/\/(?:spotify\.link|spotify\.app\.link|spoti\.fi)\/[^\s]+/);
    if (m) return { kind: "short", url: m[0] };
    m = s.match(/https?:\/\/podcasts\.apple\.com\/\S*?\/id(\d+)(\S*)/) || s.match(/https?:\/\/podcasts\.apple\.com\/\S*?id(\d+)(\S*)/);
    if (m) {
      const cc = (s.match(/podcasts\.apple\.com\/([a-z]{2})\//) || [])[1] || "";
      return { kind: "apple", id: m[1], ep: (m[2].match(/[?&]i=(\d+)/) || [])[1] || "", country: cc, url: s.match(/https?:\/\/\S+/)[0] };
    }
    m = s.match(/https?:\/\/[^\s]+/);
    if (!m) return null;
    try {
      const u = new URL(m[0]);
      if (/\.(mp3|m4a|m4b|aac|ogg|oga|opus|wav|flac)$/i.test(u.pathname)) return { kind: "audio", url: u.href };
      return { kind: "feed", url: u.href };
    } catch { return null; }
  }

  // ---------- Ce que Spotify dit de l'épisode ----------
  // Page d'intégration publique (open.spotify.com/embed/…) : données JSON de la carte affichée sur les blogs
  function parseEmbed(html, id) {
    const m = String(html || "").match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
    if (!m) return null;
    let d;
    try { d = JSON.parse(m[1]); } catch { return null; }
    const ok = (x) => x && typeof x === "object" && typeof x.uri === "string" && /^spotify:episode:/.test(x.uri) && (x.title || x.name);
    let e = d?.props?.pageProps?.state?.data?.entity;
    if (!ok(e)) {
      // structure différente : on cherche l'épisode où qu'il soit dans les données
      e = null;
      const stack = [[d, 0]];
      while (stack.length && !e) {
        const [o, n] = stack.pop();
        if (ok(o) && (!id || o.uri.endsWith(id))) { e = o; break; }
        if (n < 9 && o && typeof o === "object") for (const v of Object.values(o)) if (v && typeof v === "object") stack.push([v, n + 1]);
      }
    }
    if (!e) return null;
    const imgs = e.relatedEntityCoverArt || e.visualIdentity?.image || [];
    const img = [...imgs].filter((i) => i && i.url).sort((a, b) => Math.abs((a.maxWidth || 300) - 300) - Math.abs((b.maxWidth || 300) - 300))[0];
    const date = Date.parse(e.releaseDate?.isoString || e.releaseDate || "");
    return {
      sp: e.uri.split(":")[2], title: e.title || e.name, show: e.subtitle || "",
      showSp: /^spotify:show:/.test(e.relatedEntityUri || "") ? e.relatedEntityUri.split(":")[2] : "",
      date: isNaN(date) ? 0 : date, dur: e.duration ? e.duration / 1000 : 0, cover: img ? img.url : "",
    };
  }

  // ---------- Comparaison de titres ----------
  const norm = (s) => String(s || "").normalize("NFKC").toLowerCase().replace(/[\p{P}\p{S}\s]/gu, "");
  // 0 à 1 : part des paires de caractères communes (indice de Dice)
  function sim(a, b) {
    a = norm(a); b = norm(b);
    if (!a || !b) return 0;
    if (a === b) return 1;
    if (a.length < 2 || b.length < 2) return 0;
    const g = new Map();
    for (let i = 0; i < a.length - 1; i++) { const k = a.substr(i, 2); g.set(k, (g.get(k) || 0) + 1); }
    let hit = 0;
    for (let i = 0; i < b.length - 1; i++) { const k = b.substr(i, 2), n = g.get(k) || 0; if (n) { hit++; g.set(k, n - 1); } }
    const d = (2 * hit) / (a.length + b.length - 2);
    const [s, l] = a.length < b.length ? [a, b] : [b, a];
    return s.length >= 6 && l.includes(s) ? Math.max(d, 0.6 + 0.35 * (s.length / l.length)) : d;
  }

  // Émissions renvoyées par l'annuaire d'Apple, de la plus ressemblante à la moins ressemblante
  function rankShows(results, name) {
    return (results || []).filter((r) => r && r.feedUrl)
      .map((r) => ({ feed: r.feedUrl, title: r.collectionName || r.trackName || "", s: sim(r.collectionName || r.trackName, name) }))
      .filter((r) => r.s >= 0.45).sort((a, b) => b.s - a.s)
      .filter((r, i, l) => l.findIndex((x) => x.feed === r.feed) === i).slice(0, 5);
  }

  // L'épisode cherché dans la liste du flux. Le titre compte d'abord, la durée et la date de sortie confirment.
  function matchEpisode(items, ep) {
    let best = null;
    for (const it of items || []) {
      const s = sim(it.title, ep.title);
      let bonus = 0, sure = 0;
      if (ep.dur && it.dur) {
        const d = Math.abs(ep.dur - it.dur);
        if (d <= 3) { bonus += 0.3; sure++; } else if (d <= 20) bonus += 0.15; else if (d > 240) bonus -= 0.15; // l'écart vient souvent de publicités insérées
      }
      if (ep.date && it.date) {
        const d = Math.abs(ep.date - it.date) / 3600000;
        if (d <= 1.5) { bonus += 0.3; sure++; } else if (d <= 36) bonus += 0.15; else if (d > 24 * 20) bonus -= 0.1;
      }
      const ok = s >= 0.88 || (s >= 0.45 && bonus >= 0.3) || (sure === 2 && s >= 0.1);
      const score = s + bonus;
      if (ok && (!best || score > best.score)) best = { item: it, score, s };
    }
    return best;
  }

  // ---------- Flux RSS ----------
  function parseDuration(t) {
    const s = String(t || "").trim();
    if (/^\d+(\.\d+)?$/.test(s)) return +s;
    const p = s.split(":").map(Number);
    if (p.length < 2 || p.some(isNaN)) return 0;
    return p.reduce((a, x) => a * 60 + x, 0);
  }
  function parseFeed(xml, Parser) {
    const P = new (Parser || global.DOMParser)();
    const src = String(xml || "").replace(/^\s*﻿?\s*/, "");
    let doc = P.parseFromString(src, "text/xml");
    if (doc.getElementsByTagName("parsererror").length) {
      // Flux mal formés courants : « & » non échappé, caractères de contrôle
      doc = P.parseFromString(src.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").replace(/&(?!(?:#\d+|#x[\da-f]+|[a-z][a-z0-9]*);)/gi, "&amp;").replace(/&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[\da-f]+);)([a-z][a-z0-9]*);/gi, " "), "text/xml");
      if (doc.getElementsByTagName("parsererror").length) return null;
    }
    const chan = doc.getElementsByTagName("channel")[0];
    if (!chan) return null;
    const kids = (el, name) => [...el.children].filter((c) => c.nodeName.toLowerCase() === name);
    const txt = (el, ...names) => { for (const n of names) { const c = kids(el, n)[0]; if (c && c.textContent.trim()) return c.textContent.trim(); } return ""; };
    const image = (el) => { const i = kids(el, "itunes:image")[0]; if (i && i.getAttribute("href")) return i.getAttribute("href"); const g = kids(el, "image")[0]; return g ? txt(g, "url") : ""; };
    const cover = image(chan);
    const items = [];
    for (const it of kids(chan, "item")) {
      let enc = kids(it, "enclosure").find((e) => /^audio\//i.test(e.getAttribute("type") || "") || /\.(mp3|m4a|aac|ogg|opus)(\?|$)/i.test(e.getAttribute("url") || ""));
      if (!enc) enc = kids(it, "media:content").find((e) => /^audio\//i.test(e.getAttribute("type") || ""));
      const url = enc && enc.getAttribute("url");
      if (!url) continue;
      const date = Date.parse(txt(it, "pubdate", "dc:date"));
      items.push({
        guid: txt(it, "guid") || url, title: txt(it, "title", "itunes:title"), audio: url,
        type: enc.getAttribute("type") || "", size: +(enc.getAttribute("length") || enc.getAttribute("fileSize")) || 0,
        dur: parseDuration(txt(it, "itunes:duration")), date: isNaN(date) ? 0 : date, cover: image(it) || cover,
        texts: kids(it, "podcast:transcript").map((e) => ({ url: e.getAttribute("url") || "", type: (e.getAttribute("type") || "").toLowerCase(), lang: (e.getAttribute("language") || "").toLowerCase() })).filter((t) => t.url),
      });
    }
    return { title: txt(chan, "title"), author: txt(chan, "itunes:author", "author"), cover, lang: txt(chan, "language").toLowerCase(), items };
  }

  // Transcription fournie par le podcast : la version japonaise dans un format horodaté (VTT, SRT ou JSON)
  function pickTranscript(texts, feedLang) {
    const kind = (t) => /vtt/.test(t.type) || /\.vtt(\?|$)/i.test(t.url) ? "vtt" : /srt|subrip/.test(t.type) || /\.srt(\?|$)/i.test(t.url) ? "srt" : /json/.test(t.type) || /\.json(\?|$)/i.test(t.url) ? "json" : "";
    const list = (texts || []).map((t) => Object.assign({ kind: kind(t) }, t)).filter((t) => t.kind && (!t.lang || /^ja/.test(t.lang)));
    const pref = { vtt: 3, srt: 2, json: 1 };
    list.sort((a, b) => (/^ja/.test(b.lang) ? 1 : 0) - (/^ja/.test(a.lang) ? 1 : 0) || pref[b.kind] - pref[a.kind]);
    void feedLang;
    return list[0] || null;
  }

  function parseTime(t) {
    const m = String(t).trim().replace(",", ".").match(/(?:(\d+):)?(\d+):(\d+(?:\.\d+)?)/);
    return m ? (+m[1] || 0) * 3600 + +m[2] * 60 + +m[3] : NaN;
  }
  const JP = /[぀-ヿ㐀-䶿一-鿿]/;
  // -> [{ t0, t1, text }]
  function parseTranscript(raw, kind) {
    const s = String(raw || "").replace(/^﻿/, "").replace(/\r/g, "");
    const out = [];
    if (kind === "json" || /^\s*[{[]/.test(s)) {
      let d;
      try { d = JSON.parse(s); } catch { return []; }
      for (const g of d.segments || d.cues || (Array.isArray(d) ? d : [])) {
        const text = String(g.body ?? g.text ?? "").trim(), a = +(g.startTime ?? g.start), b = +(g.endTime ?? g.end);
        if (text && !isNaN(a)) out.push({ t0: a, t1: isNaN(b) ? null : b, text });
      }
    } else {
      for (const block of s.split(/\n{2,}/)) {
        const lines = block.split("\n"), i = lines.findIndex((l) => l.includes("-->"));
        if (i < 0) continue;
        const [a, b] = lines[i].split("-->");
        const text = lines.slice(i + 1).join("").replace(/<[^>]+>/g, "").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&nbsp;/g, " ").trim();
        if (text && !isNaN(parseTime(a))) out.push({ t0: parseTime(a), t1: isNaN(parseTime(b)) ? null : parseTime(b), text });
      }
    }
    out.sort((x, y) => x.t0 - y.t0);
    out.forEach((c, i) => { if (c.t1 == null || c.t1 <= c.t0) c.t1 = out[i + 1] ? Math.max(c.t0 + 0.5, out[i + 1].t0) : c.t0 + 4; });
    return out;
  }

  // ---------- Présence de voix : pauses et repères ----------
  // voice : { t0, p } — p[i] = probabilité de voix de la trame i (10 ms), t0 = instant de la première trame
  const FR = 0.01;
  const VOICED = 0.45;
  // Pauses (silences ou musique) d'au moins « min » secondes -> [{ a, b }]
  function pausesOf(voice, min = 0.12) {
    const out = [], p = voice.p, need = Math.round(min / FR);
    let run = 0;
    for (let i = 0; i <= p.length; i++) {
      if (i < p.length && p[i] < VOICED) { run++; continue; }
      if (run >= need) out.push({ a: voice.t0 + (i - run) * FR, b: voice.t0 + i * FR });
      run = 0;
    }
    return out;
  }
  function voicedSec(voice, a, b) {
    const p = voice.p;
    let n = 0;
    for (let i = Math.max(0, Math.round((a - voice.t0) / FR)); i < Math.min(p.length, Math.round((b - voice.t0) / FR)); i++) if (p[i] >= VOICED) n++;
    return n * FR;
  }

  // Où couper le son avant de l'envoyer à Whisper (30 s au plus à la fois) : dans la meilleure pause entre lo et hi (trames).
  // p : voix (0-1) ; e : niveau sonore (dB). -> { at, forced }
  function pickCut(p, e, lo, hi) {
    let best = null, run = 0;
    hi = Math.min(hi, p.length);
    for (let i = Math.max(0, lo - 100); i <= hi; i++) {
      if (i < hi && p[i] < VOICED) { run++; continue; }
      if (run >= 18) {
        const a = Math.max(lo, i - run), mid = Math.round((a + i) / 2);
        // une vraie pause vaut mieux qu'une petite ; à longueur égale, on préfère la plus tardive (moins de passages)
        const s = Math.min(run, 90) / 90 + 0.5 * ((mid - lo) / Math.max(1, hi - lo));
        if (mid >= lo && (!best || s > best.s)) best = { s, at: mid };
      }
      run = 0;
    }
    if (best) return { at: best.at, forced: false };
    // aucune pause : l'endroit le plus calme sur 200 ms
    let at = hi, min = Infinity, sum = 0;
    for (let i = lo; i < hi; i++) {
      sum += e[i] + 12 * p[i];
      if (i - lo >= 20) sum -= e[i - 20] + 12 * p[i - 20];
      if (i - lo >= 19 && sum < min) { min = sum; at = i - 10; }
    }
    return { at, forced: true };
  }

  // ---------- Textes : boucles et inventions de Whisper ----------
  // Whisper se bloque parfois sur un motif (« はい、はい、はい… »). -> texte sans la boucle, ou null si rien à signaler
  function unloop(t) {
    const m = t.match(/(.{1,24}?)\1{4,}/);
    if (m && m[0].length >= 18) return t.slice(0, m.index) + m[1] + t.slice(m.index + m[0].length);
    return null;
  }
  function looped(segs) {
    if (segs.some((s) => unloop(s.text))) return true;
    for (let i = 3; i < segs.length; i++) if (segs[i].text.length > 1 && [1, 2, 3].every((k) => segs[i - k].text === segs[i].text)) return true;
    const all = segs.map((s) => s.text).join("");
    if (all.length < 80) return false;
    const g = new Set();
    for (let i = 0; i + 4 <= all.length; i++) g.add(all.substr(i, 4));
    return g.size / (all.length - 3) < 0.4;
  }

  // ---------- Phrases ----------
  // Durée relative d'un texte à l'oral (en mores approximatives)
  function weight(t) {
    let w = 0;
    for (const c of t) {
      if (/[ゃゅょぁぃぅぇぉャュョァィゥェォ]/.test(c)) continue;
      if (/[぀-ヿー]/.test(c)) w += 1;
      else if (/[㐀-䶿一-鿿々]/.test(c)) w += 1.9;
      else if (/[0-9０-９]/.test(c)) w += 2.4;
      else if (/[A-Za-zÀ-ÿＡ-Ｚａ-ｚ]/.test(c)) w += 0.5;
      else if (/[。．！？!?…]/.test(c)) w += 0.8;
      else if (/[、,]/.test(c)) w += 0.5;
    }
    return Math.max(0.5, w);
  }
  const END = /[。．！？!?…][」』）)"”]*$/;
  function sentences(t) {
    if (!JP.test(t)) return t.split(/(?<=[a-zA-Zà-ÿ)"'][.!?])\s+(?=\S)/).map((x) => x.trim()).filter(Boolean);
    return (t.match(/[^。．！？!?…]*[。．！？!?…]+[」』）)"”]*|[^。．！？!?…]+$/g) || [t]).map((x) => x.trim()).filter((x) => /[^\s。．！？!?…、,.]/.test(x));
  }
  // Texte trop long pour une ligne : on coupe aux virgules, sinon aux espaces, en morceaux équilibrés
  function splitLong(t, max) {
    if (t.length <= max) return [t];
    const cuts = [...t.matchAll(/[、,]\s*|\s+/g)].map((m) => m.index + m[0].length).filter((i) => i > 5 && i < t.length - 5);
    if (!cuts.length) return [t];
    const c = cuts.sort((a, b) => Math.abs(a - t.length / 2) - Math.abs(b - t.length / 2))[0];
    return [...splitLong(t.slice(0, c).trim(), max), ...splitLong(t.slice(c).trim(), max)];
  }

  // Répartit des morceaux de texte sur [a, b] selon leur durée parlée, en ne comptant que le temps où il y a de la voix,
  // puis cale chaque frontière sur la pause la plus proche.
  function spread(parts, a, b, voice, pauses) {
    if (parts.length === 1) return [{ start: a, end: b, text: parts[0] }];
    const w = parts.map(weight), total = w.reduce((x, y) => x + y, 0);
    // temps parlé cumulé -> instant
    let clock;
    const n = Math.round((b - a) / FR);
    if (voice && voicedSec(voice, a, b) > 0.3 * (b - a)) {
      const cum = new Float32Array(n + 1), off = Math.round((a - voice.t0) / FR);
      for (let i = 0; i < n; i++) cum[i + 1] = cum[i] + (voice.p[off + i] >= VOICED ? 1 : 0.08);
      clock = (f) => { const x = f * cum[n]; let lo = 0, hi = n; while (lo < hi) { const m = (lo + hi) >> 1; if (cum[m] < x) lo = m + 1; else hi = m; } return a + lo * FR; };
    } else clock = (f) => a + f * (b - a);
    const out = [];
    let acc = 0, start = a;
    parts.forEach((text, k) => {
      acc += w[k];
      if (k === parts.length - 1) { out.push({ start, end: b, text }); return; }
      let t = clock(acc / total);
      // la frontière glisse vers la pause la plus proche, d'autant plus volontiers que la pause est longue
      let best = null;
      for (const p of pauses || []) {
        if (p.b <= start + 0.3 || p.a >= b - 0.2) continue;
        const mid = (p.a + p.b) / 2, d = Math.max(0, Math.abs(mid - t) - (p.b - p.a) / 2), s = d - Math.min(0.5, p.b - p.a) * 0.8;
        if (d < 0.9 && (!best || s < best.s)) best = { s, p };
      }
      if (best) { out.push({ start, end: Math.max(start + 0.2, best.p.a), text }); start = best.p.b; } else { t = Math.max(start + 0.2, t); out.push({ start, end: t, text }); start = t; }
    });
    return out;
  }

  const MAX_LINE = 46; // au-delà, une phrase est coupée aux virgules
  // Segments de Whisper (ou d'une transcription fournie) -> phrases affichées, calées sur la voix.
  // segs : [{ t0, t1, text }] ; voice : présence de voix (facultatif) -> [{ start, end, text }]
  function buildLines(segs, voice) {
    const pauses = voice ? pausesOf(voice) : null;
    // 1) frontières de chaque segment ramenées sur la voix (Whisper inclut souvent le silence qui suit)
    const S = [];
    for (const s of segs) {
      const text = String(s.text || "").replace(/\s+/g, " ").trim();
      if (!text) continue;
      let a = s.t0, b = Math.max(s.t1, s.t0 + 0.3);
      if (voice) {
        const p = voice.p, i0 = Math.round((a - voice.t0) / FR), i1 = Math.round((b - voice.t0) / FR);
        let i = Math.max(0, i0), j = Math.min(p.length, i1);
        while (i < j && p[i] < VOICED) i++;
        while (j > i && p[j - 1] < VOICED) j--;
        if (j - i > 15) {
          // si la voix a commencé un peu avant (ou finit un peu après) les bornes données, on l'inclut
          let k = i; while (k > 0 && i - k < 25 && p[k - 1] >= VOICED) k--;
          if (i === Math.max(0, i0) && k > 0 && i - k < 25) i = k;
          a = voice.t0 + i * FR; b = voice.t0 + j * FR;
        }
      }
      const last = S[S.length - 1];
      if (last && a < last.b) { if (a < last.a + 0.1) a = last.a + 0.1; last.b = Math.min(last.b, a); }
      if (b <= a) b = a + 0.3;
      S.push({ a, b, text });
    }
    // 2) un segment coupé au milieu d'une phrase est recollé au suivant
    const M = [];
    for (const s of S) {
      const last = M[M.length - 1];
      if (last && !END.test(last.text) && s.a - last.b < 0.45 && last.text.length + s.text.length <= MAX_LINE && JP.test(last.text) === JP.test(s.text)) {
        last.text += (/[A-Za-z0-9,.]$/.test(last.text) && /^[A-Za-z0-9]/.test(s.text) ? " " : "") + s.text;
        last.marks.push({ at: last.text.length - s.text.length, t: s.a });
        last.b = s.b;
      } else M.push({ a: s.a, b: s.b, text: s.text, marks: [] });
    }
    // 3) une ligne par phrase
    const out = [];
    for (const s of M) {
      const parts = sentences(s.text).flatMap((x) => splitLong(x, MAX_LINE));
      if (!parts.length) continue;
      // un court mot isolé (« はい。 ») reste avec sa voisine immédiate plutôt que de clignoter
      out.push(...spread(parts, s.a, s.b, voice, pauses));
    }
    // 4) ordre strict, sans chevauchement
    for (let i = 0; i < out.length; i++) {
      const l = out[i];
      if (i && l.start < out[i - 1].start + 0.15) l.start = out[i - 1].start + 0.15;
      if (i && out[i - 1].end > l.start) out[i - 1].end = l.start;
      if (l.end < l.start + 0.15) l.end = l.start + 0.15;
      l.start = Math.round(l.start * 100) / 100; l.end = Math.round(l.end * 100) / 100;
    }
    return out;
  }

  // Phrase à surligner à l'instant t : la dernière commencée (elle reste allumée pendant la pause qui suit)
  function lineAt(lines, t) {
    let lo = 0, hi = lines.length - 1;
    while (lo <= hi) { const m = (lo + hi) >> 1; if (lines[m].start <= t + 0.05) lo = m + 1; else hi = m - 1; }
    return hi;
  }

  // Forme d'onde : niveaux par demi-seconde (0-63) codés en texte -> « n » barres entre 0 et 1
  const ABC = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  const packWave = (a) => Array.from(a, (v) => ABC[Math.max(0, Math.min(63, Math.round(v)))]).join("");
  function bars(wave, total, n) {
    const out = new Array(n).fill(0), len = Math.max(1, total);
    for (let i = 0; i < n; i++) {
      const a = Math.floor((i * len) / n), b = Math.max(a + 1, Math.floor(((i + 1) * len) / n));
      let m = 0;
      for (let k = a; k < b && k < wave.length; k++) m = Math.max(m, Math.max(0, ABC.indexOf(wave[k])));
      out[i] = m / 63;
    }
    return out;
  }

  function fmtTime(s) {
    if (s == null || isNaN(s)) return "";
    s = Math.max(0, Math.floor(s));
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60;
    return (h ? h + ":" + String(m).padStart(2, "0") : m) + ":" + String(x).padStart(2, "0");
  }

  // Identifiant stable d'un épisode, identique sur tous les ordinateurs
  function episodeId(feed, guid) { return "pod:" + norm(String(feed || "").replace(/^https?:\/\//, "")).slice(0, 80) + "|" + String(guid || "").slice(0, 160); }

  const API = { parseLink, parseEmbed, norm, sim, rankShows, matchEpisode, parseDuration, parseFeed, pickTranscript, parseTranscript, pausesOf, voicedSec, pickCut, unloop, looped, weight, sentences, splitLong, buildLines, lineAt, packWave, bars, fmtTime, episodeId, JP, FR, VOICED };
  global.KotobaPodcast = API;
  if (typeof module !== "undefined" && module.exports) module.exports = API;
})(typeof self !== "undefined" ? self : globalThis);
