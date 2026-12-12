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
  const id = (location.hash || "#reviser").slice(1).split("/")[0];
  document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("on", t.id === id));
  document.querySelectorAll("nav a").forEach((a) => a.classList.toggle("on", a.dataset.t === id));
  ({ reviser: drawReview, cartes: drawCards, mots: drawWords, reglages: drawSettings, regarder: drawLibrary, stats: () => window.kotobaDrawStats() })[id]?.();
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
      <div id="cardPitch" class="pa"></div>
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
  showCardPitch(cur);
}
// Accent de hauteur du mot de la carte
async function showCardPitch(card) {
  if (data.settings.pitch === false || !window.KotobaPitch) return;
  const rd = String(card.reading || card.lemma || "").replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));
  const r = await send({ type: "pitchMany", items: [{ word: card.lemma, reading: rd }] }).catch(() => null);
  const acc = r && r.items && r.items[0];
  const box = $("cardPitch");
  if (!acc || !acc.length || !box || cur !== card) return;
  const a = KotobaPitch.accent(rd, acc[0]);
  const others = acc.slice(1).map((n) => KotobaPitch.accent(rd, n).circled).join(" ");
  box.innerHTML = `${KotobaPitch.accentSVG(rd, acc[0])}<div class="pal">accent : ${kEsc(a.jp)} ${a.circled} — ${kEsc(a.fr)}${others ? ` (aussi ${others})` : ""}</div>`;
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
  if (Object.keys(ch).every((k) => k.startsWith("yt"))) { if (location.hash.startsWith("#regarder")) drawYT(); return; }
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
  const kotoba = sync.provider === "kotoba";
  // session du compte Kotoba expirée : on remontre le formulaire de connexion, avec l'adresse
  const relog = sync.connected && kotoba && sync.needsAuth;
  $("syncOff").hidden = !!sync.connected && !relog;
  $("syncOn").hidden = !sync.connected;
  $("accBox").hidden = !sync.accountAvailable;
  $("accIntro").textContent = relog ? "Ta session a expiré : entre ton mot de passe pour reprendre la synchronisation." : "Crée ton compte Kotoba (gratuit) avec ton e-mail et un mot de passe : tes cartes te suivent sur tous tes ordinateurs, sans rien configurer.";
  $("accSignup").hidden = relog;
  if (relog && !$("accEmail").value) $("accEmail").value = sync.email || "";
  $("driveAlt").hidden = relog;
  if (!sync.accountAvailable) $("driveAlt").open = true;
  $("accAdv").hidden = !(sync.connected && kotoba);
  $("syncWipe").textContent = kotoba ? "Se déconnecter et effacer mes données en ligne (le compte reste)" : "Se déconnecter et supprimer la copie du cloud";
  if (document.activeElement !== $("syncClient")) $("syncClient").value = sync.clientId || "";
  $("syncRedirect").textContent = sync.redirectUrl || "(indisponible dans ce navigateur)";
  $("syncPrefs").checked = sync.prefs !== false;
  $("syncYtKey").checked = sync.ytKey !== false;
  if (!sync.connected) return;
  $("syncEmail").textContent = (sync.email || "ton compte") + (kotoba ? " (compte Kotoba)" : " (Google Drive)");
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
$("syncOut").onclick = () => confirm("Se déconnecter ? Tes cartes restent sur cet appareil et dans ton compte.") && syncDo("Déconnexion…", { type: "syncDisconnect" }, "syncOut");
$("syncWipe").onclick = () => confirm("Supprimer la copie du cloud et se déconnecter ? Tes cartes restent sur cet appareil, mais tes autres appareils ne recevront plus rien.") && syncDo("Suppression…", { type: "syncDisconnect", deleteCloud: true }, "syncWipe");
$("syncPrefs").onchange = () => send({ type: "syncPrefs", on: $("syncPrefs").checked });
$("syncYtKey").onchange = () => send({ type: "syncYtKey", on: $("syncYtKey").checked });
$("syncCopy").onclick = () => navigator.clipboard.writeText($("syncRedirect").textContent).then(() => ($("syncCopy").textContent = "Copié ✓"));
drawSync();
setInterval(drawSync, 15000);

