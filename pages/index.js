import { useMemo, useState } from 'react';
import Head from 'next/head';

const PITCH_TYPES = [
  { code: 'FF', name: '4-Seam', color: '#5cc8ff' },
  { code: 'SI', name: 'Sinker', color: '#7aa2ff' },
  { code: 'FC', name: 'Cutter', color: '#9b7bff' },
  { code: 'SL', name: 'Slider', color: '#ffb454' },
  { code: 'ST', name: 'Sweeper', color: '#ff9f1c' },
  { code: 'CU', name: 'Curve', color: '#ff6ad5' },
  { code: 'KC', name: 'Knuckle Curve', color: '#e85d8c' },
  { code: 'CH', name: 'Changeup', color: '#3dff9a' },
  { code: 'FS', name: 'Splitter', color: '#2dd4bf' },
  { code: 'SV', name: 'Slurve', color: '#f472b6' },
  { code: 'KN', name: 'Knuckleball', color: '#c084fc' },
  { code: 'FO', name: 'Forkball', color: '#67e8f9' }
];

const RESULTS = [
  { code: 'called_strike', label: 'Called Strike' },
  { code: 'swinging_strike', label: 'Whiff' },
  { code: 'foul', label: 'Foul' },
  { code: 'foul_tip', label: 'Foul Tip' },
  { code: 'ball', label: 'Ball' },
  { code: 'hit_into_play', label: 'In Play' }
];

const ZONE_GRID = [
  [10, 11, 12, 13, 14],
  [15, 1, 2, 3, 16],
  [17, 4, 5, 6, 18],
  [19, 7, 8, 9, 20],
  [21, 22, 23, 24, 25]
];

function pitchMeta(code) {
  return PITCH_TYPES.find((p) => p.code === code) || { code, name: code, color: '#9db2c7' };
}

function isStrikeZone(zone) {
  return zone >= 1 && zone <= 9;
}

