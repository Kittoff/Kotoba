const $ = (id) => document.getElementById(id);
let S;

async function save(patch) {
  const d = await chrome.storage.local.get("settings");
  S = Object.assign({}, KOTOBA_DEFAULTS, d.settings || {}, patch);
  await chrome.storage.local.set({ settings: S });
}

async function tab() {
  const [t] = await chrome.tabs.query({ active: true, currentWindow: true });
  return t;
}

async function toTab(msg) {
  const t = await tab();
  if (!t) return null;
  try { return await chrome.tabs.sendMessage(t.id, msg); } catch { return null; }
}

async function init() {
  const { settings, words, cards } = await kGetAll();
  S = settings;
  for (const k of ["enabled", "furigana", "furiganaKnown", "pauseOnHover", "colorNew", "sidebar", "dualBlur", "webLookup", "romaji", "pitch"]) {
    $(k).checked = !!S[k];
    $(k).onchange = () => save({ [k]: $(k).checked });
  }
  $("voiceLevel").value = S.voiceLevel || "doux";
  // ces choix s'appliquent au démarrage de la transcription : on la relance si elle tourne ici
  const restartLiveIfOn = async () => {
    const t = await tab();
    const st = await chrome.runtime.sendMessage({ type: "liveStatus" }).catch(() => ({}));
    if (t && st && st.on && st.tabId === t.id) { await toggleLive(); await toggleLive(); }
  };
  $("voiceLevel").onchange = async () => { await save({ voiceLevel: $("voiceLevel").value }); await restartLiveIfOn(); };
  $("engine").value = ["whisper", "local"].includes(S.transcribeEngine) ? S.transcribeEngine : "chrome";
  $("engine").onchange = async () => { await save({ transcribeEngine: $("engine").value }); await restartLiveIfOn(); };
  $("mode").value = S.frOnly ? "fr" : S.dual ? "both" : "ja";
  $("mode").onchange = () => {
    const v = $("mode").value;
    save({ dual: v === "both", frOnly: v === "fr" });
  };
  for (const k of ["fontSize", "position"]) {
    $(k).value = S[k];
    $(k).oninput = () => save({ [k]: +$(k).value });
  }
  const showOffset = () => ($("offset").textContent = `${(S.offset || 0).toLocaleString("fr-FR")} s`);
  showOffset();
  $("minus").onclick = async () => { await save({ offset: Math.round(((S.offset || 0) - 0.5) * 10) / 10 }); showOffset(); };
  $("plus").onclick = async () => { await save({ offset: Math.round(((S.offset || 0) + 0.5) * 10) / 10 }); showOffset(); };

  const now = Date.now();
  $("due").textContent = cards.filter((c) => c.due <= now).length;
  $("ncards").textContent = cards.length;
  $("nknown").textContent = Object.values(words).filter((s) => s === "known").length;
  // Quoi regarder ensuite : l'épisode non vu le plus proche de 90 % de compréhension
  kGetLibrary().then((lib) => {
    const todo = lib.filter((e) => !e.watched).map((e) => ({ e, p: kCoverage(e.counts, words).pct })).filter((x) => x.p >= 0.75);
    if (!todo.length) return;
    todo.sort((a, b) => Math.abs(a.p - 0.91) - Math.abs(b.p - 0.91));
    const { e, p } = todo[0], el = $("nextLine");
    el.hidden = false;
    el.innerHTML = `▶ <b>À regarder ensuite</b> : ${kEsc(e.title)} <span style="color:#86efac">— ${Math.round(p * 100)} % compris</span>`;
    el.onclick = () => chrome.tabs.create({ url: chrome.runtime.getURL("review.html#regarder" + (p < 0.9 ? "/" + e.key : "")) });
  }).catch(() => {});
  chrome.runtime.sendMessage({ type: "syncStatus" }).then((s) => {
    if (!s || !s.connected) return;
    const bad = s.blocked ? "en pause : confirmation nécessaire" : s.needsAuth ? "reconnexion nécessaire" : s.lastError ? "erreur" : "";
    const el = $("syncLine");
    el.hidden = false;
    el.textContent = bad ? "⚠ Synchronisation " + bad : "☁ Synchronisé" + (s.lastSync ? " (" + Math.max(1, Math.round((Date.now() - s.lastSync) / 60000)) + " min)" : "");
    el.style.color = bad ? "#fbbf24" : "";
    el.onclick = () => chrome.tabs.create({ url: chrome.runtime.getURL("review.html#reglages") });
  }).catch(() => {});
  $("review").onclick = () => chrome.tabs.create({ url: chrome.runtime.getURL("review.html") });
  $("podcast").onclick = async () => {
    // si l'onglet ouvert est un épisode Spotify ou Apple Podcasts, on le reprend directement
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const url = /^https:\/\/(open\.spotify\.com\/(intl-[a-z]+\/)?episode\/|podcasts\.apple\.com\/)/.test(tab?.url || "") ? "#" + encodeURIComponent(tab.url) : "";
    chrome.tabs.create({ url: chrome.runtime.getURL("podcast.html" + url) });
  };
  $("stats").onclick = () => chrome.tabs.create({ url: chrome.runtime.getURL("review.html#stats") });
  setupTranslatorModel();
  $("trTest").onclick = async () => {
    $("trTestMsg").textContent = "…";
    const r = await chrome.runtime.sendMessage({ type: "translate", text: "今日はいい天気ですね。" }).catch((e) => ({ error: e.message }));
    $("trTestMsg").textContent = r && r.text ? "✓ « " + r.text + " »" : "✗ " + String((r && r.error) || "pas de réponse").replace(/^Error: /, "");
  };

  $("file").onclick = () => $("fileInput").click();
  $("fileInput").onchange = async () => {
    const f = $("fileInput").files[0];
    if (!f) return;
    const r = await toTab({ type: "loadSubs", text: await f.text(), name: f.name });
    $("src").innerHTML = r && r.ok ? `Fichier chargé : <b>${kEsc(f.name)}</b>` : "Aucune vidéo trouvée dans cet onglet, ou fichier illisible.";
  };
  $("clear").onclick = async () => { await toTab({ type: "clearSubs" }); refresh(); };
  $("live").onclick = () => toggleLive();
  setupSpotify();
  if (!chrome.tabCapture) {
    // Firefox : pas de capture du son d'un onglet, et la fenêtre se ferme quand on choisit un fichier
    $("live").disabled = true;
    $("isoRow").style.display = "none";
    $("engineRow").style.display = "none";
    $("live").textContent = "🎙 Transcription automatique : Chrome uniquement";
    $("liveMsg").textContent = "Firefox ne permet pas encore de transcrire le son d'une vidéo.";
    $("file").textContent = "📄 Charger un fichier : bouton 📄 sous les sous-titres";
    $("file").onclick = () => { $("liveMsg").textContent = "Sur Firefox, utilise le bouton 📄 Fichier qui apparaît en survolant les sous-titres de la vidéo."; };
  } else drawLive();
  // Firefox peut ne pas avoir accordé l'accès aux sites
  if (chrome.permissions && !(await chrome.permissions.contains({ origins: ["<all_urls>"] }))) {
    const b = document.createElement("button");
    b.className = "primary";
    b.textContent = "Autoriser Kotoba sur tous les sites";
    b.onclick = async () => { if (await chrome.permissions.request({ origins: ["<all_urls>"] })) location.reload(); };
    $("src").before(b);
    $("src").innerHTML = "Kotoba a besoin de ton accord pour lire les sous-titres des sites.";
    return;
  }
  refresh();
}

