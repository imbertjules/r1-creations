#!/usr/bin/env python3
"""r1_sentry_rapport.py — construit le fichier de données chiffré de la carte r1 « Sentry ».

Ce que ce script fait, dans cet ordre :

1. **Il lit dans Vaultwarden les projets supervisés** : une entrée `SENTRY_DSN_<PROJET>`
   par projet (dossier « monitoring »). De chaque entrée, il garde ce que dit la note
   (organisation, projet, date de création, ce qui lit le DSN). Le DSN reste en
   mémoire : jamais écrit sur disque, jamais affiché.
2. **Il vérifie que chaque clé de collecte est reconnue par Sentry** en lisant le
   script de chargement public que Sentry sert pour cette clé
   (`js-de.sentry-cdn.com/<clé>.min.js`, ce que charge le navigateur d'un visiteur) :
   script complet = clé active ; script vide « isn't working anymore » = clé refusée
   (projet supprimé ou clé désactivée). Aucun événement n'est envoyé à Sentry.
3. **Il lit les erreurs par l'API de Sentry si un jeton d'API est au coffre** (valeur
   `sntryu_…` dans une entrée dont le nom contient « sentry ») : erreurs non résolues
   vues sur 14 jours et erreurs reçues sur 24 heures, par projet. Sans jeton, ce relevé
   est sauté et la carte n'affiche aucun compte d'erreurs : rien n'est inventé.
4. **Il chiffre et écrit** `data.json` (ce que lit la carte) et `etat.md.enc` (le même
   contenu, lisible par un humain), en AES-256-GCM avec le code des cartes lu dans
   Vaultwarden (sel stable `sentry/sel.b64`). Aucun contenu en clair n'est écrit dans
   le dossier publié.
5. **En cas d'échec** (coffre muet, aucun projet), il sort en code 2 **sans toucher**
   aux fichiers existants : le dernier fichier valide reste en place.

Ce qu'il ne fait pas : aucune écriture dans Sentry, aucun envoi d'événement, aucun
appel au modèle.

Usage :
  r1_sentry_rapport.py                     # relève, chiffre et écrit data.json + etat.md.enc
  r1_sentry_rapport.py --simuler           # relève, n'écrit rien, affiche le résumé
  r1_sentry_rapport.py --publier           # écrit, puis commit et push sur la branche extraite
  r1_sentry_rapport.py --sortie /chemin    # autre dossier de sortie (défaut : sentry/ du dépôt)

Essais seulement : R1_SENTRY_JETON (jeton d'API à la place du coffre) et R1_SENTRY_API
(adresse de l'API, par exemple un faux serveur local).

Codes de sortie : 0 réussi ; 2 échec propre, rien n'a été écrit ; 3 écrit, publication refusée.
"""
from __future__ import annotations

import argparse
import concurrent.futures
import datetime as dt
import importlib
import json
import os
import re
import subprocess
import sys
import tempfile
import time
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
from collections import Counter
from pathlib import Path
from zoneinfo import ZoneInfo

ICI = Path(__file__).resolve()
if ICI.parent.name == "outil" and (ICI.parent.parent / "creation.json").is_file():
    DEFAUT_SORTIE = ICI.parent.parent
else:
    DEFAUT_SORTIE = Path("/opt/data/workspace/r1-creations/sentry")
COPIE_SERVICE = Path("/opt/data/workspace/r1-creations")
CARTE = "sentry"

PREFIXE_ENTREES = "SENTRY_DSN_"
AGENT = "r1-creations/sentry (relevé de la carte Sentry)"
PARIS = ZoneInfo("Europe/Paris")
SEUIL_ANCIENNETE_MIN = 180  # au-delà, le pied de la carte passe en accent
JOURS_NON_RESOLUES = 14
PAGES_API_MAX = 5  # 100 erreurs par page

