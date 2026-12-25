#!/usr/bin/env python3
"""Tests de r1_ventes_rapport : dates locales Europe/Paris, totaux et erreurs IMAP.

Aucun réseau ni coffre : les exports sont des CSV temporaires et IMAP est simulé.
"""
import datetime as dt
import imaplib
import json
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

    def test_a_fin_egale_l_export_le_plus_large_gagne(self):
        with tempfile.TemporaryDirectory() as td:
            large = rapport.lire_export(ecrire_export(Path(td), [
                ligne("2026-11-26 10:00:00 UTC", "A", 1.00),
                ligne("2026-12-15 10:00:00 UTC", "A", 1.00),
                ligne("2026-12-16 10:00:00 UTC", "A", 1.00),
            ], "large.csv"))
            court = rapport.lire_export(ecrire_export(Path(td), [
                ligne("2026-12-15 10:00:00 UTC", "A", 1.00),
                ligne("2026-12-16 10:00:00 UTC", "A", 1.00),
            ], "court.csv"))
            d = rapport.construire([court, large], releve("2026-11-15", "2026-12-19"), 0)
            self.assertEqual(d["totaux"]["ventes"], 3)


class Itch(unittest.TestCase):
    def test_nouvel_achat_date_du_jour_et_net_de_la_hausse(self):
        etat = rapport.suivre_itch(
            [{"id": "1", "titre": "Crank Tumble", "achats": 1, "cents": 149},
             {"id": "2", "titre": "Crank Grid", "achats": 0, "cents": 0}], {}, "2026-12-18")
        self.assertEqual(etat["achats"],
                         [{"jour": "2026-12-18", "produit": "Crank Tumble", "net_usd": 1.49}])
        # Passage suivant sans nouvel achat : rien d ajouté.
        etat = rapport.suivre_itch(
            [{"id": "1", "titre": "Crank Tumble", "achats": 1, "cents": 149}], etat, "2026-12-19")
        self.assertEqual(len(etat["achats"]), 1)
        # Deux achats de plus : la hausse est partagée.
        etat = rapport.suivre_itch(
            [{"id": "1", "titre": "Crank Tumble", "achats": 3, "cents": 447}], etat, "2026-12-20")
        self.assertEqual([a["net_usd"] for a in etat["achats"][1:]], [1.49, 1.49])

    def test_remboursement_ne_retire_rien(self):
        etat = rapport.suivre_itch(
            [{"id": "1", "titre": "A", "achats": 2, "cents": 200}], {}, "2026-12-18")
        etat = rapport.suivre_itch(
            [{"id": "1", "titre": "A", "achats": 1, "cents": 100}], etat, "2026-12-19")
        self.assertEqual(len(etat["achats"]), 2)
        self.assertEqual(etat["jeux"]["1"]["achats"], 1)

    def _kp(self):
        return {"fichier": "kp.json", "lu": None, "taux_eur": 0.9, "taux_source": "BCE",
                "achats": [{"jour": "2026-12-10", "produit": "Pebble", "net_usd": 1.0}],
                "essais_actifs": 0, "solde_usd": 0}

    def test_construire_compte_itch(self):
        with tempfile.TemporaryDirectory() as td:
            export = rapport.lire_export(ecrire_export(Path(td), [
                ligne("2026-12-05 10:00:00 UTC", "Montre", 2.00)]))
            itch = {"fichier": "API itch.io (my-games)", "lu": None,
                    "achats": [{"jour": "2026-12-18", "produit": "Crank Tumble", "net_usd": 1.49}]}
            d = rapport.construire([export], releve("2026-12-01", "2026-12-18"), 0,
                                   self._kp(), itch)
            src = {s["id"]: s for s in d["sources"]}
            self.assertEqual(src["itch"]["ventes"], 1)
            self.assertEqual(src["itch"]["net"], round(1.49 * 0.9, 2))
            self.assertEqual(d["totaux"]["ventes"], 3)
            self.assertEqual(d["periode"]["dernier"], "2026-12-18")
            self.assertIn("Crank Tumble", [p["nom"] for p in d["produits"]])
            self.assertNotIn("itch.io non lu", d["alertes"])
            self.assertIn("Où j en suis", rapport.etat_markdown(
                d, releve("2026-12-01", "2026-12-18"), [export], self._kp()))

    def test_periode_sans_vente_garmin_publiee_si_itch_a_vendu(self):
        with tempfile.TemporaryDirectory() as td:
            export = rapport.lire_export(ecrire_export(Path(td), [
                ligne("2026-12-16 10:00:00 UTC", "Montre", 2.00)]))
            itch = {"fichier": "x", "lu": None,
                    "achats": [{"jour": "2026-12-18", "produit": "Crank Tumble", "net_usd": 1.49}]}
            d = rapport.construire([export], releve("2026-12-17", "2026-12-19"), 0,
                                   self._kp(), itch)
            self.assertEqual(d["totaux"]["ventes"], 1)
            self.assertEqual({s["id"]: s["ventes"] for s in d["sources"]}["garmin"], 0)
            self.assertEqual(d["periode"]["dernier"], "2026-12-18")
            with self.assertRaises(rapport.Echec):
                rapport.construire([export], releve("2026-12-17", "2026-12-19"), 0)

    def test_week_end_sans_rapport_garmin(self):
        # Rapport Garmin du vendredi 18/12, relevé du dimanche 20/12 : la vente itch.io
        # du samedi est comptée, la courbe va jusqu au dimanche, pas d alerte « ancien ».
        with tempfile.TemporaryDirectory() as td:
            export = rapport.lire_export(ecrire_export(Path(td), [
                ligne("2026-12-16 10:00:00 UTC", "Montre", 2.00)]))
            itch = {"fichier": "x", "lu": None,
                    "achats": [{"jour": "2026-12-19", "produit": "Crank Tumble", "net_usd": 1.49}]}
            d = rapport.construire([export], releve("2026-12-14", "2026-12-18"), 0,
                                   self._kp(), itch, aujourdhui=dt.date(2026, 12, 20))
            self.assertEqual({s["id"]: s["ventes"] for s in d["sources"]}["itch"], 1)
            self.assertEqual(d["periode"]["fin"], "2026-12-20")
            self.assertEqual(d["serie"][-1]["jour"], "2026-12-20")
            self.assertNotIn("releve ancien", d["alertes"])
            # Mardi 22/12 sans nouveau rapport depuis vendredi : deux jours ouvrés, alerte.
            d = rapport.construire([export], releve("2026-12-14", "2026-12-18"), 0,
                                   self._kp(), itch, aujourdhui=dt.date(2026, 12, 22))
            self.assertIn("releve ancien", d["alertes"])

    def test_jours_ouvres(self):
        v = dt.date(2026, 12, 18)  # vendredi
        self.assertEqual(rapport.jours_ouvres_entre(v, dt.date(2026, 12, 20)), 0)
        self.assertEqual(rapport.jours_ouvres_entre(v, dt.date(2026, 12, 21)), 1)
        self.assertEqual(rapport.jours_ouvres_entre(v, dt.date(2026, 12, 22)), 2)

    def test_sans_itch_ou_sans_taux_note_non_lu(self):
        with tempfile.TemporaryDirectory() as td:
            export = rapport.lire_export(ecrire_export(Path(td), [
                ligne("2026-12-05 10:00:00 UTC", "Montre", 2.00)]))
            itch = {"fichier": "x", "lu": None,
                    "achats": [{"jour": "2026-12-18", "produit": "A", "net_usd": 1.0}]}
            for kp, it in ((self._kp(), None), (None, itch)):
                d = rapport.construire([export], releve("2026-12-01", "2026-12-18"), 0, kp, it)
                self.assertIn("itch", [s["id"] for s in d["non_lues"]])
                self.assertIn("itch.io non lu", d["alertes"])
                self.assertEqual(d["totaux"]["ventes"], 1 + (1 if kp else 0))

    def test_lire_itch_sans_cle_rend_none(self):
        with tempfile.TemporaryDirectory() as td, \
                mock.patch.object(rapport, "ITCH_CLE", Path(td) / "absent.json"):
            self.assertIsNone(rapport.lire_itch(Path(td)))

    def test_lire_itch_ecrit_l_etat(self):
        with tempfile.TemporaryDirectory() as td:
            cle = Path(td) / "itch.json"
            cle.write_text('{"api_key": "essai"}', encoding="utf-8")
            jeux = [{"id": "1", "titre": "A", "achats": 1, "cents": 100}]
            with mock.patch.object(rapport, "ITCH_CLE", cle), \
                    mock.patch.object(rapport, "_itch_jeux", return_value=jeux):
                it = rapport.lire_itch(Path(td) / "etat")
                self.assertEqual(len(it["achats"]), 1)
                self.assertTrue((Path(td) / "etat" / "achats.json").exists())
                # Une simulation n écrit pas l état.
                it2 = rapport.lire_itch(Path(td) / "etat2", ecrire=False)
                self.assertEqual(len(it2["achats"]), 1)
                self.assertFalse((Path(td) / "etat2" / "achats.json").exists())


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


