const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

// Load optional .env
try {
  const envPath = path.join(__dirname, '.env');
  if (fs.existsSync(envPath)) {
    for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/i);
      if (m && !process.env[m[1]]) {
        process.env[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
      }
    }
  }
} catch {}

const PORT = Number(process.env.PORT) || 3001;
const REJSEPLAN_GATE_URL = 'https://www.rejseplan.dk/gate';
const HAFAS_HEADERS = {
  'content-type': 'application/json',
  origin: 'https://www.rejseplan.dk',
  referer: 'https://www.rejseplan.dk/',
};

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

function sendJson(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

function readJsonBody(req, limitBytes = 15 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (c) => {
      total += c.length;
      if (total > limitBytes) {
        reject(new Error('Request body er for stor.'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
      } catch {
        reject(new Error('Ugyldig JSON i request.'));
      }
    });
    req.on('error', reject);
  });
}

async function callHafasGate(svcReqL) {
  const payload = {
    id: `vejarb_${Date.now().toString(36)}`,
    ver: '1.96',
    lang: 'da',
    auth: { type: 'AID', aid: 'nextgen' },
    client: { id: 'HAFAS', type: 'WEB', name: 'Rejseplan', l: 'vs_webapp' },
    svcReqL,
  };
  const response = await fetch(REJSEPLAN_GATE_URL, {
    method: 'POST',
    headers: HAFAS_HEADERS,
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) {
    throw new Error(`Rejseplanen svarede med HTTP ${response.status}.`);
  }
  const data = await response.json();
  if (data.err && data.err !== 'OK') {
    throw new Error(`Rejseplanen API-fejl (${data.err}): ${data.errTxt || 'Ukendt fejl'}`);
  }
  return data;
}

function decodePoly(str) {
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
  const lenSq = dx * dx + dy * dy;
  let t = 0;
  if (lenSq > 0) {
    t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
  }
  const cx = ax + t * dx;
  const cy = ay + t * dy;
  return Math.hypot(px - cx, py - cy);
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

function minDistBetweenPolylines(polyA, polyB, refLat) {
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

function getDefaultCheckDates() {
  // Brug alle 7 ugedage (man-søn) i en almindelig uge uden for sommerferie (juli) og juleferie (sidst i dec)
  const now = new Date();
  const base = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if ((base.getMonth() === 11 && base.getDate() >= 19) || base.getMonth() === 6) {
    base.setFullYear(base.getMonth() === 11 ? base.getFullYear() + 1 : base.getFullYear());
    base.setMonth(base.getMonth() === 11 ? 0 : 7);
    base.setDate(11);
  }
  // Find næste mandag og tag alle 7 dage (man-søn)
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
    const data = await callHafasGate(chunk);
    allRes.push(...(data.svcResL || []));
  }
  return allRes;
}

function compassToVec(dir) {
  const s = String(dir || '').trim().toLowerCase().replace(/[\s_-]+/g, '');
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

function getRouteTravelVectorNearClosure(poly, closurePoly, refLat) {
  if (!Array.isArray(poly) || poly.length < 2 || !Array.isArray(closurePoly) || !closurePoly.length) return null;
  const segs = [];
  let minSegD = Infinity;
  for (let i = 0; i < poly.length - 1; i++) {
    const a = poly[i];
    const b = poly[i + 1];
    const d = minDistBetweenPolylines([a, b], closurePoly, refLat);
    if (d < minSegD) minSegD = d;
    if (d <= 60) {
      const [ax, ay] = toMetersXY(a[0], a[1], refLat);
      const [bx, by] = toMetersXY(b[0], b[1], refLat);
      segs.push({ d, dx: bx - ax, dy: by - ay });
    }
  }
  if (!segs.length) return null;
  const closeSegs = segs.filter((s) => s.d <= 30);
  const chosen = closeSegs.length ? closeSegs : segs.filter((s) => s.d <= minSegD + 20);
  let sumX = 0;
  let sumY = 0;
  for (const s of chosen) {
    sumX += s.dx;
    sumY += s.dy;
  }
  const len = Math.hypot(sumX, sumY);
  if (len < 3) return null;
  return [sumX / len, sumY / len];
}

async function checkRoutes({ lat, lon, radius = 2500, closedSegment = [], extraClosedSegments = [], detourSegments = [], oneWayAllowedDir = '', dates }) {
  const locData = await callHafasGate([
    {
      meth: 'LocGeoPos',
      req: {
        ring: { cCrd: { x: Math.round(lon * 1e6), y: Math.round(lat * 1e6) }, maxDist: radius },
        getStops: true,
        getPOIs: false,
        maxLoc: 25,
      },
      id: '0',
    },
  ]);

  const rawStops = locData.svcResL?.[0]?.res?.locL || [];
  const stops = rawStops
    .filter((s) => s && s.extId)
    .map((s) => ({
      name: s.name,
      extId: s.extId,
      lat: s.crd.y / 1e6,
      lon: s.crd.x / 1e6,
      dist: s.dist,
    }));

  if (!stops.length) {
    return { stops: [], routes: [], dates: [] };
  }

  const checkDates = Array.isArray(dates) && dates.length ? dates : getDefaultCheckDates();
  const targetStops = stops.slice(0, 12);
  const stbReqs = [];
  for (const d of checkDates) {
    for (const s of targetStops) {
      stbReqs.push({
        meth: 'StationBoard',
        req: { stbLoc: { extId: s.extId }, type: 'DEP', date: d, time: '053000', dur: 1140, maxJny: 100 },
        id: `${d}_${s.extId}`,
      });
    }
  }

  const stbResL = await callHafasBatched(stbReqs);
  const routeMap = new Map();

  stbResL.forEach((res, idx) => {
    const reqId = stbReqs[idx].id;
    const [dateStr, stopExtId] = reqId.split('_');
    const stopObj = targetStops.find((s) => s.extId === stopExtId);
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
          sampleJid: j.jid,
          departures: new Map(), // stopName -> Set of HH:MM
        });
      }
      const entry = routeMap.get(key);
      if (stopObj && j.stbStop?.dTimeS) {
        if (!entry.departures.has(stopObj.name)) entry.departures.set(stopObj.name, new Set());
        const t = j.stbStop.dTimeS;
        entry.departures.get(stopObj.name).add(`${t.slice(0, 2)}:${t.slice(2, 4)}`);
      }
    }
  });

  const routeEntries = [...routeMap.values()];
  const jidReqs = routeEntries.map((r, i) => ({
    meth: 'JourneyDetails',
    req: { jid: r.sampleJid, getPolyline: true },
    id: String(i),
  }));

  const jnyData = jidReqs.length ? await callHafasGate(jidReqs) : { svcResL: [] };

  const polyLenM = (poly) => {
    let s = 0;
    for (let i = 1; i < poly.length; i++) {
      const [ax, ay] = toMetersXY(poly[i - 1][0], poly[i - 1][1], lat);
      const [bx, by] = toMetersXY(poly[i][0], poly[i][1], lat);
      s += Math.hypot(bx - ax, by - ay);
    }
    return s;
  };
  const trimEnd = (poly, trimM, fromEnd) => {
    if (poly.length < 2 || trimM <= 0) return poly;
    const pts = fromEnd ? [...poly].reverse() : [...poly];
    let rem = trimM;
    while (pts.length >= 2 && rem > 0) {
      const [ax, ay] = toMetersXY(pts[0][0], pts[0][1], lat);
      const [bx, by] = toMetersXY(pts[1][0], pts[1][1], lat);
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
  };

  const allClosurePolys = [
    ...(closedSegment.length >= 2 ? [closedSegment] : []),
    ...(Array.isArray(extraClosedSegments) ? extraClosedSegments.filter((s) => Array.isArray(s) && s.length >= 2) : []),
  ];
  const hasClosureLine = allClosurePolys.length > 0;
  const preparedClosures = hasClosureLine
    ? allClosurePolys.map((seg) => {
        const len = polyLenM(seg);
        const inset = len >= 35 ? 10 : len >= 30 ? 6 : 0;
        const core = inset > 0 ? trimEnd(trimEnd(seg, inset, false), inset, true) : seg;
        return { full: seg, core };
      })
    : [{ full: closedSegment.length ? closedSegment : [[lat, lon]], core: closedSegment.length ? closedSegment : [[lat, lon]] }];
  const results = [];

  (jnyData.svcResL || []).forEach((res, i) => {
    const r = routeEntries[i];
    const jny = res.res?.journey;
    const locs = res.res?.common?.locL || [];
    const enc = res.res?.common?.polyL?.[0]?.crdEncYX;
    const fullPoly = enc ? decodePoly(enc) : [];

    // Filter polyline to within ~4 km of work site for map display & distance calc
    const localPoly = fullPoly.filter(([lt, ln]) => {
      const [dx, dy] = toMetersXY(lt - lat, ln - lon, lat);
      return Math.hypot(dx, dy) < 4000;
    });

    const minDistClosure = Math.round(Math.min(...preparedClosures.map((c) => minDistBetweenPolylines(fullPoly, c.full, lat))));
    let minDistCore = Infinity;
    let hitClosure = preparedClosures[0];
    for (const c of preparedClosures) {
      const d = Math.round(minDistBetweenPolylines(fullPoly, c.core, lat));
      if (d < minDistCore) {
        minDistCore = d;
        hitClosure = c;
      }
    }
    let minDistDetour = Infinity;
    for (const det of detourSegments) {
      const d = minDistBetweenPolylines(fullPoly, det, lat);
      if (d < minDistDetour) minDistDetour = d;
    }

    const isDirect = hasClosureLine ? minDistCore <= 18 : minDistClosure <= 25;
    let impact = 'unaffected';
    if (isDirect) {
      impact = 'direct';
    } else if (minDistClosure <= 220 || minDistDetour <= 45) {
      impact = 'indirect';
    }

    let oneWayStatus = null;
    const allowVec = oneWayAllowedDir ? compassToVec(oneWayAllowedDir) : null;
    if (isDirect && allowVec) {
      const travelVec = getRouteTravelVectorNearClosure(fullPoly, hitClosure.full, lat);
      if (travelVec) {
        const dot = travelVec[0] * allowVec[0] + travelVec[1] * allowVec[1];
        if (dot > 0.25) {
          impact = 'indirect';
          oneWayStatus = 'with';
        } else if (dot < -0.25) {
          impact = 'direct';
          oneWayStatus = 'against';
        }
      }
    }

    const stopNames = (jny?.stopL || []).map((s) => locs[s.locX]?.name).filter(Boolean);
    const localStopSet = new Set(stops.map((s) => s.name));
    let firstIdx = stopNames.findIndex((n) => localStopSet.has(n));
    let lastIdx = -1;
    stopNames.forEach((n, idx) => {
      if (localStopSet.has(n)) lastIdx = idx;
    });
    const contextStops =
      firstIdx >= 0
        ? stopNames.slice(Math.max(0, firstIdx - 1), Math.min(stopNames.length, lastIdx + 2))
        : stopNames.slice(0, 6);

    const depObj = {};
    for (const [sName, times] of r.departures) {
      depObj[sName] = [...times].sort();
    }

    results.push({
      lineName: r.lineName,
      dirTxt: r.dirTxt,
      impact,
      oneWayStatus,
      minDistClosure,
      minDistDetour: Number.isFinite(minDistDetour) ? Math.round(minDistDetour) : null,
      contextStops,
      departures: depObj,
      localPoly,
    });
  });

  const order = { direct: 0, indirect: 1, unaffected: 2 };
  results.sort((a, b) => order[a.impact] - order[b.impact] || a.minDistClosure - b.minDistClosure);

  return { stops, routes: results, dates: checkDates };
}

