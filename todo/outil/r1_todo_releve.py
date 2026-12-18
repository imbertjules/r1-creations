#!/usr/bin/env python3
"""r1_todo_releve.py — relevé automatique de la carte r1 « En cours » (todo).

Construit la source privée `/opt/data/r1-creations-prive/todo/data.json` à partir
des tableaux Hermes kanban du fix, en lecture seule :

  - toutes les cartes ouvertes du tableau `jules` (décisions) ;
  - les cartes `blocked` et `triage` des tableaux `labess`, `vente`, `stores`,
    `usine`, `voxwrist` et `prod` (celles qui attendent une décision ou un geste) ;
  - l'état GitHub des PR de renommage AppGallery, pour les cartes qui en parlent.

Chaque sujet publié porte : titre court, qui doit agir, attente (`jules` ou
`worker`), âge, ce qui manque, geste suivant. Aucune carte Hermes n'est modifiée.
L'âge et les textes sont recalculés à chaque passage ; le sel de chiffrement
reste stable (todo/sel.b64).

Ensuite, avec `--publier`, le script appelle `r1_todo_rapport.py --publier`
(chiffrement AES-256-GCM avec le code lu dans Vaultwarden, commit et push de
`todo/data.json`). En cas d'échec de lecture ou de code illisible, la source
et `todo/data.json` restent tels quels (code 2).

Usage :
  r1_todo_releve.py                # écrit la source privée seule
  r1_todo_releve.py --simuler      # affiche le résumé sans rien écrire
  r1_todo_releve.py --publier      # source + chiffrement + commit/push
"""
from __future__ import annotations

import argparse
import concurrent.futures
import datetime as dt
import json
import os
import re
import subprocess
import sys
import tempfile
import unicodedata
from pathlib import Path
from zoneinfo import ZoneInfo

ICI = Path(__file__).resolve()
DEFAUT_SOURCE = Path("/opt/data/r1-creations-prive/todo/data.json")
PARIS = ZoneInfo("Europe/Paris")


def _rapport() -> Path:
    """Le générateur r1_todo_rapport.py, dans le dépôt (copie autonome à côté)."""
    voisin = ICI.with_name("r1_todo_rapport.py")
    if ICI.parent.name == "outil" and (ICI.parent.parent / "creation.json").is_file():
        return voisin
    depot = Path("/opt/data/workspace/r1-creations/todo/outil/r1_todo_rapport.py")
    return depot if depot.is_file() else voisin

HERMES = [
    "docker", "exec", "-u", "hermes", "hermes",
    "/opt/hermes/.venv/bin/hermes", "kanban",
]

#: Tableaux relus, dans l'ordre d'affichage. `jules` porte les décisions ;
#: les six autres ne sont retenus que sur `blocked` / `triage`.
BOARDS = ("jules", "labess", "vente", "stores", "usine", "voxwrist", "prod")
BOARDS_DECISION = ("labess", "vente", "stores", "usine", "voxwrist", "prod")
STATUTS_DECISION = ("blocked", "triage")
STATUTS_OUVERTS = ("blocked", "triage", "todo", "ready", "scheduled", "review", "running")

#: PR de renommage AppGallery vérifiées sur GitHub (dépôt, libellé).
PRS_APPGALLERY = (
    ("android-carnet-recus", "carnet"),
    ("android-convertisseur-metier", "convertisseur"),
    ("android-minuteur-sessions", "minuteur"),
)

RE_SEP = re.compile(r"^(?:---+|===+|\*\*\*+)\s*$")
RE_SKIP = re.compile(
    r"^(?:échéance|echeance|si tu ne réponds pas|exigence|cible|preuve|garde échéance|"
    r"lot usine|plan de la carte|rapport|source|références?|refs?)\s*[:：]",
    re.I,
)


class Echec(RuntimeError):
    pass


# --- lecture des tableaux Hermes (lecture seule) -----------------------------

def lancer(args: list[str], timeout: int = 120) -> str:
    try:
        p = subprocess.run(args, capture_output=True, text=True, timeout=timeout)
    except (OSError, subprocess.TimeoutExpired) as e:
        raise Echec(f"commande impossible : {' '.join(args[:6])} : {e}") from e
    if p.returncode != 0:
        raise Echec(f"hermes kanban a échoué (rc={p.returncode}) : {p.stderr.strip()[:300]}")
    return p.stdout


def liste_board(slug: str) -> list[dict]:
    sortie = lancer(HERMES + ["--board", slug, "list", "--json"])
    try:
        t = json.loads(sortie)
    except json.JSONDecodeError as e:
        raise Echec(f"liste JSON illisible pour {slug} : {e}") from e
    if not isinstance(t, list):
        raise Echec(f"liste JSON inattendue pour {slug}")
    return t


def detail_carte(slug: str, tid: str) -> dict:
    sortie = lancer(HERMES + ["--board", slug, "show", tid, "--json"])
    try:
        d = json.loads(sortie)
    except json.JSONDecodeError as e:
        raise Echec(f"show JSON illisible pour {slug}/{tid} : {e}") from e
    if not isinstance(d, dict) or not isinstance(d.get("task"), dict):
        raise Echec(f"show JSON inattendu pour {slug}/{tid}")
    return d


# --- texte lisible -----------------------------------------------------------

