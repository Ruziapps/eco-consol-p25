const ROAD_FACTOR = 1.28;
const ROUTE_COLORS = ["#2e75b6", "#1e7e34", "#8e44ad", "#d35400", "#00897b", "#c2185b", "#5c6bc0", "#795548"];

let allPilotsData = null;
let activePilotId = "pilot_a";
let activeRole = "manager";
let currentOrders = [];
let lastPlan = null;

function haversineKm(lat1, lon1, lat2, lon2) {
  const R = 6371.0;
  const toRad = (deg) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)) * ROAD_FACTOR;
}

function validateOrderInput(order) {
  if (
    typeof order.dest_lat !== "number" ||
    typeof order.dest_lon !== "number" ||
    Number.isNaN(order.dest_lat) ||
    Number.isNaN(order.dest_lon) ||
    order.dest_lat < -90 ||
    order.dest_lat > 90 ||
    order.dest_lon < -180 ||
    order.dest_lon > 180
  ) {
    return { ok: false, status: 400, error: "HTTP 400: Geçersiz enlem/boylam koordinatı." };
  }
  if (typeof order.weight_kg !== "number" || Number.isNaN(order.weight_kg) || order.weight_kg <= 0 || order.weight_kg > 35) {
    return { ok: false, status: 400, error: "HTTP 400: Ağırlık 0 ile 35 kg arasında olmalıdır." };
  }
  return { ok: true, status: 200 };
}

function authorizeAction(role, resourceType, ownerId) {
  if (role === "manager") return { allowed: true, status: 200 };
  if (role === "seller" && resourceType === "order" && (ownerId === "SAT-A1" || ownerId === "SAT-B1")) {
    return { allowed: true, status: 200 };
  }
  if (role === "courier" && resourceType === "route" && (ownerId === "KUR-A1" || ownerId === "KUR-B1")) {
    return { allowed: true, status: 200 };
  }
  return { allowed: false, status: 403, error: "HTTP 403: Bu kaynağa erişim yetkiniz yok (KG-02 rol sınırı)." };
}

function optimizeRouteStops(hub, stops) {
  if (stops.length <= 1) return [...stops];
  const remaining = [...stops];
  const ordered = [];
  let curLat = hub.lat;
  let curLon = hub.lon;

  while (remaining.length > 0) {
    let bestIdx = 0;
    let bestDist = Infinity;
    for (let i = 0; i < remaining.length; i++) {
      const d = haversineKm(curLat, curLon, remaining[i].dest_lat, remaining[i].dest_lon);
      if (d < bestDist) {
        bestDist = d;
        bestIdx = i;
      }
    }
    const next = remaining.splice(bestIdx, 1)[0];
    ordered.push(next);
    curLat = next.dest_lat;
    curLon = next.dest_lon;
  }

  // 2-opt refinement for open-closed tour starting & ending at hub
  const tourDist = (seq) => {
    let total = haversineKm(hub.lat, hub.lon, seq[0].dest_lat, seq[0].dest_lon);
    for (let i = 0; i < seq.length - 1; i++) {
      total += haversineKm(seq[i].dest_lat, seq[i].dest_lon, seq[i + 1].dest_lat, seq[i + 1].dest_lon);
    }
    total += haversineKm(seq[seq.length - 1].dest_lat, seq[seq.length - 1].dest_lon, hub.lat, hub.lon);
    return total;
  };

  let improved = true;
  let bestSeq = ordered;
  let bestTotal = tourDist(bestSeq);
  while (improved && bestSeq.length >= 3) {
    improved = false;
    for (let i = 0; i < bestSeq.length - 1; i++) {
      for (let j = i + 1; j < bestSeq.length; j++) {
        const candidate = [
          ...bestSeq.slice(0, i),
          ...bestSeq.slice(i, j + 1).reverse(),
          ...bestSeq.slice(j + 1),
        ];
        const d = tourDist(candidate);
        if (d + 1e-6 < bestTotal) {
          bestTotal = d;
          bestSeq = candidate;
          improved = true;
        }
      }
    }
  }
  return bestSeq;
}

