# Historique — Appel (ptt)

## 1.1.0 — 2026-12-18

- Reprise d'écoute : le minuteur de veille est remis à zéro, le temps de la réponse ne
  ferme plus la session.
- Micro : un flux `getUserMedia` qui arrive après la fermeture de la session est arrêté
  aussitôt, pistes refermées.
- Réponse longue : affichée en entier dans une zone défilante à la molette.
- Essai rejouable des API simulées : `ptt/essais/parcours.mjs`.

## 1.0.0 — 2026-12-15

- Première version versionnée : source complète (`index.html`, `style.css`, `app.js`), README,
  métadonnées `creation.json` et QR.
- Base applicative : commit `bb3fb6b` (écoute continue après un seul appui).
