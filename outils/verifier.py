#!/usr/bin/env python3
"""Vérifie le dépôt r1-creations avant publication.

Contrôles :
  1. les copies de chiffrement.js, verrou.js et verrou.css (outils/, _template/,
     cartes protégées) sont identiques, sha256 à l'appui, et chaque dossier qui
     en porte une les porte toutes les trois ;
  2. pour chaque création, la version est la même dans creation.json, VERSION,
     index.html (data-version) et app.js (VERSION) ;
  3. chaque app.js passe « node --check » ;
  4. un aller-retour chiffré Python → node (chiffrement.js) est exact avec un
     code d'essai : R1_CODE_CARTES s'il est présent, sinon un code fixe. Le
     vrai code du coffre n'est jamais lu ni affiché.

Code de sortie : 0 si tout est conforme, 1 dès qu'un contrôle échoue.
Usage : python3 outils/verifier.py
"""
from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

RACINE = Path(__file__).resolve().parent.parent
OUTILS = RACINE / "outils"
FICHIERS_PROTEGES = ("chiffrement.js", "verrou.js", "verrou.css")
DOSSIERS_IGNORES = {".git", "__pycache__", "node_modules"}
CODE_ESSAI_DEFAUT = "code-d-essai-verificateur"
ITER_ESSAI_REPLI = 10000
OBJET_ESSAI = {
    "essai": "l'été — vérifier : accents, apostrophes et tiret",
    "n": 2,
    "ok": True,
}

PILOTE_NODE = """\
const fs = require('fs');
const charge = JSON.parse(fs.readFileSync(0, 'utf8'));
if (charge.webOnly && !(globalThis.crypto && globalThis.crypto.subtle)) {
  console.error('WebCrypto absent dans node');
  process.exit(3);
}
require(charge.chiffrement);
if (charge.repli) globalThis.R1Chiffrement.repliSeulement = true;
globalThis.R1Chiffrement.dechiffrer(charge.env, charge.code).then(function (obj) {
  process.stdout.write(JSON.stringify(obj));
}).catch(function (e) {
  console.error(String((e && e.stack) || e));
  process.exit(2);
});
"""


def sha256(chemin: Path) -> str:
    h = hashlib.sha256()
    with open(chemin, "rb") as f:
        for bloc in iter(lambda: f.read(65536), b""):
            h.update(bloc)
    return h.hexdigest()


def fichiers_du_depot():
    """Tous les fichiers du dépôt, hors dossiers ignorés, dans un ordre stable."""
    for dossier, sous, noms in os.walk(RACINE, onerror=lambda e: None):
        sous[:] = sorted(d for d in sous if d not in DOSSIERS_IGNORES)
        for nom in sorted(noms):
            yield Path(dossier) / nom


def creations_du_depot() -> list[Path]:
    """Dossiers création.json, hors dossiers commençant par _ ou . (_template)."""
    retour = []
    for d in sorted(RACINE.iterdir(), key=lambda p: p.name):
        if d.is_dir() and not d.name.startswith(("_", ".")) and (d / "creation.json").is_file():
            retour.append(d)
    return retour


def controle_copies(erreurs: list[str]) -> None:
    print("== Copies des scripts protégés")
    references: dict[str, str] = {}
    for nom in FICHIERS_PROTEGES:
        reference = OUTILS / nom
        rel = reference.relative_to(RACINE)
        if not reference.is_file():
            erreurs.append(f"copie : référence absente {rel}")
            print(f"  [ko] {rel} introuvable")
            continue
        references[nom] = sha256(reference)
        print(f"  [ok] {rel} (sha256 {references[nom][:12]}…)")

    copies = 0
    par_dossier: dict[Path, set[str]] = {}
    for chemin in fichiers_du_depot():
        if chemin.name not in FICHIERS_PROTEGES:
            continue
        rel = chemin.relative_to(RACINE)
        par_dossier.setdefault(chemin.parent, set()).add(chemin.name)
        nom = chemin.name
        if nom not in references:
            continue
        empreinte = sha256(chemin)
        copies += 1
        if empreinte != references[nom]:
            erreurs.append(
                f"copie : {rel} diffère de outils/{nom} "
                f"(sha256 {empreinte[:12]}… au lieu de {references[nom][:12]}…)"
            )
            print(f"  [ko] {rel} diffère de outils/{nom}")
            continue
        if chemin.parent != OUTILS:
            print(f"  [ok] {rel} identique")

    for dossier, noms in sorted(par_dossier.items(), key=lambda item: str(item[0])):
        manquants = [nom for nom in FICHIERS_PROTEGES if nom not in noms]
        if manquants:
            rel = dossier.relative_to(RACINE)
            erreurs.append(f"copie : {rel}/ incomplet, manque {', '.join(manquants)}")
            print(f"  [ko] {rel}/ incomplet : manque {', '.join(manquants)}")
    print(f"  {copies} copie(s) contrôlée(s)")


