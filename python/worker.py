#!/usr/bin/env python3
"""InsightForge deterministic analytics worker (Python 3.11)."""

from __future__ import annotations

import datetime
import json
import math
import random
import re
import sqlite3
import statistics
import sys
from collections import Counter, defaultdict
from typing import Any

COUNTRY_SET = {
    "usa", "united states", "united states of america", "uk", "united kingdom", "canada",
    "pakistan", "india", "china", "germany", "france", "italy", "spain", "australia",
    "brazil", "japan", "south korea", "mexico", "indonesia", "turkey", "saudi arabia",
    "uae", "united arab emirates", "netherlands", "sweden", "norway", "switzerland",
    "poland", "singapore", "malaysia", "thailand", "vietnam", "egypt", "nigeria",
    "south africa", "kenya", "argentina", "chile", "colombia", "bangladesh", "philippines",
}

CITY_HINTS = {"city", "town", "municipality", "metro", "district", "urban"}
COUNTRY_HINTS = {"country", "nation", "state_country", "sovereign"}
LAT_HINTS = {"lat", "latitude", "y_coord", "geo_lat"}
LON_HINTS = {"lon", "lng", "long", "longitude", "x_coord", "geo_lon"}
ID_HINTS = {"id", "uuid", "guid", "code", "sku", "order_id", "user_id", "customer_id", "tx_id", "ref", "reference"}

CURRENCY_RE = re.compile(r"^[\s]*([$€£¥₹]|USD|EUR|GBP|PKR|INR)\s*-?\d[\d,]*(\.\d+)?[\s]*$", re.I)
PCT_RE = re.compile(r"^[\s]*-?\d[\d,]*(\.\d+)?\s*%[\s]*$")
NUM_RE = re.compile(r"^[\s]*-?\d[\d,]*(\.\d+)?[\s]*$")
EMAIL_RE = re.compile(r"^[^\s@]+@[^\s@]+\.[^\s@]+$")
PHONE_RE = re.compile(r"^(\+?\d[\d\s\-().]{6,}\d)$")
UUID_RE = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$", re.I)

DATE_FORMATS = [
    "%Y-%m-%d",
    "%Y/%m/%d",
    "%Y-%m-%d %H:%M:%S",
    "%Y-%m-%dT%H:%M:%S",
    "%d-%m-%Y",
    "%d/%m/%Y",
    "%m/%d/%Y",
    "%m-%d-%Y",
    "%b %d, %Y",
    "%B %d, %Y",
    "%Y-%m",
]


def parse_number(val: str) -> float | None:
    s = val.strip()
    if not s:
        return None
    cleaned = re.sub(r"[$€£¥₹,\s%]", "", s)
    cleaned = re.sub(r"^(USD|EUR|GBP|PKR|INR)", "", cleaned, flags=re.I).strip()
    if not cleaned:
        return None
    try:
        num = float(cleaned)
        if math.isfinite(num):
            return num
    except ValueError:
        return None
    return None


def parse_date(val: str) -> datetime.datetime | None:
    s = val.strip()
    if not s or len(s) < 6 or len(s) > 32:
        return None
    # Strip trailing Z or ms
    s_iso = re.sub(r"(\.\d+)?(Z|[+-]\d{2}:\d{2})$", "", s)
    for fmt in DATE_FORMATS:
        try:
            return datetime.datetime.strptime(s_iso, fmt)
        except ValueError:
            continue
    return None


def is_vague_name(name: str) -> bool:
    n = name.strip().lower()
    if not n:
        return True
    if re.match(r"^(column|col|field|var|feature|attr|unnamed|f|c|x|v)[ _-]?\d*$", n):
        return True
    if len(n) <= 2 and n not in {"id", "no", "yr", "q1", "q2", "q3", "q4"}:
        return True
    return False


def mask_pii(val: str, header: str) -> str:
    s = val.strip()
    if not s:
        return s
    if EMAIL_RE.match(s):
        return "[EMAIL_MASKED]"
    if PHONE_RE.match(s) and len(re.sub(r"\D", "", s)) >= 7:
        return "[PHONE_MASKED]"
    h_low = header.lower()
    if any(k in h_low for k in ("email", "phone", "mobile", "ssn", "cnic", "passport", "address", "full_name", "customer_name", "patient")):
        if len(s) > 2:
            return s[0] + "***" + s[-1]
    return s[:64]


