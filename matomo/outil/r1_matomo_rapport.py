#!/usr/bin/env python3
"""r1_matomo_rapport.py — construit le fichier de données chiffré de la carte r1 « Matomo ».

Ce que ce script fait, dans cet ordre :

1. **Il lit le compte Matomo dans Vaultwarden** (entrée « Matomo — admin
   (matomo.idfluent.com) »). Le nom d'utilisateur et le mot de passe restent en
   mémoire : jamais écrits sur disque, jamais affichés.
2. **Il ouvre une session Matomo par le formulaire de connexion**, comme un
   navigateur : page de connexion (jeton de formulaire), envoi, puis appels
   d'API en POST avec `force_api_session=1`, comme le fait l'interface. Aucun
   jeton durable n'est créé sur le compte ; la session est fermée à la fin.
3. **Il relève** les sites suivis et leur fréquentation : aujourd'hui, hier, les
   7 derniers jours, les 7 jours d'avant, le mois en cours, la série des 7
   derniers jours et l'heure de la dernière visite. Des visites elles-mêmes, il
   ne garde que l'heure de la dernière : ni adresse, ni appareil, ni ville.
4. **Il chiffre et écrit** `data.json` (ce que lit la carte) et `etat.md.enc`
   (le même contenu, lisible par un humain), en AES-256-GCM avec le code des
   cartes lu dans Vaultwarden (sel stable `matomo/sel.b64`). Aucun contenu en
   clair n'est écrit dans le dossier publié.
5. **En cas d'échec** (coffre muet, connexion refusée, API muette, aucun site),
   il sort en code 2 **sans toucher** aux fichiers existants : le dernier
   fichier valide reste en place.

Ce qu'il ne fait pas : aucune écriture dans Matomo (ni objectif, ni
utilisateur, ni jeton), aucun envoi, aucun appel au modèle.

Usage :
  r1_matomo_rapport.py                     # relève, chiffre et écrit data.json + etat.md.enc
  r1_matomo_rapport.py --simuler           # relève, n'écrit rien, affiche le résumé
  r1_matomo_rapport.py --publier           # écrit, puis commit et push sur la branche extraite
  r1_matomo_rapport.py --sortie /chemin    # autre dossier de sortie (défaut : matomo/ du dépôt)

Codes de sortie : 0 réussi ; 2 échec propre, rien n'a été écrit ; 3 écrit, publication refusée.
"""
from __future__ import annotations

import argparse
import datetime as dt
import http.cookiejar
import importlib
import json
import os
import re
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from zoneinfo import ZoneInfo

ICI = Path(__file__).resolve()
if ICI.parent.name == "outil" and (ICI.parent.parent / "creation.json").is_file():
    DEFAUT_SORTIE = ICI.parent.parent
else:
    DEFAUT_SORTIE = Path("/opt/data/workspace/r1-creations/matomo")
COPIE_SERVICE = Path("/opt/data/workspace/r1-creations")
CARTE = "matomo"

MATOMO_ADRESSE = os.environ.get("R1_MATOMO_ADRESSE", "https://matomo.idfluent.com")
ENTREE_COFFRE = "Matomo — admin (matomo.idfluent.com)"
AGENT = "r1-creations/matomo (relevé de la carte Matomo)"
PARIS = ZoneInfo("Europe/Paris")
SEUIL_ANCIENNETE_MIN = 120  # au-delà, le pied de la carte passe en accent
MOIS_FR = ("janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août",
           "septembre", "octobre", "novembre", "décembre")

RE_JETON_FORMULAIRE = re.compile(r'name="form_nonce"[^>]*value="([^"]+)"')
# Après la connexion, l'interface porte à la place du jeton une valeur de 32 signes,
# qu'elle renvoie avec force_api_session=1 : la session fait le reste.
RE_JETON_PAGE = re.compile(r'piwik\.token_auth = "([A-Za-z0-9]{32})"')

PAGES_DATA = os.environ.get(
    "R1_MATOMO_PAGES_DATA", "https://imbertjules.github.io/r1-creations/matomo/data.json")
ATTENTE_PAGES = int(os.environ.get("R1_MATOMO_ATTENTE_PAGES", "180"))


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


# --- session Matomo ----------------------------------------------------------

