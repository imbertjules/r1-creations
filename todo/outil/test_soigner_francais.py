#!/usr/bin/env python3
"""Tests de soigner_francais : élision des lettres minuscules isolées."""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from r1_todo_releve import soigner_francais  # noqa: E402


class SoignerFrancais(unittest.TestCase):
    def test_lettre_nom_majuscule_inchangee(self):
        self.assertEqual(soigner_francais("plan C ou D"), "plan C ou D")

    def test_lettre_apres_option_inchangee(self):
        self.assertEqual(soigner_francais("option D avec lui"), "option D avec lui")

    def test_lettre_apres_plan_inchangee(self):
        self.assertEqual(soigner_francais("plan d avec lui"), "plan d avec lui")

    def test_lettre_apres_variante_lot_etape(self):
        for mot in ("variante", "lot", "étape"):
            self.assertEqual(
                soigner_francais(f"{mot} c est prêt"), f"{mot} c est prêt"
            )

    def test_elisions_minuscules(self):
        self.assertEqual(soigner_francais("c est l autre"), "c'est l'autre")
        self.assertEqual(soigner_francais("d un côté"), "d'un côté")
        self.assertEqual(soigner_francais("il n y a qu un lot"), "il n'y a qu un lot")
        self.assertEqual(soigner_francais("l autre"), "l'autre")
        self.assertEqual(soigner_francais("n y"), "n'y")

    def test_majuscule_isolee_inchangee(self):
        self.assertEqual(soigner_francais("C est"), "C est")
        self.assertEqual(soigner_francais("T ou"), "T ou")


if __name__ == "__main__":
    unittest.main()
