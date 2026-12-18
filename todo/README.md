# En cours (todo) — création r1

- **Version :** 1.4.0
- **Date :** 2026-12-18
- **Adresse :** https://imbertjules.github.io/r1-creations/todo/
- **Source :** `todo/index.html`, `todo/style.css`, `todo/app.js`, `todo/chiffrement.js`, `todo/verrou.js`, `todo/verrou.css`, `todo/data.json`, `todo/outil/r1_todo_rapport.py`, `todo/creation.json`, `todo/VERSION`
- **QR :** `qr/todo.html` (page plein écran) — contenu JSON dans `qr/todo.json`

## Ce que fait la carte

Un sujet par écran : titre en grand, qui doit agir, âge, ce qui manque pour le clore, le geste
suivant. Les textes sont complets (aucune coupe ni « … »), les options de décision sont
numérotées sur des lignes distinctes, et la taille du texte s'ajuste pour que tout tienne dans
les 240 × 282 px, sans jamais descendre sous 10 px : un sujet encore trop long défile à la
molette (ou aux flèches du clavier) avant de passer au suivant. La liste est rechargée au retour
au premier plan et toutes les 15 minutes ; un relevé de plus de 7 h s'affiche en orange avec son
âge dans le pied. Compteur en haut et filtre « toi » / « tout » par appui sur la pastille en haut à
droite. Une case à cocher dans l'entête, en haut de l'écran, marque le sujet comme fait : cocher ou décocher au
tactile (appui sur la case) ou à la molette + bouton latéral (la molette choisit le sujet, le
bouton latéral bascule la case). Le titre coché est barré et grisé, la case passe en accent avec
le libellé « fait ». L'état des cases est gardé localement dans `creationStorage` (repli
`localStorage`) sous la clé `r1.todo.coches.v1`, encodé en base 64 comme le filtre ; il n'est
jamais écrit dans `data.json` et ne quitte pas l'appareil.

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
Elle est relevée automatiquement sur le fix par `todo/outil/r1_todo_releve.py` (copie en
service : `/opt/data/scripts/r1_todo_releve.py`), lancé toutes les 15 min par un cron Hermès
sans agent (`releve-todo-r1.sh`) — aucun appel au modèle.

Le relevé lit en lecture seule les tableaux Hermes kanban : toutes les cartes ouvertes du
tableau `jules`, et les cartes `blocked` / `triage` des tableaux `labess`, `vente`, `stores`,
`usine`, `voxwrist` et `prod`. Il ajoute l'état GitHub des PR de renommage AppGallery. Chaque
sujet sort avec : titre court, qui doit agir, attente (`jules` / `worker`), âge, ce qui manque
en entier et le geste réel à faire (options complètes, jamais un identifiant de carte). Deux
cartes portant la même décision sont fusionnées en un seul sujet. Ensuite `r1_todo_rapport.py` lit la source, chiffre avec le code lu dans
Vaultwarden et le sel stable `todo/sel.b64`, et publie `todo/data.json` (enveloppe chiffrée).

```sh
sudo -u hermes -i bash -c 'python3 /opt/data/workspace/r1-creations/todo/outil/r1_todo_releve.py --publier'
```

Le cron emploie `/opt/data/scripts/releve-todo-r1.sh`. En cas d'échec de lecture ou de code
illisible, la source et `todo/data.json` restent tels quels (code 2). Pour régénérer sans
relire les tableaux : `todo/outil/r1_todo_rapport.py --publier`.

Si le contenu est le même que celui du relevé déjà publié (hors date `maj`), rien n'est écrit
ni commité : le dépôt ne grossit plus à chaque passage. Passé 6 h sans changement, le relevé
est republié quand même, pour que la date affichée prouve qu'il tourne (`--battement HEURES`
pour changer ce délai, `--forcer` pour republier tout de suite). La publication exige que la
copie de travail soit sur `main` et ne commite que `todo/data.json`.

## Commandes

- Molette haut / bas : fait défiler un sujet trop long, sinon précédent / suivant.
- Bouton latéral : coche / décoche le sujet affiché.
- Appui sur la case en bas : coche / décoche le sujet affiché.
- Appui sur le corps : sujet suivant.
- Pastille en haut à droite : bascule filtre toi / tout.
- Clavier (test bureau) : flèches, Espace, `c` pour cocher / décocher, `f` pour le filtre, `R`
  pour recharger.

## Forme

Français normal, avec accents et apostrophes. Taille fixe 240 × 282 px.

## Versionnage

Tag git : `todo-v1.3.0`. L'historique détaillé est dans `CHANGELOG.md`.
