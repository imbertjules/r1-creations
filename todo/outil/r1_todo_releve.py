#!/usr/bin/env python3
"""r1_todo_releve.py — relevé automatique de la carte r1 « En cours » (todo).

Construit la source privée `/opt/data/r1-creations-prive/todo/data.json` à partir
des tableaux Hermes kanban du fix, en lecture seule :

  - toutes les cartes ouvertes du tableau `jules` (décisions) ;
  - les cartes `blocked` et `triage` des tableaux `labess`, `vente`, `stores`,
    `usine`, `voxwrist` et `prod` (celles qui attendent une décision ou un geste) ;
  - l'état GitHub des PR de renommage AppGallery, pour les cartes qui en parlent.

Chaque sujet publié porte : titre court, qui doit agir, attente (`jules` ou
`worker`), âge, ce qui manque, geste suivant. Aucune carte Hermes n'est modifiée.
L'âge et les textes sont recalculés à chaque passage ; le sel de chiffrement
reste stable (todo/sel.b64).

Ensuite, avec `--publier`, le script appelle `r1_todo_rapport.py --publier`
(chiffrement AES-256-GCM avec le code lu dans Vaultwarden, commit et push de
`todo/data.json`). En cas d'échec de lecture ou de code illisible, la source
et `todo/data.json` restent tels quels (code 2).

Usage :
  r1_todo_releve.py                # écrit la source privée seule
  r1_todo_releve.py --simuler      # affiche le résumé sans rien écrire
  r1_todo_releve.py --publier      # source + chiffrement + commit/push
"""
from __future__ import annotations

import argparse
import concurrent.futures
import datetime as dt
import json
import os
import re
import subprocess
import sys
import tempfile
from pathlib import Path
from zoneinfo import ZoneInfo

ICI = Path(__file__).resolve()
DEFAUT_SOURCE = Path("/opt/data/r1-creations-prive/todo/data.json")
PARIS = ZoneInfo("Europe/Paris")


def _rapport() -> Path:
    """Le générateur r1_todo_rapport.py, dans le dépôt (copie autonome à côté)."""
    voisin = ICI.with_name("r1_todo_rapport.py")
    if ICI.parent.name == "outil" and (ICI.parent.parent / "creation.json").is_file():
        return voisin
    depot = Path("/opt/data/workspace/r1-creations/todo/outil/r1_todo_rapport.py")
    return depot if depot.is_file() else voisin

HERMES = [
    "docker", "exec", "-u", "hermes", "hermes",
    "/opt/hermes/.venv/bin/hermes", "kanban",
]

#: Tableaux relus, dans l'ordre d'affichage. `jules` porte les décisions ;
#: les six autres ne sont retenus que sur `blocked` / `triage`.
BOARDS = ("jules", "labess", "vente", "stores", "usine", "voxwrist", "prod")
BOARDS_DECISION = ("labess", "vente", "stores", "usine", "voxwrist", "prod")
STATUTS_DECISION = ("blocked", "triage")
STATUTS_OUVERTS = ("blocked", "triage", "todo", "ready", "scheduled", "review", "running")

#: PR de renommage AppGallery vérifiées sur GitHub (dépôt, libellé).
PRS_APPGALLERY = (
    ("android-carnet-recus", "carnet"),
    ("android-convertisseur-metier", "convertisseur"),
    ("android-minuteur-sessions", "minuteur"),
)

RE_SEP = re.compile(r"^(?:---+|===+|\*\*\*+)\s*$")
RE_SKIP = re.compile(
    r"^(?:échéance|echeance|si tu ne réponds pas|exigence|cible|preuve|garde échéance|"
    r"lot usine|plan de la carte|rapport|source|références?|refs?)\s*[:：]",
    re.I,
)


class Echec(RuntimeError):
    pass


# --- lecture des tableaux Hermes (lecture seule) -----------------------------

def lancer(args: list[str], timeout: int = 120) -> str:
    try:
        p = subprocess.run(args, capture_output=True, text=True, timeout=timeout)
    except (OSError, subprocess.TimeoutExpired) as e:
        raise Echec(f"commande impossible : {' '.join(args[:6])} : {e}") from e
    if p.returncode != 0:
        raise Echec(f"hermes kanban a échoué (rc={p.returncode}) : {p.stderr.strip()[:300]}")
    return p.stdout


