#!/usr/bin/env python3
"""Tests de r1_ventes_rapport : dates locales Europe/Paris, totaux et erreurs IMAP.

Aucun réseau ni coffre : les exports sont des CSV temporaires et IMAP est simulé.
"""
import datetime as dt
import imaplib
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))

import r1_ventes_rapport as rapport  # noqa: E402

ENTETE = ("Transaction Date,Settlement Date,App ID,Title,Developer Name,"
          "Country of Sale,Developer Share,Share Currency")


def ligne(horodatage: str, titre: str, net: float) -> str:
    return (f"{horodatage},2026-12-31 06:00:00 UTC,app-1,{titre},Dev,FR,"
            f"{net:.2f},EUR")


def ecrire_export(dossier: Path, lignes: list, nom: str = "export.csv") -> Path:
    chemin = dossier / nom
    chemin.write_text("\n".join([ENTETE] + lignes) + "\n", encoding="utf-8")
    return chemin


def releve(date: str, fin: str) -> dict:
    return {"sujet": "Your Sales Report Is Ready", "recu": None,
            "date": date, "fin": fin}


class JourParis(unittest.TestCase):
    def test_vente_du_30_juin_23h30_utc_tombe_en_juillet(self):
        self.assertEqual(rapport.jour_paris("2026-06-30 23:30:00 UTC"), "2026-07-01")

    def test_hiver_utc_plus_un(self):
        self.assertEqual(rapport.jour_paris("2026-01-31 23:30:00 UTC"), "2026-02-01")
        self.assertEqual(rapport.jour_paris("2026-01-31 12:00:00 UTC"), "2026-01-31")

    def test_date_seule_et_valeur_invalide(self):
        self.assertEqual(rapport.jour_paris("2026-12-02"), "2026-12-02")
        self.assertIsNone(rapport.jour_paris(""))
        self.assertIsNone(rapport.jour_paris("n importe quoi"))


class Totaux(unittest.TestCase):
    def test_vente_tardive_utc_comptee_en_juillet(self):
        with tempfile.TemporaryDirectory() as td:
            chemin = ecrire_export(Path(td), [
                ligne("2026-06-30 23:30:00 UTC", "Tardive", 3.00),
                ligne("2026-06-15 12:00:00 UTC", "Juin", 2.00),
            ])
            export = rapport.lire_export(chemin)
            self.assertEqual([v["jour"] for v in export["ventes"]],
                             ["2026-07-01", "2026-06-15"])
            d = rapport.construire([export], releve("2026-06-01", "2026-07-05"), 0)
            # Juillet ne compte que la vente tardive ; juin n a que l autre.
            self.assertEqual(d["ou"]["mois"]["libelle"], "juillet")
            self.assertEqual(d["ou"]["mois"]["ventes"], 1)
            self.assertEqual(d["ou"]["mois"]["net"], 3.00)
            self.assertEqual(d["ou"]["annee"]["libelle"], "2026")
            self.assertEqual(d["ou"]["annee"]["ventes"], 2)
            self.assertEqual(d["ou"]["annee"]["net"], 5.00)

    def test_totaux_mois_et_annee_du_jeu_d_essai(self):
        with tempfile.TemporaryDirectory() as td:
            chemin = ecrire_export(Path(td), [
                # 30 novembre 23 h 30 UTC = 1er decembre a Paris.
                ligne("2026-11-30 23:30:00 UTC", "Novembre", 1.00),
                ligne("2026-12-20 10:00:00 UTC", "Decembre A", 1.50),
                ligne("2026-12-28 10:00:00 UTC", "Decembre B", 2.50),
            ])
            export = rapport.lire_export(chemin)
            # La periode annoncee deborde sur 2027 mais la derniere vente est
            # en decembre 2026 : l annee affichee doit rester 2026.
            d = rapport.construire([export], releve("2026-12-01", "2027-01-10"), 0)
            self.assertEqual(d["ou"]["mois"]["libelle"], "décembre")
            self.assertEqual(d["ou"]["mois"]["ventes"], 3)
            self.assertEqual(d["ou"]["mois"]["net"], 5.00)
            self.assertEqual(d["ou"]["annee"]["libelle"], "2026")
            self.assertEqual(d["ou"]["annee"]["ventes"], 3)
            self.assertEqual(d["ou"]["annee"]["net"], 5.00)
            self.assertEqual(d["periode"]["premier"], "2026-12-01")
            self.assertEqual(d["periode"]["dernier"], "2026-12-28")


