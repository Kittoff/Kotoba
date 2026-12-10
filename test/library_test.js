// node test/library_test.js : lecture des fichiers de sous-titres (encodages, .zip) et couverture lexicale
const fs = require("fs"), vm = require("vm"), path = require("path");
const L = require("../ext/library.js");
const ctx = { chrome: {}, console }; vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(__dirname, "../ext/common.js"), "utf8"), ctx);
const { kCoverage, kLemmaCounts, kCoverageLabel, kLibKey } = vm.runInContext("({ kCoverage, kLemmaCounts, kCoverageLabel, kLibKey })", ctx);
global.kLemmaCounts = kLemmaCounts;
let ko = 0, n = 0;
const ok = (c, label, extra) => { n++; if (!c) ko++; console.log((c ? "ok   " : "FAIL ") + label + (c || extra === undefined ? "" : "  -> " + JSON.stringify(extra))); };
const file = (name) => ({ name, arrayBuffer: async () => { const b = fs.readFileSync(path.join(__dirname, "lib", name)); return b.buffer.slice(b.byteOffset, b.byteOffset + b.length); } });
(async () => {
  const items = await L.readFiles([file("Slice 10.srt"), file("Slice 02.srt"), file("Slice 01.srt"), file("Fantasy S1.zip")]);
  ok(items.length === 5, "5 épisodes lus (readme et __MACOSX ignorés)", items.map((i) => i.name));
  const z = items.filter((i) => i.group === "Fantasy S1");
  ok(z.length === 2 && z[0].name === "第1話" && z[1].name === "第2話", "zip : noms japonais, ordre", z.map((i) => i.name));
  ok(L.parseSubtitles(z[0].text, "第1話.ass").length === 30 && L.parseSubtitles(z[0].text, "x.ass")[0].text === "今日はいい天気ですね。", ".ass en UTF-16 avec balises retirées");
  const s = items.filter((i) => i.group !== "Fantasy S1");
  ok(s.map((i) => i.name).join("|") === "Slice 01|Slice 02|Slice 10", "tri naturel (01, 02, 10)", s.map((i) => i.name));
  ok(s[0].group === "Slice", "groupe = préfixe commun", s[0].group);
  ok(/魔法使い/.test(s[1].text), "Shift-JIS décodé");
  ok(!/^﻿/.test(s[2].text) && L.parseSubtitles(s[2].text, "a.srt").length === 18, "UTF-8 avec BOM");
  // couverture
  const fake = (txt) => [[...txt].map((c) => ({ kind: /[。、！？]/.test(c) ? "punct" : "word", base: c, text: c }))];
  const e = await L.buildEntry({ name: "x", group: "g", text: "1\n00:00:01,000 --> 00:00:02,000\nあいう。\n\n2\n00:00:03,000 --> 00:00:04,000\nあいえ\n\n3\n00:00:05,000 --> 00:00:06,000\nああお\n\n4\n00:00:07,000 --> 00:00:08,000\nあか\n\n5\n00:00:09,000 --> 00:00:10,000\nあき" }, async (texts) => texts.map(fake));
  ok(e && e.counts["あ"] === 6 && e.ex["お"] === 2 && e.lines.length === 5 && e.id === "import:g/x", "entrée : occurrences et exemples", e);
  const c = kCoverage(e.counts, { "あ": "known", "い": "ignored", "う": "learning" });
  ok(Math.abs(c.pct - 8 / 13) < 1e-9 && c.unknown === 5, "couverture pondérée (8/13)", c);
  ok(c.need === 4, "mots à apprendre pour 90 % (8+4 ≥ 11,7)", c.need);
  ok(kCoverageLabel(0.96).cls === "easy" && kCoverageLabel(0.9).cls === "ideal" && kCoverageLabel(0.82).cls === "challenge" && kCoverageLabel(0.5).cls === "hard", "niveaux");
  ok(kLibKey("a") !== kLibKey("b") && kLibKey("page:x") === kLibKey("page:x") && /^lib:/.test(kLibKey("z")), "clés de stockage");
  ok((await L.buildEntry({ name: "en", text: "1\n00:00:01,000 --> 00:00:02,000\nHello\n" }, async (t) => t.map(fake))) === null, "fichier sans japonais ignoré");
  const lc = kLemmaCounts([fake("あい"), fake("あ")]);
  ok(lc.counts["あ"] === 2 && lc.ex["い"] === 0, "kLemmaCounts");
  console.log(ko ? ko + " échec(s) sur " + n : "tout est bon (" + n + " vérifications)");
  process.exit(ko ? 1 : 0);
})();
