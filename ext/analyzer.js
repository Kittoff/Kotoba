// Analyse du japonais : découpage en mots, regroupement des formes conjuguées,
// furigana et recherche dans JMdict. Utilisé par offscreen.js (et par les tests sous Node).
(function (global) {
  const SHARDS = 512;
  const KANJI = /[㐀-䶿一-鿿豈-﫿々〆ヵヶ]/;
  const KANA_ONLY = /^[぀-ヿー]+$/;

  function kataToHira(s) {
    return (s || "").replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));
  }

  function shardOf(s) {
    let h = 0x811c9dc5;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h % SHARDS;
  }

  // Aligne la lecture sur les kanji : 食べる / たべる -> [["食","た"],["べる",""]]
  function furigana(surface, reading) {
    if (!KANJI.test(surface) || !reading) return null;
    const runs = surface.match(/[㐀-䶿一-鿿豈-﫿々〆ヵヶ]+|[^㐀-䶿一-鿿豈-﫿々〆ヵヶ]+/g);
    const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const pattern = runs.map((r) => (KANJI.test(r) ? "(.+?)" : "(" + esc(kataToHira(r)) + ")")).join("");
    const m = new RegExp("^" + pattern + "$").exec(reading);
    if (!m) return [[surface, reading]];
    return runs.map((r, i) => (KANJI.test(r) ? [r, m[i + 1]] : [r, ""]));
  }

  // Lecture (hiragana) de la forme du dictionnaire, déduite de la lecture de la forme vue
  function baseReading(surface, base, reading) {
    if (surface === base) return reading;
    let p = 0;
    while (p < surface.length && p < base.length && surface[p] === base[p]) p++;
    const restSurface = surface.slice(p);
    const restBase = base.slice(p);
    if (!KANA_ONLY.test(restBase || "あ")) return "";
    if (restSurface === "") return reading + kataToHira(restBase);
    if (KANA_ONLY.test(restSurface)) return reading.slice(0, reading.length - restSurface.length) + kataToHira(restBase);
    return "";
  }

  const CONTENT_POS = new Set(["名詞", "動詞", "形容詞", "副詞", "連体詞", "感動詞", "接頭詞"]);

  function shouldAttach(head, t) {
    if (!head) return false;
    const hp = head.pos;
    // ～て + verbe/adjectif auxiliaire : 書いて + しまった, 待って + ください
    if (hp === "助詞" && /^(て|で)$/.test(head.surface_form)) return (t.pos === "動詞" || t.pos === "形容詞") && t.pos_detail_1 === "非自立";
    // nom d'action + する : 勉強 + します
    if (hp === "名詞" && head.pos_detail_1 === "サ変接続") return t.pos === "動詞" && t.basic_form === "する";
    if (hp !== "動詞" && hp !== "形容詞" && hp !== "助動詞" && !(hp === "名詞" && head.pos_detail_1 === "形容動詞語幹")) return false;
    if (t.pos === "助動詞") return !(hp === "名詞" && t.basic_form !== "だ" && t.basic_form !== "です");
    if (t.pos === "動詞" && (t.pos_detail_1 === "非自立" || t.pos_detail_1 === "接尾")) return hp !== "名詞";
    if (t.pos === "形容詞" && t.pos_detail_1 === "非自立") return hp !== "名詞";
    if (t.pos === "助詞" && t.pos_detail_1 === "接続助詞" && /^(て|で|ちゃ|じゃ)$/.test(t.surface_form)) return hp !== "名詞";
    if (t.pos === "助詞" && t.pos_detail_1 === "接続助詞" && t.surface_form === "ば") return /仮定/.test(head.conjugated_form || "");
    return false;
  }

  // Étiquettes en français des éléments de conjugaison
  const AUX = {
    たい: "envie de (～たい)", ない: "négation (～ない)", ぬ: "négation (～ぬ)", ん: "négation (～ん)", ず: "négation (～ず)",
    ます: "forme polie (～ます)", です: "forme polie (です)", う: "volonté / supposition (～う)", よう: "volonté / supposition (～よう)",
    まい: "volonté négative (～まい)", らしい: "il paraît que (～らしい)", そうだ: "on dirait / il paraît (～そう)",
    ようだ: "on dirait que (～ようだ)", べし: "devoir (～べき)", たがる: "avoir envie (～たがる)",
  };
  const AFTER_TE = {
    いる: "en cours / état (～ている)", てる: "en cours / état (～てる)", しまう: "complètement / par mégarde (～てしまう)",
    ちゃう: "complètement / par mégarde (～ちゃう)", じゃう: "complètement / par mégarde (～じゃう)", ちまう: "complètement (～ちまう)",
    おく: "à l'avance (～ておく)", とく: "à l'avance (～とく)", ある: "état résultant (～てある)", みる: "essayer de (～てみる)",
    くる: "progressivement / en venant (～てくる)", いく: "en continuant / en partant (～ていく)", くださる: "s'il vous plaît (～てください)",
    くれる: "pour moi (～てくれる)", あげる: "pour quelqu'un (～てあげる)", やる: "pour quelqu'un (～てやる)", もらう: "se faire faire (～てもらう)",
    いただく: "humble : recevoir (～ていただく)", なさる: "ordre poli (～なさい)", すぎる: "trop (～すぎる)", 出す: "se mettre à (～だす)",
    始める: "commencer à (～はじめる)", 続ける: "continuer à (～つづける)", 終わる: "finir de (～おわる)", やがる: "péjoratif (～やがる)",
    ほしい: "vouloir que quelqu'un (～てほしい)", やすい: "facile à (～やすい)", にくい: "difficile à (～にくい)", づらい: "difficile à (～づらい)",
  };
  const SUFFIX = { れる: "passif / potentiel / respect (～れる)", られる: "passif / potentiel / respect (～られる)", せる: "faire faire, causatif (～せる)", させる: "faire faire, causatif (～させる)", がる: "montrer, sembler (～がる)" };

  function conjugation(parts) {
    const out = [];
    const head = parts[0];
    const cf0 = head.conjugated_form || "";
    for (let i = 1; i < parts.length; i++) {
      const p = parts[i], next = parts[i + 1];
      const b = p.basic_form;
      let label = null;
      if (p.pos === "助動詞") {
        if (b === "た" || (b === "だ" && /タ/.test(p.conjugated_type || ""))) label = "passé / accompli (～た)";
        else if (b === "だ") label = "copule « être » (～だ)";
        else label = AUX[b] || null;
      } else if (p.pos === "動詞" && p.pos_detail_1 === "接尾") label = SUFFIX[b] || null;
      else if (p.pos === "動詞" && b === "する") label = "faire (する)";
      else if ((p.pos === "動詞" || p.pos === "形容詞") && p.pos_detail_1 === "非自立") label = AFTER_TE[b] || null;
      else if (p.pos === "助詞") {
        if (p.surface_form === "ば") label = "condition « si » (～ば)";
        else if (/^(ちゃ|じゃ)$/.test(p.surface_form)) label = "contraction de ～ては";
        else if (!(next && (next.pos_detail_1 === "非自立" || next.pos_detail_1 === "接尾"))) label = "forme en ～て (et / puis)";
      }
      if (/命令/.test(p.conjugated_form || "") && !(p.pos === "動詞" && b === "くださる") && b !== "なさる") label = (label ? label + " + " : "") + "impératif";
      if (label && out[out.length - 1] !== label) out.push(label);
    }
    if (/命令/.test(cf0)) out.unshift("impératif");
    else if (/仮定/.test(cf0) && !(parts[1] && parts[1].surface_form === "ば")) out.unshift("conditionnel");
    return out;
  }

  function create(tokenizer, loadShard, freq) {
    const cache = new Map();

    function analyzeLine(line) {
      const raw = tokenizer.tokenize(line);
      const groups = [];
      for (const t of raw) {
        const last = groups[groups.length - 1];
        if (last && shouldAttach(last.tail, t)) {
          last.parts.push(t);
          last.tail = t;
        } else {
          groups.push({ head: t, tail: t, parts: [t] });
        }
      }
      return groups.map((g) => {
        const h = g.head;
        const text = g.parts.map((p) => p.surface_form).join("");
        const reading = kataToHira(g.parts.map((p) => (p.reading && p.reading !== "*" ? p.reading : p.surface_form)).join(""));
        const base = h.basic_form && h.basic_form !== "*" ? h.basic_form : h.surface_form;
        const headReading = kataToHira(h.reading && h.reading !== "*" ? h.reading : h.surface_form);
        let kind = "other";
        if (h.pos === "記号" || /^[\s\p{P}\p{S}0-9０-９a-zA-Zａ-ｚＡ-Ｚ]+$/u.test(text)) kind = "punct";
        else if (CONTENT_POS.has(h.pos) && h.pos_detail_1 !== "数" && h.pos_detail_1 !== "非自立" && h.pos_detail_1 !== "代名詞") kind = "word";
        else if (h.pos === "名詞" && h.pos_detail_1 === "代名詞") kind = "word";
        else if (h.pos === "助詞" || h.pos === "助動詞") kind = "grammar";
        return {
          text,
          base,
          baseReading: baseReading(h.surface_form, base, headReading),
          reading,
          headText: h.surface_form,
          pos: h.pos,
          kind,
          furi: kind === "punct" ? null : furigana(text, reading),
          conj: kind === "punct" ? [] : conjugation(g.parts),
        };
      });
    }

    function analyze(text) {
      if (cache.has(text)) return cache.get(text);
      const lines = text.split(/\n+/).map((l) => l.trim()).filter(Boolean).map(analyzeLine);
      if (cache.size > 2000) cache.clear();
      cache.set(text, lines);
      return lines;
    }

    async function entriesFor(form) {
      if (!form) return [];
      const shard = await loadShard(shardOf(form));
      return shard[form] || [];
    }

    async function lookup({ base, baseReading: br, headText, reading, text }) {
      const tries = [];
      for (const f of [text, base, headText, kataToHira(text)]) if (f && !tries.includes(f)) tries.push(f);
      // Les lectures seules ne servent qu'en dernier recours (sinon on mélange les homophones)
      const byReading = [br, reading].filter((f) => f && !tries.includes(f));
      const seen = new Set();
      const results = [];
      for (const form of tries) {
        const found = await entriesFor(form);
        for (const e of found) {
          const key = (e.k || []).join() + "|" + e.r.join();
          if (seen.has(key)) continue;
          seen.add(key);
          let score = e.c ? 2 : 0;
          if (br && e.r.includes(br)) score += 4;
          if (form === text) score += 1;
          if (e.k && e.k.includes(form)) score += 1;
          results.push({ e, score, form });
        }
        if (results.length && form !== text) break;
      }
      if (!results.length) {
        for (const form of byReading) {
          for (const e of await entriesFor(form)) results.push({ e, score: e.c ? 2 : 0, form });
          if (results.length) break;
        }
      }
      results.sort((a, b) => b.score - a.score);
      return results.slice(0, 5).map((r) => r.e);
    }

    // Rang de fréquence (1 = le plus courant) du lemme, ou d'une de ses écritures
    function rank(token, entries) {
      if (!freq) return 0;
      const cands = [token.base, token.text];
      const e = entries && entries[0];
      if (e) cands.push(...(e.k || []), ...e.r);
      let best = 0;
      for (const c of cands) {
        const r = freq[c];
        if (r && (!best || r < best)) best = r;
        if (best && c === token.base) break;
      }
      return best;
    }

    return { analyze, lookup, rank };
  }

  global.KotobaAnalyzer = { create, kataToHira, furigana, shardOf, baseReading };
})(typeof self !== "undefined" ? self : globalThis);
