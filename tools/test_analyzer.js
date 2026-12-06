const kuromoji = require('./node_modules/kuromoji');
const fs = require('fs'), path = require('path');
require('../ext/analyzer.js');
const A = globalThis.KotobaAnalyzer;
kuromoji.builder({dicPath: path.join(__dirname,'../ext/dict/kuromoji')}).build(async (err, tk) => {
  if (err) throw err;
  const an = A.create(tk, async n => JSON.parse(fs.readFileSync(path.join(__dirname,`../ext/dict/jm/${n}.json`))));
  for (const s of ['昨日は友達と映画を見に行きました。','食べたくなかったけど、仕方ないね。','本当にありがとうございます！','彼女は静かな人だった','もう諦めちゃおうかな']) {
    const lines = an.analyze(s);
    console.log(lines[0].map(t => `${t.text}[${t.kind}:${t.base}/${t.baseReading}]` + (t.furi? '{'+t.furi.map(f=>f[0]+(f[1]?'('+f[1]+')':'')).join('')+'}':'')).join(' '));
    for (const t of lines[0].filter(t=>t.kind==='word').slice(0,3)) { const r = await an.lookup(t); console.log('   ', t.text, '→', r[0] ? (r[0].k||[]).concat(r[0].r).join('/')+': '+r[0].s[0][1].slice(0,50) : 'INTROUVABLE'); }
  }
});
