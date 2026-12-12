// Faux Supabase (Auth + table kotoba_sync + delete_my_account) pour tester les comptes Kotoba sans réseau.
// node tools/fakesupabase.js [port]  ;  POST /__reset?confirm=1, /__expire, /__revoke, /__bump?email=, GET /__state, /__link?email=&type=signup|recovery
const http = require("http"), crypto = require("crypto");
const port = +process.argv[2] || 8860, KEY = "sb_publishable_test";
let users, tokens, refresh, rows, mails, confirm, bumpNext, log;
function reset(c) { users = new Map(); tokens = new Map(); refresh = new Map(); rows = new Map(); mails = []; confirm = !!c; bumpNext = null; log = []; }
reset(false);
const rnd = () => crypto.randomBytes(12).toString("hex");
const pub = (u) => ({ id: u.id, email: u.email, identities: [{ id: u.id }], email_confirmed_at: u.confirmed ? "2026-01-01T00:00:00Z" : null });
function session(u) {
  const at = "at_" + rnd(), rt = "rt_" + rnd();
  tokens.set(at, { uid: u.id, exp: Date.now() + 3600e3 });
  refresh.set(rt, u.id);
  return { access_token: at, token_type: "bearer", expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, refresh_token: rt, user: pub(u) };
}
const send = (res, code, body, extra) => { res.writeHead(code, Object.assign({ "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" }, extra || {})); res.end(body === undefined ? "" : JSON.stringify(body)); };
const err = (res, code, error_code, msg) => send(res, code, { code, error_code, msg });
const byEmail = (e) => [...users.values()].find((u) => u.email === e);
http.createServer((req, res) => {
  const u = new URL(req.url, "http://x"), p = u.pathname, q = u.searchParams;
  if (req.method === "OPTIONS") { res.writeHead(204, { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*", "Access-Control-Allow-Methods": "*" }); return res.end(); }
  let raw = "";
  req.on("data", (c) => (raw += c));
  req.on("end", () => {
    const body = raw ? JSON.parse(raw) : {};
    if (p === "/__reset") { reset(q.get("confirm") === "1"); return send(res, 200, { ok: 1 }); }
    if (p === "/__expire") { for (const t of tokens.values()) t.exp = 0; return send(res, 200, { ok: 1 }); }
    if (p === "/__revoke") { tokens.clear(); refresh.clear(); return send(res, 200, { ok: 1 }); }
    if (p === "/__bump") { bumpNext = byEmail(q.get("email")).id; return send(res, 200, { ok: 1 }); }
    if (p === "/__state") return send(res, 200, { users: [...users.values()].map((x) => ({ email: x.email, confirmed: x.confirmed })), rows: [...rows].map(([k, v]) => ({ user: users.get(k) && users.get(k).email, rev: v.rev, cards: Object.keys(v.doc.cards || {}).length, lib: Object.keys(v.doc.lib || {}).length })), mails, log });
    if (p === "/__link") {
      const x = byEmail(q.get("email")), s = session(x), type = q.get("type");
      if (type === "signup") x.confirmed = true;
      return send(res, 200, { hash: `access_token=${s.access_token}&expires_at=${s.expires_at}&expires_in=3600&refresh_token=${s.refresh_token}&token_type=bearer&type=${type}` });
    }
    log.push(req.method + " " + p);
    if (req.headers.apikey !== KEY) return send(res, 401, { message: "Invalid API key" });
    const auth = (req.headers.authorization || "").replace(/^Bearer /, "");
    const tok = tokens.get(auth);
    const me = tok && tok.exp > Date.now() ? users.get(tok.uid) : null;
    if (p === "/auth/v1/signup") {
      if (byEmail(body.email)) { if (confirm) return send(res, 200, { id: rnd(), email: body.email, identities: [] }); return err(res, 422, "user_already_exists", "User already registered"); }
      if ((body.password || "").length < 8) return err(res, 422, "weak_password", "Password should be at least 8 characters.");
      const x = { id: crypto.randomUUID(), email: body.email, password: body.password, confirmed: !confirm };
      users.set(x.id, x);
      if (confirm) { mails.push({ to: x.email, type: "signup", redirect: q.get("redirect_to") }); return send(res, 200, pub(x)); }
      return send(res, 200, session(x));
    }
    if (p === "/auth/v1/token") {
      if (q.get("grant_type") === "password") {
        const x = byEmail(body.email);
        if (!x || x.password !== body.password) return err(res, 400, "invalid_credentials", "Invalid login credentials");
        if (!x.confirmed) return err(res, 400, "email_not_confirmed", "Email not confirmed");
        return send(res, 200, session(x));
      }
      const uid = refresh.get(body.refresh_token);
      if (!uid) return err(res, 400, "refresh_token_not_found", "Invalid Refresh Token: Refresh Token Not Found");
      refresh.delete(body.refresh_token);
      return send(res, 200, session(users.get(uid)));
    }
    if (p === "/auth/v1/recover") { if (byEmail(body.email)) mails.push({ to: body.email, type: "recovery", redirect: q.get("redirect_to") }); return send(res, 200, {}); }
    if (!me) return send(res, 401, { code: "PGRST301", message: "JWT expired" });
    if (p === "/auth/v1/user" && req.method === "GET") return send(res, 200, pub(me));
    if (p === "/auth/v1/user" && req.method === "PUT") { if ((body.password || "").length < 8) return err(res, 422, "weak_password", "Password should be at least 8 characters."); me.password = body.password; return send(res, 200, pub(me)); }
    if (p === "/auth/v1/logout") { tokens.delete(auth); return send(res, 204); }
    if (p === "/rest/v1/rpc/delete_my_account") { rows.delete(me.id); users.delete(me.id); return send(res, 204); }
    if (p === "/rest/v1/kotoba_sync") {
      const uidF = (q.get("user_id") || "").replace(/^eq\./, ""), revF = q.get("rev") ? +q.get("rev").replace(/^eq\./, "") : null;
      const visible = uidF === me.id; // règles de la base : seulement sa ligne
      if (req.method === "GET") {
        const r = visible && rows.get(me.id);
        const out = r ? [{ doc: r.doc, rev: r.rev }] : [];
        if (r && bumpNext === me.id) { bumpNext = null; r.rev++; } // un autre appareil écrit juste après cette lecture
        return send(res, 200, out);
      }
      if (req.method === "POST") {
        if (body.user_id !== me.id) return send(res, 403, { code: "42501", message: "new row violates row-level security policy" });
        if (rows.has(me.id)) return send(res, 409, { code: "23505", message: "duplicate key value violates unique constraint" });
        rows.set(me.id, { doc: body.doc, rev: body.rev });
        return send(res, 201);
      }
      if (req.method === "PATCH") {
        const r = visible && rows.get(me.id);
        if (!r || (revF != null && r.rev !== revF)) return send(res, 200, []);
        r.doc = body.doc; r.rev = body.rev;
        return send(res, 200, [{ user_id: me.id, rev: r.rev }]);
      }
      if (req.method === "DELETE") { if (visible) rows.delete(me.id); return send(res, 204); }
    }
    send(res, 404, { message: "route " + p });
  });
}).listen(port, "127.0.0.1", () => console.log("fake supabase on " + port));
