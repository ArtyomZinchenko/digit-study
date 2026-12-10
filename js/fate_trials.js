/*
fate_trials.js: trial sequence and stimulus assignment.
Works in the browser (globals) and in Node (module.exports).
*/

(function (root) {
  'use strict';

  // -------------------------------------------------------------------------
  // DESIGN SETTINGS
  // -------------------------------------------------------------------------
  const KEYS = ['a', 's', 'd'];

  const DIGIT_MAPPINGS = {
    1: { a: [4, 5], s: [6, 7], d: [8, 9] },
    2: { a: [8, 9], s: [6, 7], d: [4, 5] },
  };

  const COLOUR_NAMES = ['red', 'orange', 'green', 'blue', 'purple'];
  const N_BLOCKS = 7;
  const N_PRACTICE_TRIPLETS = 18;
  const MIN_IMAGE_LAG = 30;

  const EXCLUDED_IMAGES = ['ball02', 'cottonpad', 'divider02', 'floortile01', 'floortile02',
    'folder', 'woodboard'];

  const CONCEPT_GROUPS = {
    elephant: ['africanelephant', 'asianelephant'],
    tiger: ['tiger02', 'whitetiger'],
    chair: ['armchair02', 'officechair01', 'officechair03', 'outdoorchair',
      'patiochair', 'rockingchair', 'powerchair', 'wheelchair'],
    wheel: ['wheel01', 'wheel04', 'wagonwheel', 'steeringwheel'],
    key: ['key01', 'key07', 'carkey', 'usbkey'],
    mailbox: ['mailbox01', 'postalmailbox01'],
    mask: ['mask02a', 'mask04', 'masquerademask01', 'hockeygoaliemask'],
  };

  const DIRECTIONS = ['colour_conflict', 'object_conflict'];

  // -------------------------------------------------------------------------
  // RANDOM NUMBERS: seeded (mulberry32), so a session can be reproduced from
  // the seed saved in the data.
  // -------------------------------------------------------------------------
  function makeRng(seed) {
    let a = seed >>> 0;
    const random = function () {
      a = (a + 0x6D2B79F5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    return {
      random,
      randint: (lo, hi) => lo + Math.floor(random() * (hi - lo + 1)),   // inclusive, as Python
      choice: (arr) => arr[Math.floor(random() * arr.length)],
      uniform: (lo, hi) => lo + random() * (hi - lo),
      shuffle(arr) {                                                     // in place
        for (let i = arr.length - 1; i > 0; i--) {
          const j = Math.floor(random() * (i + 1));
          [arr[i], arr[j]] = [arr[j], arr[i]];
        }
        return arr;
      },
      sample(arr, n) { return this.shuffle(arr.slice()).slice(0, n); },
    };
  }

  // -------------------------------------------------------------------------
  // IMAGES
  // -------------------------------------------------------------------------
  function conceptOf(name) {
    for (const [concept, members] of Object.entries(CONCEPT_GROUPS)) {
      if (members.includes(name)) return concept;
    }
    return name.replace(/\d+[a-z]?$/, '');      // vase02 -> vase, mask02a -> mask
  }

  function filterImages(names) {
    return names.filter((n) => !EXCLUDED_IMAGES.includes(n)).sort();
  }

  // -------------------------------------------------------------------------
  // 1. ABSTRACT TRIPLET LIST
  // -------------------------------------------------------------------------
  function abstractTriplet(tripletType, probe1Feature, probe2Feature, r1, r2, r3) {
    let probe1Condition;
    if (tripletType === 'probe1_same_key') {
      probe1Condition = probe1Feature === 'repeat' ? 'complete' : 'partial_response';
    } else {
      probe1Condition = probe1Feature === 'repeat' ? 'conflict' : 'control';
    }
    const probe2Response = r3 === r1 ? 'same' : 'different';
    return {
      triplet_type: tripletType,
      cell: `${tripletType}_${probe1Condition}_${probe2Feature}_${probe2Response}`,
      probe1_condition: probe1Condition,
      probe1_feature: probe1Feature,
      probe1_response: r2 === r1 ? 'repeat' : 'change',
      probe2_feature: probe2Feature,
      probe2_response: probe2Response,
      probe2_vs_probe1_key: r3 === r2 ? 'repeat' : 'change',
      probe2_key_source: (r3 === r1 && r1 === r2) ? 'prime_and_probe1'
        : r3 === r1 ? 'prime' : r3 === r2 ? 'probe1' : 'new',
      prime_key: r1, probe1_key: r2, probe2_key: r3,
    };
  }

  function balancedSet(rng) {
    const triplets = [];
    for (const f1 of ['repeat', 'change']) {
      for (const f2 of ['old', 'new']) {
        for (const r1 of KEYS) {
          const others = KEYS.filter((k) => k !== r1);
          for (const r2 of others) {
            const third = KEYS.filter((k) => k !== r1 && k !== r2)[0];
            triplets.push(abstractTriplet('main', f1, f2, r1, r2, r1));
            triplets.push(abstractTriplet('main', f1, f2, r1, r2, third));
            triplets.push(abstractTriplet('probe2_same_key', f1, f2, r1, r2, r2));
          }
          for (const r3 of KEYS) {
            triplets.push(abstractTriplet('probe1_same_key', f1, f2, r1, r1, r3));
          }
        }
      }
    }
    rng.shuffle(triplets);
    return triplets;
  }

  function buildPractice(rng, n = N_PRACTICE_TRIPLETS) {
    return rng.sample(balancedSet(rng), n);
  }

  /** Put a stopped triplet back at a random LATER position in the block. */
  function putBackLater(rest, repeat, rng) {
    const position = rest.length ? rng.randint(1, rest.length) : 0;
    return rest.slice(0, position).concat([repeat], rest.slice(position));
  }

  // -------------------------------------------------------------------------
  // 2. CONCRETE STIMULI
  // -------------------------------------------------------------------------
  class TripletMaker {
    constructor(imageNames, direction, mappingVersion, rng) {
      if (!DIRECTIONS.includes(direction)) throw new Error('bad direction ' + direction);
      this.rng = rng;
      this.images = imageNames.slice();
      this.concept = {};
      for (const n of this.images) this.concept[n] = conceptOf(n);
      this.direction = direction;
      this.digits = DIGIT_MAPPINGS[mappingVersion];
      this.nTriplets = 0;
      this.uses = {};               // image -> number of triplets
      this.conceptLast = {};        // concept -> triplet number of last use
      this.pairings = {};           // image -> [[colour, key], ...]
      for (const n of this.images) { this.uses[n] = 0; this.pairings[n] = []; }
      this.previousColours = new Set();
      this.previousDigit = null;
    }

    _digit(key, avoid, preferNot = []) {
      const options = this.digits[key].filter((d) => !avoid.includes(d));
      const better = options.filter((d) => !preferNot.includes(d));
      return this.rng.choice(better.length ? better : options);
    }

    _colour(avoid) {
      return this.rng.choice(COLOUR_NAMES.filter((c) => !avoid.includes(c)));
    }

    _image(taken, colour, key) {
      const takenConcepts = new Set(taken.map((t) => this.concept[t]));
      const free = (name) => {
        const c = this.concept[name];
        const last = this.conceptLast[c];
        return !takenConcepts.has(c) &&
          (last === undefined || this.nTriplets - last >= MIN_IMAGE_LAG);
      };
      let candidates = this.images.filter(free);
      if (!candidates.length) {      // should not happen; relax the lag
        candidates = this.images.filter((n) => !takenConcepts.has(this.concept[n]));
      }
      const fewest = Math.min(...candidates.map((n) => this.uses[n]));
      candidates = candidates.filter((n) => this.uses[n] === fewest);
      const penalty = (name) => this.pairings[name]
        .reduce((s, [c, k]) => s + (c === colour) + (k === key), 0);
      const best = Math.min(...candidates.map(penalty));
      return this.rng.choice(candidates.filter((n) => penalty(n) === best));
    }

    /** Returns [tripletInfo, [prime, probe1, probe2]]. */
    make(t) {
      const r1 = t.prime_key, r2 = t.probe1_key, r3 = t.probe2_key;

      const d1 = this._digit(r1, [this.previousDigit]);
      const d2 = this._digit(r2, [d1]);
      const d3 = this._digit(r3, [d2], [d1]);

      const prev = [...this.previousColours];
      const c1 = prev.length < COLOUR_NAMES.length ? this._colour(prev) : this._colour([]);
      let c2, c3;
      if (this.direction === 'colour_conflict') {
        c2 = t.probe1_feature === 'repeat' ? c1 : this._colour([c1]);
        c3 = this._colour([c1, c2]);
      } else {
        c2 = this._colour([c1]);
        c3 = t.probe2_feature === 'old' ? c1 : this._colour([c1, c2]);
      }

      const o1 = this._image([], c1, r1);
      let o2, o3;
      if (this.direction === 'colour_conflict') {
        o2 = this._image([o1], c2, r2);
        o3 = t.probe2_feature === 'old' ? o1 : this._image([o1, o2], c3, r3);
      } else {
        o2 = t.probe1_feature === 'repeat' ? o1 : this._image([o1], c2, r2);
        o3 = this._image([o1, o2], c3, r3);
      }

      const displays = [
        { display: 'prime', image: o1, colour: c1, digit: d1, correct_key: r1 },
        { display: 'probe1', image: o2, colour: c2, digit: d2, correct_key: r2 },
        { display: 'probe2', image: o3, colour: c3, digit: d3, correct_key: r3 },
      ];

      this.nTriplets += 1;
      for (const image of new Set([o1, o2, o3])) {
        this.uses[image] += 1;
        this.conceptLast[this.concept[image]] = this.nTriplets;
      }
      for (const d of displays) {
        d.concept = this.concept[d.image];
        d.image_use = this.uses[d.image];
        this.pairings[d.image].push([d.colour, d.correct_key]);
      }
      this.previousColours = new Set([c1, c2, c3]);
      this.previousDigit = d3;

      const info = Object.assign({}, t, {
        direction: this.direction,
        conflict_feature: this.direction === 'colour_conflict' ? 'colour' : 'object',
        test_feature: this.direction === 'colour_conflict' ? 'object' : 'colour',
        triplet_serial: this.nTriplets,
      });
      return [info, displays];
    }

    /** Call when a triplet was stopped early: the last digit SHOWN. */
    setLastDigit(digit) { this.previousDigit = digit; }
  }

  const api = {
    KEYS, DIGIT_MAPPINGS, COLOUR_NAMES, N_BLOCKS, N_PRACTICE_TRIPLETS, MIN_IMAGE_LAG,
    EXCLUDED_IMAGES, DIRECTIONS, makeRng, conceptOf, filterImages, balancedSet,
    buildPractice, putBackLater, TripletMaker,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.FateTrials = api;
})(typeof window !== 'undefined' ? window : globalThis);
