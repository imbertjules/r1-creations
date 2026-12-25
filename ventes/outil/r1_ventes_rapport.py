#!/usr/bin/env python3
"""r1_ventes_rapport.py — construit le fichier de donnees de la carte r1 « ventes ».

Ce que ce script fait, dans cet ordre :

1. **Il lit la boite de Jules en IMAP (lecture seule)**, avec le mot de passe
   d application fourni par `/opt/data/scripts/cred.sh` (seul point d acces au
   secret ; la valeur reste en memoire, jamais sur disque ni dans `ps`). Il
   cherche le courriel le plus recent « Your Sales Report Is Ready » envoye par
   noreply@garmin.com. Ce courriel donne la **periode annoncee** par Garmin
   (par exemple « from Nov 15, 2026 to Dec 15, 2026 ») et sa date. Il ne contient
   aucun chiffre : les montants sont dans le tableau marchand, derriere une
   connexion. Le script ne s y connecte jamais.
2. **Il lit les exports CSV** du tableau marchand poses dans
   `/opt/data/ventes/garmin/` (bouton « Export CSV » des documents Garmin) et
   ne garde que les lignes dont la date de transaction tombe dans la periode
   annoncee : deux periodes ne sont jamais melangees.
3. **Il chiffre et ecrit** `data.json` (ce que lit la carte) et `etat.md.enc`
   (le meme contenu lisible par un humain, chiffre), en AES-256-GCM avec le code
   des cartes lu dans Vaultwarden. Aucun contenu en clair n'est ecrit dans le
   dossier publie.
4. **En cas d echec** (aucun courriel lisible, aucun CSV exploitable, aucune
   ligne dans la periode), il sort en code 2 **sans toucher** aux fichiers
   existants : le dernier fichier valide reste en place.

Ce qu il ne fait pas : aucune connexion au tableau marchand Garmin, aucun envoi,
aucune ecriture dans la boite, aucun marquage lu.

Usage :
  r1_ventes_rapport.py                     # chiffre et ecrit data.json + etat.md.enc, affiche le resume
  r1_ventes_rapport.py --publier           # idem, puis commit et push du depot r1-creations
  r1_ventes_rapport.py --simuler           # n ecrit rien, affiche le resume
  r1_ventes_rapport.py --sortie /chemin    # autre dossier de sortie (defaut : ventes/ du depot)

Codes de sortie : 0 reussi ; 2 echec propre, rien n a ete ecrit.
"""
from __future__ import annotations

import argparse
import csv
import datetime as dt
import email
import email.utils
import json
import os
import re
import subprocess
import sys
import time
import urllib.request
import tempfile
from email.header import decode_header, make_header
from pathlib import Path
from zoneinfo import ZoneInfo

CRED = Path(os.environ.get("CRED_SH") or "/opt/data/scripts/cred.sh")
IMAP_HOTE = "imap.gmail.com"
IMAP_DOSSIER = '"[Gmail]/Tous les messages"'
EXPEDITEUR = "noreply@garmin.com"
SUJET = "Your Sales Report Is Ready"

def _module_chiffrement():
    """Charge outils/chiffrement.py (depot ou copie fix) sans dependre du cwd."""
    candidats = [
        Path(__file__).resolve().parent.parent.parent / "outils",
        Path("/opt/data/workspace/r1-creations/outils"),
    ]
    for dossier in candidats:
        if (dossier / "chiffrement.py").exists():
            if str(dossier) not in sys.path:
                sys.path.insert(0, str(dossier))
            import chiffrement
            return chiffrement
    raise Echec("module de chiffrement introuvable (outils/chiffrement.py)")

DEFAUT_CSV = Path("/opt/data/ventes/garmin")
DEFAUT_KIEZELPAY = Path("/opt/data/ventes/kiezelpay")
DEFAUT_SORTIE = Path("/opt/data/workspace/r1-creations/ventes")
PARIS = ZoneInfo("Europe/Paris")  # heure locale : UTC+1 en hiver, UTC+2 en été

#: En-tete des lignes de vente dans l export CSV de Garmin.
ENTETE_VENTES = ("Transaction Date,Settlement Date,App ID,Title,Developer Name,"
                 "Country of Sale,Developer Share")
ENTETE_RETOURS = "App ID,Title,Number of Returns"

#: Sources declarees par Jules, meme quand elles ne sont pas lisibles.
#: « kisolpay » entendu a la voix = KiezelPay (plateforme de paiement Pebble).
SOURCES_DECLAREES = [
    {"id": "garmin", "nom": "Garmin", "motif": "Connect IQ"},
    {"id": "kiezelpay", "nom": "KiezelPay", "motif": "Pebble"},
    {"id": "itch", "nom": "itch.io", "motif": "Playdate"},
]

#: itch.io : clé d API dans un fichier secret du fix, état des achats déjà vus à côté
#: des relevés. L API ne date pas les achats (il faudrait l adresse de l acheteur) :
#: chaque nouvel achat compté sur un jeu est daté du jour où le relevé le voit.
ITCH_CLE = Path(os.environ.get("ITCH_CLE") or "/opt/data/secrets/itch.json")
DEFAUT_ITCH = Path("/opt/data/ventes/itch")
ITCH_API = os.environ.get("ITCH_API", "https://itch.io/api/1/key").rstrip("/")

#: Stores d applications de la page « applis » : la liste est tenue sur le fix, hors du
#: dépôt. Un store porte `artiste` (App Store) ou `developpeur` (Garmin) quand le nombre
#: d applis se lit sur le store public ; sinon `en_ligne` est écrit à la main, daté par `maj`.
STORES_FICHIER = Path(os.environ.get("STORES_FICHIER") or "/opt/data/ventes/stores.json")
APPLE_API = os.environ.get("APPLE_API", "https://itunes.apple.com/lookup")
GARMIN_API = os.environ.get(
    "GARMIN_API", "https://apps.garmin.com/api/appsLibraryExternalServices/api/asw/apps/developer")


