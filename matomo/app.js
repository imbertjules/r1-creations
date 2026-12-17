(function () {
  'use strict';

  // Carte « Matomo » : la fréquentation des sites suivis sur matomo.idfluent.com.
  // Premier écran : l'ensemble des sites ; ensuite, un écran par site.
  // data.json est une enveloppe AES-256-GCM écrite par outil/r1_matomo_rapport.py ;
  // verrou.js demande le code une fois et garde la clé dérivée, jamais le code.
  // Molette : écran précédent ou suivant. Appui sur le corps : suivant.
  // Bouton latéral : marque le site affiché comme vu (la molette choisit).
  // Appui long : retour à l'ensemble. Appui sur le nom de page : ensemble ou sites.

  var VERSION = '1.0.0';
  var PREFIXE = 'r1.matomo';
  var DATA_URL = 'data.json';
  var CLE_POSITION = PREFIXE + '.pos.v1';
  var CLE_COCHES = PREFIXE + '.coches.v1';
  var APPUI_LONG_MS = 650;
  var HAUTEUR_BARRE = 17;
  var JOURS = ['di', 'lu', 'ma', 'me', 'je', 've', 'sa'];
  var MOIS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août',
    'septembre', 'octobre', 'novembre', 'décembre'];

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

  function aujourdhui() { return isoLocal(new Date()); }

  function hier() {
    var d = new Date();
    return isoLocal(new Date(d.getFullYear(), d.getMonth(), d.getDate() - 1, 12));
  }

  function jourCourt(iso) {
    var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || '');
    return m ? m[3] + '/' + m[2] : '';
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
    if (m.jour === aujourdhui()) return 'à ' + m.heure;
    if (m.jour === hier()) return 'hier à ' + m.heure;
    return jourCourt(m.jour) + ' à ' + m.heure;
  }

  function sens(nouveau, ancien) {
    if (nouveau > ancien) return 'hausse';
    if (nouveau < ancien) return 'baisse';
    return null;
  }

  function ecart(nouveau, ancien) {
    if (!ancien) return '';
    var pct = Math.round(100 * (nouveau - ancien) / ancien);
    return ' · ' + (pct > 0 ? '+' : pct < 0 ? '−' : '') + nombre(Math.abs(pct)) + ' %';
  }

  // --- état ------------------------------------------------------------------

  function setEtat(e) {
    S.etat = e;
    if (el.ecran) el.ecran.setAttribute('data-etat', e);
  }

  function ecrans() { return S.data ? 1 + S.data.sites.length : 1; }

  function siteCourant() {
    return S.data && S.i > 0 ? S.data.sites[S.i - 1] || null : null;
  }

  function ancien() {
    if (!S.data) return false;
    var t = Date.parse(S.data.maj || '');
    if (isNaN(t)) return false;
    return Date.now() - t > (S.data.seuil_anciennete_min || 120) * 60000;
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

  // x.replis : compléments du plus complet au plus court ; on garde le premier qui tient
  // sur la ligne, pour ne jamais couper un chiffre.
  function lignes(liste) {
    el.lignes.textContent = '';
    liste.forEach(function (x) {
      var p = document.createElement('p');
      p.className = 'ligne';
      var lab = document.createElement('span');
      lab.className = 'lab';
      lab.textContent = x.lab;
      var val = document.createElement('span');
      val.className = 'val';
      if (x.sens) val.setAttribute('data-sens', x.sens);
      var chiffres = document.createElement('span');
      chiffres.className = 'chiffres';
      chiffres.textContent = x.val;
      val.appendChild(chiffres);
      var plus = document.createElement('span');
      plus.className = 'plus';
      val.appendChild(plus);
      p.appendChild(lab);
      p.appendChild(val);
      el.lignes.appendChild(p);
      var replis = x.replis || [];
      for (var k = 0; k < replis.length; k++) {
        plus.textContent = replis[k];
        if (val.scrollWidth <= val.clientWidth + 1) break;
      }
    });
  }

  function barres(serie) {
    el.barres.textContent = '';
    serie = Array.isArray(serie) ? serie : [];
    var max = 0;
    serie.forEach(function (x) { if (x.visites > max) max = x.visites; });
    serie.forEach(function (x, k) {
      var col = document.createElement('div');
      col.className = 'col';
      if (k === serie.length - 1) col.setAttribute('data-dernier', '1');
      var v = document.createElement('span');
      v.className = 'v';
      v.textContent = !x.visites ? '' :
        x.visites >= 10000 ? nombre(Math.round(x.visites / 1000)) + ' k' : nombre(x.visites);
      var b = document.createElement('i');
      b.className = 'b';
      b.style.height = (max ? Math.max(1, Math.round(HAUTEUR_BARRE * x.visites / max)) : 1) + 'px';
      if (!x.visites) b.setAttribute('data-zero', '1');
      var j = document.createElement('span');
      j.className = 'j';
      var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(x.date || '');
      j.textContent = m ? JOURS[new Date(+m[1], +m[2] - 1, +m[3], 12).getDay()] : '';
      col.appendChild(v);
      col.appendChild(b);
      col.appendChild(j);
      el.barres.appendChild(col);
    });
  }

  function chiffresDuJour(j) {
    el.grand.textContent = nombre(j.visites);
    el.unite.textContent = j.visites > 1 ? 'visites' : 'visite';
    el.sous.textContent = accord(j.visiteurs, 'visiteur', 'visiteurs') + ' · ' +
      accord(j.pages, 'page vue', 'pages vues');
  }

  function lignesCommunes(x) {
    // Hier, 7 derniers jours (comparés aux 7 d'avant) et mois en cours.
    var jours = S.data.jours || {};
    var direct = jours.jour === aujourdhui();
    var mois = parseInt(String(jours.jour || '').slice(5, 7), 10);
    return [
      { lab: direct ? 'hier' : jourCourt(jours.hier), val: accord(x.hier.visites, 'visite', 'visites') },
      {
        lab: '7 jours', val: accord(x.semaine.visites, 'visite', 'visites'),
        sens: sens(x.semaine.visites, x.avant.visites),
        replis: [' · avant ' + nombre(x.avant.visites), ecart(x.semaine.visites, x.avant.visites), '']
      },
      {
        lab: MOIS[mois - 1] || 'mois', val: accord(x.mois.visites, 'visite', 'visites'),
        replis: [' · ' + accord(x.mois.pages, 'page', 'pages'), '']
      }
    ];
  }

  function renderEnsemble() {
    var d = S.data;
    var direct = (d.jours || {}).jour === aujourdhui();
    el.chapeau.textContent = (direct ? "Aujourd'hui" : 'Le ' + jourCourt(d.jours.jour)) +
      ' · ' + accord(d.sites.length, 'site', 'sites');
    el.nom.hidden = true;
    el.nom.textContent = '';
    chiffresDuJour(d.totaux.jour);
    barres(d.totaux.serie);
    var l = lignesCommunes(d.totaux);
    var tete = null;
    d.sites.forEach(function (s) {
      if (s.jour.visites > 0 && (!tete || s.jour.visites > tete.jour.visites)) tete = s;
    });
    if (tete) l.push({ lab: 'en tête', val: tete.court || tete.nom, replis: [' · ' + nombre(tete.jour.visites), ''] });
    lignes(l);
  }

  function renderSite(s) {
    var d = S.data;
    var direct = (d.jours || {}).jour === aujourdhui();
    el.chapeau.textContent = (s.hote ? s.hote + ' · ' : '') +
      (direct ? "aujourd'hui" : 'le ' + jourCourt(d.jours.jour));
    el.nom.hidden = false;
    el.nom.textContent = s.court || s.nom || 'site ' + s.id;
    chiffresDuJour(s.jour);
    barres(s.serie);
    var l = lignesCommunes(s);
    if (s.derniere_visite) l.push({ lab: 'dernière visite', val: quand(s.derniere_visite) });
    lignes(l);
  }

  function render() {
    var n = ecrans();
    if (S.i >= n) S.i = 0;
    if (S.i < 0) S.i = n - 1;
    var site = siteCourant();
    el.ecran.setAttribute('data-vue', site ? 'site' : 'ensemble');
    el.page.textContent = site ? 'site' : 'ensemble';
    el.n.textContent = S.data ? String(S.i + 1) : '--';
    el.tot.textContent = S.data ? String(n) : '--';
    el.prog.style.width = S.data ? (100 * (S.i + 1) / n).toFixed(1) + '%' : '0%';
    el.ecran.setAttribute('data-source', S.data ? (S.frais ? 'reseau' : 'cache') : 'aucune');

    if (!S.data) {
      el.chapeau.textContent = '';
      el.nom.hidden = true;
      el.grand.textContent = '--';
      el.unite.textContent = 'visites';
      el.sous.textContent = S.etat === 'erreur' ? 'relevé illisible' : 'lecture du relevé';
      el.barres.textContent = '';
      el.lignes.textContent = '';
      majCase(null);
      pied();
      return;
    }
    if (site) renderSite(site);
    else renderEnsemble();
    majCase(site);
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
  // Une case par site ; la clé est l'adresse du site, donc elle survit à un
  // nouveau relevé. L'état ne quitte pas l'appareil et n'entre jamais dans data.json.

  function cleSite(s) {
    if (!s) return '';
    return 'site/' + (s.hote || s.id);
  }

  function estCoche(s) {
    var k = cleSite(s);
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
    var fait = !!s && estCoche(s);
    el.case.hidden = !s;
    el.case.setAttribute('aria-pressed', fait ? 'true' : 'false');
    el.case.setAttribute('aria-label', fait ? 'Ne plus marquer ce site' : 'Marquer ce site comme vu');
    el.caseLib.textContent = fait ? 'vu' : 'à voir';
    el.nom.setAttribute('data-fait', fait ? '1' : '0');
  }

  function basculerCase() {
    var s = siteCourant();
    var k = cleSite(s);
    if (!k) return;
    if (S.coches[k]) delete S.coches[k];
    else S.coches[k] = true;
    ecrire(CLE_COCHES, enc(JSON.stringify(S.coches)));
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
    return !!(d && d.v === 1 && d.totaux && d.totaux.jour && Array.isArray(d.sites) && d.sites.length);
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
    el.grand = $('grand');
    el.unite = $('unite');
    el.sous = $('sous');
    el.barres = $('barres');
    el.lignes = $('lignes');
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

    // Bouton latéral : marque le site affiché ; sur l'ensemble, il avance.
    window.addEventListener('sideClick', function () {
      if (R1Verrou.occupe()) return;
      if (siteCourant()) basculerCase();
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
    var noeuds = el.ecran.querySelectorAll('.chapeau, #nom, .sous, .val, #etat, .chiffre');
    for (var k = 0; k < noeuds.length; k++) {
      var x = noeuds[k];
      if (x.offsetParent !== null && x.scrollWidth > x.clientWidth + 1) out.push(x.textContent);
    }
    if (el.corps.scrollHeight > el.corps.clientHeight + 1) out.push('corps : ' + el.corps.scrollHeight + ' px');
    return out;
  }

  window.__carte = function () {
    var s = siteCourant();
    return {
      version: VERSION,
      etat: S.etat,
      vue: s ? 'site' : 'ensemble',
      index: S.i,
      total: ecrans(),
      frais: S.frais,
      chapeau: el.chapeau.textContent,
      nom: s ? el.nom.textContent : null,
      grand: el.grand.textContent + ' ' + el.unite.textContent,
      sous: el.sous.textContent,
      lignes: Array.prototype.map.call(el.lignes.children, function (p) {
        return p.children[0].textContent + ' : ' + p.children[1].textContent;
      }),
      barres: Array.prototype.map.call(el.barres.children, function (c) {
        return c.children[2].textContent + ' ' + (c.children[0].textContent || '0');
      }),
      pied: el.etat.textContent,
      piedAccent: el.footer.getAttribute('data-off') === '1',
      coche: s ? estCoche(s) : false,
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
