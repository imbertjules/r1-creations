# Ventes — création r1

- **Version :** 1.1.0
- **Date :** 2026-12-15
- **Adresse :** https://imbertjules.github.io/r1-creations/ventes/
- **Source :** `ventes/index.html`, `ventes/style.css`, `ventes/app.js`, `ventes/chiffrement.js`, `ventes/verrou.js`, `ventes/verrou.css`, `ventes/data.json`, `ventes/etat.md.enc`, `ventes/outil/r1_ventes_rapport.py`, `ventes/creation.json`, `ventes/VERSION`
- **QR :** `qr/ventes.html` (page plein écran) — contenu JSON dans `qr/ventes.json`

## Ce que fait la carte

Trois pages sur 240 × 282 : **totaux** (net encaissé en euros, ventes, retours, période annoncée
et période réellement couverte), **détail** (par source puis par produit, du plus fort au plus
faible), **où on en est** (mois, année, meilleure source, période précédente, retours). Le
relevé du pied de carte passe en orange quand la donnée est ancienne ou hors ligne.

## Protection par code

Depuis la version 1.1.0, `ventes/data.json` et `ventes/etat.md.enc` sont chiffrés en
**AES-256-GCM** (PBKDF2-HMAC-SHA256, 150 000 itérations). Le code est demandé au premier
affichage, sur un écran de verrou 240 × 282 : clavier tactile, molette pour choisir la touche
et bouton latéral pour valider (ou clavier de bureau : chiffres, Entrée, Retour arrière). La
clé dérivée (32 octets) est gardée dans `window.creationStorage.secure` si présent, sinon
`.plain` (repli `localStorage`), sous `<prefixe>.cle.v1` ; le code n'est jamais stocké. La
dernière enveloppe chiffrée est gardée pour le hors ligne. Aucun cache en clair n'est écrit.
Le code des cartes est dans Vaultwarden (entrée « r1-creations — code des cartes ») et n'est
jamais écrit dans ce dépôt.

## Source des données

Le générateur vit dans `ventes/outil/r1_ventes_rapport.py` (copie fix :
`/opt/data/scripts/r1_ventes_rapport.py`). Il lit en lecture seule le dernier courriel de relevé
de vente et les exports CSV du tableau marchand posés sur le fix, puis écrit le chiffré
`ventes/data.json` et `ventes/etat.md.enc` ; la version en clair de `etat.md` n'est plus
publiée. Une seule période à la fois ; en cas d'échec ou de code illisible, le dernier fichier
valide reste en place. `--publier` commit et pousse le dépôt.

```sh
sudo -u hermes -i bash -c 'python3 /opt/data/workspace/r1-creations/ventes/outil/r1_ventes_rapport.py --publier'
```

## Commandes

- Molette et bouton latéral : élément suivant ou précédent.
- Appui sur le nom de page en haut : change de page.
- Clavier (test bureau) : flèches haut/bas, `p` pour la page, `R` pour recharger.

## Forme

Texte sans apostrophe ni forme élidée, accents permis à l'affichage. Taille fixe 240 × 282 px.

## Versionnage

Tag git : `ventes-v1.1.0`. L'historique détaillé est dans `CHANGELOG.md`.
