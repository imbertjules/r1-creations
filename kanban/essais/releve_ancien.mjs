#!/usr/bin/env node
// Essai rejouable de la carte kanban « rechargement au premier plan et relevé ancien » :
//   1. retour au premier plan : un rechargement part ; toutes les 15 minutes aussi ;
//   2. relevé de moins de 7 h : pied normal (« relevé du … ») ;
//   3. relevé de la veille (plus de 7 h) : pied orange et âge affiché (« relevé il y a N h ») ;
//   4. tout tient dans 240 × 282 px ;
//   5. textes accentués et version reportée.
//
// Lancement : cd /opt/data/workspace/r1-creations && node kanban/essais/releve_ancien.mjs
// Le verrou est remplacé par un témoin (compteur de rechargements) et data.json par un
// relevé d'essai ; app.js, style.css, file_envoi.js et index.html sont les vrais fichiers,
// chargés dans Chrome headless au viewport 240 × 282 px (aucune dépendance npm).

import { spawn } from 'node:child_process';
import { accessSync, constants, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ICI = dirname(fileURLToPath(import.meta.url));
const DOSSIER = join(ICI, '..');

let echecs = 0;
function verifie(condition, message) {
  if (condition) console.log('ok   ' + message);
  else { echecs += 1; console.log('ECHEC ' + message); }
}

// --- 0. fichiers texte : accents et version ---------------------------------
const sourceApp = readFileSync(join(DOSSIER, 'app.js'), 'utf8');
const sourceCss = readFileSync(join(DOSSIER, 'style.css'), 'utf8');
const versionFichier = readFileSync(join(DOSSIER, 'VERSION'), 'utf8').trim();
const versionHtml = /data-version="([^"]+)"/.exec(readFileSync(join(DOSSIER, 'index.html'), 'utf8'));
const creation = JSON.parse(readFileSync(join(DOSSIER, 'creation.json'), 'utf8'));
verifie(sourceApp.includes("'relevé il y a '"), 'app.js : « relevé il y a » accentué');
verifie(!sourceApp.includes("'releve il y a"), 'app.js : plus de « releve il y a » sans accent');
verifie(sourceCss.includes('footer[data-off="1"] #etat'), 'style.css : pied orange sur data-off=1');
verifie(versionHtml && versionHtml[1] === versionFichier, 'index.html data-version = VERSION (' + versionFichier + ')');
verifie(creation.version === versionFichier, 'creation.json version = VERSION (' + versionFichier + ')');

// --- relevés d'essai --------------------------------------------------------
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
const tsVieux = Math.floor(maintenant.getTime() / 1000) - (26 * 3600 + 5 * 60);
const tsFrais = Math.floor(maintenant.getTime() / 1000) - (2 * 3600 + 5 * 60);

