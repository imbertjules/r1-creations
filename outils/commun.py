#!/usr/bin/env python3
"""Fonctions communes aux outils de r1-creations.

Manifeste (creations.json), page d'accueil (index.html) et page QR (qr/index.html).
Les creations sont les dossiers qui contiennent creation.json ; les dossiers commencant
par _ ou . sont ignores (_template, _archive).
"""
from __future__ import annotations

import datetime as dt
import html
import json
import os
from pathlib import Path

RACINE = Path(__file__).resolve().parent.parent
BASE_URL = "https://imbertjules.github.io/r1-creations/"
ICONE_DEFAUT = "https://github.com/imbertjules.png"
COULEUR_DEFAUT = "#FE5000"
CHAMPS = ("id", "title", "url", "description", "iconUrl", "themeColor", "version", "date")
ORDRE_CONNU = ["spotify", "ptt", "todo", "ventes"]

# Sentry site 27 (déjà présent dans les pages publiques) — conservé par les générateurs.
SNIPPET_SENTRY = """<script src="https://browser.sentry-cdn.com/11.28.0/bundle.tracing.min.js" crossorigin="anonymous"></script>
<script>
  if (window.Sentry) {
    Sentry.init({
      dsn: "https://87c1b3b004647a4014b5dd5df93f47a6@o4512617199697920.ingest.de.sentry.io/4512630862184528",
      environment: "production",
      release: "r1-creations@2026-12-20",
      tracesSampleRate: 0.1,
      ignoreErrors: ["ResizeObserver loop limit exceeded", "Non-Error promise rejection captured"],
    });
  }
</script>
"""

# Mesure Matomo site 27 (r1-creations) — sans cookie, avant </head> des pages publiques.
SNIPPET_MATOMO = """<!-- Matomo -->
<script>
  var _paq = window._paq = window._paq || [];
  _paq.push(['disableCookies']);
  _paq.push(['trackPageView']);
  _paq.push(['enableLinkTracking']);
  (function() {
    var u = "https://matomo.idfluent.com/";
    _paq.push(['setTrackerUrl', u + 'matomo.php']);
    _paq.push(['setSiteId', '27']);
    var d = document, g = d.createElement('script'), s = d.getElementsByTagName('script')[0];
    g.async = true; g.src = u + 'matomo.js'; s.parentNode.insertBefore(g, s);
  })();
</script>
<!-- End Matomo Code -->
"""


def lire_json(chemin: Path):
    with open(chemin, "r", encoding="utf-8") as f:
        return json.load(f)


def ecrire_atomique(chemin: Path, texte: str) -> None:
    chemin.parent.mkdir(parents=True, exist_ok=True)
    tmp = chemin.with_name(chemin.name + ".tmp")
    with open(tmp, "w", encoding="utf-8", newline="\n") as f:
        f.write(texte)
    os.replace(tmp, chemin)


def est_creation(dossier: Path) -> bool:
    return (
        dossier.is_dir()
        and not dossier.name.startswith(("_", "."))
        and (dossier / "creation.json").is_file()
    )


def valider_creation(c: dict, dossier: Path | None = None) -> list[str]:
    erreurs = []
    for champ in CHAMPS:
        if not isinstance(c.get(champ), str) or not c.get(champ).strip():
            erreurs.append(f"champ manquant ou vide : {champ}")
    if c.get("id") and dossier is not None and c["id"] != dossier.name:
        erreurs.append(f"id {c['id']!r} different du dossier {dossier.name!r}")
    if c.get("url") and not c["url"].startswith(("http://", "https://")):
        erreurs.append("url doit commencer par http:// ou https://")
    if c.get("themeColor") and not (len(c["themeColor"]) == 7 and c["themeColor"].startswith("#")):
        erreurs.append("themeColor attendu au format #RRGGBB")
    if c.get("date"):
        try:
            dt.date.fromisoformat(c["date"])
        except ValueError:
            erreurs.append("date attendue au format AAAA-MM-JJ")
    return erreurs


def charger_manifeste(racine: Path = RACINE) -> list[dict]:
    chemin = racine / "creations.json"
    if not chemin.is_file():
        return []
    try:
        m = lire_json(chemin)
    except Exception:
        return []
    creations = m.get("creations", []) if isinstance(m, dict) else []
    return [c for c in creations if isinstance(c, dict)]


