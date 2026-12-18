// attente_envoi.mjs — essai rejouable de la file d'envoi (kanban/file_envoi.js).
//
// Sans réseau : `fetch` est simulé (coupé, rétabli, ou qui ne répond jamais) et le
// stockage local est une simple Map en mémoire. Node seul, aucune dépendance :
//
//   cd /opt/data/workspace/r1-creations && node kanban/essais/attente_envoi.mjs
//
// Vérifie les points de la carte :
//   1. envoi coupé    : la carte est « en attente d'envoi », le POST a échoué ;
//   2. envoi rétabli  : un seul POST part, la carte passe « réponse envoyée » ;
//   3. rechargement   : la file est reprise du stockage local ;
//   4. délai maximal  : 10 s par envoi (DELAI_MAX) ;
//   5. branchement    : app.js branche la file sur « online » et « visibilitychange ».

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ici = (nom) => fileURLToPath(new URL(nom, import.meta.url));
const FileEnvoi = require('../file_envoi.js');

const SUJET = 'sujet-relais-prive';
const CLE = 'usine/t_abc123';

// --- faux stockage local (Map) et faux fetch -------------------------------

function stockage() {
  const m = new Map();
  return {
    m,
    lire: () => (m.has('file') ? m.get('file') : null),
    ecrire: (brut) => { m.set('file', brut); }
  };
}

// Le mode se lit sur la fonction elle-même : `f.mode = 'ok'` rétablit le réseau.
function fetchSimule(mode) {
  const appels = [];
  const f = (url, params) => {
    appels.push({ url, params });
    if (f.mode === 'coupe') return Promise.reject(new Error('réseau coupé'));
    if (f.mode === 'pend') return new Promise(() => {});
    if (f.mode === 'http500') return Promise.resolve({ ok: false, status: 500 });
    return Promise.resolve({ ok: true, status: 200 });
  };
  f.mode = mode;
  f.appels = appels;
  return f;
}

function pile(st, fetch, options = {}) {
  const journal = [];
  const file = FileEnvoi.creer({
    lire: st.lire,
    ecrire: st.ecrire,
    fetch,
    sujet: () => SUJET,
    ...options,
    surChangement: (e, resultat) => journal.push({ cle: e.cle, genre: e.genre, resultat })
  });
  file.charger();
  return { file, journal };
}

let n = 0;
const essai = async (titre, corps) => {
  n += 1;
  await corps();
  console.log(`ok ${n} — ${titre}`);
};

const attendre = (ms) => new Promise((r) => setTimeout(r, ms));

const CORPS_REPONSE = JSON.stringify({
  v: 4, g: 'reponse', b: 'usine', t: 't_abc123', ts: 1, i: 1, s: 'c2lnbmF0dXJl'
});
const CORPS_COCHE = JSON.stringify({
  v: 4, g: 'coche', b: 'usine', t: 't_abc123', ts: 1, i: 0, s: 'c2lnbmF0dXJl'
});

function entreeReponse() {
  return { cle: CLE, genre: 'reponse', b: 'usine', t: 't_abc123', corps: CORPS_REPONSE };
}
function entreeCoche() {
  return { cle: CLE, genre: 'coche', b: 'usine', t: 't_abc123', corps: CORPS_COCHE };
}

// --- 1. envoi coupé : la carte reste « en attente d'envoi » ----------------

await essai("envoi coupé : la carte affiche « en attente d'envoi » et l'entrée reste dans la file", async () => {
  const st = stockage();
  const f = fetchSimule('coupe');
  const { file, journal } = pile(st, f);

  const ok = await file.ajouter(entreeReponse());

  assert.equal(ok, false, "un envoi coupé rend false");
  assert.equal(f.appels.length, 1, 'un POST a été tenté');
  assert.equal(f.appels[0].url, `https://ntfy.sh/${SUJET}`);
  assert.equal(f.appels[0].params.method, 'POST');
  assert.equal(f.appels[0].params.headers['X-Title'], 'r1 réponse');
  assert.equal(f.appels[0].params.body, CORPS_REPONSE);
  assert.equal(file.enAttente(CLE), true, 'la carte reste en attente');
  assert.equal(file.etat(CLE), 'attente');
  assert.equal(FileEnvoi.libelle('reponse', 'attente'), "en attente d'envoi");
  assert.equal(file.entrees().length, 1, 'une entrée dans la file');
  assert.deepEqual(journal.map((j) => j.resultat), ['attente', 'echec']);
  assert.equal(file.dernierEnvoi().ok, false);
  assert.equal(file.dernierEnvoi().texte, '', 'v4 : le texte ne part plus, seul le numéro i');
  // la file est écrite en stockage local
  assert.equal(JSON.parse(st.lire()).length, 1);
  assert.equal(JSON.parse(st.lire())[0].cle, CLE);
});

