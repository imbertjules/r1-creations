#!/usr/bin/env node
// Essai rejouable des messages signés du relais (kanban r1) :
//   1. la carte signe une réponse (v4, numéro i, pas de texte) : la signature HMAC-SHA256
//      calculée en JavaScript (WebCrypto, repli HMAC-SHA256 de chiffrement.js) est
//      acceptée par le relais Python (kanban/outil/relais_coches.py), même clé d'essai ;
//   2. la carte signe une coche : idem ;
//   3. sans `cle` dans l'enveloppe : rien ne part et la carte le dit (« relais non configuré »).
//
// Lancement : cd <clone> && node kanban/essais/signature.mjs
// Le verrou est remplacé par un témoin qui sert un relevé d'essai et compte les POST ntfy ;
// app.js, style.css, file_envoi.js, chiffrement.js et index.html sont les vrais fichiers,
// chargés dans Chrome headless au viewport 240 × 282 px (aucune dépendance npm).

import { createHmac } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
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
const versionFichier = readFileSync(join(DOSSIER, 'VERSION'), 'utf8').trim();
const versionHtml = /data-version="([^"]+)"/.exec(readFileSync(join(DOSSIER, 'index.html'), 'utf8'));
const creation = JSON.parse(readFileSync(join(DOSSIER, 'creation.json'), 'utf8'));
verifie(sourceApp.includes("relâche : effacer les filtres"), 'app.js : « relâche » accentué');
verifie(versionHtml && versionHtml[1] === versionFichier, 'index.html data-version = VERSION (' + versionFichier + ')');
verifie(creation.version === versionFichier, 'creation.json version = VERSION (' + versionFichier + ')');

// --- relevé d'essai : une carte simple, une carte à choix -------------------
function deux(n) { return n < 10 ? '0' + n : String(n); }
function isoLocal(d) {
  const off = -d.getTimezoneOffset();
  const signe = off >= 0 ? '+' : '-';
  const abs = Math.abs(off);
  return d.getFullYear() + '-' + deux(d.getMonth() + 1) + '-' + deux(d.getDate()) +
    'T' + deux(d.getHours()) + ':' + deux(d.getMinutes()) + ':00' +
    signe + deux(Math.floor(abs / 60)) + ':' + deux(abs % 60);
}
const ts = Math.floor(Date.now() / 1000);
// Clé d'essai (32 octets), jamais la vraie clé du fix.
const CLÉ_ESSAI = Buffer.from('0123456789abcdef0123456789abcdef');
const CLÉ_ESSAI_B64 = CLÉ_ESSAI.toString('base64');
function attendantSignature(corps, cle = CLÉ_ESSAI) {
  const chaine = [corps.v, corps.b, corps.t, corps.ts, corps.i || 0].join('|');
  return createHmac('sha256', cle).update(chaine, 'utf8').digest('base64');
}
let RELEVE = {
  v: 1,
  genere: isoLocal(new Date(ts * 1000)),
  genere_ts: ts,
  total: 2,
  comptes: { blocked: 2 },
  boards: [{ slug: 'usine', nom: 'Usine', ouverts: 2 }, { slug: 'fix', nom: 'Fix', ouverts: 0 }],
  exclues: { terminees: 0, archivees: 0 },
  relais: { v: 4, topic: 'sujet-essai-signature', cle: CLÉ_ESSAI_B64 },
  cartes: [
    {
      id: 't_essai1', board: 'usine', board_nom: 'Usine', statut: 'blocked',
      titre: 'Carte bloquée sans choix', reprise: 'Décide du découpage.',
      detail: 'Détail de la carte simple.', choix: [], source: 'essai', source_ts: ts,
      maj_ts: ts, maj: 'à l’instant'
    },
    {
      id: 't_essai2', board: 'usine', board_nom: 'Usine', statut: 'blocked',
      titre: 'Carte bloquée avec choix', reprise: 'Choisis une option.',
      detail: 'Détail de la carte à choix.', choix: ['Oui', 'Non'], source: 'essai',
      source_ts: ts, maj_ts: ts, maj: 'à l’instant'
    }
  ]
};

