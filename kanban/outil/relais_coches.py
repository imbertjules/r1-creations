#!/usr/bin/env python3
"""relais_coches.py — reporte sur le kanban Hermes les coches de la carte r1 « Kanban ».

La page r1 est statique (GitHub Pages, sans backend) : elle ne peut rien écrire sur le
fix. Quand Jules coche une carte, ou retient une option sur une carte à choix, elle
publie donc un message court sur un sujet ntfy privé, et ce démon l'applique au tableau
Hermes :

    commentaire signé « Réponse Jules : … » (reponse_signee v2, par
    decisions_ouvertes.repondre), puis assignation de l'exécutant, puis déblocage.

Trois messages sur le même sujet :

    {"v":1,"b":"default","t":"t_…","ts":…}                    → « fait — coché sur le r1 »
    {"v":2,"b":"default","t":"t_…","ts":…,"c":"…","i":2}      → « <option> — choisi sur le r1 »
    {"v":3,"b":"default","t":"t_…","ts":…}                    → « annulé sur le r1 »

Dans le second cas, `c` est le texte de l'option telle qu'elle est écrite dans la carte
(ligne « Choix : ») ; la page l'affiche, Jules la retient, le commentaire la reprend.

Le troisième message est l'annulation d'une coche décochée sur le r1 : le relais écrit
un simple commentaire « annulé sur le r1 le … » (auteur `relais`), **sans** assigner ni
débloquer — un déblocage déjà fait ne se refait pas. Une annulation sans coche préalable
(aucun commentaire « coché sur le r1 » / « choisi sur le r1 » sur la carte) est ignorée.

Le nom du sujet n'existe qu'à deux endroits : ce fichier de configuration
(/opt/data/secrets/relais-coches.json, 0600 hermes) et l'intérieur de
`kanban/data.json`, qui est chiffré AES-256-GCM. Il n'apparaît ni dans le dépôt ni
dans la page en clair : sans le code des cartes, on ne peut ni le lire ni publier
dessus.

Transport : une seule connexion tenue ouverte sur `https://ntfy.sh/<sujet>/json`
(le serveur envoie chaque message dès sa publication, plus un signe de vie toutes les
45 s). Rien n'est ouvert sur le fix, aucun port n'est exposé. Le message est gardé par
ntfy douze heures : après une coupure, le relais reprend au dernier identifiant traité
et rattrape ce qu'il a manqué.

Garde-fous, dans cet ordre :

- le message doit porter un tableau, une carte `t_…` et un horodatage de moins d'une
  heure (un message rejoué plus tard ne fait rien) ;
- chaque identifiant de message n'est traité qu'une fois (état sur disque, écrit après
  chaque message) ;
- six coches au maximum par minute ;
- `repondre` refuse de lui-même une carte qui n'est plus en attente (blocked /
  needs_input / triage) : une coche arrivée deux fois ne débloque rien deux fois ;
- la coche n'est jamais appliquée si la carte est introuvable.

Usage :
    relais_coches.py                # boucle (service systemd relais-coches)
    relais_coches.py --une-passe    # un relevé immédiat, puis sortir
    relais_coches.py --simuler      # dit ce qu'il ferait, n'écrit rien
"""
from __future__ import annotations

import argparse
import datetime as dt
import importlib.util
import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from zoneinfo import ZoneInfo

ICI = Path(__file__).resolve().parent
CONFIG = Path(os.environ.get("RELAIS_COCHES_CONFIG", "/opt/data/secrets/relais-coches.json"))
ETAT = Path(os.environ.get("RELAIS_COCHES_ETAT", "/opt/data/state/relais-coches.json"))
JOURNAL = Path(os.environ.get("RELAIS_COCHES_JOURNAL", "/opt/data/logs/relais-coches.log"))
NTFY = os.environ.get("RELAIS_COCHES_NTFY", "https://ntfy.sh").rstrip("/")

PARIS = ZoneInfo("Europe/Paris")
FENETRE = 3600           # un message plus vieux qu'une heure n'est pas appliqué
MAX_PAR_MINUTE = 6
TRAITES_MAX = 200
ATTENTE_FLUX = 120.0     # ntfy envoie un signe de vie toutes les 45 s

BOARD_RE = re.compile(r"[A-Za-z0-9_-]{1,64}")
TASK_RE = re.compile(r"t_[A-Za-z0-9]{4,}")
CONTROL_RE = re.compile(r"[\x00-\x1f\x7f]")
#: Longueur maximale du texte d'option retenu (avant « — choisi sur le r1 le … »).
OPTION_MAX_LEN = 200
#: Versions du message court : 1 coche, 2 réponse à choix, 3 annulation de coche.
VERSIONS = (1, 2, 3)


