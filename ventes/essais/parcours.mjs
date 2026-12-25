#!/usr/bin/env node
/*
 * Essai rejouable de la carte « ventes » (240 × 282).
 *
 *   node ventes/essais/parcours.mjs
 *
 * Ce que l'essai vérifie, sur un vrai Chromium headless :
 *   1. retour au premier plan (visibilitychange) : le relevé est relu ;
 *      idem pour la relecture automatique de 15 minutes ;
 *   2. l'âge du relevé est écrit en clair dans le pied (« relevé il y a 3 h ») ;
 *   3. aucun texte sous 10 px et tout tient dans 240 × 282 px, page par page.
 *
 * Aucune dépendance npm : le navigateur est piloté en CDP (WebSocket natif de
 * Node) sur une copie jetable de la carte, avec un relevé d'essai chiffré.
 * Le vrai `ventes/data.json` et les fichiers générés ne sont jamais touchés.
 */

import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ICI = path.dirname(fileURLToPath(import.meta.url));
const CARTE = path.resolve(ICI, '..');
const CODE = '2468'; // code du relevé d'essai (jamais celui de la vraie carte)
const FICHIERS = ['index.html', 'style.css', 'app.js', 'chiffrement.js', 'verrou.js', 'verrou.css'];
const LARGEUR = 240;
const HAUTEUR = 282;

const dormir = (ms) => new Promise((r) => setTimeout(r, ms));

// --- journal des contrôles -------------------------------------------------

const controles = [];
function verifier(nom, ok, detail) {
  controles.push({ nom, ok: !!ok, detail });
  console.log((ok ? 'ok   — ' : 'ÉCHEC — ') + nom + (detail ? ' : ' + detail : ''));
}

// --- relevé d'essai --------------------------------------------------------

function jour(d) {
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' +
    String(d.getDate()).padStart(2, '0');
}

function releveEssai() {
  const maintenant = new Date();
  const fin = new Date(maintenant.getTime());
  const debut = new Date(maintenant.getTime() - 30 * 86400000);
  // Reçu il y a 3 h 5 s : l'âge doit s'écrire « il y a 3 h ».
  const recu = new Date(maintenant.getTime() - (3 * 3600 + 5) * 1000);
  const serie = [];
  for (let i = 0; i <= 30; i++) {
    const d = new Date(debut.getTime() + i * 86400000);
    const ventes = i === 30 ? 2 : (i % 5 === 0 ? 1 : 0);
    const net = ventes ? Math.round((ventes * 2.5 + i * 0.1) * 100) / 100 : 0;
    serie.push({ jour: jour(d), ventes, net });
  }
  return {
    v: 1,
    maj: maintenant.toISOString(),
    releve: { date: jour(debut), fin: jour(fin), recu: recu.toISOString(), source: 'courriel Garmin' },
    periode: {
      debut: jour(debut), fin: jour(fin), jours: 31, premier: jour(debut),
      dernier: jour(fin), jours_couverts: 31
    },
    totaux: { ventes: 42, net: 123.45, devise: 'EUR', retours: 2 },
    serie: serie,
    sources: [{ id: 'garmin', nom: 'Garmin', ventes: 42, net: 123.45, etat: 'lu', retours: 2 }],
    non_lues: [{
      id: 'kiezelpay', nom: 'KiezelPay',
      raison: 'aucun relevé KiezelPay déposé ; tableau derrière une connexion'
    }],
    produits: [
      { nom: 'Montre de randonnée', ventes: 30, net: 99.9, source: 'Garmin' },
      { nom: 'Bracelet de rechange', ventes: 12, net: 23.55, source: 'Garmin' }
    ],
    retours: [{ n: 2, nom: 'Bracelet de rechange' }],
    ou: {
      mois: { libelle: 'décembre', ventes: 42, net: 123.45 },
      annee: { libelle: '2026', ventes: 42, net: 123.45 },
      meilleure_source: 'Garmin',
      tendance: { lisible: true, de: jour(debut), a: jour(fin), ventes: 38, net: 110 }
    },
    alertes: ['dernière vente le 12/12', 'KiezelPay non lu'],
    stores: {
      maj: jour(fin),
      liste: [
        { id: 'app-store', nom: 'App Store', en_ligne: 8, telechargements: null, minimum: false, note: 'accès Apple à ouvrir' },
        { id: 'google-play', nom: 'Google Play', en_ligne: 0, telechargements: null, minimum: false, note: '' },
        { id: 'huawei', nom: 'Huawei', en_ligne: 0, telechargements: null, minimum: false, note: '' },
        { id: 'samsung', nom: 'Samsung', en_ligne: 0, telechargements: null, minimum: false, note: '' },
        { id: 'garmin', nom: 'Garmin', en_ligne: 44, telechargements: 1269, minimum: true, note: '' }
      ]
    }
  };
}

