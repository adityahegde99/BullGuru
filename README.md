# BullGuru

AI bullpen coaching app for pitchers and coaches. Recommends the next **pitch type + location** from MLB Statcast outcomes, then runs as a clean web session board you can demo live.

<img width="1280" height="570" alt="MealOptimizer1" src="https://github.com/user-attachments/assets/58d2be65-7a51-429d-b5d4-8ba93d775ad0" />
First choose the initial setup of the match up. This includes your dexterity, the batter's handness, and all the pitches that you can throw. 

<img width="1268" height="591" alt="BullGuru2" src="https://github.com/user-attachments/assets/415b1db5-cb3f-4d7b-8e16-8368f3a26a4e" />
This is the interface for the atbat itself. The right has the pitch the model thinks you should throw. Then based on what you throw you input what pitch you throw, where you actually ended up throwing, and what the real-life outcome of the pitch was. Then the scoreboard updates and the top with the count and the recommendations change based on what just happened with your previous pitch.




## Why this project stands out

- **Real Statcast data** via `pybaseball` (pitch tracking, not toy CSV samples)
- **Outcome-aware labels** (whiff / called strike / putaway / weak contact) instead of strikeout-only bias
- **Batter-specific strike zones** using `sz_top` / `sz_bot`
- **HistGradientBoostingClassifier** trained on count, matchup, previous pitch, and location features
- **Balanced pitch-mix training set** to reduce common-pitch dominance in recommendations
- **Richer location features** (zone + edge intent + horizontal/vertical bins)
- **Coach-facing UI** with call sheet, zone board, arsenal setup, and session stats

## Quick start

### 1) Optional: collect fresher data

```bash
conda activate baseball-site
pip install -r requirements_data_collection.txt

# Fast demo dataset (~3 weeks)
python collect_pitch_data.py --quick

# Or a broader competitive-pitch sample
python collect_pitch_data.py --start 2024-06-01 --end 2024-09-30

# Production-focused collection with pitch-type balancing
python collect_pitch_data.py --start 2022-04-01 --end 2024-09-30 --min-pitch-samples 1500 --max-rows-per-pitch 120000
```

If you skip collection, training falls back to `strikeout_pitches_2019_2024.parquet`.

### 2) Train the model

```bash
python train_model.py
```

Writes `public/model_data.json` with:

- holdout accuracy / ROC-AUC
- feature importance
- precomputed recommendation table for serverless inference

### 3) Run the web app

```bash
npm install
npm run dev
```

Open [http://localhost:3000](http://localhost:3000).

Windows helpers:

- `setup_and_run.bat`
- `train_model_after_data.bat`

## How the model works

1. **Collect** Statcast pitches and label pitcher-favorable results
2. **Train** `HistGradientBoostingClassifier` to estimate success probability for a pitch/zone in context
3. **Export** top recommendations for common game-states (`matchup | count | previous pitch`)
4. **Serve** those recommendations from Next.js API routes (`/api/start`, `/api/pitch`)

Context features include:

- balls / strikes / pitch number
- batter stance & pitcher hand
- previous pitch type
- zone / in-zone flag
- release speed prior by pitch type

## Project structure

```
├── collect_pitch_data.py     # Statcast collection + outcome labels
├── collect_strikeout_data.py # Legacy strikeout-only collector
├── train_model.py            # Gradient boosting trainer + JSON export
├── lib/recommend.js          # Shared recommendation engine for APIs
├── pages/
│   ├── index.js              # Coach session UI
│   └── api/
│       ├── start.js
│       └── pitch.js
└── public/model_data.json    # Trained artifact
```

## Recruiter demo script (2 minutes)

1. Open the setup screen and show arsenal + matchup controls
2. Start a session and point out the **Primary Look** + confidence
3. Click a recommended zone (gold outline), submit a whiff/foul/ball
4. Show how the next call changes with count and previous pitch
5. Mention ROC-AUC / training rows from the call sheet badge and README metrics

## Deploy

```bash
npm i -g vercel
vercel
```

See `DEPLOY.md` for details.

## Requirements

- Node.js 18+
- Python 3.9+
- Packages in `requirements_data_collection.txt`

## License

Educational use only. Statcast data belongs to MLB Advanced Media.
