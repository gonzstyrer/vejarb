// vejarb — Frontend app (virker både via server.js og direkte på GitHub Pages)

const GEMINI_KEY_STORAGE = 'vejarb_gemini_key';
const PDFJS_CDN = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/4.4.168/pdf.min.mjs';
const PDFJS_WORKER = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/4.4.168/pdf.worker.min.mjs';

const $ = (id) => document.getElementById(id);

const state = {
  lat: 56.691532,
  lon: 9.920588,
  drawMode: null, // 'closure' | 'detour' | null
  closurePts: [],
  extraClosureSegments: [],
  detourPts: [],
  hasServerApi: false,
  hasServerGeminiKey: false,
  lastResult: null,
  imageBase64: null,
  imageMime: null,
  previewDataUrl: null,
  pdfPage: null,
  cropBase64: null,
  cropMime: null,
  autoCropBase64: null,
  autoCropMime: null,
  extractedText: '',
  fileName: '',
  currentAddress: '',
  pdfCoords: null,
  aiInfo: null,
};

// Leaflet map setup
const map = L.map('map').setView([state.lat, state.lon], 15);
L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
  maxZoom: 19,
  attribution: '&copy; OpenStreetMap',
}).addTo(map);

const closurePane = map.createPane('closurePane');
closurePane.style.zIndex = '460';

const layerCenter = L.layerGroup().addTo(map);
const layerDraw = L.layerGroup().addTo(map);
const layerStops = L.layerGroup().addTo(map);
const layerRoutes = L.layerGroup().addTo(map);
const layerRouteHighlight = L.layerGroup().addTo(map);

let centerMarker = null;

function setCenter(lat, lon, pan = true) {
  state.lat = Number(lat);
  state.lon = Number(lon);
  const coordsEl = $('coords-input');
  if (coordsEl) coordsEl.value = `${state.lat.toFixed(6)}, ${state.lon.toFixed(6)}`;
  layerCenter.clearLayers();
  centerMarker = L.marker([state.lat, state.lon], { draggable: true })
    .addTo(layerCenter)
    .bindPopup('Vejarbejde lokation (kan trækkes)');
  centerMarker.on('dragend', () => {
    const pos = centerMarker.getLatLng();
    state.lat = Number(pos.lat.toFixed(6));
    state.lon = Number(pos.lng.toFixed(6));
    if (coordsEl) coordsEl.value = `${state.lat.toFixed(6)}, ${state.lon.toFixed(6)}`;
  });
  if (pan) map.setView([state.lat, state.lon], Math.max(map.getZoom(), 15));
}

function getAllClosureSegments() {
  const segs = [];
  if (state.closurePts.length >= 2) segs.push(state.closurePts);
  for (const extra of state.extraClosureSegments || []) {
    if (Array.isArray(extra) && extra.length >= 2) segs.push(extra);
  }
  return segs;
}

function redrawUserLines() {
  layerDraw.clearLayers();

  const drawSegmentWithHandles = (getSeg, setSeg, isPrimary) => {
    const seg = getSeg();
    if (!seg || !seg.length) return;
    let polyHalo = null;
    let polyBase = null;
    let polyStripe = null;
    if (seg.length > 1) {
      polyHalo = L.polyline(seg, {
        pane: 'closurePane',
        color: '#7f1d1d',
        weight: 10,
        opacity: 0.9,
        interactive: false,
      }).addTo(layerDraw);
      polyBase = L.polyline(seg, {
        pane: 'closurePane',
        color: '#ffffff',
        weight: 6.5,
        opacity: 1,
        interactive: false,
      }).addTo(layerDraw);
      polyStripe = L.polyline(seg, {
        pane: 'closurePane',
        color: '#dc2626',
        weight: 6.5,
        dashArray: '10 8',
        lineCap: 'butt',
        opacity: 1,
        interactive: false,
      }).addTo(layerDraw);
    }
    const handleIndices = seg.length <= 2 ? seg.map((_, i) => i) : [0, seg.length - 1];
    handleIndices.forEach((origIdx) => {
      let curIdx = origIdx;
      const pt = seg[origIdx];
      const handle = L.marker(pt, {
        draggable: true,
        icon: L.divIcon({
          className: 'closure-handle-wrap',
          html: '<span class="closure-handle"></span>',
          iconSize: [14, 14],
          iconAnchor: [7, 7],
        }),
      })
        .addTo(layerDraw)
        .bindTooltip(
          origIdx === 0 ? 'Spærring start (træk for at flytte)' : 'Spærring slut (træk for at flytte)',
          { direction: 'top', offset: [0, -8] }
        );
      handle.on('drag', () => {
        const p = handle.getLatLng();
        const moved = [Number(p.lat.toFixed(6)), Number(p.lng.toFixed(6))];
        let cur = getSeg();
        if (cur.length > 2) {
          const other = cur[curIdx === 0 ? cur.length - 1 : 0];
          cur = curIdx === 0 ? [moved, other] : [other, moved];
          curIdx = curIdx === 0 ? 0 : 1;
        } else {
          cur = [...cur];
          cur[curIdx] = moved;
        }
        setSeg(cur);
        if (polyHalo) polyHalo.setLatLngs(cur);
        if (polyBase) polyBase.setLatLngs(cur);
        if (polyStripe) polyStripe.setLatLngs(cur);
      });
      handle.on('dragend', () => {
        if (!isPrimary) return;
        const cur = getSeg();
        const mid = cur[Math.floor(cur.length / 2)];
        if (mid) setCenter(mid[0], mid[1], false);
      });
    });
  };

  drawSegmentWithHandles(
    () => state.closurePts,
    (v) => { state.closurePts = v; },
    true
  );
  (state.extraClosureSegments || []).forEach((_, segIdx) => {
    drawSegmentWithHandles(
      () => state.extraClosureSegments[segIdx],
      (v) => { state.extraClosureSegments[segIdx] = v; },
      false
    );
  });

  if (state.detourPts.length === 1) {
    L.circleMarker(state.detourPts[0], { radius: 6, color: '#d97706', fillOpacity: 0.9 }).addTo(layerDraw);
  } else if (state.detourPts.length > 1) {
    L.polyline(state.detourPts, { color: '#d97706', weight: 5, dashArray: '8 6', opacity: 0.9 }).addTo(layerDraw);
  }
}

function setDrawMode(mode) {
  state.drawMode = state.drawMode === mode ? null : mode;
  $('btn-draw-closure').classList.toggle('active', state.drawMode === 'closure');
  $('btn-draw-detour').classList.toggle('active', state.drawMode === 'detour');
  map.getContainer().style.cursor = state.drawMode ? 'crosshair' : '';
}

map.on('click', (e) => {
  if (!state.drawMode) return;
  const pt = [Number(e.latlng.lat.toFixed(6)), Number(e.latlng.lng.toFixed(6))];
  if (state.drawMode === 'closure') {
    state.closurePts.push(pt);
    if (state.closurePts.length === 1) setCenter(pt[0], pt[1], false);
  } else if (state.drawMode === 'detour') {
    state.detourPts.push(pt);
  }
  redrawUserLines();
});

map.on('dblclick', (e) => {
  if (state.drawMode) {
    L.DomEvent.stopPropagation(e);
    setDrawMode(null);
  }
});

$('btn-draw-closure').addEventListener('click', () => setDrawMode('closure'));
$('btn-draw-detour').addEventListener('click', () => setDrawMode('detour'));
$('btn-clear-draw').addEventListener('click', () => {
  state.closurePts = [];
  state.extraClosureSegments = [];
  state.detourPts = [];
  setDrawMode(null);
  redrawUserLines();
});

// Parse manual coordinate input (if present)
$('coords-input')?.addEventListener('change', () => {
  const m = $('coords-input').value.match(/(-?\d+[.,]\d+)\s*[,;\s]\s*(-?\d+[.,]\d+)/);
  if (m) {
    const lat = parseFloat(m[1].replace(',', '.'));
    const lon = parseFloat(m[2].replace(',', '.'));
    if (Number.isFinite(lat) && Number.isFinite(lon)) {
      setCenter(lat, lon, true);
    }
  }
});

async function geocodeAddressPhoton(query, anchorPt = null) {
  const q = (query || '').trim();
  if (!q) return null;
  const mainPart = q.split(',')[0].trim();
  const wantedStreet = normStreetName(mainPart.replace(/\s+\d+[a-z]?$/i, ''));
  const placeOnlyTypes = /^(city|town|village|hamlet|county|district|state|country|locality)$/i;
  try {
    const bias = anchorPt ? `&lat=${anchorPt.lat.toFixed(4)}&lon=${anchorPt.lon.toFixed(4)}` : '';
    const res = await fetch(
      `https://photon.komoot.io/api/?limit=6${bias}&q=${encodeURIComponent(q)}`
    );
    if (!res.ok) return null;
    const data = await res.json();
    const feat = (data.features || []).find((f) => {
      const [lon, lat] = f.geometry?.coordinates || [];
      if (!(lat >= 54.4 && lat <= 58.0 && lon >= 7.5 && lon <= 15.5)) return false;
      const p = f.properties || {};
      if (wantedStreet) {
        if (placeOnlyTypes.test(p.type || '') && !p.street) return false;
        const candName = normStreetName(p.street || p.name || '');
        if (!candName || (!candName.includes(wantedStreet) && !wantedStreet.includes(candName))) return false;
      }
      return true;
    });
    if (feat) {
      const [lon, lat] = feat.geometry.coordinates;
      const p = feat.properties || {};
      const label = [p.name || p.street, p.housenumber, p.postcode, p.city || p.town || p.village]
        .filter(Boolean)
        .join(' ') || q;
      return { lat, lon, label };
    }
  } catch {}
  return null;
}

async function geocodeAddressNominatim(query, anchorPt = null) {
  const q = (query || '').trim();
  if (!q) return null;
  const fetchItems = async (searchQ, near = null) => {
    try {
      const vb = near
        ? `&bounded=1&viewbox=${(near.lon - 0.08).toFixed(4)},${(near.lat + 0.05).toFixed(4)},${(near.lon + 0.08).toFixed(4)},${(near.lat - 0.05).toFixed(4)}`
        : '';
      const res = await fetch(
        `https://nominatim.openstreetmap.org/search?format=json&countrycodes=dk&addressdetails=1&limit=5${vb}&q=${encodeURIComponent(searchQ)}`,
        { headers: { accept: 'application/json' } }
      );
      if (!res.ok) return [];
      return (await res.json()).filter(
        (it) => Number.isFinite(Number(it.lat)) && Number.isFinite(Number(it.lon))
      );
    } catch {
      return [];
    }
  };

  let items = await fetchItems(q, null);
  const mainPart = q.split(',')[0].trim();
  if (!items.length && anchorPt && mainPart) {
    items = await fetchItems(mainPart, anchorPt);
  }
  if (!items.length) return null;

  const hnMatch = mainPart.match(/\s(\d+[a-z]?)$/i);
  let chosen = items[0];
  if (hnMatch) {
    const wantedHn = hnMatch[1].toLowerCase();
    const exactHn = items.find((it) => String(it.address?.house_number || '').toLowerCase() === wantedHn);
    if (exactHn) {
      chosen = exactHn;
    } else if (anchorPt) {
      chosen = [...items].sort(
        (a, b) =>
          distMeters({ lat: Number(a.lat), lon: Number(a.lon) }, anchorPt) -
          distMeters({ lat: Number(b.lat), lon: Number(b.lon) }, anchorPt)
      )[0];
    }
  } else if (anchorPt) {
    chosen = [...items].sort(
      (a, b) =>
        distMeters({ lat: Number(a.lat), lon: Number(a.lon) }, anchorPt) -
        distMeters({ lat: Number(b.lat), lon: Number(b.lon) }, anchorPt)
    )[0];
  }

  return {
    lat: Number(chosen.lat),
    lon: Number(chosen.lon),
    label: chosen.display_name || q,
  };
}

const roadSegCache = new Map();

async function fetchPhotonRoadPoints(query, nearPt = null) {
  try {
    const bias = nearPt ? `&lat=${nearPt.lat.toFixed(4)}&lon=${nearPt.lon.toFixed(4)}` : '';
    const res = await fetch(`https://photon.komoot.io/api/?limit=12${bias}&q=${encodeURIComponent(query)}`);
    if (!res.ok) return [];
    const data = await res.json();
    const wanted = normStreetName(query.split(',')[0]);
    const pts = [];
    for (const f of data.features || []) {
      const [lon, lat] = f.geometry?.coordinates || [];
      if (!(lat >= 54.4 && lat <= 58.0 && lon >= 7.5 && lon <= 15.5)) continue;
      const pProps = f.properties || {};
      const candName = normStreetName(pProps.name || pProps.street || '');
      if (wanted && candName && !candName.includes(wanted) && !wanted.includes(candName)) continue;
      const p = [lat, lon];
      pts.push([p, p]);
    }
    return pts;
  } catch {
    return [];
  }
}

async function fetchNominatimRoadSegments(query, nearPt = null) {
  const vb = nearPt
    ? `&bounded=1&viewbox=${(nearPt.lon - 0.15).toFixed(4)},${(nearPt.lat + 0.1).toFixed(4)},${(nearPt.lon + 0.15).toFixed(4)},${(nearPt.lat - 0.1).toFixed(4)}`
    : '';
  const cacheKey = `${query.toLowerCase().trim()}${vb}`;
  if (roadSegCache.has(cacheKey)) return roadSegCache.get(cacheKey);
  try {
    const res = await fetch(
      `https://nominatim.openstreetmap.org/search?format=json&countrycodes=dk&polygon_geojson=1&limit=40${vb}&q=${encodeURIComponent(query)}`,
      { headers: { accept: 'application/json' } }
    );
    if (res.ok) {
      const items = await res.json();
      const highways = items.filter((it) => it.class === 'highway');
      const drivable = highways.filter(
        (it) => !/^(footway|cycleway|path|steps|service|pedestrian|track|bus_stop|crossing)$/i.test(it.type || '')
      );
      const source = drivable.length ? drivable : highways.length ? highways : items;
      const segs = [];
      const addLine = (coords) => {
        if (!Array.isArray(coords) || coords.length < 2) return;
        for (let i = 0; i < coords.length - 1; i++) {
          const a = coords[i];
          const b = coords[i + 1];
          if (typeof a?.[0] === 'number' && typeof b?.[0] === 'number') {
            segs.push([[a[1], a[0]], [b[1], b[0]]]);
          }
        }
      };
      source.forEach((it) => {
        const g = it.geojson;
        if (g?.type === 'LineString') addLine(g.coordinates);
        else if (g?.type === 'MultiLineString') (g.coordinates || []).forEach(addLine);
        else if (g?.type === 'Polygon') (g.coordinates || []).forEach(addLine);
        else if (Number.isFinite(Number(it.lat)) && Number.isFinite(Number(it.lon))) {
          const p = [Number(it.lat), Number(it.lon)];
          segs.push([p, p]);
        }
      });
      if (segs.length) {
        if (!highways.length) segs._nonHighway = true;
        roadSegCache.set(cacheKey, segs);
        return segs;
      }
    }
  } catch {}
  const photonSegs = await fetchPhotonRoadPoints(query, nearPt);
  if (photonSegs.length) roadSegCache.set(cacheKey, photonSegs);
  return photonSegs;
}

function closestPointOnSegs(a1, a2, b1, b2, cosLat) {
  const toXY = (p) => [p[1] * 111320 * cosLat, p[0] * 111320];
  const fromXY = (x, y) => [y / 111320, x / (111320 * cosLat)];
  const [ax1, ay1] = toXY(a1);
  const [ax2, ay2] = toXY(a2);
  const [bx1, by1] = toXY(b1);
  const [bx2, by2] = toXY(b2);

  // Check exact segment intersection first
  const dax = ax2 - ax1, day = ay2 - ay1;
  const dbx = bx2 - bx1, dby = by2 - by1;
  const denom = dax * dby - day * dbx;
  if (Math.abs(denom) > 1e-9) {
    const t = ((bx1 - ax1) * dby - (by1 - ay1) * dbx) / denom;
    const u = ((bx1 - ax1) * day - (by1 - ay1) * dax) / denom;
    if (t >= 0 && t <= 1 && u >= 0 && u <= 1) {
      const [lat, lon] = fromXY(ax1 + t * dax, ay1 + t * day);
      return { lat, lon, dist2: 0 };
    }
  }

  // Otherwise check closest projection of each endpoint onto the other segment
  const proj = (px, py, s1x, s1y, s2x, s2y) => {
    const dx = s2x - s1x, dy = s2y - s1y;
    const l2 = dx * dx + dy * dy;
    const t = l2 > 0 ? Math.max(0, Math.min(1, ((px - s1x) * dx + (py - s1y) * dy) / l2)) : 0;
    const qx = s1x + t * dx, qy = s1y + t * dy;
    return { x: qx, y: qy, dist2: (px - qx) ** 2 + (py - qy) ** 2 };
  };
  const candidates = [
    { ...proj(ax1, ay1, bx1, by1, bx2, by2), ax: ax1, ay: ay1 },
    { ...proj(ax2, ay2, bx1, by1, bx2, by2), ax: ax2, ay: ay2 },
    (() => { const r = proj(bx1, by1, ax1, ay1, ax2, ay2); return { ...r, ax: r.x, ay: r.y }; })(),
    (() => { const r = proj(bx2, by2, ax1, ay1, ax2, ay2); return { ...r, ax: r.x, ay: r.y }; })(),
  ];
  candidates.sort((c1, c2) => c1.dist2 - c2.dist2);
  const best = candidates[0];
  const [lat, lon] = fromXY(best.ax, best.ay);
  return { lat, lon, dist2: best.dist2 };
}

function normStreetName(s) {
  return (s || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9æøå]/g, '');
}

function distMeters(a, b) {
  const cos = Math.cos(((a.lat + b.lat) * Math.PI) / 360);
  return Math.hypot((a.lat - b.lat) * 111320, (a.lon - b.lon) * 111320 * cos);
}

async function findIntersectionViaOSRM(roadA, roadB, segsA, segsB, anchorPt = null) {
  const samplePts = (segs) => {
    const out = [];
    for (const [p1, p2] of segs) {
      const mid = { lat: (p1[0] + p2[0]) / 2, lon: (p1[1] + p2[1]) / 2 };
      if (!out.some((o) => distMeters(o, mid) < 60)) out.push(mid);
    }
    return out.slice(0, 12);
  };
  const ptsA = samplePts(segsA);
  const ptsB = samplePts(segsB);
  if (!ptsA.length || !ptsB.length) return null;

  let bestPair = null;
  let bestScore = Infinity;
  for (const a of ptsA) {
    for (const b of ptsB) {
      const dAB = distMeters(a, b);
      const dAnchor = anchorPt ? (distMeters(a, anchorPt) + distMeters(b, anchorPt)) * 0.35 : 0;
      const score = dAB + dAnchor;
      if (score < bestScore) {
        bestScore = score;
        bestPair = [a, b];
      }
    }
  }
  if (!bestPair) return null;

  const targetA = normStreetName(roadA);
  const targetB = normStreetName(roadB);
  const matches = (name, target) => {
    const n = normStreetName(name);
    return Boolean(n && target && (n === target || n.includes(target) || target.includes(n)));
  };

  const pairsToTry = [];
  if (anchorPt) {
    const nearB = [...ptsB].sort((p1, p2) => distMeters(p1, anchorPt) - distMeters(p2, anchorPt)).slice(0, 2);
    for (const b of nearB) {
      pairsToTry.push([anchorPt, b], [b, anchorPt]);
    }
  }
  pairsToTry.push([bestPair[0], bestPair[1]], [bestPair[1], bestPair[0]]);

  let bestHit = null;
  let bestBridgeHit = null;
  for (const [p1, p2] of pairsToTry) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      const url = `https://router.project-osrm.org/route/v1/driving/${p1.lon.toFixed(6)},${p1.lat.toFixed(6)};${p2.lon.toFixed(6)},${p2.lat.toFixed(6)}?overview=false&steps=true`;
      const res = await fetch(url, { signal: controller.signal });
      clearTimeout(timer);
      if (!res.ok) continue;
      const data = await res.json();
      const steps = data.routes?.[0]?.legs?.[0]?.steps || [];
      for (let i = 1; i < steps.length; i++) {
        const prev = steps[i - 1];
        const curr = steps[i];
        let hitLoc = null;
        if (
          (matches(prev.name, targetA) && matches(curr.name, targetB)) ||
          (matches(prev.name, targetB) && matches(curr.name, targetA))
        ) {
          hitLoc = curr.maneuver?.location;
        } else if (
          i >= 2 &&
          !prev.name &&
          prev.distance < 40 &&
          ((matches(steps[i - 2].name, targetA) && matches(curr.name, targetB)) ||
            (matches(steps[i - 2].name, targetB) && matches(curr.name, targetA)))
        ) {
          hitLoc = curr.maneuver?.location;
        }
        if (Array.isArray(hitLoc) && hitLoc.length === 2) {
          const cand = { lat: hitLoc[1], lon: hitLoc[0] };
          if (!anchorPt) return cand;
          if (!bestHit || distMeters(cand, anchorPt) < distMeters(bestHit, anchorPt)) {
            bestHit = cand;
          }
          break;
        }
        // Fallback for renamed through-road (e.g. Søndergade -> Tårsvej -> Vaskerivej):
        // pick the exact junction where side-road roadB meets the connecting road
        if (!bestHit && i >= 2 && prev.distance < 350) {
          let bridgeLoc = null;
          if (matches(steps[i - 2].name, targetA) && matches(curr.name, targetB)) {
            bridgeLoc = curr.maneuver?.location;
          } else if (matches(steps[i - 2].name, targetB) && matches(curr.name, targetA)) {
            bridgeLoc = prev.maneuver?.location;
          }
          if (Array.isArray(bridgeLoc) && bridgeLoc.length === 2) {
            const cand = { lat: bridgeLoc[1], lon: bridgeLoc[0] };
            if (!bestBridgeHit || (anchorPt && distMeters(cand, anchorPt) < distMeters(bestBridgeHit, anchorPt))) {
              bestBridgeHit = cand;
            }
          }
        }
      }
      if (bestHit && anchorPt && distMeters(bestHit, anchorPt) < 250) return bestHit;
    } catch {}
  }
  return bestHit || bestBridgeHit;
}

