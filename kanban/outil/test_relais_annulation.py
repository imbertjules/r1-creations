#!/usr/bin/env python3
"""test_relais_annulation.py — tests unitaires de l'annulation d'une coche (relais r1).

Sans réseau, sans base ni CLI : le module d'écriture est un faux qui note les appels.

    python3 -m unittest kanban/outil/test_relais_annulation.py -v

Points vérifiés :
1. décocher envoie un message d'annulation (v4 signé) que `lire_coche` reconnaît ;
2. le relais écrit le commentaire « annulé sur le r1 » et ne débloque rien
   (jamais `repondre`, jamais de commande d'assignation ou de déblocage) ;
3. une annulation sans coche préalable est ignorée ;
4. les garde-fous du relais ne changent pas : fenêtre d'une heure, un seul
   traitement par identifiant, six messages par minute, et un message refusé
   pour quota est gardé pour le tour suivant.
"""
from __future__ import annotations

import base64
import sys
import tempfile
import time
import unittest
from pathlib import Path

ICI = Path(__file__).resolve().parent
if str(ICI) not in sys.path:
    sys.path.insert(0, str(ICI))

import relais_coches as relais  # noqa: E402

CARTE = "t_abc123"
TABLEAU = "usine"
#: Clé d'essai (32 octets), jamais la vraie clé du fix.
CLE_ESSAI = base64.b64decode(base64.b64encode(b"0123456789abcdef0123456789abcdef"))
MARQUE_COCHE = "Réponse Jules : fait — coché sur le r1 le 18/12/2026 à 00:30"


class FauxModule:
    """Faux module d'écriture des décisions : rien n'est écrit, tout est noté."""

    def __init__(self, commentaires=None, code_commentaire=0):
        self.liste_commentaires = list(commentaires or [])
        self.code_commentaire = code_commentaire
        self.commentaires_ecrits = []
        self.appels_cli = []
        self.repondre_appels = []

    def repondre(self, board, task, choix, executeur="", libre=False):
        self.repondre_appels.append((board, task, choix))
        return True, "réponse écrite et carte débloquée"

    def _commentaires(self, board, task):
        return list(self.liste_commentaires)

    def _cli_kanban(self, board, args, timeout=60):
        self.appels_cli.append((board, list(args)))
        if args and args[0] == "comment":
            if self.code_commentaire != 0:
                return self.code_commentaire, "refusé"
            self.commentaires_ecrits.append((board, list(args)))
            return 0, "ok"
        return 0, "ok"

    def deblocages(self):
        """Toute commande qui assignerait ou débloquerait (interdite pour une annulation)."""
        return [(b, a) for b, a in self.appels_cli
                if any(mot in a for mot in ("unblock", "assign", "update", "move", "block"))]


def message(contenu, mid="msg-1", quand=None, time_=None):
    return {
        "id": mid,
        "event": "message",
        "time": time_ if time_ is not None else int(time.time()),
        "message": contenu if isinstance(contenu, str) else _json(contenu),
    }


def _json(objet):
    import json
    return json.dumps(objet)


def corps_v4(genre="annulation", quand=None, board=TABLEAU, task=CARTE, i=0,
             cle=CLE_ESSAI):
    quand = int(quand if quand is not None else time.time())
    corps = {"v": 4, "g": genre, "b": board, "t": task, "ts": quand, "i": i}
    corps["s"] = relais.signer(4, board, task, quand, i, cle)
    return corps


def corps_annulation(quand=None, board=TABLEAU, task=CARTE):
    return corps_v4("annulation", quand=quand, board=board, task=task)


def corps_coche(quand=None, board=TABLEAU, task=CARTE):
    return corps_v4("coche", quand=quand, board=board, task=task)


def etat_vide():
    return {"dernier": "", "dernier_ts": 0, "traites": [], "journal": [], "attente": []}