// Enveloppe identique à celle qu'écrit le générateur (AES-256-GCM, PBKDF2).
function chiffrer(obj, code) {
  const sel = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const iterations = 150000;
  const cle = crypto.pbkdf2Sync(Buffer.from(code, 'utf8'), sel, iterations, 32, 'sha256');
  const c = crypto.createCipheriv('aes-256-gcm', cle, iv, { authTagLength: 16 });
  const donnees = Buffer.concat([c.update(Buffer.from(JSON.stringify(obj), 'utf8')), c.final()]);
  return {
    v: 2,
    chiffre: 'AES-256-GCM',
    kdf: 'PBKDF2-HMAC-SHA256',
    iterations,
    sel: sel.toString('base64'),
    iv: iv.toString('base64'),
    donnees: donnees.toString('base64'),
    tag: c.getAuthTag().toString('base64')
  };
}

// --- petite page servie en local ------------------------------------------

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8'
};

function servir(racine) {
  const serveur = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    let nom = url.pathname === '/' ? 'index.html' : url.pathname.replace(/^\//, '');
    if (nom.includes('..')) { res.writeHead(403).end(); return; }
    const f = path.join(racine, nom);
    if (!fs.existsSync(f) || !fs.statSync(f).isFile()) { res.writeHead(404).end('introuvable'); return; }
    res.writeHead(200, {
      'content-type': TYPES[path.extname(f)] || 'application/octet-stream',
      'cache-control': 'no-store'
    });
    fs.createReadStream(f).pipe(res);
  });
  return new Promise((ok) => {
    serveur.listen(0, '127.0.0.1', () => ok({ serveur, port: serveur.address().port }));
  });
}

// --- Chromium --------------------------------------------------------------

function trouverChrome() {
  if (process.env.CHROME_BIN && fs.existsSync(process.env.CHROME_BIN)) return process.env.CHROME_BIN;
  const racines = [
    process.env.PLAYWRIGHT_BROWSERS_PATH,
    '/opt/data/cache/ms-playwright',
    path.join(os.homedir(), '.cache', 'ms-playwright')
  ].filter(Boolean);
  const dedans = ['chrome-linux64/chrome', 'chrome-linux/chrome', 'chrome-headless-shell-linux64/chrome-headless-shell'];
  for (const racine of racines) {
    if (!fs.existsSync(racine)) continue;
    for (const dossier of fs.readdirSync(racine).filter((d) => d.startsWith('chromium')).sort().reverse()) {
      for (const dedansNom of dedans) {
        const p = path.join(racine, dossier, dedansNom);
        if (fs.existsSync(p)) return p;
      }
    }
  }
  for (const p of ['/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome', '/snap/bin/chromium']) {
    if (fs.existsSync(p)) return p;
  }
  throw new Error('aucun Chromium trouvé : poser CHROME_BIN ou PLAYWRIGHT_BROWSERS_PATH');
}

