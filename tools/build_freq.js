// Classement de fréquence par lemme à partir de wordfreq (Apache 2.0, sources : sous-titres,
// Wikipédia, Twitter, web…). Les mots de wordfreq sont découpés avec MeCab/IPADIC, comme kuromoji.
const kuromoji = require('./node_modules/kuromoji');
const fs = require('fs'), path = require('path');
const buckets = JSON.parse(fs.readFileSync(path.join(__dirname, 'ja_buckets.json')));
kuromoji.builder({ dicPath: path.join(__dirname, '../ext/dict/kuromoji') }).build((err, tk) => {
  if (err) throw err;
  const freq = new Map();
  const skip = /^[\s\p{P}\p{S}0-9０-９a-zA-Zａ-ｚＡ-Ｚ]+$/u;
  buckets.forEach((words, cb) => {
    const f = Math.pow(10, -cb / 100);
    for (const w of words) {
      if (skip.test(w)) continue;
      const toks = tk.tokenize(w);
      if (toks.length !== 1) continue;
      const t = toks[0];
      if (t.pos === '記号') continue;
      const lemma = t.basic_form && t.basic_form !== '*' ? t.basic_form : w;
      freq.set(lemma, (freq.get(lemma) || 0) + f);
    }
  });
  const ranked = [...freq.entries()].sort((a, b) => b[1] - a[1]).slice(0, 60000).map((e) => e[0]);
  const out = {};
  ranked.forEach((w, i) => { out[w] = i + 1; });
  fs.writeFileSync(path.join(__dirname, '../ext/dict/freq.json'), JSON.stringify(out));
  console.log(ranked.length, 'lemmes ;', ['食べる','する','映画','友達','諦める','天気','猫','勉強','静か','仕方'].map(w => w + '#' + out[w]).join(' '));
  console.log('top 40 :', ranked.slice(0, 40).join(' '));
});
