const $ = (id) => document.getElementById(id);
let data;

async function load() { data = await kGetAll(); }
async function saveCards() { await chrome.storage.local.set({ cards: data.cards }); }
async function saveWords() { await chrome.storage.local.set({ words: data.words }); }
async function saveSettings(patch) { Object.assign(data.settings, patch); await chrome.storage.local.set({ settings: data.settings }); }

function fmtDue(c) {
  const d = c.due - Date.now();
  if (d <= 0) return "maintenant";
  if (d < 3600000) return `dans ${Math.ceil(d / 60000)} min`;
  if (d < 86400000) return `dans ${Math.ceil(d / 3600000)} h`;
  return new Date(c.due).toLocaleDateString("fr-FR");
}

function ruby(word, reading) {
  return word === reading || !reading ? kEsc(word) : `<ruby>${kEsc(word)}<rt>${kEsc(reading)}</rt></ruby>`;
}

function highlight(sentence, text) {
  const s = kEsc(sentence), t = kEsc(text || "");
  return t && s.includes(t) ? s.replace(t, `<b>${t}</b>`) : s;
}

// ---------- Onglets ----------
function showTab() {
  const id = (location.hash || "#reviser").slice(1);
  document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("on", t.id === id));
  document.querySelectorAll("nav a").forEach((a) => a.classList.toggle("on", a.dataset.t === id));
  ({ reviser: drawReview, cartes: drawCards, mots: drawWords, reglages: drawSettings, stats: () => window.kotobaDrawStats() })[id]?.();
}
addEventListener("hashchange", showTab);