def liste_board(slug: str) -> list[dict]:
    sortie = lancer(HERMES + ["--board", slug, "list", "--json"])
    try:
        t = json.loads(sortie)
    except json.JSONDecodeError as e:
        raise Echec(f"liste JSON illisible pour {slug} : {e}") from e
    if not isinstance(t, list):
        raise Echec(f"liste JSON inattendue pour {slug}")
    return t


def detail_carte(slug: str, tid: str) -> dict:
    sortie = lancer(HERMES + ["--board", slug, "show", tid, "--json"])
    try:
        d = json.loads(sortie)
    except json.JSONDecodeError as e:
        raise Echec(f"show JSON illisible pour {slug}/{tid} : {e}") from e
    if not isinstance(d, dict) or not isinstance(d.get("task"), dict):
        raise Echec(f"show JSON inattendu pour {slug}/{tid}")
    return d


# --- texte lisible -----------------------------------------------------------

def nettoyer_ligne(ligne: str) -> str:
    l = ligne.strip()
    while l.startswith(">"):
        l = l[1:].lstrip()
    l = re.sub(r"!\[([^\]]*)\]\([^)]*\)", r"\1", l)
    l = re.sub(r"\[([^\]]+)\]\([^)]*\)", r"\1", l)
    l = re.sub(r"^\s*(?:[-*•]|\d+[.)])\s+", "", l)
    l = re.sub(r"^\s*#{1,6}\s*", "", l)
    l = re.sub(r"\*\*([^*]+)\*\*", r"\1", l)
    l = re.sub(r"__([^_]+)__", r"\1", l)
    l = l.replace("**", "").replace("`", "")
    l = re.sub(r"<[^>]+>", "", l)
    l = re.sub(r"\s+", " ", l).strip()
    return l


def blocs_texte(txt: str) -> list[str]:
    txt = txt or ""
    txt = re.sub(r"```.*?```", " ", txt, flags=re.S)
    blocs: list[str] = []
    courant: list[str] = []
    for brute in txt.splitlines():
        l = brute.strip()
        if not l:
            if courant:
                blocs.append(" ".join(courant))
                courant = []
            continue
        if l.startswith("```") or RE_SEP.match(l):
            continue
        if l.startswith("|"):
            continue
        if l.startswith("#"):
            if courant:
                blocs.append(" ".join(courant))
                courant = []
            continue
        n = nettoyer_ligne(l)
        if not n or RE_SKIP.match(n) or n in ("-", "—", "–"):
            continue
        courant.append(n)
    if courant:
        blocs.append(" ".join(courant))
    return [b for b in blocs if len(b) >= 8]


def couper(txt: str, limite: int) -> str:
    txt = re.sub(r"\s+", " ", txt or "").strip()
    if len(txt) <= limite:
        return txt
    c = txt[:limite]
    p = c.rfind(" ")
    if p > limite * 0.6:
        c = c[:p]
    c = c.rstrip(" ,;:.—-")
    return c + "…"


def extraire_reprise(tache: dict, show: dict) -> tuple[str, str]:
    commentaires = [
        c for c in (show.get("comments") or [])
        if c.get("author") != "peremption" and (c.get("body") or "").strip()
    ]
    if commentaires:
        txt = commentaires[-1].get("body") or ""
    else:
        txt = tache.get("body") or ""
    titre = (tache.get("title") or "").strip()
    blocs = [b for b in blocs_texte(txt) if b.strip().lower() != titre.lower()]
    if not blocs:
        return "", ""
    premier = blocs[0]
    if len(premier) < 120 and len(blocs) > 1:
        court_src = premier + " " + blocs[1]
    else:
        court_src = premier
    detail = ""
    for b in blocs:
        if not detail:
            detail = b
        elif len(detail) + 1 + len(b) <= 380:
            detail = detail + " " + b
        else:
            break
    return couper(court_src, 185), couper(detail, 380)


# --- options proposées par une carte ----------------------------------------

RE_LIGNE_CHOIX = re.compile(
    r"^\s*(?:[-*+]\s*)?[*_]{0,2}\s*Choix\s*[*_]{0,2}\s*:\s*[*_]{0,2}\s*(.+)$", re.I)
