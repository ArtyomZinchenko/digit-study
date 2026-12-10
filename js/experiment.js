/*
experiment.js: timeline, trial loop, data saving (jsPsych 8).
URL parameter: id=<SONA survey code>.
*/

(async function () {
  'use strict';
  const C = window.FATE_CONFIG;
  const F = window.FateTrials;

  // ---------------------------------------------------------------------------
  // 1. URL PARAMETERS, PARTICIPANT, RANDOM SEED
  // ---------------------------------------------------------------------------
  const url = new URLSearchParams(window.location.search);
  const fromSona = url.has('id') && url.get('id') !== '' && url.get('id') !== '%SURVEY_CODE%';
  const participant = fromSona ? url.get('id').replace(/[^A-Za-z0-9_-]/g, '')
    : 'nosona_' + Math.random().toString(36).slice(2, 8);
  // Test options only with the secret key: ?test=<key> (see config.js)
  async function sha256(text) {
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
    return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
  }
  const TESTER = url.has('test') && !!C.TEST_KEY_HASH && window.crypto && crypto.subtle
    && (await sha256(url.get('test'))) === C.TEST_KEY_HASH;
  if (!TESTER) for (const k of ['test', 'auto', 'speed', 'blocks', 'practice', 'mapping']) url.delete(k);
  const TEST_RUN = TESTER;
  const AUTO = url.get('auto') === '1';
  const SPEED = Math.max(1, Number(url.get('speed')) || 1);
  const RUN_MODE = AUTO ? 'auto' : TEST_RUN ? 'test' : 'full';
  const N_BLOCKS = url.has('blocks') ? Number(url.get('blocks'))
    : TEST_RUN ? C.TEST_RUN_BLOCKS : C.N_BLOCKS;
  const N_PRACTICE = url.has('practice') ? Number(url.get('practice')) : F.N_PRACTICE_TRIPLETS;
  const seed = Math.floor(Math.random() * 2 ** 31);
  const rng = F.makeRng(seed);
  const startTime = new Date();

  // ---------------------------------------------------------------------------
  // 2. DIGIT-KEY MAPPING: DataPipe condition (0 / 1 -> version 1 / 2)
  // ---------------------------------------------------------------------------
  let mappingVersion = null;
  let conditionSource = '';
  if (url.get('mapping') === '1' || url.get('mapping') === '2') {
    mappingVersion = Number(url.get('mapping'));
    conditionSource = 'url';
  } else if (C.DATAPIPE_EXPERIMENT_ID) {
    try {
      const r = await fetch('https://pipe.jspsych.org/api/condition/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ experimentID: C.DATAPIPE_EXPERIMENT_ID }),
      });
      const j = await r.json();
      if (r.ok && typeof j.condition === 'number') {
        mappingVersion = (j.condition % 2) + 1;
        conditionSource = 'datapipe';
      } else {
        conditionSource = 'random (datapipe error: ' + (j.error || r.status) + ')';
      }
    } catch (e) {
      conditionSource = 'random (datapipe unreachable)';
    }
  } else {
    conditionSource = 'random (no datapipe id)';
  }
  if (mappingVersion === null) mappingVersion = rng.random() < 0.5 ? 1 : 2;

  const digitPairs = F.DIGIT_MAPPINGS[mappingVersion];
  const MAPPING_HTML = '<table class="fate-mapping">' + F.KEYS.map((k) =>
    `<tr><td>${digitPairs[k][0]} oder ${digitPairs[k][1]}</td><td>=</td><td>Taste <b>${k.toUpperCase()}</b></td></tr>`
  ).join('') + '</table>';

  // ---------------------------------------------------------------------------
  // 3. STYLE: sizes and colours from config.js
  // ---------------------------------------------------------------------------
  const rgb = (c) => `rgb(${c[0]}, ${c[1]}, ${c[2]})`;
  const root = document.documentElement.style;
  root.setProperty('--bg', rgb(C.BACKGROUND));
  root.setProperty('--image-size', C.IMAGE_SIZE + 'vh');
  root.setProperty('--frame-width', C.FRAME_WIDTH + 'vh');
  root.setProperty('--disc-radius', C.DISC_RADIUS + 'vh');
  root.setProperty('--digit-height', C.DIGIT_HEIGHT + 'vh');

  // ---------------------------------------------------------------------------
  // 4. FOCUS / FULLSCREEN MONITORING, LEAVE WARNING
  // ---------------------------------------------------------------------------
  window.__fateFocusLost = 0;
  window.addEventListener('blur', () => { window.__fateFocusLost += 1; });
  let warnOnLeave = true;
  window.addEventListener('beforeunload', (e) => {
    if (warnOnLeave && !AUTO) { e.preventDefault(); e.returnValue = ''; }
  });

  // ---------------------------------------------------------------------------
  // 5. jsPsych
  // ---------------------------------------------------------------------------
  const jsPsych = initJsPsych({
    display_element: 'jspsych-target',
  });
  jsPsych.data.addProperties({
    design_version: C.DESIGN_VERSION, run_mode: RUN_MODE, participant,
    from_sona: fromSona ? 1 : 0, mapping_version: mappingVersion,
    condition_source: conditionSource, seed,
    start_time: startTime.toISOString(),
    user_agent: navigator.userAgent.replace(/[,"]/g, ' '),
    screen_w: screen.width, screen_h: screen.height,
    device_pixel_ratio: window.devicePixelRatio,
  });

  // A text screen that continues with the space bar
  const message = (html, extra = {}) => Object.assign({
    type: jsPsychHtmlKeyboardResponse,
    stimulus: html,
    choices: [' '],
    trial_duration: AUTO ? 150 : null,
    data: { trial_type_detail: 'message' },
  }, extra);
  const SPACE = '<p class="fate-continue">Drücken Sie die <b>LEERTASTE</b>, um fortzufahren.</p>';

  // ---------------------------------------------------------------------------
  // 6. THE TRIPLET RUNNER
  // ---------------------------------------------------------------------------
  const images = F.filterImages(window.FATE_IMAGES);
  const maker = new F.TripletMaker(images, C.DIRECTION, mappingVersion, rng);
  let tripletNumber = 0;          // counts every triplet attempt

  class Runner {
    constructor(abstracts, phase, block, repeatStopped) {
      this.queue = abstracts.map((a) => ({ abstract: a, attempt: 1 }));
      this.phase = phase;
      this.block = block;
      this.repeatStopped = repeatStopped;
      this.current = null;
      this.rows = [];
      this.lost = 0;
    }

    hasMore() { return this.current !== null || this.queue.length > 0; }

    nextDisplay() {
      if (this.current === null) {
        const { abstract, attempt } = this.queue.shift();
        const [info, displays] = maker.make(abstract);
        tripletNumber += 1;
        window.__fateProgress = tripletNumber;
        this.current = {
          abstract, attempt, info, displays, pos: 0,
          number: tripletNumber, iti: rng.uniform(C.ITI_MIN, C.ITI_MAX),
        };
      }
      const c = this.current;
      const d = c.displays[c.pos];
      return {
        pre: c.pos === 0 ? 'fixation' : 'blank',
        pre_ms: c.pos === 0 ? c.iti : C.BLANK_DURATION,
        image_src: 'img/' + d.image + '.jpg',
        colour_css: rgb(C.COLOURS[d.colour]),
        digit: d.digit,
        correct_key: d.correct_key,
        row: Object.assign({
          phase: this.phase, block: this.block, triplet_number: c.number,
          attempt: c.attempt, iti: Math.round(c.iti) / 1000,
        }, c.info, d),
      };
    }

    record(data) {
      const c = this.current;
      const stop = data.correct !== 1 && c.pos < 2;
      data.triplet_stopped = stop ? 1 : 0;
      this.rows.push(data);
      if (stop) {
        maker.setLastDigit(c.displays[c.pos].digit);
        if (this.repeatStopped && c.attempt < C.MAX_ATTEMPTS) {
          this.queue = F.putBackLater(this.queue, { abstract: c.abstract, attempt: c.attempt + 1 }, rng);
        } else if (this.repeatStopped) {
          this.lost += 1;
        }
        this.current = null;
        return;
      }
      c.pos += 1;
      if (c.pos === 3) this.current = null;
    }

    accuracyAndRt() {
      if (!this.rows.length) return [0, 0];
      const acc = 100 * this.rows.filter((r) => r.correct === 1).length / this.rows.length;
      const rts = this.rows.filter((r) => r.correct === 1).map((r) => r.rt);
      return [acc, rts.length ? 1000 * rts.reduce((a, b) => a + b) / rts.length : 0];
    }
  }

  const state = { runner: null, practiceRound: 0, practiceGood: false };

  const displayTrial = {
    type: jsPsychFateDisplay,
    get_display: () => state.runner.nextDisplay(),
    keys: F.KEYS,
    deadline_ms: C.RESPONSE_DEADLINE,
    feedback_ms: C.FEEDBACK_DURATION,
    text_wrong: 'Falsch!<br>{digit} = Taste {key}',
    auto: AUTO ? { p_correct: 0.92, rt_min: 380, rt_max: 950 } : null,
    speed: SPEED,
    on_finish: (data) => state.runner.record(data),
  };
  const tripletLoop = { timeline: [displayTrial], loop_function: () => state.runner.hasMore() };

  // ---------------------------------------------------------------------------
  // 7. TEXTS
  // ---------------------------------------------------------------------------
  const TEXT_CONSENT = `
    <div class="fate-text fate-left">
    <h2>Teilnahmeinformation und Einverständnis</h2>
    <p><b>Worum geht es?</b> In dieser Studie untersuchen wir, wie schnell und genau Menschen auf einfache
    Reize reagieren. Sie sehen nacheinander Bilder von Gegenständen in einem farbigen Rahmen und ordnen
    jeweils eine Ziffer per Tastendruck zu. Die genaue Anleitung folgt auf den nächsten Seiten.</p>
    <p><b>Dauer:</b> etwa <b>90 Minuten</b>, mit kurzen Pausen zwischen den Blöcken.</p>
    <p><b>Freiwilligkeit:</b> Die Teilnahme ist freiwillig. Sie können jederzeit ohne Angabe von Gründen
    abbrechen, indem Sie das Browserfenster schließen.</p>
    <p><b>Versuchspersonenstunden:</b> Die Gutschrift erfolgt nur bei <b>vollständiger Teilnahme</b>.
    Sie geschieht automatisch über SONA, sobald Sie das Experiment beendet haben.</p>
    <p><b>Daten:</b> Gespeichert werden Ihre Tastendrücke und Reaktionszeiten, Alter, Geschlecht,
    Händigkeit sowie technische Angaben zu Browser und Bildschirm, ohne Namen (nur mit Ihrem
    SONA-Code). Die Daten werden erst <b>am Ende</b> übertragen. Bitte laden Sie am Ende zusätzlich die
    angebotene Datendatei herunter und bewahren Sie sie auf, bis Ihnen die Teilnahme gutgeschrieben wurde,
    damit bei einem Übertragungsfehler nichts verloren geht.</p>
    <p><b>Voraussetzungen:</b> ein <b>Computer oder Laptop mit Tastatur</b> (kein Tablet oder Smartphone),
    ein ruhiger Raum ohne Unterbrechungen. Bitte schalten Sie Ihr Handy stumm und schließen Sie andere Programme.</p>
    <p><b>Kontakt</b> bei Fragen oder Problemen: ${C.CONTACT}</p>
    </div>`;

  const TEXT_WELCOME = `
    <div class="fate-text">
    <h2>Willkommen!</h2>
    <p>Sie sehen nacheinander Bilder von Gegenständen in einem farbigen Rahmen.
    In der Mitte jedes Bildes steht eine Ziffer.</p>
    <p>Ihre Aufgabe: Drücken Sie für die <b>ZIFFER</b> die passende Taste (linke Hand).</p>
    ${MAPPING_HTML}
    <p>Der Gegenstand und die Farbe des Rahmens sind für die Aufgabe unwichtig.<br>
    Bitte antworten Sie <b>so schnell und so genau wie möglich</b>.</p>
    <p>Bitte arbeiten Sie während des gesamten Experiments <b>konzentriert und so genau wie möglich</b>.
    Ihre Daten sind für uns nur verwertbar, wenn Sie die Aufgabe ernsthaft bearbeiten.
    Wir prüfen Genauigkeit und Reaktionszeiten jedes Datensatzes.</p>
    <p>Finger: Ringfinger auf <b>A</b>, Mittelfinger auf <b>S</b>, Zeigefinger auf <b>D</b>.</p>
    <p>Bitte bleiben Sie während des gesamten Experiments im Vollbildmodus und wechseln Sie nicht
    in andere Fenster. Pausen sind nur in den vorgesehenen Pausen zwischen den Blöcken möglich.</p>
    ${SPACE}
    </div>`;

  const TEXT_START_PRACTICE = `
    <div class="fate-text"><p>Jetzt folgt eine kurze Übung.</p>${MAPPING_HTML}
    <p>Drücken Sie die <b>LEERTASTE</b>, um die Übung zu beginnen.</p></div>`;

  // ---------------------------------------------------------------------------
  // 8. TIMELINE
  // ---------------------------------------------------------------------------
  const timeline = [];

  // Browser check: no phones / tablets, window large enough
  timeline.push({
    type: jsPsychBrowserCheck,
    inclusion_function: (d) => !d.mobile,
    exclusion_message: () => `<div class="fate-text"><p>Dieses Experiment funktioniert nur an einem
      Computer oder Laptop mit Tastatur. Bitte öffnen Sie den Link dort erneut.</p></div>`,
    minimum_width: AUTO ? 0 : C.MIN_WIDTH,
    minimum_height: AUTO ? 0 : C.MIN_HEIGHT,
    window_resize_message: `<div class="fate-text"><p>Ihr Browserfenster ist zu klein.
      Bitte vergrößern Sie das Fenster (oder den Bildschirm-Zoom verkleinern).</p>
      <p>Mindestgröße: <span id="browser-check-min-width"></span> × <span id="browser-check-min-height"></span> Pixel.<br>
      Aktuell: <span id="browser-check-actual-width"></span> × <span id="browser-check-actual-height"></span> Pixel.</p></div>`,
    resize_fail_button_text: 'Das Fenster lässt sich nicht vergrößern',
    on_finish: (d) => jsPsych.data.addProperties({ browser: d.browser, browser_version: d.browser_version, os: d.os }),
  });

  if (!AUTO) {
    // Consent
    timeline.push({
      type: jsPsychHtmlButtonResponse,
      stimulus: TEXT_CONSENT,
      choices: ['Ich stimme zu und möchte teilnehmen', 'Ich möchte nicht teilnehmen'],
      on_finish: (d) => {
        if (d.response !== 0) {
          warnOnLeave = false;
          jsPsych.abortExperiment('<div class="fate-text"><p>Schade! Sie können das Fenster jetzt schließen.</p></div>');
        }
      },
    });
    // Age and gender
    timeline.push({
      type: jsPsychSurveyHtmlForm,
      preamble: '<div class="fate-text"><h3>Angaben zur Person</h3></div>',
      html: `<div class="fate-form">
        <p><label>Alter (Jahre): <input name="age" type="number" min="16" max="99" required></label></p>
        <p><label>Geschlecht:
          <select name="gender" required>
            <option value="" selected disabled>bitte wählen</option>
            <option value="female">weiblich</option><option value="male">männlich</option>
            <option value="diverse">divers</option><option value="no_answer">keine Angabe</option>
          </select></label></p>
        <p><label>Händigkeit:
          <select name="handedness" required>
            <option value="" selected disabled>bitte wählen</option>
            <option value="right">rechts</option><option value="left">links</option>
            <option value="both">beidhändig</option>
          </select></label></p></div>`,
      button_label: 'Weiter',
      on_finish: (d) => jsPsych.data.addProperties({
        age: d.response.age, gender: d.response.gender, handedness: d.response.handedness,
      }),
    });
  }

  // Preload all images (about 24 MB)
  timeline.push({
    type: jsPsychPreload,
    images: images.map((n) => 'img/' + n + '.jpg'),
    show_progress_bar: true,
    message: '<div class="fate-text"><p>Die Bilder werden geladen, bitte warten …</p></div>',
    max_load_time: 300000,
    error_message: `<div class="fate-text"><p>Die Bilder konnten nicht geladen werden. Bitte prüfen Sie
      Ihre Internetverbindung und laden Sie die Seite neu.</p></div>`,
  });

  const fullscreenTrial = (msg) => ({
    timeline: [{
      type: jsPsychFullscreen,
      fullscreen_mode: true,
      message: `<div class="fate-text"><p>${msg}</p></div>`,
      button_label: 'Vollbild starten',
    }],
    conditional_function: () => !AUTO && !document.fullscreenElement,
  });
  timeline.push(fullscreenTrial('Das Experiment läuft im Vollbildmodus. Klicken Sie auf den Knopf, um ihn zu starten.'));

  timeline.push(message(TEXT_WELCOME, { choices: [' '] }));

  // Practice: round 1, repeated once if accuracy < PRACTICE_MIN_ACCURACY
  timeline.push({
    timeline: [
      message(TEXT_START_PRACTICE, {
        on_start: () => {
          state.practiceRound += 1;
          state.runner = new Runner(F.buildPractice(rng, N_PRACTICE), 'practice', state.practiceRound, false);
        },
      }),
      tripletLoop,
      message(() => {
        const [acc] = state.runner.accuracyAndRt();
        state.practiceGood = acc >= C.PRACTICE_MIN_ACCURACY;
        const last = state.practiceRound >= C.MAX_PRACTICE_ROUNDS;
        const advice = state.practiceGood || last ? 'Gut gemacht!'
          : 'Bitte achten Sie auf die richtige Taste.<br>Die Übung wird noch einmal wiederholt.';
        return `<div class="fate-text"><p>Ergebnis der Übung:</p><p>Richtig: ${acc.toFixed(0)} %</p>
          <p>${advice}</p>${SPACE}</div>`;
      }),
    ],
    loop_function: () => !state.practiceGood && state.practiceRound < C.MAX_PRACTICE_ROUNDS,
  });

  timeline.push(message(`<div class="fate-text"><p>Jetzt beginnt das eigentliche Experiment.<br>
    Es gibt ${N_BLOCKS} Blöcke (je etwa 10 Minuten) mit kurzen Pausen dazwischen.</p>
    <p>Bitte bleiben Sie bis zum Ende <b>konzentriert</b> und antworten Sie so schnell und so genau wie möglich.</p>
    ${MAPPING_HTML}<p>Drücken Sie die <b>LEERTASTE</b>, um zu beginnen.</p></div>`));

  for (let b = 1; b <= N_BLOCKS; b++) {
    timeline.push({
      timeline: [tripletLoop],
      on_timeline_start: () => { state.runner = new Runner(F.balancedSet(rng), 'main', b, true); },
    });
    if (b < N_BLOCKS) {
      timeline.push(message(() => {
        const [acc, rt] = state.runner.accuracyAndRt();
        return `<div class="fate-text"><p>Pause – Block ${b} von ${N_BLOCKS} geschafft.</p>
          <p>Richtig: ${acc.toFixed(0)} %&nbsp;&nbsp;&nbsp;&nbsp; Mittlere Reaktionszeit: ${rt.toFixed(0)} ms</p>
          ${acc < C.BREAK_ACCURACY_WARNING ? `<p class="fate-warning">In diesem Block waren Sie weniger genau.
            Bitte achten Sie wieder genau auf die Ziffer.</p>` : ''}
          ${MAPPING_HTML}
          <p>Drücken Sie die <b>LEERTASTE</b>, wenn Sie bereit sind weiterzumachen.</p></div>`;
      }, { data: { trial_type_detail: 'break', block: b } }));
      timeline.push(fullscreenTrial('Sie haben den Vollbildmodus verlassen. Bitte klicken Sie auf den Knopf, um weiterzumachen.'));
    }
  }

  // Short questionnaire (answers do not affect the credit)
  if (!AUTO) {
    timeline.push({
      type: jsPsychSurveyHtmlForm,
      preamble: '<div class="fate-text"><h3>Fast geschafft!</h3><p>Ihre Antworten haben keinen Einfluss auf die Gutschrift.</p></div>',
      html: `<div class="fate-form">
        <p>Haben Sie die Aufgabe durchgehend konzentriert bearbeitet?<br>
          <select name="attention" required>
            <option value="" selected disabled>bitte wählen</option>
            <option value="yes">ja</option><option value="mostly">überwiegend</option>
            <option value="partly">teilweise</option><option value="no">nein</option>
          </select></p>
        <p>Gab es Störungen oder technische Probleme? (optional)<br>
          <textarea name="comments" rows="3" cols="60"></textarea></p></div>`,
      button_label: 'Weiter',
      on_finish: (d) => jsPsych.data.addProperties({
        attention: d.response.attention,
        comments: (d.response.comments || '').replace(/[\r\n",;]+/g, ' ').slice(0, 500),
      }),
    });
  }

  // Exit fullscreen, then save
  timeline.push({
    timeline: [{ type: jsPsychFullscreen, fullscreen_mode: false, delay_after: 0 }],
    conditional_function: () => !!document.fullscreenElement,
  });
  // (the save trial is added in section 10, after FateSavePlugin is defined)

  // ---------------------------------------------------------------------------
  // 9. SAVING (DataPipe -> Google Drive) AND SONA CREDIT
  // ---------------------------------------------------------------------------
  function dataCsv() {
    return jsPsych.data.get().filter({ trial_type: 'fate-display' }).csv();
  }

  function fileName() {
    const t = startTime.toISOString().slice(0, 16).replace('T', '_').replace(':', '-');
    return `fate_${C.DIRECTION}_${participant}${RUN_MODE !== 'full' ? '_' + RUN_MODE.toUpperCase() : ''}_${t}.csv`;
  }

  async function uploadToDataPipe(csv, name) {
    let lastError = '';
    for (let attempt = 1; attempt <= 4; attempt++) {
      try {
        const r = await fetch('https://pipe.jspsych.org/api/data/', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ experimentID: C.DATAPIPE_EXPERIMENT_ID, filename: name, data: csv }),
        });
        if (r.status === 201 || r.status === 202) return { ok: true };
        let j = {};
        try { j = await r.json(); } catch (e) { /* no JSON body */ }
        if (j.error === 'FILE_EXISTS') return { ok: true };
        lastError = j.error || ('HTTP ' + r.status);
        // errors that a retry cannot fix
        if (['DATA_COLLECTION_NOT_ACTIVE', 'SESSION_LIMIT_REACHED', 'INVALID_DATA',
          'MISSING_PARAMETER', 'INVALID_EXPERIMENT_ID'].includes(j.error)) break;
      } catch (e) {
        lastError = String(e);
      }
      await new Promise((res) => setTimeout(res, 2000 * attempt));
    }
    return { ok: false, error: lastError };
  }

  function downloadLink(csv, name) {
    const blob = new Blob([csv], { type: 'text/csv' });
    return `<a class="fate-button" download="${name}" href="${URL.createObjectURL(blob)}">Datei herunterladen</a>`;
  }

  function sonaUrl() {
    return fromSona && C.SONA_COMPLETION_URL ? C.SONA_COMPLETION_URL + encodeURIComponent(participant) : null;
  }

  class FateSavePlugin {
    constructor(jsPsych) { this.jsPsych = jsPsych; }
    async trial(el) {
      el.innerHTML = '<div class="fate-text"><p>Die Daten werden gespeichert, bitte warten und das Fenster nicht schließen …</p></div>';
      const csv = dataCsv();
      const name = fileName();
      let result = { ok: false, error: 'no DataPipe experiment ID in config.js (test mode)' };
      if (C.DATAPIPE_EXPERIMENT_ID) result = await uploadToDataPipe(csv, name);
      warnOnLeave = false;
      const credit = sonaUrl();

      if (result.ok) {
        // Saved. The participant also downloads a backup copy, then goes to SONA by button.
        el.innerHTML = `<div class="fate-text"><h2>Vielen Dank für Ihre Teilnahme!</h2>
          <p>Ihre Daten wurden erfolgreich übertragen.</p>
          <p>Bitte laden Sie zur Sicherheit noch die Datendatei herunter und bewahren Sie sie auf,
          bis Ihnen die Teilnahme gutgeschrieben wurde:</p>
          <p>${downloadLink(csv, name)}</p>
          ${credit ? `<p>Danach: <a class="fate-button" href="${credit}">Weiter zu SONA (Gutschrift)</a></p>`
            : '<p>Danach können Sie das Fenster schließen.</p>'}</div>
          ${AUTO ? `<textarea id="fate-csv" style="display:none">${csv.replace(/</g, '&lt;')}</textarea>` : ''}`;
      } else if (!C.DATAPIPE_EXPERIMENT_ID) {
        el.innerHTML = `<div class="fate-text"><h2>Testlauf beendet</h2>
          <p>Es ist keine DataPipe-ID eingetragen, daher wurde nichts hochgeladen.</p>
          <p>${downloadLink(csv, name)}</p></div>
          <textarea id="fate-csv" style="display:none">${csv.replace(/</g, '&lt;')}</textarea>`;
      } else {
        // Upload failed: participant can still download the file and get the credit
        el.innerHTML = `<div class="fate-text"><h2>Vielen Dank für Ihre Teilnahme!</h2>
          <p>Leider konnten die Daten nicht automatisch gespeichert werden (${result.error}).</p>
          <p>Bitte laden Sie die Datei herunter und schicken Sie sie per E-Mail an: ${C.CONTACT}</p>
          <p>${downloadLink(csv, name)}</p>
          ${credit ? `<p>Danach: <a class="fate-button" href="${credit}">Weiter zu SONA (Gutschrift)</a></p>` : ''}</div>
          ${AUTO ? `<textarea id="fate-csv" style="display:none">${csv.replace(/</g, '&lt;')}</textarea>` : ''}`;
      }
      // The trial never finishes, so the final screen stays (the data are already saved).
      await new Promise(() => {});
    }
  }
  FateSavePlugin.info = { name: 'fate-save', version: '1.0.0', parameters: {}, data: {} };

  // ---------------------------------------------------------------------------
  // 10. RUN
  // ---------------------------------------------------------------------------
  timeline.push({ type: FateSavePlugin });
  document.getElementById('fate-loading').remove();
  jsPsych.run(timeline);
})();
