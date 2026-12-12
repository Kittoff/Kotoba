// Découvertes YouTube : sources ajoutées par l'utilisateur, recherches, cache des résultats et suivi du quota.
(function (global) {
  const Y = global.KotobaYT;
  const SEARCH_BUDGET = 90, UNIT_BUDGET = 9000;
  let serial = (fn) => fn();
  let analyze = async () => [];
  const get = async (k, d) => (await chrome.storage.local.get(k))[k] || d;

  async function quota() {
    const q = await get("ytQuota", {});
    const day = Y.quotaDay();
    return q.day === day ? q : { day, units: 0, searches: 0 };
  }
  // Coût enregistré au fil des appels (même ceux qui échouent : YouTube les compte)
  function costTracker() {
    let units = 0, searches = 0;
    return {
      on: (path, cost) => { if (path === "search") searches++; else units += cost; },
      async flush() {
        if (!units && !searches) return;
        const u = units, s = searches;
        units = 0; searches = 0;
        await serial(async () => { const q = await quota(); q.units += u; q.searches += s; await chrome.storage.local.set({ ytQuota: q }); });
      },
    };
  }
  async function api() {
    const c = await get("ytCfg", {});
    if (!c.key) throw new Y.YtError("nokey", "Ajoute d'abord ta clé YouTube dans Réglages → Découvertes YouTube.");
    const t = costTracker();
    return { yt: Y.client(c.key, t.on), t };
  }

  // Fusionne des vidéos et des chaînes trouvées dans le cache des découvertes
  async function store(seedKey, videos, channels) {
    await serial(async () => {
      const d = await get("ytDisc", { videos: {}, channels: {} });
      for (const [v, kind, rank] of videos) {
        const o = d.videos[v.id] || Object.assign({}, v, { from: [], found: Date.now() });
        Object.assign(o, v, { from: o.from.filter((f) => f.seed !== seedKey).concat([{ seed: seedKey, kind, rank }]) });
        d.videos[v.id] = o;
      }
      for (const [c, rank, hits] of channels) {
        const o = d.channels[c.id] || Object.assign({}, c, { from: [], found: Date.now() });
        Object.assign(o, c, { from: o.from.filter((f) => f.seed !== seedKey).concat([{ seed: seedKey, rank }]), hits: Math.max(o.hits || 0, hits || 0) });
        d.channels[c.id] = o;
      }
      d.updated = Date.now();
      await chrome.storage.local.set({ ytDisc: d });
    });
  }

  async function discover(seed) {
    const { yt, t } = await api();
    try {
      const q = await quota();
      const canSearch = q.searches + 2 <= SEARCH_BUDGET && q.units < UNIT_BUDGET;
      // 1. la chaîne elle-même : ses dernières vidéos
      let chan = null;
      if (seed.type === "channel") chan = { id: seed.id, uploads: seed.uploads };
      else if (seed.channelId) chan = (await yt.channels([seed.channelId]))[0] || null;
      const vids = [];
      let titles = seed.title || "";
      if (chan && chan.uploads) {
        const ids = (await yt.uploads(chan.uploads, 25)).filter((id) => id !== seed.id);
        const list = await yt.videos(ids);
        list.forEach((v, i) => vids.push([v, "channel", i]));
        if (seed.type === "channel") titles = list.slice(0, 8).map((v) => v.title).join("。");
      }
      // 2. recherches par mots-clés (vidéos et chaînes proches)
      let kw = seed.kw || [];
      const chans = [];
      if (canSearch) {
        const lines = await analyze(titles.slice(0, 600));
        kw = Y.keywords(seed.type === "video" ? seed : { title: titles }, lines.flat());
        if (kw.length) {
          const query = kw.join(" ");
          const found = await yt.videos(await yt.searchVideos(query, 25));
          found.forEach((v, i) => { if (v.id !== seed.id && Y.isJapanese(v)) vids.push([v, "search", i]); });
          const hits = new Map();
          for (const [v, kind] of vids) if (kind === "search" && v.channelId !== (chan && chan.id)) hits.set(v.channelId, (hits.get(v.channelId) || 0) + 1);
          const ids = await yt.searchChannels(query, 25); // une recherche coûte pareil quel que soit le nombre de résultats
          const want = [...new Set([...ids, ...[...hits].sort((a, b) => b[1] - a[1]).slice(0, 20).map((x) => x[0])])].filter((id) => id !== (chan && chan.id));
          const info = await yt.channels(want);
          info.filter(Y.isJapaneseChannel).forEach((c) => chans.push([c, Math.max(0, ids.indexOf(c.id)) + (ids.includes(c.id) ? 0 : 10), hits.get(c.id) || 0]));
        }
      }
      // une vidéo trouvée deux fois pour la même source : on garde « de la chaîne »
      const uniq = new Map();
      for (const x of vids) { const o = uniq.get(x[0].id); if (!o || (x[1] === "channel" && o[1] !== "channel")) uniq.set(x[0].id, x); }
      vids.length = 0;
      vids.push(...uniq.values());
      await store(seed.key, vids, chans);
      await resolveLibrary(yt);
      await updateSeed(seed.key, { lastRun: Date.now(), kw, searched: canSearch });
      return { ok: true, videos: vids.length, channels: chans.length, searched: canSearch, kw };
    } finally { await t.flush(); }
  }

  // Chaîne de chaque vidéo YouTube de la bibliothèque : permet d'afficher « tu comprends ~88 % sur cette chaîne »
  async function resolveLibrary(yt) {
    const lib = typeof kGetLibrary === "function" ? await kGetLibrary() : [];
    const map = await get("ytVidChan", {});
    const ids = [...new Set(lib.map((e) => { const p = Y.parseUrl(e.url || ""); return p && p.type === "video" ? p.id : null; }).filter((id) => id && !map[id]))].slice(0, 100);
    if (!ids.length) return;
    for (const v of await yt.videos(ids)) map[v.id] = v.channelId;
    await chrome.storage.local.set({ ytVidChan: map });
  }

  async function updateSeed(key, patch) {
    await serial(async () => {
      const seeds = await get("ytSeeds", []);
      const s = seeds.find((x) => x.key === key);
      if (s) Object.assign(s, patch);
      await chrome.storage.local.set({ ytSeeds: seeds });
    });
  }

  async function addSeed(url) {
    const p = Y.parseUrl(url);
    if (!p) throw new Y.YtError("url", "Ce lien n'est pas une vidéo ou une chaîne YouTube.");
    const { yt, t } = await api();
    let seed;
    try {
      if (p.type === "video") {
        const v = (await yt.videos([p.id]))[0];
        if (!v) throw new Y.YtError("notfound", "Vidéo introuvable (privée ou supprimée ?).");
        seed = { key: "v:" + v.id, type: "video", id: v.id, title: v.title, channelId: v.channelId, channelTitle: v.channelTitle, thumb: v.thumb, tags: v.tags.slice(0, 10) };
      } else {
        const c = p.type === "channel" ? (await yt.channels([p.id]))[0] : await yt.channelByHandle(p.handle);
        if (!c) throw new Y.YtError("notfound", "Chaîne introuvable.");
        seed = { key: "c:" + c.id, type: "channel", id: c.id, title: c.title, thumb: c.thumb, uploads: c.uploads, handle: c.handle };
      }
    } finally { await t.flush(); }
    const dup = await serial(async () => {
      const seeds = await get("ytSeeds", []);
      if (seeds.some((s) => s.key === seed.key)) return true;
      seeds.push(Object.assign(seed, { added: Date.now(), lastRun: 0 }));
      await chrome.storage.local.set({ ytSeeds: seeds });
      return false;
    });
    if (dup) return { ok: true, duplicate: true, seed };
    const r = await discover(seed);
    return Object.assign({ seed }, r);
  }

  async function removeSeed(key) {
    await serial(async () => {
      const seeds = (await get("ytSeeds", [])).filter((s) => s.key !== key);
      const d = await get("ytDisc", { videos: {}, channels: {} });
      for (const g of ["videos", "channels"]) for (const [id, o] of Object.entries(d[g])) { o.from = (o.from || []).filter((f) => f.seed !== key); if (!o.from.length) delete d[g][id]; }
      await chrome.storage.local.set({ ytSeeds: seeds, ytDisc: d });
    });
    return { ok: true };
  }

  // Relance les recherches des sources qui n'ont pas été actualisées depuis 20 h, tant que le quota le permet
  async function refresh(force) {
    const seeds = await get("ytSeeds", []);
    let done = 0, left = 0;
    for (const s of seeds) {
      if (!force && Date.now() - (s.lastRun || 0) < 20 * 3600000) continue;
      const q = await quota();
      if (q.searches + 2 > SEARCH_BUDGET || q.units >= UNIT_BUDGET) { left++; continue; }
      await discover(s);
      done++;
    }
    return { ok: true, done, left };
  }

  async function hide(id) {
    await serial(async () => { const h = await get("ytHide", {}); h[id] = Date.now(); await chrome.storage.local.set({ ytHide: h }); });
    return { ok: true };
  }

  async function setKey(key) {
    key = String(key || "").trim();
    if (!key) { await chrome.storage.local.set({ ytCfg: {} }); return { ok: true }; }
    const t = costTracker();
    try { await Y.client(key, t.on).check(); } finally { await t.flush(); }
    await chrome.storage.local.set({ ytCfg: { key } });
    return { ok: true };
  }

  async function status() {
    const c = await get("ytCfg", {});
    const q = await quota();
    return { hasKey: !!c.key, searchesLeft: Math.max(0, SEARCH_BUDGET - q.searches), units: q.units };
  }

  function init(o) {
    serial = o.serial || serial;
    analyze = o.analyze || analyze;
    // une fois par jour : nouvelles vidéos des sources
    if (chrome.alarms) {
      Promise.resolve(chrome.alarms.get("kotobaYT")).then((a) => { if (!a) chrome.alarms.create("kotobaYT", { periodInMinutes: 360 }); }).catch(() => {});
      chrome.alarms.onAlarm.addListener((a) => { if (a.name === "kotobaYT") refresh(false).catch(() => {}); });
    }
  }

  global.KotobaYTBG = { init, addSeed, removeSeed, refresh, hide, setKey, status, discover };
})(typeof self !== "undefined" ? self : globalThis);
