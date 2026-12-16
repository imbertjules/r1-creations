(function () {
  'use strict';

  // Carte « Kanban » : les cartes ouvertes des tableaux Hermes de l'usine.
  // La liste vient de data.json, publié chiffré (AES-256-GCM) à côté de cette page par
  // kanban/outil/r1_kanban_rapport.py (copie fix : /opt/data/scripts/r1_kanban_rapport.py).
  // Le code est demandé une fois ; la clé dérivée est gardée dans creationStorage.
  // Molette : précédent / suivant (défile le texte en fiche détail).
  // Bouton latéral : suivant en liste, retour à la liste en détail.
  // Appui sur le corps : ouvre la fiche détail / retourne à la liste.
  // Appui sur une pastille : filtre tableau ou statut.
  // Appui long : efface les filtres (liste) ou retourne à la liste (détail).

  var VERSION = '1.3.0';
  var PREFIXE = 'r1.kanban';
  var DATA_URL = 'data.json';
  var CLE_FILTRES = PREFIXE + '.filtres.v1';
  var CLE_POSITION = PREFIXE + '.pos.v1';
  var CLE_COCHES = PREFIXE + '.coches.v1';
  var DELAI = 8000;
  var APPUI_LONG_MS = 650;

  var STATUTS = {
    blocked: { sing: 'bloquée', plur: 'bloquées' },
    triage: { sing: 'à trier', plur: 'à trier' },
    todo: { sing: 'à faire', plur: 'à faire' },
    ready: { sing: 'prête', plur: 'prêtes' },
    scheduled: { sing: 'planifiée', plur: 'planifiées' },
    review: { sing: 'à relire', plur: 'à relire' },
    running: { sing: 'en cours', plur: 'en cours' }
  };

  var S = {
    data: null,
    cartes: [],
    filtres: { board: 'tous', statut: 'tous' },
    coches: {},
    i: 0,
    vue: 'liste',
    frais: false,
    lu: null,
    etat: 'chargement',
    appuiLong: false,
    posRestauree: false,
    dernierEnvoi: null
  };

  var el = {};
  var minuteurLong = null;
  var minuteurDire = null;
  var ignorerClicJusqua = 0;

  // Relais des coches : la page publie la coche sur un sujet ntfy privé, dont le nom
  // ne vit que dans l'enveloppe chiffrée de data.json ; le démon `relais_coches.py`
  // du fix l'écoute et l'applique au kanban (réponse signée, assignation, déblocage).
  var NTFY = 'https://ntfy.sh';
  var STATUTS_DECISION = { blocked: 1, needs_input: 1, triage: 1 };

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

  // "2026-12-15T21:52:00+01:00" -> "15/12 21 h"
  function court(iso) {
    if (!iso || typeof iso !== 'string') return '';
    var m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(iso);
    if (!m) return '';
    return m[3] + '/' + m[2] + ' ' + m[4] + ' h';
  }

  function jourCourt(ts) {
    if (!ts) return '';
    var d = new Date(ts * 1000);
    if (isNaN(d.getTime())) return '';
    return deux(d.getDate()) + '/' + deux(d.getMonth() + 1);
  }

  function maintenant() {
    var d = new Date();
    return deux(d.getDate()) + '/' + deux(d.getMonth() + 1) + ' ' +
      deux(d.getHours()) + ' h ' + deux(d.getMinutes());
  }

  function ageTexte(ts) {
    if (!ts) return '';
    var s = Math.max(0, Date.now() / 1000 - ts);
    if (s < 3600) return "à l'instant";
    if (s < 86400) return Math.floor(s / 3600) + ' h';
    var j = Math.floor(s / 86400);
    if (j <= 14) return j + ' j';
    var d = new Date(ts * 1000);
    if (isNaN(d.getTime())) return '';
    return deux(d.getDate()) + '/' + deux(d.getMonth() + 1);
  }

  // --- libellés ------------------------------------------------------------

  function labelStatut(s, pluriel) {
    var m = STATUTS[s];
    if (!m) return s || '';
    return pluriel ? m.plur : m.sing;
  }

  function boardsDispo() {
    if (!S.data) return ['tous'];
    return ['tous'].concat(S.data.boards.map(function (b) { return b.slug; }));
  }

  function statutsDispo() {
    if (!S.data) return ['tous'];
    return ['tous'].concat(Object.keys(S.data.comptes || {}));
  }

  // --- état et rendu -------------------------------------------------------

  function setEtat(e) {
    S.etat = e;
    if (el.ecran) el.ecran.setAttribute('data-etat', e);
  }

  function nettoyer(c) {
    function t(v) { return (v === null || v === undefined) ? '' : String(v); }
    function n(v) { var x = Number(v); return isFinite(x) ? x : 0; }
    return {
      id: t(c.id),
      board: t(c.board),
      board_nom: t(c.board_nom),
      statut: t(c.statut),
      titre: t(c.titre),
      reprise: t(c.reprise),
      detail: t(c.detail),
      source: t(c.source),
      source_ts: n(c.source_ts),
      maj_ts: n(c.maj_ts),
      maj: t(c.maj)
    };
  }

  function validerFiltres(f) {
    var b = (f && typeof f.board === 'string') ? f.board : 'tous';
    var s = (f && typeof f.statut === 'string') ? f.statut : 'tous';
    if (boardsDispo().indexOf(b) < 0) b = 'tous';
    if (statutsDispo().indexOf(s) < 0) s = 'tous';
    return { board: b, statut: s };
  }

  function vueCartes() {
    if (!S.data) return [];
    return S.cartes.filter(function (c) {
      return (S.filtres.board === 'tous' || c.board === S.filtres.board) &&
        (S.filtres.statut === 'tous' || c.statut === S.filtres.statut);
    });
  }

  function appliquer(j, frais, lu) {
    if (!j || j.v !== 1 || !Array.isArray(j.cartes) || !j.cartes.length) return false;
    if (!Array.isArray(j.boards) || !j.boards.length) return false;
    S.data = {
      genere: typeof j.genere === 'string' ? j.genere : '',
      genere_ts: Number(j.genere_ts) || 0,
      total: Number(j.total) || j.cartes.length,
      comptes: j.comptes || {},
      boards: j.boards,
      exclues: j.exclues || {},
      relais: (j.relais && typeof j.relais.topic === 'string') ? j.relais.topic : ''
    };
    S.cartes = j.cartes.map(nettoyer);
    S.filtres = validerFiltres(S.filtres);
    S.frais = !!frais;
    if (!frais) S.lu = lu || court(j.genere) || maintenant();
    S.posRestauree = true;
    var v = vueCartes();
    if (S.i >= v.length) S.i = 0;
    if (S.i < 0) S.i = 0;
    render();
    return true;
  }

  function pied() {
    if (el.retour) el.retour.hidden = S.vue !== 'detail' || !S.data;
    if (el.indice) el.indice.textContent = S.vue === 'detail' ? 'détail' : 'cartes';
    if (!S.data) {
      if (S.etat === 'chargement') {
        el.etat.textContent = 'lecture des cartes';
        el.footer.setAttribute('data-off', '0');
      } else if (S.etat === 'erreur') {
        el.etat.textContent = 'erreur de lecture';
        el.footer.setAttribute('data-off', '1');
      } else {
        el.etat.textContent = 'aucune carte';
        el.footer.setAttribute('data-off', '1');
      }
      return;
    }
    if (S.frais) {
      el.etat.textContent = 'relevé du ' + (court(S.data.genere) || maintenant());
      el.footer.setAttribute('data-off', '0');
    } else {
      el.etat.textContent = 'hors ligne · ' + (S.lu || court(S.data.genere) || maintenant());
      el.footer.setAttribute('data-off', '1');
    }
  }

  function montrerMessage(titre, texte) {
    el.vueListe.hidden = true;
    el.vueDetail.hidden = true;
    el.message.hidden = false;
    el.msgTitre.textContent = titre;
    el.msgTexte.textContent = texte;
  }

  function majPilules() {
    var b = S.filtres.board;
    var s = S.filtres.statut;
    el.fTableau.textContent = 'tab. ' + (b === 'tous' ? 'tous' : b);
    el.fTableau.setAttribute('data-on', b === 'tous' ? '0' : '1');
    el.fStatut.textContent = 'statut ' + (s === 'tous' ? 'tous' : labelStatut(s, true));
    el.fStatut.setAttribute('data-on', s === 'tous' ? '0' : '1');
  }

  function render() {
    el.ecran.setAttribute('data-vue', S.vue);
    el.ecran.setAttribute('data-source', S.frais ? 'reseau' : 'cache');

    if (!S.data) {
      majCase(null);
      majPilules();
      el.n.textContent = '--';
      el.tot.textContent = '--';
      el.prog.style.width = '0%';
      if (S.etat === 'chargement') {
        montrerMessage('Lecture des cartes', 'les tableaux Hermes de l\u2019usine');
      } else if (S.etat === 'erreur') {
        montrerMessage('Cartes indisponibles', 'vérifie le réseau, puis appuie pour réessayer');
      } else {
        montrerMessage('Aucune carte', 'la carte lit data.json');
      }
      pied();
      return;
    }

    majPilules();
    var v = vueCartes();

    if (!v.length) {
      majCase(null);
      el.n.textContent = '--';
      el.tot.textContent = '0';
      el.prog.style.width = '0%';
      montrerMessage('Aucune carte', S.cartes.length
        ? 'aucune carte dans ce filtre : change un filtre ou appuie longuement'
        : 'la carte lit data.json');
      setEtat('vide');
      pied();
      return;
    }

    if (S.i >= v.length) S.i = 0;
    if (S.i < 0) S.i = v.length - 1;
    var c = v[S.i];

    el.message.hidden = true;
    var enDetail = S.vue === 'detail';
    el.vueListe.hidden = enDetail;
    el.vueDetail.hidden = !enDetail;

    el.n.textContent = deux(S.i + 1);
    el.tot.textContent = String(v.length);
    el.prog.style.width = (100 * (S.i + 1) / v.length).toFixed(1) + '%';

    var statut = labelStatut(c.statut, false);
    var age = ageTexte(c.maj_ts);

    if (!enDetail) {
      el.mBoard.textContent = c.board || '?';
      el.mStatut.textContent = statut || '?';
      el.mStatut.setAttribute('data-s', c.statut);
      el.mAge.textContent = age ? 'maj ' + age : '';
      el.titre.textContent = c.titre || 'carte sans titre';
      el.reprise.textContent = c.reprise || 'pas de détail dans la carte';
      el.reprise.classList.toggle('vide', !c.reprise);
    } else {
      el.dBoard.textContent = c.board || '?';
      el.dStatut.textContent = statut || '?';
      el.dStatut.setAttribute('data-s', c.statut);
      el.dAge.textContent = age ? 'maj ' + age : '';
      el.dTitre.textContent = c.titre || 'carte sans titre';
      var source = c.source || '';
      var quand = jourCourt(c.source_ts);
      el.dLab.textContent = 'reprise' + (source ? ' · ' + source : '') + (quand ? ' ' + quand : '');
      el.dTexte.textContent = c.detail || c.reprise || 'pas de détail dans la carte';
      el.dTexte.classList.toggle('vide', !(c.detail || c.reprise));
    }

    majCase(c);
    setEtat('pret');
    pied();
  }

  // --- cases cochées (gardées localement) --------------------------------

  function cleCarte(c) {
    if (!c) return '';
    if (c.id) return c.board + '/' + c.id;
    return c.board + '/' + (c.titre || '');
  }

  function estCochee(c) {
    var k = cleCarte(c);
    return !!(k && S.coches[k]);
  }

  function nombreCoches() {
    var n = 0;
    for (var k in S.coches) {
      if (Object.prototype.hasOwnProperty.call(S.coches, k) && S.coches[k]) n += 1;
    }
    return n;
  }

  function majCase(c) {
    var fait = c ? estCochee(c) : false;
    if (el.case) {
      el.case.hidden = !c;
      el.case.setAttribute('aria-pressed', fait ? 'true' : 'false');
      el.case.setAttribute('aria-label', fait ? 'Décocher cette carte' : 'Cocher cette carte');
    }
    if (el.caseLib) el.caseLib.textContent = fait ? 'fait' : 'à faire';
    if (el.titre) el.titre.setAttribute('data-fait', (c && fait) ? '1' : '0');
    if (el.dTitre) el.dTitre.setAttribute('data-fait', (c && fait) ? '1' : '0');
  }

  function basculerCase() {
    if (!S.data) return;
    var v = vueCartes();
    if (!v.length) return;
    if (S.i >= v.length) S.i = 0;
    if (S.i < 0) S.i = v.length - 1;
    var c = v[S.i];
    var k = cleCarte(c);
    if (!k) return;
    if (S.coches[k]) delete S.coches[k];
    else S.coches[k] = true;
    ecrire(CLE_COCHES, enc(JSON.stringify(S.coches)));
    majCase(c);
    if (S.coches[k]) envoyerCoche(c);
  }

  // --- relais des coches vers le fix --------------------------------------

  function sujetRelais() {
    return (S.data && S.data.relais) ? String(S.data.relais) : '';
  }

  // Message court dans le pied : « coche envoyée au fix », puis retour au relevé.
  function dire(texte) {
    if (!el.etat) return;
    el.etat.textContent = texte;
    if (minuteurDire) clearTimeout(minuteurDire);
    minuteurDire = setTimeout(function () { minuteurDire = null; pied(); }, 4000);
  }

  function envoyerCoche(c) {
    var sujet = sujetRelais();
    if (!c || !c.id) return;
    if (!sujet) { dire('coche gardée sur le r1'); return; }
    if (!STATUTS_DECISION[c.statut]) { dire('carte non bloquée : gardée sur le r1'); return; }
    var corps = JSON.stringify({
      v: 1, b: c.board, t: c.id, ts: Math.floor(Date.now() / 1000)
    });
    dire('envoi au fix…');
    fetch(NTFY + '/' + encodeURIComponent(sujet), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Title': 'r1 coche',
        'X-Priority': '3',
        'X-Cache': 'no'
      },
      body: corps
    }).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      S.dernierEnvoi = { b: c.board, t: c.id, ok: true, quand: Date.now() };
      dire('coche envoyée au fix');
    }).catch(function () {
      S.dernierEnvoi = { b: c.board, t: c.id, ok: false, quand: Date.now() };
      dire('relais injoignable');
    });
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

  // --- navigation ----------------------------------------------------------

  function go(pas) {
    var v = vueCartes();
    if (!v.length) return;
    S.i = (S.i + pas + v.length) % v.length;
    ecrire(CLE_POSITION, String(S.i));
    render();
  }

  function defiler(pas) {
    if (S.vue === 'detail' && el.dZone) {
      el.dZone.scrollTop = el.dZone.scrollTop + pas * 22;
    }
  }

  function ouvrirDetail() {
    if (!S.data) return;
    var v = vueCartes();
    if (!v.length) return;
    S.vue = 'detail';
    if (el.dZone) el.dZone.scrollTop = 0;
    render();
  }

  function fermerDetail() {
    if (S.vue !== 'detail') return;
    S.vue = 'liste';
    render();
  }

  function changerFiltre(cle) {
    if (!S.data) return;
    var dispo = cle === 'board' ? boardsDispo() : statutsDispo();
    var actuel = S.filtres[cle];
    var idx = dispo.indexOf(actuel);
    if (idx < 0) idx = 0;
    S.filtres[cle] = dispo[(idx + 1) % dispo.length];
    S.i = 0;
    S.vue = 'liste';
    ecrire(CLE_FILTRES, enc(JSON.stringify(S.filtres)));
    ecrire(CLE_POSITION, '0');
    render();
  }

  function effacerFiltres() {
    if (!S.data) return;
    S.filtres = { board: 'tous', statut: 'tous' };
    S.i = 0;
    ecrire(CLE_FILTRES, enc(JSON.stringify(S.filtres)));
    ecrire(CLE_POSITION, '0');
    render();
  }

  // --- appui long ----------------------------------------------------------

  function texteAppuiLong() {
    if (S.vue === 'detail') return 'relâche : retour à la liste';
    return 'relâche : effacer les filtres';
  }

  function actionAppuiLong() {
    if (S.vue === 'detail') fermerDetail();
    else effacerFiltres();
  }

  function debutAppuiLong() {
    if (S.appuiLong) return;
    S.appuiLong = true;
    if (el.appuiLong) {
      el.appuiLong.textContent = texteAppuiLong();
      el.appuiLong.hidden = false;
    }
    if (el.ecran) el.ecran.setAttribute('data-appui-long', '1');
  }

  function finAppuiLong(annuler) {
    if (!S.appuiLong) return;
    S.appuiLong = false;
    if (el.appuiLong) el.appuiLong.hidden = true;
    if (el.ecran) el.ecran.removeAttribute('data-appui-long');
    if (!annuler) actionAppuiLong();
  }

  // --- données -------------------------------------------------------------

  // --- démarrage -----------------------------------------------------------

  function init() {
    el.ecran = $('ecran');
    el.prog = $('prog');
    el.n = $('n');
    el.tot = $('tot');
    el.indice = $('indice');
    el.fTableau = $('f-tableau');
    el.fStatut = $('f-statut');
    el.vueListe = $('vue-liste');
    el.vueDetail = $('vue-detail');
    el.titre = $('titre');
    el.case = $('case');
    el.caseLib = $('case-lib');
    el.reprise = $('reprise');
    el.mBoard = $('m-board');
    el.mStatut = $('m-statut');
    el.mAge = $('m-age');
    el.dBoard = $('d-board');
    el.dStatut = $('d-statut');
    el.dAge = $('d-age');
    el.dTitre = $('d-titre');
    el.dLab = $('d-lab');
    el.dTexte = $('d-texte');
    el.dZone = $('d-zone');
    el.message = $('message');
    el.msgTitre = $('msg-titre');
    el.msgTexte = $('msg-texte');
    el.etat = $('etat');
    el.retour = $('retour');
    el.footer = document.querySelector('footer');
    el.appuiLong = $('appui-long');

    // Appui sur la case : coche ou décoche la carte affichée.
    if (el.case) el.case.addEventListener('click', function (ev) {
      ev.stopPropagation();
      if (R1Verrou.occupe()) return;
      basculerCase();
    });

    // Le mot « retour » du pied referme la fiche détail.
    if (el.retour) el.retour.addEventListener('click', function (ev) {
      ev.stopPropagation();
      if (R1Verrou.occupe()) return;
      fermerDetail();
    });

    // Pastilles de filtre : elles ne déclenchent pas l'ouverture de la fiche.
    el.fTableau.addEventListener('click', function (ev) {
      ev.stopPropagation();
      changerFiltre('board');
    });
    el.fStatut.addEventListener('click', function (ev) {
      ev.stopPropagation();
      changerFiltre('statut');
    });

    // Molette.
    window.addEventListener('scrollUp', function () {
      if (R1Verrou.occupe()) return;
      if (S.vue === 'detail') defiler(-1);
      else go(-1);
    });
    window.addEventListener('scrollDown', function () {
      if (R1Verrou.occupe()) return;
      if (S.vue === 'detail') defiler(1);
      else go(1);
    });

    // Bouton latéral : coche ou décoche la carte affichée (la molette choisit).
    window.addEventListener('sideClick', function () {
      if (R1Verrou.occupe()) return;
      if (S.data) basculerCase();
      else if (S.etat === 'erreur') R1Verrou.recharger();
    });

    // Appuis longs envoyés par le r1.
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

    // Appui sur le corps : ouvre la fiche, ou revient à la liste.
    el.ecran.addEventListener('click', function () {
      if (R1Verrou.occupe()) return;
      if (Date.now() < ignorerClicJusqua) return;
      if (!S.data) {
        if (S.etat === 'erreur') R1Verrou.recharger();
        return;
      }
      if (S.vue === 'detail') fermerDetail();
      else ouvrirDetail();
    });

    // Clavier de bureau.
    window.addEventListener('keydown', function (ev) {
      if (R1Verrou.occupe()) return;
      var k = ev.key;
      if (k === 'ArrowDown') {
        ev.preventDefault();
        if (S.vue === 'detail') defiler(1);
        else go(1);
      } else if (k === 'ArrowUp') {
        ev.preventDefault();
        if (S.vue === 'detail') defiler(-1);
        else go(-1);
      } else if (k === ' ' || k === 'Spacebar' || k === 'Enter') {
        ev.preventDefault();
        if (!S.data) { if (S.etat === 'erreur') R1Verrou.recharger(); return; }
        if (S.vue === 'detail') fermerDetail();
        else ouvrirDetail();
      } else if (k === 'Escape' || k === 'Backspace') {
        ev.preventDefault();
        if (S.vue === 'detail') fermerDetail();
      } else if (k === 'f' || k === 'F') {
        ev.preventDefault();
        changerFiltre('board');
      } else if (k === 'g' || k === 'G') {
        ev.preventDefault();
        changerFiltre('statut');
      } else if (k === 'c' || k === 'C') {
        ev.preventDefault();
        basculerCase();
      } else if (k === 'Home') {
        ev.preventDefault();
        S.i = 0;
        render();
      } else if (k === 'End') {
        ev.preventDefault();
        var v = vueCartes();
        S.i = Math.max(0, v.length - 1);
        render();
      } else if (k === 'r' || k === 'R') {
        ev.preventDefault();
        R1Verrou.recharger();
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
      else if (el.etat) el.etat.textContent = 'erreur';
    });
    window.addEventListener('unhandledrejection', function () {
      if (R1Verrou.occupe()) return;
      if (!S.data) { setEtat('erreur'); render(); }
      else if (el.etat) el.etat.textContent = 'erreur';
    });

    render();

    // Filtres et position gardés, puis cache, puis réseau.
    var pFiltres = lire(CLE_FILTRES).then(function (brut) {
      var txt = dec(brut);
      if (!txt) return;
      try {
        var f = JSON.parse(txt);
        if (f && typeof f === 'object') S.filtres = { board: f.board || 'tous', statut: f.statut || 'tous' };
      } catch (e) { /* filtres illisibles : on garde tous */ }
    }).catch(function () {});
    var pPos = lire(CLE_POSITION).then(function (brut) {
      var n = parseInt(brut, 10);
      if (isFinite(n) && n >= 0) S.i = n;
    }).catch(function () {});
    var pCoches = lire(CLE_COCHES).then(function (brut) {
      chargerCoches(brut);
    }).catch(function () {});

    Promise.all([pFiltres, pPos, pCoches]).then(function () {
      R1Verrou.demarrer({
        prefixe: PREFIXE,
        url: DATA_URL,
        valider: function (j) {
          return !!(j && j.v === 1 && Array.isArray(j.cartes) && j.cartes.length &&
                    Array.isArray(j.boards) && j.boards.length);
        },
        surDonnees: function (obj, infos) { appliquer(obj, infos.frais, infos.lu); }
      });
    }).catch(function () {
      if (R1Verrou.occupe()) return;
      setEtat('erreur');
      render();
    });

    // Le pied « relevé du … » reste lisible même si la page reste ouverte.
    setInterval(function () { if (S.data) pied(); }, 60000);
  }

  window.__carte = function () {
    var v = vueCartes();
    var c = v[S.i] || null;
    var enDetail = S.vue === 'detail';
    var dz = el.dZone;
    return {
      version: VERSION,
      etat: S.etat,
      vue: S.vue,
      index: S.i,
      vus: v.length,
      total: S.cartes.length,
      filtres: { board: S.filtres.board, statut: S.filtres.statut },
      boards: S.data ? S.data.boards.map(function (b) { return { slug: b.slug, ouverts: b.ouverts }; }) : [],
      comptes: S.data ? S.data.comptes : {},
      frais: S.frais,
      genere: S.data ? S.data.genere : null,
      carte: c ? {
        id: c.id, board: c.board, statut: c.statut, titre: c.titre,
        reprise: c.reprise, detail: c.detail, maj: c.maj
      } : null,
      titre: c ? (enDetail ? el.dTitre.textContent : el.titre.textContent) : null,
      reprise: c ? el.reprise.textContent : null,
      detailTexte: c ? el.dTexte.textContent : null,
      pied: el.etat ? el.etat.textContent : null,
      coche: c ? estCochee(c) : false,
      coches: nombreCoches(),
      relais: { pret: !!sujetRelais(), dernierEnvoi: S.dernierEnvoi },
      case: el.case ? {
        hidden: !!el.case.hidden,
        pressed: el.case.getAttribute('aria-pressed'),
        libelle: el.caseLib ? el.caseLib.textContent : null
      } : null,
      overflow: {
        docW: document.documentElement.scrollWidth,
        docH: document.documentElement.scrollHeight,
        bodyW: document.body.scrollWidth,
        bodyH: document.body.scrollHeight
      },
      detailScroll: enDetail && dz
        ? { top: Math.round(dz.scrollTop), h: dz.scrollHeight, client: dz.clientHeight }
        : null
    };
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
