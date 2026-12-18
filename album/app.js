(function () {
  'use strict';

  // Carte "album" : une image a la fois, plein ecran.
  // La liste vient de data.json, publie a cote de cette page.
  // Molette : image precedente / suivante. Bouton lateral : suivante.
  // Appui a gauche : precedente. Appui ailleurs : suivante.
  // Les images ne vont pas dans creationStorage : seule la liste (minuscule) y est gardee.
  // Le navigateur garde les images en cache HTTP, et la suivante est prechargee.

  var VERSION = '1.2.0';
  var DATA_URL = 'data.json';
  var KEY_CACHE = 'r1.album.cache.v1';
  var KEY_COCHES = 'r1.album.coches.v1';
  var TIMEOUT = 8000;

  var S = {
    images: [],
    i: 0,
    coches: {},
    version: '',
    maj: null,
    lu: null,
    frais: false,
    etat: 'chargement',
    jeton: 0,
    enCours: false
  };

  var el = {};
  var precharges = {};
  var garde = [];
  var minuteurListe = null;

  function $(id) { return document.getElementById(id); }

  // --- stockage (liste seulement, jamais les images) ----------------------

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

  function baseNom(chemin) {
    var p = String(chemin || '').split('/').pop() || '';
    return p.replace(/\.[a-zA-Z0-9]+$/, '').replace(/[-_]+/g, ' ');
  }

  // --- lecture de la liste ------------------------------------------------

  function nettoyer(brut) {
    if (!brut || Object.prototype.toString.call(brut.images) !== '[object Array]') return null;
    var out = [];
    brut.images.forEach(function (it) {
      var fichier = '';
      var titre = '';
      if (typeof it === 'string') {
        fichier = it;
      } else if (it && typeof it === 'object') {
        fichier = it.fichier || it.file || it.f || '';
        titre = it.titre || it.title || it.t || '';
      }
      fichier = String(fichier || '').trim();
      if (!fichier) return;
      titre = String(titre || '').trim() || baseNom(fichier);
      out.push({ fichier: fichier, titre: titre });
    });
    return {
      images: out,
      version: brut.v === undefined || brut.v === null ? '' : String(brut.v),
      maj: typeof brut.maj === 'string' ? brut.maj : null
    };
  }

  function urlImage(item) {
    var chemin = String(item.fichier).split('/').map(function (b) {
      return encodeURIComponent(b);
    }).join('/');
    if (S.version) return chemin + '?v=' + encodeURIComponent(S.version);
    return chemin;
  }

  // --- etat ---------------------------------------------------------------

  function setEtat(e) {
    S.etat = e;
    el.ecran.setAttribute('data-etat', e);
  }

  function item() {
    return S.images[S.i] || null;
  }

  // --- cases cochées (gardées localement) ---------------------------------

  // Une case par image ; la clé est le fichier, donc elle survit à un
  // changement de titre ou d'ordre dans data.json.

  function cleImage(it) {
    return (it && it.fichier) ? String(it.fichier) : '';
  }

  function estCochee(it) {
    var k = cleImage(it);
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
    var affichable = !!it;
    var fait = affichable && estCochee(it);
    if (el.case) {
      el.case.hidden = !affichable;
      el.case.setAttribute('aria-pressed', fait ? 'true' : 'false');
      el.case.setAttribute('aria-label', fait ? 'Démarquer cette image' : 'Marquer cette image');
    }
    if (el.caseLib) el.caseLib.textContent = fait ? 'vue' : 'à voir';
    if (el.titre) el.titre.setAttribute('data-fait', fait ? '1' : '0');
  }

  function basculerCase() {
    var it = item();
    var k = cleImage(it);
    if (!k) return;
    if (S.coches[k]) delete S.coches[k];
    else S.coches[k] = true;
    ecrire(KEY_COCHES, enc(JSON.stringify(S.coches)));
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

  function render() {
    var n = S.images.length;
    var it = item();

    el.n.textContent = n ? deux(S.i + 1) : '--';
    el.tot.textContent = n ? (n < 10 ? '0' + n : String(n)) : '--';
    el.progI.style.width = n ? (100 * (S.i + 1) / n).toFixed(1) + '%' : '0%';
    el.mode.textContent = (n && !S.frais && S.etat !== 'chargement') ? 'hors ligne' : '';
    el.titre.textContent = it ? it.titre : 'Album';
    el.photo.alt = it ? it.titre : '';
    majCase(it);
    el.ecran.setAttribute('data-etat', S.etat);

    // Voile : texte adapte a chaque etat.
    if (S.etat === 'chargement') {
      el.vTitre.textContent = 'chargement';
      el.vNote.textContent = 'lecture de la liste';
      el.vAide.textContent = '';
    } else if (S.etat === 'image-chargement') {
      el.vTitre.textContent = 'chargement';
      el.vNote.textContent = it ? it.titre : '';
      el.vAide.textContent = '';
    } else if (S.etat === 'erreur-image') {
      el.vTitre.textContent = 'image indisponible';
      el.vNote.textContent = it ? it.titre : '';
      el.vAide.textContent = 'molette pour continuer';
    } else if (S.etat === 'erreur-liste') {
      el.vTitre.textContent = 'liste indisponible';
      el.vNote.textContent = 'vérifie le réseau';
      el.vAide.textContent = 'appuie pour réessayer';
    } else if (S.etat === 'vide') {
      el.vTitre.textContent = 'album vide';
      el.vNote.textContent = 'ajoute une image';
      el.vAide.textContent = 'dans data.json';
    } else {
      el.vTitre.textContent = '';
      el.vNote.textContent = '';
      el.vAide.textContent = '';
    }
  }

  // --- prechargement de la suivante et de la precedente --------------------

  function precharger(url) {
    if (!url || precharges[url]) return;
    precharges[url] = true;
    try {
      var im = new Image();
      im.decoding = 'async';
      im.onload = function () {
        if (im.decode) { try { im.decode().catch(function () {}); } catch (e) { /* rien */ } }
      };
      im.onerror = function () { /* l erreur sera traitee a l affichage */ };
      im.src = url;
      garde.push(im);
      if (garde.length > 6) garde.shift();
    } catch (e) { /* rien */ }
  }

  function prechargerVoisines() {
    var n = S.images.length;
    if (n < 2) return;
    precharger(urlImage(S.images[(S.i + 1) % n]));
    precharger(urlImage(S.images[(S.i - 1 + n) % n]));
  }

  // --- affichage d une image ----------------------------------------------

  function afficher(i) {
    var n = S.images.length;
    if (!n) { setEtat('vide'); render(); return; }

    S.i = ((i % n) + n) % n;
    var jeton = ++S.jeton;
    var it = item();
    var url = urlImage(it);

    setEtat('image-chargement');
    render();

    el.photo.onload = function () {
      if (jeton !== S.jeton) return;
      setEtat('pret');
      render();
      prechargerVoisines();
    };
    el.photo.onerror = function () {
      if (jeton !== S.jeton) return;
      setEtat('erreur-image');
      render();
      prechargerVoisines();
    };
    el.photo.src = url;
  }

  function go(pas) {
    if (S.etat === 'erreur-liste') { charger(); return; }
    if (S.etat === 'vide' || S.etat === 'chargement') return;
    if (!S.images.length) return;
    afficher(S.i + pas);
  }

  // --- chargement de la liste ---------------------------------------------

  // Retrouve l image affichee dans une nouvelle liste : le meme fichier s il y
  // est encore, sinon le meme rang (l image voisine) borne a la liste.
  function position(images, fichier, rang) {
    if (!images.length) return 0;
    if (fichier) {
      for (var k = 0; k < images.length; k += 1) {
        if (images[k].fichier === fichier) return k;
      }
    }
    if (rang < 0) return 0;
    return rang >= images.length ? images.length - 1 : rang;
  }

  function appliquer(res, frais) {
    var avant = item();
    var avantUrl = avant ? urlImage(avant) : null;
    var rang = position(res.images, avant ? avant.fichier : '', S.i);

    S.images = res.images;
    S.version = res.version;
    S.maj = res.maj;
    S.frais = !!frais;

    if (!S.images.length) {
      S.i = 0;
      setEtat('vide');
      render();
      return;
    }

    var apres = S.images[rang];
    if (avant && apres.fichier === avant.fichier && urlImage(apres) === avantUrl && S.etat !== 'chargement') {
      // Meme image, meme adresse : la position reste en place, sans recharger.
      S.i = rang;
      render();
      return;
    }
    afficher(rang);
  }

  function enCache() {
    return lire(KEY_CACHE).then(function (brut) {
      var txt = dec(brut);
      if (!txt) return false;
      var obj = null;
      try { obj = JSON.parse(txt); } catch (e) { obj = null; }
      if (!obj) return false;
      // Le cache garde la version de data.json sous « version » ; nettoyer lit « v ».
      var res = nettoyer({
        maj: obj.maj,
        v: obj.version !== undefined ? obj.version : obj.v,
        images: obj.images
      });
      if (!res) return false;
      S.lu = obj.lu || court(obj.maj) || '';
      if (!res.images.length) return false;
      appliquer(res, false);
      return true;
    }).catch(function () { return false; });
  }

  function charger() {
    if (S.enCours) return;
    if (!window.fetch) { setEtat('erreur-liste'); render(); return; }

    S.enCours = true;
    if (!S.images.length) {
      setEtat('chargement');
      render();
    }
    var tueur = null;
    var options = { cache: 'no-store' };
    try {
      if (window.AbortController) {
        tueur = new AbortController();
        options.signal = tueur.signal;
      }
    } catch (e) { /* options simples */ }

    if (minuteurListe) clearTimeout(minuteurListe);
    minuteurListe = setTimeout(function () {
      if (tueur && tueur.abort) tueur.abort();
    }, TIMEOUT);

    window.fetch(DATA_URL + '?t=' + Date.now(), options).then(function (r) {
      if (!r.ok) throw new Error('http ' + r.status);
      return r.json();
    }).then(function (j) {
      clearTimeout(minuteurListe);
      S.enCours = false;
      var res = nettoyer(j);
      if (!res) throw new Error('forme');
      ecrire(KEY_CACHE, enc(JSON.stringify({
        v: 1,
        maj: res.maj,
        lu: maintenant(),
        version: res.version,
        images: res.images
      })));
      appliquer(res, true);
    }).catch(function () {
      clearTimeout(minuteurListe);
      S.enCours = false;
      if (S.images.length) {
        // La liste en cache reste affichee, signalee hors ligne.
        S.frais = false;
        if (S.etat === 'chargement') afficher(S.i);
        else render();
      } else {
        setEtat('erreur-liste');
        render();
      }
    });
  }

  // --- demarrage ----------------------------------------------------------

  function init() {
    el.ecran = $('ecran');
    el.progI = $('prog-i');
    el.photo = $('photo');
    el.n = $('n');
    el.tot = $('tot');
    el.mode = $('mode');
    el.titre = $('titre');
    el.vTitre = $('voile-titre');
    el.vNote = $('voile-note');
    el.vAide = $('voile-aide');
    el.case = $('case');
    el.caseLib = $('case-lib');

    // Appui sur la case : marque ou démarque l'image affichée.
    if (el.case) el.case.addEventListener('click', function (ev) {
      ev.stopPropagation();
      basculerCase();
    });

    // Appui : gauche = precedente, ailleurs = suivante. Liste en erreur = reessayer.
    el.ecran.addEventListener('click', function (ev) {
      if (S.etat === 'erreur-liste') { charger(); return; }
      var x = (ev && typeof ev.clientX === 'number') ? ev.clientX : 240;
      if (x < 72) go(-1);
      else go(1);
    });

    // Molette.
    window.addEventListener('scrollUp', function () { go(-1); });
    window.addEventListener('scrollDown', function () { go(1); });

    // Bouton latéral : marque ou démarque l'image affichée (la molette choisit).
    window.addEventListener('sideClick', function () { basculerCase(); });

    // Clavier, pour essayer dans un navigateur de bureau.
    window.addEventListener('keydown', function (ev) {
      if (ev.key === 'ArrowLeft' || ev.key === 'ArrowUp') { ev.preventDefault(); go(-1); }
      else if (ev.key === 'ArrowRight' || ev.key === 'ArrowDown' || ev.key === ' ' || ev.key === 'Spacebar') { ev.preventDefault(); go(1); }
      else if (ev.key === 'c' || ev.key === 'C') { ev.preventDefault(); basculerCase(); }
    });

    render();

    // Les cases cochées la fois dernière.
    lire(KEY_COCHES).then(function (brut) {
      chargerCoches(brut);
      render();
    }).catch(function () {});

    // Le cache (liste seule) d abord, puis le reseau.
    enCache().then(function () {
      charger();
    }).catch(function () {
      charger();
    });
  }

  window.__album = function () {
    var it = item();
    return {
      version: VERSION,
      etat: S.etat,
      index: S.i,
      total: S.images.length,
      compteur: el.n ? (el.n.textContent + '/' + el.tot.textContent) : null,
      titre: it ? it.titre : null,
      fichier: it ? it.fichier : null,
      src: el.photo ? el.photo.getAttribute('src') : null,
      largeur: el.photo ? el.photo.naturalWidth : 0,
      hauteur: el.photo ? el.photo.naturalHeight : 0,
      frais: S.frais,
      mode: el.mode ? el.mode.textContent : '',
      coche: estCochee(it),
      coches: nombreCoches(),
      case: el.case ? {
        hidden: !!el.case.hidden,
        pressed: el.case.getAttribute('aria-pressed'),
        libelle: el.caseLib ? el.caseLib.textContent : null
      } : null,
      voile: el.vTitre ? (el.vTitre.textContent + ' | ' + el.vNote.textContent + ' | ' + el.vAide.textContent) : ''
    };
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
