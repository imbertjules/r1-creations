#!/usr/bin/env node
// Essai rejouable de la carte Appel (ptt), sans navigateur ni dependance.
// Les API du r1 (micro, reconnaissance vocale, PluginMessageHandler, minuteries)
// sont simulees ; le code teste est bien ptt/app.js.
//
// Usage : node ptt/essais/parcours.mjs

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ICI = path.dirname(fileURLToPath(import.meta.url));
const FICHIER_APP = path.resolve(ICI, '..', 'app.js');
const FICHIER_CSS = path.resolve(ICI, '..', 'style.css');

let echecs = 0;

function verifier(nom, condition, detail) {
  if (condition) {
    console.log(`OK — ${nom}`);
  } else {
    echecs++;
    console.log(`ÉCHEC — ${nom}${detail ? ` : ${detail}` : ''}`);
  }
}

class FauxElement {
  constructor(id) {
    this.id = id;
    this.textContent = '';
    this.hidden = false;
    this.value = '';
    this.attributes = {};
    this.ecouteurs = {};
    this.scrollTop = 0;
    this.style = {
      valeurs: {},
      setProperty(cle, valeur) { this.valeurs[cle] = valeur; }
    };
  }
  setAttribute(cle, valeur) { this.attributes[cle] = String(valeur); }
  getAttribute(cle) { return Object.prototype.hasOwnProperty.call(this.attributes, cle) ? this.attributes[cle] : null; }
  addEventListener(type, fn) { (this.ecouteurs[type] = this.ecouteurs[type] || []).push(fn); }
  click() { for (const fn of this.ecouteurs.click || []) fn({ preventDefault() {} }); }
}

class FausseReconnaissance {
  constructor() {
    this.onresult = null;
    this.onerror = null;
    this.onend = null;
    this.started = false;
    this.aborted = false;
  }
  start() { this.started = true; }
  abort() { this.aborted = true; }
}

function horlogeFactice() {
  let maintenant = 0;
  let suivant = 1;
  const minuteries = new Map();

  function setTimeoutF(fn, delai = 0) {
    const id = suivant++;
    minuteries.set(id, { a: maintenant + Math.max(0, Number(delai) || 0), fn, periode: null });
    return id;
  }
  function setIntervalF(fn, delai = 0) {
    const periode = Math.max(1, Number(delai) || 1);
    const id = suivant++;
    minuteries.set(id, { a: maintenant + periode, fn, periode });
    return id;
  }
  function clearF(id) { minuteries.delete(id); }

  function avancer(ms) {
    const cible = maintenant + ms;
    let garde = 0;
    for (;;) {
      let choisi = null;
      let choisiId = 0;
      for (const [id, m] of minuteries) {
        if (m.a > cible) continue;
        if (!choisi || m.a < choisi.a || (m.a === choisi.a && id < choisiId)) {
          choisi = m;
          choisiId = id;
        }
      }
      if (!choisi) break;
      maintenant = choisi.a;
      if (choisi.periode) choisi.a = maintenant + choisi.periode;
      else minuteries.delete(choisiId);
      choisi.fn();
      if (++garde > 10000) throw new Error('boucle de minuteries');
    }
    maintenant = cible;
  }

  return {
    get maintenant() { return maintenant; },
    setTimeout: setTimeoutF,
    setInterval: setIntervalF,
    clearTimeout: clearF,
    clearInterval: clearF,
    avancer
  };
}

function chargerApp(source) {
  const horloge = horlogeFactice();
  const ids = ['app', 'status', 'timer', 'dial', 'question', 'answer', 'manual',
    'talk', 'kbd', 'typed', 'typedSend'];
  const elements = {};
  for (const id of ids) elements[id] = new FauxElement(id);
  elements.manual.hidden = true;

  const micCalls = [];
  const messages = [];
  const contexte = {
    console,
    JSON,
    Promise,
    Uint8Array,
    Date: { now: () => horloge.maintenant },
    setTimeout: horloge.setTimeout,
    setInterval: horloge.setInterval,
    clearTimeout: horloge.clearTimeout,
    clearInterval: horloge.clearInterval,
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
    addEventListener: () => {},
    SpeechRecognition: FausseReconnaissance,
    PluginMessageHandler: {
      postMessage(texte) { messages.push(JSON.parse(texte)); }
    },
    document: {
      readyState: 'complete',
      getElementById: (id) => elements[id] || null,
      addEventListener: () => {}
    },
    navigator: {
      mediaDevices: {
        getUserMedia(contraintes) {
          return new Promise((resolve, reject) => micCalls.push({ resolve, reject, contraintes }));
        }
      }
    }
  };
  contexte.window = contexte;
  contexte.globalThis = contexte;

  vm.createContext(contexte);
  vm.runInContext(source, contexte, { filename: 'ptt/app.js' });
  return { api: contexte.window.__appel, elements, horloge, micCalls, messages };
}

