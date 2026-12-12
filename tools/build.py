"""Construit les deux versions de l'extension à partir de ext/ :
dist/kotoba-chrome.zip et dist/kotoba-firefox.zip (+ .xpi identique)."""
import json
import os
import shutil
import zipfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, "ext")
DIST = os.path.join(ROOT, "dist")


def copy(dst, skip=()):
    shutil.copytree(SRC, dst, ignore=lambda d, names: [n for n in names if n in skip])


def zipdir(folder, out, prefix=""):
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as z:
        for base, _, files in os.walk(folder):
            for f in sorted(files):
                p = os.path.join(base, f)
                z.write(p, os.path.join(prefix, os.path.relpath(p, folder)))


if not os.path.exists(os.path.join(SRC, "vendor", "transformers.min.js")):
    print("ATTENTION : ext/vendor est incomplet, Whisper local ne marchera pas. Lance d'abord : node tools/fetch_vendor.js")

shutil.rmtree(DIST, ignore_errors=True)
os.makedirs(DIST)

# Chrome / Edge / Brave
chrome = os.path.join(DIST, "kotoba")
copy(chrome, skip=("_LISEZMOI-FIREFOX.txt",))
zipdir(chrome, os.path.join(DIST, "kotoba-chrome.zip"), "kotoba")

# Firefox : page d'arrière-plan au lieu du service worker + document caché
ff = os.path.join(DIST, "kotoba-firefox")
copy(ff, skip=("offscreen.html", "offscreen.js", "LISEZMOI.txt", "vendor", "localworker.js"))
os.rename(os.path.join(ff, "_LISEZMOI-FIREFOX.txt"), os.path.join(ff, "LISEZMOI.txt"))
m = json.load(open(os.path.join(SRC, "manifest.json"), encoding="utf-8"))
m["background"] = {"scripts": ["lib/kuromoji.js", "analyzer.js", "engine.js", "common.js", "sync.js", "drive.js", "account.js", "syncbg.js", "yt.js", "ytbg.js", "background.js"]}
m["permissions"] = [p for p in m["permissions"] if p not in ("offscreen", "tabCapture")]
m.pop("minimum_chrome_version", None)
m.pop("key", None)  # identifiant fixe propre à Chrome
m["description"] = "Sous-titres japonais cliquables sur les vidéos : furigana, dictionnaire, cartes et révisions espacées."
m["browser_specific_settings"] = {
    "gecko": {
        "id": "{aa1052e3-e8d6-4530-b8e8-8eeb4a0ccf48}",
        "strict_min_version": "140.0",
        "data_collection_permissions": {"required": ["none"]},
    }
}
json.dump(m, open(os.path.join(ff, "manifest.json"), "w", encoding="utf-8"), ensure_ascii=False, indent=2)
# Firefox veut le manifest à la racine de l'archive
zipdir(ff, os.path.join(DIST, "kotoba-firefox.zip"))
shutil.copy(os.path.join(DIST, "kotoba-firefox.zip"), os.path.join(DIST, "kotoba-firefox.xpi"))
shutil.copy(os.path.join(ff, "LISEZMOI.txt"), os.path.join(DIST, "LISEZMOI-FIREFOX.txt"))
for f in sorted(os.listdir(DIST)):
    p = os.path.join(DIST, f)
    if os.path.isfile(p):
        print(f, round(os.path.getsize(p) / 1e6, 1), "Mo")