async function lancerChrome(profil) {
  const bin = trouverChrome();
  const enfant = spawn(bin, [
    '--headless=new',
    '--no-sandbox',
    '--disable-gpu',
    '--disable-dev-shm-usage',
    '--hide-scrollbars',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--remote-debugging-port=0',
    '--user-data-dir=' + profil,
    '--window-size=' + LARGEUR + ',' + HAUTEUR,
    'about:blank'
  ], { stdio: ['ignore', 'pipe', 'pipe'] });

  let ws = null;
  const sortie = [];
  const lire = (morceau) => {
    sortie.push(String(morceau));
    const m = /ws:\/\/[^\s]+/.exec(String(morceau));
    if (m) ws = m[0];
  };
  enfant.stdout.on('data', lire);
  enfant.stderr.on('data', lire);

  const limite = Date.now() + 20000;
  while (!ws && Date.now() < limite) {
    if (enfant.exitCode !== null) throw new Error('Chromium est sorti : ' + sortie.join(''));
    await dormir(100);
  }
  if (!ws) { enfant.kill('SIGKILL'); throw new Error('Chromium n’a pas ouvert son port de débogage'); }
  const base = ws.replace(/^ws:\/\//, 'http://').replace(/\/devtools\/browser\/.*$/, '');
  for (let i = 0; i < 100; i++) {
    try {
      const r = await fetch(base + '/json/list');
      if (r.ok) {
        const cibles = await r.json();
        const page = cibles.find((c) => c.type === 'page');
        if (page && page.webSocketDebuggerUrl) return { enfant, wsPage: page.webSocketDebuggerUrl };
      }
    } catch (e) { /* le port n’écoute pas encore */ }
    await dormir(100);
  }
  enfant.kill('SIGKILL');
  throw new Error('aucune page de débogage dans Chromium');
}

// --- client CDP minimal ----------------------------------------------------

function client(wsUrl) {
  return new Promise((ok, ko) => {
    const ws = new WebSocket(wsUrl);
    const attente = new Map();
    const evenements = [];
    let seq = 0;
    ws.onmessage = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id && attente.has(m.id)) {
        const { resoudre, rejeter, minuteur } = attente.get(m.id);
        clearTimeout(minuteur);
        attente.delete(m.id);
        if (m.error) rejeter(new Error(m.method + ' : ' + m.error.message));
        else resoudre(m.result || {});
        return;
      }
      evenements.push(m);
    };
    ws.onerror = () => ko(new Error('WebSocket CDP en erreur'));
    ws.onopen = () => {
      ok({
        envoyer(method, params = {}) {
          const id = ++seq;
          return new Promise((resoudre, rejeter) => {
            const minuteur = setTimeout(() => {
              attente.delete(id);
              rejeter(new Error(method + ' : pas de réponse'));
            }, 20000);
            attente.set(id, { resoudre, rejeter, minuteur });
            ws.send(JSON.stringify({ id, method, params }));
          });
        },
        evenements,
        fermer() { try { ws.close(); } catch (e) { /* rien */ } }
      });
    };
  });
}

// --- déroulé ---------------------------------------------------------------