def nettoyer_ligne(ligne: str) -> str:
    l = ligne.strip()
    while l.startswith(">"):
        l = l[1:].lstrip()
    l = re.sub(r"!\[([^\]]*)\]\([^)]*\)", r"\1", l)
    l = re.sub(r"\[([^\]]+)\]\([^)]*\)", r"\1", l)
    l = re.sub(r"^\s*(?:[-*•]|\d+[.)])\s+", "", l)
    l = re.sub(r"^\s*#{1,6}\s*", "", l)
    l = re.sub(r"\*\*([^*]+)\*\*", r"\1", l)
    l = re.sub(r"__([^_]+)__", r"\1", l)
    l = l.replace("**", "").replace("`", "")
    l = re.sub(r"<[^>]+>", "", l)
    l = re.sub(r"\s+", " ", l).strip()
    return l


def blocs_texte(txt: str) -> list[str]:
    txt = txt or ""
    txt = re.sub(r"```.*?```", " ", txt, flags=re.S)
    blocs: list[str] = []
    courant: list[str] = []
    for brute in txt.splitlines():
        l = brute.strip()
        if not l:
            if courant:
                blocs.append(" ".join(courant))
                courant = []
            continue
        if l.startswith("```") or RE_SEP.match(l):
            continue
        if l.startswith("|"):
            continue
        if l.startswith("#"):
            if courant:
                blocs.append(" ".join(courant))
                courant = []
            continue
        n = nettoyer_ligne(l)
        if not n or RE_SKIP.match(n) or n in ("-", "—", "–"):
            continue
        courant.append(n)
    if courant:
        blocs.append(" ".join(courant))
    return [b for b in blocs if len(b) >= 8]


RE_PREFIXE_ATTENTE = re.compile(
    r"^\s*(?:[*_`]+\s*)?"
    r"(?:BLOCKED|BLOQU[ÉE]|BLOQUE|EN ATTENTE(?:\s+DE\s+JULES)?|ATTENTE(?:\s+DE\s+JULES)?)"
    r"\s*[:：]\s*",
    re.I,
)
RE_LIBELLE_LIGNE = re.compile(r"^[A-ZÀÂÄÉÈÊËÎÏÔÖÙÛÜÇ][\wÀ-ÿ'’ -]{1,28}\s*[:：]")
RE_PUCE_LIGNE = re.compile(r"^(?:[-*•]|\d{1,2}[.)])\s+")
RE_LIBELLE_RETIRE = re.compile(
    r"^(?:Exigence|Cause|Constat|Verdict|À faire|A faire|Enjeu|Attendu|Réparation|"
    r"Recommandation|Résumé|Remarque)\s*[:：]\s*",
    re.I,
)
RE_FIN_PHRASE = re.compile(r"(?<=[.!?])\s+(?=[«\"“A-ZÀÂÄÉÈÊËÎÏÔÖÙÛÜÇ0-9])")


def nettoyer_attente(txt: str) -> str:
    t = (txt or "").strip()
    t = re.sub(r"^(?:#{1,6}\s*)+", "", t)
    t = RE_PREFIXE_ATTENTE.sub("", t)
    t = t.strip("*_` \n")
    lignes = [re.sub(r"[ \t]+", " ", l).strip() for l in t.splitlines()]
    while lignes and not lignes[0]:
        lignes.pop(0)
    while lignes and not lignes[-1]:
        lignes.pop()
    return "\n".join(lignes)


def unites_texte(txt: str) -> list[str]:
    """Découpe un texte en unités : paragraphes, puces et lignes étiquetées."""
    txt = re.sub(r"```.*?```", " ", txt or "", flags=re.S)
    unites: list[str] = []
    courant: list[str] = []

    def vider() -> None:
        if courant:
            u = re.sub(r"\s+", " ", " ".join(courant)).strip()
            if u:
                unites.append(u)
            courant.clear()

    for brute in txt.splitlines():
        l = brute.strip()
        if not l:
            vider()
            continue
        if l.startswith("```") or RE_SEP.match(l) or l.startswith("|") or l.startswith("#"):
            vider()
            continue
        if l.startswith("---"):
            vider()
            continue
        indent = len(brute) - len(brute.lstrip(" \t"))
        puce = bool(RE_PUCE_LIGNE.match(l))
        libelle = bool(RE_LIBELLE_LIGNE.match(l))
        n = nettoyer_ligne(l)
        if not n or n in ("-", "—", "–"):
            continue
        if puce or libelle:
            vider()
            courant.append(n)
        elif indent and courant:
            courant.append(n)
        else:
            courant.append(n)
    vider()
    return unites


def phrases_texte(txt: str) -> list[str]:
    t = re.sub(r"\s+", " ", txt or "").strip()
    if not t:
        return []
    # puces ou segments collés dans une même ligne (« ... — Fait. - Autre chose »)
    t = re.sub(r"\s+[-–—]\s+(?=[A-ZÀÂÄÉÈÊËÎÏÔÖÙÛÜÇ«\"“0-9`])", ". ", t)
    t = re.sub(r"\s+·\s+(?=[A-ZÀÂÄÉÈÊËÎÏÔÖÙÛÜÇ0-9`])", ". ", t)
    return [p.strip() for p in RE_FIN_PHRASE.split(t) if p.strip()]


