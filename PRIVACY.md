# Kotoba : données personnelles

Kotoba est une extension de navigateur pour apprendre le japonais avec des vidéos. Cette page explique quelles données elle utilise.

## Sur ton ordinateur
Tes cartes, les mots que tu connais, tes statistiques, ta bibliothèque « À regarder », tes réglages et tes clés d'API sont rangés dans le stockage de l'extension, sur ton ordinateur.

## Avec un compte Kotoba (facultatif)
Si tu crées un compte, Kotoba enregistre sur son serveur (Supabase, hébergé dans l'Union européenne ou aux États-Unis selon la région du projet) :
- ton adresse e-mail et ton mot de passe (chiffré, géré par Supabase Auth ; Kotoba ne le voit jamais en clair après l'envoi) ;
- une copie de tes cartes, mots, statistiques, bibliothèque, découvertes YouTube et, si tu le choisis, de tes réglages d'affichage et de ta clé YouTube.

Les règles de la base n'autorisent chaque compte qu'à lire et modifier ses propres données. Ces données servent uniquement à la synchronisation entre tes ordinateurs : elles ne sont ni vendues, ni partagées, ni analysées.

Tu peux à tout moment effacer tes données en ligne ou supprimer ton compte (Réglages → Compte et synchronisation → Réglages avancés). La suppression est immédiate et définitive.

## Services utilisés selon les fonctions
- Traduction : traduction intégrée de Chrome quand elle existe, sinon Google Traduction ou MyMemory (le texte à traduire leur est envoyé).
- Transcription : Whisper local (rien ne quitte l'ordinateur), la reconnaissance vocale de Chrome (le son est envoyé à Google) ou l'API Whisper d'OpenAI avec ta propre clé.
- Découvertes YouTube : l'API YouTube Data avec ta propre clé.
- Google Drive (option) : un fichier caché dans ton propre Drive, à la place du compte Kotoba.

## Contact
Pour toute question ou demande de suppression : ouvre une « issue » sur le dépôt GitHub du projet.
