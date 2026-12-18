#!/usr/bin/env node
// Essai rejouable de la carte todo (En cours) :
//   1. retour au premier plan : rechargement ; toutes les 15 minutes : rechargement ;
//   2. relevé de plus de 7 h : pied orange avec son âge ;
//   3. sujet long : défile à la molette, aucun texte sous 10 px ;
//   4. tout tient dans 240 × 282 px ;
//   5. textes accentués.
// Lancement : cd /opt/data/workspace/r1-creations && node todo/essais/parcours.mjs
// Le verrou est remplacé par un témoin (compteur de rechargements) et data.json
// par un relevé d'essai ; app.js, style.css et index.html sont les vrais fichiers,
// chargés dans Chrome headless au viewport 240 × 282 px (aucune dépendance npm).

import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ICI = dirname(fileURLToPath(import.meta.url));
const DOSSIER = join(ICI, '..');
const RACINE = join(DOSSIER, '..');

let echecs = 0;
function verifie(condition, message) {
  if (condition) {
    console.log('ok   ' + message);
  } else {
    echecs += 1;
    console.log('ECHEC ' + message);
  }
}

// --- 0. fichiers texte : accents et version ---------------------------------
const sourceApp = readFileSync(join(DOSSIER, 'app.js'), 'utf8');
const sourceCss = readFileSync(join(DOSSIER, 'style.css'), 'utf8');
const versionFichier = readFileSync(join(DOSSIER, 'VERSION'), 'utf8').trim();
verifie(sourceApp.includes("'rien de noté'"), 'app.js : « rien de noté » accentué');
verifie(sourceApp.includes("'vérifie le réseau, puis rouvre'"), 'app.js : « vérifie le réseau, puis rouvre » accentué');
verifie(!sourceApp.includes("'rien de note'"), 'app.js : plus de « rien de note » sans accent');
verifie(!sourceApp.includes("verifie le reseau"), 'app.js : plus de « verifie le reseau » sans accent');
verifie(!/font-size:\s*(?:[0-9]\.?[0-9]*)\s*px/.test(sourceCss) || ![...sourceCss.matchAll(/font-size:\s*([0-9.]+)px/g)].some((m) => parseFloat(m[1]) < 10), 'style.css : aucune taille fixe sous 10 px');
verifie(sourceCss.includes('font-size: 10px'), 'style.css : labels et pied à 10 px');

// --- relevé d'essai ---------------------------------------------------------
function deux(n) { return n < 10 ? '0' + n : String(n); }
function isoLocal(d) {
  const off = -d.getTimezoneOffset();
  const signe = off >= 0 ? '+' : '-';
  const abs = Math.abs(off);
  return d.getFullYear() + '-' + deux(d.getMonth() + 1) + '-' + deux(d.getDate()) +
    'T' + deux(d.getHours()) + ':' + deux(d.getMinutes()) + ':00' +
    signe + deux(Math.floor(abs / 60)) + ':' + deux(abs % 60);
}

const maintenant = new Date();
const majVieux = isoLocal(new Date(maintenant.getTime() - (9 * 60 + 20) * 60 * 1000));
const longManque = 'Il faut relire la fiche boutique ligne par ligne, vérifier les captures d’écran ' +
  'dans les cinq langues, comparer les tarifs avec la grille validée, corriger les mentions légales ' +
  'et confirmer que le contrat de renommage porte bien le nom légal de l’entreprise. '.repeat(3);
const longGeste = 'réponds : 1 renommer maintenant avec le compte existant · 2 attendre le nouveau ' +
  'compte éditeur · 3 publier seulement la fiche en brouillon · 4 tout reprendre après les vacances. ' +
  'Dans tous les cas, dis-moi qui s’occupe des captures et à quelle date tu veux la mise en ligne. '.repeat(2);