# ------------------------------------------------------------------ outils

def journaliser(message: str) -> None:
    """Une ligne horodatée dans le journal du relais (et sur la sortie standard)."""
    ligne = "%s %s" % (dt.datetime.now(PARIS).strftime("%Y-%m-%d %H:%M:%S"), message)
    print(ligne, flush=True)
    try:
        JOURNAL.parent.mkdir(parents=True, exist_ok=True)
        with open(JOURNAL, "a", encoding="utf-8") as f:
            f.write(ligne + "\n")
    except OSError:
        pass


def lire_config() -> dict:
    with open(CONFIG, "r", encoding="utf-8") as f:
        conf = json.load(f)
    sujet = str(conf.get("topic") or "").strip()
    if not sujet:
        raise SystemExit("relais-coches : aucun sujet dans %s" % CONFIG)
    return {"topic": sujet}


def lire_etat() -> dict:
    try:
        with open(ETAT, "r", encoding="utf-8") as f:
            etat = json.load(f)
        if not isinstance(etat, dict):
            raise ValueError
    except (OSError, ValueError):
        etat = {}
    etat.setdefault("dernier", "")
    etat.setdefault("dernier_ts", 0)
    etat.setdefault("traites", [])
    etat.setdefault("journal", [])
    return etat


def ecrire_etat(etat: dict) -> None:
    etat["traites"] = list(etat["traites"])[-TRAITES_MAX:]
    etat["journal"] = list(etat.get("journal", []))[-50:]
    ETAT.parent.mkdir(parents=True, exist_ok=True)
    tmp = ETAT.with_name(ETAT.name + ".tmp")
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(etat, f, ensure_ascii=False, indent=1)
    os.replace(tmp, ETAT)


def module_file():
    """Le module d'écriture des décisions (commentaire signé, assignation, déblocage)."""
    chemin = ICI / "decisions_ouvertes.py"
    if not chemin.is_file():
        raise SystemExit("relais-coches : decisions_ouvertes.py introuvable dans %s" % ICI)
    spec = importlib.util.spec_from_file_location("decisions_ouvertes_relais", chemin)
    if spec is None or spec.loader is None:
        raise SystemExit("relais-coches : decisions_ouvertes.py illisible")
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


# ------------------------------------------------------------------ messages

def _adresse(sujet: str, depuis: str, mode: str = "") -> str:
    return "%s/%s/json?%ssince=%s" % (NTFY, urllib.parse.quote(sujet), mode,
                                      urllib.parse.quote(depuis))


def flux(sujet: str, depuis: str, attente: float = ATTENTE_FLUX):
    """Les messages du sujet au fil de l'eau : une seule connexion tenue ouverte."""
    requete = urllib.request.Request(_adresse(sujet, depuis),
                                     headers={"User-Agent": "relais-coches/1"})
    with urllib.request.urlopen(requete, timeout=attente) as reponse:
        for brute in reponse:
            ligne = brute.decode("utf-8", "replace").strip()
            if not ligne:
                continue
            try:
                objet = json.loads(ligne)
            except ValueError:
                continue
            if isinstance(objet, dict):
                yield objet


def relever(sujet: str, depuis: str, attente: float = 25.0) -> list[dict]:
    """Les messages déjà publiés depuis `depuis` (relevé unique, pour --une-passe)."""
    requete = urllib.request.Request(_adresse(sujet, depuis, "poll=1&"),
                                     headers={"User-Agent": "relais-coches/1"})
    with urllib.request.urlopen(requete, timeout=attente) as reponse:
        brut = reponse.read().decode("utf-8", "replace")
    messages = []
    for ligne in brut.splitlines():
        ligne = ligne.strip()
        if not ligne:
            continue
        try:
            objet = json.loads(ligne)
        except ValueError:
            continue
        if isinstance(objet, dict):
            messages.append(objet)
    return messages


