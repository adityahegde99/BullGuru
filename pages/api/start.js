import { getModelSummary, getRecommendations, loadModelData } from '../../lib/recommend';

export default function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    const { pitcher_throws, batter_stand, pitch_inventory } = req.body || {};
    const modelData = loadModelData();

    const recommendations = getRecommendations({
      balls: 0,
      strikes: 0,
      pitchHistory: [],
      pitcherThrows: pitcher_throws || 'R',
      batterStand: batter_stand || 'R',
      pitchInventory: pitch_inventory || ['FF'],
      modelData
    });

    res.status(200).json({
      session_id: `session_${Date.now()}`,
      recommendations,
      count: { balls: 0, strikes: 0 },
      pitcher_throws: pitcher_throws || 'R',
      batter_stand: batter_stand || 'R',
      model: getModelSummary(modelData)
    });
  } catch (error) {
    console.error('Error in start API:', error);
    res.status(500).json({ error: 'Internal server error', details: error.message });
  }
}