class Echec(Exception):
    """Echec propre : rien n est ecrit, le dernier fichier valide reste."""


# --- acces au secret ---------------------------------------------------------

def mot_de_passe() -> str:
    valeur = os.environ.get("COURRIELS_PASSWORD")
    if valeur:
        return valeur
    try:
        r = subprocess.run([str(CRED)], capture_output=True, text=True, timeout=180)
    except OSError as e:
        raise Echec(f"cred.sh illisible ({type(e).__name__})")
    if r.returncode != 0 or not r.stdout.strip():
        cause = (r.stderr or "").strip().splitlines()
        raise Echec("mot de passe d application indisponible : "
                    + (cause[-1][:160] if cause else f"cred.sh code {r.returncode}"))
    return r.stdout.strip()


#: Adresse du compte IMAP : jamais dans le dépôt. Variable COURRIELS_COMPTE, sinon champ
#: « compte » du fichier secret du fix (droits 600).
COMPTE_FICHIER = Path(os.environ.get("COURRIELS_COMPTE_FICHIER")
                      or "/opt/data/secrets/courriels-compte.json")


def compte_imap() -> str:
    valeur = (os.environ.get("COURRIELS_COMPTE") or "").strip()
    if valeur:
        return valeur
    try:
        valeur = str(json.loads(COMPTE_FICHIER.read_text(encoding="utf-8")).get("compte") or "")
    except (OSError, ValueError, AttributeError):
        valeur = ""
    if not valeur.strip():
        raise Echec(f"compte IMAP introuvable (COURRIELS_COMPTE ou {COMPTE_FICHIER})")
    return valeur.strip()


# --- courriel Garmin ---------------------------------------------------------

def _texte(part: email.message.Message) -> str:
    brut = part.get_payload(decode=True) or b""
    return brut.decode(part.get_content_charset() or "utf-8", "replace")


def _sans_balises(html: str) -> str:
    txt = re.sub(r"<(script|style)[^>]*>.*?</\1>", " ", html, flags=re.S | re.I)
    txt = re.sub(r"<[^>]+>", " ", txt)
    txt = txt.replace("&nbsp;", " ")
    return re.sub(r"\s+", " ", txt)


MOIS_FR = {1: "janvier", 2: "février", 3: "mars", 4: "avril", 5: "mai", 6: "juin",
           7: "juillet", 8: "août", 9: "septembre", 10: "octobre", 11: "novembre",
           12: "décembre"}
