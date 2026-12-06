const kuromoji = require('./node_modules/kuromoji'); const path=require('path');
require('../ext/analyzer.js');
kuromoji.builder({dicPath: path.join(__dirname,'../ext/dict/kuromoji')}).build((e, tk) => {
  const an = KotobaAnalyzer.create(tk, async()=>({}), null);
  for (const s of ['食べたくなかった','行かなければ','見られる','読ませられた','書いてしまった','行こう','食べちゃった','待ってください','高くなかった','静かでした','見ていた','行け','言われたくない','やってみる','勉強しています','走って帰った'])
    console.log(s, '=>', an.analyze(s)[0].filter(t=>t.kind!=='punct').map(t => t.text + (t.conj.length? ' ['+t.conj.join(' → ')+']':'')).join(' | '));
});
