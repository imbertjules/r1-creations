#!/usr/bin/env python3
"""Tests du relevé todo quand il n'y a plus rien à faire : liste vide valide."""
from __future__ import annotations

import sys
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))

import r1_todo_releve as releve  # noqa: E402


class ReleveVide(unittest.TestCase):
    def test_aucune_carte_retenue_donne_une_liste_vide(self):
        with mock.patch.object(releve, "liste_board", return_value=[]):
            data = releve.collecter(Path("/tmp/inutile.json"))
        self.assertEqual(data["total"], 0)
        self.assertEqual(data["sujets"], [])
        self.assertEqual(data["version"], 1)
        self.assertTrue(data["maj"])


if __name__ == "__main__":
    unittest.main()
