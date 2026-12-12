// Fusion de données entre appareils (cartes, mots, réglages d'affichage, statistiques).
//
// Trois états sont comparés : l'état local actuel, l'état local de la dernière synchronisation (« base »)
// et la copie du cloud. Un élément n'est modifié que par celui qui l'a changé depuis la base ; en cas de
// changement des deux côtés, le plus récent gagne. Les suppressions voyagent comme des « pierres tombales »
// ({ d: 1, t }) pour ne pas être confondues avec un élément absent.
//
//   entrée de document : { v: valeur, t: date de modification }  ou  { d: 1, t: date de suppression }
//   document           : { v: 1, updated, cards: {mot: entrée}, words: {...}, prefs: {...}, stats: {...} }
(function (global) {
  const DAY = 86400000;
  const TOMB_TTL = 90 * DAY;           // les pierres tombales sont oubliées au bout de 90 jours
  const VERSION = 1;
  // yt : découvertes YouTube (sources, suggestions, « pas intéressé », clé) ; lib : bibliothèque « À regarder »
  const GROUPS = ["cards", "words", "prefs", "stats", "yt", "lib"];
  // Réglages d'affichage synchronisés : ni clés d'API, ni choix propres à la machine (Anki, carte graphique…)
  const PREF_KEYS = ["pitch", "furigana", "furiganaKnown", "pauseOnHover", "fontSize", "position", "offset", "colorNew", "autoKnownDays",
    "dual", "dualBlur", "frOnly", "romaji", "voiceLevel", "sidebar", "webLookup"];

  const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

  // JSON à clés triées : sert à comparer deux valeurs et à départager deux entrées de façon identique sur tous les appareils
  function stable(v) {
    if (v === undefined) return "undefined";
    if (v === null || typeof v !== "object") return JSON.stringify(v);
    if (Array.isArray(v)) return "[" + v.map(stable).join(",") + "]";
    return "{" + Object.keys(v).sort().map((k) => JSON.stringify(k) + ":" + stable(v[k])).join(",") + "}";
  }
  const eq = (a, b) => stable(a) === stable(b);
  // Deux pierres tombales sont équivalentes quelle que soit leur date
  function entryEq(a, b) {
    if (a === undefined || b === undefined) return a === b;
    if (!!a.d !== !!b.d) return false;
    return a.d ? true : eq(a.v, b.v);
  }

  // Quand deux cartes portent le même mot, on garde celle qui a le plus de progression
  const cardProgress = (c) => [c.lastReview || 0, c.reps || 0, c.lapses || 0];
  function betterCard(a, b) {
    const pa = cardProgress(a), pb = cardProgress(b);
    for (let i = 0; i < pa.length; i++) if (pa[i] !== pb[i]) return pa[i] > pb[i] ? a : b;
    return stable(a) >= stable(b) ? a : b;
  }

  // État local (tel que stocké par l'extension) -> { cards: {mot: carte}, words: {...}, prefs: {...}, stats: {...} }
  function localState(d, opts) {
    const o = opts || {};
    const cards = {};
    for (const c of d.cards || []) {
      if (!c || !c.lemma) continue;
      cards[c.lemma] = has(cards, c.lemma) ? betterCard(cards[c.lemma], c) : c;
    }
    const prefs = {};
    if (o.prefs !== false) for (const k of PREF_KEYS) if (d.settings && d.settings[k] !== undefined) prefs[k] = d.settings[k];
    const yt = {};
    for (const s of d.ytSeeds || []) if (s && s.key) yt["s:" + s.key] = s;
    for (const [id, t] of Object.entries(d.ytHide || {})) yt["h:" + id] = t;
    for (const [id, v] of Object.entries((d.ytDisc && d.ytDisc.videos) || {})) yt["v:" + id] = v;
    for (const [id, c] of Object.entries((d.ytDisc && d.ytDisc.channels) || {})) yt["c:" + id] = c;
    if (o.ytKey !== false && d.ytCfg && d.ytCfg.key) yt.k = d.ytCfg.key;
    const lib = {};
    for (const e of d.lib || []) if (e && e.key) lib[e.key] = e;
    return { cards, words: Object.assign({}, d.words || {}), prefs, stats: Object.assign({}, d.stats || {}), yt, lib };
  }

  const emptyDoc = (now) => ({ v: VERSION, app: "kotoba", updated: now || 0, cards: {}, words: {}, prefs: {}, stats: {}, yt: {}, lib: {} });
  function normDoc(doc) {
    if (!doc) return null;
    if (doc.v > VERSION) throw new Error("Les données du cloud viennent d'une version plus récente de Kotoba : mets l'extension à jour.");
    const o = emptyDoc(doc.updated);
    for (const g of GROUPS) o[g] = Object.assign({}, doc[g] || {});
    return o;
  }

  // ---------- Résolution des conflits ----------
  const lww = (a, b) => (a.t !== b.t ? (a.t > b.t ? a : b) : stable(a) >= stable(b) ? a : b);
  const RANK = { known: 3, learning: 2, ignored: 1 };
  // Première synchronisation de cet appareil : on ne sait pas qui a changé quoi, donc on garde le plus avancé
  const FIRST = {
    cards(l, r) { if (l.d) return r; if (r.d) return l; return betterCard(l.v, r.v) === l.v ? l : r; },
    words(l, r) {
      if (l.d) return r;
      if (r.d) return l;
      const a = RANK[l.v] || 0, b = RANK[r.v] || 0;
      return a !== b ? (a > b ? l : r) : lww(l, r);
    },
    prefs(l, r) { return r; },
  };
  function resolve(g, l, r, ctx) {
    if (g === "stats") {                // compteurs qui ne font que croître : on garde le plus grand de chaque champ
      if (l.d || r.d) return r;
      const v = {};
      for (const f of new Set([...Object.keys(l.v || {}), ...Object.keys(r.v || {})])) v[f] = Math.max(l.v[f] || 0, r.v[f] || 0);
      return { v, t: Math.max(l.t, r.t) };
    }
    if (ctx.first && FIRST[g]) return FIRST[g](l, r);
    return lww(l, r);
  }

  // Deux groupes d'entrées sont identiques si mêmes clés, mêmes valeurs et mêmes dates (les pierres tombales : la date est sans importance)
  function sameEntries(a, b) {
    const ka = Object.keys(a);
    if (ka.length !== Object.keys(b).length) return false;
    return ka.every((k) => has(b, k) && entryEq(a[k], b[k]) && (a[k].d || a[k].t === b[k].t));
  }

  function mergeGroup(g, L, B, R, ctx) {
    const out = {};
    let delLocal = 0, delRemote = 0;
    for (const k of new Set([...Object.keys(L), ...Object.keys(B), ...Object.keys(R)])) {
      const here = has(L, k), lv = L[k], b = B[k], r = R[k];
      const bLive = !!b && !b.d;
      const localChanged = here ? !(bLive && eq(lv, b.v)) : bLive;
      const le = localChanged ? (here ? { v: lv, t: ctx.now } : { d: 1, t: ctx.now }) : b;
      // Une entrée absente du cloud n'est pas une suppression : seule une pierre tombale en est une
      const remoteChanged = r !== undefined && !entryEq(r, b);
      let chosen;
      if (!localChanged) chosen = remoteChanged ? r : b;
      else if (!remoteChanged) chosen = le;
      else chosen = entryEq(le, r) ? r : resolve(g, le, r, ctx);
      if (!chosen) continue;
      if (chosen.d) {
        if (chosen.t < ctx.now - TOMB_TTL) continue;
        if (here) delLocal++;                                   // supprimé ici à cause du cloud
        if (r === undefined || !r.d) if (localChanged) delRemote++; // supprimé dans le cloud à cause d'ici
      }
      out[k] = chosen;
    }
    return { out, delLocal, delRemote };
  }

  // local : état local (localState) ; base : document de la dernière synchro ou null ; remote : document du cloud ou null
  // -> { doc, state, changed: { local, remote, groups }, deletes: { local, remote } }
  function merge({ local, base, remote, now, groups }) {
    const useGroups = groups || GROUPS;
    const B = normDoc(base), R = normDoc(remote);
    const first = !B;
    const ctx = { now, first };
    const doc = emptyDoc(now);
    const state = Object.fromEntries(GROUPS.map((g) => [g, {}]));
    const deletes = { local: 0, remote: 0 };
    let changedLocal = false, changedRemote = false;
    const changedGroups = [];
    for (const g of GROUPS) {
      if (!useGroups.includes(g)) { // groupe désactivé : on laisse le cloud et le local tels quels
        if (R) doc[g] = R[g];
        state[g] = local[g];
        continue;
      }
      const res = mergeGroup(g, local[g] || {}, B ? B[g] : {}, R ? R[g] : {}, ctx);
      doc[g] = res.out;
      for (const [k, e] of Object.entries(res.out)) if (!e.d) state[g][k] = e.v;
      if (g === "cards" || g === "words") { deletes.local += res.delLocal; deletes.remote += res.delRemote; }
      if (!eq(state[g], local[g] || {})) { changedLocal = true; changedGroups.push(g); }
      if (!sameEntries(res.out, R ? R[g] : {})) changedRemote = true;
    }
    if (!R) changedRemote = true; // première écriture dans le cloud
    return { doc, state, changed: { local: changedLocal, remote: changedRemote, groups: changedGroups }, deletes };
  }

  // Les deux copies du cloud en double (créées en même temps par deux appareils) : le plus récent gagne, les compteurs prennent le max
  function unionDocs(docs, now) {
    let acc = normDoc(docs[0]);
    for (const d of docs.slice(1)) {
      const n = normDoc(d), out = emptyDoc(now);
      for (const g of GROUPS) {
        for (const k of new Set([...Object.keys(acc[g]), ...Object.keys(n[g])])) {
          const a = acc[g][k], b = n[g][k];
          out[g][k] = a && b ? (entryEq(a, b) ? a : resolve(g, a, b, { first: false })) : a || b;
        }
      }
      acc = out;
    }
    return acc;
  }

  // Document complet à partir de l'état local : tout est écrit comme modifié maintenant (« envoyer cet appareil »)
  function docFromState(state, now) {
    const doc = emptyDoc(now);
    for (const g of GROUPS) for (const [k, v] of Object.entries(state[g] || {})) doc[g][k] = { v, t: now };
    return doc;
  }
  // « Envoyer cet appareil » : le cloud prend l'état de cet appareil. Ce qui existait dans le cloud et n'est plus ici reçoit une
  // pierre tombale, pour que les autres appareils s'alignent au lieu de le recréer.
  function replaceDoc(state, oldRemote, now) {
    const doc = docFromState(state, now);
    const old = normDoc(oldRemote);
    if (old) {
      for (const g of GROUPS) {
        for (const [k, e] of Object.entries(old[g])) {
          if (has(doc[g], k)) continue;
          if (e.d) { if (e.t >= now - TOMB_TTL) doc[g][k] = e; }
          else doc[g][k] = { d: 1, t: now };
        }
      }
    }
    return doc;
  }
  function stateFromDoc(doc) {
    const R = normDoc(doc) || emptyDoc(0);
    const s = Object.fromEntries(GROUPS.map((g) => [g, {}]));
    for (const g of GROUPS) for (const [k, e] of Object.entries(R[g])) if (!e.d) s[g][k] = e.v;
    return s;
  }

  // État fusionné -> ce qu'il faut écrire dans chrome.storage.local (seulement les groupes qui ont changé)
  function storagePatch(state, current, groups) {
    const patch = {};
    for (const g of groups) {
      if (g === "cards") patch.cards = Object.values(state.cards).sort((a, b) => (a.created || 0) - (b.created || 0) || (a.lemma < b.lemma ? -1 : 1));
      else if (g === "words") patch.words = state.words;
      else if (g === "stats") patch.stats = state.stats;
      else if (g === "prefs") patch.settings = Object.assign({}, current.settings || {}, state.prefs);
      else if (g === "yt") {
        const y = state.yt || {}, seeds = [], hide = {}, videos = {}, channels = {};
        for (const [k, v] of Object.entries(y)) {
          if (k.startsWith("s:")) seeds.push(v);
          else if (k.startsWith("h:")) hide[k.slice(2)] = v;
          else if (k.startsWith("v:")) videos[k.slice(2)] = v;
          else if (k.startsWith("c:")) channels[k.slice(2)] = v;
        }
        patch.ytSeeds = seeds.sort((a, b) => (a.added || 0) - (b.added || 0));
        patch.ytHide = hide;
        patch.ytDisc = { videos, channels, updated: (current.ytDisc && current.ytDisc.updated) || 0 };
        if (y.k) patch.ytCfg = Object.assign({}, current.ytCfg || {}, { key: y.k });
      } else if (g === "lib") {
        const L = state.lib || {}, old = current.libIdx || [];
        const idx = old.filter((k) => has(L, k)).concat(Object.keys(L).filter((k) => !old.includes(k)));
        patch.libIdx = idx;
        for (const k of idx) patch[k] = L[k];
        const gone = old.filter((k) => !has(L, k));
        if (gone.length) patch.__remove = gone;
      }
    }
    return patch;
  }

  function counts(doc) {
    const R = normDoc(doc) || emptyDoc(0), n = {};
    for (const g of GROUPS) n[g] = Object.values(R[g]).filter((e) => !e.d).length;
    return n;
  }

  // Si cet appareil a supprimé beaucoup d'éléments depuis la dernière synchro (nettoyage voulu, mais aussi restauration d'une vieille
  // sauvegarde ou stockage vidé), l'envoi est mis en attente de confirmation. Les suppressions qui arrivent d'un autre appareil
  // y ont déjà été confirmées : elles sont appliquées, et la synchro peut être annulée.
  function needsConfirm(res, base) {
    const total = res.deletes.remote;
    const b = counts(base);
    const live = b.cards + b.words;
    return total >= 10 && total >= live * 0.3 ? { remote: total } : null;
  }

  const API = { VERSION, GROUPS, PREF_KEYS, TOMB_TTL, stable, eq, localState, merge, unionDocs, docFromState, replaceDoc, stateFromDoc, storagePatch, counts, needsConfirm, emptyDoc, normDoc };
  global.KotobaSync = API;
  if (typeof module !== "undefined" && module.exports) module.exports = API;
})(typeof self !== "undefined" ? self : globalThis);
