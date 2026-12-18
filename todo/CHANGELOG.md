# Historique — En cours (todo)

## 1.5.0 — 2026-12-18

- **Liste vide publiée et affichée.** Quand il n'y a plus rien à faire, le relevé et le
  rapport acceptent une liste vide (0 sujet), la chiffrent et la publient comme les autres.
- L'écran affiche « Rien à faire », la date du relevé dans le pied, et la clé mémorisée
  n'est plus effacée par le verrou (une liste vide est valide).
- Essai rejouable : `node todo/essais/liste_vide.mjs`.

## 1.4.0 — 2026-12-18

- Rechargement de la liste quand la carte revient au premier plan (`visibilitychange`) et toutes
  les 15 minutes.
- Relevé de plus de 7 h signalé en orange dans le pied, avec son âge (« il y a 9 h »).
- Sujet long : la taille ne descend plus sous 10 px ; le texte défile à la molette (ou aux
  flèches) au lieu d'être réduit à 8 px.
- Textes accentués corrigés (« rien de noté », « vérifie le réseau, puis rouvre »).
- Essai rejouable `todo/essais/parcours.mjs` (Chrome headless 240 × 282).

## 1.3.0 — 2026-12-17

- Textes complets : plus aucune troncature à 110/120 caractères ni « … » dans `manque` ou
  `geste` ; les options de décision sont entières et affichées une par ligne.
- Préfixes bruts retirés (« BLOCKED: », « EN ATTENTE DE JULES : », libellés d'état).
- Geste réel pour chaque sujet : les options de la carte quand il y en a, sinon la décision ou
  le geste concret (HUAWEI ID, code SMS, déploiement du contrôle, session itch.io + coffre à
  déverrouiller) — jamais « réponds sur la carte board/t_xxx ».
- Dédoublonnage : deux cartes portant la même décision (même titre + mêmes options ou même
  manque) ne font qu'un sujet ; relevé du 17/12 : 19 cartes → 16 sujets.
- Mise en page 240 × 282 adaptée : en-tête compact, labels « manque » / « geste », taille
  ajustée automatiquement pour que titre, manque et geste restent visibles en entier, sans
  débordement horizontal (URL coupée à la ligne).
- Version visible dans `index.html` (`data-version`) et `app.js` (`VERSION`).

## Relevé automatique — 2026-12-17

- Source privée mise à jour par `todo/outil/r1_todo_releve.py` : lecture seule des cartes
  ouvertes des tableaux Hermes (`jules`, `labess`, `vente`, `stores`, `usine`, `voxwrist`,
  `prod`) et des PR AppGallery sur GitHub ; champs titre court, qui, attente, âge, manque,
  geste.
- Cron Hermès sans agent toutes les 15 min (`releve-todo-r1.sh`), sans appel au modèle ;
  chiffrement avec le sel stable `todo/sel.b64` et publication de `todo/data.json`.
- `r1_todo_rapport.py` reprend le sel stable et fait `git pull --rebase` avant le push.

## 1.2.0 — 2026-12-16

- Case à cocher sur chaque sujet : cocher / décocher au tactile (appui sur la case) ou à la
  molette + bouton latéral (la molette choisit le sujet, le bouton latéral bascule la case),
  touche `c` au clavier de bureau.
- État des cases gardé localement dans `creationStorage` (repli `localStorage`), clé
  `r1.todo.coches.v1`, jamais dans `data.json` ni publié en clair.
- Le titre du sujet coché est barré et grisé, la case passe en accent et le libellé « fait ».
- Version visible dans `index.html` (`data-version`) et `app.js` (`VERSION`).

## 1.1.0 — 2026-12-15

- Protection par code : `data.json` chiffré en AES-256-GCM (PBKDF2-HMAC-SHA256, 150 000
  itérations), écran de verrou 240 × 282 (clavier tactile, molette + bouton latéral, clavier de
  bureau), clé dérivée mémorisée dans `creationStorage`, hors ligne sur l'enveloppe chiffrée.
- Ajout de `chiffrement.js`, `verrou.js`, `verrou.css` et du générateur
  `todo/outil/r1_todo_rapport.py` (source privée hors dépôt).
- `archive.json` retiré de la publication (conservé uniquement dans les sources privées).

## 1.0.0 — 2026-12-15

- Première version versionnée : source complète de la carte, README, métadonnées `creation.json`
  et QR.
