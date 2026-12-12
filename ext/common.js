// ID client Google (OAuth) utilisé par défaut pour la synchronisation : le renseigner ici évite de le coller sur chaque ordinateur.
// Ce n'est pas un secret (il identifie l'application, pas le compte), mais seuls les comptes ajoutés comme « utilisateurs test »
// dans la console Google peuvent s'en servir.
const KOTOBA_GOOGLE_CLIENT_ID = "";
// Serveur des comptes Kotoba (Supabase). La clé « publishable » est faite pour être publique : les règles de la base
// (Row Level Security) n'autorisent chaque compte qu'à lire et écrire ses propres données.
const KOTOBA_SUPABASE_URL = "https://zmyhvlkmpyucredixjtw.supabase.co";
const KOTOBA_SUPABASE_KEY = "sb_publishable_IsaAbmat78o-7HynZ6bq5w_S5EDAT-O";

// Fonctions partagées : réglages par défaut, révisions espacées, envoi vers Anki.
const KOTOBA_DEFAULTS = {
  enabled: true,
  furigana: true,
  furiganaKnown: false,
  pauseOnHover: true,
  fontSize: 30,
  position: 8,
  offset: 0,
  colorNew: true,
  autoKnownDays: 21,
  ankiAuto: false,
  ankiDeck: "Kotoba",
  ankiModel: "",
  dual: false,
  dualBlur: false,
  frOnly: false,
  voiceLevel: "doux", // isolation des voix : off | doux | fort
  transcribeEngine: "chrome", // transcription automatique : chrome | whisper (API OpenAI) | local (sur la carte graphique)
  sidebar: false,
  webLookup: true,
  pitch: true, // accent de hauteur dans la fenêtre d'un mot, le coach et les cartes
};

