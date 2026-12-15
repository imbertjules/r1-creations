/* verrou.js — écran de code et clé mémorisée pour une carte r1 protégée.
 *
 * Démarre avec R1Verrou.demarrer({prefixe, titre, surDonnees, valider}).
 * - lit l'enveloppe chiffrée data.json (repli : dernière enveloppe gardée dans creationStorage) ;
 * - demande le code au clavier à l'écran (tactile, molette + bouton latéral, clavier de bureau) ;
 * - déchiffre avec R1Chiffrement (WebCrypto ou repli JavaScript pur) ;
 * - garde la clé dérivée (pas le code) dans creationStorage.secure si présent, sinon .plain ;
 * - ne garde en cache que l'enveloppe chiffrée, jamais les données en clair.
 */
(function (global) {
  'use strict';

  var TOUCHES = ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'eff', '0', 'ok'];
  var DELAI = 8000;
  var LONGUEUR_MAX = 12;
  var LONGUEUR_MIN = 4;

  var opts = null;
  var ste = {
    ouvert: false,
    etat: 'attente',
    saisie: '',
    essais: 0,
    focus: 0,
    env: null,
    frais: false,
    lu: null,
    cleB64: null,
    envoi: false,
    donnees: null
  };
  var el = {};
  var bloqueJusqua = 0;

  function $(id) { return document.getElementById(id); }

  // --- stockage ------------------------------------------------------------

  function plainMagasin() {
    try {
      if (global.creationStorage && global.creationStorage.plain) return global.creationStorage.plain;
    } catch (e) { /* repli */ }
    return null;
  }

  function secureMagasin() {
    try {
      if (global.creationStorage && global.creationStorage.secure) return global.creationStorage.secure;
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

  function lireStore(m, cle) {
    if (!m) return Promise.resolve(null);
    try { return Promise.resolve(m.getItem(cle)).catch(function () { return null; }); }
    catch (e) { return Promise.resolve(null); }
  }

  function lireCleStockee() {
    var p = Promise.resolve(null);
    var ms = secureMagasin();
    if (ms) {
      p = p.then(function (v) { return v !== null && v !== undefined ? v : lireStore(ms, opts.prefixe + '.cle.v1'); });
    }
    return p.then(function (v) {
      if (v !== null && v !== undefined) return v;
      var mp = plainMagasin();
      if (mp) return lireStore(mp, opts.prefixe + '.cle.v1');
      return null;
    }).then(function (v) {
      if (v !== null && v !== undefined) return v;
      try { return global.localStorage.getItem(opts.prefixe + '.cle.v1'); }
      catch (e) { return null; }
    });
  }

  function ecrireCleStockee(valeur) {
    var ms = secureMagasin();
    var ecrit = false;
    function suite() {
      if (ecrit) return true;
      var mp = plainMagasin();
      if (mp) {
        try { mp.setItem(opts.prefixe + '.cle.v1', valeur); ecrit = true; return true; }
        catch (e) { /* repli localStorage */ }
      }
      try { global.localStorage.setItem(opts.prefixe + '.cle.v1', valeur); return true; }
      catch (e) { return false; }
    }
    if (ms) {
      try {
        return Promise.resolve(ms.setItem(opts.prefixe + '.cle.v1', valeur))
          .then(function () { ecrit = true; return true; })
          .catch(function () { return suite(); });
      } catch (e) { /* repli */ }
    }
    return Promise.resolve(suite());
  }

  function oublierCleStockee() {
    var cle = opts.prefixe + '.cle.v1';
    ste.cleB64 = null;
    [secureMagasin(), plainMagasin()].forEach(function (m) {
      if (!m) return;
      try { Promise.resolve(m.removeItem(cle)).catch(function () {}); } catch (e) { /* rien */ }
    });
    try { global.localStorage.removeItem(cle); } catch (e) { /* rien */ }
  }

  function effacerAncienCacheClair() {
    var cle = opts.prefixe + '.cache.v1';
    var m = plainMagasin();
    if (m) {
      try { Promise.resolve(m.removeItem(cle)).catch(function () {}); } catch (e) { /* rien */ }
    }
    try { global.localStorage.removeItem(cle); } catch (e) { /* rien */ }
  }

  function lireCacheEnv() {
    var cle = opts.prefixe + '.env.v1';
    var p = plainMagasin() ? lireStore(plainMagasin(), cle) : Promise.resolve(null);
    return p.then(function (brut) {
      if (brut === null || brut === undefined) {
        try { brut = global.localStorage.getItem(cle); } catch (e) { brut = null; }
      }
      var txt = dec(brut);
      if (!txt) return null;
      try {
        var obj = JSON.parse(txt);
        if (obj && obj.env && obj.env.v === 2 && obj.env.chiffre === 'AES-256-GCM') return obj;
      } catch (e) { /* illisible */ }
      return null;
    }).catch(function () { return null; });
  }

  function ecrireCacheEnv(env) {
    var cle = opts.prefixe + '.env.v1';
    var valeur = enc(JSON.stringify({ v: 1, recu: maintenant(), env: env }));
    var m = plainMagasin();
    if (m) {
      try { Promise.resolve(m.setItem(cle, valeur)).catch(function () {}); return; } catch (e) { /* repli */ }
    }
    try { global.localStorage.setItem(cle, valeur); } catch (e) { /* rien */ }
  }

  // --- dates ---------------------------------------------------------------

  function deux(n) { return n < 10 ? '0' + n : String(n); }

  function maintenant() {
    var d = new Date();
    return deux(d.getDate()) + '/' + deux(d.getMonth() + 1) + ' ' +
      deux(d.getHours()) + ' h ' + deux(d.getMinutes());
  }

  // --- interface -----------------------------------------------------------

  function construire() {
    if ($('verrou')) { el.racine = $('verrou'); }
    else {
      var r = document.createElement('div');
      r.id = 'verrou';
      r.setAttribute('role', 'dialog');
      r.setAttribute('aria-label', 'Code requis');
      r.setAttribute('data-etat', 'chargement');
      r.innerHTML =
        '<div id="verrou-haut">' +
          '<div id="verrou-consigne">Code requis</div>' +
          '<div id="verrou-points" aria-live="polite"></div>' +
          '<div id="verrou-message"></div>' +
        '</div>' +
        '<div id="verrou-clavier">' +
          TOUCHES.map(function (t) {
            var lib = t === 'eff' ? 'eff.' : (t === 'ok' ? 'OK' : t);
            return '<button type="button" class="verrou-touche' +
              (t === 'ok' ? ' ok' : '') + (t === 'eff' ? ' eff' : '') +
              '" data-touche="' + t + '">' + lib + '</button>';
          }).join('') +
        '</div>' +
        '<div id="verrou-aide">molette : choisir · bouton latéral : valider</div>';
      document.body.appendChild(r);
      el.racine = r;
    }
    el.consigne = $('verrou-consigne');
    el.points = $('verrou-points');
    el.message = $('verrou-message');
    el.clavier = $('verrou-clavier');
    el.aide = $('verrou-aide');

    el.clavier.addEventListener('click', function (ev) {
      ev.stopPropagation();
      var b = ev.target && ev.target.closest ? ev.target.closest('button[data-touche]') : null;
      if (!b) return;
      appuyer(b.getAttribute('data-touche'));
    });
    el.racine.addEventListener('click', function (ev) {
      ev.stopPropagation();
      if (ste.etat === 'erreur') recharger();
    });
    el.racine.addEventListener('pointerdown', function (ev) { ev.stopPropagation(); });

    global.addEventListener('scrollUp', function () {
      if (!occupe()) return;
      if (ste.etat === 'code') deplacer(-1);
    });
    global.addEventListener('scrollDown', function () {
      if (!occupe()) return;
      if (ste.etat === 'code') deplacer(1);
    });
    global.addEventListener('sideClick', function () {
      if (!occupe()) return;
      if (ste.etat === 'code') appuyer(TOUCHES[ste.focus]);
      else if (ste.etat === 'erreur') recharger();
    });
    global.addEventListener('keydown', function (ev) {
      if (!occupe()) return;
      var k = ev.key;
      if (ste.etat === 'code') {
        if (/^[0-9]$/.test(k)) { ev.preventDefault(); ev.stopImmediatePropagation(); appuyer(k); }
        else if (k === 'Backspace' || k === 'Delete') { ev.preventDefault(); ev.stopImmediatePropagation(); appuyer('eff'); }
        else if (k === 'Enter' || k === ' ' || k === 'Spacebar') { ev.preventDefault(); ev.stopImmediatePropagation(); appuyer('ok'); }
        else if (k === 'ArrowUp') { ev.preventDefault(); ev.stopImmediatePropagation(); deplacer(-3); }
        else if (k === 'ArrowDown') { ev.preventDefault(); ev.stopImmediatePropagation(); deplacer(3); }
        else if (k === 'ArrowLeft') { ev.preventDefault(); ev.stopImmediatePropagation(); deplacer(-1); }
        else if (k === 'ArrowRight' || k === 'Tab') { ev.preventDefault(); ev.stopImmediatePropagation(); deplacer(1); }
      } else if (ste.etat === 'erreur' && (k === 'Enter' || k === ' ' || k === 'r' || k === 'R')) {
        ev.preventDefault(); ev.stopImmediatePropagation(); recharger();
      }
    }, true);
  }

  function dessiner() {
    if (!el.racine) return;
    el.racine.setAttribute('data-etat', ste.etat);
    if (ste.ouvert) { el.racine.hidden = true; return; }
    el.racine.hidden = false;

    var n = ste.saisie.length;
    var slots = Math.max(10, n);
    var pts = '';
    for (var i = 0; i < slots; i++) pts += i < n ? '●' : '○';
    el.points.textContent = pts;

    if (ste.etat === 'code' || ste.etat === 'calcul') {
      el.consigne.textContent = 'Code requis';
      el.clavier.hidden = false;
      el.aide.hidden = false;
    } else {
      el.clavier.hidden = true;
      el.aide.hidden = true;
      if (ste.etat === 'erreur') el.consigne.textContent = 'Données indisponibles';
      else el.consigne.textContent = 'Ouverture…';
    }

    if (ste.etat === 'calcul') el.message.textContent = 'Vérification…';
    else if (ste.etat === 'erreur') el.message.textContent = 'Réessaie dans un instant.';
    else if (ste.etat === 'code' && !ste.messageTexte) el.message.textContent = '';
    else if (ste.etat === 'code') el.message.textContent = ste.messageTexte || '';

    var boutons = el.clavier ? el.clavier.querySelectorAll('button[data-touche]') : [];
    for (var j = 0; j < boutons.length; j++) {
      boutons[j].className = 'verrou-touche' +
        (TOUCHES[j] === 'ok' ? ' ok' : '') + (TOUCHES[j] === 'eff' ? ' eff' : '') +
        (j === ste.focus && ste.etat === 'code' ? ' survol' : '');
    }
  }

  function deplacer(pas) {
    if (ste.etat !== 'code') return;
    ste.focus = (ste.focus + pas + TOUCHES.length) % TOUCHES.length;
    dessiner();
  }

  function appuyer(touche) {
    if (ste.etat !== 'code' || ste.envoi) return;
    if (Date.now() < bloqueJusqua) return;
    if (touche === 'ok') { soumettre(); return; }
    if (touche === 'eff') {
      ste.saisie = ste.saisie.slice(0, -1);
      ste.messageTexte = '';
      dessiner();
      return;
    }
    if (/^[0-9]$/.test(touche) && ste.saisie.length < LONGUEUR_MAX) {
      ste.saisie += touche;
      ste.messageTexte = '';
      dessiner();
    }
  }

  // --- enveloppe et ouverture ----------------------------------------------

  function chargerEnv() {
    if (typeof global.fetch !== 'function') {
      return lireCacheEnv().then(function (c) {
        if (!c) return false;
        ste.env = c.env; ste.frais = false; ste.lu = c.recu || '';
        return true;
      });
    }
    var tueur = null;
    var options = { cache: 'no-store' };
    try {
      if (global.AbortController) {
        tueur = new AbortController();
        options.signal = tueur.signal;
      }
    } catch (e) { /* options simples */ }
    var stop = setTimeout(function () { if (tueur && tueur.abort) tueur.abort(); }, DELAI);
    var url = (opts.url || 'data.json') + '?t=' + Date.now();
    return global.fetch(url, options).then(function (r) {
      if (!r.ok) throw new Error('http ' + r.status);
      return r.json();
    }).then(function (env) {
      clearTimeout(stop);
      if (!env || env.v !== 2 || env.chiffre !== 'AES-256-GCM') throw new Error('forme');
      ste.env = env;
      ste.frais = true;
      ste.lu = null;
      ecrireCacheEnv(env);
      return true;
    }).catch(function () {
      clearTimeout(stop);
      return lireCacheEnv().then(function (c) {
        if (!c) return false;
        ste.env = c.env; ste.frais = false; ste.lu = c.recu || '';
        return true;
      });
    });
  }

  function appliquerOctets(octets, cleB64) {
    var txt = global.R1Chiffrement.utf8Decode(octets);
    var obj = JSON.parse(txt);
    if (opts.valider && !opts.valider(obj)) throw new Error('forme');
    ste.donnees = obj;
    ste.cleB64 = cleB64;
    ste.saisie = '';
    ste.etat = 'ouvert';
    ste.ouvert = true;
    dessiner();
    opts.surDonnees(obj, { frais: ste.frais, lu: ste.lu });
  }

  function essayerCle(cleB64) {
    var cle;
    try { cle = global.R1Chiffrement.b64Decode(cleB64); } catch (e) { return Promise.reject(e); }
    if (!cle || cle.length !== 32) return Promise.reject(new Error('clé invalide'));
    return global.R1Chiffrement.dechiffrerOctetsAvecCle(ste.env, cle).then(function (octets) {
      appliquerOctets(octets, cleB64);
      return true;
    });
  }

  function soumettre() {
    if (ste.envoi || ste.etat !== 'code') return;
    if (ste.saisie.length < LONGUEUR_MIN) {
      ste.messageTexte = 'Code trop court';
      dessiner();
      return;
    }
    if (!ste.env) {
      ste.etat = 'erreur';
      dessiner();
      return;
    }
    var code = ste.saisie;
    ste.envoi = true;
    ste.etat = 'calcul';
    ste.messageTexte = '';
    dessiner();
    global.R1Chiffrement.deriverOctets(ste.env, code).then(function (cle) {
      return global.R1Chiffrement.dechiffrerOctetsAvecCle(ste.env, cle).then(function (octets) {
        var b64 = global.R1Chiffrement.b64Encode(cle);
        ecrireCleStockee(b64);
        appliquerOctets(octets, b64);
      });
    }).catch(function () {
      ste.essais += 1;
      ste.saisie = '';
      ste.envoi = false;
      ste.etat = 'code';
      ste.messageTexte = 'Code incorrect';
      bloqueJusqua = Date.now() + 250;
      dessiner();
    });
  }

  function afficherCode() {
    ste.etat = 'code';
    ste.saisie = '';
    ste.envoi = false;
    ste.messageTexte = '';
    dessiner();
  }

  function demarrer(o) {
    opts = o || {};
    if (!opts.prefixe) opts.prefixe = 'r1.carte';
    construire();
    effacerAncienCacheClair();
    ste.etat = 'chargement';
    ste.ouvert = false;
    dessiner();

    return chargerEnv().then(function (ok) {
      if (!ok) {
        ste.etat = 'erreur';
        ste.messageTexte = '';
        dessiner();
        return false;
      }
      return lireCleStockee().then(function (cleB64) {
        if (!cleB64) { afficherCode(); return false; }
        return essayerCle(cleB64).then(function () { return true; }).catch(function () {
          oublierCleStockee();
          afficherCode();
          return false;
        });
      });
    }).catch(function () {
      ste.etat = 'erreur';
      dessiner();
      return false;
    });
  }

  function recharger() {
    if (!opts) return Promise.resolve(false);
    return chargerEnv().then(function (ok) {
      if (!ok) {
        if (ste.ouvert) {
          ste.frais = false;
          if (ste.donnees) opts.surDonnees(ste.donnees, { frais: false, lu: ste.lu || maintenant() });
        } else {
          ste.etat = 'erreur';
          dessiner();
        }
        return false;
      }
      if (ste.cleB64) {
        return essayerCle(ste.cleB64).then(function () { return true; }).catch(function () {
          oublierCleStockee();
          afficherCode();
          return false;
        });
      }
      if (ste.etat !== 'code') afficherCode();
      return false;
    });
  }

  function effacerCle() {
    oublierCleStockee();
    if (ste.ouvert) {
      ste.ouvert = false;
      ste.donnees = null;
      afficherCode();
    }
  }

  function occupe() { return !ste.ouvert; }

  global.R1Verrou = {
    demarrer: demarrer,
    recharger: recharger,
    effacerCle: effacerCle,
    occupe: occupe,
    dump: function () {
      return {
        etat: ste.etat,
        ouvert: ste.ouvert,
        saisie: ste.saisie,
        essais: ste.essais,
        message: ste.messageTexte || '',
        cleMemorisee: !!ste.cleB64,
        frais: ste.frais,
        donnees: !!ste.donnees,
        focus: TOUCHES[ste.focus]
      };
    }
  };
})(typeof window !== 'undefined' ? window : globalThis);
