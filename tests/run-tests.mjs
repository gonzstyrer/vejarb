import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  escapeHtml,
  getSafeRawPreviewMime,
  isSafePreviewDataUrl,
  DANISH_SIGNS_GUIDE,
  buildAnalyzePlanPrompt,
  buildCopilotPrompt,
  buildVisualGroundPrompt,
  estimateGeminiCostUsd,
  formatUsageSummary,
} from '../shared-ai.js';
import {
  decodePoly,
  minDistBetweenPolylines,
  polyLengthM,
  trimPolyEnd,
  trimOsrmRouteToPreferredRoad,
  getDefaultCheckDates,
  checkRoutesShared,
} from '../shared-routes.js';
import { createVejarbServer } from '../server.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const LIVE = process.argv.includes('--live');

let passed = 0;
async function test(name, fn) {
  try {
    await fn();
    console.log(`  [PASS] ${name}`);
    passed++;
  } catch (err) {
    console.error(`  [FAIL] ${name}\n    ${err.message}`);
    process.exitCode = 1;
  }
}

console.log('\n=== 1. Sikkerhed: server.js whitelist, localhost-binding og headers ===');
const server = createVejarbServer();
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const { port, address } = server.address();
const baseUrl = `http://${address}:${port}`;

try {
  await test('server binder til 127.0.0.1', () => {
    assert.equal(address, '127.0.0.1');
  });

  const blockedPaths = [
    '/.env',
    '/server.js',
    '/package.json',
    '/README.md',
    '/tests/cases.json',
    '/.git/HEAD',
    '/.gitignore',
    '/..%2fpackage.json',
  ];
  for (const p of blockedPaths) {
    await test(`blokerer ${p} med HTTP 404`, async () => {
      const res = await fetch(`${baseUrl}${p}`);
      assert.equal(res.status, 404, `Forventede 404 for ${p}, fik ${res.status}`);
      assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    });
  }

  const allowedPaths = ['/', '/index.html', '/styles.css', '/app.js', '/shared-ai.js', '/shared-routes.js'];
  for (const p of allowedPaths) {
    await test(`tillader ${p} med HTTP 200 + sikkerhedsheadere`, async () => {
      const res = await fetch(`${baseUrl}${p}`);
      assert.equal(res.status, 200, `Forventede 200 for ${p}, fik ${res.status}`);
      assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
    });
  }
} finally {
  await new Promise((resolve) => server.close(resolve));
}

console.log('\n=== 2. XSS-beskyttelse & HTML-integritet ===');
await test('escapeHtml escaper alle farlige HTML-tegn', () => {
  const malicious = `<img src=x onerror="alert('xss')">&`;
  const escaped = escapeHtml(malicious);
  assert.ok(!escaped.includes('<'), 'må ikke indeholde <');
  assert.ok(!escaped.includes('>'), 'må ikke indeholde >');
  assert.ok(!escaped.includes('"'), 'må ikke indeholde "');
  assert.ok(!escaped.includes("'"), "må ikke indeholde '");
  assert.equal(escaped, '&lt;img src=x onerror=&quot;alert(&#39;xss&#39;)&quot;&gt;&amp;');
});

await test('rå fane-åbning tillader kun PDF, PNG, JPEG og WebP (blokerer SVG/HTML)', () => {
  assert.equal(getSafeRawPreviewMime('application/pdf', 'plan.pdf'), 'application/pdf');
  assert.equal(getSafeRawPreviewMime('image/png', 'kort.png'), 'image/png');
  assert.equal(getSafeRawPreviewMime('image/jpeg', 'foto.jpg'), 'image/jpeg');
  assert.equal(getSafeRawPreviewMime('image/webp', 'kort.webp'), 'image/webp');
  assert.equal(getSafeRawPreviewMime('', 'plan.pdf'), 'application/pdf');
  assert.equal(getSafeRawPreviewMime('image/svg+xml', 'ond.svg'), null);
  assert.equal(getSafeRawPreviewMime('image/png', 'spoof.svg'), null);
  assert.equal(getSafeRawPreviewMime('text/html', 'side.html'), null);
  assert.equal(getSafeRawPreviewMime('image/gif', 'anim.gif'), null);
  assert.equal(isSafePreviewDataUrl('data:image/png;base64,iVBORw0KGgo='), true);
  assert.equal(isSafePreviewDataUrl('data:image/jpeg;base64,/9j/4AAQ'), true);
  assert.equal(isSafePreviewDataUrl('data:image/webp;base64,UklGRg=='), true);
  assert.equal(isSafePreviewDataUrl('data:application/pdf;base64,JVBERi0='), true);
  assert.equal(isSafePreviewDataUrl('data:image/svg+xml;base64,PHN2Zz4='), false);
  assert.equal(isSafePreviewDataUrl('javascript:alert(1)'), false);
});