const RELEVE = {
  version: 1,
  maj: majVieux,
  source: 'essai',
  total: 3,
  sujets: [
    {
      n: 1,
      id: 'jules/essai-long',
      titre: 'Préparer la fiche boutique, le contrat de renommage et les captures dans les cinq langues',
      qui: 'toi',
      attente: 'jules',
      age: 'avant le 24/12',
      manque: longManque.trim(),
      geste: longGeste.trim()
    },
    {
      n: 2,
      id: 'jules/essai-court',
      titre: 'Titre court',
      qui: 'toi',
      attente: 'jules',
      age: 'aujourd’hui',
      manque: 'Attendre la réponse de Jules.',
      geste: 'réponds : oui'
    },
    {
      n: 3,
      id: 'worker/essai-vide',
      titre: 'Sujet vide',
      qui: 'worker',
      attente: 'worker',
      age: 'demain',
      manque: '',
      geste: ''
    }
  ]
};

const SHIM_VERROU = `
window.__recharges = 0;
window.__intervals = [];
(function () {
  var vrai = window.setInterval;
  window.setInterval = function (fn, ms) {
    window.__intervals.push({ fn: fn, ms: ms });
    return vrai.call(window, fn, ms);
  };
})();
window.R1Verrou = {
  demarrer: function (opts) {
    window.__opts = opts;
    return fetch(opts.url, { cache: 'no-store' }).then(function (r) { return r.json(); }).then(function (d) {
      if (opts.valider && !opts.valider(d)) return false;
      opts.surDonnees(d, { frais: true });
      return true;
    });
  },
  recharger: function () {
    window.__recharges += 1;
    return Promise.resolve(true);
  },
  occupe: function () { return false; },
  effacerCle: function () {}
};
`;