def decouvrir(racine: Path = RACINE) -> list[dict]:
    """Lit tous les dossiers creation.json et garde l ordre du manifeste existant."""
    trouves = {}
    for d in sorted(racine.iterdir(), key=lambda p: p.name):
        if est_creation(d):
            c = lire_json(d / "creation.json")
            c.setdefault("id", d.name)
            trouves[d.name] = c
    ordre = []
    for c in charger_manifeste(racine):
        cid = c.get("id")
        if cid in trouves and cid not in ordre:
            ordre.append(cid)
    for cid in sorted(trouves):
        if cid not in ordre:
            ordre.append(cid)
    # Les quatre historiques en tete, dans leur ordre de publication.
    tete = [cid for cid in ORDRE_CONNU if cid in trouves]
    reste = [cid for cid in ordre if cid not in tete]
    return [trouves[cid] for cid in tete + reste]


def ecrire_manifeste(racine: Path, creations: list[dict]) -> Path:
    m = {
        "baseUrl": BASE_URL,
        "defaultIconUrl": ICONE_DEFAUT,
        "defaultThemeColor": COULEUR_DEFAUT,
        "maj": dt.date.today().isoformat(),
        "creations": creations,
    }
    chemin = racine / "creations.json"
    ecrire_atomique(chemin, json.dumps(m, ensure_ascii=False, indent=2) + "\n")
    return chemin


def _carte_html(c: dict) -> str:
    titre = html.escape(c["title"])
    desc = html.escape(c["description"])
    cid = html.escape(c["id"])
    version = html.escape(c.get("version", ""))
    return (
        f'    <li><a href="./{cid}/">{titre}'
        f'<span>{desc} '
        f'<em>v{version}</em></span></a></li>'
    )


def ecrire_index(racine: Path, creations: list[dict]) -> Path:
    cartes = "\n".join(_carte_html(c) for c in creations)
    contenu = f"""<!DOCTYPE html>
<html lang="fr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Créations r1</title>
<style>
  body{{margin:0;padding:32px;font-family:-apple-system,"Segoe UI",Roboto,Arial,sans-serif;background:#0a0a0c;color:#f2f2f5}}
  h1{{font-size:20px;letter-spacing:.02em;margin:0 0 6px}}
  p.intro{{margin:0 0 18px;color:#9a9aa4;font-size:13px}}
  ul{{list-style:none;padding:0;margin:0;display:grid;gap:12px;max-width:520px}}
  a{{display:block;padding:14px 16px;border-radius:12px;background:#16161c;color:#f2f2f5;text-decoration:none;border:1px solid #26262f}}
  a:hover{{border-color:#3a3a46}}
  span{{display:block;font-size:12px;color:#9a9aa4;margin-top:4px}}
  em{{font-style:normal;color:#6f6f7a}}
  footer{{margin-top:22px;font-size:12px;color:#6f6f7a}}
  footer a{{display:inline;padding:0;background:none;border:0;color:#9a9aa4;text-decoration:underline}}
</style>
{SNIPPET_SENTRY}{SNIPPET_MATOMO}</head>
<body>
  <h1>Créations r1</h1>
  <p class="intro">{len(creations)} créations — applis web plein écran 240 × 282 pour le r1. <a href="./qr/">QR de toutes les cartes</a>.</p>
  <ul>
{cartes}
  </ul>
  <footer>Dépôt : <a href="https://github.com/imbertjules/r1-creations">imbertjules/r1-creations</a> · Modèle : <a href="./_template/">_template/</a></footer>
</body>
</html>
"""
    chemin = racine / "index.html"
    ecrire_atomique(chemin, contenu)
    return chemin


def ecrire_index_qr(racine: Path, creations: list[dict]) -> Path:
    lignes = []
    for c in creations:
        cid = html.escape(c["id"])
        titre = html.escape(c["title"])
        desc = html.escape(c["description"])
        lignes.append(
            f'    <li><a href="./{cid}.html">{titre}<span>{desc}</span></a></li>'
        )
    contenu = f"""<!DOCTYPE html>
<html lang="fr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Créations r1 — QR</title>
<style>
  body{{margin:0;padding:32px;font-family:-apple-system,"Segoe UI",Roboto,Arial,sans-serif;background:#0a0a0c;color:#f2f2f5}}
  h1{{font-size:20px;margin:0 0 18px}}
  ul{{list-style:none;padding:0;margin:0;display:grid;gap:12px;max-width:520px}}
  a{{display:block;padding:14px 16px;border-radius:12px;background:#16161c;color:#f2f2f5;text-decoration:none;border:1px solid #26262f}}
  span{{display:block;font-size:12px;color:#9a9aa4;margin-top:4px}}
</style>
{SNIPPET_SENTRY}{SNIPPET_MATOMO}</head>
<body>
  <h1>Créations r1 — QR plein écran</h1>
  <ul>
{os.linesep.join(lignes)}
  </ul>
</body>
</html>
"""
    chemin = racine / "qr" / "index.html"
    ecrire_atomique(chemin, contenu)
    return chemin
