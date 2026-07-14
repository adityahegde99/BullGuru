"""
Build a production-grade BullGuru training dataset from local parquet sources.

This script avoids strikeout-only bias by:
- combining multiple local pitch datasets
- de-duplicating repeated rows
- balancing across pitch type + count bucket + location bucket
- preserving matchup and in/out-of-zone variety
"""
from __future__ import annotations

import argparse
from pathlib import Path

import numpy as np
import pandas as pd

TARGET_PITCHES = ["FF", "SI", "FC", "SL", "CU", "CH", "FS", "ST", "KC", "SV", "KN", "FO"]


def parse_args() -> argparse.Namespace:
    p = argparse.ArgumentParser(description="Build de-biased production training dataset")
    p.add_argument("--primary", default="pitch_training_data.parquet")
    p.add_argument("--secondary", default="strikeout_pitches_2019_2024.parquet")
    p.add_argument("--out", default="pitch_training_data.parquet")
    p.add_argument("--min-cell", type=int, default=300)
    p.add_argument("--max-cell", type=int, default=3500)
    return p.parse_args()


def pitcher_success_label(df: pd.DataFrame) -> pd.Series:
    desc = df.get("description", "").fillna("").astype(str).str.lower()
    events = df.get("events", "").fillna("").astype(str).str.lower()
    strikes = pd.to_numeric(df.get("strikes", 0), errors="coerce").fillna(0).astype(int)
    launch = pd.to_numeric(df.get("launch_speed", np.nan), errors="coerce")

    label = pd.Series(0, index=df.index, dtype=int)
    label = label.mask(
        desc.isin(
            [
                "swinging_strike",
                "swinging_strike_blocked",
                "called_strike",
                "foul_tip",
                "missed_bunt",
            ]
        ),
        1,
    )
    label = label.mask((strikes == 2) & events.str.contains("strikeout"), 1)
    label = label.mask((desc == "hit_into_play") & (strikes == 2) & (launch < 80), 1)
    return label


def bucketize(df: pd.DataFrame) -> pd.DataFrame:
    out = df.copy()
    out["balls"] = pd.to_numeric(out["balls"], errors="coerce").fillna(0).clip(0, 3).astype(int)
    out["strikes"] = pd.to_numeric(out["strikes"], errors="coerce").fillna(0).clip(0, 2).astype(int)
    out["zone"] = pd.to_numeric(out["zone"], errors="coerce").fillna(5).clip(1, 25).astype(int)
    out["in_zone_bucket"] = np.where(out["zone"] <= 9, "in", "out")
    out["count_bucket"] = out["balls"].astype(str) + "-" + out["strikes"].astype(str)
    out["matchup_bucket"] = (
        out.get("stand", "R").fillna("R").astype(str) + "B_vs_" + out.get("p_throws", "R").fillna("R").astype(str) + "P"
    )
    return out


def sample_cells(df: pd.DataFrame, min_cell: int, max_cell: int) -> pd.DataFrame:
    frames = []
    group_cols = ["pitch_type", "count_bucket", "in_zone_bucket", "matchup_bucket"]
    for _, group in df.groupby(group_cols, sort=False):
        n = len(group)
        if n < min_cell:
            frames.append(group)
        elif n > max_cell:
            frames.append(group.sample(n=max_cell, random_state=42))
        else:
            frames.append(group)
    return pd.concat(frames, ignore_index=True) if frames else df


def main() -> None:
    args = parse_args()
    primary = Path(args.primary)
    secondary = Path(args.secondary)
    out = Path(args.out)
    if not primary.exists() or not secondary.exists():
        raise FileNotFoundError("Expected local parquet sources were not found.")

    a = pd.read_parquet(primary)
    b = pd.read_parquet(secondary)
    cols = sorted(set(a.columns) | set(b.columns))
    a = a.reindex(columns=cols)
    b = b.reindex(columns=cols)
    df = pd.concat([a, b], ignore_index=True)

    dedupe_keys = [k for k in ["game_pk", "game_date", "pitcher", "batter", "at_bat_number", "pitch_number"] if k in df.columns]
    df = df.drop_duplicates(subset=dedupe_keys) if dedupe_keys else df.drop_duplicates()

    required = ["pitch_type", "description", "stand", "p_throws", "balls", "strikes", "plate_x", "plate_z"]
    existing_required = [c for c in required if c in df.columns]
    df = df.dropna(subset=existing_required).copy()
    df = df[df["pitch_type"].isin(TARGET_PITCHES)].copy()

    if "zone" not in df.columns:
        raise ValueError("Dataset missing `zone` column.")

    df["success"] = pitcher_success_label(df)
    df = bucketize(df)
    before = len(df)
    df = sample_cells(df, min_cell=max(50, args.min_cell), max_cell=max(args.min_cell + 100, args.max_cell))
    df = df.sample(frac=1.0, random_state=42).reset_index(drop=True)

    df.to_parquet(out, index=False, compression="snappy")
    pitch_mix = df["pitch_type"].value_counts().to_dict()
    print(f"Saved {len(df):,} rows to {out} (from {before:,} pre-sample rows)")
    print(f"Success rate: {df['success'].mean() * 100:.1f}%")
    print("Pitch mix:", pitch_mix)


if __name__ == "__main__":
    main()

