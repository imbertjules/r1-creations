#!/usr/bin/env python3
"""test_relais_signature.py — tests unitaires du relais des coches signé (v4).

Sans réseau, sans base ni CLI : le module d'écriture est un faux qui note les appels,
et la clé de signature une clé d'essai de 32 octets (jamais la vraie du fix).

    python3 -m unittest kanban/outil/test_relais_signature.py -v

Points vérifiés :
1. signature fausse, signature absente, ancienne version v1 à v3 : refusés ;
2. tableau hors liste blanche (`BOARDS_SURVEILLES`) : refusé ;
3. réponse : numéro d'option inconnu refusé, numéro connu → texte relu dans la carte ;
   le texte libre `c` d'un message n'est jamais cru ;
4. rejeu après quota : local (six par minute) et HTTP 429 côté Hermès/ntfy ;
5. clé absente : `lire_config` en crée une de 32 octets (base64), fichier en 0600 ;
6. le relevé kanban met `{"v": 4, "topic": …, "cle": …}` dans l'enveloppe.
"""
from __future__ import annotations

import base64
import json
import os
import stat
import sys
import tempfile
import time
import unittest
from pathlib import Path

ICI = Path(__file__).resolve().parent
if str(ICI) not in sys.path:
    sys.path.insert(0, str(ICI))

import relais_coches as relais  # noqa: E402
import r1_kanban_releve as releve  # noqa: E402

CLE_ESSAI = b"0123456789abcdef0123456789abcdef"
CLE_ESSAI_B64 = base64.b64encode(CLE_ESSAI).decode("ascii")
TABLEAU = "usine"
CARTE = "t_abc123"
CORPS_CARTE = "Choix : `Oui, on découpe` · `Non, on garde`\n"


class FauxModule:
    """Faux module d'écriture des décisions : rien n'est écrit, tout est noté."""

    def __init__(self, corps=CORPS_CARTE, commentaires=None):
        self.corps = corps
        self.liste_commentaires = list(commentaires or [])
        self.repondre_appels = []
        self.commentaires_ecrits = []
        self.appels_cli = []
        self.reponses = []  # réponses à rendre (True, "...") ou (False, "...") dans l'ordre

    def repondre(self, board, task, choix, executeur="", libre=False):
        self.repondre_appels.append((board, task, choix))
        if self.reponses:
            return self.reponses.pop(0)
        return True, "réponse écrite et carte débloquée"

    def carte_unique(self, board, task):
        return {"id": task, "board": board, "body": self.corps}

    def _commentaires(self, board, task):
        return list(self.liste_commentaires)

    def _cli_kanban(self, board, args, timeout=60):
        self.appels_cli.append((board, list(args)))
        if args and args[0] == "comment":
            self.commentaires_ecrits.append((board, list(args)))
            return 0, "ok"
        return 0, "ok"


def message(corps, mid="msg-1", quand=None):
    quand = int(quand if quand is not None else time.time())
    return {
        "id": mid,
        "event": "message",
        "time": quand,
        "message": corps if isinstance(corps, str) else json.dumps(corps),
    }


def corps_v4(genre="coche", board=TABLEAU, task=CARTE, i=0, quand=None,
             cle=CLE_ESSAI, signer_vrai=True, avec_signature=True):
    quand = int(quand if quand is not None else time.time())
    corps = {"v": 4, "g": genre, "b": board, "t": task, "ts": quand, "i": i}
    if avec_signature:
        if signer_vrai:
            corps["s"] = relais.signer(4, board, task, quand, i, cle)
        else:
            corps["s"] = base64.b64encode(b"mauvaise signature de 32 octets!!").decode("ascii")
    return corps


def etat_vide():
    return {"dernier": "", "dernier_ts": 0, "traites": [], "journal": [], "attente": [],
            "dernier_ts": 0}