def _version_index(chemin: Path) -> tuple[str | None, str]:
    try:
        texte = chemin.read_text(encoding="utf-8")
    except OSError as e:
        return None, f"index.html illisible ({type(e).__name__})"
    valeurs = re.findall(r"""data-version\s*=\s*["']([^"']*)["']""", texte)
    if not valeurs:
        return None, "index.html sans data-version"
    if len(set(valeurs)) != 1:
        return None, "index.html : data-version multiples"
    return valeurs[0], ""


def _version_app(chemin: Path) -> tuple[str | None, str]:
    try:
        texte = chemin.read_text(encoding="utf-8")
    except OSError as e:
        return None, f"app.js illisible ({type(e).__name__})"
    valeurs = re.findall(
        r"""(?m)^\s*(?:var|let|const)\s+VERSION\s*=\s*["']([^"']*)["']\s*;""", texte
    )
    if not valeurs:
        return None, "app.js sans VERSION"
    if len(set(valeurs)) != 1:
        return None, "app.js : VERSION multiples"
    return valeurs[0], ""


def controle_versions(erreurs: list[str]) -> None:
    print("== Versions des créations")
    for dossier in creations_du_depot():
        nom = dossier.name
        ecarts: list[str] = []
        valeurs: dict[str, str | None] = {}

        try:
            creation = json.loads((dossier / "creation.json").read_text(encoding="utf-8"))
            attendue = creation.get("version")
            if not isinstance(attendue, str) or not attendue.strip():
                ecarts.append("creation.json sans version")
                attendue = None
        except (OSError, ValueError) as e:
            attendue = None
            ecarts.append(f"creation.json illisible ({type(e).__name__})")

        try:
            valeurs["VERSION"] = (dossier / "VERSION").read_text(encoding="utf-8").strip()
            if not valeurs["VERSION"]:
                ecarts.append("VERSION vide")
        except OSError:
            valeurs["VERSION"] = None
            ecarts.append("VERSION absente")

        valeurs["index.html"], detail = _version_index(dossier / "index.html")
        if valeurs["index.html"] is None:
            ecarts.append(detail)

        valeurs["app.js"], detail = _version_app(dossier / "app.js")
        if valeurs["app.js"] is None:
            ecarts.append(detail)

        for source in ("VERSION", "index.html", "app.js"):
            valeur = valeurs[source]
            if valeur and attendue and valeur != attendue:
                if source == "index.html":
                    ecarts.append(f"index.html data-version = {valeur}")
                elif source == "app.js":
                    ecarts.append(f"app.js VERSION = {valeur}")
                else:
                    ecarts.append(f"VERSION = {valeur}")

        if ecarts:
            message = f"version : {nom} incohérente ({', '.join(ecarts)} ; creation.json = {attendue or 'aucune'})"
            erreurs.append(message)
            print(f"  [ko] {nom} : {', '.join(ecarts)} (creation.json = {attendue or 'aucune'})")
        else:
            print(f"  [ok] {nom} {attendue}")


