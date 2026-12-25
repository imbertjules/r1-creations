# Historique — Ventes

## 1.5.0 — 2026-12-25

- Cinquième page **téléchargements** : App Store, Google Play, Huawei, Samsung et Garmin, avec
  le nombre d'applis en ligne et les téléchargements quand le store les donne. Garmin est lu sur
  le store public (paliers additionnés, donc un minimum) ; l'App Store donne le nombre d'applis,
  pas les téléchargements ; un store sans chiffre l'écrit en toutes lettres.
- Générateur : lecture de `/opt/data/ventes/stores.json` et des stores publics ; une panne de
  store ne bloque pas le relevé des ventes. Quatre tests ajoutés, essai rejouable étendu.

## Générateur — 2026-12-19 (carte inchangée, 1.4.0)

- À date de dernière vente égale, le relevé retient l'export Garmin le plus large. Un
  export court (du 17 au 19/12) masquait l'export complet et la carte n'affichait que ses
  quelques ventes.

## Générateur — 2026-12-18 (carte inchangée, 1.4.0)

- itch.io devient le troisième canal de vente, à côté de Garmin et KiezelPay. Le relevé lit
  les jeux du compte par l'API itch.io (clé dans `/opt/data/secrets/itch.json` sur le fix,
  jamais dans le dépôt). L'API ne date pas les achats : chaque nouvel achat est daté du jour
  où le relevé le voit, et l'état des achats déjà vus est gardé dans
  `/opt/data/ventes/itch/achats.json`. Les gains en USD sont convertis au taux BCE du relevé
  KiezelPay ; sans ce taux, ou sans clé, itch.io est noté « non lu ». Les ventes itch.io
  entrent aussi dans la série journalière de la page courbe.

## 1.4.0 — 2026-12-18

- Quatrième page **courbe** : une barre par jour (hauteur = net encaissé ce jour-là, Garmin et
  KiezelPay réunis) sur la période annoncée, à partir de la série journalière `serie` ajoutée
  au générateur (`ventes/outil/r1_ventes_rapport.py`) : un point par jour du début à la fin,
  zéro les jours sans vente.
- Zoom par période : puces **7 j**, **14 j**, **tout** en haut de la page ; le bouton latéral
  fait tourner la fenêtre. Appui sur le graphique pour choisir le jour le plus proche ; la
  barre choisie passe en blanc et le pied de la courbe écrit la date, le nombre de ventes et
  le net du jour. La molette avance ou recule d'un jour, puis passe à la page voisine aux bords.
- Relevé sans série : la page courbe écrit « série à venir » sans casser les trois autres pages.
- Essai rejouable étendu : page courbe, fenêtres 7/14/tout, appui sur le graphique, molette,
  bouton latéral (24 contrôles).

## 1.3.0 — 2026-12-18

- Relecture du relevé quand la carte revient au premier plan (`visibilitychange`) et toutes les
  15 minutes tant qu'elle est affichée ; rien n'est relu quand elle est en arrière-plan ni
  pendant l'écran de code. L'âge affiché se met à jour chaque minute.
- Le pied écrit l'âge du relevé en clair : « relevé il y a 3 h », « relevé il y a 12 min »,
  « relevé à l'instant », au lieu de la date courte. Les préfixes « ancien · » et
  « hors ligne · » restent.
- Textes remontés à 10 px au moins (libellés, genre, notes, pied, case à cocher) ; les trois
  pages tiennent toujours dans 240 × 282 px.
- Essai rejouable : `node ventes/essais/parcours.mjs` (Chromium headless, relevé d'essai
  chiffré dans une copie jetable, sans toucher `data.json`).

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
