# Historique — Matomo

## 1.0.0 — 2026-12-17

- Première version : la fréquentation des sites suivis sur `matomo.idfluent.com`.
- Écran d'ensemble (visites, visiteurs et pages vues du jour, barres des 7 jours, hier,
  7 jours comparés aux 7 d'avant, mois en cours, site en tête), puis un écran par site (même
  lecture, plus l'heure de la dernière visite).
- Case « vu » par site, gardée localement (`r1.matomo.coches.v1`, clé = adresse du site).
- Pied orange quand le relevé a plus de 2 heures ou que la carte est hors ligne ; une ligne
  trop longue perd son complément plutôt que de couper un chiffre.
- Générateur `matomo/outil/r1_matomo_rapport.py` : session Matomo ouverte par le formulaire de
  connexion avec le compte lu dans Vaultwarden, lecture seule de l'API, `data.json` et
  `etat.md.enc` chiffrés avec le sel stable `matomo/sel.b64` ; options `--simuler`,
  `--sortie`, `--publier`.
- Protégée par code (modèle `_template/`) ; QR `qr/matomo.html`, entrée au manifeste
  `creations.json`, page d'accueil et `qr/index.html`.