RE_MARQUE_DEBUT = re.compile(r"^(?:\d{1,2}|[A-Da-d])[).]\s")
RE_MARQUES = re.compile(r"(?:^|[\s;])((?:\d{1,2}|[A-Da-d])[).])\s*")
RE_MARQUE_TETE = re.compile(r"^(?:\d{1,2}|[A-Da-d])[).]\s+")
OPTIONS_MAX = 4


def _nettoyer_option(texte: str) -> str:
    t = " ".join(nettoyer_ligne(texte).split())
    t = RE_MARQUE_TETE.sub("", t)
    t = t.strip(" .;:,—-–")
    return t


def _decouper_hors_ticks(reste: str, sep: str) -> list[str]:
    parts: list[str] = []
    dedans = False
    debut = 0
    i = 0
    while i < len(reste):
        if reste[i] == "`":
            dedans = not dedans
            i += 1
            continue
        if not dedans and reste.startswith(sep, i):
            parts.append(reste[debut:i])
            i += len(sep)
            debut = i
            continue
        i += 1
    parts.append(reste[debut:])
    return [p.strip() for p in parts if p.strip()]


def _decouper_choix(reste: str) -> list[str]:
    reste = (reste or "").strip()
    if not reste:
        return []
    for sep in ("|", " · ", " / ", " ; "):
        parts = _decouper_hors_ticks(reste, sep)
        if len(parts) >= 2:
            return parts
    if RE_MARQUE_DEBUT.match(reste):
        marques = list(RE_MARQUES.finditer(reste))
        if len(marques) >= 2:
            parts = []
            for i, m in enumerate(marques):
                debut = m.end()
                fin = marques[i + 1].start() if i + 1 < len(marques) else len(reste)
                parts.append(reste[debut:fin])
            return [p for p in parts if p.strip()]
    entre = [m.strip() for m in re.findall(r"`([^`\n]+)`", reste) if m.strip()]
    if len(entre) >= 2:
        return entre
    return []


def _sans_numerotation(options: list[str]) -> list[str]:
    if len(options) < 2:
        return options
    numeros = []
    for option in options:
        m = re.match(r"^(\d{1,2})\s+\S", option)
        if not m:
            return options
        numeros.append(int(m.group(1)))
    if numeros != list(range(1, len(options) + 1)):
        return options
    return [re.sub(r"^\d{1,2}\s+", "", option) for option in options]


def options_de_carte(tache: dict, show: dict) -> list[str]:
    textes = [tache.get("body") or ""]
    for c in reversed(show.get("comments") or []):
        if c.get("author") != "peremption":
            textes.append(c.get("body") or "")
    for texte in textes:
        for brute in texte.splitlines():
            m = RE_LIGNE_CHOIX.match(brute)
            if not m:
                continue
            options: list[str] = []
            vues: set[str] = set()
            for brut in _decouper_choix(m.group(1)):
                option = _nettoyer_option(brut)
                if not option or option.lower() in vues:
                    continue
                vues.add(option.lower())
                options.append(option)
            if len(options) >= 2:
                return _sans_numerotation(options)[:OPTIONS_MAX]
    return []


# --- GitHub : PR de renommage AppGallery ------------------------------------

def etat_appgallery() -> str:
    """Phrase courte sur les PR AppGallery, ou '' si GitHub n'est pas lisible."""
    morceaux: list[str] = []
    nums: list[int] = []
    try:
        for depot, _libelle in PRS_APPGALLERY:
            r = subprocess.run(
                ["gh", "pr", "list", "-R", f"imbertjules/{depot}", "--state", "all",
                 "--limit", "30", "--json",
                 "number,title,state,headRefName,statusCheckRollup"],
                capture_output=True, text=True, timeout=60,
            )
            if r.returncode != 0:
                return ""
            prs = json.loads(r.stdout)
            trouve = None
            for p in prs:
                if (p.get("headRefName") == "appgallery-renommage"
                        or "appgallery" in (p.get("title") or "").lower()):
                    trouve = p
                    break
            if not trouve:
                return ""
            nums.append(int(trouve["number"]))
            fusion = trouve.get("state") == "MERGED"
            checks = trouve.get("statusCheckRollup") or []
            vert = bool(checks) and all(
                (str(c.get("conclusion") or c.get("state") or "")).upper()
                in ("SUCCESS", "NEUTRAL", "SKIPPED")
                for c in checks
            )
            morceaux.append(
                f"#{trouve['number']} {'fusionnée' if fusion else 'ouverte'}"
                + (", badge vert" if vert else ", contrôle non vert")
            )
    except (OSError, subprocess.TimeoutExpired, ValueError):
        return ""
    if not morceaux:
        return ""
    if len(nums) == 3 and all("fusionnée" in m and "badge vert" in m for m in morceaux):
        return ("PR " + ", ".join("#%d" % n for n in sorted(nums))
                + " fusionnées, badges verts ; restent le HUAWEI ID et l'URL de "
                  "politique de confidentialité.")
    return "PR AppGallery : " + " · ".join(morceaux) + "."


