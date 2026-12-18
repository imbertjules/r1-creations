(function () {
  'use strict';

  // Carte "en cours" : un sujet ouvert a la fois.
  // La liste vient de data.json, publie a cote de cette page.
  // Molette : precedent / suivant. Appui lateral ou appui sur le corps : suivant.
  // Le filtre bascule entre ce qui attend toi et tout.
  // Cache : la derniere liste connue est gardee dans creationStorage.

  var VERSION = '1.5.0';
  var DATA_URL = 'data.json';
  var KEY_MODE = 'r1.todo.mode.v1';
  var KEY_COCHES = 'r1.todo.coches.v1';
  var DELAI_RECHARGE = 15 * 60 * 1000;
  var SEUIL_VIEUX = 7 * 60 * 60 * 1000;

  var S = {
    liste: [],
    mode: 'toi',
    coches: {},
    i: 0,
    maj: null,
    lu: null,
    frais: false,
    recu: false,
    etat: 'chargement'
  };

  var el = {};

  function $(id) { return document.getElementById(id); }

  // --- stockage -----------------------------------------------------------

  function magasin() {
    if (window.creationStorage && window.creationStorage.plain) return window.creationStorage.plain;
    return null;
  }

  function enc(s) {
    try { return btoa(unescape(encodeURIComponent(s))); } catch (e) { return String(s); }
  }

  function dec(s) {
    if (s === null || s === undefined) return null;
    try { return decodeURIComponent(escape(atob(s))); }
    catch (e) {
      try { return atob(s); } catch (e2) { return null; }
    }
  }

  function lire(cle) {
    var m = magasin();
    if (m) {
      try { return Promise.resolve(m.getItem(cle)); } catch (e) { /* passe au repli */ }
    }
    try { return Promise.resolve(window.localStorage.getItem(cle)); }
    catch (e) { return Promise.resolve(null); }
  }

  function ecrire(cle, valeur) {
    var m = magasin();
    if (m) {
      try { m.setItem(cle, valeur); return; } catch (e) { /* passe au repli */ }
    }
    try { window.localStorage.setItem(cle, valeur); } catch (e) { /* rien */ }
  }

  // --- dates --------------------------------------------------------------

  function deux(n) { return n < 10 ? '0' + n : String(n); }

  // "2026-12-15T17:10:00+01:00" -> "15/12 17 h"
  function court(iso) {
    if (!iso || typeof iso !== 'string') return '';
    var m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(iso);
    if (!m) return '';
    return m[3] + '/' + m[2] + ' ' + m[4] + ' h';
  }

  function maintenant() {
    var d = new Date();
    return deux(d.getDate()) + '/' + deux(d.getMonth() + 1) + ' ' + deux(d.getHours()) + ' h';
  }

  // Ancienneté d'un relevé ISO, en millisecondes (null si illisible).
  function anciennete(iso) {
    if (!iso || typeof iso !== 'string') return null;
    var t = Date.parse(iso);
    if (isNaN(t)) return null;
    var ms = Date.now() - t;
    return ms > 0 ? ms : 0;
  }

  // "9 h" ou "45 min" : âge lisible d'un relevé.
  function duree(ms) {
    var heures = Math.floor(ms / 3600000);
    if (heures >= 1) return heures + ' h';
    var minutes = Math.max(1, Math.floor(ms / 60000));
    return minutes + ' min';
  }

  // --- etat ---------------------------------------------------------------

  function vue() {
    if (S.mode === 'toi') {
      return S.liste.filter(function (s) { return s.attente === 'jules'; });
    }
    return S.liste;
  }

  function nettoyer(s) {
    function t(v) { return (v === null || v === undefined) ? '' : String(v); }
    return {
      id: t(s.id),
      titre: t(s.titre),
      qui: t(s.qui),
      attente: s.attente === 'jules' ? 'jules' : 'worker',
      age: t(s.age),
      manque: t(s.manque),
      geste: t(s.geste)
    };
  }

  function setEtat(e) {
    S.etat = e;
    el.ecran.setAttribute('data-etat', e);
  }

  function pied() {
    if (S.etat === 'chargement' && !S.liste.length) {
      el.etat.textContent = 'lecture de la liste';
      el.footer.setAttribute('data-off', '0');
      return;
    }
    if (!S.liste.length) {
      if (!S.recu) {
        el.etat.textContent = 'aucune liste';
        el.footer.setAttribute('data-off', '1');
        return;
      }
      if (S.frais) {
        var msVide = anciennete(S.maj);
        if (msVide !== null && msVide > SEUIL_VIEUX) {
          el.etat.textContent = 'relevé du ' + (court(S.maj) || maintenant()) + ' · il y a ' + duree(msVide);
          el.footer.setAttribute('data-off', '1');
        } else {
          el.etat.textContent = 'relevé du ' + (court(S.maj) || maintenant());
          el.footer.setAttribute('data-off', '0');
        }
      } else {
        el.etat.textContent = 'hors ligne ' + (S.lu || court(S.maj) || '');
        el.footer.setAttribute('data-off', '1');
      }
      return;
    }
    if (S.frais) {
      var ms = anciennete(S.maj);
      if (ms !== null && ms > SEUIL_VIEUX) {
        el.etat.textContent = 'relevé du ' + (court(S.maj) || maintenant()) + ' · il y a ' + duree(ms);
        el.footer.setAttribute('data-off', '1');
      } else {
        el.etat.textContent = 'liste du ' + (court(S.maj) || maintenant());
        el.footer.setAttribute('data-off', '0');
      }
    } else {
      el.etat.textContent = 'hors ligne ' + (S.lu || court(S.maj) || '');
      el.footer.setAttribute('data-off', '1');
    }
  }

  // Les options entieres tiennent sur des lignes distinctes.
  function texteGeste(g) {
    g = g || 'rien de noté';
    var m = /^réponds\s*:\s*(.+)$/.exec(g);
    if (m) {
      var items = m[1].split(' · ');
      if (items.length > 1) return 'réponds :\n' + items.join('\n');
    }
    return g;
  }

  // Ajuste les tailles sans jamais descendre sous 10 px ; si le sujet
  // dépasse encore, il défile à la molette (voir defiler).
  function ajuster() {
    if (!el.corps || !el.titre || !el.texte) return;
    var corps = el.corps;
    var tailles = [12.5, 12, 11.5, 11, 10.5, 10];
    var titres = [16, 15, 14, 13, 12.5, 12];
    for (var i = 0; i < tailles.length; i++) {
      for (var j = 0; j < titres.length; j++) {
        el.titre.style.fontSize = titres[j] + 'px';
        el.texte.style.fontSize = tailles[i] + 'px';
        if (corps.scrollHeight <= corps.clientHeight) return;
      }
    }
    el.titre.style.fontSize = '12px';
    el.texte.style.fontSize = '10px';
  }

  // Fait défiler un sujet trop long ; renvoie true si la molette a défilé.
  function defiler(pas) {
    if (!el.corps) return false;
    var max = el.corps.scrollHeight - el.corps.clientHeight;
    if (max <= 1) return false;
    var avant = el.corps.scrollTop;
    var cran = Math.max(12, Math.round(el.corps.clientHeight * 0.5));
    if (pas > 0) {
      if (avant >= max - 1) return false;
      el.corps.scrollTop = Math.min(max, avant + cran);
      return true;
    }
    if (avant <= 0) return false;
    el.corps.scrollTop = Math.max(0, avant - cran);
    return true;
  }

  function render() {
    var v = vue();
    if (el.corps) el.corps.scrollTop = 0;

    if (!v.length) {
      var vide = S.recu && !S.liste.length;
      el.n.textContent = '--';
      el.tot.textContent = (S.recu || S.liste.length) ? '0' : '--';
      el.prog.style.width = '0%';
      el.titre.textContent = vide ? 'Rien à faire' : (S.liste.length ? 'rien dans ce filtre' : 'aucune liste');
      el.pt.setAttribute('data-toi', '0');
      el.qui.textContent = '';
      el.age.textContent = '';
      el.manque.textContent = vide
        ? 'aucun sujet ouvert'
        : (S.liste.length ? 'aucun sujet dans ce filtre' : 'la carte lit data.json');
      el.geste.textContent = vide
        ? 'relevé du ' + (court(S.maj) || maintenant())
        : (S.liste.length ? 'appuie sur le filtre en haut' : 'vérifie le réseau, puis rouvre');
      if (el.case) el.case.hidden = true;
      if (el.titre) el.titre.setAttribute('data-fait', '0');
      setEtat(vide ? 'pret' : 'vide');
      pied();
      ajuster();
      return;
    }

    if (S.i >= v.length) S.i = 0;
    if (S.i < 0) S.i = v.length - 1;

    var s = v[S.i];

    el.n.textContent = deux(S.i + 1);
    el.tot.textContent = String(v.length);
    el.prog.style.width = (100 * (S.i + 1) / v.length).toFixed(1) + '%';

    el.titre.textContent = s.titre || 'sujet sans titre';
    el.pt.setAttribute('data-toi', s.attente === 'jules' ? '1' : '0');
    el.qui.textContent = s.qui || (s.attente === 'jules' ? 'toi' : 'worker');
    el.age.textContent = s.age || '';
    el.manque.textContent = s.manque || 'rien de noté';
    el.geste.textContent = texteGeste(s.geste);
    if (el.case) el.case.hidden = false;
    majCase(s);

    setEtat('pret');
    pied();
    ajuster();
  }

  function go(pas) {
    var v = vue();
    if (!v.length) return;
    S.i = (S.i + pas + v.length) % v.length;
    render();
  }

  function basculer() {
    S.mode = S.mode === 'toi' ? 'tout' : 'toi';
    S.i = 0;
    el.filtre.setAttribute('data-on', S.mode);
    el.filtre.textContent = S.mode === 'toi' ? 'toi' : 'tout';
    ecrire(KEY_MODE, enc(S.mode));
    render();
  }

  // --- chargement ---------------------------------------------------------

  function cleSujet(s) {
    return (s && (s.id || s.titre)) ? String(s.id || s.titre) : '';
  }

  function estCoche(s) {
    var k = cleSujet(s);
    return !!(k && S.coches[k]);
  }

  function nombreCoches() {
    var n = 0;
    for (var k in S.coches) {
      if (Object.prototype.hasOwnProperty.call(S.coches, k) && S.coches[k]) n += 1;
    }
    return n;
  }

  function majCase(s) {
    var fait = estCoche(s);
    if (el.case) {
      el.case.setAttribute('aria-pressed', fait ? 'true' : 'false');
      el.case.setAttribute('aria-label', fait ? 'Décocher ce sujet' : 'Cocher ce sujet');
    }
    if (el.caseLib) el.caseLib.textContent = fait ? 'fait' : 'à faire';
    if (el.titre) el.titre.setAttribute('data-fait', fait ? '1' : '0');
  }

  function basculerCase() {
    var v = vue();
    if (!v.length) return;
    if (S.i >= v.length) S.i = 0;
    if (S.i < 0) S.i = v.length - 1;
    var s = v[S.i];
    var k = cleSujet(s);
    if (!k) return;
    if (S.coches[k]) delete S.coches[k];
    else S.coches[k] = true;
    ecrire(KEY_COCHES, enc(JSON.stringify(S.coches)));
    majCase(s);
  }

  function chargerCoches(brut) {
    var txt = dec(brut);
    if (!txt) return;
    try {
      var obj = JSON.parse(txt);
      if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
        for (var k in obj) {
          if (Object.prototype.hasOwnProperty.call(obj, k) && obj[k]) S.coches[k] = true;
        }
      }
    } catch (e) { /* stockage illisible : on repart a zero */ }
  }

  function appliquer(brut, frais, lu) {
    if (!brut || !Array.isArray(brut.sujets)) return false;
    S.liste = brut.sujets.map(nettoyer);
    S.maj = brut.maj || null;
    S.recu = true;
    S.frais = !!frais;
    if (!frais) S.lu = lu || brut.lu || court(brut.maj);
    render();
    return true;
  }

  // --- demarrage ----------------------------------------------------------

  function init() {
    el.ecran = $('ecran');
    el.n = $('n');
    el.tot = $('tot');
    el.prog = $('prog');
    el.filtre = $('filtre');
    el.corps = $('corps');
    el.titre = $('titre');
    el.texte = $('texte');
    el.pt = $('pt');
    el.qui = $('qui');
    el.age = $('age');
    el.manque = $('manque');
    el.geste = $('geste');
    el.case = $('case');
    el.caseLib = $('case-lib');
    el.etat = $('etat');
    el.footer = document.querySelector('footer');

    el.filtre.addEventListener('click', function (ev) {
      ev.stopPropagation();
      basculer();
    });

    // Appui sur la case : coche ou decoche le sujet affiche.
    el.case.addEventListener('click', function (ev) {
      ev.stopPropagation();
      if (R1Verrou.occupe()) return;
      basculerCase();
    });

    // Appui sur le corps : sujet suivant.
    el.ecran.addEventListener('click', function () {
      if (R1Verrou.occupe()) return;
      go(1);
    });

    // Molette : fait défiler un sujet long, sinon précédent / suivant.
    window.addEventListener('scrollUp', function () {
      if (R1Verrou.occupe()) return;
      if (defiler(-1)) return;
      go(-1);
    });
    window.addEventListener('scrollDown', function () {
      if (R1Verrou.occupe()) return;
      if (defiler(1)) return;
      go(1);
    });

    // Bouton lateral : coche ou decoche le sujet affiche (molette pour choisir).
    window.addEventListener('sideClick', function () {
      if (R1Verrou.occupe()) return;
      basculerCase();
    });

    // Clavier, pour essayer dans un navigateur de bureau.
    window.addEventListener('keydown', function (ev) {
      if (R1Verrou.occupe()) return;
      if (ev.key === 'ArrowDown' || ev.key === ' ' || ev.key === 'Spacebar') { ev.preventDefault(); if (!defiler(1)) go(1); }
      else if (ev.key === 'ArrowUp') { ev.preventDefault(); if (!defiler(-1)) go(-1); }
      else if (ev.key === 'f' || ev.key === 'F') { ev.preventDefault(); basculer(); }
      else if (ev.key === 'c' || ev.key === 'C') { ev.preventDefault(); basculerCase(); }
      else if (ev.key === 'r' || ev.key === 'R') { ev.preventDefault(); R1Verrou.recharger(); }
    });

    // Recharge la liste au retour au premier plan et toutes les 15 minutes.
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible') R1Verrou.recharger();
    });
    setInterval(function () { R1Verrou.recharger(); }, DELAI_RECHARGE);

    window.addEventListener('resize', ajuster);
    render();

    // Les cases cochees et le filtre choisi la fois derniere.
    lire(KEY_COCHES).then(function (brut) {
      chargerCoches(brut);
      render();
    }).catch(function () {});

    lire(KEY_MODE).then(function (brut) {
      var m = dec(brut);
      if (m === 'toi' || m === 'tout') {
        S.mode = m;
        el.filtre.setAttribute('data-on', m);
        el.filtre.textContent = m;
        render();
      }
    }).catch(function () {});

    R1Verrou.demarrer({
      prefixe: 'r1.todo',
      url: DATA_URL,
      valider: function (d) { return !!(d && Array.isArray(d.sujets)); },
      surDonnees: function (obj, infos) {
        appliquer(obj, infos.frais, infos.lu);
      }
    });
  }

  window.__carte = function () {
    var v = vue();
    return {
      version: VERSION,
      etat: S.etat,
      mode: S.mode,
      index: S.i,
      vus: v.length,
      total: S.liste.length,
      attend_jules: S.liste.filter(function (s) { return s.attente === 'jules'; }).length,
      frais: S.frais,
      sujet: v[S.i] || null,
      titre: el.titre ? el.titre.textContent : null,
      pied: el.etat ? el.etat.textContent : null,
      coche: v[S.i] ? estCoche(v[S.i]) : false,
      coches: nombreCoches()
    };
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