class TestRefus(unittest.TestCase):
    def setUp(self):
        self._temp = tempfile.TemporaryDirectory()
        self._journal = relais.JOURNAL
        relais.JOURNAL = Path(self._temp.name) / "relais.log"
        self.module = FauxModule()
        self.etat = etat_vide()

    def tearDown(self):
        relais.JOURNAL = self._journal
        self._temp.cleanup()

    def journal(self):
        try:
            return relais.JOURNAL.read_text(encoding="utf-8")
        except OSError:
            return ""

    def test_signature_fausse_est_refusee(self):
        relais.traiter(message(corps_v4("coche", signer_vrai=False)), self.module,
                       self.etat, False, cle=CLE_ESSAI)
        self.assertEqual(self.module.repondre_appels, [])
        self.assertEqual(self.module.commentaires_ecrits, [])
        self.assertIn("msg-1", self.etat["traites"])
        texte = self.journal()
        self.assertIn("IGNORE msg-1", texte)
        self.assertIn("signature invalide", texte)

    def test_message_sans_signature_est_refuse(self):
        relais.traiter(message(corps_v4("coche", avec_signature=False)), self.module,
                       self.etat, False, cle=CLE_ESSAI)
        self.assertEqual(self.module.repondre_appels, [])
        self.assertIn("signature absente", self.journal())

    def test_signature_d_une_autre_cle_est_refusee(self):
        autre = b"zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz"
        relais.traiter(message(corps_v4("coche", cle=autre)), self.module,
                       self.etat, False, cle=CLE_ESSAI)
        self.assertEqual(self.module.repondre_appels, [])
        self.assertIn("signature invalide", self.journal())

    def test_anciennes_versions_v1_a_v3_sont_refusees(self):
        for n, version in enumerate((1, 2, 3), start=1):
            corps = {"v": version, "b": TABLEAU, "t": CARTE, "ts": int(time.time())}
            if version == 2:
                corps.update({"c": "Oui, on découpe", "i": 1})
            # même signé correctement, une ancienne version ne passe pas
            corps["s"] = relais.signer(version, TABLEAU, CARTE, corps["ts"],
                                       corps.get("i", 0), CLE_ESSAI)
            relais.traiter(message(corps, mid="vieux-%d" % n), self.module, self.etat,
                           False, cle=CLE_ESSAI)
        self.assertEqual(self.module.repondre_appels, [])
        self.assertEqual(self.module.commentaires_ecrits, [])
        texte = self.journal()
        self.assertEqual(texte.count("version inconnue"), 3, texte)

    def test_tableau_hors_liste_blanche_est_refuse(self):
        relais.traiter(message(corps_v4("coche", board="inconnu")), self.module,
                       self.etat, False, cle=CLE_ESSAI)
        self.assertEqual(self.module.repondre_appels, [])
        self.assertIn("tableau hors liste blanche", self.journal())
        self.assertTrue(all(b in relais.BOARDS_SURVEILLES for b in ("usine", "jules")))

    def test_tableau_de_la_liste_blanche_est_accepte(self):
        relais.traiter(message(corps_v4("coche", board="jules")), self.module,
                       self.etat, False, cle=CLE_ESSAI)
        self.assertEqual(len(self.module.repondre_appels), 1)
        self.assertEqual(self.module.repondre_appels[0][0], "jules")


