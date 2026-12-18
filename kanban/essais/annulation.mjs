// annulation.mjs — essai rejouable de l'annulation d'une coche (kanban r1).
//
// Sans réseau : `fetch` est simulé et le stockage local est une Map en mémoire.
//
//   node kanban/essais/annulation.mjs
//
// Vérifie les points de la carte :
//   1. décocher envoie un message d'annulation (v3, genre « annulation ») ;
//   2. décochée avant l'envoi, la coche sort de la file sans message ;
//   3. app.js branche l'annulation sur basculerCase et le pied de page ;
//   4. le relais (kanban/outil/relais_coches.py) lit v3 comme une annulation
//      (les tests unitaires sont dans kanban/outil/test_relais_annulation.py).

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ici = (nom) => fileURLToPath(new URL(nom, import.meta.url));
const FileEnvoi = require('../file_envoi.js');

const SUJET = 'sujet-relais-prive';
const CLE = 'usine/t_abc123';
const CORPS_ANNULATION = JSON.stringify({ v: 3, b: 'usine', t: 't_abc123', ts: 1 });

function stockage() {
  const m = new Map();
  return {
    lire: () => (m.has('file') ? m.get('file') : null),
    ecrire: (brut) => { m.set('file', brut); }
  };
}

function fetchSimule(mode) {
  const appels = [];
  const f = (url, params) => {
    appels.push({ url, params });
    if (f.mode === 'coupe') return Promise.reject(new Error('réseau coupé'));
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

const entreeAnnulation = () => ({
  cle: CLE, genre: 'annulation', b: 'usine', t: 't_abc123', corps: CORPS_ANNULATION
});
const entreeCoche = () => ({
  cle: CLE, genre: 'coche', b: 'usine', t: 't_abc123',
  corps: JSON.stringify({ v: 1, b: 'usine', t: 't_abc123', ts: 1 })
});

let n = 0;
const essai = async (titre, corps) => {
  n += 1;
  await corps();
  console.log(`ok ${n} — ${titre}`);
};

// --- 1. l'annulation part sur le sujet privé, avec son titre ---------------

await essai("une annulation part en POST v3 sur le sujet privé, titre « r1 annulation »", async () => {
  const st = stockage();
  const f = fetchSimule('ok');
  const { file, journal } = pile(st, f);

  const reste = await file.ajouter(entreeAnnulation());

  assert.equal(reste, false, 'la file est vide après le tour');
  assert.equal(f.appels.length, 1, 'un POST part');
  assert.equal(f.appels[0].url, `https://ntfy.sh/${SUJET}`);
  assert.equal(f.appels[0].params.method, 'POST');
  assert.equal(f.appels[0].params.headers['X-Title'], 'r1 annulation');
  assert.equal(f.appels[0].params.body, CORPS_ANNULATION);
  assert.equal(JSON.parse(f.appels[0].params.body).v, 3, 'message v3');
  assert.equal(file.enAttente(CLE), false);
  assert.equal(file.etat(CLE), 'envoyee');
  assert.deepEqual(journal.map((j) => j.genre), ['annulation', 'annulation']);
  assert.equal(FileEnvoi.libelle('annulation', 'envoyee'), 'annulation envoyée au fix');
  assert.equal(FileEnvoi.libelle('annulation', 'attente'), "en attente d'envoi");
});

await essai("une annulation coupée reste en file et repart seule au retour du réseau", async () => {
  const st = stockage();
  const f = fetchSimule('coupe');
  const { file } = pile(st, f);

  await file.ajouter(entreeAnnulation());
  assert.equal(file.enAttente(CLE), true);
  assert.equal(file.etat(CLE), 'attente');
  assert.equal(file.entrees()[0].genre, 'annulation');
  assert.equal(JSON.parse(st.lire())[0].genre, 'annulation');

  f.mode = 'ok';
  await file.reprendre();
  assert.equal(f.appels.length, 2);
  assert.equal(file.etat(CLE), 'envoyee');
  assert.equal(file.enAttente(CLE), false);
});

await essai("la coche puis l'annulation sur la même carte : la dernière remplace l'autre", async () => {
  const st = stockage();
  const f = fetchSimule('coupe');
  const { file } = pile(st, f);

  await file.ajouter(entreeCoche());
  await file.ajouter(entreeAnnulation());
  assert.equal(file.entrees().length, 1, 'une seule entrée par carte');
  assert.equal(file.entrees()[0].genre, 'annulation');
  assert.equal(file.entrees()[0].corps, CORPS_ANNULATION);

  // Décochée avant l'envoi d'une coche : elle sort de la file, aucun message.
  const st2 = stockage();
  const f2 = fetchSimule('coupe');
  const { file: file2 } = pile(st2, f2);
  await file2.ajouter(entreeCoche());
  assert.equal(file2.enAttente(CLE), true);
  assert.equal(file2.retirer(CLE), true);
  assert.equal(file2.entrees().length, 0);
  assert.equal(f2.appels.length, 1, 'seule la coche avait été tentée');
  assert.equal(JSON.parse(st2.lire()).length, 0);
});

// --- 3. app.js : décocher appelle l'annulation ------------------------------

await essai("app.js envoie v3 quand on décoche une coche déjà partie, et retire une coche en attente", async () => {
  const app = readFileSync(ici('../app.js'), 'utf8');

  // Le message d'annulation : v3, tableau et carte de la carte décochée.
  assert.match(app, /function envoyerAnnulation\(c\)/);
  assert.match(app, /v:\s*3,\s*b:\s*c\.board,\s*t:\s*c\.id,\s*ts:/);
  assert.match(app, /genre:\s*'annulation'/);

  // basculerCase : une coche encore en file sort sans message ; sinon annulation.
  const debut = app.indexOf('function basculerCase()');
  assert.ok(debut > 0, 'basculerCase présente');
  const fin = app.indexOf('// --- relais des coches', debut);
  const bloc = app.slice(debut, fin);
  assert.match(bloc, /genreEnFile\(k\)\s*===\s*'coche'/, 'distingue la coche encore en file');
  assert.match(bloc, /envoi\.retirer\(k\)/, 'retire la coche non partie');
  assert.match(bloc, /envoyerAnnulation\(c\)/, "envoie l'annulation sinon");

  // Pied de page : l'annulation a son message.
  assert.match(app, /'annulation envoyée au fix'/);
  assert.ok(!/fetch\s*\(/.test(app), "app.js n'appelle pas fetch directement");
  const version = readFileSync(ici('../VERSION'), 'utf8').trim();
  assert.ok(app.includes(`var VERSION = '${version}'`), 'version reportée dans app.js (' + version + ')');
});

// --- 4. le relais sait lire le message v3 -----------------------------------

await essai('le relais distingue le message v3 et ne le prend pas pour une coche', async () => {
  const relais = readFileSync(ici('../outil/relais_coches.py'), 'utf8');
  assert.match(relais, /VERSIONS\s*=\s*\(1,\s*2,\s*3\)/);
  assert.match(relais, /version == 3:\s*\n\s*return board, task, quand, "", "annulation"/);
  assert.match(relais, /"annulé sur le r1 le %s" % moment/);
  assert.match(relais, /MARQUES_COCHE\s*=\s*\("coché sur le r1", "choisi sur le r1"\)/);
  assert.match(relais, /\["comment", task, texte, "--author", "relais"\]/);
});

console.log(`annulation : ${n} essais, tous verts`);
