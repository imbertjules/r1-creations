#!/usr/bin/env python3
"""Lecture du coffre Vaultwarden pour les générateurs des cartes r1.

Les secrets (comptes, jetons, DSN) sont lus au moment du relevé et restent en
mémoire : rien n'est écrit sur disque, rien n'est affiché. La session du coffre
vient de BW_SESSION ou de /opt/data/.bw-session, comme `outils/chiffrement.py`.
"""
from __future__ import annotations

import json
import os
import subprocess
from pathlib import Path

BW_BIN = "/opt/data/bin/bw-via-socks"
BW_SESSION_FILE = Path("/opt/data/.bw-session")
BW_APPDATA = "/opt/data/.bw-cli"


class CoffreIndisponible(RuntimeError):
    """Le coffre n'a pas répondu, ou l'entrée demandée est absente."""


def session() -> str:
    v = os.environ.get("BW_SESSION")
    if v:
        return v.strip()
    try:
        return BW_SESSION_FILE.read_text(encoding="utf-8").strip()
    except OSError as e:
        raise CoffreIndisponible(f"session du coffre illisible ({BW_SESSION_FILE})") from e


def brut(args: list[str]) -> subprocess.CompletedProcess:
    """Lance le CLI du coffre ; sa sortie n'est jamais affichée telle quelle."""
    env = dict(os.environ)
    env["BW_SESSION"] = session()
    env["BITWARDENCLI_APPDATA_DIR"] = BW_APPDATA
    if not env["BW_SESSION"]:
        raise CoffreIndisponible("session du coffre vide")
    try:
        return subprocess.run([BW_BIN, *args], capture_output=True, text=True, env=env, timeout=120)
    except (OSError, subprocess.TimeoutExpired) as e:
        raise CoffreIndisponible(f"coffre injoignable ({type(e).__name__})") from e


def _json(args: list[str]):
    r = brut(args)
    if r.returncode != 0:
        raise CoffreIndisponible("coffre muet ou verrouillé")
    try:
        return json.loads(r.stdout)
    except ValueError as e:
        raise CoffreIndisponible("réponse du coffre illisible") from e


def entree(nom: str) -> dict:
    """Une entrée par son nom exact ; CoffreIndisponible si elle manque."""
    return _json(["get", "item", nom])


def tout() -> list[dict]:
    """Toutes les entrées du coffre (certaines lectures n'en gardent que la forme)."""
    items = _json(["list", "items"])
    if not isinstance(items, list):
        raise CoffreIndisponible("liste des entrées inattendue")
    return [it for it in items if isinstance(it, dict)]


def champ(item: dict, nom: str):
    """Valeur d'une propriété personnalisée (nom insensible à la casse), sinon None."""
    for f in item.get("fields") or []:
        if (f.get("name") or "").strip().lower() == nom.strip().lower():
            return f.get("value")
    return None


def nom_dossier(dossier_id: str | None) -> str:
    """Nom d'un dossier du coffre d'après son identifiant ('' si inconnu)."""
    if not dossier_id:
        return ""
    for d in _json(["list", "folders"]):
        if isinstance(d, dict) and d.get("id") == dossier_id:
            return str(d.get("name") or "")
    return ""