RE_DSN = re.compile(r"^https://(?P<cle>[0-9a-f]{32})@o(?P<org>\d+)\.ingest\."
                    r"(?:(?P<region>[a-z]{2})\.)?sentry\.io/(?P<projet>\d+)$")
RE_NOTE_ORG = re.compile(r"organisation\s+([A-Za-z0-9_.-]+)")
RE_NOTE_PROJET = re.compile(r"projet\s+([A-Za-z0-9_.-]+)")
RE_NOTE_CREE = re.compile(r"créé le (\d{2})/(\d{2})/(\d{4})")
RE_NOTE_LU = re.compile(r"lu par (.+?)\.?\s*$")
RE_LIEN_SUIVANT = re.compile(r'rel="next";\s*results="true";\s*cursor="([^"]+)"')
RE_COURRIEL = re.compile(r"[\w.+-]+@[\w-]+\.[\w.-]+")
RE_LONG = re.compile(r"[A-Za-z0-9+/_=-]{24,}")

CDN = {"de": "js-de.sentry-cdn.com"}
CDN_DEFAUT = "js.sentry-cdn.com"
API = {"de": "https://de.sentry.io/api/0/"}
API_DEFAUT = "https://sentry.io/api/0/"
# Ce que sert Sentry à la place du script de chargement quand la clé n'existe plus.
TEXTE_CLE_REFUSEE = "isn't working anymore"

LECTURES = {
    "deploiement": "déploiement",
    "build": "build",
    "ios": "compilation iOS",
    "autre": "autre",
}
# Noms d'affichage : celui du site dans Matomo quand il existe, sinon le projet en
# français normal (accents, sigles).
NOMS = {
    "chambrevuemer": "Chambre Vue Mer",
    "labess": "La Bess",
    "prepa-aide-soignant": "Prépa aide-soignant",
}
MOTS = {
    "api": "API", "ia": "IA", "idel": "IDEL", "idfluent": "IDfluent",
    "indemnites": "indemnités", "tournees": "tournées", "soiree": "soirée",
    "electorale": "électorale", "saisonniere": "saisonnière", "prepa": "prépa",
}

PAGES_DATA = os.environ.get(
    "R1_SENTRY_PAGES_DATA", "https://imbertjules.github.io/r1-creations/sentry/data.json")
ATTENTE_PAGES = int(os.environ.get("R1_SENTRY_ATTENTE_PAGES", "180"))


class Echec(RuntimeError):
    """Échec propre : rien n'est écrit, le dernier fichier valide reste."""


# --- outils du dépôt ---------------------------------------------------------

def _module(nom: str):
    """Importe `outils/<nom>.py` (dépôt de la carte ou copie de service), sans dépendre du cwd."""
    for dossier in (ICI.parents[2] / "outils", COPIE_SERVICE / "outils"):
        if (dossier / f"{nom}.py").is_file():
            if str(dossier) not in sys.path:
                sys.path.insert(0, str(dossier))
            return importlib.import_module(nom)
    raise Echec(f"module outils/{nom}.py introuvable")


def ecrire_atomique(chemin: Path, contenu: str) -> None:
    chemin.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=str(chemin.parent), prefix=chemin.name, suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as f:
            f.write(contenu)
        os.replace(tmp, chemin)
    except Exception:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


def _entier(v) -> int:
    try:
        return int(v)
    except (TypeError, ValueError):
        return 0


def nom_lisible(slug: str) -> str:
    if slug in NOMS:
        return NOMS[slug]
    mots = [MOTS.get(m, m) for m in re.split(r"[-_]+", slug.lower()) if m]
    if not mots:
        return slug
    if mots[0] == mots[0].lower():
        mots[0] = mots[0][:1].upper() + mots[0][1:]
    return " ".join(mots)


def genre_lecture(lu_par: str) -> str:
    t = lu_par.lower()
    if "ios" in t:
        return "ios"
    if "build" in t:
        return "build"
    if "déploiement" in t or "deploiement" in t:
        return "deploiement"
    return "autre"


