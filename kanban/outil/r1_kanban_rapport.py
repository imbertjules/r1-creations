#!/usr/bin/env python3
"""r1_kanban_rapport.py — construit `kanban/data.json` pour la carte r1 « Kanban ».

Lit les tableaux Hermes kanban du fix avec la CLI du conteneur `hermes`
(`hermes kanban boards`, `--board <slug> list --json`, `--board <slug> show <id> --json`),
garde les cartes ouvertes (blocked, triage, todo, ready, scheduled, review, running),
exclut les cartes done et archivées (celles-ci sont seulement comptées). Le résultat
est chiffré en AES-256-GCM (clé dérivée du code des cartes lu dans Vaultwarden) et
écrit dans `kanban/data.json` sous forme d'enveloppe :

  - `board`        : slug du tableau (jules, labess, vente, ...)
  - `board_nom`    : nom lisible du tableau
  - `statut`       : statut Hermes de la carte
  - `titre`        : titre de la carte
  - `reprise`      : motif de blocage ou prochain pas, tel qu'il est dans la carte
                     (dernier commentaire hors relance automatique, sinon description)
  - `detail`       : extrait plus long de la même source pour la fiche détail
  - `choix`        : les réponses proposées par la carte (2 à 4), lues dans sa ligne
                     « Choix : … » quand elle en a une et que la carte attend une
                     décision ; liste vide sinon (la carte garde sa coche)
  - `maj_ts`       : date de dernière activité (epoch secondes), pour l'âge affiché
  - `relais`       : `{v, topic}` — sujet ntfy du relais des coches, vide si le relais
                     n'est pas configuré sur le fix (le nom du sujet ne vit que dans
                     l'enveloppe chiffrée et dans /opt/data/secrets). `v` = 2 : le
                     relais sait recevoir l'option retenue, pas seulement la coche.

Le script est en lecture seule sur les kanbans : il ne crée, ne modifie ni n'archive
aucune carte. En cas d'échec de lecture, ou si le code des cartes n'est pas lisible
dans le coffre, il sort en code 2 sans toucher au fichier existant : le dernier
relevé valide reste en place. Le code n'est jamais écrit dans le dépôt.

Usage :
  r1_kanban_rapport.py                 # écrit kanban/data.json dans le dépôt r1-creations
  r1_kanban_rapport.py --simuler       # n'écrit rien, affiche le résumé
  r1_kanban_rapport.py --publier       # écrit, commit et pousse kanban/data.json
  r1_kanban_rapport.py --sortie CHEMIN # autre dossier de sortie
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
from pathlib import Path
from zoneinfo import ZoneInfo

HERMES = [
    "docker", "exec", "-u", "hermes", "hermes",
    "/opt/hermes/.venv/bin/hermes", "kanban",
]
def _module_chiffrement():
    """Charge outils/chiffrement.py (depot ou copie fix) sans dependre du cwd."""
    candidats = [
        Path(__file__).resolve().parent.parent.parent / "outils",
        Path("/opt/data/workspace/r1-creations/outils"),
    ]
    for dossier in candidats:
        if (dossier / "chiffrement.py").exists():
            if str(dossier) not in sys.path:
                sys.path.insert(0, str(dossier))
            import chiffrement
            return chiffrement
    raise Echec("module de chiffrement introuvable (outils/chiffrement.py)")


ICI = Path(__file__).resolve()
if ICI.parent.name == "outil" and (ICI.parent.parent / "creation.json").is_file():
    DEFAUT_SORTIE = ICI.parent.parent
else:
    DEFAUT_SORTIE = Path("/opt/data/workspace/r1-creations/kanban")
RACINE_DEPOT = DEFAUT_SORTIE.parent
PARIS = ZoneInfo("Europe/Paris")

#: Sujet ntfy du relais des coches (nom privé, gardé dans /opt/data/secrets). Il est
#: écrit **dans** le relevé, donc dans l'enveloppe chiffrée : jamais en clair dans le
#: dépôt ni dans la page.
CONFIG_RELAIS = Path(os.environ.get("RELAIS_COCHES_CONFIG", "/opt/data/secrets/relais-coches.json"))

STATUTS_OUVERTS = ("blocked", "triage", "todo", "ready", "scheduled", "review", "running")
PRIORITE_STATUT = {s: i for i, s in enumerate(STATUTS_OUVERTS)}

RE_SKIP = re.compile(
    r"^(?:échéance|echeance|si tu ne réponds pas|exigence|cible|preuve|garde échéance|"
    r"lot usine|plan de la carte|rapport|source|références?|refs?)\s*[:：]",
    re.I,
)
RE_SEP = re.compile(r"^(?:---+|===+|\*\*\*+)\s*$")


class Echec(Exception):
    pass


def lancer(args: list[str]) -> str:
    try:
        p = subprocess.run(args, capture_output=True, text=True, timeout=60)
    except (OSError, subprocess.TimeoutExpired) as e:
        raise Echec(f"commande impossible : {' '.join(args[:6])} : {e}") from e
    if p.returncode != 0:
        raise Echec(f"hermes kanban a échoué (rc={p.returncode}) : {p.stderr.strip()[:300]}")
    return p.stdout


def lire_boards() -> list[dict]:
    """Retourne la liste des tableaux : slug, nom, comptes {statut: n}."""
    sortie = lancer(HERMES + ["boards"])
    boards = []
    for ligne in sortie.splitlines():
        if not ligne.strip() or ligne.lstrip().startswith("SLUG"):
            continue
        if ligne.startswith("Current board:") or ligne.startswith("Switch boards"):
            continue
        m = re.match(r"^\s*(?:●\s+)?(\S+)\s{2,}(.+?)\s{2,}((?:[a-z_-]+=\d+(?:,\s*)?)+)\s*$", ligne)
        if not m:
            continue
        slug, nom, comptes_txt = m.group(1), m.group(2).strip(), m.group(3)
        comptes = {}
        for morceau in comptes_txt.split(","):
            k, _, v = morceau.strip().partition("=")
            if k and v.isdigit():
                comptes[k] = int(v)
        boards.append({"slug": slug, "nom": nom, "comptes": comptes})
    if not boards:
        raise Echec("aucun tableau Hermes kanban lisible")
    return boards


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


# --- texte lisible ---------------------------------------------------------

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
    txt = re.sub(r"\s+", " ", txt).strip()
    if len(txt) <= limite:
        return txt
    c = txt[:limite]
    p = c.rfind(" ")
    if p > limite * 0.6:
        c = c[:p]
    c = c.rstrip(" ,;:.—-")
    return c + "…"


def extraire_reprise(tache: dict, show: dict) -> tuple[str, str, str, int]:
    titre = (tache.get("title") or "").strip()
    commentaires = [
        c for c in (show.get("comments") or [])
        if c.get("author") != "peremption" and (c.get("body") or "").strip()
    ]
    if commentaires:
        c = commentaires[-1]
        source = "commentaire"
        date_ts = int(c.get("created_at") or 0)
        txt = c.get("body") or ""
    else:
        source = "description"
        date_ts = int(tache.get("created_at") or 0)
        txt = tache.get("body") or ""

    blocs = [b for b in blocs_texte(txt) if b.strip().lower() != titre.lower()]
    if not blocs:
        return "", "", source, date_ts

    premier = blocs[0]
    if len(premier) < 120 and len(blocs) > 1:
        court_src = premier + " " + blocs[1]
    else:
        court_src = premier
    reprise = couper(court_src, 185)

    detail = ""
    for b in blocs:
        if not detail:
            detail = b
        elif len(detail) + 1 + len(b) <= 380:
            detail = detail + " " + b
        else:
            break
    # Si le dernier commentaire est très court, compléter la fiche détail avec la description.
    if source == "commentaire" and len(detail) < 160 and tache.get("body"):
        autres = [b for b in blocs_texte(tache.get("body") or "") if b.strip().lower() != titre.lower()]
        ajoute = False
        for b in autres:
            if len(detail) + 1 + len(b) <= 380:
                detail = (detail + " " + b).strip()
                ajoute = True
            else:
                break
        if ajoute:
            source = "commentaire + description"
    detail = couper(detail, 380)
    return reprise, detail, source, date_ts


# --- options de réponse -----------------------------------------------------

RE_LIGNE_CHOIX = re.compile(
    r"^\s*(?:[-*+]\s*)?[*_]{0,2}\s*Choix\s*[*_]{0,2}\s*:\s*[*_]{0,2}\s*(.+)$", re.I)
RE_MARQUE_DEBUT = re.compile(r"^(?:\d{1,2}|[A-Da-d])[).]\s")
RE_MARQUES = re.compile(r"(?:^|[\s;])((?:\d{1,2}|[A-Da-d])[).])\s*")
RE_MARQUE_TETE = re.compile(r"^(?:\d{1,2}|[A-Da-d])[).]\s+")

#: Nombre d'options montrées sur le r1 : au-delà, la carte renvoie au bouton de Pilotage.
OPTIONS_MAX = 4
OPTION_MAX_LEN = 200
STATUTS_DECISION = ("blocked", "needs_input", "triage")


def _nettoyer_option(texte: str) -> str:
    t = " ".join(nettoyer_ligne(texte).split())
    t = RE_MARQUE_TETE.sub("", t)
    t = t.strip(" .;:,—-–")
    if len(t) > OPTION_MAX_LEN:
        t = couper(t, OPTION_MAX_LEN)
    return t


def _decouper_choix(reste: str) -> list[str]:
    """Les morceaux d'une ligne « Choix : … », dans l'ordre, sans en inventer.

    Un séparateur ne compte que s'il est **hors** des backticks : une option peut
    contenir `` `controle-pr` `` ou une URL sans couper la liste.
    """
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


def _decouper_hors_ticks(reste: str, sep: str) -> list[str]:
    """Découpe sur `sep` partout où il n'est pas à l'intérieur de backticks."""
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
    parts = [p.strip() for p in parts]
    return [p for p in parts if p]


def _sans_numerotation(options: list[str]) -> list[str]:
    """Retire un « 1 » / « 2 » de tête quand toutes les options sont numérotées 1..n."""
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
    """Les réponses proposées par une carte, telles qu'elles sont écrites dedans.

    Une seule source : sa ligne « Choix : … », lue dans le corps de la carte puis dans
    ses commentaires (le plus récent d'abord). Les formats des cartes du fix sont tous
    acceptés : ``Choix : `1 ok` · `1 non` ``, ``Choix : oui | non``, ``Choix : A) … ; B) …``,
    ``Choix : oui / non``. Aucune option inventée : sans ligne « Choix : » qui rende au
    moins deux morceaux, la liste est vide et la carte garde sa coche.
    """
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


def nettoyer_titre(t: str) -> str:
    t = re.sub(r"`([^`]*)`", r"\1", t or "")
    t = re.sub(r"\*\*([^*]+)\*\*", r"\1", t)
    return re.sub(r"\s+", " ", t).strip()


def datetime_paris(ts: int) -> str:
    if not ts:
        return ""
    return dt.datetime.fromtimestamp(ts, PARIS).isoformat(timespec="seconds")


def sujet_relais() -> str:
    """Le sujet du relais des coches, ou '' s'il n'est pas configuré.

    Le relais (démon `relais_coches.py` sur le fix) écoute ce sujet et applique la
    coche au kanban. Le nom n'est publié qu'à l'intérieur de l'enveloppe chiffrée.
    """
    try:
        with open(CONFIG_RELAIS, "r", encoding="utf-8") as f:
            return str(json.load(f).get("topic") or "").strip()
    except (OSError, ValueError):
        return ""


def collecter() -> dict:
    boards = lire_boards()
    now = dt.datetime.now(PARIS)
    now_ts = int(now.timestamp())

    boards_ouverts: list[dict] = []
    taches_ouvertes: list[dict] = []
    exclues = {"done": 0, "archivees": 0}
    for b in boards:
        c = b["comptes"]
        exclues["done"] += int(c.get("done", 0))
        exclues["archivees"] += int(c.get("archived", 0))
        if not any(int(c.get(s, 0)) > 0 for s in STATUTS_OUVERTS):
            continue
        taches = liste_board(b["slug"])
        ouvertes = [t for t in taches if t.get("status") in STATUTS_OUVERTS]
        if not ouvertes:
            continue
        comptes: dict[str, int] = {}
        for t in ouvertes:
            st = t["status"]
            comptes[st] = comptes.get(st, 0) + 1
            t["_board"] = b["slug"]
            t["_board_nom"] = b["nom"]
            taches_ouvertes.append(t)
        boards_ouverts.append({
            "slug": b["slug"],
            "nom": b["nom"],
            "ouverts": len(ouvertes),
            "comptes": {s: comptes[s] for s in STATUTS_OUVERTS if s in comptes},
        })

    if not taches_ouvertes:
        raise Echec("aucune carte ouverte lue sur les tableaux Hermes")
    boards_ouverts.sort(key=lambda x: (-x["ouverts"], x["slug"]))

    shows: dict[str, dict] = {}
    with concurrent.futures.ThreadPoolExecutor(max_workers=8) as ex:
        futurs = {
            ex.submit(detail_carte, t["_board"], t["id"]): t
            for t in taches_ouvertes
        }
        for f in concurrent.futures.as_completed(futurs):
            t = futurs[f]
            shows[t["_board"] + "/" + t["id"]] = f.result()  # propage Echec

    cartes = []
    for t in taches_ouvertes:
        cle = t["_board"] + "/" + t["id"]
        show = shows.get(cle, {})
        reprise, detail, source, date_src = extraire_reprise(t, show)

        ts_liste = [int(t.get("created_at") or 0)]
        for champ in ("started_at", "completed_at"):
            if t.get(champ):
                ts_liste.append(int(t[champ]))
        for c in show.get("comments") or []:
            if c.get("created_at"):
                ts_liste.append(int(c["created_at"]))
        for e in show.get("events") or []:
            if e.get("created_at"):
                ts_liste.append(int(e["created_at"]))
        maj_ts = max(x for x in ts_liste if x > 0) if ts_liste else 0

        cartes.append({
            "id": t["id"],
            "board": t["_board"],
            "board_nom": t["_board_nom"],
            "statut": t["status"],
            "titre": nettoyer_titre(t.get("title") or ""),
            "assigne": (t.get("assignee") or "").strip(),
            "cree_ts": int(t.get("created_at") or 0),
            "maj_ts": maj_ts,
            "maj": datetime_paris(maj_ts),
            "reprise": reprise,
            "detail": detail,
            "choix": options_de_carte(t, show) if t["status"] in STATUTS_DECISION else [],
            "source": source if reprise else "",
            "source_ts": date_src if reprise else 0,
        })

    ordre_board = {b["slug"]: i for i, b in enumerate(sorted(boards_ouverts, key=lambda x: (-x["ouverts"], x["slug"])))}
    cartes.sort(key=lambda c: (
        ordre_board.get(c["board"], 99),
        PRIORITE_STATUT.get(c["statut"], 99),
        -c["maj_ts"],
        c["id"],
    ))

    comptes_total: dict[str, int] = {}
    for c in cartes:
        comptes_total[c["statut"]] = comptes_total.get(c["statut"], 0) + 1

    return {
        "v": 1,
        "genere": now.isoformat(timespec="seconds"),
        "genere_ts": now_ts,
        "total": len(cartes),
        "comptes": {s: comptes_total[s] for s in STATUTS_OUVERTS if s in comptes_total},
        "boards": boards_ouverts,
        "exclues": exclues,
        "relais": {"v": 2, "topic": sujet_relais()},
        "cartes": cartes,
    }


def ecrire_atomique(chemin: Path, texte: str) -> None:
    chemin.parent.mkdir(parents=True, exist_ok=True)
    tmp = chemin.with_name(chemin.name + ".tmp")
    with open(tmp, "w", encoding="utf-8", newline="\n") as f:
        f.write(texte)
    os.replace(tmp, chemin)


def publier(racine: Path, resume: str):
    def git(*a: str) -> subprocess.CompletedProcess:
        return subprocess.run(["git", "-C", str(racine), *a], capture_output=True, text=True, timeout=120)

    r = git("add", "kanban/data.json")
    if r.returncode != 0:
        raise Echec("git add : " + r.stderr.strip()[:200])
    r = git("diff", "--cached", "--quiet")
    if r.returncode == 0:
        print("data.json inchangé : rien à committer")
        return
    r = git("commit", "-m", f"kanban: relevé du {resume}")
    if r.returncode != 0:
        raise Echec("git commit : " + (r.stderr or r.stdout).strip()[:200])
    r = git("pull", "--rebase", "origin", "main")
    if r.returncode != 0:
        raise Echec("git pull --rebase : " + (r.stderr or r.stdout).strip()[:300])
    r = git("push", "origin", "main")
    if r.returncode != 0:
        raise Echec("git push : " + (r.stderr or r.stdout).strip()[:300])
    print("publié : commit et push sur origin/main")


def main() -> int:
    ap = argparse.ArgumentParser(description="Relevé des cartes ouvertes Hermes pour la carte r1 Kanban")
    ap.add_argument("--sortie", default=str(DEFAUT_SORTIE), help="dossier de sortie (défaut : kanban/ du dépôt)")
    ap.add_argument("--simuler", action="store_true", help="n'écrit rien, affiche le résumé")
    ap.add_argument("--publier", action="store_true", help="commit et push de kanban/data.json après écriture")
    a = ap.parse_args()

    sortie = Path(a.sortie).resolve()
    try:
        data = collecter()
    except Echec as e:
        print(f"ECHEC : {e} — data.json inchangé", file=sys.stderr)
        return 2

    resume = dt.datetime.fromtimestamp(data["genere_ts"], PARIS).strftime("%Y-%m-%d %H:%M")
    print(f"{data['total']} cartes ouvertes sur {len(data['boards'])} tableaux")
    print("statuts : " + ", ".join(f"{s}={n}" for s, n in data["comptes"].items()))
    print("tableaux : " + ", ".join(f"{b['slug']}={b['ouverts']}" for b in data["boards"]))
    if a.simuler:
        print("simulation : rien n'a été écrit")
        return 0

    try:
        ch = _module_chiffrement()
        code = ch.code_des_cartes()
    except Echec as e:
        print(f"ECHEC : {e} — data.json inchangé", file=sys.stderr)
        return 2
    except Exception as e:
        print(f"ECHEC : code des cartes indisponible ({e}) — data.json inchangé", file=sys.stderr)
        return 2

    chemin = sortie / "data.json"
    ecrire_atomique(chemin, ch.chiffrer_json(data, code))
    print(f"écrit : {chemin} (chiffré)")

    if a.publier:
        try:
            publier(sortie.parent if (sortie.parent / ".git").exists() else RACINE_DEPOT, resume)
        except Echec as e:
            print(f"ECHEC publication : {e}", file=sys.stderr)
            return 3
    return 0


if __name__ == "__main__":
    sys.exit(main())