def controle_syntaxe(erreurs: list[str]) -> None:
    print("== Syntaxe des app.js (node --check)")
    node = shutil.which("node")
    if not node:
        erreurs.append("syntaxe : node introuvable")
        print("  [ko] node introuvable")
        return
    app_js = [p for p in fichiers_du_depot() if p.name == "app.js"]
    if not app_js:
        erreurs.append("syntaxe : aucun app.js trouvé")
        print("  [ko] aucun app.js trouvé")
        return
    for chemin in app_js:
        rel = chemin.relative_to(RACINE)
        fini = subprocess.run([node, "--check", str(chemin)], capture_output=True, text=True)
        if fini.returncode != 0:
            detail = (fini.stderr or fini.stdout or "").strip().splitlines()
            premier = detail[0] if detail else f"code {fini.returncode}"
            erreurs.append(f"syntaxe : {rel} invalide ({premier})")
            print(f"  [ko] {rel} : {premier}")
        else:
            print(f"  [ok] {rel}")


def controle_aller_retour(erreurs: list[str]) -> None:
    print("== Aller-retour chiffré Python → node")
    node = shutil.which("node")
    if not node:
        erreurs.append("aller-retour : node introuvable")
        print("  [ko] node introuvable")
        return
    if str(OUTILS) not in sys.path:
        sys.path.insert(0, str(OUTILS))
    try:
        import chiffrement  # outils/chiffrement.py ; ne lit jamais le coffre ici
    except Exception as e:  # module absent ou dépendance manquante
        erreurs.append(f"aller-retour : chiffrement.py inutilisable ({type(e).__name__}: {e})")
        print(f"  [ko] chiffrement.py inutilisable : {type(e).__name__}: {e}")
        return

    # Code d'essai uniquement : jamais celui du coffre.
    code = os.environ.get("R1_CODE_CARTES") or CODE_ESSAI_DEFAUT
    chiffrement_js = OUTILS / "chiffrement.js"

    with tempfile.TemporaryDirectory() as tmp:
        pilote = Path(tmp) / "pilote.js"
        pilote.write_text(PILOTE_NODE, encoding="utf-8")
        essais = (
            ("WebCrypto", False, True, chiffrement.ITERATIONS),
            ("repli JavaScript", True, False, ITER_ESSAI_REPLI),
        )
        for libelle, repli, web_only, iterations in essais:
            try:
                enveloppe = json.loads(
                    chiffrement.chiffrer_json(OBJET_ESSAI, code, iterations=iterations)
                )
            except Exception as e:
                erreurs.append(f"aller-retour : chiffrement Python en échec ({libelle} : {type(e).__name__}: {e})")
                print(f"  [ko] chiffrement Python ({libelle}) : {type(e).__name__}: {e}")
                continue
            charge = {
                "chiffrement": str(chiffrement_js),
                "env": enveloppe,
                "code": code,
                "repli": repli,
                "webOnly": web_only,
            }
            try:
                fini = subprocess.run(
                    [node, str(pilote)],
                    input=json.dumps(charge),
                    capture_output=True,
                    text=True,
                    timeout=120,
                )
            except (OSError, subprocess.TimeoutExpired) as e:
                erreurs.append(f"aller-retour : node n'a pas répondu ({libelle} : {type(e).__name__})")
                print(f"  [ko] node ({libelle}) : {type(e).__name__}")
                continue
            if fini.returncode != 0:
                detail = (fini.stderr or fini.stdout or "").strip().splitlines()
                premier = detail[0] if detail else f"code {fini.returncode}"
                erreurs.append(f"aller-retour : échec node ({libelle} : {premier})")
                print(f"  [ko] node ({libelle}) : {premier}")
                continue
            try:
                obtenu = json.loads(fini.stdout)
            except ValueError:
                erreurs.append(f"aller-retour : réponse node illisible ({libelle})")
                print(f"  [ko] réponse node illisible ({libelle})")
                continue
            if obtenu != OBJET_ESSAI:
                erreurs.append(f"aller-retour : contenu déchiffré différent ({libelle})")
                print(f"  [ko] contenu déchiffré différent ({libelle})")
                continue
            print(f"  [ok] {libelle} ({iterations} itérations)")


def main() -> int:
    erreurs: list[str] = []
    controle_copies(erreurs)
    controle_versions(erreurs)
    controle_syntaxe(erreurs)
    controle_aller_retour(erreurs)
    if erreurs:
        print(f"\n{len(erreurs)} contrôle(s) en échec :")
        for e in erreurs:
            print(f"  - {e}")
        return 1
    print("\nTout est conforme.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