async function geocodeIntersectionOSM(roadA, roadB, cityHint = '', anchorPt = null) {
  const qA = cityHint ? `${roadA}, ${cityHint}` : `${roadA}, Danmark`;
  const qB = cityHint ? `${roadB}, ${cityHint}` : `${roadB}, Danmark`;
  let segsA = anchorPt ? await fetchNominatimRoadSegments(roadA, anchorPt) : [];
  if (!segsA.length) segsA = await fetchNominatimRoadSegments(qA);
  if (!segsA.length && anchorPt) segsA = await fetchNominatimRoadSegments(roadA, anchorPt);
  if (!segsA.length) return null;
  const refA = anchorPt || { lat: segsA[0][0][0], lon: segsA[0][0][1] };
  const nearRefA = (segs) => {
    const filtered = segs.filter(([p1]) => distMeters({ lat: p1[0], lon: p1[1] }, refA) < 12000);
    if (segs._nonHighway) filtered._nonHighway = true;
    return filtered;
  };
  segsA = nearRefA(segsA);
  if (!segsA.length) return null;
  let segsB = anchorPt ? nearRefA(await fetchNominatimRoadSegments(roadB, anchorPt)) : [];
  if (!segsB.length) segsB = nearRefA(await fetchNominatimRoadSegments(qB));

  // If roadB crosses a postal code border (e.g. 9490 Pandrup -> 9492 Blokhus), search inside bounded viewbox around roadA
  if (!segsB.length && cityHint) {
    segsB = nearRefA(await fetchNominatimRoadSegments(roadB, refA));
  }
  let usedPlaceFallback = Boolean(segsB._nonHighway);
  if (!segsB.length) {
    const strippedB = roadB.replace(/(?:vej|gade|all[eé]|stræde|stien|vænget)$/i, '').trim();
    if (strippedB && strippedB.length >= 3 && strippedB !== roadB) {
      const qPlace = cityHint ? `${strippedB}, ${cityHint}` : `${strippedB}, Danmark`;
      segsB = nearRefA(await fetchNominatimRoadSegments(qPlace));
      if (!segsB.length && cityHint) {
        segsB = nearRefA(await fetchNominatimRoadSegments(strippedB, refA));
      }
      if (segsB.length) usedPlaceFallback = true;
    }
  }
  if (!segsB.length) return null;

  if (!usedPlaceFallback) {
    const osrmHit = await findIntersectionViaOSRM(roadA, roadB, segsA, segsB, anchorPt);
    if (osrmHit) {
      return {
        lat: osrmHit.lat,
        lon: osrmHit.lon,
        label: `${roadA} & ${roadB}${cityHint ? `, ${cityHint}` : ''}`,
      };
    }
  }

  let best = null;
  const cosLat = Math.cos((segsA[0][0][0] * Math.PI) / 180);
  for (const [a1, a2] of segsA) {
    for (const [b1, b2] of segsB) {
      const hit = closestPointOnSegs(a1, a2, b1, b2, cosLat);
      if (!best || hit.dist2 < best.dist2) {
        best = hit;
        if (best.dist2 === 0) break;
      }
    }
    if (best && best.dist2 === 0) break;
  }
  const maxDist = usedPlaceFallback ? 2500 : 1000;
  if (!best || best.dist2 > maxDist * maxDist) return null;
  return {
    lat: best.lat,
    lon: best.lon,
    label: `${roadA} & ${roadB}${cityHint ? `, ${cityHint}` : ''}`,
  };
}

function orderPointsEndToEnd(pts) {
  if (pts.length <= 2) return pts;
  let maxD = -1;
  let iA = 0;
  let iB = 1;
  for (let i = 0; i < pts.length; i++) {
    for (let j = i + 1; j < pts.length; j++) {
      const d = distMeters(pts[i], pts[j]);
      if (d > maxD) {
        maxD = d;
        iA = i;
        iB = j;
      }
    }
  }
  const pA = pts[iA];
  const pB = pts[iB];
  const cos = Math.cos(((pA.lat + pB.lat) * Math.PI) / 360);
  const dx = (pB.lon - pA.lon) * cos;
  const dy = pB.lat - pA.lat;
  return [...pts].sort((u, v) => {
    const tu = (u.lon - pA.lon) * cos * dx + (u.lat - pA.lat) * dy;
    const tv = (v.lon - pA.lon) * cos * dx + (v.lat - pA.lat) * dy;
    return tu - tv;
  });
}

async function snapClosureLineToRoad(o45Points, maxDirectDist = 3000) {
  const fallback = o45Points.map((p) => [Number(p.lat.toFixed(6)), Number(p.lon.toFixed(6))]);
  if (o45Points.length < 2) return fallback;
  const pStart = o45Points[0];
  const pEnd = o45Points[o45Points.length - 1];
  const directDist = distMeters(pStart, pEnd);
  if (directDist < 5 || directDist > maxDirectDist) return fallback;

  const fetchRoute = async (pts) => {
    try {
      const coords = pts.map((p) => `${p.lon.toFixed(6)},${p.lat.toFixed(6)}`).join(';');
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      const res = await fetch(
        `https://router.project-osrm.org/route/v1/driving/${coords}?overview=full&geometries=geojson`,
        { signal: controller.signal }
      );
      clearTimeout(timer);
      if (!res.ok) return null;
      const data = await res.json();
      const route = data.routes?.[0];
      if (!route?.geometry?.coordinates?.length) return null;
      return {
        dist: route.distance,
        pts: route.geometry.coordinates.map(([ln, lt]) => [Number(lt.toFixed(6)), Number(ln.toFixed(6))]),
      };
    } catch {
      return null;
    }
  };

  const tryBidirectional = async (pts) => {
    const fwd = await fetchRoute(pts);
    const rev = await fetchRoute([...pts].reverse());
    let best = fwd;
    if (rev && (!best || rev.dist < best.dist)) {
      best = { dist: rev.dist, pts: [...rev.pts].reverse() };
    }
    return best;
  };

  const maxAllowed = Math.max(directDist * 1.8, directDist + 120);
  const bestAll = await tryBidirectional(o45Points);
  if (bestAll && bestAll.dist <= maxAllowed && bestAll.pts.length >= 2) {
    return bestAll.pts;
  }
  // If 3+ O45 points include an off-axis side-street branch causing a large detour,
  // follow the main road between the two outer endpoints instead of raw straight lines across buildings.
  if (o45Points.length >= 3) {
    const bestEnds = await tryBidirectional([pStart, pEnd]);
    if (bestEnds && bestEnds.dist <= maxAllowed && bestEnds.pts.length >= 2) {
      return bestEnds.pts;
    }
  }
  return fallback;
}

function polyLengthM(poly, refLat) {
  let sum = 0;
  for (let i = 1; i < poly.length; i++) {
    const [ax, ay] = toMetersXY(poly[i - 1][0], poly[i - 1][1], refLat);
    const [bx, by] = toMetersXY(poly[i][0], poly[i][1], refLat);
    sum += Math.hypot(bx - ax, by - ay);
  }
  return sum;
}

function trimPolyEnd(poly, trimMeters, fromEnd, refLat) {
  if (poly.length < 2 || trimMeters <= 0) return poly;
  const pts = fromEnd ? [...poly].reverse() : [...poly];
  let rem = trimMeters;
  while (pts.length >= 2 && rem > 0) {
    const [ax, ay] = toMetersXY(pts[0][0], pts[0][1], refLat);
    const [bx, by] = toMetersXY(pts[1][0], pts[1][1], refLat);
    const segLen = Math.hypot(bx - ax, by - ay);
    if (segLen <= rem) {
      rem -= segLen;
      pts.shift();
    } else {
      const f = rem / segLen;
      pts[0] = [
        Number((pts[0][0] + (pts[1][0] - pts[0][0]) * f).toFixed(6)),
        Number((pts[0][1] + (pts[1][1] - pts[0][1]) * f).toFixed(6)),
      ];
      rem = 0;
    }
  }
  return fromEnd ? pts.reverse() : pts;
}

async function buildInsetClosureFromSingleIntersection(hit, closedStreet, cityPart) {
  const streetName = (closedStreet || (hit.label || '').split(/[&/,]/)[0] || '').trim();
  if (!streetName) return null;
  const qA = cityPart ? `${streetName}, ${cityPart}` : `${streetName}, Danmark`;
  let segs = await fetchNominatimRoadSegments(qA);
  if (!segs.length) segs = await fetchNominatimRoadSegments(streetName, hit);
  if (!segs.length) return null;

  const candidates = [];
  for (const [p1, p2] of segs) {
    for (const p of [p1, p2]) {
      const d = distMeters(hit, { lat: p[0], lon: p[1] });
      if (d >= 20 && d <= 500) candidates.push({ lat: p[0], lon: p[1], d });
    }
  }
  if (!candidates.length) return null;
  const preferred = candidates.filter((c) => c.d >= 45 && c.d <= 220).sort((a, b) => a.d - b.d);
  const farPt = preferred[0] || candidates.sort((a, b) => Math.abs(a.d - 80) - Math.abs(b.d - 80))[0];
  if (!farPt) return null;

  let snapped = await snapClosureLineToRoad([hit, farPt]);
  const refLat = hit.lat;
  const totalLen = polyLengthM(snapped, refLat);
  if (totalLen < 32) return null;

  const insetStart = totalLen >= 52 ? 18 : 14;
  snapped = trimPolyEnd(snapped, insetStart, false, refLat);
  const afterInset = polyLengthM(snapped, refLat);
  if (afterInset > 38) {
    snapped = trimPolyEnd(snapped, afterInset - 36, true, refLat);
  }
  return snapped.length >= 2 ? snapped : null;
}

function normalizeGeoQuery(q) {
  return (q || '')
    .replace(/\s*\([^)]*\)\s*/g, ' ')
    .replace(/\b(?:ud\s+for|omkring|cirka|ca\.?)\s+/gi, '')
    .replace(/\bved\s+nr\.?\s*/gi, '')
    .replace(/\bnr\.?\s*(\d+)/gi, '$1')
    .replace(/\b(\d+[a-z]?)\s*[-–/]\s*\d+[a-z]?\b/gi, '$1')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function isIntersectionQuery(q) {
  const clean = normalizeGeoQuery(q);
  const commaIdx = clean.indexOf(',');
  const mainPart = (commaIdx >= 0 ? clean.slice(0, commaIdx) : clean).trim();
  const m = mainPart.match(/^(.+?)\s*(?:&|\/|\bog\b|\bved\b)\s*(.+)$/i);
  return Boolean(m && m[1].trim() && m[2].trim() && !/^\d+[a-z]?$/i.test(m[2].trim()));
}

async function geocodeSingleQuery(q, cityPart = '', anchorPt = null, allowLooseFallback = true) {
  const clean = normalizeGeoQuery(q);
  if (!clean) return null;
  const hasCity = /\b\d{4}\b|,/.test(clean);
  const full = !hasCity && cityPart ? `${clean}, ${cityPart}` : clean;

  const commaIdx = full.indexOf(',');
  const mainPart = (commaIdx >= 0 ? full.slice(0, commaIdx) : full).trim();
  const tailCity = (commaIdx >= 0 ? full.slice(commaIdx + 1) : cityPart).trim();
  const splitMatch = mainPart.match(/^(.+?)\s*(?:&|\/|\bog\b|\bved\b)\s*(.+)$/i);
  if (splitMatch) {
    const roadA = splitMatch[1].trim();
    const roadB = splitMatch[2].trim();
    if (roadA && roadB && !/^\d+[a-z]?$/i.test(roadB)) {
      const interHit = await geocodeIntersectionOSM(roadA, roadB, tailCity, anchorPt);
      if (interHit) return { ...interHit, via: 'OSM kryds' };
      if (!allowLooseFallback) return null;
      const roadFallback =
        (await geocodeAddressNominatim(`${roadA}${tailCity ? `, ${tailCity}` : ''}`, anchorPt)) ||
        (await geocodeAddressPhoton(`${roadA}${tailCity ? `, ${tailCity}` : ''}`, anchorPt));
      if (roadFallback && (!anchorPt || distMeters(roadFallback, anchorPt) <= 600)) {
        return { ...roadFallback, via: 'OpenStreetMap' };
      }
      return null;
    }
  }

  const osmHit = await geocodeAddressNominatim(full, anchorPt);
  if (osmHit) return { ...osmHit, via: 'OpenStreetMap' };
  const photonHit = await geocodeAddressPhoton(full, anchorPt);
  if (photonHit) return { ...photonHit, via: 'Photon' };
  return null;
}

function isSpecificClosureLoc(q) {
  if (isIntersectionQuery(q)) return true;
  const clean = normalizeGeoQuery(q);
  const mainPart = clean.split(',')[0].trim();
  return /\s\d+[a-z]?$/i.test(mainPart);
}

function slicePolyByDistance(poly, startDist, endDist, refLat) {
  if (poly.length < 2 || endDist <= startDist) return poly;
  const out = [];
  let acc = 0;
  for (let i = 1; i < poly.length; i++) {
    const a = poly[i - 1];
    const b = poly[i];
    const [ax, ay] = toMetersXY(a[0], a[1], refLat);
    const [bx, by] = toMetersXY(b[0], b[1], refLat);
    const segLen = Math.hypot(bx - ax, by - ay);
    if (segLen < 1e-6) continue;
    const segStart = acc;
    const segEnd = acc + segLen;
    if (segEnd >= startDist && segStart <= endDist) {
      const f0 = Math.max(0, (startDist - segStart) / segLen);
      const f1 = Math.min(1, (endDist - segStart) / segLen);
      const p0 = [
        Number((a[0] + (b[0] - a[0]) * f0).toFixed(6)),
        Number((a[1] + (b[1] - a[1]) * f0).toFixed(6)),
      ];
      const p1 = [
        Number((a[0] + (b[0] - a[0]) * f1).toFixed(6)),
        Number((a[1] + (b[1] - a[1]) * f1).toFixed(6)),
      ];
      if (!out.length) out.push(p0);
      out.push(p1);
    }
    acc = segEnd;
    if (acc >= endDist) break;
  }
  return out.length >= 2 ? out : poly;
}

function normalizeCompassDir(d) {
  const s = String(d || '').trim().toLowerCase();
  if (/^(w|west|vest)$/.test(s)) return 'west';
  if (/^(e|east|øst|ost)$/.test(s)) return 'east';
  if (/^(n|north|nord)$/.test(s)) return 'north';
  if (/^(s|south|syd)$/.test(s)) return 'south';
  if (/^(at|ved|over)$/.test(s)) return 'at';
  return null;
}

function pointAtPolyDist(poly, targetDist, refLat) {
  let acc = 0;
  for (let i = 1; i < poly.length; i++) {
    const a = poly[i - 1];
    const b = poly[i];
    const [ax, ay] = toMetersXY(a[0], a[1], refLat);
    const [bx, by] = toMetersXY(b[0], b[1], refLat);
    const segLen = Math.hypot(bx - ax, by - ay);
    if (acc + segLen >= targetDist && segLen > 1e-6) {
      const f = Math.max(0, Math.min(1, (targetDist - acc) / segLen));
      return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
    }
    acc += segLen;
  }
  return poly[poly.length - 1];
}

function distanceAlongPolyToPoint(poly, targetPt, refLat) {
  let bestDistAlong = 0;
  let bestPerp = Infinity;
  let acc = 0;
  const [px, py] = toMetersXY(targetPt[0], targetPt[1], refLat);
  for (let i = 1; i < poly.length; i++) {
    const a = poly[i - 1];
    const b = poly[i];
    const [ax, ay] = toMetersXY(a[0], a[1], refLat);
    const [bx, by] = toMetersXY(b[0], b[1], refLat);
    const dx = bx - ax;
    const dy = by - ay;
    const segLen = Math.hypot(dx, dy);
    if (segLen < 1e-6) continue;
    const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (segLen * segLen)));
    const qx = ax + t * dx;
    const qy = ay + t * dy;
    const d = Math.hypot(px - qx, py - qy);
    if (d < bestPerp) {
      bestPerp = d;
      bestDistAlong = acc + t * segLen;
    }
    acc += segLen;
  }
  return { distAlong: bestDistAlong, perpDist: bestPerp };
}

async function findSideRoadJunctionNear(routePts, estPt, wantedDir, street, cityPart) {
  if (!wantedDir || !['north', 'south', 'east', 'west'].includes(wantedDir)) return null;
  const refLat = estPt[0];
  const wayLines = [];
  const skipHw = /^(footway|cycleway|path|steps|pedestrian|proposed|construction|bus_stop|crossing|bridleway)$/i;

  // Source 1: Nominatim segments of the closed street (captures same-named side branches like Solsbækvej)
  if (street) {
    try {
      const q = cityPart ? `${street}, ${cityPart}` : `${street}, Danmark`;
      const res = await fetch(
        `https://nominatim.openstreetmap.org/search?format=json&countrycodes=dk&polygon_geojson=1&limit=40&q=${encodeURIComponent(q)}`,
        { headers: { accept: 'application/json' } }
      );
      if (res.ok) {
        const items = await res.json();
        for (const it of items) {
          if (it.class !== 'highway' || skipHw.test(it.type || '')) continue;
          const g = it.geojson;
          if (g?.type === 'LineString' && g.coordinates?.length >= 2) {
            wayLines.push({ type: it.type || '', coords: g.coordinates.map(([ln, lt]) => [lt, ln]) });
          } else if (g?.type === 'MultiLineString') {
            for (const line of g.coordinates || []) {
              if (line.length >= 2) wayLines.push({ type: it.type || '', coords: line.map(([ln, lt]) => [lt, ln]) });
            }
          }
        }
      }
    } catch {}
  }

  // Source 2: Quick Overpass query for any drivable side roads within 550 m of estPt
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3500);
    const oq = `[out:json][timeout:4];way(around:550,${estPt[0].toFixed(5)},${estPt[1].toFixed(5)})[highway];out geom;`;
    const res = await fetch('https://overpass-api.de/api/interpreter', {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'data=' + encodeURIComponent(oq),
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (res.ok) {
      const data = await res.json();
      for (const el of data.elements || []) {
        const hw = el.tags?.highway || '';
        if (!hw || skipHw.test(hw) || !Array.isArray(el.geometry) || el.geometry.length < 2) continue;
        wayLines.push({ type: hw, coords: el.geometry.map((g) => [g.lat, g.lon]) });
      }
    }
  } catch {}

  const candidates = [];
  const isMinor = (t) => /^(track|service)$/i.test(t || '');
  for (const w of wayLines) {
    const c = w.coords;
    for (const endIdx of [0, c.length - 1]) {
      const p = c[endIdx];
      const dToEst = distMeters({ lat: p[0], lon: p[1] }, { lat: estPt[0], lon: estPt[1] });
      if (dToEst > 550) continue;
      const { distAlong, perpDist: dEnd } = distanceAlongPolyToPoint(routePts, p, refLat);
      if (dEnd > 22) continue;

      // Pick a point along the side road ~25-120 m away from the junction
      let other = null;
      const step = endIdx === 0 ? 1 : -1;
      for (let k = endIdx + step; k >= 0 && k < c.length; k += step) {
        const dk = distMeters({ lat: p[0], lon: p[1] }, { lat: c[k][0], lon: c[k][1] });
        if (dk >= 25) {
          other = c[k];
          break;
        }
        other = c[k];
      }
      if (!other) continue;
      const { perpDist: dOther } = distanceAlongPolyToPoint(routePts, other, refLat);
      if (dOther <= 20) continue; // Continues along main road rather than branching off

      const dlat = other[0] - p[0];
      const dlon = (other[1] - p[1]) * Math.cos((p[0] * Math.PI) / 180);
      const dir =
        Math.abs(dlon) > Math.abs(dlat) ? (dlon < 0 ? 'west' : 'east') : dlat > 0 ? 'north' : 'south';
      if (dir !== wantedDir) continue;
      candidates.push({ pt: p, distAlong, dToEst, minor: isMinor(w.type) });
    }
  }

  if (!candidates.length) return null;
  candidates.sort((a, b) => Number(a.minor) - Number(b.minor) || a.dToEst - b.dToEst);
  return candidates[0];
}

async function locateViaRelativeHint(rel, street, cityPart) {
  if (!rel || !rel.from || !rel.to) return null;
  const rawFrac = Number(rel.fraction);
  const frac = Number.isFinite(rawFrac) ? Math.max(0.05, Math.min(0.95, rawFrac)) : 0.5;
  const pFrom = await geocodeSingleQuery(String(rel.from), cityPart, null);
  if (!pFrom) return null;
  const pTo = await geocodeSingleQuery(String(rel.to), cityPart, pFrom);
  if (!pTo || distMeters(pFrom, pTo) < 40) return null;

  const routePts = await snapClosureLineToRoad([pFrom, pTo], 15000);
  if (routePts.length < 2) return null;
  const refLat = routePts[0][0];
  const totalLen = polyLengthM(routePts, refLat);
  if (totalLen < 30) return null;

  let startDist = 0;
  let endDist = totalLen;
  let snappedNote = '';
  const estDist = totalLen * frac;
  const estPt = pointAtPolyDist(routePts, estDist, refLat);

  const sideDir = normalizeCompassDir(rel.sideRoadDir);
  const offsetDir = normalizeCompassDir(rel.closureOffsetFromSideRoad);
  const junction = sideDir
    ? await findSideRoadJunctionNear(routePts, estPt, sideDir, street, cityPart)
    : null;

  if (junction) {
    const jDist = junction.distAlong;
    const span = Math.min(60, Math.max(30, totalLen * 0.08));
    if (offsetDir && ['north', 'south', 'east', 'west'].includes(offsetDir)) {
      const pBefore = pointAtPolyDist(routePts, Math.max(0, jDist - 25), refLat);
      const pAfter = pointAtPolyDist(routePts, Math.min(totalLen, jDist + 25), refLat);
      const fwdLat = pAfter[0] - pBefore[0];
      const fwdLon = (pAfter[1] - pBefore[1]) * Math.cos((refLat * Math.PI) / 180);
      const vecScore =
        offsetDir === 'north' ? fwdLat : offsetDir === 'south' ? -fwdLat : offsetDir === 'east' ? fwdLon : -fwdLon;
      if (vecScore >= 0) {
        startDist = jDist;
        endDist = Math.min(totalLen, jDist + span);
      } else {
        startDist = Math.max(0, jDist - span);
        endDist = jDist;
      }
    } else {
      startDist = Math.max(0, jDist - span / 2);
      endDist = Math.min(totalLen, jDist + span / 2);
    }
    snappedNote = `ved sidevej mod ${sideDir}`;
  } else {
    const halfSpan = Math.min(45, Math.max(20, totalLen * 0.08));
    startDist = Math.max(0, estDist - halfSpan);
    endDist = Math.min(totalLen, estDist + halfSpan);
  }

  const slice = slicePolyByDistance(routePts, startDist, endDist, refLat);
  const midPt = slice[Math.floor(slice.length / 2)];
  return {
    pts: slice,
    midPt,
    pct: Math.round(frac * 100),
    snappedNote,
    fromLabel: String(rel.from).split(',')[0].trim(),
    toLabel: String(rel.to).split(',')[0].trim(),
  };
}

