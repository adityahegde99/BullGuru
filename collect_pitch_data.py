"""
Collect high-quality Statcast pitch data for BullGuru model training.

Improvements over strikeout-only collection:
- Uses MLB Statcast via pybaseball (official pitch-tracking)
- Labels pitcher-favorable outcomes (whiff, called strike, putaway)
- Keeps competitive at-bats, not only strikeouts (reduces selection bias)
- Stores batter-specific strike-zone bounds (sz_top / sz_bot)
- Supports --quick for a fast recruiter-demo dataset
"""
from __future__ import annotations

import argparse
import os
import time
import warnings
from datetime import date, timedelta

import certifi
import pandas as pd
from pybaseball import cache, statcast

warnings.simplefilter(action="ignore", category=FutureWarning)
cache.enable()

CORE_COLUMNS = [
    "game_pk",
    "game_date",
    "pitcher",
    "batter",
    "at_bat_number",
    "pitch_number",
    "pitch_type",
    "pitch_name",
    "release_speed",
    "release_spin_rate",
    "release_extension",
    "pfx_x",
    "pfx_z",
    "plate_x",
    "plate_z",
    "sz_top",
    "sz_bot",
    "stand",
    "p_throws",
    "balls",
    "strikes",
    "outs_when_up",
    "inning",
    "inning_topbot",
    "type",
    "description",
    "events",
    "bb_type",
    "launch_speed",
    "launch_angle",
    "estimated_woba_using_speedangle",
    "woba_value",
    "delta_run_exp",
]


def plate_coords_to_zone(plate_x, plate_z, sz_top=3.5, sz_bot=1.5):
    """Map plate location to a 1-25 zone using batter-specific vertical bounds."""
    if pd.isna(plate_x) or pd.isna(plate_z):
        return None

    if pd.isna(sz_top) or pd.isna(sz_bot) or sz_top <= sz_bot:
        sz_top, sz_bot = 3.5, 1.5

    sz_left, sz_right = -0.83, 0.83
    in_strike_x = sz_left <= plate_x <= sz_right
    in_strike_z = sz_bot <= plate_z <= sz_top

    if in_strike_x and in_strike_z:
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


def pitcher_success_label(row) -> int:
    """
    Binary label: did this pitch create a pitcher-favorable result?
    More accurate than only keeping strikeout at-bats.
    """
    desc = str(row.get("description") or "").lower()
    events = str(row.get("events") or "").lower()
    strikes = int(row.get("strikes") or 0)

    if desc in {
        "swinging_strike",
        "swinging_strike_blocked",
        "called_strike",
        "foul_tip",
        "missed_bunt",
    }:
        return 1

    # Finishing pitch of a strikeout only (avoid counting every pitch in the AB).
    if strikes == 2 and "strikeout" in events:
        return 1

    # Weak contact in two-strike counts still favors the pitcher.
    launch = row.get("launch_speed")
    if desc == "hit_into_play" and strikes == 2 and pd.notna(launch) and float(launch) < 80:
        return 1

    return 0


def fetch_range(start: date, end: date, chunk_days: int = 7, max_consecutive_errors: int = 20) -> pd.DataFrame:
    frames = []
    current = start
    consecutive_errors = 0
    while current <= end:
        chunk_end = min(current + timedelta(days=chunk_days - 1), end)
        label = f"{current} -> {chunk_end}"
        print(f"  Fetching {label}")
        try:
            chunk = statcast(current.strftime("%Y-%m-%d"), chunk_end.strftime("%Y-%m-%d"))
            if chunk is not None and len(chunk) > 0:
                frames.append(chunk)
                print(f"    + {len(chunk):,} pitches")
                consecutive_errors = 0
            else:
                print("    (no rows)")
                consecutive_errors = 0
        except Exception as exc:
            consecutive_errors += 1
            print(f"    ! error: {exc}")
            if consecutive_errors >= max_consecutive_errors:
                raise RuntimeError(
                    f"Aborting after {consecutive_errors} consecutive fetch failures. "
                    "Likely HTTPS certificate trust issue."
                ) from exc
        current = chunk_end + timedelta(days=1)
        time.sleep(1)
    if not frames:
        return pd.DataFrame()
    return pd.concat(frames, ignore_index=True)


