# Kanban — création r1

- **Version :** 1.10.0
- **Date :** 2026-12-18
- **Adresse :** https://imbertjules.github.io/r1-creations/kanban/
- **Source :** `kanban/index.html`, `kanban/style.css`, `kanban/app.js`, `kanban/file_envoi.js`, `kanban/chiffrement.js`, `kanban/verrou.js`, `kanban/verrou.css`, `kanban/data.json`, `kanban/outil/r1_kanban_rapport.py`, `kanban/outil/relais_coches.py`, `kanban/creation.json`, `kanban/VERSION`
- **QR :** `qr/kanban.html` (page plein écran) — contenu JSON dans `qr/kanban.json`

## Ce que fait la carte

Les cartes ouvertes des tableaux Hermes kanban du fix, une par écran : tableau (`board`),
statut, titre, âge de mise à jour, et le motif de blocage ou le prochain pas tel qu'il est dans
la carte. Les cartes terminées et archivées sont exclues du parcours et seulement comptées.

Deux filtres en haut : **`tab.`** fait défiler les tableaux et **`statut`** fait défiler les
statuts présents. Les deux se combinent ; un appui long efface les filtres, même commencé
sur une pastille ou sur la case. Un appui sur le corps ouvre la **fiche détail** (extrait
plus long, source et date, défilement à la molette) ; un appui sur `retour` dans le pied,
sur le corps, un appui long ou Échap revient à la liste. Un appui long ne déclenche jamais
le clic du bouton visé : la case ne se coche pas, la pastille ne change pas de filtre et
l'option ne part pas.

Une **case à cocher** dans l'entête (liste et fiche détail) marque la carte affichée comme
faite : appui sur la case au tactile, ou bouton latéral (la molette choisit la carte), ou
touche `c` au clavier de bureau. Le titre coché est barré et grisé, la case passe en accent
avec le libellé « fait ». L'état des cases est gardé localement dans `creationStorage` (repli
`localStorage`) sous la clé `r1.kanban.coches.v1`, encodé en base 64 ; il n'est jamais écrit
dans `data.json`, ne quitte pas l'appareil et n'est pas publié.

## En attente d'envoi : la file de renvoi

Depuis la version 1.5.0, une coche ou une réponse n'est affichée « envoyée » que lorsque le
relais a accepté le POST. Avant cela, la carte reste **« en attente d'envoi »** :

- la coche ou l'option retenue est gardée dans une **file de renvoi** en stockage local
  (`r1.kanban.file.v1`, même encodage base 64 que les autres clés) ; la carte affiche
  « en attente d'envoi » (et la case « en attente » pour une coche) ;
- la file est **reprise seule** au retour du réseau (`online`), au retour au premier plan
  (`visibilitychange`) et au rechargement de la page ;
- **un seul POST part à la fois**, et chaque envoi a un **délai maximal de 10 s** : au-delà,
  l'envoi compte comme échoué et l'entrée reste dans la file ;
- un nouvel essai qui aboutit retire l'entrée et la carte passe « réponse envoyée » (ou
  « coche envoyée au fix ») ; décocher avant l'envoi retire l'entrée de la file.

Le code de la file est dans `kanban/file_envoi.js` (sans DOM ni `window`) ; l'essai
rejouable est `kanban/essais/attente_envoi.mjs` (`node kanban/essais/attente_envoi.mjs`,
`fetch` simulé, sans réseau).

## Ce que devient une réponse cochée

Une carte **bloquée** (ou à trier) cochée part au fix par un relais : la page publie
un message court sur un sujet ntfy privé, le démon `relais_coches.py` du fix l'écoute
et applique la coche au tableau Hermes — commentaire signé « Réponse Jules : fait —
coché sur le r1 le … » (`reponse_signee` v2), assignation de l'exécutant, puis
déblocage. Latence mesurée : quelques secondes (relevé du sujet toutes les 3 s).

- Le nom du sujet et la **clé de signature** (32 octets en base64, champ `cle`) sont dans
  `/opt/data/secrets/relais-coches.json` (0600 hermes) sur le fix, et dans l'enveloppe
  chiffrée `kanban/data.json` sous `"relais": {"v": 4, "topic": …, "cle": …}`
  (AES-256-GCM). Ils n'apparaissent en clair ni dans le dépôt ni dans la page : sans le
  code des cartes, on ne peut ni les lire ni publier dessus. Si `cle` manque, le relais
  en crée une au démarrage (aléatoire, fichier gardé en 0600). Sans `cle` dans son
  relevé, la carte n'envoie rien et affiche « relais non configuré ».

Format des messages (tous en `v: 4`, genre `g`) :

- **coche** : `{"v":4,"g":"coche","b":"usine","t":"t_…","ts":1700000000,"i":0,"s":"…"}`
- **réponse** : `{"v":4,"g":"reponse","b":"usine","t":"t_…","ts":1700000000,"i":2,"s":"…"}` —
  le numéro `i` de l'option (1 pour la première), **sans texte libre** : le relais relit
  le texte de l'option `i` dans la carte Hermès ; un numéro inconnu est refusé.
- **annulation** : `{"v":4,"g":"annulation","b":"usine","t":"t_…","ts":1700000000,"i":0,"s":"…"}`