class Stores(unittest.TestCase):
    def fichier(self, td: str) -> Path:
        chemin = Path(td) / "stores.json"
        chemin.write_text(json.dumps({"maj": "2026-12-25", "stores": [
            {"id": "app-store", "nom": "App Store", "artiste": "1", "note": "accès à ouvrir"},
            {"id": "google-play", "nom": "Google Play", "en_ligne": 0},
            {"id": "garmin", "nom": "Garmin", "developpeur": "dev"},
        ]}), encoding="utf-8")
        return chemin

    @staticmethod
    def reponses(url: str):
        if "lookup" in url:
            return {"results": [{"wrapperType": "artist"},
                                {"wrapperType": "software", "trackId": 1},
                                {"wrapperType": "software", "trackId": 2}]}
        rang = int(url.split("startPageIndex=")[1].split("&")[0])
        toutes = [{"id": str(i), "status": "APPROVED", "downloadCount": 10} for i in range(44)]
        toutes[43]["status"] = "PENDING"
        return toutes[rang:rang + 30]

    def test_apple_compte_et_garmin_additionne_toutes_les_pages(self):
        with tempfile.TemporaryDirectory() as td, \
             mock.patch.object(rapport, "_json_public", side_effect=self.reponses):
            s = rapport.lire_stores(self.fichier(td))
        self.assertEqual(s["maj"], "2026-12-25")
        apple, play, garmin = s["liste"]
        self.assertEqual((apple["en_ligne"], apple["telechargements"]), (2, None))
        self.assertEqual((play["en_ligne"], play["telechargements"]), (0, None))
        self.assertEqual((garmin["en_ligne"], garmin["telechargements"], garmin["minimum"]),
                         (43, 430, True))

    def test_store_injoignable_note_non_lu_sans_echec(self):
        with tempfile.TemporaryDirectory() as td, \
             mock.patch.object(rapport, "_json_public", side_effect=OSError("reseau coupe")):
            s = rapport.lire_stores(self.fichier(td))
        self.assertEqual([x["en_ligne"] for x in s["liste"]], [None, 0, None])
        self.assertEqual(s["liste"][2]["note"], "store injoignable")

    def test_sans_fichier_la_page_reste_vide(self):
        self.assertEqual(rapport.lire_stores(Path("/inexistant/stores.json")),
                         {"maj": None, "liste": []})

    def test_construire_et_etat_portent_les_stores(self):
        with tempfile.TemporaryDirectory() as td:
            export = rapport.lire_export(ecrire_export(Path(td), [
                ligne("2026-12-20 10:00:00 UTC", "Cadran", 1.50)]))
            r = releve("2026-12-01", "2026-12-24")
            stores = {"maj": "2026-12-25", "liste": [
                {"id": "garmin", "nom": "Garmin", "en_ligne": 44, "telechargements": 269,
                 "minimum": True, "note": ""}]}
            d = rapport.construire([export], r, 0, stores=stores)
            self.assertEqual(d["stores"], stores)
            self.assertEqual(d["totaux"]["ventes"], 1)
            self.assertIn("269 téléchargements au moins", rapport.etat_markdown(d, r, [export]))


