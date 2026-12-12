// node test/pitch_test.js : intonation (YIN) et comparaison par mores
const P = require("../ext/pitch.js");
const A = require("../ext/analyzer.js");
let ko = 0, n = 0;
const ok = (c, label, extra) => { n++; if (!c) ko++; console.log((c ? "ok   " : "FAIL ") + label + (c || extra === undefined ? "" : "  -> " + JSON.stringify(extra))); };
// sinusoïde glissante 140 -> 260 Hz à 48 kHz, avec un silence au milieu
const SR = 48000, x = new Float32Array(SR * 2);
let ph = 0;
for (let i = 0; i < x.length; i++) {
  const t = i / SR, f = 140 + 60 * t;
  ph += (2 * Math.PI * f) / SR;
  const on = t < 0.8 || t > 1.1;
  x[i] = on ? 0.3 * Math.sin(ph) + 0.12 * Math.sin(2 * ph) + 0.05 * Math.sin(3 * ph) : 0.0005 * Math.sin(i);
}
const p = P.f0(x, SR);
const at = (s) => p[Math.round(s * 100)];
ok(Math.abs(at(0.2) - 152) < 6, "f0 à 0,2 s ≈ 152 Hz", at(0.2));
ok(Math.abs(at(1.5) - 230) < 8, "f0 à 1,5 s ≈ 230 Hz", at(1.5));
ok(at(0.95) === 0, "silence non voisé", at(0.95));
const c = P.curve(p);
ok(c && c.pts[0].y < 0 && c.pts[c.pts.length - 1].y > 0, "courbe montante en demi-tons");
ok(c && c.pts.some((q) => q === null), "trou dans la courbe pendant le silence");
// bruit seul : pas de voix
const noise = Float32Array.from({ length: SR }, () => (Math.random() - 0.5) * 0.2);
ok(P.f0(noise, SR).filter(Boolean).length < 10, "bruit blanc : (presque) pas de voix");
// mores
ok(P.morae("きょうはいい").join("|") === "きょ|う|は|い|い", "mores avec petits kana");
ok(P.morae("ちょっとコーヒー").join("|") === "ちょ|っ|と|こ|ー|ひ|ー", "っ, ー et katakana");
(async () => {
  const an = A.createAnalyzer ? await A.createAnalyzer() : null;
  if (!an) { console.log("(analyseur indisponible en Node : tests de comparaison sur lectures manuelles)"); }
  const tok = (text, reading, pos) => ({ text, reading, pos: pos || "名詞", kind: pos === "記号" ? "punct" : "word" });
  const target = [[tok("今日", "きょう"), tok("は", "は", "助詞"), tok("いい", "いい", "形容詞"), tok("天気", "てんき"), tok("です", "です", "助動詞"), tok("ね", "ね", "助詞"), tok("。", "。", "記号")]];
  const same = P.compare(target, [[tok("今日", "きょう"), tok("わ", "わ", "助詞"), tok("良い", "いい"), tok("天気", "てんき"), tok("です", "です"), tok("ね", "ね")]]);
  ok(same.score === 1 && same.total === 11, "phrase identique (わ pour la particule は)", same.score);
  const miss = P.compare(target, [[tok("今日", "きょう"), tok("は", "は", "助詞"), tok("天気", "てんき"), tok("です", "です")]]);
  ok(miss.score < 0.8 && miss.tokens["0:2"].state === "miss" && miss.tokens["0:5"].state === "miss" && miss.tokens["0:0"].state === "ok", "mots oubliés repérés", miss);
  const sub = P.compare(target, [[tok("京", "きょ"), tok("は", "は", "助詞"), tok("いい", "いい"), tok("電気", "でんき"), tok("です", "です"), tok("ね", "ね")]]);
  ok(sub.tokens["0:3"].state === "part" && sub.ops.find((o) => o.op === "sub").got === "で" && sub.tokens["0:0"].state === "part", "て→で et voyelle longue manquée", sub.ops.filter((o) => o.op !== "ok"));
  const extra = P.compare(target, [[tok("えーと", "えーと"), tok("今日", "きょう"), tok("は", "は", "助詞"), tok("いい", "いい"), tok("天気", "てんき"), tok("です", "です"), tok("ね", "ね")]]);
  ok(extra.ins === 3 && extra.score < 1 && extra.score > 0.8, "hésitation ajoutée : petite pénalité", extra.score);
  ok(P.compare(target, [[]]).score === 0, "rien entendu : 0");
  // ton accent : courbe synthétique, une valeur par more, en demi-tons
  const sent = [[tok("今日", "きょう"), tok("は", "は", "助詞"), tok("いい", "いい", "形容詞"), tok("天気", "てんき"), tok("です", "です", "助動詞"), tok("ね", "ね", "助詞")]];
  const W = [{ word: "今日", reading: "きょう", acc: [1] }, { word: "天気", reading: "てんき", acc: [1] }];
  const mk = (levels) => { const pts = []; const N = levels.length; for (let i = 0; i < N * 10; i++) pts.push({ x: i / (N * 10 - 1), y: levels[Math.min(N - 1, Math.floor(i / 10))] }); return { pts }; };
  // mores : きょ う は い い て ん き で す ね (11). 今日① = H L (+は L) ; 天気① = H L L (+で L)
  const good = P.judgeAccent(mk([3, 0, -0.5, 1, 1, 3, 0, -0.3, -0.5, -1, -1]), sent, W);
  ok(good && good.words.length === 2 && good.words.every((w) => !w.issues.length) && good.score === 1, "accent juste : aucun reproche", good);
  const bad = P.judgeAccent(mk([0, 3, 3, 1, 1, 0, 2, 2.2, -0.5, -1, -1]), sent, W);
  const kyo = bad.words.find((w) => w.word === "今日"), ten = bad.words.find((w) => w.word === "天気");
  ok(kyo.issues.some((x) => /descendre après « きょ »/.test(x)) && ten.issues.some((x) => /descendre après « て »/.test(x)) && bad.score < 0.5, "accent faux : chutes manquées repérées", bad);
  const conj = P.judgeAccent(mk([0, 1, 2, 3]), [[tok("食べ", "たべ", "動詞"), tok("た", "た", "助動詞")]], [{ word: "食べる", reading: "たべる", acc: [2] }]);
  ok(conj && conj.words.length === 0, "forme conjuguée : pas jugée");
  ok(P.judgeAccent(mk([null, null, null, 1].map((v) => v)), sent, W).unreliable === true, "trop peu de voix : estimation refusée");
  ok(P.verdict(0.95) === "Excellent !" && /retravailler/.test(P.verdict(0.3)), "verdicts");
  console.log(ko ? ko + " échec(s) sur " + n : "tout est bon (" + n + " vérifications)");
  process.exit(ko ? 1 : 0);
})();
