#!/usr/bin/env python3
"""Cree une nouvelle creation r1 a partir de _template/.

Usage :
  python3 outils/nouvelle_creation.py mon-appli --titre "Mon appli" \
      --description "Texte court en français, avec accents et apostrophes" [--version 0.1.0] [--date AAAA-MM-JJ]
      [--couleur "#FE5000"] [--icone URL] [--sans-qr]

Copie _template/ vers <id>/, remplace les valeurs, ajoute VERSION, CHANGELOG,
creation.json, met a jour creations.json + index.html + qr/index.html et fabrique le QR.
Refuse d ecraser un dossier existant.
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import re
import shutil
import subprocess
import sys
from pathlib import Path

import commun


def main() -> int:
    ap = argparse.ArgumentParser(description="Nouvelle creation r1 depuis le modele")
    ap.add_argument("id", help="identifiant court (minuscules, chiffres, tirets)")
    ap.add_argument("--titre", required=True)
    ap.add_argument("--description", required=True)
    ap.add_argument("--version", default="0.1.0")
    ap.add_argument("--date", default=dt.date.today().isoformat())
    ap.add_argument("--couleur", default=commun.COULEUR_DEFAUT)
    ap.add_argument("--icone", default=commun.ICONE_DEFAUT)
    ap.add_argument("--racine", default=str(commun.RACINE))
    ap.add_argument("--sans-qr", action="store_true")
    a = ap.parse_args()

    racine = Path(a.racine).resolve()
    cid = a.id.strip()
    if not re.fullmatch(r"[a-z0-9][a-z0-9-]*", cid) or cid.startswith("_"):
        raise SystemExit("identifiant invalide : minuscules, chiffres et tirets seulement")
    cible = racine / cid
    if cible.exists():
        raise SystemExit(f"{cible} existe deja : rien n a ete ecrase")
    modele = racine / "_template"
    if not modele.is_dir():
        raise SystemExit("modele _template introuvable")

    url = commun.BASE_URL + cid + "/"
    meta = {
        "id": cid,
        "title": a.titre,
        "url": url,
        "description": a.description,
        "iconUrl": a.icone,
        "themeColor": a.couleur,
        "version": a.version,
        "date": a.date,
    }
    e = commun.valider_creation(meta, cible)
    if e:
        raise SystemExit("creation refusee : " + " ; ".join(e))

    shutil.copytree(modele, cible)
    (cible / "creation.json").write_text(json.dumps(meta, ensure_ascii=False, indent=2) + "\n",
                                         encoding="utf-8")
    (cible / "VERSION").write_text(a.version + "\n", encoding="utf-8")
    (cible / "CHANGELOG.md").write_text(
        f"# Historique — {a.titre}\n\n## {a.version} — {a.date}\n\n"
        "- Premiere version depuis `_template/`.\n- Base applicative : modele du depot.\n",
        encoding="utf-8",
    )

    # Remplacements dans les fichiers du modele.
    version_modele = (modele / "VERSION").read_text(encoding="utf-8").strip()
    for nom in ("index.html", "style.css", "app.js", "README.md"):
        f = cible / nom
        if not f.is_file():
            continue
        t = f.read_text(encoding="utf-8")
        t = t.replace("mon-appli", cid)
        if nom == "app.js":
            t = t.replace("'Mon appli'", json.dumps(a.titre, ensure_ascii=False))
        else:
            t = t.replace("Mon appli", a.titre)
        t = t.replace(version_modele, a.version)
        t = t.replace("2026-12-15", a.date)
        t = t.replace("Description courte en français, avec accents et apostrophes", a.description)
        t = t.replace("Description courte sans apostrophe", a.description)
        if nom == "README.md":
            t = re.sub(
                r"## Partir du modèle.*?(?=## Ce que le modèle fournit déjà)",
                "## Notes\n\nÀ compléter : fonctionnement, commandes, source des données.\n\n",
                t, flags=re.S,
            )
            t = t.replace(" — création r1 (modèle)", " — création r1")
            t = t.replace(
                "Ce dossier est le modèle de départ d'une création r1 protégée par code. Le copier pour une\nnouvelle appli, sans modifier le modèle lui-même.",
                "Création r1 issue du modèle `_template/`.",
            )
            t = t.replace(
                "Ce dossier est le modèle de départ d une création r1. Le copier pour une nouvelle appli,\nsans modifier le modèle lui-même.",
                "Création r1 issue du modèle `_template/`.",
            )
            t = t.replace("## Ce que le modèle fournit déjà", "## Ce que la création fournit")
        f.write_text(t, encoding="utf-8")

    commun.ecrire_manifeste(racine, commun.decouvrir(racine))
    creations = commun.decouvrir(racine)
    commun.ecrire_index(racine, creations)
    commun.ecrire_index_qr(racine, creations)
    print(f"cree : {cible}")

    if not a.sans_qr:
        r = subprocess.run([sys.executable, str(racine / "outils" / "qr_carte.py"), cid,
                            "--racine", str(racine), "--sans-afficher"])
        if r.returncode != 0:
            print("QR non fabrique : lance outils/qr_carte.py apres correction", file=sys.stderr)
            return r.returncode
    return 0


if __name__ == "__main__":
    sys.exit(main())
