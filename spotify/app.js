(function () {
  'use strict';

  // Mesure du 15/12/2026 sur la page en ligne : le SDK ne donne aucun canal
  // pour piloter la musique du r1. PluginMessageHandler n'envoie qu'un texte a
  // l'assistant (useLLM) et renvoie sa reponse. On garde donc les commandes,
  // mais l'ecran montre a chaque fois ce qui s'est reellement passe :
  // envoyee / acceptee / refusee / sans reponse.

  var JSON_STATE = '{"playing":true,"track":"...","artist":"..."}';
  var JSON_REFUS = '{"refus":"raison courte"}';

  var CMD = {
    pause: 'Spotify : mets la lecture en pause. Reponds uniquement par un JSON {"playing":false} si c\'est fait, sinon ' + JSON_REFUS + '.',
    resume: 'Spotify : reprends la lecture Spotify. Reponds uniquement par un JSON ' + JSON_STATE + ' si c\'est fait, sinon ' + JSON_REFUS + '.',
    next: 'Spotify : passe au titre suivant. Reponds uniquement par un JSON ' + JSON_STATE + ' si c\'est fait, sinon ' + JSON_REFUS + '.',
    prev: 'Spotify : reviens au debut du titre, ou au titre precedent. Reponds uniquement par un JSON ' + JSON_STATE + ' si c\'est fait, sinon ' + JSON_REFUS + '.',
    now: 'Spotify : quel titre joue en ce moment ? Reponds uniquement par un JSON ' + JSON_STATE + ' ou {"playing":false} si rien ne joue.'
  };

  var LABEL = { pause: 'Pause', resume: 'Lecture', next: 'Suivant', prev: 'Précédent', now: 'État' };
  var VERSION = '1.1.0';
  var ACK_TIMEOUT = 12000;
  var MAX_QUEUE = 20;

  var state = { mode: 'idle', playing: false, pending: null };
  var queue = [];
  var ackTimer = 0;
  var el = {};

  function $(id) { return document.getElementById(id); }

  function setMode(mode) {
    state.mode = mode;
    el.app.setAttribute('data-state', mode);
    el.toggle.classList.toggle('busy', mode === 'sending');
  }

  function trace(kind, cmd, status) {
    el.trace.setAttribute('data-kind', kind);
    el.tcmd.textContent = cmd ? '→ ' + cmd : 'Aucune commande';
    el.tst.textContent = status || '—';
  }

  function showTrack(track, artist, playing) {
    el.title.textContent = track || 'Titre inconnu';
    el.artist.textContent = artist || 'Spotify';
    state.playing = playing !== false;
    el.toggle.innerHTML = state.playing ? '&#10074;&#10074;' : '&#9654;';
    setMode(state.playing ? 'playing' : 'paused');
  }

  function showIdle() {
    el.title.textContent = 'Rien en lecture';
    el.artist.textContent = 'Spotify hors du r1';
    state.playing = false;
    el.toggle.innerHTML = '&#9654;';
  }

  // En pause, le titre et l'artiste restent affichés : on ne remet le
  // lecteur à "Rien en lecture" que lorsque Spotify dit qu'il ne joue rien.
  function showPaused() {
    state.playing = false;
    el.toggle.innerHTML = '&#9654;';
    setMode('paused');
    if (!el.title.textContent || el.title.textContent === '—' || el.title.textContent === 'Rien en lecture') {
      el.title.textContent = 'Titre inconnu';
      el.artist.textContent = 'Spotify';
    }
  }

  function available() {
    return typeof PluginMessageHandler !== 'undefined';
  }

  // Une seule commande à la fois : tant qu'une réponse n'est pas arrivée
  // (ou le délai de 12 s écoulé), les commandes suivantes attendent leur tour.
  function sendNow(kind) {
    if (!available()) {
      setMode('error');
      trace('refused', LABEL[kind], 'pas de canal assistant');
      return false;
    }

    try {
      PluginMessageHandler.postMessage(JSON.stringify({
        message: CMD[kind],
        useLLM: true,
        wantsR1Response: false,
        wantsJournalEntry: false
      }));
    } catch (e) {
      setMode('error');
      trace('refused', LABEL[kind], 'envoi impossible');
      return false;
    }

    clearTimeout(ackTimer);
    state.pending = kind;
    setMode('sending');
    trace('sent', LABEL[kind], 'envoyée…');

    ackTimer = setTimeout(function () {
      if (state.pending) {
        state.pending = null;
        setMode('error');
        trace('timeout', LABEL[kind], 'sans réponse (12 s)');
        drain();
      }
    }, ACK_TIMEOUT);

    return true;
  }

  function drain() {
    while (!state.pending && queue.length) {
      if (sendNow(queue.shift())) return;
    }
  }

  function send(kind) {
    if (state.pending) {
      if (queue.length < MAX_QUEUE) queue.push(kind);
      return false;
    }
    return sendNow(kind);
  }

  function toggle() {
    if (state.pending) return;
    send(state.playing ? 'pause' : 'resume');
  }

  function parse(data) {
    var raw = null;
    if (data && data.data !== undefined && data.data !== null && data.data !== '') raw = data.data;
    else if (data && data.message) raw = data.message;

    if (raw && typeof raw === 'object') return { obj: raw, text: '' };
    if (typeof raw !== 'string') return { obj: null, text: '' };

    var text = raw.trim();
    var start = text.indexOf('{');
    var end = text.lastIndexOf('}');
    if (start !== -1 && end > start) {
      try {
        return { obj: JSON.parse(text.slice(start, end + 1)), text: text };
      } catch (e) { /* pas du JSON */ }
    }
    return { obj: null, text: text };
  }

  function looksRefused(text) {
    return /(ne peu[xt]|impossible|pas possible|cannot|can't|pas d'acc|aucun acc|je n'ai pas|non autoris|pas de contr)/i.test(text);
  }

  function handle(data, pending) {
    var parsed = parse(data);
    var obj = parsed.obj;
    var label = pending ? LABEL[pending] : 'Réponse';

    if (obj) {
      var refus = obj.refus || obj.error;
      if (refus) {
        setMode('error');
        trace('refused', label, 'refusée : ' + String(refus).replace(/\s+/g, ' ').slice(0, 40));
        return;
      }
      if (obj.track) {
        showTrack(obj.track, obj.artist, obj.playing);
        trace('accepted', label, 'acceptée — ' + String(obj.track).slice(0, 24));
        return;
      }
      if (obj.playing === false || obj.track === null) {
        if (pending === 'now') {
          showIdle();
          setMode('idle');
          trace('accepted', label, 'acceptée — rien en lecture');
        } else {
          showPaused();
          trace('accepted', label, pending === 'pause' ? 'acceptée — en pause' : 'acceptée');
        }
        return;
      }
      setMode(state.playing ? 'playing' : 'idle');
      trace('accepted', label, 'acceptée');
      return;
    }

    if (parsed.text) {
      if (looksRefused(parsed.text)) {
        setMode('error');
        trace('refused', label, 'refusée : ' + parsed.text.replace(/\s+/g, ' ').slice(0, 40));
        return;
      }
      setMode(state.playing ? 'playing' : 'idle');
      trace('answered', label, 'réponse : ' + parsed.text.replace(/\s+/g, ' ').slice(0, 34));
      return;
    }

    setMode(state.playing ? 'playing' : 'idle');
    trace('answered', label, 'réponse vide');
  }

  window.onPluginMessage = function (data) {
    var pending = state.pending;
    state.pending = null;
    clearTimeout(ackTimer);
    handle(data, pending);
    drain();
  };

  function init() {
    el.app = $('app');
    el.title = $('title');
    el.artist = $('artist');
    el.toggle = $('toggle');
    el.trace = $('trace');
    el.tcmd = $('tcmd');
    el.tst = $('tst');

    $('prev').addEventListener('click', function () { send('prev'); });
    $('next').addEventListener('click', function () { send('next'); });
    $('refresh').addEventListener('click', function () { send('now'); });
    el.toggle.addEventListener('click', toggle);

    window.addEventListener('sideClick', toggle);
    window.addEventListener('scrollUp', function () { send('prev'); });
    window.addEventListener('scrollDown', function () { send('next'); });

    if (!available()) {
      setMode('idle');
      trace('none', '', 'hors du r1 : pas de canal');
      return;
    }
    trace('none', '', 'prêt');
  }

  window.__spotifyDebug = function () {
    return {
      mode: state.mode,
      playing: state.playing,
      pending: state.pending,
      queued: queue.length,
      version: VERSION,
      title: el.title ? el.title.textContent : null,
      artist: el.artist ? el.artist.textContent : null,
      traceCmd: el.tcmd ? el.tcmd.textContent : null,
      traceStatus: el.tst ? el.tst.textContent : null,
      traceKind: el.trace ? el.trace.getAttribute('data-kind') : null
    };
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
