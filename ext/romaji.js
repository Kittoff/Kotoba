// Kana -> rōmaji (Hepburn modifié) pour les sous-titres, le panneau de traduction et les fenêtres de mots.
// Prend les mots analysés (lecture en hiragana + catégorie) pour lire は/へ/を comme wa/e/o quand ce sont des particules.
(function (global) {
  const SYL = {};
  const put = (kana, romaji) => kana.split(" ").forEach((k, i) => { SYL[k] = romaji.split(" ")[i]; });
  put("あ い う え お", "a i u e o");
  put("か き く け こ", "ka ki ku ke ko");
  put("さ し す せ そ", "sa shi su se so");
  put("た ち つ て と", "ta chi tsu te to");
  put("な に ぬ ね の", "na ni nu ne no");
  put("は ひ ふ へ ほ", "ha hi fu he ho");
  put("ま み む め も", "ma mi mu me mo");
  put("や ゆ よ", "ya yu yo");
  put("ら り る れ ろ", "ra ri ru re ro");
  put("わ ゐ ゑ を", "wa i e o");
  put("が ぎ ぐ げ ご", "ga gi gu ge go");
  put("ざ じ ず ぜ ぞ", "za ji zu ze zo");
  put("だ ぢ づ で ど", "da ji zu de do");
  put("ば び ぶ べ ぼ", "ba bi bu be bo");
  put("ぱ ぴ ぷ ぺ ぽ", "pa pi pu pe po");
  put("ゔ ぁ ぃ ぅ ぇ ぉ ゃ ゅ ょ ゎ", "vu a i u e o ya yu yo wa");
  put("ゕ ゖ", "ka ke");

  // Petits ゃゅょ après une syllabe en -i : き + ゃ = kya, し + ゃ = sha…
  const YOON_STEM = {
    き: "ky", ぎ: "gy", し: "sh", じ: "j", ぢ: "j", ち: "ch", に: "ny", ひ: "hy", び: "by", ぴ: "py", み: "my", り: "ry",
  };
  const YOON_V = { ゃ: "a", ゅ: "u", ょ: "o" };
  // Combinaisons étrangères : ファ, ティ, ウィ…
  const FOREIGN = {};
  const fput = (list) => list.split(" ").forEach((e) => { const [k, r] = e.split("="); FOREIGN[k] = r; });
  fput("ふぁ=fa ふぃ=fi ふぇ=fe ふぉ=fo ふゅ=fyu てぃ=ti てゅ=tyu でぃ=di でゅ=dyu とぅ=tu どぅ=du " +
    "うぃ=wi うぇ=we うぉ=wo ゔぁ=va ゔぃ=vi ゔぇ=ve ゔぉ=vo ゔゅ=vyu しぇ=she じぇ=je ちぇ=che つぁ=tsa つぃ=tsi つぇ=tse つぉ=tso " +
    "いぇ=ye くぁ=kwa くぃ=kwi くぇ=kwe くぉ=kwo ぐぁ=gwa きぇ=kye ぎぇ=gye にぇ=nye ひぇ=hye みぇ=mye りぇ=rye");

  const VOWELS = "aiueo";
  const MACRON = { a: "ā", i: "ī", u: "ū", e: "ē", o: "ō" };

  function toHira(s) {
    return (s || "")
      .replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60))
      .replace(/ヷ/g, "ゔぁ").replace(/ヸ/g, "ゔぃ").replace(/ヹ/g, "ゔぇ").replace(/ヺ/g, "ゔぉ");
  }

  // Une lecture en kana -> rōmaji. opts.macron (défaut true) : ō/ū au lieu de ou/uu ; opts.particle : は/へ/を = wa/e/o
  function kanaToRomaji(kana, opts) {
    const o = opts || {};
    const macron = o.macron !== false;
    const s = toHira(kana);
    const out = [];   // une entrée par syllabe
    for (let i = 0; i < s.length; i++) {
      const c = s[i], n = s[i + 1];
      if (c === "っ") { out.push({ gem: true }); continue; }
      if (c === "ん") { out.push({ r: "n", moraN: true }); continue; }
      if (c === "ー") {
        const prev = out[out.length - 1];
        if (prev && prev.r && VOWELS.includes(prev.r[prev.r.length - 1])) prev.long = (prev.long || 0) + 1;
        else out.push({ r: "-" });
        continue;
      }
      if (o.particle && (c === "は" || c === "へ" || c === "を")) { out.push({ r: c === "は" ? "wa" : c === "へ" ? "e" : "o" }); continue; }
      if (n && FOREIGN[c + n]) { out.push({ r: FOREIGN[c + n] }); i++; continue; }
      if (n && YOON_V[n] && YOON_STEM[c]) { out.push({ r: YOON_STEM[c] + YOON_V[n] }); i++; continue; }
      if (SYL[c]) { out.push({ r: SYL[c] }); continue; }
      out.push({ r: c, raw: true }); // caractère hors kana : conservé tel quel
    }
    let res = "";
    for (let k = 0; k < out.length; k++) {
      const e = out[k];
      if (e.gem) {
        const nx = out[k + 1];
        if (nx && nx.r && !nx.raw && !VOWELS.includes(nx.r[0]) && nx.r[0] !== "n") res += nx.r.startsWith("ch") ? "t" : nx.r[0];
        else res += "'";
        continue;
      }
      if (e.moraN) {
        const nx = out[k + 1];
        res += nx && nx.r && !nx.raw && (VOWELS.includes(nx.r[0]) || nx.r[0] === "y") ? "n'" : "n";
        continue;
      }
      let r = e.r;
      if (e.long) {
        const v = r[r.length - 1];
        r = macron ? r.slice(0, -1) + MACRON[v] : r + v.repeat(e.long);
      }
      res += r;
    }
    // Voyelles longues écrites en kana (おう, おお, うう, ああ, ええ) : macron à l'intérieur d'un mot
    if (macron) {
      res = res.replace(/o[ou]/g, "ō").replace(/uu/g, "ū").replace(/aa/g, "ā").replace(/ee/g, "ē");
    }
    return res;
  }

  const SPECIAL = { こんにちは: "konnichiwa", こんばんは: "konbanwa" };
  // Les verbes, adjectifs, auxiliaires et particules gardent « ou », « oo » (思う omou, 大きい ookii)
  const PLAIN_POS = new Set(["動詞", "形容詞", "助動詞", "助詞"]);

  const PUNCT = {
    "、": ",", "，": ",", "。": ".", "．": ".", "！": "!", "？": "?", "：": ":", "；": ";", "…": "...", "‥": "..", "〜": "~", "～": "~",
    "「": "“", "」": "”", "『": "‘", "』": "’", "（": "(", "）": ")", "［": "[", "］": "]", "【": "[", "】": "]", "・": " · ", "　": " ",
  };
  const OPEN = new Set(["「", "『", "（", "［", "【", "(", "["]);
  const STOP = new Set(["、", "，", "。", "．", "！", "？", "：", "；", "…", "‥", "!", "?", ",", ".", ":", ";"]);
  const SENTENCE_END = new Set(["。", "．", "！", "？", "!", "?", "."]);

  // Un mot analysé { text, reading, pos, kind } -> rōmaji
  function tokenRomaji(t, opts) {
    const o = opts || {};
    const raw = t.reading || t.text || "";
    if (t.kind === "punct") return [...(t.text || "")].map((c) => (PUNCT[c] != null ? PUNCT[c] : c)).join("");
    const key = toHira(raw);
    if (SPECIAL[key]) return SPECIAL[key];
    return kanaToRomaji(raw, { macron: o.macron !== false && !PLAIN_POS.has(t.pos), particle: t.pos === "助詞" });
  }

  // Une ligne de mots analysés -> phrase en rōmaji (espaces entre les mots, majuscule en début de phrase)
  function lineRomaji(tokens, opts) {
    let out = "", capNext = true, spaceNext = false;
    for (const t of tokens || []) {
      const txt = t.text || "";
      let s = tokenRomaji(t, opts);
      if (!s) continue;
      const first = txt[0];
      if (t.kind === "punct") {
        if (STOP.has(first)) {
          out += s; spaceNext = true;
          if (SENTENCE_END.has(first)) capNext = true;
          continue;
        }
        if (OPEN.has(first)) { out += (out && spaceNext ? " " : "") + s; spaceNext = false; continue; }
        if (first === "　" || first === " ") { spaceNext = true; continue; }
        if (/[」』）］】)\]]/.test(first)) { out += s; spaceNext = true; continue; }
      }
      if (capNext) { s = s.replace(/[a-zāīūēō]/, (m) => m.toUpperCase()); capNext = /^[^A-Za-zāīūēōĀĪŪĒŌ]*$/.test(s); }
      out += (out && spaceNext ? " " : "") + s;
      spaceNext = true;
    }
    return out.trim();
  }

  const API = { kanaToRomaji, tokenRomaji, lineRomaji };
  global.KotobaRomaji = API;
  if (typeof module !== "undefined" && module.exports) module.exports = API;
})(typeof self !== "undefined" ? self : globalThis);
