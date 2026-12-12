// Chrome : service worker + document caché. Firefox : page d'arrière-plan qui fait tout elle-même.
if (typeof importScripts === "function") importScripts("common.js", "sync.js", "drive.js", "account.js", "syncbg.js", "yt.js", "ytbg.js");
const HAS_OFFSCREEN = !!(chrome.offscreen && chrome.offscreen.createDocument);
const NO_LIVE = "La transcription automatique n'est disponible que dans Chrome (Firefox ne sait pas encore transcrire le son).";

let creating = null;
async function ensureOffscreen() {
  if (await chrome.offscreen.hasDocument()) return;
  if (!creating) {
    creating = chrome.offscreen
      .createDocument({
        url: "offscreen.html",
        reasons: ["DOM_PARSER", "USER_MEDIA"],
        justification: "Découpage du japonais, dictionnaire et transcription du son de la vidéo",
      })
      .catch((e) => {
        if (!/single offscreen/i.test(String(e))) throw e;
      })
      .finally(() => (creating = null));
  }
  await creating;
}

// Statistiques par jour : { "2026-12-04": { watch, lookups, reviews, again, newCards, known } }
async function bumpStats(patch, words) {
  const d = await chrome.storage.local.get(words ? ["stats"] : ["stats", "words"]);
  const stats = d.stats || {};
  const w = words || d.words || {};
  const day = kToday();
  const s = stats[day] || {};
  for (const [k, v] of Object.entries(patch)) s[k] = (s[k] || 0) + v;
  s.known = Object.values(w).filter((x) => x === "known").length;
  stats[day] = s;
  await chrome.storage.local.set({ stats });
}

// Les écritures passent toutes par ici pour éviter qu'elles se marchent dessus
let queue = Promise.resolve();
function serial(fn) {
  const p = queue.then(fn, fn);
  queue = p.catch(() => {});
  return p;
}

KotobaSyncBG.init({ serial });
KotobaYTBG.init({ serial, analyze: async (text) => (await handle({ type: "analyze", text })).lines || [] });

// Les erreurs de la synchronisation sont renvoyées à l'interface sous forme { error }
const syncReply = (fn) => fn().catch((e) => ({ error: String((e && e.message) || e), code: e && e.code }));