// Date locale du jour (AAAA-MM-JJ), clé des statistiques
function kToday(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

// Libellé de fréquence à partir du rang (1 = mot le plus courant)
function kFreqLabel(rank) {
  if (!rank) return null;
  if (rank <= 1500) return { cls: "f1", text: `très courant · n° ${rank}` };
  if (rank <= 5000) return { cls: "f2", text: `courant · n° ${rank}` };
  if (rank <= 15000) return { cls: "f3", text: `moins courant · n° ${rank}` };
  return { cls: "f4", text: `rare · n° ${rank}` };
}

async function kGetAll() {
  const d = await chrome.storage.local.get(["settings", "words", "cards"]);
  return {
    settings: Object.assign({}, KOTOBA_DEFAULTS, d.settings || {}),
    words: d.words || {},
    cards: d.cards || [],
  };
}

const DAY = 86400000;
// Planification façon Anki (SM-2 simplifié). grade : 0 à revoir, 1 difficile, 2 bien, 3 facile
function kSchedule(card, grade, now = Date.now()) {
  const c = Object.assign({ interval: 0, ease: 2.5, reps: 0, lapses: 0 }, card);
  if (grade === 0) {
    c.lapses++;
    c.reps = 0;
    c.ease = Math.max(1.3, c.ease - 0.2);
    c.interval = 0;
    c.due = now + 10 * 60000;
  } else {
    if (grade === 1) {
      c.interval = Math.max(1, (c.interval || 1) * 1.2);
      c.ease = Math.max(1.3, c.ease - 0.15);
    } else if (grade === 2) {
      c.interval = c.reps === 0 ? 1 : c.reps === 1 ? 3 : c.interval * c.ease;
    } else {
      c.interval = c.reps === 0 ? 4 : c.interval * c.ease * 1.3;
      c.ease += 0.15;
    }
    c.interval = Math.round(c.interval * 10) / 10;
    c.reps++;
    c.due = now + c.interval * DAY;
  }
  c.lastReview = now;
  return c;
}

function kPreviewInterval(card, grade) {
  const c = kSchedule(card, grade, 0);
  if (grade === 0) return "10 min";
  const d = c.interval;
  return d < 30 ? `${Math.round(d)} j` : d < 365 ? `${Math.round(d / 30)} mois` : `${(d / 365).toFixed(1)} an`;
}

async function kAnki(action, params = {}) {
  const r = await fetch("http://127.0.0.1:8765", {
    method: "POST",
    body: JSON.stringify({ action, version: 6, params }),
  });
  const j = await r.json();
  if (j.error) throw new Error(j.error);
  return j.result;
}

function kEsc(s) {
  return String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
}

async function kAnkiSend(cards, settings) {
  const perm = await kAnki("requestPermission");
  if (perm && perm.permission === "denied") throw new Error("Anki a refusé l'accès");
  await kAnki("createDeck", { deck: settings.ankiDeck });
  let model = settings.ankiModel;
  if (!model) {
    const models = await kAnki("modelNames");
    model = models.find((m) => /^(Basic|Basique|Basis|Básico)$/i.test(m)) || models[0];
  }
  const fields = await kAnki("modelFieldNames", { modelName: model });
  const sent = [];
  for (const c of cards) {
    let img = "";
    if (c.image) {
      const name = `kotoba_${c.id}.jpg`;
      await kAnki("storeMediaFile", { filename: name, data: c.image.split(",")[1] });
      img = `<br><img src="${name}">`;
    }
    const sentence = kEsc(c.sentence).replace(kEsc(c.text), `<b>${kEsc(c.text)}</b>`);
    const front = `<div style="font-size:1.4em">${sentence}</div>`;
    const back = `<div style="font-size:1.6em"><ruby>${kEsc(c.lemma)}<rt>${kEsc(c.reading)}</rt></ruby></div><div>${kEsc(c.meaning)}</div>${img}<div style="font-size:.8em;color:#888"><a href="${kEsc(c.url)}">${kEsc(c.title)}</a></div>`;
    const f = {};
    f[fields[0]] = front;
    f[fields[1] || fields[0]] = fields[1] ? back : front + "<hr>" + back;
    try {
      await kAnki("addNote", { note: { deckName: settings.ankiDeck, modelName: model, fields: f, tags: ["kotoba"], options: { allowDuplicate: false } } });
      sent.push(c.id);
    } catch (e) {
      if (/duplicate/i.test(e.message)) sent.push(c.id);
      else throw e;
    }
  }
  return sent;
}

// ---------- Transcription Whisper (clé stockée à part : exclue des sauvegardes) ----------
const KOTOBA_WHISPER_DEFAULTS = { key: "", model: "gpt-transcribe", url: "https://api.openai.com/v1/audio/transcriptions", preview: true };
// Prix par minute d'audio envoyé (dollars), d'après les pages tarifaires d'OpenAI
const KOTOBA_WHISPER_PRICE = { "gpt-transcribe": 0.0045, "whisper-1": 0.006, "gpt-4o-mini-transcribe": 0.003 };
async function kGetWhisper() {
  const { whisper } = await chrome.storage.local.get("whisper");
  return Object.assign({}, KOTOBA_WHISPER_DEFAULTS, whisper || {});
}

// ---------- Whisper local (modèle sur la carte graphique, gratuit) ----------
// ready : « modèle|qualité » du dernier téléchargement réussi (la liste des fichiers du cache fait foi au démarrage)
const KOTOBA_LOCAL_DEFAULTS = { model: "onnx-community/whisper-large-v3-turbo", quality: "quality", preview: true, ready: "" };
async function kGetLocal() {
  const { whisperLocal } = await chrome.storage.local.get("whisperLocal");
  return Object.assign({}, KOTOBA_LOCAL_DEFAULTS, whisperLocal || {});
}

// ---------- Bibliothèque « Quoi regarder ensuite » ----------
// Couverture lexicale d'une vidéo : part des mots prononcés (occurrences) que tu connais déjà.
// counts : { lemme: nombre d'occurrences } ; renvoie aussi combien de mots apprendre pour atteindre l'objectif (90 %).
function kCoverage(counts, words, target = 0.9) {
  let total = 0, known = 0;
  const unk = [];
  for (const [l, c] of Object.entries(counts || {})) {
    total += c;
    const s = words && words[l];
    if (s === "known" || s === "ignored") known += c;
    else unk.push([l, c]);
  }
  unk.sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
  let need = 0, acc = known;
  for (const [, c] of unk) { if (!total || acc / total >= target) break; acc += c; need++; }
  return { pct: total ? known / total : 0, total, unique: Object.keys(counts || {}).length, unknown: unk.length, need, top: unk };
}
// Niveau de difficulté d'après la couverture
function kCoverageLabel(pct) {
  if (pct >= 0.95) return { cls: "easy", text: "facile" };
  if (pct >= 0.88) return { cls: "ideal", text: "idéal" };
  if (pct >= 0.8) return { cls: "challenge", text: "défi" };
  return { cls: "hard", text: "difficile" };
}
// Lignes analysées -> { counts, ex } (ex : indice de la première ligne où apparaît chaque lemme)
function kLemmaCounts(analyzedLines) {
  const counts = {}, ex = {};
  analyzedLines.forEach((lines, i) => {
    for (const line of lines || []) for (const t of line) {
      if (t.kind !== "word" || !t.base) continue;
      counts[t.base] = (counts[t.base] || 0) + 1;
      if (ex[t.base] === undefined) ex[t.base] = i;
    }
  });
  return { counts, ex };
}
function kLibKey(id) {
  let h = 5381;
  for (let i = 0; i < id.length; i++) h = ((h * 33) ^ id.charCodeAt(i)) >>> 0;
  return "lib:" + h.toString(36) + id.length.toString(36);
}
async function kGetLibrary() {
  const { libIdx } = await chrome.storage.local.get("libIdx");
  const keys = libIdx || [];
  if (!keys.length) return [];
  const d = await chrome.storage.local.get(keys);
  return keys.map((k) => d[k]).filter(Boolean);
}