def detect_semantic_type(
    name: str,
    non_empty: list[str],
    total_rows: int,
    unique_count: int,
) -> tuple[str, int, str]:
    n_low = name.strip().lower()
    sample = non_empty[:2000]
    count = len(sample)
    if count == 0:
        return "text", 40, "Column has no non-empty values."

    bool_hits = sum(1 for v in sample if v.strip().lower() in {"true", "false", "yes", "no", "y", "n", "0", "1"})
    if bool_hits / count >= 0.92 and unique_count <= 3:
        return "boolean", 96, f"{unique_count} distinct binary flag values observed."

    currency_hits = sum(1 for v in sample if CURRENCY_RE.match(v))
    if currency_hits / count >= 0.75:
        return "currency", 95, "Majority of entries carry explicit currency symbols or ISO codes."

    pct_hits = sum(1 for v in sample if PCT_RE.match(v))
    if pct_hits / count >= 0.75:
        return "percentage", 94, "Values carry percentage notation (%)."

    date_hits = sum(1 for v in sample if parse_date(v) is not None)
    if date_hits / count >= 0.78:
        return "date/time", 95, "Values match structured calendar date/timestamp formats."

    nums: list[float] = []
    for v in sample:
        p = parse_number(v)
        if p is not None:
            nums.append(p)

    if len(nums) / count >= 0.85:
        min_v, max_v = min(nums), max(nums)
        has_decimals = any(abs(x - round(x)) > 1e-6 for x in nums[:200])

        # Latitude / Longitude detection from name or coordinate bounds + decimal precision
        if any(h == n_low or h in n_low for h in LAT_HINTS) and -90.0 <= min_v and max_v <= 90.0:
            return "latitude", 97, f"Header and numeric range [{min_v:.4f}, {max_v:.4f}] match WGS84 latitude."
        if any(h == n_low or h in n_low for h in LON_HINTS) and -180.0 <= min_v and max_v <= 180.0:
            return "longitude", 97, f"Header and numeric range [{min_v:.4f}, {max_v:.4f}] match WGS84 longitude."

        if has_decimals and -90.0 <= min_v and max_v <= 90.0 and any(abs(x) > 0.1 for x in nums[:50]):
            # Check decimal length >= 3 typical of GPS coordinates
            dec3 = sum(1 for v in sample[:100] if "." in v and len(v.split(".")[-1].strip()) >= 3)
            if dec3 / min(len(sample), 100) >= 0.7 and ("coord" in n_low or is_vague_name(name)):
                return "latitude", 82, f"High-precision decimal coordinates in [{min_v:.4f}, {max_v:.4f}] suggest latitude."
        if has_decimals and -180.0 <= min_v and max_v <= 180.0 and (min_v < -90 or max_v > 90):
            dec3 = sum(1 for v in sample[:100] if "." in v and len(v.split(".")[-1].strip()) >= 3)
            if dec3 / min(len(sample), 100) >= 0.7 and ("coord" in n_low or is_vague_name(name)):
                return "longitude", 84, f"High-precision decimal coordinates in [{min_v:.4f}, {max_v:.4f}] suggest longitude."

        if any(k in n_low for k in ("price", "revenue", "cost", "amount", "salary", "budget", "spent", "allocated", "sales", "profit", "fee", "usd")):
            return "currency", 88, "Numeric values combined with monetary column context."
        if any(k in n_low for k in ("pct", "percent", "rate", "ratio", "margin", "share")) and 0 <= min_v and max_v <= 100:
            return "percentage", 85, "Numeric range [0..100] with percentage/rate column context."

        # Sequential / unique integer ID check
        all_ints = all(abs(x - round(x)) < 1e-9 for x in nums)
        if all_ints and (any(h == n_low or n_low.endswith("_" + h) for h in ID_HINTS) or (unique_count == total_rows and total_rows >= 8 and min_v >= 1 and not any(k in n_low for k in ("rev", "sales", "count", "qty", "units", "age", "year", "pop")))):
            return "ID", 90, f"Strictly unique integers ({unique_count:,} unique across {total_rows:,} rows) acting as record identifiers."

        return "numeric", 94, f"Continuous/discrete numeric measurements spanning {min_v:g} to {max_v:g}."

    # Non-numeric strings
    uuid_hits = sum(1 for v in sample if UUID_RE.match(v.strip()))
    if uuid_hits / count >= 0.8:
        return "ID", 98, "UUID pattern across entries."

    if any(h == n_low or n_low.endswith("_" + h) for h in ID_HINTS) or (
        total_rows >= 10 and unique_count / max(1, total_rows) >= 0.98 and max(len(v) for v in sample) <= 40
        and not any(" " in v.strip() for v in sample[:50])
    ):
        return "ID", 89, f"High uniqueness ({unique_count:,}/{total_rows:,}) without spaces indicates an identifier key."

    country_hits = sum(1 for v in sample if v.strip().lower() in COUNTRY_SET)
    if country_hits / count >= 0.55 or any(h in n_low for h in COUNTRY_HINTS):
        return "country", 92, "Values match recognized sovereign country names."

    if any(h in n_low for h in CITY_HINTS):
        return "city", 90, "Header semantics and distinct place names indicate cities/municipalities."

    avg_len = sum(len(v) for v in sample) / count
    uniq_ratio = unique_count / max(1, total_rows)
    if unique_count <= 80 or (uniq_ratio <= 0.35 and avg_len <= 40):
        return "category", 91, f"{unique_count:,} discrete repeating labels across {total_rows:,} rows."

    return "text", 85, f"High-cardinality free-form text ({unique_count:,} unique values, avg length {avg_len:.0f} chars)."