// ---------- Révision ----------
let queue = [], cur = null, revealed = false;
function drawStats() {
  const now = Date.now();
  $("sDue").textContent = data.cards.filter((c) => c.due <= now).length;
  $("sNew").textContent = data.cards.filter((c) => !c.reps && !c.lapses).length;
  $("sTotal").textContent = data.cards.length;
  $("sKnown").textContent = Object.values(data.words).filter((s) => s === "known").length;
}
function drawReview() {
  drawStats();
  const now = Date.now();
  queue = data.cards.filter((c) => c.due <= now).sort((a, b) => a.due - b.due);
  cur = queue[0] || null;
  revealed = false;
  const box = $("rev");
  if (!cur) {
    const next = data.cards.slice().sort((a, b) => a.due - b.due)[0];
    box.innerHTML = `<div class="card" style="text-align:center"><div style="font-size:42px">🎉</div><h2>Rien à réviser pour l'instant</h2>
      <p class="muted">${data.cards.length ? `Prochaine carte ${fmtDue(next)}.` : "Crée des cartes en survolant les mots des sous-titres, puis clique sur ＋ Carte."}</p></div>`;
    return;
  }
  box.innerHTML = `<div class="card">
    <div class="sentence jp">${highlight(cur.sentence, cur.text)}</div>
    <div id="back" style="display:none">
      <hr style="border:0;border-top:1px solid #1f2937;margin:22px 0">
      <div class="word jp">${ruby(cur.lemma, cur.reading)}</div>
      <div class="meaning">${kEsc(cur.meaning)}</div>
      ${cur.image ? `<img class="shot" src="${cur.image}">` : ""}
      <div class="src"><a href="${kEsc(cur.url)}" target="_blank">${kEsc(cur.title || "Source")}</a> · <a href="#" id="say">🔊 écouter</a></div>
      <div class="grades">${[0, 1, 2, 3].map((g) => `<button class="g${g}" data-g="${g}">${["À revoir", "Difficile", "Bien", "Facile"][g]}<small>${kPreviewInterval(cur, g)}</small></button>`).join("")}</div>
    </div>
    <button class="primary big" id="show">Montrer la réponse <span class="muted">(Espace)</span></button>
  </div>`;
  $("show").onclick = reveal;
  box.querySelectorAll("[data-g]").forEach((b) => (b.onclick = () => grade(+b.dataset.g)));
}
function reveal() {
  if (!cur || revealed) return;
  revealed = true;
  $("back").style.display = "";
  $("show").remove();
  $("say").onclick = (e) => { e.preventDefault(); speak(cur.lemma); };
  speak(cur.lemma);
}
function speak(t) {
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(t);
  u.lang = "ja-JP";
  speechSynthesis.speak(u);
}
async function grade(g) {
  if (!cur) return;
  const i = data.cards.findIndex((c) => c.id === cur.id);
  const next = kSchedule(cur, g);
  data.cards[i] = next;
  await saveCards();
  if (next.interval >= (+data.settings.autoKnownDays || 21) && data.words[next.lemma] !== "known") {
    data.words[next.lemma] = "known";
    await saveWords();
  }
  chrome.runtime.sendMessage({ type: "stat", reviews: 1, again: g === 0 ? 1 : 0 }).catch(() => {});
  drawReview();
}
addEventListener("keydown", (e) => {
  if (!$("reviser").classList.contains("on") || e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA") return;
  if (e.code === "Space") { e.preventDefault(); reveal(); }
  else if (revealed && /^[1-4]$/.test(e.key)) grade(+e.key - 1);
});

// ---------- Cartes ----------
function drawCards() {
  const q = $("qCards").value.trim();
  const list = data.cards.filter((c) => !q || [c.lemma, c.reading, c.meaning, c.sentence].join(" ").includes(q)).sort((a, b) => b.created - a.created);
  $("cardsBody").innerHTML = list.map((c) => `<tr><td class="jp">${ruby(c.lemma, c.reading)}</td><td>${kEsc(c.meaning)}</td><td class="jp" style="font-size:14px">${highlight(c.sentence, c.text)}</td><td class="muted">${fmtDue(c)}${c.anki ? " · Anki ✓" : ""}</td><td><button class="x" data-del="${c.id}" title="Supprimer">✕</button></td></tr>`).join("") || `<tr><td colspan="5" class="muted">Aucune carte.</td></tr>`;
  $("cardsBody").querySelectorAll("[data-del]").forEach((b) => (b.onclick = async () => {
    const c = data.cards.find((x) => x.id === b.dataset.del);
    if (!confirm(`Supprimer la carte « ${c.lemma} » ?`)) return;
    data.cards = data.cards.filter((x) => x.id !== c.id);
    await saveCards();
    drawCards();
  }));
}
$("qCards").oninput = drawCards;
$("exportCsv").onclick = () => {
  const q = (s) => `"${String(s ?? "").replace(/"/g, '""')}"`;
  const rows = [["mot", "lecture", "sens", "phrase", "source", "créée"]].concat(data.cards.map((c) => [c.lemma, c.reading, c.meaning, c.sentence, c.url, new Date(c.created).toISOString()]));
  download("kotoba-cartes.csv", "﻿" + rows.map((r) => r.map(q).join(",")).join("\n"), "text/csv");
};
$("ankiSync").onclick = async () => {
  $("cardsMsg").textContent = "Envoi vers Anki…";
  const r = await chrome.runtime.sendMessage({ type: "ankiSync" });
  await load();
  $("cardsMsg").textContent = r.error ? `Échec : ${r.error}. Anki est-il ouvert avec AnkiConnect ?` : `${r.count} carte(s) envoyée(s) à Anki.`;
  drawCards();
};

// ---------- Mots ----------
function drawWords() {
  const q = $("qWords").value.trim(), f = $("fWords").value;
  const label = { known: "connu", learning: "en cours", ignored: "ignoré" };
  const list = Object.entries(data.words).filter(([w, s]) => (!q || w.includes(q)) && (!f || s === f));
  $("wordsBody").innerHTML = list.slice(0, 1000).map(([w, s]) => `<tr><td class="jp">${kEsc(w)}</td><td><span class="pill ${s}">${label[s] || s}</span></td><td><button class="x" data-w="${kEsc(w)}" title="Retirer">✕</button></td></tr>`).join("") || `<tr><td colspan="3" class="muted">Aucun mot.</td></tr>`;
  if (list.length > 1000) $("wordsBody").insertAdjacentHTML("beforeend", `<tr><td colspan="3" class="muted">… et ${list.length - 1000} autres</td></tr>`);
  $("wordsBody").querySelectorAll("[data-w]").forEach((b) => (b.onclick = async () => { delete data.words[b.dataset.w]; await saveWords(); drawWords(); }));
}
$("qWords").oninput = drawWords;
$("fWords").onchange = drawWords;
$("doImport").onclick = async () => {
  const list = $("importWords").value.split(/[\s,、，;]+/).map((s) => s.trim()).filter((s) => /[぀-ヿ㐀-鿿]/.test(s));
  let n = 0;
  for (const w of list) if (data.words[w] !== "known") { data.words[w] = "known"; n++; }
  await saveWords();
  chrome.runtime.sendMessage({ type: "stat" }).catch(() => {});
  $("importMsg").textContent = `${n} mot(s) ajouté(s).`;
  $("importWords").value = "";
  drawWords();
};

// ---------- Réglages ----------
function drawSettings() {
  $("ankiDeck").value = data.settings.ankiDeck;
  $("ankiModel").value = data.settings.ankiModel;
  $("ankiAuto").checked = data.settings.ankiAuto;
  $("autoKnownDays").value = data.settings.autoKnownDays;
  drawWhisper();
  drawLocal();
}
// ---------- Whisper local ----------
const LOC = KotobaWhisper.LOCAL;
let lHost = null;
const lKey = (l) => l.model + "|" + l.quality;
async function drawLocal() {
  const l = await kGetLocal();
  const free = (id) => document.activeElement !== $(id);
  const known = l.model === LOC.DEFAULT_MODEL;
  if (!($("lModel").value === "custom" && !$("lModelCustom").value.trim())) { // sinon la personne est en train de saisir un nom
    $("lModel").value = known ? LOC.DEFAULT_MODEL : "custom";
    $("lModelCustom").hidden = known;
    if (free("lModelCustom")) $("lModelCustom").value = known ? "" : l.model;
  }
  $("lQuality").value = l.quality;
  $("lPreview").checked = l.preview !== false;
  if (!lHost) {
    const cached = await LOC.cacheStatus(l.model, l.quality);
    $("lMsg").textContent = cached && l.ready === lKey(l) ? "✓ Modèle téléchargé." : "Modèle pas encore téléchargé.";
  }
}
async function saveLocal() {
  const sel = $("lModel").value;
  $("lModelCustom").hidden = sel !== "custom";
  if (sel === "custom" && !$("lModelCustom").value.trim()) { $("lModelCustom").focus(); return; }
  const cur = await kGetLocal();
  const model = sel === "custom" ? $("lModelCustom").value.trim() : sel;
  await chrome.storage.local.set({ whisperLocal: { model, quality: $("lQuality").value, preview: $("lPreview").checked, ready: cur.ready } });
}
for (const id of ["lModel", "lModelCustom", "lQuality", "lPreview"]) $(id).onchange = saveLocal;
$("lGo").onclick = async () => {
  await saveLocal();
  const l = await kGetLocal(), q = LOC.QUALITIES[l.quality] || LOC.QUALITIES.quality;
  if (lHost) return;
  lHost = new KotobaWhisper.LocalHost();
  $("lGo").disabled = true; $("lClear").disabled = true;
  $("lBar").hidden = false; $("lBarFill").style.width = "0";
  $("lMsg").textContent = "Chargement du modèle…";
  const t0 = Date.now();
  lHost.onProgress = (p) => {
    const pct = Math.min(99, Math.round((100 * p.loaded) / Math.max(p.total, q.mb * 1e6)));
    $("lBarFill").style.width = pct + " %";
    $("lMsg").textContent = `Téléchargement : ${(p.loaded / 1e6).toFixed(0)} Mo (environ ${pct} %)`;
  };
  try {
    const info = await lHost.load({ model: l.model, quality: l.quality });
    $("lBarFill").style.width = "100%";
    $("lMsg").textContent = "Modèle chargé, test de vitesse…";
    const b = await LOC.benchmark(lHost, "ja");
    const sec = b.ms / 1000;
    const verdict = sec < 3 ? "assez rapide pour le direct." : sec < 6 ? "limite : un décalage de plusieurs secondes sera visible." : "trop lent pour le direct : essaie « Léger » ou garde Chrome.";
    const warn = info.device !== "webgpu" && l.quality !== "cpu" ? " ⚠ WebGPU indisponible : le calcul se fait sur le processeur." : "";
    $("lMsg").textContent = `✓ Prêt (${info.gpu || info.device}). Chargement ${(info.loadMs / 1000).toFixed(1)} s. Phrase de ${b.audioSec} s : ${sec.toFixed(2)} s de calcul, ${verdict}${warn}`;
    await chrome.storage.local.set({ whisperLocal: Object.assign({}, l, { ready: lKey(l) }) });
  } catch (e) {
    $("lMsg").textContent = "✗ " + KotobaWhisper.LocalWhisperClient.explain(e);
  } finally {
    lHost.terminate(); lHost = null;
    $("lGo").disabled = false; $("lClear").disabled = false;
    setTimeout(() => { $("lBar").hidden = true; }, 1500);
    void t0;
  }
};
$("lClear").onclick = async () => {
  if (!confirm("Supprimer le modèle téléchargé ? Il faudra le retélécharger pour utiliser Whisper local.")) return;
  await LOC.cacheClear();
  const l = await kGetLocal();
  await chrome.storage.local.set({ whisperLocal: Object.assign({}, l, { ready: "" }) });
  $("lMsg").textContent = "Modèle supprimé.";
};
drawLocal();
// Firefox ne peut pas capturer le son d'un onglet : pas de transcription, donc pas de réglages Whisper
if (!chrome.tabCapture) $("whisperSections").hidden = true;

// ---------- Whisper ----------
const W_MODELS = ["gpt-transcribe", "whisper-1", "gpt-4o-mini-transcribe"];
async function drawWhisper() {
  const w = await kGetWhisper();
  const free = (id) => document.activeElement !== $(id); // ne pas écraser ce que la personne est en train de taper
  if (free("wKey")) $("wKey").value = w.key;
  if (free("wUrl")) $("wUrl").value = w.url;
  $("wPreview").checked = w.preview !== false;
  const known = W_MODELS.includes(w.model);
  if ($("wModel").value === "custom" && !$("wModelCustom").value.trim()) return; // la personne est en train de saisir un nom
  $("wModel").value = known ? w.model : "custom";
  $("wModelCustom").hidden = known;
  if (free("wModelCustom")) $("wModelCustom").value = known ? "" : w.model;
}
async function saveWhisper() {
  const sel = $("wModel").value;
  $("wModelCustom").hidden = sel !== "custom";
  // « Autre » choisi mais nom pas encore saisi : on attend qu'il soit tapé
  if (sel === "custom" && !$("wModelCustom").value.trim()) { $("wModelCustom").focus(); return; }
  const model = sel === "custom" ? $("wModelCustom").value.trim() : sel;
  await chrome.storage.local.set({ whisper: { key: $("wKey").value.trim(), model, url: $("wUrl").value.trim() || KOTOBA_WHISPER_DEFAULTS.url, preview: $("wPreview").checked } });
}
for (const id of ["wKey", "wModel", "wModelCustom", "wUrl", "wPreview"]) $(id).onchange = saveWhisper;
$("wTest").onclick = async () => {
  await saveWhisper();
  const w = await kGetWhisper();
  if (!w.key) { $("wMsg").textContent = "Colle d'abord ta clé API."; return; }
  $("wMsg").textContent = "Test en cours…";
  let err = "";
  const c = new KotobaWhisper.WhisperClient({ key: w.key, url: w.url, model: w.model }, { onError: (m) => { err = m; } });
  // une seconde de souffle presque inaudible : on vérifie l'accès, pas la transcription
  await c._run({ pcm: Float32Array.from({ length: 48000 }, () => (Math.random() - 0.5) * 0.002), dur: 1, startWall: Date.now() });
  $("wMsg").textContent = c.stats.ok ? `✓ Clé valide : le modèle « ${w.model} » répond.` : "✗ " + (err || "pas de réponse du service.");
};

$("ankiDeck").onchange = () => saveSettings({ ankiDeck: $("ankiDeck").value.trim() || "Kotoba" });
$("ankiModel").onchange = () => saveSettings({ ankiModel: $("ankiModel").value.trim() });
$("ankiAuto").onchange = () => saveSettings({ ankiAuto: $("ankiAuto").checked });
$("autoKnownDays").onchange = () => saveSettings({ autoKnownDays: +$("autoKnownDays").value || 21 });
$("ankiTest").onclick = async () => {
  $("ankiMsg").textContent = "…";
  try {
    const v = await kAnki("version");
    const p = await kAnki("requestPermission");
    $("ankiMsg").textContent = p && p.permission === "denied" ? "Anki a refusé l'accès." : `Connecté à AnkiConnect (version ${v}).`;
  } catch (e) {
    $("ankiMsg").textContent = "Impossible de joindre Anki. Vérifie qu'Anki est ouvert et qu'AnkiConnect est installé.";
  }
};
function download(name, text, type) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  a.click();
}
$("backup").onclick = async () => {
  const d = await chrome.storage.local.get(["settings", "words", "cards"]);
  download(`kotoba-sauvegarde-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(d), "application/json");
};
$("restoreBtn").onclick = () => $("restore").click();
$("restore").onchange = async () => {
  try {
    const d = JSON.parse(await $("restore").files[0].text());
    const syncOn = sync && sync.connected;
    if (!confirm("Remplacer tes cartes et mots actuels par cette sauvegarde ?" + (syncOn ? "\n\nLa synchronisation est active : ce qui n'est pas dans la sauvegarde sera aussi supprimé dans le cloud et sur tes autres appareils (si cela fait beaucoup, une confirmation te sera demandée)." : ""))) return;
    await chrome.storage.local.set({ settings: d.settings || {}, words: d.words || {}, cards: d.cards || [] });
    await load();
    $("backupMsg").textContent = "Sauvegarde restaurée.";
  } catch { $("backupMsg").textContent = "Fichier invalide."; }
};

chrome.storage.onChanged.addListener(async (ch) => {
  if (Object.keys(ch).every((k) => k.startsWith("sync"))) { drawSync(); return; }
  await load(); if (!$("reviser").classList.contains("on") || !cur) showTab(); else drawStats(); });
// ---------- Compte et synchronisation (Google Drive) ----------
const send = (m) => chrome.runtime.sendMessage(m);
function ago(t) {
  const s = Math.max(0, Math.round((Date.now() - t) / 1000));
  if (s < 45) return "à l'instant";
  if (s < 3600) return `il y a ${Math.round(s / 60)} min`;
  if (s < 86400) return `il y a ${Math.round(s / 3600)} h`;
  return `il y a ${Math.round(s / 86400)} j`;
}
let sync = null;
async function drawSync() {
  try { sync = await send({ type: "syncStatus" }); } catch { return; }
  if (!sync || sync.error) return;
  $("syncOff").hidden = !!sync.connected;
  $("syncOn").hidden = !sync.connected;
  if (document.activeElement !== $("syncClient")) $("syncClient").value = sync.clientId || "";
  $("syncRedirect").textContent = sync.redirectUrl || "(indisponible dans ce navigateur)";
  $("syncPrefs").checked = sync.prefs !== false;
  if (!sync.connected) return;
  $("syncEmail").textContent = sync.email || "ton compte Google";
  const pill = sync.blocked ? ["en pause", "#78350f"] : sync.needsAuth ? ["reconnexion nécessaire", "#78350f"] : sync.lastError ? ["erreur", "#7f1d1d"] : sync.running ? ["en cours…", "#1e3a8a"] : ["à jour", "#14532d"];
  $("syncPill").textContent = pill[0];
  $("syncPill").style.background = pill[1];
  const c = sync.last && sync.last.counts;
  $("syncState").textContent = sync.lastSync
    ? `Dernière synchronisation ${ago(sync.lastSync)}` + (c ? ` · dans le cloud : ${c.cards} carte${c.cards > 1 ? "s" : ""}, ${c.words} mot${c.words > 1 ? "s" : ""}` : "")
    : "Pas encore synchronisé.";
  $("syncWarn").hidden = !sync.blocked;
  if (sync.blocked) $("syncWarnTxt").textContent = `Depuis la dernière synchronisation, cet appareil a supprimé ${sync.blocked.remote} cartes ou mots, ce qui est beaucoup. Rien n'a été envoyé. Si c'est voulu, continue ; si ce n'est pas le cas (stockage vidé, ancienne sauvegarde restaurée…), récupère le cloud.`;
  $("syncErr").hidden = !(sync.lastError && !sync.blocked);
  if (sync.lastError) $("syncErr").textContent = sync.lastError + (sync.needsAuth ? " Clique sur « Synchroniser maintenant » pour te reconnecter." : "");
  $("syncUndo").hidden = !sync.undoAt;
  if (sync.undoAt) $("syncUndo").textContent = `Annuler la dernière synchronisation (${ago(sync.undoAt)})`;
}
const syncSay = (t, id = "syncMsg2") => { $(id).textContent = t || ""; };
function syncResult(r) {
  if (!r) return "Pas de réponse.";
  if (r.error) return r.error;
  if (r.blocked) return "Synchronisation en pause : voir l'avertissement ci-dessus.";
  const c = r.counts;
  return "Synchronisé" + (c ? ` : ${c.cards} carte${c.cards > 1 ? "s" : ""} et ${c.words} mot${c.words > 1 ? "s" : ""} dans le cloud` : "") + (r.changedLocal ? " (des changements ont été reçus)" : "") + ".";
}
async function syncDo(label, msg, btn, id) {
  const b = btn ? $(btn) : null;
  if (b) b.disabled = true;
  syncSay(label, id);
  try { const r = await send(msg); syncSay(syncResult(r), id); } catch (e) { syncSay(String(e.message || e), id); }
  if (b) b.disabled = false;
  await drawSync();
}
$("syncConnect").onclick = async () => {
  const clientId = $("syncClient").value.trim();
  await send({ type: "syncSetClientId", clientId });
  await syncDo("Une fenêtre Google va s'ouvrir pour choisir ton compte…", { type: "syncConnect", clientId }, "syncConnect", "syncMsg");
};
$("syncNow").onclick = () => syncDo("Synchronisation…", { type: "syncNow" }, "syncNow");
$("syncContinue").onclick = () => confirm("Supprimer aussi ces cartes et mots dans le cloud et sur tes autres appareils ?") && syncDo("Synchronisation…", { type: "syncNow", force: true }, "syncContinue");
const askPull = () => confirm("Les données de cet appareil seront remplacées par celles du cloud. Tu pourras annuler juste après avec « Annuler la dernière synchronisation ».") && syncDo("Récupération…", { type: "syncPull" }, "syncPull");
const askPush = () => confirm("Le cloud — et donc tes autres appareils — prendra exactement le contenu de cet appareil, y compris les suppressions. Continuer ?") && syncDo("Envoi…", { type: "syncPush" }, "syncPush");
$("syncPull").onclick = askPull; $("syncWarnPull").onclick = askPull;
$("syncPush").onclick = askPush; $("syncWarnPush").onclick = askPush;
$("syncUndo").onclick = () => confirm("Rétablir l'état de cet appareil d'avant la dernière synchronisation ? Les éléments rétablis seront aussi renvoyés vers le cloud.") && syncDo("Annulation…", { type: "syncUndo" }, "syncUndo");
$("syncOut").onclick = () => confirm("Se déconnecter ? Tes cartes restent sur cet appareil et dans le cloud.") && syncDo("Déconnexion…", { type: "syncDisconnect" }, "syncOut");
$("syncWipe").onclick = () => confirm("Supprimer la copie du cloud et se déconnecter ? Tes cartes restent sur cet appareil, mais tes autres appareils ne recevront plus rien.") && syncDo("Suppression…", { type: "syncDisconnect", deleteCloud: true }, "syncWipe");
$("syncPrefs").onchange = () => send({ type: "syncPrefs", on: $("syncPrefs").checked });
$("syncCopy").onclick = () => navigator.clipboard.writeText($("syncRedirect").textContent).then(() => ($("syncCopy").textContent = "Copié ✓"));
drawSync();
setInterval(drawSync, 15000);

load().then(showTab);