await test('index.html indeholder alle påkrævede UI-elementer inkl. kortbekræftelse', () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  for (const id of [
    'dropzone',
    'btn-split-compare',
    'btn-add-plan',
    'plan-thumbs-strip',
    'split-plan-pager',
    'btn-split-prev',
    'btn-split-next',
    'btn-open-tab',
    'preview-thumb-wrap',
    'split-compare-bar',
    'plan-compare-pane',
    'btn-close-split',
    'ai-mode-select',
    'gemini-fallback-key-input',
    'btn-run-ai',
    'ai-box',
    'closure-confirm-box',
    'closure-confirm-status',
    'correction-save-box',
    'correction-note-input',
    'btn-save-correction',
    'corrections-count',
    'corrections-list',
    'btn-export-corrections',
    'btn-clear-corrections',
    'btn-check',
    'results-card',
    'results-summary',
    'results-list',
  ]) {
    assert.ok(html.includes(`id="${id}"`), `Mangler id="${id}" i index.html`);
  }
});

console.log('\n=== 3. Én fælles prompt uden lokal overfitting ===');
await test('både app.js og server.js bruger shared-ai.js og shared-routes.js', () => {
  const appSrc = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8');
  const srvSrc = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
  assert.ok(appSrc.includes('./shared-ai.js'), 'app.js skal importere shared-ai.js');
  assert.ok(appSrc.includes('./shared-routes.js'), 'app.js skal importere shared-routes.js');
  assert.ok(srvSrc.includes('./shared-ai.js'), 'server.js skal importere shared-ai.js');
  assert.ok(srvSrc.includes('./shared-routes.js'), 'server.js skal importere shared-routes.js');
});

await test('shared-ai.js er generel og indeholder ingen lokale test-vejnavne', () => {
  const sharedSrc = fs.readFileSync(path.join(ROOT, 'shared-ai.js'), 'utf8');
  const forbidden = [
    'Lendum',
    'Aabybro',
    'Fasanvej',
    'Lundevej',
    'Barfredsvej',
    'Ørnevej',
    'Gærumvej',
    'Houmøller',
    'Kammervej',
    'Kirkestræde',
    'Vaskerivej',
    'Skærumvej',
    'Østergade',
    'Torveallé',
    'Viaduktvej',
    'Postvænget',
    'Bredgade',
    'Aagade',
    'Jyllandsvej',
    'Mariagervej',
    'Rimmensgade',
    'Blåsigvej',
  ];
  for (const name of forbidden) {
    assert.ok(!sharedSrc.toLowerCase().includes(name.toLowerCase()), `Fandt lokal overfitting "${name}" i shared-ai.js`);
  }
});