async function resolveStreetBetweenCrossStreets(street, crossStreets, cityPart, o45Points) {
  if (!street || !Array.isArray(crossStreets) || crossStreets.length < 2 || !o45Points.length) return null;
  const [crossA, crossB] = crossStreets.map((s) => String(s || '').trim()).filter(Boolean);
  if (!crossA || !crossB || normStreetName(crossA) === normStreetName(crossB)) return null;

  const refPt = o45Points[0];
  const getClosestOnRoad = async (roadName, targetPt) => {
    const q = cityPart ? `${roadName}, ${cityPart}` : `${roadName}, Danmark`;
    let segs = await fetchNominatimRoadSegments(q);
    if (!segs.length) segs = await fetchNominatimRoadSegments(roadName, targetPt);
    if (!segs.length) return null;
    let best = null;
    let bestD = Infinity;
    for (const [p1, p2] of segs) {
      for (const p of [p1, p2]) {
        const d = distMeters({ lat: p[0], lon: p[1] }, targetPt);
        if (d < bestD) {
          bestD = d;
          best = { lat: p[0], lon: p[1] };
        }
      }
    }
    return bestD <= 2000 ? best : null;
  };

  // Anchor crossA/crossB via exact intersection with street if available, otherwise closest road point
  let ptA =
    (await geocodeIntersectionOSM(street, crossA, cityPart, refPt)) ||
    (await getClosestOnRoad(crossA, refPt));
  let ptB =
    (await geocodeIntersectionOSM(street, crossB, cityPart, ptA || refPt)) ||
    (await getClosestOnRoad(crossB, ptA || refPt));
  if (!ptA || !ptB) return null;
  const spanM = distMeters(ptA, ptB);
  if (spanM < 25 || spanM > 1500) return null;

  const refLat = (ptA.lat + ptB.lat) / 2;
  const [ax, ay] = toMetersXY(ptA.lat, ptA.lon, refLat);
  const [bx, by] = toMetersXY(ptB.lat, ptB.lon, refLat);
  const vx = bx - ax;
  const vy = by - ay;
  const len2 = vx * vx + vy * vy;
  if (len2 < 400) return null;

  const tVals = o45Points.map((p) => {
    const [px, py] = toMetersXY(p.lat, p.lon, refLat);
    return ((px - ax) * vx + (py - ay) * vy) / len2;
  });
  const avgT = tVals.reduce((s, v) => s + v, 0) / tVals.length;
  // Points already lie between crossA and crossB -> no correction needed
  if (avgT >= -0.08 && avgT <= 1.08) return null;

  // Ask OSRM for the actual street name connecting crossA and crossB
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    const url = `https://router.project-osrm.org/route/v1/driving/${ptA.lon.toFixed(6)},${ptA.lat.toFixed(6)};${ptB.lon.toFixed(6)},${ptB.lat.toFixed(6)}?overview=false&steps=true`;
    const res = await fetch(url, { signal: controller.signal });
    clearTimeout(timer);
    if (!res.ok) return null;
    const data = await res.json();
    const steps = data.routes?.[0]?.legs?.[0]?.steps || [];
    const normCur = normStreetName(street);
    const normA = normStreetName(crossA);
    const normB = normStreetName(crossB);
    const distByName = new Map();
    for (const st of steps) {
      const n = String(st.name || '').trim();
      const nn = normStreetName(n);
      if (!nn || nn === normCur || nn === normA || nn === normB) continue;
      distByName.set(n, (distByName.get(n) || 0) + (st.distance || 0));
    }
    const ranked = [...distByName.entries()].sort((a, b) => b[1] - a[1]);
    if (ranked.length && ranked[0][1] >= 25) {
      return { newStreet: ranked[0][0], anchorBetween: { lat: (ptA.lat + ptB.lat) / 2, lon: (ptA.lon + ptB.lon) / 2 }, crossA, crossB };
    }
  } catch {}
  return null;
}

function extractLocalityHint(info, cityPart) {
  const cleanWord = (s) => String(s || '').replace(/\b\d{4}\b/g, '').trim();
  const normCity = normStreetName(cleanWord(cityPart));
  const isRoadOrGeneric = (s) =>
    !s ||
    s.length < 3 ||
    /\d/.test(s) ||
    /(?:vej|gade|all[eé]|stræde|stien|vænget|bakken|plads|torv|boulevard)$/i.test(s) ||
    /^(?:skilteplan|afspærring|vejarbejde|omlægning|omkørsel|eksempel|regionalbus|bybus|bus|nt|spærring)$/i.test(s);

  const explicit = cleanWord(info?.locality);
  if (explicit && !isRoadOrGeneric(explicit) && normStreetName(explicit) !== normCity) return explicit;

  const addrParts = String(info?.address || '')
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean);
  if (addrParts.length >= 3) {
    const mid = cleanWord(addrParts[addrParts.length - 2]);
    if (mid && !isRoadOrGeneric(mid) && normStreetName(mid) !== normCity) return mid;
  }

  for (const src of [info?.title, state.fileName?.replace(/\.[^.]+$/, '')]) {
    const m = String(src || '').trim().match(/^([A-ZÆØÅa-zæøå]{3,24})\s*[-–:|]/);
    if (m && !isRoadOrGeneric(m[1]) && normStreetName(m[1]) !== normCity) return m[1].trim();
  }
  return '';
}

async function geocodeLocalityAnchor(locality) {
  if (!locality) return null;
  try {
    const res = await fetch(
      `https://nominatim.openstreetmap.org/search?format=json&countrycodes=dk&limit=5&q=${encodeURIComponent(`${locality}, Danmark`)}`,
      { headers: { accept: 'application/json' } }
    );
    if (!res.ok) return null;
    const items = await res.json();
    const placeHit =
      items.find(
        (it) =>
          it.class === 'place' &&
          /^(village|hamlet|town|suburb|neighbourhood|quarter|city)$/i.test(it.type || '')
      ) || items.find((it) => it.class === 'boundary' && it.type === 'administrative');
    if (placeHit && Number.isFinite(Number(placeHit.lat)) && Number.isFinite(Number(placeHit.lon))) {
      return { lat: Number(placeHit.lat), lon: Number(placeHit.lon), label: placeHit.display_name };
    }
  } catch {}
  return null;
}

async function locateFromAiInfo(info) {
  state.closurePts = [];
  state.extraClosureSegments = [];
  state.detourPts = [];
  redrawUserLines();

  const rawAddr = (info?.address || '').trim();
  const rawTitle = (info?.title || '').trim();
  const street = (info?.closedStreet || '').trim();
  const cityMatch =
    rawAddr.match(/(?:,\s*|\b)(\d{4}\s+[^\d,;]+)$/) ||
    rawAddr.match(/,\s*([^\d,;]+)$/) ||
    rawTitle.match(/(?:,\s*|\b)(\d{4}\s+[^\d,;]+)$/) ||
    rawTitle.match(/,\s*([^\d,;]+)$/);
  const cityPart = cityMatch ? cityMatch[1].trim() : '';
  const locality = extractLocalityHint(info, cityPart);
  const localityAnchor = locality ? await geocodeLocalityAnchor(locality) : null;
  const searchCity = locality || cityPart;

  const closureLocs = Array.isArray(info?.closureLocations)
    ? info.closureLocations.map((s) => String(s || '').trim()).filter(Boolean).slice(0, 6)
    : [];
  const closedInters = Array.isArray(info?.closedIntersections)
    ? info.closedIntersections
        .map((s) => normStreetName(String(s || '').split(',')[0]))
        .filter(Boolean)
    : [];
  const matchesClosedInter = (locStr) => {
    if (!closedInters.length) return false;
    const normLoc = normStreetName(String(locStr || '').split(',')[0]);
    return Boolean(normLoc && closedInters.some((ci) => normLoc.includes(ci) || ci.includes(normLoc)));
  };

  const specificClosureLocs = closureLocs.filter(isSpecificClosureLoc);
  const effectiveClosureLocs = specificClosureLocs.length >= 2 ? specificClosureLocs : closureLocs;

  if (!specificClosureLocs.length && info?.relativeLocation?.from && info?.relativeLocation?.to) {
    const relHit = await locateViaRelativeHint(info.relativeLocation, street, searchCity);
    if (relHit) {
      state.currentAddress = rawAddr || `${street}${searchCity ? `, ${searchCity}` : ''}`;
      setCenter(relHit.midPt[0], relHit.midPt[1], false);
      state.closurePts = relHit.pts;
      redrawUserLines();
      map.fitBounds(L.latLngBounds(state.closurePts), { padding: [70, 70], maxZoom: 16 });
      return relHit.snappedNote
        ? `spærring ${relHit.snappedNote} (mellem ${relHit.fromLabel} og ${relHit.toLabel})`
        : `relativ placering (~${relHit.pct}% fra ${relHit.fromLabel} mod ${relHit.toLabel})`;
    }
  }

  if (effectiveClosureLocs.length) {
    const geocodeClosureList = async (locs, initialAnchor = null) => {
      const results = new Array(locs.length).fill(null);
      let anchorPt = initialAnchor;
      const allowLoose = locs.length === 1;
      for (let i = 0; i < locs.length; i++) {
        if (!isIntersectionQuery(locs[i])) {
          const hit = await geocodeSingleQuery(locs[i], searchCity, anchorPt, allowLoose);
          if (hit) {
            results[i] = hit;
            if (!anchorPt) anchorPt = hit;
          }
        }
      }
      for (let i = 0; i < locs.length; i++) {
        if (isIntersectionQuery(locs[i])) {
          const hit = await geocodeSingleQuery(locs[i], searchCity, anchorPt, allowLoose);
          if (hit) {
            results[i] = {
              ...hit,
              isIntersection: true,
              isClosedIntersection: matchesClosedInter(locs[i]),
            };
            if (!anchorPt) anchorPt = hit;
          }
        }
      }
      let pts = results.filter(Boolean);
      // Outlier guard: if 3+ points and a cluster of >= 2 lies within 600 m of median, drop points > 1200 m away
      if (pts.length >= 3) {
        const sortedLat = [...pts].map((p) => p.lat).sort((a, b) => a - b);
        const sortedLon = [...pts].map((p) => p.lon).sort((a, b) => a - b);
        const med = {
          lat: sortedLat[Math.floor(sortedLat.length / 2)],
          lon: sortedLon[Math.floor(sortedLon.length / 2)],
        };
        const closeCount = pts.filter((p) => distMeters(p, med) <= 600).length;
        if (closeCount >= 2) {
          pts = pts.filter((p) => distMeters(p, med) <= 1200);
        }
      }
      return pts;
    };

    let o45Points = await geocodeClosureList(effectiveClosureLocs, localityAnchor);
    let correctedStreetNote = '';

    // Verify points lie between betweenCrossStreets (catches street name change across a major intersection, e.g. Lundevej <-> Fasanvej across Barfredsvej)
    if (o45Points.length && street && Array.isArray(info?.betweenCrossStreets) && info.betweenCrossStreets.length >= 2) {
      const fix = await resolveStreetBetweenCrossStreets(street, info.betweenCrossStreets, searchCity, o45Points);
      if (fix?.newStreet) {
        const escapedOld = street.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const reOld = new RegExp(escapedOld, 'gi');
        const fixedLocs = effectiveClosureLocs.map((loc) => {
          const replaced = loc.replace(reOld, fix.newStreet);
          // Avoid degenerate "Fasanvej & Fasanvej" when original was "Fasanvej & Lundevej"
          if (isIntersectionQuery(replaced)) {
            const m = normalizeGeoQuery(replaced).split(',')[0].match(/^(.+?)\s*(?:&|\/|\bog\b|\bved\b)\s*(.+)$/i);
            if (m && normStreetName(m[1]) === normStreetName(m[2])) {
              return `${fix.newStreet} & ${fix.crossA}${cityPart ? `, ${cityPart}` : ''}`;
            }
          }
          return replaced;
        });
        const retryPts = await geocodeClosureList(fixedLocs, fix.anchorBetween);
        if (retryPts.length) {
          o45Points = retryPts;
          correctedStreetNote = ` (korrigeret til ${fix.newStreet} mellem ${fix.crossA} og ${fix.crossB})`;
        }
      }
    }

    if (o45Points.length === 1) {
      const p0 = o45Points[0];
      state.currentAddress = p0.label;
      if (p0.isIntersection && !p0.isClosedIntersection) {
        const insetPts = await buildInsetClosureFromSingleIntersection(p0, street, cityPart);
        if (insetPts) {
          const midPt = insetPts[Math.floor(insetPts.length / 2)];
          setCenter(midPt[0], midPt[1], false);
          state.closurePts = insetPts;
          redrawUserLines();
          map.fitBounds(L.latLngBounds(state.closurePts), { padding: [60, 60], maxZoom: 17 });
          return `O45-skilt rykket ind på ${street || 'spærret vej'} (${p0.label})${correctedStreetNote}`;
        }
      }
      setCenter(p0.lat, p0.lon, true);
      return `O45-skilt via ${p0.via} (${p0.label})${correctedStreetNote}`;
    }
    if (o45Points.length >= 2) {
      const orderedPts = orderPointsEndToEnd(o45Points);
      let snappedPts = await snapClosureLineToRoad(orderedPts);
      const refLat = snappedPts[0][0];
      if (orderedPts[0].isIntersection && !orderedPts[0].isClosedIntersection && polyLengthM(snappedPts, refLat) > 32) {
        snappedPts = trimPolyEnd(snappedPts, 12, false, refLat);
      }
      if (
        orderedPts[orderedPts.length - 1].isIntersection &&
        !orderedPts[orderedPts.length - 1].isClosedIntersection &&
        polyLengthM(snappedPts, refLat) > 32
      ) {
        snappedPts = trimPolyEnd(snappedPts, 12, true, refLat);
      }
      const midPt = snappedPts[Math.floor(snappedPts.length / 2)];
      state.currentAddress = orderedPts[0].label;
      setCenter(midPt[0], midPt[1], false);
      state.closurePts = snappedPts;
      redrawUserLines();
      map.fitBounds(L.latLngBounds(state.closurePts), { padding: [55, 55], maxZoom: 17 });
      return `${o45Points.length} O45-skilte (spærret strækning tegnet langs vej)${correctedStreetNote}`;
    }
  }

  if (state.pdfCoords) {
    setCenter(state.pdfCoords.lat, state.pdfCoords.lon, true);
    return 'PDF-koordinater';
  }

  const queries = [
    street && locality ? `${street}, ${locality}` : '',
    rawAddr,
    street && cityPart ? `${street}, ${cityPart}` : '',
    street,
  ]
    .map((s) => s.replace(/\s*\([^)]*\)\s*/g, ' ').trim())
    .filter(Boolean);
  const uniqueQueries = [...new Set(queries)];

  if (uniqueQueries.length) state.currentAddress = uniqueQueries[0];

  for (const q of uniqueQueries) {
    const hit = await geocodeSingleQuery(q, searchCity, localityAnchor);
    if (hit) {
      state.currentAddress = hit.label;
      setCenter(hit.lat, hit.lon, true);
      return `${hit.via} (${hit.label})`;
    }
  }

  const latNum = Number(info?.lat);
  const lonNum = Number(info?.lon);
  if (info?.lat !== null && info?.lon !== null && Number.isFinite(latNum) && Number.isFinite(lonNum) && latNum > 54 && lonNum > 7) {
    setCenter(latNum, lonNum, true);
    return 'AI-koordinater (tjek punktet på kortet)';
  }

  return '';
}

// Status helper
function setStatus(msg, isError = false) {
  const el = $('status-msg');
  if (!msg) {
    el.classList.add('hidden');
    return;
  }
  el.textContent = msg;
  el.classList.toggle('error', isError);
  el.classList.remove('hidden');
}

// Extract Danish coordinates from raw text (e.g. 56.691532, 9.920588)
function extractCoordsFromText(txt) {
  const m = txt.match(/\b(5[4-8][.,]\d{4,7})\s*[,;\s]+\s*(?:[Ee]\s*)?([01]?\d[.,]\d{4,7})\b/);
  if (!m) return null;
  const lat = parseFloat(m[1].replace(',', '.'));
  const lon = parseFloat(m[2].replace(',', '.'));
  if (lat >= 54 && lat <= 58.5 && lon >= 7.5 && lon <= 15.5) return { lat, lon };
  return null;
}

function arrayBufferToBase64(buf) {
  const bytes = new Uint8Array(buf);
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

function trimCanvasWhiteMargins(srcCanvas) {
  try {
    const w = srcCanvas.width;
    const h = srcCanvas.height;
    if (w < 64 || h < 64) return srcCanvas;
    const ctx = srcCanvas.getContext('2d', { willReadFrequently: true });
    const data = ctx.getImageData(0, 0, w, h).data;
    const step = 4;
    let minX = w, maxX = 0, minY = h, maxY = 0;
    for (let y = 0; y < h; y += step) {
      const rowOff = y * w * 4;
      for (let x = 0; x < w; x += step) {
        const i = rowOff + x * 4;
        if (data[i] < 245 || data[i + 1] < 245 || data[i + 2] < 245) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    if (maxX <= minX || maxY <= minY) return srcCanvas;
    const pad = 16;
    const cx = Math.max(0, minX - pad);
    const cy = Math.max(0, minY - pad);
    const cw = Math.min(w - cx, maxX - cx + pad + step);
    const ch = Math.min(h - cy, maxY - cy + pad + step);
    if (cw >= w * 0.94 && ch >= h * 0.94) return srcCanvas;
    const out = document.createElement('canvas');
    out.width = cw;
    out.height = ch;
    out.getContext('2d').drawImage(srcCanvas, cx, cy, cw, ch, 0, 0, cw, ch);
    return out;
  } catch {
    return srcCanvas;
  }
}

function detectRedSignCluster(srcCanvas) {
  try {
    const sw = srcCanvas.width;
    const sh = srcCanvas.height;
    if (sw < 120 || sh < 120) return null;
    const maxDim = 900;
    const scale = Math.min(1, maxDim / Math.max(sw, sh));
    const w = Math.max(1, Math.round(sw * scale));
    const h = Math.max(1, Math.round(sh * scale));
    const work = document.createElement('canvas');
    work.width = w;
    work.height = h;
    const wctx = work.getContext('2d', { willReadFrequently: true });
    wctx.drawImage(srcCanvas, 0, 0, w, h);
    const data = wctx.getImageData(0, 0, w, h).data;

    const G = 30;
    const counts = new Uint16Array(G * G);
    const xMin = Math.floor(w * 0.03);
    const xMax = Math.ceil(w * 0.97);
    const yMin = Math.floor(h * 0.03);
    const yMax = Math.ceil(h * 0.97);

    for (let y = yMin; y < yMax; y++) {
      const gy = Math.min(G - 1, Math.floor((y / h) * G));
      const rowOff = y * w * 4;
      for (let x = xMin; x < xMax; x++) {
        const i = rowOff + x * 4;
        const r = data[i], g = data[i + 1], b = data[i + 2];
        if (r >= 165 && r - g >= 55 && r - b >= 55 && g <= 135 && b <= 135) {
          const gx = Math.min(G - 1, Math.floor((x / w) * G));
          counts[gy * G + gx]++;
        }
      }
    }

    const active = [];
    for (let gy = 0; gy < G; gy++) {
      for (let gx = 0; gx < G; gx++) {
        const c = counts[gy * G + gx];
        if (c >= 3) active.push({ gx, gy, c });
      }
    }
    if (!active.length) return null;

    // Filter out isolated corner logos (> 10 grid cells from any other red sign cell) when we have a real cluster
    let kept = active;
    if (active.length >= 3) {
      const clustered = active.filter((a) =>
        active.some((b) => b !== a && Math.hypot(a.gx - b.gx, a.gy - b.gy) <= 10)
      );
      if (clustered.length >= 2) kept = clustered;
    }

    let minGx = G, maxGx = 0, minGy = G, maxGy = 0;
    for (const p of kept) {
      if (p.gx < minGx) minGx = p.gx;
      if (p.gx > maxGx) maxGx = p.gx;
      if (p.gy < minGy) minGy = p.gy;
      if (p.gy > maxGy) maxGy = p.gy;
    }

    let x0 = minGx / G;
    let x1 = (maxGx + 1) / G;
    let y0 = minGy / G;
    let y1 = (maxGy + 1) / G;

    const rawW = x1 - x0;
    const rawH = y1 - y0;
    const padX = Math.max(0.09, rawW * 0.3);
    const padY = Math.max(0.09, rawH * 0.3);
    x0 = Math.max(0, x0 - padX);
    x1 = Math.min(1, x1 + padX);
    y0 = Math.max(0, y0 - padY);
    y1 = Math.min(1, y1 + padY);

    const minBox = 0.24;
    if (x1 - x0 < minBox) {
      const mid = (x0 + x1) / 2;
      x0 = Math.max(0, mid - minBox / 2);
      x1 = Math.min(1, x0 + minBox);
    }
    if (y1 - y0 < minBox) {
      const mid = (y0 + y1) / 2;
      y0 = Math.max(0, mid - minBox / 2);
      y1 = Math.min(1, y0 + minBox);
    }

    const nw = x1 - x0;
    const nh = y1 - y0;
    const area = nw * nh;
    if (area < 0.04 || area > 0.72) return null;
    return { nx: x0, ny: y0, nw, nh };
  } catch {
    return null;
  }
}

async function generateAutoCropForPdf(pdfPage, fullCanvas) {
  const sel = detectRedSignCluster(fullCanvas);
  if (!sel) return null;
  try {
    const baseVp = pdfPage.getViewport({ scale: 1 });
    const cropBaseW = sel.nw * baseVp.width;
    const cropBaseH = sel.nh * baseVp.height;
    const scale = Math.max(2.5, Math.min(6, 1800 / Math.max(cropBaseW, cropBaseH, 1)));
    const fullVp = pdfPage.getViewport({ scale });
    const outW = Math.max(1, Math.round(sel.nw * fullVp.width));
    const outH = Math.max(1, Math.round(sel.nh * fullVp.height));
    const offsetX = -Math.round(sel.nx * fullVp.width);
    const offsetY = -Math.round(sel.ny * fullVp.height);
    const canvas = document.createElement('canvas');
    canvas.width = outW;
    canvas.height = outH;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, outW, outH);
    await pdfPage.render({
      canvasContext: ctx,
      viewport: fullVp,
      transform: [1, 0, 0, 1, offsetX, offsetY],
    }).promise;
    return { base64: canvas.toDataURL('image/jpeg', 0.92).split(',')[1], mime: 'image/jpeg' };
  } catch {
    return null;
  }
}

async function generateAutoCropForImage(dataUrl) {
  try {
    const img = new Image();
    await new Promise((resolve, reject) => {
      img.onload = resolve;
      img.onerror = reject;
      img.src = dataUrl;
    });
    const fullCanvas = document.createElement('canvas');
    fullCanvas.width = img.naturalWidth;
    fullCanvas.height = img.naturalHeight;
    fullCanvas.getContext('2d').drawImage(img, 0, 0);
    const sel = detectRedSignCluster(fullCanvas);
    if (!sel) return null;
    const sx = Math.round(sel.nx * img.naturalWidth);
    const sy = Math.round(sel.ny * img.naturalHeight);
    const sw = Math.max(1, Math.round(sel.nw * img.naturalWidth));
    const sh = Math.max(1, Math.round(sel.nh * img.naturalHeight));
    const targetScale = Math.min(2, 1800 / Math.max(sw, sh, 1));
    const out = document.createElement('canvas');
    out.width = Math.max(1, Math.round(sw * targetScale));
    out.height = Math.max(1, Math.round(sh * targetScale));
    out.getContext('2d').drawImage(img, sx, sy, sw, sh, 0, 0, out.width, out.height);
    return { base64: out.toDataURL('image/jpeg', 0.92).split(',')[1], mime: 'image/jpeg' };
  } catch {
    return null;
  }
}

// Handle PDF or image upload
async function handleFile(file) {
  if (!file) return;
  $('plan-filename').textContent = file.name;
  $('dropzone-empty').classList.add('hidden');
  $('dropzone-preview').classList.remove('hidden');
  $('ai-box').classList.add('hidden');
  $('crop-preview-box').classList.add('hidden');
  state.extractedText = '';
  state.fileName = file.name || '';
  state.pdfCoords = null;
  state.pdfPage = null;
  state.previewDataUrl = null;
  state.cropBase64 = null;
  state.cropMime = null;
  state.autoCropBase64 = null;
  state.autoCropMime = null;
  state.aiInfo = null;
  state.closurePts = [];
  state.extraClosureSegments = [];
  state.detourPts = [];
  redrawUserLines();

  if (file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf')) {
    setStatus('Indlæser PDF-skilteplan...');
    try {
      const pdfjs = await import(PDFJS_CDN);
      pdfjs.GlobalWorkerOptions.workerSrc = PDFJS_WORKER;
      const buf = await file.arrayBuffer();
      const pdf = await pdfjs.getDocument({ data: buf }).promise;
      const page = await pdf.getPage(1);
      const baseVp = page.getViewport({ scale: 1 });
      const scale = Math.min(3.5, 2800 / Math.max(baseVp.width, baseVp.height, 1));
      const viewport = page.getViewport({ scale });
      const canvas = document.createElement('canvas');
      canvas.width = viewport.width;
      canvas.height = viewport.height;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, viewport }).promise;
      const previewUrl = canvas.toDataURL('image/jpeg', 0.9);
      $('plan-preview-img').src = previewUrl;
      state.previewDataUrl = previewUrl;
      state.pdfPage = page;

      // Always send sharp, margin-trimmed rendered image instead of raw application/pdf
      // (Gemini internally rasterizes raw PDF pages at low resolution, blurring small O45 signs)
      const trimmedCanvas = trimCanvasWhiteMargins(canvas);
      const aiUrl = trimmedCanvas === canvas ? previewUrl : trimmedCanvas.toDataURL('image/jpeg', 0.92);
      state.imageBase64 = aiUrl.split(',')[1];
      state.imageMime = 'image/jpeg';

      // Automatically build a crisp high-res close-up around red sign clusters (O45/C21)
      const autoCrop = await generateAutoCropForPdf(page, canvas);
      if (autoCrop) {
        state.autoCropBase64 = autoCrop.base64;
        state.autoCropMime = autoCrop.mime;
      }

      const textContent = await page.getTextContent();
      state.extractedText = textContent.items.map((i) => i.str).join(' ');
      const coords = extractCoordsFromText(state.extractedText);
      if (coords) {
        state.pdfCoords = coords;
        setCenter(coords.lat, coords.lon, true);
        setStatus(`Koordinater fundet i PDF: ${coords.lat.toFixed(6)}, ${coords.lon.toFixed(6)}`);
      } else {
        setStatus('PDF indlæst. Angiv adresse/koordinater eller brug Gemini AI i Indstillinger.');
      }
    } catch (err) {
      setStatus(`Kunne ikke læse PDF: ${err.message}`, true);
      return;
    }
  } else {
    const reader = new FileReader();
    await new Promise((resolve) => {
      reader.onload = () => {
        const dataUrl = reader.result;
        $('plan-preview-img').src = dataUrl;
        state.previewDataUrl = dataUrl;
        state.pdfPage = null;
        state.imageBase64 = dataUrl.split(',')[1];
        state.imageMime = file.type || 'image/png';
        resolve();
      };
      reader.readAsDataURL(file);
    });
    const autoCrop = await generateAutoCropForImage(state.previewDataUrl);
    if (autoCrop) {
      state.autoCropBase64 = autoCrop.base64;
      state.autoCropMime = autoCrop.mime;
    }
  }

  // Show AI analysis button if a key is available (user can fill in extra info first)
  const localKey = localStorage.getItem(GEMINI_KEY_STORAGE) || '';
  if (localKey || state.hasServerGeminiKey) {
    $('ai-action-row').classList.remove('hidden');
    setStatus('Skilteplan indlæst. Tilføj evt. yderligere info og klik "Analysér skilteplan med Gemini".');
  } else {
    $('ai-action-row').classList.add('hidden');
  }
}