class Matomo:
    """Une session Matomo ouverte par le formulaire de connexion."""

    def __init__(self, adresse: str):
        self.base = adresse if adresse.endswith("/") else adresse + "/"
        self.jar = http.cookiejar.CookieJar()
        self.opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(self.jar))
        self.opener.addheaders = [("User-Agent", AGENT), ("Accept-Language", "fr")]
        self.reponse = None  # valeur renvoyée par l'interface à la place du jeton
        self.lectures = 0

    def _ouvrir(self, url: str, data: bytes | None = None, delai: int = 40) -> str:
        chemin = urllib.parse.urlsplit(url).path
        try:
            with self.opener.open(urllib.request.Request(url, data=data), timeout=delai) as r:
                return r.read().decode("utf-8", "replace")
        except urllib.error.HTTPError as e:
            raise Echec(f"Matomo a répondu HTTP {e.code} ({chemin})") from None
        except (urllib.error.URLError, OSError, ValueError) as e:
            raise Echec(f"Matomo injoignable ({type(e).__name__})") from None

    def connecter(self, utilisateur: str, mot_de_passe: str) -> None:
        page = self._ouvrir(self.base)
        m = RE_JETON_FORMULAIRE.search(page)
        if not m:
            raise Echec("formulaire de connexion Matomo introuvable")
        formulaire = urllib.parse.urlencode({
            "form_login": utilisateur,
            "form_password": mot_de_passe,
            "form_redirect": "?module=CoreHome&action=index",
            "form_nonce": m.group(1),
        }).encode("utf-8")
        page = self._ouvrir(self.base + "index.php?module=Login", formulaire)
        m = RE_JETON_PAGE.search(page)
        if not m:
            raise Echec("connexion Matomo refusée (mot de passe, double authentification "
                        "ou adresse bloquée après trop d'essais)")
        self.reponse = m.group(1)

    def api(self, methode: str, **params):
        """Un appel d'API, en POST avec la session, comme l'interface de Matomo."""
        query = {"module": "API", "method": methode, "format": "JSON"}
        query.update({k: str(v) for k, v in params.items()})
        corps = urllib.parse.urlencode({"token_auth": self.reponse, "force_api_session": "1"})
        texte = self._ouvrir(self.base + "index.php?" + urllib.parse.urlencode(query),
                             corps.encode("utf-8"), delai=90)
        self.lectures += 1
        try:
            reponse = json.loads(texte)
        except ValueError:
            raise Echec(f"réponse illisible de Matomo ({methode})") from None
        if isinstance(reponse, dict) and reponse.get("result") == "error":
            raise Echec(f"Matomo a refusé {methode} : {str(reponse.get('message'))[:160]}")
        return reponse

    def fermer(self) -> None:
        try:
            self.opener.open(self.base + "index.php?module=Login&action=logout", timeout=30).read()
        except Exception:
            pass  # faute de mieux, la session expire seule


# --- relevé ------------------------------------------------------------------

def _entier(v) -> int:
    try:
        return int(v)
    except (TypeError, ValueError):
        return 0


