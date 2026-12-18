# Historique — Album

## 1.2.0 — 2026-12-18

- La position affichée est gardée quand la réponse du réseau arrive après l'affichage du cache :
  la même image reste à l'écran, sans revenir au début. Si l'image n'existe plus dans la nouvelle
  liste, on reste sur le même rang (l'image voisine), ou sur la dernière si la liste est plus
  courte ; si elle a changé de place, on la suit à son nouveau rang.
- Le cache relit la version de `data.json` qu'il avait gardée (et non le numéro de format du
  cache) : la même image garde la même adresse, donc elle n'est pas rechargée pour rien.
- Essai rejouable : `node album/essais/position.mjs`.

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
