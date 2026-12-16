# Historique — Ventes

## 1.2.0 — 2026-12-16

- Case à cocher dans l'entête de la page détail : elle marque l'élément affiché (source ou
  produit). Appui sur la case, bouton latéral (la molette choisit) ou touche `c`. Le nom coché
  est barré et grisé, la case passe en accent avec le libellé « vu ».
- État gardé localement dans `creationStorage` (repli `localStorage`) sous la clé
  `r1.ventes.coches.v1`, encodé en base 64 ; clé d'un élément = son genre et son nom. Rien dans
  `data.json`, rien hors de l'appareil, chiffrement inchangé.
- Le bouton latéral bascule la case sur la page détail et garde son rôle d'élément suivant
  ailleurs.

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