def masquer(texte) -> str:
    """Titre d'erreur sur une ligne, sans courriel ni suite assez longue pour être un secret."""
    t = " ".join(str(texte or "").split())[:160]
    return RE_LONG.sub("…", RE_COURRIEL.sub("(courriel)", t))


def _tri(texte: str) -> str:
    return "".join(c for c in unicodedata.normalize("NFD", texte.lower())
                   if unicodedata.category(c) != "Mn")


# --- coffre ------------------------------------------------------------------

def lire_coffre(coffre) -> tuple[list[dict], list[dict], str | None]:
    """Projets (sans secret), données de vérification gardées en mémoire, jeton d'API éventuel."""
    projets, internes, jeton = [], [], None
    for it in coffre.tout():
        nom_entree = str(it.get("name") or "")
        if not nom_entree.startswith(PREFIXE_ENTREES):
            if jeton is None and "sentry" in nom_entree.lower():
                valeurs = [(it.get("login") or {}).get("password")]
                valeurs += [f.get("value") for f in it.get("fields") or []]
                for v in valeurs:
                    if isinstance(v, str) and v.strip().startswith("sntryu_"):
                        jeton = v.strip()
                        break
            continue
        note = " ".join(str(it.get("notes") or "").split())
        valeur = str(coffre.champ(it, "DSN") or (it.get("login") or {}).get("password") or "").strip()
        m = RE_DSN.match(valeur)
        mp, mo, mc, ml = (RE_NOTE_PROJET.search(note), RE_NOTE_ORG.search(note),
                          RE_NOTE_CREE.search(note), RE_NOTE_LU.search(note))
        slug = mp.group(1) if mp else nom_entree[len(PREFIXE_ENTREES):].lower().replace("_", "-")
        lu_par = ml.group(1) if ml else ""
        projets.append({
            "slug": slug,
            "nom": nom_lisible(slug),
            "organisation": mo.group(1) if mo else "",
            "cree": f"{mc.group(3)}-{mc.group(2)}-{mc.group(1)}" if mc else "",
            "lu_par": lu_par,
            "lecture": genre_lecture(lu_par),
            "cle": "active" if m else "absente",
            "erreurs": None,
        })
        internes.append({"cle": m.group("cle"), "projet": m.group("projet"),
                         "region": m.group("region") or ""} if m else None)
    return projets, internes, jeton


# --- clés de collecte --------------------------------------------------------

def verifier_cle(interne: dict | None) -> str:
    """État de la clé d'après le script de chargement public de Sentry (aucun envoi)."""
    if not interne:
        return "absente"
    url = f"https://{CDN.get(interne['region'], CDN_DEFAUT)}/{interne['cle']}.min.js"
    req = urllib.request.Request(url, headers={"User-Agent": AGENT})
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            corps = r.read(500_000).decode("utf-8", "replace")
    except (urllib.error.URLError, OSError, ValueError):
        return "injoignable"  # l'adresse porte la clé : elle n'entre dans aucun message
    if '"dsn"' in corps and interne["projet"] in corps:
        return "active"
    if TEXTE_CLE_REFUSEE in corps:
        return "refusee"
    return "inconnue"


# --- erreurs, par l'API (seulement avec un jeton) ----------------------------

