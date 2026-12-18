#!/usr/bin/env python3
"""Tests de verifier_sujets : un sujet fautif est écarté, les autres partent."""
import contextlib
import io
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from r1_todo_releve import Echec, verifier_sujets  # noqa: E402


def _sujet(ident: str, titre: str = "Titre correct", manque: str = "Manque clair",
           geste: str = "Geste réel") -> dict:
    return {
        "n": 0,
        "id": ident,
        "titre": titre,
        "manque": manque,
        "geste": geste,
    }


class VerifierSujets(unittest.TestCase):
    def test_un_fautif_parmi_trois_deux_rendus(self):
        data = {
            "total": 3,
            "sujets": [
                _sujet("t_aaa111", titre="Premier sujet"),
                _sujet("t_bbb222", titre="Sujet tronqué…"),
                _sujet("t_ccc333", titre="Troisième sujet"),
            ],
        }
        with contextlib.redirect_stderr(io.StringIO()):
            verifier_sujets(data)
        self.assertEqual(data["total"], 2)
        self.assertEqual([s["id"] for s in data["sujets"]], ["t_aaa111", "t_ccc333"])
        self.assertEqual([s["n"] for s in data["sujets"]], [1, 2])

    def test_sujet_ecarte_nomme_sur_stderr(self):
        data = {
            "total": 3,
            "sujets": [
                _sujet("t_aaa111"),
                _sujet("t_bbb222", manque="BLOCKED: à faire"),
                _sujet("t_ccc333"),
            ],
        }
        err = io.StringIO()
        with contextlib.redirect_stderr(err):
            verifier_sujets(data)
        sortie = err.getvalue()
        self.assertIn("t_bbb222", sortie)
        self.assertIn("écarté", sortie)

    def test_trois_fautifs_sur_trois_echec(self):
        data = {
            "total": 3,
            "sujets": [
                _sujet("t_aaa111", titre="Tronqué…"),
                _sujet("t_bbb222", manque="…"),
                _sujet("t_ccc333", geste="BLOCKED: faire"),
            ],
        }
        with contextlib.redirect_stderr(io.StringIO()):
            with self.assertRaises(Echec):
                verifier_sujets(data)

    def test_sujet_sans_texte_echec(self):
        data = {"total": 1, "sujets": [_sujet("t_aaa111", titre=" ")]}
        with contextlib.redirect_stderr(io.StringIO()):
            with self.assertRaises(Echec):
                verifier_sujets(data)

    def test_releve_vide_valide(self):
        data = {"total": 0, "sujets": []}
        verifier_sujets(data)
        self.assertEqual(data, {"total": 0, "sujets": []})


if __name__ == "__main__":
    unittest.main()
