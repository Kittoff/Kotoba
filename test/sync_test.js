// node test/sync_test.js : scénarios et test aléatoire de la fusion entre appareils
const S = require("../ext/sync.js");
let ko = 0, n = 0;
const ok = (c, label, extra) => { n++; if (!c) { ko++; console.log("FAIL " + label + (extra ? " : " + extra : "")); } else if (process.env.V) console.log("ok   " + label); };
const clone = (x) => (x == null ? x : JSON.parse(JSON.stringify(x)));

class Cloud { constructor() { this.doc = null; } }
class Device {
  constructor(name) { this.name = name; this.storage = { cards: [], words: {}, settings: {}, stats: {} }; this.base = null; }
  card(lemma, extra) { return Object.assign({ id: this.name + lemma, lemma, reading: lemma, meaning: "m", created: 1, due: 1, interval: 0, ease: 2.5, reps: 0, lapses: 0 }, extra || {}); }
  add(lemma, extra) { if (!this.storage.cards.find((c) => c.lemma === lemma)) this.storage.cards.push(this.card(lemma, extra)); }
  del(lemma) { this.storage.cards = this.storage.cards.filter((c) => c.lemma !== lemma); }
  review(lemma, now) { const c = this.storage.cards.find((x) => x.lemma === lemma); if (c) { c.reps++; c.lastReview = now; c.due = now + 1000; } }
  sync(cloud, now, o) {
    const o2 = o || {};
    const local = S.localState(this.storage, { prefs: true });
    const res = S.merge({ local, base: this.base, remote: clone(cloud.doc), now });
    const g = S.needsConfirm(res, this.base || S.emptyDoc(0));
    if (g && this.base && !o2.force) return Object.assign(res, { blocked: g });
    if (res.changed.remote) cloud.doc = clone(res.doc);
    if (res.changed.local) Object.assign(this.storage, clone(S.storagePatch(res.state, this.storage, res.changed.groups)));
    this.base = clone(res.doc);
    return res;
  }
  view() { return S.stable({ cards: Object.fromEntries(this.storage.cards.map((c) => [c.lemma, c])), words: this.storage.words, prefs: S.localState(this.storage).prefs, stats: this.storage.stats }); }
}
const lemmas = (d) => d.storage.cards.map((c) => c.lemma).sort().join(",");

// 1) premier envoi
{ const cl = new Cloud(), a = new Device("A"); a.add("犬"); a.add("猫"); a.storage.words = { 犬: "learning" };
  const r = a.sync(cl, 100); ok(r.changed.remote && !r.changed.local, "1 premier envoi"); ok(S.counts(cl.doc).cards === 2 && S.counts(cl.doc).words === 1, "1 contenu du cloud"); }
// 2) deuxième appareil récupère tout
{ const cl = new Cloud(), a = new Device("A"), b = new Device("B"); a.add("犬"); a.add("猫"); a.storage.words = { 犬: "known" }; a.sync(cl, 100);
  const r = b.sync(cl, 200); ok(r.changed.local && !r.changed.remote, "2 B récupère"); ok(lemmas(b) === "犬,猫" && b.storage.words["犬"] === "known", "2 contenu de B"); }
// 3) ajouts des deux côtés
{ const cl = new Cloud(), a = new Device("A"), b = new Device("B"); a.add("犬"); a.sync(cl, 100); b.sync(cl, 110);
  a.add("猫"); b.add("鳥"); a.sync(cl, 200); b.sync(cl, 210); a.sync(cl, 220);
  ok(lemmas(a) === "犬,猫,鳥" && lemmas(b) === "犬,猫,鳥", "3 ajouts croisés", lemmas(a) + " | " + lemmas(b)); }
// 4) suppression propagée, sans ressusciter
{ const cl = new Cloud(), a = new Device("A"), b = new Device("B"); a.add("犬"); a.add("猫"); a.sync(cl, 100); b.sync(cl, 110);
  a.del("犬"); a.sync(cl, 200); b.sync(cl, 210); ok(lemmas(b) === "猫", "4 suppression reçue"); a.sync(cl, 220); ok(lemmas(a) === "猫", "4 pas de résurrection"); }