$('btn-run-ai').addEventListener('click', async () => {
  if (!state.imageBase64) return;
  const localKey = localStorage.getItem(GEMINI_KEY_STORAGE) || '';
  if (!localKey && !state.hasServerGeminiKey) {
    $('settings-dialog').showModal();
    return;
  }
  const btn = $('btn-run-ai');
  const origLabel = btn.textContent;
  btn.disabled = true;
  btn.classList.add('is-loading');
  btn.textContent = 'Analyserer med Gemini...';
  try {
    await runAiAnalysis(localKey);
  } finally {
    btn.disabled = false;
    btn.classList.remove('is-loading');
    btn.textContent = origLabel;
  }
});

async function runAiAnalysis(localKey) {
  const aiBox = $('ai-box');
  aiBox.textContent = '🤖 Analyserer skilteplan med Gemini...';
  aiBox.classList.remove('hidden');
  aiBox.classList.add('is-loading');
  const extraInfo = $('extra-info-input')?.value.trim() || '';
  const combinedText = [
    state.fileName ? `Filnavn: ${state.fileName}` : '',
    state.extractedText,
    extraInfo ? `Ekstra info: ${extraInfo}` : '',
  ]
    .filter(Boolean)
    .join('\n');
  try {
    const effCropBase64 = state.cropBase64 || state.autoCropBase64;
    const effCropMime = state.cropBase64 ? state.cropMime : state.autoCropMime;
    let info;
    if (state.hasServerApi) {
      const resp = await fetch('/api/analyze-plan', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(localKey ? { 'x-gemini-key': localKey } : {}),
        },
        body: JSON.stringify({
          imageBase64: state.imageBase64,
          mimeType: state.imageMime,
          cropBase64: effCropBase64,
          cropMime: effCropMime,
          extractedText: combinedText,
        }),
      });
      if (!resp.ok) throw new Error((await resp.json()).error || 'AI-fejl');
      info = await resp.json();
    } else {
      info = await callGeminiDirect(
        localKey,
        state.imageBase64,
        state.imageMime,
        combinedText,
        (model) => {
          aiBox.textContent = `🤖 Analyserer skilteplan med ${model}${effCropBase64 ? ' (inkl. nærbillede)' : ''}...`;
        },
        effCropBase64,
        effCropMime
      );
    }

    state.aiInfo = info;
    let locatedVia = await locateFromAiInfo(info);

    // Pass 2: Visual Map Grounding against a real stitched OpenStreetMap tile image with 0-1000 coordinate grid
    if (locatedVia && (localKey || state.hasServerGeminiKey)) {
      try {
        aiBox.textContent = '🗺️ Finjusterer spærring mod OpenStreetMap-kort...';
        const groundedVia = await refineClosureWithOsmVisualGround(localKey, info, (msg) => {
          aiBox.textContent = msg;
        });
        if (groundedVia) locatedVia = groundedVia;
      } catch {}
    }

    renderAiBox(info, '🤖 AI-aflæsning', locatedVia);
    setStatus(
      locatedVia
        ? `Skilteplan aflæst — punkt sat via ${locatedVia}. Ret evt. punktet eller tegn strækning og klik "Tjek busruter".`
        : 'Skilteplan aflæst, men adressen kunne ikke findes på kortet. Tegn den spærrede strækning direkte på kortet.'
    );
  } catch (err) {
    const overloadHint = /503|timeout/i.test(err.message)
      ? ' — Google Gemini er midlertidigt overbelastet. Prøv igen om lidt, eller brug M365 Copilot / tegn direkte på kortet.'
      : '';
    aiBox.textContent = `AI-analyse fejlede: ${err.message}${overloadHint}`;
  } finally {
    aiBox.classList.remove('is-loading');
  }
}

function renderAiBox(info, labelPrefix, locatedVia = '') {
  const aiBox = $('ai-box');
  const signsText = Array.isArray(info.signsFound) && info.signsFound.length ? info.signsFound.join(', ') : '';
  const o45Text =
    Array.isArray(info.closureLocations) && info.closureLocations.length ? info.closureLocations.join(' | ') : '';
  const headline = info.address || info.closedStreet || info.title || 'Skilteplan';
  const locSummary = locatedVia ? `📍 ${locatedVia}` : '⚠️ Ikke fundet automatisk — tegn strækningen på kortet';
  const rows = [
    info.title ? `<div><b>Plan:</b> ${info.title}</div>` : '',
    info.address ? `<div><b>Adresse:</b> ${info.address}</div>` : '',
    o45Text ? `<div><b>O45-spærringer:</b> ${o45Text}</div>` : '',
    info.closedStreet ? `<div><b>Spærret vej:</b> ${info.closedStreet}</div>` : '',
    info.closedDescription ? `<div><b>Strækning:</b> ${info.closedDescription}</div>` : '',
    info.detourDescription ? `<div><b>Omkørsel:</b> ${info.detourDescription}</div>` : '',
    info.blindVejInfo ? `<div><b>Blind vej:</b> ${info.blindVejInfo}</div>` : '',
    signsText ? `<div><b>Fundne skilte:</b> ${signsText}</div>` : '',
    `<div><b>Kortpunkt:</b> ${locSummary}</div>`,
  ].filter(Boolean);

  aiBox.innerHTML = `
    <details class="ai-details">
      <summary title="Klik for at se alle detaljer fra AI-aflæsningen">
        <div class="ai-summary-main">
          <span class="ai-summary-title">${labelPrefix.split(' ')[0]} ${headline}</span>
          <span class="ai-summary-sub">${locSummary}</span>
        </div>
        <span class="ai-summary-toggle">
          <span class="ai-toggle-more">Detaljer</span>
          <span class="ai-toggle-less">Skjul</span>
          <span class="ai-summary-chev">▾</span>
        </span>
      </summary>
      <div class="ai-details-body">
        ${rows.join('')}
      </div>
    </details>
  `;
  aiBox.classList.remove('hidden');
}

const DANISH_SIGNS_GUIDE = `Dansk skilteliste til vejarbejde (afmærkningsbekendtgørelsen):
- HØJESTE PRIORITET — SKILTETS FAKTISKE PLACERING, PIL & VEJNAVNESKIFT VED KRYDS: Ignorér vejnavnet i projektets overskrift/titel OG i filnavnet på almindelige skilteplaner (brug KUN filnavn som vejnavne-hint på NT-omlægningskort med NT-logo)! Mange danske gader skifter navn på hver side af en krydsende hovedvej (fx "Lundevej" vest for Barfredsvej bliver til "Fasanvej" øst for Barfredsvej mod Ørnevej — og begge sider kan have husnummer 4-6!). Kig derfor altid visuelt på selve kortet, følg pilen fra hvert O45-/C21-skilt ind på den konkrete vej, tjek hvilken SIDE af hovedkrydset spærringen ligger på (mellem hvilke to tværveje/landemærker, fx mellem Barfredsvej og Ørnevej), og angiv altid de to nærmeste krydsende tværveje på hver side af spærringen i "betweenCrossStreets" (fx ["Barfredsvej", "Ørnevej"]).
- O45 (rød/hvid afspærringsbom / spærrebom) markerer de PRÆCISE steder for spærringen! TÆL HVER ENESTE rød/hvide O45-bom på kortet — både vandrette og lodrette — OGSÅ hvis en O45-bom er lille (ofte med små gule lys/prikker) eller står lige under en gul F14-pil eller ved et vejnummer (fx "[585]") uden vejnavn lige ved siden af (følg i så fald vejnummeret/hovedvejen ud på hele planen for at finde vejnavnet, fx "Gærumvej"). Ved længere hovedgade-/bymidte-spærringer (fx byfest): følg hele den spærrede hovedgade ud til BEGGE yderender, så både første og sidste O45-kryds langs hovedgaden + spærrede sideveje kommer med i "closureLocations" (aldrig kun ét punkt i den ene ende). Skriv alle O45-steder i "closureLocations".
- TVÆRVEJS-ENDE & SKJULTE HOVEDVEJSNAVNE: Når en tværvej forbinder to parallelle veje (fx en gennemgående hovedvej i nord og en parallel sidevej/kirkevej i syd), så tjek ALTID hvilken ende af tværvejen O45-bommen faktisk sidder i — forveksl IKKE et O45-kryds oppe på hovedvejen med L11 blind vej eller gule omkørselsskilte nede ved den parallelle sidevej! Hvis et skilt delvist dækker et vejnavn på hovedvejen (fx "...UMVEJ"), så følg den lige hovedvej ud mod venstre/højre på hele planen (Billede 1) for at læse det fulde vejnavn (fx "Tårsvej", "Skærumvej") i stedet for at genbruge en tilstødende sidevejs navn på alle O45-bomme.
- ÅBENT VS. LUKKET KRYDS ("closedIntersections"): Hvis der kun står ÉN O45-bom på sidevejen før en hovedvej (fx på L.P. Houmøllers Vej før Gærumvej, eller på Rimmensgade før Rådhus Allé), er hovedvejen ÅBEN og skal IKKE i "closedIntersections". Hvis der derimod står TO O45-bomme i vinkel/på flere sider af selve krydset (fx både på tværvejen Elias Andersens Vej OG på L.P. Houmøllers Vej ved/syd for krydset), er SELVE KRYDSET spærret — skriv da krydset i "closedIntersections"!
- RUNDT VEJARBEJDER-IKON & NT-OMLÆGNINGSKORT (NT-logo / MapCentia):
  * Et rundt hvidt skilt med sort cirkel og en sort figur der graver med en skovl (ofte sammen med 1-2 rød/hvide O45-spærrebomme direkte på vejen) markerer PRÆCIS hvor spærringen/vejarbejdet er!
  * Små grå tal-skjolde på kortet (fx [158], [200], [81]) og tal forrest i filnavnet (fx "158 Jyllandsvej.pdf", "81_Thomas Morilds Vej.pdf") er BUSRUTENUMRE — de må ALDRIG bruges som husnummer!
  * Den mørkegrå/sorte streg er busrutens normale rute, og den røde stiplede streg er omkørslen. Spærrebommene og vejarbejder-ikonet sidder direkte på den spærrede strækning af den mørkegrå rute-streg.
  * Pas særligt på PARALLELLE HOVEDVEJE (fx Mariagervej ved siden af Jyllandsvej): Tjek nøje hvilken af de parallelle veje den mørkegrå streg + spærrebommene faktisk ligger på (sammenhold vejnavnet langs den grå streg, omkørslen, søer/bassiner/kvarternavne og filnavnet — et vejnavn i filnavnet på et NT-kort er et stærkt hint til den spærrede vej, som du skal verificere visuelt mod kortet).
  * Brug KUN husnumre i "closureLocations" hvis et husnummer rent faktisk står trykt på en bygning/parcel i selve kortet (aldrig busrutenumre eller gæt!). Hvis der ikke står husnumre ved O45-bommen, skriv i stedet de nærmeste RIGTIGE kryds eller nærmeste kvarter/stednavn langs selve den spærrede vej (fx "Jyllandsvej & Kirkedal, 9500 Hobro" eller "Jyllandsvej & Mariagervej, 9500 Hobro"). Skriv KUN "Vej A & Vej B" hvis Vej B faktisk møder eller ligger direkte ved den spærrede vej (aldrig en sidevej til en parallel hovedvej).
- C21 / C22 (rød cirkel med hvid bjælke / indkørsel forbudt), N42/O44 eller røde tværstreger/markeringer hen over en vej (fx på Google Maps-omkørselskort) = fysisk SPÆRRET vej ("closedStreet" / "closedDescription").
- RELATIV PLACERING PÅ LANDEVEJE ("relativeLocation"): Hvis spærringen (røde tværstreger, O45-bomme eller vejarbejder-ikon) ligger ude på en lang vej UDEN synligt husnummer og UDEN en navngivet sidevej lige ved spærringen (fx ved et vandløb/bro mellem to kryds):
  * Opfind IKKE et falsk kryds eller husnummer i "closureLocations".
  * Udfyld i stedet "relativeLocation": {"from": "nærmeste navngivne kryds i den ene ende (Vej A & Vej B, postnr by)", "to": "nærmeste navngivne kryds i den anden ende (Vej A & Vej C, postnr by)", "fraction": <målt tal mellem 0.05 og 0.95>, "sideRoadDir": "west"|"east"|"north"|"south"|null, "closureOffsetFromSideRoad": "north"|"south"|"east"|"west"|"at"|null}.
  * Mål "fraction" NØJAGTIGT visuelt som pixel-forholdet langs vejen på oversigtskortet (Billede 1) fra "from" til spærringen delt med hele strækningen fra "from" til "to" (brug gerne omkørslens start- og slutkryds langs den spærrede vej).
  * Kig nøje i nærbilledet (Billede 2) lige ved spærringen: Hvis en unavngiven sidevej/stikvej grener ud fra den spærrede vej lige ved/under/over spærringen, angiv hvilken retning sidevejen går i ("sideRoadDir": "west", "east", "north" eller "south"), og om spærringen ligger "north", "south", "east", "west" for eller "at" den sidevej ("closureOffsetFromSideRoad"). Ellers sæt begge til null. Hvis spærringen har et rigtigt navngivet kryds eller husnummer i "closureLocations", sæt "relativeLocation" til null.
- L11 / L12 (blåt skilt med hvidt T og rød top) = BLIND VEJ ("blindVejInfo" — vejen er åben frem til spærringen).
- O41 / gule skilte med sort pil eller gul linje = OMKØRSEL ("detourDescription") — må IKKE forveksles med selve spærringen.
- LANDSBYER & POSTBYER ("locality"): Hvis vejarbejdet ligger i en landsby eller mindre by der deler postnummer med en større by (fx "Lendum" i postnummer "9870 Sindal"), SKAL du udfylde "locality": "Lendum" og ALTID medtage landsbynavnet i både "address" og "closureLocations" (fx "Søndergade & Kirkestræde, Lendum, 9870 Sindal") — skriv aldrig kun postbyen "9870 Sindal"! Læs desuden bogstaveringen på små/skrå gadenavne ekstra omhyggeligt (fx "Vaskerivej", "Skærumvej").
- Sæt "address" til den vej, hvor skiltet/spærringen faktisk sidder + evt. landsby + postnr. og by (ikke automatisk hovedvejen fra titlen).`;

const COPILOT_PROMPT = `Aflæs denne vejarbejds-skilteplan og svar KUN med en JSON-kodeblok i dette format (ingen ekstra forklaring):
\`\`\`json
{
  "title": "projektnavn",
  "locality": "landsby/bydel hvis forskellig fra postby (fx Lendum), ellers tom streng",
  "address": "vejnavn + evt. husnr + evt. landsby + postnr + by",
  "lat": null,
  "lon": null,
  "closureLocations": ["præcis adresse/husnr eller vejkryds (Vej A & Vej B, postnr by) ved hvert O45-skilt"],
  "closedIntersections": ["kryds der selv er spærret af 2+ O45-bomme i vinkel (ellers tom liste [])"],
  "betweenCrossStreets": ["nærmeste krydsende tværvej på den ene side af spærringen", "nærmeste krydsende tværvej på den anden side"],
  "relativeLocation": null,
  "signsFound": ["kort liste over hvilke skilte du ser og hvor"],
  "closedStreet": "navn på spærret vej",
  "closedDescription": "præcis strækning der er fysisk spærret (fra-til)",
  "detourDescription": "gul omkørsel hvis vist, ellers tom streng",
  "blindVejInfo": "hvor der er skiltet med blind vej"
}
\`\`\`
${DANISH_SIGNS_GUIDE}
VIGTIGT: "lat" og "lon" må KUN udfyldes hvis præcise GPS-koordinater står skrevet direkte på planen — ellers skal de være null.`;

$('btn-copy-copilot-prompt').addEventListener('click', async () => {
  const extraInfo = $('extra-info-input')?.value.trim() || '';
  const fullPrompt = [
    COPILOT_PROMPT,
    state.fileName ? `Filnavn: ${state.fileName}` : '',
    extraInfo ? `Yderligere info: ${extraInfo}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');
  await navigator.clipboard.writeText(fullPrompt);
  setStatus('Prompt kopieret! Indsæt den i M365 Copilot sammen med din skilteplan.');
});

async function applyCopilotText(raw) {
  const txt = raw.trim();
  if (!txt) return;
  let info = null;
  const jsonMatch = txt.match(/\{[\s\S]*\}/);
  if (jsonMatch) {
    try {
      info = JSON.parse(jsonMatch[0]);
    } catch {}
  }
  if (!info) {
    const coords = extractCoordsFromText(txt);
    if (!coords) {
      setStatus('Kunne ikke finde JSON eller GPS-koordinater i teksten fra Copilot.', true);
      return;
    }
    info = { title: 'M365 Copilot', lat: coords.lat, lon: coords.lon, closedDescription: txt.slice(0, 200) };
  }
  state.aiInfo = info;
  const locatedVia = await locateFromAiInfo(info);
  renderAiBox(info, '💼 M365 Copilot', locatedVia);
  setStatus(
    locatedVia
      ? `Copilot-svar indlæst — punkt sat via ${locatedVia}. Tegn evt. den spærrede strækning på kortet og klik "Tjek busruter".`
      : 'Copilot-svar indlæst, men adressen kunne ikke findes på kortet. Tegn strækningen direkte på kortet.'
  );
}

$('btn-apply-copilot').addEventListener('click', () => applyCopilotText($('copilot-paste-input').value));
$('copilot-paste-input').addEventListener('paste', () => {
  setTimeout(() => applyCopilotText($('copilot-paste-input').value), 50);
});

let cachedFlashModels = null;

async function listGeminiFlashModels(apiKey) {
  if (cachedFlashModels) return cachedFlashModels;
  const fallback = ['gemini-2.5-flash', 'gemini-2.0-flash', 'gemini-flash-latest', 'gemini-2.5-flash-lite'];
  try {
    const resp = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}`
    );
    if (!resp.ok) return fallback;
    const data = await resp.json();
    const candidates = (data.models || [])
      .filter(
        (m) =>
          Array.isArray(m.supportedGenerationMethods) &&
          m.supportedGenerationMethods.includes('generateContent') &&
          /gemini/i.test(m.name) &&
          /flash/i.test(m.name) &&
          !/image|tts|audio|live|thinking|omni/i.test(m.name)
      )
      .map((m) => m.name.replace(/^models\//, ''));
    // Prefer numbered stable models first, then -latest, then preview/exp, then lite
    candidates.sort((a, b) => {
      const rank = (s) => (/lite/i.test(s) ? 3 : /preview|exp/i.test(s) ? 2 : /latest/i.test(s) ? 1 : 0);
      const rDiff = rank(a) - rank(b);
      if (rDiff !== 0) return rDiff;
      return b.localeCompare(a);
    });
    cachedFlashModels = [...new Set([...candidates, ...fallback])];
    return cachedFlashModels;
  } catch {
    return fallback;
  }
}

async function callGeminiDirect(apiKey, imageBase64, mimeType, extractedText, onProgress, cropBase64 = null, cropMime = 'image/jpeg') {
  const cropHint = cropBase64
    ? '\n- VIGTIGT OM BILLEDE 1 + BILLEDE 2 (HØJOPLØSELIGT NÆRBILLEDE): Billede 2 er et skarpt zoom-udsnit af arbejdsområdet. Brug BILLEDE 2 til nøjagtigt at aflæse O45-skilte, pilene og vejnavnene — men tjek ALTID også BILLEDE 1 (hele planen) for yderligere O45-skilte længere oppe/nede ad vejen, som evt. blev skåret af i nærbilledet, så ALLE spærrings-ender kommer med i "closureLocations".'
    : '';
  const prompt = `Du analyserer en dansk vejarbejds-skilteplan. Udtræk som ren JSON:
{"title":"","locality":"","address":"","lat":null,"lon":null,"closureLocations":[],"closedIntersections":[],"betweenCrossStreets":[],"relativeLocation":null,"signsFound":[],"closedStreet":"","closedDescription":"","detourDescription":"","blindVejInfo":""}
${DANISH_SIGNS_GUIDE}
VIGTIGT:
- Start med at tælle ALLE rød/hvide O45-spærrebomme (både vandrette og lodrette — også dem lige under en gul F14-pil eller ved et vejnummer som [585]!), C21-skilte og runde sort/hvide vejarbejder-ikoner (figur med skovl, fx på NT-kort). Hvis en hovedvej ved en O45-bom kun viser et vejnummer (fx 585) i nærbilledet, så find vejens rigtige navn (fx Gærumvej) på billede 1 (hele planen).
- List konkrete skilte og præcis hvor de sidder i "signsFound" (fx "O45 ved L.P. Houmøllers Vej/Gærumvej", "O45 ved Niels Hjørnes Vej", "2x O45 i krydset Elias Andersens Vej").
- Skriv placeringen af hvert O45-skilt / vejarbejder-ikon i "closureLocations" som en REN søgbar adresse eller et rent RIGTIGT kryds — fx "Rimmensgade 20, 9900 Frederikshavn" eller "L.P. Houmøllers Vej & Gærumvej, 9900 Frederikshavn". Skriv ALDRIG ord som "ud for", "ca.", "omkring", intervaller som "nr. 20-25", eller opfundne kryds der ikke mødes på kortet.
- Hvis 2+ O45-bomme står i vinkel omkring selve et kryds (så tværvejen også spærres i krydset), skriv da det kryds i "closedIntersections" (ellers lad "closedIntersections" være []).
- Lad IKKE projektets titel bestemme "closedStreet" eller "address" — brug kun titlen til by og postnummer, og sæt "closedStreet"/"address" ud fra hvor O45-skiltene faktisk sidder.
- "lat" og "lon" MÅ KUN udfyldes hvis præcise GPS-koordinater (WGS84, fx 56.xxxx, 9.xxxx) står skrevet direkte på planen eller i teksten. Ellers SKAL "lat" og "lon" være null!${cropHint}
${extractedText ? `PDF-tekst:\n${extractedText.slice(0, 2500)}` : ''}`;
  const parts = [
    { text: prompt },
    { inline_data: { mime_type: mimeType, data: imageBase64 } },
  ];
  if (cropBase64) {
    parts.push({ inline_data: { mime_type: cropMime || 'image/jpeg', data: cropBase64 } });
  }
  const bodyStr = JSON.stringify({
    contents: [{ parts }],
    generationConfig: { responseMimeType: 'application/json', temperature: 0.1 },
  });

  const tryModel = async (version, model) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 25000);
    try {
      return await fetch(
        `https://generativelanguage.googleapis.com/${version}/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`,
        { method: 'POST', headers: { 'content-type': 'application/json' }, body: bodyStr, signal: controller.signal }
      );
    } finally {
      clearTimeout(timer);
    }
  };

  const models = await listGeminiFlashModels(apiKey);
  let lastError = 'Ingen tilgængelig Gemini Flash-model fundet.';
  for (const model of models.slice(0, 6)) {
    if (onProgress) onProgress(model);
    let resp;
    try {
      resp = await tryModel('v1beta', model);
    } catch (err) {
      lastError = err.name === 'AbortError' ? `Timeout efter 25s (${model})` : err.message;
      continue;
    }
    if (resp.ok) {
      const data = await resp.json();
      return JSON.parse(data.candidates?.[0]?.content?.parts?.[0]?.text || '{}');
    }
    let detail = `HTTP ${resp.status} (${model})`;
    try {
      const errData = await resp.json();
      if (errData?.error?.message) detail += `: ${errData.error.message}`;
    } catch {}
    lastError = detail;
    if (![404, 429, 500, 503].includes(resp.status)) {
      throw new Error(detail);
    }
  }
  throw new Error(lastError);
}

