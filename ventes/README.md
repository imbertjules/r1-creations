# Ventes — création r1

- **Version :** 1.3.0
- **Date :** 2026-12-18
- **Adresse :** https://imbertjules.github.io/r1-creations/ventes/
- **Source :** `ventes/index.html`, `ventes/style.css`, `ventes/app.js`, `ventes/chiffrement.js`, `ventes/verrou.js`, `ventes/verrou.css`, `ventes/data.json`, `ventes/etat.md.enc`, `ventes/outil/r1_ventes_rapport.py`, `ventes/essais/parcours.mjs`, `ventes/creation.json`, `ventes/VERSION`
- **QR :** `qr/ventes.html` (page plein écran) — contenu JSON dans `qr/ventes.json`

## Ce que fait la carte

Trois pages sur 240 × 282 : **totaux** (net encaissé en euros, ventes, retours, période annoncée
et période réellement couverte), **détail** (par source puis par produit, du plus fort au plus
faible), **où on en est** (mois, année, meilleure source, période précédente, retours). Le
relevé du pied de carte passe en orange quand la donnée est ancienne ou hors ligne.

## La case à cocher

Sur la page détail, une case dans l'entête marque l'élément affiché (une source ou un produit) :
cocher ou décocher au tactile (appui sur la case) ou à la molette + bouton latéral (la molette
choisit l'élément, le bouton latéral bascule la case). Le nom coché est barré et grisé, la case
passe en accent avec le libellé « vu ». La case n'apparaît pas sur les pages totaux et où on en
est, qui n'ont pas d'élément à marquer.

L'état est gardé localement dans `creationStorage` (repli `localStorage`) sous la clé
`r1.ventes.coches.v1`, encodé en base 64 ; la clé d'un élément est son genre et son nom, donc une
coche survit à un nouveau relevé. Rien n'est écrit dans `data.json` et rien ne quitte l'appareil.

## Protection par code

Depuis la version 1.1.0, `ventes/data.json` et `ventes/etat.md.enc` sont chiffrés en
**AES-256-GCM** (PBKDF2-HMAC-SHA256, 150 000 itérations). Le code est demandé au premier
affichage, sur un écran de verrou 240 × 282 : clavier tactile, molette pour choisir la touche
et bouton latéral pour valider (ou clavier de bureau : chiffres, Entrée, Retour arrière). La
clé dérivée (32 octets) est gardée dans `window.creationStorage.secure` si présent, sinon
`.plain` (repli `localStorage`), sous `<prefixe>.cle.v1` ; le code n'est jamais stocké. La
dernière enveloppe chiffrée est gardée pour le hors ligne. Aucun cache en clair n'est écrit.
Le code des cartes est dans Vaultwarden (entrée « r1-creations — code des cartes ») et n'est
jamais écrit dans ce dépôt.

## Fraîcheur du relevé

Le relevé est relu quand la carte revient au premier plan (`visibilitychange`) et toutes les
15 minutes tant qu'elle est affichée. Le pied de carte écrit l'âge du relevé en clair :
« relevé il y a 3 h », « relevé il y a 12 min », « relevé à l'instant », précédé de
« ancien · » ou « hors ligne · » selon le cas. Les textes affichés font 10 px au moins.

L'essai rejouable tient la carte ouverte dans un Chromium headless, sur une copie jetable
avec un relevé d'essai chiffré (le vrai `data.json` n'est jamais touché) :

```sh
node ventes/essais/parcours.mjs
```

## Source des données

Le générateur vit dans `ventes/outil/r1_ventes_rapport.py` (copie fix :
`/opt/data/scripts/r1_ventes_rapport.py`). Il lit en lecture seule le dernier courriel de relevé
de vente et les exports CSV du tableau marchand posés sur le fix, puis écrit le chiffré
`ventes/data.json` et `ventes/etat.md.enc` ; la version en clair de `etat.md` n'est plus
publiée. Une seule période à la fois ; en cas d'échec ou de code illisible, le dernier fichier
valide reste en place. `--publier` commit et pousse le dépôt.

```sh
sudo -u hermes -i bash -c 'python3 /opt/data/workspace/r1-creations/ventes/outil/r1_ventes_rapport.py --publier'
```

## Commandes

- Molette : élément suivant ou précédent.
- Bouton latéral : coche / décoche l'élément affiché sur la page détail ; sur les autres pages,
  élément suivant.
- Appui sur la case en haut : coche / décoche l'élément affiché.
- Appui sur le nom de page en haut : change de page.
- Clavier (test bureau) : flèches haut/bas, `p` pour la page, `c` pour cocher, `R` pour recharger.

## Forme

Français normal, avec accents et apostrophes. Taille fixe 240 × 282 px.

## Versionnage

Tag git : `ventes-v1.3.0`. L'historique détaillé est dans `CHANGELOG.md`.
