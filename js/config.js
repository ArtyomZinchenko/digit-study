/*
config.js: settings
*/
window.FATE_CONFIG = {
  // --- Design ------------------------------------------------------------
  DIRECTION: 'colour_conflict',
  DESIGN_VERSION: 'online-1',
  N_BLOCKS: 7,
  TEST_RUN_BLOCKS: 1,
  MAX_ATTEMPTS: 3,
  MAX_PRACTICE_ROUNDS: 2,
  PRACTICE_MIN_ACCURACY: 80,        // percent
  BREAK_ACCURACY_WARNING: 85,       // percent; below this the break screen asks for more care

  // --- Timing (ms) ---------------------------------------------------------
  RESPONSE_DEADLINE: 2000,
  BLANK_DURATION: 300,
  ITI_MIN: 1000,
  ITI_MAX: 1500,
  FEEDBACK_DURATION: 1000,

  // --- Colours (0-255 RGB) -------------------------------------------------------
  COLOURS: {
    red: [255, 94, 90],
    orange: [218, 126, 27],
    green: [2, 173, 47],
    blue: [22, 155, 241],
    purple: [210, 100, 255],
  },
  BACKGROUND: [90, 90, 90],

  // --- Sizes, in % of the window height ------------------------------------------
  IMAGE_SIZE: 42,
  FRAME_WIDTH: 5.5 * 0.95,
  DISC_RADIUS: 4.2,
  DIGIT_HEIGHT: 6.0,

  // --- Minimum window size ---------------------------------------------------
  MIN_WIDTH: 1000,
  MIN_HEIGHT: 600,

  // --- Data saving and credit -------------------------------------------------
  DATAPIPE_EXPERIMENT_ID: '0Pwgnj7vOmTX',
  SONA_COMPLETION_URL: 'https://universitaettrier.sona-systems.com/webstudy_credit.aspx?experiment_id=2883&credit_token=b9fe1a5be1234020ab904253dbc7f4dc&survey_code=',
  TEST_KEY_HASH: 'ea31717b1e712e275361077598f8cc2853371c1a16e182f6731e3d01f59209dd',

  CONTACT: 'zinchenko@uni-trier.de',
};
