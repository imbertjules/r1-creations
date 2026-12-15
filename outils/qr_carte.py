#!/usr/bin/env python3
"""Fabrique le QR d une creation r1 (JSON title,url,description,iconUrl,themeColor).

Pour n importe quelle creation du depot : identifiant du manifeste, dossier avec
creation.json, ou dossier quelconque complete par les options.

Usage :
  python3 outils/qr_carte.py <id|dossier> [--afficher] [--sans-afficher]
  python3 outils/qr_carte.py mon-appli --titre "Mon appli" --description "Texte court"

Sorties dans qr/ :
  <id>.json  contenu exact encode dans le QR (JSON compact)
  <id>.svg   QR vectoriel
  <id>.png   QR image (si Pillow est installe)
  <id>.html  page plein ecran, prete a scanner

--afficher ouvre la page en mode kiosque dans Chrome sur l ecran du fix.
"""
from __future__ import annotations

import argparse
import html
import json
import os
import re
import shutil
import subprocess
import sys
import time
from pathlib import Path

import commun


def echapper_html(s: str) -> str:
    return html.escape(str(s), quote=True)


def construire_payload(c: dict) -> dict:
    return {
        "title": c["title"],
        "url": c["url"],
        "description": c["description"],
        "iconUrl": c["iconUrl"],
        "themeColor": c["themeColor"],
    }


def valider_payload(p: dict) -> list[str]:
    e = []
    for k in ("title", "url", "description", "iconUrl", "themeColor"):
        if not isinstance(p.get(k), str) or not p[k].strip():
            e.append(f"champ vide : {k}")
    if p.get("url") and not p["url"].startswith(("http://", "https://")):
        e.append("url doit commencer par http:// ou https://")
    if p.get("iconUrl") and not p["iconUrl"].startswith(("http://", "https://")):
        e.append("iconUrl doit commencer par http:// ou https://")
    if p.get("themeColor") and not re.fullmatch(r"#[0-9A-Fa-f]{6}", p["themeColor"]):
        e.append("themeColor attendu au format #RRGGBB")
    return e


def avertir_forme(p: dict) -> None:
    for k in ("title", "description"):
        t = p.get(k, "")
        if "'" in t or "’" in t:
            print(f"avertissement : apostrophe dans {k} (regle r1 : pas de apostrophe)", file=sys.stderr)
        if re.search(r"\b(?:l|d|qu|n|s|c|j|t|m|jusqu|lorsqu|puisqu)'", t, re.I):
            print(f"avertissement : forme elidee dans {k} (regle r1 : pas de forme elidee)", file=sys.stderr)


def resolve_creation(arg: str, racine: Path, overrides: dict) -> dict:
    dossier = None
    p = Path(arg)
    candidat = p if p.is_absolute() else (racine / arg)
    if candidat.is_dir():
        dossier = candidat.resolve()
    elif p.is_dir():
        dossier = p.resolve()

    meta = None
    if dossier is not None and (dossier / "creation.json").is_file():
        meta = commun.lire_json(dossier / "creation.json")
    if meta is None:
        for c in commun.charger_manifeste(racine):
            if c.get("id") == arg:
                meta = dict(c)
                break
    if meta is None:
        if dossier is None:
            raise SystemExit(f"creation introuvable : {arg} (ni dossier, ni identifiant du manifeste)")
        meta = {}
        meta["id"] = dossier.name
        titre = dossier.name
        idx = dossier / "index.html"
        if idx.is_file():
            m = re.search(r"<title>(.*?)</title>", idx.read_text(encoding="utf-8", errors="replace"),
                          re.I | re.S)
            if m and m.group(1).strip():
                titre = html.unescape(m.group(1).strip())
        meta["title"] = titre
        meta["url"] = commun.BASE_URL + dossier.name + "/"
        meta["description"] = ""
        meta["iconUrl"] = commun.ICONE_DEFAUT
        meta["themeColor"] = commun.COULEUR_DEFAUT
        meta.setdefault("id", dossier.name)

    if overrides.get("titre"):
        meta["title"] = overrides["titre"]
    if overrides.get("description"):
        meta["description"] = overrides["description"]
    if overrides.get("url"):
        meta["url"] = overrides["url"]
    if overrides.get("icone"):
        meta["iconUrl"] = overrides["icone"]
    if overrides.get("couleur"):
        meta["themeColor"] = overrides["couleur"]
    if overrides.get("id"):
        meta["id"] = overrides["id"]

    if not meta.get("description"):
        raise SystemExit("description absente : ajoute creation.json dans le dossier ou passe --description")
    meta["id"] = str(meta.get("id") or arg)
    return meta


