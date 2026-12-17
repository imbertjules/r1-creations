#!/usr/bin/env python3
"""r1_todo_rapport.py — publie la carte r1 « En cours » (todo) en version chiffrée.

Source privée (jamais publiée) : /opt/data/r1-creations-prive/todo/data.json
Sortie publique : todo/data.json — enveloppe AES-256-GCM (code lu dans Vaultwarden).

Usage :
  r1_todo_rapport.py                  # chiffre et écrit todo/data.json
  r1_todo_rapport.py --simuler        # n'écrit rien
  r1_todo_rapport.py --publier        # écrit, commit et push sur main
  r1_todo_rapport.py --source CHEMIN --sortie DOSSIER
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent.parent
DEFAUT_SOURCE = Path("/opt/data/r1-creations-prive/todo/data.json")
DEFAUT_SORTIE = ROOT / "todo"


class Echec(RuntimeError):
    pass


def _module_chiffrement():
    for dossier in (ROOT / "outils", Path("/opt/data/workspace/r1-creations/outils")):
        if (dossier / "chiffrement.py").exists():
            if str(dossier) not in sys.path:
                sys.path.insert(0, str(dossier))
            import chiffrement
            return chiffrement
    raise Echec("module de chiffrement introuvable (outils/chiffrement.py)")


def ecrire_atomique(chemin: Path, contenu: str) -> None:
    import os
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


def publier(racine: Path) -> None:
    def git(*a: str) -> subprocess.CompletedProcess:
        return subprocess.run(["git", "-C", str(racine), *a], capture_output=True, text=True, timeout=120)

    r = git("add", "todo/data.json")
    if r.returncode != 0:
        raise Echec("git add : " + r.stderr.strip()[:200])
    r = git("diff", "--cached", "--quiet")
    if r.returncode == 0:
        print("data.json inchangé : rien à committer")
        return
    r = git("commit", "-m", "todo: relevé du " + dt.date.today().isoformat() + " (chiffré)")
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
    ap = argparse.ArgumentParser(description="Relevé « En cours » chiffré pour la carte r1")
    ap.add_argument("--source", default=str(DEFAUT_SOURCE), help="data.json en clair (privé)")
    ap.add_argument("--sortie", default=str(DEFAUT_SORTIE), help="dossier public (todo/)")
    ap.add_argument("--simuler", action="store_true", help="n'écrit rien")
    ap.add_argument("--publier", action="store_true", help="commit et push après écriture")
    a = ap.parse_args()

    try:
        source = Path(a.source)
        data = json.loads(source.read_text(encoding="utf-8"))
        if not isinstance(data, dict) or not isinstance(data.get("sujets"), list) or not data["sujets"]:
            raise Echec("source sans sujets")
    except (OSError, ValueError, Echec) as e:
        print(f"ECHEC : source illisible ({e}) — data.json inchangé", file=sys.stderr)
        return 2

    print(f"{len(data['sujets'])} sujets, maj {data.get('maj', '?')}")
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

    sortie = Path(a.sortie)
    chemin = sortie / "data.json"
    ecrire_atomique(chemin, ch.chiffrer_json(data, code, sel=ch.sel_de_carte(sortie)))
    print(f"écrit : {chemin} (chiffré)")
    if a.publier:
        try:
            publier(sortie.parent if (sortie.parent / ".git").exists() else ROOT)
        except Echec as e:
            print(f"ECHEC publication : {e}", file=sys.stderr)
            return 3
    return 0


if __name__ == "__main__":
    sys.exit(main())
