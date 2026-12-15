#!/usr/bin/env python3
"""Met a jour creations.json, index.html et qr/index.html depuis les dossiers creation.json.

Usage : python3 outils/maj_liste.py [--racine CHEMIN]
"""
from __future__ import annotations

import argparse
import sys
from pathlib import Path

import commun


def main() -> int:
    ap = argparse.ArgumentParser(description="Met a jour le manifeste et les pages de liste")
    ap.add_argument("--racine", default=str(commun.RACINE))
    a = ap.parse_args()
    racine = Path(a.racine).resolve()

    creations = commun.decouvrir(racine)
    erreurs = 0
    for c in creations:
        dossier = racine / c.get("id", "")
        e = commun.valider_creation(c, dossier)
        if e:
            erreurs += 1
            print(f"ERREUR {c.get('id')} : " + " ; ".join(e), file=sys.stderr)
        vf = dossier / "VERSION"
        if vf.is_file():
            v = vf.read_text(encoding="utf-8").strip()
            if v != c.get("version"):
                print(f"ATTENTION {c.get('id')} : VERSION={v} mais creation.json version={c.get('version')}",
                      file=sys.stderr)
        else:
            print(f"ATTENTION {c.get('id')} : VERSION absent", file=sys.stderr)
    if erreurs:
        print(f"{erreurs} creation(s) invalide(s) : rien n a ete ecrit", file=sys.stderr)
        return 1

    commun.ecrire_manifeste(racine, creations)
    commun.ecrire_index(racine, creations)
    commun.ecrire_index_qr(racine, creations)
    print(f"{len(creations)} creations : " + ", ".join(c["id"] for c in creations))
    print("ecrit : creations.json, index.html, qr/index.html")
    return 0


if __name__ == "__main__":
    sys.exit(main())
