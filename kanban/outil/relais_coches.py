#!/usr/bin/env python3
"""relais_coches.py — reporte sur le kanban Hermes les coches de la carte r1 « Kanban ».

La page r1 est statique (GitHub Pages, sans backend) : elle ne peut rien écrire sur le
fix. Quand Jules coche une carte, ou retient une option sur une carte à choix, elle
publie donc un message court sur un sujet ntfy privé, et ce démon l'applique au tableau
Hermes :

    commentaire signé « Réponse Jules : … » (reponse_signee v2, par
    decisions_ouvertes.repondre), puis assignation de l'exécutant, puis déblocage.

Trois messages sur le même sujet, tous en v4 (signés) :

    {"v":4,"g":"coche","b":"default","t":"t_…","ts":…,"i":0,"s":"…"}       → « fait — coché sur le r1 »
    {"v":4,"g":"reponse","b":"default","t":"t_…","ts":…,"i":2,"s":"…"}     → « <option 2> — choisi sur le r1 »
    {"v":4,"g":"annulation","b":"default","t":"t_…","ts":…,"i":0,"s":"…"}  → « annulé sur le r1 »

`s` est la signature HMAC-SHA256 en base64 (clé de 32 octets, champ `cle` de
/opt/data/secrets/relais-coches.json) de la chaîne fixe `v|b|t|ts|i`. Une réponse ne porte
plus le texte de l'option : le relais relit l'option `i` (1 à n) dans la carte Hermès et
refuse un numéro inconnu. Tout message sans signature valide, de version inconnue, ou sur
un tableau hors de la liste blanche (`BOARDS_SURVEILLES`, celle du relevé kanban) est
refusé et journalisé « IGNORE … ».

Le troisième message est l'annulation d'une coche décochée sur le r1 : le relais écrit
un simple commentaire « annulé sur le r1 le … » (auteur `relais`), **sans** assigner ni
débloquer — un déblocage déjà fait ne se refait pas. Une annulation sans coche préalable
(aucun commentaire « coché sur le r1 » / « choisi sur le r1 » sur la carte) est ignorée.

Le nom du sujet et la clé de signature n'existent qu'à deux endroits : le fichier de
configuration (/opt/data/secrets/relais-coches.json, 0600 hermes — la clé y est créée au
démarrage si elle manque) et l'intérieur de `kanban/data.json`, qui est chiffré
AES-256-GCM. Ils n'apparaissent ni dans le dépôt ni dans la page en clair : sans le code
des cartes, on ne peut ni les lire ni publier dessus.

Transport : une seule connexion tenue ouverte sur `https://ntfy.sh/<sujet>/json`
(le serveur envoie chaque message dès sa publication, plus un signe de vie toutes les
45 s). Rien n'est ouvert sur le fix, aucun port n'est exposé. Le message est gardé par
ntfy douze heures : après une coupure, le relais reprend au dernier identifiant traité
et rattrape ce qu'il a manqué.

Garde-fous, dans cet ordre :

- signature HMAC-SHA256 valide, version 4, tableau dans la liste blanche du relevé ;
- le message doit porter un tableau, une carte `t_…` et un horodatage de moins d'une
  heure (un message rejoué plus tard ne fait rien) ;
- chaque identifiant de message n'est traité qu'une fois (état sur disque, écrit après
  chaque message) ;
- six coches au maximum par minute ; un message refusé pour quota (local, ou HTTP 429
  côté Hermès/ntfy) est gardé pour être rejoué au tour suivant ;
- `repondre` refuse de lui-même une carte qui n'est plus en attente (blocked /
  needs_input / triage) : une coche arrivée deux fois ne débloque rien deux fois ;
- la coche n'est jamais appliquée si la carte est introuvable.

Usage :
    relais_coches.py                # boucle (service systemd relais-coches)
    relais_coches.py --une-passe    # un relevé immédiat, puis sortir
    relais_coches.py --simuler      # dit ce qu'il ferait, n'écrit rien
    relais_coches.py --simuler --messages essai.jsonl   # messages d'essai locaux
"""
from __future__ import annotations

