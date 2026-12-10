// Connexion Google (OAuth, flux implicite via launchWebAuthFlow) et accès au dossier caché de l'application dans Google Drive.
// Un seul fichier JSON y est enregistré ; l'étendue demandée (drive.appdata) ne donne accès à aucun autre fichier du Drive.
(function (global) {
  const cfg = {
    authUrl: "https://accounts.google.com/o/oauth2/v2/auth",
    apiBase: "https://www.googleapis.com/drive/v3",
    uploadBase: "https://www.googleapis.com/upload/drive/v3",
    userinfo: "https://www.googleapis.com/oauth2/v3/userinfo",
    revokeUrl: "https://oauth2.googleapis.com/revoke",
    scope: "https://www.googleapis.com/auth/drive.appdata openid email",
    file: "kotoba-sync.json",
    clientId: "",       // renseigné par le gestionnaire de synchronisation
    loginHint: "",
    getToken: null,     // remplaçable (tests) : async (interactive) => jeton
  };

  class DriveError extends Error {
    constructor(code, message, status) { super(message); this.code = code; this.status = status; }
  }

  let memToken = null; // si chrome.storage.session n'existe pas
  async function readToken() {
    if (chrome.storage && chrome.storage.session) return (await chrome.storage.session.get("driveToken")).driveToken || null;
    return memToken;
  }
  async function writeToken(t) {
    if (chrome.storage && chrome.storage.session) { if (t) await chrome.storage.session.set({ driveToken: t }); else await chrome.storage.session.remove("driveToken"); }
    else memToken = t;
  }

  const redirectUrl = () => chrome.identity.getRedirectURL();

  async function authFlow(interactive) {
    if (!cfg.clientId) throw new DriveError("noclient", "Renseigne d'abord l'ID client Google (voir le guide dans les réglages).");
    const p = new URLSearchParams({
      client_id: cfg.clientId,
      response_type: "token",
      redirect_uri: redirectUrl(),
      scope: cfg.scope,
      include_granted_scopes: "true",
    });
    if (interactive) p.set("prompt", "consent select_account"); // l'écran de Google redemande chaque autorisation
    else { p.set("prompt", "none"); if (cfg.loginHint) p.set("login_hint", cfg.loginHint); }
    let back;
    try {
      back = await chrome.identity.launchWebAuthFlow({ url: cfg.authUrl + "?" + p, interactive: !!interactive });
    } catch (e) {
      const m = String((e && e.message) || e);
      if (/did not approve|cancel|closed/i.test(m)) throw new DriveError("cancel", "Connexion annulée.");
      throw new DriveError("auth", interactive ? "Connexion impossible : " + m : "Reconnexion nécessaire.");
    }
    if (!back) throw new DriveError("auth", "Reconnexion nécessaire.");
    const h = new URLSearchParams(new URL(back).hash.replace(/^#/, "") || new URL(back).search.replace(/^\?/, ""));
    if (h.get("error")) throw new DriveError("auth", h.get("error") === "access_denied" ? "Accès refusé." : "Reconnexion nécessaire (" + h.get("error") + ").");
    const token = h.get("access_token");
    if (!token) throw new DriveError("auth", "Google n'a pas renvoyé de jeton.");
    // Google laisse décocher chaque autorisation : sans Drive, la synchronisation est impossible
    const granted = h.get("scope");
    if (granted && !/drive\.appdata/.test(granted)) { await writeToken(null); throw new DriveError("scope", "Google n'a pas donné à Kotoba l'accès à Google Drive : sur l'écran de Google, coche la case « … données de configuration dans votre Google Drive » (ou « Tout sélectionner »). Clique sur « Synchroniser maintenant » pour recommencer."); }
    const t = { token, exp: Date.now() + (+h.get("expires_in") || 3600) * 1000 };
    await writeToken(t);
    return t.token;
  }

  async function token(interactive) {
    if (cfg.getToken) return cfg.getToken(!!interactive);
    const t = await readToken();
    if (t && t.exp - 60000 > Date.now()) return t.token;
    return authFlow(interactive);
  }

  // Une session = un mode (silencieux ou avec fenêtre de connexion) pour tous les appels d'une synchronisation
  function session(interactive) {
    async function call(url, init, tries) {
      const tok = await token(interactive);
      let r;
      try {
        r = await fetch(url, Object.assign({}, init, { headers: Object.assign({ Authorization: "Bearer " + tok }, (init && init.headers) || {}) }));
      } catch (e) {
        throw new DriveError("network", "Pas de connexion à Google.");
      }
      if (r.status === 401 && !cfg.getToken && !(tries && tries.auth)) {
        await writeToken(null);
        return call(url, init, Object.assign({}, tries, { auth: 1 }));
      }
      if ((r.status === 429 || r.status >= 500) && (tries ? tries.n || 0 : 0) < 3) {
        const n = (tries && tries.n) || 0;
        await new Promise((ok) => setTimeout(ok, 800 * 2 ** n));
        return call(url, init, Object.assign({}, tries, { n: n + 1 }));
      }
      if (!r.ok) {
        let msg = "", reason = "";
        try { const j = await r.json(); msg = (j.error && j.error.message) || ""; reason = (j.error && j.error.errors && j.error.errors[0] && j.error.errors[0].reason) || ""; } catch {}
        if (r.status === 401) throw new DriveError("auth", "Reconnexion nécessaire.", 401);
        if (r.status === 403 && /insufficient.*scope|ACCESS_TOKEN_SCOPE_INSUFFICIENT/i.test(msg + " " + reason)) { await writeToken(null); throw new DriveError("scope", "Google n'a pas donné à Kotoba l'accès à Google Drive : sur l'écran de Google, coche la case « … données de configuration dans votre Google Drive » (ou « Tout sélectionner »). Clique sur « Synchroniser maintenant » pour recommencer.", 403); }
        if (reason === "storageQuotaExceeded") throw new DriveError("quota", "Ton Google Drive est plein.", r.status);
        if (reason === "accessNotConfigured" || /has not been used in project|is disabled/i.test(msg)) throw new DriveError("api", "L'API Google Drive n'est pas activée dans ton projet Google Cloud (voir le guide).", r.status);
        throw new DriveError("http", `Google Drive a répondu ${r.status}${msg ? " : " + msg : ""}`, r.status);
      }
      return r;
    }

    return {
      async me() {
        const r = await call(cfg.userinfo);
        const j = await r.json();
        return { email: j.email || "", name: j.name || "" };
      },
      // Fichiers de synchronisation dans le dossier caché, du plus ancien au plus récent
      async list() {
        const q = encodeURIComponent(`name='${cfg.file}' and trashed=false`);
        const r = await call(`${cfg.apiBase}/files?spaces=appDataFolder&q=${q}&fields=files(id,name,createdTime,modifiedTime)&pageSize=20`);
        const j = await r.json();
        return (j.files || []).sort((a, b) => (a.createdTime < b.createdTime ? -1 : 1));
      },
      async download(id) {
        const r = await call(`${cfg.apiBase}/files/${id}?alt=media`);
        return r.json();
      },
      async create(doc) {
        const b = "kotoba" + Math.random().toString(36).slice(2);
        const meta = { name: cfg.file, parents: ["appDataFolder"], mimeType: "application/json" };
        const body = `--${b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n--${b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(doc)}\r\n--${b}--`;
        const r = await call(`${cfg.uploadBase}/files?uploadType=multipart&fields=id`, { method: "POST", headers: { "Content-Type": `multipart/related; boundary=${b}` }, body });
        return (await r.json()).id;
      },
      async update(id, doc) {
        await call(`${cfg.uploadBase}/files/${id}?uploadType=media&fields=id`, { method: "PATCH", headers: { "Content-Type": "application/json; charset=UTF-8" }, body: JSON.stringify(doc) });
      },
      async remove(id) { await call(`${cfg.apiBase}/files/${id}`, { method: "DELETE" }); },
    };
  }

  // Retire l'accès de Kotoba au compte (sans effet sur les données déjà enregistrées)
  async function revoke() {
    const t = await readToken();
    await writeToken(null);
    if (t && t.token && !cfg.getToken) { try { await fetch(`${cfg.revokeUrl}?token=${encodeURIComponent(t.token)}`, { method: "POST" }); } catch {} }
  }

  const API = { cfg, DriveError, session, revoke, redirectUrl, token, forgetToken: () => writeToken(null) };
  global.KotobaDrive = API;
  if (typeof module !== "undefined" && module.exports) module.exports = API;
})(typeof self !== "undefined" ? self : globalThis);
