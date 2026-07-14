"""
Train BullGuru pitch recommendation model.

Uses HistGradientBoostingClassifier on Statcast pitch outcomes, then exports
a serverless-friendly recommendation lookup for the Next.js app.

Looks for datasets in this order:
  1) pitch_training_data.parquet  (preferred, competitive-pitch labels)
  2) strikeout_pitches_2019_2024.parquet  (legacy fallback)
"""
from __future__ import annotations

import json
import os

import numpy as np
import pandas as pd
from sklearn.ensemble import HistGradientBoostingClassifier
from sklearn.metrics import accuracy_score, roc_auc_score
from sklearn.model_selection import train_test_split


PITCH_TYPES = ["FF", "SI", "FC", "SL", "CU", "CH", "FS", "ST", "KC", "SV", "KN", "FO"]
ZONE_DESCS = {
    1: "Top-Left (Strike)",
    2: "Top-Center (Strike)",
    3: "Top-Right (Strike)",
    4: "Middle-Left (Strike)",
    5: "Middle-Center (Strike)",
    6: "Middle-Right (Strike)",
    7: "Bottom-Left (Strike)",
    8: "Bottom-Center (Strike)",
    9: "Bottom-Right (Strike)",
    10: "High-Left (Ball)",
    11: "High-Left-Center (Ball)",
    12: "High-Center (Ball)",
    13: "High-Right-Center (Ball)",
    14: "High-Right (Ball)",
    15: "Left-Top (Ball)",
    16: "Right-Top (Ball)",
    17: "Left-Middle (Ball)",
    18: "Right-Middle (Ball)",
    19: "Left-Bottom (Ball)",
    20: "Right-Bottom (Ball)",
    21: "Low-Left (Ball)",
    22: "Low-Left-Center (Ball)",
    23: "Low-Center (Ball)",
    24: "Low-Right-Center (Ball)",
    25: "Low-Right (Ball)",
}


def plate_coords_to_zone(plate_x, plate_z, sz_top=3.5, sz_bot=1.5):
    if pd.isna(plate_x) or pd.isna(plate_z):
        return None
    if pd.isna(sz_top) or pd.isna(sz_bot) or sz_top <= sz_bot:
        sz_top, sz_bot = 3.5, 1.5

    sz_left, sz_right = -0.83, 0.83
    in_x = sz_left <= plate_x <= sz_right
    in_z = sz_bot <= plate_z <= sz_top

    if in_x and in_z:
        x_third = (sz_right - sz_left) / 3
        z_third = (sz_top - sz_bot) / 3
        col = 0 if plate_x < sz_left + x_third else (1 if plate_x < sz_left + 2 * x_third else 2)
        row = 0 if plate_z > sz_bot + 2 * z_third else (1 if plate_z > sz_bot + z_third else 2)
        return row * 3 + col + 1

    if plate_z > sz_top:
        if plate_x < sz_left:
            return 10
        if plate_x < sz_left + (sz_right - sz_left) / 3:
            return 11
        if plate_x < sz_left + 2 * (sz_right - sz_left) / 3:
            return 12
        if plate_x < sz_right:
            return 13
        return 14

    if plate_z < sz_bot:
        if plate_x < sz_left:
            return 21
        if plate_x < sz_left + (sz_right - sz_left) / 3:
            return 22
        if plate_x < sz_left + 2 * (sz_right - sz_left) / 3:
            return 23
        if plate_x < sz_right:
            return 24
        return 25

    z_third = (sz_top - sz_bot) / 3
    if plate_x < sz_left:
        if plate_z > sz_bot + 2 * z_third:
            return 15
        if plate_z > sz_bot + z_third:
            return 17
        return 19
    if plate_z > sz_bot + 2 * z_third:
        return 16
    if plate_z > sz_bot + z_third:
        return 18
    return 20


def load_dataset() -> pd.DataFrame:
    preferred = "pitch_training_data.parquet"
    legacy = "strikeout_pitches_2019_2024.parquet"

    if os.path.exists(preferred):
        path = preferred
    elif os.path.exists(legacy):
        path = legacy
        print(f"Using legacy dataset: {legacy}")
        print("Tip: run `python collect_pitch_data.py --quick` for less selection-biased data.")
    else:
        raise FileNotFoundError(
            "No training data found. Run: python collect_pitch_data.py --quick"
        )

    df = pd.read_parquet(path)
    print(f"Loaded {len(df):,} rows from {path}")
    return df


