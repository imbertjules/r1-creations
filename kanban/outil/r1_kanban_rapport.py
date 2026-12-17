#!/usr/bin/env python3
"""r1_kanban_rapport.py — publie la carte r1 « Kanban » en version chiffrée.

Source privée (jamais publiée) : /opt/data/r1-creations-prive/kanban/data.json
Sortie publique : kanban/data.json — enveloppe AES-256-GCM (code lu dans Vaultwarden),
sel stable kanban/sel.b64 pour que la clé mémorisée sur le r1 reste valable.

Usage :
  r1_kanban_rapport.py                  # chiffre et écrit kanban/data.json
  r1_kanban_rapport.py --simuler        # n'écrit rien
  r1_kanban_rapport.py --publier        # écrit, commit et push sur main
  r1_kanban_rapport.py --source CHEMIN --sortie DOSSIER
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import subprocess
import sys
from pathlib import Path
from zoneinfo import ZoneInfo

ICI = Path(__file__).resolve()
if ICI.parent.name == "outil" and (ICI.parent.parent / "creation.json").is_file():
    DEFAUT_SORTIE = ICI.parent.parent
else:
    DEFAUT_SORTIE = Path("/opt/data/workspace/r1-creations/kanban")
ROOT = DEFAUT_SORTIE.parent
DEFAUT_SOURCE = Path("/opt/data/r1-creations-prive/kanban/data.json")
PARIS = ZoneInfo("Europe/Paris")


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


def publier(racine: Path, resume: str) -> None:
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
    ap = argparse.ArgumentParser(description="Relevé Kanban chiffré pour la carte r1")
    ap.add_argument("--source", default=str(DEFAUT_SOURCE), help="data.json en clair (privé)")
    ap.add_argument("--sortie", default=str(DEFAUT_SORTIE), help="dossier public (kanban/)")
    ap.add_argument("--simuler", action="store_true", help="n'écrit rien")
    ap.add_argument("--publier", action="store_true", help="commit et push après écriture")
    a = ap.parse_args()

    try:
        source = Path(a.source)
        data = json.loads(source.read_text(encoding="utf-8"))
        if not isinstance(data, dict) or not isinstance(data.get("cartes"), list) or not data["cartes"]:
            raise Echec("source sans cartes")
    except (OSError, ValueError, Echec) as e:
        print(f"ECHEC : source illisible ({e}) — data.json inchangé", file=sys.stderr)
        return 2

    ts = int(data.get("genere_ts") or 0)
    resume = (dt.datetime.fromtimestamp(ts, PARIS) if ts else dt.datetime.now(PARIS)).strftime("%Y-%m-%d %H:%M")
    print(f"{len(data['cartes'])} cartes, généré {data.get('genere', '?')}")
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
            publier(sortie.parent if (sortie.parent / ".git").exists() else ROOT, resume)
        except Echec as e:
            print(f"ECHEC publication : {e}", file=sys.stderr)
            return 3
    return 0


if __name__ == "__main__":
    sys.exit(main())