# --- fabrication des sujets --------------------------------------------------

RE_BRACKET = re.compile(r"^\[([^\]]+)\]\s*(.*)$")
PREFIXES = ("À valider — ", "DÉCISION Jules — ", "Décision — ", "Reprise : ",
            "[Réparation] ", "Réparation : ")


def nettoyer_titre(t: str) -> str:
    t = re.sub(r"`([^`]*)`", r"\1", t or "")
    t = re.sub(r"\*\*([^*]+)\*\*", r"\1", t)
    return re.sub(r"\s+", " ", t).strip()


def titre_court(titre: str) -> str:
    t = titre
    change = True
    while change:
        change = False
        for p in PREFIXES:
            if t.startswith(p):
                t = t[len(p):].strip()
                change = True
    # Un libellé net avant « : » ou « — » quand il porte déjà l'essentiel.
    for sep in (" : ", " — "):
        i = t.find(sep)
        if i >= 12:
            return couper(t[:i], 62)
    return couper(t, 62)


def etiquette_age_connue(brut: str) -> bool:
    bl = (brut or "").strip().lower().replace("’", "'")
    if bl in ("aujourd'hui", "ce jour"):
        return True
    if bl.startswith("avant le "):
        return True
    if re.match(r"^\d{1,2}/\d{1,2}$", brut.strip()):
        return True
    return "sans échéance" in bl or "sans echeance" in bl


def etiquette_age(brut: str, cree_ts: int, maintenant: dt.datetime) -> str:
    if brut:
        b = brut.strip()
        bl = b.lower().replace("’", "'")
        if bl in ("aujourd'hui", "ce jour"):
            return "aujourd'hui"
        if bl.startswith("avant le "):
            return bl
        if re.match(r"^\d{1,2}/\d{1,2}$", b):
            return "depuis le " + b
        if "sans échéance" in bl or "sans echeance" in bl:
            return "sans échéance"
        return bl
    jour = dt.datetime.fromtimestamp(cree_ts, PARIS).date() if cree_ts else maintenant.date()
    jours = (maintenant.date() - jour).days
    if jours <= 0:
        return "aujourd'hui"
    return f"{jours} j"


def attend_jules(board: str, tache: dict, show: dict, reprise: str) -> bool:
    if tache.get("status") not in STATUTS_DECISION:
        return False
    if board == "jules":
        return True
    textes = [tache.get("title") or "", tache.get("body") or "", reprise,
              show.get("latest_summary") or ""]
    for c in (show.get("comments") or [])[-3:]:
        if c.get("author") != "peremption":
            textes.append(c.get("body") or "")
    texte = " \n ".join(textes).lower().replace("’", "'")
    motifs = (
        r"attente de jules", r"en attente de jules", r"décision de jules",
        r"decision de jules", r"geste de jules", r"mot de jules",
        r"choix de jules", r"à faire \(jules\)", r"a faire \(jules\)",
        r"valid\w* par jules", r"trancher par jules",
        r"jules (?:décide|tranche|valide|choisit|répond|doit)",
    )
    return any(re.search(m, texte) for m in motifs)


