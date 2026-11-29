/*
 * 3WAND — codec du protocole de configuration (SysEx) et du format binaire de
 * la configuration (v3). Miroir exact de lib/wand_core/src/wand/{config,protocol}.cpp.
 * Utilisable dans le navigateur (window.WandCodec) et sous Node (require).
 * Toute modification du format doit incrémenter CONFIG_VERSION des deux côtés ;
 * web/test/codec.test.js compare les préréglages octet par octet au firmware.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.WandCodec = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const CONFIG_VERSION = 4;
  const BLOB_SIZE = 175;
  const NUM_MAPPINGS = 8;
  const NUM_ZONES = 4;
  const NUM_LEDS = 10;
  const SYSEX_ID = [0x7d, 0x33, 0x57]; // 7D = non commercial, puis « 3W »
  const CMD = {
    INFO: 0x01, GET_CONFIG: 0x02, SET_CONFIG: 0x03, SAVE: 0x04, FACTORY_RESET: 0x05,
    LIVE: 0x06, RECENTER: 0x07, CALIBRATE: 0x08, BOOTLOADER: 0x09, IDENTIFY: 0x0a,
    LATENCY_TEST: 0x0b, SELF_TEST: 0x0c, PAIR: 0x0d, UNPAIR: 0x0e,
    // Dongle « 3WAND Link » (traitées par le dongle lui-même, jamais relayées) :
    LINK_INFO: 0x20, LINK_PAIR: 0x21, LINK_FORGET: 0x22, LINK_SET_CHANNEL: 0x23, LINK_BOOTLOADER: 0x24,
    // Mise à jour des baguettes par radio, relayée par la clé (README § 21) :
    LINK_OTA_BEGIN: 0x25, LINK_OTA_DATA: 0x26, LINK_OTA_END: 0x27, LINK_OTA_SEND: 0x28, LINK_OTA_STATUS: 0x29,
    LINK_OTA_CANCEL: 0x2a,
  };
  const REPLY_FLAG = 0x40;
  const ERROR_CMD = 0x7f;
  const STATUS_TEXT = [
    'OK', 'longueur invalide', 'version de configuration incompatible', 'CRC invalide',
    "échec de l'enregistrement", 'commande inconnue', 'données invalides', 'aucune baguette reliée sur ce port du dongle',
    'une mise à jour des baguettes est en cours',
  ];
  // RADIO (bit 2) : liaison sans fil active (dongle, ou BLE s'il est compilé) ; BLE = ancien nom.
  const FLAGS = { USB_POWER: 1, USB_MIDI: 2, RADIO: 4, BLE: 4, IMU_OK: 8, CALIBRATING: 16, DIRTY: 32, CHARGING: 64 };
  const RF_STATES = ['radio coupée (sortie USB)', 'aucun dongle appairé', 'recherche du dongle', 'dongle relié', 'appairage en cours'];
  const RADIOS = { ESPNOW: 1, BLE: 2 };
  const OUT = { USB: 1, BLE: 2, DONGLE: 4 };
  const BATTERY_STATE = ['OK', 'faible', 'critique', 'USB'];

  const SOURCES = [
    { id: 0, name: 'Aucune', unit: '' },
    { id: 1, name: 'Tangage (pointe haut/bas)', unit: '°' },
    { id: 2, name: 'Roulis (torsion)', unit: '°' },
    { id: 3, name: 'Lacet (gauche/droite)', unit: '°' },
    { id: 4, name: 'Secousse', unit: 'cg' },
    { id: 5, name: 'Rotation sur l’axe', unit: '°/s' },
    { id: 6, name: 'Vitesse de mouvement', unit: '°/s' },
    { id: 7, name: 'Gyro X (axe de la pointe)', unit: '°/s' },
    { id: 8, name: 'Gyro Y', unit: '°/s' },
    { id: 9, name: 'Gyro Z', unit: '°/s' },
    { id: 10, name: 'Accél. X (pointe)', unit: 'cg' },
    { id: 11, name: 'Accél. Y', unit: 'cg' },
    { id: 12, name: 'Accél. Z', unit: 'cg' },
    { id: 13, name: 'Frappe (choc)', unit: 'cg' },
    { id: 14, name: 'Rotation autour de la verticale', unit: '°/s' },
  ];
  const CURVES = ['Linéaire', 'Exponentielle', 'Logarithmique', 'En S'];
  const PROFILES = ['Instrument (Frappe / Expression / Apprentissage)', 'Classique V3.6'];
  const PLAY_MODES = ['Frappe', 'Expression', 'Apprentissage'];
  const OP_MODES = ['FREEZE', 'INVERT', 'MUTE', 'BOOST', 'SOFTEN', 'MIDI', 'CLASSIC'];
  const LED_MODES = ['Éteintes', 'Couleur fixe', 'Jauge (couleur 1 → 2)', 'Teinte selon la source',
    'Statut V3.6', 'Barre de mode (instrument)'];
  // Mode de sortie (octet 3). Auto : BLE seul s'il est connecté, sinon USB (pas de doublons).
  const OUTPUT_MODES = ['Auto (sans fil si relié, sinon USB)', 'Sans fil (dongle 3WAND Link)', 'USB', 'Les deux'];
  const ZONE_AXES = ['Tangage', 'Roulis'];
  const IMU_CHIPS = ['aucune', 'SC7I22', 'ICM-42688-P'];
  const NOTE_DRUM_AUTO = 128; // 35 + canal
  const NOTE_DEVICE_AUTO = 129; // 50 + MAC % 24
  const NOTE_MAX = 129;
  const PERCENT_UNKNOWN = 255; // sur USB : la cellule n'est pas mesurable
  const LED_BUDGET_MIN = 20;
  const LED_BUDGET_MAX = 600;
  const RANGE_LIMIT = 4000;
  const PRESETS = [
    { id: 'ableton', name: 'Ableton Live' }, { id: 'bitwig', name: 'Bitwig Studio' },
    { id: 'hardware', name: 'Synthé matériel' }, { id: 'classic', name: 'Classique V3.6' },
  ];

  // --- Préréglages (identiques à presetConfig() en C++) ---------------------
  function mapping(enabled, source, cc, inMin, inMax, smoothing, relative) {
    return {
      enabled: enabled ? 1 : 0, source, channel: 0, cc, inMin, inMax, outMin: 0, outMax: 127,
      curve: 0, curveAmount: 50, smoothing: smoothing === undefined ? 10 : smoothing, deadband: 6,
      relative: relative ? 1 : 0,
    };
  }
  function instrumentBase(ccPitch, ccRoll, ccTurn, ccShake) {
    return {
      channel: 1, profile: 0, outputMode: 0, axisMap: [2, 1, 4], startMode: 0, ccIntervalMs: 10,
      sensitivity: 100, invert: 0, diodeDrop10: 33,
      map: [
        mapping(true, 1, ccPitch, -60, 60, 12),
        mapping(true, 2, ccRoll, -60, 60, 12),
        mapping(true, 14, ccTurn, 0, 90, 0, true),
        mapping(false, 4, ccShake, 0, 300, 5),
        mapping(false, 3, ccShake + 1, -90, 90),
        mapping(false, 5, ccShake + 2, -720, 720),
        mapping(false, 6, ccShake + 3, 0, 1000),
        mapping(false, 0, ccShake + 4, 0, 100),
      ],
      strike: {
        thresholdDps: 300, stopCg: 300, velMinDps: 300, velMaxDps: 1500, velCurve: 0, velCurveAmount: 30,
        velFloor: 20, velCeil: 127, noteLenMs: 30, retriggerMs: 40, channel: 0, zoneCount: 3, zoneAxis: 0,
        zoneEdges: [-15, 25, 60], zoneNotes: [36, 38, 42, 46],
      },
      led: {
        mode: 5, brightness: 40, color1: [0, 80, 255], color2: [255, 0, 160], flashOnStrike: 1, offInPlay: 0,
        budgetMa: 300, source: 1, inMin: -60, inMax: 60,
      },
    };
  }
  function presetConfig(id) {
    switch (id) {
      case 'bitwig': return instrumentBase(102, 103, 104, 105);
      case 'hardware': {
        const c = instrumentBase(1, 74, 71, 11);
        c.strike.channel = 10;
        return c;
      }
      case 'classic': {
        const c = instrumentBase(26, 27, 28, 29);
        c.channel = 16;
        c.profile = 1;
        c.map = [
          mapping(true, 8, 23, 0, -45, 0, true),
          mapping(true, 7, 24, 0, 45, 0, true),
          mapping(true, 9, 25, 0, 45, 0, true),
          mapping(true, 11, 29, 100, -100, 15),
          mapping(true, 10, 30, -100, 100, 15),
          mapping(true, 1, 26, -80, 80, 15),
          mapping(true, 2, 27, -80, 80, 15),
          mapping(false, 3, 28, -90, 90, 10),
        ];
        Object.assign(c.strike, { stopCg: 350, velFloor: 127, velCeil: 127, noteLenMs: 120, retriggerMs: 60, zoneCount: 1 });
        c.strike.zoneNotes[0] = NOTE_DRUM_AUTO;
        Object.assign(c.led, { mode: 4, brightness: 20, flashOnStrike: 0, inMin: -80, inMax: 80 });
        return c;
      }
      default: return instrumentBase(20, 21, 22, 23);
    }
  }
  const defaultConfig = () => presetConfig('ableton');

  // --- Validation (même logique que sanitize() en C++) ---------------------
  const num = (v) => Math.round(Number(v) || 0);
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, num(v)));
  const bool = (v) => (v ? 1 : 0);
  const en = (v, count) => { const n = num(v); return n >= 0 && n < count ? n : 0; };
  function sanitize(c) {
    const d = defaultConfig();
    c = c || d;
    const out = {};
    out.channel = c.channel >= 1 && c.channel <= 16 ? num(c.channel) : 1;
    out.profile = en(c.profile, PROFILES.length);
    out.outputMode = en(c.outputMode, OUTPUT_MODES.length); // Auto par défaut : jamais muette
    const ax = Array.isArray(c.axisMap) ? c.axisMap.map(num) : [];
    const used = new Set(ax.map((v) => Math.floor(v / 2)));
    out.axisMap = ax.length === 3 && ax.every((v) => v >= 0 && v <= 5) && used.size === 3 ? ax : [2, 1, 4];
    out.startMode = en(c.startMode, PLAY_MODES.length);
    out.ccIntervalMs = clamp(c.ccIntervalMs, 2, 100);
    out.sensitivity = clamp(c.sensitivity === undefined ? 100 : c.sensitivity, 25, 250);
    out.invert = bool(c.invert);
    out.diodeDrop10 = clamp(c.diodeDrop10 === undefined ? 33 : c.diodeDrop10, 0, 80);
    out.map = Array.from({ length: NUM_MAPPINGS }, (_, i) => {
      const m = Object.assign({}, d.map[i], (c.map && c.map[i]) || {});
      return {
        enabled: bool(m.enabled), source: en(m.source, SOURCES.length), channel: clamp(m.channel, 0, 16),
        cc: clamp(m.cc, 0, 127), inMin: clamp(m.inMin, -RANGE_LIMIT, RANGE_LIMIT),
        inMax: clamp(m.inMax, -RANGE_LIMIT, RANGE_LIMIT), outMin: clamp(m.outMin, 0, 127),
        outMax: clamp(m.outMax, 0, 127), curve: en(m.curve, CURVES.length), curveAmount: clamp(m.curveAmount, 0, 100),
        smoothing: clamp(m.smoothing, 0, 100), deadband: clamp(m.deadband, 5, 40), relative: bool(m.relative),
      };
    });
    const s = Object.assign({}, d.strike, c.strike || {});
    const st = {
      thresholdDps: clamp(s.thresholdDps, 50, 2000), stopCg: clamp(s.stopCg, 0, 1600),
      velMinDps: clamp(s.velMinDps, 0, 3000), velMaxDps: clamp(s.velMaxDps, 50, 4000),
      velCurve: en(s.velCurve, CURVES.length), velCurveAmount: clamp(s.velCurveAmount, 0, 100),
      velFloor: clamp(s.velFloor, 1, 127), velCeil: clamp(s.velCeil, 1, 127), noteLenMs: clamp(s.noteLenMs, 10, 250),
      retriggerMs: clamp(s.retriggerMs, 15, 250), channel: clamp(s.channel, 0, 16), zoneCount: clamp(s.zoneCount, 1, NUM_ZONES),
      zoneAxis: clamp(s.zoneAxis, 0, 1),
    };
    if (st.velMaxDps <= st.velMinDps) st.velMaxDps = st.velMinDps + 50;
    if (st.velCeil < st.velFloor) st.velCeil = st.velFloor;
    const edges = Array.isArray(s.zoneEdges) ? s.zoneEdges : d.strike.zoneEdges;
    st.zoneEdges = [];
    for (let i = 0; i < NUM_ZONES - 1; i++) {
      let e = clamp(edges[i], -90, 90);
      if (i > 0 && e < st.zoneEdges[i - 1]) e = st.zoneEdges[i - 1];
      st.zoneEdges.push(e);
    }
    const notes = Array.isArray(s.zoneNotes) ? s.zoneNotes : d.strike.zoneNotes;
    st.zoneNotes = Array.from({ length: NUM_ZONES }, (_, i) => clamp(notes[i], 0, NOTE_MAX));
    out.strike = st;
    const l = Object.assign({}, d.led, c.led || {});
    const rgb = (v, def) => (Array.isArray(v) && v.length === 3 ? v.map((x) => clamp(x, 0, 255)) : def);
    out.led = {
      mode: en(l.mode, LED_MODES.length), brightness: clamp(l.brightness, 0, 255), color1: rgb(l.color1, d.led.color1),
      color2: rgb(l.color2, d.led.color2), flashOnStrike: bool(l.flashOnStrike), offInPlay: bool(l.offInPlay),
      budgetMa: clamp(l.budgetMa, LED_BUDGET_MIN, LED_BUDGET_MAX), source: en(l.source, SOURCES.length),
      inMin: clamp(l.inMin, -RANGE_LIMIT, RANGE_LIMIT), inMax: clamp(l.inMax, -RANGE_LIMIT, RANGE_LIMIT),
    };
    return out;
  }

  // --- Format binaire --------------------------------------------------------
  function crc16(bytes, len) {
    let crc = 0xffff;
    for (let i = 0; i < len; i++) {
      crc ^= bytes[i] << 8;
      for (let b = 0; b < 8; b++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
    return crc;
  }

  function serialize(cfg) {
    const c = sanitize(cfg);
    const out = new Uint8Array(BLOB_SIZE);
    let n = 0;
    const u8 = (v) => { out[n++] = v & 0xff; };
    const u16 = (v) => { u8(v & 0xff); u8((v >> 8) & 0xff); };
    const i16 = (v) => u16(v & 0xffff);
    u8(CONFIG_VERSION); u8(c.channel); u8(c.profile); u8(c.outputMode);
    c.axisMap.forEach(u8);
    u8(c.startMode); u8(c.ccIntervalMs); u8(c.sensitivity); u8(c.invert); u8(c.diodeDrop10);
    for (const m of c.map) {
      u8(m.enabled); u8(m.source); u8(m.channel); u8(m.cc); i16(m.inMin); i16(m.inMax);
      u8(m.outMin); u8(m.outMax); u8(m.curve); u8(m.curveAmount); u8(m.smoothing); u8(m.deadband); u8(m.relative);
    }
    const s = c.strike;
    u16(s.thresholdDps); u16(s.stopCg); u16(s.velMinDps); u16(s.velMaxDps);
    u8(s.velCurve); u8(s.velCurveAmount); u8(s.velFloor); u8(s.velCeil); u8(s.noteLenMs); u8(s.retriggerMs);
    u8(s.channel); u8(s.zoneCount); u8(s.zoneAxis);
    s.zoneEdges.forEach((e) => u8(e & 0xff));
    s.zoneNotes.forEach(u8);
    const l = c.led;
    u8(l.mode); u8(l.brightness);
    l.color1.forEach(u8);
    l.color2.forEach(u8);
    u8(l.flashOnStrike); u8(l.offInPlay); u16(l.budgetMa); u8(l.source); i16(l.inMin); i16(l.inMax);
    u16(crc16(out, n));
    if (n !== BLOB_SIZE) throw new Error('taille de blob inattendue : ' + n);
    return out;
  }

  // v3 -> v4 : même disposition ; l'octet 3 passe du masque de sorties au mode.
  function deserialize(bytes) {
    if (!bytes || bytes.length !== BLOB_SIZE) return { ok: false, status: 1 };
    const fromV3 = bytes[0] === 3;
    if (bytes[0] !== CONFIG_VERSION && !fromV3) return { ok: false, status: 2 };
    if (crc16(bytes, BLOB_SIZE - 2) !== (bytes[BLOB_SIZE - 2] | (bytes[BLOB_SIZE - 1] << 8))) return { ok: false, status: 3 };
    let n = 1;
    const u8 = () => bytes[n++];
    const i8 = () => { const v = u8(); return v & 0x80 ? v - 0x100 : v; };
    const u16 = () => { const lo = u8(); return lo | (u8() << 8); };
    const i16 = () => { const v = u16(); return v & 0x8000 ? v - 0x10000 : v; };
    const c = { channel: u8(), profile: u8(), outputMode: u8(), axisMap: [u8(), u8(), u8()], startMode: u8(),
      ccIntervalMs: u8(), sensitivity: u8(), invert: u8(), diodeDrop10: u8() };
    c.map = [];
    for (let i = 0; i < NUM_MAPPINGS; i++) {
      c.map.push({
        enabled: u8(), source: u8(), channel: u8(), cc: u8(), inMin: i16(), inMax: i16(), outMin: u8(), outMax: u8(),
        curve: u8(), curveAmount: u8(), smoothing: u8(), deadband: u8(), relative: u8(),
      });
    }
    c.strike = {
      thresholdDps: u16(), stopCg: u16(), velMinDps: u16(), velMaxDps: u16(), velCurve: u8(), velCurveAmount: u8(),
      velFloor: u8(), velCeil: u8(), noteLenMs: u8(), retriggerMs: u8(), channel: u8(), zoneCount: u8(), zoneAxis: u8(),
      zoneEdges: [i8(), i8(), i8()], zoneNotes: [u8(), u8(), u8(), u8()],
    };
    c.led = {
      mode: u8(), brightness: u8(), color1: [u8(), u8(), u8()], color2: [u8(), u8(), u8()], flashOnStrike: u8(),
      offInPlay: u8(), budgetMa: u16(), source: u8(), inMin: i16(), inMax: i16(),
    };
    if (fromV3) c.outputMode = c.outputMode === OUT.USB ? 2 : c.outputMode === OUT.BLE ? 1 : 0;
    return { ok: true, status: 0, migrated: fromV3, config: sanitize(c) };
  }

  // --- 7 bits et SysEx -------------------------------------------------------
  function pack7(bytes) {
    const out = [];
    for (let i = 0; i < bytes.length; i += 7) {
      const g = bytes.slice(i, i + 7);
      let msbs = 0;
      g.forEach((b, k) => { if (b & 0x80) msbs |= 1 << k; });
      out.push(msbs);
      g.forEach((b) => out.push(b & 0x7f));
    }
    return out;
  }

  function unpack7(data) {
    const out = [];
    let i = 0;
    while (i < data.length) {
      const msbs = data[i++];
      const g = Math.min(7, data.length - i);
      if (msbs & 0x80 || g === 0) return null;
      for (let k = 0; k < g; k++) {
        const b = data[i + k];
        if (b & 0x80) return null;
        out.push(b | (((msbs >> k) & 1) << 7));
      }
      i += g;
    }
    return new Uint8Array(out);
  }

  function buildSysex(cmd, payload) {
    const body = payload && payload.length ? pack7(Array.from(payload)) : [];
    return new Uint8Array([0xf0, ...SYSEX_ID, cmd & 0x7f, ...body, 0xf7]);
  }

  function parseSysex(data) {
    if (!data || data.length < 6 || data[0] !== 0xf0 || data[data.length - 1] !== 0xf7) return null;
    if (data[1] !== SYSEX_ID[0] || data[2] !== SYSEX_ID[1] || data[3] !== SYSEX_ID[2]) return null;
    const raw = Array.from(data.slice(5, data.length - 1));
    const payload = raw.length ? unpack7(raw) : new Uint8Array(0);
    if (!payload) return null;
    return { cmd: data[4], payload };
  }

  const s16 = (p, i) => { const v = p[i] | (p[i + 1] << 8); return v & 0x8000 ? v - 0x10000 : v; };
  const u16le = (p, i) => p[i] | (p[i + 1] << 8);

  function parseInfo(p) {
    return {
      version: p[0] + '.' + p[1] + '.' + p[2], configVersion: p[3], batteryMv: u16le(p, 4), batteryState: p[6],
      batteryPercent: p[7], flags: p[8], resetReason: p[9], mappings: p[10], zones: p[11], buttons: p[12], leds: p[13],
      deviceNote: p[14], imuChip: p[15], imuRateHz: u16le(p, 16), imuIrq: p[18], bleIntervalUnits: u16le(p, 19),
      imuWhoAmI: p[21], imuAddr: p[22], vswMv: u16le(p, 23),
      board: p.length > 25 ? p[25] : 14,  // 0.4.0 : 20 = carte 2.0, 14 = carte 1.4 (absent avant 0.4.0)
      // 0.5.0 : radio
      rfRadios: p.length > 26 ? p[26] : 0, rfState: p.length > 27 ? p[27] : 0,
      rfChannel: p.length > 28 ? p[28] : 0, rfSlot: p.length > 29 ? p[29] : 255,
    };
  }

  function parseLive(p) {
    return {
      pitch: s16(p, 0) / 10, roll: s16(p, 2) / 10, yaw: s16(p, 4) / 10, shake: u16le(p, 6), spin: s16(p, 8),
      motion: u16le(p, 10), batteryMv: u16le(p, 12), batteryPercent: p[14], batteryState: p[15], buttons: p[16],
      flags: p[17], profile: p[18], mode: p[19], learn: p[20], signal: p[21], hold: p[22], swingDps: u16le(p, 23),
      strikeCount: p[25], lastVelocity: p[26], lastZone: p[27], lastPeakDps: u16le(p, 28), bleIntervalUnits: u16le(p, 30),
      vswMv: u16le(p, 32), activeOutputs: p[34],
    };
  }

  // Réponse LINK_INFO du dongle : état et baguettes appairées (une par port USB-MIDI).
  function parseLinkInfo(p) {
    const slots = [];
    for (let i = 0, k = 7; i < p[5] && k + 16 <= p.length; i++, k += 16) {
      const name = String.fromCharCode(...p.slice(k + 4, k + 16).filter((c) => c > 0));
      slots.push({ used: !!p[k], up: !!p[k + 1], battery: p[k + 2], rssi: p[k + 3] > 127 ? p[k + 3] - 256 : p[k + 3], name });
    }
    return { version: p[0] + '.' + p[1] + '.' + p[2], channel: p[3], pairing: !!p[4], port: p[6], slots };
  }

  const intervalMs = (units) => units * 1.25;

  // ---- Mise à jour des baguettes par radio (mêmes règles que wand/ota.h) ----
  const OTA = { CHUNK: 224, KIND_WAND: 1, KIND_LINK: 2, CHIP_ESP32S3: 9, MIN_SIZE: 4096 };
  const OTA_RESULT_TEXT = [
    'OK', 'taille invalide', "image pour une autre puce que l'ESP32-S3", "ce n'est pas une image de baguette",
    "image pour l'autre carte (2.0 / 1.4)", 'accu sous 30 % (branchez l’USB)', 'baguette en jeu ou occupée (posez-la)',
    'liaison radio instable', "erreur d'écriture en flash", 'SHA-256 différent (image abîmée)', 'image invalide',
    'plus de nouvelles (délai dépassé)', 'annulée', 'transfert perdu par la baguette', "revenue à l'ancien firmware",
  ];
  const OTA_PORT_STATES = ['—', 'en attente', 'envoi', 'vérification', 'redémarrage', 'à jour', 'échec', 'absente'];
  const OTA_ACTIVE_STATES = [1, 2, 3, 4];

  function crc32(bytes, n = bytes.length) {
    let c = 0xffffffff;
    for (let i = 0; i < n; i++) {
      c ^= bytes[i];
      for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
    return (~c) >>> 0;
  }
  const u32le = (p, i) => (p[i] | (p[i + 1] << 8) | (p[i + 2] << 16) | (p[i + 3] << 24)) >>> 0;
  const le32 = (v) => [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff];

  // Analyse d'une image d'application (.bin) : en-tête ESP, puce, marqueur
  // « 3WANDIMG » + type + carte + version + CRC-32 (un seul marqueur valide).
  function parseImage(bytes) {
    const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    if (b.length < OTA.MIN_SIZE || b[0] !== 0xe9) return { ok: false, error: "ce n'est pas une image d'application ESP32" };
    const chip = b[12] | (b[13] << 8);
    if (chip !== OTA.CHIP_ESP32S3) return { ok: false, error: OTA_RESULT_TEXT[2], chip };
    const magic = [0x33, 0x57, 0x41, 0x4e, 0x44, 0x49, 0x4d, 0x47];  // 3WANDIMG
    let found = null;
    for (let i = 0; i + 20 <= b.length; i++) {
      if (b[i] !== 0x33) continue;
      let k = 1;
      while (k < 8 && b[i + k] === magic[k]) k++;
      if (k < 8 || b[i + 13] || b[i + 14] || b[i + 15]) continue;
      if (crc32(b.subarray(i, i + 16)) !== u32le(b, i + 16)) continue;
      const id = { kind: b[i + 8], board: b[i + 9], version: b[i + 10] + '.' + b[i + 11] + '.' + b[i + 12] };
      if (found && (found.kind !== id.kind || found.board !== id.board || found.version !== id.version))
        return { ok: false, error: 'identité ambiguë' };
      found = id;
    }
    if (!found) return { ok: false, error: "pas d'identité 3WAND dans l'image" };
    return { ok: true, chip, size: b.length, ...found };
  }

  // Réponse LINK_OTA_STATUS : image en attente sur la clé, port en cours, état par port.
  function parseOtaStatus(p) {
    const ports = [];
    for (let i = 0, k = 8; i < p[7] && k + 6 <= p.length; i++, k += 6)
      ports.push({ state: p[k], result: p[k + 1], percent: p[k + 2], version: p[k + 3] + '.' + p[k + 4] + '.' + p[k + 5] });
    return {
      staged: !!p[0], kind: p[1], board: p[2], version: p[3] + '.' + p[4] + '.' + p[5],
      current: p[6] === 0xff ? -1 : p[6], ports,
      busy: ports.some((q) => OTA_ACTIVE_STATES.includes(q.state)),
    };
  }

  // --- Calculs identiques au firmware (aperçus dans la page) -----------------
  const clamp01 = (x) => (x > 0 ? (x > 1 ? 1 : x) : 0);
  function normalize(v, lo, hi) {
    const span = hi - lo;
    if (Math.abs(span) < 1e-6) return v >= lo ? 1 : 0;
    return clamp01((v - lo) / span);
  }
  function applyCurve(x, curve, amount) {
    x = clamp01(x);
    const k = 1 + (4 * Math.min(100, amount)) / 100;
    switch (curve) {
      case 1: return Math.pow(x, k);
      case 2: return 1 - Math.pow(1 - x, k);
      case 3: return x < 0.5 ? 0.5 * Math.pow(2 * x, k) : 1 - 0.5 * Math.pow(2 * (1 - x), k);
      default: return x;
    }
  }
  // Valeur CC d'une association absolue ; null si relative ou source non transmise.
  function previewOutput(m, sourceValue) {
    if (m.relative || sourceValue === null) return null;
    const y = applyCurve(normalize(sourceValue, m.inMin, m.inMax), m.curve, m.curveAmount);
    return Math.round(m.outMin + y * (m.outMax - m.outMin));
  }
  function liveSourceValue(live, source) {
    switch (source) {
      case 0: return 0;
      case 1: return live.pitch;
      case 2: return live.roll;
      case 3: return live.yaw;
      case 4: return live.shake;
      case 5: return live.spin;
      case 6: return live.motion;
      default: return null;
    }
  }
  // Vélocité d'une frappe (StrikeDetector::velocityFor).
  function strikeVelocity(s, peakDps) {
    const y = applyCurve(normalize(peakDps, s.velMinDps, s.velMaxDps), s.velCurve, s.velCurveAmount);
    return Math.max(1, Math.min(127, Math.round(s.velFloor + y * (s.velCeil - s.velFloor))));
  }
  // Zone d'une frappe selon l'angle (StrikeDetector::zoneFor).
  function strikeZone(s, angle) {
    let zone = 0;
    for (let i = 0; i < Math.min(NUM_ZONES, Math.max(1, s.zoneCount)) - 1; i++) if (angle >= s.zoneEdges[i]) zone = i + 1;
    return zone;
  }
  function noteName(n, channel, deviceNote) {
    if (n === NOTE_DRUM_AUTO) return '35 + canal' + (channel ? ' (' + (35 + channel) + ')' : '');
    if (n === NOTE_DEVICE_AUTO) return 'baguette' + (deviceNote ? ' (' + deviceNote + ')' : '');
    const names = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
    return names[n % 12] + (Math.floor(n / 12) - 2) + ' (' + n + ')';
  }

  return {
    CONFIG_VERSION, BLOB_SIZE, NUM_MAPPINGS, NUM_ZONES, NUM_LEDS, SYSEX_ID, CMD, REPLY_FLAG, ERROR_CMD, STATUS_TEXT,
    FLAGS, RF_STATES, RADIOS, OUT, BATTERY_STATE, SOURCES, CURVES, PROFILES, PLAY_MODES, OP_MODES, LED_MODES, OUTPUT_MODES, ZONE_AXES,
    IMU_CHIPS, NOTE_DRUM_AUTO, NOTE_DEVICE_AUTO, NOTE_MAX, PERCENT_UNKNOWN, LED_BUDGET_MIN, LED_BUDGET_MAX, PRESETS,
    presetConfig, defaultConfig, sanitize, crc16, serialize, deserialize, pack7, unpack7, buildSysex, parseSysex,
    OTA, OTA_RESULT_TEXT, OTA_PORT_STATES, crc32, u32le, le32, parseImage, parseOtaStatus,
    parseInfo, parseLive, parseLinkInfo, intervalMs, normalize, applyCurve, previewOutput, liveSourceValue, strikeVelocity,
    strikeZone, noteName,
  };
});
