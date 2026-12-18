#!/usr/bin/env node
// Essai rejouable « liste vide » de la carte kanban :
//   1. le générateur Python accepte une liste vide et la chiffre (aller-retour node) ;
//   2. la carte, déverrouillée avec le vrai verrou, affiche « Rien à faire », la date,
//      et les colonnes de filtre restent lisibles ;
//   3. un rechargement garde la clé mémorisée et l'écran « Rien à faire » ;
//   4. tout tient dans 240 × 282 px, version reportée.
//
// Lancement : depuis la racine du dépôt, node kanban/essais/liste_vide.mjs
import { spawn, spawnSync } from 'node:child_process';
import { accessSync, constants, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ICI = dirname(fileURLToPath(import.meta.url));
const DOSSIER = join(ICI, '..');
const RACINE = join(DOSSIER, '..');
const CODE = '4821';

let echecs = 0;
function verifie(condition, message) {
  if (condition) console.log('ok   ' + message);
  else { echecs += 1; console.log('ECHEC ' + message); }
}

// --- 0. fichiers texte : version -------------------------------------------
const sourceApp = readFileSync(join(DOSSIER, 'app.js'), 'utf8');
const versionFichier = readFileSync(join(DOSSIER, 'VERSION'), 'utf8').trim();
const versionHtml = /data-version="([^"]+)"/.exec(readFileSync(join(DOSSIER, 'index.html'), 'utf8'));
const creation = JSON.parse(readFileSync(join(DOSSIER, 'creation.json'), 'utf8'));
verifie(sourceApp.includes("'Rien à faire'"), 'app.js : libellé « Rien à faire »');
verifie(sourceApp.includes("var VERSION = '" + versionFichier + "'"), 'app.js VERSION = VERSION (' + versionFichier + ')');
verifie(versionHtml && versionHtml[1] === versionFichier, 'index.html data-version = VERSION (' + versionFichier + ')');
verifie(creation.version === versionFichier, 'creation.json version = VERSION (' + versionFichier + ')');

// --- 1. générateur : liste vide chiffrée, déchiffrée en node ----------------
const travail = mkdtempSync(join(tmpdir(), 'kanban-liste-vide-'));
const clair = join(travail, 'clair.json');
const sortie = join(travail, 'pub');
const maintenant = new Date();
const deux = (n) => (n < 10 ? '0' + n : String(n));
const iso = maintenant.getFullYear() + '-' + deux(maintenant.getMonth() + 1) + '-' + deux(maintenant.getDate()) +
  'T' + deux(maintenant.getHours()) + ':' + deux(maintenant.getMinutes()) + ':00+01:00';
const ts = Math.floor(maintenant.getTime() / 1000);
writeFileSync(clair, JSON.stringify({
  v: 1, genere: iso, genere_ts: ts, total: 0, comptes: {},
  boards: [
    { slug: 'usine', nom: 'Usine', ouverts: 0, comptes: {} },
    { slug: 'jules', nom: 'Jules', ouverts: 0, comptes: {} }
  ],
  exclues: { done: 0, archivees: 0 },
  relais: { v: 4, topic: '', cle: '' },
  cartes: []
}));
const generation = spawnSync('python3', [join(DOSSIER, 'outil', 'r1_kanban_rapport.py'),
  '--source', clair, '--sortie', sortie, '--forcer'], {
  cwd: RACINE,
  env: { ...process.env, R1_CODE_CARTES: CODE },
  encoding: 'utf8'
});
verifie(generation.status === 0, 'générateur : liste vide acceptée (code ' + generation.status + ')' +
  (generation.status === 0 ? '' : ' — ' + (generation.stderr || '').trim().slice(0, 200)));
let enveloppe = null;
if (generation.status === 0 && existsSync(join(sortie, 'data.json'))) {
  enveloppe = JSON.parse(readFileSync(join(sortie, 'data.json'), 'utf8'));
}
verifie(!!enveloppe && enveloppe.v === 2 && enveloppe.chiffre === 'AES-256-GCM', 'data.json : enveloppe chiffrée publiée');

if (enveloppe) {
  new Function(readFileSync(join(RACINE, 'outils', 'chiffrement.js'), 'utf8'))();
  try {
    const dechiffre = await globalThis.R1Chiffrement.dechiffrer(enveloppe, CODE);
    verifie(dechiffre.total === 0 && Array.isArray(dechiffre.cartes) && dechiffre.cartes.length === 0,
      'aller-retour node : liste vide déchiffrée (total=0, cartes=[])');
    verifie(dechiffre.boards.length === 2 && dechiffre.boards.every((b) => b.ouverts === 0),
      'aller-retour node : tableaux vides gardés (colonnes lisibles)');
    verifie(dechiffre.genere === iso, 'aller-retour node : date du relevé gardée (' + dechiffre.genere + ')');
  } catch (e) {
    verifie(false, 'aller-retour node : déchiffrement de la liste vide (' + e.message + ')');
  }
}