// --- 3. la file survit à un rechargement de la page ------------------------

await essai('la file survit à un rechargement de la page', async () => {
  const st = stockage();
  const premier = pile(st, fetchSimule('coupe'));
  await premier.file.ajouter(entreeReponse());

  // rechargement : nouvelle instance sur le même stockage, aucune nouvelle tentative
  const second = pile(st, fetchSimule('coupe'));
  assert.equal(second.file.entrees().length, 1, 'entrée reprise du stockage');
  assert.equal(second.file.enAttente(CLE), true);
  assert.equal(second.file.etat(CLE), 'attente');
  assert.equal(FileEnvoi.libelle('reponse', second.file.etat(CLE)), "en attente d'envoi");
  assert.equal(second.file.entrees()[0].corps, CORPS_REPONSE);
  assert.equal(second.file.entrees()[0].genre, 'reponse');
  assert.equal(second.file.dernierEnvoi(), null, 'aucun envoi tenté avant reprise');
});

// --- 2. envoi rétabli : un seul POST, la carte passe « réponse envoyée » ---

await essai('envoi rétabli : un seul POST part et la carte affiche « réponse envoyée »', async () => {
  const st = stockage();
  await pile(st, fetchSimule('coupe')).file.ajouter(entreeReponse());

  // l'envoi revient : l'entrée est reprise, le POST part et aboutit
  const f = fetchSimule('ok');
  const apres = pile(st, f);
  const reste = await apres.file.reprendre();

  assert.equal(reste, false, 'la file est vide après le tour : rien de plus à envoyer');
  assert.equal(f.appels.length, 1, 'un seul POST part');
  assert.equal(f.appels[0].params.body, CORPS_REPONSE);
  assert.equal(apres.file.enAttente(CLE), false);
  assert.equal(apres.file.etat(CLE), 'envoyee');
  assert.equal(FileEnvoi.libelle('reponse', apres.file.etat(CLE)), 'réponse envoyée');
  assert.equal(apres.file.entrees().length, 0);
  assert.equal(JSON.parse(st.lire()).length, 0, 'la file vidée est réécrite vide');
  assert.equal(apres.file.dernierEnvoi().ok, true);
  assert.equal(apres.file.dernierEnvoi().choix, 1);
  assert.equal(apres.file.dernierEnvoi().texte, '');

  // un second déclenchement (online puis visibilitychange) ne renvoie rien
  await apres.file.reprendre();
  await apres.file.reprendre();
  assert.equal(f.appels.length, 1, 'toujours un seul POST au total');
  assert.equal(apres.journal.filter((j) => j.resultat === 'envoyee').length, 1);
});

await essai('deux réveils simultanés (online + premier plan) : un seul POST', async () => {
  const st = stockage();
  await pile(st, fetchSimule('coupe')).file.ajouter(entreeCoche());

  let liberer = null;
  const f = (url, params) => {
    f.appels.push({ url, params });
    return new Promise((r) => { liberer = () => r({ ok: true, status: 200 }); });
  };
  f.appels = [];
  const { file } = pile(st, f);
  const p1 = file.reprendre();
  const p2 = file.reprendre();
  await attendre(5);
  assert.equal(f.appels.length, 1, 'un seul POST en vol');
  assert.equal(f.appels[0].params.headers['X-Title'], 'r1 coche');
  liberer();
  await Promise.all([p1, p2]);
  assert.equal(f.appels.length, 1, 'pas de second POST après le succès');
  assert.equal(file.enAttente(CLE), false);
  assert.equal(file.etat(CLE), 'envoyee');
  assert.equal(FileEnvoi.libelle('coche', 'envoyee'), 'coche envoyée au fix');
});

