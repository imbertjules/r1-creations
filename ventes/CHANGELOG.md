# Historique — Ventes

## 1.1.0 — 2026-12-15

- Protection par code : `data.json` et `etat.md.enc` chiffrés en AES-256-GCM
  (PBKDF2-HMAC-SHA256, 150 000 itérations), écran de verrou 240 × 282 (clavier tactile, molette
  + bouton latéral, clavier de bureau), clé dérivée mémorisée dans `creationStorage`, hors ligne
  sur l'enveloppe chiffrée.
- Ajout de `chiffrement.js`, `verrou.js`, `verrou.css` ; le générateur
  `ventes/outil/r1_ventes_rapport.py` chiffre à l'écriture et ne publie plus `etat.md` en clair.

## 1.0.1 — 2026-12-15

- Relevés de vente multi-sources (tableau marchand et source secondaire) fusionnés dans la
  carte ; alerte « source non lue » retirée quand le relevé est déposé.

## 1.0.0 — 2026-12-15

- Première version versionnée : source complète, README, métadonnées `creation.json` et QR.