class TestLireCoche(unittest.TestCase):
    def test_v4_signe_est_une_annulation(self):
        quand = int(time.time())
        lu = relais.lire_coche(message(corps_annulation(quand)), CLE_ESSAI)
        self.assertEqual(lu, (TABLEAU, CARTE, quand, 0, "annulation"))

    def test_v4_signe_est_une_coche(self):
        lu = relais.lire_coche(message(corps_coche(1000)), CLE_ESSAI)
        self.assertEqual(lu, (TABLEAU, CARTE, 1000, 0, "coche"))

    def test_v4_signe_est_une_reponse_par_numero(self):
        lu = relais.lire_coche(message(corps_v4("reponse", quand=1000, i=2)), CLE_ESSAI)
        self.assertEqual(lu, (TABLEAU, CARTE, 1000, 2, "reponse"))

    def test_anciennes_versions_v1_a_v3_sont_ecartees(self):
        # Plus aucune version non signée n'est acceptée, même avec une signature.
        for version in (1, 2, 3):
            corps = {"v": version, "b": TABLEAU, "t": CARTE, "ts": 1000}
            if version == 2:
                corps.update({"c": "Oui", "i": 1})
            corps["s"] = relais.signer(version, TABLEAU, CARTE, 1000, corps.get("i", 0), CLE_ESSAI)
            self.assertIsNone(relais.lire_coche(message(corps), CLE_ESSAI), version)

    def test_version_inconnue_est_ecartee(self):
        # Un message d'une version future ne doit jamais être lu comme une coche.
        self.assertIsNone(relais.lire_coche(message(
            {"v": 9, "b": TABLEAU, "t": CARTE, "ts": 1000}), CLE_ESSAI))

    def test_annulation_sans_carte_valide_est_ecartee(self):
        self.assertIsNone(relais.lire_coche(message(corps_annulation(task="pas-une-carte")), CLE_ESSAI))
        self.assertIsNone(relais.lire_coche(message(corps_annulation(board="a b")), CLE_ESSAI))


