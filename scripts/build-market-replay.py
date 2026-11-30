"""Build the historical voice replay and its price guides from the original Drivee CSVs."""
import argparse
import csv
import heapq
import json
import math
from collections import defaultdict
from datetime import datetime, timedelta
from pathlib import Path

LAYOUT = "%Y-%m-%d %H:%M:%S"
TRAIN_END = "2025-12-15 00:00:00"
NEIGHBORS = 80
MIN_COMPARABLES = 25


def rows(data, table):
    with (data / f"{table}.csv").open(encoding="utf-8-sig", newline="") as file:
        yield from csv.DictReader(file)


def parse(value):
    return datetime.strptime(value, LAYOUT)


def previous_slot(at):
    return (at.replace(minute=at.minute // 15 * 15, second=0) -
            timedelta(minutes=15)).strftime(LAYOUT)


def replay_frames(data, shift, start):
    """Seek close to start in the globally time-sorted feed before reading frames."""
    path = data / "feed_snapshots.csv"
    frames = []
    target = start
    with path.open("rb") as stream:
        low, high = 0, path.stat().st_size
        stamp = start.strftime(LAYOUT).encode()
        while high - low > 65536:
            middle = (low + high) // 2
            stream.seek(middle)
            stream.readline()
            fields = stream.readline().split(b",", 3)
            if len(fields) == 4 and fields[2] < stamp:
                low = middle
            else:
                high = middle
        stream.seek(low)
        if low:
            stream.readline()
        else:
            stream.readline()
        for line in stream:
            fields = line.decode().rstrip("\r\n").split(",")
            if fields[0] != shift or fields[2] < target.strftime(LAYOUT):
                continue
            at = parse(fields[2])
            if at >= start + timedelta(minutes=6):
                break
            ids = fields[5].split(";") if fields[5] else []
            pickups = fields[6].split(";") if fields[6] else []
            frames.append((at, fields[3], list(zip(ids, map(int, pickups), strict=True))))
            target = at + timedelta(seconds=30)
            if len(frames) >= 8:
                break
    if len(frames) < 2:
        raise ValueError("Not enough replay snapshots")
    return frames


def log_pressure(orders, drivers):
    return math.log((orders + 1) / (drivers + 1))


def market_state(zone, slot, local, total):
    state = local.get((zone, slot))
    city = total.get(slot)
    if state is None or city is None:
        return None
    orders, drivers = state
    return (orders, drivers, log_pressure(*state), log_pressure(*city))


def quantile(ordered, p):
    i = p * (len(ordered) - 1)
    y, fraction = divmod(i, 1)
    y = int(y)
    return round(ordered[y] + fraction * (ordered[min(y + 1, len(ordered) - 1)] - ordered[y]))


def price_guide(order, pickup, at, local, total, by_hour):
    _, origin, dest, km, duration, _, _ = order
    slot = previous_slot(at)
    context = market_state(origin, slot, local, total)
    if context is None:
        return None
    orders, drivers, local_pressure, overall_pressure = context
    minute = at.hour * 60 + at.minute

    def candidates():
        for offset in range(-3, 4):
            for km_, sec_, pickup_, minute_, origin_, dest_, local_, overall_, fare in by_hour[(at.hour + offset) % 24]:
                dt = abs(minute - minute_)
                dt = min(dt, 1440 - dt)
                if dt > 180:
                    continue
                distance_gap = abs(math.log((km + 0.5) / (km_ + 0.5)))
                duration_gap = abs(math.log((duration + 60) / (sec_ + 60)))
                pickup_gap = abs(math.log((pickup + .5) / (pickup_ + .5)))
                if distance_gap > .55 or duration_gap > .55 or pickup_gap > .85:
                    continue
                score = (2*distance_gap + 2*duration_gap + pickup_gap + dt/180 +
                         .85*(origin != origin_) + .3*(dest != dest_) +
                         .65*abs(local_pressure - local_) + .35*abs(overall_pressure - overall_))
                yield (score, fare)

    closest = heapq.nsmallest(NEIGHBORS, candidates())
    if len(closest) < MIN_COMPARABLES:
        return dict(orders=orders, drivers=drivers, slot=slot)
    fares = sorted(fare for _, fare in closest)
    return dict(low=quantile(fares, .25), typical=quantile(fares, .5), high=quantile(fares, .75),
                sample=len(fares), orders=orders, drivers=drivers, slot=slot)


def build(data, shift, start):
    frames = replay_frames(data, shift, start)
    replay_ids = {order_id for _, _, orders in frames for order_id, _ in orders}
    training_bids = {}
    for r in rows(data, "bids"):
        if (r["outcome"] == "done" and r["done_ts"] and r["done_ts"] < TRAIN_END and
                r["pickup_m"] and r["bid_price"]):
            training_bids[r["order_id"]] = (int(r["pickup_m"])/1000, int(r["bid_price"]))
    local = {}
    total = defaultdict(lambda: [0, 0])
    for r in rows(data, "zone_demand"):
        orders, drivers = int(r["orders"]), int(r["drivers_in_feed"])
        slot = r["slot_start"]
        local[r["zone"], slot] = (orders, drivers)
        total[slot][0] += orders
        total[slot][1] += drivers
    found = {}
    by_hour = defaultdict(list)
    for r in rows(data, "orders"):
        order_id = r["order_id"]
        bid = training_bids.get(order_id)
        if bid is None and order_id not in replay_ids:
            continue
        duration, km = int(r["trip_duration_s"]), int(r["trip_distance_m"])/1000
        if duration <= 0 or km <= 0:
            continue
        at = parse(r["created_ts"])
        origin, dest = r["from_zone"], r["to_zone"]
        if order_id in replay_ids:
            found[order_id] = (at, origin, dest, km, duration, int(r["passenger_price"]), order_id)
        if bid is not None and r["status"] == "done" and r["final_price"] and int(r["final_price"]) == bid[1]:
            state = market_state(origin, previous_slot(at), local, total)
            if state is not None and bid[0] >= 0 and bid[1] > 0:
                by_hour[at.hour].append((km, duration, bid[0], at.hour*60 + at.minute, origin, dest,
                                         state[2], state[3], bid[1]))
    result = []
    for at, zone, candidates in frames:
        offers = []
        for order_id, pickup_m in candidates:
            order = found.get(order_id)
            if order is None or order[0] > at or pickup_m < 0 or order[5] <= 0:
                continue
            _, origin, dest, km, sec, price, _ = order
            pickup_km = pickup_m / 1000
            offers.append(dict(
                id=order_id, fromZone=origin, toZone=dest, price=price,
                pickupKm=pickup_km, pickupMin=round(pickup_km/25*60, 2),
                tripKm=km, tripMin=round(sec/60, 2),
                market=price_guide(order, pickup_km, at, local, total, by_hour)))
        result.append(dict(at=round((at-frames[0][0]).total_seconds()), timestamp=at.strftime(LAYOUT), driverZone=zone, orders=offers))
    return result, sum(map(len, by_hour.values()))


def main():
    repo = Path(__file__).resolve().parents[1]
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data", type=Path, default=repo.parent / "drivee_case_data" / "data")
    parser.add_argument("--shift", default="38378")
    parser.add_argument("--start", default="2025-12-18 15:00:00")
    args = parser.parse_args()
    start = parse(args.start)
    if args.start < TRAIN_END:
        parser.error("Replay must follow the market training window")
    frames, n = build(args.data, args.shift, start)
    path = repo / "frontend/src/voice/marketReplay.generated.ts"
    with path.open("w", encoding="utf-8") as file:
        file.write("// Generated by scripts/build-market-replay.py from the Drivee case data.\n")
        file.write("import type { MarketReplayFrame } from './market'\n\n")
        file.write("export const marketReplay: MarketReplayFrame[] = [\n")
        for frame in frames:
            file.write(f"  {{ at: {frame['at']}, timestamp: '{frame['timestamp']}', driverZone: '{frame['driverZone']}', orders: [\n")
            for offer in frame["orders"]:
                file.write("    " + json.dumps(offer, ensure_ascii=False) + ",\n")
            file.write("  ] },\n")
        file.write("]\n")
    offers = [offer for frame in frames for offer in frame["orders"]]
    supported = sum("sample" in (o["market"] or {}) for o in offers)
    below = sum(o["price"] < (o["market"] or {}).get("low", 0) for o in offers)
    print(f"{n} training trips, {len(frames)} snapshots, {len(offers)} offers, {supported} supported, {below} below market")


if __name__ == "__main__":
    main()