const SHIM_VERROU = `
window.__posts = [];
(function () {
  var vrai = (typeof window.fetch === 'function') ? window.fetch.bind(window) : null;
  window.fetch = function (url, params) {
    var u = String(url);
    if (u.indexOf('ntfy.sh') >= 0) {
      window.__posts.push({ url: u, corps: params && params.body ? String(params.body) : '' });
      return Promise.resolve({ ok: true, status: 200 });
    }
    return vrai ? vrai(url, params) : Promise.reject(new Error('fetch absent'));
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
  recharger: function () { return Promise.resolve(true); },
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

async function centre(selecteur) {
  const r = await evaluer(`(() => {
    const e = document.querySelector(${JSON.stringify(selecteur)});
    if (!e) return null;
    const b = e.getBoundingClientRect();
    return { x: b.left + b.width / 2, y: b.top + b.height / 2, w: b.width, h: b.height };
  })()`);
  if (!r || r.w <= 0 || r.h <= 0) throw new Error('élément absent ou invisible : ' + selecteur);
  return r;
}

async function souris(type, x, y) {
  await commande('Input.dispatchMouseEvent', {
    type, x, y, button: 'left',
    buttons: type === 'mousePressed' ? 1 : 0,
    clickCount: 1
  }, session);
}

// Appui court : le clic du navigateur part normalement.
async function appuiCourt(selecteur) {
  const c = await centre(selecteur);
  await souris('mouseMoved', c.x, c.y);
  await souris('mousePressed', c.x, c.y);
  await dormir(80);
  await souris('mouseReleased', c.x, c.y);
  await dormir(40);
}

// Appui long réel (souris CDP) : 760 ms > 650 ms, puis relâchement et clic natif.
async function appuiLong(selecteur) {
  const c = await centre(selecteur);
  await souris('mouseMoved', c.x, c.y);
  await souris('mousePressed', c.x, c.y);
  await dormir(760);
  await souris('mouseReleased', c.x, c.y);
  await dormir(460);
}

// Appui long puis clic forcé sur le bouton d'origine (cas où le navigateur garde la
// cible du touchstart, y compris après réaffichage du panneau).
async function appuiLongPuisClic(selecteur) {
  await evaluer(`(() => {
    const e = document.querySelector(${JSON.stringify(selecteur)});
    window.__cible = e;
    e.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
  })()`);
  await dormir(720);
  await evaluer(`(() => {
    document.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0 }));
    if (window.__cible) window.__cible.click();
  })()`);
  await dormir(460);
}

const etat = () => evaluer('__carte()');
const posts = () => evaluer('window.__posts.length');
const dernierPost = () => evaluer('window.__posts.length ? window.__posts[window.__posts.length - 1] : null');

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
  let pret = await attendrePret();
  if (!pret) throw new Error('la carte n’est pas passée à l’état pret');

  // Vérifie qu'un message JSON est accepté par le vrai relais Python (signature et
  // tableau en liste blanche), avec la même clé d'essai.
  const PY_RELAIS = join(DOSSIER, 'outil');
  function relaisAccepte(message, cleB64) {
    const code = [
      'import base64, json, sys',
      'sys.path.insert(0, sys.argv[1])',
      'import relais_coches as r',
      'donnees = json.load(sys.stdin)',
      'coche, raison = r.analyser_message(donnees["message"], base64.b64decode(donnees["cle"]))',
      'print(json.dumps({"coche": list(coche) if coche else None, "raison": raison}))'
    ].join('\n');
    const res = spawnSync('python3', ['-c', code, PY_RELAIS], {
      input: JSON.stringify({ message, cle: cleB64 }), encoding: 'utf8'
    });
    if (res.status !== 0) throw new Error('relais Python : ' + res.stderr);
    return JSON.parse(res.stdout.trim());
  }

  // --- 1. la carte signe une réponse : numéro i, aucun texte, signature valide ----
  let e = await etat();
  verifie(e.carte.id === 't_essai1' && e.relais.pret === true, 'départ : carte simple, relais prêt');
  await evaluer("window.dispatchEvent(new Event('scrollDown'))");
  await dormir(50);
  e = await etat();
  verifie(e.carte.id === 't_essai2' && e.options.length === 2, 'carte à choix affichée (2 options)');

  await appuiCourt('#rep-liste .opt');
  e = await etat();
  verifie(e.vue === 'choix', 'la fiche de réponse s’ouvre');
  await appuiCourt('#c-liste .opt');
  await dormir(60);
  e = await etat();
  verifie(e.vue === 'liste' && e.reponse && e.reponse.texte === 'Oui', 'réponse « Oui » retenue');
  let p = await dernierPost();
  let corps = p ? JSON.parse(p.corps) : null;
  verifie((await posts()) === 1 && corps && corps.v === 4 && corps.g === 'reponse' &&
          corps.i === 1 && corps.c === undefined && corps.s === attendantSignature(corps),
          'la carte signe la réponse : v4, i=1, pas de texte, HMAC-SHA256 juste');
  let relais = relaisAccepte({ id: 'm1', event: 'message', message: p.corps }, CLÉ_ESSAI_B64);
  verifie(relais.coche && relais.coche[0] === 'usine' && relais.coche[1] === 't_essai2' &&
          relais.coche[3] === 1 && relais.coche[4] === 'reponse',
          'la signature JavaScript de la réponse est acceptée par le relais Python');

  // --- 2. la carte signe une coche ------------------------------------------------
  await evaluer("window.dispatchEvent(new Event('scrollUp'))");
  await dormir(50);
  e = await etat();
  verifie(e.carte.id === 't_essai1', 'retour sur la carte simple par molette');
  await appuiCourt('#case');
  await dormir(60);
  e = await etat();
  verifie(e.coche === true && e.coches === 1, 'coche posée sur la carte simple');
  verifie((await posts()) === 2, 'un POST de coche part');
  p = await dernierPost();
  corps = p ? JSON.parse(p.corps) : null;
  verifie(corps && corps.v === 4 && corps.g === 'coche' && corps.i === 0 &&
          corps.s === attendantSignature(corps),
          'la carte signe la coche : v4, i=0, HMAC-SHA256 juste');
  relais = relaisAccepte({ id: 'm2', event: 'message', message: p.corps }, CLÉ_ESSAI_B64);
  verifie(relais.coche && relais.coche[0] === 'usine' && relais.coche[1] === 't_essai1' &&
          relais.coche[3] === 0 && relais.coche[4] === 'coche',
          'la signature JavaScript de la coche est acceptée par le relais Python');
  // même message, mauvaise clé : refusé par le relais
  const autreCle = Buffer.alloc(32, 0x2a).toString('base64');
  relais = relaisAccepte({ id: 'm2', event: 'message', message: p.corps }, autreCle);
  verifie(relais.coche === null && relais.raison === 'signature invalide',
          'le relais Python refuse la même signature avec une autre clé');

  // --- 3. sans `cle` dans l'enveloppe : rien ne part, la carte le dit -------------
  RELEVE = JSON.parse(JSON.stringify(RELEVE));
  RELEVE.relais = { v: 4, topic: 'sujet-essai-signature', cle: '' };
  await commande('Page.reload', { ignoreCache: true }, session);
  pret = await attendrePret();
  if (!pret) throw new Error('la carte n’est pas passée à l’état pret après rechargement');
  e = await etat();
  verifie(e.relais.pret === false, 'sans clé : le relais n’est pas prêt');
  await appuiCourt('#case');
  await dormir(80);
  e = await etat();
  verifie((await posts()) === 0, 'sans clé : aucun POST ne part pour la coche');
  verifie(e.envoi && e.envoi.enFile === 0, 'sans clé : la file d’envoi reste vide');
  verifie((e.pied || '').includes('relais non configuré'), 'sans clé : la carte dit « relais non configuré » (' + e.pied + ')');

  await evaluer("window.dispatchEvent(new Event('scrollDown'))");
  await dormir(50);
  await appuiCourt('#rep-liste .opt');
  await appuiCourt('#c-liste .opt');
  await dormir(80);
  verifie((await posts()) === 0, 'sans clé : aucun POST ne part pour une réponse');
  verifie(e.envoi && e.envoi.enFile === 0, 'sans clé : rien en attente après une réponse');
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
