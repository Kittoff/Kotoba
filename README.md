# Kotoba 言葉

Extension Chrome (Manifest V3) pour apprendre le japonais avec des vidéos, dans l'esprit de Migaku.
Usage personnel.

## Fonctions

- Sous-titres japonais cliquables sur toutes les vidéos : furigana, définitions (JMdict), analyse des conjugaisons, fréquence des mots.
- Sous-titres français ou doubles, avec traduction floutée jusqu'au survol (option).
- Cartes de révision à répétition espacée intégrées, export vers Anki (AnkiConnect), statistiques.
- Coach de prononciation (Maj+S) : rejoue la phrase, enregistre ta voix, score syllabe par syllabe (Whisper local, Whisper API ou Chrome) et courbes d'intonation superposées à celle de l'acteur.
- « Quoi regarder ensuite » : part des mots compris par vidéo ou épisode (import de saisons entières en .srt/.ass/.vtt/.zip), recommandations autour de 90 %, préparation des mots clés en cartes, vidéos « à revoir ».
- Découvertes YouTube : à partir des vidéos et chaînes ajoutées, suggestions de vidéos et chaînes japonaises proches (API YouTube Data v3, clé gratuite de l'utilisateur).
- Accent de hauteur de chaque mot (dessin haut/bas, type 平板型/頭高型/中高型/尾高型) dans la fenêtre d'un mot, les cartes et le coach.
- Le coach juge ton accent mot par mot (« le ton devrait descendre après « きょ » ») et montre le score de l'acteur pour comparer. C'est une estimation : les mores sont réparties à égalité sur ta phrase, et les formes conjuguées ne sont pas jugées.
- Rōmaji (Hepburn à macrons) sous les sous-titres, dans le panneau de traduction et dans la fenêtre d'un mot : Maj+O.
- Lecture sur tout le web : Maj + survol d'un mot (définition), Maj + glisser ou Maj + clic pour traduire une phrase entière.
- Compte Kotoba (e-mail et mot de passe, base Supabase) pour synchroniser cartes, bibliothèque et découvertes entre ordinateurs ; préparation de la base : `server/supabase.sql`. Données personnelles : `PRIVACY.md`.
- Option : sauvegarde et synchronisation via un fichier caché de ton Google Drive (cartes, mots, statistiques, réglages d'affichage), avec fusion des changements et garde-fous contre les suppressions massives. Il faut créer un ID client Google (guide dans l'onglet Réglages).
- Vidéo sans sous-titres : transcription automatique du son de l'onglet, avec isolation des voix (RNNoise).
  Trois moteurs au choix : Chrome (gratuit, aperçu rapide), **Whisper local** (gratuit, sur la carte graphique via WebGPU)
  et Whisper via l'API OpenAI (payant).

## Installation (Chrome, Edge, Brave…)

1. Cloner ce dépôt, puis lancer `node tools/fetch_vendor.js` (récupère depuis npm le moteur de Whisper local dans `ext/vendor/` ; sans cela, tout fonctionne sauf Whisper local).
2. Ouvrir `chrome://extensions`, activer le « Mode développeur ».
3. « Charger l'extension non empaquetée » et choisir le dossier `ext/`.

Le mode d'emploi détaillé est dans `ext/LISEZMOI.txt`.

## Whisper local

Réglages → « Whisper local » → « Télécharger et tester ». Le modèle `onnx-community/whisper-large-v3-turbo`
(environ 1,6 Go en qualité « Qualité », 0,7 Go en « Léger ») est téléchargé depuis huggingface.co puis gardé dans le cache du navigateur.
Le calcul se fait sur la carte graphique (WebGPU) avec Transformers.js et ONNX Runtime Web (placés dans `ext/vendor/` par `tools/fetch_vendor.js`).
Ce moteur a été testé avec un faux modèle ; la précision et la vitesse réelles dépendent de la machine.

## Organisation

- `ext/` : l'extension (le dossier à charger dans le navigateur).
- `tools/` : construction du dictionnaire et des fréquences, `build.py` (archives Chrome et Firefox), bancs d'essai de l'isolation des voix (`tools/voicetest/`).
- `test/` : scripts de test Playwright (Chrome) et pages de test.

Construire les archives : `python tools/build.py` (résultat dans `dist/`, ignoré par git).
Firefox : même code sans la transcription automatique (pas de capture du son d'un onglet).

## Composants et crédits

Chaque composant garde sa propre licence ; vérifie-la avant toute redistribution.

- Dictionnaire : JMdict (EDRDG), converti par `tools/build_dict.py`.
- Accent de hauteur : Kanjium (CC BY-SA 4.0), converti par `tools/build_pitch.py` (voir plus bas).
- Analyse morphologique : kuromoji.js avec son dictionnaire (`ext/dict/kuromoji`, `ext/lib/kuromoji.js`).
- Fréquences : wordfreq (Apache 2.0), voir `tools/build_freq.js`.
- Suppression du bruit : RNNoise compilé en WebAssembly (`ext/lib/`, licence dans `ext/lib/rnnoise-LICENSE.txt`).
- Whisper local : Transformers.js (Apache 2.0) et ONNX Runtime Web, récupérés dans `ext/vendor/` par `tools/fetch_vendor.js` (licence Transformers.js : `ext/vendor/LICENSE-transformers.txt`) ; poids Whisper d'OpenAI téléchargés à l'exécution.


## Podcasts (lien Spotify → texte qui suit le son)

Icône Kotoba → **🎧 Podcasts**, colle le lien d'un épisode. Kotoba retrouve le même épisode dans le flux public du podcast (celui des applications de podcasts), le télécharge, le transcrit avec Whisper (local ou ta clé API) et surligne la phrase en cours. Les mots sont cliquables comme sur les vidéos.

- Les exclusivités Spotify n'ont pas de flux public. Pour elles, **mode en direct** : lance l'épisode sur open.spotify.com, puis icône Kotoba → **🎧 Transcrire Spotify en direct**. Le texte arrive quelques secondes après le son et reste enregistré (le son n'est pas gardé) ; à la réécoute, il suit la lecture. Le bouton ⏯ et le survol des mots pilotent le lecteur Spotify.
- Les chansons ne sont pas prises en charge.
- Les épisodes transcrits restent sur l'ordinateur (pas de synchronisation entre PC pour l'instant).
- Test de bout en bout : `python test/pod/make_episode.py` puis `python test/podcast_e2e.py` (faux Spotify et faux Whisper).

## Données d'accent de hauteur

`ext/dict/pitch/` est construit par `tools/build_pitch.py` à partir de `accents.txt` du projet [Kanjium](https://github.com/mifunetoshiro/kanjium) (Uros O.), sous licence [Creative Commons Attribution-ShareAlike 4.0](https://creativecommons.org/licenses/by-sa/4.0/). Ces fichiers dérivés sont diffusés sous la même licence.