// ---------- Bibliothèque : quoi regarder ensuite ----------
let lib = [];
const libEsc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const covColor = (p) => (p >= 0.95 ? "#3b82f6" : p >= 0.88 ? "#22c55e" : p >= 0.8 ? "#f59e0b" : "#ef4444");
function libRow(e) {
  const c = kCoverage(e.counts, data.words), L = kCoverageLabel(c.pct), pct = Math.round(c.pct * 100);
  const gain = e.watched && e.pctWatched != null ? Math.round((c.pct - e.pctWatched) * 100) : 0;
  const src = e.source === "import" ? "importé" : e.source === "file" ? "fichier de sous-titres" : "piste de la vidéo";
  const detail = c.pct >= 0.9
    ? `${c.unknown} mot${c.unknown > 1 ? "s" : ""} nouveau${c.unknown > 1 ? "x" : ""} · tu devrais tout suivre`
    : `${c.unknown} mots nouveaux · apprends ${c.need > 1 ? `les <b>${c.need}</b> plus fréquents` : "le plus fréquent"} pour atteindre 90 %`;
  return `<div class="lrow" data-k="${e.key}">
    <div class="lt"><b>${libEsc(e.title)}</b><small>${libEsc(src)}${e.watched ? " · vu ✓" : ""}${gain >= 3 ? ` · <span style="color:#86efac">+${gain} points depuis que tu l'as vue</span>` : ""}</small></div>
    <div class="lb"><span class="bar"><i style="width:${pct}%;background:${covColor(c.pct)}"></i></span><b>${pct} %</b><span class="pill ${L.cls}">${L.text}</span></div>
    <div class="la">${c.unknown ? `<button data-a="prep">Préparer</button>` : ""}${e.url ? `<button data-a="open">Ouvrir</button>` : ""}<button data-a="seen" title="${e.watched ? "Marquer comme pas encore vu" : "Marquer comme vu"}">${e.watched ? "↺" : "Vu ✓"}</button><button class="x" data-a="del" title="Retirer de la bibliothèque">✕</button></div>
    <div class="ld">${detail}</div></div>`;
}
async function drawLibrary() {
  lib = await kGetLibrary();
  const cov = new Map(lib.map((e) => [e.key, kCoverage(e.counts, data.words).pct]));
  const todo = lib.filter((e) => !e.watched);
  const rec = todo.filter((e) => cov.get(e.key) >= 0.8 && cov.get(e.key) < 0.97)
    .sort((a, b) => Math.abs(cov.get(a.key) - 0.91) - Math.abs(cov.get(b.key) - 0.91)).slice(0, 3);
  $("libRec").innerHTML = !lib.length
    ? `<div class="card" style="padding:18px"><b>Ta bibliothèque est vide.</b><p class="muted">Importe les sous-titres japonais d'une série (un .zip de saison fonctionne), ou regarde une vidéo avec un fichier de sous-titres : Kotoba te dira quel épisode est à ta portée.</p></div>`
    : rec.length ? `<h3>Recommandé maintenant</h3>${rec.map(libRow).join("")}` : todo.length ? `<h3>Recommandé maintenant</h3><p class="muted">Rien entre 80 et 97 % pour l'instant : prépare les mots de l'épisode le plus proche, ou importe d'autres sous-titres.</p>` : "";
  const again = lib.filter((e) => e.watched && e.pctWatched != null && cov.get(e.key) - e.pctWatched >= 0.04).sort((a, b) => (cov.get(b.key) - b.pctWatched) - (cov.get(a.key) - a.pctWatched)).slice(0, 3);
  $("libAgain").innerHTML = again.length ? `<h3>À revoir : tu as progressé</h3><p class="muted">Ces vidéos te sont devenues plus faciles depuis que tu les as vues : les revoir consolide ce que tu as appris.</p>${again.map(libRow).join("")}` : "";
  const groups = new Map();
  for (const e of lib) { const g = e.group || (e.source === "import" ? "Imports" : "Vidéos regardées"); if (!groups.has(g)) groups.set(g, []); groups.get(g).push(e); }
  let html = lib.length ? "<h3>Toute la bibliothèque</h3>" : "";
  for (const [g, list] of [...groups].sort((a, b) => KotobaLibrary.natural(a[0], b[0]))) {
    list.sort((a, b) => (a.source === "import" && b.source === "import" ? KotobaLibrary.natural(a.title, b.title) : (b.seen || b.added) - (a.seen || a.added)));
    const avg = list.reduce((s, e) => s + cov.get(e.key), 0) / list.length;
    html += `<details class="lgrp" open><summary>${libEsc(g)} <span class="muted" style="font-weight:400">· ${list.length} vidéo${list.length > 1 ? "s" : ""} · ${Math.round(avg * 100)} % en moyenne</span></summary>${list.map(libRow).join("")}</details>`;
  }
  $("libAll").innerHTML = html;
  drawYT();
  const want = (location.hash.split("/")[1] || "");
  if (want && $("libPrep").dataset.k !== want && lib.some((e) => e.key === want)) openPrep(want);
}

