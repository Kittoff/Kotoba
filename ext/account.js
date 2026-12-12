// Compte Kotoba : e-mail et mot de passe (Supabase Auth) et rangement des données synchronisées (une ligne par utilisateur,
// protégée par les règles de la base : chacun ne lit et n'écrit que la sienne). Utilisé par le service worker.
(function (global) {
  const cfg = {
    url: typeof KOTOBA_SUPABASE_URL === "string" ? KOTOBA_SUPABASE_URL : "",
    key: typeof KOTOBA_SUPABASE_KEY === "string" ? KOTOBA_SUPABASE_KEY : "",
    table: "kotoba_sync",
  };
  const SESSION = "kotobaSession";

  class AccountError extends Error { constructor(code, message, status) { super(message); this.code = code; this.status = status; } }

  // Messages de Supabase -> français
  function explain(status, j) {
    const code = (j && (j.error_code || j.code || j.error)) || "";
    const msg = (j && (j.msg || j.message || j.error_description)) || "";
    const t = String(code) + " " + msg;
    if (/invalid_credentials|invalid_grant|Invalid login credentials/i.test(t)) return new AccountError("credentials", "E-mail ou mot de passe incorrect.", status);
    if (/email_not_confirmed|Email not confirmed/i.test(t)) return new AccountError("unconfirmed", "Ton adresse n'est pas encore confirmée : clique sur le lien reçu par e-mail.", status);
    if (/user_already_exists|already registered/i.test(t)) return new AccountError("exists", "Un compte existe déjà avec cette adresse : connecte-toi (ou « Mot de passe oublié ? »).", status);
    if (/weak_password|Password should/i.test(t)) return new AccountError("weak", "Mot de passe trop faible : au moins 8 caractères, avec lettres et chiffres.", status);
    if (/email_address_invalid|invalid.*email|Unable to validate email/i.test(t)) return new AccountError("email", "Adresse e-mail invalide.", status);
    if (/over_email_send_rate_limit|rate limit|too many/i.test(t) || status === 429) return new AccountError("rate", "Trop d'essais : attends quelques minutes avant de recommencer.", status);
    if (/signup_disabled|Signups not allowed/i.test(t)) return new AccountError("closed", "Les inscriptions sont fermées pour l'instant.", status);
    if (/refresh_token|session_not_found|Invalid Refresh Token|jwt expired|JWT/i.test(t) || status === 401) return new AccountError("auth", "Session expirée : reconnecte-toi.", status);
    if (/relation .* does not exist|42P01|PGRST205|Could not find the table/i.test(t)) return new AccountError("setup", "La base Kotoba n'est pas encore préparée : exécute le script SQL du guide dans Supabase.", status);
    return new AccountError("http", `Le serveur a répondu ${status}${msg ? " : " + msg : ""}`, status);
  }

  async function call(path, init, token) {
    if (!cfg.url || !cfg.key) throw new AccountError("config", "Kotoba n'est pas relié à un serveur de comptes (KOTOBA_SUPABASE_URL dans common.js).");
    const headers = Object.assign({ apikey: cfg.key, "Content-Type": "application/json" }, token ? { Authorization: "Bearer " + token } : {}, (init && init.headers) || {});
    let r;
    try { r = await fetch(cfg.url.replace(/\/$/, "") + path, Object.assign({}, init, { headers })); } catch { throw new AccountError("network", "Pas de connexion au serveur Kotoba."); }
    const text = await r.text();
    let j = null;
    try { j = text ? JSON.parse(text) : null; } catch {}
    if (!r.ok) throw explain(r.status, j);
    return j;
  }

  // ---------- Session ----------
  async function getSession() { return (await chrome.storage.local.get(SESSION))[SESSION] || null; }
  async function setSession(j) {
    if (!j || !j.access_token) { await chrome.storage.local.remove(SESSION); return null; }
    const s = {
      access_token: j.access_token, refresh_token: j.refresh_token,
      expires_at: j.expires_at ? j.expires_at * 1000 : Date.now() + (+j.expires_in || 3600) * 1000,
      user: { id: (j.user && j.user.id) || "", email: (j.user && j.user.email) || "" },
    };
    await chrome.storage.local.set({ [SESSION]: s });
    return s;
  }
  let refreshing = null;
  // Jeton valide (renouvelé une minute avant expiration ; une seule demande à la fois, le jeton de renouvellement change à chaque fois)
  async function token() {
    const s = await getSession();
    if (!s) throw new AccountError("auth", "Connecte-toi à ton compte Kotoba.");
    if (s.expires_at - 60000 > Date.now()) return s;
    if (!refreshing) {
      refreshing = call("/auth/v1/token?grant_type=refresh_token", { method: "POST", body: JSON.stringify({ refresh_token: s.refresh_token }) })
        .then((j) => setSession(Object.assign({ user: s.user }, j)))
        .catch(async (e) => { if (e.code === "auth" || e.status === 400) await setSession(null); throw e.code === "network" ? e : new AccountError("auth", "Session expirée : reconnecte-toi.", e.status); })
        .finally(() => { refreshing = null; });
    }
    return refreshing;
  }
  // Appel authentifié ; un 401 déclenche un renouvellement puis un nouvel essai
  async function authed(path, init) {
    let s = await token();
    try { return await call(path, init, s.access_token); } catch (e) {
      if (e.status !== 401) throw e;
      const cur = await getSession();
      if (cur) { cur.expires_at = 0; await chrome.storage.local.set({ [SESSION]: cur }); }
      s = await token();
      return call(path, init, s.access_token);
    }
  }

  // ---------- Compte ----------
  const redirect = () => { try { return chrome.runtime.getURL("account.html"); } catch { return ""; } };
  const checkEmail = (e) => { e = String(e || "").trim().toLowerCase(); if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) throw new AccountError("email", "Adresse e-mail invalide."); return e; };
  const checkPass = (p) => { if (String(p || "").length < 8) throw new AccountError("weak", "Le mot de passe doit faire au moins 8 caractères."); return String(p); };

  async function signUp(email, password) {
    const j = await call("/auth/v1/signup?redirect_to=" + encodeURIComponent(redirect()), { method: "POST", body: JSON.stringify({ email: checkEmail(email), password: checkPass(password) }) });
    // Confirmation par e-mail désactivée : la session arrive tout de suite ; sinon il faut cliquer sur le lien reçu
    if (j && j.access_token) return { session: await setSession(j) };
    if (j && j.identities && j.identities.length === 0) throw new AccountError("exists", "Un compte existe déjà avec cette adresse : connecte-toi (ou « Mot de passe oublié ? »).");
    return { confirm: true };
  }
  async function signIn(email, password) {
    const j = await call("/auth/v1/token?grant_type=password", { method: "POST", body: JSON.stringify({ email: checkEmail(email), password: String(password || "") }) });
    return setSession(j);
  }
  // Session reçue par un lien d'e-mail (confirmation d'adresse ou mot de passe oublié)
  async function fromLink(p) {
    const j = { access_token: p.access_token, refresh_token: p.refresh_token, expires_in: p.expires_in, expires_at: p.expires_at };
    const u = await call("/auth/v1/user", { method: "GET" }, p.access_token);
    return setSession(Object.assign(j, { user: u }));
  }
  async function recover(email) {
    await call("/auth/v1/recover?redirect_to=" + encodeURIComponent(redirect()), { method: "POST", body: JSON.stringify({ email: checkEmail(email) }) });
    return { ok: true };
  }
  async function setPassword(password) {
    await authed("/auth/v1/user", { method: "PUT", body: JSON.stringify({ password: checkPass(password) }) });
    return { ok: true };
  }
  async function signOut() {
    const s = await getSession();
    if (s) { try { await call("/auth/v1/logout", { method: "POST" }, s.access_token); } catch {} }
    await setSession(null);
  }
  // Supprime le compte et toutes ses données dans la base (fonction SQL delete_my_account)
  async function deleteAccount() {
    await authed("/rest/v1/rpc/delete_my_account", { method: "POST", body: "{}" });
    await setSession(null);
    return { ok: true };
  }

  // ---------- Données synchronisées ----------
  // -> { doc, rev } (rev 0 : rien encore dans la base)
  async function load() {
    const s = await token();
    const rows = await authed(`/rest/v1/${cfg.table}?select=doc,rev&user_id=eq.${s.user.id}`, { method: "GET" });
    const r = rows && rows[0];
    return r ? { doc: r.doc, rev: r.rev } : { doc: null, rev: 0 };
  }
  // Écrit le document si personne ne l'a modifié depuis la lecture (rev), sinon erreur « conflict » : la synchro recommence
  async function save(doc, rev) {
    const s = await token();
    const body = JSON.stringify({ doc, rev: rev + 1, updated_at: new Date().toISOString() });
    if (!rev) {
      try {
        await authed(`/rest/v1/${cfg.table}`, { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ user_id: s.user.id, doc, rev: 1, updated_at: new Date().toISOString() }) });
      } catch (e) {
        if (e.status === 409) throw new AccountError("conflict", "Modifié en même temps par un autre appareil.");
        throw e;
      }
      return 1;
    }
    const rows = await authed(`/rest/v1/${cfg.table}?user_id=eq.${s.user.id}&rev=eq.${rev}`, { method: "PATCH", headers: { Prefer: "return=representation" }, body });
    if (!rows || !rows.length) throw new AccountError("conflict", "Modifié en même temps par un autre appareil.");
    return rev + 1;
  }
  async function wipe() {
    const s = await token();
    await authed(`/rest/v1/${cfg.table}?user_id=eq.${s.user.id}`, { method: "DELETE" });
  }

  const API = { cfg, AccountError, getSession, setSession, signUp, signIn, fromLink, recover, setPassword, signOut, deleteAccount, load, save, wipe, redirect };
  global.KotobaAccount = API;
  if (typeof module !== "undefined" && module.exports) module.exports = API;
})(typeof self !== "undefined" ? self : globalThis);