def pitcher_success_label(row) -> int:
    """
    Prefer decisive pitcher wins over fouls.

    Fouls were inflating middle-middle recommendations because they are common
    and location-noisy. Focus on whiffs, called strikes, and true putaways.
    """
    desc = str(row.get("description") or "").lower()
    events = str(row.get("events") or "").lower()
    strikes = int(row.get("strikes") or 0)

    # Only trust a precomputed label when pitch description is unavailable.
    if (not desc or desc == "none") and "success" in getattr(row, "index", []):
        if pd.notna(row["success"]):
            return int(row["success"])

    if desc in {
        "swinging_strike",
        "swinging_strike_blocked",
        "called_strike",
        "foul_tip",
        "missed_bunt",
    }:
        return 1

    # Only count the finishing pitch of a strikeout as success.
    if strikes == 2 and "strikeout" in events:
        return 1

    launch = row.get("launch_speed")
    if desc == "hit_into_play" and strikes == 2 and pd.notna(launch) and float(launch) < 80:
        return 1
    return 0


def prepare_frame(df: pd.DataFrame) -> pd.DataFrame:
    required = ["pitch_type", "description", "stand", "p_throws", "balls", "strikes", "pitch_number"]
    df = df.dropna(subset=required).copy()
    df = df[df["pitch_type"].isin(PITCH_TYPES)]

    # Recompute zones with batter-specific strike zone when coordinates exist.
    if {"plate_x", "plate_z"}.issubset(df.columns):
        df["zone"] = df.apply(
            lambda r: plate_coords_to_zone(
                r["plate_x"],
                r["plate_z"],
                r["sz_top"] if "sz_top" in df.columns else 3.5,
                r["sz_bot"] if "sz_bot" in df.columns else 1.5,
            ),
            axis=1,
        )
    df = df.dropna(subset=["zone"])
    df["zone"] = df["zone"].astype(int)
    df["balls"] = df["balls"].astype(int)
    df["strikes"] = df["strikes"].astype(int)
    df["pitch_number"] = pd.to_numeric(df["pitch_number"], errors="coerce").fillna(1).astype(int)
    df["success"] = df.apply(pitcher_success_label, axis=1).astype(int)

    sort_keys = [c for c in ["game_date", "pitcher", "at_bat_number", "pitch_number"] if c in df.columns]
    df = df.sort_values(sort_keys).reset_index(drop=True)

    group_cols = [c for c in ["game_date", "pitcher", "at_bat_number"] if c in df.columns]
    if group_cols:
        df["prev_pitch"] = df.groupby(group_cols)["pitch_type"].shift(1).fillna("FIRST")
    else:
        df["prev_pitch"] = "FIRST"

    pitch_map = {p: i for i, p in enumerate(PITCH_TYPES)}
    prev_values = ["FIRST"] + PITCH_TYPES
    prev_map = {p: i for i, p in enumerate(prev_values)}

    df["pitch_enc"] = df["pitch_type"].map(pitch_map)
    df["prev_enc"] = df["prev_pitch"].map(prev_map).fillna(0).astype(int)
    df["stand_enc"] = (df["stand"] == "L").astype(int)
    df["throws_enc"] = (df["p_throws"] == "L").astype(int)
    df["ahead"] = (df["strikes"] > df["balls"]).astype(int)
    df["behind"] = (df["balls"] > df["strikes"]).astype(int)
    df["two_strike"] = (df["strikes"] == 2).astype(int)
    df["full_count"] = ((df["balls"] == 3) & (df["strikes"] == 2)).astype(int)
    df["in_zone"] = (df["zone"] <= 9).astype(int)

    if "release_speed" in df.columns:
        df["velo"] = pd.to_numeric(df["release_speed"], errors="coerce")
        df["velo"] = df["velo"].fillna(df["velo"].median())
    else:
        df["velo"] = 90.0

    if {"plate_x", "plate_z"}.issubset(df.columns):
        px = pd.to_numeric(df["plate_x"], errors="coerce").fillna(0.0)
        pz = pd.to_numeric(df["plate_z"], errors="coerce").fillna(2.5)
        top = pd.to_numeric(df.get("sz_top", 3.5), errors="coerce").fillna(3.5)
        bot = pd.to_numeric(df.get("sz_bot", 1.5), errors="coerce").fillna(1.5)
        span = (top - bot).replace(0, 2.0)
        rel_z = ((pz - bot) / span).clip(-0.5, 1.5)

        df["plate_x"] = px.clip(-2.0, 2.0)
        df["rel_z"] = rel_z
        df["x_bin"] = pd.cut(df["plate_x"], bins=[-10, -0.95, -0.45, 0.45, 0.95, 10], labels=False).astype(int)
        df["z_bin"] = pd.cut(df["rel_z"], bins=[-10, -0.05, 0.25, 0.75, 1.05, 10], labels=False).astype(int)
        df["edge_glove"] = (df["plate_x"] <= -0.75).astype(int)
        df["edge_arm"] = (df["plate_x"] >= 0.75).astype(int)
        df["north_south"] = (df["rel_z"] > 0.7).astype(int)
    else:
        df["plate_x"] = 0.0
        df["rel_z"] = 0.5
        df["x_bin"] = 2
        df["z_bin"] = 2
        df["edge_glove"] = 0
        df["edge_arm"] = 0
        df["north_south"] = 0

    df = df.dropna(subset=["pitch_enc"])
    return df