def lire_coche(message: dict):
    """(tableau, carte, horodatage, texte de l'option, genre) d'un message, ou None.

    Trois formes sur le même sujet :
    - coche d'une carte simple : ``{"v":1,"b","t","ts"}`` — la réponse est « fait » ;
    - réponse à une carte à choix : ``{"v":2,"b","t","ts","c":"texte de l'option","i":n}``
      — ``c`` est le texte de l'option telle qu'elle est écrite dans la carte ;
    - annulation d'une coche : ``{"v":3,"b","t","ts"}`` — commentaire « annulé sur le r1 ».

    ``genre`` vaut « coche », « reponse » ou « annulation ». Une version inconnue est
    écartée : un relais ancien ne doit jamais lire un message neuf comme une coche.
    """
    try:
        corps = json.loads(message.get("message") or "")
    except ValueError:
        return None
    if not isinstance(corps, dict):
        return None
    board = str(corps.get("b") or "").strip()
    task = str(corps.get("t") or "").strip()
    try:
        quand = int(corps.get("ts") or 0)
    except (TypeError, ValueError):
        return None
    try:
        version = int(corps.get("v") or 1)
    except (TypeError, ValueError):
        return None
    if version not in VERSIONS:
        return None
    choix = " ".join(str(corps.get("c") or "").split())
    if not BOARD_RE.fullmatch(board) or not TASK_RE.fullmatch(task):
        return None
    if not quand:
        return None
    if version == 3:
        return board, task, quand, "", "annulation"
    if version == 2 and choix:
        return board, task, quand, choix, "reponse"
    return board, task, quand, "", "coche"


#: Marques laissées par le relais sur une carte qu'il a débloquée sur coche / réponse.
MARQUES_COCHE = ("coché sur le r1", "choisi sur le r1")


def commentaires_de(module, board: str, task: str) -> list[dict]:
    """Les commentaires d'une carte, lus en lecture seule par le module d'écriture."""
    for nom in ("_commentaires", "commentaires"):
        fonction = getattr(module, nom, None)
        if callable(fonction):
            try:
                return list(fonction(board, task) or [])
            except Exception:
                return []
    return []


def coche_prealable(module, board: str, task: str) -> bool:
    """Vrai si le relais a déjà appliqué une coche ou une réponse sur cette carte.

    C'est le seul cas où une annulation a quelque chose à dire : sans coche préalable,
    elle est ignorée (rien n'a été débloqué, rien à annuler).
    """
    for commentaire in commentaires_de(module, board, task):
        if isinstance(commentaire, dict):
            texte = " ".join(str(commentaire.get("body") or commentaire.get("texte") or "").split())
        else:
            texte = str(commentaire or "")
        if any(marque in texte for marque in MARQUES_COCHE):
            return True
    return False


def annuler(module, board: str, task: str, quand: int, simuler: bool):
    """Écrit le commentaire « annulé sur le r1 » — jamais d'assignation ni de déblocage."""
    moment = dt.datetime.fromtimestamp(quand, PARIS).strftime("%d/%m/%Y à %H:%M")
    texte = "annulé sur le r1 le %s" % moment
    if not coche_prealable(module, board, task):
        return False, "annulation ignorée : pas de coche préalable"
    if simuler:
        return True, "simulation : commentaire « %s » sur %s/%s (rien écrit, aucun déblocage)" % (
            texte, board, task)
    cli = getattr(module, "_cli_kanban", None)
    if not callable(cli):
        return False, "annulation non écrite : commentaire indisponible"
    code, detail = cli(board, ["comment", task, texte, "--author", "relais"])
    if code != 0:
        return False, "commentaire d'annulation refusé : " + (detail or "code %s" % code)
    return True, "commentaire écrit (« %s »), aucun déblocage" % texte


def appliquer(module, board: str, task: str, quand: int, choix: str, simuler: bool,
              genre: str = "coche"):
    """Écrit la réponse de Jules et débloque la carte (jamais deux fois).

    Pour un message d'annulation (v3), écrit seulement le commentaire « annulé sur le r1 ».
    """
    if genre == "annulation":
        return annuler(module, board, task, quand, simuler)
    moment = dt.datetime.fromtimestamp(quand, PARIS).strftime("%d/%m/%Y à %H:%M")
    if choix:
        texte = "%s — choisi sur le r1 le %s" % (choix, moment)
    else:
        texte = "fait — coché sur le r1 le %s" % moment
    if simuler:
        return True, "simulation : « %s » sur %s/%s (rien écrit)" % (texte, board, task)
    return module.repondre(board, task, texte, libre=True)


# ------------------------------------------------------------------ traitement

