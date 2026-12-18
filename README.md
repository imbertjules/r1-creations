# Créations r1

Créations pour le r1 : petites applis web plein écran 240 × 282 px, sans backend, écrites à
partir du SDK `rabbit-hmi-oss/creations-sdk`. Chaque création a sa source complète dans son
dossier, ses métadonnées `creation.json`, sa version et son QR.

- **Dépôt :** https://github.com/imbertjules/r1-creations
- **Pages :** https://imbertjules.github.io/r1-creations/
- **Modèle :** [`_template/`](./_template/README.md)
- **Manifeste :** [`creations.json`](./creations.json)

## Créations

| Création | Adresse | Version | Date |
|---|---|---|---|
| Spotify (`spotify/`) | https://imbertjules.github.io/r1-creations/spotify/ | 1.0.0 | 2026-12-15 |
| Appel (`ptt/`) | https://imbertjules.github.io/r1-creations/ptt/ | 1.1.0 | 2026-12-18 |
| En cours (`todo/`) | https://imbertjules.github.io/r1-creations/todo/ | 1.2.0 | 2026-12-16 |
| Ventes (`ventes/`) | https://imbertjules.github.io/r1-creations/ventes/ | 1.4.0 | 2026-12-18 |
| Album (`album/`) | https://imbertjules.github.io/r1-creations/album/ | 1.1.0 | 2026-12-16 |
| Kanban (`kanban/`) | https://imbertjules.github.io/r1-creations/kanban/ | 1.2.0 | 2026-12-16 |
| Sentry (`sentry/`) | https://imbertjules.github.io/r1-creations/sentry/ | 1.0.0 | 2026-12-18 |
| Matomo (`matomo/`) | https://imbertjules.github.io/r1-creations/matomo/ | 1.0.0 | 2026-12-18 |

Le manifeste `creations.json` est la liste machine : pour chaque création, `id`, `title`, `url`,
`description`, `iconUrl`, `themeColor`, `version`, `date`. Chaque dossier porte aussi
`creation.json`, `VERSION`, `README.md` et `CHANGELOG.md`.

## Arborescence

```
r1-creations/
  creations.json        manifeste des créations
  index.html            page d'accueil GitHub Pages
  _template/            modèle de départ 240 × 282 (protégé par code)
  outils/               nouvelle_creation.py, qr_carte.py, maj_liste.py, commun.py,
                        chiffrement.py, chiffrement.js, verrou.js, verrou.css, coffre.py
  qr/                   pages QR plein écran (<id>.html, <id>.json, <id>.png, <id>.svg)
  spotify/ ptt/ todo/ ventes/ album/ kanban/ sentry/ matomo/
```

## Cartes protégées par code

Les cartes qui contiennent des données personnelles (`todo/`, `ventes/`, `kanban/`, `sentry/`,
`matomo/`) sont
**chiffrées côté page** : `data.json` n'est plus le contenu en clair mais une enveloppe
AES-256-GCM (PBKDF2-HMAC-SHA256, 150 000 itérations, sel 16 octets, IV 12 octets). Le code est
demandé au premier affichage de la carte ; la clé dérivée est gardée dans
`window.creationStorage` (`secure` si présent, sinon `plain`), jamais le code. Hors ligne, la
dernière enveloppe chiffrée est gardée et relue avec la clé mémorisée, avec le pied orange
« hors ligne ».

**Le sel est stable par carte** (`todo/sel.b64`, `ventes/sel.b64`, `kanban/sel.b64`,
`sentry/sel.b64`, `matomo/sel.b64`) : le même
code donne donc toujours la même clé, et la clé mémorisée sur le r1 reste valable d'un relevé à
l'autre. Avant le 16/12/2026, chaque réécriture tirait un sel neuf : la clé changeait à chaque
publication, le r1 ne pouvait plus déchiffrer et redemandait le code à chaque fois.
`outils/chiffrement.py` reprend le sel déjà publié dans `data.json` quand `sel.b64` n'existe
pas encore, pour ne pas invalider la clé qu'un appareil a déjà en mémoire.

Fichiers partagés, copiés dans chaque carte protégée et dans `_template/` :
`chiffrement.js` (déchiffrement AES-GCM, WebCrypto ou repli JavaScript pur), `verrou.js` et
`verrou.css` (écran de code 240 × 282 : clavier tactile, molette + bouton latéral, clavier de
bureau). Côté génération, `outils/chiffrement.py` chiffre et lit le code dans Vaultwarden
(entrée « r1-creations — code des cartes », via `/opt/data/bin/bw-via-socks` et
`/opt/data/.bw-session`). Le code n'est jamais écrit dans le dépôt.

### todo/ — En cours

