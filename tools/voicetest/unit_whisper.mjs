globalThis.window = globalThis;
import fs from 'fs';
await import('../../ext/whisper.js');
const { WhisperClient, cleanText } = globalThis.KotobaWhisper;
const seg = () => ({ pcm: Float32Array.from({ length: 48000 * 2 }, (_, i) => 0.3 * Math.sin(i / 20)), dur: 2, startWall: Date.now() });
const base = 'http://127.0.0.1:8830';
const readLog = () => fs.readFileSync('/tmp/stub.log', 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
async function run(name, route, model, jobs = 1) {
  const got = [], errs = [];
  const c = new WhisperClient({ key: 'sk-test-123', url: `${base}/${route}/v1/audio/transcriptions`, model, lang: 'ja' }, { onText: (t) => got.push(t), onError: (m, f) => errs.push([m, f]) });
  for (let i = 0; i < jobs; i++) await c._run(seg());
  const log = readLog().filter((l) => l.route === route);
  console.log(`\n[${name}] texte:`, JSON.stringify(got), '| erreurs:', JSON.stringify(errs), '| stats:', JSON.stringify(c.stats), '| style langue final:', c.langStyle);
  return { c, log };
}
fs.writeFileSync('/tmp/stub.log', '');
let r = await run('normal gpt-transcribe, 2 envois', 'ok', 'gpt-transcribe', 2);
console.log('  requêtes:', r.log.length, '| 1re:', JSON.stringify({ auth: r.log[0].auth, fields: r.log[0].fields, file: r.log[0].file }));
console.log('  2e requête (doit contenir le contexte « prompt »):', JSON.stringify(r.log[1].fields));
r = await run('whisper-1 → language simple', 'ok', 'whisper-1');
console.log('  champs:', JSON.stringify(r.log.at(-1).fields));
r = await run('serveur refusant languages[] (400) → bascule vers language', 'lang400', 'gpt-transcribe');
console.log('  requêtes reçues:', r.log.map((l) => Object.keys(l.fields).join(',')).join('  ->  '));
r = await run('clé refusée 401', 'err401', 'gpt-transcribe', 3);
console.log('  requêtes envoyées (doit être 1 : plus rien après un 401):', r.log.length, '| désactivé:', r.c.disabled);
r = await run('quota 429', 'err429', 'gpt-transcribe');
console.log('  requêtes (1 essai + 1 nouvel essai):', r.log.length);
r = await run('texte inventé', 'hallu', 'gpt-transcribe');
r = await run('texte vide', 'empty', 'gpt-transcribe');
r = await run('connexion coupée', 'down', 'gpt-transcribe');
console.log('\nnettoyage :');
for (const [t, d, ctx] of [['ご視聴ありがとうございました', 2], ['。。。', 2], ['今日はいい天気ですね', 2], ['あ'.repeat(300), 2], ['はいはいはいはいはいはい', 3], ['今日はいい天気', 2, '今日はいい天気です'], ['字幕作成 ABC', 3], ['チャンネル登録お願いします', 2]])
  console.log(' ', JSON.stringify(t.slice(0, 20)), '→', JSON.stringify(cleanText(t, d, ctx)));
