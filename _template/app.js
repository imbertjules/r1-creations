(function () {
  'use strict';

  // Modele de creation r1 — 240 x 282.
  // Regles de forme des textes affiches ou lus : pas de apostrophe, pas de forme elidee
  // (l ecran, d un, qu il...) ; accents permis a l affichage.
  // Evenements r1 : scrollUp, scrollDown, sideClick, longPressStart, longPressEnd.
  // Le clavier reprend les memes gestes pour essayer dans un navigateur de bureau.
  //
  // A personnaliser : VERSION, PREFIXE, les textes, l URL de donnees, actionAppuiLong().

  var VERSION = '0.1.0';
  var PREFIXE = 'r1.mon-appli';
  var DATA_URL = 'data.json';
  var CLE_CACHE = PREFIXE + '.cache.v1';
  var CLE_POSITION = PREFIXE + '.pos.v1';
  var DELAI = 8000;
  var APPUI_LONG_MS = 650;

  var S = {
    items: [],
    i: 0,
    maj: null,
    lu: null,
    frais: false,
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
      if (window.creationStorage && window.creationStorage.plain) {
        return window.creationStorage.plain;
      }
    } catch (e) { /* repli */ }
    return null;
  }

  function enc(s) {
    try { return btoa(unescape(encodeURIComponent(s))); }
    catch (e) { return String(s); }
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
      try { return Promise.resolve(m.getItem(cle)); }
      catch (e) { /* repli */ }
    }
    try { return Promise.resolve(window.localStorage.getItem(cle)); }
    catch (e) { return Promise.resolve(null); }
  }

  function ecrire(cle, valeur) {
    var m = magasin();
    if (m) {
      try { m.setItem(cle, valeur); return; }
      catch (e) { /* repli */ }
    }
    try { window.localStorage.setItem(cle, valeur); }
    catch (e) { /* stockage indisponible : rien de plus */ }
  }

  // --- dates ---------------------------------------------------------------

  function deux(n) { return n < 10 ? '0' + n : String(n); }

  function court(iso) {
    if (!iso || typeof iso !== 'string') return '';
    var m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(iso);
    if (!m) return '';
    return m[3] + '/' + m[2] + ' ' + m[4] + ' h';
  }

  function maintenant() {
    var d = new Date();
    return deux(d.getDate()) + '/' + deux(d.getMonth() + 1) + ' ' +
      deux(d.getHours()) + ' h ' + deux(d.getMinutes());
  }

  // --- etat et rendu -------------------------------------------------------

  function setEtat(e) {
    S.etat = e;
    if (el.ecran) el.ecran.setAttribute('data-etat', e);
  }

  function nettoyer(item) {
    function t(v) { return (v === null || v === undefined) ? '' : String(v); }
    return { titre: t(item.titre), texte: t(item.texte) };
  }

  function appliquer(liste, maj, frais, lu) {
    if (!Array.isArray(liste) || !liste.length) return false;
    S.items = liste.map(nettoyer);
    S.maj = maj || null;
    S.frais = !!frais;
    S.lu = lu || null;
    if (S.i >= S.items.length) S.i = 0;
    if (S.i < 0) S.i = 0;
    render();
    return true;
  }

  function pied() {
    if (S.etat === 'chargement' && !S.items.length) {
      el.etat.textContent = 'lecture des données';
      return;
    }
    if (!S.items.length) {
      el.etat.textContent = 'aucune donnée';
      return;
    }
    if (S.frais) {
      el.etat.textContent = 'en ligne ' + (court(S.maj) || maintenant());
    } else {
      el.etat.textContent = 'hors ligne ' + (S.lu || court(S.maj) || '');
    }
  }

  function render() {
    if (el.version) el.version.textContent = 'v' + VERSION;
    if (!S.items.length) {
      el.prog.style.width = '0%';
      el.titre.textContent = 'Mon appli';
      el.pos.textContent = '--';
      el.message.textContent = S.etat === 'chargement' ? 'Lecture des données' : 'Aucune donnée';
      el.detail.textContent = S.etat === 'chargement'
        ? ''
        : 'Vérifie le réseau puis rouvre la création.';
      pied();
      return;
    }

    if (S.i >= S.items.length) S.i = 0;
    if (S.i < 0) S.i = S.items.length - 1;

    var it = S.items[S.i];
    el.titre.textContent = it.titre || 'Sans titre';
    el.pos.textContent = deux(S.i + 1) + '/' + deux(S.items.length);
    el.prog.style.width = (100 * (S.i + 1) / S.items.length).toFixed(1) + '%';
    el.message.textContent = it.titre || 'Sans titre';
    el.detail.textContent = it.texte || '';
    el.ecran.setAttribute('data-source', S.frais ? 'reseau' : 'cache');
    setEtat('pret');
    pied();
  }

  function go(pas) {
    if (!S.items.length) return;
    S.i = (S.i + pas + S.items.length) % S.items.length;
    ecrire(CLE_POSITION, String(S.i));
    render();
  }

  // --- appui long ----------------------------------------------------------
  // Remplace actionAppuiLong() pour donner un sens a un appui maintenu.

  function actionAppuiLong() {
    S.i = 0;
    ecrire(CLE_POSITION, '0');
    render();
  }

  function debutAppuiLong() {
    if (S.appuiLong) return;
    S.appuiLong = true;
    if (el.appuiLong) el.appuiLong.hidden = false;
    if (el.ecran) el.ecran.setAttribute('data-appui-long', '1');
  }

  function finAppuiLong(annuler) {
    if (!S.appuiLong) return;
    S.appuiLong = false;
    if (el.appuiLong) el.appuiLong.hidden = true;
    if (el.ecran) el.ecran.removeAttribute('data-appui-long');
    if (!annuler) actionAppuiLong();
  }

  // --- donnees -------------------------------------------------------------

  function enCache() {
    return lire(CLE_CACHE).then(function (brut) {
      var txt = dec(brut);
      if (!txt) return false;
      var obj = null;
      try { obj = JSON.parse(txt); } catch (e) { obj = null; }
      if (!obj) return false;
      return appliquer(obj.items, obj.maj, false, obj.lu);
    }).catch(function () { return false; });
  }

  function charger() {
    if (typeof window.fetch !== 'function') {
      return enCache().then(function (ok) {
        if (!ok) { setEtat('erreur'); render(); }
        return ok;
      });
    }

    var tueur = null;
    var options = { cache: 'no-store' };
    try {
      if (window.AbortController) {
        tueur = new AbortController();
        options.signal = tueur.signal;
      }
    } catch (e) { /* options simples */ }

    var stop = setTimeout(function () {
      if (tueur && tueur.abort) tueur.abort();
    }, DELAI);

    return window.fetch(DATA_URL + '?t=' + Date.now(), options).then(function (r) {
      if (!r.ok) throw new Error('http ' + r.status);
      return r.json();
    }).then(function (j) {
      clearTimeout(stop);
      if (!j || !Array.isArray(j.items) || !j.items.length) throw new Error('forme');
      appliquer(j.items, j.maj, true, null);
      ecrire(CLE_CACHE, enc(JSON.stringify({
        v: 1,
        maj: S.maj,
        lu: maintenant(),
        items: S.items
      })));
      return true;
    }).catch(function () {
      clearTimeout(stop);
      return enCache().then(function (ok) {
        if (!ok) {
          S.frais = false;
          setEtat('erreur');
          render();
        }
        return ok;
      });
    });
  }

  // --- assistant r1 (facultatif) ------------------------------------------
  // PluginMessageHandler envoie un texte a l assistant du r1 et renvoie sa reponse
  // par window.onPluginMessage. Hors du r1, la fonction refuse proprement.

  var attenteAssistant = null;

  function envoyerAssistant(texte, options) {
    options = options || {};
    if (typeof PluginMessageHandler === 'undefined') {
      return Promise.reject(new Error('pas de canal assistant'));
    }
    return new Promise(function (resolve, reject) {
      var delai = options.delai || 12000;
      var minuteur = setTimeout(function () {
        if (attenteAssistant === finir) attenteAssistant = null;
        reject(new Error('pas de réponse'));
      }, delai);
      function finir(data) {
        clearTimeout(minuteur);
        if (attenteAssistant === finir) attenteAssistant = null;
        var brut = data && (data.data !== undefined && data.data !== null && data.data !== '')
          ? data.data : (data && data.message);
        resolve(typeof brut === 'string' ? brut : (brut || ''));
      }
      attenteAssistant = finir;
      try {
        PluginMessageHandler.postMessage(JSON.stringify({
          message: String(texte),
          useLLM: options.useLLM !== false,
          wantsR1Response: options.wantsR1Response !== false,
          wantsJournalEntry: false
        }));
      } catch (e) {
        clearTimeout(minuteur);
        attenteAssistant = null;
        reject(e);
      }
    });
  }

  window.onPluginMessage = function (data) {
    if (attenteAssistant) attenteAssistant(data);
  };

  // --- demarrage -----------------------------------------------------------

  function init() {
    el.ecran = $('ecran');
    el.prog = $('prog');
    el.titre = $('titre');
    el.pos = $('pos');
    el.message = $('message');
    el.detail = $('detail');
    el.etat = $('etat');
    el.version = $('version');
    el.appuiLong = $('appui-long');

    // Molette.
    window.addEventListener('scrollUp', function () { go(-1); });
    window.addEventListener('scrollDown', function () { go(1); });

    // Bouton lateral.
    window.addEventListener('sideClick', function () { go(1); });

    // Appuis longs envoyes par le r1.
    window.addEventListener('longPressStart', debutAppuiLong);
    window.addEventListener('longPressEnd', function () { finAppuiLong(false); });

    // Repli tactile / souris pour un appui long (bureau et tests).
    function pointerDown(ev) {
      if (ev && ev.button !== undefined && ev.button !== 0) return;
      clearTimeout(minuteurLong);
      minuteurLong = setTimeout(function () {
        debutAppuiLong();
        ignorerClicJusqua = Date.now() + 400;
      }, APPUI_LONG_MS);
    }
    function pointerUp(annuler) {
      clearTimeout(minuteurLong);
      if (S.appuiLong) {
        ignorerClicJusqua = Date.now() + 400;
        finAppuiLong(!!annuler);
      }
    }
    document.addEventListener('pointerdown', pointerDown);
    document.addEventListener('pointerup', function () { pointerUp(false); });
    document.addEventListener('pointercancel', function () { pointerUp(true); });

    // Appui sur le corps : suivant.
    document.addEventListener('click', function () {
      if (Date.now() < ignorerClicJusqua) return;
      go(1);
    });

    // Clavier de bureau.
    window.addEventListener('keydown', function (ev) {
      var k = ev.key;
      if (k === 'ArrowDown' || k === 'ArrowRight' || k === ' ' || k === 'Spacebar' || k === 'Enter') {
        ev.preventDefault();
        go(1);
      } else if (k === 'ArrowUp' || k === 'ArrowLeft') {
        ev.preventDefault();
        go(-1);
      } else if (k === 'Home') {
        ev.preventDefault();
        S.i = 0;
        render();
      } else if (k === 'End') {
        ev.preventDefault();
        S.i = Math.max(0, S.items.length - 1);
        render();
      } else if (k === 'r' || k === 'R') {
        ev.preventDefault();
        charger();
      } else if (k === 'l' || k === 'L') {
        ev.preventDefault();
        debutAppuiLong();
        setTimeout(function () { finAppuiLong(false); }, 180);
      }
    });

    // Erreurs de script : etat lisible plutot que page figee.
    window.addEventListener('error', function () {
      if (!S.items.length) { setEtat('erreur'); render(); }
      else if (el.etat) el.etat.textContent = 'erreur';
    });
    window.addEventListener('unhandledrejection', function () {
      if (el.etat) el.etat.textContent = 'erreur';
    });

    setEtat('chargement');
    render();

    // Position enregistree, puis cache, puis reseau.
    lire(CLE_POSITION).then(function (v) {
      var n = parseInt(v, 10);
      if (!isNaN(n) && n >= 0) S.i = n;
      return enCache();
    }).then(function (ok) {
      if (ok) setEtat('pret');
      return charger();
    }).catch(function () {
      return charger();
    });
  }

  // Hooks utiles pour les essais locaux.
  window.__app = {
    dump: function () {
      return {
        version: VERSION, etat: S.etat, source: S.frais ? 'reseau' : 'cache',
        index: S.i, total: S.items.length, appuiLong: S.appuiLong,
        titre: el.titre ? el.titre.textContent : null,
        message: el.message ? el.message.textContent : null,
        detail: el.detail ? el.detail.textContent : null,
        pied: el.etat ? el.etat.textContent : null
      };
    },
    go: go,
    charger: charger,
    appuiLong: function () { debutAppuiLong(); finAppuiLong(false); }
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