import argparse
import base64
import datetime as dt
import hashlib
import hmac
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
#: Version courante des messages courts : 4 (signée, option par numéro).
VERSION = 4
#: Versions acceptées : une seule. v1 à v3 (non signées) sont refusées.
VERSIONS = (VERSION,)
#: Longueur de la clé de signature, en octets.
CLE_LEN = 32
#: Tableaux surveillés, identiques à BOARDS_SURVEILLES de r1_kanban_releve.py.
BOARDS_SURVEILLES = ("jules", "labess", "vente", "stores", "usine", "voxwrist", "prod")
GENRES = ("coche", "reponse", "annulation")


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


def _cle_octets(texte) -> bytes | None:
    """Décode une clé base64 : 32 octets exactement, sinon None."""
    if not isinstance(texte, str) or not texte.strip():
        return None
    try:
        brut = base64.b64decode(texte.strip(), validate=True)
    except Exception:
        return None
    return brut if len(brut) == CLE_LEN else None


def _ecrire_config(conf: dict) -> None:
    CONFIG.parent.mkdir(parents=True, exist_ok=True)
    tmp = CONFIG.with_name(CONFIG.name + ".tmp")
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(conf, f, ensure_ascii=False, indent=2)
        f.write("\n")
    try:
        os.chmod(tmp, 0o600)
    except OSError:
        pass
    os.replace(tmp, CONFIG)
    try:
        os.chmod(CONFIG, 0o600)
    except OSError:
        pass


def lire_config() -> dict:
    """Sujet et clé de signature (32 octets, base64) lus au démarrage.

    Si `cle` manque ou n'est pas une clé de 32 octets, elle est tirée au hasard et
    réécrite dans le fichier, gardé en droits 600. La clé ne va jamais au dépôt.
    Rend {"topic": str, "cle": bytes, "cle_b64": str}.
    """
    with open(CONFIG, "r", encoding="utf-8") as f:
        conf = json.load(f)
    if not isinstance(conf, dict):
        raise SystemExit("relais-coches : configuration illisible dans %s" % CONFIG)
    sujet = str(conf.get("topic") or "").strip()
    if not sujet:
        raise SystemExit("relais-coches : aucun sujet dans %s" % CONFIG)
    cle = _cle_octets(conf.get("cle"))
    if cle is None:
        cle = os.urandom(CLE_LEN)
        conf["cle"] = base64.b64encode(cle).decode("ascii")
        try:
            _ecrire_config(conf)
        except OSError as exc:
            raise SystemExit("relais-coches : clé impossible à écrire dans %s (%s)"
                             % (CONFIG, exc))
        journaliser("clé de signature absente : nouvelle clé de %d octets créée dans %s (0600)"
                    % (CLE_LEN, CONFIG))
    else:
        try:
            os.chmod(CONFIG, 0o600)
        except OSError:
            pass
    return {"topic": sujet, "cle": cle,
            "cle_b64": base64.b64encode(cle).decode("ascii")}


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
    etat.setdefault("attente", [])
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
    chemins = [ICI / "decisions_ouvertes.py", Path("/opt/data/scripts/decisions_ouvertes.py")]
    chemin = next((c for c in chemins if c.is_file()), None)
    if chemin is None:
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


def chaine_signature(version: int, board: str, task: str, quand: int, i: int) -> str:
    """Chaîne fixe signée : ``v|b|t|ts|i``."""
    return "%d|%s|%s|%d|%d" % (int(version), board, task, int(quand), int(i))


def signer(version: int, board: str, task: str, quand: int, i: int, cle: bytes) -> str:
    """Signature HMAC-SHA256 en base64 de la chaîne fixe, avec la clé de 32 octets."""
    message = chaine_signature(version, board, task, quand, i).encode("utf-8")
    return base64.b64encode(hmac.new(cle, message, hashlib.sha256).digest()).decode("ascii")


