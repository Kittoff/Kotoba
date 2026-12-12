// Faux serveur de l'API YouTube Data v3 pour tester les découvertes sans réseau.
// node tools/fakeyt.js [port]  ;  GET /__state, POST /__reset, POST /__fail?reason=quotaExceeded&status=403&n=1
const http = require("http");
const port = +process.argv[2] || 8850;
const pad = (s, n = 11) => (s + "x".repeat(n)).slice(0, n);
const CH = {
  UCcook: { title: "まいにち和食キッチン", desc: "和食の作り方を毎日紹介します。料理の基本。", subs: 120000, videos: 340 },
  UCtrip: { title: "ゆる旅ちゃんねる", desc: "日本各地の旅行と温泉の動画", subs: 54000, videos: 120 },
  UCeng: { title: "Cooking With Tom", desc: "Easy western recipes in English", subs: 900000, videos: 800 },
  UCbento: { title: "お弁当と和食の時間", desc: "毎朝のお弁当作りと和食レシピ", subs: 33000, videos: 210 },
};
// chaînes supplémentaires : 12 japonaises sur le 和食, et une anglaise qui en parle avec quelques mots japonais
for (let i = 1; i <= 12; i++) CH["UCwa" + i] = { title: "和食の台所" + i, desc: "毎日の和食レシピと料理のコツを紹介するチャンネルです。", subs: 1000 * i, videos: 50 };
CH.UCjapan = { title: "Japan Food Guide 和食", desc: "We explore Japanese food culture, washoku recipes and travel tips in English every week.", subs: 500000, videos: 300 };
const chId = (k) => "UC" + pad(k.slice(2), 22).replace(/x/g, "A");
const V = [];
const add = (ch, title, dur, cap, tags) => V.push({ id: pad("v" + V.length + ch.slice(2, 6)), ch, title, dur, cap, tags: tags || [] });
add("UCcook", "簡単な味噌汁の作り方｜和食の基本", "PT8M12S", true, ["料理", "和食", "味噌汁"]);
add("UCcook", "だし巻き卵をふわふわにするコツ", "PT6M2S", true, ["料理", "卵焼き"]);
add("UCcook", "肉じゃがの作り方 和食の定番", "PT11M40S", false, ["料理", "和食"]);
add("UCcook", "#shorts 一分で分かる和食の豆知識", "PT45S", false);
add("UCbento", "和食のお弁当 一週間の献立", "PT14M5S", true, ["お弁当", "和食"]);
add("UCbento", "朝五分で作る和食のお弁当", "PT9M30S", false);
add("UCtrip", "京都で和食の名店めぐり", "PT22M", true, ["旅行", "京都"]);
add("UCtrip", "温泉旅館の朝ごはん", "PT12M", false);
add("UCeng", "Japanese food 和食 tutorial in English", "PT10M", true);
add("UCcook", "料理の基本 包丁の使い方", "PT7M", true);
let log = [], fail = null;
const thumbs = (u) => ({ default: { url: u }, medium: { url: u } });
const vid = (v) => ({ id: v.id, snippet: { title: v.title, channelId: chId(v.ch), channelTitle: CH[v.ch].title, tags: v.tags, defaultAudioLanguage: v.ch === "UCeng" ? "en" : "ja", publishedAt: "2026-11-01T00:00:00Z", thumbnails: thumbs("http://127.0.0.1:" + port + "/t.png") }, contentDetails: { duration: v.dur, caption: v.cap ? "true" : "false" }, statistics: { viewCount: "12345" } });
const chan = (k) => ({ id: chId(k), snippet: { title: CH[k].title, description: CH[k].desc, customUrl: "@" + k.slice(2), thumbnails: thumbs("http://127.0.0.1:" + port + "/t.png") }, contentDetails: { relatedPlaylists: { uploads: "UU" + k } }, statistics: { subscriberCount: String(CH[k].subs), videoCount: String(CH[k].videos) } });
const keyOf = (id) => Object.keys(CH).find((k) => chId(k) === id);
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkqF9fDwAEhQG8L1nHGAAAAABJRU5ErkJggg==", "base64");
const send = (res, code, body) => { res.writeHead(code, { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" }); res.end(JSON.stringify(body)); };
http.createServer((req, res) => {
  const u = new URL(req.url, "http://x"), p = u.pathname, q = u.searchParams;
  if (p === "/t.png") { res.writeHead(200, { "Content-Type": "image/png" }); return res.end(PNG); }
  if (p === "/__state") return send(res, 200, { log });
  if (p === "/__reset") { log = []; fail = null; return send(res, 200, { ok: 1 }); }
  if (p === "/__fail") { fail = { reason: q.get("reason"), status: +q.get("status") || 403, n: +q.get("n") || 1 }; return send(res, 200, { ok: 1 }); }
  const name = p.replace("/youtube/v3/", "");
  log.push(name + (q.get("q") ? ":" + q.get("q") : ""));
  if (q.get("key") === "bad") return send(res, 400, { error: { code: 400, message: "API key not valid. Please pass a valid API key.", errors: [{ reason: "badRequest" }] } });
  if (!q.get("key")) return send(res, 403, { error: { code: 403, message: "no key", errors: [{ reason: "forbidden" }] } });
  if (fail && fail.n > 0) { fail.n--; return send(res, fail.status, { error: { code: fail.status, message: "injected", errors: [{ reason: fail.reason }] } }); }
  if (name === "videos") {
    const ids = (q.get("id") || "").split(",");
    if (ids[0] === "jNQXAC9IVRw") return send(res, 200, { items: [{ id: "jNQXAC9IVRw" }] });
    return send(res, 200, { items: V.filter((v) => ids.includes(v.id)).map(vid) });
  }
  if (name === "channels") {
    if (q.get("forHandle")) { const k = Object.keys(CH).find((k) => "@" + k.slice(2) === q.get("forHandle")); return send(res, 200, k ? { items: [chan(k)] } : {}); }
    return send(res, 200, { items: (q.get("id") || "").split(",").map(keyOf).filter(Boolean).map(chan) });
  }
  if (name === "playlistItems") { const k = q.get("playlistId").slice(2); return send(res, 200, { items: V.filter((v) => v.ch === k).map((v) => ({ contentDetails: { videoId: v.id } })) }); }
  if (name === "search") {
    const words = (q.get("q") || "").split(/\s+/).filter(Boolean);
    const hit = (s) => words.some((w) => s.includes(w));
    if (q.get("type") === "channel") return send(res, 200, { items: Object.keys(CH).filter((k) => hit(CH[k].title + CH[k].desc)).map((k) => ({ id: { channelId: chId(k) }, snippet: { channelId: chId(k) } })) });
    return send(res, 200, { items: V.filter((v) => hit(v.title + v.tags.join(" "))).map((v) => ({ id: { videoId: v.id }, snippet: {} })) });
  }
  send(res, 404, { error: { code: 404, message: "route " + p } });
}).listen(port, "127.0.0.1", () => console.log("fake youtube on " + port));