def suggest_name_and_purpose(
    original_name: str,
    sem_type: str,
    neighbor_names: list[str],
    neighbor_types: list[str],
    min_v: Any,
    max_v: Any,
    samples: list[str],
) -> tuple[str, int, str, str]:
    vague = is_vague_name(original_name)
    if not vague:
        purpose_map = {
            "numeric": f"Quantitative measure ({original_name}) ranging from {min_v} to {max_v}.",
            "currency": f"Monetary metric ({original_name}) tracked across records ({min_v} to {max_v}).",
            "percentage": f"Proportional rate or share ({original_name}) between {min_v} and {max_v}.",
            "date/time": f"Temporal timestamp ({original_name}) spanning {min_v} to {max_v}.",
            "category": f"Categorical grouping dimension ({original_name}) used for segmentation and comparisons.",
            "ID": f"Unique record identifier ({original_name}); excluded from numeric aggregation.",
            "boolean": f"Binary status indicator ({original_name}) partitioning records into two states.",
            "latitude": f"Geographic latitude coordinate ({original_name}) in [{min_v}, {max_v}].",
            "longitude": f"Geographic longitude coordinate ({original_name}) in [{min_v}, {max_v}].",
            "country": f"Country-level geographic dimension ({original_name}).",
            "city": f"City/municipality geographic dimension ({original_name}).",
            "text": f"Descriptive text field ({original_name}) providing record-level detail.",
        }
        return original_name, 95, f"Explicit header '{original_name}' matches observed {sem_type} distribution.", purpose_map.get(sem_type, f"Field '{original_name}'.")

    # Infer meaningful name for vague/missing header
    if sem_type == "latitude":
        return "Latitude", 91, f"Decimal values strictly within [-90, 90] ({min_v} to {max_v}) paired with spatial neighbors ({', '.join(neighbor_names[:3])}).", "Geographic north-south coordinate for spatial mapping."
    if sem_type == "longitude":
        return "Longitude", 91, f"Decimal values within [-180, 180] ({min_v} to {max_v}) paired with spatial neighbors.", "Geographic east-west coordinate for spatial mapping."
    if sem_type == "date/time":
        return "Record Date", 90, f"Chronological values spanning {min_v} to {max_v}.", "Primary temporal dimension for trend and time-series analysis."
    if sem_type == "currency":
        return "Monetary Amount", 87, f"Currency-formatted values ranging from {min_v} to {max_v}.", "Financial value measure across records."
    if sem_type == "percentage":
        return "Rate Percentage", 86, f"Percentage values observed ({', '.join(samples[:3])}).", "Normalized ratio or percentage metric."
    if sem_type == "country":
        return "Country", 93, f"Values match sovereign country names ({', '.join(samples[:3])}).", "National geographic grouping dimension."
    if sem_type == "city":
        return "City", 88, f"Repeating place names ({', '.join(samples[:3])}).", "Municipal geographic grouping dimension."
    if sem_type == "boolean":
        return "Status Flag", 85, f"Binary values ({', '.join(samples[:2])}).", "Boolean state indicator."
    if sem_type == "ID":
        return "Record ID", 88, "High-uniqueness sequential or coded identifier.", "Primary key or identifier linking records."
    if sem_type == "category":
        return "Category Group", 80, f"Repeating discrete labels ({', '.join(samples[:3])}).", "Categorical attribute for grouping metrics."
    if sem_type == "numeric":
        return "Numeric Measure", 78, f"Continuous numeric values between {min_v} and {max_v}.", "Quantitative metric for distribution and correlation analysis."
    return "Text Detail", 74, f"Free-form string entries ({', '.join(samples[:2])}).", "Unstructured textual attribute."