def relever(matomo: Matomo, aujourd_hui: dt.date) -> dict:
    version = matomo.api("API.getMatomoVersion")
    references = matomo.api("SitesManager.getAllSites")
    if not isinstance(references, list) or not references:
        raise Echec("aucun site suivi dans Matomo")

    hier = aujourd_hui - dt.timedelta(days=1)
    debut_semaine = aujourd_hui - dt.timedelta(days=6)
    fin_avant = debut_semaine - dt.timedelta(days=1)
    debut_avant = fin_avant - dt.timedelta(days=6)
    periodes = {
        "jour": ("day", aujourd_hui.isoformat()),
        "hier": ("day", hier.isoformat()),
        "semaine": ("range", f"{debut_semaine.isoformat()},{aujourd_hui.isoformat()}"),
        "avant": ("range", f"{debut_avant.isoformat()},{fin_avant.isoformat()}"),
        "mois": ("month", aujourd_hui.isoformat()),
    }
    # Une lecture par période donne les visites et les pages vues de tous les sites.
    # Une période sans aucune visite rend une liste vide.
    multi: dict[str, dict[int, dict]] = {}
    for cle, (periode, date) in periodes.items():
        lignes = matomo.api("MultiSites.getAll", period=periode, date=date)
        multi[cle] = {}
        for l in lignes if isinstance(lignes, list) else []:
            if isinstance(l, dict) and str(l.get("idsite", "")).isdigit():
                multi[cle][int(l["idsite"])] = l

    sites = []
    for ref in sorted(references, key=lambda s: _entier(s.get("idsite"))):
        sid = _entier(ref.get("idsite"))

        def mesures(cle: str) -> dict:
            l = multi[cle].get(sid, {})
            return {"visites": _entier(l.get("nb_visits")), "pages": _entier(l.get("nb_pageviews"))}

        synthese = matomo.api("VisitsSummary.get", idSite=sid, period="day", date=aujourd_hui.isoformat())
        serie_brute = matomo.api("VisitsSummary.getVisits", idSite=sid, period="day",
                                 date=f"{debut_semaine.isoformat()},{aujourd_hui.isoformat()}")
        serie = []
        for n in range(7):
            jour = (debut_semaine + dt.timedelta(days=n)).isoformat()
            serie.append({"date": jour, "visites": _entier(serie_brute.get(jour))})

        # De la dernière visite, seule l'heure est gardée.
        visites = matomo.api("Live.getLastVisitsDetails", idSite=sid, filter_limit=1, filter_offset=0)
        derniere = None
        if isinstance(visites, list) and visites and isinstance(visites[0], dict):
            ts = _entier(visites[0].get("lastActionTimestamp"))
            if ts > 0:
                derniere = dt.datetime.fromtimestamp(ts, PARIS).replace(microsecond=0).isoformat()

        objectifs = matomo.api("Goals.getGoals", idSite=sid)
        jour = mesures("jour")
        jour["visiteurs"] = _entier(synthese.get("nb_uniq_visitors")) if isinstance(synthese, dict) else 0
        nom = str(ref.get("name") or "").strip() or f"site {sid}"
        sites.append({
            "id": sid,
            "nom": nom,
            "court": (nom.split(" — ")[0] or nom).strip(),
            "hote": urllib.parse.urlsplit(str(ref.get("main_url") or "")).hostname or "",
            "cree": str(ref.get("ts_created") or "")[:10],
            "jour": jour,
            "hier": mesures("hier"),
            "semaine": mesures("semaine"),
            "avant": mesures("avant"),
            "mois": mesures("mois"),
            "serie": serie,
            "derniere_visite": derniere,
            "objectifs": len(objectifs) if isinstance(objectifs, list) else 0,
        })

    def total(cle: str, champs: tuple) -> dict:
        return {c: sum(s[cle][c] for s in sites) for c in champs}

    serie_totale = [{"date": point["date"], "visites": sum(s["serie"][k]["visites"] for s in sites)}
                    for k, point in enumerate(sites[0]["serie"])]
    # À égalité, le jour le plus récent l'emporte.
    meilleur = max(reversed(serie_totale), key=lambda x: x["visites"])
    return {
        "v": 1,
        "maj": dt.datetime.now(PARIS).replace(microsecond=0).isoformat(),
        "source": {
            "matomo": str(version.get("value") if isinstance(version, dict) else (version or "?")),
            "adresse": urllib.parse.urlsplit(matomo.base).hostname,
            "lectures": matomo.lectures,
        },
        "jours": {
            "jour": aujourd_hui.isoformat(),
            "hier": hier.isoformat(),
            "semaine": [debut_semaine.isoformat(), aujourd_hui.isoformat()],
            "avant": [debut_avant.isoformat(), fin_avant.isoformat()],
        },
        "totaux": {
            "jour": total("jour", ("visites", "visiteurs", "pages")),
            "hier": total("hier", ("visites", "pages")),
            "semaine": total("semaine", ("visites", "pages")),
            "avant": total("avant", ("visites", "pages")),
            "mois": total("mois", ("visites", "pages")),
            "serie": serie_totale,
            "meilleur_jour": dict(meilleur) if meilleur["visites"] > 0 else None,
        },
        "sites": sites,
        "seuil_anciennete_min": SEUIL_ANCIENNETE_MIN,
    }


def accord(n: int, un: str, plusieurs: str) -> str:
    return f"{n} {un if n < 2 else plusieurs}"


def _vp(x: dict) -> str:
    return f"{accord(x['visites'], 'visite', 'visites')}, {accord(x['pages'], 'page vue', 'pages vues')}"


