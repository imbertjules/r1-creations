# Historique — Kanban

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