async function main() {
  const racine = fs.mkdtempSync(path.join(os.tmpdir(), 'ventes-essai-'));
  const profil = path.join(racine, 'profil-chrome');
  fs.mkdirSync(profil);
  let chrome = null;
  let serveur = null;
  let cdp = null;
  let echec = false;

  try {
    // Copie jetable de la carte + relevé d'essai chiffré.
    for (const f of FICHIERS) fs.copyFileSync(path.join(CARTE, f), path.join(racine, f));
    fs.writeFileSync(path.join(racine, 'data.json'), JSON.stringify(chiffrer(releveEssai(), CODE)));

    const service = servir(racine);
    serveur = (await service).serveur;
    const port = (await service).port;

    const lance = await lancerChrome(profil);
    chrome = lance.enfant;
    cdp = await client(lance.wsPage);

    await cdp.envoyer('Page.enable');
    await cdp.envoyer('Runtime.enable');
    await cdp.envoyer('Network.enable');
    await cdp.envoyer('Emulation.setDeviceMetricsOverride', {
      width: LARGEUR, height: HAUTEUR, deviceScaleFactor: 1, mobile: false
    });

    // Repère les minuteries posées par la carte avant tout script de page.
    await cdp.envoyer('Page.addScriptToEvaluateOnNewDocument', {
      source: [
        'window.__essaiIntervalles = [];',
        'window.__essaiVis = "visible";',
        'window.__essaiSetInterval = window.setInterval;',
        'window.setInterval = function (fn, ms) {',
        '  window.__essaiIntervalles.push({ fn: fn, ms: ms });',
        '  return window.__essaiSetInterval.apply(window, arguments);',
        '};',
        'Object.defineProperty(document, "visibilityState", {',
        '  configurable: true, get: function () { return window.__essaiVis; }',
        '});',
        'Object.defineProperty(document, "hidden", {',
        '  configurable: true, get: function () { return window.__essaiVis !== "visible"; }',
        '});'
      ].join('\n')
    });

    const evaluer = async (expression) => {
      const r = await cdp.envoyer('Runtime.evaluate', {
        expression, returnByValue: true, awaitPromise: true
      });
      if (r.exceptionDetails) {
        const e = r.exceptionDetails.exception;
        throw new Error('JS « ' + expression.slice(0, 60) + ' » : ' + (e && e.description ? e.description : r.exceptionDetails.text));
      }
      return r.result ? r.result.value : undefined;
    };

    const jusqua = async (quoi, expression, attendu, limite = 20000) => {
      const fin = Date.now() + limite;
      let vu;
      while (Date.now() < fin) {
        vu = await evaluer(expression);
        if (attendu(vu)) return vu;
        await dormir(100);
      }
      throw new Error(quoi + ' : jamais obtenu (dernier vu : ' + JSON.stringify(vu) + ')');
    };

    const demandes = () => cdp.evenements.filter(
      (e) => e.method === 'Network.requestWillBeSent' &&
        e.params && e.params.request && /\/data\.json(\?|$)/.test(e.params.request.url)
    ).length;

    // 1. ouverture : écran de code, puis déverrouillage au clavier tactile.
    await cdp.envoyer('Page.navigate', { url: 'http://127.0.0.1:' + port + '/index.html' });
    await jusqua('page chargée', 'document.readyState', (v) => v === 'complete');
    await jusqua('écran de code', 'window.R1Verrou && window.R1Verrou.dump().etat', (v) => v === 'code');
    for (const touche of CODE.split('').concat(['ok'])) {
      await evaluer('(document.querySelector(\'button[data-touche="' + touche + '"]\').click(), true)');
      await dormir(60);
    }
    await jusqua('carte ouverte', 'window.__carte && window.__carte().etat', (v) => v === 'pret', 30000);
    verifier('la carte s’ouvre avec un relevé chiffré d’essai', true, 'code ' + CODE + ', version ' + await evaluer('window.__carte().version'));

    // 2. âge du relevé en clair.
    const pied = await evaluer('document.getElementById("etat").textContent');
    verifier('le pied écrit l’âge du relevé en clair',
      /^relevé il y a 3 h$/.test(pied.trim()), JSON.stringify(pied));

    // 3. textes lisibles et tenue dans 240 × 282, page par page.
    const mesure = `(() => {
      const sous = [];
      const debord = [];
      const vues = [];
      const racine = document.getElementById('ecran');
      const noeuds = [racine].concat(Array.from(racine.querySelectorAll('*')));
      for (const el of noeuds) {
        const st = getComputedStyle(el);
        if (st.display === 'none' || st.visibility === 'hidden' || Number(st.opacity) === 0) continue;
        if (!el.getClientRects().length) continue;
        const direct = Array.from(el.childNodes)
          .filter((n) => n.nodeType === 3).map((n) => n.textContent.trim()).join(' ').trim();
        if (direct) {
          const taille = parseFloat(st.fontSize);
          if (taille < 10) sous.push({ ou: el.id || el.className || el.tagName, texte: direct, taille: taille });
        }
        const b = el.getBoundingClientRect();
        if (b.width > 0 && b.height > 0 &&
            (b.left < -0.5 || b.top < -0.5 || b.right > ${LARGEUR}.5 || b.bottom > ${HAUTEUR}.5)) {
          debord.push({ ou: el.id || el.className || el.tagName, l: b.left, t: b.top, r: b.right, b: b.bottom });
        }
      }
      const vue = document.querySelector('.vue.on');
      if (vue && (vue.scrollHeight > vue.clientHeight + 1 || vue.scrollWidth > vue.clientWidth + 1)) {
        vues.push({ page: vue.getAttribute('data-vue'), h: vue.scrollHeight + '/' + vue.clientHeight,
                    l: vue.scrollWidth + '/' + vue.clientWidth });
      }
      const doc = document.documentElement;
      return {
        sous, debord, vues,
        doc: { l: doc.scrollWidth, h: doc.scrollHeight, cl: doc.clientWidth, ch: doc.clientHeight },
        page: window.__carte().page
      };
    })()`;

    for (let page = 1; page <= 4; page++) { // la page 5 a son propre contrôle plus bas
      await jusqua('page ' + page, 'window.__carte().page', (v) => v === page);
      const m = await evaluer(mesure);
      const textePage = await evaluer('document.getElementById("page").textContent');
      if (process.env.VENTES_ESSAI_CAPTURE) {
        const img = await cdp.envoyer('Page.captureScreenshot', { format: 'png' });
        const f = path.join(process.env.VENTES_ESSAI_CAPTURE, 'page-' + page + '.png');
        fs.writeFileSync(f, Buffer.from(img.data, 'base64'));
        console.log('capture — ' + f);
      }
      verifier('page ' + page + ' (' + textePage + ') : aucun texte sous 10 px',
        m.sous.length === 0, m.sous.length ? JSON.stringify(m.sous) : 'aucun');
      verifier('page ' + page + ' (' + textePage + ') : tout tient dans 240 × 282 px',
        m.debord.length === 0 && m.vues.length === 0 &&
        m.doc.l <= LARGEUR && m.doc.h <= HAUTEUR && m.doc.cl === LARGEUR && m.doc.ch === HAUTEUR,
        m.debord.length || m.vues.length ? JSON.stringify({ debord: m.debord, vues: m.vues })
          : JSON.stringify(m.doc));
      if (page < 4) {
        await evaluer('(document.getElementById("page").click(), true)');
        await jusqua('page suivante', 'window.__carte().page', (v) => v === page + 1);
      }
    }

    // 3 bis. page courbe : période (zoom), appui sur une barre, molette, bouton latéral.
    const courbe0 = await evaluer('window.__carte().courbe');
    verifier('page 4 montre les 31 jours de la série', !!(courbe0 && courbe0.jours === 31),
      JSON.stringify(courbe0));
    verifier('le jour choisi par défaut est le dernier jour avec une vente',
      !!(courbe0 && courbe0.point && courbe0.point.ventes === 2),
      JSON.stringify(courbe0 && courbe0.point));

    const clicPuce = async (f) => {
      await evaluer('(document.querySelector(\'.chip[data-fenetre="' + f + '"]\').click(), true)');
    };
    await clicPuce('7');
    await jusqua('fenêtre 7 jours', 'window.__carte().courbe.jours', (v) => v === 7);
    const c7 = await evaluer('window.__carte().courbe');
    verifier('la puce 7 j zoome sur les 7 derniers jours',
      c7.jours === 7 && c7.au === courbe0.au, JSON.stringify(c7));
    await clicPuce('14');
    await jusqua('fenêtre 14 jours', 'window.__carte().courbe.jours', (v) => v === 14);
    const c14 = await evaluer('window.__carte().courbe');
    verifier('la puce 14 j zoome sur 14 jours',
      c14.jours === 14 && c14.au === courbe0.au, JSON.stringify(c14));
    await clicPuce('0');
    await jusqua('fenêtre tout', 'window.__carte().courbe.jours', (v) => v === 31);

    // Appui près du bord gauche du graphique : choisit le premier jour affiché.
    await evaluer('(() => { const svg = document.getElementById("c-svg"); const r = svg.getBoundingClientRect(); ' +
      'svg.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: r.left + 2, clientY: r.top + 40 })); return true; })()');
    const cg = await evaluer('window.__carte().courbe');
    verifier('un appui sur le graphique choisit le premier jour affiché',
      !!(cg && cg.point && cg.point.jour === courbe0.du), JSON.stringify(cg && cg.point));

    await evaluer('window.dispatchEvent(new Event("scrollDown")); true');
    const cg2 = await evaluer('window.__carte().courbe');
    verifier('la molette avance d un jour sur la courbe, sans changer de page',
      !!(cg2 && cg2.point && cg2.point.jour > cg.point.jour) &&
      (await evaluer('window.__carte().page')) === 4, JSON.stringify(cg2 && cg2.point));
    await evaluer('window.dispatchEvent(new Event("scrollUp")); true');
    const cg3 = await evaluer('window.__carte().courbe');
    verifier('la molette recule d un jour sur la courbe',
      !!(cg3 && cg3.point && cg3.point.jour === cg.point.jour), JSON.stringify(cg3 && cg3.point));

    await evaluer('window.dispatchEvent(new Event("sideClick")); true');
    const cs = await evaluer('window.__carte().courbe');
    verifier('le bouton latéral change la période affichée (tout → 7 j)',
      !!(cs && cs.jours === 7), JSON.stringify(cs));
    await clicPuce('0');
    await jusqua('retour à la période complète', 'window.__carte().courbe.jours', (v) => v === 31);

    // 3 ter. page téléchargements : chaque store, sans zéro à la place d'un « non lu ».
    await evaluer('(document.getElementById("page").click(), true)');
    await jusqua('page téléchargements', 'window.__carte().page', (v) => v === 5);
    const m5 = await evaluer(mesure);
    if (process.env.VENTES_ESSAI_CAPTURE) {
      const img = await cdp.envoyer('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(path.join(process.env.VENTES_ESSAI_CAPTURE, 'page-5.png'), Buffer.from(img.data, 'base64'));
    }
    verifier('page 5 (téléchargements) : aucun texte sous 10 px', m5.sous.length === 0, JSON.stringify(m5.sous));
    verifier('page 5 (téléchargements) : tout tient dans 240 × 282 px',
      m5.debord.length === 0 && m5.vues.length === 0, JSON.stringify({ debord: m5.debord, vues: m5.vues }));
    const st = await evaluer('Array.from(document.querySelectorAll(".store")).map((e) => e.innerText.replace(/\\s+/g, " ").trim())');
    verifier('les cinq stores sont écrits, avec leur état réel',
      st.length === 5 && st[0] === 'App Store non lu 8 applis en ligne · accès Apple à ouvrir' &&
      st[1] === 'Google Play rien en ligne' && st[4] === 'Garmin 1269 et plus 44 applis en ligne', JSON.stringify(st));

    // 4. retour au premier plan : le relevé est relu.
    await evaluer('window.__essaiVis = "hidden"; document.dispatchEvent(new Event("visibilitychange")); true');
    const avantCache = demandes();
    await dormir(700);
    verifier('carte en arrière-plan : pas de relecture inutile', demandes() === avantCache,
      avantCache + ' demande(s) data.json');

    await evaluer('window.__essaiVis = "visible"; document.dispatchEvent(new Event("visibilitychange")); true');
    let relu = false;
    for (let i = 0; i < 60; i++) {
      if (demandes() > avantCache) { relu = true; break; }
      await dormir(100);
    }
    verifier('retour au premier plan : le relevé est relu', relu, demandes() + ' demande(s) data.json');
    await jusqua('carte toujours prête après relecture', 'window.__carte().etat', (v) => v === 'pret');
    const piedApres = await evaluer('document.getElementById("etat").textContent');
    verifier('après relecture, l’âge du relevé reste affiché',
      /^relevé il y a 3 h$/.test(piedApres.trim()), JSON.stringify(piedApres));

    // 5. relecture automatique de 15 minutes.
    const intervalles = await evaluer('window.__essaiIntervalles.map(function (i) { return i.ms; })');
    const index = intervalles.indexOf(15 * 60 * 1000);
    verifier('une relecture automatique est posée toutes les 15 minutes',
      index !== -1, JSON.stringify(intervalles));
    const avantMinuteur = demandes();
    if (index !== -1) await evaluer('(window.__essaiIntervalles[' + index + '].fn(), true)');
    let relu2 = false;
    for (let i = 0; i < 60; i++) {
      if (demandes() > avantMinuteur) { relu2 = true; break; }
      await dormir(100);
    }
    verifier('la relecture de 15 minutes relit bien le relevé', relu2,
      demandes() + ' demande(s) data.json');

    // Le parcours classique survit : page, molette, case à cocher.
    await evaluer('(document.getElementById("page").click(), true)');
    await jusqua('page 1 après relecture', 'window.__carte().page', (v) => v === 1);
    await evaluer('window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown" })); true');
    await jusqua('molette vers la page détail', 'window.__carte().page', (v) => v === 2);
    await evaluer('window.dispatchEvent(new KeyboardEvent("keydown", { key: "c" })); true');
    const caseEtat = await evaluer('window.__carte().case');
    verifier('la case à cocher marche encore', !!(caseEtat && caseEtat.pressed === 'true' && !caseEtat.hidden),
      JSON.stringify(caseEtat));
  } catch (e) {
    echec = true;
    console.log('ÉCHEC — ' + (e && e.message ? e.message : e));
    if (cdp) {
      try {
        const img = await cdp.envoyer('Page.captureScreenshot', { format: 'png' });
        const f = path.join(racine, 'echec.png');
        fs.writeFileSync(f, Buffer.from(img.data, 'base64'));
        console.log('capture : ' + f);
      } catch (e2) { /* pas de capture */ }
    }
  } finally {
    if (cdp) cdp.fermer();
    if (chrome) chrome.kill('SIGKILL');
    if (serveur) serveur.close();
  }

  const rates = controles.filter((c) => !c.ok);
  if (!echec && rates.length === 0 && controles.length > 0) {
    console.log('\n' + controles.length + ' contrôles, tous verts (carte ventes, 240 × 282).');
    fs.rmSync(racine, { recursive: true, force: true });
    process.exit(0);
  }
  console.log('\n' + rates.length + ' contrôle(s) en échec sur ' + controles.length + '. Copie gardée : ' + racine);
  process.exit(1);
}

await main();
