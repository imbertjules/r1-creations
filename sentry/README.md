# Sentry — création r1

- **Version :** 1.0.0
- **Date :** 2026-12-18
- **Adresse :** https://imbertjules.github.io/r1-creations/sentry/
- **Source :** `sentry/index.html`, `sentry/style.css`, `sentry/app.js`, `sentry/chiffrement.js`, `sentry/verrou.js`, `sentry/verrou.css`, `sentry/data.json`, `sentry/etat.md.enc`, `sentry/sel.b64`, `sentry/outil/r1_sentry_rapport.py`, `sentry/creation.json`, `sentry/VERSION`
- **QR :** `qr/sentry.html` (page plein écran) — contenu JSON dans `qr/sentry.json`

## Ce que fait la carte

Les projets supervisés dans Sentry (organisation `jular`, région `de.sentry.io`), relevés sur
le fix.

- **Écran 1, ensemble** : nombre de projets suivis et état des clés de collecte (toutes
  actives en vert, sinon le nombre de clés refusées en orange) ; puis ce qui lit le DSN des
  projets (environnement de déploiement, build de l'application, compilation iOS) et leur date
  de création.
- **Un écran par projet** : identifiant Sentry, nom, état de la clé de collecte, ce qui lit
  son DSN et sa date de création. Les projets dont la clé est refusée ou non vérifiée viennent
  d'abord, puis ceux qui ont le plus d'erreurs, puis l'ordre alphabétique.

**Erreurs.** Quand le relevé a pu lire l'API de Sentry, l'ensemble montre les erreurs non
résolues vues sur 14 jours, les erreurs reçues sur 24 heures et le nombre de projets touchés ;
chaque projet montre ses erreurs non résolues, celles reçues sur 24 heures, l'heure de la
dernière et son titre. Sans jeton d'API au coffre, ces lignes n'apparaissent pas : la carte
n'affiche aucun compte d'erreurs qu'elle n'a pas lu.

Le pied donne l'heure du relevé. Il passe en orange avec « ancien » quand le relevé a plus de
3 heures, et avec « hors ligne » quand la carte relit la dernière enveloppe gardée. Une ligne
trop longue perd son complément plutôt que de couper un chiffre.

Une **case à cocher** dans l'entête marque le projet affiché (« à voir » / « vu ») : appui sur
la case, bouton latéral ou touche `c`. L'état est gardé localement dans `creationStorage`
(repli `localStorage`) sous `r1.sentry.coches.v1`, encodé en base 64 ; la clé d'un projet est
son identifiant Sentry. Il n'est jamais écrit dans `data.json` et ne quitte pas l'appareil.

## Protection par code

`sentry/data.json` est une enveloppe **AES-256-GCM** (PBKDF2-HMAC-SHA256, 150 000 itérations,
sel stable `sentry/sel.b64`). Le code est demandé au premier affichage, sur l'écran de verrou
240 × 282 commun aux cartes protégées (clavier tactile, molette et bouton latéral, clavier de
bureau). La clé dérivée est gardée dans `window.creationStorage.secure` si présent, sinon
`.plain` (repli `localStorage`), sous `r1.sentry.cle.v1` ; le code n'est jamais stocké. La
dernière enveloppe chiffrée est gardée pour le hors ligne. Le code des cartes est dans
Vaultwarden (entrée « r1-creations — code des cartes ») et n'est jamais écrit dans ce dépôt.

## Source des données

`sentry/outil/r1_sentry_rapport.py` (Python ; `cryptography` pour le chiffrement ; aucun appel
au modèle) :

1. lit dans Vaultwarden les entrées `SENTRY_DSN_<PROJET>` (dossier « monitoring »), une par
   projet supervisé. De la note de chaque entrée, il garde l'organisation, le projet, la date
   de création et ce qui lit le DSN ; le DSN lui-même reste en mémoire, jamais écrit ni
   affiché ;
2. vérifie chaque clé de collecte en lisant le script de chargement public que Sentry sert
   pour elle (`https://js-de.sentry-cdn.com/<clé>.min.js`, ce que charge le navigateur d'un
   visiteur) : script complet, clé active ; script vide « isn't working anymore », clé refusée
   (projet supprimé ou clé désactivée). Aucun événement n'est envoyé à Sentry ;
3. si un jeton d'API personnel (`sntryu_…`) est au coffre, dans une entrée dont le nom contient
   « sentry », lit `organizations/<org>/issues/` (non résolues, 14 jours, 5 pages de 100 au
   plus) et `organizations/<org>/stats_v2/` (erreurs acceptées sur 24 heures, par projet).
   Sans jeton, cette étape est sautée ;
4. chiffre et écrit `sentry/data.json` et `sentry/etat.md.enc` (le même relevé en Markdown,
   lisible avec le code) avec le code des cartes et le sel stable.

Pour afficher les erreurs, il faut un jeton personnel Sentry en lecture (`org:read`,
`project:read`, `event:read`) enregistré au coffre comme ci-dessus : le relevé suivant le
prend sans autre changement. En cas d'échec (coffre muet, aucun projet), le générateur sort en
code 2 sans toucher aux fichiers : le dernier relevé valide reste en place. Aucune écriture
dans Sentry.

```sh
python3 sentry/outil/r1_sentry_rapport.py             # relève, chiffre et écrit
python3 sentry/outil/r1_sentry_rapport.py --simuler   # relève, n'écrit rien
python3 sentry/outil/r1_sentry_rapport.py --publier   # écrit, puis commit et push de la branche extraite
```

Option `--sortie CHEMIN` : autre dossier de sortie. Variables réservées aux essais :
`R1_SENTRY_JETON` (jeton à la place du coffre) et `R1_SENTRY_API` (adresse de l'API, par
exemple un faux serveur local). Codes de sortie : 0 réussi, 2 échec sans écriture, 3 écrit mais
publication refusée. Aucun cron n'est posé : le relevé se lance à la main.

## Commandes

- Molette haut / bas : écran précédent / suivant (après le dernier projet, retour à
  l'ensemble).
- Bouton latéral : sur un projet, coche / décoche la case ; sur l'ensemble, écran suivant.
- Appui sur la case : coche / décoche le projet affiché.
- Appui sur le nom de page (`ensemble` / `projet`) : de l'ensemble au premier projet, ou retour
  à l'ensemble.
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
`app.js` (`VERSION`), ce `README.md` et `CHANGELOG.md`, puis taguer `sentry-v<version>`.
L'historique détaillé est dans `CHANGELOG.md`.
