#!/usr/bin/env python3
"""r1_kanban_releve.py — relevé automatique de la carte r1 « Kanban ».

Construit la source privée `/opt/data/r1-creations-prive/kanban/data.json` à partir
des tableaux Hermes kanban du fix, en lecture seule : `jules`, `labess`, `vente`,
`stores`, `usine`, `voxwrist` et `prod`. Toutes les cartes ouvertes (blocked,
triage, todo, ready, scheduled, review, running) sont relevées ; les cartes done
et archivées sont seulement comptées.

Chaque carte porte tableau, statut, titre, âge de mise à jour, motif de blocage
ou prochain pas, options de réponse (`choix`) quand la carte en propose, et le
sujet du relais des coches (nom privé, gardé dans /opt/data/secrets). Aucune
carte Hermes n'est modifiée. Ensuite, avec `--publier`, le script appelle
`r1_kanban_rapport.py --publier` (chiffrement AES-256-GCM avec le code lu dans
Vaultwarden, sel stable `kanban/sel.b64`, commit et push de `kanban/data.json`).
En cas d'échec de lecture ou de code illisible, la source et `kanban/data.json`
restent tels quels (code 2).

Usage :
  r1_kanban_releve.py                # écrit la source privée seule
  r1_kanban_releve.py --simuler      # affiche le résumé sans rien écrire
  r1_kanban_releve.py --publier      # source + chiffrement + commit/push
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

HERMES = [
    "docker", "exec", "-u", "hermes", "hermes",
    "/opt/hermes/.venv/bin/hermes", "kanban",
]
def _rapport() -> Path:
    """Le générateur r1_kanban_rapport.py, dans le dépôt (copie autonome à côté)."""
    voisin = ICI.with_name("r1_kanban_rapport.py")
    if ICI.parent.name == "outil" and (ICI.parent.parent / "creation.json").is_file():
        return voisin
    depot = Path("/opt/data/workspace/r1-creations/kanban/outil/r1_kanban_rapport.py")
    return depot if depot.is_file() else voisin


ICI = Path(__file__).resolve()
DEFAUT_SOURCE = Path("/opt/data/r1-creations-prive/kanban/data.json")
PARIS = ZoneInfo("Europe/Paris")

#: Sujet ntfy du relais des coches (nom privé, gardé dans /opt/data/secrets). Il est
#: écrit **dans** le relevé, donc dans l'enveloppe chiffrée : jamais en clair dans le
#: dépôt ni dans la page.
CONFIG_RELAIS = Path(os.environ.get("RELAIS_COCHES_CONFIG", "/opt/data/secrets/relais-coches.json"))

STATUTS_OUVERTS = ("blocked", "triage", "todo", "ready", "scheduled", "review", "running")
#: Tableaux relus, dans l'ordre d'affichage (les tableaux hors liste sont ignorés).
BOARDS_SURVEILLES = ("jules", "labess", "vente", "stores", "usine", "voxwrist", "prod")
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


def config_relais() -> dict:
    """Le sujet et la clé de signature du relais, ou des valeurs vides s'ils manquent.

    Le relais (démon `relais_coches.py` sur le fix) écoute ce sujet, vérifie la
    signature HMAC-SHA256 des messages et applique la coche au kanban. Ni le nom du
    sujet ni la clé ne sont publiés en clair : ils ne vivent que dans l'enveloppe
    chiffrée, ``"relais": {"v": 4, "topic": …, "cle": …}``.
    """
    try:
        with open(CONFIG_RELAIS, "r", encoding="utf-8") as f:
            conf = json.load(f)
        if not isinstance(conf, dict):
            conf = {}
    except (OSError, ValueError):
        conf = {}
    return {
        "v": 4,
        "topic": str(conf.get("topic") or "").strip(),
        "cle": str(conf.get("cle") or "").strip(),
    }


def collecter() -> dict:
    boards = lire_boards()
    now = dt.datetime.now(PARIS)
    now_ts = int(now.timestamp())

    boards_ouverts: list[dict] = []
    taches_ouvertes: list[dict] = []
    exclues = {"done": 0, "archivees": 0}
    for b in boards:
        if b["slug"] not in BOARDS_SURVEILLES:
            continue
        c = b["comptes"]
        exclues["done"] += int(c.get("done", 0))
        exclues["archivees"] += int(c.get("archived", 0))
        if not any(int(c.get(s, 0)) > 0 for s in STATUTS_OUVERTS):
            boards_ouverts.append({
                "slug": b["slug"],
                "nom": b["nom"],
                "ouverts": 0,
                "comptes": {},
            })
            continue
        taches = liste_board(b["slug"])
        ouvertes = [t for t in taches if t.get("status") in STATUTS_OUVERTS]
        if not ouvertes:
            boards_ouverts.append({
                "slug": b["slug"],
                "nom": b["nom"],
                "ouverts": 0,
                "comptes": {},
            })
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
        "relais": config_relais(),
        "cartes": cartes,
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
    ap = argparse.ArgumentParser(description="Relevé automatique de la carte r1 « Kanban »")
    ap.add_argument("--source", default=str(DEFAUT_SOURCE), help="data.json en clair (privé)")
    ap.add_argument("--simuler", action="store_true", help="n'écrit rien")
    ap.add_argument("--publier", action="store_true",
                    help="chiffre et publie kanban/data.json après le relevé")
    a = ap.parse_args()

    try:
        data = collecter()
    except Echec as e:
        print(f"ECHEC : {e} — source et data.json inchangés", file=sys.stderr)
        return 2

    print(f"{data['total']} cartes ouvertes sur {len(data['boards'])} tableaux")
    print("statuts : " + ", ".join(f"{s}={n}" for s, n in data["comptes"].items()))
    print("tableaux : " + ", ".join(f"{b['slug']}={b['ouverts']}" for b in data["boards"]))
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