// =========================================================================
// Pass 2: Visual Map Grounding against stitched OpenStreetMap tiles (0-1000 grid)
// =========================================================================
function lonToTileFloat(lon, zoom) {
  return ((lon + 180) / 360) * Math.pow(2, zoom);
}

function latToTileFloat(lat, zoom) {
  const rad = (lat * Math.PI) / 180;
  return ((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * Math.pow(2, zoom);
}

function gridXYToLatLon(x, y, meta) {
  const tx = meta.topLeftTileX + (x / 1000) * meta.spanTiles;
  const ty = meta.topLeftTileY + (y / 1000) * meta.spanTiles;
  const n = Math.pow(2, meta.zoom);
  const lon = (tx / n) * 360 - 180;
  const latRad = Math.atan(Math.sinh(Math.PI * (1 - (2 * ty) / n)));
  const lat = (latRad * 180) / Math.PI;
  return { lat: Number(lat.toFixed(6)), lon: Number(lon.toFixed(6)) };
}

function pickOsmGridConfig() {
  if (state.closurePts.length < 2) {
    // Only a single anchor point from Pass 1 — span is unknown (e.g. long main street / town-center event),
    // so start at zoom 16 (~1.3 km x 1.3 km at 1024x1024 px) instead of zoom 17 (~660 m).
    return { zoom: 16, spanTiles: 4, overpassRadius: 700 };
  }
  const pts = state.closurePts;
  let maxSpan = 0;
  for (let i = 0; i < pts.length; i++) {
    for (let j = i + 1; j < pts.length; j++) {
      const d = distMeters({ lat: pts[i][0], lon: pts[i][1] }, { lat: pts[j][0], lon: pts[j][1] });
      if (d > maxSpan) maxSpan = d;
    }
  }
  if (maxSpan > 3600) return null; // Very long rural corridor (>3.6 km), keep Pass 1
  if (maxSpan > 2200) return { zoom: 14, spanTiles: 3, overpassRadius: 0 };
  if (maxSpan > 900) return { zoom: 15, spanTiles: 3, overpassRadius: 0 };
  if (maxSpan > 420) return { zoom: 16, spanTiles: 4, overpassRadius: 700 };
  return { zoom: 17, spanTiles: 4, overpassRadius: 380 };
}

function extractPreferredStreets(info) {
  const out = [];
  const addParts = (str) => {
    String(str || '')
      .split(/[/+,&]|\bog\b/i)
      .map((s) => s.replace(/\s+\d+[a-z]?$/i, '').trim())
      .filter((s) => s.length >= 3 && !/^\d{4}\b/.test(s))
      .forEach((s) => out.push(s));
  };
  addParts(info?.closedStreet);
  if (info?.address) addParts(String(info.address).split(',')[0]);
  return [...new Set(out)];
}

function latLonToGridXY(lat, lon, meta) {
  const x = ((lonToTileFloat(lon, meta.zoom) - meta.topLeftTileX) / meta.spanTiles) * 1000;
  const y = ((latToTileFloat(lat, meta.zoom) - meta.topLeftTileY) / meta.spanTiles) * 1000;
  return [x, y];
}

async function fetchOsmRoadGraph(centerLat, centerLon, radiusM, meta, preferredStreets = []) {
  if (!radiusM || radiusM <= 0) return { ways: [], junctions: [] };
  const q = `[out:json][timeout:6];way(around:${radiusM},${centerLat.toFixed(5)},${centerLon.toFixed(5)})["highway"];out body geom;`;
  const endpoints = [
    'https://overpass-api.de/api/interpreter',
    'https://lz4.overpass-api.de/api/interpreter',
  ];
  let elements = null;
  for (const url of endpoints) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5500);
      const res = await fetch(url, {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
        body: 'data=' + encodeURIComponent(q),
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (res.ok) {
        const text = await res.text();
        if (text.trim().startsWith('{')) {
          elements = JSON.parse(text).elements || [];
          break;
        }
      }
    } catch {}
  }
  if (!elements) return { ways: [], junctions: [] };

  const skipHw = /^(footway|cycleway|path|steps|pedestrian|proposed|construction|bridleway|track)$/i;
  const ways = elements.filter((e) => {
    const hw = e.tags?.highway || '';
    if (e.type !== 'way' || !hw || skipHw.test(hw)) return false;
    if (hw === 'service' && !e.tags?.name) return false; // keep named service streets like Vaskerivej
    return Array.isArray(e.geometry) && e.geometry.length >= 2;
  });

  const nodeMap = new Map();
  for (const w of ways) {
    const name = w.tags?.name || '';
    const nodes = w.nodes || [];
    for (let i = 0; i < nodes.length; i++) {
      const nid = nodes[i];
      const g = w.geometry[i];
      if (!g) continue;
      if (!nodeMap.has(nid)) {
        nodeMap.set(nid, { nid, lat: g.lat, lon: g.lon, names: new Set(), deg: 0 });
      }
      const rec = nodeMap.get(nid);
      if (name) rec.names.add(name);
      rec.deg += i === 0 || i === nodes.length - 1 ? 1 : 2;
    }
  }

  const preferredNorms = (Array.isArray(preferredStreets) ? preferredStreets : [])
    .map(normStreetName)
    .filter((s) => s.length >= 3);
  const matchesPreferred = (names) =>
    preferredNorms.length > 0 &&
    names.some((n) => {
      const nn = normStreetName(n);
      return Boolean(nn && preferredNorms.some((p) => nn === p || nn.includes(p) || p.includes(nn)));
    });

  // Group connected junction=roundabout ways into one clean roundabout junction each
  const roundaboutWays = ways.filter((w) => w.tags?.junction === 'roundabout');
  const roundaboutNodeIds = new Set();
  const rbVisited = new Set();
  const rawJunctions = [];

  for (let i = 0; i < roundaboutWays.length; i++) {
    if (rbVisited.has(i)) continue;
    const compNodes = new Set();
    const queue = [i];
    rbVisited.add(i);
    while (queue.length) {
      const idx = queue.shift();
      for (const nid of roundaboutWays[idx].nodes || []) {
        compNodes.add(nid);
        roundaboutNodeIds.add(nid);
      }
      for (let j = 0; j < roundaboutWays.length; j++) {
        if (rbVisited.has(j)) continue;
        if ((roundaboutWays[j].nodes || []).some((nid) => compNodes.has(nid))) {
          rbVisited.add(j);
          queue.push(j);
        }
      }
    }
    const coords = [];
    const rbNames = new Set();
    for (const nid of compNodes) {
      const rec = nodeMap.get(nid);
      if (!rec) continue;
      coords.push(rec);
      rec.names.forEach((n) => rbNames.add(n));
    }
    if (!coords.length) continue;
    const cLat = coords.reduce((s, p) => s + p.lat, 0) / coords.length;
    const cLon = coords.reduce((s, p) => s + p.lon, 0) / coords.length;
    const [x, y] = latLonToGridXY(cLat, cLon, meta);
    if (x >= 35 && x <= 965 && y >= 35 && y <= 965) {
      const names = [...rbNames];
      const rbRadius = Math.max(8, ...coords.map((p) => distMeters({ lat: cLat, lon: cLon }, p)));
      rawJunctions.push({
        lat: cLat,
        lon: cLon,
        x,
        y,
        names,
        deg: Math.max(4, names.length * 2),
        isRoundabout: true,
        roundaboutRadius: Math.round(rbRadius),
        preferred: matchesPreferred(names) ? 1 : 0,
        centerDist: distMeters({ lat: centerLat, lon: centerLon }, { lat: cLat, lon: cLon }),
      });
    }
  }

  for (const rec of nodeMap.values()) {
    if (roundaboutNodeIds.has(rec.nid)) continue;
    if (rec.names.size >= 2 || rec.deg >= 3) {
      const [x, y] = latLonToGridXY(rec.lat, rec.lon, meta);
      if (x >= 35 && x <= 965 && y >= 35 && y <= 965) {
        const names = [...rec.names];
        rawJunctions.push({
          lat: rec.lat,
          lon: rec.lon,
          x,
          y,
          names,
          deg: rec.deg,
          isRoundabout: false,
          roundaboutRadius: 0,
          preferred: matchesPreferred(names) ? 1 : 0,
          centerDist: distMeters({ lat: centerLat, lon: centerLon }, rec),
        });
      }
    }
  }
  rawJunctions.sort(
    (a, b) =>
      b.preferred - a.preferred ||
      (b.isRoundabout ? 1 : 0) - (a.isRoundabout ? 1 : 0) ||
      b.names.length - a.names.length ||
      b.deg - a.deg ||
      a.centerDist - b.centerDist
  );

  // Keep merge distance tight (11 m) so nearby distinct cross-streets (e.g. Kattedamsvej vs Urmagerensvej 17.8 m apart)
  // never overwrite each other; roundabouts are already merged into one center node above.
  const mergeDistM = 11;
  const maxJunctions = meta.zoom <= 16 ? 32 : 36;
  const junctions = [];
  for (const j of rawJunctions) {
    const existing = junctions.find((k) => {
      const limit = k.isRoundabout || j.isRoundabout ? Math.max(18, (k.roundaboutRadius || j.roundaboutRadius || 10) + 6) : mergeDistM;
      return distMeters(k, j) < limit;
    });
    if (existing) {
      j.names.forEach((n) => {
        if (!existing.names.includes(n)) existing.names.push(n);
      });
    } else if (junctions.length < maxJunctions) {
      junctions.push({
        id: 0,
        lat: Number(j.lat.toFixed(6)),
        lon: Number(j.lon.toFixed(6)),
        x: Number(j.x.toFixed(1)),
        y: Number(j.y.toFixed(1)),
        names: j.names,
        isRoundabout: Boolean(j.isRoundabout),
        roundaboutRadius: j.roundaboutRadius || 0,
      });
    }
  }

  // Visual left-to-right, top-to-bottom numbering
  junctions.sort((a, b) => Math.round(a.x / 80) - Math.round(b.x / 80) || a.y - b.y);
  junctions.forEach((j, idx) => {
    j.id = idx + 1;
  });

  return { ways, junctions };
}

function loadImageWithTimeout(url, timeoutMs = 6000) {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    const timer = setTimeout(() => resolve(null), timeoutMs);
    img.onload = () => {
      clearTimeout(timer);
      resolve(img);
    };
    img.onerror = () => {
      clearTimeout(timer);
      resolve(null);
    };
    img.src = url;
  });
}

function computeNonOverlappingBadgePositions(junctions, sizePx, radiusPx) {
  const minDist = radiusPx * 2 + 4;
  const pad = radiusPx + 4;
  const items = junctions.map((j) => {
    const ox = (j.x / 1000) * sizePx;
    const oy = (j.y / 1000) * sizePx;
    return { j, ox, oy, px: ox, py: oy };
  });
  for (let iter = 0; iter < 24; iter++) {
    let moved = false;
    for (let i = 0; i < items.length; i++) {
      for (let k = i + 1; k < items.length; k++) {
        const a = items[i];
        const b = items[k];
        let dx = b.px - a.px;
        let dy = b.py - a.py;
        let d = Math.hypot(dx, dy);
        if (d < minDist) {
          if (d < 0.01) {
            dx = 1;
            dy = 0;
            d = 1;
          }
          const push = (minDist - d) * 0.54;
          const ux = dx / d;
          const uy = dy / d;
          a.px = Math.max(pad, Math.min(sizePx - pad, a.px - ux * push));
          a.py = Math.max(pad, Math.min(sizePx - pad, a.py - uy * push));
          b.px = Math.max(pad, Math.min(sizePx - pad, b.px + ux * push));
          b.py = Math.max(pad, Math.min(sizePx - pad, b.py + uy * push));
          moved = true;
        }
      }
    }
    if (!moved) break;
  }
  return items;
}