def etat_markdown(d: dict) -> str:
    t, j, s = d["totaux"], d["jours"], d["source"]
    mois = MOIS_FR[int(j["jour"][5:7]) - 1]
    courte = lambda iso: iso[8:10] + "/" + iso[5:7]  # noqa: E731
    l = ["# Fréquentation des sites — carte r1 « Matomo »\n",
         f"Écrit le {d['maj'][:16].replace('T', ' ')} (heure de Paris), lu sur {s['adresse']} "
         f"(Matomo {s['matomo']}) en {s['lectures']} lectures.\n",
         "## Vue d'ensemble\n",
         f"- Aujourd'hui ({j['jour']}) : **{accord(t['jour']['visites'], 'visite', 'visites')}**, "
         f"{accord(t['jour']['visiteurs'], 'visiteur', 'visiteurs')}, "
         f"{accord(t['jour']['pages'], 'page vue', 'pages vues')}.",
         f"- Hier ({j['hier']}) : {_vp(t['hier'])}.",
         f"- 7 derniers jours ({j['semaine'][0]} au {j['semaine'][1]}) : {_vp(t['semaine'])} ; "
         f"les 7 jours d'avant : {accord(t['avant']['visites'], 'visite', 'visites')}.",
         f"- Mois de {mois} : {_vp(t['mois'])}.",
         "- Série des 7 derniers jours : "
         + ", ".join(f"{courte(x['date'])} {x['visites']}" for x in t["serie"]) + ".\n",
         "## Par site\n",
         "| Site | Aujourd'hui | Hier | 7 jours | 7 jours d'avant | Dernière visite |",
         "|---|---:|---:|---:|---:|---|"]
    for x in d["sites"]:
        derniere = (dt.datetime.fromisoformat(x["derniere_visite"]).strftime("%d/%m %H:%M")
                    if x["derniere_visite"] else "—")
        l.append(f"| {x['nom']} | {x['jour']['visites']} "
                 f"({accord(x['jour']['visiteurs'], 'visiteur', 'visiteurs')}, "
                 f"{accord(x['jour']['pages'], 'page', 'pages')}) | {x['hier']['visites']} | "
                 f"{x['semaine']['visites']} | {x['avant']['visites']} | {derniere} |")
    l += ["", "## D'où vient chaque chiffre\n",
          "- Sites suivis : `SitesManager.getAllSites`.",
          "- Visites et pages vues : `MultiSites.getAll`, une lecture par période.",
          "- Visiteurs uniques du jour : `VisitsSummary.get` (un visiteur unique ne se compte que sur un jour).",
          "- Série des 7 jours : `VisitsSummary.getVisits`.",
          "- Heure de la dernière visite : `Live.getLastVisitsDetails`, dont seule l'heure est gardée.",
          "- Objectifs définis : `Goals.getGoals`.",
          "- Session ouverte par le formulaire de connexion avec le compte lu dans Vaultwarden ; "
          "aucun jeton créé, aucune écriture dans Matomo.\n"]
    return "\n".join(l) + "\n"


def resume(d: dict) -> str:
    t = d["totaux"]
    en_tete = max(d["sites"], key=lambda x: (x["jour"]["visites"], -x["id"]))
    retour = (f", en tête {en_tete['court']} ({en_tete['jour']['visites']})"
              if en_tete["jour"]["visites"] else "")
    return (f"{accord(len(d['sites']), 'site', 'sites')}, "
            f"{accord(t['jour']['visites'], 'visite', 'visites')} aujourd'hui "
            f"({accord(t['jour']['visiteurs'], 'visiteur', 'visiteurs')}, "
            f"{accord(t['jour']['pages'], 'page', 'pages')}), "
            f"{t['hier']['visites']} hier, {t['semaine']['visites']} sur 7 jours{retour}")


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
    ap = argparse.ArgumentParser(description="Relevé Matomo chiffré pour la carte r1")
    ap.add_argument("--sortie", default=str(DEFAUT_SORTIE), help="dossier de data.json et etat.md.enc")
    ap.add_argument("--simuler", action="store_true", help="relève sans rien écrire")
    ap.add_argument("--publier", action="store_true", help="commit et push après écriture")
    a = ap.parse_args()

    debut = time.monotonic()
    try:
        coffre = _module("coffre")
        identifiant = coffre.entree(ENTREE_COFFRE).get("login") or {}
        utilisateur, mot_de_passe = identifiant.get("username"), identifiant.get("password")
        if not utilisateur or not mot_de_passe:
            raise Echec(f"l'entrée du coffre « {ENTREE_COFFRE} » n'a pas de nom d'utilisateur "
                        "ou de mot de passe")
        matomo = Matomo(MATOMO_ADRESSE)
        try:
            matomo.connecter(utilisateur, mot_de_passe)
            d = relever(matomo, dt.datetime.now(PARIS).date())
        finally:
            matomo.fermer()
    except (Echec, RuntimeError) as e:
        print(f"échec : {e}", file=sys.stderr)
        print("rien n'a été écrit, le dernier fichier valide reste en place", file=sys.stderr)
        return 2
    del utilisateur, mot_de_passe, identifiant

    d["source"]["duree_s"] = round(time.monotonic() - debut, 1)
    print(resume(d) + f" — {accord(d['source']['lectures'], 'lecture', 'lectures')} Matomo "
          f"en {d['source']['duree_s']} s")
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