class Serie(unittest.TestCase):
    def test_un_point_par_jour_de_la_periode_annoncee(self):
        with tempfile.TemporaryDirectory() as td:
            chemin = ecrire_export(Path(td), [
                ligne("2026-06-01 10:00:00 UTC", "A", 2.00),
                ligne("2026-06-01 12:00:00 UTC", "B", 1.50),
                ligne("2026-06-03 10:00:00 UTC", "A", 3.00),
            ])
            export = rapport.lire_export(chemin)
            d = rapport.construire([export], releve("2026-06-01", "2026-06-05"), 0)
            serie = d["serie"]
            self.assertEqual([p["jour"] for p in serie],
                             ["2026-06-01", "2026-06-02", "2026-06-03", "2026-06-04", "2026-06-05"])
            self.assertEqual([p["ventes"] for p in serie], [2, 0, 1, 0, 0])
            self.assertEqual([p["net"] for p in serie], [3.50, 0, 3.00, 0, 0])
            self.assertEqual(sum(p["ventes"] for p in serie), d["totaux"]["ventes"])
            self.assertEqual(round(sum(p["net"] for p in serie), 2), d["totaux"]["net"])

    def test_vente_tardive_et_kiezelpay_dans_la_meme_serie(self):
        with tempfile.TemporaryDirectory() as td:
            chemin = ecrire_export(Path(td), [
                ligne("2026-06-01 23:30:00 UTC", "Tardive", 1.00),
            ])
            export = rapport.lire_export(chemin)
            kp = {"fichier": "kp.json", "lu": None, "taux_eur": 0.5, "taux_source": "essai",
                  "achats": [{"jour": "2026-06-03", "produit": "Pebble", "net_usd": 4.0}]}
            d = rapport.construire([export], releve("2026-06-01", "2026-06-04"), 0, kp)
            par_jour = {p["jour"]: p for p in d["serie"]}
            self.assertEqual(par_jour["2026-06-02"]["ventes"], 1)  # 1er juin 23h30 UTC = 2 juin a Paris
            self.assertEqual(par_jour["2026-06-03"]["ventes"], 1)
            self.assertEqual(par_jour["2026-06-03"]["net"], 2.00)
            self.assertEqual(len(d["serie"]), 4)


class ErreurImap(unittest.TestCase):
    def test_connexion_impossible_donne_un_echec_clair(self):
        with mock.patch("imaplib.IMAP4_SSL", side_effect=OSError("reseau coupe")):
            with self.assertRaises(rapport.Echec) as ctx:
                rapport.releve_garmin()
        self.assertIn("IMAP", str(ctx.exception))

    def test_login_refuse_donne_un_echec_clair(self):
        with mock.patch("imaplib.IMAP4_SSL") as cls, \
             mock.patch.object(rapport, "mot_de_passe", return_value="x"):
            cls.return_value.login.side_effect = imaplib.IMAP4.error("LOGIN failed")
            with self.assertRaises(rapport.Echec) as ctx:
                rapport.releve_garmin()
        self.assertIn("IMAP", str(ctx.exception))

    def test_main_code_2_et_rien_ecrit(self):
        with tempfile.TemporaryDirectory() as td:
            csvdir = Path(td) / "csv"
            csvdir.mkdir()
            ecrire_export(csvdir, [
                ligne("2026-06-30 23:30:00 UTC", "Tardive", 3.00),
            ])
            sortie = Path(td) / "sortie"
            argv = ["r1_ventes_rapport.py", "--csv", str(csvdir),
                    "--kiezelpay", str(Path(td) / "kp"), "--sortie", str(sortie)]
            with mock.patch.object(sys, "argv", argv), \
                 mock.patch("imaplib.IMAP4_SSL", side_effect=OSError("reseau coupe")):
                code = rapport.main()
            self.assertEqual(code, 2)
            self.assertFalse(sortie.exists())
            self.assertEqual(list(Path(td).glob("sortie*")), [])


if __name__ == "__main__":
    unittest.main()