async function buildOsmGridReference(centerLat, centerLon, cfg, preferredStreets = []) {
  const { zoom, spanTiles, overpassRadius } = cfg;
  const sizePx = spanTiles * 256; // 1024x1024 at spanTiles=4, 768x768 at spanTiles=3
  const cxTile = lonToTileFloat(centerLon, zoom);
  const cyTile = latToTileFloat(centerLat, zoom);
  const topLeftTileX = cxTile - spanTiles / 2;
  const topLeftTileY = cyTile - spanTiles / 2;
  const meta = { topLeftTileX, topLeftTileY, spanTiles, zoom };

  const minTx = Math.floor(topLeftTileX);
  const maxTx = Math.floor(topLeftTileX + spanTiles);
  const minTy = Math.floor(topLeftTileY);
  const maxTy = Math.floor(topLeftTileY + spanTiles);

  const jobs = [];
  for (let ty = minTy; ty <= maxTy; ty++) {
    for (let tx = minTx; tx <= maxTx; tx++) {
      const url = `https://tile.openstreetmap.org/${zoom}/${tx}/${ty}.png`;
      jobs.push(loadImageWithTimeout(url, 6000).then((img) => ({ tx, ty, img })));
    }
  }

  // Fetch OSM tiles and Overpass road graph in parallel
  const [tiles, graph] = await Promise.all([
    Promise.all(jobs),
    fetchOsmRoadGraph(centerLat, centerLon, overpassRadius, meta, preferredStreets),
  ]);
  const loadedCount = tiles.filter((t) => t.img).length;
  if (loadedCount < Math.floor(spanTiles * spanTiles * 0.6)) return null;

  const canvas = document.createElement('canvas');
  canvas.width = sizePx;
  canvas.height = sizePx;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#f8fafc';
  ctx.fillRect(0, 0, sizePx, sizePx);

  for (const { tx, ty, img } of tiles) {
    if (!img) continue;
    const dx = Math.round((tx - topLeftTileX) * 256);
    const dy = Math.round((ty - topLeftTileY) * 256);
    ctx.drawImage(img, dx, dy, 256, 256);
  }

  // Draw crisp 100..900 blue dashed coordinate grid with white label pills
  ctx.save();
  ctx.strokeStyle = 'rgba(37, 99, 235, 0.38)';
  ctx.lineWidth = 1;
  ctx.setLineDash([4, 4]);
  ctx.font = 'bold 13px "Plus Jakarta Sans", system-ui, sans-serif';
  ctx.textBaseline = 'middle';
  for (let v = 100; v <= 900; v += 100) {
    const pos = (v / 1000) * sizePx;
    ctx.beginPath();
    ctx.moveTo(pos, 0);
    ctx.lineTo(pos, sizePx);
    ctx.moveTo(0, pos);
    ctx.lineTo(sizePx, pos);
    ctx.stroke();

    ctx.setLineDash([]);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.88)';
    ctx.fillRect(pos - 18, 2, 36, 17);
    ctx.fillStyle = '#1d4ed8';
    ctx.textAlign = 'center';
    ctx.fillText(String(v), pos, 11);

    ctx.fillStyle = 'rgba(255, 255, 255, 0.88)';
    ctx.fillRect(2, pos - 9, 36, 17);
    ctx.fillStyle = '#1d4ed8';
    ctx.fillText(String(v), 20, pos);
    ctx.setLineDash([4, 4]);
  }
  ctx.restore();

  // Draw Set-of-Mark numbered junction badges directly onto the OSM map (collision-free)
  if (graph.junctions.length) {
    ctx.save();
    const r = zoom <= 16 ? 9.5 : sizePx >= 900 ? 11 : 9.5;
    const fontSize = zoom <= 16 ? 11 : 12;
    ctx.font = `bold ${fontSize}px "Plus Jakarta Sans", system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const positioned = computeNonOverlappingBadgePositions(graph.junctions, sizePx, r);

    // First draw leader lines & exact junction dots for any badge nudged > 3.5 px away from its junction
    for (const item of positioned) {
      const shift = Math.hypot(item.px - item.ox, item.py - item.oy);
      if (shift > 3.5) {
        ctx.beginPath();
        ctx.moveTo(item.ox, item.oy);
        ctx.lineTo(item.px, item.py);
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 3;
        ctx.stroke();
        ctx.strokeStyle = 'rgba(30, 58, 138, 0.9)';
        ctx.lineWidth = 1.5;
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(item.ox, item.oy, 2.5, 0, Math.PI * 2);
        ctx.fillStyle = '#1e3a8a';
        ctx.fill();
      }
    }

    for (const { j, px, py } of positioned) {
      ctx.beginPath();
      ctx.arc(px, py, r, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(30, 58, 138, 0.92)';
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = '#ffffff';
      ctx.stroke();
      ctx.fillStyle = '#ffffff';
      ctx.fillText(String(j.id), px, py + 0.5);
    }
    ctx.restore();
  }

  let dataUrl;
  try {
    dataUrl = canvas.toDataURL('image/jpeg', 0.9);
  } catch {
    return null;
  }
  return {
    base64: dataUrl.split(',')[1],
    mimeType: 'image/jpeg',
    meta,
    junctions: graph.junctions,
    ways: graph.ways,
  };
}

function buildVisualGroundPrompt(hasCrop, info, junctions = []) {
  const planDesc = hasCrop
    ? 'BILLEDE 1 er hele skilteplanen og BILLEDE 2 er et skarpt nærbillede af spærringen.'
    : 'BILLEDE 1 er skilteplanen.';
  const hintParts = [];
  if (info?.closedStreet) hintParts.push(`Foreløbig vej: ${info.closedStreet}`);
  if (info?.closedDescription) hintParts.push(`Foreløbig beskrivelse: ${info.closedDescription}`);
  const hintLine = hintParts.length ? `\nKontekst fra trin 1: ${hintParts.join(' | ')}` : '';
  const junctionBlock = junctions.length
    ? `\nNUMMEREREDE VEJKRYDS PÅ OPENSTREETMAP-KORTET (mørkeblå nummererede cirkler):\n${junctions
        .map((j) => `#${j.id}: ${j.names.join(' & ') || 'Vejkryds'}${j.isRoundabout ? ' (rundkørsel)' : ''}`)
        .join('\n')}\n`
    : '';
  return `Du sammenligner to kort over det SAMME område i Danmark:
- ${planDesc}
- DET SIDSTE BILLEDE er et skarpt OpenStreetMap-kort over samme område med et blåt koordinatgitter (X: 0..1000 venstre→højre, Y: 0..1000 top→bund)${junctions.length ? ' samt nummererede mørkeblå cirkler (#1, #2, ...) på hvert vejkryds' : ''}.
${junctionBlock}
OPGAVE:
1. Tjek om skilteplanen og OpenStreetMap-kortet viser samme område ("mapMatches": true/false).
2. Find HVER ENESTE fysiske spærring på skilteplanen: rød/hvide O45-spærrebomme (også små bomme med gule lys/prikker eller C21-skilte i den fjerne ende af hovedgaden — tjek NØJE i nærbilledet Billede 2 ved rundkørsler og ved siden af gule omkørselspile, så en lille rød/hvid O45-bom på hovedgaden IKKE forveksles med et rent omkørselsskilt!), røde afspærringsstreger hen over en vej, eller rundt sort/hvidt vejarbejder-ikon (på NT-kort sidder spærringen på den mørkegrå busrute-streg, IKKE på den røde stiplede omkørsel!).
   - IGNORÉR blå L11/L12 "blind vej"-skilte og gule/grønne/røde stiplede omkørsler (fx gule O41/F14-skilte ude på sideveje som Bredgade/Aagade/Skolevej/Kattedamsvej) — de markerer IKKE selve spærringen!
3. Tjek om SAMTLIGE fysiske O45-spærrebomme (IKKE gule omkørselsskilte!) ligger synligt inden for OpenStreetMap-kortet:
   - KUN hvis en fysisk rød/hvid O45-bom ligger uden for kanten af OpenStreetMap-kortet, sæt "needsWiderMap": true og "shiftDirection" ("north"|"south"|"east"|"west"|"northeast"|"northwest"|"southeast"|"southwest"); ellers ALTID "needsWiderMap": false og "shiftDirection": null.
4. Match hver O45-bom / spærring NØJAGTIGT over på OpenStreetMap-kortet (sammenlign husnumre, bygninger, rundkørsler, sideveje, søer, kirker og krydsnumre) og aflæs dens nøjagtige (x, y) i 0..1000 i "o45Markers".
5. Angiv alle fysisk SPÆRREDE vejstrækninger i "closedSegments":
   - INGEN FALSKE BAGVEJS-LØKKER: Forbind ALDRIG to sidevejs-bomme (fx en bom på Kattedamsvej lige øst for Østergade og en bom på Torveallé lige øst for Østergade) ad en parallel bagvej/sidegade (fx Torveallé eller Mortensgade), medmindre der faktisk er spærret langs selve bagvejen! En O45-bom lige ved en sidevejs udmunding i den spærrede hovedgade spærrer kun selve indkørslen (en kort sidegren på 15-35 m fra hovedgadekrydset), IKKE hele sidevejen rundt til næste vej. Forbind derimod HOVEDGADEN hele vejen fra nord-/vest-endens O45-bom til syd-/øst-endens O45-bom!
   - VIGTIG REGEL OM "startNode" OG "endNode": Udfyld KUN "startNode" eller "endNode" med et kryds-ID (#), hvis O45-bommen for DEN ende faktisk står LIGE VED dét kryds (inden for ~25 m)!
     * Hvis en O45-bom står MIDT PÅ VEJEN mellem to kryds (fx på en etape ud for et bestemt husnummer som nr. 20 eller nr. 32/36, langt fra nærmeste kryds), SKAL den ende have "startNode": null (eller "endNode": null), og dens præcise [x, y] aflæst fra husnumrene på OpenStreetMap-kortet SKAL stå i "points" (stræk ALDRIG stregen helt ud til et kryds hvor der kun er L11 blind vej!).
     * Når en ende ER ved et kryds (#): sæt "startOpen": true (eller "endOpen": true) hvis selve krydset er ÅBENT for trafik/omkørsel (fx O45-bom lige før en åben hovedvej eller krydsende vej); sæt false hvis selve krydset er fysisk spærret.
   - KORT SIDEGREN / SIDEVEJ TIL SPÆRRET HOVEDGADE:
     * Hvis en O45-bom står ved et kryds et stykke inde ad en sidevej (fx på Viaduktvej ved Postvænget, vest for den spærrede hovedgade Østergade), skal hele sidevejsstykket forbindes SAMMENHÆNGENDE IND MOD den spærrede hovedgade (sæt "startNode" til sidevejskrydset med "startOpen": true hvis det ydre sidevejskryds er åbent, og "endNode" til krydset på hovedgaden med "endOpen": false fordi hovedgadekrydset ER spærret!) — peg ALDRIG stregen ud i den åbne retning væk fra hovedgaden!
     * Sæt ALDRIG en spærret hovedgade op i 2 adskilte stykker omkring en spærret rundkørsel midt på hovedgaden — lad hovedgaden være ÉT samlet segment fra dens nord-/vest-ende til dens syd-/øst-ende lige gennem den spærrede rundkørsel!
     * Hvis en O45-bom blot står lige ved selve udmundingen (0-12 m) af en åben sidevej ind mod en allerede spærret hovedgade/rundkørsel (fx på Torveallé lige ved rundkørslen, hvor busstoppet og resten af Torveallé er åbent), skal du IKKE tegne en lang 30-40 m arm ud ad den åbne sidevej! Tilføj kun en kort sidegren når O45-bommen faktisk står 15-40 m inde på sidevejen (fx Kammervej NORD for et kryds): sæt "startNode" til kryds-ID'et, "endNode": null, eksakt "roadName", "direction", "metersFromNode" og "points". Sæt "startOpen": false når hovedvejen/krydset ved startNode også er spærret, og "startOpen": true kun når hovedvejen ved startNode er åben.${hintLine}

Svar KUN med ren JSON:
{
  "mapMatches": true,
  "needsWiderMap": false,
  "shiftDirection": null,
  "o45Markers": [{"label": "præcist vejnavn/kryds fra OpenStreetMap-kortet", "x": 500, "y": 500}],
  "closedSegments": [
    {
      "road": "vejnavn(e) fra OpenStreetMap-kortet",
      "roadName": "eksakt navn på sidegren hvis sidegren, ellers tom streng",
      "startNode": null,
      "startOpen": false,
      "endNode": null,
      "endOpen": false,
      "direction": null,
      "metersFromNode": null,
      "points": [[x1, y1], [x2, y2]]
    }
  ],
  "notes": "kort forklaring af det visuelle match"
}`;
}

function compassToVec(dir) {
  const s = String(dir || '').trim().toLowerCase();
  const map = {
    n: [0, 1], north: [0, 1], nord: [0, 1],
    s: [0, -1], south: [0, -1], syd: [0, -1],
    e: [1, 0], east: [1, 0], øst: [1, 0], ost: [1, 0],
    w: [-1, 0], west: [-1, 0], vest: [-1, 0],
    ne: [0.707, 0.707], northeast: [0.707, 0.707], nordøst: [0.707, 0.707], nordost: [0.707, 0.707],
    nw: [-0.707, 0.707], northwest: [-0.707, 0.707], nordvest: [-0.707, 0.707],
    se: [0.707, -0.707], southeast: [0.707, -0.707], sydøst: [0.707, -0.707], sydost: [0.707, -0.707],
    sw: [-0.707, -0.707], southwest: [-0.707, -0.707], sydvest: [-0.707, -0.707],
  };
  return map[s] || null;
}

function traceBranchOnOsmWays(startNode, roadName, dirVec, endHintPt, targetMeters, startOpen, ways) {
  if (!startNode || !Array.isArray(ways) || !ways.length) return null;
  const targetNorm = normStreetName(roadName);
  const refLat = startNode.lat;
  const cos = Math.cos((refLat * Math.PI) / 180);

  let wantVec = dirVec;
  if (!wantVec && endHintPt) {
    const dx = (endHintPt.lon - startNode.lon) * cos;
    const dy = endHintPt.lat - startNode.lat;
    const l = Math.hypot(dx, dy);
    if (l > 1e-7) wantVec = [dx / l, dy / l];
  }

  const branches = [];
  for (const w of ways) {
    const coords = (w.geometry || []).map((g) => [g.lat, g.lon]);
    if (coords.length < 2) continue;
    let bestIdx = -1;
    let bestD = Infinity;
    for (let i = 0; i < coords.length; i++) {
      const d = distMeters(startNode, { lat: coords[i][0], lon: coords[i][1] });
      if (d < bestD) {
        bestD = d;
        bestIdx = i;
      }
    }
    if (bestD > 20 || bestIdx < 0) continue;

    // Extract up to two outgoing rays from bestIdx along this way
    const rays = [];
    if (bestIdx < coords.length - 1) rays.push(coords.slice(bestIdx));
    if (bestIdx > 0) rays.push(coords.slice(0, bestIdx + 1).reverse());

    const wNorm = normStreetName(w.tags?.name || '');
    for (const ray of rays) {
      const rayLen = polyLengthM(ray, refLat);
      if (rayLen < 12) continue;
      const probePt = pointAtPolyDist(ray, Math.min(25, rayLen), refLat);
      const dx = (probePt[1] - ray[0][1]) * cos;
      const dy = probePt[0] - ray[0][0];
      const l = Math.hypot(dx, dy);
      if (l < 1e-7) continue;
      const rVec = [dx / l, dy / l];

      let score = 0;
      if (targetNorm && wNorm) {
        if (wNorm === targetNorm) score += 120;
        else if (wNorm.includes(targetNorm) || targetNorm.includes(wNorm)) score += 90;
        else score -= 40;
      }
      if (wantVec) {
        const dot = rVec[0] * wantVec[0] + rVec[1] * wantVec[1];
        score += dot * 60;
      }
      branches.push({ ray, rayLen, score });
    }
  }

  if (!branches.length) return null;
  branches.sort((a, b) => b.score - a.score);
  const winner = branches[0];
  if (winner.score < -10) return null;

  const span = Math.max(15, Math.min(75, Number(targetMeters) || 30));
  const d0 = startOpen ? Math.min(14, Math.max(0, winner.rayLen - 16)) : 0;
  const d1 = Math.min(winner.rayLen, d0 + span);
  if (d1 - d0 < 10) return null;
  return slicePolyByDistance(winner.ray, d0, d1, refLat);
}

function routeBetweenPtsOnOsmWays(pA, pB, ways, preferredRoadName = '') {
  if (!pA || !pB || !Array.isArray(ways) || !ways.length) return null;
  const directDist = distMeters(pA, pB);
  if (directDist < 6 || directDist > 4500) return null;

  const prefNorms = String(preferredRoadName || '')
    .split(/[/+,&]|\bog\b/i)
    .map(normStreetName)
    .filter((s) => s.length >= 3);
  const matchesPref = (wNorm) =>
    Boolean(wNorm && prefNorms.length && prefNorms.some((p) => wNorm === p || wNorm.includes(p) || p.includes(wNorm)));

  const nodeCoords = new Map();
  const nodePreferred = new Map();
  const nodeServiceOnly = new Map();
  const adj = new Map();

  for (const w of ways) {
    const nodes = w.nodes || [];
    const geom = w.geometry || [];
    if (nodes.length < 2 || geom.length < 2) continue;
    const hw = w.tags?.highway || '';
    const isService = hw === 'service';
    const isRoundabout = w.tags?.junction === 'roundabout';
    const wNorm = normStreetName(w.tags?.name || '');
    const isPref = matchesPref(wNorm);
    const mult = isService ? 4.5 : isPref || isRoundabout ? 0.62 : prefNorms.length === 1 && wNorm ? 1.65 : 1.0;

    for (let i = 0; i < nodes.length; i++) {
      const nid = nodes[i];
      const g = geom[i];
      if (!g) continue;
      if (!nodeCoords.has(nid)) {
        nodeCoords.set(nid, { lat: g.lat, lon: g.lon });
        nodePreferred.set(nid, false);
        nodeServiceOnly.set(nid, isService);
      } else if (!isService) {
        nodeServiceOnly.set(nid, false);
      }
      if (isPref) nodePreferred.set(nid, true);
    }

    for (let i = 0; i < nodes.length - 1; i++) {
      const u = nodes[i];
      const v = nodes[i + 1];
      const cu = nodeCoords.get(u);
      const cv = nodeCoords.get(v);
      if (!cu || !cv || u === v) continue;
      const segM = distMeters(cu, cv);
      const cost = Math.max(0.5, segM) * mult;
      if (!adj.has(u)) adj.set(u, []);
      if (!adj.has(v)) adj.set(v, []);
      adj.get(u).push({ to: v, cost, segM, wNorm, isPref, isRoundabout });
      adj.get(v).push({ to: u, cost, segM, wNorm, isPref, isRoundabout });
    }
  }

  const pickNode = (pt) => {
    let bestNid = null;
    let bestScore = Infinity;
    for (const [nid, c] of nodeCoords) {
      const d = distMeters(pt, c);
      if (d > 65) continue;
      const isP = nodePreferred.get(nid);
      if (!isP && d > 42) continue;
      let score = d;
      if (nodeServiceOnly.get(nid)) score += 30;
      if (isP) score -= 24;
      if (score < bestScore) {
        bestScore = score;
        bestNid = nid;
      }
    }
    return bestNid;
  };

  const startNid = pickNode(pA);
  const endNid = pickNode(pB);
  if (startNid == null || endNid == null || startNid === endNid) return null;

  // Dijkstra on small local road graph (< ~1500 nodes)
  const dist = new Map([[startNid, 0]]);
  const prev = new Map();
  const prevEdge = new Map();
  const visited = new Set();
  const heap = [[0, startNid]];

  while (heap.length) {
    // Extract min
    let minIdx = 0;
    for (let i = 1; i < heap.length; i++) {
      if (heap[i][0] < heap[minIdx][0]) minIdx = i;
    }
    const [curD, u] = heap[minIdx];
    heap[minIdx] = heap[heap.length - 1];
    heap.pop();
    if (visited.has(u)) continue;
    visited.add(u);
    if (u === endNid) break;
    if (curD > Math.max(directDist * 2.4, directDist + 240)) continue;

    for (const edge of adj.get(u) || []) {
      if (visited.has(edge.to)) continue;
      const nd = curD + edge.cost;
      if (nd < (dist.get(edge.to) ?? Infinity)) {
        dist.set(edge.to, nd);
        prev.set(edge.to, u);
        prevEdge.set(edge.to, edge);
        heap.push([nd, edge.to]);
      }
    }
  }

  if (!prev.has(endNid)) return null;
  const nodeSeq = [];
  const edgeSeq = [];
  let cur = endNid;
  while (cur != null) {
    nodeSeq.push(cur);
    const pe = prevEdge.get(cur);
    if (pe) edgeSeq.push(pe);
    cur = prev.get(cur) ?? null;
  }
  nodeSeq.reverse();
  edgeSeq.reverse();

  // Guard against runaway foreign-street tails (e.g. road="Østergade" drifting 300 m onto 3 unrelated side streets)
  let trimStartIdx = 0;
  let trimEndIdx = nodeSeq.length - 1;
  if (prefNorms.length && edgeSeq.length >= 4) {
    let prefDist = 0;
    let firstPrefEdge = -1;
    let lastPrefEdge = -1;
    for (let i = 0; i < edgeSeq.length; i++) {
      if (edgeSeq[i].isPref) {
        prefDist += edgeSeq[i].segM;
        if (firstPrefEdge < 0) firstPrefEdge = i;
        lastPrefEdge = i;
      }
    }
    if (prefDist >= 60 && lastPrefEdge >= 0) {
      // Check trailing edges after lastPrefEdge
      const tailForeignNames = new Set();
      let tailDist = 0;
      for (let i = lastPrefEdge + 1; i < edgeSeq.length; i++) {
        tailDist += edgeSeq[i].segM;
        if (edgeSeq[i].wNorm && !edgeSeq[i].isPref && !edgeSeq[i].isRoundabout) {
          tailForeignNames.add(edgeSeq[i].wNorm);
        }
      }
      if (tailForeignNames.size >= 2 && tailDist > 100) {
        trimEndIdx = lastPrefEdge + 1;
      }
      // Check leading edges before firstPrefEdge
      const headForeignNames = new Set();
      let headDist = 0;
      for (let i = 0; i < firstPrefEdge; i++) {
        headDist += edgeSeq[i].segM;
        if (edgeSeq[i].wNorm && !edgeSeq[i].isPref && !edgeSeq[i].isRoundabout) {
          headForeignNames.add(edgeSeq[i].wNorm);
        }
      }
      if (headForeignNames.size >= 2 && headDist > 100) {
        trimStartIdx = firstPrefEdge;
      }
    }
  }

  const path = [];
  for (let i = trimStartIdx; i <= trimEndIdx; i++) {
    const c = nodeCoords.get(nodeSeq[i]);
    path.push([Number(c.lat.toFixed(6)), Number(c.lon.toFixed(6))]);
  }
  if (path.length < 2) return null;
  const pathLen = polyLengthM(path, pA.lat);
  if (pathLen > Math.max(directDist * 1.9, directDist + 140)) return null;
  return path;
}

async function routeClosurePair(pA, pB, ways = [], preferredRoadName = '') {
  const osmPath = routeBetweenPtsOnOsmWays(pA, pB, ways, preferredRoadName);
  if (osmPath && osmPath.length >= 2) return osmPath;

  const directDist = distMeters(pA, pB);
  const fwd = await snapClosureLineToRoad([pA, pB], 4500);
  const fwdLen = fwd.length >= 2 ? polyLengthM(fwd, pA.lat) : Infinity;
  if (fwdLen > Math.max(directDist * 1.22, directDist + 28)) {
    const rev = await snapClosureLineToRoad([pB, pA], 4500);
    const revLen = rev.length >= 2 ? polyLengthM(rev, pA.lat) : Infinity;
    if (rev.length >= 2 && revLen < fwdLen) {
      return [...rev].reverse();
    }
  }
  return fwd;
}

async function buildPreciseSegmentFromGround(seg, osmGrid, o45Markers = [], sharedNodeIds = new Set()) {
  const junctions = osmGrid.junctions || [];
  const ways = osmGrid.ways || [];
  const byId = new Map(junctions.map((j) => [j.id, j]));
  const segRoadHint = String(seg?.roadName || seg?.road || '').trim();

  // Local, precise check: only infer "open intersection" from an o45Marker label when that marker
  // is actually within 50 m of this node AND the preposition ("før", "vest for", etc.) directly precedes one of node.names.
  // Never force an internal/shared junction between two closed segments to be trimmed open.
  const parsedMarkers = (Array.isArray(o45Markers) ? o45Markers : [])
    .map((m) => {
      const label = String(m?.label || '').toLowerCase();
      const x = Number(m?.x);
      const y = Number(m?.y);
      const pt = Number.isFinite(x) && Number.isFinite(y) && x >= 5 && x <= 995 && y >= 5 && y <= 995
        ? gridXYToLatLon(x, y, osmGrid.meta)
        : null;
      return { label, pt };
    })
    .filter((m) => m.label);

  const labelSaysSideOfNode = (node) => {
    if (!node?.names?.length || !parsedMarkers.length) return false;
    if (sharedNodeIds.has(node.id)) return false;
    return node.names.some((name) => {
      const escaped = name.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const re = new RegExp(`(?:\\b(?:før|vest\\s+for|øst\\s+for|nord\\s+for|syd\\s+for|efter)\\s+)${escaped}`, 'i');
      return parsedMarkers.some((m) => {
        if (m.pt && distMeters(m.pt, node) > 55) return false;
        return re.test(m.label);
      });
    });
  };
  const openInsetForNode = (node) =>
    node?.isRoundabout ? Math.max(16, Math.round((node.roundaboutRadius || 10) + 8)) : 14;

  const rawPts = Array.isArray(seg?.points) ? seg.points : [];
  const latLngPts = [];
  for (const pair of rawPts) {
    const x = Number(Array.isArray(pair) ? pair[0] : pair?.x);
    const y = Number(Array.isArray(pair) ? pair[1] : pair?.y);
    if (Number.isFinite(x) && Number.isFinite(y) && x >= 5 && x <= 995 && y >= 5 && y <= 995) {
      latLngPts.push(gridXYToLatLon(x, y, osmGrid.meta));
    }
  }

  const startNode = seg?.startNode != null ? byId.get(Number(seg.startNode)) : null;
  const endNode = seg?.endNode != null ? byId.get(Number(seg.endNode)) : null;

  // Case A: Main segment anchored between two numbered junctions (e.g. #2 Enghavevej -> #11 Møllegade)
  if (startNode && endNode && startNode.id !== endNode.id) {
    const routePts = await routeClosurePair(startNode, endNode, ways, segRoadHint);
    if (routePts.length >= 2) {
      const refLat = routePts[0][0];
      const totalLen = polyLengthM(routePts, refLat);
      if (totalLen >= 18) {
        let dStart = 0;
        let dEnd = totalLen;
        if (latLngPts.length >= 2) {
          const p0Proj = distanceAlongPolyToPoint(routePts, [latLngPts[0].lat, latLngPts[0].lon], refLat);
          const p1Proj = distanceAlongPolyToPoint(
            routePts,
            [latLngPts[latLngPts.length - 1].lat, latLngPts[latLngPts.length - 1].lon],
            refLat
          );
          if (p0Proj.perpDist <= 35 && p1Proj.perpDist <= 35) {
            const minD = Math.min(p0Proj.distAlong, p1Proj.distAlong);
            const maxD = Math.max(p0Proj.distAlong, p1Proj.distAlong);
            if (maxD - minD >= 12) {
              dStart = minD;
              dEnd = maxD;
            }
          } else if (p0Proj.perpDist <= 35 && p0Proj.distAlong > 8 && p0Proj.distAlong < totalLen - 12) {
            dStart = p0Proj.distAlong;
          } else if (p1Proj.perpDist <= 35 && p1Proj.distAlong > 12 && p1Proj.distAlong < totalLen - 8) {
            dEnd = p1Proj.distAlong;
          }
        }
        // Safety net: if 2 o45Markers themselves lie inside a tighter sub-segment along routePts (e.g. stage closure), clip to them
        if (Array.isArray(o45Markers) && o45Markers.length === 2) {
          const mPts = o45Markers
            .map((m) => ({ x: Number(m?.x), y: Number(m?.y) }))
            .filter((m) => Number.isFinite(m.x) && Number.isFinite(m.y) && m.x >= 5 && m.x <= 995 && m.y >= 5 && m.y <= 995)
            .map((m) => gridXYToLatLon(m.x, m.y, osmGrid.meta));
          if (mPts.length === 2) {
            const m0 = distanceAlongPolyToPoint(routePts, [mPts[0].lat, mPts[0].lon], refLat);
            const m1 = distanceAlongPolyToPoint(routePts, [mPts[1].lat, mPts[1].lon], refLat);
            if (m0.perpDist <= 30 && m1.perpDist <= 30) {
              const mMin = Math.min(m0.distAlong, m1.distAlong);
              const mMax = Math.max(m0.distAlong, m1.distAlong);
              if (mMax - mMin >= 15 && mMax - mMin < dEnd - dStart - 20) {
                dStart = mMin;
                dEnd = mMax;
              }
            }
          }
        }
        // Guarantee open intersection clearance when marked open or locally described as before/side of outer junction
        const isStartOpen = !sharedNodeIds.has(startNode.id) && (Boolean(seg.startOpen) || labelSaysSideOfNode(startNode));
        const isEndOpen = !sharedNodeIds.has(endNode.id) && (Boolean(seg.endOpen) || labelSaysSideOfNode(endNode));
        if (isStartOpen && totalLen > 32) dStart = Math.max(dStart, openInsetForNode(startNode));
        if (isEndOpen && totalLen > 32) dEnd = Math.min(dEnd, totalLen - openInsetForNode(endNode));
        if (dEnd - dStart >= 10) {
          return slicePolyByDistance(routePts, dStart, dEnd, refLat);
        }
      }
    }
  }

  // Case A2: One end at a numbered junction + other end mid-block (e.g. Blåsigvej mid-block -> #14 Holmegårdsvej)
  if ((startNode && !endNode && !seg.direction && latLngPts.length >= 2) || (!startNode && endNode && latLngPts.length >= 2)) {
    const anchorNode = startNode || endNode;
    const anchorOpen =
      !sharedNodeIds.has(anchorNode.id) &&
      (Boolean(startNode ? seg.startOpen : seg.endOpen) || labelSaysSideOfNode(anchorNode));
    const pFirst = latLngPts[0];
    const pLast = latLngPts[latLngPts.length - 1];
    const midPt = distMeters(pFirst, anchorNode) >= distMeters(pLast, anchorNode) ? pFirst : pLast;
    if (distMeters(midPt, anchorNode) >= 18) {
      const routePts = await routeClosurePair(midPt, anchorNode, ways, segRoadHint);
      if (routePts.length >= 2) {
        const refLat = routePts[0][0];
        const totalLen = polyLengthM(routePts, refLat);
        const endTrim = anchorOpen && totalLen > 32 ? openInsetForNode(anchorNode) : 0;
        if (totalLen - endTrim >= 10) {
          return slicePolyByDistance(routePts, 0, totalLen - endTrim, refLat);
        }
      }
    }
  }

  // Case B: Short side-street branch starting from one numbered junction (e.g. Kammervej north from #5, Søndergade SE from #4)
  if (startNode && !endNode && ways.length) {
    const endHintPt = latLngPts.length >= 2 ? latLngPts[latLngPts.length - 1] : null;
    const hintDist = endHintPt ? distMeters(startNode, endHintPt) : null;
    const targetM = Number(seg.metersFromNode) || (hintDist && hintDist >= 12 && hintDist <= 85 ? hintDist : 28);
    const branchStartOpen = !sharedNodeIds.has(startNode.id) && Boolean(seg.startOpen);
    const branchPts = traceBranchOnOsmWays(
      startNode,
      segRoadHint,
      compassToVec(seg.direction),
      endHintPt,
      targetM,
      branchStartOpen,
      ways
    );
    if (branchPts && branchPts.length >= 2) return branchPts;
  }

  // Case C: Fallback to free (x, y) coordinates snapped via undirected OSM graph / clean 2-point OSRM
  if (latLngPts.length >= 2) {
    return await snapPass2Segment(latLngPts, ways, segRoadHint);
  }
  return null;
}

async function callGeminiVisualGround(apiKey, osmGrid, info, onProgress) {
  const effCropBase64 = state.cropBase64 || state.autoCropBase64;
  const effCropMime = state.cropBase64 ? state.cropMime : state.autoCropMime;
  const prompt = buildVisualGroundPrompt(Boolean(effCropBase64), info, osmGrid.junctions);
  if (state.hasServerApi) {
    const resp = await fetch('/api/ground-plan', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(apiKey ? { 'x-gemini-key': apiKey } : {}),
      },
      body: JSON.stringify({
        imageBase64: state.imageBase64,
        mimeType: state.imageMime,
        cropBase64: effCropBase64,
        cropMime: effCropMime,
        osmBase64: osmGrid.base64,
        osmMime: osmGrid.mimeType,
        prompt,
      }),
    });
    if (!resp.ok) return null;
    return await resp.json();
  }

  const parts = [
    { text: prompt },
    { inline_data: { mime_type: state.imageMime, data: state.imageBase64 } },
  ];
  if (effCropBase64) {
    parts.push({ inline_data: { mime_type: effCropMime || 'image/jpeg', data: effCropBase64 } });
  }
  parts.push({ inline_data: { mime_type: osmGrid.mimeType, data: osmGrid.base64 } });

  const bodyStr = JSON.stringify({
    contents: [{ parts }],
    generationConfig: { responseMimeType: 'application/json', temperature: 0.1 },
  });

  const models = await listGeminiFlashModels(apiKey);
  for (const model of models.slice(0, 4)) {
    if (onProgress) onProgress(`🗺️ Finjusterer spærring mod OpenStreetMap (${model})...`);
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 25000);
      const resp = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`,
        { method: 'POST', headers: { 'content-type': 'application/json' }, body: bodyStr, signal: controller.signal }
      );
      clearTimeout(timer);
      if (resp.ok) {
        const data = await resp.json();
        return JSON.parse(data.candidates?.[0]?.content?.parts?.[0]?.text || '{}');
      }
      if (![404, 429, 500, 503].includes(resp.status)) return null;
    } catch {}
  }
  return null;
}

