(function () {
  'use strict';

  // Carte « Sentry » : les projets suivis dans Sentry (organisation jular, de.sentry.io).
  // Premier écran : l'ensemble ; ensuite, un écran par projet, les plus préoccupants d'abord.
  // data.json est une enveloppe AES-256-GCM écrite par outil/r1_sentry_rapport.py ;
  // verrou.js demande le code une fois et garde la clé dérivée, jamais le code.
  // Les comptes d'erreurs ne s'affichent que si le relevé a pu les lire (erreurs_lues).
  // Molette : écran précédent ou suivant. Appui sur le corps : suivant.
  // Bouton latéral : marque le projet affiché comme vu (la molette choisit).
  // Appui long : retour à l'ensemble. Appui sur le nom de page : ensemble ou projets.

  var VERSION = '1.0.0';
  var PREFIXE = 'r1.sentry';
  var DATA_URL = 'data.json';
  var CLE_POSITION = PREFIXE + '.pos.v1';
  var CLE_COCHES = PREFIXE + '.coches.v1';
  var APPUI_LONG_MS = 650;
  var LECTURES = {
    deploiement: 'déploiement',
    build: "build de l'application",
    ios: 'compilation iOS',
    autre: 'autre lecture'
  };

  var S = {
    data: null,
    i: 0,
    coches: {},
    frais: false,
    lu: null,
    etat: 'chargement',
    appuiLong: false
  };
  var el = {};
  var minuteurLong = null;
  var ignorerClicJusqua = 0;

  function $(id) { return document.getElementById(id); }

  // --- stockage : creationStorage, repli localStorage ---------------------

  function magasin() {
    try {
      if (window.creationStorage && window.creationStorage.plain) return window.creationStorage.plain;
    } catch (e) { /* repli */ }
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
      try { return Promise.resolve(m.getItem(cle)); } catch (e) { /* repli */ }
    }
    try { return Promise.resolve(window.localStorage.getItem(cle)); }
    catch (e) { return Promise.resolve(null); }
  }

  function ecrire(cle, valeur) {
    var m = magasin();
    if (m) {
      try { m.setItem(cle, valeur); return; } catch (e) { /* repli */ }
    }
    try { window.localStorage.setItem(cle, valeur); } catch (e) { /* stockage indisponible */ }
  }

  // --- mise en forme -------------------------------------------------------

  function deux(n) { return n < 10 ? '0' + n : String(n); }

  function nombre(n) {
    if (n === null || n === undefined || isNaN(n)) return '--';
    return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, '\u202f');
  }

  function accord(n, un, plusieurs) {
    return nombre(n) + ' ' + (Math.abs(n) > 1 ? plusieurs : un);
  }

  function isoLocal(d) {
    return d.getFullYear() + '-' + deux(d.getMonth() + 1) + '-' + deux(d.getDate());
  }

  function jourCourt(iso) {
    var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || '');
    return m ? m[3] + '/' + m[2] : '';
  }

  function jourLong(iso) {
    var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || '');
    return m ? m[3] + '/' + m[2] + '/' + m[1] : '';
  }

  function moment(iso) {
    // Date et heure d'un horodatage ISO, à l'heure de l'appareil.
    var t = Date.parse(iso || '');
    if (isNaN(t)) return null;
    var d = new Date(t);
    return { jour: isoLocal(d), heure: d.getHours() + ' h ' + deux(d.getMinutes()) };
  }

  function quand(iso) {
    var m = moment(iso);
    if (!m) return '';
    var d = new Date();
    if (m.jour === isoLocal(d)) return "aujourd'hui à " + m.heure;
    if (m.jour === isoLocal(new Date(d.getFullYear(), d.getMonth(), d.getDate() - 1, 12))) {
      return 'hier à ' + m.heure;
    }
    return jourCourt(m.jour) + ' à ' + m.heure;
  }

  // --- état ------------------------------------------------------------------

  function setEtat(e) {
    S.etat = e;
    if (el.ecran) el.ecran.setAttribute('data-etat', e);
  }

  function ecrans() { return S.data ? 1 + S.data.projets.length : 1; }

  function projetCourant() {
    return S.data && S.i > 0 ? S.data.projets[S.i - 1] || null : null;
  }

  function ancien() {
    if (!S.data) return false;
    var t = Date.parse(S.data.maj || '');
    if (isNaN(t)) return false;
    return Date.now() - t > (S.data.seuil_anciennete_min || 180) * 60000;
  }

  function pied() {
    if (!S.data) {
      el.etat.textContent = S.etat === 'erreur' ? 'aucun relevé' : 'lecture du relevé';
      el.footer.setAttribute('data-off', S.etat === 'erreur' ? '1' : '0');
      return;
    }
    var m = moment(S.data.maj);
    var texte = 'relevé ' + (m ? jourCourt(m.jour) + ' ' + m.heure : '');
    if (!S.frais) texte = 'hors ligne · ' + texte;
    else if (ancien()) texte = 'ancien · ' + texte;
    el.etat.textContent = texte;
    el.footer.setAttribute('data-off', S.frais && !ancien() ? '0' : '1');
  }

  // --- rendu -----------------------------------------------------------------

  function noeud(balise, classe, texte) {
    var n = document.createElement(balise);
    if (classe) n.className = classe;
    if (texte !== undefined) n.textContent = texte;
    return n;
  }

  // Blocs sous la règle : {t: 'ligne' | 'liste' | 'titre' | 'note' | 'regle' | 'grand', ...}
  // b.replis : compléments d'une ligne, du plus complet au plus court ; on garde le
  // premier qui tient, pour ne jamais couper un chiffre.
  function blocs(liste) {
    el.blocs.textContent = '';
    liste.forEach(function (b) {
      var n;
      if (b.t === 'ligne' || b.t === 'liste') {
        n = noeud('p', b.t === 'liste' ? 'ligne liste' : 'ligne');
        n.appendChild(noeud('span', 'lab', b.lab));
        var val = noeud('span', 'val');
        if (b.s) val.setAttribute('data-s', b.s);
        val.appendChild(noeud('span', 'chiffres', b.val));
        var plus = noeud('span', 'plus');
        val.appendChild(plus);
        n.appendChild(val);
        el.blocs.appendChild(n);
        var replis = b.replis || [];
        for (var k = 0; k < replis.length; k++) {
          plus.textContent = replis[k];
          if (val.scrollWidth <= val.clientWidth + 1) break;
        }
        return;
      } else if (b.t === 'grand') {
        n = noeud('div', 'chiffre');
        if (b.s) n.setAttribute('data-s', b.s);
        n.appendChild(noeud('span', 'grand', b.val));
        n.appendChild(noeud('span', 'unite', b.unite));
      } else if (b.t === 'regle') {
        n = noeud('div', 'regle');
      } else if (b.t === 'titre') {
        n = noeud('div', 'titre', b.texte);
      } else {
        n = noeud('p', b.longue ? 'note longue' : 'note', b.texte);
      }
      el.blocs.appendChild(n);
    });
  }

  function statut(texte, s) {
    el.statut.textContent = texte;
    el.statut.setAttribute('data-s', s || 'aucun');
  }

  function lignesLectures(t) {
    var out = [];
    ['deploiement', 'build', 'ios', 'autre'].forEach(function (k) {
      var n = (t.lectures || {})[k];
      if (n) out.push({ t: 'liste', lab: LECTURES[k], val: accord(n, 'projet', 'projets') });
    });
    return out;
  }

  function renderEnsemble() {
    var d = S.data;
    var t = d.totaux;
    el.chapeau.textContent = [d.organisation, d.hote].filter(Boolean).join(' · ');
    el.nom.hidden = true;
    el.nom.textContent = '';
    el.chiffre.hidden = false;
    el.grand.textContent = nombre(t.projets);
    el.unite.textContent = t.projets > 1 ? 'projets suivis' : 'projet suivi';
    if (t.refusees) {
      statut(accord(t.refusees, 'clé refusée', 'clés refusées') + ' par Sentry', 'alerte');
    } else if (t.actives === t.projets) {
      statut(accord(t.actives, 'clé de collecte active', 'clés de collecte actives'), 'ok');
    } else {
      statut(accord(t.actives, 'clé active', 'clés actives') + ' sur ' + nombre(t.projets), 'aucun');
    }

    var l = [];
    if (d.erreurs_lues) {
      l.push({
        t: 'ligne', lab: 'non résolues', val: accord(t.non_resolues, 'erreur', 'erreurs'),
        s: t.non_resolues ? 'alerte' : 'ok', replis: [' · 14 j', '']
      });
      l.push({ t: 'ligne', lab: 'reçues 24 h', val: accord(t.recues_24h, 'erreur', 'erreurs') });
      l.push({ t: 'ligne', lab: 'projets touchés', val: nombre(t.touches), replis: [' sur ' + nombre(t.projets), ''] });
      l.push({ t: 'regle' });
      l = l.concat(lignesLectures(t));
    } else {
      l.push({ t: 'titre', texte: 'DSN lu par' });
      l = l.concat(lignesLectures(t));
      var dates = {};
      d.projets.forEach(function (p) { if (p.cree) dates[p.cree] = true; });
      var liste = Object.keys(dates).sort();
      if (liste.length) {
        l.push({ t: 'regle' });
        l.push(liste.length === 1
          ? { t: 'ligne', lab: 'créés le', val: jourLong(liste[0]) }
          : { t: 'ligne', lab: 'créés', val: 'du ' + jourCourt(liste[0]) + ' au ' + jourLong(liste[liste.length - 1]) });
      }
    }
    blocs(l);
  }

  function renderProjet(p) {
    el.chapeau.textContent = p.slug;
    el.nom.hidden = false;
    el.nom.textContent = p.nom || p.slug;
    el.chiffre.hidden = true;
    if (p.cle === 'active') statut('clé de collecte active', 'ok');
    else if (p.cle === 'refusee') statut('clé refusée par Sentry', 'alerte');
    else if (p.cle === 'absente') statut('aucun DSN lisible au coffre', 'alerte');
    else statut('clé non vérifiée', 'aucun');

    var l = [];
    var e = p.erreurs;
    if (p.cle === 'refusee') l.push({ t: 'note', texte: 'Sentry ne reçoit pas les erreurs envoyées avec cette clé.' });
    if (S.data.erreurs_lues && e) {
      l.push({
        t: 'grand', val: nombre(e.non_resolues),
        s: e.non_resolues ? 'alerte' : (p.cle === 'active' ? 'ok' : null),
        unite: e.non_resolues > 1 ? 'erreurs non résolues' : 'erreur non résolue'
      });
      l.push({ t: 'ligne', lab: 'reçues 24 h', val: accord(e.recues_24h, 'erreur', 'erreurs') });
      if (e.derniere) {
        l.push({
          t: 'ligne', lab: 'dernière', val: quand(e.derniere.vue),
          replis: e.derniere.niveau ? [' · ' + e.derniere.niveau, ''] : []
        });
        if (e.derniere.titre) l.push({ t: 'note', texte: e.derniere.titre, longue: p.cle !== 'refusee' });
      }
    } else {
      if (p.lu_par) l.push({ t: 'note', texte: 'DSN lu par ' + p.lu_par + '.' });
      if (p.cree) l.push({ t: 'ligne', lab: 'créé le', val: jourLong(p.cree) });
    }
    blocs(l);
  }

  function render() {
    var n = ecrans();
    if (S.i >= n) S.i = 0;
    if (S.i < 0) S.i = n - 1;
    var p = projetCourant();
    el.ecran.setAttribute('data-vue', p ? 'projet' : 'ensemble');
    el.page.textContent = p ? 'projet' : 'ensemble';
    el.n.textContent = S.data ? String(S.i + 1) : '--';
    el.tot.textContent = S.data ? String(n) : '--';
    el.prog.style.width = S.data ? (100 * (S.i + 1) / n).toFixed(1) + '%' : '0%';
    el.ecran.setAttribute('data-source', S.data ? (S.frais ? 'reseau' : 'cache') : 'aucune');

    if (!S.data) {
      el.chapeau.textContent = '';
      el.nom.hidden = true;
      el.chiffre.hidden = false;
      el.grand.textContent = '--';
      el.unite.textContent = 'projets suivis';
      statut(S.etat === 'erreur' ? 'relevé illisible' : 'lecture du relevé', 'aucun');
      el.blocs.textContent = '';
      majCase(null);
      pied();
      return;
    }
    if (p) renderProjet(p);
    else renderEnsemble();
    majCase(p);
    setEtat('pret');
    pied();
  }

  // --- navigation ------------------------------------------------------------

  function aller(i) {
    var n = ecrans();
    S.i = ((i % n) + n) % n;
    ecrire(CLE_POSITION, String(S.i));
    render();
  }

  function go(pas) {
    if (!S.data) return;
    aller(S.i + pas);
  }

  function tournerPage() {
    if (!S.data) return;
    aller(S.i === 0 ? 1 : 0);
  }

  // --- cases cochées (gardées localement) ------------------------------------
  // Une case par projet ; la clé est l'identifiant Sentry du projet, donc elle
  // survit à un nouveau relevé. L'état ne quitte pas l'appareil et n'entre
  // jamais dans data.json.

  function cleProjet(p) {
    return p && p.slug ? 'projet/' + p.slug : '';
  }

  function estCoche(p) {
    var k = cleProjet(p);
    return !!(k && S.coches[k]);
  }

  function nombreCoches() {
    var n = 0;
    for (var k in S.coches) {
      if (Object.prototype.hasOwnProperty.call(S.coches, k) && S.coches[k]) n += 1;
    }
    return n;
  }

  function majCase(p) {
    var fait = !!p && estCoche(p);
    el.case.hidden = !p;
    el.case.setAttribute('aria-pressed', fait ? 'true' : 'false');
    el.case.setAttribute('aria-label', fait ? 'Ne plus marquer ce projet' : 'Marquer ce projet comme vu');
    el.caseLib.textContent = fait ? 'vu' : 'à voir';
    el.nom.setAttribute('data-fait', fait ? '1' : '0');
  }

  function basculerCase() {
    var p = projetCourant();
    var k = cleProjet(p);
    if (!k) return;
    if (S.coches[k]) delete S.coches[k];
    else S.coches[k] = true;
    ecrire(CLE_COCHES, enc(JSON.stringify(S.coches)));
    majCase(p);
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
    } catch (e) { /* stockage illisible : on repart à zéro */ }
  }

  // --- appui long : retour à l'ensemble --------------------------------------

  function debutAppuiLong() {
    if (S.appuiLong) return;
    S.appuiLong = true;
    el.appuiLong.hidden = false;
    el.ecran.setAttribute('data-appui-long', '1');
  }

  function finAppuiLong(annuler) {
    if (!S.appuiLong) return;
    S.appuiLong = false;
    el.appuiLong.hidden = true;
    el.ecran.removeAttribute('data-appui-long');
    if (!annuler && S.data) aller(0);
  }

  // --- données ---------------------------------------------------------------

  function valide(d) {
    return !!(d && d.v === 1 && d.totaux && Array.isArray(d.projets) && d.projets.length);
  }

  function appliquer(d, frais, lu) {
    if (!valide(d)) {
      setEtat('erreur');
      render();
      return false;
    }
    S.data = d;
    S.frais = !!frais;
    S.lu = lu || null;
    render();
    return true;
  }

  // --- démarrage ---------------------------------------------------------------

  function init() {
    el.ecran = $('ecran');
    el.prog = $('prog');
    el.page = $('page');
    el.case = $('case');
    el.caseLib = $('case-lib');
    el.n = $('n');
    el.tot = $('tot');
    el.corps = $('corps');
    el.chapeau = $('chapeau');
    el.nom = $('nom');
    el.chiffre = $('chiffre');
    el.grand = $('grand');
    el.unite = $('unite');
    el.statut = $('statut');
    el.blocs = $('blocs');
    el.etat = $('etat');
    el.footer = document.querySelector('footer');
    el.appuiLong = $('appui-long');
    $('version').textContent = 'v' + VERSION;

    el.page.addEventListener('click', function (ev) {
      ev.stopPropagation();
      if (R1Verrou.occupe()) return;
      tournerPage();
    });

    el.case.addEventListener('click', function (ev) {
      ev.stopPropagation();
      if (R1Verrou.occupe()) return;
      basculerCase();
    });

    window.addEventListener('scrollUp', function () {
      if (R1Verrou.occupe()) return;
      go(-1);
    });
    window.addEventListener('scrollDown', function () {
      if (R1Verrou.occupe()) return;
      go(1);
    });

    // Bouton latéral : marque le projet affiché ; sur l'ensemble, il avance.
    window.addEventListener('sideClick', function () {
      if (R1Verrou.occupe()) return;
      if (projetCourant()) basculerCase();
      else go(1);
    });

    window.addEventListener('longPressStart', function () {
      if (R1Verrou.occupe()) return;
      debutAppuiLong();
    });
    window.addEventListener('longPressEnd', function () { finAppuiLong(false); });

    // Repli tactile ou souris pour l'appui long (bureau et essais).
    document.addEventListener('pointerdown', function (ev) {
      if (R1Verrou.occupe()) return;
      if (ev && ev.button !== undefined && ev.button !== 0) return;
      clearTimeout(minuteurLong);
      minuteurLong = setTimeout(function () {
        debutAppuiLong();
        ignorerClicJusqua = Date.now() + 400;
      }, APPUI_LONG_MS);
    });
    function relacher(annuler) {
      clearTimeout(minuteurLong);
      if (S.appuiLong) {
        ignorerClicJusqua = Date.now() + 400;
        finAppuiLong(annuler);
      }
    }
    document.addEventListener('pointerup', function () { relacher(false); });
    document.addEventListener('pointercancel', function () { relacher(true); });

    document.addEventListener('click', function () {
      if (R1Verrou.occupe()) return;
      if (Date.now() < ignorerClicJusqua) return;
      go(1);
    });

    window.addEventListener('keydown', function (ev) {
      if (R1Verrou.occupe()) return;
      var k = ev.key;
      if (k === 'ArrowDown' || k === 'ArrowRight' || k === ' ' || k === 'Spacebar' || k === 'Enter') {
        ev.preventDefault(); go(1);
      } else if (k === 'ArrowUp' || k === 'ArrowLeft') {
        ev.preventDefault(); go(-1);
      } else if (k === 'Home') {
        ev.preventDefault(); if (S.data) aller(0);
      } else if (k === 'End') {
        ev.preventDefault(); if (S.data) aller(ecrans() - 1);
      } else if (k === 'p' || k === 'P') {
        ev.preventDefault(); tournerPage();
      } else if (k === 'c' || k === 'C') {
        ev.preventDefault(); basculerCase();
      } else if (k === 'r' || k === 'R') {
        ev.preventDefault(); R1Verrou.recharger();
      } else if (k === 'l' || k === 'L') {
        ev.preventDefault();
        debutAppuiLong();
        setTimeout(function () { finAppuiLong(false); }, 180);
      }
    });

    // Erreurs de script : état lisible plutôt que page figée.
    window.addEventListener('error', function () {
      if (R1Verrou.occupe()) return;
      if (!S.data) { setEtat('erreur'); render(); }
      else el.etat.textContent = 'erreur';
    });
    window.addEventListener('unhandledrejection', function () {
      if (R1Verrou.occupe()) return;
      el.etat.textContent = 'erreur';
    });

    // L'âge du relevé avance même sans nouvelle donnée.
    setInterval(function () { if (S.data) pied(); }, 60000);

    setEtat('chargement');
    render();

    var pCoches = lire(CLE_COCHES).then(chargerCoches).catch(function () {});
    lire(CLE_POSITION).then(function (v) {
      var n = parseInt(v, 10);
      if (!isNaN(n) && n >= 0) S.i = n;
    }).catch(function () {}).then(function () {
      return pCoches;
    }).then(function () {
      R1Verrou.demarrer({
        prefixe: PREFIXE,
        url: DATA_URL,
        valider: valide,
        surDonnees: function (obj, infos) { appliquer(obj, infos.frais, infos.lu); }
      });
    });
  }

  // Lecture de l'état pour les essais locaux.
  function tronques() {
    var out = [];
    var noeuds = el.ecran.querySelectorAll('.chapeau, .statut, .val, .lab, #etat, .chiffre');
    for (var k = 0; k < noeuds.length; k++) {
      var x = noeuds[k];
      if (x.offsetParent !== null && x.scrollWidth > x.clientWidth + 1) out.push(x.textContent);
    }
    var hauts = el.ecran.querySelectorAll('#nom, .note');
    for (var j = 0; j < hauts.length; j++) {
      var h = hauts[j];
      if (h.offsetParent !== null && h.scrollHeight > h.clientHeight + 1) out.push(h.textContent);
    }
    if (el.corps.scrollHeight > el.corps.clientHeight + 1) out.push('corps : ' + el.corps.scrollHeight + ' px');
    return out;
  }

  window.__carte = function () {
    var p = projetCourant();
    return {
      version: VERSION,
      etat: S.etat,
      vue: p ? 'projet' : 'ensemble',
      index: S.i,
      total: ecrans(),
      frais: S.frais,
      erreursLues: S.data ? !!S.data.erreurs_lues : null,
      chapeau: el.chapeau.textContent,
      nom: p ? el.nom.textContent : null,
      grand: el.chiffre.hidden ? null : el.grand.textContent + ' ' + el.unite.textContent,
      statut: el.statut.textContent,
      statutTon: el.statut.getAttribute('data-s'),
      blocs: Array.prototype.map.call(el.blocs.children, function (b) { return b.textContent; }),
      pied: el.etat.textContent,
      piedAccent: el.footer.getAttribute('data-off') === '1',
      coche: p ? estCoche(p) : false,
      coches: nombreCoches(),
      case: { hidden: !!el.case.hidden, pressed: el.case.getAttribute('aria-pressed'), libelle: el.caseLib.textContent },
      tronques: tronques()
    };
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
