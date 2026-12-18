// file_envoi.js — file d'envoi des coches et des réponses vers le relais.
//
// Le choix (coche ou option de réponse) est gardé sur le r1 avant de partir : tant que
// le POST vers ntfy n'a pas répondu « ok », l'entrée reste dans la file, gardée en
// stockage local, et la carte affiche « en attente d'envoi ». La file est reprise :
//   - au lancement de la page (rechargement),
//   - au retour du réseau (événement « online »),
//   - au retour au premier plan (événement « visibilitychange »).
// Un seul envoi à la fois, délai maximal DELAI_MAX (10 s) par envoi.
//
// Le module ne touche ni au DOM ni à window : app.js lui passe le stockage, le sujet du
// relais et `fetch`. L'essai kanban/essais/attente_envoi.mjs le pilote avec un `fetch`
// simulé, sans réseau.

(function (racine, fabrique) {
  'use strict';
  var api = fabrique();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else if (racine) racine.FileEnvoi = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var DELAI_MAX = 10000;
  var NTFY = 'https://ntfy.sh';
  var TITRES = { coche: 'r1 coche', reponse: 'r1 réponse', annulation: 'r1 annulation' };

  // Libellé affiché sur la carte selon le genre d'envoi et son état.
  //   etat : 'attente' (dans la file), 'envoyee' (POST accepté), null (rien en cours).
  function libelle(genre, etat) {
    if (etat === 'attente') return "en attente d'envoi";
    if (genre === 'reponse') return etat === 'envoyee' ? 'réponse envoyée' : 'réponse attendue';
    if (genre === 'annulation') return etat === 'envoyee' ? 'annulation envoyée au fix' : 'à faire';
    return etat === 'envoyee' ? 'coche envoyée au fix' : 'à faire';
  }

  function creer(opts) {
    opts = opts || {};
    var delaiMax = (Number(opts.delaiMax) > 0) ? Number(opts.delaiMax) : DELAI_MAX;
    var chercher = opts.fetch || (typeof fetch === 'function' ? fetch : null);
    var maintenant = opts.maintenant || function () { return Date.now(); };
    var poserMinuteur = opts.setTimeout || function (fn, ms) { return setTimeout(fn, ms); };
    var oterMinuteur = opts.clearTimeout || function (id) { clearTimeout(id); };
    var sujet = opts.sujet || function () { return ''; };
    var ntfy = opts.ntfy || NTFY;
    var lireBrut = opts.lire || function () { return null; };
    var ecrireBrut = opts.ecrire || function () {};
    var surChangement = opts.surChangement || function () {};

    var file = [];        // entrées en attente : { cle, genre, b, t, corps, quand }
    var etats = {};       // cle -> 'attente' | 'envoyee'
    var dernier = null;   // dernier résultat d'envoi
    var enCours = false;  // un seul POST à la fois
    var promesse = null;

    function persister() {
      try { ecrireBrut(JSON.stringify(file)); } catch (e) { /* stockage indisponible */ }
    }

    function position(cle) {
      for (var i = 0; i < file.length; i++) {
        if (file[i].cle === cle) return i;
      }
      return -1;
    }

    // Relit la file gardée en stockage local. Rend le nombre d'entrées reprises.
    function charger() {
      var brut = null;
      try { brut = lireBrut(); } catch (e) { brut = null; }
      var tab = null;
      if (brut) { try { tab = JSON.parse(brut); } catch (e) { tab = null; } }
      file = [];
      if (Array.isArray(tab)) {
        for (var i = 0; i < tab.length; i++) {
          var e = tab[i];
          if (!e || typeof e !== 'object') continue;
          if (typeof e.cle !== 'string' || !e.cle) continue;
          if (typeof e.genre !== 'string' || !TITRES[e.genre]) continue;
          if (typeof e.corps !== 'string' || !e.corps) continue;
          if (position(e.cle) >= 0) continue;
          file.push({
            cle: e.cle,
            genre: e.genre,
            b: typeof e.b === 'string' ? e.b : '',
            t: typeof e.t === 'string' ? e.t : '',
            corps: e.corps,
            quand: Number(e.quand) || 0
          });
          etats[e.cle] = 'attente';
        }
      }
      return file.length;
    }

    function entrees() {
      var copie = [];
      for (var i = 0; i < file.length; i++) {
        var e = file[i];
        copie.push({ cle: e.cle, genre: e.genre, b: e.b, t: e.t, corps: e.corps, quand: e.quand });
      }
      return copie;
    }

    function enAttente(cle) { return !!cle && position(cle) >= 0; }

    function etat(cle) {
      if (!cle) return null;
      if (enAttente(cle)) return 'attente';
      return etats[cle] || null;
    }

    function dernierEnvoi() { return dernier ? JSON.parse(JSON.stringify(dernier)) : null; }

    function resume(e, ok) {
      var r = { b: e.b, t: e.t, genre: e.genre, ok: !!ok, quand: maintenant() };
      if (e.genre === 'reponse') {
        try {
          var j = JSON.parse(e.corps);
          if (j) { r.choix = Number(j.i) || 0; r.texte = String(j.c || ''); }
        } catch (err) { /* corps illisible : on garde b, t, genre */ }
      }
      return r;
    }

    // Un POST, avec un délai maximal : au-delà, l'envoi compte comme échoué et
    // l'entrée reste dans la file.
    function envoyer(e) {
      var sujetCourant = '';
      try { sujetCourant = String(sujet() || ''); } catch (err) { sujetCourant = ''; }
      if (!sujetCourant || typeof chercher !== 'function') return Promise.resolve(false);
      var ctrl = (typeof AbortController === 'function') ? new AbortController() : null;
      var params = {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Title': TITRES[e.genre] || 'r1 coche',
          'X-Priority': '3'
        },
        body: e.corps
      };
      if (ctrl) params.signal = ctrl.signal;
      return new Promise(function (resoudre) {
        var fini = false;
        var minuteur = poserMinuteur(function () {
          if (fini) return;
          fini = true;
          if (ctrl) { try { ctrl.abort(); } catch (err) { /* déjà fini */ } }
          resoudre(false);
        }, delaiMax);
        var p;
        try { p = chercher(ntfy + '/' + encodeURIComponent(sujetCourant), params); }
        catch (err) { p = Promise.reject(err); }
        Promise.resolve(p).then(function (r) {
          if (fini) return;
          fini = true;
          oterMinuteur(minuteur);
          resoudre(!!(r && r.ok));
        }, function () {
          if (fini) return;
          fini = true;
          oterMinuteur(minuteur);
          resoudre(false);
        });
      });
    }

    function tour() {
      if (!file.length) { enCours = false; return Promise.resolve(false); }
      var e = file[0];
      return envoyer(e).then(function (ok) {
        if (ok) {
          var pos = position(e.cle);
          if (pos >= 0) file.splice(pos, 1);
          etats[e.cle] = 'envoyee';
          dernier = resume(e, true);
          persister();
          surChangement(e, 'envoyee');
          return tour();
        }
        etats[e.cle] = 'attente';
        dernier = resume(e, false);
        enCours = false;
        surChangement(e, 'echec');
        return false;
      });
    }

    // Vide la file, une entrée à la fois ; si un envoi est déjà en cours, rend la
    // promesse de ce tour sans lancer un second POST.
    function vider() {
      if (enCours) return promesse || Promise.resolve(false);
      if (!file.length) return Promise.resolve(false);
      enCours = true;
      promesse = tour();
      return promesse;
    }

    // Met une entrée dans la file (une seule par carte : la dernière remplace l'ancienne),
    // la garde en stockage local, puis tente l'envoi.
    function ajouter(entree) {
      if (!entree || typeof entree.cle !== 'string' || !entree.cle) return Promise.resolve(false);
      if (!TITRES[entree.genre]) return Promise.resolve(false);
      if (typeof entree.corps !== 'string' || !entree.corps) return Promise.resolve(false);
      var e = {
        cle: entree.cle,
        genre: entree.genre,
        b: typeof entree.b === 'string' ? entree.b : '',
        t: typeof entree.t === 'string' ? entree.t : '',
        corps: entree.corps,
        quand: Number(entree.quand) || maintenant()
      };
      var pos = position(e.cle);
      if (pos >= 0) file[pos] = e;
      else file.push(e);
      etats[e.cle] = 'attente';
      persister();
      surChangement(e, 'attente');
      return vider();
    }

    // Retire une entrée en attente (carte décochée avant l'envoi).
    function retirer(cle) {
      var pos = position(cle);
      if (pos < 0) return false;
      file.splice(pos, 1);
      delete etats[cle];
      persister();
      return true;
    }

    // Nouvel essai de toute la file (retour du réseau, retour au premier plan).
    function reprendre() {
      if (!file.length) return Promise.resolve(false);
      return vider();
    }

    return {
      charger: charger,
      entrees: entrees,
      enAttente: enAttente,
      etat: etat,
      dernierEnvoi: dernierEnvoi,
      ajouter: ajouter,
      retirer: retirer,
      reprendre: reprendre,
      vider: vider
    };
  }

  return { creer: creer, libelle: libelle, DELAI_MAX: DELAI_MAX };
});
