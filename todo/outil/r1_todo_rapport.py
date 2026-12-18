#!/usr/bin/env python3
"""r1_todo_rapport.py — publie la carte r1 « En cours » (todo) en version chiffrée.

Source privée (jamais publiée) : /opt/data/r1-creations-prive/todo/data.json
Sortie publique : todo/data.json — enveloppe AES-256-GCM (code lu dans Vaultwarden).

Usage :
  r1_todo_rapport.py                  # chiffre et écrit todo/data.json
  r1_todo_rapport.py --simuler        # n'écrit rien
  r1_todo_rapport.py --publier        # écrit, commit et push sur main
  r1_todo_rapport.py --forcer         # réécrit même si le contenu n'a pas changé
Sans changement de contenu, rien n'est écrit ni publié, sauf passé --battement heures.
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


# Champs qui changent à chaque passage sans que le contenu change.
VOLATILES = ("maj",)
BATTEMENT_H = 6.0


def _sans_volatiles(obj: dict) -> dict:
    return {k: v for k, v in obj.items() if k not in VOLATILES}


def _age_heures(ancien: dict) -> float | None:
    try:
        quand = dt.datetime.fromisoformat(str(ancien.get("maj")))
        if quand.tzinfo is None:
            quand = quand.astimezone()
        return (dt.datetime.now(dt.timezone.utc) - quand).total_seconds() / 3600
    except (TypeError, ValueError):
        return None


def inchange(ancien, data: dict, battement_h: float) -> bool:
    """Vrai si le relevé publié dit déjà la même chose et n'est pas trop vieux.

    Au-delà de `battement_h` heures on republie quand même, pour que la date
    affichée sur le r1 prouve que le relevé tourne encore."""
    if not isinstance(ancien, dict) or _sans_volatiles(ancien) != _sans_volatiles(data):
        return False
    age = _age_heures(ancien)
    return age is not None and 0 <= age < battement_h


def publier(racine: Path) -> None:
    def git(*a: str) -> subprocess.CompletedProcess:
        return subprocess.run(["git", "-C", str(racine), *a], capture_output=True, text=True, timeout=120)

    fichier = "todo/data.json"
    r = git("rev-parse", "--abbrev-ref", "HEAD")
    if r.returncode != 0 or r.stdout.strip() != "main":
        raise Echec("la copie de travail n'est pas sur main (%s) : rien publié"
                    % (r.stdout.strip() or r.stderr.strip()[:100]))
    r = git("add", fichier)
    if r.returncode != 0:
        raise Echec("git add : " + r.stderr.strip()[:200])
    r = git("diff", "--cached", "--quiet", "--", fichier)
    if r.returncode == 0:
        print("data.json inchangé : rien à committer")
        return
    # « -- fichier » : seul le relevé part, pas ce qui serait déjà indexé à côté.
    r = git("commit", "-m", "todo: relevé du " + dt.date.today().isoformat() + " (chiffré)", "--", fichier)
    if r.returncode != 0:
        raise Echec("git commit : " + (r.stderr or r.stdout).strip()[:200])
    r = git("pull", "--rebase", "--autostash", "origin", "main")
    if r.returncode != 0:
        git("rebase", "--abort")
        raise Echec("git pull --rebase : " + (r.stderr or r.stdout).strip()[:300])
    r = git("push", "origin", "HEAD:main")
    if r.returncode != 0:
        raise Echec("git push : " + (r.stderr or r.stdout).strip()[:300])
    print("publié : commit et push sur origin/main")


def main() -> int:
    ap = argparse.ArgumentParser(description="Relevé « En cours » chiffré pour la carte r1")
    ap.add_argument("--source", default=str(DEFAUT_SOURCE), help="data.json en clair (privé)")
    ap.add_argument("--sortie", default=str(DEFAUT_SORTIE), help="dossier public (todo/)")
    ap.add_argument("--simuler", action="store_true", help="n'écrit rien")
    ap.add_argument("--publier", action="store_true", help="commit et push après écriture")
    ap.add_argument("--forcer", action="store_true", help="réécrit même si le contenu n'a pas changé")
    ap.add_argument("--battement", type=float, default=BATTEMENT_H, metavar="HEURES",
                    help="sans changement, republie quand même passé ce délai (défaut : %(default)s h)")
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
    lire = getattr(ch, "clair_publie", None)
    if not a.forcer and lire and inchange(lire(chemin, code), data, a.battement):
        print("contenu inchangé depuis le dernier relevé publié : rien écrit, rien publié")
        return 0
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