_MOTIFS_FORTS = (
    r"il ne reste", r"ce qui bloque", r"ce qui bloque encore", r"ce qui reste",
    r"reste(?:nt)?\b", r"attend(?: toujours)?\b", r"en attente", r"à faire\b",
    r"à toi\b", r"à fournir", r"à trancher", r"au choix", r"décision demandée",
    r"décision de jules", r"\bverrou", r"manque\b", r"bloqué", r"bloque\b",
    r"pas encore", r"rien n'est", r"pas été", r"aucun compte", r"aucun paiement",
    r"ne voient pas", r"\bil faut\b", r"pour ceux-là", r"mort depuis",
    r"injoignable", r"renvoie 404", r"réparation est prête", r"ne suffit plus",
    r"impossible sans", r"^exigence\s*:", r"promesses? non tenue",
    r"déconnectée", r"verrouillé",
)
_MOTIFS_MOYENS = (
    r"à valider", r"fournir", r"connecter", r"déverrouiller", r"autorise",
    r"déploiement", r"condition", r"nécessite", r"avant de", r"\bopen\b",
    r"ouvertes?\b", r"rien payé", r"demande(?:nt)? ta décision", r"distribution",
    r"prête?s?\b", r"corrigé", r"coût", r"en jeu",
)
_MOTIFS_NEGATIFS = (
    r"^(?:mesure|constat|état réel|vérifié|vérification|note\b|preuve\b|rappel|"
    r"correction du\b|décision de jules du\b|recommandation\b|contexte\b|origine\b|"
    r"historique|aujourd'hui sur|plateforme\b|objet\b|périmètre\b|issue de\b|"
    r"suite du\b|échéance\b|garde échéance|si tu ne réponds pas|rendu\b|"
    r"preuve attendue|exigence : aucune|cible : aucune|carte d'origine|bloquée le\b|"
    r"aucun travail|aucune carte d'exécution)",
    r"fait et commit", r"déjà fait", r"déjà en place", r"ce qui est déjà",
    r"le plancher de", r"existent bien",
)


def _score_phrase(phrase: str) -> float:
    sl = phrase.lower()
    score = 0.0
    for p in _MOTIFS_FORTS:
        if re.search(p, sl):
            score += 3
    for p in _MOTIFS_MOYENS:
        if re.search(p, sl):
            score += 1.5
    for p in _MOTIFS_NEGATIFS:
        if re.search(p, sl):
            score -= 3
    if "jules" in sl or " toi" in sl:
        score += 0.5
    if len(phrase) > 180:
        score -= (len(phrase) - 180) / 100
    if len(phrase) > 300:
        score -= 2
    if len(phrase) < 30:
        score -= 1
    return score


RE_ENTETE_DATE = re.compile(
    r"^(?:Passe de déblocage|Compte rendu|Mesure du|Relevé du|Constat du)\b[^:：]{0,110}[:：]\s*",
    re.I,
)


def _retirer_libelle(t: str) -> str:
    t = RE_ENTETE_DATE.sub("", t).strip()
    t2 = RE_LIBELLE_RETIRE.sub("", t).strip()
    if t2 and t2 != t:
        t = t2
    if t and t[0].islower():
        t = t[0].upper() + t[1:]
    return t


def resume_attente(txt: str, budget: int = 240) -> str:
    """Phrase complète la plus utile (jamais coupée), complétée d'une voisine si elle tient."""
    txt = nettoyer_attente(txt)
    if not txt:
        return ""
    phrases: list[str] = []
    for u in unites_texte(txt):
        phrases.extend(phrases_texte(nettoyer_attente(u)))
    phrases = [p.strip() for p in phrases if p.strip()]
    if not phrases:
        return ""
    scores = [_score_phrase(p) for p in phrases]
    k = max(range(len(phrases)), key=lambda i: (scores[i], -i))
    if scores[k] <= 0:
        sel = {0}
        total = len(phrases[0])
        if len(phrases) > 1 and total + 1 + len(phrases[1]) <= budget:
            sel.add(1)
    else:
        sel = {k}
        total = len(phrases[k])
        for j in range(k - 1, -1, -1):
            if scores[j] >= 2.5 and total + 1 + len(phrases[j]) <= budget:
                sel.add(j)
                total += 1 + len(phrases[j])
            else:
                break
        for j in range(k + 1, len(phrases)):
            if scores[j] >= 2.5 and total + 1 + len(phrases[j]) <= budget:
                sel.add(j)
                total += 1 + len(phrases[j])
            else:
                break
    out = " ".join(phrases[j] for j in sorted(sel))
    out = re.sub(r"\s+", " ", out).strip()
    out = _retirer_libelle(out)
    if out and not out.endswith((".", "?", "!", "»")):
        out += "."
    return out


# --- options proposées par une carte ----------------------------------------

RE_CHOIX_LOC = re.compile(r"^\s*(?:[-*+]\s*)?[*_`]*\s*Choix\s*[*_`]*\s*[:：]", re.I)
RE_MARQUE_DEBUT = re.compile(r"^(?:\d{1,2}|[A-Da-d])[).]\s")
RE_MARQUES = re.compile(r"(?:^|[\s;])((?:\d{1,2}|[A-Da-d])[).])\s*")
RE_MARQUE_TETE = re.compile(r"^(?:\d{1,2}|[A-Da-d])[).]\s+")
OPTIONS_MAX = 4


def _reste_ligne_choix(ligne: str) -> str:
    m = RE_CHOIX_LOC.match(ligne)
    if not m:
        return ""
    reste = ligne[m.end():]
    if reste.startswith("`") and (len(reste) == 1 or reste[1].isspace() or reste[1] in "*_`"):
        reste = reste[1:]
    reste = reste.strip()
    return reste


