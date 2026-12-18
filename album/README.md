# Album — création r1

- **Version :** 1.2.0
- **Date :** 2026-12-18
- **Adresse :** https://imbertjules.github.io/r1-creations/album/
- **Source :** `album/index.html`, `album/style.css`, `album/app.js`, `album/data.json`, `album/images/`, `album/creation.json`, `album/VERSION`, `album/essais/position.mjs`
- **QR :** `qr/album.html` (page plein écran) — contenu JSON dans `qr/album.json`

## Ce que fait la carte

Une image à la fois, plein écran 240 × 282 : compteur en haut (`01/09`), titre court en
surimpression en bas. La liste vient de `album/data.json`, lu à chaque ouverture : mettre ce
fichier à jour suffit, rien à réinstaller sur le r1.

La suivante et la précédente sont préchargées ; les images ne vont pas dans `creationStorage`
(seule la liste, environ 900 octets, y est gardée). Les images passent par le cache HTTP et
le paramètre `v` de `data.json` permet de forcer leur renouvellement.

## La case à cocher

Une case dans l'entête marque l'image affichée : cocher ou décocher au tactile (appui sur la
case) ou à la molette + bouton latéral (la molette choisit l'image, le bouton latéral bascule la
case). Le titre de l'image cochée est barré et grisé, la case passe en accent avec le libellé
« vue ».

L'état est gardé localement dans `creationStorage` (repli `localStorage`) sous la clé
`r1.album.coches.v1`, encodé en base 64 ; la clé d'une image est son fichier, donc une coche
survit à un changement de titre ou d'ordre dans `data.json`. Rien n'est écrit dans `data.json`
et rien ne quitte l'appareil.

## Position gardée

Quand la liste en cache est affichée puis que la réponse du réseau arrive, l'image en cours reste
à l'écran (même fichier, même adresse : elle n'est pas rechargée). Si cette image n'existe plus
dans la nouvelle liste, on reste sur le même rang (l'image voisine), ou sur la dernière si la
liste est plus courte ; si elle a changé de place, on la suit à son nouveau rang.

## Essai

```sh
node album/essais/position.mjs
```

L'essai exécute `album/app.js` tel quel dans une copie du DOM en mémoire (cache affiché, molette
jusqu'à la 5e image, réponse du réseau, image disparue ou déplacée) et sort en erreur si une
vérification échoue. `node --check album/app.js` contrôle la syntaxe.

## Commandes

- Molette haut / bas : image précédente / suivante.
- Appui sur le corps : image suivante ; appui à gauche (premiers 72 px) : image précédente.
- Bouton latéral : coche / décoche l'image affichée.
- Appui sur la case en haut : coche / décoche l'image affichée.
- Clavier (test bureau) : flèches gauche / droite / haut / bas, Espace, `c` pour cocher.

## Ajouter une image

1. Déposer le fichier dans `album/images/` (240 × 282, WebP ou PNG, quelques dizaines de Ko).
2. Ajouter une entrée dans le tableau `images` de `album/data.json`, dans l ordre voulu :
   `{ "fichier": "images/mon-image.webp", "titre": "Titre court" }`.
3. Pousser sur `main`. La carte relit `data.json` à la prochaine ouverture.
4. Si un fichier est remplacé sans changer son nom, changer `v` dans `data.json` (par exemple la
   date) pour forcer le cache du navigateur.

## États couverts

Chargement de la liste, chargement d une image, image indisponible (la molette continue vers
les autres), liste indisponible avec réessai au toucher, liste vide, hors ligne avec la
dernière liste en cache.

## Images de départ

Les 9 images viennent du dépôt public `imbertjules/voxwrist` (icônes et captures de boutique
publiées sur https://imbertjules.github.io/voxwrist/) : 2 icônes et 7 captures, recadrées à
240 × 282 et converties en WebP (4 à 13 Ko chacune, 79 Ko au total). Aucune photo privée.

## Forme

Textes affichés sans apostrophe ni forme élidée ; accents permis. Taille fixe 240 × 282 px.
Source complète dans ce dossier ; aucune dépendance externe, aucun backend.

## Versionnage

Tag git : `album-v1.1.0`. L historique détaillé est dans `CHANGELOG.md`. Pour retrouver une
version antérieure : `git checkout album-vX.Y.Z -- album/`.