class TestAnnulation(unittest.TestCase):
    def setUp(self):
        self._temp = tempfile.TemporaryDirectory()
        self._journal = relais.JOURNAL
        relais.JOURNAL = Path(self._temp.name) / "relais.log"
        self.module = FauxModule(commentaires=[{"author": "Jules", "body": MARQUE_COCHE}])
        self.etat = etat_vide()

    def tearDown(self):
        relais.JOURNAL = self._journal
        self._temp.cleanup()

    def test_commentaire_annule_sur_le_r1_sans_second_deblocage(self):
        relais.traiter(message(corps_annulation()), self.module, self.etat, simuler=False,
                       cle=CLE_ESSAI)

        self.assertEqual(len(self.module.commentaires_ecrits), 1, "un commentaire écrit")
        board, args = self.module.commentaires_ecrits[0]
        self.assertEqual(board, TABLEAU)
        self.assertEqual(args[0], "comment")
        self.assertEqual(args[1], CARTE)
        self.assertTrue(args[2].startswith("annulé sur le r1 le "), args[2])
        self.assertIn("--author", args)
        self.assertEqual(args[args.index("--author") + 1], "relais")

        self.assertEqual(self.module.repondre_appels, [], "aucun repondre : pas de déblocage")
        self.assertEqual(self.module.deblocages(), [], "aucune commande d'assignation/déblocage")

        self.assertEqual(len(self.etat["journal"]), 1)
        entree = self.etat["journal"][0]
        self.assertTrue(entree["ok"])
        self.assertEqual(entree["genre"], "annulation")
        self.assertIn("msg-1", self.etat["traites"])

    def test_annulation_apres_choix_prealable(self):
        self.module.liste_commentaires = [
            {"author": "Jules", "body": "Réponse Jules : Oui — choisi sur le r1 le 18/12/2026 à 00:40"}]
        relais.traiter(message(corps_annulation()), self.module, self.etat, simuler=False,
                       cle=CLE_ESSAI)
        self.assertEqual(len(self.module.commentaires_ecrits), 1)
        self.assertEqual(self.module.repondre_appels, [])

    def test_annulation_sans_coche_prealable_est_ignoree(self):
        self.module.liste_commentaires = [
            {"author": "Jules", "body": "un commentaire quelconque sans marque du relais"}]
        relais.traiter(message(corps_annulation()), self.module, self.etat, simuler=False,
                       cle=CLE_ESSAI)

        self.assertEqual(self.module.commentaires_ecrits, [], "rien n'est écrit")
        self.assertEqual(self.module.appels_cli, [])
        self.assertEqual(self.module.repondre_appels, [])
        self.assertEqual(len(self.etat["journal"]), 1)
        self.assertFalse(self.etat["journal"][0]["ok"])
        self.assertIn("ignorée", self.etat["journal"][0]["detail"])
        self.assertIn("msg-1", self.etat["traites"], "le message ignoré n'est pas rejoué")

    def test_annulation_sans_aucun_commentaire_est_ignoree(self):
        self.module.liste_commentaires = []
        relais.traiter(message(corps_annulation()), self.module, self.etat, simuler=False,
                       cle=CLE_ESSAI)
        self.assertEqual(self.module.appels_cli, [])
        self.assertEqual(self.module.repondre_appels, [])

    def test_commentaire_en_echec_est_journalise_sans_deblocage(self):
        self.module.code_commentaire = 1
        relais.traiter(message(corps_annulation()), self.module, self.etat, simuler=False,
                       cle=CLE_ESSAI)
        self.assertEqual(self.module.repondre_appels, [])
        self.assertEqual(self.module.deblocages(), [])
        self.assertFalse(self.etat["journal"][0]["ok"])
        self.assertIn("refusé", self.etat["journal"][0]["detail"])
        self.assertIn("msg-1", self.etat["traites"])

    def test_annulation_jouee_deux_fois_n_ecrit_qu_une_fois(self):
        msg = message(corps_annulation())
        relais.traiter(msg, self.module, self.etat, simuler=False, cle=CLE_ESSAI)
        relais.traiter(msg, self.module, self.etat, simuler=False, cle=CLE_ESSAI)
        self.assertEqual(len(self.module.commentaires_ecrits), 1)
        self.assertEqual(len(self.module.repondre_appels), 0)

    def test_annulation_vieille_est_ignoree(self):
        vieux = int(time.time()) - relais.FENETRE - 60
        relais.traiter(message(corps_annulation(vieux)), self.module, self.etat, simuler=False,
                       cle=CLE_ESSAI)
        self.assertEqual(self.module.commentaires_ecrits, [])
        self.assertEqual(self.module.appels_cli, [])
        self.assertEqual(self.module.repondre_appels, [])
        self.assertIn("msg-1", self.etat["traites"])

    def test_quota_de_six_messages_par_minute_inchange(self):
        self.etat["journal"] = [
            {"quand": time.time(), "board": TABLEAU, "task": CARTE, "ok": True, "detail": "x"}
            for _ in range(relais.MAX_PAR_MINUTE)
        ]
        relais.traiter(message(corps_annulation()), self.module, self.etat, simuler=False,
                       cle=CLE_ESSAI)
        self.assertEqual(self.module.commentaires_ecrits, [])
        self.assertEqual(self.module.repondre_appels, [])
        self.assertNotIn("msg-1", self.etat["traites"])

    def test_simulation_n_ecrit_rien(self):
        relais.traiter(message(corps_annulation()), self.module, self.etat, simuler=True,
                       cle=CLE_ESSAI)
        self.assertEqual(self.module.commentaires_ecrits, [])
        self.assertEqual(self.module.appels_cli, [])
        self.assertEqual(self.module.repondre_appels, [])
        self.assertTrue(self.etat["journal"][0]["ok"])
        self.assertIn("simulation", self.etat["journal"][0]["detail"])

    def test_une_coche_v4_signee_coche(self):
        relais.traiter(message(corps_coche()), self.module, self.etat, simuler=False,
                       cle=CLE_ESSAI)
        self.assertEqual(len(self.module.repondre_appels), 1)
        board, task, texte = self.module.repondre_appels[0]
        self.assertEqual((board, task), (TABLEAU, CARTE))
        self.assertIn("coché sur le r1", texte)
        self.assertEqual(self.module.commentaires_ecrits, [])


if __name__ == "__main__":
    unittest.main()