function releve(ts) {
  const d = new Date(ts * 1000);
  return {
    v: 1,
    genere: isoLocal(d),
    genere_ts: ts,
    total: 2,
    comptes: { blocked: 1, todo: 1 },
    boards: [{ slug: 'usine', nom: 'Usine', ouverts: 2 }],
    exclues: { terminees: 0, archivees: 0 },
    relais: { v: 4, topic: '', cle: '' },
    cartes: [
      {
        id: 't_essai1', board: 'usine', board_nom: 'Usine', statut: 'blocked',
        titre: 'Carte bloquée en attente de décision', reprise: 'Décide du découpage.',
        detail: 'Détail de la carte bloquée.', choix: [], source: 'essai', source_ts: ts,
        maj_ts: ts, maj: 'à l’instant'
      },
      {
        id: 't_essai2', board: 'usine', board_nom: 'Usine', statut: 'todo',
        titre: 'Carte à faire sans blocage', reprise: 'Rien à décider.',
        detail: 'Détail de la carte à faire.', choix: [], source: 'essai', source_ts: ts,
        maj_ts: ts, maj: 'à l’instant'
      }
    ]
  };
}
const RELEVE_VIEUX = releve(tsVieux);
const RELEVE_FRAIS = releve(tsFrais);
const ATTENDU_VIEUX = 'relevé il y a ' + Math.floor((Date.now() / 1000 - tsVieux) / 3600) + ' h';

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
    res.end(JSON.stringify(RELEVE_VIEUX));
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
    for (const entree of readdirSync(racine).sort().reverse()) {
      if (!/^chromium/.test(entree)) continue;
      for (const sous of ['chrome-linux64/chrome', 'chrome-linux/chrome', 'chrome-headless-shell-linux64/chrome-headless-shell']) {
        const c = join(racine, entree, sous);
        if (!existsSync(c)) continue;
        const crashpad = join(racine, entree, 'chrome-linux64', 'chrome_crashpad_handler');
        if (sous.startsWith('chrome-linux64') && existsSync(crashpad)) {
          try { accessSync(crashpad, constants.X_OK); }
          catch { continue; }
        }
        candidats.push(c);
      }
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

const profil = mkdtempSync(join(tmpdir(), 'kanban-essai-'));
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
    if (m && !wsBrowser) { wsBrowser = m[1]; resolve(wsBrowser); }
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

  // --- version ---------------------------------------------------------------
  const carte = await evaluer('__carte()');
  verifie(carte.version === versionFichier, 'version affichée = VERSION (' + versionFichier + ')');

  // --- 3. relevé de la veille (plus de 7 h) : pied orange et âge affiché -----
  const vieux = await evaluer(`(() => {
    const f = document.querySelector('footer');
    const etat = document.getElementById('etat');
    const ecran = document.getElementById('ecran').getBoundingClientRect();
    const body = document.body.getBoundingClientRect();
    return {
      texte: etat.textContent,
      off: f.getAttribute('data-off'),
      couleur: getComputedStyle(etat).color,
      accent: getComputedStyle(document.documentElement).getPropertyValue('--accent').trim(),
      etatW: etat.scrollWidth,
      footW: f.clientWidth,
      ecran: { w: ecran.width, h: ecran.height, right: ecran.right, bottom: ecran.bottom },
      body: { w: body.width, h: body.height },
      docW: document.documentElement.scrollWidth,
      docH: document.documentElement.scrollHeight
    };
  })()`);
  verifie(vieux.off === '1', 'relevé de la veille : pied marqué data-off=1');
  verifie(vieux.couleur === 'rgb(254, 80, 0)', 'relevé de la veille : pied orange (' + vieux.couleur + ', accent ' + vieux.accent + ')');
  verifie(vieux.texte === ATTENDU_VIEUX, 'relevé de la veille : âge affiché (« ' + vieux.texte + ' », attendu « ' + ATTENDU_VIEUX + ' »)');
  verifie(/^relevé il y a \d+ h$/.test(vieux.texte), 'relevé de la veille : forme « relevé il y a N h »');

  // --- 4. tout tient dans 240 × 282 px ---------------------------------------
  verifie(vieux.ecran.w === 240 && vieux.ecran.h === 282, 'écran 240 × 282 px (' + vieux.ecran.w + ' × ' + vieux.ecran.h + ')');
  verifie(vieux.ecran.right <= 240.5 && vieux.ecran.bottom <= 282.5, 'cadre dans 240 × 282 px');
  verifie(vieux.docW <= 240 && vieux.docH <= 282, 'page sans débordement (' + vieux.docW + ' × ' + vieux.docH + ')');
  verifie(vieux.etatW <= vieux.footW, 'pied ancien sans texte coupé (' + vieux.etatW + ' ≤ ' + vieux.footW + ')');

  // --- 2. relevé de moins de 7 h : pied normal -------------------------------
  const frais = await evaluer(`(() => {
    window.__opts.surDonnees(${JSON.stringify(RELEVE_FRAIS)}, { frais: true, lu: null });
    const f = document.querySelector('footer');
    const etat = document.getElementById('etat');
    return {
      texte: etat.textContent,
      off: f.getAttribute('data-off'),
      couleur: getComputedStyle(etat).color,
      etatW: etat.scrollWidth,
      footW: f.clientWidth,
      docW: document.documentElement.scrollWidth,
      docH: document.documentElement.scrollHeight
    };
  })()`);
  verifie(frais.off === '0', 'relevé de 2 h : pied normal (data-off=0)');
  verifie(/^relevé du \d\d\/\d\d \d\d h$/.test(frais.texte), 'relevé de 2 h : date du relevé affichée (« ' + frais.texte + ' »)');
  verifie(frais.couleur !== 'rgb(254, 80, 0)', 'relevé de 2 h : pied pas orange (' + frais.couleur + ')');
  verifie(frais.etatW <= frais.footW, 'pied frais sans texte coupé (' + frais.etatW + ' ≤ ' + frais.footW + ')');
  verifie(frais.docW <= 240 && frais.docH <= 282, 'page sans débordement avec relevé frais (' + frais.docW + ' × ' + frais.docH + ')');

  // --- 1. rechargement au premier plan et toutes les 15 minutes --------------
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

  // Un tick de 15 minutes en arrière-plan ne recharge pas.
  await evaluer(`(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    const i = window.__intervals.findIndex((x) => x.ms === 15 * 60 * 1000);
    window.__intervals[i].fn();
  })()`);
  await dormir(20);
  const apresMinuteurCache = await evaluer('window.__recharges');
  verifie(apresMinuteurCache === apresMinuteur, 'tick de 15 minutes en arrière-plan : pas de rechargement');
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