// Traducteur hors ligne de Chrome : le modèle japonais → français se télécharge une fois (clic requis)
async function setupTranslatorModel() {
  const box = $("trModel");
  if (!("Translator" in self)) return;
  let a;
  try { a = await Translator.availability({ sourceLanguage: "ja", targetLanguage: "fr" }); } catch { return; }
  if (a === "available" || a === "unavailable") return;
  box.style.display = "";
  box.innerHTML = `Traduction hors ligne (plus rapide, sans Internet) : <button id="trDl">Télécharger le modèle</button>`;
  $("trDl").onclick = async () => {
    box.textContent = "Téléchargement du modèle…";
    try {
      await Translator.create({
        sourceLanguage: "ja", targetLanguage: "fr",
        monitor(m) { m.addEventListener("downloadprogress", (e) => { box.textContent = `Téléchargement du modèle… ${Math.round(e.loaded * 100)} %`; }); },
      });
      box.textContent = "Traduction hors ligne prête ✓";
    } catch (e) { box.textContent = "Téléchargement impossible : " + (e.message || e); }
  };
}

let vadTimer = null;
async function drawLive() {
  const t = await tab();
  const st = await chrome.runtime.sendMessage({ type: "liveStatus" }).catch(() => ({}));
  const on = st && st.on && st.tabId === t?.id;
  $("live").classList.toggle("on", !!on);
  $("live").textContent = on ? "■ Arrêter la transcription automatique" : "🎙 Transcription automatique (sans sous-titres)";
  $("monRow").style.display = on && st.iso ? "" : "none";
  clearInterval(vadTimer);
  $("whisperInfo").style.display = "none";
  if (on) {
    if (st.iso) {
      $("monitor").checked = !!st.monitoring;
      $("monitor").onchange = () => chrome.runtime.sendMessage({ type: "liveConfig", monitor: $("monitor").checked });
    }
    const W = await kGetWhisper();
    const price = KOTOBA_WHISPER_PRICE[W.model];
    const tick = async () => {
      const s2 = await chrome.runtime.sendMessage({ type: "liveStatus" }).catch(() => null);
      if (!s2 || !s2.on) return;
      if (s2.iso) $("vad").textContent = `· voix détectée ${s2.vad} %`;
      const w = s2.whisper;
      if (w) {
        $("whisperInfo").style.display = "";
        if (w.local) {
          const dev = w.device === "webgpu" ? "carte graphique" : w.device === "wasm" ? "processeur" : "";
          $("whisperInfo").textContent = w.lastError ? "⚠ " + w.lastError
            : w.loading ? "Whisper local : chargement du modèle (quelques secondes, plus au premier lancement)…"
            : `Whisper local actif${dev ? " (" + dev + ")" : ""}` + (w.ok ? ` · dernière phrase : ${w.lastDur.toFixed(1)} s de voix traitées en ${(w.lastMs / 1000).toFixed(1)} s` : " · en attente de parole");
        } else {
          const min = w.sentSec / 60;
          const cost = price ? ` ≈ ${(min * price).toFixed(3)} $` : "";
          $("whisperInfo").textContent = (w.lastError ? "⚠ " + w.lastError : `Whisper actif : ${min.toFixed(1)} min envoyées${cost}`);
        }
      }
    };
    tick();
    vadTimer = setInterval(tick, 700);
  }
  if (on) $("liveMsg").textContent = "Le son de l'onglet est transcrit en direct (environ 1 à 2 s de décalage)." + (st.iso ? "" : " Sans isolation des voix.");
  else if (st && st.on) $("liveMsg").textContent = "Transcription en cours dans un autre onglet (elle sera déplacée ici).";
}

