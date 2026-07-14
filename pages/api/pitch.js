import { getRecommendations, loadModelData } from '../../lib/recommend';

function updateCount(current, result) {
  let balls = current?.balls || 0;
  let strikes = current?.strikes || 0;
  const r = String(result || '');

  if (r === 'ball' || r === 'blocked_ball' || r === 'pitchout') {
    balls += 1;
  } else if (r === 'foul') {
    if (strikes < 2) strikes += 1;
  } else if (
    r.includes('strike') ||
    r === 'foul_tip' ||
    r === 'missed_bunt' ||
    r === 'bunt_foul_tip'
  ) {
    strikes += 1;
  }

  const inPlay = r === 'hit_into_play' || r.includes('in_play');
  const atbat_over = strikes >= 3 || balls >= 4 || inPlay;
  let atbat_result = null;
  if (strikes >= 3) atbat_result = 'strikeout';
  else if (balls >= 4) atbat_result = 'walk';
  else if (inPlay) atbat_result = 'in_play';

  return {
    balls: atbat_over ? 0 : balls,
    strikes: atbat_over ? 0 : strikes,
    atbat_over,
    atbat_result
  };
}

export default function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    const {
      pitch_type,
      zone,
      result,
      current_count,
      pitch_history,
      pitcher_throws,
      batter_stand,
      pitch_inventory
    } = req.body || {};

    const countState = updateCount(current_count, result);

    if (countState.atbat_over) {
      return res.status(200).json({
        atbat_over: true,
        atbat_result: countState.atbat_result,
        count: { balls: 0, strikes: 0 }
      });
    }

    const modelData = loadModelData();
    const nextHistory = [
      ...(pitch_history || []),
      { pitch: pitch_type, pitch_type, zone, result }
    ];

    const recommendations = getRecommendations({
      balls: countState.balls,
      strikes: countState.strikes,
      pitchHistory: nextHistory,
      pitcherThrows: pitcher_throws || 'R',
      batterStand: batter_stand || 'R',
      pitchInventory: pitch_inventory || ['FF'],
      modelData
    });

    res.status(200).json({
      atbat_over: false,
      count: { balls: countState.balls, strikes: countState.strikes },
      recommendations
    });
  } catch (error) {
    console.error('Error in pitch API:', error);
    res.status(500).json({ error: 'Internal server error', details: error.message });
  }
}
