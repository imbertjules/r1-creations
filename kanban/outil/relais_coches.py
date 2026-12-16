#!/usr/bin/env python3
"""relais_coches.py — reporte sur le kanban Hermes les coches de la carte r1 « Kanban ».

La page r1 est statique (GitHub Pages, sans backend) : elle ne peut rien écrire sur le
fix. Quand Jules coche une carte, elle publie donc un message court sur un sujet ntfy
privé, et ce démon l'applique au tableau Hermes :

    commentaire signé « Réponse Jules : … » (reponse_signee v2, par
    decisions_ouvertes.repondre), puis assignation de l'exécutant, puis déblocage.

Le nom du sujet n'existe qu'à deux endroits : ce fichier de configuration
(/opt/data/secrets/relais-coches.json, 0600 hermes) et l'intérieur de
`kanban/data.json`, qui est chiffré AES-256-GCM. Il n'apparaît ni dans le dépôt ni
dans la page en clair : sans le code des cartes, on ne peut ni le lire ni publier
dessus.

Garde-fous, dans cet ordre :

- le message doit porter un tableau, une carte `t_…` et un horodatage de moins d'une
  heure (un message rejoué plus tard ne fait rien) ;
- chaque identifiant de message n'est traité qu'une fois (état sur disque) ;
- six coches au maximum par minute ;
- `repondre` refuse de lui-même une carte qui n'est plus en attente (blocked /
  needs_input / triage) : une coche arrivée deux fois ne débloque rien deux fois ;
- la coche n'est jamais appliquée si la carte est introuvable.

Usage :
    relais_coches.py                # boucle (service systemd relais-coches)
    relais_coches.py --une-passe    # traite ce qui attend, puis sort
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
SONDAGE = 3.0            # secondes entre deux relevés du sujet
FENETRE = 3600           # un message plus vieux qu'une heure n'est pas appliqué
MAX_PAR_MINUTE = 6
TRAITES_MAX = 200

BOARD_RE = re.compile(r"[A-Za-z0-9_-]{1,64}")
TASK_RE = re.compile(r"t_[A-Za-z0-9]{4,}")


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

def relever(sujet: str, depuis: str, attente: float = 25.0) -> list[dict]:
    """Les messages du sujet publiés depuis `depuis` (identifiant ou horodatage)."""
    url = "%s/%s/json?poll=1&since=%s" % (NTFY, urllib.parse.quote(sujet), urllib.parse.quote(depuis))
    requete = urllib.request.Request(url, headers={"User-Agent": "relais-coches/1"})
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


def lire_coche(message: dict) -> tuple[str, str, int] | None:
    """(tableau, carte, horodatage) d'un message de coche, ou None si illisible."""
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
    if not BOARD_RE.fullmatch(board) or not TASK_RE.fullmatch(task):
        return None
    if not quand:
        return None
    return board, task, quand


def appliquer(module, board: str, task: str, quand: int, simuler: bool) -> tuple[bool, str]:
    """Écrit la réponse de Jules et débloque la carte (jamais deux fois)."""
    moment = dt.datetime.fromtimestamp(quand, PARIS).strftime("%d/%m/%Y à %H:%M")
    choix = "fait — coché sur le r1 le %s" % moment
    if simuler:
        return True, "simulation : « %s » sur %s/%s (rien écrit)" % (choix, board, task)
    return module.repondre(board, task, choix, libre=True)


# ------------------------------------------------------------------ boucle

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
    board, task, quand = coche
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
        ok, detail = appliquer(module, board, task, quand, simuler)
    except Exception as exc:  # panne imprévue : on la dit, on ne rejoue pas
        ok, detail = False, "exception %s : %s" % (type(exc).__name__, str(exc)[:200])
    etat["traites"].append(mid)
    etat["journal"].append({"quand": time.time(), "board": board, "task": task,
                            "ok": bool(ok), "detail": str(detail)[:300]})
    journaliser("%s %s/%s — %s" % ("OK" if ok else "ECHEC", board, task, detail))


def une_passe(module, etat: dict, simuler: bool, sujet: str) -> int:
    depuis = etat["dernier"] or str(int(time.time()) - 60)
    messages = relever(sujet, depuis)
    for message in messages:
        traiter(message, module, etat, simuler)
        if message.get("id"):
            etat["dernier"] = str(message["id"])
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

    journaliser("relais démarré (sujet %d caractères, relevé toutes les %.0f s)"
                % (len(conf["topic"]), SONDAGE))
    erreurs = 0
    while True:
        try:
            une_passe(module, etat, a.simuler, conf["topic"])
            if erreurs:
                journaliser("sujet de nouveau joignable")
            erreurs = 0
        except (urllib.error.URLError, OSError, TimeoutError) as exc:
            erreurs += 1
            if erreurs in (1, 10) or erreurs % 100 == 0:
                journaliser("sujet injoignable (%s), %d échec(s) — nouvel essai dans %.0f s"
                            % (type(exc).__name__, erreurs, SONDAGE * min(erreurs, 10)))
        except Exception as exc:  # on ne meurt pas sur une erreur imprévue
            journaliser("erreur %s : %s" % (type(exc).__name__, str(exc)[:200]))
        time.sleep(SONDAGE * (1 if erreurs == 0 else min(erreurs, 10)))


if __name__ == "__main__":
    sys.exit(main())