class TestReponseRelue(unittest.TestCase):
    def setUp(self):
        self._temp = tempfile.TemporaryDirectory()
        self._journal = relais.JOURNAL
        relais.JOURNAL = Path(self._temp.name) / "relais.log"
        self.module = FauxModule()
        self.etat = etat_vide()

    def tearDown(self):
        relais.JOURNAL = self._journal
        self._temp.cleanup()

    def journal(self):
        try:
            return relais.JOURNAL.read_text(encoding="utf-8")
        except OSError:
            return ""

    def test_option_inconnue_est_refusee(self):
        relais.traiter(message(corps_v4("reponse", i=5)), self.module, self.etat,
                       False, cle=CLE_ESSAI)
        self.assertEqual(self.module.repondre_appels, [])
        self.assertIn("option inconnue", self.journal())
        self.assertIn("msg-1", self.etat["traites"])

    def test_option_zero_est_refusee(self):
        relais.traiter(message(corps_v4("reponse", i=0)), self.module, self.etat,
                       False, cle=CLE_ESSAI)
        self.assertEqual(self.module.repondre_appels, [])

    def test_option_connue_relit_le_texte_dans_la_carte(self):
        # Le message ne porte que le numéro : même un `c` forgé dans le message est ignoré.
        corps = corps_v4("reponse", i=2)
        corps["c"] = "Texte forgé par un inconnu"
        relais.traiter(message(corps), self.module, self.etat, False, cle=CLE_ESSAI)
        self.assertEqual(len(self.module.repondre_appels), 1)
        board, task, texte = self.module.repondre_appels[0]
        self.assertEqual((board, task), (TABLEAU, CARTE))
        self.assertTrue(texte.startswith("Non, on garde — choisi sur le r1 le "), texte)
        self.assertNotIn("forgé", texte)

    def test_reponse_sur_carte_sans_options_est_refusee(self):
        self.module.corps = "Une carte sans ligne Choix."
        relais.traiter(message(corps_v4("reponse", i=1)), self.module, self.etat,
                       False, cle=CLE_ESSAI)
        self.assertEqual(self.module.repondre_appels, [])
        self.assertIn("option inconnue", self.journal())


class TestRejeuQuota(unittest.TestCase):
    def setUp(self):
        self._temp = tempfile.TemporaryDirectory()
        self._journal = relais.JOURNAL
        relais.JOURNAL = Path(self._temp.name) / "relais.log"
        self.module = FauxModule()
        self.etat = etat_vide()

    def tearDown(self):
        relais.JOURNAL = self._journal
        self._temp.cleanup()

    def test_quota_local_est_rejoue_au_tour_suivant(self):
        self.etat["journal"] = [
            {"quand": time.time(), "board": TABLEAU, "task": CARTE, "ok": True,
             "detail": "x"} for _ in range(relais.MAX_PAR_MINUTE)
        ]
        msg = message(corps_v4("coche"))
        relais.traiter(msg, self.module, self.etat, False, cle=CLE_ESSAI)
        self.assertEqual(self.module.repondre_appels, [], "pas appliqué pendant le quota")
        self.assertNotIn("msg-1", self.etat["traites"])
        self.assertEqual([m["id"] for m in self.etat["attente"]], ["msg-1"])
        # tour suivant, la minute a passé : le message gardé repart
        for entree in self.etat["journal"]:
            entree["quand"] = time.time() - 120
        relais.rejouer_attente(self.module, self.etat, False, cle=CLE_ESSAI)
        self.assertEqual(len(self.module.repondre_appels), 1)
        self.assertIn("msg-1", self.etat["traites"])
        self.assertEqual(self.etat["attente"], [])
        # et il n'est pas rejoué deux fois
        relais.rejouer_attente(self.module, self.etat, False, cle=CLE_ESSAI)
        self.assertEqual(len(self.module.repondre_appels), 1)

    def test_quota_http_429_hermes_est_rejoue(self):
        msg = message(corps_v4("coche"))
        self.module.reponses = [(False, "refusé : HTTP 429 trop de requêtes"),
                                (True, "réponse écrite et carte débloquée")]
        relais.traiter(msg, self.module, self.etat, False, cle=CLE_ESSAI)
        self.assertEqual(len(self.module.repondre_appels), 1)
        self.assertNotIn("msg-1", self.etat["traites"])
        self.assertEqual([m["id"] for m in self.etat["attente"]], ["msg-1"])
        self.assertIn("quota HTTP 429", relais.JOURNAL.read_text(encoding="utf-8"))
        # tour suivant : rejoué et accepté
        relais.traiter(message(corps_v4("coche"), mid="msg-2"), self.module, self.etat,
                       False, cle=CLE_ESSAI)
        # le second message est un doublon volontaire du même corps mais un autre id
        self.assertEqual(len(self.module.repondre_appels), 3)
        self.assertIn("msg-1", self.etat["traites"])
        self.assertEqual(self.etat["attente"], [])

    def test_quota_ntfy_429_ne_perd_pas_le_message(self):
        import urllib.error
        vrais = (relais.relever, relais.depuis_etat, relais.ecrire_etat)
        msg = message(corps_v4("coche"))
        appels = {"n": 0}

        def faux_relever(sujet, depuis):
            appels["n"] += 1
            if appels["n"] == 1:
                raise urllib.error.HTTPError("https://ntfy.sh", 429, "Too Many Requests",
                                             {}, None)
            return [msg]

        relais.relever = faux_relever
        relais.depuis_etat = lambda etat: ""
        relais.ecrire_etat = lambda etat: None
        try:
            n = relais.une_passe(self.module, self.etat, False, "sujet-essai", CLE_ESSAI)
            self.assertEqual(n, 0)
            self.assertEqual(self.module.repondre_appels, [])
            n = relais.une_passe(self.module, self.etat, False, "sujet-essai", CLE_ESSAI)
            self.assertEqual(n, 1)
            self.assertEqual(len(self.module.repondre_appels), 1)
        finally:
            relais.relever, relais.depuis_etat, relais.ecrire_etat = vrais