class Api:
    def __init__(self, base: str, jeton: str):
        self.base = base if base.endswith("/") else base + "/"
        self.jeton = jeton
        self.lectures = 0

    def lire(self, chemin: str, params: dict) -> tuple[object, str]:
        req = urllib.request.Request(
            self.base + chemin + "?" + urllib.parse.urlencode(params),
            headers={"Authorization": "Bearer " + self.jeton, "User-Agent": AGENT,
                     "Accept": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=60) as r:
                corps, lien = r.read().decode("utf-8"), r.headers.get("Link") or ""
        except urllib.error.HTTPError as e:
            raise Echec(f"API Sentry : HTTP {e.code} sur {chemin}") from None
        except (urllib.error.URLError, OSError, ValueError) as e:
            raise Echec(f"API Sentry injoignable ({type(e).__name__})") from None
        self.lectures += 1
        try:
            return json.loads(corps), lien
        except ValueError:
            raise Echec(f"réponse illisible de l'API Sentry ({chemin})") from None


def erreurs_par_projet(api: Api, org: str) -> dict[str, dict]:
    """Par numéro de projet : erreurs non résolues (14 jours) et erreurs reçues (24 heures)."""
    par_projet: dict[str, dict] = {}

    def projet(pid: str) -> dict:
        return par_projet.setdefault(pid, {"non_resolues": 0, "recues_24h": 0, "derniere": None})

    curseur = ""
    for _ in range(PAGES_API_MAX):
        params = {"project": "-1", "query": "is:unresolved", "statsPeriod": f"{JOURS_NON_RESOLUES}d",
                  "limit": "100", "sort": "date"}
        if curseur:
            params["cursor"] = curseur
        lot, lien = api.lire(f"organizations/{org}/issues/", params)
        if not isinstance(lot, list):
            raise Echec("réponse inattendue de l'API Sentry (issues)")
        for issue in lot:
            pid = str((issue.get("project") or {}).get("id") or "") if isinstance(issue, dict) else ""
            if not pid:
                continue
            p = projet(pid)
            p["non_resolues"] += 1
            if p["derniere"] is None:  # tri par dernière apparition : la première est la plus récente
                p["derniere"] = {
                    "titre": masquer(issue.get("title")),
                    "niveau": str(issue.get("level") or ""),
                    "vue": str(issue.get("lastSeen") or ""),
                    "nombre": _entier(issue.get("count")),
                }
        m = RE_LIEN_SUIVANT.search(lien)
        if not m:
            break
        curseur = m.group(1)

    stats, _ = api.lire(f"organizations/{org}/stats_v2/", {
        "field": "sum(quantity)", "groupBy": "project", "category": "error",
        "outcome": "accepted", "statsPeriod": "24h", "interval": "1h"})
    for g in (stats.get("groups") if isinstance(stats, dict) else None) or []:
        pid = str((g.get("by") or {}).get("project") or "")
        if pid:
            projet(pid)["recues_24h"] = _entier((g.get("totals") or {}).get("sum(quantity)"))
    return par_projet


# --- relevé ------------------------------------------------------------------

def relever(coffre) -> dict:
    debut = time.monotonic()
    projets, internes, jeton = lire_coffre(coffre)
    if not projets:
        raise Echec(f"aucune entrée {PREFIXE_ENTREES}* dans le coffre")
    jeton = os.environ.get("R1_SENTRY_JETON") or jeton

    with concurrent.futures.ThreadPoolExecutor(max_workers=5) as ex:
        etats = list(ex.map(verifier_cle, internes))
    for p, etat in zip(projets, etats):
        p["cle"] = etat

    orgs = Counter(p["organisation"] for p in projets if p["organisation"])
    org = orgs.most_common(1)[0][0] if orgs else ""
    regions = Counter(i["region"] for i in internes if i)
    region = regions.most_common(1)[0][0] if regions else ""

    erreurs_lues, motif, lectures_api = False, "aucun jeton d'API Sentry au coffre", 0
    if jeton and org:
        api = Api(os.environ.get("R1_SENTRY_API") or API.get(region, API_DEFAUT), jeton)
        try:
            par_projet = erreurs_par_projet(api, org)
            vide = {"non_resolues": 0, "recues_24h": 0, "derniere": None}
            for p, i in zip(projets, internes):
                p["erreurs"] = dict(par_projet.get(i["projet"], vide)) if i else None
            erreurs_lues, motif = True, ""
        except Echec as e:
            motif = str(e)
        lectures_api = api.lectures
    elif jeton:
        motif = "organisation absente des notes du coffre"
    del jeton, internes

    ordre = {"refusee": 0, "absente": 1, "injoignable": 2, "inconnue": 2, "active": 3}
    projets.sort(key=lambda p: (ordre.get(p["cle"], 2),
                                -((p["erreurs"] or {}).get("non_resolues") or 0),
                                -((p["erreurs"] or {}).get("recues_24h") or 0),
                                _tri(p["nom"])))
    for p in projets:
        del p["organisation"]

    def somme(champ: str):
        return sum((p["erreurs"] or {}).get(champ) or 0 for p in projets) if erreurs_lues else None

    lectures = Counter(p["lecture"] for p in projets)
    return {
        "v": 1,
        "maj": dt.datetime.now(PARIS).replace(microsecond=0).isoformat(),
        "organisation": org,
        "hote": f"{region}.sentry.io" if region else "sentry.io",
        "erreurs_lues": erreurs_lues,
        "totaux": {
            "projets": len(projets),
            "actives": sum(p["cle"] == "active" for p in projets),
            "refusees": sum(p["cle"] == "refusee" for p in projets),
            "non_verifiees": sum(p["cle"] not in ("active", "refusee") for p in projets),
            "lectures": {k: lectures[k] for k in LECTURES if lectures[k]},
            "non_resolues": somme("non_resolues"),
            "recues_24h": somme("recues_24h"),
            "touches": (sum(1 for p in projets if (p["erreurs"] or {}).get("non_resolues"))
                        if erreurs_lues else None),
        },
        "projets": projets,
        "source": {
            "entrees": len(projets),
            "verifications": len(projets),
            "lectures_api": lectures_api,
            "erreurs": motif,
            "duree_s": round(time.monotonic() - debut, 1),
        },
        "seuil_anciennete_min": SEUIL_ANCIENNETE_MIN,
    }


ETATS_CLE = {"active": "active", "refusee": "refusée", "absente": "sans DSN",
             "injoignable": "non vérifiée", "inconnue": "non vérifiée"}


def accord(n: int, un: str, plusieurs: str) -> str:
    return f"{n} {un if n < 2 else plusieurs}"


def _cles(t: dict) -> str:
    return (f"{accord(t['actives'], 'active', 'actives')}, {accord(t['refusees'], 'refusée', 'refusées')}, "
            f"{accord(t['non_verifiees'], 'non vérifiée', 'non vérifiées')}")


def etat_markdown(d: dict) -> str:
    t = d["totaux"]
    lu = ", ".join(f"{LECTURES[k]} ({n})" for k, n in t["lectures"].items())
    l = ["# Projets suivis dans Sentry — carte r1 « Sentry »\n",
         f"Écrit le {d['maj'][:16].replace('T', ' ')} (heure de Paris). Organisation "
         f"{d['organisation'] or '?'}, région {d['hote']}.\n",
         "## Vue d'ensemble\n",
         f"- {accord(t['projets'], 'projet suivi', 'projets suivis')} "
         f"(entrées `{PREFIXE_ENTREES}*` du coffre).",
         f"- Clés de collecte : {_cles(t)}.",
         f"- DSN lu par : {lu}."]
    if d["erreurs_lues"]:
        l.append(f"- Erreurs : {accord(t['non_resolues'], 'non résolue', 'non résolues')} vues sur "
                 f"{JOURS_NON_RESOLUES} jours, {accord(t['recues_24h'], 'reçue', 'reçues')} sur 24 heures, "
                 f"{accord(t['touches'], 'projet touché', 'projets touchés')}.\n")
    else:
        l.append(f"- Erreurs : non lues ({d['source']['erreurs']}).\n")
    l += ["## Par projet\n",
          "| Projet | Identifiant | Clé | DSN lu par | Créé le | Non résolues | Reçues 24 h |",
          "|---|---|---|---|---|---:|---:|"]
    for p in d["projets"]:
        e = p["erreurs"] or {}
        l.append(f"| {p['nom']} | `{p['slug']}` | {ETATS_CLE.get(p['cle'], p['cle'])} | {p['lu_par'] or '—'} "
                 f"| {p['cree'] or '—'} | {e.get('non_resolues', '—')} | {e.get('recues_24h', '—')} |")
    l += ["", "## D'où vient chaque chiffre\n",
          f"- Projets : entrées `{PREFIXE_ENTREES}*` de Vaultwarden (dossier « monitoring ») ; la note "
          "de chaque entrée donne l'organisation, le projet, la date de création et ce qui lit le DSN.",
          "- Clé de collecte : script de chargement public que Sentry sert pour la clé "
          "(`js-de.sentry-cdn.com`). Script complet : clé active ; script vide « isn't working "
          "anymore » : clé refusée. Aucun événement n'est envoyé.",
          f"- Erreurs : API Sentry (`issues` non résolues sur {JOURS_NON_RESOLUES} jours, `stats_v2` "
          "erreurs acceptées sur 24 heures), seulement avec un jeton d'API au coffre.\n"]
    return "\n".join(l) + "\n"


def resume(d: dict) -> str:
    t = d["totaux"]
    erreurs = (f"{accord(t['non_resolues'], 'erreur non résolue', 'erreurs non résolues')}, "
               f"{accord(t['recues_24h'], 'reçue', 'reçues')} sur 24 h"
               if d["erreurs_lues"] else f"erreurs non lues ({d['source']['erreurs']})")
    return (f"{accord(t['projets'], 'projet', 'projets')} ({d['organisation']}, {d['hote']}), "
            f"clés : {_cles(t)} ; {erreurs}")


# --- publication -------------------------------------------------------------

def _pages_servi(donnees: bytes) -> tuple[bool, str]:
    """Attend que GitHub Pages serve exactement `donnees` (cache contourné)."""
    debut = time.monotonic()
    attendu = json.loads(donnees.decode("utf-8")).get("iv")
    dernier = "aucune réponse"
    while True:
        url = PAGES_DATA + "?cb=" + str(int(time.time() * 1000))
        try:
            req = urllib.request.Request(url, headers={"Cache-Control": "no-cache"})
            with urllib.request.urlopen(req, timeout=20) as r:
                corps = r.read()
            if corps == donnees:
                return True, f"iv {attendu}"
            try:
                publie = json.loads(corps.decode("utf-8"))
                dernier = f"iv servi {publie.get('iv')} au lieu de {attendu}"
            except ValueError:
                dernier = f"contenu différent ({len(corps)} octets)"
        except Exception as e:  # noqa: BLE001
            dernier = f"{type(e).__name__} : {e}"
        if time.monotonic() - debut >= ATTENTE_PAGES:
            return False, dernier
        time.sleep(5)


def publier(sortie: Path, quand: str) -> None:
    """Commite les données de la carte et pousse **la branche extraite**, jamais une autre.

    Sur `main`, c'est le flux de service : mise à jour puis attente de GitHub Pages.
    Sur une branche de travail, un simple envoi en avance rapide, sans attente.
    """
    r = subprocess.run(["git", "-C", str(sortie), "rev-parse", "--show-toplevel"],
                       capture_output=True, text=True, timeout=120)
    if r.returncode != 0 or not r.stdout.strip():
        raise Echec(f"{sortie} n'est pas dans un dépôt Git : rien n'a été poussé")
    racine = Path(r.stdout.strip())

    def git(*a: str) -> subprocess.CompletedProcess:
        return subprocess.run(["git", "-C", str(racine), *a], capture_output=True, text=True, timeout=120)

    def detail(r: subprocess.CompletedProcess) -> str:
        return " ".join((r.stderr or r.stdout or "").split())[:240]

    branche = git("rev-parse", "--abbrev-ref", "HEAD").stdout.strip()
    if not branche or branche == "HEAD":
        raise Echec("aucune branche extraite : rien n'a été poussé")
    fichiers = [f"{CARTE}/{n}" for n in ("data.json", "etat.md.enc", "sel.b64") if (sortie / n).is_file()]
    r = git("add", "--", *fichiers)
    if r.returncode != 0:
        raise Echec("git add refusé : " + detail(r))
    r = git("diff", "--cached", "--quiet")
    if r.returncode == 0:
        print("relevé inchangé : rien à committer")
        return
    r = git("commit", "-m", f"{CARTE}: relevé du {quand}")
    if r.returncode != 0:
        raise Echec("commit refusé : " + detail(r))
    if branche == "main":
        r = git("pull", "--rebase", "origin", "main")
        if r.returncode != 0:
            git("rebase", "--abort")
            raise Echec("pull --rebase refusé : " + detail(r))
    r = git("push", "origin", f"HEAD:refs/heads/{branche}")
    if r.returncode != 0:
        raise Echec("push refusé : " + detail(r))
    tete = git("rev-parse", "HEAD").stdout.strip()
    dist = git("ls-remote", "origin", f"refs/heads/{branche}").stdout.split()
    if not dist or dist[0] != tete:
        raise Echec(f"origin/{branche} ne porte pas le commit poussé {tete[:7]}")
    print(f"poussé : {tete[:7]} sur origin/{branche}")
    if branche != "main":
        return
    ok, motif = _pages_servi((sortie / "data.json").read_bytes())
    if not ok:
        raise Echec(f"GitHub Pages n'a pas servi le nouveau data.json en {ATTENTE_PAGES} s ({motif})")
    print(f"servi par GitHub Pages : data.json identique ({motif})")


# --- entrée ------------------------------------------------------------------

def main() -> int:
    ap = argparse.ArgumentParser(description="Relevé Sentry chiffré pour la carte r1")
    ap.add_argument("--sortie", default=str(DEFAUT_SORTIE), help="dossier de data.json et etat.md.enc")
    ap.add_argument("--simuler", action="store_true", help="relève sans rien écrire")
    ap.add_argument("--publier", action="store_true", help="commit et push après écriture")
    a = ap.parse_args()

    try:
        d = relever(_module("coffre"))
    except (Echec, RuntimeError) as e:
        print(f"échec : {e}", file=sys.stderr)
        print("rien n'a été écrit, le dernier fichier valide reste en place", file=sys.stderr)
        return 2

    print(resume(d) + f" — {accord(d['source']['verifications'], 'vérification', 'vérifications')} de clé, "
          f"{accord(d['source']['lectures_api'], 'lecture', 'lectures')} d'API en {d['source']['duree_s']} s")
    if a.simuler:
        print("simulation : rien n'a été écrit")
        return 0

    try:
        ch = _module("chiffrement")
        code = ch.code_des_cartes()
    except Exception as e:  # coffre indisponible ou verrouillé
        print(f"échec : code des cartes indisponible ({e})", file=sys.stderr)
        print("rien n'a été écrit, le dernier fichier valide reste en place", file=sys.stderr)
        return 2

    sortie = Path(a.sortie)
    sel = ch.sel_de_carte(sortie)  # sel stable : la clé mémorisée sur le r1 reste valable
    ecrire_atomique(sortie / "data.json", ch.chiffrer_json(d, code, sel=sel))
    ecrire_atomique(sortie / "etat.md.enc", ch.chiffrer_texte(etat_markdown(d), code, sel=sel))
    print(f"écrit : {sortie / 'data.json'} et {sortie / 'etat.md.enc'} (chiffrés)")
    if a.publier:
        try:
            publier(sortie, d["maj"][:16].replace("T", " "))
        except Echec as e:
            print(f"publication incomplète : {e}", file=sys.stderr)
            return 3
    return 0


if __name__ == "__main__":
    sys.exit(main())
