"""Extract one shift from the history CSVs into a new directory for the replay API."""
import argparse
import csv
from pathlib import Path
from tempfile import TemporaryDirectory

COLUMNS = {
    "feed_snapshots": "shift_id driver_id ts driver_zone radius_m order_ids pickup_m",
    "smart_notifications": "shift_id driver_id order_id sent_ts driver_zone price pickup_m wave",
    "orders": "order_id created_ts from_zone to_zone trip_distance_m trip_duration_s passenger_price recommended_price",
}


def extract(source, output, shift):
    referenced = set()
    matched = set()
    events = 0
    for name, columns in COLUMNS.items():
        fields = columns.split()
        with (source / f"{name}.csv").open(encoding="utf-8-sig", newline="") as src, (
            output / f"{name}.csv"
        ).open("w", encoding="utf-8", newline="") as dst:
            rows = csv.DictReader(src)
            missing = set(fields) - set(rows.fieldnames or [])
            if missing:
                raise ValueError(f"{name}: missing columns {sorted(missing)}")
            writer = csv.DictWriter(dst, fields, extrasaction="ignore")
            writer.writeheader()
            for row in rows:
                if name == "orders":
                    if row["order_id"] not in referenced:
                        continue
                    matched.add(row["order_id"])
                else:
                    if row["shift_id"] != shift:
                        continue
                    events += 1
                    ids = row.get("order_ids", row.get("order_id", "")).split(";")
                    referenced.update(value.strip() for value in ids if value.strip())
                writer.writerow(row)
    if not events:
        raise ValueError(f"no events for shift {shift}")
    if referenced - matched:
        raise ValueError(f"missing {len(referenced - matched)} referenced orders")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("shift_id")
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    if args.output.exists():
        parser.error("choose a new output directory")
    with TemporaryDirectory(dir=args.output.parent) as tmp:
        staging = Path(tmp) / "shift"
        staging.mkdir()
        extract(args.source, staging, args.shift_id)
        staging.rename(args.output)


if __name__ == "__main__":
    main()
