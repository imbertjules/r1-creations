(function () {
  'use strict';

  // Creation "Appel" : UN appui ouvre une session d'ecoute continue.
  // La session reste ouverte et se relance toute seule apres chaque reponse.
  // Second appui = fin de session.

  var VERSION = '1.1.0';

  var SR = window.SpeechRecognition || window.webkitSpeechRecognition;

  var CFG = {
    endGap: 1200,        // silence avant de conclure une phrase
    answerTimeout: 25000,
    idleLimit: 90000,    // ecoute sans aucune parole -> fin de session
    msPerWord: 400,      // duree estimee de la voix du r1
    minSpeak: 900,
    toggleGuard: 350     // anti double-appui du bouton lateral
  };

  var S = {
    mode: 'idle',        // idle | listening | thinking | answering | error
    session: false,      // session d'ecoute demandee par l'utilisateur
    sending: false,
    finalText: '',
    interimText: '',
    lastQuestion: '',
    lastAnswer: '',
    startedAt: 0,
    lastSpeechAt: 0
  };

  var el = {};
  var rec = null;
  var recGen = 0;
  var srBlocked = false;
  var stream = null;
  var micGen = 0;
  var audioCtx = null;
  var analyser = null;
  var meterRaf = 0;
  var endTimer = 0;
  var answerTimer = 0;
  var resumeTimer = 0;
  var idleTimer = 0;
  var clockTimer = 0;
  var lastToggle = 0;

  function $(id) { return document.getElementById(id); }

  function setState(mode) {
    S.mode = mode;
    if (el.app) el.app.setAttribute('data-state', mode);
  }

  function say(text) {
    if (el.status) el.status.textContent = text || '';
  }

  function fmt(ms) {
    var s = Math.max(0, Math.floor(ms / 1000));
    var m = Math.floor(s / 60);
    return m + ':' + (s % 60 < 10 ? '0' : '') + (s % 60);
  }

  function clock() {
    clearTimeout(clockTimer);
    if (!S.session) { if (el.timer) el.timer.textContent = '0:00'; return; }
    el.timer.textContent = fmt(Date.now() - S.startedAt);
    clockTimer = setTimeout(clock, 500);
  }

  function available() { return typeof PluginMessageHandler !== 'undefined'; }

  // --- micro (niveau seulement) ------------------------------------------

  function openMic() {
    if (stream || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return;
    // Jeton : si la session se ferme avant la reponse de getUserMedia, le flux
    // arrive trop tard et doit etre referme tout de suite.
    var mine = ++micGen;
    navigator.mediaDevices.getUserMedia({ audio: true }).then(function (s) {
      if (mine !== micGen || !S.session) {
        s.getTracks().forEach(function (t) { t.stop(); });
        return;
      }
      stream = s;
      try {
        var Ctx = window.AudioContext || window.webkitAudioContext;
        if (!audioCtx) audioCtx = new Ctx();
        if (audioCtx.state === 'suspended') audioCtx.resume();
        analyser = audioCtx.createAnalyser();
        analyser.fftSize = 256;
        audioCtx.createMediaStreamSource(s).connect(analyser);
        meter();
      } catch (e) { /* niveau indisponible */ }
    }).catch(function () {
      if (mine !== micGen || !S.session) return;
      if (S.mode === 'listening') say('Micro refusé — clavier');
      showManual(true);
    });
  }

  function meter() {
    cancelAnimationFrame(meterRaf);
    if (!analyser || S.mode !== 'listening') {
      if (el.dial) el.dial.style.setProperty('--lvl', '1');
      return;
    }
    var buf = new Uint8Array(analyser.frequencyBinCount);
    analyser.getByteTimeDomainData(buf);
    var peak = 0;
    for (var i = 0; i < buf.length; i++) {
      var v = Math.abs(buf[i] - 128) / 128;
      if (v > peak) peak = v;
    }
    var lvl = 1 + Math.min(peak * 2.2, 0.3);
    el.dial.style.setProperty('--lvl', lvl.toFixed(3));
    meterRaf = requestAnimationFrame(meter);
  }

  function closeMic() {
    micGen++;
    cancelAnimationFrame(meterRaf);
    meterRaf = 0;
    if (el.dial) el.dial.style.setProperty('--lvl', '1');
    if (stream) {
      stream.getTracks().forEach(function (t) { t.stop(); });
      stream = null;
    }
  }

  // --- reconnaissance vocale ---------------------------------------------

  function heard() {
    return (S.finalText + ' ' + S.interimText).replace(/\s+/g, ' ').trim();
  }

  function paintHeard() {
    if (el.question) el.question.textContent = heard();
  }

  function resetHeard() {
    S.finalText = '';
    S.interimText = '';
    paintHeard();
  }

  function killRec() {
    recGen++;
    if (rec) {
      try { rec.onend = null; rec.onresult = null; rec.onerror = null; rec.abort(); } catch (e) { /* deja arrete */ }
      rec = null;
    }
  }

  function startRec() {
    killRec();
    resetHeard();
    if (!SR) return false;
    var mine = recGen;
    var r;
    try { r = new SR(); } catch (e) { srBlocked = true; return false; }
    r.lang = 'fr-FR';
    r.continuous = true;
    r.interimResults = true;
    r.maxAlternatives = 1;

    r.onresult = function (e) {
      if (mine !== recGen) return;
      var got = false;
      for (var i = e.resultIndex; i < e.results.length; i++) {
        var res = e.results[i];
        if (res.isFinal) { S.finalText += res[0].transcript + ' '; got = true; }
        else { S.interimText = res[0].transcript + ' '; }
      }
      if (got) S.interimText = '';
      S.lastSpeechAt = Date.now();
      paintHeard();
      if (S.mode === 'listening') armEnd();
    };

    r.onerror = function (e) {
      if (mine !== recGen) return;
      var code = e && e.error;
      if (code === 'not-allowed' || code === 'service-not-allowed' || code === 'audio-capture') {
        srBlocked = true;
        killRec();
        say(code === 'audio-capture' ? 'Micro occupé — clavier' : 'Voix indisponible — clavier');
        showManual(true);
      }
    };

    r.onend = function () {
      if (mine !== recGen) return;
      rec = null;
      if (S.mode === 'listening' && S.session && !S.sending && !srBlocked) {
        // le moteur coupe apres un silence : on relance sans nouvel appui
        try { rec = r; r.start(); } catch (e) { startRec(); }
      }
    };

    try { r.start(); } catch (e) { srBlocked = true; return false; }
    rec = r;
    return true;
  }

  // --- fin de phrase ------------------------------------------------------

  function armEnd() {
    clearTimeout(endTimer);
    endTimer = setTimeout(function () {
      endTimer = 0;
      if (!S.session || S.sending) return;
      var text = heard();
      if (!text) { checkIdle(); return; }
      if (text.length > 400) text = text.slice(0, 400);
      send(text);
    }, CFG.endGap);
  }

  function armIdleWatch() {
    clearInterval(idleTimer);
    idleTimer = setInterval(function () {
      if (!S.session || S.mode !== 'listening') return;
      if (Date.now() - Math.max(S.lastSpeechAt, S.startedAt) > CFG.idleLimit) {
        say('Fin de session — un appui pour reprendre');
        stopSession();
      }
    }, 2000);
  }

  function checkIdle() {
    if (!S.session) return;
    if (Date.now() - Math.max(S.lastSpeechAt, S.startedAt) > CFG.idleLimit) {
      say('Fin de session — un appui pour reprendre');
      stopSession();
    }
  }

  // --- session ------------------------------------------------------------

  function startSession() {
    if (S.mode === 'listening' || S.mode === 'thinking') return;
    clearTimeout(resumeTimer);
    clearTimeout(endTimer);
    S.session = true;
    S.sending = false;
    S.startedAt = Date.now();
    S.lastSpeechAt = Date.now();
    srBlocked = false;
    if (el.answer) el.answer.textContent = '';
    showManual(false);
    setState('listening');
    say(SR ? "J'écoute — parle quand tu veux" : "J'écoute (sans transcription ici)");
    clock();
    openMic();
    var ok = startRec();
    if (!ok) {
      say(SR ? 'Voix indisponible — clavier' : 'Micro ouvert, transcription absente');
      showManual(true);
    }
    armIdleWatch();
  }

  function stopSession() {
    S.session = false;
    S.sending = false;
    clearTimeout(endTimer);
    clearTimeout(answerTimer);
    clearTimeout(resumeTimer);
    clearInterval(idleTimer);
    killRec();
    closeMic();
    setState('idle');
    if (!el.status.textContent || /écoute|réfléchi|réponds/.test(el.status.textContent)) {
      say('Un appui = j\'écoute');
    }
    clock();
  }

  function toggle() {
    var now = Date.now();
    if (now - lastToggle < CFG.toggleGuard) return; // double-appui du bouton lateral
    lastToggle = now;
    if (S.session) stopSession();
    else startSession();
  }

  // --- envoi / reponse ----------------------------------------------------

  function send(text) {
    text = (text || '').trim();
    if (!text) return;
    clearTimeout(endTimer);
    S.sending = true;
    S.lastQuestion = text;
    resetHeard();
    if (el.question) el.question.textContent = text;
    if (el.answer) el.answer.textContent = '';
    killRec();          // on n'ecoute pas la voix du r1 pendant qu'il repond
    if (!stream) openMic();
    setState('thinking');
    say('Je réfléchis…');

    if (!available()) {
      S.sending = false;
      setState('error');
      say('Assistant hors ligne');
      scheduleResume(2500);
      return;
    }

    try {
      PluginMessageHandler.postMessage(JSON.stringify({
        message: text,
        useLLM: true,
        wantsR1Response: true,
        wantsJournalEntry: false
      }));
    } catch (e) {
      S.sending = false;
      setState('error');
      say('Envoi impossible');
      scheduleResume(2500);
      return;
    }

    clearTimeout(answerTimer);
    answerTimer = setTimeout(function () {
      if (S.sending) {
        S.sending = false;
        setState('error');
        say('Pas de réponse');
        scheduleResume(1800);
      }
    }, CFG.answerTimeout);
  }

  function textOf(data) {
    if (!data) return '';
    var raw = (data.data !== undefined && data.data !== null && data.data !== '')
      ? data.data : data.message;
    if (raw && typeof raw === 'object') return raw.message || raw.text || raw.response || '';
    if (typeof raw !== 'string') return '';
    var text = raw.trim();
    if (text.charAt(0) === '{') {
      try {
        var obj = JSON.parse(text);
        if (obj && typeof obj === 'object') return obj.response || obj.answer || obj.message || text;
      } catch (e) { /* texte brut */ }
    }
    return text;
  }

  function onAnswer(raw) {
    var text = textOf(raw);
    if (!text) return;
    clearTimeout(answerTimer);
    S.sending = false;
    S.lastAnswer = text;
    if (el.answer) { el.answer.textContent = text; el.answer.scrollTop = 0; }
    setState('answering');
    say('Je réponds…');
    var words = text.split(/\s+/).length;
    scheduleResume(Math.max(CFG.minSpeak, words * CFG.msPerWord + 700));
  }

  function scheduleResume(ms) {
    clearTimeout(resumeTimer);
    resumeTimer = setTimeout(function () {
      if (!S.session) {
        setState('idle');
        say('Un appui = j\'écoute');
        clock();
        return;
      }
      // La reprise d'ecoute repart de zero : le temps de la reponse ne compte
      // pas comme un silence et ne doit pas fermer la session.
      S.lastSpeechAt = Date.now();
      setState('listening');
      say(SR ? "J'écoute — parle quand tu veux" : "J'écoute");
      if (!startRec() && SR) { say('Voix indisponible — clavier'); showManual(true); }
      armIdleWatch();
    }, ms);
  }

  window.onPluginMessage = function (data) { onAnswer(data); };

  // --- clavier ------------------------------------------------------------

  function showManual(on) {
    if (el.manual) el.manual.hidden = !on;
  }

  // --- init ---------------------------------------------------------------

  function init() {
    el.app = $('app');
    el.status = $('status');
    el.timer = $('timer');
    el.dial = $('dial');
    el.question = $('question');
    el.answer = $('answer');
    el.manual = $('manual');

    // Bouton lateral : un appui ouvre, un appui ferme.
    window.addEventListener('sideClick', toggle);
    // Anciens evenements maintenus pour ne rien casser si le firmware les envoie.
    window.addEventListener('longPressStart', function () { if (!S.session) startSession(); });
    window.addEventListener('longPressEnd', function () { /* session libre : l'appui long n'arrete plus */ });

    var talk = $('talk');
    talk.addEventListener('pointerdown', function (e) { e.preventDefault(); toggle(); });

    $('kbd').addEventListener('click', function () { showManual(el.manual.hidden); });

    $('typedSend').addEventListener('click', function () {
      var v = $('typed').value.trim();
      if (!v) return;
      $('typed').value = '';
      showManual(false);
      if (!S.session) { S.session = true; S.startedAt = Date.now(); clock(); armIdleWatch(); }
      send(v);
    });

    setState('idle');
    say('Un appui = j\'écoute');
  }

  // Hooks de test local (hors appareil).
  window.__appel = {
    dump: function () {
      return {
        version: VERSION,
        mode: S.mode, session: S.session, sending: S.sending,
        status: el.status ? el.status.textContent : null,
        question: el.question ? el.question.textContent : null,
        answer: el.answer ? el.answer.textContent : null,
        timer: el.timer ? el.timer.textContent : null,
        micOpen: !!stream, sr: !!SR, srBlocked: srBlocked,
        manual: el.manual ? !el.manual.hidden : null
      };
    },
    toggle: toggle,
    start: startSession,
    stop: stopSession,
    heard: function (text, isFinal) {
      S.lastSpeechAt = Date.now();
      if (isFinal) { S.finalText += text + ' '; S.interimText = ''; }
      else { S.interimText = text + ' '; }
      paintHeard();
      if (S.mode === 'listening') armEnd();
    },
    answer: function (text) { onAnswer({ message: text }); },
    config: CFG
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
