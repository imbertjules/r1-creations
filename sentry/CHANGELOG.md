# Historique — Sentry

## 1.0.0 — 2026-12-17

- Première version : les projets supervisés dans Sentry (organisation `jular`, région
  `de.sentry.io`), lus dans les entrées `SENTRY_DSN_*` du coffre.
- Écran d'ensemble (projets suivis, état des clés de collecte, ce qui lit les DSN, date de
  création), puis un écran par projet ; les clés refusées viennent en tête.
- État de chaque clé de collecte vérifié par le script de chargement public de Sentry, sans
  envoyer d'événement.
- Comptes d'erreurs (non résolues sur 14 jours, reçues sur 24 heures, dernière erreur) lus par
  l'API de Sentry quand un jeton personnel est au coffre ; sans jeton, la carte n'en affiche
  aucun.
- Case « vu » par projet, gardée localement (`r1.sentry.coches.v1`, clé = identifiant du
  projet).
- Pied orange quand le relevé a plus de 3 heures ou que la carte est hors ligne.
- Générateur `sentry/outil/r1_sentry_rapport.py` : `data.json` et `etat.md.enc` chiffrés avec
  le sel stable `sentry/sel.b64` ; options `--simuler`, `--sortie`, `--publier`.
- Protégée par code (modèle `_template/`) ; QR `qr/sentry.html`, entrée au manifeste
  `creations.json`, page d'accueil et `qr/index.html`.