// --- petit serveur local (vrais fichiers, verrou témoin, relevé d'essai) ---
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8' };
const serveur = createServer((req, res) => {
  const chemin = (req.url || '/').split('?')[0];
  if (chemin === '/verrou.js') {
    res.writeHead(200, { 'Content-Type': TYPES['.js'], 'Cache-Control': 'no-store' });
    res.end(SHIM_VERROU);
    return;
  }
  if (chemin === '/data.json') {
    res.writeHead(200, { 'Content-Type': TYPES['.json'], 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(RELEVE));
    return;
  }
  const nom = chemin === '/' ? 'index.html' : chemin.replace(/^\//, '');
  const fichier = join(DOSSIER, nom);
  if (!fichier.startsWith(DOSSIER) || !existsSync(fichier)) {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('absent');
    return;
  }
  const ext = nom.slice(nom.lastIndexOf('.'));
  res.writeHead(200, { 'Content-Type': TYPES[ext] || 'application/octet-stream', 'Cache-Control': 'no-store' });
  res.end(readFileSync(fichier));
});
await new Promise((resolve) => serveur.listen(0, '127.0.0.1', resolve));
const port = serveur.address().port;
const url = 'http://127.0.0.1:' + port + '/index.html';

// --- Chrome headless + CDP (sans dépendance) --------------------------------
function trouverChrome() {
  if (process.env.CHROME_BIN && existsSync(process.env.CHROME_BIN)) return process.env.CHROME_BIN;
  const racines = [process.env.PLAYWRIGHT_BROWSERS_PATH, '/opt/data/cache/ms-playwright', '/root/.cache/ms-playwright', '/home/hermes/.cache/ms-playwright'].filter(Boolean);
  const candidats = [];
  for (const racine of racines) {
    if (!existsSync(racine)) continue;
    for (const entree of readdirSync(racine)) {
      if (!/^chromium/.test(entree)) continue;
      candidats.push(join(racine, entree, 'chrome-linux64', 'chrome'));
      candidats.push(join(racine, entree, 'chrome-linux', 'chrome'));
      candidats.push(join(racine, entree, 'chrome-headless-shell-linux64', 'chrome-headless-shell'));
    }
  }
  candidats.push('/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome');
  return candidats.find((c) => existsSync(c)) || null;
}

const chrome = trouverChrome();
if (!chrome) {
  console.log('ECHEC aucun Chrome/Chromium trouvé (posé CHROME_BIN ou PLAYWRIGHT_BROWSERS_PATH)');
  serveur.close();
  process.exit(1);
}

const profil = mkdtempSync(join(tmpdir(), 'todo-essai-'));
const navigateur = spawn(chrome, [
  '--headless', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage',
  '--hide-scrollbars', '--remote-debugging-port=0', '--user-data-dir=' + profil,
  'about:blank'
], { stdio: ['ignore', 'ignore', 'pipe'] });

let wsBrowser = null;
let sortieErr = '';
const wsPromise = new Promise((resolve, reject) => {
  navigateur.stderr.on('data', (morceau) => {
    sortieErr += morceau.toString();
    const m = /DevTools listening on (ws:\/\/\S+)/.exec(sortieErr);
    if (m && !wsBrowser) {
      wsBrowser = m[1];
      resolve(wsBrowser);
    }
  });
  navigateur.on('exit', () => {
    if (!wsBrowser) reject(new Error('Chrome arrêté avant CDP : ' + sortieErr.slice(0, 300)));
  });
  setTimeout(() => { if (!wsBrowser) reject(new Error('Chrome sans CDP après 10 s : ' + sortieErr.slice(0, 300))); }, 10000);
});

let numero = 0;
const attente = new Map();
let ws = null;
let session = null;

function commande(method, params = {}, sessionId = undefined) {
  const id = ++numero;
  return new Promise((resolve, reject) => {
    attente.set(id, { resolve, reject });
    const message = { id, method, params };
    if (sessionId) message.sessionId = sessionId;
    ws.send(JSON.stringify(message));
  });
}

async function evaluer(expression) {
  const r = await commande('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, session);
  if (r.exceptionDetails) {
    throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
  }
  return r.result.value;
}

function dormir(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }

async function attendrePret() {
  for (let i = 0; i < 200; i += 1) {
    const pret = await evaluer("document.readyState === 'complete' && !!window.__carte && window.__carte().etat === 'pret'");
    if (pret) return true;
    await dormir(25);
  }
  return false;
}

try {
  const wsUrl = await wsPromise;
  ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', () => reject(new Error('WebSocket CDP en erreur')), { once: true });
  });
  ws.addEventListener('message', (ev) => {
    let msg;
    try { msg = JSON.parse(ev.data); } catch { return; }
    if (msg.id && attente.has(msg.id)) {
      const { resolve, reject } = attente.get(msg.id);
      attente.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
      else resolve(msg.result);
    }
  });

  const cible = await commande('Target.createTarget', { url: 'about:blank' });
  const attache = await commande('Target.attachToTarget', { targetId: cible.targetId, flatten: true });
  session = attache.sessionId;
  await commande('Page.enable', {}, session);
  await commande('Runtime.enable', {}, session);
  await commande('Emulation.setDeviceMetricsOverride', { width: 240, height: 282, deviceScaleFactor: 1, mobile: false }, session);
  await commande('Page.navigate', { url }, session);
  const pret = await attendrePret();
  if (!pret) throw new Error('la carte n’est pas passée à l’état pret : ' + JSON.stringify(await evaluer('window.__carte ? __carte() : null')));

  // --- 1. version -----------------------------------------------------------
  const carte = await evaluer('__carte()');
  verifie(carte.version === versionFichier, 'version affichée = VERSION (' + versionFichier + ')');

  // --- 2. relevé de plus de 7 h : pied orange avec son âge ----------------
  const pied = await evaluer(`(() => {
    const f = document.querySelector('footer');
    return {
      texte: document.getElementById('etat').textContent,
      off: f.getAttribute('data-off'),
      couleur: getComputedStyle(f).color,
      accent: getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()
    };
  })()`);
  verifie(pied.off === '1', 'relevé de 9 h : pied marqué data-off=1');
  verifie(pied.couleur === 'rgb(255, 70, 18)', 'relevé de 9 h : pied orange (' + pied.couleur + ')');
  verifie(/il y a 9 h/.test(pied.texte), 'relevé de 9 h : âge affiché (« ' + pied.texte + ' »)');

  // --- 3. sujet long : au moins 10 px, défilement à la molette ------------
  const long = await evaluer(`(() => {
    const titre = document.getElementById('titre');
    const texte = document.getElementById('texte');
    const corps = document.getElementById('corps');
    const petits = [];
    for (const el of [titre, texte, document.querySelector('.meta'), document.querySelector('.lab'), document.querySelector('.lab.geste-lib'), document.getElementById('etat'), document.getElementById('case'), document.getElementById('filtre')]) {
      if (!el) continue;
      const taille = parseFloat(getComputedStyle(el).fontSize);
      if (taille < 10) petits.push({ id: el.id || el.className, taille: taille });
    }
    for (const el of document.querySelectorAll('#ecran *')) {
      const direct = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim().length);
      if (!direct) continue;
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden') continue;
      const taille = parseFloat(cs.fontSize);
      if (taille < 10) petits.push({ id: el.id || el.className || el.tagName, taille: taille });
    }
    return {
      index: __carte().index,
      titrePx: parseFloat(getComputedStyle(titre).fontSize),
      textePx: parseFloat(getComputedStyle(texte).fontSize),
      petits: petits,
      scrollH: corps.scrollHeight,
      clientH: corps.clientHeight,
      scrollW: corps.scrollWidth,
      clientW: corps.clientWidth,
      overflowY: getComputedStyle(corps).overflowY
    };
  })()`);
  verifie(long.index === 0, 'sujet long affiché en premier');
  verifie(long.titrePx >= 12, 'titre du sujet long à ' + long.titrePx + ' px (≥ 12)');
  verifie(long.textePx >= 10, 'texte du sujet long à ' + long.textePx + ' px (≥ 10)');
  verifie(long.petits.length === 0, 'aucun texte sous 10 px sur le sujet long' + (long.petits.length ? ' : ' + JSON.stringify(long.petits) : ''));
  verifie(long.scrollH > long.clientH, 'sujet long plus haut que l’écran (défile) : ' + long.scrollH + ' > ' + long.clientH);
  verifie(long.overflowY === 'auto', 'le corps du sujet accepte le défilement (overflow-y: auto)');
  verifie(long.scrollW <= long.clientW, 'sujet long sans débordement horizontal');

  const premierCran = await evaluer(`(() => {
    window.dispatchEvent(new Event('scrollDown'));
    const corps = document.getElementById('corps');
    return { index: __carte().index, top: corps.scrollTop };
  })()`);
  verifie(premierCran.index === 0 && premierCran.top > 0, 'molette bas : défile le sujet long sans changer de sujet (top ' + premierCran.top + ')');

  let bas = null;
  for (let k = 0; k < 30; k += 1) {
    bas = await evaluer(`(() => {
      window.dispatchEvent(new Event('scrollDown'));
      const corps = document.getElementById('corps');
      return { index: __carte().index, top: corps.scrollTop, max: corps.scrollHeight - corps.clientHeight };
    })()`);
    if (bas.index !== 0) break;
  }
  verifie(bas && bas.index === 1, 'molette bas en fin de sujet long : passe au sujet suivant');
  verifie(bas && bas.top === 0, 'sujet suivant : défilement remis en haut');

  // --- 4. sujet court : tout tient dans 240 × 282 px ----------------------
  const court = await evaluer(`(() => {
    const corps = document.getElementById('corps');
    const ecran = document.getElementById('ecran').getBoundingClientRect();
    const body = document.body.getBoundingClientRect();
    return {
      index: __carte().index,
      titre: __carte().titre,
      scrollH: corps.scrollHeight,
      clientH: corps.clientHeight,
      scrollW: corps.scrollWidth,
      clientW: corps.clientWidth,
      ecran: { w: ecran.width, h: ecran.height, right: ecran.right, bottom: ecran.bottom },
      body: { w: body.width, h: body.height },
      docW: document.documentElement.scrollWidth,
      docH: document.documentElement.scrollHeight,
      corpsOverflowY: getComputedStyle(corps).overflowY
    };
  })()`);
  verifie(court.index === 1 && court.titre === 'Titre court', 'sujet court affiché');
  verifie(court.scrollH <= court.clientH + 1, 'sujet court : tient sans défilement (' + court.scrollH + ' ≤ ' + court.clientH + ')');
  verifie(court.ecran.w === 240 && court.ecran.h === 282, 'écran 240 × 282 px (' + court.ecran.w + ' × ' + court.ecran.h + ')');
  verifie(court.ecran.right <= 240.5 && court.ecran.bottom <= 282.5, 'cadre dans 240 × 282 px');
  verifie(court.docW <= 240 && court.docH <= 282, 'page sans débordement (' + court.docW + ' × ' + court.docH + ')');
  verifie(court.scrollW <= court.clientW, 'aucun débordement horizontal du corps');

  // --- molette haut : remonte le sujet long puis change de sujet ----------
  const haut = await evaluer(`(() => {
    window.dispatchEvent(new Event('scrollUp'));
    const a = { index: __carte().index };
    window.dispatchEvent(new Event('scrollDown'));
    const corps = document.getElementById('corps');
    const b = { index: __carte().index, top: corps.scrollTop };
    window.dispatchEvent(new Event('scrollUp'));
    const c = { index: __carte().index, top: corps.scrollTop };
    window.dispatchEvent(new Event('scrollUp'));
    const d = { index: __carte().index };
    return { a, b, c, d };
  })()`);
  verifie(haut.a.index === 0, 'molette haut depuis le sujet court : sujet long');
  verifie(haut.b.index === 0 && haut.b.top > 0, 'molette bas : défile le sujet long');
  verifie(haut.c.index === 0 && haut.c.top === 0, 'molette haut : remonte le sujet long sans changer de sujet');
  verifie(haut.d.index === 1, 'molette haut en haut du sujet long : précédent / suivant');
  verifie(court.corpsOverflowY === 'auto', 'corps défilable (overflow-y auto)');

  // --- 5. textes accentués dans l’écran ------------------------------------
  const accent = await evaluer(`(() => {
    document.getElementById('filtre').click();
    const vus = __carte().vus;
    document.getElementById('ecran').click();
    document.getElementById('ecran').click();
    return {
      mode: __carte().mode,
      vus: vus,
      index: __carte().index,
      titre: __carte().titre,
      manque: document.getElementById('manque').textContent,
      geste: document.getElementById('geste').textContent
    };
  })()`);
  verifie(accent.mode === 'tout' && accent.vus === 3, 'filtre « tout » : trois sujets');
  verifie(accent.index === 2 && accent.titre === 'Sujet vide', 'sujet sans texte affiché');
  verifie(accent.manque === 'rien de noté', 'manque vide : « rien de noté »');
  verifie(accent.geste === 'rien de noté', 'geste vide : « rien de noté »');

  // --- 1 bis. rechargement au premier plan et toutes les 15 minutes --------
  const avant = await evaluer('window.__recharges');
  await evaluer(`(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
  })()`);
  await dormir(20);
  const apresCache = await evaluer('window.__recharges');
  verifie(apresCache === avant, 'carte en arrière-plan : pas de rechargement');

  await evaluer(`(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
    document.dispatchEvent(new Event('visibilitychange'));
  })()`);
  await dormir(20);
  const apresPremierPlan = await evaluer('window.__recharges');
  verifie(apresPremierPlan === avant + 1, 'retour au premier plan : rechargement (' + (apresPremierPlan - avant) + ')');

  const minuteur = await evaluer(`(() => {
    const i = window.__intervals.findIndex((x) => x.ms === 15 * 60 * 1000);
    if (i < 0) return { trouve: false, liste: window.__intervals.map((x) => x.ms) };
    window.__intervals[i].fn();
    return { trouve: true, ms: window.__intervals[i].ms };
  })()`);
  await dormir(20);
  const apresMinuteur = await evaluer('window.__recharges');
  verifie(minuteur.trouve && minuteur.ms === 900000, 'minuteur de rechargement toutes les 15 minutes (' + minuteur.ms + ' ms)');
  verifie(apresMinuteur === apresPremierPlan + 1, 'tick de 15 minutes : rechargement');
} catch (e) {
  echecs += 1;
  console.log('ECHEC exception : ' + (e && e.message ? e.message : e));
} finally {
  try { if (ws) ws.close(); } catch { /* rien */ }
  try { navigateur.kill('SIGKILL'); } catch { /* rien */ }
  try { serveur.close(); } catch { /* rien */ }
  try { rmSync(profil, { recursive: true, force: true }); } catch { /* rien */ }
}

console.log(echecs === 0 ? '\nTOUT EST VERT' : '\n' + echecs + ' ECHEC(S)');
process.exit(echecs === 0 ? 0 : 1);
