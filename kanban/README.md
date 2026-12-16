# Kanban — création r1

- **Version :** 1.2.0
- **Date :** 2026-12-16
- **Adresse :** https://imbertjules.github.io/r1-creations/kanban/
- **Source :** `kanban/index.html`, `kanban/style.css`, `kanban/app.js`, `kanban/chiffrement.js`, `kanban/verrou.js`, `kanban/verrou.css`, `kanban/data.json`, `kanban/outil/r1_kanban_rapport.py`, `kanban/creation.json`, `kanban/VERSION`
- **QR :** `qr/kanban.html` (page plein écran) — contenu JSON dans `qr/kanban.json`

## Ce que fait la carte

Les cartes ouvertes des tableaux Hermes kanban du fix, une par écran : tableau (`board`),
statut, titre, âge de mise à jour, et le motif de blocage ou le prochain pas tel qu'il est dans
la carte. Les cartes terminées et archivées sont exclues du parcours et seulement comptées.

Deux filtres en haut : **`tab.`** fait défiler les tableaux et **`statut`** fait défiler les
statuts présents. Les deux se combinent ; un appui long sur le corps efface les filtres. Un
appui sur le corps ouvre la **fiche détail** (extrait plus long, source et date, défilement à
la molette) ; un appui sur `retour` dans le pied, sur le corps, un appui long ou Échap revient
à la liste.

Une **case à cocher** dans l'entête (liste et fiche détail) marque la carte affichée comme
faite : appui sur la case au tactile, ou bouton latéral (la molette choisit la carte), ou
touche `c` au clavier de bureau. Le titre coché est barré et grisé, la case passe en accent
avec le libellé « fait ». L'état des cases est gardé localement dans `creationStorage` (repli
`localStorage`) sous la clé `r1.kanban.coches.v1`, encodé en base 64 ; il n'est jamais écrit
dans `data.json`, ne quitte pas l'appareil et n'est pas publié.

## Ce que devient une réponse cochée

Rien ne redescend automatiquement vers Hermès : la page est statique (GitHub Pages, sans
backend), donc une case cochée reste dans le stockage local du navigateur du r1, sur cet
appareil. La réponse officielle à une décision Hermès reste le commentaire signé
« Réponse Jules : … » donné par le bouton de Pilotage, qui seul débloque et assigne la carte.

Pour relier un jour la case à Hermès, il faudrait un canal d'écriture ou un relevé : par
exemple un petit service qui reçoit l'état des cases et l'écrit dans le journal des réponses,
ou un relevé exporté par la carte et lu sur le fix. Aucun de ces canaux n'est branché
aujourd'hui ; la passerelle assistant du r1 (`PluginMessageHandler`, utilisée par Spotify et
Appel) parle à l'assistant du r1, pas au kanban Hermès.

## Protection par code

Depuis la version 1.1.0, `kanban/data.json` est une enveloppe **AES-256-GCM**
(PBKDF2-HMAC-SHA256, 150 000 itérations). Le code est demandé au premier affichage, sur un écran
de verrou 240 × 282 : clavier tactile, molette pour choisir la touche et bouton latéral pour
valider (ou clavier de bureau : chiffres, Entrée, Retour arrière). La clé dérivée (32 octets)
est gardée dans `window.creationStorage.secure` si présent, sinon `.plain` (repli
`localStorage`), sous `<prefixe>.cle.v1` ; le code n'est jamais stocké. La dernière enveloppe
chiffrée est gardée pour le hors ligne. Aucun cache en clair n'est écrit. Le code des cartes
est dans Vaultwarden (entrée « r1-creations — code des cartes ») et n'est jamais écrit dans ce
dépôt.

## Source des données

`kanban/data.json` est écrit par `kanban/outil/r1_kanban_rapport.py` (copie fix :
`/opt/data/scripts/r1_kanban_rapport.py`). Il lit les tableaux Hermes en lecture seule avec
`docker exec -u hermes hermes /opt/hermes/.venv/bin/hermes kanban ...`, sans jamais modifier une
carte, puis chiffre le relevé avec le code lu dans Vaultwarden. En cas d'échec de lecture ou de
code illisible, il sort en code 2 sans toucher au `data.json` existant.

```sh
sudo -u hermes -i bash -c 'python3 /opt/data/workspace/r1-creations/kanban/outil/r1_kanban_rapport.py --publier'
```

Options : `--simuler`, `--sortie CHEMIN`, `--publier`.

## Commandes

- Molette haut / bas : carte précédente / suivante (en fiche détail : défile le texte).
- Bouton latéral : coche / décoche la carte affichée (liste ou fiche détail).
- Appui sur la case : coche / décoche la carte affichée.
- Appui sur le corps : ouvre la fiche détail / retourne à la liste.
- Appui sur `retour` (pied de la fiche détail) : retourne à la liste.
- Appui sur `tab.` ou `statut` : filtre suivant.
- Appui long : efface les filtres (liste) ou retourne à la liste (détail).
- Clavier (test bureau) : flèches, Entrée/Espace, Échap, `f`, `g`, `c` (cocher / décocher),
  `R` (recharger), `L`.

## Forme

Français normal, avec accents et apostrophes. Taille fixe 240 × 282 px.

## Versionnage

Tag git : `kanban-v1.2.0`. L'historique détaillé est dans `CHANGELOG.md`.