// Préparer : les mots inconnus les plus fréquents de l'épisode, avec leur sens et une phrase d'exemple
let prepEntry = null;
async function openPrep(key) {
  const e = lib.find((x) => x.key === key);
  if (!e) return;
  prepEntry = e;
  const box = $("libPrep");
  box.dataset.k = key;
  box.hidden = false;
  const c = kCoverage(e.counts, data.words);
  const list = c.top.slice(0, Math.min(40, Math.max(15, c.need)));
  box.innerHTML = `<div style="display:flex;align-items:center;gap:10px"><h3 style="margin:0;flex:1">Préparer « ${libEsc(e.title)} »</h3><button data-a="close">Fermer</button></div>
    <p class="muted">Les mots inconnus les plus fréquents de cet épisode${c.need ? ` : en apprendre <b>${c.need}</b> fait passer ta compréhension de ${Math.round(c.pct * 100)} % à 90 %` : ""}. Coche ceux dont tu veux une carte, ou marque ceux que tu connais déjà.</p>
    <table class="prep"><thead><tr><th></th><th>Mot</th><th>Sens</th><th>Fois</th></tr></thead><tbody>
    ${list.map(([l, n], i) => `<tr data-l="${libEsc(l)}"><td><input type="checkbox" ${i < Math.max(c.need, 5) ? "checked" : ""}></td><td><span class="jp" style="font-size:18px">${libEsc(l)}</span> <span class="muted rd"></span></td><td><span class="mn muted">…</span><div class="ex jp">${libEsc((e.lines[e.ex[l]] || "").slice(0, 80))}</div></td><td>×${n}</td></tr>`).join("")}
    </tbody></table>
    <div class="toolbar" style="margin-top:12px"><button class="primary" data-a="cards">Créer les cartes cochées</button><button data-a="known">Je connais les mots cochés</button><span class="muted" id="prepMsg"></span></div>`;
  box.scrollIntoView({ behavior: "smooth", block: "start" });
  // sens et lecture : on retrouve chaque mot dans sa phrase d'exemple pour le chercher dans le dictionnaire
  for (const tr of box.querySelectorAll("tbody tr")) {
    if (prepEntry !== e) return;
    const l = tr.dataset.l, line = e.lines[e.ex[l]] || l;
    try {
      const r = await send({ type: "analyze", text: line });
      const tok = (r.lines || []).flat().find((t) => t.base === l) || { text: l, base: l, baseReading: "", reading: "" };
      const lk = await send({ type: "lookup", token: tok });
      const e0 = lk.entries && lk.entries[0];
      tr._tok = tok;
      tr._reading = e0 ? (e0.r.includes(tok.baseReading) ? tok.baseReading : e0.r[0]) : tok.baseReading || "";
      tr._meaning = e0 ? e0.s.slice(0, 3).map((s) => s[1]).join(" / ") : "";
      tr.querySelector(".rd").textContent = tr._reading && tr._reading !== l ? tr._reading : "";
      tr.querySelector(".mn").textContent = tr._meaning || "(pas dans le dictionnaire)";
    } catch { tr.querySelector(".mn").textContent = ""; }
  }
}
$("libPrep").addEventListener("click", async (ev) => {
  const a = ev.target.closest("button")?.dataset.a;
  if (!a || !prepEntry) return;
  const box = $("libPrep");
  if (a === "close") { box.hidden = true; box.dataset.k = ""; prepEntry = null; history.replaceState(null, "", "#regarder"); return; }
  const rows = [...box.querySelectorAll("tbody tr")].filter((tr) => tr.querySelector("input").checked);
  if (!rows.length) { $("prepMsg").textContent = "Coche au moins un mot."; return; }
  const e = prepEntry;
  if (a === "known") {
    for (const tr of rows) await send({ type: "setStatus", lemma: tr.dataset.l, status: "known" });
    $("prepMsg").textContent = `${rows.length} mot${rows.length > 1 ? "s" : ""} marqué${rows.length > 1 ? "s" : ""} comme connu${rows.length > 1 ? "s" : ""}.`;
  } else {
    let made = 0, dup = 0;
    for (const tr of rows) {
      const l = tr.dataset.l;
      const r = await send({ type: "addCard", card: { lemma: l, text: (tr._tok && tr._tok.text) || l, reading: tr._reading || "", meaning: tr._meaning || "", sentence: e.lines[e.ex[l]] || "", url: e.url || "", title: e.title, time: 0, image: "", rank: 0 } });
      if (r && r.duplicate) dup++; else if (r && r.ok) made++;
    }
    $("prepMsg").textContent = `${made} carte${made > 1 ? "s" : ""} créée${made > 1 ? "s" : ""}${dup ? ` (${dup} existai${dup > 1 ? "ent" : "t"} déjà)` : ""}. Révise-les avant de regarder l'épisode.`;
  }
  rows.forEach((tr) => { tr.style.opacity = ".45"; tr.querySelector("input").checked = false; });
});
document.addEventListener("click", async (ev) => {
  const b = ev.target.closest(".lrow button");
  if (!b) return;
  const key = b.closest(".lrow").dataset.k, e = lib.find((x) => x.key === key);
  if (!e) return;
  const a = b.dataset.a;
  if (a === "prep") { history.replaceState(null, "", "#regarder/" + key); openPrep(key); }
  else if (a === "open") window.open(e.url, "_blank", "noopener");
  else if (a === "seen") await send({ type: "libUpdate", key, patch: { watched: !e.watched } });
  else if (a === "del" && confirm(`Retirer « ${e.title} » de la bibliothèque ?`)) await send({ type: "libDelete", keys: [key] });
});
async function libImport(files) {
  const msg = $("libMsg");
  try {
    msg.textContent = "Lecture des fichiers…";
    const items = await KotobaLibrary.readFiles(files);
    if (!items.length) { msg.textContent = "Aucun fichier de sous-titres trouvé (.srt, .ass, .vtt, ou .zip qui en contient)."; return; }
    const entries = [];
    let skipped = 0;
    for (let i = 0; i < items.length; i++) {
      msg.textContent = `Analyse ${i + 1} / ${items.length} : ${items[i].name}…`;
      const e = await KotobaLibrary.buildEntry(items[i], async (texts) => (await send({ type: "analyzeMany", texts })).items || []);
      if (e) entries.push(e); else skipped++;
    }
    if (entries.length) await send({ type: "libSave", entries });
    msg.textContent = `${entries.length} épisode${entries.length > 1 ? "s" : ""} ajouté${entries.length > 1 ? "s" : ""}${skipped ? ` · ${skipped} fichier${skipped > 1 ? "s" : ""} ignoré${skipped > 1 ? "s" : ""} (pas de japonais)` : ""}.`;
  } catch (e) { msg.textContent = "Import impossible : " + (e.message || e); }
}
$("libImport").onclick = () => $("libFiles").click();
$("libFiles").onchange = () => { const f = [...$("libFiles").files]; $("libFiles").value = ""; if (f.length) libImport(f); };
addEventListener("dragover", (e) => { if (location.hash.startsWith("#regarder") && e.dataTransfer?.types?.includes("Files")) { e.preventDefault(); document.body.classList.add("drop"); } });
addEventListener("dragleave", (e) => { if (!e.relatedTarget) document.body.classList.remove("drop"); });
addEventListener("drop", (e) => { if (!location.hash.startsWith("#regarder")) return; e.preventDefault(); document.body.classList.remove("drop"); const f = [...(e.dataTransfer?.files || [])]; if (f.length) libImport(f); });

