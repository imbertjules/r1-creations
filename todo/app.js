(function () {
  'use strict';

  // Carte "en cours" : un sujet ouvert a la fois.
  // La liste vient de data.json, publie a cote de cette page.
  // Molette : precedent / suivant. Appui lateral ou appui sur le corps : suivant.
  // Le filtre bascule entre ce qui attend toi et tout.
  // Cache : la derniere liste connue est gardee dans creationStorage.

  var DATA_URL = 'data.json';
  var KEY_CACHE = 'r1.todo.cache.v1';
  var KEY_MODE = 'r1.todo.mode.v1';
  var TIMEOUT = 8000;

  var S = {
    liste: [],
    mode: 'toi',
    i: 0,
    maj: null,
    lu: null,
    frais: false,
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
      el.etat.textContent = 'aucune liste';
      el.footer.setAttribute('data-off', '1');
      return;
    }
    if (S.frais) {
      el.etat.textContent = 'liste du ' + (court(S.maj) || maintenant());
      el.footer.setAttribute('data-off', '0');
    } else {
      el.etat.textContent = 'hors ligne ' + (S.lu || court(S.maj) || '');
      el.footer.setAttribute('data-off', '1');
    }
  }

  function render() {
    var v = vue();

    if (!v.length) {
      el.n.textContent = '--';
      el.tot.textContent = S.liste.length ? '0' : '--';
      el.prog.style.width = '0%';
      el.titre.textContent = S.liste.length ? 'rien dans ce filtre' : 'aucune liste';
      el.pt.setAttribute('data-toi', '0');
      el.qui.textContent = '';
      el.age.textContent = '';
      el.manque.textContent = S.liste.length
        ? 'aucun sujet dans ce filtre'
        : 'la carte lit data.json';
      el.geste.textContent = S.liste.length
        ? 'appuie sur le filtre en haut'
        : 'verifie le reseau, puis rouvre';
      setEtat('vide');
      pied();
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
    el.manque.textContent = s.manque || 'rien de note';
    el.geste.textContent = s.geste || 'rien de note';

    setEtat('pret');
    pied();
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

  function appliquer(brut, frais) {
    if (!brut || !brut.sujets || !brut.sujets.length) return false;
    S.liste = brut.sujets.map(nettoyer);
    S.maj = brut.maj || null;
    S.frais = !!frais;
    if (!frais) S.lu = brut.lu || court(brut.maj);
    render();
    return true;
  }

  function enCache() {
    lire(KEY_CACHE).then(function (brut) {
      var txt = dec(brut);
      if (!txt) { render(); return; }
      var obj = null;
      try { obj = JSON.parse(txt); } catch (e) { obj = null; }
      if (!obj) { render(); return; }
      if (!appliquer(obj, false)) render();
    }).catch(function () { render(); });
  }

  function charger() {
    var tueur = null;
    var minuteur = null;
    var options = { cache: 'no-store' };

    if (window.fetch) {
      try {
        if (window.AbortController) {
          tueur = new AbortController();
          options.signal = tueur.signal;
        } else {
          minuteur = setTimeout(function () { tueur = { abort: function () {} }; }, TIMEOUT);
        }
      } catch (e) { /* options simples */ }
    }

    if (!window.fetch) {
      setEtat('vide');
      pied();
      return;
    }

    var stop = setTimeout(function () { if (tueur && tueur.abort) tueur.abort(); }, TIMEOUT);

    window.fetch(DATA_URL + '?t=' + Date.now(), options).then(function (r) {
      if (!r.ok) throw new Error('http ' + r.status);
      return r.json();
    }).then(function (j) {
      clearTimeout(stop);
      if (minuteur) clearTimeout(minuteur);
      if (!appliquer(j, true)) throw new Error('forme');
      ecrire(KEY_CACHE, enc(JSON.stringify({
        v: 1,
        maj: S.maj,
        lu: maintenant(),
        sujets: j.sujets
      })));
    }).catch(function () {
      clearTimeout(stop);
      if (minuteur) clearTimeout(minuteur);
      // On garde la liste en cache, avec sa date, plutot que rien.
      S.frais = false;
      render();
    });
  }

  // --- demarrage ----------------------------------------------------------

  function init() {
    el.ecran = $('ecran');
    el.n = $('n');
    el.tot = $('tot');
    el.prog = $('prog');
    el.filtre = $('filtre');
    el.titre = $('titre');
    el.pt = $('pt');
    el.qui = $('qui');
    el.age = $('age');
    el.manque = $('manque');
    el.geste = $('geste');
    el.etat = $('etat');
    el.footer = document.querySelector('footer');

    el.filtre.addEventListener('click', function (ev) {
      ev.stopPropagation();
      basculer();
    });

    // Appui sur le corps : sujet suivant.
    el.ecran.addEventListener('click', function () { go(1); });

    // Molette.
    window.addEventListener('scrollUp', function () { go(-1); });
    window.addEventListener('scrollDown', function () { go(1); });

    // Bouton lateral.
    window.addEventListener('sideClick', function () { go(1); });

    // Clavier, pour essayer dans un navigateur de bureau.
    window.addEventListener('keydown', function (ev) {
      if (ev.key === 'ArrowDown' || ev.key === ' ' || ev.key === 'Spacebar') { ev.preventDefault(); go(1); }
      else if (ev.key === 'ArrowUp') { ev.preventDefault(); go(-1); }
      else if (ev.key === 'f' || ev.key === 'F') { ev.preventDefault(); basculer(); }
    });

    render();

    // Le filtre choisi la fois derniere, puis le cache, puis le reseau.
    lire(KEY_MODE).then(function (brut) {
      var m = dec(brut);
      if (m === 'toi' || m === 'tout') {
        S.mode = m;
        el.filtre.setAttribute('data-on', m);
        el.filtre.textContent = m;
        render();
      }
      enCache();
    }).catch(function () { enCache(); });

    charger();
  }

  window.__carte = function () {
    var v = vue();
    return {
      etat: S.etat,
      mode: S.mode,
      index: S.i,
      vus: v.length,
      total: S.liste.length,
      attend_jules: S.liste.filter(function (s) { return s.attente === 'jules'; }).length,
      frais: S.frais,
      sujet: v[S.i] || null,
      titre: el.titre ? el.titre.textContent : null,
      pied: el.etat ? el.etat.textContent : null
    };
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
