// Faux serveur imitant POST /audio/transcriptions, pour tester Kotoba sans clé ni Internet.
// Routes : /ok/... (texte japonais prédéfini), /err401/..., /err429/..., /lang400/... (refuse languages[]),
//          /hallu/... (renvoie des phrases inventées), /empty/... (texte vide), /down/... (coupe la connexion)
import http from 'http'; import fs from 'fs';
const LOG = '/tmp/stub.log'; fs.writeFileSync(LOG, '');
const TEXTS = ['えっと、今日はいい天気ですね', 'そうですね、散歩に行きませんか', 'いいですね、行きましょう'];
let n = 0;
http.createServer(async (req, res) => {
  const chunks = []; for await (const c of req) chunks.push(c);
  const body = Buffer.concat(chunks);
  const route = req.url.split('/')[1];
  let fields = {}, file = null;
  try {
    const fd = await new Response(body, { headers: { 'content-type': req.headers['content-type'] || '' } }).formData();
    for (const [k, v] of fd.entries()) {
      if (typeof v === 'string') fields[k] = k.endsWith('[]') ? [...(fields[k] || []), v] : v;
      else { const b = Buffer.from(await v.arrayBuffer()); file = { name: v.name, bytes: b.length, riff: b.slice(0, 4).toString() + b.slice(8, 12).toString(), rate: b.readUInt32LE(24), ch: b.readUInt16LE(22), bits: b.readUInt16LE(34), sec: +((b.length - 44) / 2 / b.readUInt32LE(24)).toFixed(2) }; }
    }
  } catch (e) { fields = { parseError: String(e) }; }
  fs.appendFileSync(LOG, JSON.stringify({ route, method: req.method, auth: req.headers.authorization, fields, file }) + '\n');
  const send = (code, obj) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };
  if (route === 'down') return req.socket.destroy();
  if (route === 'err401') return send(401, { error: { message: 'Incorrect API key provided: sk-…xxxx.' } });
  if (route === 'err429') return send(429, { error: { message: 'You exceeded your current quota.' } });
  if (route === 'lang400' && fields['languages[]']) return send(400, { error: { message: "Unrecognized request argument supplied: languages[]" } });
  if (route === 'hallu') return send(200, { text: 'ご視聴ありがとうございました' });
  if (route === 'empty') return send(200, { text: '' });
  if (route === 'slow') await new Promise((r) => setTimeout(r, 1500));
  send(200, { text: TEXTS[n++ % TEXTS.length] });
}).listen(8830, '127.0.0.1', () => console.log('stub prêt sur 8830'));