def signature_valide(corps: dict, cle: bytes | None) -> bool:
    if not cle or len(cle) != CLE_LEN:
        return False
    sig = corps.get("s")
    if not isinstance(sig, str) or not sig.strip():
        return False
    try:
        attendu = signer(int(corps.get("v")), str(corps.get("b") or "").strip(),
                         str(corps.get("t") or "").strip(), int(corps.get("ts") or 0),
                         int(corps.get("i") or 0), cle)
    except (TypeError, ValueError):
        return False
    return hmac.compare_digest(sig.strip(), attendu)


def analyser_message(message: dict, cle: bytes | None = None):
    """(coche, raison) : coche = (board, task, quand, i, genre) ou None + motif de refus.

    Refuse, avec la raison en clair pour le journal : JSON illisible, version absente ou
    inconnue (v1 à v3 comprises), tableau/carte/horodatage invalides, signature absente
    ou fausse, tableau hors de la liste blanche. Pour une réponse, `i` est le numéro
    d'option (1 à n) ; pour une coche ou une annulation, i vaut 0.
    """
    try:
        corps = json.loads((message or {}).get("message") or "")
    except (TypeError, ValueError):
        return None, "pas une coche lisible (JSON invalide)"
    if not isinstance(corps, dict):
        return None, "pas une coche lisible (JSON objet attendu)"
    board = str(corps.get("b") or "").strip()
    task = str(corps.get("t") or "").strip()
    try:
        quand = int(corps.get("ts") or 0)
    except (TypeError, ValueError):
        return None, "horodatage illisible"
    try:
        version = int(corps.get("v"))
    except (TypeError, ValueError):
        return None, "version absente ou illisible"
    if version not in VERSIONS:
        return None, "version inconnue (v=%s, attendu v=%d)" % (version, VERSION)
    if not BOARD_RE.fullmatch(board) or not TASK_RE.fullmatch(task):
        return None, "tableau ou carte invalide"
    if not quand:
        return None, "horodatage absent"
    try:
        i = int(corps.get("i") or 0)
    except (TypeError, ValueError):
        return None, "numéro d'option illisible"
    genre = str(corps.get("g") or "").strip()
    if not genre:
        genre = "reponse" if i >= 1 else "coche"
    if genre not in GENRES:
        return None, "genre inconnu (%s)" % genre
    if genre == "reponse" and i < 1:
        return None, "option inconnue (i=%d)" % i
    if genre != "reponse" and i:
        return None, "numéro d'option inattendu pour %s (i=%d)" % (genre, i)
    sig = corps.get("s")
    if not isinstance(sig, str) or not sig.strip():
        return None, "signature absente"
    if not signature_valide(corps, cle):
        return None, "signature invalide"
    if board not in BOARDS_SURVEILLES:
        return None, "tableau hors liste blanche (%s)" % board
    return (board, task, quand, i, genre), ""


def lire_coche(message: dict, cle: bytes | None = None):
    """(tableau, carte, horodatage, numéro d'option, genre) d'un message v4 signé, ou None.

    Message : ``{"v":4,"g":"coche"|"reponse"|"annulation","b","t","ts","i","s"}``.
    ``s`` est la signature HMAC-SHA256 en base64 de ``v|b|t|ts|i``. Le texte de l'option
    ne circule plus : pour une réponse, ``i`` est relu dans la carte Hermès par le
    relais. Une version v1 à v3, une signature absente ou fausse sont écartées.
    """
    coche, _ = analyser_message(message, cle)
    return coche


def options_de_carte(module, board: str, task: str) -> list[str]:
    """Les options de la carte Hermès, relues à la source (lignes « Choix : »).

    Utilise le même découpage que le relevé kanban (`r1_kanban_releve.options_de_carte`)
    pour que le numéro `i` envoyé par la carte désigne exactement l'option affichée.
    """
    carte = None
    fonction = getattr(module, "carte_unique", None)
    if callable(fonction):
        try:
            carte = fonction(board, task)
        except Exception:
            carte = None
    if not isinstance(carte, dict):
        return []
    tache = {"body": carte.get("body") or ""}
    show = {"comments": commentaires_de(module, board, task)}
    try:
        import r1_kanban_releve as releve
        return [str(o) for o in releve.options_de_carte(tache, show)]
    except Exception:
        parseur = getattr(module, "options_carte", None)
        if callable(parseur):
            try:
                return [str(o) for o in (parseur(tache["body"]) or [])]
            except Exception:
                return []
        return []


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

    Pour un message d'annulation (v4 signé), écrit seulement le commentaire « annulé sur le r1 ».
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