// ---------- Découvertes YouTube ----------
const fmtDur = (s) => (!s ? "" : s >= 3600 ? `${Math.floor(s / 3600)} h ${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`);
const fmtNum = (n) => (n >= 1e6 ? (n / 1e6).toFixed(1).replace(".", ",") + " M" : n >= 1e3 ? Math.round(n / 1e3) + " k" : String(n || 0));
let ytShowAll = false, ytShowAllChans = false, ytNote = null;
async function drawYT() {
  const box = $("ytBox");
  const st = await send({ type: "ytStatus" }).catch(() => ({}));
  if (!st.hasKey) {
    box.innerHTML = `<h3>Découvertes YouTube</h3><div class="card" style="padding:16px">Ajoute une vidéo ou une chaîne YouTube que tu aimes, et Kotoba cherchera des vidéos et des chaînes japonaises proches. Il faut d'abord une clé gratuite de l'API YouTube : <a href="#reglages" style="color:#93c5fd" onclick="setTimeout(()=>document.getElementById('ytset').scrollIntoView(),50)">Réglages → Découvertes YouTube</a>.</div>`;
    return;
  }
  const d = await chrome.storage.local.get(["ytSeeds", "ytDisc", "ytHide", "ytVidChan", "ytView"]);
  // filtres d'affichage : sources masquées (sans les supprimer) et chaîne choisie pour les vidéos
  const view = Object.assign({ hidden: {}, chan: "" }, d.ytView || {});
  const seeds = d.ytSeeds || [], disc = d.ytDisc || { videos: {}, channels: {} }, hide = d.ytHide || {}, vc = d.ytVidChan || {};
  // compréhension moyenne par chaîne, d'après les vidéos YouTube de la bibliothèque
  const per = {};
  for (const e of lib) {
    const p = KotobaYT.parseUrl(e.url || ""), ch = p && p.type === "video" && vc[p.id];
    if (!ch) continue;
    (per[ch] = per[ch] || []).push(kCoverage(e.counts, data.words).pct);
  }
  const chanPct = Object.fromEntries(Object.entries(per).map(([k, a]) => [k, a.reduce((x, y) => x + y, 0) / a.length]));
  const seedIds = new Set(seeds.map((s) => s.id));
  const libVids = new Set(Object.keys(vc));
  const seedTitle = Object.fromEntries(seeds.map((s) => [s.key, s.title]));
  const seen = (o) => (o.from || []).some((f) => !view.hidden[f.seed]);
  const hiddenCount = seeds.filter((s) => view.hidden[s.key]).length;
  const vidsAll = Object.values(disc.videos).filter((v) => !hide[v.id] && !seedIds.has(v.id) && !libVids.has(v.id) && seen(v) && KotobaYT.isJapanese(v))
    .map((v) => Object.assign({ r: KotobaYT.scoreVideo(v, chanPct) }, v)).filter((v) => v.r.score > -0.5).sort((a, b) => b.r.score - a.r.score);
  // chaînes des vidéos visibles, pour le filtre par chaîne
  const vidChans = new Map();
  for (const v of vidsAll) { const o = vidChans.get(v.channelId) || { title: v.channelTitle, n: 0 }; o.n++; vidChans.set(v.channelId, o); }
  if (view.chan && !vidChans.has(view.chan)) view.chan = "";
  const vids = view.chan ? vidsAll.filter((v) => v.channelId === view.chan) : vidsAll;
  const chans = Object.values(disc.channels).filter((c) => !hide[c.id] && !seedIds.has(c.id) && seen(c))
    .map((c) => Object.assign({ r: KotobaYT.scoreChannel(c, chanPct) }, c)).filter((c) => KotobaYT.isJapaneseChannel(c) && c.r.score > -0.5).sort((a, b) => b.r.score - a.r.score);
  const chansShown = ytShowAllChans ? chans.slice(0, 60) : chans.slice(0, 9);
  const why = (o) => {
    const f = (o.from || []).find((x) => !view.hidden[x.seed]) || (o.from || [])[0], src = f && seedTitle[f.seed];
    const base = f && f.kind === "channel" ? `même chaîne que « ${src} »` : src ? `proche de « ${src} »` : "";
    return [base, ...o.r.reasons].filter(Boolean).slice(0, 3).map(libEsc).join(" · ");
  };
  const shown = ytShowAll ? vids.slice(0, 60) : vids.slice(0, 12);
  box.innerHTML = `<h3>Découvertes YouTube</h3>
    <p class="muted">Ajoute une vidéo ou une chaîne japonaise que tu aimes : Kotoba cherche les autres vidéos de la chaîne et des contenus proches. Les nouveautés sont recherchées chaque jour. Le pourcentage exact d'une vidéo s'affiche quand tu l'ouvres avec des sous-titres.</p>
    <div class="ytadd"><input type="text" id="ytUrl" placeholder="Lien d'une vidéo ou d'une chaîne YouTube (ou @nom)"><button class="primary" id="ytAddBtn">Ajouter</button><button id="ytRefresh" title="Rechercher les nouveautés de toutes les sources">Actualiser</button></div>
    <div class="muted" id="ytMsg">${ytNote && Date.now() - ytNote.at < 15000 ? libEsc(ytNote.text) : `${st.searchesLeft} recherche${st.searchesLeft > 1 ? "s" : ""} restante${st.searchesLeft > 1 ? "s" : ""} aujourd'hui`}</div>
    ${seeds.length ? `<div class="muted" style="margin-top:8px;font-size:13px">Mes sources : clique sur une source pour l'afficher ou la masquer, « seule » pour n'afficher qu'elle.${hiddenCount ? ` <button id="ytShowAllSeeds" style="padding:2px 8px;font-size:12px">Tout afficher (${hiddenCount} masquée${hiddenCount > 1 ? "s" : ""})</button>` : ""}</div>
    <div class="chips">${seeds.map((s) => { const off = !!view.hidden[s.key]; return `<span class="${off ? "off" : ""}" title="${s.kw && s.kw.length ? "Mots-clés : " + libEsc(s.kw.join(", ")) : ""}"><button class="ytog" data-ytog="${s.key}" title="${off ? "Afficher" : "Masquer"} ses suggestions">${off ? "🙈" : "👁"} ${s.type === "channel" ? "📺" : "▶"} ${libEsc(s.title)}</button><button data-yonly="${s.key}" title="N'afficher que cette source">seule</button><button data-yrm="${s.key}" title="Retirer cette source (supprime ses suggestions)">✕</button></span>`; }).join("")}</div>` : ""}
    ${chans.length ? `<h3 style="margin-top:14px">Chaînes à découvrir</h3><div class="ygrid">${chansShown.map((c) => `<div class="ycard"><div class="ychan"><img src="${libEsc(c.thumb)}" alt="" loading="lazy"><div><div class="yt">${libEsc(c.title)}</div><small>${fmtNum(c.subs)} abonnés · ${fmtNum(c.videos)} vidéos</small></div></div><div class="yb"><span class="yr">${why(c)}</span><div class="ya"><button data-yopen="https://www.youtube.com/channel/${c.id}">Ouvrir</button><button data-yfollow="${c.id}">＋ Suivre</button><button class="x" data-yhide="${c.id}" title="Pas intéressé">✕</button></div></div></div>`).join("")}</div>${chans.length > chansShown.length ? `<button id="ytMoreChans">Afficher plus de chaînes (${chans.length - chansShown.length})</button>` : ""}` : ""}
    ${vidsAll.length ? `<div style="display:flex;align-items:center;gap:10px;margin-top:14px;flex-wrap:wrap"><h3 style="margin:0">Vidéos à découvrir</h3>${vidChans.size > 1 ? `<label class="muted" style="font-size:13px">Chaîne : <select id="ytChan"><option value="">toutes (${vidsAll.length})</option>${[...vidChans].sort((a, b) => b[1].n - a[1].n).map(([id, o]) => `<option value="${libEsc(id)}" ${id === view.chan ? "selected" : ""}>${libEsc(o.title)} (${o.n})</option>`).join("")}</select></label>` : ""}</div><div class="ygrid">${shown.map((v) => `<div class="ycard"><img src="${libEsc(v.thumb)}" alt="" loading="lazy"><div class="yb"><div class="yt" title="${libEsc(v.title)}">${libEsc(v.title)}</div><small>${libEsc(v.channelTitle)} · ${fmtDur(v.dur)}${v.views ? " · " + fmtNum(v.views) + " vues" : ""}</small><span class="yr">${why(v)}</span><div class="ya"><button class="primary" data-yopen="https://www.youtube.com/watch?v=${v.id}">Regarder</button><button class="x" data-yhide="${v.id}" title="Pas intéressé">✕</button></div></div></div>`).join("")}</div>${vids.length > shown.length ? `<button id="ytMore">Afficher plus (${vids.length - shown.length})</button>` : ""}` : seeds.length ? `<p class="muted">${hiddenCount ? "Aucune suggestion pour les sources affichées : clique sur une source masquée pour la réafficher." : "Pas encore de suggestions : clique sur « Actualiser »."}</p>` : ""}`;
}
const ytSay = (t) => { ytNote = { text: t, at: Date.now() }; const m = $("ytMsg"); if (m) m.textContent = t; };
async function ytDo(label, msg, okText) {
  ytSay(label);
  const r = await send(msg).catch((e) => ({ error: String(e.message || e) }));
  if (r && r.error) { ytSay(r.error); return r; }
  await drawYT();
  if (okText) ytSay(okText(r));
  return r;
}
$("ytBox").addEventListener("click", async (ev) => {
  const b = ev.target.closest("button");
  if (!b) return;
  if (b.id === "ytAddBtn") {
    const url = $("ytUrl").value.trim();
    if (!url) return ytSay("Colle d'abord le lien d'une vidéo ou d'une chaîne YouTube.");
    ytDo("Recherche de contenus proches…", { type: "ytAdd", url }, (r) => r.duplicate ? "Cette source est déjà dans ta liste." : `Ajouté : ${r.videos} vidéos et ${r.channels} chaînes trouvées${r.searched ? "" : " (recherches du jour épuisées : seulement la chaîne elle-même)"}.`);
  } else if (b.id === "ytRefresh") ytDo("Actualisation…", { type: "ytRefresh", force: true }, (r) => `${r.done} source${r.done > 1 ? "s" : ""} actualisée${r.done > 1 ? "s" : ""}${r.left ? ` · ${r.left} en attente de quota (demain)` : ""}.`);
  else if (b.id === "ytMore") { ytShowAll = true; drawYT(); }
  else if (b.id === "ytMoreChans") { ytShowAllChans = true; drawYT(); }
  else if (b.dataset.yrm) { if (confirm("Retirer cette source et ses suggestions ? (Pour seulement les masquer, clique sur son nom.)")) ytDo("Suppression…", { type: "ytRemove", key: b.dataset.yrm }); }
  else if (b.dataset.ytog || b.dataset.yonly || b.id === "ytShowAllSeeds") {
    const d = await chrome.storage.local.get(["ytView", "ytSeeds"]);
    const v = Object.assign({ hidden: {}, chan: "" }, d.ytView || {});
    if (b.id === "ytShowAllSeeds") v.hidden = {};
    else if (b.dataset.yonly) { v.hidden = {}; for (const s of d.ytSeeds || []) if (s.key !== b.dataset.yonly) v.hidden[s.key] = true; }
    else if (v.hidden[b.dataset.ytog]) delete v.hidden[b.dataset.ytog]; else v.hidden[b.dataset.ytog] = true;
    ytShowAll = false; ytShowAllChans = false;
    await chrome.storage.local.set({ ytView: v }); // le changement redessine la section
  }
  else if (b.dataset.yhide) { b.closest(".ycard").remove(); send({ type: "ytHide", id: b.dataset.yhide }); }
  else if (b.dataset.yopen) window.open(b.dataset.yopen, "_blank", "noopener");
  else if (b.dataset.yfollow) ytDo("Ajout de la chaîne…", { type: "ytAdd", url: b.dataset.yfollow }, (r) => `Chaîne suivie : ${r.videos} vidéos et ${r.channels} chaînes trouvées.`);
});
$("ytBox").addEventListener("change", async (e) => {
  if (e.target.id !== "ytChan") return;
  const d = await chrome.storage.local.get("ytView");
  ytShowAll = false;
  await chrome.storage.local.set({ ytView: Object.assign({ hidden: {}, chan: "" }, d.ytView || {}, { chan: e.target.value }) });
});
$("ytBox").addEventListener("keydown", (e) => { if (e.key === "Enter" && e.target.id === "ytUrl") $("ytAddBtn").click(); });
$("ytKeySave").onclick = async () => {
  $("ytKeyMsg").textContent = "Test de la clé…";
  const r = await send({ type: "ytSetKey", key: $("ytKey").value });
  $("ytKeyMsg").textContent = r.error ? r.error : $("ytKey").value.trim() ? "Clé enregistrée ✓" : "Clé supprimée.";
};
chrome.storage.local.get("ytCfg").then((d) => { if (d.ytCfg && d.ytCfg.key) $("ytKey").value = d.ytCfg.key; });

// ---------- Compte Kotoba ----------
const accSay = (t, id = "accMsg") => { $(id).textContent = t || ""; };
async function accDo(mode) {
  const email = $("accEmail").value.trim(), password = $("accPass").value;
  if (!email || !password) return accSay("Entre ton e-mail et ton mot de passe.");
  $("accLogin").disabled = $("accSignup").disabled = true;
  accSay(mode === "signup" ? "Création du compte…" : "Connexion…");
  try {
    const r = await send({ type: "accountAuth", mode, email, password });
    if (r && r.error) accSay(r.error);
    else if (r && r.confirm) accSay("Compte créé ! Clique sur le lien reçu par e-mail pour confirmer ton adresse (pense à regarder dans les indésirables).");
    else { $("accPass").value = ""; accSay(""); syncSay(syncResult(r)); }
  } catch (e) { accSay(String(e.message || e)); }
  $("accLogin").disabled = $("accSignup").disabled = false;
  await drawSync();
}
$("accLogin").onclick = () => accDo("login");
$("accSignup").onclick = () => accDo("signup");
$("accPass").addEventListener("keydown", (e) => { if (e.key === "Enter") accDo("login"); });
$("accForgot").onclick = async (e) => {
  e.preventDefault();
  const email = $("accEmail").value.trim();
  if (!email) return accSay("Entre d'abord ton adresse e-mail, puis clique de nouveau sur « Mot de passe oublié ? ».");
  accSay("Envoi…");
  const r = await send({ type: "accountRecover", email });
  accSay(r && r.error ? r.error : "Si un compte existe avec cette adresse, un e-mail vient de partir : clique sur son lien pour choisir un nouveau mot de passe.");
};
$("accChangePass").onclick = async () => {
  const p = $("accNewPass").value;
  accSay("Enregistrement…", "accMsg2");
  const r = await send({ type: "accountPassword", password: p });
  accSay(r && r.error ? r.error : "Mot de passe changé ✓", "accMsg2");
  if (!(r && r.error)) $("accNewPass").value = "";
};
$("accDelete").onclick = async () => {
  const typed = prompt("Ton compte Kotoba et toutes tes données en ligne seront supprimés définitivement. Tes cartes restent sur cet ordinateur.\n\nPour confirmer, tape SUPPRIMER :");
  if (typed !== "SUPPRIMER") return;
  accSay("Suppression…", "accMsg2");
  const r = await send({ type: "accountDelete" });
  accSay(r && r.error ? r.error : "", "accMsg2");
  await drawSync();
  if (!(r && r.error)) accSay("Compte supprimé. Tes cartes sont toujours sur cet ordinateur.");
};

load().then(showTab);
