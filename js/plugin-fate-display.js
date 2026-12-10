/*
plugin-fate-display.js: one display (jsPsych 8 plugin).
Fixation or blank, then the display until a key is pressed (max. deadline_ms),
then feedback if wrong. Screen changes and onset are timed with
requestAnimationFrame; RT = keydown timeStamp - onset.
*/

var jsPsychFateDisplay = (function (jspsych) {
  'use strict';

  const info = {
    name: 'fate-display',
    version: '1.0.0',
    parameters: {
      get_display: { type: jspsych.ParameterType.FUNCTION, default: undefined },
      keys: { type: jspsych.ParameterType.KEYS, default: ['a', 's', 'd'] },
      deadline_ms: { type: jspsych.ParameterType.INT, default: 2000 },
      feedback_ms: { type: jspsych.ParameterType.INT, default: 1000 },
      text_wrong: { type: jspsych.ParameterType.STRING, default: 'Falsch!' },
      text_too_slow: { type: jspsych.ParameterType.STRING, default: 'Zu langsam!' },
      // Testing only: respond automatically (p_correct, RT range in ms)
      auto: { type: jspsych.ParameterType.OBJECT, default: null },
      // Testing only: divide all durations by this factor
      speed: { type: jspsych.ParameterType.FLOAT, default: 1 },
    },
    data: {},
  };

  class FateDisplayPlugin {
    constructor(jsPsych) { this.jsPsych = jsPsych; }

    trial(display_element, trial) {
      const d = trial.get_display();
      const speed = trial.speed || 1;
      const preMs = d.pre_ms / speed;
      const deadline = trial.deadline_ms / speed;
      const feedbackMs = trial.feedback_ms / speed;

      display_element.innerHTML = `
        <div class="fate-stage">
          <div class="fate-fixation" id="fate-fix">${d.pre === 'fixation' ? '+' : ''}</div>
          <div class="fate-frame" id="fate-display" style="background-color: ${d.colour_css}; visibility: hidden;">
            <img class="fate-photo" id="fate-photo" src="${d.image_src}" alt="">
            <div class="fate-disc"><span class="fate-digit">${d.digit}</span></div>
          </div>
          <div class="fate-feedback" id="fate-feedback"></div>
        </div>`;
      const fix = display_element.querySelector('#fate-fix');
      const disp = display_element.querySelector('#fate-display');
      const photo = display_element.querySelector('#fate-photo');
      const fb = display_element.querySelector('#fate-feedback');

      const focusAtStart = window.__fateFocusLost || 0;
      const fsAtStart = !!document.fullscreenElement;

      {
        let preStart = null;
        let shownAt = null;          // rAF time of the frame in which the display was inserted
        let onset = null;            // rAF time of the next frame (= estimated onset)
        let frameIntervals = [];
        let lastFrame = null;
        let done = false;
        let response = null;         // {key, rt}
        let timeoutId = null;
        let autoId = null;
        let imageReady = false;
        let onsetFallback = 0;
        let fallbackId = null;
        let showTimerId = null;
        const startedAt = performance.now();

        photo.decode().then(() => { imageReady = true; }, () => { imageReady = true; });

        const onKey = (e) => {
          if (done || onset === null || e.repeat) return;
          const key = (e.key || '').toLowerCase();
          if (!trial.keys.includes(key)) return;
          const rt = e.timeStamp - onset;
          if (rt < 0) return;
          finishResponse(key, rt, e.code);
        };
        document.addEventListener('keydown', onKey);

        const finishResponse = (key, rt, code = '') => {
          if (done) return;
          done = true;
          response = { key, rt, code };
          clearTimeout(timeoutId);
          clearTimeout(autoId);
          clearTimeout(fallbackId);
          clearTimeout(showTimerId);
          document.removeEventListener('keydown', onKey);
          disp.style.visibility = 'hidden';
          const correct = key === d.correct_key;
          if (!correct) {
            // {digit} and {key} in the texts are replaced by the digit and its correct key
            const txt = key === null ? trial.text_too_slow : trial.text_wrong;
            fb.innerHTML = txt.replace('{digit}', d.digit).replace('{key}', String(d.correct_key).toUpperCase());
            setTimeout(end, feedbackMs);
          } else {
            end();
          }
        };

        const end = () => {
          display_element.innerHTML = '';
          const intervals = frameIntervals.filter((x) => x > 0);
          const data = Object.assign({}, d.row, {
            key: response.key === null ? '' : response.key,
            rt: response.rt === null ? '' : Math.round(response.rt * 10) / 10000,  // seconds, 4 decimals
            key_code: response.code || '',
            correct: response.key === d.correct_key ? 1 : 0,
            too_slow: response.key === null ? 1 : 0,
            pre_ms_planned: Math.round(preMs),
            pre_ms_actual: shownAt !== null ? Math.round(shownAt - preStart) : '',
            frame_ms: intervals.length ? Math.round(10 * intervals.reduce((a, b) => a + b) / intervals.length) / 10 : '',
            image_ready: imageReady ? 1 : 0,
            onset_fallback: onsetFallback,
            fullscreen: fsAtStart ? 1 : 0,
            focus_lost: (window.__fateFocusLost || 0) - focusAtStart,
          });
          this.jsPsych.finishTrial(data);
        };

        const showDisplay = (t) => {
          if (shownAt !== null) return;
          fix.textContent = '';
          disp.style.visibility = 'visible';
          shownAt = t;
          fallbackId = setTimeout(() => markOnset(performance.now(), 1), 100);
        };
        // If animation frames stop during the pre-screen, show the display by timer
        showTimerId = setTimeout(() => {
          if (shownAt === null) { if (preStart === null) preStart = startedAt; showDisplay(performance.now()); }
        }, preMs + 1000);

        const tick = (t) => {
          if (done) return;
          if (lastFrame !== null) frameIntervals.push(t - lastFrame);
          lastFrame = t;
          if (preStart === null) preStart = t;
          if (shownAt === null) {
            // show the display at the first frame at which the pre-period has
            // passed (minus half a frame, so 300 ms at 60 Hz = 18 frames)
            const half = frameIntervals.length ? frameIntervals[frameIntervals.length - 1] / 2 : 8;
            if (t - preStart >= preMs - half && (imageReady || t - preStart > preMs + 500)) {
              showDisplay(t);
            }
          } else if (onset === null) {
            markOnset(t, 0);
          }
          requestAnimationFrame(tick);
        };

        // Onset = next animation frame after the display was inserted. If no
        // frame comes within 100 ms (tab hidden, browser throttling), a timer
        // sets the onset instead (onset_fallback = 1), so the trial cannot hang.
        const markOnset = (t, fallback) => {
          if (onset !== null || done) return;
          onset = t;
          onsetFallback = fallback;
          clearTimeout(fallbackId);
          timeoutId = setTimeout(() => finishResponse(null, null), deadline);
          if (trial.auto) {               // testing only
            const a = trial.auto;
            const rt = (a.rt_min + Math.random() * (a.rt_max - a.rt_min)) / speed;
            const wrong = trial.keys.filter((k) => k !== d.correct_key);
            const key = Math.random() < a.p_correct ? d.correct_key
              : wrong[Math.floor(Math.random() * wrong.length)];
            if (rt < deadline) autoId = setTimeout(() => finishResponse(key, performance.now() - onset, 'auto'), rt);
          }
        };
        requestAnimationFrame(tick);
      }
    }
  }
  FateDisplayPlugin.info = info;
  return FateDisplayPlugin;
})(jsPsychModule);