// 5) révisions des deux côtés : la plus récente gagne, identique partout
{ const cl = new Cloud(), a = new Device("A"), b = new Device("B"); a.add("犬"); a.sync(cl, 100); b.sync(cl, 110);
  a.review("犬", 300); b.review("犬", 400); b.review("犬", 410); a.sync(cl, 500); b.sync(cl, 510); a.sync(cl, 520);
  ok(a.view() === b.view(), "5 convergence"); ok(a.storage.cards[0].reps === 2, "5 la modification de B (plus récente) gagne", String(a.storage.cards[0].reps)); }
// 6) une modification d'un côté et rien de l'autre : pas de conflit
{ const cl = new Cloud(), a = new Device("A"), b = new Device("B"); a.add("犬"); a.sync(cl, 100); b.sync(cl, 110);
  a.review("犬", 300); a.sync(cl, 310); const r = b.sync(cl, 320); ok(r.changed.local && b.storage.cards[0].reps === 1, "6 modification reçue"); ok(!b.sync(cl, 330).changed.remote, "6 rien à renvoyer"); }
// 7) le cloud a été vidé : l'appareil le reconstitue et ne perd rien
{ const cl = new Cloud(), a = new Device("A"); a.add("犬"); a.add("猫"); a.sync(cl, 100); cl.doc = S.emptyDoc(0);
  const r = a.sync(cl, 200); ok(lemmas(a) === "犬,猫" && S.counts(cl.doc).cards === 2, "7 cloud reconstitué", lemmas(a)); ok(!r.changed.local, "7 local intact"); }
{ const cl = new Cloud(), a = new Device("A"); a.add("犬"); a.sync(cl, 100); cl.doc = null; a.sync(cl, 200); ok(S.counts(cl.doc).cards === 1 && lemmas(a) === "犬", "7b fichier supprimé"); }
// 8) première synchro avec des données des deux côtés : on garde la carte la plus avancée, on ne perd rien
{ const cl = new Cloud(), a = new Device("A"), b = new Device("B"); a.add("犬", { reps: 5, lastReview: 900 }); a.add("猫"); a.sync(cl, 1000);
  b.add("犬", { reps: 1, lastReview: 100 }); b.add("鳥"); b.storage.words = { 犬: "known" }; b.sync(cl, 1100); a.sync(cl, 1200);
  ok(lemmas(b) === "犬,猫,鳥" && lemmas(a) === "犬,猫,鳥", "8 union", lemmas(a) + "|" + lemmas(b)); ok(b.storage.cards.find((c) => c.lemma === "犬").reps === 5, "8 la carte la plus avancée est gardée"); ok(a.view() === b.view(), "8 convergence"); }
// 9) mots : statuts, retour à « nouveau » (clé supprimée)
{ const cl = new Cloud(), a = new Device("A"), b = new Device("B"); a.storage.words = { 犬: "learning", 猫: "known" }; a.sync(cl, 100); b.sync(cl, 110);
  delete a.storage.words["猫"]; a.storage.words["犬"] = "known"; a.sync(cl, 200); b.sync(cl, 210);
  ok(S.stable(b.storage.words) === S.stable({ 犬: "known" }), "9 mots", S.stable(b.storage.words)); }
// 10) réglages : seulement la liste blanche ; secrets et réglages de la machine restent locaux
{ const cl = new Cloud(), a = new Device("A"), b = new Device("B"); a.storage.settings = { furigana: false, romaji: true, ankiDeck: "X", transcribeEngine: "local", fontSize: 40 }; a.sync(cl, 100);
  b.storage.settings = { transcribeEngine: "chrome", ankiDeck: "Y" }; b.sync(cl, 110);
  ok(b.storage.settings.furigana === false && b.storage.settings.romaji === true && b.storage.settings.fontSize === 40, "10 réglages d'affichage reçus");
  ok(b.storage.settings.ankiDeck === "Y" && b.storage.settings.transcribeEngine === "chrome", "10 réglages de la machine intacts"); ok(!("ankiDeck" in cl.doc.prefs) && !("transcribeEngine" in cl.doc.prefs), "10 non envoyés"); }
