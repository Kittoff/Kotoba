// Moteur d'analyse : découpeur japonais + dictionnaire, chargés une seule fois.
// Utilisé par le document caché (Chrome) ou directement par la page d'arrière-plan (Firefox).
const kotobaEngine = (() => {
  const shardCache = new Map();
  async function loadShard(n) {
    if (shardCache.has(n)) return shardCache.get(n);
    const p = fetch(chrome.runtime.getURL(`dict/jm/${n}.json`)).then((r) => r.json());
    shardCache.set(n, p);
    if (shardCache.size > 96) shardCache.delete(shardCache.keys().next().value);
    return p;
  }
  // Accent de hauteur (données Kanjium, CC BY-SA 4.0) : { écriture: { lecture: [accents] } }
  const pitchCache = new Map();
  function pitchShard(n) {
    if (pitchCache.has(n)) return pitchCache.get(n);
    const p = fetch(chrome.runtime.getURL(`dict/pitch/${n}.json`)).then((r) => r.json()).catch(() => ({}));
    pitchCache.set(n, p);
    if (pitchCache.size > 64) pitchCache.delete(pitchCache.keys().next().value);
    return p;
  }
  // Accents d'un mot : on essaie chaque écriture (kanji puis kana) ; -> { lecture: [accents] }
  async function pitchOf(forms) {
    const out = {};
    for (const f of forms) {
      if (!f) continue;
      const d = (await pitchShard(KotobaAnalyzer.shardOf(f)))[f];
      if (d) for (const [r, a] of Object.entries(d)) if (!out[r]) out[r] = a;
    }
    return out;
  }
  let ready = null;
  function load() {
    if (!ready) {
      const freq = fetch(chrome.runtime.getURL("dict/freq.json")).then((r) => r.json()).catch(() => null);
      ready = new Promise((resolve, reject) => {
        kuromoji.builder({ dicPath: "dict/kuromoji/" }).build((err, tokenizer) => {
          if (err) { ready = null; reject(err); } else freq.then((f) => resolve(KotobaAnalyzer.create(tokenizer, loadShard, f)));
        });
      });
    }
    return ready;
  }

  // ---------- Traduction ja → fr ----------
  // 1. Traducteur intégré de Chrome (hors ligne, une fois le modèle téléchargé)
  // 2. Google Traduction  3. autre adresse Google  4. MyMemory
  const trCache = new Map();
  let translator = null, translatorBroken = false;
  const withTimeout = (p, ms, what) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(what + " : délai dépassé")), ms))]);

  async function builtinTranslator() {
    if (translator || translatorBroken) return translator;
    if (!("Translator" in self)) return null;
    try {
      const a = await withTimeout(self.Translator.availability({ sourceLanguage: "ja", targetLanguage: "fr" }), 2000, "traducteur Chrome");
      if (a !== "available") return null;
      translator = await withTimeout(self.Translator.create({ sourceLanguage: "ja", targetLanguage: "fr" }), 5000, "traducteur Chrome");
      return translator;
    } catch { translatorBroken = true; return null; }
  }

  async function getJSON(url) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 6000);
    try {
      const r = await fetch(url, { signal: ctrl.signal, credentials: "omit" });
      if (!r.ok) throw new Error("HTTP " + r.status);
      return await r.json();
    } finally { clearTimeout(timer); }
  }

  const PROVIDERS = [
    ["Google", async (q) => {
      const j = await getJSON("https://translate.googleapis.com/translate_a/single?client=gtx&sl=ja&tl=fr&dt=t&q=" + encodeURIComponent(q));
      return (j[0] || []).map((x) => x[0]).join("");
    }],
    ["Google (2)", async (q) => {
      const j = await getJSON("https://clients5.google.com/translate_a/t?client=dict-chrome-ex&sl=ja&tl=fr&q=" + encodeURIComponent(q));
      const first = Array.isArray(j) ? j[0] : j?.sentences?.map((x) => x.trans).join("");
      return Array.isArray(first) ? first[0] : first;
    }],
    ["MyMemory", async (q) => {
      const j = await getJSON("https://api.mymemory.translated.net/get?langpair=ja|fr&q=" + encodeURIComponent(q.slice(0, 480)));
      if (j.responseStatus && j.responseStatus !== 200) throw new Error(j.responseDetails || "erreur " + j.responseStatus);
      return j.responseData && j.responseData.translatedText;
    }],
  ];
  let preferred = 0; // dernier service qui a marché

  async function translate(text) {
    text = text.trim();
    if (!text) return "";
    if (trCache.has(text)) return trCache.get(text);
    let out = "";
    const t = await builtinTranslator();
    if (t) { try { out = await withTimeout(t.translate(text), 8000, "traducteur Chrome"); } catch {} }
    const errors = [];
    if (!out) {
      const order = PROVIDERS.map((_, i) => (i + preferred) % PROVIDERS.length);
      for (const i of order) {
        const [name, fn] = PROVIDERS[i];
        try {
          out = ((await fn(text)) || "").trim();
          if (out) { preferred = i; break; }
          errors.push(name + " : réponse vide");
        } catch (e) { errors.push(name + " : " + (e.name === "AbortError" ? "délai dépassé" : e.message || e)); }
      }
    }
    if (!out) throw new Error(errors.join(" · ") || "aucun service disponible");
    if (trCache.size > 3000) trCache.clear();
    trCache.set(text, out);
    return out;
  }

  async function handle(msg) {
    if (msg.type === "translate") return { text: await translate(msg.text) };
    const an = await load();
    if (msg.type === "analyze") return { lines: an.analyze(msg.text) };
    if (msg.type === "analyzeMany") return { items: msg.texts.map((t) => an.analyze(t)) };
    if (msg.type === "lookup") {
      const entries = await an.lookup(msg.token);
      const e0 = entries[0];
      const pitch = e0 ? await pitchOf([...(e0.k || []), ...e0.r]) : await pitchOf([msg.token.base, msg.token.text]);
      return { entries, rank: an.rank(msg.token, entries), pitch };
    }
    // [{ word, reading }] -> [[accents] | null], pour la lecture donnée (en hiragana)
    if (msg.type === "pitchMany") {
      const out = [];
      for (const it of msg.items || []) {
        const p = await pitchOf([it.word, KotobaAnalyzer.kataToHira(it.word)]);
        const r = KotobaAnalyzer.kataToHira(it.reading || "");
        out.push(p[r] || (Object.keys(p).length === 1 && !it.reading ? Object.values(p)[0] : null));
      }
      return { items: out };
    }
    return { error: "inconnu" };
  }
  return { load, handle };
})();
