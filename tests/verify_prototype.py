import json
import math
import os

ROAD_FACTOR = 1.28


def haversine_km(lat1, lon1, lat2, lon2):
    r = 6371.0
    dlat = math.radians(lat2 - lat1)
    dlon = math.radians(lon2 - lon1)
    a = math.sin(dlat / 2) ** 2 + math.cos(math.radians(lat1)) * math.cos(math.radians(lat2)) * math.sin(dlon / 2) ** 2
    return r * 2 * math.atan2(math.sqrt(a), math.sqrt(1 - a)) * ROAD_FACTOR


def optimize_stops(hub, stops):
    rem = list(stops)
    ordered = []
    cur_lat, cur_lon = hub["lat"], hub["lon"]
    while rem:
        best_i = min(range(len(rem)), key=lambda i: haversine_km(cur_lat, cur_lon, rem[i]["dest_lat"], rem[i]["dest_lon"]))
        nxt = rem.pop(best_i)
        ordered.append(nxt)
        cur_lat, cur_lon = nxt["dest_lat"], nxt["dest_lon"]
    return ordered


def verify_pilot(pilot):
    orders = pilot["orders"]
    assert len(orders) == 30, f"Expected 30 orders, got {len(orders)}"
    groups = {}
    for o in orders:
        groups.setdefault((o["target_zone"], o["time_window"]), []).append(o)

    total_single = 0.0
    total_consol = 0.0
    batches = 0

    for _, grp in groups.items():
        grp_sorted = sorted(grp, key=lambda x: -x["weight_kg"])
        bins = []
        for o in grp_sorted:
            placed = False
            for b in bins:
                if b["weight"] + o["weight_kg"] <= pilot["vehicle_max_kg"] + 1e-6:
                    b["items"].append(o)
                    b["weight"] += o["weight_kg"]
                    placed = True
                    break
            if not placed:
                bins.append({"items": [o], "weight": o["weight_kg"]})

        for b in bins:
            batches += 1
            assert b["weight"] <= pilot["vehicle_max_kg"] + 1e-6
            stops = optimize_stops(pilot["hub"], b["items"])
            for s in stops:
                total_single += 2 * haversine_km(pilot["hub"]["lat"], pilot["hub"]["lon"], s["dest_lat"], s["dest_lon"])
            c_km = haversine_km(pilot["hub"]["lat"], pilot["hub"]["lon"], stops[0]["dest_lat"], stops[0]["dest_lon"])
            for i in range(len(stops) - 1):
                c_km += haversine_km(stops[i]["dest_lat"], stops[i]["dest_lon"], stops[i + 1]["dest_lat"], stops[i + 1]["dest_lon"])
            c_km += haversine_km(stops[-1]["dest_lat"], stops[-1]["dest_lon"], pilot["hub"]["lat"], pilot["hub"]["lon"])
            total_consol += c_km

    saved_km = total_single - total_consol
    saved_pct = (saved_km / total_single) * 100
    co2_kg = (saved_km * pilot["co2_g_per_km"]) / 1000.0
    assert saved_pct >= 25.0, f"Expected >=25% savings, got {saved_pct:.1f}%"
    print(f"[{pilot['id']}] Orders=30 | Batches={batches} | Single={total_single:.2f} km | Consol={total_consol:.2f} km | Saved={saved_km:.2f} km ({saved_pct:.1f}%) | CO2={co2_kg:.2f} kg -> PASS")


def main():
    base_dir = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    data_path = os.path.join(base_dir, "data", "synthetic_orders_30.json")
    with open(data_path, "r", encoding="utf-8") as f:
        data = json.load(f)
    verify_pilot(data["pilot_a"])
    verify_pilot(data["pilot_b"])


if __name__ == "__main__":
    main()