async function handle(msg) {
  switch (msg.type) {
    case "syncStatus": return KotobaSyncBG.status();
    // Découvertes YouTube
    case "ytStatus": return KotobaYTBG.status();
    case "ytSetKey": return syncReply(() => KotobaYTBG.setKey(msg.key));
    case "ytAdd": return syncReply(() => KotobaYTBG.addSeed(msg.url));
    case "ytRemove": return syncReply(() => KotobaYTBG.removeSeed(msg.key));
    case "ytRefresh": return syncReply(() => KotobaYTBG.refresh(!!msg.force));
    case "ytHide": return KotobaYTBG.hide(msg.id);
    case "syncSetClientId": return KotobaSyncBG.setClientId(msg.clientId);
    case "syncConnect": return syncReply(() => KotobaSyncBG.connect({ clientId: msg.clientId }));
    case "accountAuth": return syncReply(() => KotobaSyncBG.account({ mode: msg.mode, email: msg.email, password: msg.password }));
    case "accountLink": return syncReply(() => KotobaSyncBG.fromLink(msg.params));
    case "accountRecover": return syncReply(() => KotobaSyncBG.recover(msg.email));
    case "accountPassword": return syncReply(() => KotobaSyncBG.setPassword(msg.password));
    case "accountDelete": return syncReply(() => KotobaSyncBG.deleteAccount());
    case "syncNow": return syncReply(() => KotobaSyncBG.run({ interactive: true, force: !!msg.force }));
    case "syncPush": return syncReply(() => KotobaSyncBG.push());
    case "syncPull": return syncReply(() => KotobaSyncBG.pull());
    case "syncUndo": return syncReply(() => KotobaSyncBG.undo());
    case "syncPrefs": return KotobaSyncBG.setPrefs(msg.on);
    case "syncYtKey": return KotobaSyncBG.setYtKey(msg.on);
    case "syncDisconnect": return syncReply(() => KotobaSyncBG.disconnect({ deleteCloud: !!msg.deleteCloud }));

    case "analyze":
    case "analyzeMany":
    case "translate":
    case "lookup":
    case "pitchMany":
      if (!HAS_OFFSCREEN) return kotobaEngine.handle(msg);
      await ensureOffscreen();
      return chrome.runtime.sendMessage({ ...msg, target: "offscreen" });

    case "setStatus":
      return serial(async () => {
        const { words } = await chrome.storage.local.get("words");
        const w = words || {};
        if (msg.status) w[msg.lemma] = msg.status;
        else delete w[msg.lemma];
        await chrome.storage.local.set({ words: w });
        await bumpStats({}, w);
        return { ok: true };
      });

    // Compteurs du jour : temps de visionnage, recherches, révisions…
    case "stat":
      return serial(async () => {
        const patch = {};
        for (const k of ["watch", "lookups", "reviews", "again", "shadow"]) if (msg[k]) patch[k] = msg[k];
        await bumpStats(patch);
        return { ok: true };
      });

    case "addCard":
      return serial(async () => {
        const { settings, words, cards } = await kGetAll();
        const exists = cards.find((c) => c.lemma === msg.card.lemma);
        if (exists) return { ok: true, duplicate: true };
        const card = Object.assign({ id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), created: Date.now(), due: Date.now(), interval: 0, ease: 2.5, reps: 0, lapses: 0 }, msg.card);
        cards.push(card);
        words[card.lemma] = "learning";
        await chrome.storage.local.set({ cards, words });
        await bumpStats({ newCards: 1 }, words);
        if (settings.ankiAuto) {
          kAnkiSend([card], settings)
            .then(() => serial(async () => {
              const d = await chrome.storage.local.get("cards");
              const cs = d.cards || [];
              const c = cs.find((x) => x.id === card.id);
              if (c) c.anki = true;
              await chrome.storage.local.set({ cards: cs });
            }))
            .catch(() => {});
        }
        return { ok: true };
      });

    case "ankiSync":
      return serial(async () => {
        const { settings, cards } = await kGetAll();
        const todo = cards.filter((c) => !c.anki);
        const sent = await kAnkiSend(todo, settings);
        for (const c of cards) if (sent.includes(c.id)) c.anki = true;
        await chrome.storage.local.set({ cards });
        return { ok: true, count: sent.length };
      });

    case "liveStart":
      if (!HAS_OFFSCREEN) return { error: NO_LIVE };
      await ensureOffscreen();
      return chrome.runtime.sendMessage({ ...msg, target: "offscreen" });

    case "liveStop":
    case "liveStatus":
    case "liveConfig":
      if (!HAS_OFFSCREEN || !(await chrome.offscreen.hasDocument())) return { on: false };
      return chrome.runtime.sendMessage({ ...msg, target: "offscreen" });

    // Messages du document caché vers l'onglet de la vidéo
    case "liveText":
    case "liveState":
      chrome.tabs.sendMessage(msg.tabId, { ...msg, type: msg.type === "liveText" ? "liveSub" : "liveState" }).catch(() => {});
      if (msg.type === "liveState") chrome.action.setBadgeText({ tabId: msg.tabId, text: msg.on ? "REC" : "" }).catch(() => {});
      return { ok: true };

    // Coach de prononciation : micro et transcription dans le document caché
    case "coachStart": {
      if (!HAS_OFFSCREEN) return { error: "Le coach de prononciation n'est disponible que dans Chrome pour l'instant.", code: "engine" };
      await ensureOffscreen();
      return chrome.runtime.sendMessage({ ...msg, target: "offscreen", engine: await coachEngine() });
    }
    case "coachStop":
    case "coachCancel":
    case "coachPlay":
      if (!HAS_OFFSCREEN || !(await chrome.offscreen.hasDocument())) return { error: "Rien en cours." };
      return chrome.runtime.sendMessage({ ...msg, target: "offscreen" });
    case "coachEvent":
      chrome.tabs.sendMessage(msg.tabId, msg).catch(() => {});
      return { ok: true };
    case "openMicPerm":
      await chrome.windows.create({ url: chrome.runtime.getURL("mic.html"), type: "popup", width: 480, height: 420 });
      return { ok: true };

    // Bibliothèque : une clé de stockage par vidéo (les onglets ne reçoivent que ce qui change)
    case "libSave":
      return serial(async () => {
        const list = msg.entries || [msg.entry];
        const { libIdx, words } = await chrome.storage.local.get(["libIdx", "words"]);
        const idx = libIdx || [];
        const keys = list.map((e) => kLibKey(e.id));
        const old = await chrome.storage.local.get(keys);
        const set = {};
        list.forEach((e, i) => {
          const k = keys[i], o = old[k];
          const now = Date.now();
          const v = Object.assign({}, o || {}, e, {
            key: k,
            added: (o && o.added) || now,
            seen: e.source === "import" ? (o && o.seen) || 0 : now,
            watched: !!((o && o.watched) || e.watched),
            group: (o && o.group) || e.group || "",
            pctFirst: o && o.pctFirst != null ? o.pctFirst : kCoverage(e.counts, words || {}).pct,
          });
          set[k] = v;
          if (!idx.includes(k)) idx.push(k);
        });
        set.libIdx = idx;
        await chrome.storage.local.set(set);
        return { ok: true, keys };
      });
    case "libUpdate":
      return serial(async () => {
        const k = msg.key || kLibKey(msg.id), d = await chrome.storage.local.get(k);
        if (!d[k]) return { error: "introuvable" };
        const patch = Object.assign({}, msg.patch);
        // compréhension au moment où la vidéo a été vue : sert à montrer les progrès (« à revoir »)
        if (patch.watched && !d[k].watched) patch.pctWatched = kCoverage(d[k].counts, (await chrome.storage.local.get("words")).words || {}).pct;
        if (patch.watched === false) patch.pctWatched = null;
        await chrome.storage.local.set({ [k]: Object.assign(d[k], patch) });
        return { ok: true };
      });
    case "libDelete":
      return serial(async () => {
        const { libIdx } = await chrome.storage.local.get("libIdx");
        await chrome.storage.local.remove(msg.keys);
        await chrome.storage.local.set({ libIdx: (libIdx || []).filter((k) => !msg.keys.includes(k)) });
        return { ok: true };
      });

    case "openReview":
      chrome.tabs.create({ url: chrome.runtime.getURL("review.html" + (msg.hash ? "#" + msg.hash : "")) });
      return { ok: true };
  }
  return { error: "message inconnu" };
}