def traiter(message: dict, module, etat: dict, simuler: bool) -> None:
    if message.get("event") != "message":
        return
    mid = str(message.get("id") or "")
    if not mid or mid in etat["traites"]:
        return
    coche = lire_coche(message)
    if coche is None:
        etat["traites"].append(mid)
        journaliser("message %s ignoré : pas une coche lisible" % mid)
        return
    board, task, quand, choix, genre = coche
    if choix and (len(choix) > OPTION_MAX_LEN or CONTROL_RE.search(choix)):
        etat["traites"].append(mid)
        journaliser("message %s refusé : option illisible (%d caractères)"
                    % (mid, len(choix)))
        return
    age = abs(time.time() - quand)
    if age > FENETRE:
        etat["traites"].append(mid)
        journaliser("message %s ignoré : horodatage vieux de %d s (%s/%s)"
                    % (mid, int(age), board, task))
        return
    recents = [t for t in etat["journal"] if time.time() - float(t.get("quand") or 0) < 60]
    if len(recents) >= MAX_PAR_MINUTE:
        journaliser("message %s refusé : plus de %d coches par minute" % (mid, MAX_PAR_MINUTE))
        return
    try:
        ok, detail = appliquer(module, board, task, quand, choix, simuler, genre)
    except Exception as exc:  # panne imprévue : on la dit, on ne rejoue pas
        ok, detail = False, "exception %s : %s" % (type(exc).__name__, str(exc)[:200])
    etat["traites"].append(mid)
    etat["journal"].append({"quand": time.time(), "board": board, "task": task,
                            "genre": genre, "ok": bool(ok), "detail": str(detail)[:300]})
    if ok:
        journaliser("OK %s/%s — %s" % (board, task, detail))
    elif str(detail).startswith("annulation ignorée"):
        journaliser("IGNORE %s/%s — %s" % (board, task, detail))
    else:
        journaliser("ECHEC %s/%s — %s" % (board, task, detail))


def depuis_etat(etat: dict) -> str:
    """Le point de reprise : un horodatage Unix (toujours valable), pas un identifiant."""
    try:
        quand = int(etat.get("dernier_ts") or 0)
    except (TypeError, ValueError):
        quand = 0
    return str(quand or int(time.time()) - 60)


def une_passe(module, etat: dict, simuler: bool, sujet: str) -> int:
    depuis = depuis_etat(etat)
    messages = relever(sujet, depuis)
    for message in messages:
        traiter(message, module, etat, simuler)
        if message.get("id"):
            etat["dernier"] = str(message["id"])
            etat["dernier_ts"] = int(message.get("time") or time.time())
    if messages:
        ecrire_etat(etat)
    return len(messages)


def main() -> int:
    ap = argparse.ArgumentParser(description="Relais des coches r1 vers le kanban Hermes")
    ap.add_argument("--une-passe", action="store_true", help="un seul relevé, puis sortir")
    ap.add_argument("--simuler", action="store_true", help="dire ce qui serait fait, sans écrire")
    a = ap.parse_args()

    conf = lire_config()
    os.environ.setdefault("HERMES_KANBAN_HOME", "/opt/data")
    os.environ.setdefault("HERMES_HOME", "/opt/data")
    module = module_file()
    etat = lire_etat()

    if a.une_passe:
        n = une_passe(module, etat, a.simuler, conf["topic"])
        journaliser("une passe : %d message(s) relevé(s)" % n)
        return 0

    journaliser("relais démarré (sujet de %d caractères, connexion tenue ouverte)"
                % len(conf["topic"]))
    attente = 2.0
    while True:
        depuis = depuis_etat(etat)
        try:
            for message in flux(conf["topic"], depuis):
                traiter(message, module, etat, a.simuler)
                if message.get("id"):
                    etat["dernier"] = str(message["id"])
                    etat["dernier_ts"] = int(message.get("time") or time.time())
                    ecrire_etat(etat)
                attente = 2.0
            time.sleep(1)          # flux fermé proprement : on se rebranche
        except urllib.error.HTTPError as exc:
            # 429 = trop de requêtes côté ntfy : on laisse passer la minute.
            delai = 60.0 if exc.code == 429 else attente
            journaliser("sujet refusé (HTTP %s) — nouvel essai dans %.0f s" % (exc.code, delai))
            time.sleep(delai)
            attente = min(attente * 2, 60.0)
        except (urllib.error.URLError, OSError, TimeoutError) as exc:
            journaliser("sujet injoignable (%s) — nouvel essai dans %.0f s"
                        % (type(exc).__name__, attente))
            time.sleep(attente)
            attente = min(attente * 2, 60.0)
        except Exception as exc:  # on ne meurt pas sur une erreur imprévue
            journaliser("erreur %s : %s" % (type(exc).__name__, str(exc)[:200]))
            time.sleep(attente)
            attente = min(attente * 2, 60.0)


if __name__ == "__main__":
    sys.exit(main())
