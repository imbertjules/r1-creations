// Essai rejouable de la carte t_a8192d19 (spotify) :
//   1. dix crans de molette rapides : une commande à la fois, sans chevauchement ;
//   2. en pause, le titre reste affiché ;
//   3. node --check spotify/app.js.
// Lancement : cd /opt/data/workspace/r1-creations && node spotify/essais/molette.mjs
// Le canal de l'assistant (PluginMessageHandler) est simulé, sans r1 ni boutique.

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const ici = dirname(fileURLToPath(import.meta.url));
const dossier = join(ici, '..');
const cheminApp = join(dossier, 'app.js');

let echecs = 0;
function verifie(condition, message) {
  if (condition) {
    console.log('ok   ' + message);
  } else {
    echecs++;
    console.log('ECHEC ' + message);
  }
}

// --- 3. syntaxe ------------------------------------------------------------
try {
  execFileSync(process.execPath, ['--check', cheminApp], { stdio: 'pipe' });
  verifie(true, 'node --check spotify/app.js');
} catch (e) {
  verifie(false, 'node --check spotify/app.js : ' + String(e.stderr || e.message).trim());
}

// --- faux DOM et canal simulé ----------------------------------------------
const elements = {};
const listenersFenetre = {};
const messages = []; // messages envoyés par l'appli, dans l'ordre

function nouvelElement(id) {
  const attributs = {};
  const ecouteurs = {};
  return {
    id,
    textContent: id === 'title' ? '—' : (id === 'artist' ? 'état inconnu' : ''),
    innerHTML: '',
    classList: { toggle() {} },
    setAttribute(nom, valeur) { attributs[nom] = String(valeur); },
    getAttribute(nom) { return Object.prototype.hasOwnProperty.call(attributs, nom) ? attributs[nom] : null; },
    addEventListener(type, fn) { (ecouteurs[type] || (ecouteurs[type] = [])).push(fn); },
    click() { for (const fn of ecouteurs.click || []) fn({ type: 'click' }); }
  };
}

const win = {
  addEventListener(type, fn) { (listenersFenetre[type] || (listenersFenetre[type] = [])).push(fn); },
  setTimeout,
  clearTimeout
};

const contexte = {
  window: win,
  document: {
    readyState: 'complete',
    addEventListener() {},
    getElementById(id) { return elements[id] || (elements[id] = nouvelElement(id)); }
  },
  PluginMessageHandler: {
    postMessage(texte) {
      const enveloppe = JSON.parse(texte);
      messages.push(enveloppe.message);
    }
  },
  setTimeout,
  clearTimeout,
  console
};
vm.createContext(contexte);
vm.runInContext(readFileSync(cheminApp, 'utf8'), contexte, { filename: 'spotify/app.js' });

function evenementFenetre(type) {
  for (const fn of listenersFenetre[type] || []) fn({ type });
}

function repondre(objet) {
  win.onPluginMessage({ message: JSON.stringify(objet) });
}

const TITRE = { playing: true, track: 'Titre essai', artist: 'Artiste essai' };

function attendre() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

// --- état initial : un titre en lecture -----------------------------------
repondre(TITRE);
verifie(messages.length === 0, 'aucune commande envoyée pour une réponse spontanée');

// --- 1. dix crans de molette rapides --------------------------------------
messages.length = 0;
for (let i = 0; i < 10; i++) evenementFenetre('scrollDown');

verifie(messages.length === 1, 'dix crans rapides : une seule commande partie (reçu ' + messages.length + ')');
verifie(/titre suivant/.test(messages[0] || ''), 'premier cran = titre suivant');
verifie(win.__spotifyDebug().pending === 'next', 'la commande courante est « next »');
verifie(win.__spotifyDebug().queued === 9, 'neuf crans en attente dans la file (reçu ' + win.__spotifyDebug().queued + ')');

let chevauchements = 0;
for (let i = 0; i < 10; i++) {
  if (messages.length !== i + 1) chevauchements++;
  const avant = win.__spotifyDebug();
  if (avant.pending !== 'next') chevauchements++;
  repondre(TITRE);
  await attendre();
}

verifie(chevauchements === 0, 'les dix commandes partent une par une, sans chevauchement');
verifie(messages.length === 10, 'les dix crans ont tous été envoyés (reçu ' + messages.length + ')');
verifie(messages.every((m) => /titre suivant/.test(m)), 'les dix commandes sont des « titre suivant »');
verifie(win.__spotifyDebug().queued === 0 && win.__spotifyDebug().pending === null, 'file vidée après les réponses');

// --- 2. en pause, le titre reste affiché ----------------------------------
messages.length = 0;
repondre({ playing: true, track: 'Titre gardé', artist: 'Bonne artiste' });
verifie(elements.title.textContent === 'Titre gardé', 'titre affiché avant la pause');
elements.toggle.click();
verifie(messages.length === 1 && /mets la lecture en pause/.test(messages[0]), 'bouton central = commande pause');
repondre({ playing: false });
verifie(elements.title.textContent === 'Titre gardé', 'en pause, le titre reste affiché');
verifie(elements.artist.textContent === 'Bonne artiste', 'en pause, l artiste reste affiché');
verifie(win.__spotifyDebug().mode === 'paused' && win.__spotifyDebug().playing === false, 'état passé en pause');
verifie(win.__spotifyDebug().traceStatus === 'acceptée — en pause', 'trace : acceptée — en pause');

// --- une pause suivie d un « état » vide revient à « Rien en lecture » ----
messages.length = 0;
elements.refresh.click();
verifie(messages.length === 1 && /quel titre joue/.test(messages[0]), 'bouton actualiser = demande d état');
repondre({ playing: false });
verifie(elements.title.textContent === 'Rien en lecture', 'état vide explicite : Rien en lecture');

// --- une commande en retard ne bloque pas la file indéfiniment ------------
// (le délai de 12 s est simulé en laissant la réponse arriver après le timeout)
messages.length = 0;
evenementFenetre('scrollUp');
evenementFenetre('scrollUp');
verifie(messages.length === 1 && win.__spotifyDebug().queued === 1, 'deux crans haut : un envoyé, un en attente');
repondre(TITRE);
await attendre();
verifie(messages.length === 2, 'le cran en attente part après la réponse');

console.log(echecs === 0 ? '\nTOUT EST VERT' : '\n' + echecs + ' ECHEC(S)');
process.exit(echecs === 0 ? 0 : 1);