def faire_svg(matrice: list[list[bool]]) -> str:
    n = len(matrice)
    bouts = []
    for y, ligne in enumerate(matrice):
        x = 0
        while x < n:
            if ligne[x]:
                debut = x
                while x < n and ligne[x]:
                    x += 1
                bouts.append(f"M{debut},{y}h{x - debut}v1h{debut - x}z")
            else:
                x += 1
    d = "".join(bouts)
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {n} {n}" '
        f'shape-rendering="crispEdges" role="img" aria-label="QR de la création">'
        f'<rect width="{n}" height="{n}" fill="#ffffff"/>'
        f'<path d="{d}" fill="#000000"/></svg>'
    )


def generer_qr(payload: str):
    try:
        import qrcode
    except ImportError as exc:
        raise SystemExit("module Python qrcode absent : python3 -m pip install qrcode") from exc
    qr = qrcode.QRCode(
        error_correction=qrcode.constants.ERROR_CORRECT_M,
        border=4,
        box_size=12,
    )
    qr.add_data(payload)
    qr.make(fit=True)
    return qr.get_matrix()


def ecrire_png(matrice, chemin: Path) -> bool:
    try:
        from PIL import Image
    except ImportError:
        return False
    n = len(matrice)
    module = 12
    img = Image.new("RGB", (n * module, n * module), "white")
    px = img.load()
    for y, ligne in enumerate(matrice):
        for x, plein in enumerate(ligne):
            if plein:
                for dy in range(module):
                    for dx in range(module):
                        px[x * module + dx, y * module + dy] = (0, 0, 0)
    img.save(chemin, "PNG")
    return True


def verifier_png(chemin: Path, payload: str) -> str:
    try:
        import zxingcpp
        from PIL import Image
    except ImportError:
        return "verification QR non disponible (zxingcpp/Pillow absents)"
    res = zxingcpp.read_barcodes(Image.open(chemin))
    if not res:
        return "ECHEC : aucun QR lu dans le PNG"
    texte = res[0].text
    if texte != payload:
        return "ECHEC : contenu QR different du JSON attendu"
    return "QR decode OK"


def page_html(meta: dict, payload: str, svg: str) -> str:
    titre = echapper_html(meta["title"])
    url = echapper_html(meta["url"])
    code = echapper_html(payload)
    return f"""<!DOCTYPE html>
<html lang="fr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>r1 — {titre}</title>
<style>
  html, body {{ margin: 0; width: 100%; height: 100%; background: #ffffff; color: #111111; }}
  body {{ font-family: -apple-system, "Helvetica Neue", Helvetica, Arial, sans-serif; }}
  .wrap {{
    min-height: 100vh; width: 100vw; box-sizing: border-box;
    display: flex; flex-direction: column; align-items: center; justify-content: center;
    gap: 1.6vh; padding: 2vh 3vw; text-align: center;
  }}
  .haut {{ font-size: clamp(14px, 2.6vh, 28px); font-weight: 700; letter-spacing: .01em; }}
  .qr svg {{ height: min(68vh, 74vw); width: auto; max-width: 94vw; display: block; margin: 0 auto; }}
  .u {{ margin: 0; font-size: clamp(12px, 2vh, 21px); color: #333333; }}
  code {{
    display: block; max-width: 94vw; font-size: clamp(9px, 1.55vh, 16px);
    color: #555555; overflow-wrap: anywhere; line-height: 1.3;
  }}
</style>
</head>
<body>
<div class="wrap" id="page">
  <div class="haut">r1 : création « {titre} »</div>
  <div class="qr">{svg}</div>
  <p class="u">{url}</p>
  <code>{code}</code>
</div>
<script>
document.addEventListener('click', function () {{
  if (!document.fullscreenElement && document.documentElement.requestFullscreen) {{
    document.documentElement.requestFullscreen().catch(function () {{}});
  }}
}});
</script>
</body>
</html>
"""