class TestCleEtReleve(unittest.TestCase):
    def setUp(self):
        self._temp = tempfile.TemporaryDirectory()
        self._config = relais.CONFIG
        relais.CONFIG = Path(self._temp.name) / "relais-coches.json"

    def tearDown(self):
        relais.CONFIG = self._config
        self._temp.cleanup()

    def test_cle_absente_est_creee_en_0600(self):
        relais.CONFIG.write_text(json.dumps({"topic": "sujet-essai"}), encoding="utf-8")
        os.chmod(relais.CONFIG, 0o644)
        conf = relais.lire_config()
        self.assertEqual(len(conf["cle"]), 32)
        self.assertEqual(conf["topic"], "sujet-essai")
        self.assertEqual(stat.S_IMODE(relais.CONFIG.stat().st_mode), 0o600)
        sur_disque = json.loads(relais.CONFIG.read_text(encoding="utf-8"))
        self.assertEqual(len(base64.b64decode(sur_disque["cle"])), 32)
        # une deuxième lecture garde la même clé
        conf2 = relais.lire_config()
        self.assertEqual(conf2["cle"], conf["cle"])
        self.assertEqual(len(set(base64.b64decode(sur_disque["cle"]))), len(set(conf["cle"])))

    def test_cleexistante_est_conservee(self):
        relais.CONFIG.write_text(json.dumps({"topic": "sujet-essai", "cle": CLE_ESSAI_B64}),
                                 encoding="utf-8")
        conf = relais.lire_config()
        self.assertEqual(conf["cle"], CLE_ESSAI)
        self.assertEqual(stat.S_IMODE(relais.CONFIG.stat().st_mode), 0o600)

    def test_cle_trop_courte_est_remplacee(self):
        relais.CONFIG.write_text(json.dumps({"topic": "sujet-essai",
                                             "cle": base64.b64encode(b"court").decode("ascii")}),
                                 encoding="utf-8")
        conf = relais.lire_config()
        self.assertEqual(len(conf["cle"]), 32)
        self.assertNotEqual(conf["cle"], b"court")

    def test_releve_met_sujet_et_cle_en_v4(self):
        relais.CONFIG.write_text(json.dumps({"topic": "sujet-essai", "cle": CLE_ESSAI_B64}),
                                 encoding="utf-8")
        ancien = releve.CONFIG_RELAIS
        releve.CONFIG_RELAIS = relais.CONFIG
        try:
            conf = releve.config_relais()
        finally:
            releve.CONFIG_RELAIS = ancien
        self.assertEqual(conf, {"v": 4, "topic": "sujet-essai", "cle": CLE_ESSAI_B64})

    def test_releve_sans_config_rend_des_vides(self):
        ancien = releve.CONFIG_RELAIS
        releve.CONFIG_RELAIS = relais.CONFIG  # n'existe pas encore
        try:
            conf = releve.config_relais()
        finally:
            releve.CONFIG_RELAIS = ancien
        self.assertEqual(conf, {"v": 4, "topic": "", "cle": ""})


if __name__ == "__main__":
    unittest.main()