// --- délai maximal de 10 s par envoi --------------------------------------

await essai('délai maximal de 10 s : un envoi qui ne répond jamais laisse la carte en attente', async () => {
  assert.equal(FileEnvoi.DELAI_MAX, 10000);
  const st = stockage();
  await pile(st, fetchSimule('coupe')).file.ajouter(entreeReponse());

  const f = fetchSimule('pend');
  const { file } = pile(st, f, { delaiMax: 40 });
  const t0 = Date.now();
  const ok = await file.reprendre();
  const ecoule = Date.now() - t0;
  assert.equal(ok, false, "l'envoi expiré compte comme échoué");
  assert.equal(f.appels.length, 1);
  assert.ok(ecoule >= 30 && ecoule < 2000, `expiration après le délai (${ecoule} ms)`);
  assert.equal(file.enAttente(CLE), true, "l'entrée reste dans la file");
  assert.equal(file.etat(CLE), 'attente');
  assert.equal(file.dernierEnvoi().ok, false);
  assert.equal(FileEnvoi.libelle('reponse', file.etat(CLE)), "en attente d'envoi");
});

await essai("un relais en erreur 500 laisse la carte en attente, puis un nouvel essai l'envoie", async () => {
  const st = stockage();
  const f = fetchSimule('http500');
  const { file } = pile(st, f);
  await file.ajouter(entreeCoche());
  assert.equal(file.enAttente(CLE), true);
  assert.equal(f.appels.length, 1);

  f.mode = 'ok';
  await file.reprendre();
  assert.equal(f.appels.length, 2);
  assert.equal(file.enAttente(CLE), false);
  assert.equal(file.etat(CLE), 'envoyee');
});

await essai("décocher avant l'envoi retire l'entrée de la file", async () => {
  const st = stockage();
  const { file } = pile(st, fetchSimule('coupe'));
  await file.ajouter(entreeCoche());
  assert.equal(file.enAttente(CLE), true);
  assert.equal(file.retirer(CLE), true);
  assert.equal(file.enAttente(CLE), false);
  assert.equal(file.etat(CLE), null);
  assert.equal(JSON.parse(st.lire()).length, 0);
  assert.equal(file.retirer(CLE), false, 'retirer deux fois ne casse rien');
});

await essai("un nouveau choix remplace l'entrée en attente (pas de doublon)", async () => {
  const st = stockage();
  const { file } = pile(st, fetchSimule('coupe'));
  await file.ajouter(entreeReponse());
  await file.ajouter({
    cle: CLE, genre: 'reponse', b: 'usine', t: 't_abc123',
    corps: JSON.stringify({ v: 4, g: 'reponse', b: 'usine', t: 't_abc123', ts: 2, i: 2, s: 'c2lnbmF0dXJl' })
  });
  assert.equal(file.entrees().length, 1);
  assert.equal(JSON.parse(file.entrees()[0].corps).i, 2);
  assert.equal(JSON.parse(file.entrees()[0].corps).c, undefined);
  assert.equal(JSON.parse(st.lire()).length, 1);
});

// --- 5. app.js et index.html branchent la file -----------------------------

await essai('app.js branche la file sur le réseau et le premier plan, index.html charge file_envoi.js', async () => {
  const app = readFileSync(ici('../app.js'), 'utf8');
  const html = readFileSync(ici('../index.html'), 'utf8');
  const mod = readFileSync(ici('../file_envoi.js'), 'utf8');

  assert.match(app, /FileEnvoi\.creer\(/);
  assert.match(app, /addEventListener\('online'/);
  assert.match(app, /addEventListener\('visibilitychange'/);
  assert.match(app, /\.reprendre\(\)/);
  assert.ok(!/fetch\s*\(/.test(app), "app.js n'appelle plus fetch directement");
  assert.ok(/script src="file_envoi\.js"/.test(html), 'index.html charge file_envoi.js');
  assert.ok(html.indexOf('file_envoi.js') < html.indexOf('app.js'), 'file_envoi.js avant app.js');
  assert.match(mod, /DELAI_MAX = 10000/);
});

console.log(`attente_envoi : ${n} essais, tous verts`);