FEATURE_COLS = [
    "balls",
    "strikes",
    "pitch_number",
    "stand_enc",
    "throws_enc",
    "pitch_enc",
    "prev_enc",
    "zone",
    "ahead",
    "behind",
    "two_strike",
    "full_count",
    "in_zone",
    "velo",
    "plate_x",
    "rel_z",
    "x_bin",
    "z_bin",
    "edge_glove",
    "edge_arm",
    "north_south",
]


def coaching_rationale(pitch_type: str, zone: int, balls: int, strikes: int) -> str:
    family = {
        "FF": "4-seam",
        "SI": "sinker",
        "FC": "cutter",
        "SL": "slider",
        "ST": "sweeper",
        "CU": "curve",
        "KC": "knuckle-curve",
        "CH": "changeup",
        "FS": "splitter",
        "SV": "slurve",
    }.get(pitch_type, pitch_type)

    loc = ZONE_DESCS.get(zone, f"Zone {zone}").split(" (")[0].lower()

    if strikes == 2:
        return f"Put-away {family} {loc} - expand or finish the at-bat"
    if balls > strikes:
        return f"Get-back-in {family} {loc} - prioritize a competitive strike"
    if balls == 0 and strikes == 0:
        return f"First-pitch {family} {loc} - set the tone early"
    if strikes > balls:
        return f"Attack-count {family} {loc} - stay aggressive while ahead"
    return f"Balance-count {family} {loc} - keep the hitter guessing"


