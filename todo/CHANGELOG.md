# Historique — En cours (todo)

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