function consolidateOrders(orders, pilot) {
  const t0 = performance.now();
  const groups = new Map();

  for (const ord of orders) {
    const key = `${ord.target_zone}__${ord.time_window}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(ord);
  }

  const batches = [];
  let batchCounter = 1;
  let courierIdx = 0;

  for (const [, groupOrders] of groups.entries()) {
    // First-fit decreasing by weight within vehicle_max_kg
    const sorted = [...groupOrders].sort((a, b) => b.weight_kg - a.weight_kg);
    const bins = [];

    for (const ord of sorted) {
      let placed = false;
      for (const bin of bins) {
        if (bin.weight + ord.weight_kg <= pilot.vehicle_max_kg + 1e-6) {
          bin.items.push(ord);
          bin.weight += ord.weight_kg;
          placed = true;
          break;
        }
      }
      if (!placed) {
        bins.push({ items: [ord], weight: ord.weight_kg });
      }
    }

    for (const bin of bins) {
      const courier = pilot.couriers[courierIdx % pilot.couriers.length];
      courierIdx++;

      const stops = optimizeRouteStops(pilot.hub, bin.items);
      let singleKm = 0;
      for (const s of stops) {
        singleKm += 2 * haversineKm(pilot.hub.lat, pilot.hub.lon, s.dest_lat, s.dest_lon);
      }

      let consolKm = haversineKm(pilot.hub.lat, pilot.hub.lon, stops[0].dest_lat, stops[0].dest_lon);
      for (let i = 0; i < stops.length - 1; i++) {
        consolKm += haversineKm(stops[i].dest_lat, stops[i].dest_lon, stops[i + 1].dest_lat, stops[i + 1].dest_lon);
      }
      consolKm += haversineKm(stops[stops.length - 1].dest_lat, stops[stops.length - 1].dest_lon, pilot.hub.lat, pilot.hub.lon);

      const savedKm = Math.max(0, singleKm - consolKm);
      const savedPct = singleKm > 0 ? (savedKm / singleKm) * 100 : 0;

      batches.push({
        batch_id: `GRP-${String(batchCounter++).padStart(2, "0")}`,
        zone: stops[0].target_zone,
        time_window: stops[0].time_window,
        courier_id: courier.courier_id,
        courier_name: courier.name,
        total_kg: Number(bin.weight.toFixed(1)),
        max_kg: pilot.vehicle_max_kg,
        stops,
        single_km: Number(singleKm.toFixed(2)),
        consolidated_km: Number(consolKm.toFixed(2)),
        saved_km: Number(savedKm.toFixed(2)),
        saved_pct: Number(savedPct.toFixed(1)),
      });
    }
  }

  const totalSingle = batches.reduce((acc, b) => acc + b.single_km, 0);
  const totalConsol = batches.reduce((acc, b) => acc + b.consolidated_km, 0);
  const totalSaved = Math.max(0, totalSingle - totalConsol);
  const totalSavedPct = totalSingle > 0 ? (totalSaved / totalSingle) * 100 : 0;
  const co2SavedKg = (totalSaved * pilot.co2_g_per_km) / 1000;
  const elapsedMs = Math.max(1, Math.round(performance.now() - t0));

  return {
    pilot_id: pilot.id,
    pilot_name: pilot.name,
    order_count: orders.length,
    batch_count: batches.length,
    batches,
    total_single_km: Number(totalSingle.toFixed(2)),
    total_consolidated_km: Number(totalConsol.toFixed(2)),
    total_saved_km: Number(totalSaved.toFixed(2)),
    total_saved_pct: Number(totalSavedPct.toFixed(1)),
    co2_saved_kg: Number(co2SavedKg.toFixed(2)),
    execution_ms: elapsedMs,
  };
}

function getVisibleData(plan, orders, role) {
  if (role === "manager") {
    return {
      visibleOrders: orders,
      visibleBatches: plan.batches,
      notice: "",
    };
  }
  if (role === "seller") {
    const allowedSeller = activePilotId === "pilot_a" ? "SAT-A1" : "SAT-B1";
    return {
      visibleOrders: orders.filter((o) => o.seller_id === allowedSeller),
      visibleBatches: plan.batches.filter((b) => b.stops.some((s) => s.seller_id === allowedSeller)),
      notice: `Rol Sınırı (KG-02): Yerel Satıcı (${allowedSeller}) yalnızca kendi siparişlerini ve bu siparişlerin yer aldığı grupları görüntüler.`,
    };
  }
  const allowedCourier = activePilotId === "pilot_a" ? "KUR-A1" : "KUR-B1";
  const myBatches = plan.batches.filter((b) => b.courier_id === allowedCourier);
  const myOrderIds = new Set(myBatches.flatMap((b) => b.stops.map((s) => s.order_id)));
  return {
    visibleOrders: orders.filter((o) => myOrderIds.has(o.order_id)),
    visibleBatches: myBatches,
    notice: `Rol Sınırı (KG-02): Kurye (${allowedCourier}) yalnızca kendisine atanan konsolide rotaları görüntüler.`,
  };
}

function renderMap(pilot, batches) {
  const svg = document.getElementById("routeMap");
  const showSingle = document.getElementById("toggleSingleLines").checked;
  const W = 640;
  const H = 360;
  const pad = 34;

  const allPoints = [pilot.hub, ...batches.flatMap((b) => b.stops.map((s) => ({ lat: s.dest_lat, lon: s.dest_lon })))];
  const lats = allPoints.map((p) => p.lat);
  const lons = allPoints.map((p) => p.lon);
  const minLat = Math.min(...lats) - 0.002;
  const maxLat = Math.max(...lats) + 0.002;
  const minLon = Math.min(...lons) - 0.002;
  const maxLon = Math.max(...lons) + 0.002;

  const projX = (lon) => pad + ((lon - minLon) / Math.max(1e-5, maxLon - minLon)) * (W - 2 * pad);
  const projY = (lat) => H - pad - ((lat - minLat) / Math.max(1e-5, maxLat - minLat)) * (H - 2 * pad);

  const hx = projX(pilot.hub.lon);
  const hy = projY(pilot.hub.lat);
  let html = "";

  // Grid lines
  for (let i = 1; i < 5; i++) {
    const gx = (W / 5) * i;
    const gy = (H / 5) * i;
    html += `<line x1="${gx}" y1="0" x2="${gx}" y2="${H}" stroke="#eef2f8" stroke-width="1"/>`;
    html += `<line x1="0" y1="${gy}" x2="${W}" y2="${gy}" stroke="#eef2f8" stroke-width="1"/>`;
  }

  // Single radial trips
  if (showSingle) {
    for (const b of batches) {
      for (const s of b.stops) {
        const sx = projX(s.dest_lon);
        const sy = projY(s.dest_lat);
        html += `<line x1="${hx}" y1="${hy}" x2="${sx}" y2="${sy}" stroke="#d9534f" stroke-opacity="0.35" stroke-width="1.3" stroke-dasharray="4 4"/>`;
      }
    }
  }

  // Consolidated routes
  batches.forEach((b, idx) => {
    const color = ROUTE_COLORS[idx % ROUTE_COLORS.length];
    const pts = [[hx, hy], ...b.stops.map((s) => [projX(s.dest_lon), projY(s.dest_lat)]), [hx, hy]];
    const ptStr = pts.map((p) => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(" ");
    html += `<polyline points="${ptStr}" fill="none" stroke="${color}" stroke-width="2.4" stroke-opacity="0.9"/>`;

    b.stops.forEach((s, sIdx) => {
      const sx = projX(s.dest_lon);
      const sy = projY(s.dest_lat);
      html += `<circle cx="${sx}" cy="${sy}" r="8" fill="${color}" stroke="#fff" stroke-width="1.5"/>`;
      html += `<text x="${sx}" y="${sy + 3.5}" text-anchor="middle" font-size="9" font-weight="bold" fill="#fff">${sIdx + 1}</text>`;
    });
  });

  // Hub marker
  html += `<rect x="${hx - 10}" y="${hy - 10}" width="20" height="20" rx="4" fill="#1f3864" stroke="#fff" stroke-width="2"/>`;
  html += `<text x="${hx}" y="${hy + 22}" text-anchor="middle" font-size="10" font-weight="bold" fill="#1f3864">${pilot.hub.hub_id}</text>`;

  svg.innerHTML = html;
}

function renderZoneBars(batches) {
  const byZone = new Map();
  for (const b of batches) {
    if (!byZone.has(b.zone)) byZone.set(b.zone, { single: 0, consol: 0 });
    const z = byZone.get(b.zone);
    z.single += b.single_km;
    z.consol += b.consolidated_km;
  }

  let maxVal = 1;
  for (const z of byZone.values()) {
    maxVal = Math.max(maxVal, z.single, z.consol);
  }

  const container = document.getElementById("zoneBars");
  let html = "";
  for (const [zone, val] of byZone.entries()) {
    const sPct = Math.min(100, (val.single / maxVal) * 100);
    const cPct = Math.min(100, (val.consol / maxVal) * 100);
    const savePct = val.single > 0 ? (((val.single - val.consol) / val.single) * 100).toFixed(1) : "0.0";
    html += `
      <div class="bar-row">
        <div class="bar-label">
          <strong>${zone}</strong>
          <span>Tekli: ${val.single.toFixed(1)} km → Konsolide: ${val.consol.toFixed(1)} km (<strong>-%${savePct}</strong>)</span>
        </div>
        <div class="bar-track">
          <div class="bar-single" style="width:${sPct}%;"></div>
          <div class="bar-consol" style="width:${cPct}%;"></div>
        </div>
      </div>`;
  }
  container.innerHTML = html || "<p style='color:var(--muted);'>Görüntülenecek bölge verisi yok.</p>";
}

function renderUI() {
  const pilot = allPilotsData[activePilotId];
  lastPlan = consolidateOrders(currentOrders, pilot);
  const { visibleOrders, visibleBatches, notice } = getVisibleData(lastPlan, currentOrders, activeRole);

  document.getElementById("kpiOrders").textContent = visibleOrders.length;
  document.getElementById("kpiBatches").textContent = `${visibleBatches.length} konsolide grup`;
  document.getElementById("kpiSingleKm").textContent = `${lastPlan.total_single_km.toFixed(1)} km`;
  document.getElementById("kpiConsolKm").textContent = `${lastPlan.total_consolidated_km.toFixed(1)} km`;
  document.getElementById("kpiSavedPct").textContent = `%${lastPlan.total_saved_pct.toFixed(1)}`;
  document.getElementById("kpiSavedKm").textContent = `${lastPlan.total_saved_km.toFixed(1)} km tasarruf`;
  document.getElementById("kpiCo2").textContent = `${lastPlan.co2_saved_kg.toFixed(2)} kg`;
  document.getElementById("kpiExecTime").textContent = `Süre: ${lastPlan.execution_ms} ms (KG-01 ≤ 3000 ms)`;

  const roleNotice = document.getElementById("roleNotice");
  if (notice) {
    roleNotice.className = "alert alert-ok show";
    roleNotice.textContent = notice;
  } else {
    roleNotice.className = "alert";
  }

  renderMap(pilot, visibleBatches);
  renderZoneBars(visibleBatches);

  const batchesBody = document.getElementById("batchesBody");
  batchesBody.innerHTML = visibleBatches
    .map(
      (b) => `
    <tr>
      <td><strong>${b.batch_id}</strong></td>
      <td>${b.zone}<br><small style="color:var(--muted);">${b.time_window}</small></td>
      <td>${b.courier_name}</td>
      <td><span class="badge badge-ok">${b.total_kg} / ${b.max_kg} kg</span></td>
      <td>${b.stops.map((s, i) => `${i + 1}. ${s.order_id}`).join(" → ")}</td>
      <td>${b.single_km.toFixed(2)} km</td>
      <td><strong>${b.consolidated_km.toFixed(2)} km</strong></td>
      <td><span class="badge badge-ok">-${b.saved_km.toFixed(2)} km (%${b.saved_pct})</span></td>
    </tr>`
    )
    .join("");

  const ordersBody = document.getElementById("ordersBody");
  ordersBody.innerHTML = visibleOrders
    .map(
      (o) => `
    <tr>
      <td><strong>${o.order_id}</strong></td>
      <td>${o.seller_id} · ${o.seller_name}</td>
      <td>${o.target_zone}</td>
      <td>${o.time_window}</td>
      <td>${o.weight_kg} kg</td>
      <td>${o.dest_lat.toFixed(5)}, ${o.dest_lon.toFixed(5)}</td>
    </tr>`
    )
    .join("");

  const zones = [...new Set(pilot.orders.map((o) => o.target_zone))];
  const inZone = document.getElementById("inZone");
  if (inZone.dataset.pilot !== activePilotId) {
    inZone.innerHTML = zones.map((z) => `<option value="${z}">${z}</option>`).join("");
    inZone.dataset.pilot = activePilotId;
    document.getElementById("inLat").value = pilot.orders[0].dest_lat;
    document.getElementById("inLon").value = pilot.orders[0].dest_lon;
  }
}

function runAcceptanceTests() {
  const pilot = allPilotsData[activePilotId];
  const plan = consolidateOrders(pilot.orders, pilot);
  const noOverCapacity = plan.batches.every((b) => b.total_kg <= b.max_kg + 1e-6);
  const invalidCheck = validateOrderInput({ dest_lat: 120.5, dest_lon: 29.0, weight_kg: 3.0 });
  const roleCheck = authorizeAction("seller", "order", "SAT-A2");

  const results = [
    {
      id: "TV-01",
      req: "FG-01, KG-01",
      desc: "30 sentetik siparişte kapasite aşımı olmadan ≤ 2000 ms gruplama",
      measured: `${plan.order_count} sipariş → ${plan.batch_count} grup, Kapasite aşımı: ${noOverCapacity ? "0" : "VAR"}, Süre: ${plan.execution_ms} ms`,
      pass: plan.order_count === 30 && noOverCapacity && plan.execution_ms <= 2000,
    },
    {
      id: "TV-02",
      req: "FG-02",
      desc: "Tekli vs. konsolide km kıyası ve ≥ %25 mesafe tasarrufu",
      measured: `Tekli: ${plan.total_single_km} km → Konsolide: ${plan.total_consolidated_km} km (Tasarruf: %${plan.total_saved_pct})`,
      pass: plan.total_saved_pct >= 25.0,
    },
    {
      id: "TV-03a",
      req: "FG-03",
      desc: "Geçersiz koordinat (lat=120.5) reddi ve CO₂ hesabı",
      measured: `${invalidCheck.error} | CO₂ tasarrufu: ${plan.co2_saved_kg} kg`,
      pass: !invalidCheck.ok && invalidCheck.status === 400 && plan.co2_saved_kg > 0,
    },
    {
      id: "TV-03b",
      req: "KG-02",
      desc: "Yetkisiz satıcı rolünün başka satıcı siparişine erişimi engellenir",
      measured: roleCheck.error,
      pass: !roleCheck.allowed && roleCheck.status === 403,
    },
  ];

  document.getElementById("testsBody").innerHTML = results
    .map(
      (r) => `
    <tr>
      <td><strong>${r.id}</strong></td>
      <td>${r.req}</td>
      <td>${r.desc}</td>
      <td>${r.measured}</td>
      <td><span class="badge ${r.pass ? "badge-ok" : "badge-err"}">${r.pass ? "GEÇTİ" : "KALDI"}</span></td>
    </tr>`
    )
    .join("");
}

function downloadFile(filename, content, mimeType) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function buildFallbackData() {
  const makeOrders = (prefix, hubLat, hubLon, zones, sellers) => {
    const orders = [];
    for (let i = 1; i <= 30; i++) {
      const z = zones[(i - 1) % zones.length];
      const s = sellers[(i - 1) % sellers.length];
      orders.push({
        order_id: `SIP-${prefix}${String(i).padStart(2, "0")}`,
        seller_id: s.seller_id,
        seller_name: s.name,
        target_zone: z[0],
        time_window: i <= 16 ? "09:00-11:00" : "11:00-13:00",
        weight_kg: Number((2.0 + ((i * 7) % 40) / 10).toFixed(1)),
        dest_lat: Number((z[1] + (((i % 5) - 2) * 0.0014)).toFixed(5)),
        dest_lon: Number((z[2] + (((i % 4) - 1.5) * 0.0018)).toFixed(5)),
      });
    }
    return orders;
  };
  return {
    pilot_a: {
      id: "pilot_a",
      name: "Pilot A · İstanbul – Kadıköy Mikro Dağıtım Merkezi",
      hub: { hub_id: "HUB-IST-01", name: "Kadıköy Mikro Dağıtım Merkezi", lat: 40.9905, lon: 29.0285 },
      co2_g_per_km: 145,
      vehicle_max_kg: 35.0,
      couriers: [
        { courier_id: "KUR-A1", name: "Ahmet K. (E-Moped)", max_kg: 35.0 },
        { courier_id: "KUR-A2", name: "Elif Y. (E-Kargo)", max_kg: 35.0 },
      ],
      orders: makeOrders("A", 40.9905, 29.0285, [["Moda Sahil", 40.981, 29.0235], ["Fenerbahçe", 40.9745, 29.0415], ["Acıbadem", 41.0035, 29.0395], ["Göztepe", 40.98, 29.0595]], [{ seller_id: "SAT-A1", name: "Moda Fırın" }, { seller_id: "SAT-A2", name: "Bahariye Pazar" }]),
    },
    pilot_b: {
      id: "pilot_b",
      name: "Pilot B · Berlin – Kreuzberg EcoHub Ağı",
      hub: { hub_id: "HUB-BER-01", name: "Kreuzberg EcoHub", lat: 52.4985, lon: 13.4185 },
      co2_g_per_km: 120,
      vehicle_max_kg: 30.0,
      couriers: [
        { courier_id: "KUR-B1", name: "Lukas M. (E-Cargo Bike)", max_kg: 30.0 },
        { courier_id: "KUR-B2", name: "Anna S. (E-Cargo Bike)", max_kg: 30.0 },
      ],
      orders: makeOrders("B", 52.4985, 13.4185, [["Bergmannkiez", 52.489, 13.3955], ["Wrangelkiez", 52.5015, 13.4435], ["Oranienplatz", 52.502, 13.415], ["Paul-Lincke-Ufer", 52.4935, 13.431]], [{ seller_id: "SAT-B1", name: "Oranien Bio Markt" }, { seller_id: "SAT-B2", name: "Kotti Backhaus" }]),
    },
  };
}

async function init() {
  try {
    const res = await fetch("data/synthetic_orders_30.json");
    if (!res.ok) throw new Error("Fetch failed");
    allPilotsData = await res.json();
  } catch {
    allPilotsData = buildFallbackData();
  }

  currentOrders = [...allPilotsData[activePilotId].orders];
  renderUI();
  runAcceptanceTests();

  document.getElementById("pilotSelect").addEventListener("change", (e) => {
    activePilotId = e.target.value;
    currentOrders = [...allPilotsData[activePilotId].orders];
    renderUI();
    runAcceptanceTests();
  });

  document.getElementById("roleSelect").addEventListener("change", (e) => {
    activeRole = e.target.value;
    renderUI();
  });

  document.getElementById("runConsolidateBtn").addEventListener("click", renderUI);
  document.getElementById("toggleSingleLines").addEventListener("change", renderUI);
  document.getElementById("runTestsBtn").addEventListener("click", runAcceptanceTests);

  document.getElementById("resetOrdersBtn").addEventListener("click", () => {
    currentOrders = [...allPilotsData[activePilotId].orders];
    document.getElementById("orderAlert").className = "alert";
    renderUI();
  });

  document.getElementById("addOrderForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const alertBox = document.getElementById("orderAlert");
    const newOrder = {
      order_id: `SIP-Y${String(currentOrders.length + 1).padStart(2, "0")}`,
      seller_id: activePilotId === "pilot_a" ? "SAT-A1" : "SAT-B1",
      seller_name: activePilotId === "pilot_a" ? "Moda Fırın & Kahve" : "Oranien Bio Markt",
      target_zone: document.getElementById("inZone").value,
      time_window: document.getElementById("inTime").value,
      weight_kg: parseFloat(document.getElementById("inWeight").value),
      dest_lat: parseFloat(document.getElementById("inLat").value),
      dest_lon: parseFloat(document.getElementById("inLon").value),
    };

    const check = validateOrderInput(newOrder);
    if (!check.ok) {
      alertBox.className = "alert alert-err show";
      alertBox.textContent = check.error;
      return;
    }

    currentOrders.push(newOrder);
    alertBox.className = "alert alert-ok show";
    alertBox.textContent = `${newOrder.order_id} eklendi ve konsolidasyon yeniden hesaplandı.`;
    renderUI();
  });

  document.getElementById("exportJsonBtn").addEventListener("click", () => {
    downloadFile(`eco_consol_${activePilotId}_rapor.json`, JSON.stringify(lastPlan, null, 2), "application/json");
  });

  document.getElementById("exportCsvBtn").addEventListener("click", () => {
    const header = "Grup,Bolge,Zaman,Kurye,Agirlik_kg,Durak_Sayisi,Tekli_km,Konsolide_km,Tasarruf_km,Tasarruf_Yuzde\n";
    const rows = lastPlan.batches
      .map((b) => `${b.batch_id},"${b.zone}",${b.time_window},${b.courier_id},${b.total_kg},${b.stops.length},${b.single_km},${b.consolidated_km},${b.saved_km},${b.saved_pct}`)
      .join("\n");
    downloadFile(`eco_consol_${activePilotId}_rapor.csv`, header + rows, "text/csv;charset=utf-8");
  });

  document.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".tab-btn").forEach((b) => b.classList.remove("active"));
      document.querySelectorAll(".tab-panel").forEach((p) => p.classList.remove("active"));
      btn.classList.add("active");
      document.getElementById(btn.dataset.tab).classList.add("active");
    });
  });
}

init();