// 10b) groupe « réglages » désactivé
{ const cl = new Cloud(), a = new Device("A"); a.storage.settings = { furigana: false }; const local = S.localState(a.storage, { prefs: false });
  const res = S.merge({ local, base: null, remote: null, now: 5, groups: ["cards", "words", "stats"] }); ok(Object.keys(res.doc.prefs).length === 0, "10b réglages exclus"); }
// 11) statistiques : le plus grand de chaque compteur
{ const cl = new Cloud(), a = new Device("A"), b = new Device("B"); a.storage.stats = { "2026-12-01": { watch: 100, lookups: 2 } }; a.sync(cl, 100); b.sync(cl, 110);
  a.storage.stats["2026-12-01"] = { watch: 150, lookups: 2 }; b.storage.stats["2026-12-01"] = { watch: 120, lookups: 5, reviews: 3 }; a.sync(cl, 200); b.sync(cl, 210); a.sync(cl, 220);
  ok(S.stable(a.storage.stats) === S.stable({ "2026-12-01": { watch: 150, lookups: 5, reviews: 3 } }) && a.view() === b.view(), "11 statistiques", S.stable(a.storage.stats)); }
// 12) garde-fou : suppression massive en attente
{ const cl = new Cloud(), a = new Device("A"), b = new Device("B"); for (let i = 0; i < 20; i++) a.add("w" + i); a.sync(cl, 100); b.sync(cl, 110);
  for (let i = 0; i < 15; i++) a.del("w" + i); const r = a.sync(cl, 200); ok(r.blocked && r.blocked.remote === 15, "12 bloqué", JSON.stringify(r.blocked)); ok(S.counts(cl.doc).cards === 20, "12 cloud intact");
  a.sync(cl, 210, { force: true }); const rb = b.sync(cl, 220); ok(!rb.blocked && lemmas(b).split(",").length === 5, "12 forcé : propagé sans nouvelle confirmation"); }
{ const cl = new Cloud(), a = new Device("A"), b = new Device("B"); for (let i = 0; i < 3; i++) a.add("w" + i); a.sync(cl, 100); a.del("w0"); ok(!a.sync(cl, 200).blocked, "12b petite suppression non bloquée"); }
// 13) pierres tombales anciennes oubliées
{ const cl = new Cloud(), a = new Device("A"); a.add("犬"); a.add("猫"); a.sync(cl, 100); a.del("犬"); a.sync(cl, 200); ok(cl.doc.cards["犬"].d === 1, "13 pierre tombale écrite");
  a.sync(cl, 200 + S.TOMB_TTL + 5); ok(!("犬" in cl.doc.cards), "13 pierre tombale oubliée"); }
// 14) version future refusée
{ let err = null; try { S.merge({ local: S.localState({}), base: null, remote: { v: 99 }, now: 1 }); } catch (e) { err = e; } ok(err && /plus récente/.test(err.message), "14 version trop récente refusée"); }
// 15) deux fichiers du cloud en double
{ const d1 = S.docFromState({ cards: { 犬: { lemma: "犬", reps: 1 } }, words: { a: "known" }, prefs: {}, stats: {} }, 100), d2 = S.docFromState({ cards: { 猫: { lemma: "猫" }, 犬: { lemma: "犬", reps: 4 } }, words: {}, prefs: {}, stats: {} }, 200);
  const u = S.unionDocs([d1, d2], 300); ok(Object.keys(u.cards).length === 2 && u.cards["犬"].v.reps === 4 && u.words.a.v === "known", "15 union de doublons"); }
