// Découvertes YouTube : à partir des vidéos et chaînes ajoutées par l'utilisateur, recherche de vidéos et de chaînes
// japonaises proches grâce à l'API YouTube Data v3 (clé gratuite de l'utilisateur). Fonctions pures + client HTTP.
(function (global) {
  const cfg = { base: "https://www.googleapis.com/youtube/v3" };
  const JP = /[぀-ヿ㐀-鿿]/;

  // ---------- Liens ----------
  // -> { type: "video", id } | { type: "channel", id } | { type: "handle", handle } | null
  function parseUrl(s) {
    s = String(s || "").trim();
    if (/^UC[\w-]{22}$/.test(s)) return { type: "channel", id: s };
    if (/^@[\w.\-぀-ヿ㐀-鿿]+$/.test(s)) return { type: "handle", handle: s };
    if (/^[\w-]{11}$/.test(s)) return { type: "video", id: s };
    let u;
    try { u = new URL(/^https?:/i.test(s) ? s : "https://" + s); } catch { return null; }
    const h = u.hostname.replace(/^(www|m|music)\./, "");
    if (h === "youtu.be") { const id = u.pathname.slice(1, 12); return /^[\w-]{11}$/.test(id) ? { type: "video", id } : null; }
    if (h !== "youtube.com") return null;
    const v = u.searchParams.get("v");
    if (v && /^[\w-]{11}$/.test(v)) return { type: "video", id: v };
    const p = decodeURIComponent(u.pathname);
    let m;
    if ((m = /^\/(?:shorts|live|embed)\/([\w-]{11})/.exec(p))) return { type: "video", id: m[1] };
    if ((m = /^\/channel\/(UC[\w-]{22})/.exec(p))) return { type: "channel", id: m[1] };
    if ((m = /^\/(@[^/]+)/.exec(p))) return { type: "handle", handle: m[1] };
    return null;
  }

  // ISO 8601 (PT1H2M3S) -> secondes
  function duration(iso) {
    const m = /^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(iso || "");
    return m ? (+m[1] || 0) * 86400 + (+m[2] || 0) * 3600 + (+m[3] || 0) * 60 + (+m[4] || 0) : 0;
  }
  // la langue de la piste audio, si elle est indiquée, fait foi ; sinon le titre
  // Chaîne japonaise : langue déclarée japonaise, sinon titre et description majoritairement en japonais
  // (une chaîne en anglais qui parle du Japon, avec quelques mots japonais, est écartée)
  function isJapaneseChannel(c) {
    if (c.lang) return /^ja/i.test(c.lang);
    const count = (s, re) => (String(s || "").match(re) || []).length;
    const JPG = /[぀-ヿ㐀-鿿]/g, LAT = /[A-Za-z]/g;
    const all = (c.title || "") + " " + (c.desc || "");
    const jp = count(all, JPG), lat = count(all, LAT);
    if (!jp) return false;
    const share = jp / (jp + lat / 3); // un mot anglais ~ 3 lettres pour un caractère japonais
    return JP.test(c.title || "") ? share >= 0.35 : share >= 0.6;
  }
  const isJapanese = (v) => (v.audioLang ? /^ja/i.test(v.audioLang) : v.lang ? /^ja/i.test(v.lang) : JP.test(v.title || ""));

  // Mots-clés de recherche : étiquettes de la vidéo, sinon les noms les plus parlants du titre (analysé)
  const STOP = new Set(["動画", "チャンネル", "公式", "日本", "日本語", "今日", "最新", "回", "話", "編", "版", "完全", "解説", "紹介", "vlog", "Vlog", "VLOG", "shorts", "Shorts"]);
  function keywords(seed, tokens) {
    const out = [];
    const add = (w) => { w = String(w || "").replace(/^#/, "").trim(); if (w && w.length >= 2 && !STOP.has(w) && !out.includes(w)) out.push(w); };
    for (const t of seed.tags || []) { if (JP.test(t)) add(t); if (out.length >= 2) break; }
    // noms qui reviennent le plus (titres d'une chaîne), puis les plus longs
    const freq = new Map();
    for (const t of tokens || []) if (t.kind === "word" && t.pos === "名詞" && /^[㐀-鿿ァ-ヶー々]{2,}$/.test(t.text)) freq.set(t.text, (freq.get(t.text) || 0) + 1);
    const nouns = [...freq].sort((a, b) => b[1] - a[1] || b[0].length - a[0].length);
    for (const [w] of nouns) { if (out.length >= 3) break; add(w); }
    if (!out.length && seed.title) add(seed.title.replace(/[【】\[\]()（）「」『』|｜#!！?？]/g, " ").trim().split(/\s+/)[0]);
    return out.slice(0, 3);
  }

  // ---------- Classement ----------
  // cand : { id, title, channelId, channelTitle, dur, captions, lang, audioLang, from: [{ seed, kind, rank }] }
  // chanPct : { channelId: compréhension moyenne mesurée }
  function scoreVideo(v, chanPct) {
    let s = 0;
    const reasons = [];
    for (const f of v.from || []) s += f.kind === "channel" ? 1 - Math.min(f.rank, 24) / 40 : 1 - Math.min(f.rank, 30) / 35;
    if ((v.from || []).length > 1) reasons.push(`proche de ${v.from.length} de tes sources`);
    if (v.captions) { s += 0.35; reasons.push("sous-titres disponibles"); }
    if (v.dur && v.dur < 70) s -= 0.6; else if (v.dur > 7200) s -= 0.3; else if (v.dur >= 240 && v.dur <= 2400) s += 0.15;
    const p = chanPct && chanPct[v.channelId];
    if (p != null) { s += 0.4 - Math.min(0.4, Math.abs(p - 0.9) * 2); reasons.push(`tu comprends ~${Math.round(p * 100)} % sur cette chaîne`); }
    if (!isJapanese(v)) s -= 2;
    return { score: s, reasons };
  }
  function scoreChannel(c, chanPct) {
    let s = (c.from || []).reduce((a, f) => a + 1 - Math.min(f.rank, 20) / 25, 0) + Math.min(1, (c.hits || 0) * 0.35);
    const reasons = [];
    if (c.hits >= 2) reasons.push(`${c.hits} vidéos trouvées sur cette chaîne`);
    const p = chanPct && chanPct[c.id];
    if (p != null) { s += 0.4 - Math.min(0.4, Math.abs(p - 0.9) * 2); reasons.push(`tu comprends ~${Math.round(p * 100)} % sur cette chaîne`); }
    if (!isJapaneseChannel(c)) s -= 3;
    return { score: s, reasons };
  }

  // ---------- Quota : 10 000 unités par jour et, à part, ~100 recherches par jour (remise à zéro à minuit, heure du Pacifique) ----------
  function quotaDay(now = Date.now()) {
    try { return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles" }).format(new Date(now)); } catch { return new Date(now).toISOString().slice(0, 10); }
  }

  class YtError extends Error { constructor(code, message) { super(message); this.code = code; } }

  // ---------- Client ----------
  function client(key, onCost) {
    async function get(path, params, cost) {
      const q = new URLSearchParams(Object.assign({}, params, { key }));
      let r;
      try { r = await fetch(`${cfg.base}/${path}?${q}`); } catch { throw new YtError("network", "Pas de connexion à YouTube."); }
      onCost && onCost(path, cost);
      if (r.ok) return r.json();
      let reason = "", msg = "";
      try { const j = await r.json(); msg = (j.error && j.error.message) || ""; reason = (j.error && j.error.errors && j.error.errors[0] && j.error.errors[0].reason) || ""; } catch {}
      if (/keyInvalid|API_KEY_INVALID/i.test(reason + msg) || (r.status === 400 && /key/i.test(msg))) throw new YtError("key", "Clé YouTube refusée : vérifie-la dans les réglages.");
      if (/quotaExceeded|rateLimitExceeded|dailyLimitExceeded/i.test(reason)) throw new YtError("quota", "Quota YouTube du jour épuisé : réessaie demain (remise à zéro à 9 h, heure de Paris).");
      if (/accessNotConfigured|SERVICE_DISABLED/i.test(reason) || /has not been used|is disabled/i.test(msg)) throw new YtError("api", "L'API « YouTube Data API v3 » n'est pas activée dans ton projet Google Cloud (voir le guide).");
      if (/Referer|ipRefererBlocked|forbidden/i.test(reason + msg) && r.status === 403) throw new YtError("restrict", "La clé est limitée à certains sites : dans la console Google, retire la restriction d'application (garde seulement la restriction à l'API YouTube).");
      throw new YtError("http", `YouTube a répondu ${r.status}${msg ? " : " + msg : ""}`);
    }
    const thumb = (sn) => ((sn.thumbnails || {}).medium || (sn.thumbnails || {}).default || {}).url || "";
    const video = (it) => ({
      id: it.id, title: it.snippet.title, channelId: it.snippet.channelId, channelTitle: it.snippet.channelTitle, thumb: thumb(it.snippet),
      tags: it.snippet.tags || [], lang: it.snippet.defaultLanguage || "", audioLang: it.snippet.defaultAudioLanguage || "",
      published: it.snippet.publishedAt || "", dur: duration(it.contentDetails && it.contentDetails.duration), captions: !!(it.contentDetails && it.contentDetails.caption === "true"),
      views: +((it.statistics || {}).viewCount || 0),
    });
    const channel = (it) => ({
      id: it.id, title: it.snippet.title, desc: (it.snippet.description || "").slice(0, 300), thumb: thumb(it.snippet), lang: it.snippet.defaultLanguage || "",
      handle: it.snippet.customUrl || "", subs: +((it.statistics || {}).subscriberCount || 0), videos: +((it.statistics || {}).videoCount || 0),
      uploads: it.contentDetails && it.contentDetails.relatedPlaylists && it.contentDetails.relatedPlaylists.uploads,
    });
    return {
      async videos(ids) {
        const out = [];
        for (let i = 0; i < ids.length; i += 50) {
          const j = await get("videos", { part: "snippet,contentDetails,statistics", id: ids.slice(i, i + 50).join(","), maxResults: 50 }, 1);
          out.push(...(j.items || []).map(video));
        }
        return out;
      },
      async channels(ids) {
        const out = [];
        for (let i = 0; i < ids.length; i += 50) {
          const j = await get("channels", { part: "snippet,contentDetails,statistics", id: ids.slice(i, i + 50).join(","), maxResults: 50 }, 1);
          out.push(...(j.items || []).map(channel));
        }
        return out;
      },
      async channelByHandle(handle) {
        const j = await get("channels", { part: "snippet,contentDetails,statistics", forHandle: handle }, 1);
        return j.items && j.items[0] ? channel(j.items[0]) : null;
      },
      async uploads(playlistId, n = 25) {
        const j = await get("playlistItems", { part: "contentDetails", playlistId, maxResults: n }, 1);
        return (j.items || []).map((it) => it.contentDetails.videoId);
      },
      async searchVideos(q, n = 25) {
        const j = await get("search", { part: "snippet", type: "video", q, relevanceLanguage: "ja", regionCode: "JP", safeSearch: "moderate", maxResults: n }, 100);
        return (j.items || []).map((it) => it.id.videoId).filter(Boolean);
      },
      async searchChannels(q, n = 10) {
        const j = await get("search", { part: "snippet", type: "channel", q, relevanceLanguage: "ja", regionCode: "JP", maxResults: n }, 100);
        return (j.items || []).map((it) => it.id.channelId || it.snippet.channelId).filter(Boolean);
      },
      async check() { await get("videos", { part: "id", id: "jNQXAC9IVRw" }, 1); return true; },
    };
  }

  const API = { cfg, parseUrl, duration, keywords, scoreVideo, scoreChannel, isJapanese, isJapaneseChannel, quotaDay, client, YtError };
  global.KotobaYT = API;
  if (typeof module !== "undefined" && module.exports) module.exports = API;
})(typeof self !== "undefined" ? self : globalThis);
