# Kanban — création r1

- **Version :** 1.1.0
- **Date :** 2026-12-15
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
la molette) ; le bouton latéral, un appui ou un appui long revient à la liste.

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
- Bouton latéral : carte suivante (en fiche détail : retour à la liste).
- Appui sur le corps : ouvre la fiche détail / retourne à la liste.
- Appui sur `tab.` ou `statut` : filtre suivant.
- Appui long : efface les filtres (liste) ou retourne à la liste (détail).
- Clavier (test bureau) : flèches, Entrée/Espace, Échap, `f`, `g`, `R` (recharger), `L`.

## Forme

Texte sans apostrophe ni forme élidée, accents permis à l'affichage. Taille fixe 240 × 282 px.

## Versionnage

Tag git : `kanban-v1.1.0`. L'historique détaillé est dans `CHANGELOG.md`.
