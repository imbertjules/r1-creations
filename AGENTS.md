# Créations r1 — guide pour les assistants de code

Petites applis web plein écran 240 × 282 px pour le r1, sans backend, publiées
par GitHub Pages. Une création = un dossier autonome. Le détail de chaque carte
(gestes, données, chiffrement) est dans `README.md` et dans le `README.md` de
son dossier ; ne les lire que si la tâche le demande.

## Où est quoi

| Chemin | Rôle |
|---|---|
| `spotify/`, `ptt/`, `todo/`, `ventes/`, `album/`, `kanban/`, `sentry/`, `matomo/` | une création par dossier : `index.html`, `app.js`, `style.css`, `creation.json`, `VERSION`, `README.md`, `CHANGELOG.md` |
| `_template/` | modèle de départ d'une nouvelle création (protégé par code par défaut) |
| `outils/nouvelle_creation.py` | copie `_template/` vers un nouveau dossier et met les listes à jour |
| `outils/verifier.py` | contrôle copies identiques, versions, syntaxe des `app.js` et aller-retour chiffré |
| `.github/workflows/verifier.yml` | lance `outils/verifier.py` sur chaque PR |
| `outils/maj_liste.py` | régénère `creations.json`, `index.html` et `qr/index.html` |
| `outils/qr_carte.py` | produit le QR d'une carte dans `qr/` |
| `outils/chiffrement.py`, `outils/chiffrement.js`, `outils/verrou.js`, `outils/verrou.css` | chiffrement des données et écran de code ; les trois derniers sont copiés dans chaque carte protégée |
| `outils/coffre.py` | lecture seule de Vaultwarden au moment du relevé (générateurs Sentry et Matomo) ; n'écrit ni n'affiche aucun secret |
| `todo/outil/`, `ventes/outil/`, `kanban/outil/`, `sentry/outil/`, `matomo/outil/` | générateurs Python des données chiffrées de ces cartes |
| `creations.json` | manifeste machine des créations (généré) |
| `index.html` | page d'accueil GitHub Pages (générée) |
| `qr/` | pages et images QR (générées) |

## Vérifier un changement

`python3 outils/verifier.py` contrôle les copies des scripts protégés (sha256
identique), la cohérence des versions (`creation.json`, `VERSION`, `data-version`,
`VERSION` dans `app.js`), `node --check` de chaque `app.js` et un aller-retour
chiffré Python → node avec un code d'essai (`R1_CODE_CARTES`, jamais le vrai).
La GitHub Action `.github/workflows/verifier.yml` le lance sur chaque PR.

Le README décrit un essai manuel en Chrome headless, viewport 240 × 282 (écran
de code, hors ligne, molette et bouton latéral) et le décodage des QR après
génération. Sans cet essai, dire que le changement n'a pas été vérifié.

Après une modification de `creation.json` ou de version :

```sh
python3 outils/maj_liste.py
python3 outils/qr_carte.py <id>
```

## Règles du projet

- `creations.json`, `index.html` (racine), `qr/index.html` et les fichiers de
  `qr/` sont générés par `outils/` : ne pas les éditer à la main.
- `data.json` de `todo/`, `ventes/`, `kanban/`, `sentry/`, `matomo/` et les
 `etat.md.enc` de `ventes/`, `sentry/`, `matomo/` sont des enveloppes chiffrées
 écrites par les générateurs : ne pas les modifier ni y mettre de contenu en
 clair. Le code de déverrouillage n'entre jamais dans le
  dépôt.
- `chiffrement.js`, `verrou.js`, `verrou.css` existent en copies (`outils/`,
  `_template/`, cartes protégées) : un changement se reporte partout.
- Une version se met à l'identique dans `creation.json`, `VERSION`,
  `index.html` (`data-version`), `app.js` (`VERSION`) et le `README.md` de la
  création, avec une entrée dans `CHANGELOG.md` ; tag `<id>-v<version>`.
- Textes affichés ou lus : français normal, avec accents et apostrophes.
- Écran cible 240 × 282 ; entrées : tactile, molette, bouton latéral, clavier
  de bureau.
- Messages de commit en français, préfixés par la création
  (`ventes: releve du …`).
