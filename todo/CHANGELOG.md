# Historique — En cours (todo)

## 1.2.0 — 2026-12-16

- Case à cocher sur chaque sujet : cocher / décocher au tactile (appui sur la case) ou à la
  molette + bouton latéral (la molette choisit le sujet, le bouton latéral bascule la case),
  touche `c` au clavier de bureau.
- État des cases gardé localement dans `creationStorage` (repli `localStorage`), clé
  `r1.todo.coches.v1`, jamais dans `data.json` ni publié en clair.
- Le titre du sujet coché est barré et grisé, la case passe en accent et le libellé « fait ».
- Version visible dans `index.html` (`data-version`) et `app.js` (`VERSION`).

## 1.1.0 — 2026-12-15

- Protection par code : `data.json` chiffré en AES-256-GCM (PBKDF2-HMAC-SHA256, 150 000
  itérations), écran de verrou 240 × 282 (clavier tactile, molette + bouton latéral, clavier de
  bureau), clé dérivée mémorisée dans `creationStorage`, hors ligne sur l'enveloppe chiffrée.
- Ajout de `chiffrement.js`, `verrou.js`, `verrou.css` et du générateur
  `todo/outil/r1_todo_rapport.py` (source privée hors dépôt).
- `archive.json` retiré de la publication (conservé uniquement dans les sources privées).

## 1.0.0 — 2026-12-15

- Première version versionnée : source complète de la carte, README, métadonnées `creation.json`
  et QR.
