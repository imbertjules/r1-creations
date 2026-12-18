# Spotify — création r1

- **Version :** 1.1.0
- **Date :** 2026-12-18
- **Adresse :** https://imbertjules.github.io/r1-creations/spotify/
- **Source :** `spotify/index.html`, `spotify/style.css`, `spotify/app.js`, `spotify/creation.json`, `spotify/VERSION`
- **QR :** `qr/spotify.html` (page plein écran) — contenu JSON dans `qr/spotify.json`

## Ce que fait la carte

Affiche le morceau en cours (titre, artiste) et quatre commandes : précédent, lecture/pause,
suivant, actualiser. La création ne peut pas faire d OAuth Spotify : elle envoie ses commandes
à l assistant du r1 par `PluginMessageHandler` (`useLLM: true`), qui les exécute avec ses outils
musique et renvoie un JSON `{"track","artist","playing"}` ou `{"refus":"..."}`. Chaque commande
affiche ce qui s est réellement passé : envoyée, acceptée, refusée, sans réponse (12 s).

## Commandes

- Molette haut / bas : titre précédent / suivant. Une commande à la fois : les crans
  suivants attendent la réponse du précédent (ou 12 s sans réponse).
- Bouton latéral ou bouton central : lecture / pause. En pause, le titre et l artiste
  restent affichés.
- Bouton ↻ en haut à droite : demander l état courant.
- Clavier (test bureau) : flèches, et clic sur les boutons.

## Essai

`node spotify/essais/molette.mjs` rejoue l essai à blanc (canal assistant simulé) : dix crans
de molette rapides, titre gardé en pause et `node --check spotify/app.js`.

## Pas de case à cocher

La carte pilote la lecture, elle n'a pas de liste à marquer : il n'y a rien à cocher. Le bouton
latéral garde son rôle lecture / pause.

## Forme

Textes affichés sans apostrophe ni forme élidée ; accents permis. Taille fixe 240 × 282 px.
Source complète dans ce dossier ; aucune dépendance externe, aucun backend.

## Versionnage

Tag git : `spotify-v1.0.0`. L historique détaillé est dans `CHANGELOG.md`. Pour retrouver une
version antérieure : `git checkout spotify-vX.Y.Z -- spotify/`.