def build_recommendation_table(model, df: pd.DataFrame, top_k: int = 6) -> dict:
    """Score pitch/zone candidates for common game states using the trained model."""
    pitch_map = {p: i for i, p in enumerate(PITCH_TYPES)}
    prev_values = ["FIRST"] + PITCH_TYPES
    prev_map = {p: i for i, p in enumerate(prev_values)}

    # Full 25-zone board keeps recommendations varied by location intent.
    candidate_zones = list(range(1, 26))
    velo_priors = df.groupby("pitch_type")["velo"].median().to_dict()
    zone_loc_priors = (
        df.groupby("zone")[["plate_x", "rel_z", "x_bin", "z_bin", "edge_glove", "edge_arm", "north_south"]]
        .median()
        .to_dict("index")
    )

    contexts = (
        df.groupby(["stand", "p_throws", "balls", "strikes", "prev_pitch"])
        .size()
        .reset_index(name="n")
    )
    contexts = contexts[contexts["n"] >= 40].copy()
    print(f"Building recommendation grid for {len(contexts):,} contexts...")

    # Build one big candidate matrix, score once, then split by context.
    records = []
    meta = []
    for _, ctx in contexts.iterrows():
        stand = ctx["stand"]
        throws = ctx["p_throws"]
        balls = int(ctx["balls"])
        strikes = int(ctx["strikes"])
        prev = ctx["prev_pitch"]
        key = f"{stand}-{throws}|{balls}-{strikes}|{prev}"
        for pitch in PITCH_TYPES:
            for zone in candidate_zones:
                records.append(
                    # Use empirical location priors for each zone so model can score
                    # richer location features, not zone id only.
                    {
                        "balls": balls,
                        "strikes": strikes,
                        "pitch_number": min(balls + strikes + 1, 8),
                        "stand_enc": 1 if stand == "L" else 0,
                        "throws_enc": 1 if throws == "L" else 0,
                        "pitch_enc": pitch_map[pitch],
                        "prev_enc": prev_map.get(prev, 0),
                        "zone": zone,
                        "ahead": 1 if strikes > balls else 0,
                        "behind": 1 if balls > strikes else 0,
                        "two_strike": 1 if strikes == 2 else 0,
                        "full_count": 1 if balls == 3 and strikes == 2 else 0,
                        "in_zone": 1 if zone <= 9 else 0,
                        "velo": float(velo_priors.get(pitch, 90.0)),
                        "plate_x": float(zone_loc_priors.get(zone, {}).get("plate_x", 0.0)),
                        "rel_z": float(zone_loc_priors.get(zone, {}).get("rel_z", 0.5)),
                        "x_bin": int(zone_loc_priors.get(zone, {}).get("x_bin", 2)),
                        "z_bin": int(zone_loc_priors.get(zone, {}).get("z_bin", 2)),
                        "edge_glove": int(zone_loc_priors.get(zone, {}).get("edge_glove", 0)),
                        "edge_arm": int(zone_loc_priors.get(zone, {}).get("edge_arm", 0)),
                        "north_south": int(zone_loc_priors.get(zone, {}).get("north_south", 0)),
                    }
                )
                meta.append((key, pitch, zone, balls, strikes))

    if not records:
        return {}

    print(f"Scoring {len(records):,} pitch/zone candidates...")
    scores = model.predict_proba(pd.DataFrame(records)[FEATURE_COLS])[:, 1]

    grouped = {}
    for (key, pitch, zone, balls, strikes), score in zip(meta, scores):
        grouped.setdefault(key, []).append((score, pitch, zone, balls, strikes))

    table = {}
    for key, rows in grouped.items():
        rows.sort(reverse=True)
        # Convert raw probabilities to relative ranks within the context so the
        # UI shows useful spreads instead of every option near 98%.
        max_score = max(score for score, *_ in rows) or 1.0
        min_score = min(score for score, *_ in rows)
        spread = max(max_score - min_score, 1e-6)

        picks = []
        used_pitches = set()
        used_zones = set()
        for score, pitch, zone, balls, strikes in rows:
            if pitch in used_pitches and len(picks) < 4:
                continue
            if zone in used_zones and len(picks) < 4:
                continue

            relative = 0.35 + 0.55 * ((score - min_score) / spread)
            picks.append(
                {
                    "pitch_type": pitch,
                    "zone": int(zone),
                    "zone_description": ZONE_DESCS.get(int(zone), f"Zone {zone}"),
                    "confidence": round(float(relative), 4),
                    "model_probability": round(float(score), 4),
                    "rationale": coaching_rationale(pitch, int(zone), balls, strikes),
                }
            )
            used_pitches.add(pitch)
            used_zones.add(zone)
            if len(picks) >= top_k:
                break
        table[key] = picks

    return table


def default_fallbacks() -> dict:
    """Count-based coaching defaults used when a context is missing."""
    return {
        "behind": [
            {"pitch_type": "FF", "zone": 5, "confidence": 0.42, "rationale": "Challenge fastball for a strike"},
            {"pitch_type": "SI", "zone": 8, "confidence": 0.38, "rationale": "Sinker down for a get-me-over"},
            {"pitch_type": "FC", "zone": 6, "confidence": 0.35, "rationale": "Cutter glove-side strike"},
            {"pitch_type": "KN", "zone": 4, "confidence": 0.33, "rationale": "Steal a surprise knuckle strike"},
        ],
        "ahead": [
            {"pitch_type": "SL", "zone": 14, "confidence": 0.45, "rationale": "Slider expand off the plate"},
            {"pitch_type": "CH", "zone": 23, "confidence": 0.41, "rationale": "Changeup tunnel below the zone"},
            {"pitch_type": "CU", "zone": 9, "confidence": 0.39, "rationale": "Curve at the bottom rail"},
            {"pitch_type": "FO", "zone": 24, "confidence": 0.36, "rationale": "Forkball chase under the barrel"},
        ],
        "even": [
            {"pitch_type": "FF", "zone": 2, "confidence": 0.40, "rationale": "Elevated heater to steal a strike"},
            {"pitch_type": "SL", "zone": 6, "confidence": 0.37, "rationale": "Slider backdoor / front door"},
            {"pitch_type": "CH", "zone": 8, "confidence": 0.35, "rationale": "Changeup for timing disrupt"},
            {"pitch_type": "SV", "zone": 13, "confidence": 0.34, "rationale": "Slurve shape change to alter eye level"},
        ],
    }


