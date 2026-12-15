(function () {
  'use strict';

  // Carte "ventes" : les chiffres de vente de Jules, un ecran a la fois.
  // Page 1 : les totaux d un coup. Page 2 : par source puis par produit.
  // Page 3 : ou j en suis. Les chiffres viennent de data.json, publie a cote.
  // Molette et bouton lateral : element suivant ou precedent.
  // Appui sur le nom de page en haut : change de page.
  // Cache : le dernier releve connu est garde dans creationStorage.

  var DATA_URL = 'data.json';
  var KEY_CACHE = 'r1.ventes.cache.v1';
  var TIMEOUT = 8000;
  var PAGES = ['totaux', 'détail', 'où on en est'];

  var S = {
    page: 1,
    idx: 0,
    data: null,
    detail: [],
    frais: false,
    lu: null,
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
    try { window.localStorage.setItem(cle, valeur); } catch (e) { /* rien */ }
  }

  // --- mise en forme ------------------------------------------------------

  function deux(n) { return n < 10 ? '0' + n : String(n); }

  function euro(x) {
    if (x === null || x === undefined || isNaN(x)) return '--';
    var s = (Math.round(x * 100) / 100).toFixed(2).replace('.', ',');
    return s;
  }

  function compte(n) { return n === 1 ? '1 vente' : n + ' ventes'; }

  function part(x, total) {
    if (!total || x === null || x === undefined) return '';
    return Math.round(100 * x / total) + ' % du net';
  }

  function court(iso) {
    if (!iso || typeof iso !== 'string') return '';
    var m = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?/.exec(iso);
    if (!m) return '';
    if (m[4]) return m[3] + '/' + m[2] + ' ' + m[4] + ' h';
    return m[3] + '/' + m[2];
  }

  function maintenant() {
    var d = new Date();
    return deux(d.getDate()) + '/' + deux(d.getMonth() + 1) + ' ' + deux(d.getHours()) + ' h';
  }

  function joursEntre(de, a) {
    if (!de || !a) return null;
    var d1 = Date.parse(de + 'T00:00:00');
    var d2 = Date.parse(a + 'T00:00:00');
    if (isNaN(d1) || isNaN(d2)) return null;
    return Math.round((d2 - d1) / 86400000);
  }

  // --- etat ---------------------------------------------------------------

  function setEtat(e) {
    S.etat = e;
    el.ecran.setAttribute('data-etat', e);
  }

  function releveAncien() {
    if (!S.data || !S.data.periode) return false;
    var fin = Date.parse(S.data.periode.fin + 'T00:00:00');
    if (isNaN(fin)) return false;
    return Math.round((Date.now() - fin) / 86400000) > 2;
  }

  function detailConstruit(d) {
    var out = [];
    (d.sources || []).forEach(function (s) {
      out.push({
        genre: 'source',
        nom: s.nom,
        ventes: s.ventes,
        net: s.net,
        note: s.etat === 'lu' ? 'lu dans le relevé' : 'non lu'
      });
    });
    (d.non_lues || []).forEach(function (s) {
      out.push({ genre: 'source', nom: s.nom, ventes: null, net: null, note: s.raison || 'non lu' });
    });
    (d.produits || []).forEach(function (p) {
      out.push({ genre: 'produit', nom: p.nom, ventes: p.ventes, net: p.net, note: p.source || 'Garmin' });
    });
    return out;
  }

  function pied() {
    if (!S.data) {
      el.etat.textContent = S.etat === 'chargement' ? 'lecture du relevé' : 'aucun relevé';
      el.footer.setAttribute('data-off', S.etat === 'chargement' ? '0' : '1');
      return;
    }
    var quand = court((S.data.releve || {}).recu) || court((S.data.releve || {}).date) || (S.lu || '');
    var texte = 'relevé ' + quand;
    if (!S.frais) texte = 'hors ligne · ' + texte;
    else if (releveAncien()) texte = 'ancien · ' + texte;
    el.etat.textContent = texte;
    el.footer.setAttribute('data-off', (S.frais && !releveAncien()) ? '0' : '1');
  }

  function afficherPage() {
    var vues = document.querySelectorAll('.vue');
    for (var i = 0; i < vues.length; i++) {
      vues[i].className = 'vue' + (Number(vues[i].getAttribute('data-vue')) === S.page ? ' on' : '');
    }
    el.page.setAttribute('data-page', String(S.page));
    el.page.textContent = PAGES[S.page - 1];
  }

  function renderTotaux() {
    var d = S.data;
    var t = d.totaux || {};
    var p = d.periode || {};
    el.net.textContent = euro(t.net);
    el.compte.textContent = compte(t.ventes || 0) + ' · ' + (t.retours || 0) + ' retours';
    el.periode.textContent = court(p.debut) + ' au ' + court(p.fin);
    var annonces = p.jours || ((joursEntre(p.debut, p.fin) || 0) + 1);
    var couverts = p.jours_couverts || ((joursEntre(p.premier, p.dernier) || 0) + 1);
    el.jours.textContent = annonces + ' annoncés · ventes ' + couverts + ' j';
    el.retours.textContent = (t.retours || 0) === 1 ? '1 signalé' : (t.retours || 0) + ' signalés';
    var srcs = [];
    (d.sources || []).forEach(function (s) { srcs.push(s.nom + ' lu'); });
    el.sources.textContent = srcs.length ? srcs.join(' · ') : '--';

    var a = [];
    (d.alertes || []).forEach(function (x) { if (!/non lu$/.test(x)) a.push(x); });
    if (releveAncien()) a.push('relevé ancien');
    if (!S.frais) a.push('hors ligne');
    if ((d.non_lues || []).length) a.push((d.non_lues[0].nom || 'source') + ' non lu');
    if (a.length) {
      el.alerte.hidden = false;
      el.alerte.textContent = a.join(' · ');
    } else {
      el.alerte.hidden = true;
    }
  }

  function renderDetail() {
    var n = S.detail.length;
    if (!n) {
      el.genre.textContent = 'détail';
      el.nom.textContent = 'aucun détail';
      el.dVentes.textContent = '--';
      el.dNet.textContent = '--';
      el.dNote.textContent = 'le relevé ne donne pas le détail';
      return;
    }
    if (S.idx >= n) S.idx = 0;
    if (S.idx < 0) S.idx = n - 1;
    var it = S.detail[S.idx];
    el.genre.textContent = it.genre === 'source' ? 'par source' : 'par produit';
    el.nom.textContent = it.nom || 'sans nom';
    var tot = (S.data && S.data.totaux) ? S.data.totaux.net : null;
    el.dVentes.textContent = it.ventes === null || it.ventes === undefined ? 'non lu' : compte(it.ventes);
    el.dNet.textContent = it.net === null || it.net === undefined ? '--' : euro(it.net) + ' euro';
    var morceaux = [];
    if (it.net !== null && it.net !== undefined && part(it.net, tot)) morceaux.push(part(it.net, tot));
    if (it.ventes !== null && it.ventes !== undefined && S.data && S.data.totaux && S.data.totaux.ventes) {
      morceaux.push(it.ventes + ' sur ' + S.data.totaux.ventes + ' ventes');
    }
    if (it.note) morceaux.push(it.note);
    if (n > 1) morceaux.push(deux(S.idx + 1) + ' sur ' + n);
    el.dNote.textContent = morceaux.join(' · ');
  }

  function renderOu() {
    var d = S.data;
    var o = d.ou || {};
    var mois = o.mois || {};
    var annee = o.annee || {};
    var tn = o.tendance || {};

    el.oMois.textContent = (mois.libelle || '--') + ' · ' + (mois.ventes || 0) + ' v · ' + euro(mois.net) + ' euro';
    el.oAnnee.textContent = (annee.libelle || '--') + ' · ' + (annee.ventes || 0) + ' v · ' + euro(annee.net) + ' euro';
    el.oSource.textContent = o.meilleure_source || '--';
    el.oAvant.textContent = tn.ventes === null || tn.ventes === undefined
      ? 'pas de données'
      : tn.ventes + ' v · ' + euro(tn.net) + ' euro';

    var r = d.retours || [];
    if (!r.length) {
      el.oRetours.textContent = 'aucun';
      el.oDetail.hidden = true;
    } else {
      var total = r.reduce(function (a, x) { return a + (x.n || 0); }, 0);
      el.oRetours.textContent = total === 1 ? '1 signalé' : total + ' signalés';
      el.oDetail.hidden = false;
      el.oDetail.textContent = r.map(function (x) { return x.n + ' x ' + (x.nom || ''); }).join(' · ');
    }
  }

  function render() {
    afficherPage();
    if (!S.data) {
      el.n.textContent = String(S.page);
      el.tot.textContent = '3';
      el.prog.style.width = (100 * S.page / 3).toFixed(1) + '%';
      pied();
      return;
    }
    renderTotaux();
    renderDetail();
    renderOu();

    el.n.textContent = S.page === 2 && S.detail.length ? deux(S.idx + 1) : String(S.page);
    el.tot.textContent = S.page === 2 && S.detail.length ? String(S.detail.length) : '3';
    el.prog.style.width = (100 * S.page / 3).toFixed(1) + '%';
    setEtat('pret');
    pied();
  }

  // --- navigation ---------------------------------------------------------

  function suivant() {
    if (S.page === 2 && S.idx < S.detail.length - 1) {
      S.idx++;
      render();
      return;
    }
    S.page = S.page === 3 ? 1 : S.page + 1;
    S.idx = 0;
    render();
  }

  function precedent() {
    if (S.page === 2 && S.idx > 0) {
      S.idx--;
      render();
      return;
    }
    S.page = S.page === 1 ? 3 : S.page - 1;
    S.idx = 0;
    render();
  }

  function tournerPage() {
    S.page = S.page === 3 ? 1 : S.page + 1;
    S.idx = 0;
    render();
  }

  // --- chargement ---------------------------------------------------------

  function appliquer(d, frais) {
    if (!d || !d.totaux || d.totaux.ventes === undefined) return false;
    S.data = d;
    S.detail = detailConstruit(d);
    S.frais = !!frais;
    if (!frais) S.lu = court(d.maj);
    render();
    return true;
  }

  function enCache() {
    lire(KEY_CACHE).then(function (brut) {
      var txt = dec(brut);
      if (!txt) { render(); return; }
      var obj = null;
      try { obj = JSON.parse(txt); } catch (e) { obj = null; }
      if (!obj || !obj.data) { render(); return; }
      if (!appliquer(obj.data, false)) render();
    }).catch(function () { render(); });
  }

  function charger() {
    var tueur = null;
    var options = { cache: 'no-store' };

    if (!window.fetch) { setEtat('vide'); render(); return; }
    try {
      if (window.AbortController) {
        tueur = new AbortController();
        options.signal = tueur.signal;
      }
    } catch (e) { /* options simples */ }

    var stop = setTimeout(function () { if (tueur && tueur.abort) tueur.abort(); }, TIMEOUT);

    window.fetch(DATA_URL + '?t=' + Date.now(), options).then(function (r) {
      if (!r.ok) throw new Error('http ' + r.status);
      return r.json();
    }).then(function (j) {
      clearTimeout(stop);
      if (!appliquer(j, true)) throw new Error('forme');
      ecrire(KEY_CACHE, enc(JSON.stringify({ v: 1, lu: maintenant(), data: j })));
    }).catch(function () {
      clearTimeout(stop);
      S.frais = false;
      render();
    });
  }

  // --- demarrage ----------------------------------------------------------

  function init() {
    el.ecran = $('ecran');
    el.page = $('page');
    el.n = $('n');
    el.tot = $('tot');
    el.prog = $('prog');
    el.net = $('net-v');
    el.compte = $('compte');
    el.periode = $('periode');
    el.jours = $('jours');
    el.retours = $('retours');
    el.sources = $('sources');
    el.alerte = $('alerte');
    el.genre = $('d-genre');
    el.nom = $('d-nom');
    el.dVentes = $('d-ventes');
    el.dNet = $('d-net');
    el.dNote = $('d-note');
    el.oMois = $('o-mois');
    el.oAnnee = $('o-annee');
    el.oSource = $('o-source');
    el.oAvant = $('o-avant');
    el.oRetours = $('o-retours');
    el.oDetail = $('o-detail-retours');
    el.etat = $('etat');
    el.footer = document.querySelector('footer');

    el.page.addEventListener('click', function (ev) {
      ev.stopPropagation();
      tournerPage();
    });

    el.ecran.addEventListener('click', function () { suivant(); });

    window.addEventListener('scrollUp', function () { precedent(); });
    window.addEventListener('scrollDown', function () { suivant(); });
    window.addEventListener('sideClick', function () { suivant(); });

    window.addEventListener('keydown', function (ev) {
      if (ev.key === 'ArrowDown' || ev.key === ' ' || ev.key === 'Spacebar') { ev.preventDefault(); suivant(); }
      else if (ev.key === 'ArrowUp') { ev.preventDefault(); precedent(); }
      else if (ev.key === 'p' || ev.key === 'P') { ev.preventDefault(); tournerPage(); }
    });

    render();
    enCache();
    charger();
  }

  window.__carte = function () {
    return {
      etat: S.etat,
      page: S.page,
      index: S.idx,
      detail: S.detail.length,
      frais: S.frais,
      net: S.data ? S.data.totaux.net : null,
      ventes: S.data ? S.data.totaux.ventes : null,
      periode: S.data ? S.data.periode : null,
      pied: el.etat ? el.etat.textContent : null,
      alerte: el.alerte && !el.alerte.hidden ? el.alerte.textContent : null
    };
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
