'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { SOURCE_FORMAT_LABELS, resolveRatingsSlot } = require('../draft/source-slots.cjs');
const { parseSeventeenLandsCsv } = require('../draft/sources/seventeenlands.cjs');
const { parseUntappedCsv } = require('../draft/sources/untapped.cjs');

const EMPTY = Object.freeze([]);
const SOURCE_FORMATS = ['any', 'premier', 'quick', 'traditional', 'pick-two', 'sealed', 'traditional-sealed'];

// Holds every imported 17Lands/Untapped CSV by draft-type slot plus the bundled
// sample rows, and answers which data feeds a given live format.
function createSourceImportStore(library = null) {
  const profiles = Object.create(null);
  const profileKey = (setCode) => /^[a-z0-9]{1,12}$/.test(String(setCode || '').toLowerCase()) ? String(setCode).toLowerCase() : 'legacy';
  const profile = (setCode) => profiles[profileKey(setCode)] ||= { seventeenLands: {}, untapped: {} };
  const selectedImports = (source, setCode) => {
    const selected = profile(setCode)[source];
    return Object.keys(selected).length ? selected : profile('legacy')[source];
  };
  // Keep the built-ins out of the user's files, preferences and backups.
  const checked = new WeakMap();
  const knownNames = new Map();
  function matches(entry, names) {
    if (!names?.size) return true;
    if (!checked.has(entry)) checked.set(entry, new WeakMap());
    const results = checked.get(entry);
    if (!results.has(names)) {
      const n = entry.data.filter(row => names.has(row.key)).length;
      results.set(names, n > 0 && n * 2 > entry.data.length);
    }
    return results.get(names);
  }
  const bundled = code => library?.profile(profileKey(code));
  let samples = { seventeenLands: [], untapped: [] };

  const parse = (source, text) => (source === 'seventeenLands' ? parseSeventeenLandsCsv(text) : parseUntappedCsv(text));

  const remember = (source, filePath, format, label, data, setCode = 'legacy') => {
    if (!['seventeenLands', 'untapped'].includes(source) || !SOURCE_FORMATS.includes(format)) throw new Error('Unknown ratings slot');
    profile(setCode)[source][format] = { label: label || path.basename(filePath), count: data.length, path: filePath, data, setCode: profileKey(setCode), legacy: profileKey(setCode) === 'legacy' };
    return data;
  };

  const loadCsv = (source, filePath, format = 'any', label = null, setCode = 'legacy') =>
    remember(source, filePath, format, label, parse(source, fs.readFileSync(filePath, 'utf8')), setCode);

  const setSamples = (rows) => {
    samples = {
      seventeenLands: rows.seventeenLands || [],
      untapped: rows.untapped || []
    };
  };

  const loadSamples = (fixturePaths) => {
    setSamples({
      seventeenLands: parseSeventeenLandsCsv(fs.readFileSync(fixturePaths.seventeenLands, 'utf8')),
      untapped: parseUntappedCsv(fs.readFileSync(fixturePaths.untapped, 'utf8'))
    });
  };

  function validateImport(data, setCode, names) {
    const keys = bundled(setCode)?.names || names;
    if (!matches({ data }, keys)) throw new Error('The card names do not match ' + setCode.toUpperCase() + '. The previous ratings are unchanged.');
    if (!data.some(r => (!keys?.size || keys.has(r.key)) && Number.isFinite(r.gihWinRate ?? r.inHandWinRate))) {
      throw new Error('No matching cards have a usable win rate. The previous ratings are unchanged.');
    }
  }

  // The live draft's format selects its matching import; the all-formats slot backs it up.
  const resolve = (source, format, setCode = 'legacy') => resolveRatingsSlot(slotEntries(source, setCode), format);

  // An explicit exact import wins, even if it needs repair. A built-in
  // applies only to its exact event. Never assign a legacy file by guessing.
  const slotEntries = (source, setCode = 'legacy') => {
    const imports = selectedImports(source, setCode);
    const pack = bundled(setCode);
    const slots = source === 'seventeenLands' ? pack?.slots : null;
    return SOURCE_FORMATS.flatMap(format => {
      const entry = imports[format];
      if (slots?.[format] && (!entry || entry.legacy)) return [slots[format]];
      if (!entry) return [];
      const mismatch = !matches(entry, pack?.names || knownNames.get(profileKey(setCode)));
      return [{ format, ...entry, mismatch, data: mismatch ? [] : entry.data }];
    });
  };

  const inventory = (source, setCode = 'legacy') => {
    const imports = selectedImports(source, setCode);
    const result = {};
    for (const format of SOURCE_FORMATS) {
      const entry = imports[format];
      result[format] = entry ? { label: entry.label, count: entry.count, legacy: entry.legacy, setCode: entry.setCode } : null;
    }
    return result;
  };

  const viewState = (source, { demo, format, setCode = 'legacy' }) => {
    const sampleLabel = source === 'seventeenLands' ? '17Lands sample' : 'Untapped sample';
    if (demo) {
      return { kind: 'sample', label: sampleLabel, count: samples[source].length, activeFormat: null, imports: inventory(source, setCode) };
    }
    const resolved = setCode ? resolve(source, format, setCode) : null;
    return {
      kind: resolved?.mismatch ? 'mismatch' : resolved?.bundled ? 'bundled' : resolved ? 'import' : 'none',
      legacy: Boolean(resolved?.legacy),
      setCode: profileKey(setCode),
      label: resolved ? `${resolved.label} · ${SOURCE_FORMAT_LABELS[resolved.format]}${resolved.legacy ? ' · legacy import' : ''}` : `No ${source === 'seventeenLands' ? '17Lands' : 'Untapped'} import for this event type`,
      count: resolved ? resolved.count : 0,
      activeFormat: resolved ? resolved.format : null,
      imports: inventory(source, setCode)
    };
  };

  const settingsPayload = (existing = {}) => {
    const payload = JSON.parse(JSON.stringify(existing));
    for (const [setCode, imports] of Object.entries(profiles)) {
      payload[setCode] ||= {};
      for (const source of ['seventeenLands', 'untapped']) {
        payload[setCode][source] ||= {};
        for (const [format, entry] of Object.entries(imports[source])) {
          if (entry?.path) payload[setCode][source][format] = { path: entry.path, label: entry.label };
        }
      }
    }
    return payload;
  };

  const activeData = ({ demo, format, setCode = 'legacy' }) => {
    if (demo) return { ...samples };
    if (!setCode) return { seventeenLands: EMPTY, untapped: EMPTY };
    return {
      seventeenLands: resolve('seventeenLands', format, setCode)?.data || EMPTY,
      untapped: resolve('untapped', format, setCode)?.data || EMPTY
    };
  };

  return {
    available: library?.available || [],
    bundled, validateImport,
    registerNames(code, names) {
      if (names.size && !bundled(code)) knownNames.set(profileKey(code), names);
    },
    backupEntries: () => Object.entries(profiles).flatMap(([setCode, imports]) => ['seventeenLands', 'untapped'].flatMap((source) => Object.entries(imports[source]).map(([format, entry]) => ({ setCode, source, format, label: entry.label, data: entry.data })))),
    parse,
    remember,
    loadCsv,
    loadSamples,
    setSamples,
    resolve,
    has: (source, format, setCode = 'legacy') => Boolean(profile(setCode)[source]?.[format]),
    inventory,
    slotEntries,
    viewState,
    settingsPayload,
    activeData
  };
}

module.exports = { SOURCE_FORMATS, SOURCE_FORMAT_LABELS, createSourceImportStore };
