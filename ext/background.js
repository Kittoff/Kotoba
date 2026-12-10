// Chrome : service worker + document caché. Firefox : page d'arrière-plan qui fait tout elle-même.
if (typeof importScripts === "function") importScripts("common.js", "sync.js", "drive.js", "syncbg.js");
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

// Les erreurs de la synchronisation sont renvoyées à l'interface sous forme { error }
const syncReply = (fn) => fn().catch((e) => ({ error: String((e && e.message) || e), code: e && e.code }));

async function handle(msg) {
  switch (msg.type) {
    case "syncStatus": return KotobaSyncBG.status();
    case "syncSetClientId": return KotobaSyncBG.setClientId(msg.clientId);
    case "syncConnect": return syncReply(() => KotobaSyncBG.connect({ clientId: msg.clientId }));
    case "syncNow": return syncReply(() => KotobaSyncBG.run({ interactive: true, force: !!msg.force }));
    case "syncPush": return syncReply(() => KotobaSyncBG.push());
    case "syncPull": return syncReply(() => KotobaSyncBG.pull());
    case "syncUndo": return syncReply(() => KotobaSyncBG.undo());
    case "syncPrefs": return KotobaSyncBG.setPrefs(msg.on);
    case "syncDisconnect": return syncReply(() => KotobaSyncBG.disconnect({ deleteCloud: !!msg.deleteCloud }));

    case "analyze":
    case "analyzeMany":
    case "translate":
    case "lookup":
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
        for (const k of ["watch", "lookups", "reviews", "again"]) if (msg[k]) patch[k] = msg[k];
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

    case "openReview":
      chrome.tabs.create({ url: chrome.runtime.getURL("review.html") });
      return { ok: true };
  }
  return { error: "message inconnu" };
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg.target === "offscreen") return false;
  handle(msg).then(sendResponse, (e) => sendResponse({ error: String(e.message || e) }));
  return true;
});

// Chrome n'injecte pas les extensions dans les onglets déjà ouverts : on le fait nous-mêmes
async function injectAll() {
  const tabs = await chrome.tabs.query({ url: ["http://*/*", "https://*/*", "file:///*"] });
  for (const t of tabs) {
    chrome.scripting.executeScript({ target: { tabId: t.id, allFrames: true }, files: ["content.js"] }).catch(() => {});
  }
}

chrome.runtime.onInstalled.addListener(async (d) => {
  await injectAll();
  if (d.reason === "install") chrome.tabs.create({ url: chrome.runtime.getURL("review.html#aide") });
});