def _marquer(etat: dict, mid: str) -> None:
    if mid and mid not in etat["traites"]:
        etat["traites"].append(mid)


def _mettre_en_attente(etat: dict, message: dict) -> None:
    """Garde un message refusé pour quota pour le rejouer au tour suivant."""
    mid = str((message or {}).get("id") or "")
    attente = etat.setdefault("attente", [])
    if mid and not any(isinstance(m, dict) and str(m.get("id") or "") == mid for m in attente):
        attente.append(message)
        if len(attente) > 50:
            del attente[:-50]


def _est_quota(detail) -> bool:
    texte = str(detail or "").lower()
    return ("429" in texte or "too many requests" in texte or
            "trop de requêtes" in texte or "rate limit" in texte)


def _traiter_message(message: dict, module, etat: dict, simuler: bool,
                     cle: bytes | None = None) -> None:
    if not isinstance(message, dict) or message.get("event") != "message":
        return
    mid = str(message.get("id") or "")
    if not mid or mid in etat["traites"]:
        return
    coche, raison = analyser_message(message, cle)
    if coche is None:
        _marquer(etat, mid)
        journaliser("IGNORE %s — %s" % (mid, raison))
        return
    board, task, quand, i, genre = coche
    choix = ""
    if genre == "reponse":
        options = options_de_carte(module, board, task)
        if i < 1 or i > len(options):
            _marquer(etat, mid)
            journaliser("IGNORE %s — option inconnue (i=%d, %d option(s) sur %s/%s)"
                        % (mid, i, len(options), board, task))
            return
        choix = " ".join(options[i - 1].split())
        if not choix or len(choix) > OPTION_MAX_LEN or CONTROL_RE.search(choix):
            _marquer(etat, mid)
            journaliser("IGNORE %s — option illisible (%d caractères) sur %s/%s"
                        % (mid, len(choix), board, task))
            return
    age = abs(time.time() - quand)
    if age > FENETRE:
        _marquer(etat, mid)
        journaliser("IGNORE %s — horodatage vieux de %d s (%s/%s)"
                    % (mid, int(age), board, task))
        return
    recents = [t for t in etat["journal"] if time.time() - float(t.get("quand") or 0) < 60]
    if len(recents) >= MAX_PAR_MINUTE:
        _mettre_en_attente(etat, message)
        journaliser("IGNORE %s — plus de %d messages par minute (%s/%s), rejoué au tour suivant"
                    % (mid, MAX_PAR_MINUTE, board, task))
        return
    try:
        ok, detail = appliquer(module, board, task, quand, choix, simuler, genre)
    except Exception as exc:  # panne imprévue : on la dit, on ne rejoue pas
        ok, detail = False, "exception %s : %s" % (type(exc).__name__, str(exc)[:200])
    if not ok and _est_quota(detail):
        _mettre_en_attente(etat, message)
        journaliser("IGNORE %s — quota HTTP 429 (%s/%s) : %s, rejoué au tour suivant"
                    % (mid, board, task, str(detail)[:200]))
        return
    _marquer(etat, mid)
    etat["journal"].append({"quand": time.time(), "board": board, "task": task,
                            "genre": genre, "ok": bool(ok), "detail": str(detail)[:300]})
    if ok:
        journaliser("OK %s/%s — %s" % (board, task, detail))
    elif str(detail).startswith("annulation ignorée"):
        journaliser("IGNORE %s/%s — %s" % (board, task, detail))
    else:
        journaliser("ECHEC %s/%s — %s" % (board, task, detail))


