// Fælles Rejseplanen-rutetjek og geometri for både browser (GitHub Pages) og lokal server.js
// Understøtter flere stoppesteder langs hele spærringen og alle rutevarianter pr. linje/retning (inkl. skolebusser).

const REJSEPLAN_GATE_URL = 'https://www.rejseplan.dk/gate';

export function decodePoly(str) {
  let index = 0;
  let lat = 0;
  let lng = 0;
  const coords = [];
  while (index < str.length) {
    let b;
    let shift = 0;
    let result = 0;
    do {
      b = str.charCodeAt(index++) - 63;
      result |= (b & 0x1f) << shift;
      shift += 5;
    } while (b >= 0x20);
    lat += result & 1 ? ~(result >> 1) : result >> 1;
    shift = 0;
    result = 0;
    do {
      b = str.charCodeAt(index++) - 63;
      result |= (b & 0x1f) << shift;
      shift += 5;
    } while (b >= 0x20);
    lng += result & 1 ? ~(result >> 1) : result >> 1;
    coords.push([lat / 1e5, lng / 1e5]);
  }
  return coords;
}

export function toMetersXY(lat, lon, refLat) {
  const ky = 111320;
  const kx = 111320 * Math.cos((refLat * Math.PI) / 180);
  return [lon * kx, lat * ky];
}

