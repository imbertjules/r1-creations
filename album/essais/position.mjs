#!/usr/bin/env node
// Essai rejouable de la carte « album » : la position affichee est gardee quand
// la reponse du reseau arrive apres l affichage du cache.
//
// Usage : node album/essais/position.mjs  (depuis la racine du depot)
// Aucune dependance : album/app.js est execute tel quel dans une copie du DOM
// en memoire (window, document, localStorage, fetch pilote par l essai).

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';

const ICI = dirname(fileURLToPath(import.meta.url));
const DOSSIER = join(ICI, '..');
const SOURCE = readFileSync(join(DOSSIER, 'app.js'), 'utf8');
const DONNEES = JSON.parse(readFileSync(join(DOSSIER, 'data.json'), 'utf8'));
const KEY_CACHE = 'r1.album.cache.v1';

const IMAGES = DONNEES.images.map((it) => ({ fichier: it.fichier, titre: it.titre }));
const V = String(DONNEES.v || '');
const MAJ = DONNEES.maj || null;

let echecs = 0;
function verifier(condition, message) {
  if (condition) {
    console.log('  ok   ' + message);
  } else {
    echecs += 1;
    console.log('  ECHEC ' + message);
  }
}

const attendre = async (n = 6) => {
  for (let k = 0; k < n; k += 1) await new Promise((r) => setImmediate(r));
};

function element(id) {
  const attributs = new Map();
  const e = {
    id,
    textContent: '',
    hidden: false,
    style: {},
    alt: '',
    naturalWidth: 240,
    naturalHeight: 282,
    onload: null,
    onerror: null,
    _src: '',
    _ecouteurs: {},
    getAttribute(nom) {
      if (nom === 'src') return this._src || null;
      return attributs.has(nom) ? attributs.get(nom) : null;
    },
    setAttribute(nom, valeur) {
      attributs.set(nom, String(valeur));
      if (nom === 'src') this._src = String(valeur);
    },
    addEventListener(type, fn) {
      (this._ecouteurs[type] = this._ecouteurs[type] || []).push(fn);
    },
    cliquer(ev) {
      (this._ecouteurs.click || []).forEach((fn) => fn(ev || {}));
    },
  };
  Object.defineProperty(e, 'src', {
    get() { return this._src; },
    set(v) { this._src = String(v); },
  });
  return e;
}

function creerApp(listeCache) {
  const ids = ['ecran', 'prog-i', 'photo', 'n', 'tot', 'mode', 'titre',
    'voile-titre', 'voile-note', 'voile-aide', 'case', 'case-lib'];
  const elements = {};
  ids.forEach((id) => { elements[id] = element(id); });

  const stockage = new Map();
  const ecouteurs = {};
  const requetes = [];
  if (listeCache) {
    const bloc = { v: 1, maj: MAJ, lu: '15/12 21 h', version: V, images: listeCache };
    stockage.set(KEY_CACHE, Buffer.from(JSON.stringify(bloc), 'utf8').toString('base64'));
  }

  const fenetre = {
    addEventListener(type, fn) {
      (ecouteurs[type] = ecouteurs[type] || []).push(fn);
    },
    localStorage: {
      getItem: (cle) => (stockage.has(cle) ? stockage.get(cle) : null),
      setItem: (cle, valeur) => { stockage.set(cle, String(valeur)); },
    },
    fetch(url) {
      const requete = { url };
      requete.promesse = new Promise((resoudre, rejeter) => {
        requete.resoudre = resoudre;
        requete.rejeter = rejeter;
      });
      requetes.push(requete);
      return requete.promesse;
    },
    AbortController,
  };

  class ImageFactice {
    constructor() { this.onload = null; this.onerror = null; this._src = ''; }
    get src() { return this._src; }
    set src(v) { this._src = v; }
    decode() { return Promise.resolve(); }
  }

  const contexte = vm.createContext({
    window: fenetre,
    document: {
      readyState: 'complete',
      getElementById: (id) => elements[id] || null,
      addEventListener() {},
    },
    Image: ImageFactice,
    btoa, atob, escape, unescape,
    setTimeout, clearTimeout,
    console,
  });
  vm.runInContext(SOURCE, contexte, { filename: 'album/app.js' });

  return { fenetre, elements, ecouteurs, requetes, stockage };
}

function appeler(app, evenement) {
  (app.ecouteurs[evenement] || []).forEach((fn) => fn({ preventDefault() {} }));
}

// L image affichee finit de charger (onload du vrai code).
function imagePrete(app) {
  const photo = app.elements.photo;
  if (photo.onload) photo.onload();
}

function reponse(donnees) {
  return { ok: true, status: 200, json: async () => donnees };
}

// Deplace l affichage jusqu a l image voulue, par la molette (vrai chemin).
async function allerA(app, cible) {
  let garde = 0;
  while (app.fenetre.__album().index !== cible && garde < 30) {
    appeler(app, 'scrollDown');
    imagePrete(app);
    await attendre(2);
    garde += 1;
  }
}

async function demarrer(listeCache) {
  const app = creerApp(listeCache);
  await attendre();
  imagePrete(app);
  await attendre(2);
  return app;
}

function etat(app) {
  return app.fenetre.__album();
}

// --- 1. Le reseau repond apres le cache : la 5e image reste affichee ---------