async function snapPointNearestRoadOSRM(pt) {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3500);
    const res = await fetch(
      `https://router.project-osrm.org/nearest/v1/driving/${pt.lon.toFixed(6)},${pt.lat.toFixed(6)}?number=1`,
      { signal: controller.signal }
    );
    clearTimeout(timer);
    if (!res.ok) return [pt.lat, pt.lon];
    const data = await res.json();
    const wp = data.waypoints?.[0];
    if (wp && wp.distance <= 35 && Array.isArray(wp.location)) {
      return [Number(wp.location[1].toFixed(6)), Number(wp.location[0].toFixed(6))];
    }
  } catch {}
  return [pt.lat, pt.lon];
}

async function snapPass2Segment(latLngPts, ways = [], preferredRoadName = '') {
  if (latLngPts.length < 2) return null;
  const pStart = latLngPts[0];
  const pEnd = latLngPts[latLngPts.length - 1];
  const directDist = distMeters(pStart, pEnd);
  if (directDist < 8 || directDist > 4500) return null;

  // Always start with clean 2-point routing (undirected OSM graph first, then bidirectional OSRM)
  // so noisy AI intermediate points never pull the closure into parking lots or side-street detours.
  const twoPt = await routeClosurePair(pStart, pEnd, ways, preferredRoadName);
  const twoPtLen = twoPt.length >= 2 ? polyLengthM(twoPt, pStart.lat) : Infinity;
  if (twoPt.length >= 2 && twoPtLen <= Math.max(directDist * 1.65, directDist + 90)) {
    // Only split via a true corner waypoint if an intermediate point is > 60 m off the direct 2-point route
    if (latLngPts.length > 2) {
      let worstCorner = null;
      let worstPerp = 0;
      for (let i = 1; i < latLngPts.length - 1; i++) {
        const proj = distanceAlongPolyToPoint(twoPt, [latLngPts[i].lat, latLngPts[i].lon], pStart.lat);
        if (proj.perpDist > worstPerp) {
          worstPerp = proj.perpDist;
          worstCorner = latLngPts[i];
        }
      }
      if (worstCorner && worstPerp > 60) {
        const leg1 = await routeClosurePair(pStart, worstCorner, ways, preferredRoadName);
        const leg2 = await routeClosurePair(worstCorner, pEnd, ways, preferredRoadName);
        if (leg1.length >= 2 && leg2.length >= 2) {
          const combined = [...leg1, ...leg2.slice(1)];
          const combLen = polyLengthM(combined, pStart.lat);
          if (combLen <= Math.max(directDist * 2.1, directDist + 160)) return combined;
        }
      }
    }
    return twoPt;
  }
  // Fallback for very short stub streets: snap endpoints directly to nearest road centerline
  const snappedVerts = await Promise.all([pStart, pEnd].map(snapPointNearestRoadOSRM));
  return snappedVerts.length >= 2 ? snappedVerts : null;
}

function healClosureSegments(validSegments, ways = []) {
  if (!Array.isArray(validSegments) || validSegments.length < 2) return validSegments;
  let segs = validSegments.map((s) => ({ ...s, pts: [...s.pts] }));

  // 1. Merge split segments on the same road separated by a short gap (e.g. <= 55 m across a roundabout)
  const shareRoadName = (rA, rB) => {
    const split = (s) =>
      String(s || '')
        .split(/[/+,&]|\bog\b/i)
        .map(normStreetName)
        .filter((x) => x.length >= 3);
    const a = split(rA);
    const b = split(rB);
    return a.some((x) => b.some((y) => x === y || x.includes(y) || y.includes(x)));
  };

  let mergedAny = true;
  while (mergedAny) {
    mergedAny = false;
    for (let i = 0; i < segs.length && !mergedAny; i++) {
      for (let j = i + 1; j < segs.length && !mergedAny; j++) {
        if (!shareRoadName(segs[i].road, segs[j].road)) continue;
        const pA = segs[i].pts;
        const pB = segs[j].pts;
        const pairs = [
          { aEnd: pA[pA.length - 1], bEnd: pB[0], revA: false, revB: false },
          { aEnd: pA[pA.length - 1], bEnd: pB[pB.length - 1], revA: false, revB: true },
          { aEnd: pA[0], bEnd: pB[0], revA: true, revB: false },
          { aEnd: pA[0], bEnd: pB[pB.length - 1], revA: true, revB: true },
        ];
        pairs.sort(
          (u, v) =>
            distMeters({ lat: u.aEnd[0], lon: u.aEnd[1] }, { lat: u.bEnd[0], lon: u.bEnd[1] }) -
            distMeters({ lat: v.aEnd[0], lon: v.aEnd[1] }, { lat: v.bEnd[0], lon: v.bEnd[1] })
        );
        const best = pairs[0];
        const gapM = distMeters({ lat: best.aEnd[0], lon: best.aEnd[1] }, { lat: best.bEnd[0], lon: best.bEnd[1] });
        if (gapM > 1 && gapM <= 65) {
          const bridge = routeBetweenPtsOnOsmWays(
            { lat: best.aEnd[0], lon: best.aEnd[1] },
            { lat: best.bEnd[0], lon: best.bEnd[1] },
            ways,
            segs[i].road
          );
          const partA = best.revA ? [...pA].reverse() : pA;
          const partB = best.revB ? [...pB].reverse() : pB;
          const combined = bridge && bridge.length >= 2
            ? [...partA, ...bridge.slice(1, -1), ...partB]
            : [...partA, ...partB];
          segs[i] = {
            pts: combined,
            len: polyLengthM(combined, combined[0][0]),
            road: segs[i].road || segs[j].road,
          };
          segs.splice(j, 1);
          mergedAny = true;
        }
      }
    }
  }

  // 2. Connect side-street endpoints that stop 2..28 m short of another closed segment while pointing directly toward it
  segs.sort((a, b) => b.len - a.len);
  const cosRef = Math.cos((segs[0].pts[0][0] * Math.PI) / 180);
  for (let i = 1; i < segs.length; i++) {
    const pts = segs[i].pts;
    if (pts.length < 2) continue;
    const tryBridgeEnd = (atStart) => {
      const endPt = atStart ? pts[0] : pts[pts.length - 1];
      const prevPt = atStart ? pts[1] : pts[pts.length - 2];
      const dirX = (endPt[1] - prevPt[1]) * cosRef;
      const dirY = endPt[0] - prevPt[0];
      const dirLen = Math.hypot(dirX, dirY);
      if (dirLen < 1e-7) return;
      let bestTarget = null;
      let bestDist = Infinity;
      for (let k = 0; k < segs.length; k++) {
        if (k === i) continue;
        for (const tp of segs[k].pts) {
          const d = distMeters({ lat: endPt[0], lon: endPt[1] }, { lat: tp[0], lon: tp[1] });
          if (d < bestDist) {
            bestDist = d;
            bestTarget = tp;
          }
        }
      }
      if (!bestTarget || bestDist <= 1.5 || bestDist > 28) return;
      const toX = (bestTarget[1] - endPt[1]) * cosRef;
      const toY = bestTarget[0] - endPt[0];
      const toLen = Math.hypot(toX, toY);
      if (toLen < 1e-7) return;
      const dot = (dirX * toX + dirY * toY) / (dirLen * toLen);
      if (dot > 0.35) {
        const bridge = routeBetweenPtsOnOsmWays(
          { lat: endPt[0], lon: endPt[1] },
          { lat: bestTarget[0], lon: bestTarget[1] },
          ways,
          segs[i].road
        );
        if (atStart) {
          const ext = bridge && bridge.length >= 2 ? [...bridge].reverse().slice(0, -1) : [bestTarget];
          segs[i].pts = [...ext, ...segs[i].pts];
        } else {
          const ext = bridge && bridge.length >= 2 ? bridge.slice(1) : [bestTarget];
          segs[i].pts = [...segs[i].pts, ...ext];
        }
        segs[i].len = polyLengthM(segs[i].pts, segs[i].pts[0][0]);
      }
    };
    tryBridgeEnd(false);
    tryBridgeEnd(true);
  }

  return segs;
}

async function refineClosureWithOsmVisualGround(localKey, info, onProgress) {
  const cfg = pickOsmGridConfig();
  if (!cfg) return null;

  // Compute center of Pass 1 closure (or marker center)
  let centerLat = state.lat;
  let centerLon = state.lon;
  if (state.closurePts.length >= 2) {
    const bounds = L.latLngBounds(state.closurePts);
    const c = bounds.getCenter();
    centerLat = c.lat;
    centerLon = c.lng;
  }

  const preferredStreets = extractPreferredStreets(info);
  let osmGrid = await buildOsmGridReference(centerLat, centerLon, cfg, preferredStreets);
  if (!osmGrid) return null;

  let ground = await callGeminiVisualGround(localKey, osmGrid, info, onProgress);

  // Only auto-widen from zoom 17 -> zoom 16 (~1.3 km x 1.3 km). Never degrade zoom 16 -> zoom 15
  // (at zoom 15, town-center badges become cluttered and free coordinates lose street-level precision).
  const markerNearEdge =
    Array.isArray(ground?.o45Markers) &&
    ground.o45Markers.some((m) => {
      const x = Number(m?.x);
      const y = Number(m?.y);
      return Number.isFinite(x) && Number.isFinite(y) && (x < 55 || x > 945 || y < 55 || y > 945);
    });
  const wantsWider = Boolean(ground?.needsWiderMap) || (ground?.mapMatches === true && markerNearEdge);
  if (wantsWider && cfg.zoom >= 17) {
    const widerCfg = { zoom: 16, spanTiles: 4, overpassRadius: 700 };
    let retryLat = centerLat;
    let retryLon = centerLon;
    const shiftVec = compassToVec(ground?.shiftDirection);
    if (shiftVec) {
      const shiftM = 220;
      retryLat += (shiftVec[1] * shiftM) / 111320;
      retryLon += (shiftVec[0] * shiftM) / (111320 * Math.cos((centerLat * Math.PI) / 180));
    }
    if (onProgress) onProgress('🗺️ Udvider OpenStreetMap-kortet for at få hele spærringen med...');
    const widerGrid = await buildOsmGridReference(retryLat, retryLon, widerCfg, preferredStreets);
    if (widerGrid) {
      const widerGround = await callGeminiVisualGround(localKey, widerGrid, info, onProgress);
      if (widerGround && widerGround.mapMatches === true && Array.isArray(widerGround.closedSegments) && widerGround.closedSegments.length) {
        osmGrid = widerGrid;
        ground = widerGround;
      }
    }
  }

  if (!ground || ground.mapMatches !== true || !Array.isArray(ground.closedSegments) || !ground.closedSegments.length) {
    return null;
  }

  // Detect internal/shared junction nodes referenced by 2+ closed segments so we never carve artificial 14 m gaps into them
  const segList = ground.closedSegments.slice(0, 10);
  const nodeRefCounts = new Map();
  for (const seg of segList) {
    for (const id of [seg?.startNode, seg?.endNode]) {
      if (id != null && Number.isFinite(Number(id))) {
        const num = Number(id);
        nodeRefCounts.set(num, (nodeRefCounts.get(num) || 0) + 1);
      }
    }
  }
  const sharedNodeIds = new Set([...nodeRefCounts.entries()].filter(([, c]) => c >= 2).map(([id]) => id));

  let validSegments = [];
  for (const seg of segList) {
    const snapped = await buildPreciseSegmentFromGround(seg, osmGrid, ground.o45Markers, sharedNodeIds);
    if (snapped && snapped.length >= 2) {
      const segLen = polyLengthM(snapped, snapped[0][0]);
      if (segLen >= 8 && segLen <= 4500) {
        validSegments.push({ pts: snapped, len: segLen, road: String(seg.road || seg.roadName || '').trim() });
      }
    }
  }

  if (!validSegments.length) return null;
  validSegments = healClosureSegments(validSegments, osmGrid.ways);
  validSegments.sort((a, b) => b.len - a.len);

  state.closurePts = validSegments[0].pts;
  state.extraClosureSegments = validSegments.slice(1).map((s) => s.pts);

  const allPts = validSegments.flatMap((s) => s.pts);
  const bounds = L.latLngBounds(allPts);
  const center = bounds.getCenter();
  setCenter(center.lat, center.lng, false);
  redrawUserLines();
  map.fitBounds(bounds, { padding: [55, 55], maxZoom: 17 });

  // Update AI info labels with verified OSM road names when provided
  if (Array.isArray(ground.o45Markers) && ground.o45Markers.length) {
    const verifiedLabels = ground.o45Markers
      .map((m) => String(m?.label || '').trim())
      .filter(Boolean);
    if (verifiedLabels.length) info.closureLocations = verifiedLabels;
  }
  const roadNames = [...new Set(validSegments.map((s) => s.road).filter(Boolean))];
  if (roadNames.length) info.closedStreet = roadNames.join(' + ');

  const markerCount = Array.isArray(ground.o45Markers) ? ground.o45Markers.length : 0;
  return validSegments.length > 1
    ? `OSM-kortmatch (${validSegments.length} spærrede strækninger${markerCount ? `, ${markerCount} O45-skilte` : ''})`
    : `OSM-kortmatch (verificeret direkte på kort${markerCount ? `, ${markerCount} O45-skilte` : ''})`;
}

// Drag & drop events
const dropzone = $('dropzone');
dropzone.addEventListener('click', (e) => {
  if (e.target.closest('button')) return;
  $('file-input').click();
});
$('file-input').addEventListener('change', (e) => handleFile(e.target.files[0]));
dropzone.addEventListener('dragover', (e) => {
  e.preventDefault();
  dropzone.classList.add('dragover');
});
dropzone.addEventListener('dragleave', () => dropzone.classList.remove('dragover'));
dropzone.addEventListener('drop', (e) => {
  e.preventDefault();
  dropzone.classList.remove('dragover');
  handleFile(e.dataTransfer.files[0]);
});

function extractClipboardPlanFile(clipboardData) {
  if (!clipboardData) return null;
  const items = Array.from(clipboardData.items || []);
  for (const item of items) {
    if (item.kind === 'file' && (/^image\//i.test(item.type) || item.type === 'application/pdf')) {
      const file = item.getAsFile();
      if (file) return file;
    }
  }
  const files = Array.from(clipboardData.files || []);
  return files.find((f) => /^image\//i.test(f.type) || f.type === 'application/pdf' || /\.pdf$/i.test(f.name || '')) || null;
}

function handlePlanPaste(e) {
  const file = extractClipboardPlanFile(e.clipboardData);
  if (!file) return;
  e.preventDefault();
  let namedFile = file;
  if (!file.name || /^image\.(png|jpe?g|webp|bmp)$/i.test(file.name)) {
    const ext = (file.type?.split('/')[1] || 'png').replace('jpeg', 'jpg');
    const now = new Date();
    const hh = String(now.getHours()).padStart(2, '0');
    const mm = String(now.getMinutes()).padStart(2, '0');
    try {
      namedFile = new File([file], `Indsat billede ${hh}-${mm}.${ext}`, { type: file.type || 'image/png' });
    } catch {}
  }
  dropzone.classList.add('dragover');
  setTimeout(() => dropzone.classList.remove('dragover'), 250);
  handleFile(namedFile);
}

dropzone.addEventListener('paste', handlePlanPaste);
document.addEventListener('paste', (e) => {
  if (e.target === dropzone || dropzone.contains(e.target)) return;
  handlePlanPaste(e);
});
$('btn-clear-file').addEventListener('click', (e) => {
  e.stopPropagation();
  $('file-input').value = '';
  $('dropzone-preview').classList.add('hidden');
  $('dropzone-empty').classList.remove('hidden');
  $('ai-box').classList.add('hidden');
  $('ai-action-row').classList.add('hidden');
  $('crop-preview-box').classList.add('hidden');
  state.imageBase64 = null;
  state.fileName = '';
  state.previewDataUrl = null;
  state.pdfPage = null;
  state.cropBase64 = null;
  state.cropMime = null;
  state.autoCropBase64 = null;
  state.autoCropMime = null;
  state.pdfCoords = null;
  state.closurePts = [];
  state.extraClosureSegments = [];
  state.detourPts = [];
  redrawUserLines();
});

// High-res Zoom/Crop modal for accurate sign & arrow reading
let cropSel = null; // { nx, ny, nw, nh }
let cropDragStart = null;

function openCropModal(e) {
  if (e) e.stopPropagation();
  if (!state.previewDataUrl) return;
  $('crop-stage-img').src = state.previewDataUrl;
  cropSel = null;
  cropDragStart = null;
  $('crop-rect').classList.add('hidden');
  $('btn-apply-crop').disabled = true;
  $('crop-dialog').showModal();
}

$('btn-open-crop').addEventListener('click', openCropModal);
$('btn-edit-crop').addEventListener('click', openCropModal);
$('btn-cancel-crop').addEventListener('click', () => $('crop-dialog').close());
$('btn-clear-crop').addEventListener('click', () => {
  state.cropBase64 = null;
  state.cropMime = null;
  $('crop-preview-box').classList.add('hidden');
  setStatus('Zoom-udsnit fjernet.');
});

const cropStage = $('crop-stage');
const cropRectEl = $('crop-rect');

function updateCropRectVisual(sel) {
  cropRectEl.style.left = `${(sel.nx * 100).toFixed(2)}%`;
  cropRectEl.style.top = `${(sel.ny * 100).toFixed(2)}%`;
  cropRectEl.style.width = `${(sel.nw * 100).toFixed(2)}%`;
  cropRectEl.style.height = `${(sel.nh * 100).toFixed(2)}%`;
  cropRectEl.classList.remove('hidden');
}

cropStage.addEventListener('pointerdown', (e) => {
  const rect = cropStage.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  cropStage.setPointerCapture(e.pointerId);
  const x = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
  const y = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
  cropDragStart = { x, y };
  cropSel = { nx: x, ny: y, nw: 0, nh: 0 };
  updateCropRectVisual(cropSel);
  $('btn-apply-crop').disabled = true;
});

cropStage.addEventListener('pointermove', (e) => {
  if (!cropDragStart) return;
  const rect = cropStage.getBoundingClientRect();
  const x = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
  const y = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
  cropSel = {
    nx: Math.min(cropDragStart.x, x),
    ny: Math.min(cropDragStart.y, y),
    nw: Math.abs(x - cropDragStart.x),
    nh: Math.abs(y - cropDragStart.y),
  };
  updateCropRectVisual(cropSel);
  $('btn-apply-crop').disabled = cropSel.nw < 0.02 || cropSel.nh < 0.02;
});

cropStage.addEventListener('pointerup', () => {
  cropDragStart = null;
});

$('btn-apply-crop').addEventListener('click', async () => {
  if (!cropSel || cropSel.nw < 0.02 || cropSel.nh < 0.02) return;
  const applyBtn = $('btn-apply-crop');
  applyBtn.disabled = true;
  applyBtn.textContent = 'Gengiver nærbillede...';
  try {
    let cropDataUrl;
    if (state.pdfPage) {
      const baseVp = state.pdfPage.getViewport({ scale: 1 });
      const cropBaseW = cropSel.nw * baseVp.width;
      const cropBaseH = cropSel.nh * baseVp.height;
      const scale = Math.max(2, Math.min(6, 1600 / Math.max(cropBaseW, cropBaseH, 1)));
      const fullVp = state.pdfPage.getViewport({ scale });
      const outW = Math.max(1, Math.round(cropSel.nw * fullVp.width));
      const outH = Math.max(1, Math.round(cropSel.nh * fullVp.height));
      const offsetX = -Math.round(cropSel.nx * fullVp.width);
      const offsetY = -Math.round(cropSel.ny * fullVp.height);
      const canvas = document.createElement('canvas');
      canvas.width = outW;
      canvas.height = outH;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, outW, outH);
      await state.pdfPage.render({
        canvasContext: ctx,
        viewport: fullVp,
        transform: [1, 0, 0, 1, offsetX, offsetY],
      }).promise;
      cropDataUrl = canvas.toDataURL('image/jpeg', 0.92);
    } else {
      const img = new Image();
      await new Promise((resolve, reject) => {
        img.onload = resolve;
        img.onerror = reject;
        img.src = state.previewDataUrl;
      });
      const sx = Math.round(cropSel.nx * img.naturalWidth);
      const sy = Math.round(cropSel.ny * img.naturalHeight);
      const sw = Math.max(1, Math.round(cropSel.nw * img.naturalWidth));
      const sh = Math.max(1, Math.round(cropSel.nh * img.naturalHeight));
      const targetScale = Math.min(2, 1600 / Math.max(sw, sh, 1));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(sw * targetScale));
      canvas.height = Math.max(1, Math.round(sh * targetScale));
      canvas.getContext('2d').drawImage(img, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
      cropDataUrl = canvas.toDataURL('image/jpeg', 0.92);
    }
    state.cropBase64 = cropDataUrl.split(',')[1];
    state.cropMime = 'image/jpeg';
    $('crop-preview-img').src = cropDataUrl;
    $('crop-preview-box').classList.remove('hidden');
    $('crop-dialog').close();
    setStatus('Nærbillede valgt! Klik "Analysér skilteplan med Gemini" for at aflæse med ekstra skarphed.');
  } catch (err) {
    setStatus(`Kunne ikke lave zoom-udsnit: ${err.message}`, true);
  } finally {
    applyBtn.textContent = 'Brug udsnit';
    applyBtn.disabled = false;
  }
});

// Direct browser HAFAS fallback (for GitHub Pages)
async function callHafasDirect(svcReqL) {
  const resp = await fetch('https://www.rejseplan.dk/gate', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      id: `vejarb_${Date.now().toString(36)}`,
      ver: '1.96',
      lang: 'da',
      auth: { type: 'AID', aid: 'nextgen' },
      client: { id: 'HAFAS', type: 'WEB', name: 'Rejseplan', l: 'vs_webapp' },
      svcReqL,
    }),
  });
  if (!resp.ok) throw new Error(`Rejseplanen HTTP ${resp.status}`);
  return resp.json();
}