export function distPointToSegM(p, a, b, refLat) {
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

export function segsIntersect(a, b, c, d, refLat) {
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

export function minDistBetweenPolylines(polyA, polyB, refLat) {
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
  return minD;
}

export function polyLengthM(poly, refLat) {
  let sum = 0;
  for (let i = 1; i < poly.length; i++) {
    const [ax, ay] = toMetersXY(poly[i - 1][0], poly[i - 1][1], refLat);
    const [bx, by] = toMetersXY(poly[i][0], poly[i][1], refLat);
    sum += Math.hypot(bx - ax, by - ay);
  }
  return sum;
}

export function trimPolyEnd(poly, trimM, fromEnd, refLat) {
  if (poly.length < 2 || trimM <= 0) return poly;
  const pts = fromEnd ? [...poly].reverse() : [...poly];
  let rem = trimM;
  while (pts.length >= 2 && rem > 0) {
    const [ax, ay] = toMetersXY(pts[0][0], pts[0][1], refLat);
    const [bx, by] = toMetersXY(pts[1][0], pts[1][1], refLat);
    const seg = Math.hypot(bx - ax, by - ay);
    if (seg <= rem) {
      rem -= seg;
      pts.shift();
    } else {
      const f = rem / seg;
      pts[0] = [pts[0][0] + (pts[1][0] - pts[0][0]) * f, pts[0][1] + (pts[1][1] - pts[0][1]) * f];
      rem = 0;
    }
  }
  return fromEnd ? pts.reverse() : pts;
}

function normRoadToken(name) {
  return String(name || '')
    .toLowerCase()
    .replace(/\b\d+[a-z]?\b/g, ' ')
    .replace(/[^a-zæøå0-9]+/g, '')
    .trim();
}

export function trimOsrmRouteToPreferredRoad(route, preferredRoadName = '') {
  const coords = route?.geometry?.coordinates;
  if (!Array.isArray(coords) || coords.length < 2) return null;
  const fullPts = coords.map(([ln, lt]) => [Number(lt.toFixed(6)), Number(ln.toFixed(6))]);
  const prefTokens = String(preferredRoadName || '')
    .split(/[/+,&]|\bog\b/i)
    .map(normRoadToken)
    .filter((s) => s.length >= 3);
  if (!prefTokens.length) return fullPts;

  const steps = (route?.legs || []).flatMap((leg) => (Array.isArray(leg?.steps) ? leg.steps : []));
  if (steps.length < 2) return fullPts;

  const matchesPref = (stepName) => {
    const n = normRoadToken(stepName);
    if (!n) return false;
    return prefTokens.some((p) => n === p || n.includes(p) || p.includes(n));
  };

  let firstMatch = -1;
  let lastMatch = -1;
  let matchedDist = 0;
  for (let i = 0; i < steps.length; i++) {
    const d = Number(steps[i]?.distance) || 0;
    if (matchesPref(steps[i]?.name)) {
      if (firstMatch < 0) firstMatch = i;
      lastMatch = i;
      matchedDist += d;
    }
  }
  const totalDist = Number(route?.distance) || polyLengthM(fullPts, fullPts[0][0]);
  if (firstMatch < 0 || matchedDist < 40 || matchedDist < totalDist * 0.35) return fullPts;

  // Measure leading foreign-named overshoot steps (e.g. 380 m along a cross-road before turning onto target road)
  let leadTrimM = 0;
  let hasNamedLead = false;
  for (let i = 0; i < firstMatch; i++) {
    const nm = normRoadToken(steps[i]?.name);
    const d = Number(steps[i]?.distance) || 0;
    if (nm && !matchesPref(steps[i]?.name)) hasNamedLead = true;
    leadTrimM += d;
  }
  if (!hasNamedLead || leadTrimM > 700 || leadTrimM < 8) leadTrimM = 0;

  // Measure trailing foreign-named overshoot steps (e.g. 30 m onto next cross-road after leaving target road)
  let tailTrimM = 0;
  let hasNamedTail = false;
  for (let i = lastMatch + 1; i < steps.length; i++) {
    const nm = normRoadToken(steps[i]?.name);
    const d = Number(steps[i]?.distance) || 0;
    if (nm && !matchesPref(steps[i]?.name)) hasNamedTail = true;
    tailTrimM += d;
  }
  if (!hasNamedTail || tailTrimM > 700 || tailTrimM < 8) tailTrimM = 0;

  if (!leadTrimM && !tailTrimM) return fullPts;
  const refLat = fullPts[0][0];
  let out = fullPts;
  if (leadTrimM > 0 && polyLengthM(out, refLat) - leadTrimM >= 25) {
    out = trimPolyEnd(out, leadTrimM, false, refLat);
  }
  if (tailTrimM > 0 && polyLengthM(out, refLat) - tailTrimM >= 25) {
    out = trimPolyEnd(out, tailTrimM, true, refLat);
  }
  return out.length >= 2 ? out : fullPts;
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
  const dedup = poly.filter(
    (p, idx) => idx === 0 || Math.hypot(p[0] - poly[idx - 1][0], p[1] - poly[idx - 1][1]) > 0.0001
  );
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

export function getDefaultCheckDates() {
  // Brug alle 7 ugedage (man-søn) i en almindelig uge uden for sommerferie (juli) og juleferie (sidst i dec)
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

async function callHafasGate(svcReqL, extraHeaders = null) {
  const headers = { 'content-type': 'application/json', ...(extraHeaders || {}) };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 22000);
  try {
    const response = await fetch(REJSEPLAN_GATE_URL, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        id: `vejarb_${Date.now().toString(36)}`,
        ver: '1.96',
        lang: 'da',
        auth: { type: 'AID', aid: 'nextgen' },
        client: { id: 'HAFAS', type: 'WEB', name: 'Rejseplan', l: 'vs_webapp' },
        svcReqL,
      }),
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new Error(`Rejseplanen svarede med HTTP ${response.status}.`);
    }
    const data = await response.json();
    if (data.err && data.err !== 'OK') {
      throw new Error(`Rejseplanen API-fejl (${data.err}): ${data.errTxt || 'Ukendt fejl'}`);
    }
    return data;
  } finally {
    clearTimeout(timer);
  }
}

async function callHafasBatched(reqs, batchSize = 25, extraHeaders = null) {
  const allRes = [];
  for (let i = 0; i < reqs.length; i += batchSize) {
    const chunk = reqs.slice(i, i + batchSize);
    const data = await callHafasGate(chunk, extraHeaders);
    allRes.push(...(data.svcResL || []));
  }
  return allRes;
}

function timeBucket(dTimeS) {
  const hhmm = Number(String(dTimeS || '').slice(0, 4));
  if (!Number.isFinite(hhmm)) return 'other';
  if (hhmm >= 630 && hhmm < 845) return 'school_am';
  if (hhmm >= 1300 && hhmm < 1545) return 'school_pm';
  if (hhmm >= 845 && hhmm < 1300) return 'midday';
  return 'offpeak';
}

function formatHHMM(dTimeS) {
  const s = String(dTimeS || '');
  return s.length >= 4 ? `${s.slice(0, 2)}:${s.slice(2, 4)}` : '';
}

export async function checkRoutesShared({
  lat,
  lon,
  radius = 2500,
  closedSegment = [],
  extraClosedSegments = [],
  detourSegments = [],
  extraHeaders = null,
}) {
  const allClosurePolys = [
    ...(Array.isArray(closedSegment) && closedSegment.length >= 2 ? [closedSegment] : []),
    ...(Array.isArray(extraClosedSegments)
      ? extraClosedSegments.filter((s) => Array.isArray(s) && s.length >= 2)
      : []),
  ];
  const hasClosureLine = allClosurePolys.length > 0;

  // 1. Fetch nearby stops (up to 40 so long closures & surrounding stops are covered)
  const locData = await callHafasGate(
    [
      {
        meth: 'LocGeoPos',
        req: {
          ring: { cCrd: { x: Math.round(lon * 1e6), y: Math.round(lat * 1e6) }, maxDist: radius },
          getStops: true,
          getPOIs: false,
          maxLoc: 40,
        },
        id: '0',
      },
    ],
    extraHeaders
  );

  const rawStops = locData.svcResL?.[0]?.res?.locL || [];
  const stops = rawStops
    .filter((s) => s && s.extId && s.crd)
    .map((s) => {
      const sLat = s.crd.y / 1e6;
      const sLon = s.crd.x / 1e6;
      const distToClosure = hasClosureLine
        ? Math.round(
            Math.min(...allClosurePolys.map((poly) => minDistBetweenPolylines([[sLat, sLon]], poly, lat)))
          )
        : s.dist;
      return {
        name: s.name,
        extId: s.extId,
        lat: sLat,
        lon: sLon,
        dist: s.dist,
        distToClosure,
      };
    });

  // Sort by distance to the actual closed stretch (not just center point)
  stops.sort((a, b) => a.distToClosure - b.distToClosure || a.dist - b.dist);

  if (!stops.length) {
    return { stops: [], routes: [], dates: [] };
  }

  // 2. Query StationBoard across up to 20 closest stops:
  //    - Closest 12 stops (or any stop within 800 m of closure): all 7 days (Mon-Sun)
  //    - Outer stops (13..20): Mon, Wed, Sat to catch school/weekday + weekend routes without overloading HAFAS
  const checkDates = getDefaultCheckDates();
  const outerDates = [checkDates[0], checkDates[2], checkDates[5]].filter(Boolean);
  const targetStops = stops.slice(0, 20);
  const stbReqs = [];
  targetStops.forEach((s, idx) => {
    const datesForStop = idx < 12 || s.distToClosure <= 800 ? checkDates : outerDates;
    for (const d of datesForStop) {
      stbReqs.push({
        meth: 'StationBoard',
        req: { stbLoc: { extId: s.extId }, type: 'DEP', date: d, time: '053000', dur: 1140, maxJny: 100 },
        id: `${d}_${s.extId}`,
      });
    }
  });

  const stbResL = await callHafasBatched(stbReqs, 25, extraHeaders);

  // 3. Collect ALL candidate journey variants per (lineName, dirTxt):
  //    Track one candidate JID per (local stop served) AND per time bucket (school_am, school_pm, midday, offpeak)
  //    so school-bus / alternate-street variants are NEVER missed!
  const routeMap = new Map();
  const stopById = new Map(targetStops.map((s) => [s.extId, s]));

  stbResL.forEach((res, idx) => {
    const [, stopExtId] = stbReqs[idx].id.split('_');
    const stopObj = stopById.get(stopExtId);
    const prods = res.res?.common?.prodL || [];
    const jnys = res.res?.jnyL || [];
    for (const j of jnys) {
      const p = prods[j.prodX] || {};
      const lineName = (p.name || 'Ukendt').trim();
      const dirTxt = (j.dirTxt || '').trim();
      const key = `${lineName}|||${dirTxt}`;
      if (!routeMap.has(key)) {
        routeMap.set(key, {
          lineName,
          dirTxt,
          category: p.prodCtx?.catOutL || p.cls || '',
          candidatesByKey: new Map(), // variantSlot -> { jid, sampleTime, stopName }
          departures: new Map(), // stopName -> Set of HH:MM
        });
      }
      const entry = routeMap.get(key);
      const hhmm = formatHHMM(j.stbStop?.dTimeS);
      if (stopObj && hhmm) {
        if (!entry.departures.has(stopObj.name)) entry.departures.set(stopObj.name, new Set());
        entry.departures.get(stopObj.name).add(hhmm);
      }
      if (j.jid) {
        const bucket = timeBucket(j.stbStop?.dTimeS);
        const stopSlot = `stop:${stopExtId}`;
        const bucketSlot = `bucket:${bucket}`;
        if (!entry.candidatesByKey.has(stopSlot)) {
          entry.candidatesByKey.set(stopSlot, { jid: j.jid, sampleTime: hhmm, stopName: stopObj?.name || '' });
        }
        if (!entry.candidatesByKey.has(bucketSlot)) {
          entry.candidatesByKey.set(bucketSlot, { jid: j.jid, sampleTime: hhmm, stopName: stopObj?.name || '' });
        }
      }
    }
  });

  // Deduplicate candidate JIDs per route (cap at 5 diverse journeys per line+direction)
  const jidJobs = [];
  for (const entry of routeMap.values()) {
    const seenJids = new Set();
    const chosen = [];
    // Prefer distinct time buckets first (captures school_am/school_pm), then distinct stops
    const slots = [...entry.candidatesByKey.entries()].sort((a, b) => {
      const aB = a[0].startsWith('bucket:') ? 0 : 1;
      const bB = b[0].startsWith('bucket:') ? 0 : 1;
      return aB - bB;
    });
    for (const [, cand] of slots) {
      if (seenJids.has(cand.jid)) continue;
      seenJids.add(cand.jid);
      chosen.push(cand);
      if (chosen.length >= 5) break;
    }
    for (const cand of chosen) {
      jidJobs.push({ entry, cand });
    }
  }

  const jidReqs = jidJobs.map((job, i) => ({
    meth: 'JourneyDetails',
    req: { jid: job.cand.jid, getPolyline: true },
    id: String(i),
  }));
  const jnyResL = jidReqs.length ? await callHafasBatched(jidReqs, 25, extraHeaders) : [];

  const preparedClosures = hasClosureLine
    ? allClosurePolys.map((seg) => {
        const len = polyLengthM(seg, lat);
        const inset = len >= 35 ? 10 : len >= 30 ? 6 : 0;
        const core = inset > 0 ? trimPolyEnd(trimPolyEnd(seg, inset, false, lat), inset, true, lat) : seg;
        return { full: seg, core };
      })
    : [
        {
          full: closedSegment.length ? closedSegment : [[lat, lon]],
          core: closedSegment.length ? closedSegment : [[lat, lon]],
        },
      ];

  const localStopSet = new Set(stops.map((s) => s.name));
  const impactRank = { direct: 0, indirect: 1, unaffected: 2 };

  // Evaluate each candidate journey
  const evaluated = await Promise.all(
    jnyResL.map(async (res, i) => {
      const { entry, cand } = jidJobs[i];
      const jny = res.res?.journey;
      const locs = res.res?.common?.locL || [];
      const enc = res.res?.common?.polyL?.[0]?.crdEncYX;
      const fullPoly = enc ? decodePoly(enc) : [];

      const nearPoly = fullPoly.filter(([lt, ln]) => Math.hypot(...toMetersXY(lt - lat, ln - lon, lat)) < 6000);
      const snappedNear = isSparsePoly(nearPoly, lat) ? await snapPolyToRoads(nearPoly) : nearPoly;
      const localPoly = snappedNear.filter(([lt, ln]) => Math.hypot(...toMetersXY(lt - lat, ln - lon, lat)) < 4200);
      const polyForCheck = snappedNear.length ? snappedNear : fullPoly;

      const minDistClosure = Math.round(
        Math.min(...preparedClosures.map((c) => minDistBetweenPolylines(polyForCheck, c.full, lat)))
      );
      const minDistCore = Math.round(
        Math.min(...preparedClosures.map((c) => minDistBetweenPolylines(polyForCheck, c.core, lat)))
      );
      let minDistDetour = Infinity;
      for (const det of detourSegments) {
        if (!Array.isArray(det) || !det.length) continue;
        const d = minDistBetweenPolylines(polyForCheck, det, lat);
        if (d < minDistDetour) minDistDetour = d;
      }

      const isDirect = hasClosureLine ? minDistCore <= 18 : minDistClosure <= 25;
      const impact = isDirect
        ? 'direct'
        : minDistClosure <= 220 || minDistDetour <= 45
          ? 'indirect'
          : 'unaffected';

      const stopNames = (jny?.stopL || []).map((s) => locs[s.locX]?.name).filter(Boolean);
      const localStopsHit = stopNames.filter((n) => localStopSet.has(n));
      let firstIdx = stopNames.findIndex((n) => localStopSet.has(n));
      let lastIdx = -1;
      stopNames.forEach((n, idx) => {
        if (localStopSet.has(n)) lastIdx = idx;
      });
      const contextStops =
        firstIdx >= 0
          ? stopNames.slice(Math.max(0, firstIdx - 1), Math.min(stopNames.length, lastIdx + 2))
          : stopNames.slice(0, 8);

      return {
        entry,
        cand,
        impact,
        minDistClosure,
        minDistDetour: Number.isFinite(minDistDetour) ? Math.round(minDistDetour) : null,
        contextStops,
        localStopSignature: localStopsHit.join('|'),
        localPoly,
      };
    })
  );

  // 4. Group evaluated journeys back by (lineName, dirTxt) and keep only genuinely distinct route variants
  //    (same impact + same local stop sequence -> collapse to 1; different local routing/impact -> show as variant!)
  const grouped = new Map();
  for (const ev of evaluated) {
    const key = `${ev.entry.lineName}|||${ev.entry.dirTxt}`;
    if (!grouped.has(key)) grouped.set(key, []);
    grouped.get(key).push(ev);
  }

  const results = [];
  for (const variants of grouped.values()) {
    // Sort most-impacted first
    variants.sort((a, b) => impactRank[a.impact] - impactRank[b.impact] || a.minDistClosure - b.minDistClosure);
    const kept = [];
    for (const v of variants) {
      const dup = kept.find((k) => {
        if (k.impact !== v.impact) return false;
        if (k.localStopSignature && v.localStopSignature && k.localStopSignature === v.localStopSignature) {
          return Math.abs(k.minDistClosure - v.minDistClosure) <= 35;
        }
        return !k.localStopSignature && !v.localStopSignature && Math.abs(k.minDistClosure - v.minDistClosure) <= 35;
      });
      if (!dup) kept.push(v);
    }

    const depObj = {};
    for (const [sName, times] of variants[0].entry.departures) {
      depObj[sName] = [...times].sort();
    }

    const hasMultiple = kept.length > 1;
    kept.forEach((v, idx) => {
      const variantLabel = hasMultiple
        ? `variant ${idx + 1}${v.cand.sampleTime ? ` · bl.a. ${v.cand.sampleTime}` : ''}`
        : '';
      results.push({
        lineName: v.entry.lineName,
        dirTxt: v.entry.dirTxt,
        variantLabel,
        impact: v.impact,
        minDistClosure: v.minDistClosure,
        minDistDetour: v.minDistDetour,
        contextStops: v.contextStops,
        departures: depObj,
        localPoly: v.localPoly,
      });
    });
  }

  results.sort((a, b) => impactRank[a.impact] - impactRank[b.impact] || a.minDistClosure - b.minDistClosure);

  return { stops, routes: results, dates: checkDates };
}
