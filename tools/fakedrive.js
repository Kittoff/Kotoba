// Faux serveur Google Drive (dossier caché de l'application) pour tester la synchronisation sans réseau.
// node tools/fakedrive.js [port]   puis  GET /__state, POST /__reset, POST /__fail?n=2&status=500&reason=...
const http = require("http");
const port = +process.argv[2] || 8840;
let files = new Map(), seq = 0, fail = null, log = [];
const send = (res, code, body, type) => { res.writeHead(code, { "Content-Type": type || "application/json", "Access-Control-Allow-Origin": "*" }); res.end(typeof body === "string" ? body : JSON.stringify(body)); };
http.createServer((req, res) => {
  const u = new URL(req.url, "http://x");
  if (req.method === "OPTIONS") { res.writeHead(204, { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization,content-type", "Access-Control-Allow-Methods": "GET,POST,PATCH,DELETE" }); return res.end(); }
  let raw = "";
  req.on("data", (c) => (raw += c));
  req.on("end", () => {
    const p = u.pathname;
    if (p === "/__state") return send(res, 200, { files: [...files.values()].map((f) => ({ id: f.id, name: f.name, createdTime: f.createdTime, doc: JSON.parse(f.body) })), log });
    if (p === "/__reset") { files = new Map(); seq = 0; fail = null; log = []; return send(res, 200, { ok: 1 }); }
    if (p === "/__fail") { fail = { n: +u.searchParams.get("n") || 1, status: +u.searchParams.get("status") || 500, reason: u.searchParams.get("reason") || "", message: u.searchParams.get("message") || "injected" }; return send(res, 200, { ok: 1 }); }
    if (p === "/__put") { const id = "f" + ++seq; files.set(id, { id, name: u.searchParams.get("name") || "kotoba-sync.json", createdTime: new Date(Date.now() + seq).toISOString(), body: raw }); return send(res, 200, { id }); }
    log.push(req.method + " " + p + (u.searchParams.get("alt") ? "?alt" : ""));
    if (!/^Bearer /.test(req.headers.authorization || "")) return send(res, 401, { error: { code: 401, message: "no token" } });
    if (fail && fail.n > 0) { fail.n--; return send(res, fail.status, { error: { code: fail.status, message: fail.message, errors: [{ reason: fail.reason }] } }); }
    if (p === "/oauth2/v3/userinfo") return send(res, 200, { email: "moi@example.com", name: "Moi" });
    if (p === "/drive/v3/files" && req.method === "GET") {
      const m = /name='([^']+)'/.exec(u.searchParams.get("q") || "");
      return send(res, 200, { files: [...files.values()].filter((f) => !m || f.name === m[1]).map(({ id, name, createdTime }) => ({ id, name, createdTime })) });
    }
    let m;
    if ((m = /^\/drive\/v3\/files\/(\w+)$/.exec(p))) {
      const f = files.get(m[1]);
      if (!f) return send(res, 404, { error: { code: 404, message: "File not found" } });
      if (req.method === "DELETE") { files.delete(m[1]); return send(res, 204, ""); }
      return send(res, 200, f.body);
    }
    if (p === "/upload/drive/v3/files" && req.method === "POST") {
      const b = /boundary=(.+)$/.exec(req.headers["content-type"] || "")[1];
      const parts = raw.split("--" + b).filter((x) => /Content-Type/i.test(x)).map((x) => x.split("\r\n\r\n").slice(1).join("\r\n\r\n").replace(/\r\n$/, ""));
      const meta = JSON.parse(parts[0]);
      if (!meta.parents || meta.parents[0] !== "appDataFolder") return send(res, 400, { error: { code: 400, message: "parents" } });
      const id = "f" + ++seq; files.set(id, { id, name: meta.name, createdTime: new Date(Date.now() + seq).toISOString(), body: parts[1] });
      return send(res, 200, { id });
    }
    if ((m = /^\/upload\/drive\/v3\/files\/(\w+)$/.exec(p)) && req.method === "PATCH") {
      const f = files.get(m[1]);
      if (!f) return send(res, 404, { error: { code: 404, message: "File not found" } });
      f.body = raw; return send(res, 200, { id: f.id });
    }
    send(res, 404, { error: { code: 404, message: "route " + p } });
  });
}).listen(port, "127.0.0.1", () => console.log("fake drive on " + port));
