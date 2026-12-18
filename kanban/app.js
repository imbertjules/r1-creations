(function () {
  'use strict';

  // Carte « Kanban » : les cartes ouvertes des tableaux Hermes de l'usine.
  // La liste vient de data.json, publié chiffré (AES-256-GCM) à côté de cette page par
  // kanban/outil/r1_kanban_rapport.py (copie fix : /opt/data/scripts/r1_kanban_rapport.py).
  // Le code est demandé une fois ; la clé dérivée est gardée dans creationStorage.
  // Molette : précédent / suivant (défile le texte en fiche détail, choisit l'option en
  // réponse).
  // Bouton latéral : coche la carte simple, ouvre la réponse d'une carte à choix puis
  // met l'option retenue dans la file d'envoi (file_envoi.js).
  // Décocher une coche : si elle n'est pas encore partie elle sort de la file ; sinon
  // un message d'annulation (v4 signé) part au relais, qui écrit « annulé sur le r1 ».
  // Appui sur le corps : ouvre la fiche détail / retourne à la liste.
  // Appui sur une pastille : filtre tableau ou statut.
  // Appui long : efface les filtres (liste), annule la réponse, retourne à la liste.

  var VERSION = '1.10.0';
  var PREFIXE = 'r1.kanban';
  var DATA_URL = 'data.json';
  var CLE_FILTRES = PREFIXE + '.filtres.v1';
  var CLE_POSITION = PREFIXE + '.pos.v1';
  var CLE_COCHES = PREFIXE + '.coches.v1';
  var CLE_CHOIX = PREFIXE + '.choix.v1';
  var CLE_FILE = PREFIXE + '.file.v1';
  var DELAI = 8000;
  var DELAI_RECHARGE = 15 * 60 * 1000;
  var SEUIL_VIEUX = 7 * 60 * 60 * 1000;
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
    choix: {},
    i: 0,
    vue: 'liste',
    jOpt: 0,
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
  // L'envoi passe par la file de file_envoi.js : état « en attente d'envoi » par carte,
  // file gardée en stockage local, reprise au retour du réseau et au premier plan,
  // 10 s de délai maximal par envoi.
  var STATUTS_DECISION = { blocked: 1, needs_input: 1, triage: 1 };

  var envoi = FileEnvoi.creer({
    lire: function () { return dec(lireBrut(CLE_FILE)); },
    ecrire: function (brut) { ecrireBrut(CLE_FILE, enc(brut)); },
    sujet: function () { return sujetRelais(); },
    surChangement: function (entree, resultat) { surEnvoi(entree, resultat); }
  });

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

  // Lecture et écriture synchrones, pour la file d'envoi (file_envoi.js) : elle décide
  // tout de suite, sans attendre une promesse de stockage.
  function lireBrut(cle) {
    var m = magasin();
    if (m) {
      try { return m.getItem(cle); }
      catch (e) { /* repli */ }
    }
    try { return window.localStorage.getItem(cle); }
    catch (e) { return null; }
  }

  function ecrireBrut(cle, valeur) {
    ecrire(cle, valeur);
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

  // Ancienneté du relevé en millisecondes (genere_ts est en secondes ; null si absent).
  function ancienneteReleve(ts) {
    if (!ts) return null;
    var t = Number(ts) * 1000;
    if (!isFinite(t)) return null;
    var ms = Date.now() - t;
    return ms > 0 ? ms : 0;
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
    return ['tous'].concat(S.data.boards.filter(function (b) { return b.ouverts > 0; }).map(function (b) { return b.slug; }));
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
    var choix = [];
    if (Array.isArray(c.choix)) {
      for (var i = 0; i < c.choix.length && choix.length < 4; i++) {
        var o = t(c.choix[i]).replace(/\s+/g, ' ').trim();
        if (o) choix.push(o);
      }
    }
    return {
      id: t(c.id),
      board: t(c.board),
      board_nom: t(c.board_nom),
      statut: t(c.statut),
      titre: t(c.titre),
      reprise: t(c.reprise),
      detail: t(c.detail),
      choix: choix,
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
    if (!j || j.v !== 1 || !Array.isArray(j.cartes) || !Array.isArray(j.boards)) return false;
    S.data = {
      genere: typeof j.genere === 'string' ? j.genere : '',
      genere_ts: Number(j.genere_ts) || 0,
      total: Number(j.total) || j.cartes.length,
      comptes: j.comptes || {},
      boards: j.boards,
      exclues: j.exclues || {},
      relais: (j.relais && typeof j.relais.topic === 'string') ? j.relais.topic : '',
      relaisCle: (j.relais && typeof j.relais.cle === 'string') ? j.relais.cle : '',
      relaisV: (j.relais && Number(j.relais.v)) ? Number(j.relais.v) : 1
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
    // La file d'envoi gardée d'avant le rechargement repart dès que le relais est connu.
    if (envoi.entrees().length && relaisConfigure()) envoi.reprendre();
    return true;
  }

  function pied() {
    if (el.retour) {
      el.retour.hidden = S.vue === 'liste' || !S.data;
      el.retour.textContent = S.vue === 'choix' ? 'annuler' : 'retour';
    }
    if (el.indice) {
      el.indice.textContent = S.vue === 'detail' ? 'détail'
        : (S.vue === 'choix' ? 'réponse' : 'cartes');
    }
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
    if (S.vue === 'choix') {
      el.etat.textContent = 'bouton : envoyer';
      el.footer.setAttribute('data-off', '0');
      return;
    }
    if (S.frais) {
      var vieux = ancienneteReleve(S.data.genere_ts);
      if (vieux !== null && vieux > SEUIL_VIEUX) {
        el.etat.textContent = 'relevé il y a ' + Math.floor(vieux / 3600000) + ' h';
        el.footer.setAttribute('data-off', '1');
      } else {
        el.etat.textContent = 'relevé du ' + (court(S.data.genere) || maintenant());
        el.footer.setAttribute('data-off', '0');
      }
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
      if (S.cartes.length) {
        montrerMessage('Aucune carte', 'aucune carte dans ce filtre : change un filtre ou appuie longuement');
      } else {
        montrerMessage('Rien à faire', 'aucune carte ouverte · relevé du ' +
          (court(S.data.genere) || maintenant()));
      }
      setEtat(S.cartes.length ? 'vide' : 'pret');
      pied();
      return;
    }

    if (S.i >= v.length) S.i = 0;
    if (S.i < 0) S.i = v.length - 1;
    var c = v[S.i];

    el.message.hidden = true;
    var options = optionsDe(c);
    if (S.vue === 'choix' && !options.length) S.vue = 'liste';
    var enDetail = S.vue === 'detail';
    var enChoix = S.vue === 'choix';
    if (enChoix && S.jOpt >= options.length) S.jOpt = 0;
    el.ecran.setAttribute('data-vue', S.vue);
    el.ecran.setAttribute('data-choix', (!enDetail && !enChoix && options.length) ? '1' : '0');
    el.vueListe.hidden = enDetail || enChoix;
    el.vueDetail.hidden = !enDetail;
    el.vueChoix.hidden = !enChoix;

    el.n.textContent = deux(S.i + 1);
    el.tot.textContent = String(v.length);
    el.prog.style.width = (100 * (S.i + 1) / v.length).toFixed(1) + '%';

    var statut = labelStatut(c.statut, false);
    var age = ageTexte(c.maj_ts);
    var reponse = reponseDe(c);

    if (enChoix) {
      el.cBoard.textContent = c.board || '?';
      el.cStatut.textContent = statut || '?';
      el.cStatut.setAttribute('data-s', c.statut);
      el.cAge.textContent = age ? 'maj ' + age : '';
      el.cTitre.textContent = c.titre || 'carte sans titre';
      el.cTitre.setAttribute('data-fait', reponse ? '1' : '0');
      remplirOptions(el.cListe, options, S.jOpt, reponse, true);
    } else if (!enDetail) {
      el.mBoard.textContent = c.board || '?';
      el.mStatut.textContent = statut || '?';
      el.mStatut.setAttribute('data-s', c.statut);
      el.mAge.textContent = age ? 'maj ' + age : '';
      el.titre.textContent = c.titre || 'carte sans titre';
      el.reprise.textContent = c.reprise || 'pas de détail dans la carte';
      el.reprise.classList.toggle('vide', !c.reprise);
      majReponse(c, options, reponse);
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

  // Genre de l'entrée en attente pour cette carte : '' s'il n'y en a pas.
  function genreEnFile(k) {
    var l = envoi.entrees();
    for (var i = 0; i < l.length; i++) {
      if (l[i].cle === k) return String(l[i].genre || '');
    }
    return '';
  }

  function majCase(c) {
    var options = optionsDe(c);
    var reponse = reponseDe(c);
    var fait = c ? estCochee(c) : false;
    var attente = !!(c && envoi.enAttente(cleCarte(c)));
    var annulation = !fait && attente && genreEnFile(cleCarte(c)) === 'annulation';
    if (el.case) {
      el.case.hidden = !c;
      el.case.setAttribute('data-envoi', attente ? 'attente' : '0');
      if (options.length) {
        el.case.setAttribute('data-mode', 'choix');
        el.case.setAttribute('aria-pressed', reponse ? 'true' : 'false');
        el.case.setAttribute('aria-label', reponse
          ? (attente ? "Réponse en attente d'envoi" : 'Réponse déjà envoyée')
          : 'Répondre à cette carte');
        if (el.caseLib) el.caseLib.textContent = reponse ? (attente ? 'en attente' : 'répondu') : 'répondre';
      } else {
        el.case.setAttribute('data-mode', 'coche');
        el.case.setAttribute('aria-pressed', fait ? 'true' : 'false');
        el.case.setAttribute('aria-label', fait
          ? (attente ? "Coche en attente d'envoi" : 'Décocher cette carte')
          : (annulation ? "Annulation en attente d'envoi" : 'Cocher cette carte'));
        if (el.caseLib) el.caseLib.textContent = fait ? (attente ? 'en attente' : 'fait')
          : (annulation ? 'annulée' : 'à faire');
      }
    }
    if (el.titre) el.titre.setAttribute('data-fait', (c && (fait || reponse)) ? '1' : '0');
    if (el.dTitre) el.dTitre.setAttribute('data-fait', (c && (fait || reponse)) ? '1' : '0');
  }

  // --- réponses proposées par la carte ------------------------------------

  // Une carte qui pose une question porte sa ligne « Choix : » ; le relevé en tire les
  // options (2 à 4). Elles s'affichent sur la carte et se choisissent au bouton latéral
  // (molette pour parcourir) ou au doigt, puis partent par le même canal que la coche.
  // Le relais doit être en v2 : un relais ancien lirait une réponse comme un « fait ».

  function optionsDe(c) {
    if (!c || !c.choix || c.choix.length < 2) return [];
    if (!STATUTS_DECISION[c.statut]) return [];
    if (!(S.data && S.data.relaisV >= 2)) return [];
    return c.choix;
  }

  function reponseDe(c) {
    var k = cleCarte(c);
    return (k && S.choix[k]) ? S.choix[k] : null;
  }

  function remplirOptions(conteneur, options, actif, reponse, dansPanneau) {
    if (!conteneur) return;
    conteneur.innerHTML = '';
    options.forEach(function (texte, i) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'opt';
      b.setAttribute('data-i', String(i));
      if (dansPanneau && i === actif) b.setAttribute('data-on', '1');
      if (reponse && Number(reponse.i) === i + 1) b.setAttribute('data-fait', '1');
      var n = document.createElement('span');
      n.className = 'opt-n';
      n.textContent = String(i + 1);
      var t = document.createElement('span');
      t.className = 'opt-t';
      t.textContent = texte;
      b.appendChild(n);
      b.appendChild(t);
      b.addEventListener('click', function (ev) {
        ev.stopPropagation();
        if (R1Verrou.occupe()) return;
        if (!dansPanneau) { ouvrirPanneau(i); return; }
        if (S.jOpt !== i) { S.jOpt = i; render(); return; }
        choisirOption(i);
      });
      conteneur.appendChild(b);
    });
  }

  function majReponse(c, options, reponse) {
    var montre = !!(c && options.length);
    if (el.reponse) el.reponse.hidden = !montre;
    var k = c ? cleCarte(c) : '';
    var attente = !!(k && envoi.enAttente(k));
    var etat = attente ? 'attente' : (reponse ? 'envoyee' : null);
    if (el.repLab) el.repLab.textContent = FileEnvoi.libelle('reponse', etat);
    if (montre) remplirOptions(el.repListe, options, -1, reponse, false);
    else if (el.repListe) el.repListe.innerHTML = '';
  }

  function ouvrirPanneau(i) {
    if (!S.data) return;
    var v = vueCartes();
    var c = v[S.i];
    var options = optionsDe(c);
    if (!options.length) return;
    var reponse = reponseDe(c);
    S.jOpt = (typeof i === 'number' && i >= 0 && i < options.length) ? i
      : (reponse && reponse.i ? Math.min(reponse.i - 1, options.length - 1) : 0);
    S.vue = 'choix';
    render();
  }

  function fermerPanneau() {
    if (S.vue !== 'choix') return;
    S.vue = 'liste';
    render();
  }

  function bougerOption(pas) {
    var v = vueCartes();
    var options = optionsDe(v[S.i]);
    if (!options.length) return;
    S.jOpt = (S.jOpt + pas + options.length) % options.length;
    render();
  }

  function choisirOption(i) {
    var v = vueCartes();
    var c = v[S.i];
    if (!c) return;
    var options = optionsDe(c);
    var texte = options[i];
    if (!texte) return;
    var k = cleCarte(c);
    if (!k) return;
    S.choix[k] = { i: i + 1, texte: texte, quand: Date.now() };
    ecrire(CLE_CHOIX, enc(JSON.stringify(S.choix)));
    S.vue = 'liste';
    render();
    envoyerReponse(c, i, texte);
  }

  // Le choix reste sur la carte (« en attente d'envoi ») tant que le POST n'a pas été
  // accepté par le relais ; la file de file_envoi.js le reprend seule.
  function envoyerReponse(c, i, texte) {
    if (!c || !c.id) return Promise.resolve(false);
    if (!relaisConfigure()) { dire('relais non configuré'); return Promise.resolve(false); }
    // v4 : le texte de l'option ne part plus, seulement son numéro `i` ; le relais
    // relit le texte dans la carte Hermès (un texte libre ne peut plus être forgé).
    var corps = { v: 4, g: 'reponse', b: c.board, t: c.id, ts: Math.floor(Date.now() / 1000), i: i + 1 };
    return signerRelais(corps).then(function (s) {
      if (!s) { dire('relais non configuré'); return false; }
      corps.s = s;
      return envoi.ajouter({
        cle: cleCarte(c), genre: 'reponse', b: c.board, t: c.id, corps: JSON.stringify(corps)
      });
    });
  }

  function chargerChoix(brut) {
    var txt = dec(brut);
    if (!txt) return;
    try {
      var obj = JSON.parse(txt);
      if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
        for (var k in obj) {
          if (Object.prototype.hasOwnProperty.call(obj, k) && obj[k] && obj[k].texte) {
            S.choix[k] = obj[k];
          }
        }
      }
    } catch (e) { /* stockage illisible : on repart à zéro */ }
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
    if (S.coches[k]) {
      majCase(c);
      envoyerCoche(c);
    } else if (genreEnFile(k) === 'coche') {
      // Décochée avant l'envoi : la coche n'est jamais partie, elle sort de la file.
      envoi.retirer(k);
      majCase(c);
    } else {
      // La coche est peut-être déjà au fix : sans message, il la garde. On envoie
      // l'annulation, le relais écrit « annulé sur le r1 » sans rien débloquer.
      majCase(c);
      envoyerAnnulation(c);
    }
  }

  // --- relais des coches vers le fix --------------------------------------

  function sujetRelais() {
    return (S.data && S.data.relais) ? String(S.data.relais) : '';
  }

  function cleRelais() {
    return (S.data && S.data.relaisCle) ? String(S.data.relaisCle) : '';
  }

  // Le relais exige le sujet ET la clé de signature : sans clé, rien ne part.
  function relaisConfigure() {
    return !!(sujetRelais() && cleRelais());
  }

  // Signature du message : HMAC-SHA256 en base64 de la chaîne fixe `v|b|t|ts|i`,
  // calculée par WebCrypto quand il est là, sinon par le repli JavaScript de
  // chiffrement.js (R1Chiffrement.hmacSha256). Rend une promesse de chaîne base64,
  // ou '' si la clé est absente ou illisible.
  function signerRelais(corps) {
    var cleB64 = cleRelais();
    if (!cleB64) return Promise.resolve('');
    var chaine = [corps.v, corps.b, corps.t, corps.ts, corps.i || 0].join('|');
    function viaJs() {
      try {
        var octets = R1Chiffrement.b64Decode(cleB64);
        if (!octets || octets.length !== 32) return '';
        var sig = R1Chiffrement.hmacSha256(octets, R1Chiffrement.utf8Encode(chaine));
        return R1Chiffrement.b64Encode(sig);
      } catch (e) { return ''; }
    }
    var aWebCrypto = typeof crypto !== 'undefined' && crypto && crypto.subtle &&
      typeof crypto.subtle.importKey === 'function' && typeof crypto.subtle.sign === 'function' &&
      !R1Chiffrement.repliSeulement;
    if (aWebCrypto) {
      try {
        return crypto.subtle.importKey('raw', R1Chiffrement.b64Decode(cleB64),
          { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
          .then(function (k) {
            return crypto.subtle.sign('HMAC', k, R1Chiffrement.utf8Encode(chaine));
          })
          .then(function (buf) { return R1Chiffrement.b64Encode(new Uint8Array(buf)); },
                function () { return viaJs(); });
      } catch (e) { /* repli JavaScript */ }
    }
    return Promise.resolve(viaJs());
  }

  // Message court dans le pied : « coche envoyée au fix », puis retour au relevé.
  function dire(texte) {
    if (!el.etat) return;
    el.etat.textContent = texte;
    if (minuteurDire) clearTimeout(minuteurDire);
    minuteurDire = setTimeout(function () { minuteurDire = null; pied(); }, 4000);
  }

  // Ce que la file d'envoi rend à la carte : nouvel état, message court dans le pied.
  function surEnvoi(entree, resultat) {
    if (resultat !== 'attente') S.dernierEnvoi = envoi.dernierEnvoi();
    if (S.data) render();
    if (resultat === 'attente') dire('envoi au fix…');
    else if (resultat === 'envoyee') {
      dire(entree.genre === 'reponse' ? 'réponse envoyée au fix'
        : (entree.genre === 'annulation' ? 'annulation envoyée au fix' : 'coche envoyée au fix'));
    } else dire("en attente d'envoi");
  }

  // Annulation d'une coche déjà partie : message v4 signé sur le même sujet, appliqué par le
  // relais en commentaire « annulé sur le r1 », sans second déblocage. Une annulation
  // sans coche préalable est ignorée par le relais.
  function envoyerAnnulation(c) {
    if (!c || !c.id) return Promise.resolve(false);
    if (!relaisConfigure()) { dire('relais non configuré'); return Promise.resolve(false); }
    var corps = { v: 4, g: 'annulation', b: c.board, t: c.id, ts: Math.floor(Date.now() / 1000), i: 0 };
    return signerRelais(corps).then(function (s) {
      if (!s) { dire('relais non configuré'); return false; }
      corps.s = s;
      return envoi.ajouter({
        cle: cleCarte(c), genre: 'annulation', b: c.board, t: c.id, corps: JSON.stringify(corps)
      });
    });
  }

  function envoyerCoche(c) {
    if (!c || !c.id) return Promise.resolve(false);
    if (!relaisConfigure()) { dire('relais non configuré'); return Promise.resolve(false); }
    if (!STATUTS_DECISION[c.statut]) { dire('carte non bloquée : gardée sur le r1'); return Promise.resolve(false); }
    var corps = { v: 4, g: 'coche', b: c.board, t: c.id, ts: Math.floor(Date.now() / 1000), i: 0 };
    return signerRelais(corps).then(function (s) {
      if (!s) { dire('relais non configuré'); return false; }
      corps.s = s;
      return envoi.ajouter({
        cle: cleCarte(c), genre: 'coche', b: c.board, t: c.id, corps: JSON.stringify(corps)
      });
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
    if (S.vue === 'choix') return 'relâche : annuler la réponse';
    if (S.vue === 'detail') return 'relâche : retour à la liste';
    return 'relâche : effacer les filtres';
  }

  function actionAppuiLong() {
    if (S.vue === 'choix') fermerPanneau();
    else if (S.vue === 'detail') fermerDetail();
    else effacerFiltres();
  }

  function debutAppuiLong() {
    if (S.appuiLong) return;
    S.appuiLong = true;
    ignorerClicJusqua = Date.now() + 400;
    if (el.appuiLong) {
      el.appuiLong.textContent = texteAppuiLong();
      el.appuiLong.hidden = false;
    }
    if (el.ecran) el.ecran.setAttribute('data-appui-long', '1');
  }

  function finAppuiLong(annuler) {
    if (!S.appuiLong) return;
    S.appuiLong = false;
    ignorerClicJusqua = Date.now() + 400;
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
    el.vueChoix = $('vue-choix');
    el.titre = $('titre');
    el.case = $('case');
    el.caseLib = $('case-lib');
    el.reprise = $('reprise');
    el.reponse = $('reponse');
    el.repLab = $('reponse-lab');
    el.repListe = $('rep-liste');
    el.cBoard = $('c-board');
    el.cStatut = $('c-statut');
    el.cAge = $('c-age');
    el.cTitre = $('c-titre');
    el.cListe = $('c-liste');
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

    // Appui sur la case : coche la carte affichée, ou ouvre ses réponses.
    if (el.case) el.case.addEventListener('click', function (ev) {
      ev.stopPropagation();
      if (R1Verrou.occupe()) return;
      var v = vueCartes();
      if (S.data && optionsDe(v[S.i]).length) ouvrirPanneau();
      else basculerCase();
    });

    // Le mot « retour » du pied referme la fiche détail, « annuler » la réponse.
    if (el.retour) el.retour.addEventListener('click', function (ev) {
      ev.stopPropagation();
      if (R1Verrou.occupe()) return;
      if (S.vue === 'choix') fermerPanneau();
      else fermerDetail();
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

    // Molette : carte suivante, défilement du détail, ou option suivante.
    window.addEventListener('scrollUp', function () {
      if (R1Verrou.occupe()) return;
      if (S.vue === 'choix') bougerOption(-1);
      else if (S.vue === 'detail') defiler(-1);
      else go(-1);
    });
    window.addEventListener('scrollDown', function () {
      if (R1Verrou.occupe()) return;
      if (S.vue === 'choix') bougerOption(1);
      else if (S.vue === 'detail') defiler(1);
      else go(1);
    });

    // Bouton latéral : coche la carte simple, ouvre les réponses d'une carte à choix,
    // envoie l'option retenue quand la réponse est ouverte.
    window.addEventListener('sideClick', function () {
      if (R1Verrou.occupe()) return;
      if (!S.data) {
        if (S.etat === 'erreur') R1Verrou.recharger();
        return;
      }
      if (S.vue === 'choix') { choisirOption(S.jOpt); return; }
      var v = vueCartes();
      if (optionsDe(v[S.i]).length) { ouvrirPanneau(); return; }
      basculerCase();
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

    // Un appui long ne clique pas, quel que soit le bouton visé : le clic qui suit
    // (case, pastille, option, retour, corps) est avalé avant d'atteindre sa cible.
    document.addEventListener('click', function (ev) {
      if (Date.now() < ignorerClicJusqua) {
        ev.stopPropagation();
        ev.preventDefault();
      }
    }, true);

    // Appui sur le corps : ouvre la fiche, ou revient à la liste.
    el.ecran.addEventListener('click', function () {
      if (R1Verrou.occupe()) return;
      if (Date.now() < ignorerClicJusqua) return;
      if (!S.data) {
        if (S.etat === 'erreur') R1Verrou.recharger();
        return;
      }
      if (S.vue === 'choix') return;
      if (S.vue === 'detail') fermerDetail();
      else ouvrirDetail();
    });

    // Clavier de bureau.
    window.addEventListener('keydown', function (ev) {
      if (R1Verrou.occupe()) return;
      var k = ev.key;
      if (k === 'ArrowDown') {
        ev.preventDefault();
        if (S.vue === 'choix') bougerOption(1);
        else if (S.vue === 'detail') defiler(1);
        else go(1);
      } else if (k === 'ArrowUp') {
        ev.preventDefault();
        if (S.vue === 'choix') bougerOption(-1);
        else if (S.vue === 'detail') defiler(-1);
        else go(-1);
      } else if (k === ' ' || k === 'Spacebar' || k === 'Enter') {
        ev.preventDefault();
        if (!S.data) { if (S.etat === 'erreur') R1Verrou.recharger(); return; }
        if (S.vue === 'choix') choisirOption(S.jOpt);
        else if (S.vue === 'detail') fermerDetail();
        else ouvrirDetail();
      } else if (k === 'Escape' || k === 'Backspace') {
        ev.preventDefault();
        if (S.vue === 'choix') fermerPanneau();
        else if (S.vue === 'detail') fermerDetail();
      } else if (k === 'f' || k === 'F') {
        ev.preventDefault();
        changerFiltre('board');
      } else if (k === 'g' || k === 'G') {
        ev.preventDefault();
        changerFiltre('statut');
      } else if (k === 'c' || k === 'C') {
        ev.preventDefault();
        var vc = vueCartes();
        if (S.data && optionsDe(vc[S.i]).length) ouvrirPanneau();
        else basculerCase();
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

    // La file d'envoi repart seule : au retour du réseau et au retour au premier plan.
    window.addEventListener('online', function () {
      if (R1Verrou.occupe()) return;
      envoi.reprendre();
    });
    document.addEventListener('visibilitychange', function () {
      if (R1Verrou.occupe()) return;
      if (document.visibilityState === 'visible') {
        envoi.reprendre();
        R1Verrou.recharger();
      }
    });
    // Et toutes les 15 minutes, sans attendre une touche : le r1 n'a pas de clavier.
    setInterval(function () {
      if (document.visibilityState === 'hidden') return;
      R1Verrou.recharger();
    }, DELAI_RECHARGE);

    // File d'envoi gardée en stockage local, relue avant le premier rendu utile.
    envoi.charger();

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
    var pChoix = lire(CLE_CHOIX).then(function (brut) {
      chargerChoix(brut);
    }).catch(function () {});

    Promise.all([pFiltres, pPos, pCoches, pChoix]).then(function () {
      R1Verrou.demarrer({
        prefixe: PREFIXE,
        url: DATA_URL,
        valider: function (j) {
          return !!(j && j.v === 1 && Array.isArray(j.cartes) && Array.isArray(j.boards));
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
      options: c ? optionsDe(c) : [],
      optionRetenue: S.vue === 'choix' ? S.jOpt + 1 : 0,
      reponse: c ? reponseDe(c) : null,
      envoi: c ? {
        enAttente: envoi.enAttente(cleCarte(c)),
        etat: envoi.etat(cleCarte(c)),
        libelle: FileEnvoi.libelle(optionsDe(c).length ? 'reponse' : 'coche', envoi.etat(cleCarte(c))),
        enFile: envoi.entrees().length
      } : null,
      reponseLab: el.repLab ? el.repLab.textContent : null,
      relais: { pret: relaisConfigure(), v: S.data ? S.data.relaisV : 0, dernierEnvoi: S.dernierEnvoi },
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