def _nettoyer_option(texte: str) -> str:
    t = " ".join(nettoyer_ligne(texte).split())
    t = RE_MARQUE_TETE.sub("", t)
    t = t.strip(" .;:,—-–")
    return t


def _decouper_hors_ticks(reste: str, sep: str) -> list[str]:
    parts: list[str] = []
    dedans = False
    debut = 0
    i = 0
    while i < len(reste):
        if reste[i] == "`":
            dedans = not dedans
            i += 1
            continue
        if not dedans and reste.startswith(sep, i):
            parts.append(reste[debut:i])
            i += len(sep)
            debut = i
            continue
        i += 1
    parts.append(reste[debut:])
    return [p.strip() for p in parts if p.strip()]


def _decouper_choix(reste: str) -> list[str]:
    reste = (reste or "").strip()
    if not reste:
        return []
    for sep in ("|", " · ", " / ", " ; "):
        parts = _decouper_hors_ticks(reste, sep)
        if len(parts) >= 2:
            return parts
    if " ou " in reste:
        parts = [p.strip() for p in reste.split(" ou ") if p.strip()]
        if len(parts) == 2:
            return parts
    if RE_MARQUE_DEBUT.match(reste):
        marques = list(RE_MARQUES.finditer(reste))
        if len(marques) >= 2:
            parts = []
            for i, m in enumerate(marques):
                debut = m.end()
                fin = marques[i + 1].start() if i + 1 < len(marques) else len(reste)
                parts.append(reste[debut:fin])
            return [p for p in parts if p.strip()]
    entre = [m.strip() for m in re.findall(r"`([^`\n]+)`", reste) if m.strip()]
    if len(entre) >= 2:
        return entre
    return []


def _sans_numerotation(options: list[str]) -> list[str]:
    if len(options) < 2:
        return options
    numeros = []
    for option in options:
        m = re.match(r"^(\d{1,2})\s+\S", option)
        if not m:
            return options
        numeros.append(int(m.group(1)))
    if numeros != list(range(1, len(options) + 1)):
        return options
    return [re.sub(r"^\d{1,2}\s+", "", option) for option in options]


def options_dans_texte(texte: str) -> list[str]:
    for brute in (texte or "").splitlines():
        reste = _reste_ligne_choix(brute)
        if not reste:
            continue
        options: list[str] = []
        vues: set[str] = set()
        for brut in _decouper_choix(reste):
            option = _nettoyer_option(brut)
            if not option or option.lower() in vues:
                continue
            vues.add(option.lower())
            options.append(option)
        if len(options) >= 2:
            return _sans_numerotation(options)[:OPTIONS_MAX]
    return []


def options_au_choix(texte: str) -> list[str]:
    """« Deux issues possibles, au choix de Jules — ... : » suivi de puces."""
    lignes = (texte or "").splitlines()
    for i, ligne in enumerate(lignes):
        if not re.search(r"au choix de Jules", ligne, re.I) or not ligne.rstrip().endswith(":"):
            continue
        items: list[str] = []
        cur: str | None = None
        for suite in lignes[i + 1:]:
            s = suite.strip()
            if not s:
                if cur is not None:
                    break
                continue
            if s.startswith(("- ", "* ", "• ")):
                if cur is not None:
                    items.append(cur)
                cur = s[1:].strip()
            elif cur is not None:
                cur += " " + s
            else:
                break
        if cur is not None:
            items.append(cur)
        if len(items) >= 2:
            out = []
            for it in items:
                it = re.sub(r",?\s*ou$", "", it.strip())
                out.append(_nettoyer_option(it))
            out = [o for o in out if o]
            if len(out) >= 2:
                return out[:OPTIONS_MAX]
    return []


def options_points(texte: str) -> list[str]:
    """« Trois points à trancher par Jules : » ou « avec 3 points : (1) ... »."""
    t = texte or ""
    m = re.search(
        r"(?:(?:\d+|un|deux|trois|quatre)\s+points?\s+à\s+trancher[^:\n]*:"
        r"|avec\s+(?:\d+|un|deux|trois|quatre)\s+points?\s*:)\s*",
        t, re.I,
    )
    if not m:
        return []
    reste = t[m.end():]
    items = re.split(r"(?:(?<=^)|(?<=\s))\((\d)\)\s+", reste)
    if len(items) >= 5:
        out = [_nettoyer_option(items[i]) for i in range(2, len(items), 2)]
        out = [o for o in out if o]
        if len(out) >= 2:
            return out[:OPTIONS_MAX]
    out: list[str] = []
    cur: str | None = None
    for l in reste.splitlines():
        s = l.strip()
        if not s:
            break
        mm = re.match(r"^(\d+)[.)]\s+(.+)$", s)
        if mm:
            if cur is not None:
                out.append(_nettoyer_option(cur))
            cur = mm.group(2)
        elif cur is not None and (l.startswith(" ") or l.startswith("\t")):
            cur += " " + s
        elif cur is not None:
            out.append(_nettoyer_option(cur))
            cur = None
            break
    if cur is not None:
        out.append(_nettoyer_option(cur))
    out = [o for o in out if o]
    return out[:OPTIONS_MAX] if len(out) >= 2 else []


def options_de_carte(tache: dict, show: dict) -> list[str]:
    textes: list[str] = []
    commentaires = [
        c for c in (show.get("comments") or [])
        if c.get("author") != "peremption" and (c.get("body") or "").strip()
    ]
    if commentaires:
        textes.append(commentaires[-1].get("body") or "")
    if show.get("latest_summary"):
        textes.append(show["latest_summary"])
    textes.append(tache.get("body") or "")
    for texte in textes:
        options = options_dans_texte(texte) or options_au_choix(texte) or options_points(texte)
        if options:
            return options
    return []