class CompteImap(unittest.TestCase):
    def test_variable_puis_fichier_puis_echec(self):
        with tempfile.TemporaryDirectory() as td:
            f = Path(td) / "compte.json"
            with mock.patch.object(rapport, "COMPTE_FICHIER", f), \
                 mock.patch.dict("os.environ", {"COURRIELS_COMPTE": ""}):
                with self.assertRaises(rapport.Echec):
                    rapport.compte_imap()
                f.write_text('{"compte": "essai@exemple.invalid"}', encoding="utf-8")
                self.assertEqual(rapport.compte_imap(), "essai@exemple.invalid")
            with mock.patch.dict("os.environ", {"COURRIELS_COMPTE": "autre@exemple.invalid"}):
                self.assertEqual(rapport.compte_imap(), "autre@exemple.invalid")


class ErreurImap(unittest.TestCase):
    def test_connexion_impossible_donne_un_echec_clair(self):
        with mock.patch("imaplib.IMAP4_SSL", side_effect=OSError("reseau coupe")):
            with self.assertRaises(rapport.Echec) as ctx:
                rapport.releve_garmin()
        self.assertIn("IMAP", str(ctx.exception))

    def test_login_refuse_donne_un_echec_clair(self):
        with mock.patch("imaplib.IMAP4_SSL") as cls, \
             mock.patch.object(rapport, "compte_imap", return_value="essai@exemple.invalid"), \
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
