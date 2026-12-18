# Historique — Spotify

## 1.1.0 — 2026-12-18

- Molette : une seule commande à la fois. Les crans arrivés pendant l attente sont mis en
  file et partent chacun après la réponse du précédent (ou 12 s sans réponse).
- Pause : le titre et l artiste restent affichés ; « Rien en lecture » n apparait que sur
  une réponse explicite de l état courant sans morceau.
- Version reportée : `app.js` (`VERSION`), `index.html` (`data-version`).
- Essai rejouable : `spotify/essais/molette.mjs` (canal assistant simulé).

## 1.0.0 — 2026-12-15

- Première version versionnée : source complète (`index.html`, `style.css`, `app.js`), README,
  métadonnées `creation.json` et QR.
- Base applicative : commit `bb3fb6b` du dépôt `imbertjules/r1-creations`.