async function viderMicrotaches() {
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
}

function fluxFactice() {
  const piste = { stopped: false, stop() { this.stopped = true; } };
  return { tracks: [piste], getTracks() { return this.tracks; } };
}

function regleCss(css, selecteur) {
  const echappe = selecteur.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = css.match(new RegExp(echappe + '\\s*\\{([^}]*)\\}'));
  return m ? m[1].replace(/\s+/g, ' ').trim() : '';
}

async function essaiVeilleReprise(source) {
  const h = chargerApp(source);
  h.api.config.idleLimit = 5000;

  h.api.start();
  verifier('session ouverte', h.api.dump().session === true);

  h.horloge.avancer(1000);
  h.api.heard('première phrase', true);
  h.horloge.avancer(h.api.config.endGap);
  verifier('phrase envoyée à l assistant', h.messages.length === 1,
    `${h.messages.length} message(s)`);

  const longue = Array.from({ length: 20 }, () => 'mot').join(' ');
  h.api.answer(longue);
  h.horloge.avancer(Math.max(h.api.config.minSpeak,
    longue.split(/\s+/).length * h.api.config.msPerWord + 700));

  const reprise = h.api.dump();
  verifier('écoute reprise après la réponse',
    reprise.session === true && reprise.mode === 'listening',
    `mode=${reprise.mode}, session=${reprise.session}`);

  // La veille se déclenche toutes les 2 s. Sans remise à zéro, le temps de la
  // réponse (8,7 s) dépasse la limite et ferme la session dès le premier tour.
  h.horloge.avancer(2500);
  const apres = h.api.dump();
  verifier('minuteur de veille reparti de zéro à la reprise',
    apres.session === true && apres.mode === 'listening',
    `mode=${apres.mode}, session=${apres.session}`);
}

async function essaiMicroReferme(source) {
  const h = chargerApp(source);
  h.api.start();
  verifier('getUserMedia demandé à l ouverture', h.micCalls.length === 1);

  const flux = fluxFactice();
  h.api.stop();
  h.micCalls[0].resolve(flux);
  await viderMicrotaches();

  verifier('pistes arrêtées si la session est fermée avant la réponse du micro',
    flux.tracks.every((p) => p.stopped === true));
  verifier('flux tardif non gardé', h.api.dump().micOpen === false);

  const h2 = chargerApp(source);
  h2.api.start();
  h2.api.stop();
  h2.micCalls[0].reject(new Error('refus'));
  await viderMicrotaches();
  const d2 = h2.api.dump();
  verifier('refus tardif du micro sans clavier imposé',
    d2.manual === false && !/Micro refusé/.test(d2.status || ''),
    `manual=${d2.manual}, status=${d2.status}`);
}

async function essaiReponseDefilante(source) {
  const css = await readFile(FICHIER_CSS, 'utf8');
  const zone = regleCss(css, '.line.a');
  const panneau = regleCss(css, '.panel');

  verifier('zone de réponse défilante à la molette',
    /overflow-y\s*:\s*auto/.test(zone), zone);
  verifier('réponse sans plafond de 44 px',
    /max-height\s*:\s*none/.test(zone), zone);
  verifier('réponse prend la place restante',
    /flex\s*:\s*1 1 auto/.test(zone) && /min-height\s*:\s*0/.test(zone), zone);
  verifier('panneau autorisé à rétrécir',
    /min-height\s*:\s*0/.test(panneau), panneau);

  const h = chargerApp(source);
  const longue = Array.from({ length: 80 },
    () => 'Une réponse longue reste lisible.').join(' ');
  h.api.answer(longue);
  const d = h.api.dump();
  verifier('réponse longue affichée en entier', d.answer === longue,
    `${(d.answer || '').length} caractère(s) sur ${longue.length}`);
  verifier('réponse ramenée en haut à l arrivée', h.elements.answer.scrollTop === 0);
}

const source = await readFile(FICHIER_APP, 'utf8');

console.log('Essai Appel (ptt) — parcours simulé\n');
await essaiVeilleReprise(source);
await essaiMicroReferme(source);
await essaiReponseDefilante(source);

if (echecs > 0) {
  console.error(`\n${echecs} échec(s) : la carte n est pas prête.`);
  process.exit(1);
}
console.log('\nOK — veille, micro et réponse longue vérifiés.');
