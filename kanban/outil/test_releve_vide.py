#!/usr/bin/env python3
"""Tests du relevé kanban quand il n'y a plus rien à faire : listes vides valides."""
from __future__ import annotations

import sys
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))

import r1_kanban_releve as releve  # noqa: E402


class ReleveVide(unittest.TestCase):
    def test_aucune_carte_ouverte_garde_les_tableaux_vides(self):
        boards = [
            {"slug": "usine", "nom": "Usine", "comptes": {"done": 4, "archived": 2}},
            {"slug": "jules", "nom": "Jules", "comptes": {"done": 1}},
        ]
        with mock.patch.object(releve, "lire_boards", return_value=boards), \
                mock.patch.object(releve, "liste_board") as liste:
            data = releve.collecter()
        liste.assert_not_called()
        self.assertEqual(data["total"], 0)
        self.assertEqual(data["cartes"], [])
        self.assertEqual(data["comptes"], {})
        self.assertEqual(sorted(b["slug"] for b in data["boards"]), ["jules", "usine"])
        self.assertTrue(all(b["ouverts"] == 0 and b["comptes"] == {} for b in data["boards"]))
        self.assertEqual(data["exclues"], {"done": 5, "archivees": 2})

    def test_liste_vide_malgre_un_compte_ouvert_perime(self):
        boards = [{"slug": "usine", "nom": "Usine", "comptes": {"ready": 1}}]
        with mock.patch.object(releve, "lire_boards", return_value=boards), \
                mock.patch.object(releve, "liste_board", return_value=[]):
            data = releve.collecter()
        self.assertEqual(data["total"], 0)
        self.assertEqual(data["cartes"], [])
        self.assertEqual(data["boards"][0]["slug"], "usine")
        self.assertEqual(data["boards"][0]["ouverts"], 0)


if __name__ == "__main__":
    unittest.main()
