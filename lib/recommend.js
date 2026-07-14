import fs from 'fs';
import path from 'path';

let cachedModel = null;

export function loadModelData() {
  if (cachedModel) return cachedModel;

  const filePath = path.join(process.cwd(), 'public', 'model_data.json');
  try {
    const fileContents = fs.readFileSync(filePath, 'utf8');
    cachedModel = JSON.parse(fileContents);
    return cachedModel;
  } catch (error) {
    console.error('Error loading model data:', error);
    return {
      version: 0,
      encoders: { pitch_types: ['FF', 'SI', 'FC', 'SL', 'CU', 'CH', 'FS', 'ST', 'KC', 'SV', 'KN', 'FO'] },
      recommendations: {},
      first_pitch_patterns: {},
      count_patterns: {},
      fallbacks: {},
      metrics: {},
      zone_descriptions: {}
    };
  }
}

export function getZoneDescription(zone, modelData = {}) {
  const fromModel = modelData.zone_descriptions?.[String(zone)];
  if (fromModel) return fromModel;

  const descriptions = {
    1: 'Top-Left (Strike)', 2: 'Top-Center (Strike)', 3: 'Top-Right (Strike)',
    4: 'Middle-Left (Strike)', 5: 'Middle-Center (Strike)', 6: 'Middle-Right (Strike)',
    7: 'Bottom-Left (Strike)', 8: 'Bottom-Center (Strike)', 9: 'Bottom-Right (Strike)',
    10: 'High-Left (Ball)', 11: 'High-Left-Center (Ball)', 12: 'High-Center (Ball)',
    13: 'High-Right-Center (Ball)', 14: 'High-Right (Ball)',
    15: 'Left-Top (Ball)', 16: 'Right-Top (Ball)',
    17: 'Left-Middle (Ball)', 18: 'Right-Middle (Ball)',
    19: 'Left-Bottom (Ball)', 20: 'Right-Bottom (Ball)',
    21: 'Low-Left (Ball)', 22: 'Low-Left-Center (Ball)', 23: 'Low-Center (Ball)',
    24: 'Low-Right-Center (Ball)', 25: 'Low-Right (Ball)'
  };
  return descriptions[zone] || `Zone ${zone}`;
}

function decorate(recs, modelData) {
  return recs.map((rec) => ({
    pitch_type: rec.pitch_type,
    zone: Number(rec.zone),
    zone_description: rec.zone_description || getZoneDescription(Number(rec.zone), modelData),
    confidence: Number(rec.confidence || rec.score || 0.3),
    rationale: rec.rationale || null
  }));
}

function filterInventory(recs, inventory) {
  const allowed = new Set(inventory);
  return recs.filter((r) => allowed.has(r.pitch_type));
}

function diversify(recs, limit = 5) {
  const chosen = [];
  const usedTypes = new Set();
  const targetUnique = Math.min(4, limit);

  for (const rec of recs) {
    if (usedTypes.has(rec.pitch_type) && usedTypes.size < targetUnique) continue;
    const exists = chosen.some((c) => c.pitch_type === rec.pitch_type && c.zone === rec.zone);
    if (exists) continue;
    chosen.push(rec);
    usedTypes.add(rec.pitch_type);
    if (chosen.length >= limit) break;
  }

  if (chosen.length < Math.min(3, recs.length)) {
    for (const rec of recs) {
      if (chosen.length >= limit) break;
      const exists = chosen.some((c) => c.pitch_type === rec.pitch_type && c.zone === rec.zone);
      if (!exists) chosen.push(rec);
    }
  }

  return chosen;
}

function patternToRecs(patternObj, modelData) {
  return Object.entries(patternObj || {})
    .sort((a, b) => b[1] - a[1])
    .map(([pitchZone, score]) => {
      const [pitch_type, zone] = pitchZone.split('-');
      return {
        pitch_type,
        zone: Number(zone),
        confidence: Number(score),
        zone_description: getZoneDescription(Number(zone), modelData),
        rationale: null
      };
    });
}

