# Historique — Album

## 1.1.0 — 2026-12-16

- Case à cocher dans l'entête : elle marque l'image affichée. Appui sur la case, bouton latéral
  (la molette choisit l'image) ou touche `c`. Le titre de l'image cochée est barré et grisé, la
  case passe en accent avec le libellé « vue ».
- État gardé localement dans `creationStorage` (repli `localStorage`) sous la clé
  `r1.album.coches.v1`, encodé en base 64 ; clé d'une image = son fichier. Rien dans
  `data.json`, rien hors de l'appareil.
- Le bouton latéral bascule la case ; l'appui sur le corps et la molette continuent de changer
  d'image.

## 1.0.0 — 2026-12-15

- Première version versionnée : source complète (`index.html`, `style.css`, `app.js`, `data.json`,
  `images/`), README, métadonnées `creation.json` et QR.
- 9 images de départ issues du dépôt public `imbertjules/voxwrist` (icônes et captures de
  boutique), recadrées à 240×282 en WebP.