def rejouer_attente(module, etat: dict, simuler: bool, cle: bytes | None = None) -> None:
    """Rejoue les messages gardés après un refus pour quota (au tour suivant)."""
    attente = list(etat.get("attente") or [])
    if not attente:
        return
    etat["attente"] = []
    for message in attente:
        if not isinstance(message, dict):
            continue
        mid = str(message.get("id") or "")
        if not mid or mid in etat["traites"]:
            continue
        _traiter_message(message, module, etat, simuler, cle)


def traiter(message: dict, module, etat: dict, simuler: bool,
            cle: bytes | None = None) -> None:
    etat.setdefault("attente", [])
    rejouer_attente(module, etat, simuler, cle)
    _traiter_message(message, module, etat, simuler, cle)


def depuis_etat(etat: dict) -> str:
    """Le point de reprise : un horodatage Unix (toujours valable), pas un identifiant."""
    try:
        quand = int(etat.get("dernier_ts") or 0)
    except (TypeError, ValueError):
        quand = 0
    return str(quand or int(time.time()) - 60)


def une_passe(module, etat: dict, simuler: bool, sujet: str,
              cle: bytes | None = None) -> int:
    rejouer_attente(module, etat, simuler, cle)
    depuis = depuis_etat(etat)
    try:
        messages = relever(sujet, depuis)
    except urllib.error.HTTPError as exc:
        if exc.code == 429:
            # Quota ntfy : rien n'est perdu, depuis_etat n'a pas avancé, on rejoue.
            journaliser("IGNORE relevé ntfy — quota HTTP 429, rejoué au tour suivant")
            ecrire_etat(etat)
            return 0
        raise
    for message in messages:
        traiter(message, module, etat, simuler, cle)
        if message.get("id"):
            etat["dernier"] = str(message["id"])
            etat["dernier_ts"] = int(message.get("time") or time.time())
    if messages or etat.get("attente"):
        ecrire_etat(etat)
    return len(messages)


def main() -> int:
    ap = argparse.ArgumentParser(description="Relais des coches r1 vers le kanban Hermes")
    ap.add_argument("--une-passe", action="store_true", help="un seul relevé, puis sortir")
    ap.add_argument("--simuler", action="store_true", help="dire ce qui serait fait, sans écrire")
    ap.add_argument("--messages", metavar="FICHIER",
                    help="messages ntfy d'essai (JSONL) à simuler, au lieu d'écouter le sujet")
    a = ap.parse_args()
    if a.messages and not a.simuler:
        raise SystemExit("relais-coches : --messages exige --simuler")

    conf = lire_config()
    os.environ.setdefault("HERMES_KANBAN_HOME", "/opt/data")
    os.environ.setdefault("HERMES_HOME", "/opt/data")
    module = module_file()
    etat = lire_etat()

    if a.messages:
        try:
            lignes = Path(a.messages).read_text(encoding="utf-8").splitlines()
        except OSError as exc:
            raise SystemExit("relais-coches : messages illisibles (%s)" % exc)
        n = 0
        for ligne in lignes:
            ligne = ligne.strip()
            if not ligne:
                continue
            try:
                message = json.loads(ligne)
            except ValueError:
                continue
            if isinstance(message, dict):
                message.setdefault("event", "message")
                traiter(message, module, etat, True, conf["cle"])
                n += 1
        journaliser("essai : %d message(s) simulé(s), rien écrit" % n)
        return 0

    if a.une_passe:
        n = une_passe(module, etat, a.simuler, conf["topic"], conf["cle"])
        journaliser("une passe : %d message(s) relevé(s)" % n)
        return 0

    journaliser("relais démarré (sujet de %d caractères, clé de %d octets, connexion tenue ouverte)"
                % (len(conf["topic"]), len(conf["cle"])))
    attente = 2.0
    while True:
        rejouer_attente(module, etat, a.simuler, conf["cle"])
        depuis = depuis_etat(etat)
        try:
            for message in flux(conf["topic"], depuis):
                traiter(message, module, etat, a.simuler, conf["cle"])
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
