# Historique — Kanban

## 1.10.0 — 2026-12-18

- **Messages du relais signés (v4).** Chaque message (coche, réponse, annulation) porte
  `v: 4`, son genre `g` et `s`, la signature HMAC-SHA256 en base64 de la chaîne fixe
  `v|b|t|ts|i`. La clé de 32 octets est dans le champ `cle` de
  `/opt/data/secrets/relais-coches.json` (créée au démarrage par le relais, fichier en
  0600) et part dans l'enveloppe chiffrée `"relais": {"v": 4, "topic": …, "cle": …}`.
  Sans `cle`, la carte n'envoie rien et affiche « relais non configuré ».
- **Réponse sans texte libre.** Une réponse n'envoie plus le texte de l'option (`c`),
  seulement son numéro `i` ; le relais relit l'option dans la carte Hermès et refuse un
  numéro inconnu.
- **Tableaux en liste blanche.** Le relais n'agit que sur `BOARDS_SURVEILLES` ; tout
  message sans signature valide, d'une version v1 à v3, ou sur un autre tableau est
  journalisé « IGNORE … » avec la raison.
- **Quota rejoué.** Un message refusé pour HTTP 429 (Hermès ou ntfy) ou pour le quota
  local de six messages par minute est gardé et rejoué au tour suivant.
- `chiffrement.js` gagne `hmacSha256` (repli quand WebCrypto manque), reporté à
  l'identique dans toutes ses copies.
- Essai rejouable : `node kanban/essais/signature.mjs` ; tests unitaires :
  `python3 -m unittest discover -s kanban/outil`.

## 1.9.0 — 2026-12-18

- **Liste vide publiée et affichée.** Les relevés et rapports kanban acceptent zéro carte
  ouverte : les tableaux surveillés restent listés à 0 (colonnes vides lisibles) et
  l'enveloppe chiffrée est publiée comme les autres.
- L'écran affiche « Rien à faire » avec la date du relevé ; les pastilles de filtre restent
  lisibles et la clé mémorisée n'est plus effacée par le verrou (une liste vide est valide).
- Les tableaux sans carte ouverte n'entrent pas dans le cycle des filtres.
- Essai rejouable : `node kanban/essais/liste_vide.mjs`.

## 1.8.0 — 2026-12-18

- **Un appui long ne clique plus.** Après un appui long, le clic qui suit est avalé
  quel que soit le bouton visé : plus de coche involontaire sur la case, de filtre
  changé par une pastille ni de réponse envoyée par une option. Le corps de la carte
  était déjà filtré ; la case, `tab.`, `statut`, `retour` et les options le sont aussi.
- L'appui long garde son effet : effacer les filtres (liste), annuler la réponse ou
  quitter la fiche détail.
- Essai rejouable : `node kanban/essais/appui_long.mjs`.

## 1.7.0 — 2026-12-18

- **Relevé relu tout seul.** Le rechargement part au retour au premier plan
  (`visibilitychange`) et toutes les 15 minutes : sur le r1, il n'y a pas de clavier
  pour la touche `R`.
- **Relevé ancien signalé.** Au-delà de 7 h sans nouveau relevé, le pied de page passe
  en orange et affiche « relevé il y a N h » (calculé sur `genere_ts`), au lieu de la
  date du relevé.
- Essai rejouable : `node kanban/essais/releve_ancien.mjs`.

## 1.6.0 — 2026-12-18

- **Décocher prévient le fix.** Décocher une carte dont la coche est déjà partie envoie
  un message d'annulation au relais (v3 `{"v":3,"b","t","ts"}` sur le même sujet privé).
  Le relais écrit un commentaire « annulé sur le r1 le … » (auteur `relais`), **sans**
  second déblocage : un déblocage déjà fait ne se défait pas.
- Une annulation **sans coche préalable** (aucun commentaire « coché sur le r1 » /
  « choisi sur le r1 » sur la carte) est ignorée. Les garde-fous du relais ne changent
  pas : sujet privé, message de moins d'une heure, une seule fois par message, six par
  minute.
- Une carte décochée **avant** l'envoi sort toujours de la file sans message ; une
  annulation en attente s'affiche « annulée » avec l'état « en attente d'envoi ».
- Essai rejouable sans réseau : `kanban/essais/annulation.mjs` ; tests unitaires du
  relais : `python3 -m unittest kanban/outil/test_relais_annulation.py -v`.

## 1.5.0 — 2026-12-18