`s` est la signature HMAC-SHA256 en base64 (WebCrypto, repli `hmacSha256` de
`chiffrement.js`) de la chaîne `v|b|t|ts|i`. Le relais refuse — et journalise
« IGNORE … » avec la raison — tout message sans signature valide, d'une version inconnue
(v1 à v3 ne passent plus) ou visant un tableau hors liste blanche (`BOARDS_SURVEILLES` :
jules, labess, vente, stores, usine, voxwrist, prod).

- Le relais n'agit ensuite que sur un message de moins d'une heure, une seule fois par
  message, six coches par minute au plus, et seulement si la carte est encore en
  attente de décision : une coche rejouée ne débloque rien deux fois.
- Une carte qui n'est pas en attente (à faire, prête, planifiée, en cours) reste
  locale : il n'y a rien à débloquer, le pied de page le dit.
- Décocher une coche **déjà partie** envoie une **annulation** au relais : le relais
  écrit un commentaire « annulé sur le r1 le … » (auteur `relais`), sans assigner ni
  débloquer — un déblocage déjà fait ne se refait pas. Une annulation sans coche
  préalable (aucun commentaire « coché sur le r1 » / « choisi sur le r1 » sur la carte)
  est ignorée. Décochée avant l'envoi, la coche sort simplement de la file.
- Un message refusé pour **quota** (HTTP 429 côté Hermès ou ntfy, ou plafond local de six
  par minute) garde sa place et est **rejoué au tour suivant** au lieu d'être perdu.
- Le bouton de Pilotage reste la voie pour **choisir une option** dans une carte de
  décision : la coche dit « fait », elle ne choisit pas entre deux réponses.

Service : `systemctl status relais-coches` sur le fix ; journal
`/opt/data/logs/relais-coches.log` ; état (dernier message traité, messages en attente de
rejeu) `/opt/data/state/relais-coches.json`. Code : `/opt/data/scripts/relais_coches.py`,
copie de travail dans `kanban/outil/`.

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

La source en clair est privée, hors dépôt : `/opt/data/r1-creations-prive/kanban/data.json`.
Elle est relevée automatiquement sur le fix par `kanban/outil/r1_kanban_releve.py` (copie en
service : `/opt/data/scripts/r1_kanban_releve.py`), lancé toutes les 15 min par un cron Hermès
sans agent (`releve-kanban-r1.sh`, minutes 5, 20, 35 et 50) — aucun appel au modèle.

Le relevé lit en lecture seule les tableaux Hermes kanban (`jules`, `labess`, `vente`, `stores`,
`usine`, `voxwrist`, `prod`) avec `docker exec -u hermes hermes /opt/hermes/.venv/bin/hermes
kanban ...`, sans jamais modifier une carte. Chaque carte ouverte porte tableau, statut, titre,
âge, motif ou prochain pas, options de réponse (`choix`) et le sujet du relais. Ensuite
`r1_kanban_rapport.py` lit la source, chiffre avec le code lu dans Vaultwarden et le sel stable
`kanban/sel.b64`, et publie `kanban/data.json` (enveloppe AES-256-GCM).

Si le contenu est le même que celui du relevé déjà publié (hors `genere` et `genere_ts`), rien
n'est écrit ni commité : le dépôt ne grossit plus à chaque passage. Passé 6 h sans changement,
le relevé est republié quand même, pour que la date affichée prouve qu'il tourne (`--battement
HEURES` pour changer ce délai, `--forcer` pour republier tout de suite). La publication exige
que la copie de travail soit sur `main` et ne commite que `kanban/data.json`.

```sh
sudo -u hermes -i bash -c 'python3 /opt/data/workspace/r1-creations/kanban/outil/r1_kanban_releve.py --publier'
```

En cas d'échec de lecture ou de code illisible, la source et `kanban/data.json` restent tels
quels (code 2). Pour régénérer sans relire les tableaux : `kanban/outil/r1_kanban_rapport.py
--publier`.

Options : `--simuler`, `--source CHEMIN`, `--publier` (relevé) ; `--simuler`, `--source`,
`--sortie CHEMIN`, `--publier` (rapport).

## Commandes

- Molette haut / bas : carte précédente / suivante (en fiche détail : défile le texte).
- Bouton latéral : coche / décoche la carte affichée (liste ou fiche détail).
- Appui sur la case : coche / décoche la carte affichée.
- Appui sur le corps : ouvre la fiche détail / retourne à la liste.
- Appui sur `retour` (pied de la fiche détail) : retourne à la liste.
- Appui sur `tab.` ou `statut` : filtre suivant.
- Appui long : efface les filtres (liste) ou retourne à la liste (détail) ; le clic du
  bouton visé (case, pastille, option, `retour`) n'est pas déclenché.
- Clavier (test bureau) : flèches, Entrée/Espace, Échap, `f`, `g`, `c` (cocher / décocher),
  `R` (recharger), `L`.
- Rechargement automatique : au retour au premier plan (`visibilitychange`) et toutes les
  15 minutes, sans toucher au clavier.
- Plus de 7 h sans relevé : le pied passe en orange et affiche « relevé il y a N h ».

## Forme

Français normal, avec accents et apostrophes. Taille fixe 240 × 282 px.

## Versionnage

Tag git : `kanban-v1.2.0`. L'historique détaillé est dans `CHANGELOG.md`.
