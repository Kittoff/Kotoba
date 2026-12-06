// Récupère depuis npm les fichiers du moteur Whisper local (Transformers.js + ONNX Runtime Web)
// et les place dans ext/vendor/. À lancer une fois après avoir cloné le dépôt : node tools/fetch_vendor.js
// (ces fichiers ne sont pas dans git : fichier minifié trop long pour l'analyse de secrets de GitHub, et 27 Mo de WebAssembly)
const { execSync } = require("child_process");
const fs = require("fs"), os = require("os"), path = require("path");

const VERSION = "4.3.2"; // version de @huggingface/transformers testée avec Kotoba
const out = path.join(__dirname, "..", "ext", "vendor");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kotoba-vendor-"));
try {
  fs.writeFileSync(path.join(tmp, "package.json"), "{}");
  // --ignore-scripts : on n'a pas besoin de la version « node » d'ONNX Runtime
  execSync(`npm install --ignore-scripts --no-audit --no-fund @huggingface/transformers@${VERSION}`, { cwd: tmp, stdio: "inherit" });
  const nm = path.join(tmp, "node_modules");
  fs.mkdirSync(out, { recursive: true });
  const files = [
    ["@huggingface/transformers/dist/transformers.min.js", "transformers.min.js"],
    ["onnxruntime-web/dist/ort-wasm-simd-threaded.asyncify.mjs", "ort-wasm-simd-threaded.asyncify.mjs"],
    ["onnxruntime-web/dist/ort-wasm-simd-threaded.asyncify.wasm", "ort-wasm-simd-threaded.asyncify.wasm"],
  ];
  for (const [from, to] of files) { fs.copyFileSync(path.join(nm, from), path.join(out, to)); console.log("ext/vendor/" + to); }
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