function decodePoly(str) {
  let index = 0, lat = 0, lng = 0;
  const coords = [];
  while (index < str.length) {
    let b, shift = 0, result = 0;
    do { b = str.charCodeAt(index++) - 63; result |= (b & 0x1f) << shift; shift += 5; } while (b >= 0x20);
    lat += result & 1 ? ~(result >> 1) : result >> 1;
    shift = 0; result = 0;
    do { b = str.charCodeAt(index++) - 63; result |= (b & 0x1f) << shift; shift += 5; } while (b >= 0x20);
    lng += result & 1 ? ~(result >> 1) : result >> 1;
    coords.push([lat / 1e5, lng / 1e5]);
  }
  return coords;
}

function toMetersXY(lat, lon, refLat) {
  const ky = 111320;
  const kx = 111320 * Math.cos((refLat * Math.PI) / 180);
  return [lon * kx, lat * ky];
}

function distPointToSegM(p, a, b, refLat) {
  const [px, py] = toMetersXY(p[0], p[1], refLat);
  const [ax, ay] = toMetersXY(a[0], a[1], refLat);
  const [bx, by] = toMetersXY(b[0], b[1], refLat);
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return Math.hypot(px - ax, py - ay);
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

function segsIntersect(a, b, c, d, refLat) {
  const [ax, ay] = toMetersXY(a[0], a[1], refLat);
  const [bx, by] = toMetersXY(b[0], b[1], refLat);
  const [cx, cy] = toMetersXY(c[0], c[1], refLat);
  const [dx, dy] = toMetersXY(d[0], d[1], refLat);
  const ccw = (p1x, p1y, p2x, p2y, p3x, p3y) =>
    (p3y - p1y) * (p2x - p1x) > (p2y - p1y) * (p3x - p1x);
  return (
    ccw(ax, ay, cx, cy, dx, dy) !== ccw(bx, by, cx, cy, dx, dy) &&
    ccw(ax, ay, bx, by, cx, cy) !== ccw(ax, ay, bx, by, dx, dy)
  );
}

function minDistToTarget(polyA, targetPts, refLat) {
  const polyB = targetPts.length ? targetPts : [[state.lat, state.lon]];
  if (!polyA.length || !polyB.length) return Infinity;
  let minD = Infinity;
  for (let i = 0; i < polyA.length; i++) {
    for (let j = 0; j < polyB.length - 1; j++) {
      const d = distPointToSegM(polyA[i], polyB[j], polyB[j + 1], refLat);
      if (d < minD) minD = d;
    }
    if (polyB.length === 1) {
      const [px, py] = toMetersXY(polyA[i][0], polyA[i][1], refLat);
      const [qx, qy] = toMetersXY(polyB[0][0], polyB[0][1], refLat);
      const d = Math.hypot(px - qx, py - qy);
      if (d < minD) minD = d;
    }
  }
  for (let j = 0; j < polyB.length; j++) {
    for (let i = 0; i < polyA.length - 1; i++) {
      const d = distPointToSegM(polyB[j], polyA[i], polyA[i + 1], refLat);
      if (d < minD) minD = d;
    }
  }
  for (let i = 0; i < polyA.length - 1; i++) {
    for (let j = 0; j < polyB.length - 1; j++) {
      if (segsIntersect(polyA[i], polyA[i + 1], polyB[j], polyB[j + 1], refLat)) {
        return 0;
      }
    }
  }
  return Math.round(minD);
}

function isSparsePoly(poly, refLat) {
  if (poly.length < 2) return false;
  let totalM = 0;
  for (let i = 0; i < poly.length - 1; i++) {
    const [ax, ay] = toMetersXY(poly[i][0], poly[i][1], refLat);
    const [bx, by] = toMetersXY(poly[i + 1][0], poly[i + 1][1], refLat);
    totalM += Math.hypot(bx - ax, by - ay);
  }
  return totalM / (poly.length - 1) > 250;
}

async function snapPolyToRoads(poly) {
  if (poly.length < 2) return poly;
  const dedup = poly.filter((p, idx) => idx === 0 || Math.hypot(p[0] - poly[idx - 1][0], p[1] - poly[idx - 1][1]) > 0.0001);
  if (dedup.length < 2) return poly;
  const step = Math.max(1, Math.ceil(dedup.length / 25));
  const sampled = dedup.filter((_, i) => i % step === 0 || i === dedup.length - 1);
  const coordsStr = sampled.map(([lt, ln]) => `${ln.toFixed(6)},${lt.toFixed(6)}`).join(';');
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6000);
    const res = await fetch(
      `https://router.project-osrm.org/route/v1/driving/${coordsStr}?overview=full&geometries=geojson`,
      { signal: controller.signal }
    );
    clearTimeout(timer);
    if (!res.ok) return poly;
    const data = await res.json();
    const coords = data.routes?.[0]?.geometry?.coordinates;
    if (Array.isArray(coords) && coords.length > poly.length) {
      return coords.map(([ln, lt]) => [lt, ln]);
    }
  } catch {}
  return poly;
}

function getDefaultCheckDates() {
  const now = new Date();
  const base = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if ((base.getMonth() === 11 && base.getDate() >= 19) || base.getMonth() === 6) {
    base.setFullYear(base.getMonth() === 11 ? base.getFullYear() + 1 : base.getFullYear());
    base.setMonth(base.getMonth() === 11 ? 0 : 7);
    base.setDate(11);
  }
  const diffToMon = (1 - base.getDay() + 7) % 7 || 7;
  base.setDate(base.getDate() + diffToMon);
  const fmt = (d) =>
    `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  const days = [];
  for (let i = 0; i < 7; i++) {
    const d = new Date(base);
    d.setDate(base.getDate() + i);
    days.push(fmt(d));
  }
  return days;
}

async function callHafasBatched(reqs, batchSize = 30) {
  const allRes = [];
  for (let i = 0; i < reqs.length; i += batchSize) {
    const chunk = reqs.slice(i, i + batchSize);
    const data = await callHafasDirect(chunk);
    allRes.push(...(data.svcResL || []));
  }
  return allRes;
}

async function checkRoutesDirect({ lat, lon, radius, closedSegment, extraClosedSegments = [], detourSegments }) {
  const locData = await callHafasDirect([
    {
      meth: 'LocGeoPos',
      req: { ring: { cCrd: { x: Math.round(lon * 1e6), y: Math.round(lat * 1e6) }, maxDist: radius }, getStops: true, getPOIs: false, maxLoc: 25 },
      id: '0',
    },
  ]);
  const stops = (locData.svcResL?.[0]?.res?.locL || [])
    .filter((s) => s && s.extId)
    .map((s) => ({ name: s.name, extId: s.extId, lat: s.crd.y / 1e6, lon: s.crd.x / 1e6, dist: s.dist }));
  if (!stops.length) return { stops: [], routes: [] };

  const dates = getDefaultCheckDates();
  const targetStops = stops.slice(0, 12);
  const stbReqs = [];
  for (const d of dates) {
    for (const s of targetStops) {
      stbReqs.push({ meth: 'StationBoard', req: { stbLoc: { extId: s.extId }, type: 'DEP', date: d, time: '053000', dur: 1140, maxJny: 100 }, id: `${d}_${s.extId}` });
    }
  }
  const stbResL = await callHafasBatched(stbReqs);
  const routeMap = new Map();
  stbResL.forEach((res, idx) => {
    const [, stopExtId] = stbReqs[idx].id.split('_');
    const stopObj = targetStops.find((s) => s.extId === stopExtId);
    const prods = res.res?.common?.prodL || [];
    for (const j of res.res?.jnyL || []) {
      const p = prods[j.prodX] || {};
      const key = `${(p.name || 'Ukendt').trim()}|||${(j.dirTxt || '').trim()}`;
      if (!routeMap.has(key)) {
        routeMap.set(key, { lineName: (p.name || 'Ukendt').trim(), dirTxt: (j.dirTxt || '').trim(), sampleJid: j.jid, departures: new Map() });
      }
      if (stopObj && j.stbStop?.dTimeS) {
        const entry = routeMap.get(key);
        if (!entry.departures.has(stopObj.name)) entry.departures.set(stopObj.name, new Set());
        const t = j.stbStop.dTimeS;
        entry.departures.get(stopObj.name).add(`${t.slice(0, 2)}:${t.slice(2, 4)}`);
      }
    }
  });
  const entries = [...routeMap.values()];
  const jnyData = entries.length
    ? await callHafasDirect(entries.map((r, i) => ({ meth: 'JourneyDetails', req: { jid: r.sampleJid, getPolyline: true }, id: String(i) })))
    : { svcResL: [] };

  const allClosurePolys = [
    ...(closedSegment.length >= 2 ? [closedSegment] : []),
    ...(Array.isArray(extraClosedSegments) ? extraClosedSegments.filter((s) => Array.isArray(s) && s.length >= 2) : []),
  ];
  const hasClosureLine = allClosurePolys.length > 0;
  const preparedClosures = hasClosureLine
    ? allClosurePolys.map((seg) => {
        const len = polyLengthM(seg, lat);
        const inset = len >= 35 ? 10 : len >= 30 ? 6 : 0;
        const core = inset > 0 ? trimPolyEnd(trimPolyEnd(seg, inset, false, lat), inset, true, lat) : seg;
        return { full: seg, core };
      })
    : [{ full: closedSegment, core: closedSegment }];

  const routes = await Promise.all(
    (jnyData.svcResL || []).map(async (res, i) => {
      const r = entries[i];
      const locs = res.res?.common?.locL || [];
      const enc = res.res?.common?.polyL?.[0]?.crdEncYX;
      const fullPoly = enc ? decodePoly(enc) : [];
      const nearPoly = fullPoly.filter(([lt, ln]) => Math.hypot(...toMetersXY(lt - lat, ln - lon, lat)) < 6000);
      const snappedNear = isSparsePoly(nearPoly, lat) ? await snapPolyToRoads(nearPoly) : nearPoly;
      const localPoly = snappedNear.filter(([lt, ln]) => Math.hypot(...toMetersXY(lt - lat, ln - lon, lat)) < 4200);
      const polyForCheck = snappedNear.length ? snappedNear : fullPoly;
      const minDistClosure = Math.min(...preparedClosures.map((c) => minDistToTarget(polyForCheck, c.full, lat)));
      const minDistCore = Math.min(...preparedClosures.map((c) => minDistToTarget(polyForCheck, c.core, lat)));
      const minDistDetour = detourSegments.length ? minDistToTarget(polyForCheck, detourSegments[0], lat) : null;
      const isDirect = hasClosureLine ? minDistCore <= 18 : minDistClosure <= 25;
      const impact = isDirect ? 'direct' : minDistClosure <= 220 || (minDistDetour !== null && minDistDetour <= 45) ? 'indirect' : 'unaffected';
      const stopNames = (res.res?.journey?.stopL || []).map((s) => locs[s.locX]?.name).filter(Boolean);
      const depObj = {};
      for (const [k, v] of r.departures) depObj[k] = [...v].sort();
      return { lineName: r.lineName, dirTxt: r.dirTxt, impact, minDistClosure, minDistDetour, contextStops: stopNames.slice(0, 8), departures: depObj, localPoly };
    })
  );
  const order = { direct: 0, indirect: 1, unaffected: 2 };
  routes.sort((a, b) => order[a.impact] - order[b.impact] || a.minDistClosure - b.minDistClosure);
  return { stops, routes };
}

// Run check
$('btn-check').addEventListener('click', async () => {
  setDrawMode(null);
  const btn = $('btn-check');
  const statusEl = $('status-msg');
  const origLabel = btn.textContent;
  btn.disabled = true;
  btn.classList.add('is-loading');
  btn.textContent = 'Tjekker busruter mod Rejseplanen...';
  setStatus('Henter stoppesteder, skoledags-afgange og rutegeometri fra Rejseplanen...');
  statusEl.classList.add('is-loading');

  try {
    const payload = {
      lat: state.lat,
      lon: state.lon,
      radius: Number($('radius-select')?.value) || 2500,
      closedSegment: state.closurePts,
      extraClosedSegments: state.extraClosureSegments,
      detourSegments: state.detourPts.length ? [state.detourPts] : [],
    };

    let data;
    if (state.hasServerApi) {
      const resp = await fetch('/api/check-routes', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      });
      data = await resp.json();
      if (!resp.ok) throw new Error(data.error || 'Fejl ved rutetjek');
    } else {
      data = await checkRoutesDirect(payload);
    }

    state.lastResult = data;
    renderResults(data);
    setStatus(`Tjek fuldført: ${data.stops.length} stoppesteder og ${data.routes.length} ruter/retninger analyseret.`);
  } catch (err) {
    setStatus(`Fejl: ${err.message}`, true);
  } finally {
    btn.disabled = false;
    btn.classList.remove('is-loading');
    btn.textContent = origLabel;
    statusEl.classList.remove('is-loading');
  }
});

function renderResults(data) {
  layerStops.clearLayers();
  layerRoutes.clearLayers();
  layerRouteHighlight.clearLayers();

  data.stops.forEach((s) => {
    L.circleMarker([s.lat, s.lon], {
      radius: 6,
      color: '#1d4ed8',
      fillColor: '#3b82f6',
      fillOpacity: 0.9,
      weight: 2,
    })
      .addTo(layerStops)
      .bindPopup(`<b>${s.name}</b><br/>Afstand: ${s.dist} m`);
  });

  const colors = { direct: '#9333ea', indirect: '#d97706', unaffected: '#15803d' };
  const labels = { direct: 'Direkte berørt', indirect: 'Indirekte / nærhed', unaffected: 'Ikke berørt' };

  const routeLayers = [];
  const quickChips = [];
  const routeItems = new Map();
  let selectedRoute = null;

  function applyRouteHighlight(targetRoute, fitMap = true) {
    layerRouteHighlight.clearLayers();
    if (selectedRoute === targetRoute) {
      selectedRoute = null;
    } else {
      selectedRoute = targetRoute;
    }

    quickChips.forEach(({ chip, impact, lineName }) => {
      const isChipSel = Boolean(
        selectedRoute && selectedRoute.impact === impact && selectedRoute.lineName === lineName
      );
      chip.classList.toggle('selected', isChipSel);
    });

    routeLayers.forEach((entry) => {
      const isSel = selectedRoute === entry.route;
      if (entry.item) entry.item.classList.toggle('selected', isSel);
      if (!selectedRoute) {
        entry.poly.setStyle({
          weight: entry.route.impact === 'direct' ? 5 : 3,
          opacity: entry.route.impact === 'unaffected' ? 0.45 : 0.85,
        });
      } else if (isSel) {
        entry.poly.setStyle({ weight: 7, opacity: 1 });
        L.polyline(entry.route.localPoly, {
          color: '#111827',
          weight: 13,
          opacity: 0.55,
          interactive: false,
        }).addTo(layerRouteHighlight);
        L.polyline(entry.route.localPoly, {
          color: '#ffffff',
          weight: 10,
          opacity: 0.95,
          interactive: false,
        }).addTo(layerRouteHighlight);
        const topPoly = L.polyline(entry.route.localPoly, {
          color: colors[entry.route.impact],
          weight: 6.5,
          opacity: 1,
        })
          .addTo(layerRouteHighlight)
          .bindPopup(
            `<b>${entry.route.lineName}</b> → ${entry.route.dirTxt}<br/>Status: ${labels[entry.route.impact]} (${entry.route.minDistClosure} m)`,
            { autoPan: false }
          );
        topPoly.on('click', () => applyRouteHighlight(entry.route, false));
        const viewCenter = map.getCenter();
        let popupLatLng = entry.route.localPoly[0];
        let bestD = Infinity;
        for (const p of entry.route.localPoly) {
          const d = distMeters({ lat: p[0], lon: p[1] }, { lat: viewCenter.lat, lon: viewCenter.lng });
          if (d < bestD) {
            bestD = d;
            popupLatLng = p;
          }
        }
        topPoly.openPopup(popupLatLng);
      } else {
        entry.poly.setStyle({ weight: 2.5, opacity: 0.18 });
      }
    });
  }

  // Draw unaffected first so direct routes appear on top
  [...data.routes].reverse().forEach((r) => {
    if (r.localPoly?.length > 1) {
      const poly = L.polyline(r.localPoly, {
        color: colors[r.impact],
        weight: r.impact === 'direct' ? 5 : 3,
        opacity: r.impact === 'unaffected' ? 0.45 : 0.85,
      })
        .addTo(layerRoutes)
        .bindPopup(`<b>${r.lineName}</b> → ${r.dirTxt}<br/>Status: ${labels[r.impact]} (${r.minDistClosure} m)`);
      poly.on('click', () => applyRouteHighlight(r, false));
      routeLayers.push({ route: r, poly, item: null });
    }
  });

  const counts = { direct: 0, indirect: 0, unaffected: 0 };
  const uniqueLines = { direct: new Set(), indirect: new Set(), unaffected: new Set() };
  data.routes.forEach((r) => {
    counts[r.impact]++;
    if (r.lineName) uniqueLines[r.impact].add(r.lineName);
  });

  const summaryEl = $('results-summary');
  summaryEl.innerHTML = '';

  const categories = [
    { key: 'direct', title: 'Direkte berørt' },
    { key: 'indirect', title: 'Indirekte / nær' },
    { key: 'unaffected', title: 'Ikke berørt' },
  ];

  categories.forEach(({ key, title }) => {
    const col = document.createElement('div');
    col.className = 'summary-col';

    const pill = document.createElement('div');
    pill.className = `summary-pill ${key}`;
    const num = document.createElement('strong');
    num.textContent = String(counts[key]);
    pill.appendChild(num);
    pill.appendChild(document.createTextNode(title));
    col.appendChild(pill);

    const colBox = document.createElement('div');
    colBox.className = `quick-routes-col ${key}`;
    const sortedLines = [...uniqueLines[key]].sort((a, b) =>
      a.localeCompare(b, 'da', { numeric: true, sensitivity: 'base' })
    );

    if (!sortedLines.length) {
      const empty = document.createElement('span');
      empty.className = 'quick-route-empty';
      empty.textContent = '—';
      colBox.appendChild(empty);
    } else {
      sortedLines.forEach((lineName) => {
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = `quick-route-chip ${key}`;
        chip.textContent = lineName;
        chip.title = `Vis ${lineName} på kortet`;
        chip.addEventListener('click', () => {
          const matchingRoutes = data.routes.filter(
            (r) => r.impact === key && r.lineName === lineName
          );
          if (!matchingRoutes.length) return;
          const targetRoute = matchingRoutes[0];
          const layerMatch = routeLayers.find((x) => x.route === targetRoute);
          if (layerMatch) {
            applyRouteHighlight(targetRoute, false);
          }
        });
        quickChips.push({ chip, impact: key, lineName });
        colBox.appendChild(chip);
      });
    }

    col.appendChild(colBox);
    summaryEl.appendChild(col);
  });

  const list = $('results-list');
  list.innerHTML = '';

  if (!data.routes.length) {
    list.innerHTML = '<p class="muted">Ingen faste busruter fundet inden for søgeradius.</p>';
  }

  data.routes.forEach((r) => {
    const item = document.createElement('div');
    item.className = `route-item ${r.impact}`;
    const depsHtml = Object.entries(r.departures || {})
      .map(([stop, times]) => `<div><b>${stop}:</b> ${times.slice(0, 10).join(', ')}${times.length > 10 ? ' …' : ''}</div>`)
      .join('');

    item.innerHTML = `
      <div class="route-top">
        <span class="route-name">${r.lineName} → ${r.dirTxt}</span>
        <span class="badge ${r.impact}">${labels[r.impact]} (${r.minDistClosure} m)</span>
      </div>
      <div class="route-stops">${r.contextStops.join(' → ')}</div>
      ${depsHtml ? `<div class="route-deps">${depsHtml}</div>` : ''}
    `;
    routeItems.set(r, item);
    const match = routeLayers.find((x) => x.route === r);
    if (match) match.item = item;
    item.addEventListener('click', () => {
      if (match) applyRouteHighlight(r, true);
    });
    list.appendChild(item);
  });

  const resultsCard = $('results-card');
  resultsCard.classList.remove('hidden');
  requestAnimationFrame(() => {
    resultsCard.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
}

// Copy report
$('btn-copy-report').addEventListener('click', async () => {
  if (!state.lastResult) return;
  const labels = { direct: 'DIREKTE BERØRT', indirect: 'INDIREKTE / NÆR', unaffected: 'IKKE BERØRT' };
  const extraInfo = $('extra-info-input')?.value.trim() || '';
  const lines = [
    `Vejarbejde rutetjek (${state.lat.toFixed(6)}, ${state.lon.toFixed(6)})`,
    state.aiInfo?.closedDescription ? `Spærring: ${state.aiInfo.closedDescription}` : '',
    extraInfo ? `Yderligere info: ${extraInfo}` : '',
    '',
    ...state.lastResult.routes.map(
      (r) => `- [${labels[r.impact]}] ${r.lineName} → ${r.dirTxt} (afstand: ${r.minDistClosure} m)`
    ),
  ].filter((x) => x !== null);
  await navigator.clipboard.writeText(lines.join('\n'));
  setStatus('Rapport kopieret til udklipsholder.');
});

// Theme toggle (follows system by default; stores explicit override only when differing from OS)
const COLOR_SCHEME_STORAGE = 'vejarb_color_scheme';
const colorSchemeMeta = document.querySelector('meta[name="color-scheme"]');
const darkMedia = window.matchMedia('(prefers-color-scheme: dark)');

function applyStoredColorScheme() {
  if (!colorSchemeMeta) return;
  try {
    colorSchemeMeta.content = localStorage.getItem(COLOR_SCHEME_STORAGE) || 'light dark';
  } catch {
    colorSchemeMeta.content = 'light dark';
  }
}

$('btn-theme-toggle')?.addEventListener('click', () => {
  if (!colorSchemeMeta) return;
  const sysScheme = darkMedia.matches ? 'dark' : 'light';
  let stored = null;
  try {
    stored = localStorage.getItem(COLOR_SCHEME_STORAGE);
  } catch {}
  const rendered = stored === 'dark' || stored === 'light' ? stored : sysScheme;
  const target = rendered === 'dark' ? 'light' : 'dark';
  try {
    if (target === sysScheme) {
      localStorage.removeItem(COLOR_SCHEME_STORAGE);
      colorSchemeMeta.content = 'light dark';
    } else {
      localStorage.setItem(COLOR_SCHEME_STORAGE, target);
      colorSchemeMeta.content = target;
    }
  } catch {
    colorSchemeMeta.content = target;
  }
});

window.addEventListener('storage', (e) => {
  if (e.key === COLOR_SCHEME_STORAGE) applyStoredColorScheme();
});

// Settings modal
$('btn-settings').addEventListener('click', () => {
  $('gemini-key-input').value = localStorage.getItem(GEMINI_KEY_STORAGE) || '';
  $('settings-dialog').showModal();
});
$('btn-save-settings').addEventListener('click', () => {
  const val = $('gemini-key-input').value.trim();
  if (val) localStorage.setItem(GEMINI_KEY_STORAGE, val);
  else localStorage.removeItem(GEMINI_KEY_STORAGE);
  if (state.imageBase64 && (val || state.hasServerGeminiKey)) {
    $('ai-action-row').classList.remove('hidden');
  } else {
    $('ai-action-row').classList.add('hidden');
  }
  $('settings-dialog').close();
});

// Init: check if local server API is running
(async () => {
  setCenter(state.lat, state.lon, true);
  try {
    const resp = await fetch('/api/config');
    if (resp.ok) {
      const cfg = await resp.json();
      state.hasServerApi = true;
      state.hasServerGeminiKey = Boolean(cfg.hasServerGeminiKey);
    }
  } catch {
    state.hasServerApi = false;
  }
})();