function normalizeConfidence(recs) {
  if (!recs.length) return recs;
  const max = Math.max(...recs.map((r) => r.confidence), 0.0001);
  // Pattern counts can be large; model scores are already 0-1.
  const looksLikeCounts = max > 1.5;
  return recs.map((r) => ({
    ...r,
    confidence: looksLikeCounts
      ? Math.min(0.95, r.confidence / max)
      : Math.min(0.95, Math.max(0.05, r.confidence))
  }));
}

function countBucket(balls, strikes) {
  if (balls > strikes) return 'behind';
  if (strikes > balls) return 'ahead';
  return 'even';
}

export function getRecommendations({
  balls = 0,
  strikes = 0,
  pitchHistory = [],
  pitcherThrows = 'R',
  batterStand = 'R',
  pitchInventory = ['FF'],
  modelData
}) {
  const inventory = Array.isArray(pitchInventory) && pitchInventory.length
    ? pitchInventory
    : ['FF'];

  const prev = pitchHistory?.length
    ? (pitchHistory[pitchHistory.length - 1].pitch_type || pitchHistory[pitchHistory.length - 1].pitch)
    : 'FIRST';

  const contextKey = `${batterStand}-${pitcherThrows}|${balls}-${strikes}|${prev}`;
  const modelRecs = modelData.recommendations || {};

  let candidates = [];

  if (modelRecs[contextKey]) {
    candidates = decorate(modelRecs[contextKey], modelData);
  }

  // Nearby fallback: same matchup/count with FIRST previous pitch
  if (candidates.length < 3) {
    const firstKey = `${batterStand}-${pitcherThrows}|${balls}-${strikes}|FIRST`;
    if (modelRecs[firstKey]) {
      candidates = candidates.concat(decorate(modelRecs[firstKey], modelData));
    }
  }

  // Legacy / secondary pattern tables
  if (candidates.length < 3) {
    const matchupCount = `${batterStand}-${pitcherThrows}|${balls}-${strikes}`;
    const firstPatterns = modelData.first_pitch_patterns?.[matchupCount] || {};
    candidates = candidates.concat(patternToRecs(firstPatterns, modelData));
  }

  if (candidates.length < 3) {
    const countPatterns = modelData.count_patterns?.[`${balls}-${strikes}`] || {};
    candidates = candidates.concat(patternToRecs(countPatterns, modelData));
  }

  // Strategic hardcoded coaching defaults
  if (candidates.length < 3) {
    const bucket = countBucket(balls, strikes);
    const defaults = (modelData.fallbacks?.[bucket] || []).map((rec) => ({
      ...rec,
      zone_description: getZoneDescription(rec.zone, modelData)
    }));
    candidates = candidates.concat(defaults);
  }

  candidates = filterInventory(candidates, inventory);
  candidates = normalizeConfidence(candidates);
  candidates.sort((a, b) => b.confidence - a.confidence);

  // Soft penalty for exact pitch-type repeats while keeping options available.
  if (prev && prev !== 'FIRST') {
    candidates = candidates.map((rec, idx) => ({
      ...rec,
      confidence: rec.pitch_type === prev ? rec.confidence * 0.85 : rec.confidence,
      _idx: idx
    })).sort((a, b) => b.confidence - a.confidence || a._idx - b._idx)
      .map(({ _idx, ...rec }) => rec);
  }

  return diversify(candidates, 5);
}

export function getModelSummary(modelData) {
  return {
    model_type: modelData.model_type || 'lookup',
    version: modelData.version || 1,
    metrics: modelData.metrics || {},
    trained_on: modelData.trained_on || {},
    top_features: Object.entries(modelData.feature_importance || {})
      .slice(0, 5)
      .map(([name, value]) => ({ name, value }))
  };
}