# --- GitHub : PR de renommage AppGallery ------------------------------------

def etat_appgallery() -> str:
    """Phrase courte sur les PR AppGallery, ou '' si GitHub n'est pas lisible."""
    morceaux: list[str] = []
    nums: list[int] = []
    try:
        for depot, _libelle in PRS_APPGALLERY:
            r = subprocess.run(
                ["gh", "pr", "list", "-R", f"imbertjules/{depot}", "--state", "all",
                 "--limit", "30", "--json",
                 "number,title,state,headRefName,statusCheckRollup"],
                capture_output=True, text=True, timeout=60,
            )
            if r.returncode != 0:
                return ""
            prs = json.loads(r.stdout)
            trouve = None
            for p in prs:
                if (p.get("headRefName") == "appgallery-renommage"
                        or "appgallery" in (p.get("title") or "").lower()):
                    trouve = p
                    break
            if not trouve:
                return ""
            nums.append(int(trouve["number"]))
            fusion = trouve.get("state") == "MERGED"
            checks = trouve.get("statusCheckRollup") or []
            vert = bool(checks) and all(
                (str(c.get("conclusion") or c.get("state") or "")).upper()
                in ("SUCCESS", "NEUTRAL", "SKIPPED")
                for c in checks
            )
            morceaux.append(
                f"#{trouve['number']} {'fusionnée' if fusion else 'ouverte'}"
                + (", badge vert" if vert else ", contrôle non vert")
            )
    except (OSError, subprocess.TimeoutExpired, ValueError):
        return ""
    if not morceaux:
        return ""
    if len(nums) == 3 and all("fusionnée" in m and "badge vert" in m for m in morceaux):
        return ("PR " + ", ".join("#%d" % n for n in sorted(nums))
                + " fusionnées, badges verts ; restent le HUAWEI ID et l'URL de "
                  "politique de confidentialité.")
    return "PR AppGallery : " + " · ".join(morceaux) + "."


# --- fabrication des sujets --------------------------------------------------

RE_BRACKET = re.compile(r"^\[([^\]]+)\]\s*(.*)$")
PREFIXES = ("À valider — ", "DÉCISION Jules — ", "Décision — ", "Reprise : ",
            "[Réparation] ", "Réparation : ")


def nettoyer_titre(t: str) -> str:
    t = re.sub(r"`([^`]*)`", r"\1", t or "")
    t = re.sub(r"\*\*([^*]+)\*\*", r"\1", t)
    return re.sub(r"\s+", " ", t).strip()


def titre_court(titre: str) -> str:
    t = titre
    change = True
    while change:
        change = False
        for p in PREFIXES:
            if t.startswith(p):
                t = t[len(p):].strip()
                change = True
    # Un libellé net avant « : » ou « — » quand il porte déjà l'essentiel.
    for sep in (" : ", " — "):
        i = t.find(sep)
        if i >= 12:
            t = t[:i].strip()
            break
    return re.sub(r"\s+", " ", t).strip(" ,;:—–-")


def etiquette_age_connue(brut: str) -> bool:
    bl = (brut or "").strip().lower().replace("’", "'")
    if bl in ("aujourd'hui", "ce jour"):
        return True
    if bl.startswith("avant le "):
        return True
    if re.match(r"^\d{1,2}/\d{1,2}$", brut.strip()):
        return True
    return "sans échéance" in bl or "sans echeance" in bl


def etiquette_age(brut: str, cree_ts: int, maintenant: dt.datetime) -> str:
    if brut:
        b = brut.strip()
        bl = b.lower().replace("’", "'")
        if bl in ("aujourd'hui", "ce jour"):
            return "aujourd'hui"
        if bl.startswith("avant le "):
            return bl
        if re.match(r"^\d{1,2}/\d{1,2}$", b):
            return "depuis le " + b
        if "sans échéance" in bl or "sans echeance" in bl:
            return "sans échéance"
        return bl
    jour = dt.datetime.fromtimestamp(cree_ts, PARIS).date() if cree_ts else maintenant.date()
    jours = (maintenant.date() - jour).days
    if jours <= 0:
        return "aujourd'hui"
    return f"{jours} j"


def attend_jules(board: str, tache: dict, show: dict, reprise: str) -> bool:
    if tache.get("status") not in STATUTS_DECISION:
        return False
    if board == "jules":
        return True
    textes = [tache.get("title") or "", tache.get("body") or "", reprise,
              show.get("latest_summary") or ""]
    for c in (show.get("comments") or [])[-3:]:
        if c.get("author") != "peremption":
            textes.append(c.get("body") or "")
    texte = " \n ".join(textes).lower().replace("’", "'")
    motifs = (
        r"attente de jules", r"en attente de jules", r"décision de jules",
        r"decision de jules", r"geste de jules", r"mot de jules",
        r"choix de jules", r"à faire \(jules\)", r"a faire \(jules\)",
        r"valid\w* par jules", r"trancher par jules",
        r"jules (?:décide|tranche|valide|choisit|répond|doit)",
    )
    return any(re.search(m, texte) for m in motifs)


def _sans_accents(t: str) -> str:
    t = unicodedata.normalize("NFKD", t or "")
    return "".join(c for c in t if not unicodedata.combining(c))


