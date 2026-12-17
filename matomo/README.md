# Matomo — création r1

- **Version :** 1.0.0
- **Date :** 2026-12-17
- **Adresse :** https://imbertjules.github.io/r1-creations/matomo/
- **Source :** `matomo/index.html`, `matomo/style.css`, `matomo/app.js`, `matomo/chiffrement.js`, `matomo/verrou.js`, `matomo/verrou.css`, `matomo/data.json`, `matomo/etat.md.enc`, `matomo/sel.b64`, `matomo/outil/r1_matomo_rapport.py`, `matomo/creation.json`, `matomo/VERSION`
- **QR :** `qr/matomo.html` (page plein écran) — contenu JSON dans `qr/matomo.json`

## Ce que fait la carte

La fréquentation des sites suivis sur `matomo.idfluent.com`, relevée sur le fix.

- **Écran 1, ensemble** : visites du jour tous sites confondus, visiteurs et pages vues ;
  barres des 7 derniers jours (le jour même en blanc) ; puis hier, les 7 derniers jours
  comparés aux 7 d'avant (vert en hausse, orange en baisse), le mois en cours et le site en
  tête du jour.
- **Un écran par site**, dans l'ordre des identifiants Matomo : adresse, nom, visites,
  visiteurs et pages vues du jour, barres des 7 jours, hier, 7 jours, mois et heure de la
  dernière visite.

Le pied donne l'heure du relevé. Il passe en orange avec « ancien » quand le relevé a plus de
2 heures, et avec « hors ligne » quand la carte relit la dernière enveloppe gardée. Quand une
ligne ne tient pas sur la largeur, la carte retire d'abord le complément (« · avant 7 » devient
un écart en pour cent, puis disparaît) plutôt que de couper un chiffre.

Une **case à cocher** dans l'entête marque le site affiché (« à voir » / « vu ») : appui sur la
case, bouton latéral ou touche `c`. L'état est gardé localement dans `creationStorage` (repli
`localStorage`) sous `r1.matomo.coches.v1`, encodé en base 64 ; la clé d'un site est son
adresse, elle survit donc aux relevés suivants. Il n'est jamais écrit dans `data.json` et ne
quitte pas l'appareil.

## Protection par code

`matomo/data.json` est une enveloppe **AES-256-GCM** (PBKDF2-HMAC-SHA256, 150 000 itérations,
sel stable `matomo/sel.b64`). Le code est demandé au premier affichage, sur l'écran de verrou
240 × 282 commun aux cartes protégées (clavier tactile, molette et bouton latéral, clavier de
bureau). La clé dérivée est gardée dans `window.creationStorage.secure` si présent, sinon
`.plain` (repli `localStorage`), sous `r1.matomo.cle.v1` ; le code n'est jamais stocké. La
dernière enveloppe chiffrée est gardée pour le hors ligne. Le code des cartes est dans
Vaultwarden (entrée « r1-creations — code des cartes ») et n'est jamais écrit dans ce dépôt.

## Source des données

`matomo/outil/r1_matomo_rapport.py` (Python ; `cryptography` pour le chiffrement ; aucun appel
au modèle) :

1. lit le compte « Matomo — admin (matomo.idfluent.com) » dans Vaultwarden ; identifiant et
   mot de passe restent en mémoire, jamais écrits ni affichés ;
2. ouvre une session par le formulaire de connexion, interroge l'API en POST avec
   `force_api_session=1` (aucun jeton durable créé sur le compte), puis ferme la session ;
3. relève `SitesManager.getAllSites`, `MultiSites.getAll` (jour, hier, 7 jours, 7 jours
   d'avant, mois), `VisitsSummary.get` (visiteurs uniques du jour), `VisitsSummary.getVisits`
   (série des 7 jours), `Live.getLastVisitsDetails` (seule l'heure de la dernière visite est
   gardée : ni adresse, ni appareil, ni ville) et `Goals.getGoals` ;
4. chiffre et écrit `matomo/data.json` et `matomo/etat.md.enc` (le même relevé en Markdown,
   lisible avec le code) avec le code des cartes et le sel stable.

En cas d'échec (coffre muet, connexion refusée, API muette, aucun site), il sort en code 2 sans
toucher aux fichiers : le dernier relevé valide reste en place. Aucune écriture dans Matomo.

```sh
python3 matomo/outil/r1_matomo_rapport.py             # relève, chiffre et écrit
python3 matomo/outil/r1_matomo_rapport.py --simuler   # relève, n'écrit rien
python3 matomo/outil/r1_matomo_rapport.py --publier   # écrit, puis commit et push de la branche extraite
```

Option `--sortie CHEMIN` : autre dossier de sortie. Codes de sortie : 0 réussi, 2 échec sans
écriture, 3 écrit mais publication refusée. Aucun cron n'est posé : le relevé se lance à la
main.

## Commandes

- Molette haut / bas : écran précédent / suivant (après le dernier site, retour à l'ensemble).
- Bouton latéral : sur un site, coche / décoche la case ; sur l'ensemble, écran suivant.
- Appui sur la case : coche / décoche le site affiché.
- Appui sur le nom de page (`ensemble` / `site`) : de l'ensemble au premier site, ou retour à
  l'ensemble.
- Appui sur le corps : écran suivant.
- Appui long : retour à l'ensemble.
- Écran de code : chiffres au clavier tactile, molette pour choisir une touche, bouton latéral
  pour valider, `eff.` pour corriger ; clavier de bureau : chiffres, Entrée, Retour arrière.
- Clavier (essai sur bureau) : flèches, Entrée/Espace, Début/Fin, `p` (page), `c` (case),
  `R` (recharger), `L` (appui long).

## Forme

Français normal, avec accents et apostrophes. Taille fixe 240 × 282 px, fond noir, accent
`#FE5000`.

## Versionnage

Mettre la même version dans `creation.json`, `VERSION`, `index.html` (`data-version`),
`app.js` (`VERSION`), ce `README.md` et `CHANGELOG.md`, puis taguer `matomo-v<version>`.
L'historique détaillé est dans `CHANGELOG.md`.