def fabriquer_sujet(board: str, tache: dict, show: dict, gh_appgallery: str,
                    maintenant: dt.datetime) -> dict:
    titre_brut = nettoyer_titre(tache.get("title") or "")
    m = RE_BRACKET.match(titre_brut)
    brut_age = ""
    if m:
        candidat, reste = m.group(1), m.group(2).strip()
        if etiquette_age_connue(candidat):
            brut_age, titre_brut = candidat, reste
        else:
            titre_brut = reste
    titre = titre_court(titre_brut)
    reprise, detail = extraire_reprise(tache, show)
    options = options_de_carte(tache, show) if tache.get("status") in STATUTS_DECISION else []
    manque = reprise
    if "appgallery" in (tache.get("title") or "").lower() and gh_appgallery:
        manque = gh_appgallery
    if not manque:
        manque = detail or "rien de noté dans la carte"
    manque = couper(manque, 110)

    if options:
        morceaux = [f"{i + 1} {couper(o, 30)}" for i, o in enumerate(options)]
        geste = couper("réponds : " + " · ".join(morceaux), 120)
    else:
        geste = f"réponds sur la carte {board}/{tache.get('id', '')}"
    assigne = (tache.get("assignee") or "").strip()
    return {
        "id": f"{board}/{tache.get('id', '')}",
        "titre": titre,
        "qui": "toi et worker" if assigne else "toi",
        "attente": "jules" if attend_jules(board, tache, show, reprise) else "worker",
        "age": etiquette_age(brut_age, int(tache.get("created_at") or 0), maintenant),
        "manque": manque,
        "geste": geste,
    }


def collecter(source: Path) -> dict:
    maintenant = dt.datetime.now(PARIS)
    retenues: list[tuple[int, dict]] = []
    for ordre, slug in enumerate(BOARDS):
        taches = liste_board(slug)
        for t in taches:
            st = t.get("status")
            if slug == "jules":
                if st not in STATUTS_OUVERTS:
                    continue
            elif st not in STATUTS_DECISION:
                continue
            retenues.append((ordre, {**t, "_board": slug}))
    if not retenues:
        raise Echec("aucune carte retenue sur les tableaux Hermes")

    shows: dict[str, dict] = {}
    with concurrent.futures.ThreadPoolExecutor(max_workers=6) as ex:
        futurs = {
            ex.submit(detail_carte, t["_board"], t["id"]): t for _, t in retenues
        }
        for f in concurrent.futures.as_completed(futurs):
            t = futurs[f]
            shows[t["_board"] + "/" + t["id"]] = f.result()

    gh = etat_appgallery()
    sujets = []
    for ordre, t in retenues:
        cle = t["_board"] + "/" + t["id"]
        sujet = fabriquer_sujet(t["_board"], t, shows.get(cle, {}), gh, maintenant)
        sujets.append((ordre, int(t.get("created_at") or 0), t["id"], sujet))
    sujets.sort(key=lambda x: (x[0], x[1], x[2]))

    liste = []
    for n, (_, _, _, sujet) in enumerate(sujets, start=1):
        sujet = {"n": n, **sujet}
        liste.append(sujet)
    return {
        "version": 1,
        "maj": maintenant.isoformat(timespec="seconds"),
        "source": ("relevé automatique des tableaux Hermes kanban (jules, labess, vente, "
                   "stores, usine, voxwrist, prod) et des PR AppGallery sur GitHub"),
        "total": len(liste),
        "sujets": liste,
    }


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


def main() -> int:
    ap = argparse.ArgumentParser(description="Relevé automatique de la carte r1 « En cours »")
    ap.add_argument("--source", default=str(DEFAUT_SOURCE), help="data.json en clair (privé)")
    ap.add_argument("--simuler", action="store_true", help="n'écrit rien")
    ap.add_argument("--publier", action="store_true",
                    help="chiffre et publie todo/data.json après le relevé")
    a = ap.parse_args()

    try:
        data = collecter(Path(a.source))
    except Echec as e:
        print(f"ECHEC : {e} — source et data.json inchangés", file=sys.stderr)
        return 2

    n_jules = sum(1 for x in data["sujets"] if x["attente"] == "jules")
    print(f"{data['total']} sujets (jules={n_jules}, worker={data['total'] - n_jules})")
    for s in data["sujets"]:
        print(f"  {s['n']:2d}. {s['id']:22s} | {s['age']:14s} | {s['titre']}")
    if a.simuler:
        print("simulation : rien n'a été écrit")
        return 0

    try:
        ecrire_atomique(Path(a.source), json.dumps(data, ensure_ascii=False, indent=1) + "\n")
        print(f"écrit : {a.source} (source privée)")
    except OSError as e:
        print(f"ECHEC écriture source : {e} — rien de publié", file=sys.stderr)
        return 2

    if a.publier:
        r = subprocess.run([sys.executable, str(_rapport()), "--publier"], text=True)
        return r.returncode
    return 0


if __name__ == "__main__":
    sys.exit(main())