RE_ELISION = re.compile(
    r"\b([cdjlmnst]) (un|une|autre|autres|est|il|elle|on|en|y|à|au|aux|ici|"
    r"avant|après|entre|ou|avec)\b"
)

#: Mots devant lesquels une lettre isolée est un nom, pas un article élidé.
RE_AVANT_NOM = re.compile(r"(?:plan|option|variante|lot|étape|etape)\s+$", re.I)


def soigner_francais(t: str) -> str:
    def _repl(m: re.Match[str]) -> str:
        lettre = m.group(1)
        if lettre != lettre.lower():
            return m.group(0)
        if RE_AVANT_NOM.search(t[:m.start()]):
            return m.group(0)
        return lettre + "'" + m.group(2)

    return RE_ELISION.sub(_repl, t)


def _norm_sig(t: str, chiffres: bool = True) -> str:
    t = _sans_accents(t).lower()
    if chiffres:
        t = re.sub(r"\d+", "#", t)
    t = re.sub(r"[^a-z#]+", " ", t)
    return " ".join(t.split())


_MOTS_VIDES = {
    "le", "la", "les", "un", "une", "des", "de", "du", "au", "aux", "et", "ou",
    "a", "à", "en", "dans", "sur", "pour", "par", "avec", "ton", "ta", "tes",
    "l", "d", "que", "qui", "quoi", "est", "sont", "ce", "cette", "ces", "y",
    "il", "elle", "on", "ne", "pas", "plus", "the", "of", "to",
}


def _jetons(t: str) -> set[str]:
    return {m for m in _norm_sig(t).split() if m and m not in _MOTS_VIDES}


def meme_decision(a: dict, b: dict) -> bool:
    if _norm_sig(a.get("titre") or "", chiffres=False) != _norm_sig(b.get("titre") or "", chiffres=False):
        return False
    oa = a.get("_options") or []
    ob = b.get("_options") or []
    if oa or ob:
        if not (oa and ob):
            return False
        return [_norm_sig(o) for o in oa] == [_norm_sig(o) for o in ob]
    if _norm_sig(a.get("manque") or "") == _norm_sig(b.get("manque") or ""):
        return True
    ja, jb = _jetons(a.get("geste") or ""), _jetons(b.get("geste") or "")
    if not ja or not jb:
        return False
    return len(ja & jb) / len(ja | jb) >= 0.6


def signature_sujet(sujet: dict) -> str:
    base = _norm_sig(sujet.get("titre") or "", chiffres=False)
    options = sujet.get("_options") or []
    if options:
        return base + "||opt:" + " | ".join(_norm_sig(o) for o in options)
    return base + "||manque:" + _norm_sig(sujet.get("manque") or "")


def _defaut_sujet(s: dict, vus: set[str]) -> str | None:
    ident = s.get("id") or "?"
    for cle in ("titre", "manque", "geste"):
        v = (s.get(cle) or "").strip()
        if not v:
            return f"sujet {ident} sans {cle}"
        if "…" in v or "..." in v:
            return f"sujet {ident} : {cle} tronqué"
        if "BLOCKED" in v.upper():
            return f"sujet {ident} : préfixe brut dans {cle}"
    geste = s.get("geste") or ""
    if re.match(r"^réponds sur la carte\b", geste) or re.search(r"\b[a-z]+/t_[0-9a-f]{6,}\b", geste):
        return f"sujet {ident} : geste sans décision ({geste[:70]})"
    if ident in vus:
        return f"doublon d'id {ident}"
    return None


def verifier_sujets(data: dict) -> None:
    if not isinstance(data.get("sujets"), list):
        raise Echec("relevé sans liste de sujets")
    if not data["sujets"]:
        data["total"] = 0
        return
    vus: set[str] = set()
    gardes: list[dict] = []
    ecartes: list[str] = []
    for s in data["sujets"]:
        defaut = _defaut_sujet(s, vus)
        if defaut is None:
            vus.add(s.get("id") or "?")
            gardes.append(s)
        else:
            ecartes.append(defaut)
            print(f"sujet écarté : {defaut}", file=sys.stderr)
    if not gardes:
        raise Echec("aucun sujet valable (" + " ; ".join(ecartes) + ")")
    for n, s in enumerate(gardes, start=1):
        s["n"] = n
    data["sujets"] = gardes
    data["total"] = len(gardes)


def construire_manque(tache: dict, show: dict, gh_appgallery: str) -> str:
    if "appgallery" in (tache.get("title") or "").lower() and gh_appgallery:
        return nettoyer_attente(gh_appgallery)

    corps = tache.get("body") or ""
    unites_corps = unites_texte(corps)
    if unites_corps:
        entete = nettoyer_attente(unites_corps[0])
        if len(entete) <= 170 and re.match(
            r"^(?:À valider|A valider|Décision|Rien n'est déposé)", entete, re.I
        ):
            return entete

    commentaires = [
        c for c in (show.get("comments") or [])
        if c.get("author") != "peremption" and (c.get("body") or "").strip()
    ]
    dernier = commentaires[-1] if commentaires else None
    dernier_txt = (dernier.get("body") or "") if dernier else ""
    ts_cmt = int(dernier.get("created_at") or 0) if dernier else 0
    ts_run = max(
        (int(r.get("ended_at") or 0) for r in (show.get("runs") or [])
         if (r.get("summary") or "").strip()),
        default=0,
    )
    summary = show.get("latest_summary") or ""
    miroir = bool(re.match(
        r"^\s*(?:BLOCKED\s*:\s*)?Décision de Jules,\s*miroir\b", dernier_txt, re.I
    ))
    terse = (not dernier_txt) or miroir or len(nettoyer_attente(dernier_txt)) < 25

    if summary and (ts_run >= ts_cmt or not dernier or terse):
        source = summary
    elif dernier and not terse:
        source = dernier_txt
    elif summary:
        source = summary
    else:
        source = corps

    manque = resume_attente(source)
    if len(manque) > 280:
        for alt in (dernier_txt if (dernier and not terse) else "", corps):
            if not alt:
                continue
            cand = resume_attente(alt)
            if cand and len(cand) < len(manque):
                manque = cand
                break
    if not manque:
        manque = resume_attente(corps)
    if not manque:
        manque = "rien de noté dans la carte."
    return manque


