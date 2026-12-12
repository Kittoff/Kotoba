// Synchronisation : orchestration (déclencheurs, application sûre au stockage local, garde-fous).
// Deux rangements possibles : le compte Kotoba (provider « kotoba », base Supabase) ou Google Drive (provider « drive »).
// Tourne dans le service worker (Chrome) ou la page d'arrière-plan (Firefox).
(function (global) {
  const S = global.KotobaSync, D = global.KotobaDrive, A = global.KotobaAccount;
  const KEYS = ["cards", "words", "settings", "stats", "ytSeeds", "ytHide", "ytDisc", "ytCfg", "libIdx"];
  const isSyncKey = (k) => KEYS.includes(k) || k.startsWith("lib:");
  // Lecture de tout ce qui est synchronisé ; les épisodes de la bibliothèque sont rangés chacun sous une clé lib:*
  async function readLocal(extra) {
    const d = await chrome.storage.local.get([...KEYS, ...(extra || [])]);
    const keys = d.libIdx || [];
    const e = keys.length ? await chrome.storage.local.get(keys) : {};
    Object.assign(d, e);
    d.lib = keys.map((k) => e[k]).filter(Boolean);
    return d;
  }
  // Écriture d'un patch de stockage (avec les épisodes à effacer)
  async function writePatch(set) {
    const rm = set.__remove || [];
    delete set.__remove;
    await chrome.storage.local.set(set);
    if (rm.length) await chrome.storage.local.remove(rm);
  }
  const optsFor = (cfg) => ({ prefs: cfg.prefs !== false, ytKey: cfg.ytKey !== false });
  const DEFAULT_CFG = { provider: "drive", userId: "", connected: false, clientId: "", email: "", prefs: true, fileId: "", lastSync: 0, lastError: null, needsAuth: false, blocked: null, last: null };

  let serial = (fn) => fn();   // file d'attente des écritures (voir background.js)
  let connectedCache = false;
  let running = null, again = false, timer = null, timerAt = 0, lastRunAt = 0;

  async function getCfg() {
    const c = Object.assign({}, DEFAULT_CFG, (await chrome.storage.local.get("syncCfg")).syncCfg || {});
    if (!c.clientId && typeof KOTOBA_GOOGLE_CLIENT_ID === "string") c.clientId = KOTOBA_GOOGLE_CLIENT_ID; // ID client fourni avec l'extension
    return c;
  }
  // À n'utiliser qu'en dehors de la file d'écriture ; dedans, écrire syncCfg dans le même set()
  async function setCfg(patch) {
    return serial(async () => {
      const c = Object.assign(await getCfg(), patch);
      await chrome.storage.local.set({ syncCfg: c });
      connectedCache = !!c.connected;
      return c;
    });
  }
  const groupsFor = (cfg) => (cfg.prefs !== false ? S.GROUPS : S.GROUPS.filter((g) => g !== "prefs"));
  const pick = (d, keys) => Object.fromEntries(keys.filter((k) => d[k] !== undefined).map((k) => [k, d[k]]));
  const touchedKeys = (groups, d) => groups.flatMap((g) => g === "prefs" ? ["settings"] : g === "yt" ? ["ytSeeds", "ytHide", "ytDisc", "ytCfg"] : g === "lib" ? ["libIdx", ...((d && d.libIdx) || [])] : [g]);

  function parseDoc(x) {
    if (!x || typeof x !== "object" || Array.isArray(x)) throw new D.DriveError("corrupt", "Le fichier du cloud est illisible. Utilise « Envoyer cet appareil » (réglages avancés) pour le remplacer.");
    return x;
  }
  // Contenu du cloud : un seul fichier normalement ; s'il y en a plusieurs (deux appareils l'ont créé en même temps), on les réunit
  async function fetchRemote(api, now) {
    const files = await api.list();
    if (!files.length) return { remote: null, fileId: "", extra: [] };
    const docs = [];
    for (const f of files) docs.push(parseDoc(await api.download(f.id)));
    return { remote: docs.length > 1 ? S.unionDocs(docs, now) : docs[0], fileId: files[0].id, extra: files.slice(1).map((f) => f.id) };
  }
  async function writeRemote(api, fileId, extra, doc) {
    if (fileId) {
      try { await api.update(fileId, doc); } catch (e) { if (e.status === 404) fileId = await api.create(doc); else throw e; }
    } else fileId = await api.create(doc);
    for (const id of extra) { try { await api.remove(id); } catch {} }
    return fileId;
  }

  // ---------- Rangements ----------
  // load() -> { doc, ver } ; save(doc, ver) -> ver ; une écriture concurrente lève une erreur « conflict » (la synchro recommence)
  function remoteFor(cfg, interactive) {
    if (cfg.provider === "kotoba") {
      return {
        async load() { const r = await A.load(); if (r.doc) parseDoc(r.doc); return { doc: r.doc, ver: r.rev }; },
        async save(doc, ver) { return A.save(doc, ver); },
        async wipe() { await A.wipe(); return 1; },
        fileId: () => "",
      };
    }
    D.cfg.clientId = cfg.clientId;
    D.cfg.loginHint = cfg.email;
    const api = D.session(!!interactive);
    return {
      async load(now) { const r = await fetchRemote(api, now || Date.now()); return { doc: r.remote, ver: { fileId: r.fileId, extra: r.extra } }; },
      async save(doc, ver) { const id = await writeRemote(api, ver.fileId, ver.extra, doc); return { fileId: id, extra: [] }; },
      async wipe() { let n = 0; for (const f of await api.list()) { await api.remove(f.id); n++; } return n; },
      fileId: (ver) => (ver && ver.fileId) || "",
    };
  }

  async function doSync(opts) {
    for (let i = 0; i < 3; i++) {
      let r;
      try { r = await doSyncOnce(opts); } catch (e) { if (e && e.code === "conflict") continue; throw e; }
      if (!r.stale) return r;
    }
    throw new Error("Les données changent trop vite pour être synchronisées, réessaie dans un instant.");
  }

  async function doSyncOnce(opts) {
    const cfg = await getCfg();
    if (!cfg.connected) return { skipped: true };
    const R = remoteFor(cfg, opts.interactive);
    const now = Date.now();
    const groups = groupsFor(cfg);
    const o = optsFor(cfg);

    const { doc: remote, ver: ver0 } = await R.load(now);
    let ver = ver0;
    const extra = (ver && ver.extra) || [];

    // 1) fusion (lecture du local + calcul, sans réseau)
    const p1 = await serial(async () => {
      const d = await readLocal(["syncBase"]);
      const local = S.localState(d, o);
      const res = S.merge({ local, base: d.syncBase || null, remote, now, groups });
      const blocked = d.syncBase && !opts.force ? S.needsConfirm(res, d.syncBase) : null;
      return { local, res, blocked };
    });
    const res = p1.res;
    if (p1.blocked) {
      await setCfg({ blocked: Object.assign({ at: now }, p1.blocked), lastError: null, needsAuth: false });
      return { blocked: p1.blocked };
    }

    // 2) envoi au cloud
    if (res.changed.remote || extra.length) ver = await R.save(res.doc, ver);
    const fileId = R.fileId(ver);

    // 3) application au stockage local, seulement si rien n'a bougé entre-temps
    const out = await serial(async () => {
      const d2 = await readLocal(["syncCfg"]);
      const set = { syncBase: res.doc };
      if (res.changed.local) {
        if (!S.eq(S.localState(d2, o), p1.local)) return { stale: true };
        Object.assign(set, S.storagePatch(res.state, d2, res.changed.groups));
        if (res.deletes.local > 0) {
          const keys = touchedKeys(res.changed.groups, d2);
          set.syncUndo = { at: now, keys, data: pick(d2, keys) };
        }
      }
      const c = Object.assign({}, DEFAULT_CFG, d2.syncCfg || {}, {
        fileId, lastSync: now, lastError: null, needsAuth: false, blocked: null,
        last: { local: res.changed.local, remote: res.changed.remote, deletedHere: res.deletes.local, counts: S.counts(res.doc) },
      });
      set.syncCfg = c;
      await writePatch(set);
      return {};
    });
    if (out.stale) return { stale: true };
    return { ok: true, changedLocal: res.changed.local, changedRemote: res.changed.remote, counts: S.counts(res.doc) };
  }

  async function failure(e) {
    const code = e && e.code;
    const msg = String((e && e.message) || e);
    await setCfg({ lastError: msg, needsAuth: code === "auth" || code === "noclient" || code === "scope" });
    return { error: msg, code };
  }

  // opts : { auto, interactive, force }. Les demandes de l'utilisateur attendent la fin d'une synchro en cours puis repartent
  function run(opts = {}) {
    if (running) {
      if (opts.auto) { again = true; return running; }
      return running.then(() => run(opts), () => run(opts));
    }
    running = doSync(opts).catch(failure).finally(() => {
      running = null;
      lastRunAt = Date.now();
      if (again) { again = false; schedule("again", 3000); }
    });
    return running;
  }

  // Opération exclusive (remplacements) : on attend la synchro en cours
  async function exclusive(fn) {
    while (running) { try { await running; } catch {} }
    running = fn().catch(failure).finally(() => { running = null; lastRunAt = Date.now(); });
    return running;
  }

  function schedule(reason, delay) {
    if (!connectedCache) return;
    const d = Math.max(delay == null ? 8000 : delay, 20000 - (Date.now() - lastRunAt));
    const at = Date.now() + d;
    if (timer && timerAt <= at) return;
    clearTimeout(timer);
    timerAt = at;
    timer = setTimeout(() => { timer = null; timerAt = 0; run({ auto: true }); }, d);
  }

  const ID_RE = /^[\w-]+(\.[\w-]+)*\.apps\.googleusercontent\.com$/;

  async function connect({ clientId }) {
    clientId = String(clientId || "").trim();
    if (!ID_RE.test(clientId)) throw new D.DriveError("noclient", "L'ID client ressemble à 123456789-abcdef.apps.googleusercontent.com (voir le guide).");
    D.cfg.clientId = clientId;
    D.cfg.loginHint = "";
    await D.forgetToken();
    const me = await D.session(true).me();   // ouvre la fenêtre de connexion Google
    await chrome.storage.local.remove(["syncBase", "syncUndo"]);
    await setCfg({ provider: "drive", userId: "", clientId, connected: true, email: me.email, fileId: "", lastError: null, needsAuth: false, blocked: null, last: null });
    return run({ interactive: true });
  }

  // Compte Kotoba : connexion (mode « login ») ou création (« signup »), puis première synchronisation
  async function account({ mode, email, password }) {
    let s;
    if (mode === "signup") {
      const r = await A.signUp(email, password);
      if (r.confirm) return { ok: true, confirm: true };
      s = r.session;
    } else s = await A.signIn(email, password);
    return accountReady(s);
  }
  // Session obtenue (formulaire ou lien reçu par e-mail)
  async function accountReady(s) {
    const old = await getCfg();
    // autre compte, ou on quitte Google Drive : la base de comparaison de l'ancienne synchro ne vaut plus
    if (old.provider !== "kotoba" || old.userId !== s.user.id) await chrome.storage.local.remove(["syncBase", "syncUndo"]);
    if (old.provider === "drive" && old.connected) { try { await D.revoke(); } catch {} }
    await setCfg({ provider: "kotoba", userId: s.user.id, connected: true, email: s.user.email, fileId: "", lastError: null, needsAuth: false, blocked: null, last: old.userId === s.user.id ? old.last : null });
    return run({ interactive: true });
  }
  async function fromLink(params) { return accountReady(await A.fromLink(params)); }
  async function recover(email) { return A.recover(email); }
  async function setPassword(password) { return A.setPassword(password); }
  async function deleteAccount() {
    const cfg = await getCfg();
    if (cfg.provider !== "kotoba" || !cfg.connected) throw new Error("Pas connecté à un compte Kotoba.");
    await A.deleteAccount();
    clearTimeout(timer); timer = null; timerAt = 0;
    await chrome.storage.local.remove(["syncBase", "syncUndo"]);
    await setCfg({ connected: false, userId: "", email: "", lastSync: 0, lastError: null, needsAuth: false, blocked: null, last: null });
    return { ok: true };
  }

  async function disconnect({ deleteCloud } = {}) {
    const cfg = await getCfg();
    let deleted = 0, warn = "";
    if (deleteCloud && cfg.connected) {
      try { deleted = await remoteFor(cfg, true).wipe(); } catch (e) { warn = String(e.message || e); }
    }
    if (cfg.provider === "kotoba") await A.signOut(); else await D.revoke();
    clearTimeout(timer); timer = null; timerAt = 0;
    await chrome.storage.local.remove(["syncBase", "syncUndo"]);
    await setCfg({ connected: false, userId: "", email: "", fileId: "", lastSync: 0, lastError: null, needsAuth: false, blocked: null, last: null });
    return { ok: true, deleted, warn };
  }

  // Envoyer cet appareil vers le cloud (le cloud est remplacé)
  const push = () => exclusive(async () => {
    const cfg = await getCfg();
    if (!cfg.connected) throw new D.DriveError("auth", "Pas connecté.");
    const R = remoteFor(cfg, true), now = Date.now();
    let doc, ver;
    for (let i = 0; ; i++) {
      let old = null, v0;
      try { const r = await R.load(now); old = r.doc; v0 = r.ver; } catch (e) {
        if (e.code !== "corrupt") throw e;
        v0 = cfg.provider === "kotoba" ? (await A.load()).rev : { fileId: "", extra: [] };
      }
      doc = await serial(async () => S.replaceDoc(S.localState(await readLocal(), optsFor(cfg)), old, now));
      try { ver = await R.save(doc, v0); break; } catch (e) { if (e.code !== "conflict" || i >= 2) throw e; }
    }
    const id = R.fileId(ver);
    await serial(async () => {
      const c = Object.assign(await getCfg(), { fileId: id, lastSync: now, lastError: null, needsAuth: false, blocked: null, last: { local: false, remote: true, deletedHere: 0, counts: S.counts(doc) } });
      await chrome.storage.local.set({ syncBase: doc, syncCfg: c });
    });
    return { ok: true, counts: S.counts(doc) };
  });

  // Récupérer le cloud sur cet appareil (les données de cet appareil sont remplacées ; « Annuler » les rétablit)
  const pull = () => exclusive(async () => {
    const cfg = await getCfg();
    if (!cfg.connected) throw new D.DriveError("auth", "Pas connecté.");
    const R = remoteFor(cfg, true), now = Date.now();
    const { doc: remote, ver } = await R.load(now);
    if (!remote) throw new Error("Rien à récupérer : le cloud est vide.");
    const doc = S.normDoc(remote);
    let fileId = R.fileId(ver);
    if (ver && ver.extra && ver.extra.length) fileId = R.fileId(await R.save(doc, ver));
    const groups = groupsFor(cfg);
    await serial(async () => {
      const d = await readLocal();
      const keys = touchedKeys(groups, d);
      const patch = S.storagePatch(S.stateFromDoc(doc), d, groups);
      const c = Object.assign(await getCfg(), { fileId, lastSync: now, lastError: null, needsAuth: false, blocked: null, last: { local: true, remote: false, deletedHere: 0, counts: S.counts(doc) } });
      await writePatch(Object.assign(patch, { syncBase: doc, syncCfg: c, syncUndo: { at: now, keys, data: pick(d, keys) } }));
    });
    return { ok: true, counts: S.counts(doc) };
  });

  async function undo() {
    const r = await serial(async () => {
      const u = (await chrome.storage.local.get("syncUndo")).syncUndo;
      if (!u) throw new Error("Rien à annuler.");
      const back = {};
      for (const k of u.keys) back[k] = u.data[k] !== undefined ? u.data[k] : k === "cards" || k === "ytSeeds" || k === "libIdx" ? [] : {};
      await chrome.storage.local.set(back);
      await chrome.storage.local.remove("syncUndo");
      return { ok: true };
    });
    schedule("undo", 1000);
    return r;
  }

  async function status() {
    const cfg = await getCfg();
    const d = await chrome.storage.local.get(["cards", "words", "syncUndo"]);
    let redirectUrl = "";
    try { redirectUrl = D.redirectUrl(); } catch {}
    return Object.assign({}, cfg, { accountAvailable: !!(A && A.cfg.url && A.cfg.key), redirectUrl, running: !!running, localCards: (d.cards || []).length, localWords: Object.keys(d.words || {}).length, undoAt: d.syncUndo ? d.syncUndo.at : 0 });
  }

  async function setYtKey(on) {
    await setCfg({ ytKey: !!on });
    schedule("ytkey", 1000);
    return { ok: true };
  }

  async function setPrefs(on) {
    await setCfg({ prefs: !!on });
    schedule("prefs", 1000);
    return { ok: true };
  }

  // setClientId : mémoriser l'ID client avant la connexion
  async function setClientId(id) { await setCfg({ clientId: String(id || "").trim() }); return { ok: true }; }

  function init(o) {
    serial = o.serial || serial;
    // Le service worker de Chrome se rendort et se réveille souvent : l'heure de la dernière synchro est mémorisée pour ne pas relancer à chaque réveil
    getCfg().then((c) => { connectedCache = !!c.connected; lastRunAt = Math.max(lastRunAt, c.lastSync || 0); if (c.connected) schedule("start", 4000); });
    chrome.storage.onChanged.addListener((ch, area) => {
      if (area !== "local" || !connectedCache) return;
      const k = Object.keys(ch).filter(isSyncKey);
      if (!k.length) return;
      schedule("change", k.every((x) => x === "stats") ? 120000 : 8000); // les statistiques bougent sans cesse : on ne les envoie qu'à de longs intervalles
    });
    if (chrome.alarms) {
      Promise.resolve(chrome.alarms.get("kotobaSync")).then((a) => { if (!a) chrome.alarms.create("kotobaSync", { periodInMinutes: 5 }); }).catch(() => {});
      chrome.alarms.onAlarm.addListener((a) => { if (a.name === "kotobaSync" && connectedCache) run({ auto: true }); });
    }
  }

  global.KotobaSyncBG = { init, status, connect, account, fromLink, recover, setPassword, deleteAccount, disconnect, run, push, pull, undo, setPrefs, setYtKey, setClientId, getCfg };
})(typeof self !== "undefined" ? self : globalThis);