await test('prompt-buildere returnerer gyldige prompts med tvivl-regler', () => {
  const p1 = buildAnalyzePlanPrompt({ planCount: 3, hasCrop: true, extractedText: 'Testplan' });
  assert.ok(p1.includes('confidence'), 'Analyze-prompt skal indeholde confidence');
  assert.ok(p1.includes('Gæt ALDRIG'), 'Analyze-prompt skal fraråde gætteri');
  assert.ok(p1.includes('FLERE KORT I SAMME SAG (3 kort)'), 'Analyze-prompt skal beskrive flere kort i samme sag');
  const p2 = buildVisualGroundPrompt({ planCount: 2, hasCrop: false, info: { closedStreet: 'Hovedgade' }, junctions: [{ id: 1, names: ['A', 'B'], isRoundabout: true }] });
  assert.ok(p2.includes('#1: A & B (rundkørsel)'), 'VisualGround-prompt skal vise rundkørsel-badge');
  assert.ok(p2.includes('BILLEDE 1 til 2'), 'VisualGround-prompt skal beskrive flere planbilleder');
  const pc = buildCopilotPrompt({ fileName: 'plan.pdf' });
  assert.ok(pc.includes('plan.pdf') && pc.includes(DANISH_SIGNS_GUIDE.slice(0, 40)));
  const sharedSrc = fs.readFileSync(path.join(ROOT, 'shared-ai.js'), 'utf8');
  assert.ok(sharedSrc.includes('temperature: 0'), 'shared-ai.js skal bruge temperature: 0');
  assert.ok(sharedSrc.includes('gemini-pro-latest'), 'shared-ai.js skal understøtte Pro-modeller');
  assert.ok(sharedSrc.includes('unavailableModels'), 'shared-ai.js skal huske og springe 404-modeller over');
  assert.ok(sharedSrc.includes('customtools'), 'shared-ai.js skal filtrere customtools-specialmodeller fra');
  assert.ok(sharedSrc.includes('fallbackApiKey'), 'shared-ai.js skal understøtte gratis backup API-nøgle');
  assert.ok(!sharedSrc.includes('gemini-2.5-flash'), 'shared-ai.js må ikke have udgåede 2.5-flash fallbacks');
  const proUsd = estimateGeminiCostUsd('gemini-3.1-pro-preview', 5000, 5000);
  const flashUsd = estimateGeminiCostUsd('gemini-3-flash-preview', 5000, 5000);
  assert.ok(Math.abs(proUsd - 0.07) < 0.0001, `Forventede $0.07 for Pro, fik ${proUsd}`);
  assert.ok(Math.abs(flashUsd - 0.0175) < 0.0001, `Forventede $0.0175 for Flash, fik ${flashUsd}`);
  const summaryPaid = formatUsageSummary([
    { promptTokens: 5000, outputTokens: 5000, thoughtsTokens: 4000, costUsd: proUsd, isFreeFallback: false },
  ]);
  assert.ok(summaryPaid.includes('øre') && summaryPaid.includes('tænke'), `Uventet pris-format: ${summaryPaid}`);
  const summaryFree = formatUsageSummary([
    { promptTokens: 3000, outputTokens: 1500, thoughtsTokens: 0, costUsd: 0, isFreeFallback: true },
  ]);
  assert.ok(summaryFree.startsWith('0 kr.'), `Forventede 0 kr. for gratis backup, fik ${summaryFree}`);
});