// 16) remplacer : cloud -> appareil et appareil -> cloud
{ const a = new Device("A"); a.add("犬"); a.storage.words = { 犬: "known" }; const doc = S.docFromState(S.localState(a.storage), 50); const st = S.stateFromDoc(doc); ok(Object.keys(st.cards).length === 1 && st.words["犬"] === "known", "16 aller-retour état/document"); }

// 16b) « envoyer cet appareil » : les éléments absents reçoivent une pierre tombale et les autres appareils s'alignent
{ const cl = new Cloud(), a = new Device("A"), b = new Device("B"); a.add("犬"); a.add("猫"); a.add("鳥"); a.sync(cl, 100); b.sync(cl, 110);
  a.del("猫"); a.del("鳥"); cl.doc = S.replaceDoc(S.localState(a.storage), cl.doc, 200); a.base = clone(cl.doc);
  ok(cl.doc.cards["猫"].d === 1 && cl.doc.cards["犬"].v, "16b pierres tombales écrites"); b.sync(cl, 210); ok(lemmas(b) === "犬", "16b B s'aligne", lemmas(b)); }

// 18) découvertes YouTube et bibliothèque : stockage réel (clés lib:* et libIdx), suppression et clé YouTube
{
  const read = (st) => Object.assign({}, st, { lib: (st.libIdx || []).map((k) => st[k]).filter(Boolean) });
  const apply = (st, patch) => { const p = clone(patch); const rm = p.__remove || []; delete p.__remove; Object.assign(st, p); for (const k of rm) delete st[k]; };
  const dev = () => ({ st: {}, base: null });
  const sync = (d, cl, now, o) => {
    const res = S.merge({ local: S.localState(read(d.st), o), base: d.base, remote: clone(cl.doc), now });
    if (res.changed.remote) cl.doc = clone(res.doc);
    if (res.changed.local) apply(d.st, S.storagePatch(res.state, read(d.st), res.changed.groups));
    d.base = clone(res.doc);
    return res;
  };
  const cl = new Cloud(), a = dev(), b = dev();
  Object.assign(a.st, { ytCfg: { key: "AIzaX" }, ytSeeds: [{ key: "v:abc", type: "video", id: "abc", title: "味噌汁", added: 1 }], ytHide: { zzz: 5 },
    ytDisc: { videos: { v1: { id: "v1", title: "和食", from: [{ seed: "v:abc" }] } }, channels: { UC1: { id: "UC1", title: "チャンネル" } } },
    libIdx: ["lib:a", "lib:b"], "lib:a": { key: "lib:a", id: "file:1", title: "Ep 1", counts: { 犬: 2 } }, "lib:b": { key: "lib:b", id: "file:2", title: "Ep 2", counts: { 猫: 1 }, watched: true } });
  sync(a, cl, 100); sync(b, cl, 110);
  ok(b.st.ytCfg && b.st.ytCfg.key === "AIzaX", "18 clé YouTube reçue");
  ok(b.st.ytSeeds.length === 1 && b.st.ytHide.zzz === 5 && b.st.ytDisc.videos.v1.title === "和食" && b.st.ytDisc.channels.UC1, "18 sources, suggestions et « pas intéressé » reçus");
  ok(S.stable(b.st.libIdx) === S.stable(["lib:a", "lib:b"]) && b.st["lib:b"].watched === true, "18 bibliothèque reçue");
  // B retire une source et un épisode, A ajoute un épisode
  b.st.ytSeeds = []; b.st.ytDisc = { videos: {}, channels: {} }; b.st.libIdx = ["lib:b"]; delete b.st["lib:a"];
  a.st.libIdx = a.st.libIdx.concat(["lib:c"]); a.st["lib:c"] = { key: "lib:c", id: "file:3", title: "Ep 3", counts: {} };
  sync(b, cl, 200); sync(a, cl, 210); sync(b, cl, 220);
  ok(a.st.ytSeeds.length === 0 && !a.st.ytDisc.videos.v1, "18 source retirée sur l'autre appareil", a.st.ytSeeds);
  ok(S.stable(a.st.libIdx) === S.stable(["lib:b", "lib:c"]) && !("lib:a" in a.st), "18 épisode supprimé (clé effacée), ajout conservé", a.st.libIdx);
  ok(S.stable(b.st.libIdx) === S.stable(["lib:b", "lib:c"]) && b.st["lib:c"].title === "Ep 3", "18 ajout reçu");
  ok(!sync(a, cl, 230).changed.local && !sync(b, cl, 240).changed.local, "18 stable");
  // option : ne pas envoyer la clé
  const c2 = new Cloud(), x = dev();
  x.st.ytCfg = { key: "AIzaSecret" };
  sync(x, c2, 10, { ytKey: false });
  ok(!c2.doc.yt.k, "18 clé non envoyée si l'option est décochée");
  // document d'une ancienne version (sans yt ni lib) : rien n'est perdu
  const old = { v: 1, cards: {}, words: {}, prefs: {}, stats: {} };
  const c3 = new Cloud(); c3.doc = old; const y = dev(); Object.assign(y.st, { libIdx: ["lib:a"], "lib:a": { key: "lib:a", title: "Ep" } });
  y.base = clone(old); sync(y, c3, 50);
  ok(y.st["lib:a"] && c3.doc.lib["lib:a"], "18 cloud d'une ancienne version : la bibliothèque est ajoutée, pas supprimée");
}