async function essaiReseauApresCache() {
  console.log('1. cache affiche, molette jusqu a la 5e image, puis reponse du reseau');
  const app = await demarrer(IMAGES);
  verifier(etat(app).etat === 'pret', 'le cache est affiche (etat pret)');
  verifier(etat(app).index === 0, 'le cache commence sur la 1re image');
  const requete = app.requetes[0];
  verifier(!!requete, 'la requete du reseau est partie apres le cache');

  await allerA(app, 4);
  await attendre(2);
  verifier(etat(app).index === 4, 'la molette a amene a la 5e image (index 4)');
  verifier(etat(app).compteur === '05/09', 'compteur 05/09 avant la reponse');
  verifier(etat(app).fichier === IMAGES[4].fichier, 'fichier affiche : ' + IMAGES[4].fichier);
  const srcAvant = etat(app).src;

  // La reponse du reseau arrive, meme liste et meme version.
  requete.resoudre(reponse({ maj: MAJ, v: V, images: IMAGES }));
  await attendre();

  verifier(etat(app).index === 4, 'la 5e image reste affichee apres la reponse du reseau');
  verifier(etat(app).compteur === '05/09', 'compteur toujours 05/09');
  verifier(etat(app).titre === IMAGES[4].titre, 'titre toujours celui de la 5e image');
  verifier(etat(app).fichier === IMAGES[4].fichier, 'meme fichier affiche');
  verifier(etat(app).etat === 'pret', 'l image reste affichee sans repasser par le chargement');
  verifier(etat(app).src === srcAvant, 'pas de rechargement de l image (meme adresse)');
  verifier(etat(app).frais === true, 'la liste est marquee fraiche');
}

// --- 2. L image affichee n existe plus : on reste sur la plus proche --------

async function essaiImageDisparue() {
  console.log('2. l image affichee n existe plus dans la nouvelle liste');
  const app = await demarrer(IMAGES);
  const requete = app.requetes[0];
  await allerA(app, 4);
  await attendre(2);
  const affichee = etat(app).fichier;

  // Nouvelle liste de 3 images, sans l image affichee.
  const courte = IMAGES.slice(0, 3).filter((it) => it.fichier !== affichee);
  requete.resoudre(reponse({ maj: MAJ, v: '2026-12-18', images: courte }));
  await attendre();
  imagePrete(app);
  await attendre(2);

  verifier(etat(app).total === courte.length, 'la nouvelle liste est prise en compte (' + courte.length + ' images)');
  verifier(etat(app).index === courte.length - 1, 'on reste sur la plus proche : la derniere (index ' + (courte.length - 1) + ')');
  verifier(etat(app).fichier === courte[courte.length - 1].fichier, 'fichier affiche : ' + courte[courte.length - 1].fichier);
  verifier(etat(app).compteur === '03/03', 'compteur 03/03');
}

async function essaiImageRetireeMemeRang() {
  console.log('2 bis. l image affichee est retiree, la liste garde sa longueur');
  const app = await demarrer(IMAGES);
  const requete = app.requetes[0];
  await allerA(app, 4);
  await attendre(2);
  const affichee = etat(app).fichier;

  const sans = IMAGES.filter((it) => it.fichier !== affichee);
  sans.push({ fichier: 'images/nouvelle.webp', titre: 'Nouvelle' });
  requete.resoudre(reponse({ maj: MAJ, v: V, images: sans }));
  await attendre();
  imagePrete(app);
  await attendre(2);

  verifier(etat(app).fichier !== affichee, 'l ancienne image n est plus affichee');
  verifier(etat(app).index === 4, 'on garde le meme rang (index 4), l image voisine');
  verifier(etat(app).fichier === sans[4].fichier, 'fichier affiche : ' + sans[4].fichier);
}

// --- 3. L image affichee a bouge dans la liste : on la suit ----------------

async function essaiImageDeplacee() {
  console.log('3. l image affichee est toujours la, a une autre place');
  const app = await demarrer(IMAGES);
  const requete = app.requetes[0];
  await allerA(app, 4);
  await attendre(2);
  const affichee = etat(app).fichier;

  const tournee = IMAGES.slice(4).concat(IMAGES.slice(0, 4));
  requete.resoudre(reponse({ maj: MAJ, v: V, images: tournee }));
  await attendre();
  imagePrete(app);
  await attendre(2);

  verifier(etat(app).index === 0, 'la meme image est suivie a sa nouvelle place (index 0)');
  verifier(etat(app).fichier === affichee, 'fichier affiche : ' + affichee);
  verifier(etat(app).compteur === '01/09', 'compteur 01/09');
}

// --- 4. Sans cache, la premiere liste s affiche normalement ------------------

async function essaiSansCache() {
  console.log('4. sans cache : la liste du reseau s affiche a la 1re image');
  const app = creerApp(null);
  await attendre();
  verifier(etat(app).etat === 'chargement', 'etat chargement avant la reponse');
  app.requetes[0].resoudre(reponse({ maj: MAJ, v: V, images: IMAGES }));
  await attendre();
  imagePrete(app);
  await attendre(2);
  verifier(etat(app).etat === 'pret', 'image affichee');
  verifier(etat(app).index === 0 && etat(app).compteur === '01/09', '1re image, compteur 01/09');
  verifier(etat(app).frais === true, 'liste fraiche');
}

await essaiReseauApresCache();
await essaiImageDisparue();
await essaiImageRetireeMemeRang();
await essaiImageDeplacee();
await essaiSansCache();

console.log('');
if (echecs) {
  console.log(echecs + ' verification(s) en echec');
  process.exit(1);
}
console.log('position : toutes les verifications passent');