def main():
    print("=" * 60)
    print("TRAINING BULLGURU MODEL")
    print("HistGradientBoosting on Statcast outcomes")
    print("=" * 60)

    raw = load_dataset()
    df = prepare_frame(raw)
    print(f"Usable rows: {len(df):,}")
    print(f"Positive outcome rate: {df['success'].mean() * 100:.1f}%")

    X = df[FEATURE_COLS]
    y = df["success"]
    X_train, X_test, y_train, y_test = train_test_split(
        X, y, test_size=0.2, random_state=42, stratify=y
    )

    model = HistGradientBoostingClassifier(
        max_depth=6,
        learning_rate=0.08,
        max_iter=250,
        min_samples_leaf=40,
        l2_regularization=0.1,
        random_state=42,
    )
    print("\nFitting HistGradientBoostingClassifier...")
    model.fit(X_train, y_train)

    proba = model.predict_proba(X_test)[:, 1]
    preds = (proba >= 0.5).astype(int)
    acc = float(accuracy_score(y_test, preds))
    try:
        auc = float(roc_auc_score(y_test, proba))
    except ValueError:
        auc = None

    print(f"Holdout accuracy: {acc:.3f}")
    if auc is not None:
        print(f"Holdout ROC-AUC:  {auc:.3f}")

    # Permutation-style importance proxy via column shuffle correlation with score.
    base = model.predict_proba(X_test)[:, 1]
    importances = {}
    rng = np.random.default_rng(42)
    for col in FEATURE_COLS:
        Xp = X_test.copy()
        Xp[col] = rng.permutation(Xp[col].values)
        degraded = model.predict_proba(Xp)[:, 1]
        importances[col] = float(np.mean(np.abs(base - degraded)))

    rec_table = build_recommendation_table(model, df)

    # Empirical first-pitch and count aggregates as secondary signals.
    first = df[df["prev_pitch"] == "FIRST"].copy()
    first["combo"] = first["pitch_type"] + "-" + first["zone"].astype(str)
    first["ctx"] = (
        first["stand"].astype(str)
        + "-"
        + first["p_throws"].astype(str)
        + "|"
        + first["balls"].astype(str)
        + "-"
        + first["strikes"].astype(str)
    )
    first_pitch_patterns = (
        first.groupby(["ctx", "combo"])["success"].sum().astype(int).unstack(fill_value=0).to_dict(orient="index")
    )

    count_df = df.copy()
    count_df["combo"] = count_df["pitch_type"] + "-" + count_df["zone"].astype(str)
    count_df["ctx"] = count_df["balls"].astype(str) + "-" + count_df["strikes"].astype(str)
    count_patterns = (
        count_df.groupby(["ctx", "combo"])["success"].sum().astype(int).unstack(fill_value=0).to_dict(orient="index")
    )

    os.makedirs("public", exist_ok=True)
    payload = {
        "version": 2,
        "model_type": "HistGradientBoostingClassifier",
        "trained_on": {
            "rows": int(len(df)),
            "positive_rate": round(float(df["success"].mean()), 4),
            "pitch_types": PITCH_TYPES,
            "date_min": str(df["game_date"].min()) if "game_date" in df.columns else None,
            "date_max": str(df["game_date"].max()) if "game_date" in df.columns else None,
        },
        "metrics": {
            "holdout_accuracy": round(acc, 4),
            "holdout_roc_auc": round(auc, 4) if auc is not None else None,
            "train_rows": int(len(X_train)),
            "test_rows": int(len(X_test)),
        },
        "feature_importance": {k: round(v, 5) for k, v in sorted(importances.items(), key=lambda x: -x[1])},
        "encoders": {
            "pitch_types": PITCH_TYPES,
            "feature_columns": FEATURE_COLS,
        },
        "recommendations": rec_table,
        "first_pitch_patterns": first_pitch_patterns,
        "count_patterns": count_patterns,
        "fallbacks": default_fallbacks(),
        "zone_descriptions": {str(k): v for k, v in ZONE_DESCS.items()},
    }

    out_path = os.path.join("public", "model_data.json")
    with open(out_path, "w", encoding="utf-8") as f:
        json.dump(payload, f)

    size_mb = os.path.getsize(out_path) / (1024 * 1024)
    print(f"\nSaved model -> {out_path} ({size_mb:.2f} MB)")
    print(f"Contexts exported: {len(rec_table):,}")
    print("=" * 60)
    print("Training complete.")
    print("=" * 60)


if __name__ == "__main__":
    main()
