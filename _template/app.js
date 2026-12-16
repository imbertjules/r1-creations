(function () {
  'use strict';

  // Modele de creation r1 — 240 x 282, protegee par code par defaut.
  // Regles de forme des textes affiches ou lus : pas de apostrophe, pas de forme elidee
  // (l ecran, d un, qu il...) ; accents permis a l affichage.
  // Evenements r1 : scrollUp, scrollDown, sideClick, longPressStart, longPressEnd.
  // Le clavier reprend les memes gestes pour essayer dans un navigateur de bureau.
  //
  // Donnees : data.json est une enveloppe AES-256-GCM (outils/chiffrement.py pour l ecrire,
  // chiffrement.js + verrou.js pour la lire). Le code est demande une fois sur l ecran de
  // verrou ; la cle derivee est gardee dans creationStorage (secure puis plain). Le code
  // lui-meme n'est jamais stocke ni ecrit dans le depot.
  //
  // A personnaliser : VERSION, PREFIXE, les textes, l URL de donnees, actionAppuiLong().

  var VERSION = '0.3.0';
  var PREFIXE = 'r1.mon-appli';
  var DATA_URL = 'data.json';
  var CLE_POSITION = PREFIXE + '.pos.v1';
  var CLE_COCHES = PREFIXE + '.coches.v1';
  var APPUI_LONG_MS = 650;

  var S = {
    items: [],
    i: 0,
    coches: {},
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
      majCase(null);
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
    majCase(it);
    setEtat('pret');
    pied();
  }

  function go(pas) {
    if (!S.items.length) return;
    S.i = (S.i + pas + S.items.length) % S.items.length;
    ecrire(CLE_POSITION, String(S.i));
    render();
  }

  // --- cases cochées (gardées localement) ---------------------------------
  // Une case par écran ; la clé est le titre, donc elle survit à un nouveau
  // data.json. L'état ne quitte pas l'appareil et n'est jamais écrit dans
  // data.json.

  function cleItem(it) {
    if (!it) return '';
    if (it.titre) return it.titre;
    return S.i >= 0 ? '#' + S.i : '';
  }

  function estCoche(it) {
    var k = cleItem(it);
    return !!(k && S.coches[k]);
  }

  function nombreCoches() {
    var n = 0;
    for (var k in S.coches) {
      if (Object.prototype.hasOwnProperty.call(S.coches, k) && S.coches[k]) n += 1;
    }
    return n;
  }

  function majCase(it) {
    var fait = !!it && estCoche(it);
    if (el.case) {
      el.case.hidden = !it;
      el.case.setAttribute('aria-pressed', fait ? 'true' : 'false');
      el.case.setAttribute('aria-label', fait ? 'Décocher cet écran' : 'Cocher cet écran');
    }
    if (el.caseLib) el.caseLib.textContent = fait ? 'fait' : 'à faire';
    if (el.message) el.message.setAttribute('data-fait', fait ? '1' : '0');
    if (el.titre) el.titre.setAttribute('data-fait', fait ? '1' : '0');
  }

  function basculerCase() {
    var it = S.items[S.i];
    var k = cleItem(it);
    if (!k) return;
    if (S.coches[k]) delete S.coches[k];
    else S.coches[k] = true;
    ecrire(CLE_COCHES, enc(JSON.stringify(S.coches)));
    majCase(it);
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
    el.case = $('case');
    el.caseLib = $('case-lib');

    // Appui sur la case : coche ou décoche l'écran affiché.
    if (el.case) el.case.addEventListener('click', function (ev) {
      ev.stopPropagation();
      if (R1Verrou.occupe()) return;
      basculerCase();
    });

    // Molette.
    window.addEventListener('scrollUp', function () {
      if (R1Verrou.occupe()) return;
      go(-1);
    });
    window.addEventListener('scrollDown', function () {
      if (R1Verrou.occupe()) return;
      go(1);
    });

    // Bouton latéral : coche ou décoche l'écran affiché (la molette choisit).
    window.addEventListener('sideClick', function () {
      if (R1Verrou.occupe()) return;
      if (S.items.length) basculerCase();
      else go(1);
    });

    // Appuis longs envoyes par le r1.
    window.addEventListener('longPressStart', function () {
      if (R1Verrou.occupe()) return;
      debutAppuiLong();
    });
    window.addEventListener('longPressEnd', function () { finAppuiLong(false); });

    // Repli tactile / souris pour un appui long (bureau et tests).
    function pointerDown(ev) {
      if (R1Verrou.occupe()) return;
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
      if (R1Verrou.occupe()) return;
      if (Date.now() < ignorerClicJusqua) return;
      go(1);
    });

    // Clavier de bureau.
    window.addEventListener('keydown', function (ev) {
      if (R1Verrou.occupe()) return;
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
        R1Verrou.recharger();
      } else if (k === 'c' || k === 'C') {
        ev.preventDefault();
        basculerCase();
      } else if (k === 'l' || k === 'L') {
        ev.preventDefault();
        debutAppuiLong();
        setTimeout(function () { finAppuiLong(false); }, 180);
      }
    });

    // Erreurs de script : etat lisible plutot que page figee.
    window.addEventListener('error', function () {
      if (R1Verrou.occupe()) return;
      if (!S.items.length) { setEtat('erreur'); render(); }
      else if (el.etat) el.etat.textContent = 'erreur';
    });
    window.addEventListener('unhandledrejection', function () {
      if (R1Verrou.occupe()) return;
      if (el.etat) el.etat.textContent = 'erreur';
    });

    setEtat('chargement');
    render();

    // Position et cases enregistrées, puis code et données chiffrées.
    var pCoches = lire(CLE_COCHES).then(function (brut) {
      chargerCoches(brut);
    }).catch(function () {});

    lire(CLE_POSITION).then(function (v) {
      var n = parseInt(v, 10);
      if (!isNaN(n) && n >= 0) S.i = n;
    }).catch(function () {}).then(function () {
      return pCoches;
    }).then(function () {
      render();
      R1Verrou.demarrer({
        prefixe: PREFIXE,
        url: DATA_URL,
        valider: function (j) { return !!(j && Array.isArray(j.items) && j.items.length); },
        surDonnees: function (obj, infos) {
          if (!appliquer(obj.items, obj.maj, infos.frais, infos.lu)) {
            setEtat('erreur');
            render();
          }
        }
      });
    });
  }

  // Hooks utiles pour les essais locaux.
  window.__app = {
    dump: function () {
      var it = S.items[S.i] || null;
      return {
        version: VERSION, etat: S.etat, source: S.frais ? 'reseau' : 'cache',
        index: S.i, total: S.items.length, appuiLong: S.appuiLong,
        titre: el.titre ? el.titre.textContent : null,
        message: el.message ? el.message.textContent : null,
        detail: el.detail ? el.detail.textContent : null,
        pied: el.etat ? el.etat.textContent : null,
        coche: it ? estCoche(it) : false,
        coches: nombreCoches(),
        case: el.case ? {
          hidden: !!el.case.hidden,
          pressed: el.case.getAttribute('aria-pressed'),
          libelle: el.caseLib ? el.caseLib.textContent : null
        } : null
      };
    },
    go: go,
    charger: function () { return R1Verrou.recharger(); },
    appuiLong: function () { debutAppuiLong(); finAppuiLong(false); }
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