- **En attente d'envoi.** Une réponse ou une coche n'est plus affichée « envoyée » avant
  que le relais ait accepté le POST : la carte porte l'état « en attente d'envoi »
  (libellé de la réponse, case « en attente », pied « en attente d'envoi »), et le choix
  reste en place.
- **File de renvoi** gardée en stockage local (`r1.kanban.file.v1`), une entrée par carte :
  elle survit au rechargement de la page et repart seule au retour du réseau (`online`) et
  au retour au premier plan (`visibilitychange`), ainsi qu'au chargement des cartes.
- **Un seul POST à la fois**, avec un **délai maximal de 10 s** par envoi : au-delà, l'envoi
  compte comme échoué et l'entrée reste dans la file. Un nouvel essai qui aboutit la retire
  et la carte passe « réponse envoyée » ou « coche envoyée au fix ».
- Décocher avant l'envoi retire l'entrée de la file ; un nouveau choix remplace l'entrée
  en attente de la même carte.
- Le code de la file vit dans `kanban/file_envoi.js` (sans DOM ni `window`, chargé avant
  `app.js`) ; essai rejouable sans réseau : `kanban/essais/attente_envoi.mjs`.

## Relevé automatique — 2026-12-17

- Source privée mise à jour par `kanban/outil/r1_kanban_releve.py` : lecture seule des cartes
  ouvertes des tableaux Hermes (`jules`, `labess`, `vente`, `stores`, `usine`, `voxwrist`,
  `prod`), sans modifier aucune carte.
- Cron Hermès sans agent toutes les 15 min (`releve-kanban-r1.sh`, minutes 5, 20, 35 et 50),
  sans appel au modèle ; chiffrement avec le sel stable `kanban/sel.b64` et publication de
  `kanban/data.json`.
- `r1_kanban_rapport.py` lit la source privée, reprend le sel stable et fait `git pull --rebase`
  avant le push.

## 1.4.0 — 2026-12-16

- **Répondre depuis la carte.** Une carte qui attend une décision et qui porte une ligne
  « Choix : … » affiche maintenant ses options (2 à 4, telles qu'elles sont écrites dans
  la carte) sous son titre, à la place du motif. Le bouton d'en-tête passe de « à faire »
  à « répondre ».
- Le **bouton latéral** ouvre la réponse sur une carte à choix (il coche toujours une
  carte simple) ; la **molette** parcourt les options ; le **bouton latéral** envoie
  l'option retenue ; au doigt, on touche l'option pour l'ouvrir, puis encore pour
  l'envoyer ; l'appui long annule. La molette ne change plus de carte pendant qu'une
  réponse est ouverte.
- L'option retenue part par le **même sujet ntfy** que la coche, en message v2
  (`{"v":2,"b","t","ts","c":"texte de l'option","i":n}`) : le relais écrit
  « Réponse Jules : <option> — choisi sur le r1 le … », assigne et débloque la carte
  comme pour une coche.
- Une carte sans ligne « Choix : », ou dont le relevé ne porte pas `relais.v >= 2`, garde
  exactement la coche de la 1.3.0 : un relais ancien lirait une réponse comme un « fait ».
- La réponse envoyée reste marquée sur l'appareil (`r1.kanban.choix.v1`) : la carte
  affiche « répondu » et l'option retenue en vert.
- `kanban/outil/r1_kanban_rapport.py` écrit `choix` par carte et `relais.v = 2`.

## 1.3.0 — 2026-12-16

- La coche ne reste plus sur le r1 : une carte **bloquée** cochée est publiée sur un
  sujet ntfy privé, dont le nom n'existe qu'à l'intérieur de l'enveloppe chiffrée de
  `data.json` (jamais en clair dans le dépôt ni dans la page). Le relais
  `relais_coches.py` du fix écoute ce sujet et applique la coche au tableau Hermes :
  commentaire signé « Réponse Jules : … », assignation de l'exécutant, déblocage.
- Pied de page : « envoi au fix… », puis « coche envoyée au fix » (ou « relais
  injoignable »). Une carte qui n'est pas en attente de décision (à faire, prête,
  planifiée, en cours) reste locale : il n'y a rien à débloquer.
- Décocher ne retire rien côté fix : un déblocage ne se défait pas. L'état local des
  cases continue de vivre sous `r1.kanban.coches.v1`.
- Le relevé porte le sujet du relais (`relais.topic`) ; `kanban/outil/r1_kanban_rapport.py`
  le lit dans `/opt/data/secrets/relais-coches.json` et l'écrit dans l'enveloppe.

## 1.2.0 — 2026-12-16

- Case à cocher sur la carte affichée (liste et fiche détail) : cocher / décocher au tactile
  (appui sur la case) ou à la molette + bouton latéral (la molette choisit la carte, le bouton
  latéral bascule la case), touche `c` au clavier de bureau.
- État des cases gardé localement dans `creationStorage` (repli `localStorage`), clé
  `r1.kanban.coches.v1`, jamais dans `data.json` ni publié en clair. Une case cochée ne quitte
  pas l'appareil : aucun retour automatique vers Hermès depuis la page statique.
- Le titre de la carte cochée est barré et grisé, la case passe en accent et le libellé « fait ».
- Le bouton latéral ne fait plus « carte suivante » en liste : il bascule la case ; la molette
  reste la navigation, l'appui sur le corps ouvre / ferme toujours la fiche détail et le mot
  `retour` du pied la referme.
- Version visible dans `index.html` (`data-version`) et `app.js` (`VERSION`).

## 1.1.0 — 2026-12-15

- Protection par code : `data.json` chiffré en AES-256-GCM (PBKDF2-HMAC-SHA256, 150 000
  itérations), écran de verrou 240 × 282 (clavier tactile, molette + bouton latéral, clavier de
  bureau), clé dérivée mémorisée dans `creationStorage`, hors ligne sur l'enveloppe chiffrée.
- Ajout de `chiffrement.js`, `verrou.js`, `verrou.css` ; le générateur
  `kanban/outil/r1_kanban_rapport.py` chiffre à l'écriture.

## 1.0.0 — 2026-12-15

- Première version : les cartes ouvertes des tableaux Hermes kanban du fix.
- Carrousel une carte par écran : tableau, statut, titre, âge de mise à jour, motif de blocage
  ou prochain pas.
- Filtres combinables par tableau (`tab.`) et par statut ; appui long pour effacer les filtres.
- Fiche détail par carte : extrait plus long, source et date, défilement à la molette.
- Générateur `kanban/outil/r1_kanban_rapport.py` en lecture seule sur les kanbans ;
  `--publier` commit et pousse `kanban/data.json`.
- QR `qr/kanban.html`, entrée au manifeste `creations.json`, page d'accueil et `qr/index.html`.
