#!/usr/bin/env python3
"""Chiffrement des donnees des cartes r1 protegees par code.

Enveloppe publiee (data.json) :
  {v, chiffre, kdf, iterations, sel, iv, donnees, tag}
  - AES-256-GCM, PBKDF2-HMAC-SHA256, sel 16 octets, iv 12 octets, tag 16 octets
  - sel, iv, donnees, tag en base64 standard.

Le code des cartes vit dans Vaultwarden (entree « r1-creations — code des cartes »),
lu avec la session /opt/data/.bw-session. Il n'est jamais ecrit dans le depot.
Variable d'environnement R1_CODE_CARTES : utilisee seulement pour les essais.
"""
from __future__ import annotations

import base64
import hashlib
import json
import os
import secrets
import subprocess
from pathlib import Path

from cryptography.hazmat.primitives.ciphers.aead import AESGCM

VERSION_ENV = 2
CHIFFRE = "AES-256-GCM"
KDF = "PBKDF2-HMAC-SHA256"
ITERATIONS = 150000
SEL_LEN = 16
SEL_FICHIER = "sel.b64"
IV_LEN = 12
TAG_LEN = 16

NOM_ENTREE_COFFRE = "r1-creations — code des cartes"
BW_BIN = "/opt/data/bin/bw-via-socks"
BW_SESSION_FILE = "/opt/data/.bw-session"
BW_APPDATA = "/opt/data/.bw-cli"


class CodeIndisponible(RuntimeError):
    """Le code des cartes n'a pas pu etre lu (coffre muet ou entree absente)."""


def _b64e(b: bytes) -> str:
    return base64.b64encode(b).decode("ascii")


def _b64d(s: str) -> bytes:
    return base64.b64decode(str(s).encode("ascii"))


def deriver(code: str, sel: bytes, iterations: int = ITERATIONS) -> bytes:
    return hashlib.pbkdf2_hmac("sha256", str(code).encode("utf-8"), sel, iterations, 32)


def sel_de_carte(dossier, chemin_enveloppe=None) -> bytes:
    """Sel stable d'une carte : le même à chaque réécriture de data.json.

    Sans sel stable, chaque réécriture en fabriquait un neuf : la clé dérivée du
    code changeait donc à chaque relevé, et la carte du r1 redemandait le code
    (verrou.js oublie la clé mémorisée quand elle ne déchiffre plus).

    Ordre : `dossier/sel.b64` s'il existe, sinon le sel de l'enveloppe déjà
    publiée (`data.json`, pour ne pas invalider la clé déjà mémorisée sur le r1),
    sinon un sel neuf — écrit dans `sel.b64` dans les deux derniers cas.
    """
    dossier = Path(dossier)
    fichier = dossier / SEL_FICHIER
    try:
        sel = _b64d(fichier.read_text(encoding="ascii").strip())
        if len(sel) == SEL_LEN:
            return sel
    except (OSError, ValueError):
        pass
    enveloppe = Path(chemin_enveloppe) if chemin_enveloppe else dossier / "data.json"
    try:
        publie = json.loads(enveloppe.read_text(encoding="utf-8")).get("sel")
        sel = _b64d(publie)
        if len(sel) != SEL_LEN:
            raise ValueError("sel de taille inattendue")
    except (OSError, ValueError, TypeError, AttributeError):
        sel = secrets.token_bytes(SEL_LEN)
    ecrire_atomique(fichier, _b64e(sel) + "\n")
    return sel


def chiffrer_octets(clair: bytes, code: str, iterations: int = ITERATIONS, sel: bytes | None = None) -> dict:
    if sel is None:
        sel = secrets.token_bytes(SEL_LEN)
    if len(sel) != SEL_LEN:
        raise ValueError("sel de taille inattendue")
    iv = secrets.token_bytes(IV_LEN)
    cle = deriver(code, sel, iterations)
    sortie = AESGCM(cle).encrypt(iv, clair, None)
    return {
        "v": VERSION_ENV,
        "chiffre": CHIFFRE,
        "kdf": KDF,
        "iterations": iterations,
        "sel": _b64e(sel),
        "iv": _b64e(iv),
        "donnees": _b64e(sortie[:-TAG_LEN]),
        "tag": _b64e(sortie[-TAG_LEN:]),
    }


def dechiffrer_octets(env: dict, code: str) -> bytes:
    if not isinstance(env, dict) or env.get("v") != VERSION_ENV:
        raise ValueError("enveloppe inconnue")
    if env.get("chiffre") != CHIFFRE or env.get("kdf") != KDF:
        raise ValueError("algorithme inconnu")
    sel = _b64d(env["sel"])
    iv = _b64d(env["iv"])
    ct = _b64d(env["donnees"])
    tag = _b64d(env["tag"])
    cle = deriver(code, sel, int(env["iterations"]))
    return AESGCM(cle).decrypt(iv, ct + tag, None)


def chiffrer_json(obj, code: str, iterations: int = ITERATIONS, sel: bytes | None = None) -> str:
    clair = json.dumps(obj, ensure_ascii=False, indent=1) + "\n"
    env = chiffrer_octets(clair.encode("utf-8"), code, iterations, sel)
    return json.dumps(env, ensure_ascii=False, indent=1) + "\n"


def clair_publie(chemin_enveloppe, code: str):
    """Clair JSON de l'enveloppe déjà publiée, ou None si elle est absente,
    illisible ou chiffrée avec un autre code. Sert à ne pas republier un relevé
    dont le contenu n'a pas bougé (l'IV aléatoire change le fichier à chaque fois)."""
    try:
        env = json.loads(Path(chemin_enveloppe).read_text(encoding="utf-8"))
        return json.loads(dechiffrer_octets(env, code).decode("utf-8"))
    except Exception:
        return None


def chiffrer_texte(texte: str, code: str, iterations: int = ITERATIONS, sel: bytes | None = None) -> str:
    env = chiffrer_octets(texte.encode("utf-8"), code, iterations, sel)
    return json.dumps(env, ensure_ascii=False, indent=1) + "\n"


def ecrire_atomique(chemin: Path, contenu: str) -> None:
    import tempfile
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


def _bw(args: list[str], session: str, entree: str | None = None) -> subprocess.CompletedProcess:
    env = dict(os.environ)
    env["BW_SESSION"] = session
    env["BITWARDENCLI_APPDATA_DIR"] = BW_APPDATA
    return subprocess.run([BW_BIN, *args], input=entree, capture_output=True, text=True,
                          env=env, timeout=120)


def code_des_cartes() -> str:
    """Lit le code dans R1_CODE_CARTES (essais) ou dans Vaultwarden (fix)."""
    v = os.environ.get("R1_CODE_CARTES")
    if v:
        return v.strip()
    try:
        session = os.environ.get("BW_SESSION") or Path(BW_SESSION_FILE).read_text(encoding="utf-8").strip()
    except OSError as e:
        raise CodeIndisponible(f"session du coffre illisible ({BW_SESSION_FILE})") from e
    if not session:
        raise CodeIndisponible("session du coffre vide")
    try:
        r = _bw(["get", "item", NOM_ENTREE_COFFRE], session)
    except (OSError, subprocess.TimeoutExpired) as e:
        raise CodeIndisponible(f"coffre injoignable ({type(e).__name__})") from e
    if r.returncode != 0:
        raise CodeIndisponible("coffre muet ou verrouille")
    try:
        item = json.loads(r.stdout)
    except Exception as e:
        raise CodeIndisponible("reponse du coffre illisible") from e
    code = ((item.get("login") or {}).get("password") or "").strip()
    if not code:
        raise CodeIndisponible("entree du coffre sans code")
    return code