def build_numeric_histogram(values: list[float], bins: int = 10) -> list[dict[str, Any]]:
    if not values:
        return []
    mn, mx = min(values), max(values)
    if abs(mx - mn) < 1e-12:
        return [{"label": f"{mn:g}", "count": len(values)}]
    step = (mx - mn) / bins
    counts = [0] * bins
    for v in values:
        idx = int((v - mn) / step)
        if idx >= bins:
            idx = bins - 1
        elif idx < 0:
            idx = 0
        counts[idx] += 1
    out = []
    for i, c in enumerate(counts):
        lo = mn + i * step
        hi = lo + step
        out.append({"label": f"{lo:.1f}–{hi:.1f}", "count": c})
    return out


def pearson_r(xs: list[float], ys: list[float]) -> float | None:
    n = len(xs)
    if n < 5 or len(ys) != n:
        return None
    mx = sum(xs) / n
    my = sum(ys) / n
    num = 0.0
    dx2 = 0.0
    dy2 = 0.0
    for x, y in zip(xs, ys):
        dx = x - mx
        dy = y - my
        num += dx * dy
        dx2 += dx * dx
        dy2 += dy * dy
    denom = math.sqrt(dx2 * dy2)
    if denom < 1e-12:
        return None
    return num / denom


def profile_workspace(db_path: str, table_name: str, headers: list[str]) -> dict[str, Any]:
    conn = sqlite3.connect(db_path)
    cur = conn.cursor()

    cur.execute(f"SELECT COUNT(*) FROM {table_name}")
    total_rows = int(cur.fetchone()[0])
    num_cols = len(headers)

    col_keys = [f"c{i}" for i in range(num_cols)]
    select_sql = ", ".join(col_keys)

    # Stream rows in batches of 25,000 for 500k+ row scalability
    missing_counts = [0] * num_cols
    freq_counters: list[Counter[str]] = [Counter() for _ in range(num_cols)]
    freq_overflowed = [False] * num_cols
    reservoirs: list[list[str]] = [[] for _ in range(num_cols)]
    row_reservoir: list[list[str]] = []
    ROW_SAMPLE_CAP = 8000
    COL_RESERVOIR_CAP = 12000

    seen_row_hashes: set[int] = set()
    duplicate_rows = 0
    rng = random.Random(42)

    cur.execute(f"SELECT {select_sql} FROM {table_name} ORDER BY _row_id ASC")
    row_idx = 0
    while True:
        batch = cur.fetchmany(25000)
        if not batch:
            break
        for raw_row in batch:
            row_strs = ["" if v is None else str(v).strip() for v in raw_row]
            h_val = hash(tuple(row_strs))
            if len(seen_row_hashes) < 250000:
                if h_val in seen_row_hashes:
                    duplicate_rows += 1
                else:
                    seen_row_hashes.add(h_val)

            if len(row_reservoir) < ROW_SAMPLE_CAP:
                row_reservoir.append(row_strs)
            else:
                j = rng.randint(0, row_idx)
                if j < ROW_SAMPLE_CAP:
                    row_reservoir[j] = row_strs

            for i, val in enumerate(row_strs):
                if val == "":
                    missing_counts[i] += 1
                else:
                    if not freq_overflowed[i]:
                        freq_counters[i][val] += 1
                        if len(freq_counters[i]) > 20000:
                            freq_overflowed[i] = True
                    if len(reservoirs[i]) < COL_RESERVOIR_CAP:
                        reservoirs[i].append(val)
                    else:
                        j = rng.randint(0, row_idx)
                        if j < COL_RESERVOIR_CAP:
                            reservoirs[i][j] = val
            row_idx += 1

    # Exact unique counts via SQLite
    unique_counts: list[int] = []
    for k in col_keys:
        cur.execute(f"SELECT COUNT(DISTINCT {k}) FROM {table_name} WHERE {k} IS NOT NULL AND TRIM({k}) != ''")
        unique_counts.append(int(cur.fetchone()[0]))

    conn.close()

    # Phase A: Detect types & basic stats
    profiles: list[dict[str, Any]] = []
    prelim_types: list[str] = []

    for i, header in enumerate(headers):
        non_empty = reservoirs[i]
        unique_c = unique_counts[i]
        sem_type, type_conf, type_evidence = detect_semantic_type(header, non_empty, total_rows, unique_c)
        prelim_types.append(sem_type)

    # Disambiguate numeric latitude vs longitude when unnamed
    lat_indices = [i for i, t in enumerate(prelim_types) if t == "latitude"]
    lon_indices = [i for i, t in enumerate(prelim_types) if t == "longitude"]
    if len(lat_indices) >= 2 and not lon_indices:
        # Often lat/lon sit adjacent; second one is longitude if all within [-180, 180]
        prelim_types[lat_indices[1]] = "longitude"

    for i, header in enumerate(headers):
        non_empty = reservoirs[i]
        non_empty_total = max(0, total_rows - missing_counts[i])
        unique_c = unique_counts[i]
        duplicate_c = max(0, non_empty_total - unique_c)
        sem_type = prelim_types[i]
        _, type_conf, type_evidence = detect_semantic_type(header, non_empty, total_rows, unique_c)

        min_v: Any = None
        max_v: Any = None
        mean_v: float | None = None
        median_v: float | None = None
        std_v: float | None = None
        q1_v: float | None = None
        q3_v: float | None = None
        outlier_count = 0
        outlier_notes = "No statistical outliers detected."
        distribution: list[dict[str, Any]] = []

        if sem_type in {"numeric", "currency", "percentage", "latitude", "longitude"}:
            nums = [p for p in (parse_number(v) for v in non_empty) if p is not None]
            if nums:
                sorted_nums = sorted(nums)
                min_v = round(sorted_nums[0], 4)
                max_v = round(sorted_nums[-1], 4)
                mean_v = round(statistics.mean(sorted_nums), 4)
                median_v = round(statistics.median(sorted_nums), 4)
                std_v = round(statistics.stdev(sorted_nums), 4) if len(sorted_nums) > 1 else 0.0
                n_len = len(sorted_nums)
                q1_v = round(sorted_nums[max(0, int(0.25 * (n_len - 1)))], 4)
                q3_v = round(sorted_nums[min(n_len - 1, int(0.75 * (n_len - 1)))], 4)
                iqr = q3_v - q1_v
                low_fence = q1_v - 1.5 * iqr
                high_fence = q3_v + 1.5 * iqr
                outliers = [x for x in sorted_nums if x < low_fence or x > high_fence]
                scale = (non_empty_total / len(nums)) if len(nums) > 0 else 1.0
                outlier_count = int(round(len(outliers) * scale))
                if outlier_count > 0:
                    outlier_notes = f"{outlier_count:,} values lie outside IQR fences [{low_fence:.2f}, {high_fence:.2f}]."
                distribution = build_numeric_histogram(sorted_nums, 10)
        elif sem_type == "date/time":
            dates = [d for d in (parse_date(v) for v in non_empty) if d is not None]
            if dates:
                dates.sort()
                min_v = dates[0].strftime("%Y-%m-%d")
                max_v = dates[-1].strftime("%Y-%m-%d")
                # Bucket by YYYY-MM
                month_counts = Counter(d.strftime("%Y-%m") for d in dates)
                distribution = [
                    {"label": k, "count": month_counts[k]}
                    for k in sorted(month_counts.keys())[:24]
                ]
        else:
            top = freq_counters[i].most_common(10)
            distribution = [{"label": k[:32], "count": c} for k, c in top]
            if top:
                min_v = top[-1][0][:32]
                max_v = top[0][0][:32]

        # Unique masked samples
        seen_s: list[str] = []
        for raw_s in non_empty:
            masked = mask_pii(raw_s, header)
            if masked not in seen_s:
                seen_s.append(masked)
            if len(seen_s) >= 6:
                break

        sugg_name, name_conf, name_ev, purpose = suggest_name_and_purpose(
            header,
            sem_type,
            [h for idx_h, h in enumerate(headers) if idx_h != i],
            [t for idx_t, t in enumerate(prelim_types) if idx_t != i],
            min_v,
            max_v,
            seen_s,
        )

        combined_conf = int(round((type_conf + name_conf) / 2))
        missing_pct = round((missing_counts[i] / total_rows) * 100, 2) if total_rows > 0 else 0.0

        profiles.append(
            {
                "columnKey": col_keys[i],
                "index": i,
                "originalName": header,
                "suggestedName": sugg_name,
                "finalName": sugg_name if is_vague_name(header) else header,
                "detectedType": sem_type,
                "finalType": sem_type,
                "confidence": combined_conf,
                "evidence": f"{type_evidence} {name_ev}".strip(),
                "purpose": purpose,
                "predictionAccepted": True,
                "isNameVagueOrMissing": is_vague_name(header),
                "missingCount": missing_counts[i],
                "missingPct": missing_pct,
                "duplicateCount": duplicate_c,
                "uniqueCount": unique_c,
                "min": min_v,
                "max": max_v,
                "mean": mean_v,
                "median": median_v,
                "stdDev": std_v,
                "q1": q1_v,
                "q3": q3_v,
                "outlierCount": outlier_count,
                "outlierNotes": outlier_notes,
                "distribution": distribution,
                "sampleValues": seen_s,
            }
        )

    # Phase B: Relationship Discovery on row_reservoir (never causal!)
    relationships: list[dict[str, Any]] = []
    rel_idx = 0

    measure_cols = [p for p in profiles if p["detectedType"] in {"numeric", "currency", "percentage"}]
    cat_cols = [p for p in profiles if p["detectedType"] in {"category", "country", "city", "boolean"} and 2 <= p["uniqueCount"] <= 20]
    date_cols = [p for p in profiles if p["detectedType"] == "date/time"]
    id_cols = [p for p in profiles if p["detectedType"] == "ID" or (total_rows >= 8 and p["uniqueCount"] / max(1, total_rows) >= 0.98)]

    # 1. Numeric correlations
    for a_idx in range(len(measure_cols)):
        for b_idx in range(a_idx + 1, len(measure_cols)):
            ca, cb = measure_cols[a_idx], measure_cols[b_idx]
            xs: list[float] = []
            ys: list[float] = []
            for r in row_reservoir:
                va = parse_number(r[ca["index"]])
                vb = parse_number(r[cb["index"]])
                if va is not None and vb is not None:
                    xs.append(va)
                    ys.append(vb)
            r_val = pearson_r(xs, ys)
            if r_val is not None and abs(r_val) >= 0.45:
                rel_idx += 1
                direction = "positive" if r_val > 0 else "inverse"
                relationships.append(
                    {
                        "id": f"rel_{rel_idx}",
                        "type": "correlation",
                        "title": f"{ca['finalName']} & {cb['finalName']} co-movement",
                        "columns": [ca["columnKey"], cb["columnKey"]],
                        "statisticLabel": f"Pearson r = {r_val:.2f}",
                        "strength": round(abs(r_val), 3),
                        "explanation": f"Observed {direction} linear association (r = {r_val:.2f}, n = {len(xs):,}). Correlation indicates co-variation rather than cause and effect.",
                    }
                )

    # 2. Category-to-number comparisons (eta-squared)
    for cc in cat_cols[:4]:
        for mc in measure_cols[:4]:
            groups: dict[str, list[float]] = defaultdict(list)
            all_vals: list[float] = []
            for r in row_reservoir:
                cat_v = r[cc["index"]].strip()
                num_v = parse_number(r[mc["index"]])
                if cat_v and num_v is not None:
                    groups[cat_v].append(num_v)
                    all_vals.append(num_v)
            if len(groups) >= 2 and len(all_vals) >= 8:
                grand_mean = sum(all_vals) / len(all_vals)
                ss_total = sum((x - grand_mean) ** 2 for x in all_vals)
                if ss_total > 1e-12:
                    ss_between = sum(
                        len(vals) * ((sum(vals) / len(vals)) - grand_mean) ** 2
                        for vals in groups.values()
                    )
                    eta2 = ss_between / ss_total
                    if eta2 >= 0.10:
                        rel_idx += 1
                        top_g = max(groups.items(), key=lambda kv: sum(kv[1]) / len(kv[1]))
                        bot_g = min(groups.items(), key=lambda kv: sum(kv[1]) / len(kv[1]))
                        relationships.append(
                            {
                                "id": f"rel_{rel_idx}",
                                "type": "category_metric",
                                "title": f"{mc['finalName']} varies across {cc['finalName']}",
                                "columns": [cc["columnKey"], mc["columnKey"]],
                                "statisticLabel": f"η² = {eta2:.2f}",
                                "strength": round(min(1.0, eta2), 3),
                                "explanation": f"{cc['finalName']} accounts for {eta2 * 100:.1f}% of variance in {mc['finalName']}; highest average in '{top_g[0]}' ({sum(top_g[1])/len(top_g[1]):,.2f}) vs '{bot_g[0]}' ({sum(bot_g[1])/len(bot_g[1]):,.2f}).",
                            }
                        )

    # 3. Time trends
    for dc in date_cols[:2]:
        for mc in measure_cols[:3]:
            dated_vals: list[tuple[float, float]] = []
            for r in row_reservoir:
                dt = parse_date(r[dc["index"]])
                num_v = parse_number(r[mc["index"]])
                if dt is not None and num_v is not None:
                    dated_vals.append((dt.timestamp(), num_v))
            if len(dated_vals) >= 6:
                dated_vals.sort(key=lambda x: x[0])
                xs = [p[0] for p in dated_vals]
                ys = [p[1] for p in dated_vals]
                r_time = pearson_r(xs, ys)
                if r_time is not None and abs(r_time) >= 0.25:
                    rel_idx += 1
                    q_size = max(1, len(ys) // 4)
                    early_avg = sum(ys[:q_size]) / q_size
                    late_avg = sum(ys[-q_size:]) / q_size
                    pct_chg = ((late_avg - early_avg) / abs(early_avg) * 100) if abs(early_avg) > 1e-9 else 0.0
                    trend_word = "upward" if r_time > 0 else "downward"
                    relationships.append(
                        {
                            "id": f"rel_{rel_idx}",
                            "type": "time_trend",
                            "title": f"{mc['finalName']} {trend_word} trend over {dc['finalName']}",
                            "columns": [dc["columnKey"], mc["columnKey"]],
                            "statisticLabel": f"{pct_chg:+.1f}% shift",
                            "strength": round(abs(r_time), 3),
                            "explanation": f"Across chronological records in {dc['finalName']}, {mc['finalName']} shows a {trend_word} trajectory ({pct_chg:+.1f}% from earliest quartile average to latest).",
                        }
                    )

    # 4. Hierarchies (e.g. country > city, category > subcategory)
    hier_candidates = [p for p in profiles if p["detectedType"] in {"country", "city", "category"} and 2 <= p["uniqueCount"] <= 200]
    for parent in hier_candidates:
        for child in hier_candidates:
            if parent["index"] == child["index"] or child["uniqueCount"] <= parent["uniqueCount"]:
                continue
            child_to_parents: dict[str, set[str]] = defaultdict(set)
            for r in row_reservoir:
                pv = r[parent["index"]].strip()
                cv = r[child["index"]].strip()
                if pv and cv:
                    child_to_parents[cv].add(pv)
            if len(child_to_parents) >= 3:
                single_parent = sum(1 for ps in child_to_parents.values() if len(ps) == 1)
                ratio = single_parent / len(child_to_parents)
                if ratio >= 0.9:
                    rel_idx += 1
                    relationships.append(
                        {
                            "id": f"rel_{rel_idx}",
                            "type": "hierarchy",
                            "title": f"Hierarchy: {parent['finalName']} > {child['finalName']}",
                            "columns": [parent["columnKey"], child["columnKey"]],
                            "statisticLabel": f"{ratio * 100:.0f}% strict nesting",
                            "strength": round(ratio, 3),
                            "explanation": f"{ratio * 100:.0f}% of values in {child['finalName']} map cleanly under a single {parent['finalName']} parent, forming a roll-up hierarchy.",
                        }
                    )

    # 5. Derived columns (A * B ≈ C or A + B ≈ C or A - B ≈ C)
    if len(measure_cols) >= 3:
        for c_idx, target in enumerate(measure_cols[:6]):
            for a_idx in range(len(measure_cols[:6])):
                for b_idx in range(a_idx + 1, len(measure_cols[:6])):
                    if c_idx in (a_idx, b_idx):
                        continue
                    ca, cb = measure_cols[a_idx], measure_cols[b_idx]
                    pairs: list[tuple[float, float, float]] = []
                    for r in row_reservoir[:500]:
                        va = parse_number(r[ca["index"]])
                        vb = parse_number(r[cb["index"]])
                        vc = parse_number(r[target["index"]])
                        if va is not None and vb is not None and vc is not None:
                            pairs.append((va, vb, vc))
                    if len(pairs) < 8:
                        continue
                    prod_ok = sum(1 for a, b, c in pairs if abs(a * b - c) <= max(0.02, 0.02 * abs(c))) / len(pairs)
                    sum_ok = sum(1 for a, b, c in pairs if abs((a + b) - c) <= max(0.02, 0.02 * abs(c))) / len(pairs)
                    diff_ok = sum(1 for a, b, c in pairs if abs((a - b) - c) <= max(0.02, 0.02 * abs(c))) / len(pairs)
                    if prod_ok >= 0.9:
                        rel_idx += 1
                        relationships.append(
                            {
                                "id": f"rel_{rel_idx}",
                                "type": "derived",
                                "title": f"{target['finalName']} ≈ {ca['finalName']} × {cb['finalName']}",
                                "columns": [ca["columnKey"], cb["columnKey"], target["columnKey"]],
                                "statisticLabel": f"{prod_ok * 100:.0f}% exact match",
                                "strength": round(prod_ok, 3),
                                "explanation": f"{target['finalName']} closely equals the product of {ca['finalName']} and {cb['finalName']} across {prod_ok * 100:.0f}% of sampled records.",
                            }
                        )
                    elif sum_ok >= 0.9:
                        rel_idx += 1
                        relationships.append(
                            {
                                "id": f"rel_{rel_idx}",
                                "type": "derived",
                                "title": f"{target['finalName']} ≈ {ca['finalName']} + {cb['finalName']}",
                                "columns": [ca["columnKey"], cb["columnKey"], target["columnKey"]],
                                "statisticLabel": f"{sum_ok * 100:.0f}% exact match",
                                "strength": round(sum_ok, 3),
                                "explanation": f"{target['finalName']} equals the sum of {ca['finalName']} and {cb['finalName']}.",
                            }
                        )
                    elif diff_ok >= 0.9:
                        rel_idx += 1
                        relationships.append(
                            {
                                "id": f"rel_{rel_idx}",
                                "type": "derived",
                                "title": f"{target['finalName']} ≈ {ca['finalName']} − {cb['finalName']}",
                                "columns": [ca["columnKey"], cb["columnKey"], target["columnKey"]],
                                "statisticLabel": f"{diff_ok * 100:.0f}% exact match",
                                "strength": round(diff_ok, 3),
                                "explanation": f"{target['finalName']} equals {ca['finalName']} minus {cb['finalName']}.",
                            }
                        )

    # 6. Likely keys
    for idk in id_cols[:3]:
        rel_idx += 1
        uniq_pct = (idk["uniqueCount"] / max(1, total_rows)) * 100
        relationships.append(
            {
                "id": f"rel_{rel_idx}",
                "type": "likely_key",
                "title": f"Likely primary key: {idk['finalName']}",
                "columns": [idk["columnKey"]],
                "statisticLabel": f"{uniq_pct:.1f}% unique",
                "strength": round(min(1.0, uniq_pct / 100), 3),
                "explanation": f"{idk['finalName']} is {uniq_pct:.1f}% unique across {total_rows:,} rows and serves as a structural identifier (excluded from chart measures).",
            }
        )

    total_cells = total_rows * max(1, num_cols)
    total_missing = sum(missing_counts)
    completeness = round(((total_cells - total_missing) / max(1, total_cells)) * 100, 2)
    dup_penalty = min(15.0, (duplicate_rows / max(1, total_rows)) * 100 * 0.5)
    quality_score = round(max(0.0, min(100.0, completeness - dup_penalty)), 1)

    quality = {
        "totalRows": total_rows,
        "totalColumns": num_cols,
        "duplicateRows": duplicate_rows,
        "missingCells": total_missing,
        "completenessPct": completeness,
        "qualityScore": quality_score,
        "notes": [
            f"{completeness:.1f}% cell completeness across {total_rows:,} rows and {num_cols} columns.",
            f"{duplicate_rows:,} duplicate rows detected." if duplicate_rows > 0 else "Zero duplicate rows detected in scanned records.",
        ],
    }

    relationships.sort(key=lambda x: x["strength"], reverse=True)

    return {
        "profiles": profiles,
        "relationships": relationships[:24],
        "quality": quality,
    }


def main() -> None:
    if len(sys.argv) < 2:
        print(json.dumps({"ok": False, "error": "Missing command"}))
        sys.exit(1)

    command = sys.argv[1]
    if command == "health":
        print(
            json.dumps(
                {
                    "ok": True,
                    "python": sys.version.split()[0],
                    "engine": "python-analytics-worker",
                }
            )
        )
        return

    if command == "profile":
        payload = json.loads(sys.stdin.read())
        result = profile_workspace(
            db_path=payload["dbPath"],
            table_name=payload["tableName"],
            headers=payload["headers"],
        )
        print(json.dumps({"ok": True, **result}))
        return

    print(json.dumps({"ok": False, "error": f"Unknown command: {command}"}))
    sys.exit(1)


if __name__ == "__main__":
    main()
