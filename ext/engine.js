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
      return { entries, rank: an.rank(msg.token, entries) };
    }
    return { error: "inconnu" };
  }
  return { load, handle };
})();
