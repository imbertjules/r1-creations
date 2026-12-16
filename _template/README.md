# Mon appli — création r1 (modèle)

- **Version :** 0.3.0
- **Date :** 2026-12-16
- **Adresse :** https://imbertjules.github.io/r1-creations/mon-appli/
- **Source :** `index.html`, `style.css`, `app.js`, `chiffrement.js`, `verrou.js`, `verrou.css`, `data.json`, `creation.json`, `VERSION`

Ce dossier est le modèle de départ d'une création r1 protégée par code. Le copier pour une
nouvelle appli, sans modifier le modèle lui-même.

## Partir du modèle

Depuis la racine du dépôt `r1-creations` :

```sh
python3 outils/nouvelle_creation.py monappli \
  --titre "Mon appli" \
  --description "Description courte en français, avec accents et apostrophes"
```

Le script copie `_template/` vers `monappli/`, remplace les textes et métadonnées, met à jour
`creations.json`, `index.html` et `qr/index.html`, puis fabrique le QR.

À la main : `cp -r _template monappli`, puis remplacer `mon-appli`, `Mon appli`, `0.1.0` et la
description dans `creation.json`, `index.html`, `app.js`, `README.md`, `CHANGELOG.md`.

## Ce que le modèle fournit déjà

- **240 × 282 px** fixes, sans défilement, fond noir, accent `#FE5000`.
- **Protection par code** : écran de verrou 240 × 282 (`verrou.js`, `verrou.css`) avec clavier
  tactile, molette + bouton latéral et clavier de bureau ; les données `data.json` sont une
  enveloppe AES-256-GCM (`chiffrement.js` : WebCrypto si disponible, sinon repli JavaScript pur
  — vrai chiffrement, pas un brouillage). La clé dérivée (32 octets) est gardée dans
  `window.creationStorage.secure` si présent, sinon `.plain` (repli `localStorage`), jamais le
  code. La dernière enveloppe chiffrée est gardée pour le hors ligne (`<prefixe>.env.v1`).
- **Génération** : côté fix, `outils/chiffrement.py` (`chiffrer_json`, `chiffrer_texte`) chiffre
  avec le code lu dans Vaultwarden (`code_des_cartes()`). Aucun contenu en clair n'est écrit
  dans le dossier publié.
- **Commandes r1** : `scrollUp` / `scrollDown` (molette), `sideClick` (bouton latéral),
  `longPressStart` / `longPressEnd` (appuis longs), clic sur le corps.
- **Clavier de bureau** : flèches, Entrée/Espace, Home/End, `R` pour recharger, `L` pour
  simuler un appui long.
- **Appui long** : badge visible, `debutAppuiLong()` / `finAppuiLong()`, action
  `actionAppuiLong()` à remplacer (par défaut retour au premier élément).
- **Position** : dernier écran gardé (`r1.mon-appli.pos.v1`).
- **Case à cocher** : une case dans l'entête marque l'écran affiché (appui sur la case, bouton
  latéral — la molette choisit — ou touche `c`) ; le titre est barré et grisé, la case passe en
  accent. État gardé localement dans `creationStorage` (repli `localStorage`) sous la clé
  `r1.mon-appli.coches.v1`, encodé en base 64, clé d'un écran = son titre ; jamais dans
  `data.json`.
- **Erreurs** : état « erreur » lisible, jamais de page figée ; erreurs de script capturées.
- **Assistant r1** (facultatif) : `envoyerAssistant(texte, options)` via
  `PluginMessageHandler`, avec expiration et `window.onPluginMessage`.
- **Règles de forme** : français normal, avec accents et apostrophes.

## Données du modèle

`_template/data.json` est un exemple chiffré (deux écrans factices) : il s'ouvre avec le code
des cartes r1 enregistré dans Vaultwarden. Une nouvelle carte doit remplacer ce contenu par ses
propres données chiffrées, via un générateur qui appelle `outils/chiffrement.py`.

## Commandes

- Molette haut / bas : écran précédent / suivant.
- Bouton latéral : coche / décoche l'écran affiché (la molette choisit).
- Appui sur la case en haut : coche / décoche l'écran affiché.
- Appui sur le corps : écran suivant.
- Écran de code : chiffres au clavier tactile, molette pour choisir une touche, bouton latéral
  pour valider, `eff.` pour corriger ; clavier de bureau : chiffres, Entrée, Retour arrière.
- Appui long : action définie dans `actionAppuiLong()`.
- Clavier : flèches, Entrée/Espace, Home/End, `c` pour cocher, `R`, `L`.

## Versionnage

Mettre la même version dans `creation.json`, `VERSION`, `index.html` (`data-version`),
`app.js` (`VERSION`), `README.md` et `CHANGELOG.md`, puis taguer `<id>-v<version>`.