Carte des sujets ouverts : un sujet par écran (titre, qui doit agir, âge, ce qui manque, geste
suivant), compteur en haut, filtre « toi » / « tout » par la pastille. Les données sont chiffrées
dans `todo/data.json`, écrites par `todo/outil/r1_todo_rapport.py` depuis une source privée
hors dépôt (`/opt/data/r1-creations-prive/todo/data.json`). Molette = précédent/suivant ;
bouton latéral ou appui sur la case = cocher/décocher le sujet affiché (état gardé localement
dans `creationStorage`, clé `r1.todo.coches.v1`, jamais dans `data.json`) ; appui sur le corps =
suivant ; touche `c` au clavier de bureau.

### ventes/ — Ventes

Quatre pages sur 240 × 282 : **totaux** (net encaissé, ventes, retours, période), **détail** (par
source puis par produit), **où on en est** (mois, année, meilleure source, période précédente,
retours), **courbe** (une barre par jour, net du jour, fenêtre 7 j / 14 j / tout, appui sur une
barre pour lire le jour). Le relevé du pied de carte passe en orange quand la donnée est
ancienne ou hors ligne. Les chiffres sont chiffrés dans `ventes/data.json` et `ventes/etat.md.enc`,
écrits par `ventes/outil/r1_ventes_rapport.py` (lecture seule des relevés de vente ; en cas
d'échec, le dernier fichier valide reste en place). Molette = élément suivant/précédent ; appui
sur le nom de page = change de page. Sur la page détail, une case dans l'entête marque l'élément
affiché (source ou produit) : appui sur la case, bouton latéral ou touche `c`, état gardé
localement dans `creationStorage` (clé `r1.ventes.coches.v1`, jamais dans `data.json`). Sur la
page courbe, les puces 7 j / 14 j / tout zooment, l'appui sur le graphique choisit le jour, la
molette passe d'un jour à l'autre et le bouton latéral change la fenêtre.

### kanban/ — Kanban

Les cartes ouvertes des tableaux Hermes kanban du fix, une par écran : tableau, statut, titre,
âge de mise à jour, et motif de blocage ou prochain pas. Deux filtres combinables en haut, appui
long pour les effacer, appui pour ouvrir la fiche détail. Une case à cocher dans l'entête
marque la carte affichée : appui sur la case, bouton latéral ou touche `c`, état gardé
localement dans `creationStorage` (clé `r1.kanban.coches.v1`, jamais dans `data.json`). Les
données sont chiffrées dans `kanban/data.json`, écrites par `kanban/outil/r1_kanban_rapport.py`
(lecture seule via la CLI Hermes du conteneur). Molette = précédent/suivant ; bouton latéral =
cocher/décocher ; appui sur le corps = fiche détail / retour.

### sentry/ — Sentry

Les projets supervisés dans Sentry (organisation `jular`, région `de.sentry.io`) : un écran
d'ensemble (projets suivis, état des clés de collecte, ce qui lit les DSN), puis un écran par
projet. Les projets viennent des entrées `SENTRY_DSN_*` de Vaultwarden ; chaque clé de collecte
est vérifiée par le script de chargement public de Sentry, sans envoyer d'événement. Les comptes
d'erreurs ne s'affichent que si un jeton d'API Sentry est au coffre. Données chiffrées dans
`sentry/data.json` et `sentry/etat.md.enc`, écrites par `sentry/outil/r1_sentry_rapport.py`.
Molette = précédent/suivant ; bouton latéral ou appui sur la case = cocher/décocher le projet
affiché (clé `r1.sentry.coches.v1`, jamais dans `data.json`) ; appui long = ensemble.

### matomo/ — Matomo

La fréquentation des sites suivis sur `matomo.idfluent.com` : un écran d'ensemble (visites,
visiteurs et pages vues du jour, barres des 7 jours, hier, 7 jours comparés aux 7 d'avant,
mois), puis un écran par site avec l'heure de la dernière visite. Données chiffrées dans
`matomo/data.json` et `matomo/etat.md.enc`, écrites par `matomo/outil/r1_matomo_rapport.py`
(session Matomo ouverte avec le compte lu dans Vaultwarden, lecture seule de l'API). Molette =
précédent/suivant ; bouton latéral ou appui sur la case = cocher/décocher le site affiché (clé
`r1.matomo.coches.v1`, jamais dans `data.json`) ; appui long = ensemble.

### spotify/ — Spotify

Affiche le morceau en cours et quatre commandes (précédent, lecture/pause, suivant, actualiser)
par `PluginMessageHandler` (`useLLM: true`). Chaque commande affiche ce qui s'est réellement
passé. Bouton latéral = lecture/pause ; molette = précédent/suivant. Pas de case à cocher : la
carte n'a pas de liste à marquer.

### ptt/ — Appel

Un appui sur le bouton latéral ouvre une session d'écoute continue ; un second appui la ferme.
La transcription part par `PluginMessageHandler` ; la réponse est affichée et lue par le
haut-parleur du r1. Fin de session : second appui ou 90 s sans parole ; la reprise d'écoute
après une réponse repart de zéro pour la veille. Une réponse longue se fait défiler à la
molette. Pas de case à cocher : la carte n'a pas de liste, le bouton latéral ouvre et ferme
la session.

### album/ — Album

Une image à la fois, plein écran 240 × 282 : compteur en haut, titre court en surimpression.
La liste et les images sont publiques dans `album/` ; déposer un fichier dans `album/images/` et
ajouter une ligne dans `data.json`. Molette = image précédente/suivante. Une case dans l'entête
marque l'image affichée (appui sur la case, bouton latéral ou touche `c`), état gardé localement
dans `creationStorage` (clé `r1.album.coches.v1`).

## Template de départ : `_template/`

Le dossier `_template/` donne une création neuve prête à l'emploi : 240 × 282, clavier, molette,
bouton latéral et appuis longs, `creationStorage` avec repli `localStorage`, **protection par
code par défaut** (`chiffrement.js`, `verrou.js`, `verrou.css`), données `data.json` chiffrées,
mode hors ligne sur l'enveloppe chiffrée, gestion des erreurs, envoi facultatif à l'assistant
(`PluginMessageHandler`), une case à cocher par écran (clé `r1.mon-appli.coches.v1`), numéro de
version visible.

Règles de forme dans les textes affichés ou lus : **français normal, avec accents et
apostrophes** (règle Jules du 15/12/2026 : ne jamais éviter les élisions, la lecture à voix
haute en souffre).

Pour créer une appli à partir du modèle :

```sh
python3 outils/nouvelle_creation.py mon-appli \
  --titre "Mon appli" \
  --description "Description courte en français, avec accents et apostrophes"
```

Le script copie `_template/` vers `mon-appli/`, remplace les valeurs, ajoute `creation.json`,
`VERSION`, `CHANGELOG.md`, met à jour `creations.json`, `index.html`, `qr/index.html` et produit
le QR. Refuse d'écraser un dossier existant. Le générateur de la nouvelle carte doit écrire son
`data.json` avec `outils/chiffrement.py` (`chiffrer_json`).

## Ajouter une carte à la volée (QR)

Le QR contient un JSON compact à cinq clés attendues par le r1 :
`{"title","url","description","iconUrl","themeColor"}`.

```sh
python3 outils/qr_carte.py <id|chemin-du-dossier>
```

L'outil écrit dans `qr/` : `<id>.json`, `<id>.html`, `<id>.svg` et `<id>.png` si Pillow est
installé, et met à jour `qr/index.html`. Options : `--afficher`, `--sans-afficher`, `--json`,
`--sortie`, `--titre`, `--description`, `--url`, `--icone`, `--couleur`.

## Versionner, ajouter à la liste, republier

1. Modifier la création dans son dossier (jamais écraser sans commit).
2. Mettre la même version dans `creation.json`, `VERSION`, `index.html` (`data-version`),
   `app.js` (`VERSION`), `README.md`, et ajouter l'entrée dans `CHANGELOG.md`.
3. `python3 outils/maj_liste.py` pour régénérer `creations.json`, `index.html`, `qr/index.html`.
4. `python3 outils/qr_carte.py <id>` puis `git add`, `git commit`, `git push origin main`.
5. Tager la version : `git tag -a <id>-v<version> -m "<id> <version>" && git push origin <id>-v<version>`.

## Test local

`python3 outils/verifier.py` (aussi lancé par `.github/workflows/verifier.yml` sur chaque PR)
contrôle les copies identiques, les versions, `node --check` des `app.js` et l'aller-retour
chiffré Python → node avec un code d'essai.

Chrome headless sur le fix, viewport 240 × 282 : écran de code, mauvais code, bon code, clé
mémorisée, hors ligne sur l'enveloppe chiffrée, repli JavaScript pur sans WebCrypto, navigation
molette/bouton latéral, QR vérifiés par décodage (`zxingcpp`) après génération.

## Source hors publication

`outils/` (génération de liste, QR, chiffrement) et les générateurs des cartes protégées
(`todo/outil/`, `ventes/outil/`, `kanban/outil/`) vivent dans le dépôt. Les données en clair des
cartes protégées vivent uniquement sur le fix dans `/opt/data/r1-creations-prive/`. Rien n'est
écrasé sans trace : chaque changement est un commit Git ; les versions sont marquées par un tag
`<id>-v<version>`.