MOIS = {m: i for i, m in enumerate(
    ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"], 1)}
RE_PERIODE = re.compile(
    r"from\s+([A-Z][a-z]{2})\s+(\d{1,2}),\s*(\d{4})\s+to\s+([A-Z][a-z]{2})\s+(\d{1,2}),\s*(\d{4})")


def _date(mon: str, jour: str, an: str) -> dt.date:
    if mon not in MOIS:
        raise Echec(f"mot de mois inconnu dans le courriel Garmin : {mon}")
    return dt.date(int(an), MOIS[mon], int(jour))


def jour_paris(valeur: str) -> str | None:
    """Date locale Europe/Paris d un horodatage d export, au format ``AAAA-MM-JJ``.

    Les exports Garmin datent les ventes en UTC (« 2026-06-30 23:30:00 UTC ») :
    une vente tardive peut donc tomber le lendemain à Paris (UTC+2 en été).
    Une valeur déjà réduite à une date (sans fuseau) est gardée telle quelle.
    """
    texte = (valeur or "").strip()
    if not texte:
        return None
    if re.match(r"^\d{4}-\d{2}-\d{2}$", texte):
        return texte
    if texte.endswith(" UTC"):
        texte = texte[:-4] + "+00:00"
    try:
        quand = dt.datetime.fromisoformat(texte)
    except ValueError:
        return None
    if quand.tzinfo is None:
        return None
    return quand.astimezone(PARIS).date().isoformat()


def releve_garmin() -> dict:
    """Dernier courriel « Your Sales Report Is Ready » : periode annoncee + date."""
    import imaplib

    M = None
    try:
        M = imaplib.IMAP4_SSL(IMAP_HOTE, 993, timeout=60)
        M.login(compte_imap(), mot_de_passe())
        typ, _ = M.select(IMAP_DOSSIER, readonly=True)
        if typ != "OK":
            raise Echec(f"dossier IMAP illisible ({typ})")
        typ, data = M.search(None, "SUBJECT", '"%s"' % SUJET)
        if typ != "OK":
            raise Echec(f"recherche IMAP refusee ({typ})")
        ids = (data[0] or b"").split()
        if not ids:
            raise Echec("aucun courriel Garmin de releve de ventes dans la boite")
        for uid in reversed(ids):
            typ, d = M.fetch(uid, "(BODY.PEEK[])")
            if typ != "OK":
                continue
            brut = b"".join(x[1] for x in d if isinstance(x, tuple))
            if not brut:
                continue
            msg = email.message_from_bytes(brut)
            expediteur = str(msg.get("From", "")).lower()
            if EXPEDITEUR not in expediteur:
                continue
            corps = ""
            for part in msg.walk():
                if part.get_content_type() == "text/html":
                    corps += _sans_balises(_texte(part))
                elif part.get_content_type() == "text/plain":
                    corps += " " + _texte(part)
            m = RE_PERIODE.search(corps)
            if not m:
                continue
            debut, fin = _date(*m.group(1, 2, 3)), _date(*m.group(4, 5, 6))
            quand = email.utils.parsedate_to_datetime(msg.get("Date")) if msg.get("Date") else None
            if quand is not None:
                quand = quand.astimezone(PARIS)
            return {
                "sujet": str(make_header(decode_header(msg.get("Subject", "")))),
                "recu": quand.isoformat() if quand else None,
                "date": debut.isoformat(),
                "fin": fin.isoformat(),
            }
        raise Echec("courriels de releve Garmin trouves, mais aucun avec une periode lisible")
    except Echec:
        raise
    except imaplib.IMAP4.error as e:
        raise Echec(f"erreur IMAP pendant la lecture des ventes : {str(e)[:160]}")
    except OSError as e:
        raise Echec(f"connexion IMAP impossible : {type(e).__name__} {str(e)[:160]}")
    finally:
        if M is not None:
            try:
                M.logout()
            except Exception:
                pass


def courriels_kiezelpay() -> int:
    """Nombre de courriels KiezelPay dans la boite (mesure, pas supposition)."""
    import imaplib

    M = None
    try:
        M = imaplib.IMAP4_SSL(IMAP_HOTE, 993, timeout=60)
        M.login(compte_imap(), mot_de_passe())
        typ, _ = M.select(IMAP_DOSSIER, readonly=True)
        if typ != "OK":
            raise Echec(f"dossier IMAP illisible ({typ})")
        typ, data = M.search(None, "X-GM-RAW", '"kiezelpay"')
        if typ != "OK":
            raise Echec(f"recherche IMAP refusee ({typ})")
        return len((data[0] or b"").split())
    except Echec:
        raise
    except imaplib.IMAP4.error as e:
        raise Echec(f"erreur IMAP pendant le comptage KiezelPay : {str(e)[:160]}")
    except OSError as e:
        raise Echec(f"connexion IMAP impossible : {type(e).__name__} {str(e)[:160]}")
    finally:
        if M is not None:
            try:
                M.logout()
            except Exception:
                pass


# --- exports CSV -------------------------------------------------------------

def lire_export(chemin: Path) -> dict:
    """Un export Garmin -> ventes, retours et couverture lue."""
    lignes = chemin.read_text(encoding="utf-8-sig").splitlines()
    i = next((k for k, l in enumerate(lignes) if l.startswith(ENTETE_VENTES)), None)
    if i is None:
        raise Echec(f"{chemin.name} : en-tete de ventes introuvable")
    ventes = []
    k = i + 1
    while k < len(lignes) and lignes[k].strip() and not lignes[k].startswith(ENTETE_RETOURS):
        k += 1
    lecteur = csv.DictReader([lignes[i]] + lignes[i + 1:k])
    for r in lecteur:
        try:
            net = float(r["Developer Share"])
        except (TypeError, ValueError):
            continue
        jour = jour_paris(r.get("Transaction Date") or "")
        if jour is None:
            continue
        ventes.append({
            "jour": jour,
            "titre": (r.get("Title") or "").strip(),
            "net": net,
            "devise": (r.get("Share Currency") or "EUR").strip(),
            "pays": (r.get("Country of Sale") or "").strip(),
        })
    retours = []
    j = next((n for n, l in enumerate(lignes) if l.startswith(ENTETE_RETOURS)), None)
    if j is not None:
        for r in csv.DictReader(lignes[j:j + 200]):
            try:
                n = int((r.get("Number of Returns") or "0").strip())
            except ValueError:
                n = 0
            if n > 0:
                retours.append({"titre": (r.get("Title") or "").strip(), "n": n})
    return {"fichier": chemin.name, "ventes": ventes, "retours": retours,
            "couvert_de": min((v["jour"] for v in ventes), default=None),
            "couvert_a": max((v["jour"] for v in ventes), default=None)}


def lire_exports(dossier: Path) -> list:
    if not dossier.is_dir():
        raise Echec(f"dossier des exports introuvable : {dossier}")
    exports = []
    for p in sorted(dossier.glob("*.csv")):
        try:
            exports.append(lire_export(p))
        except Echec:
            continue
    if not exports:
        raise Echec(f"aucun export CSV exploitable dans {dossier}")
    return exports


def lire_kiezelpay(dossier: Path):
    """Dernier releve JSON de l API marchand KiezelPay (pose dans le dossier)."""
    if not dossier.is_dir():
        return None
    fichiers = sorted(dossier.glob("*.json"), key=lambda p: p.name)
    if not fichiers:
        return None
    chemin = fichiers[-1]
    try:
        doc = json.loads(chemin.read_text(encoding="utf-8"))
        taux = float(doc["taux_eur"])
        achats = []
        for a in doc.get("achats") or []:
            if a.get("statut") != "Success" or a.get("rembourse"):
                continue
            achats.append({
                "jour": str(a["date"])[:10],
                "produit": str(a["produit"]),
                "net_usd": float(a["net_usd"]),
            })
        if not achats:
            return None
        return {"fichier": chemin.name, "lu": doc.get("lu"), "taux_eur": taux,
                "taux_source": doc.get("taux_source") or "", "achats": achats,
                "essais_actifs": (doc.get("totaux_usd") or {}).get("essais_actifs"),
                "solde_usd": (doc.get("totaux_usd") or {}).get("solde")}
    except (OSError, ValueError, KeyError, TypeError):
        return None


def _itch_jeux(cle: str) -> list:
    """Les jeux du compte itch.io : id, titre, nombre d achats, gains en centimes USD."""
    import urllib.request
    q = urllib.request.Request(ITCH_API + "/my-games",
                               headers={"Authorization": "Bearer " + cle,
                                        "User-Agent": "releve-ventes-r1"})
    with urllib.request.urlopen(q, timeout=30) as r:
        doc = json.loads(r.read().decode("utf-8"))
    if not isinstance(doc, dict) or doc.get("errors"):
        raise ValueError("réponse itch.io refusée")
    jeux = []
    for g in doc.get("games") or []:
        cents = sum(int(e.get("amount") or 0) for e in (g.get("earnings") or [])
                    if (e.get("currency") or "USD") == "USD")
        jeux.append({"id": str(g["id"]), "titre": str(g.get("title") or g["id"]),
                     "achats": int(g.get("purchases_count") or 0), "cents": cents})
    return jeux


def suivre_itch(jeux: list, etat: dict, jour: str) -> dict:
    """Ajoute à l état les achats apparus depuis le passage précédent, datés de `jour`.

    Le net d un nouvel achat est la hausse des gains du jeu, partagée entre les achats
    nouveaux. Un compte qui baisse (remboursement) ne retire rien : il est noté.
    """
    vus = etat.setdefault("jeux", {})
    achats = etat.setdefault("achats", [])
    for g in jeux:
        avant = vus.get(g["id"]) or {"achats": 0, "cents": 0}
        nouveaux = g["achats"] - int(avant.get("achats") or 0)
        if nouveaux > 0:
            hausse = max(0, g["cents"] - int(avant.get("cents") or 0))
            for _ in range(nouveaux):
                achats.append({"jour": jour, "produit": g["titre"],
                               "net_usd": round(hausse / 100 / nouveaux, 4)})
        vus[g["id"]] = {"titre": g["titre"], "achats": g["achats"], "cents": g["cents"]}
    return etat


def lire_itch(dossier: Path, ecrire: bool = True):
    """Achats itch.io (en USD) suivis dans `dossier/achats.json`, ou None si non lu."""
    try:
        cle = str(json.loads(ITCH_CLE.read_text(encoding="utf-8")).get("api_key") or "").strip()
    except (OSError, ValueError, AttributeError):
        return None
    if not cle:
        return None
    chemin = dossier / "achats.json"
    try:
        etat = json.loads(chemin.read_text(encoding="utf-8")) if chemin.exists() else {}
        if not isinstance(etat, dict):
            etat = {}
        jeux = _itch_jeux(cle)
    except Exception:  # réseau, quota, réponse inattendue : itch.io non lu cette fois
        return None
    maintenant = dt.datetime.now(PARIS).replace(microsecond=0)
    etat = suivre_itch(jeux, etat, maintenant.date().isoformat())
    etat["lu"] = maintenant.isoformat()
    if ecrire:
        ecrire_atomique(chemin, json.dumps(etat, ensure_ascii=False, indent=2) + "\n")
    return {"fichier": "API itch.io (my-games)", "lu": etat["lu"],
            "achats": list(etat.get("achats") or []), "jeux": len(jeux)}


# --- stores d applications ----------------------------------------------------

def _json_public(url: str):
    q = urllib.request.Request(url, headers={"User-Agent": "releve-ventes-r1",
                                             "Accept": "application/json"})
    with urllib.request.urlopen(q, timeout=30) as r:
        return json.loads(r.read().decode("utf-8"))


def applis_apple(artiste: str) -> int:
    """Nombre d applis du compte visibles sur l App Store français."""
    doc = _json_public(f"{APPLE_API}?id={artiste}&entity=software&country=fr&limit=200")
    return len({x["trackId"] for x in doc["results"] if x.get("wrapperType") == "software"})


def applis_garmin(developpeur: str) -> tuple[int, int]:
    """(applis en ligne, téléchargements) : Garmin ne donne que des paliers (1, 10, 100…),
    la somme est donc un minimum. `startPageIndex` est un rang d appli, pas un numéro de page."""
    vues, rang, taille = {}, 0, 30
    while True:
        lot = _json_public(f"{GARMIN_API}/{developpeur}?startPageIndex={rang}"
                           f"&pageSize={taille}&sortType=mostPopular")
        neuves = [a for a in lot if a["id"] not in vues]
        vues.update({a["id"]: a for a in lot})
        if len(lot) < taille or not neuves:
            break
        rang += taille
    en_ligne = [a for a in vues.values() if a.get("status") == "APPROVED"]
    return len(en_ligne), sum(int(a.get("downloadCount") or 0) for a in en_ligne)


def lire_stores(fichier: Path) -> dict:
    """Les stores de la page « applis ». Un store injoignable est noté non lu : cette page
    ne fait jamais échouer le relevé des ventes."""
    try:
        doc = json.loads(fichier.read_text(encoding="utf-8"))
        declares = list(doc["stores"])
    except (OSError, ValueError, KeyError, TypeError):
        return {"maj": None, "liste": []}
    liste = []
    for s in declares:
        en_ligne, telechargements, minimum = s.get("en_ligne"), None, False
        note = s.get("note") or ""
        try:
            if s.get("artiste"):
                en_ligne = applis_apple(s["artiste"])
            elif s.get("developpeur"):
                en_ligne, telechargements = applis_garmin(s["developpeur"])
                minimum = True
        except Exception:  # réseau, quota, réponse inattendue : store non lu cette fois
            en_ligne, telechargements, minimum, note = None, None, False, "store injoignable"
        liste.append({"id": s["id"], "nom": s["nom"], "en_ligne": en_ligne,
                      "telechargements": telechargements, "minimum": minimum, "note": note})
    return {"maj": doc.get("maj"), "liste": liste}


# --- construction ------------------------------------------------------------

def arrondi(x: float) -> float:
    return round(x + 0.0, 2)


def jours_ouvres_entre(avant: dt.date, apres: dt.date) -> int:
    """Jours du lundi au vendredi strictement après `avant`, jusqu à `apres` inclus."""
    n, j = 0, avant + dt.timedelta(days=1)
    while j <= apres:
        if j.weekday() < 5:
            n += 1
        j += dt.timedelta(days=1)
    return n


def _neg_date(s: str | None) -> int:
    return -dt.date.fromisoformat(s).toordinal() if s else 0


def construire(exports: list, releve: dict, kiezel: int, kp: dict | None = None,
               itch: dict | None = None, aujourdhui: dt.date | None = None,
               stores: dict | None = None) -> dict:
    debut = dt.date.fromisoformat(releve["date"])
    fin_garmin = dt.date.fromisoformat(releve["fin"])
    # Garmin n envoie pas de rapport le week-end : la période reste celle du vendredi.
    # Les autres sources (KiezelPay, itch.io) et la courbe vont jusqu à aujourd hui,
    # pour qu une vente du samedi ne reste pas hors période jusqu au lundi.
    fin = max(fin_garmin, aujourdhui) if aujourdhui else fin_garmin

    # Un seul releve a la fois : l export le plus recent, jamais deux melanges. A fin
    # egale, le plus large : un export court (du 17 au 19/12) ne doit pas masquer
    # l export complet qui couvre les memes dernieres ventes.
    principal = min(exports, key=lambda e: (_neg_date(e["couvert_a"]), e["couvert_de"] or "9"))
    exports = [principal]
    retenues, retours = [], {}
    for v in principal["ventes"]:
        j = dt.date.fromisoformat(v["jour"])
        if debut <= j <= fin_garmin:
            retenues.append(v)
    if principal["couvert_a"] and dt.date.fromisoformat(principal["couvert_a"]) >= fin_garmin - dt.timedelta(days=7):
        for r in principal["retours"]:
            retours[r["titre"]] = max(retours.get(r["titre"], 0), r["n"])

    # KiezelPay : achats reussis et non rembourses dans la meme periode, en USD,
    # convertis en EUR au taux BCE note dans le releve.
    kp_retenues = []
    if kp:
        for a in kp["achats"]:
            j = dt.date.fromisoformat(a["jour"])
            if debut <= j <= fin:
                kp_retenues.append(a)
    taux = kp["taux_eur"] if kp else 0.0
    # itch.io : gains en USD, convertis au même taux BCE que KiezelPay. Sans ce taux,
    # itch.io est noté non lu plutôt que compté au hasard.
    if itch is not None and not taux:
        itch = None
        itch_raison = "taux USD → EUR indisponible (aucun relevé KiezelPay)"
    else:
        itch_raison = "aucune clé d API itch.io lisible, ou API injoignable"
    itch_retenues = []
    if itch:
        for a in itch["achats"]:
            j = dt.date.fromisoformat(a["jour"])
            if debut <= j <= fin:
                itch_retenues.append(a)
    net_garmin = arrondi(sum(v["net"] for v in retenues))
    net_kp = arrondi(sum(a["net_usd"] for a in kp_retenues) * taux) if kp_retenues else 0.0
    net_itch = arrondi(sum(a["net_usd"] for a in itch_retenues) * taux) if itch_retenues else 0.0
    net = arrondi(net_garmin + net_kp + net_itch)
    jours = (fin - debut).days + 1
    tous_jours = ([v["jour"] for v in retenues] + [a["jour"] for a in kp_retenues]
                  + [a["jour"] for a in itch_retenues])
    # Une période sans vente Garmin reste publiable si une autre source a vendu
    # (KiezelPay, itch.io) ; seule une période sans aucune vente est refusée.
    if not tous_jours:
        raise Echec(f"aucune vente du {debut} au {fin}, toutes sources confondues")
    premier, dernier = min(tous_jours), max(tous_jours)

    par_produit = {}
    for v in retenues:
        p = par_produit.setdefault(v["titre"], {"nom": v["titre"], "ventes": 0, "net": 0.0,
                                               "source": "Garmin"})
        p["ventes"] += 1
        p["net"] += v["net"]
    for a in kp_retenues:
        p = par_produit.setdefault(a["produit"], {"nom": a["produit"], "ventes": 0, "net": 0.0,
                                                  "source": "KiezelPay"})
        p["ventes"] += 1
        p["net"] += a["net_usd"] * taux
    for a in itch_retenues:
        p = par_produit.setdefault(a["produit"], {"nom": a["produit"], "ventes": 0, "net": 0.0,
                                                  "source": "itch.io"})
        p["ventes"] += 1
        p["net"] += a["net_usd"] * taux
    produits = sorted(par_produit.values(), key=lambda p: (-p["ventes"], -p["net"], p["nom"]))
    for p in produits:
        p["net"] = arrondi(p["net"])

    lignes = [{"jour": v["jour"], "net": v["net"]} for v in retenues]
    lignes += [{"jour": a["jour"], "net": a["net_usd"] * taux} for a in kp_retenues]
    lignes += [{"jour": a["jour"], "net": a["net_usd"] * taux} for a in itch_retenues]

    # Serie journaliere de toute la periode annoncee : un point par jour, du
    # debut a la fin, zero les jours sans vente. Sert au graphique de la carte.
    par_jour = {}
    for v in lignes:
        pj = par_jour.setdefault(v["jour"], {"ventes": 0, "net": 0.0})
        pj["ventes"] += 1
        pj["net"] += v["net"]
    serie = []
    jour_courant = debut
    while jour_courant <= fin:
        jiso = jour_courant.isoformat()
        pj = par_jour.get(jiso, {"ventes": 0, "net": 0.0})
        serie.append({"jour": jiso, "ventes": pj["ventes"], "net": arrondi(pj["net"])})
        jour_courant += dt.timedelta(days=1)

    # Dates deja locales (Europe/Paris) : le mois et l annee sont ceux des
    # dernieres ventes, pas ceux de la fin annoncee de la periode.
    par_mois = {}
    for v in lignes:
        par_mois[v["jour"][:7]] = par_mois.get(v["jour"][:7], 0.0) + v["net"]
    mois_courant = max(par_mois) if par_mois else dernier[:7]
    ventes_mois = [v for v in lignes if v["jour"][:7] == mois_courant]
    annee = int(dernier[:4])
    ventes_annee = [v for v in lignes if v["jour"][:4] == str(annee)]

    # Periode precedente de meme duree, seulement si un export la couvre.
    pdebut, pfin = debut - dt.timedelta(days=jours), debut - dt.timedelta(days=1)
    couvert = any(e["couvert_de"] and dt.date.fromisoformat(e["couvert_de"]) <= pdebut
                  for e in exports)
    precedentes = [v for e in exports for v in e["ventes"]
                   if pdebut <= dt.date.fromisoformat(v["jour"]) <= pfin]
    tendance = {
        "de": pdebut.isoformat(), "a": pfin.isoformat(),
        "ventes": len(precedentes) if couvert else None,
        "net": arrondi(sum(v["net"] for v in precedentes)) if couvert else None,
        "lisible": couvert,
    }

    retours_liste = [{"nom": t, "n": n} for t, n in sorted(retours.items(), key=lambda x: -x[1])]
    nb_retours = sum(r["n"] for r in retours_liste)

    sources = [{"id": "garmin", "nom": "Garmin", "etat": "lu",
                "ventes": len(retenues), "net": net_garmin, "retours": nb_retours,
                "fichiers": sorted({e["fichier"] for e in exports})}]
    if kp is not None:
        sources.append({
            "id": "kiezelpay", "nom": "KiezelPay", "etat": "lu",
            "ventes": len(kp_retenues), "net": net_kp, "retours": 0,
            "fichiers": [kp["fichier"]],
            "devise_source": "USD",
            "net_source": arrondi(sum(a["net_usd"] for a in kp_retenues)),
            "taux_eur": taux,
            "taux_source": kp.get("taux_source") or "",
        })
    if itch is not None:
        sources.append({
            "id": "itch", "nom": "itch.io", "etat": "lu",
            "ventes": len(itch_retenues), "net": net_itch, "retours": 0,
            "fichiers": [itch["fichier"]],
            "devise_source": "USD",
            "net_source": arrondi(sum(a["net_usd"] for a in itch_retenues)),
            "taux_eur": taux,
            "taux_source": kp.get("taux_source") or "",
        })
    non_lues = ([] if kp is not None else
                [{"id": "kiezelpay", "nom": "KiezelPay",
                  "raison": "aucun releve KiezelPay depose ; tableau derriere une connexion"}])
    if itch is None:
        non_lues.append({"id": "itch", "nom": "itch.io", "raison": itch_raison})

    alertes = []
    if kp is None:
        alertes.append("KiezelPay non lu")
    if itch is None:
        alertes.append("itch.io non lu")
    if (fin - dt.date.fromisoformat(dernier)).days > 1:
        alertes.append("dernière vente le " + dernier[8:10] + "/" + dernier[5:7])
    # Rapport Garmin ancien : plus d un jour ouvré sans rapport (le week-end ne compte pas).
    if jours_ouvres_entre(fin_garmin, aujourdhui or dt.date.today()) > 1:
        alertes.append("releve ancien")

    meilleure = max(sources, key=lambda x: (x["net"], x["ventes"]))["nom"]

    d = {
        "v": 1,
        "maj": dt.datetime.now(PARIS).replace(microsecond=0).isoformat(),
        "releve": {"date": releve["date"], "fin": releve["fin"],
                   "recu": releve["recu"], "source": "courriel Garmin"},
        "periode": {"debut": releve["date"], "fin": fin.isoformat(), "jours": jours,
                    "premier": premier, "dernier": dernier,
                    "jours_couverts": (dt.date.fromisoformat(dernier)
                                       - dt.date.fromisoformat(premier)).days + 1},
        "totaux": {"ventes": len(retenues) + len(kp_retenues) + len(itch_retenues), "net": net,
                   "devise": "EUR", "retours": nb_retours},
        "sources": sources,
        "non_lues": non_lues,
        "produits": produits,
        "serie": serie,
        "retours": retours_liste,
        "ou": {
            "mois": {"libelle": MOIS_FR.get(int(mois_courant[5:7]), mois_courant),
                     "ventes": len(ventes_mois),
                     "net": arrondi(sum(v["net"] for v in ventes_mois))},
            "annee": {"libelle": str(annee), "ventes": len(ventes_annee),
                      "net": arrondi(sum(v["net"] for v in ventes_annee))},
            "meilleure_source": meilleure,
            "tendance": tendance,
        },
        "alertes": alertes,
        "stores": stores or {"maj": None, "liste": []},
    }
    if kp is not None:
        d["change"] = {"USD_EUR": taux, "source": kp.get("taux_source") or "",
                       "lu": kp.get("lu")}
    return d


def etat_markdown(d: dict, releve: dict, exports: list, kp: dict | None = None) -> str:
    p, t = d["periode"], d["totaux"]
    l = []
    l.append("# Relevé des ventes de la carte r1\n")
    l.append(f"Écrit le {d['maj'][:16].replace('T', ' ')} (heure de Paris).\n")
    l.append("## Période\n")
    l.append(f"- Annoncée par Garmin (courriel du {releve['date']} au {releve['fin']}, "
             f"reçu le {(releve['recu'] or '')[:16].replace('T', ' ')}) : "
             f"**du {p['debut']} au {p['fin']}**, soit {p['jours']} jours.")
    l.append(f"- Ventes réellement présentes dans ces bornes : **du {p['premier']} au "
             f"{p['dernier']}**, soit {p['jours_couverts']} jours.")
    l.append("- Aucune ligne hors de ces bornes n est comptée : deux périodes ne sont jamais mélangées.\n")
    l.append("## Totaux\n")
    l.append(f"- **{t['ventes']} ventes**, **{t['net']:.2f} EUR** de part développeur (net encaissé).")
    l.append(f"- **{t['retours']} retours** signalés par Garmin.\n")
    l.append("## Par source\n")
    for s in d["sources"]:
        if s["id"] == "itch":
            l.append(f"- **{s['nom']}** : {s['ventes']} ventes, {s['net']:.2f} EUR "
                     f"({s['net_source']:.2f} USD au taux de {s['taux_eur']:.5f} EUR par USD), "
                     f"{s['retours']} retours — lu par l API itch.io ; chaque achat est daté "
                     f"du jour où le relevé l a vu.")
        elif s["id"] == "kiezelpay":
            l.append(f"- **{s['nom']}** : {s['ventes']} ventes, {s['net']:.2f} EUR "
                     f"({s['net_source']:.2f} USD au taux de {s['taux_eur']:.5f} EUR par USD), "
                     f"{s['retours']} retours — lu par l API marchand KiezelPay "
                     f"({s['fichiers'][0]}).")
        else:
            l.append(f"- **{s['nom']}** : {s['ventes']} ventes, {s['net']:.2f} EUR, "
                     f"{s['retours']} retours — lu dans {', '.join(s['fichiers'])}.")
    for s in d["non_lues"]:
        l.append(f"- **{s['nom']}** : non lu — {s['raison']}.")
    l.append("")
    l.append("## Par produit\n")
    l.append("| Ventes | Net (EUR) | Produit |")
    l.append("|---:|---:|---|")
    for x in d["produits"]:
        l.append(f"| {x['ventes']} | {x['net']:.2f} | {x['nom']} |")
    l.append("")
    if kp is not None:
        l.append("Les produits KiezelPay sont convertis en EUR au taux BCE indiqué ci-dessus.\n")
    if d["retours"]:
        l.append("## Retours\n")
        for r in d["retours"]:
            l.append(f"- {r['n']} x {r['nom']}")
        l.append("")
    if d["stores"]["liste"]:
        l.append("## Téléchargements par store\n")
        for s in d["stores"]["liste"]:
            applis = "non lu" if s["en_ligne"] is None else f"{s['en_ligne']} applis en ligne"
            tel = ("téléchargements non lus" if s["telechargements"] is None else
                   f"{s['telechargements']} téléchargements" + (" au moins" if s["minimum"] else ""))
            l.append(f"- **{s['nom']}** : {applis}, {tel}"
                     + (f" — {s['note']}." if s["note"] else "."))
        l.append("")
    o = d["ou"]
    l.append("## Où j en suis\n")
    l.append(f"- Mois {o['mois']['libelle']} : {o['mois']['ventes']} ventes, {o['mois']['net']:.2f} EUR.")
    l.append(f"- Année {o['annee']['libelle']} : {o['annee']['ventes']} ventes, {o['annee']['net']:.2f} EUR.")
    l.append(f"- Meilleure source : {o['meilleure_source']}.")
    tn = o["tendance"]
    if tn["lisible"]:
        l.append(f"- Période précédente ({tn['de']} au {tn['a']}) : {tn['ventes']} ventes, "
                 f"{tn['net']:.2f} EUR.")
    else:
        l.append(f"- Période précédente ({tn['de']} au {tn['a']}) : pas de données, "
                 "aucun export ne la couvre.")
    l.append("")
    l.append("## D où vient chaque chiffre\n")
    for e in exports:
        l.append(f"- `{e['fichier']}` : {len(e['ventes'])} ventes, du {e['couvert_de']} "
                 f"au {e['couvert_a']}, export CSV du tableau marchand Garmin.")
    l.append("- Periode annoncee : courriel Garmin « Your Sales Report Is Ready ».")
    if kp is not None:
        l.append(f"- KiezelPay : API marchand `/history` (successOnly=false), {len(kp['achats'])} achats "
                 f"réussis du {min(a['jour'] for a in kp['achats'])} au {max(a['jour'] for a in kp['achats'])}, "
                 f"relevé `{kp['fichier']}` du {(kp.get('lu') or '')[:16].replace('T', ' ')}. "
                 f"Taux : {kp.get('taux_source')}. "
                 f"Essais actifs ({kp.get('essais_actifs')}) non comptés ; solde KiezelPay "
                 f"{kp.get('solde_usd')} USD.")
    else:
        l.append("- KiezelPay : aucun relevé déposé dans `/opt/data/ventes/kiezelpay/`, donc non lu.")
    l.append("- Le tableau marchand Garmin n est pas ouvert par ce script : quand un nouvel "
             "export CSV est déposé dans `/opt/data/ventes/garmin/`, le prochain passage "
             "le prend. De même, un relevé KiezelPay déposé dans `/opt/data/ventes/kiezelpay/` "
             "est pris au passage suivant.")
    l.append("")
    return "\n".join(l) + "\n"


def ecrire_atomique(chemin: Path, contenu: str) -> None:
    chemin.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=str(chemin.parent), prefix=chemin.name, suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(contenu)
        os.replace(tmp, chemin)
    except Exception:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


PAGES_DATA = os.environ.get(
    "VENTES_PAGES_DATA", "https://imbertjules.github.io/r1-creations/ventes/data.json")
ATTENTE_PAGES = int(os.environ.get("VENTES_ATTENTE_PAGES", "180"))


def _pages_servi(donnees: bytes) -> tuple[bool, str]:
    """Attend que GitHub Pages serve exactement `donnees` (cache contourne)."""
    debut = time.monotonic()
    attendu = json.loads(donnees.decode("utf-8")).get("iv")
    dernier = "aucune reponse"
    while True:
        url = PAGES_DATA + ("&" if "?" in PAGES_DATA else "?") + "cb=" + str(int(time.time() * 1000))
        try:
            req = urllib.request.Request(url, headers={"Cache-Control": "no-cache"})
            with urllib.request.urlopen(req, timeout=20) as r:
                corps = r.read()
            if corps == donnees:
                return True, f"iv {attendu}"
            try:
                publie = json.loads(corps.decode("utf-8"))
                dernier = f"iv servi {publie.get('iv')} au lieu de {attendu}"
            except Exception:
                dernier = f"contenu different ({len(corps)} octets)"
        except Exception as e:  # noqa: BLE001
            dernier = f"{type(e).__name__} : {e}"
        if time.monotonic() - debut >= ATTENTE_PAGES:
            return False, dernier
        time.sleep(5)


def publier(dossier: Path) -> None:
    def git(*a) -> subprocess.CompletedProcess:
        return subprocess.run(["git", "-C", str(dossier.parent), *a],
                              capture_output=True, text=True, timeout=120)

    def detail(r: subprocess.CompletedProcess) -> str:
        texte = " ".join((r.stderr or r.stdout or "").split())[:240]
        if "Permission denied" in texte:
            texte += " (droits refuses sur .git : proprietaire attendu hermes)"
        return texte

    r = git("add", "--", "ventes/data.json", "ventes/etat.md.enc")
    if r.returncode != 0:
        raise Echec("git add refuse : " + detail(r))
    r = git("diff", "--cached", "--quiet")
    if r.returncode == 0:
        print("releve inchange : rien a committer")
    else:
        r = git("commit", "-m", "ventes: releve du " + dt.date.today().isoformat())
        if r.returncode != 0:
            raise Echec("commit refuse : " + detail(r))
        r = git("pull", "--rebase", "origin", "main")
        if r.returncode != 0:
            git("rebase", "--abort")
            raise Echec("pull --rebase refuse : " + detail(r))
        r = git("push", "origin", "HEAD:main")
        if r.returncode != 0:
            raise Echec("push refuse : " + detail(r))
        tete = git("rev-parse", "HEAD").stdout.strip()
        dist = git("ls-remote", "origin", "refs/heads/main").stdout.split()
        if not dist or dist[0] != tete:
            raise Echec(f"origin/main ne porte pas le commit pousse {tete[:7]}")
        print("pousse : " + tete[:7] + " sur origin/main")

    ok, motif = _pages_servi((dossier / "data.json").read_bytes())
    if not ok:
        raise Echec(f"GitHub Pages n'a pas servi le nouveau data.json en {ATTENTE_PAGES} s ({motif})")
    print(f"servi par GitHub Pages : data.json identique ({motif})")

def resume(d: dict) -> str:
    p, t = d["periode"], d["totaux"]
    srcs = ", ".join(f"{s['nom']} {s['ventes']}" for s in d["sources"])
    return (f"{t['ventes']} ventes, {t['net']:.2f} EUR du {p['debut']} au {p['fin']} "
            f"({p['jours']} j annonces, ventes du {p['premier']} au {p['dernier']}), "
            f"{t['retours']} retours, {len(d['produits'])} produits ({srcs})")


def main() -> int:
    ap = argparse.ArgumentParser(description="Releve des ventes pour la carte r1")
    ap.add_argument("--csv", default=str(DEFAUT_CSV), help="dossier des exports CSV Garmin")
    ap.add_argument("--kiezelpay", default=str(DEFAUT_KIEZELPAY), help="dossier des releves JSON KiezelPay")
    ap.add_argument("--itch", default=str(DEFAUT_ITCH), help="dossier de l etat des achats itch.io")
    ap.add_argument("--sortie", default=str(DEFAUT_SORTIE), help="dossier de data.json et etat.md.enc")
    ap.add_argument("--publier", action="store_true", help="commit et push apres ecriture")
    ap.add_argument("--simuler", action="store_true", help="n ecrit rien")
    a = ap.parse_args()

    try:
        exports = lire_exports(Path(a.csv))
        releve = releve_garmin()
        kiezel = courriels_kiezelpay()
        kp = lire_kiezelpay(Path(a.kiezelpay))
        itch = lire_itch(Path(a.itch), ecrire=not a.simuler)
        d = construire(exports, releve, kiezel, kp, itch,
                       aujourdhui=dt.datetime.now(PARIS).date(),
                       stores=lire_stores(STORES_FICHIER))
    except Echec as e:
        print(f"echec : {e}", file=sys.stderr)
        print("rien n a ete ecrit, le dernier fichier valide reste en place", file=sys.stderr)
        return 2

    print(resume(d))
    if a.simuler:
        return 0

    try:
        ch = _module_chiffrement()
        code = ch.code_des_cartes()
    except Echec as e:
        print(f"echec : {e}", file=sys.stderr)
        print("rien n a ete ecrit, le dernier fichier valide reste en place", file=sys.stderr)
        return 2
    except Exception as e:  # code du coffre indisponible / verrouille
        print(f"echec : code des cartes indisponible ({e})", file=sys.stderr)
        print("rien n a ete ecrit, le dernier fichier valide reste en place", file=sys.stderr)
        return 2

    sortie = Path(a.sortie)
    sel = ch.sel_de_carte(sortie)  # sel stable : la clé mémorisée sur le r1 reste valable
    ecrire_atomique(sortie / "data.json", ch.chiffrer_json(d, code, sel=sel))
    ecrire_atomique(sortie / "etat.md.enc", ch.chiffrer_texte(etat_markdown(d, releve, exports, kp), code, sel=sel))
    ancien = sortie / "etat.md"
    if ancien.exists():
        ancien.unlink()  # plus de version en clair dans le dossier publie
    print(f"ecrit : {sortie/'data.json'} et {sortie/'etat.md.enc'} (chiffres)")
    if a.publier:
        try:
            publier(sortie)
            print("publie : commit et push sur main")
        except Echec as e:
            print(f"publication incomplete : {e}", file=sys.stderr)
            return 3
    return 0


if __name__ == "__main__":
    sys.exit(main())