_INFINITIFS = {
    "ouvrir": "ouvre", "fusionner": "fusionne", "mettre": "mets", "relancer": "relance",
    "redéployer": "redéploie", "déployer": "déploie", "fournir": "fournis",
    "donner": "donne", "saisir": "saisis", "choisir": "choisis", "autoriser": "autorise",
    "valider": "valide", "trancher": "tranche", "supprimer": "supprime",
    "corriger": "corrige", "aligner": "aligne", "connecter": "connecte",
    "déverrouiller": "déverrouille", "envoyer": "envoie", "publier": "publie",
    "répondre": "réponds", "confirmer": "confirme", "retirer": "retire",
    "ajouter": "ajoute", "créer": "crée", "relever": "relève", "poser": "pose",
}
_RE_VERBES_INF = re.compile(
    r"(?:" + "|".join(sorted(_INFINITIFS, key=len, reverse=True)) + r")\b", re.I
)


def _imperatif(texte: str) -> str:
    t = texte.strip()
    t = re.sub(r"\bse connecter\b", "connecte-toi", t, flags=re.I)

    def au_debut(m: re.Match) -> str:
        return _INFINITIFS[m.group(0).lower()]

    t = re.sub(r"^" + _RE_VERBES_INF.pattern, au_debut, t, flags=re.I)

    def apres(m: re.Match) -> str:
        return m.group("p") + _INFINITIFS[m.group("v").lower()]

    t = re.sub(
        r"(?P<p>\b(?:et|puis|ou)\s+|\s*,\s*)(?P<v>" + _RE_VERBES_INF.pattern + r")",
        apres, t, flags=re.I,
    )
    return t


def geste_options(options: list[str]) -> str:
    morceaux = []
    for i, o in enumerate(options, 1):
        propre = " ".join(o.replace(" · ", " — ").split())
        morceaux.append(f"{i} {propre}")
    return "réponds : " + " · ".join(morceaux)


def geste_sans_options(tache: dict, show: dict, titre: str) -> str:
    corps = tache.get("body") or ""
    commentaires = [
        c for c in (show.get("comments") or [])
        if c.get("author") != "peremption" and (c.get("body") or "").strip()
    ]
    dernier = (commentaires[-1].get("body") or "") if commentaires else ""
    resume = show.get("latest_summary") or ""
    textes = [resume, dernier, corps]
    joint = " \n ".join(textes)

    # 1. « Attend un geste de Jules : ... »
    for texte in textes:
        m = re.search(r"Attend un geste de Jules[^:\n]*:\s*([^\n]+)", texte, re.I)
        if m:
            suite = nettoyer_attente(m.group(1))
            ph = phrases_texte(suite)
            suite = (ph[0] if ph else suite).rstrip(" .")
            suite = re.sub(r"^HUAWEI ID\b", "ton HUAWEI ID", suite)
            suite = re.sub(r"\bet choix de (l[’'])", r"et choisis \1", suite)
            return "fournis " + suite[0].lower() + suite[1:] if suite[:1].isupper() and not suite.startswith("HUAWEI") else "fournis " + suite

    # 2. code reçu par SMS
    if re.search(r"code_sms|code envoyé par SMS|code par SMS", joint, re.I):
        return "saisis le code reçu par SMS sur ton téléphone"

    # 3. copie du contrôle à mettre en service (déploiement)
    for texte in (dernier, resume, corps):
        tl = texte.lower().replace("’", "'")
        if "déploiement" in tl and "décision de jules" in tl and (
            "copie en service" in tl or "garde" in tl or "contrôle" in tl
        ):
            return ("autorise le déploiement de la copie en service du contrôle "
                    "(/opt/data/scripts/controle-pr)")

    # 4. phrase à l'infinitif (« Ouvrir ... puis déverrouiller ... »)
    for texte in textes:
        for u in unites_texte(texte):
            for ph in phrases_texte(nettoyer_attente(u)):
                ph2 = re.sub(
                    r"^(?:À faire(?:\s*\(Jules\))?|A faire|Reste à faire(?:\s*=)?)\s*[:=]\s*",
                    "", ph, flags=re.I,
                ).strip()
                premier = re.split(r"\s+", ph2, maxsplit=1)[0].lower()
                if premier in _INFINITIFS or ph2.lower().startswith("se connecter"):
                    ph2 = ph2.split(" ; ")[0].strip()
                    return _imperatif(ph2)

    # 5. exigence HUAWEI ID / URL AppGallery
    if "huawei id" in joint.lower():
        return ("fournis ton HUAWEI ID (pièce d’identité + justificatif bancaire) et choisis "
                "l’URL publique de la politique de confidentialité")

    return "décide : " + titre