def afficher_page(chemin_html: Path) -> bool:
    cible = chemin_html.resolve().as_uri()
    if sys.platform == "darwin":
        chrome = shutil.which("google-chrome") or "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
        if Path(chrome).exists():
            subprocess.Popen([chrome, "--start-fullscreen", "--app=" + cible],
                             stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                             start_new_session=True)
            return True
        subprocess.Popen(["open", cible], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        return True

    chrome = (shutil.which("google-chrome") or shutil.which("google-chrome-stable")
              or shutil.which("chromium") or shutil.which("chromium-browser"))
    if not chrome:
        print("Chrome introuvable : ouvre la page dans un navigateur :", cible)
        return False
    env = os.environ.copy()
    if not env.get("DISPLAY"):
        for num in ("99", "0", "1"):
            if Path(f"/tmp/.X11-unix/X{num}").exists():
                env["DISPLAY"] = f":{num}"
                break
    if not env.get("DISPLAY"):
        print("Aucun ecran (DISPLAY absent) : la page est prete :", cible)
        return False
    profil = f"/tmp/r1-qr-chrome-{os.getuid()}"
    taille = None
    try:
        sortie = subprocess.check_output(
            ["xdpyinfo", "-display", env["DISPLAY"]], stderr=subprocess.DEVNULL,
            timeout=2, text=True)
        for ligne in sortie.splitlines():
            if "dimensions:" in ligne:
                taille = ligne.split()[1]
                break
    except Exception:
        pass
    args = [chrome, "--no-sandbox", "--disable-gpu", "--kiosk", "--no-first-run",
            "--disable-features=Translate,TranslateUI", "--window-position=0,0"]
    if taille:
        args.append("--window-size=" + taille)
    args += ["--user-data-dir=" + profil, "--app=" + cible]
    try:
        subprocess.Popen(
            args,
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, env=env,
            start_new_session=True,
        )
    except Exception as exc:
        print(f"ouverture plein ecran impossible ({exc}) : {cible}", file=sys.stderr)
        return False
    time.sleep(0.8)
    print("page affichee en plein ecran :", cible)
    return True


def main() -> int:
    ap = argparse.ArgumentParser(description="QR JSON d une creation r1 + page plein ecran")
    ap.add_argument("creation", help="identifiant du manifeste ou chemin du dossier de creation")
    ap.add_argument("--racine", default=str(commun.RACINE))
    ap.add_argument("--sortie", default=None, help="dossier de sortie (defaut : qr/)")
    ap.add_argument("--titre")
    ap.add_argument("--description")
    ap.add_argument("--url")
    ap.add_argument("--icone")
    ap.add_argument("--couleur")
    ap.add_argument("--id")
    ap.add_argument("--afficher", action="store_true", help="affiche la page en plein ecran")
    ap.add_argument("--sans-afficher", action="store_true", help="ne pas ouvrir Chrome")
    ap.add_argument("--json", action="store_true", help="n affiche que le JSON compact sur stdout")
    a = ap.parse_args()

    racine = Path(a.racine).resolve()
    overrides = {
        "titre": a.titre, "description": a.description, "url": a.url,
        "icone": a.icone, "couleur": a.couleur, "id": a.id,
    }
    meta = resolve_creation(a.creation, racine, overrides)
    payload_obj = construire_payload(meta)
    e = valider_payload(payload_obj)
    if e:
        raise SystemExit("QR refuse : " + " ; ".join(e))
    avertir_forme(payload_obj)
    payload = json.dumps(payload_obj, ensure_ascii=False, separators=(",", ":"))

    cid = meta["id"]
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]*", cid):
        raise SystemExit(f"identifiant invalide pour un fichier : {cid}")
    sortie = Path(a.sortie).resolve() if a.sortie else racine / "qr"
    sortie.mkdir(parents=True, exist_ok=True)

    matrice = generer_qr(payload)
    svg = faire_svg(matrice)

    (sortie / f"{cid}.json").write_text(payload + "\n", encoding="utf-8")
    (sortie / f"{cid}.svg").write_text(svg + "\n", encoding="utf-8")
    chemin_html = sortie / f"{cid}.html"
    chemin_html.write_text(page_html(meta, payload, svg), encoding="utf-8")

    png = sortie / f"{cid}.png"
    png_ok = ecrire_png(matrice, png)
    etat_png = verifier_png(png, payload) if png_ok else "PNG non ecrit (Pillow absent)"

    if a.sortie is None:
        commun.ecrire_index_qr(racine, commun.decouvrir(racine))

    info = [
        f"creation : {cid} — {meta['title']}",
        f"JSON : {payload}",
        f"page : {chemin_html}",
        f"URL publique apres push : {commun.BASE_URL}qr/{cid}.html",
        f"PNG : {png if png_ok else 'absent'} — {etat_png}",
    ]
    if a.json:
        print(payload)
        for ligne in info:
            print(ligne, file=sys.stderr)
    else:
        for ligne in info:
            print(ligne)
    if "ECHEC" in etat_png:
        return 2

    if a.afficher and not a.sans_afficher:
        afficher_page(chemin_html)
    return 0


if __name__ == "__main__":
    sys.exit(main())