// Moteur de transcription du coach : Whisper local s'il est prêt, sinon l'API si c'est le moteur choisi, sinon Chrome
async function coachEngine() {
  const { settings } = await chrome.storage.local.get("settings");
  const S = settings || {};
  const L = await kGetLocal();
  if (L.ready && L.ready === L.model + "|" + L.quality) return { engine: "local", local: { model: L.model, quality: L.quality }, preview: L.preview };
  const W = await kGetWhisper();
  if (S.transcribeEngine === "whisper" && W.key) return { engine: "whisper", whisper: { key: W.key, url: W.url, model: W.model }, preview: W.preview };
  return { engine: "chrome" };
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.target === "offscreen") return false;
  if (/^coach(Start|Stop|Cancel|Play)$/.test(msg.type) && sender.tab) msg.tabId = sender.tab.id;
  handle(msg).then(sendResponse, (e) => sendResponse({ error: String(e.message || e) }));
  return true;
});

// Chrome n'injecte pas les extensions dans les onglets déjà ouverts : on le fait nous-mêmes
async function injectAll() {
  const tabs = await chrome.tabs.query({ url: ["http://*/*", "https://*/*", "file:///*"] });
  for (const t of tabs) {
    chrome.scripting.executeScript({ target: { tabId: t.id, allFrames: true }, files: chrome.runtime.getManifest().content_scripts[0].js }).catch(() => {});
  }
}

chrome.runtime.onInstalled.addListener(async (d) => {
  await injectAll();
  if (d.reason === "install") chrome.tabs.create({ url: chrome.runtime.getURL("review.html#aide") });
});