def fabriquer_sujet(board: str, tache: dict, show: dict, gh_appgallery: str,
                    maintenant: dt.datetime) -> dict:
    titre_brut = nettoyer_titre(tache.get("title") or "")
    m = RE_BRACKET.match(titre_brut)
    brut_age = ""
    if m:
        candidat, reste = m.group(1), m.group(2).strip()
        if etiquette_age_connue(candidat):
            brut_age, titre_brut = candidat, reste
        else:
            titre_brut = reste
    titre = titre_court(titre_brut)
    manque = construire_manque(tache, show, gh_appgallery)
    options = options_de_carte(tache, show) if tache.get("status") in STATUTS_DECISION else []
    geste = geste_options(options) if options else geste_sans_options(tache, show, titre)
    manque = soigner_francais(manque)
    geste = soigner_francais(geste)
    assigne = (tache.get("assignee") or "").strip()
    sujet = {
        "id": f"{board}/{tache.get('id', '')}",
        "titre": titre,
        "qui": "toi et worker" if assigne else "toi",
        "attente": "jules" if attend_jules(board, tache, show, manque) else "worker",
        "age": etiquette_age(brut_age, int(tache.get("created_at") or 0), maintenant),
        "manque": manque,
        "geste": geste,
    }
    sujet["_options"] = options
    sujet["_sig"] = signature_sujet(sujet)
    return sujet


def collecter(source: Path) -> dict:
    maintenant = dt.datetime.now(PARIS)
    retenues: list[tuple[int, dict]] = []
    for ordre, slug in enumerate(BOARDS):
        taches = liste_board(slug)
        for t in taches:
            st = t.get("status")
            if slug == "jules":
                if st not in STATUTS_OUVERTS:
                    continue
            elif st not in STATUTS_DECISION:
                continue
            retenues.append((ordre, {**t, "_board": slug}))
    if not retenues:
        data = {
            "version": 1,
            "maj": maintenant.isoformat(timespec="seconds"),
            "source": ("relevé automatique des tableaux Hermes kanban (jules, labess, vente, "
                       "stores, usine, voxwrist, prod) et des PR AppGallery sur GitHub"),
            "total": 0,
            "sujets": [],
        }
        verifier_sujets(data)
        return data

    shows: dict[str, dict] = {}
    with concurrent.futures.ThreadPoolExecutor(max_workers=6) as ex:
        futurs = {
            ex.submit(detail_carte, t["_board"], t["id"]): t for _, t in retenues
        }
        for f in concurrent.futures.as_completed(futurs):
            t = futurs[f]
            shows[t["_board"] + "/" + t["id"]] = f.result()

    gh = etat_appgallery()
    bruts = []
    for ordre, t in retenues:
        cle = t["_board"] + "/" + t["id"]
        sujet = fabriquer_sujet(t["_board"], t, shows.get(cle, {}), gh, maintenant)
        bruts.append((ordre, int(t.get("created_at") or 0), t["id"], sujet))
    bruts.sort(key=lambda x: (x[0], x[1], x[2]))

    # même décision sur deux cartes (même titre + mêmes options, même manque ou geste
    # quasi identique) → un sujet, le premier dans l'ordre du relevé
    uniques: list[dict] = []
    for _, _, _, sujet in bruts:
        if any(meme_decision(sujet, u) for u in uniques):
            continue
        uniques.append(sujet)

    liste = []
    for n, sujet in enumerate(uniques, start=1):
        propre = {k: v for k, v in sujet.items() if not k.startswith("_")}
        liste.append({"n": n, **propre})
    data = {
        "version": 1,
        "maj": maintenant.isoformat(timespec="seconds"),
        "source": ("relevé automatique des tableaux Hermes kanban (jules, labess, vente, "
                   "stores, usine, voxwrist, prod) et des PR AppGallery sur GitHub"),
        "total": len(liste),
        "sujets": liste,
    }
    verifier_sujets(data)
    return data


def ecrire_atomique(chemin: Path, contenu: str) -> None:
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


def main() -> int:
    ap = argparse.ArgumentParser(description="Relevé automatique de la carte r1 « En cours »")
    ap.add_argument("--source", default=str(DEFAUT_SOURCE), help="data.json en clair (privé)")
    ap.add_argument("--simuler", action="store_true", help="n'écrit rien")
    ap.add_argument("--publier", action="store_true",
                    help="chiffre et publie todo/data.json après le relevé")
    a = ap.parse_args()

    try:
        data = collecter(Path(a.source))
    except Echec as e:
        print(f"ECHEC : {e} — source et data.json inchangés", file=sys.stderr)
        return 2

    n_jules = sum(1 for x in data["sujets"] if x["attente"] == "jules")
    print(f"{data['total']} sujets (jules={n_jules}, worker={data['total'] - n_jules})")
    for s in data["sujets"]:
        print(f"  {s['n']:2d}. {s['id']:22s} | {s['age']:14s} | {s['titre']}")
    if a.simuler:
        print("simulation : rien n'a été écrit")
        return 0

    try:
        ecrire_atomique(Path(a.source), json.dumps(data, ensure_ascii=False, indent=1) + "\n")
        print(f"écrit : {a.source} (source privée)")
    except OSError as e:
        print(f"ECHEC écriture source : {e} — rien de publié", file=sys.stderr)
        return 2

    if a.publier:
        r = subprocess.run([sys.executable, str(_rapport()), "--publier"], text=True)
        return r.returncode
    return 0


if __name__ == "__main__":
    sys.exit(main())