// fallback : si le moteur choisi n'est pas prêt, on démarre avec la reconnaissance de Chrome au lieu de ne rien faire
async function toggleLive(fallback) {
  const t = await tab();
  const msg = $("liveMsg");
  if (!t) return false;
  let started = false, note = "";
  const st = await chrome.runtime.sendMessage({ type: "liveStatus" }).catch(() => ({}));
  if (st && st.on && st.tabId === t.id) {
    await chrome.runtime.sendMessage({ type: "liveStop" });
  } else {
    msg.textContent = "Démarrage…";
    try {
      const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: t.id });
      let engine = ["whisper", "local"].includes(S.transcribeEngine) ? S.transcribeEngine : "chrome";
      const W = await kGetWhisper();
      const L = await kGetLocal();
      const goSettings = () => { $("goSet").onclick = (e) => { e.preventDefault(); chrome.tabs.create({ url: chrome.runtime.getURL("review.html#reglages") }); }; };
      if (fallback === true) {
        if (engine === "local" && L.ready !== L.model + "|" + L.quality) { engine = "chrome"; note = "Whisper local n'est pas installé : reconnaissance de Chrome utilisée (moins précise)."; }
        if (engine === "whisper" && !W.key) { engine = "chrome"; note = "Pas de clé API : reconnaissance de Chrome utilisée (moins précise)."; }
      }
      if (engine === "whisper" && !W.key) {
        msg.innerHTML = `Whisper API a besoin d'une clé OpenAI : <a href="#" id="goSet">ouvrir les Réglages</a>.`;
        goSettings();
        return;
      }
      if (engine === "local" && L.ready !== L.model + "|" + L.quality) {
        msg.innerHTML = `Whisper local : le modèle n'est pas encore téléchargé. <a href="#" id="goSet">Ouvrir les Réglages</a> pour le télécharger (une seule fois).`;
        goSettings();
        return;
      }
      const opts = { voiceLevel: S.voiceLevel || "doux", engine, whisper: engine === "whisper" ? { key: W.key, url: W.url, model: W.model, preview: W.preview } : null, local: engine === "local" ? { model: L.model, quality: L.quality, preview: L.preview } : null };
      const r = await chrome.runtime.sendMessage({ type: "liveStart", streamId, tabId: t.id, lang: "ja-JP", opts });
      started = !(r && r.error);
      msg.textContent = r && r.error ? "Impossible de démarrer : " + r.error : (S.voiceLevel || "doux") !== "off" && r && r.iso === false ? "Isolation des voix indisponible : transcription sans filtre anti-bruit." : "";
    } catch (e) {
      msg.textContent = "Impossible de capturer le son de cet onglet : " + (e.message || e);
    }
  }
  await drawLive();
  setTimeout(refresh, 600);
  return started && { note };
}

