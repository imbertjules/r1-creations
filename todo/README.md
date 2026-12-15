# En cours (todo) — création r1

- **Version :** 1.1.0
- **Date :** 2026-12-15
- **Adresse :** https://imbertjules.github.io/r1-creations/todo/
- **Source :** `todo/index.html`, `todo/style.css`, `todo/app.js`, `todo/chiffrement.js`, `todo/verrou.js`, `todo/verrou.css`, `todo/data.json`, `todo/outil/r1_todo_rapport.py`, `todo/creation.json`, `todo/VERSION`
- **QR :** `qr/todo.html` (page plein écran) — contenu JSON dans `qr/todo.json`

## Ce que fait la carte

Un sujet par écran : titre en grand, qui doit agir, âge, ce qui manque pour le clore, le geste
suivant. Compteur en haut et filtre « toi » / « tout » par appui sur la pastille en haut à
droite.

## Protection par code

Depuis la version 1.1.0, `todo/data.json` est une enveloppe **AES-256-GCM** (PBKDF2-HMAC-SHA256,
150 000 itérations). Le code est demandé au premier affichage de la carte, sur un écran de
verrou 240 × 282 : clavier tactile, molette pour choisir la touche et bouton latéral pour
valider (ou clavier de bureau : chiffres, Entrée, Retour arrière). Une fois déchiffré, la clé
dérivée (32 octets) est gardée dans `window.creationStorage.secure` si présent, sinon `.plain`
(repli `localStorage`), sous `<prefixe>.cle.v1` ; le code lui-même n'est jamais stocké. La
dernière enveloppe chiffrée est gardée (`<prefixe>.env.v1`) et relue hors ligne avec la clé
mémorisée. Aucun cache en clair n'est écrit. Le code des cartes est consigné dans Vaultwarden
(entrée « r1-creations — code des cartes ») et n'est jamais écrit dans ce dépôt.

## Source des données

La source en clair est privée, hors dépôt : `/opt/data/r1-creations-prive/todo/data.json`.
Pour régénérer et publier :

```sh
sudo -u hermes -i bash -c 'python3 /opt/data/workspace/r1-creations/todo/outil/r1_todo_rapport.py --publier'
```

Le générateur lit la source privée, chiffre avec le code lu dans Vaultwarden et n'écrit que
`todo/data.json` (enveloppe chiffrée). En cas d'échec ou de code illisible, il sort en code 2
sans toucher au fichier existant.

## Commandes

- Molette haut / bas : précédent / suivant.
- Bouton latéral ou appui sur le corps : sujet suivant.
- Pastille en haut à droite : bascule filtre toi / tout.
- Clavier (test bureau) : flèches, Espace, `f` pour le filtre, `R` pour recharger.

## Forme

Textes affichés sans apostrophe ni forme élidée ; accents permis. Taille fixe 240 × 282 px.
Le r1 perd les apostrophes et accents à la voix ; les contenus sont écrits en conséquence.

## Versionnage

Tag git : `todo-v1.1.0`. L'historique détaillé est dans `CHANGELOG.md`.