async function analyzePlanWithGemini({ imageBase64, mimeType, cropBase64, cropMime, extractedText, apiKey }) {
  const key = (apiKey || process.env.GEMINI_API_KEY || '').trim();
  if (!key) {
    throw new Error('Ingen Gemini API-nøgle angivet.');
  }

  const cropHint = cropBase64
    ? '\nVIGTIGT OM BILLEDE 2: Det andet billede er et højopløseligt nærbillede af arbejdsområdet/spærringen. Brug det til præcist at aflæse O45-skilte, henvisningspile og vejnavne — men tjek også BILLEDE 1 for hele vejnavnet og yderligere O45-skilte.'
    : '';
  const prompt = `Du analyserer en dansk vejarbejds-skilteplan (fx fra skilteplanen.dk eller NT-omlægningskort).
Udtræk følgende som ren JSON (uden markdown-kodeblok):
{
  "title": "kort projektnavn",
  "locality": "landsby/bydel hvis forskellig fra postby (fx Lendum), ellers tom streng",
  "address": "adresse eller vej + evt. landsby + postnr + by",
  "lat": <tal eller null hvis ikke synlig>,
  "lon": <tal eller null hvis ikke synlig>,
  "closureLocations": ["præcis adresse eller kryds (Vej A & Vej B, postnr by) ved hvert O45-skilt"],
  "closedIntersections": ["kryds der selv er spærret af 2+ O45-bomme i vinkel (ellers [])"],
  "betweenCrossStreets": ["tværvej 1 på den ene side af spærringen", "tværvej 2 på den anden side (hvis synlige)"],
  "relativeLocation": null,
  "signsFound": ["kort liste over fundne skilte"],
  "closedStreet": "navn på den spærrede vej",
  "closedDescription": "præcis beskrivelse af hvilken strækning der er spærret (fra-til)",
  "oneWayAllowedDir": null,
  "oneWayDescription": "",
  "detourDescription": "beskrivelse af gul, grøn eller rød stiplet omkørsel hvis vist, ellers tom streng",
  "blindVejInfo": "hvor der er skiltet med blind vej",
  "notes": "vigtige detaljer om kryds der stadig er åbne eller lukkede"
}
VIGTIGT FOR NT-OMLÆGNINGSKORT (NT-logo / MapCentia), KRYDS & LANDEVEJE:
- På almindelige kommunale skilteplaner: ignorér filnavn og tegningshoved for vejnavn — gader skifter ofte navn på hver side af en hovedvej (fx Lundevej vs. Fasanvej ved Barfredsvej). Tjek altid hvilke to tværveje spærringen ligger imellem ("betweenCrossStreets"), og tjek hvilken ende af en tværvej O45-bommen faktisk sidder i (følg hovedvejen ud til kanten af hele planen hvis et skilt delvist dækker vejnavnet, og genbrug aldrig en sidevejs navn langs hovedvejen).
- På NT-kort: tal i små grå ruteskjolde (fx [158], [200], [81]) og tal forrest i filnavnet er BUSRUTENUMRE — de må ALDRIG bruges som husnummer! Den mørkegrå streg er busrutens normale rute; den røde stiplede streg er omkørslen. Pas på parallelle hovedveje.
- Røde tværstreger hen over en vej (fx på Google Maps-omkørselskort) er også en fysisk spærring.
- E19 Ensrettet (blåt skilt med hvid pil + "Ensrettet") + evt. C19 (indkørsel forbudt i modsat ende): hvis strækningen er midlertidigt ensrettet, sæt "oneWayAllowedDir" til kompasretningen for den TILLADTE retning som E19-pilen peger ("north"|"northeast"|"east"|"southeast"|"south"|"southwest"|"west"|"northwest") og kort beskrivelse i "oneWayDescription"; ellers null / "".
- Hvis spærringen ligger på en lang landevej uden husnummer/sidevej lige ved spærringen, udfyld "relativeLocation": {"from": "kryds 1, postnr by", "to": "kryds 2, postnr by", "fraction": <visuelt målt forhold 0.05..0.95>, "sideRoadDir": "west"|"east"|"north"|"south"|null, "closureOffsetFromSideRoad": "north"|"south"|"east"|"west"|"at"|null} ud fra spærringens visuelle position på oversigtskortet + evt. sidevej/stikvej i nærbilledet (ellers null).${cropHint}
${extractedText ? `\nUdtrukket tekst / filnavn fra dokumentet:\n${extractedText.slice(0, 3000)}` : ''}`;

  const parts = [
    { text: prompt },
    { inline_data: { mime_type: mimeType || 'image/png', data: imageBase64 } },
  ];
  if (cropBase64) {
    parts.push({ inline_data: { mime_type: cropMime || 'image/jpeg', data: cropBase64 } });
  }
  const bodyStr = JSON.stringify({
    contents: [{ parts }],
    generationConfig: { responseMimeType: 'application/json', temperature: 0.1 },
  });

  const callModel = (model) =>
    fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(key)}`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: bodyStr,
        signal: AbortSignal.timeout(30_000),
      }
    );

  let resp = await callModel('gemini-2.5-flash');
  if ([404, 429, 500, 503].includes(resp.status)) {
    const listResp = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(key)}`
    );
    if (listResp.ok) {
      const listData = await listResp.json();
      const candidates = (listData.models || [])
        .filter(
          (m) =>
            Array.isArray(m.supportedGenerationMethods) &&
            m.supportedGenerationMethods.includes('generateContent') &&
            /gemini/i.test(m.name) &&
            /flash/i.test(m.name) &&
            !/image|tts|audio|live|thinking|omni|lite/i.test(m.name)
        )
        .map((m) => m.name.replace(/^models\//, ''))
        .sort((a, b) => {
          const rank = (s) => (/preview|exp/i.test(s) ? 2 : /latest/i.test(s) ? 1 : 0);
          const rDiff = rank(a) - rank(b);
          return rDiff !== 0 ? rDiff : b.localeCompare(a);
        });
      for (const m of candidates.slice(0, 6)) {
        resp = await callModel(m);
        if (resp.ok || ![404, 429, 500, 503].includes(resp.status)) break;
      }
    }
  }

  if (!resp.ok) {
    const errTxt = await resp.text();
    throw new Error(`Gemini API fejl (${resp.status}): ${errTxt.slice(0, 200)}`);
  }

  const data = await resp.json();
  const txt = data.candidates?.[0]?.content?.parts?.[0]?.text || '{}';
  return JSON.parse(txt);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);

  if (req.method === 'GET' && url.pathname === '/api/config') {
    return sendJson(res, 200, { hasServerGeminiKey: Boolean(process.env.GEMINI_API_KEY) });
  }

  if (req.method === 'POST' && url.pathname === '/api/check-routes') {
    try {
      const body = await readJsonBody(req);
      const lat = Number(body.lat);
      const lon = Number(body.lon);
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
        return sendJson(res, 400, { error: 'Gyldige koordinater (lat, lon) er påkrævet.' });
      }
      const result = await checkRoutes(body);
      return sendJson(res, 200, result);
    } catch (err) {
      return sendJson(res, 500, { error: err.message });
    }
  }

  if (req.method === 'POST' && url.pathname === '/api/analyze-plan') {
    try {
      const body = await readJsonBody(req);
      const apiKey = req.headers['x-gemini-key'] || '';
      const result = await analyzePlanWithGemini({ ...body, apiKey });
      return sendJson(res, 200, result);
    } catch (err) {
      return sendJson(res, 500, { error: err.message });
    }
  }

  if (req.method === 'POST' && url.pathname === '/api/ground-plan') {
    try {
      const body = await readJsonBody(req);
      const key = (req.headers['x-gemini-key'] || process.env.GEMINI_API_KEY || '').trim();
      if (!key) return sendJson(res, 400, { error: 'Ingen Gemini API-nøgle angivet.' });
      const parts = [
        { text: body.prompt || '' },
        { inline_data: { mime_type: body.mimeType || 'image/png', data: body.imageBase64 } },
      ];
      if (body.cropBase64) {
        parts.push({ inline_data: { mime_type: body.cropMime || 'image/jpeg', data: body.cropBase64 } });
      }
      parts.push({ inline_data: { mime_type: body.osmMime || 'image/jpeg', data: body.osmBase64 } });
      const resp = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(key)}`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ contents: [{ parts }], generationConfig: { responseMimeType: 'application/json', temperature: 0.1 } }),
          signal: AbortSignal.timeout(30_000),
        }
      );
      if (!resp.ok) return sendJson(res, resp.status, { error: await resp.text() });
      const data = await resp.json();
      return sendJson(res, 200, JSON.parse(data.candidates?.[0]?.content?.parts?.[0]?.text || '{}'));
    } catch (err) {
      return sendJson(res, 500, { error: err.message });
    }
  }

  // Static files
  let reqPath = url.pathname === '/' ? '/index.html' : url.pathname;
  const safePath = path.normalize(reqPath).replace(/^(\.\.[/\\])+/, '');
  const filePath = path.join(__dirname, safePath);
  if (!filePath.startsWith(__dirname) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    res.writeHead(404);
    res.end('Not found');
    return;
  }
  const ext = path.extname(filePath).toLowerCase();
  res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
  fs.createReadStream(filePath).pipe(res);
});

server.listen(PORT, () => {
  console.log(`vejarb kører på http://localhost:${PORT}`);
});