// Spotify : la transcription écoute l'onglet, et le texte s'affiche dans la page Podcasts
async function setupSpotify() {
  if (!chrome.tabCapture) return;
  const t = await tab();
  if (!/^https:\/\/open\.spotify\.com\//.test(t?.url || "")) return;
  $("spRow").style.display = "";
  $("spLive").onclick = async () => {
    $("spLive").disabled = true;
    $("spMsg").textContent = "Démarrage…";
    const st = await chrome.runtime.sendMessage({ type: "liveStatus" }).catch(() => ({}));
    let run = st && st.on && st.tabId === t.id ? { note: "" } : await toggleLive(true);
    $("spLive").disabled = false;
    // l'échec s'affiche juste sous le bouton, pas plus haut dans le menu
    if (!run) return void ($("spMsg").textContent = $("liveMsg").textContent || "La transcription n'a pas démarré.");
    $("spMsg").textContent = "";
    chrome.tabs.create({ url: chrome.runtime.getURL("podcast.html#direct=" + t.id + (run.note ? "&note=" + encodeURIComponent(run.note) : "")) });
  };
}

async function probe(tabId) {
  const res = await chrome.scripting.executeScript({
    target: { tabId, allFrames: true },
    func: () => (window.__kotobaStatus ? window.__kotobaStatus() : null),
  });
  return res.map((r) => r.result);
}

async function refresh() {
  const box = $("src");
  const t = await tab();
  if (!t || !/^(https?|file):/.test(t.url || "")) {
    document.body.classList.add("off");
    box.innerHTML = "Kotoba ne fonctionne pas sur cette page (page interne du navigateur).";
    return;
  }
  let frames;
  try { frames = await probe(t.id); } catch (e) {
    document.body.classList.add("off");
    box.innerHTML = "Kotoba n'a pas accès à cette page.<br><span class='muted'>" + kEsc(e.message) + "</span>";
    return;
  }
  // Extension pas encore chargée dans l'onglet (ouvert avant l'installation) : on l'injecte
  if (!frames.some(Boolean)) {
    try { await chrome.scripting.executeScript({ target: { tabId: t.id, allFrames: true }, files: ["content.js"] }); } catch {}
    await new Promise((r) => setTimeout(r, 900));
    try { frames = await probe(t.id); } catch { frames = []; }
  }
  const st = frames.find((f) => f && f.video) || frames.find(Boolean);
  if (!st) {
    document.body.classList.add("off");
    box.innerHTML = "Kotoba n'arrive pas à se charger sur cette page.<br>Recharge la page (F5) puis rouvre cette fenêtre.";
    return;
  }
  if (!st.video) {
    document.body.classList.add("off");
    box.innerHTML = "Aucune vidéo détectée dans cet onglet.<br>Lance la vidéo (lecteur visible à l'écran), puis rouvre cette fenêtre. Si ça persiste, recharge la page (F5).";
    return;
  }
  document.body.classList.remove("off");
  if (!st.enabled) { box.innerHTML = "Vidéo détectée, mais Kotoba est <b>désactivé</b> (interrupteur en haut à droite)."; return; }
  if (st.live && !st.text) {
    box.innerHTML = "Sous-titres : <b>Transcription automatique</b><br><span class='muted'>En attente de paroles…</span>";
  } else if (st.text) {
    box.innerHTML = `Sous-titres : <b>${kEsc(st.source)}</b><br><span class="muted">« ${kEsc(st.text)} »${st.analyzed ? "" : " (analyse en cours…)"}</span>`;
  } else if (st.source) {
    box.innerHTML = `Source trouvée : <b>${kEsc(st.source)}</b>, mais pas de texte japonais en ce moment.<br>`
      + (st.nativeText ? `Le lecteur affiche : « ${kEsc(st.nativeText)} » → choisis la piste <b>japonaise</b> dans les sous-titres du lecteur.` : "Active les sous-titres <b>japonais</b> dans le lecteur (bouton CC / sous-titres) et laisse la vidéo tourner.");
  } else {
    box.innerHTML = "Vidéo détectée, <b>pas de sous-titres japonais</b>.<br>Clique sur 🎙 Transcription automatique, active les sous-titres japonais du lecteur, ou charge un fichier.";
  }
}

init();