console.log('\n=== 4. Geometri-enhedstests (shared-routes.js) ===');
await test('polyLengthM, trimPolyEnd og minDistBetweenPolylines regner korrekt', () => {
  const line = [
    [57.409, 10.298],
    [57.410, 10.298],
  ];
  const len = polyLengthM(line, 57.4095);
  assert.ok(len > 105 && len < 118, `Forventede ~111 m, fik ${len.toFixed(1)} m`);
  const trimmed = trimPolyEnd(line, 20, false, 57.4095);
  const trimmedLen = polyLengthM(trimmed, 57.4095);
  assert.ok(Math.abs(trimmedLen - (len - 20)) < 1.5, `Trimmed længde forkert: ${trimmedLen}`);
  // Crossing segment -> distance 0
  const cross = [
    [57.4095, 10.297],
    [57.4095, 10.299],
  ];
  assert.equal(minDistBetweenPolylines(line, cross, 57.4095), 0);
  // Decode simple encoded polyline
  const dec = decodePoly('_p~iF~ps|U_ulLnnqC');
  assert.equal(dec.length, 2);
  // Default dates returns 7 days Mon-Sun
  const dates = getDefaultCheckDates();
  assert.equal(dates.length, 7);

  // OSRM foreign-street overshoot trimming (e.g. 380 m Aggersundvej lead + 1000 m main road + 40 m Bejstrupvej tail)
  const fakeOsrmRoute = {
    distance: 1420,
    geometry: {
      coordinates: [
        [9.278, 57.0365], // start on foreign cross road
        [9.2786, 57.0399], // junction (~380 m north)
        [9.295, 57.0399], // ~1000 m along target road
        [9.2957, 57.0399], // ~40 m overshoot onto next cross road
      ],
    },
    legs: [
      {
        steps: [
          { name: 'Tværvej A', distance: 380 },
          { name: 'Hovedvej B', distance: 1000 },
          { name: 'Tværvej C', distance: 40 },
        ],
      },
    ],
  };
  const trimmedOsrm = trimOsrmRouteToPreferredRoad(fakeOsrmRoute, 'Hovedvej B');
  const trimmedOsrmLen = polyLengthM(trimmedOsrm, 57.0399);
  assert.ok(
    trimmedOsrmLen > 940 && trimmedOsrmLen < 1050,
    `Forventede ~1000 m efter trimning af tværveje, fik ${trimmedOsrmLen.toFixed(1)} m`
  );
  // Multi-road preferred name keeps both roads intact
  const keptBoth = trimOsrmRouteToPreferredRoad(fakeOsrmRoute, 'Tværvej A + Hovedvej B');
  const keptBothLen = polyLengthM(keptBoth, 57.0399);
  assert.ok(keptBothLen > 1320, `Forventede at begge navngivne veje bevares, fik ${keptBothLen.toFixed(1)} m`);
});

if (LIVE) {
  console.log('\n=== 5. Live Rejseplanen-tests mod tests/cases.json (--live) ===');
  const catalog = JSON.parse(fs.readFileSync(path.join(__dirname, 'cases.json'), 'utf8'));
  for (const c of catalog.cases) {
    await test(`Live case: ${c.name}`, async () => {
      const res = await checkRoutesShared({
        lat: c.center[0],
        lon: c.center[1],
        radius: 2500,
        closedSegment: c.closedSegment,
        extraClosedSegments: c.extraClosedSegments || [],
        detourSegments: [],
        extraHeaders: { origin: 'https://www.rejseplan.dk', referer: 'https://www.rejseplan.dk/' },
      });
      const direct = res.routes.filter((r) => r.impact === 'direct');
      const indirect = res.routes.filter((r) => r.impact === 'indirect');
      const directNames = [...new Set(direct.map((r) => r.lineName))];
      console.log(`    -> stops=${res.stops.length}, routes=${res.routes.length}, direct=${direct.length} [${directNames.join(', ')}], indirect=${indirect.length}`);
      if (c.expectMinDirect != null) {
        assert.ok(direct.length >= c.expectMinDirect, `Forventede >= ${c.expectMinDirect} direkte, fik ${direct.length}`);
      }
      if (c.expectMaxDirect != null) {
        assert.ok(direct.length <= c.expectMaxDirect, `Forventede <= ${c.expectMaxDirect} direkte, fik ${direct.length} (${directNames.join(', ')})`);
      }
      if (c.expectMinIndirect != null) {
        assert.ok(indirect.length >= c.expectMinIndirect, `Forventede >= ${c.expectMinIndirect} indirekte, fik ${indirect.length}`);
      }
      for (const reqLine of c.expectDirectLines || []) {
        assert.ok(directNames.includes(reqLine), `Forventede at "${reqLine}" var direkte berørt (fandt: ${directNames.join(', ')})`);
      }
      for (const badLine of c.expectNotDirectLines || []) {
        assert.ok(!directNames.includes(badLine), `"${badLine}" burde IKKE være direkte berørt!`);
      }
    });
  }
}

console.log(`\nFærdig: ${passed} tests gennemført${process.exitCode ? ' (MED FEJL)' : ' (ALLE BESTÅET)'}.\n`);