def build_dataset(raw: pd.DataFrame) -> pd.DataFrame:
    available = [c for c in CORE_COLUMNS if c in raw.columns]
    df = raw[available].copy()

    # Keep only pitches with usable identity / location / count data.
    df = df.dropna(subset=["pitch_type", "description", "stand", "p_throws", "balls", "strikes", "plate_x", "plate_z"])
    df = df[df["pitch_type"].isin(
        ["FF", "SI", "FC", "SL", "CU", "CH", "FS", "ST", "KC", "SV", "KN", "FO"]
    )]

    df["zone"] = df.apply(
        lambda r: plate_coords_to_zone(r["plate_x"], r["plate_z"], r.get("sz_top"), r.get("sz_bot")),
        axis=1,
    )
    df = df.dropna(subset=["zone"])
    df["zone"] = df["zone"].astype(int)
    df["success"] = df.apply(pitcher_success_label, axis=1).astype(int)

    # Sort for previous-pitch features during training.
    sort_cols = [c for c in ["game_pk", "game_date", "pitcher", "at_bat_number", "pitch_number"] if c in df.columns]
    df = df.sort_values(sort_cols).reset_index(drop=True)
    return df


def parse_args():
    parser = argparse.ArgumentParser(description="Collect Statcast pitch data for BullGuru")
    parser.add_argument(
        "--quick",
        action="store_true",
        help="Collect a smaller recent window for fast local demos",
    )
    parser.add_argument("--start", type=str, default=None, help="YYYY-MM-DD")
    parser.add_argument("--end", type=str, default=None, help="YYYY-MM-DD")
    parser.add_argument(
        "--output",
        type=str,
        default="pitch_training_data.parquet",
        help="Output parquet path",
    )
    parser.add_argument(
        "--min-pitch-samples",
        type=int,
        default=1500,
        help="Minimum samples required for a pitch type to remain in the dataset",
    )
    parser.add_argument(
        "--max-rows-per-pitch",
        type=int,
        default=120000,
        help="Cap rows per pitch type to reduce extreme class imbalance",
    )
    parser.add_argument(
        "--max-consecutive-errors",
        type=int,
        default=20,
        help="Stop collection early after this many consecutive fetch failures",
    )
    return parser.parse_args()


def balance_pitch_mix(df: pd.DataFrame, min_pitch_samples: int, max_rows_per_pitch: int) -> pd.DataFrame:
    pitch_counts = df["pitch_type"].value_counts()
    keep = pitch_counts[pitch_counts >= min_pitch_samples].index.tolist()
    filtered = df[df["pitch_type"].isin(keep)].copy()

    if filtered.empty:
        raise ValueError(
            "No pitch types met the minimum sample threshold. "
            "Lower --min-pitch-samples or collect more data."
        )

    balanced_frames = []
    for pitch_type, group in filtered.groupby("pitch_type", sort=False):
        if len(group) > max_rows_per_pitch:
            group = group.sample(n=max_rows_per_pitch, random_state=42)
        balanced_frames.append(group)

    balanced = pd.concat(balanced_frames, ignore_index=True)
    return balanced.sort_values(
        [c for c in ["game_pk", "game_date", "pitcher", "at_bat_number", "pitch_number"] if c in balanced.columns]
    ).reset_index(drop=True)


def main():
    args = parse_args()
    # Force requests/urllib to use a known-good CA bundle.
    os.environ["SSL_CERT_FILE"] = certifi.where()
    os.environ["REQUESTS_CA_BUNDLE"] = certifi.where()

    if args.start and args.end:
        start = date.fromisoformat(args.start)
        end = date.fromisoformat(args.end)
    elif args.quick:
        # About 3 weeks from late 2024 — enough for a solid demo model.
        start = date(2024, 9, 1)
        end = date(2024, 9, 21)
    else:
        # Full competitive-pitch seasons (more accurate than strikeout-only).
        start = date(2022, 4, 1)
        end = date(2024, 9, 30)

    print("=" * 60)
    print("BULLGURU STATCAST COLLECTION")
    print("=" * 60)
    print(f"Range: {start} to {end}")
    print("Source: MLB Statcast (pybaseball)")
    print("Label: pitcher-favorable outcomes (whiff / called K / weak contact)\n")

    raw = fetch_range(
        start,
        end,
        max_consecutive_errors=max(3, int(args.max_consecutive_errors)),
    )
    if raw.empty:
        raise SystemExit("No Statcast data collected. Check network / pybaseball setup.")

    print(f"\nRaw pitches: {len(raw):,}")
    df = build_dataset(raw)
    df = balance_pitch_mix(
        df,
        min_pitch_samples=max(100, int(args.min_pitch_samples)),
        max_rows_per_pitch=max(1000, int(args.max_rows_per_pitch)),
    )
    print(f"Training rows: {len(df):,}")
    print(f"Success rate: {df['success'].mean() * 100:.1f}%")
    print("\nPitch mix:")
    print(df["pitch_type"].value_counts().head(10).to_string())

    df.to_parquet(args.output, index=False, compression="snappy")
    size_mb = os.path.getsize(args.output) / (1024 * 1024)
    print(f"\nSaved {len(df):,} rows -> {args.output} ({size_mb:.2f} MB)")
    print("Next: python train_model.py")


if __name__ == "__main__":
    main()