// --- serveur local : vrais fichiers + enveloppe vide ------------------------
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8'
};
const serveur = createServer((req, res) => {
  const chemin = (req.url || '/').split('?')[0];
  if (chemin === '/data.json') {
    res.writeHead(200, { 'Content-Type': TYPES['.json'], 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(enveloppe || {}));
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

// --- Chrome headless + CDP ------------------------------------------------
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
  rmSync(travail, { recursive: true, force: true });
  process.exit(1);
}

const profil = mkdtempSync(join(tmpdir(), 'kanban-liste-vide-chrome-'));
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

async function attendre(condition, essais = 400, pas = 25) {
  for (let i = 0; i < essais; i += 1) {
    if (await evaluer(condition)) return true;
    await dormir(pas);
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

  // --- 2. écran de code puis déverrouillage avec le vrai verrou -------------
  const codeAffiche = await attendre(
    "document.readyState === 'complete' && !!document.getElementById('verrou') && " +
    "document.getElementById('verrou').getAttribute('data-etat') === 'code' && " +
    "!!document.querySelector('[data-touche=\"4\"]')");
  verifie(codeAffiche, 'écran de code affiché au démarrage');
  if (!codeAffiche) {
    throw new Error('écran de code jamais affiché : ' + JSON.stringify(await evaluer(
      "document.getElementById('verrou') ? document.getElementById('verrou').getAttribute('data-etat') : 'absent'")));
  }
  for (const chiffre of CODE) {
    await evaluer(`document.querySelector('[data-touche="${chiffre}"]').click()`);
  }
  await evaluer(`document.querySelector('[data-touche="ok"]').click()`);
  const deverrouille = await attendre(
    "!!window.__carte && window.__carte().etat === 'pret' && !R1Verrou.occupe()", 600);
  verifie(deverrouille, 'déverrouillé : carte prête avec la liste vide');
  if (!deverrouille) {
    throw new Error('carte non prête après code : ' + JSON.stringify(await evaluer('window.__carte ? __carte() : null')));
  }

  const etat = await evaluer(`(() => {
    const f = document.querySelector('footer');
    const etatEl = document.getElementById('etat');
    const ecran = document.getElementById('ecran').getBoundingClientRect();
    const body = document.body.getBoundingClientRect();
    const filtreT = document.getElementById('f-tableau');
    const filtreS = document.getElementById('f-statut');
    const msg = document.getElementById('message');
    return {
      titre: document.getElementById('msg-titre').textContent,
      texte: document.getElementById('msg-texte').textContent,
      pied: etatEl.textContent,
      off: f.getAttribute('data-off'),
      cle: localStorage.getItem('r1.kanban.cle.v1'),
      version: __carte().version,
      total: __carte().total,
      msgVisible: !msg.hidden,
      filtresVisibles: !filtreT.hidden && !filtreS.hidden &&
        filtreT.getBoundingClientRect().width > 30 && filtreS.getBoundingClientRect().width > 30,
      filtreTexte: filtreT.textContent + ' · ' + filtreS.textContent,
      ecran: { w: ecran.width, h: ecran.height },
      docW: document.documentElement.scrollWidth,
      docH: document.documentElement.scrollHeight,
      etatW: etatEl.scrollWidth,
      footW: f.clientWidth
    };
  })()`);
  verifie(etat.msgVisible && etat.titre === 'Rien à faire', 'écran : message « Rien à faire » (' + JSON.stringify(etat.titre) + ')');
  verifie(etat.texte.includes('relevé du ') && /\d\d\/\d\d \d\d h/.test(etat.texte),
    'message : date du relevé lisible (« ' + etat.texte + ' »)');
  verifie(etat.pied.startsWith('relevé du '), 'pied : date du relevé lisible (« ' + etat.pied + ' »)');
  verifie(etat.filtresVisibles, 'colonnes de filtre lisibles (' + etat.filtreTexte + ')');
  verifie(etat.off === '0', 'pied frais : data-off=0');
  verifie(!!etat.cle && etat.cle.length > 20, 'clé dérivée enregistrée dans le stockage');
  verifie(etat.version === versionFichier, 'version affichée = VERSION (' + etat.version + ')');
  verifie(etat.total === 0, 'carte : total 0');
  verifie(etat.ecran.w === 240 && etat.ecran.h === 282, 'écran 240 × 282 px');
  verifie(etat.docW <= 240 && etat.docH <= 282, 'page sans débordement (' + etat.docW + ' × ' + etat.docH + ')');
  verifie(etat.etatW <= etat.footW, 'pied sans texte coupé (' + etat.etatW + ' ≤ ' + etat.footW + ')');

  // --- 3. rechargement : la clé reste, l'écran reste « Rien à faire » --------
  await evaluer('R1Verrou.recharger()');
  await dormir(400);
  const apres = await evaluer(`(() => ({
    titre: document.getElementById('msg-titre').textContent,
    cle: localStorage.getItem('r1.kanban.cle.v1'),
    etat: __carte().etat,
    occupe: R1Verrou.occupe(),
    verrouEtat: document.getElementById('verrou') ? document.getElementById('verrou').getAttribute('data-etat') : null
  }))()`);
  verifie(!!apres.cle && apres.cle === etat.cle, 'rechargement : clé mémorisée toujours là');
  verifie(apres.occupe === false && apres.titre === 'Rien à faire',
    'rechargement : toujours déverrouillé et « Rien à faire » (' + JSON.stringify(apres) + ')');
} catch (e) {
  echecs += 1;
  console.log('ECHEC exception : ' + (e && e.message ? e.message : e));
} finally {
  try { if (ws) ws.close(); } catch { /* rien */ }
  try { navigateur.kill('SIGKILL'); } catch { /* rien */ }
  try { serveur.close(); } catch { /* rien */ }
  try { rmSync(profil, { recursive: true, force: true }); } catch { /* rien */ }
  try { rmSync(travail, { recursive: true, force: true }); } catch { /* rien */ }
}

console.log(echecs === 0 ? '\nTOUT EST VERT' : '\n' + echecs + ' ECHEC(S)');
process.exit(echecs === 0 ? 0 : 1);