// 17) test aléatoire : deux appareils, opérations au hasard, synchronisations à des moments quelconques
function rng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }
for (let seed = 1; seed <= 400; seed++) {
  const R = rng(seed), cl = new Cloud(), devs = [new Device("A"), new Device("B"), new Device("C")];
  const pool = ["犬", "猫", "鳥", "魚", "馬", "牛"], deleted = new Set(), added = new Set(); let t = 1000, threw = null;
  try {
    for (let step = 0; step < 60; step++) {
      t += 1 + Math.floor(R() * 50);
      const d = devs[Math.floor(R() * devs.length)], l = pool[Math.floor(R() * pool.length)], op = Math.floor(R() * 10);
      if (op === 0 || op === 1) { if (!d.storage.cards.find((c) => c.lemma === l)) { d.add(l); added.add(l); } }
      else if (op === 2) { d.review(l, t); }
      else if (op === 3) { if (d.storage.cards.find((c) => c.lemma === l)) { d.del(l); deleted.add(l); } }
      else if (op === 4) { d.storage.words[l] = ["known", "learning", "ignored"][Math.floor(R() * 3)]; }
      else if (op === 5) { delete d.storage.words[l]; }
      else if (op === 6) { d.storage.settings.fontSize = 20 + Math.floor(R() * 30); }
      else if (op === 7) { const day = "2026-12-0" + (1 + Math.floor(R() * 3)); const s = d.storage.stats[day] || {}; s.watch = (s.watch || 0) + 1; d.storage.stats[day] = s; }
      else { d.sync(cl, t); }
    }
    // retour au calme : chacun se synchronise deux fois, dans l'ordre
    for (let k = 0; k < 2; k++) for (const d of devs) { t += 10; d.sync(cl, t); }
  } catch (e) { threw = e; }
  ok(!threw, "17 aucune erreur (graine " + seed + ")", threw && threw.stack);
  if (threw) break;
  const v = devs.map((d) => d.view());
  ok(v[0] === v[1] && v[1] === v[2], "17 convergence (graine " + seed + ")");
  ok(devs.every((d) => !d.sync(cl, t + 100).changed.local), "17 stable après convergence (graine " + seed + ")");
  for (const l of added) if (!deleted.has(l)) ok(devs.every((d) => d.storage.cards.some((c) => c.lemma === l)), "17 aucune carte perdue " + l + " (graine " + seed + ")");
}
console.log(ko ? ko + " échec(s) sur " + n + " vérifications" : "tout est bon (" + n + " vérifications)");
process.exit(ko ? 1 : 0);
