(function () {
  'use strict';

  // Carte "ventes" : les chiffres de vente de Jules, un ecran a la fois.
  // Page 1 : les totaux d un coup. Page 2 : par source puis par produit.
  // Page 3 : ou j en suis. Page 4 : la courbe des ventes par jour.
  // Page 5 : les telechargements des applis, store par store.
  // Les chiffres viennent de data.json, publie a cote.
  // Molette et bouton lateral : element suivant ou precedent.
  // Appui sur le nom de page en haut : change de page.
  // Donnees chiffrees (AES-256-GCM) : le code est demande une fois, la cle derivee
  // est gardee par le verrou dans creationStorage ; rien n'est mis en cache en clair.

  var DATA_URL = 'data.json';
  var PAGES = ['totaux', 'détail', 'où on en est', 'courbe', 'téléchargements'];
  var VERSION = '1.5.0';
  var PREFIXE = 'r1.ventes';
  var CLE_COCHES = PREFIXE + '.coches.v1';
  var DELAI_RECHARGE = 15 * 60 * 1000;
  var FENETRES = [7, 14, 0]; // 0 = toute la periode

  var S = {
    page: 1,
    idx: 0,
    data: null,
    detail: [],
    serie: [],
    fenetre: 0,
    jour: 0,
    coches: {},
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

  // --- serie de la courbe --------------------------------------------------
  // d.serie : un point par jour de la periode annoncee, {jour, ventes, net}.
  // Ancien releve sans serie : liste vide, la page courbe l'ecrit.

  function normaliserSerie(brut) {
    if (!Array.isArray(brut)) return [];
    var out = [];
    for (var i = 0; i < brut.length; i++) {
      var p = brut[i];
      if (!p || typeof p.jour !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(p.jour)) continue;
      var v = Number(p.ventes);
      var n = Number(p.net);
      out.push({
        jour: p.jour,
        ventes: isFinite(v) ? Math.max(0, Math.round(v)) : 0,
        net: isFinite(n) ? n : 0
      });
    }
    return out;
  }

  function bornesFenetre() {
    var n = S.serie.length;
    if (!n) return { debut: 0, fin: -1 };
    var taille = S.fenetre > 0 ? Math.min(S.fenetre, n) : n;
    return { debut: n - taille, fin: n - 1 };
  }

  // Le jour choisi par defaut : le dernier jour qui a une vente, sinon la fin.
  function jourDuFenetre() {
    var b = bornesFenetre();
    for (var i = b.fin; i >= b.debut; i--) {
      if (S.serie[i].ventes > 0) return i;
    }
    return b.fin;
  }

  function cadrerJour() {
    var n = S.serie.length;
    if (!n) { S.jour = 0; return; }
    var b = bornesFenetre();
    if (S.jour < b.debut || S.jour > b.fin) S.jour = jourDuFenetre();
    if (S.jour < 0) S.jour = 0;
    if (S.jour > n - 1) S.jour = n - 1;
  }

  // Age du relevé, en clair : « à l'instant », « il y a 12 min », « il y a 3 h »,
  // « il y a 2 j ». On lit l'horodatage ISO du relevé (avec fuseau) et on
  // compare à l'heure de l'appareil.
  function ageReleve(iso) {
    if (!iso || typeof iso !== 'string') return '';
    var t = Date.parse(iso);
    if (isNaN(t)) return '';
    var s = Math.floor((Date.now() - t) / 1000);
    if (s < 0) s = 0;
    if (s < 60) return "à l'instant";
    var m = Math.floor(s / 60);
    if (m < 60) return 'il y a ' + m + ' min';
    var h = Math.floor(m / 60);
    if (h < 24) return 'il y a ' + h + ' h';
    return 'il y a ' + Math.floor(h / 24) + ' j';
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
    var quand = ageReleve((S.data.releve || {}).recu) || ageReleve((S.data.releve || {}).date) || ageReleve(S.data.maj);
    var texte = quand ? 'relevé ' + quand : 'relevé';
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

  function renderCourbe() {
    if (!el.svg) return;
    var n = S.serie.length;
    var chips = el.chips ? el.chips.querySelectorAll('.chip') : [];
    for (var c = 0; c < chips.length; c++) {
      var f = Number(chips[c].getAttribute('data-fenetre'));
      chips[c].setAttribute('aria-pressed', f === S.fenetre ? 'true' : 'false');
    }
    if (!n) {
      el.cBornes.textContent = 'série à venir';
      el.cTotal.textContent = '--';
      el.svg.innerHTML = '<text x="110" y="56" text-anchor="middle">aucune série dans ce relevé</text>';
      el.cDate.textContent = '--';
      el.cVentes.textContent = 'pas de courbe';
      el.cNet.textContent = '--';
      return;
    }
    cadrerJour();
    var b = bornesFenetre();
    var m = b.fin - b.debut + 1;
    var W = 220, H = 104, yBase = H - 12, haut = 8, plotH = yBase - haut;
    var maxNet = 0, totalNet = 0;
    for (var i = b.debut; i <= b.fin; i++) {
      if (S.serie[i].net > maxNet) maxNet = S.serie[i].net;
      totalNet += S.serie[i].net;
    }
    var slot = W / m;
    var ecart = Math.max(1.2, slot * 0.22);
    var bw = slot - ecart;
    if (bw > 18) bw = 18;
    if (bw < 2.5) bw = 2.5;
    var svg = [];
    // Colonne du jour choisi, puis une barre par jour (hauteur = net du jour).
    svg.push('<rect x="' + ((S.jour - b.debut) * slot).toFixed(2) + '" y="' + (haut - 4) + '" width="' +
      slot.toFixed(2) + '" height="' + (plotH + 4) + '" fill="#ffffff" opacity="0.08"></rect>');
    for (var k = 0; k < m; k++) {
      var idx = b.debut + k;
      var p = S.serie[idx];
      var x = k * slot + (slot - bw) / 2;
      var choisi = idx === S.jour;
      if (p.net > 0 && maxNet > 0) {
        var h = Math.max(2.5, (p.net / maxNet) * plotH);
        svg.push('<rect x="' + x.toFixed(2) + '" y="' + (yBase - h).toFixed(2) + '" width="' +
          bw.toFixed(2) + '" height="' + h.toFixed(2) + '" fill="' + (choisi ? '#ffffff' : '#ff4612') +
          '"></rect>');
      } else {
        svg.push('<rect x="' + x.toFixed(2) + '" y="' + (yBase - 1) + '" width="' + bw.toFixed(2) +
          '" height="1" fill="' + (choisi ? '#9aa0a8' : '#3a3d42') + '"></rect>');
      }
    }
    svg.push('<line x1="0" y1="' + yBase + '" x2="' + W + '" y2="' + yBase +
      '" stroke="#3a3d42" stroke-width="1"></line>');
    svg.push('<text x="0" y="' + (H - 1) + '">' + court(S.serie[b.debut].jour) + '</text>');
    if (m > 1) {
      svg.push('<text x="' + W + '" y="' + (H - 1) + '" text-anchor="end">' +
        court(S.serie[b.fin].jour) + '</text>');
    }
    el.svg.innerHTML = svg.join('');
    el.cBornes.textContent = 'du ' + court(S.serie[b.debut].jour) + ' au ' + court(S.serie[b.fin].jour);
    el.cTotal.textContent = euro(totalNet) + ' €';
    var pt = S.serie[S.jour];
    el.cDate.textContent = court(pt.jour);
    el.cVentes.textContent = compte(pt.ventes) + ' ce jour';
    el.cNet.textContent = euro(pt.net) + ' €';
  }

  // --- telechargements par store --------------------------------------------
  // d.stores.liste : {nom, en_ligne, telechargements, minimum, note}. Un store sans
  // chiffre l'ecrit en toutes lettres : jamais un zero a la place d'un « non lu ».

  function ligneStore(s) {
    var lu = s.telechargements !== null && s.telechargements !== undefined;
    var vide = s.en_ligne === 0;
    var n = lu ? s.telechargements + (s.minimum ? ' et plus' : '') : (vide ? 'rien en ligne' : 'non lu');
    var bas = [];
    if (s.en_ligne) bas.push(s.en_ligne === 1 ? '1 appli en ligne' : s.en_ligne + ' applis en ligne');
    if (s.note) bas.push(s.note);
    return { nom: s.nom || 'store', n: n, lu: lu, bas: bas.join(' · ') };
  }

  function renderStores() {
    if (!el.sListe) return;
    var st = (S.data && S.data.stores) || {};
    var liste = Array.isArray(st.liste) ? st.liste : [];
    el.sListe.textContent = '';
    liste.forEach(function (s) {
      var l = ligneStore(s);
      var boite = document.createElement('div');
      boite.className = 'store';
      [['store-nom', l.nom], ['store-n', l.n], ['store-note', l.bas]].forEach(function (x) {
        if (!x[1]) return;
        var e = document.createElement('span');
        e.className = x[0];
        e.textContent = x[1];
        if (x[0] === 'store-n' && !l.lu) e.setAttribute('data-vide', '1');
        boite.appendChild(e);
      });
      el.sListe.appendChild(boite);
    });
    el.sNote.textContent = liste.length ? '' : 'téléchargements à venir au prochain relevé';
  }

  function render() {
    afficherPage();
    if (!S.data) {
      el.n.textContent = String(S.page);
      el.tot.textContent = String(PAGES.length);
      el.prog.style.width = (100 * S.page / PAGES.length).toFixed(1) + '%';
      majCase(null);
      pied();
      return;
    }
    renderTotaux();
    renderDetail();
    majCase(S.page === 2 ? S.detail[S.idx] : null);
    renderOu();
    renderCourbe();
    renderStores();

    el.n.textContent = S.page === 2 && S.detail.length ? deux(S.idx + 1) : String(S.page);
    el.tot.textContent = S.page === 2 && S.detail.length ? String(S.detail.length) : String(PAGES.length);
    el.prog.style.width = (100 * S.page / PAGES.length).toFixed(1) + '%';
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
    if (S.page === 4 && S.serie.length) {
      var b4 = bornesFenetre();
      if (S.jour < b4.fin) {
        S.jour++;
        render();
        return;
      }
    }
    S.page = S.page === PAGES.length ? 1 : S.page + 1;
    S.idx = 0;
    render();
  }

  function precedent() {
    if (S.page === 2 && S.idx > 0) {
      S.idx--;
      render();
      return;
    }
    if (S.page === 4 && S.serie.length) {
      var b4 = bornesFenetre();
      if (S.jour > b4.debut) {
        S.jour--;
        render();
        return;
      }
    }
    S.page = S.page === 1 ? PAGES.length : S.page - 1;
    S.idx = 0;
    render();
  }

  function tournerPage() {
    S.page = S.page === PAGES.length ? 1 : S.page + 1;
    S.idx = 0;
    render();
  }

  // --- courbe : zoom par periode et jour choisi ---------------------------

  function changerFenetre(f) {
    S.fenetre = f;
    if (S.serie.length) {
      var b = bornesFenetre();
      if (S.jour < b.debut || S.jour > b.fin) S.jour = jourDuFenetre();
    }
    render();
  }

  function fenetreSuivante() {
    var i = FENETRES.indexOf(S.fenetre);
    changerFenetre(FENETRES[(i + 1) % FENETRES.length]);
  }

  function choisirJour(ev) {
    if (!S.serie.length || !el.svg) return;
    var r = el.svg.getBoundingClientRect();
    if (!r.width) return;
    var b = bornesFenetre();
    var m = b.fin - b.debut + 1;
    var k = Math.floor(((ev.clientX - r.left) / r.width) * m);
    if (k < 0) k = 0;
    if (k > m - 1) k = m - 1;
    S.jour = b.debut + k;
    render();
  }

  // --- cases cochées (gardées localement) ---------------------------------

  // Une case par élément de la page détail (source ou produit) ; la clé est
  // le genre et le nom, donc elle survit à un nouveau relevé.

  function cleItem(it) {
    if (!it || !it.nom) return '';
    return (it.genre || '?') + '/' + it.nom;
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
    var affichable = !!(it && S.page === 2);
    var fait = affichable && estCoche(it);
    if (el.case) {
      el.case.hidden = !affichable;
      el.case.setAttribute('aria-pressed', fait ? 'true' : 'false');
      el.case.setAttribute('aria-label', fait ? 'Démarquer cet élément' : 'Marquer cet élément');
    }
    if (el.caseLib) el.caseLib.textContent = fait ? 'vu' : 'à voir';
    if (el.nom) el.nom.setAttribute('data-fait', fait ? '1' : '0');
  }

  function basculerCase() {
    if (S.page !== 2) return;
    var it = S.detail[S.idx];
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

  // --- chargement ---------------------------------------------------------

  // Recharge le relevé quand la carte revient au premier plan, et toutes les
  // 15 minutes tant qu'elle est affichée. Écran de code ou calcul en cours :
  // on ne touche à rien (le verrou retente déjà seul).
  function recharger() {
    if (document.visibilityState !== 'visible') return;
    if (R1Verrou.occupe()) return;
    R1Verrou.recharger();
  }

  function appliquer(d, frais, lu) {
    if (!d || !d.totaux || d.totaux.ventes === undefined) return false;
    var jourAvant = (S.serie.length && S.serie[S.jour]) ? S.serie[S.jour].jour : null;
    S.data = d;
    S.detail = detailConstruit(d);
    S.serie = normaliserSerie(d.serie);
    if (S.serie.length) {
      if (jourAvant) {
        var retrouve = -1;
        for (var i = 0; i < S.serie.length; i++) {
          if (S.serie[i].jour === jourAvant) { retrouve = i; break; }
        }
        S.jour = retrouve >= 0 ? retrouve : jourDuFenetre();
      } else {
        S.jour = jourDuFenetre();
      }
    } else {
      S.jour = 0;
    }
    cadrerJour();
    S.frais = !!frais;
    if (!frais) S.lu = lu || court(d.maj);
    render();
    return true;
  }

  // --- demarrage ----------------------------------------------------------

  function init() {
    el.ecran = $('ecran');
    el.page = $('page');
    el.case = $('case');
    el.caseLib = $('case-lib');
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
    el.chips = $('c-chips');
    el.svg = $('c-svg');
    el.cBornes = $('c-bornes');
    el.cTotal = $('c-total');
    el.cDate = $('c-date');
    el.cVentes = $('c-ventes');
    el.cNet = $('c-net');
    el.sListe = $('s-liste');
    el.sNote = $('s-note');
    el.etat = $('etat');
    el.footer = document.querySelector('footer');

    el.page.addEventListener('click', function (ev) {
      ev.stopPropagation();
      if (R1Verrou.occupe()) return;
      tournerPage();
    });

    // Appui sur la case : marque ou démarque l'élément affiché de la page détail.
    if (el.case) el.case.addEventListener('click', function (ev) {
      ev.stopPropagation();
      if (R1Verrou.occupe()) return;
      basculerCase();
    });

    // Page courbe : une puce choisit la periode, un appui sur le graphique
    // choisit le jour le plus proche de l endroit touche.
    if (el.chips) el.chips.addEventListener('click', function (ev) {
      ev.stopPropagation();
      if (R1Verrou.occupe()) return;
      var c = ev.target;
      while (c && c !== el.chips && !(c.getAttribute && c.getAttribute('data-fenetre') !== null)) {
        c = c.parentNode;
      }
      if (!c || c === el.chips || !c.getAttribute) return;
      changerFenetre(Number(c.getAttribute('data-fenetre')));
    });
    if (el.svg) el.svg.addEventListener('click', function (ev) {
      ev.stopPropagation();
      if (R1Verrou.occupe()) return;
      choisirJour(ev);
    });

    el.ecran.addEventListener('click', function () {
      if (R1Verrou.occupe()) return;
      suivant();
    });

    window.addEventListener('scrollUp', function () {
      if (R1Verrou.occupe()) return;
      precedent();
    });
    window.addEventListener('scrollDown', function () {
      if (R1Verrou.occupe()) return;
      suivant();
    });
    // Bouton latéral : marque ou démarque l'élément de la page détail
    // (la molette choisit l'élément) ; sur la courbe, change la période
    // affichée (tout, 7 j, 14 j) ; ailleurs, il avance comme avant.
    window.addEventListener('sideClick', function () {
      if (R1Verrou.occupe()) return;
      if (S.page === 2 && S.detail.length) basculerCase();
      else if (S.page === 4 && S.serie.length) fenetreSuivante();
      else suivant();
    });

    window.addEventListener('keydown', function (ev) {
      if (R1Verrou.occupe()) return;
      if (ev.key === 'ArrowDown' || ev.key === ' ' || ev.key === 'Spacebar') { ev.preventDefault(); suivant(); }
      else if (ev.key === 'ArrowUp') { ev.preventDefault(); precedent(); }
      else if (ev.key === 'ArrowLeft') { if (S.page === 4) { ev.preventDefault(); precedent(); } }
      else if (ev.key === 'ArrowRight') { if (S.page === 4) { ev.preventDefault(); suivant(); } }
      else if (ev.key === 'p' || ev.key === 'P') { ev.preventDefault(); tournerPage(); }
      else if (ev.key === 'c' || ev.key === 'C') { ev.preventDefault(); basculerCase(); }
      else if (ev.key === 'z' || ev.key === 'Z') { if (S.page === 4) { ev.preventDefault(); fenetreSuivante(); } }
      else if (ev.key === 'r' || ev.key === 'R') { ev.preventDefault(); R1Verrou.recharger(); }
    });

    render();

    // Les cases cochées la fois dernière.
    lire(CLE_COCHES).then(function (brut) {
      chargerCoches(brut);
      render();
    }).catch(function () {});

    R1Verrou.demarrer({
      prefixe: 'r1.ventes',
      url: DATA_URL,
      valider: function (d) { return !!(d && d.totaux && d.totaux.ventes !== undefined); },
      surDonnees: function (obj, infos) { appliquer(obj, infos.frais, infos.lu); }
    });

    // Retour au premier plan : le relevé est relu.
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible') recharger();
    });
    // Tant que la carte est affichée : relevé relu toutes les 15 minutes.
    setInterval(recharger, DELAI_RECHARGE);
    // L'âge du relevé (« il y a 3 h ») se met à jour tout seul.
    setInterval(function () { if (S.data) pied(); }, 60 * 1000);
  }

  window.__carte = function () {
    return {
      version: VERSION,
      etat: S.etat,
      page: S.page,
      index: S.idx,
      detail: S.detail.length,
      frais: S.frais,
      net: S.data ? S.data.totaux.net : null,
      ventes: S.data ? S.data.totaux.ventes : null,
      periode: S.data ? S.data.periode : null,
      pied: el.etat ? el.etat.textContent : null,
      alerte: el.alerte && !el.alerte.hidden ? el.alerte.textContent : null,
      element: (S.page === 2 && S.detail[S.idx]) ? S.detail[S.idx].nom : null,
      coche: (S.page === 2 && S.detail[S.idx]) ? estCoche(S.detail[S.idx]) : false,
      coches: nombreCoches(),
      stores: ((S.data && S.data.stores && S.data.stores.liste) || []).map(ligneStore),
      case: el.case ? {
        hidden: !!el.case.hidden,
        pressed: el.case.getAttribute('aria-pressed'),
        libelle: el.caseLib ? el.caseLib.textContent : null
      } : null,
      courbe: (function () {
        if (!S.serie.length) return null;
        var b = bornesFenetre();
        var p = S.serie[S.jour] || null;
        var total = 0;
        for (var i = b.debut; i <= b.fin; i++) total += S.serie[i].net;
        return {
          jours: b.fin - b.debut + 1,
          du: S.serie[b.debut].jour,
          au: S.serie[b.fin].jour,
          total: Math.round(total * 100) / 100,
          point: p ? { jour: p.jour, ventes: p.ventes, net: p.net } : null
        };
      })()
    };
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