export default function Home() {
  const [setupComplete, setSetupComplete] = useState(false);
  const [loading, setLoading] = useState(false);
  const [session, setSession] = useState(null);
  const [recommendations, setRecommendations] = useState([]);
  const [count, setCount] = useState({ balls: 0, strikes: 0 });
  const [selectedPitch, setSelectedPitch] = useState('');
  const [selectedZone, setSelectedZone] = useState(null);
  const [result, setResult] = useState('');
  const [history, setHistory] = useState([]);
  const [pitcherThrows, setPitcherThrows] = useState('R');
  const [batterStand, setBatterStand] = useState('R');
  const [pitchInventory, setPitchInventory] = useState(['FF', 'SL', 'CH']);
  const [sessionData, setSessionData] = useState(null);
  const [modelInfo, setModelInfo] = useState(null);
  const [toast, setToast] = useState(null);
  const [stats, setStats] = useState({ pitches: 0, strikeouts: 0, walks: 0, inPlay: 0 });
  const [minConfidence, setMinConfidence] = useState(0.2);
  const [autoLoadTopLook, setAutoLoadTopLook] = useState(true);

  const visibleRecommendations = useMemo(
    () => recommendations.filter((r) => Number(r.confidence || 0) >= minConfidence),
    [recommendations, minConfidence]
  );

  const recommendedZones = useMemo(
    () => new Set(visibleRecommendations.map((r) => r.zone)),
    [visibleRecommendations]
  );

  const topRec = visibleRecommendations[0] || recommendations[0];

  const applyArsenalPreset = (preset) => {
    if (preset === 'power') setPitchInventory(['FF', 'SI', 'FC', 'SL', 'ST']);
    if (preset === 'offspeed') setPitchInventory(['SL', 'CU', 'CH', 'FS', 'KC', 'SV']);
    if (preset === 'mixed') setPitchInventory(['FF', 'FC', 'SL', 'CH', 'FS', 'KC', 'SV', 'KN', 'FO']);
  };

  const togglePitchInventory = (pitchCode) => {
    setPitchInventory((prev) => {
      if (prev.includes(pitchCode)) {
        return prev.length > 1 ? prev.filter((p) => p !== pitchCode) : prev;
      }
      return [...prev, pitchCode];
    });
  };

  const showToast = (message, tone = 'info') => {
    setToast({ message, tone });
    setTimeout(() => setToast(null), 2600);
  };

  const startSession = async () => {
    if (!pitchInventory.length) {
      showToast('Select at least one pitch', 'warn');
      return;
    }

    setLoading(true);
    try {
      const response = await fetch('/api/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          pitcher_throws: pitcherThrows,
          batter_stand: batterStand,
          pitch_inventory: pitchInventory
        })
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Failed to start');

      setSession(data.session_id);
      setRecommendations(data.recommendations || []);
      setModelInfo(data.model || null);
      setCount({ balls: 0, strikes: 0 });
      setHistory([]);
      setSelectedPitch('');
      setSelectedZone(null);
      setResult('');
      setSessionData({
        pitcher_throws: pitcherThrows,
        batter_stand: batterStand,
        pitch_inventory: pitchInventory
      });
      setSetupComplete(true);
    } catch (error) {
      console.error(error);
      showToast('Could not start session', 'warn');
    } finally {
      setLoading(false);
    }
  };

  const submitPitch = async () => {
    if (!selectedPitch || !selectedZone || !result) {
      showToast('Choose pitch, location, and result', 'warn');
      return;
    }

    setLoading(true);
    try {
      const response = await fetch('/api/pitch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          session_id: session,
          pitch_type: selectedPitch,
          zone: selectedZone,
          result,
          current_count: count,
          pitch_history: history,
          pitcher_throws: sessionData?.pitcher_throws || pitcherThrows,
          batter_stand: sessionData?.batter_stand || batterStand,
          pitch_inventory: sessionData?.pitch_inventory || pitchInventory
        })
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Failed to submit');

      const nextHistory = [
        ...history,
        { pitch: selectedPitch, zone: selectedZone, result }
      ];
      setHistory(nextHistory);
      setStats((s) => ({ ...s, pitches: s.pitches + 1 }));

      if (data.atbat_over) {
        setStats((s) => ({
          ...s,
          strikeouts: s.strikeouts + (data.atbat_result === 'strikeout' ? 1 : 0),
          walks: s.walks + (data.atbat_result === 'walk' ? 1 : 0),
          inPlay: s.inPlay + (data.atbat_result === 'in_play' ? 1 : 0)
        }));
        showToast(`At-bat over: ${String(data.atbat_result).replace('_', ' ').toUpperCase()}`, 'ok');
        setSession(null);
        setRecommendations([]);
        setCount({ balls: 0, strikes: 0 });
        setHistory([]);
        setSetupComplete(false);
      } else {
        setCount(data.count);
        setRecommendations(data.recommendations || []);
        if (autoLoadTopLook && data.recommendations?.length) {
          setSelectedPitch(data.recommendations[0].pitch_type);
          setSelectedZone(data.recommendations[0].zone);
        }
      }

      if (!autoLoadTopLook) {
        setSelectedPitch('');
        setSelectedZone(null);
      }
      setResult('');
    } catch (error) {
      console.error(error);
      showToast('Could not submit pitch', 'warn');
    } finally {
      setLoading(false);
    }
  };

  const applyRecommendation = (rec) => {
    setSelectedPitch(rec.pitch_type);
    setSelectedZone(rec.zone);
  };

  if (!setupComplete) {
    return (
      <>
        <Head>
          <title>BullGuru | Coach Setup</title>
        </Head>
        <div className="page">
          <div className="hero">
            <div className="brand">
              <span className="badge">STATCAST TRAINED</span>
              <h1>BullGuru</h1>
              <p>
                Live bullpen coach that recommends pitch type + location from MLB Statcast
                outcomes — built for practice planning, not just pitch charts.
              </p>
            </div>

            <div className="setup-card">
              <div className="card-head">
                <h2>Session Setup</h2>
                <p>Configure the matchup and arsenal, then get count-aware suggestions.</p>
              </div>

              <div className="handedness">
                <div>
                  <label>Pitcher Throws</label>
                  <div className="seg">
                    {['R', 'L'].map((side) => (
                      <button
                        key={`p-${side}`}
                        className={pitcherThrows === side ? 'active' : ''}
                        onClick={() => setPitcherThrows(side)}
                        type="button"
                      >
                        {side}HP
                      </button>
                    ))}
                  </div>
                </div>
                <div>
                  <label>Batter Stands</label>
                  <div className="seg">
                    {['R', 'L'].map((side) => (
                      <button
                        key={`b-${side}`}
                        className={batterStand === side ? 'active' : ''}
                        onClick={() => setBatterStand(side)}
                        type="button"
                      >
                        {side}HB
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <label className="inventory-label">Pitch Arsenal</label>
              <div className="preset-row">
                <button type="button" className="ghost-btn" onClick={() => applyArsenalPreset('power')}>Power</button>
                <button type="button" className="ghost-btn" onClick={() => applyArsenalPreset('offspeed')}>Offspeed</button>
                <button type="button" className="ghost-btn" onClick={() => applyArsenalPreset('mixed')}>Mixed+</button>
              </div>
              <div className="pitch-grid">
                {PITCH_TYPES.map((pitch) => {
                  const on = pitchInventory.includes(pitch.code);
                  return (
                    <button
                      key={pitch.code}
                      type="button"
                      className={`pitch-chip ${on ? 'on' : ''}`}
                      style={{ '--chip': pitch.color }}
                      onClick={() => togglePitchInventory(pitch.code)}
                    >
                      <strong>{pitch.code}</strong>
                      <span>{pitch.name}</span>
                    </button>
                  );
                })}
              </div>

              <button className="primary-btn" onClick={startSession} disabled={loading}>
                {loading ? 'Loading model…' : 'Start Bullpen Session'}
              </button>
            </div>
          </div>

          {toast && <div className={`toast ${toast.tone}`}>{toast.message}</div>}
        </div>
        <StyleTag />
      </>
    );
  }

  return (
    <>
      <Head>
        <title>BullGuru | Live Session</title>
      </Head>
      <div className="page session">
        <header className="topbar">
          <div>
            <div className="eyebrow">LIVE SESSION</div>
            <h1>Bullpen Board</h1>
          </div>
          <div className="matchup-pills">
            <span>{sessionData?.pitcher_throws || pitcherThrows}HP</span>
            <span>vs</span>
            <span>{sessionData?.batter_stand || batterStand}HB</span>
          </div>
          <div className="session-stats">
            <div><strong>{stats.pitches}</strong><small>Pitches</small></div>
            <div><strong>{stats.strikeouts}</strong><small>K</small></div>
            <div><strong>{stats.walks}</strong><small>BB</small></div>
            <div><strong>{stats.inPlay}</strong><small>BIP</small></div>
          </div>
          <button className="ghost-btn" type="button" onClick={() => setSetupComplete(false)}>
            New Setup
          </button>
        </header>

        <div className="board">
          <aside className="rec-panel">
            <div className="panel-title">
              <h2>AI Call Sheet</h2>
              {modelInfo?.metrics?.holdout_roc_auc && (
                <span className="metric">
                  AUC {(modelInfo.metrics.holdout_roc_auc * 100).toFixed(0)}
                </span>
              )}
            </div>

            {topRec && (
              <div className="top-call" onClick={() => applyRecommendation(topRec)}>
                <div className="top-call-label">Primary Look</div>
                <div className="top-call-main">
                  <span style={{ color: pitchMeta(topRec.pitch_type).color }}>
                    {pitchMeta(topRec.pitch_type).name}
                  </span>
                  <span>Zone {topRec.zone}</span>
                </div>
                <p>{topRec.rationale || topRec.zone_description}</p>
                <div className="confidence-bar">
                  <div style={{ width: `${Math.round((topRec.confidence || 0) * 100)}%` }} />
                </div>
                <small>{Math.round((topRec.confidence || 0) * 100)}% success probability</small>
              </div>
            )}

            <div className="confidence-control">
              <label htmlFor="confidence-filter">
                Min confidence: {Math.round(minConfidence * 100)}%
              </label>
              <input
                id="confidence-filter"
                type="range"
                min="0.05"
                max="0.8"
                step="0.05"
                value={minConfidence}
                onChange={(e) => setMinConfidence(Number(e.target.value))}
              />
              <button
                type="button"
                className={`ghost-btn auto-load ${autoLoadTopLook ? 'enabled' : ''}`}
                onClick={() => setAutoLoadTopLook((v) => !v)}
              >
                {autoLoadTopLook ? 'Auto-load primary look: ON' : 'Auto-load primary look: OFF'}
              </button>
            </div>

            <div className="rec-list">
              {(visibleRecommendations.length ? visibleRecommendations : recommendations).map((rec, idx) => (
                <button
                  key={`${rec.pitch_type}-${rec.zone}-${idx}`}
                  className={`rec-item ${idx === 0 ? 'primary' : ''}`}
                  onClick={() => applyRecommendation(rec)}
                  type="button"
                >
                  <div className="rec-rank">#{idx + 1}</div>
                  <div className="rec-body">
                    <strong style={{ color: pitchMeta(rec.pitch_type).color }}>
                      {pitchMeta(rec.pitch_type).name}
                    </strong>
                    <span>{rec.zone_description}</span>
                    {rec.rationale && <em>{rec.rationale}</em>}
                  </div>
                  <div className="rec-score">{Math.round((rec.confidence || 0) * 100)}%</div>
                </button>
              ))}
            </div>
          </aside>

          <main className="main-panel">
            <section className="count-card">
              <div>
                <div className="eyebrow">COUNT</div>
                <div className="count-value">{count.balls}-{count.strikes}</div>
              </div>
              <div className="count-dots">
                <div>
                  <span>Balls</span>
                  <div className="dots">
                    {[0, 1, 2, 3].map((i) => (
                      <i key={`b${i}`} className={i < count.balls ? 'on ball' : ''} />
                    ))}
                  </div>
                </div>
                <div>
                  <span>Strikes</span>
                  <div className="dots">
                    {[0, 1, 2].map((i) => (
                      <i key={`s${i}`} className={i < count.strikes ? 'on strike' : ''} />
                    ))}
                  </div>
                </div>
              </div>
            </section>

            <section className="workspace">
              <div className="controls">
                <div className="control-block">
                  <h3>1. Pitch</h3>
                  <div className="pitch-select-grid">
                    {(sessionData?.pitch_inventory || pitchInventory).map((code) => {
                      const meta = pitchMeta(code);
                      return (
                        <button
                          key={code}
                          type="button"
                          className={`pitch-select ${selectedPitch === code ? 'selected' : ''}`}
                          style={{ '--chip': meta.color }}
                          onClick={() => setSelectedPitch(code)}
                        >
                          {meta.name}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="control-block">
                  <h3>3. Result</h3>
                  <div className="result-grid">
                    {RESULTS.map((item) => (
                      <button
                        key={item.code}
                        type="button"
                        className={`result-chip ${result === item.code ? 'selected' : ''}`}
                        onClick={() => setResult(item.code)}
                      >
                        {item.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="control-block log-block">
                  <h3>Pitch Log</h3>
                  <div className="log">
                    {history.length === 0 && <div className="log-empty">No pitches yet — throw the first look.</div>}
                    {history.map((pitch, idx) => (
                      <div key={`${pitch.pitch}-${idx}`} className="log-row">
                        <span>#{idx + 1}</span>
                        <strong style={{ color: pitchMeta(pitch.pitch).color }}>
                          {pitchMeta(pitch.pitch).name}
                        </strong>
                        <span>Z{pitch.zone}</span>
                        <em>{pitch.result.replaceAll('_', ' ')}</em>
                      </div>
                    ))}
                  </div>
                </div>
              </div>

              <div className="zone-block">
                <div className="zone-head">
                  <h3>2. Location</h3>
                  <span>Gold outline = model suggestion</span>
                </div>
                <div className="strike-zone">
                  {ZONE_GRID.map((row, rowIdx) => (
                    <div key={rowIdx} className="zone-row">
                      {row.map((zone) => (
                        <button
                          key={zone}
                          type="button"
                          className={[
                            'zone-btn',
                            isStrikeZone(zone) ? 'strike' : 'ball',
                            selectedZone === zone ? 'selected' : '',
                            recommendedZones.has(zone) ? 'recommended' : ''
                          ].join(' ')}
                          onClick={() => setSelectedZone(zone)}
                          title={`Zone ${zone}`}
                        >
                          {zone}
                        </button>
                      ))}
                    </div>
                  ))}
                </div>
                <button className="primary-btn" onClick={submitPitch} disabled={loading}>
                  {loading ? 'Updating…' : 'Submit Pitch & Get Next Call'}
                </button>
              </div>
            </section>
          </main>
        </div>

        {toast && <div className={`toast ${toast.tone}`}>{toast.message}</div>}
      </div>
      <StyleTag />
    </>
  );
}

function StyleTag() {
  return (
    <style jsx global>{`
      .page {
        min-height: 100vh;
        padding: 28px;
      }

      .hero {
        max-width: 1100px;
        margin: 0 auto;
        display: grid;
        grid-template-columns: 1.05fr 1fr;
        gap: 28px;
        align-items: stretch;
      }

      .brand {
        padding: 28px 8px;
      }

      .badge {
        display: inline-block;
        padding: 6px 10px;
        border: 1px solid rgba(61, 255, 154, 0.45);
        color: var(--accent);
        border-radius: 999px;
        font-size: 12px;
        letter-spacing: 0.08em;
        font-weight: 700;
      }

      .brand h1,
      .topbar h1 {
        margin: 14px 0 10px;
        font-size: clamp(2.4rem, 5vw, 3.6rem);
        letter-spacing: -0.03em;
      }

      .brand p {
        color: var(--muted);
        font-size: 1.05rem;
        line-height: 1.6;
        max-width: 46ch;
      }

      .setup-card,
      .rec-panel,
      .count-card,
      .control-block,
      .zone-block {
        background: var(--panel);
        border: 1px solid var(--line);
        border-radius: var(--radius);
        box-shadow: var(--shadow);
        backdrop-filter: blur(8px);
      }

      .setup-card {
        padding: 24px;
      }

      .card-head h2 {
        margin: 0 0 6px;
      }

      .card-head p,
      .zone-head span,
      .inventory-label {
        color: var(--muted);
      }

      .handedness {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 14px;
        margin: 22px 0 18px;
      }

      label {
        display: block;
        margin-bottom: 8px;
        font-weight: 700;
        font-size: 0.92rem;
      }

      .seg {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 8px;
      }

      .seg button,
      .ghost-btn,
      .pitch-chip,
      .pitch-select,
      .result-chip,
      .rec-item,
      .zone-btn,
      .primary-btn {
        cursor: pointer;
        transition: 0.18s ease;
      }

      .seg button,
      .ghost-btn {
        background: rgba(255, 255, 255, 0.03);
        color: var(--text);
        border: 1px solid var(--line);
        border-radius: 12px;
        padding: 12px;
      }

      .seg button.active {
        background: rgba(61, 255, 154, 0.14);
        border-color: rgba(61, 255, 154, 0.55);
        color: var(--accent);
      }

      .pitch-grid {
        display: grid;
        grid-template-columns: repeat(3, 1fr);
        gap: 10px;
        margin: 10px 0 20px;
      }

      .preset-row {
        display: grid;
        grid-template-columns: repeat(3, 1fr);
        gap: 8px;
        margin-bottom: 10px;
      }

      .pitch-chip {
        display: flex;
        flex-direction: column;
        gap: 2px;
        text-align: left;
        padding: 12px;
        border-radius: 14px;
        border: 1px solid var(--line);
        background: rgba(255, 255, 255, 0.02);
        color: var(--muted);
      }

      .pitch-chip.on {
        border-color: color-mix(in srgb, var(--chip) 70%, white 10%);
        background: color-mix(in srgb, var(--chip) 18%, transparent);
        color: var(--text);
        box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--chip) 35%, transparent);
      }

      .pitch-chip strong {
        color: var(--chip);
        font-family: 'IBM Plex Mono', monospace;
      }

      .primary-btn {
        width: 100%;
        border: none;
        border-radius: 14px;
        padding: 14px 18px;
        font-weight: 800;
        background: linear-gradient(135deg, #3dff9a 0%, #22c55e 100%);
        color: #04130c;
      }

      .primary-btn:disabled {
        opacity: 0.65;
        cursor: wait;
      }

      .primary-btn:hover:not(:disabled) {
        transform: translateY(-1px);
        filter: brightness(1.05);
      }

      .session {
        max-width: 1400px;
        margin: 0 auto;
      }

      .topbar {
        display: grid;
        grid-template-columns: 1.2fr auto auto auto;
        gap: 16px;
        align-items: center;
        margin-bottom: 18px;
      }

      .eyebrow {
        color: var(--accent-2);
        font-size: 12px;
        font-weight: 800;
        letter-spacing: 0.1em;
      }

      .matchup-pills,
      .session-stats {
        display: flex;
        gap: 10px;
        align-items: center;
      }

      .matchup-pills span,
      .session-stats div {
        background: var(--panel-solid);
        border: 1px solid var(--line);
        border-radius: 12px;
        padding: 10px 12px;
      }

      .session-stats div {
        display: flex;
        flex-direction: column;
        align-items: center;
        min-width: 64px;
      }

      .session-stats strong {
        font-size: 1.2rem;
      }

      .session-stats small,
      .matchup-pills span {
        color: var(--muted);
      }

      .board {
        display: grid;
        grid-template-columns: 340px 1fr;
        gap: 18px;
      }

      .rec-panel {
        padding: 18px;
        max-height: calc(100vh - 140px);
        overflow: auto;
      }

      .panel-title {
        display: flex;
        justify-content: space-between;
        align-items: center;
        margin-bottom: 14px;
      }

      .panel-title h2 {
        margin: 0;
        font-size: 1.2rem;
      }

      .metric {
        font-family: 'IBM Plex Mono', monospace;
        font-size: 12px;
        color: var(--accent);
        border: 1px solid rgba(61, 255, 154, 0.35);
        border-radius: 999px;
        padding: 4px 8px;
      }

      .top-call {
        background: linear-gradient(160deg, rgba(61, 255, 154, 0.12), rgba(255, 200, 87, 0.08));
        border: 1px solid rgba(61, 255, 154, 0.28);
        border-radius: 16px;
        padding: 14px;
        margin-bottom: 14px;
        cursor: pointer;
      }

      .top-call-label {
        color: var(--accent);
        font-size: 12px;
        font-weight: 800;
        letter-spacing: 0.08em;
      }

      .top-call-main {
        display: flex;
        justify-content: space-between;
        font-size: 1.35rem;
        font-weight: 800;
        margin: 6px 0;
      }

      .top-call p,
      .rec-body em,
      .rec-body span {
        color: var(--muted);
        font-style: normal;
      }

      .confidence-bar {
        height: 8px;
        border-radius: 999px;
        background: rgba(255, 255, 255, 0.08);
        overflow: hidden;
        margin: 10px 0 6px;
      }

      .confidence-bar > div {
        height: 100%;
        background: linear-gradient(90deg, var(--accent), var(--accent-2));
      }

      .rec-list {
        display: flex;
        flex-direction: column;
        gap: 8px;
      }

      .confidence-control {
        margin-bottom: 10px;
      }

      .confidence-control label {
        display: flex;
        justify-content: space-between;
        font-size: 0.82rem;
        color: var(--muted);
        margin-bottom: 4px;
      }

      .confidence-control input {
        width: 100%;
      }

      .auto-load {
        margin-top: 8px;
        width: 100%;
        font-size: 0.82rem;
        padding: 10px;
      }

      .auto-load.enabled {
        border-color: rgba(61, 255, 154, 0.5);
        color: var(--accent);
      }

      .rec-item {
        display: grid;
        grid-template-columns: 36px 1fr auto;
        gap: 10px;
        align-items: center;
        text-align: left;
        background: rgba(255, 255, 255, 0.02);
        border: 1px solid var(--line);
        border-radius: 14px;
        padding: 10px;
        color: var(--text);
      }

      .rec-item.primary {
        border-color: rgba(255, 200, 87, 0.5);
      }

      .rec-rank,
      .rec-score {
        font-family: 'IBM Plex Mono', monospace;
        color: var(--muted);
      }

      .rec-body {
        display: flex;
        flex-direction: column;
        gap: 2px;
      }

      .main-panel {
        display: flex;
        flex-direction: column;
        gap: 14px;
      }

      .count-card {
        display: flex;
        justify-content: space-between;
        align-items: center;
        padding: 18px 22px;
      }

      .count-value {
        font-size: clamp(2.8rem, 6vw, 4.2rem);
        font-weight: 800;
        letter-spacing: 0.12em;
        font-family: 'IBM Plex Mono', monospace;
      }

      .count-dots {
        display: flex;
        gap: 22px;
      }

      .count-dots span {
        color: var(--muted);
        font-size: 0.85rem;
      }

      .dots {
        display: flex;
        gap: 8px;
        margin-top: 8px;
      }

      .dots i {
        width: 16px;
        height: 16px;
        border-radius: 50%;
        border: 1px solid var(--line);
        display: block;
      }

      .dots i.on.ball {
        background: #60a5fa;
        border-color: #60a5fa;
      }

      .dots i.on.strike {
        background: var(--accent-2);
        border-color: var(--accent-2);
      }

      .workspace {
        display: grid;
        grid-template-columns: 1fr 1.1fr;
        gap: 14px;
      }

      .controls {
        display: flex;
        flex-direction: column;
        gap: 12px;
      }

      .control-block,
      .zone-block {
        padding: 14px;
      }

      .control-block h3,
      .zone-head h3 {
        margin: 0 0 10px;
      }

      .zone-head {
        display: flex;
        justify-content: space-between;
        gap: 10px;
        align-items: baseline;
      }

      .pitch-select-grid,
      .result-grid {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 8px;
      }

      .pitch-select,
      .result-chip {
        border-radius: 12px;
        border: 1px solid var(--line);
        background: rgba(255, 255, 255, 0.02);
        color: var(--text);
        padding: 10px;
      }

      .pitch-select.selected {
        border-color: color-mix(in srgb, var(--chip) 70%, white);
        background: color-mix(in srgb, var(--chip) 18%, transparent);
      }

      .result-chip.selected {
        border-color: rgba(255, 200, 87, 0.7);
        background: rgba(255, 200, 87, 0.12);
      }

      .log-block {
        min-height: 180px;
      }

      .log {
        display: flex;
        flex-direction: column;
        gap: 6px;
        max-height: 220px;
        overflow: auto;
      }

      .log-row,
      .log-empty {
        display: grid;
        grid-template-columns: 40px 1fr 40px 1.1fr;
        gap: 8px;
        padding: 8px 10px;
        border-radius: 10px;
        background: rgba(0, 0, 0, 0.22);
        border: 1px solid rgba(255, 255, 255, 0.04);
        color: var(--muted);
        font-size: 0.9rem;
      }

      .log-empty {
        display: block;
      }

      .strike-zone {
        display: grid;
        grid-template-columns: repeat(5, 1fr);
        gap: 6px;
        padding: 10px;
        border-radius: 16px;
        border: 1px solid var(--line);
        background: #06101d;
        margin-bottom: 12px;
      }

      .zone-row {
        display: contents;
      }

      .zone-btn {
        aspect-ratio: 1;
        border-radius: 10px;
        border: 1px solid rgba(255, 255, 255, 0.08);
        font-family: 'IBM Plex Mono', monospace;
        font-weight: 700;
        color: white;
      }

      .zone-btn.strike {
        background: linear-gradient(160deg, #1f8f63, #146846);
      }

      .zone-btn.ball {
        background: linear-gradient(160deg, #8b3d3d, #6a2b2b);
      }

      .zone-btn.recommended {
        box-shadow: 0 0 0 2px #ffc857, 0 0 18px rgba(255, 200, 87, 0.35);
      }

      .zone-btn.selected {
        transform: scale(1.06);
        box-shadow: 0 0 0 3px #fff, 0 0 22px rgba(255, 255, 255, 0.35);
      }

      .toast {
        position: fixed;
        right: 20px;
        bottom: 20px;
        background: #102033;
        border: 1px solid var(--line);
        color: var(--text);
        padding: 12px 16px;
        border-radius: 12px;
        box-shadow: var(--shadow);
        z-index: 50;
      }

      .toast.ok {
        border-color: rgba(61, 255, 154, 0.5);
      }

      .toast.warn {
        border-color: rgba(255, 107, 107, 0.5);
      }

      @media (max-width: 1100px) {
        .hero,
        .board,
        .workspace,
        .topbar {
          grid-template-columns: 1fr;
        }

        .rec-panel {
          max-height: none;
        }

        .pitch-grid {
          grid-template-columns: repeat(2, 1fr);
        }
      }
    `}</style>
  );
}
