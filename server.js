import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildAnalyzePlanPrompt, callGeminiGenerate } from './shared-ai.js';
import { checkRoutesShared } from './shared-routes.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Load optional .env (never served over HTTP)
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

const HOST = process.env.HOST || '127.0.0.1';
const PORT = Number(process.env.PORT) || 3001;

const HAFAS_SERVER_HEADERS = {
  origin: 'https://www.rejseplan.dk',
  referer: 'https://www.rejseplan.dk/',
};

// Explicit static file whitelist — prevents accidental exposure of .env, .git, server.js, etc.
const ALLOWED_STATIC_FILES = new Map([
  ['/', 'index.html'],
  ['/index.html', 'index.html'],
  ['/styles.css', 'styles.css'],
  ['/app.js', 'app.js'],
  ['/shared-ai.js', 'shared-ai.js'],
  ['/shared-routes.js', 'shared-routes.js'],
  ['/favicon.svg', 'favicon.svg'],
]);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
};

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};

function sendJson(res, status, data) {
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    'Content-Type': 'application/json; charset=utf-8',
  });
  res.end(JSON.stringify(data));
}

function readJsonBody(req, limitBytes = 45 * 1024 * 1024) {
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

function normalizePlanImages(body) {
  if (Array.isArray(body?.images) && body.images.length) {
    return body.images
      .filter((img) => img && img.data)
      .slice(0, 6)
      .map((img) => ({ mimeType: img.mimeType || 'image/jpeg', data: img.data }));
  }
  if (body?.imageBase64) {
    return [{ mimeType: body.mimeType || 'image/jpeg', data: body.imageBase64 }];
  }
  return [];
}

async function analyzePlanWithGemini({
  images,
  imageBase64,
  mimeType,
  cropBase64,
  cropMime,
  extractedText,
  modelTier = 'pro',
  apiKey,
  fallbackApiKey = '',
}) {
  const key = (apiKey || process.env.GEMINI_API_KEY || '').trim();
  const fbKey = String(fallbackApiKey || '').trim();
  if (!key && !fbKey) throw new Error('Ingen Gemini API-nøgle angivet.');

  const planImages = normalizePlanImages({ images, imageBase64, mimeType });
  if (!planImages.length) throw new Error('Ingen skilteplan-billeder modtaget.');

  const tier = modelTier === 'flash' ? 'flash' : 'pro';
  const prompt = buildAnalyzePlanPrompt({
    planCount: planImages.length,
    hasCrop: Boolean(cropBase64),
    extractedText: extractedText || '',
  });
  const parts = [{ text: prompt }];
  for (const img of planImages) {
    parts.push({ inline_data: { mime_type: img.mimeType, data: img.data } });
  }
  if (cropBase64) {
    parts.push({ inline_data: { mime_type: cropMime || 'image/jpeg', data: cropBase64 } });
  }
  return callGeminiGenerate({ apiKey: key, fallbackApiKey: fbKey, parts, tier, maxModels: 6 });
}

export function createVejarbServer() {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);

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
        const result = await checkRoutesShared({
          lat,
          lon,
          radius: Number(body.radius) || 2500,
          closedSegment: Array.isArray(body.closedSegment) ? body.closedSegment : [],
          extraClosedSegments: Array.isArray(body.extraClosedSegments) ? body.extraClosedSegments : [],
          detourSegments: Array.isArray(body.detourSegments) ? body.detourSegments : [],
          extraHeaders: HAFAS_SERVER_HEADERS,
        });
        return sendJson(res, 200, result);
      } catch (err) {
        return sendJson(res, 500, { error: err.message });
      }
    }

    if (req.method === 'POST' && url.pathname === '/api/analyze-plan') {
      try {
        const body = await readJsonBody(req);
        const apiKey = req.headers['x-gemini-key'] || '';
        const fallbackApiKey = req.headers['x-gemini-fallback-key'] || '';
        const result = await analyzePlanWithGemini({ ...body, apiKey, fallbackApiKey });
        return sendJson(res, 200, result);
      } catch (err) {
        return sendJson(res, 500, { error: err.message });
      }
    }

    if (req.method === 'POST' && url.pathname === '/api/ground-plan') {
      try {
        const body = await readJsonBody(req);
        const key = (req.headers['x-gemini-key'] || process.env.GEMINI_API_KEY || '').trim();
        const fbKey = String(req.headers['x-gemini-fallback-key'] || '').trim();
        if (!key && !fbKey) return sendJson(res, 400, { error: 'Ingen Gemini API-nøgle angivet.' });
        const planImages = normalizePlanImages(body);
        const parts = [{ text: body.prompt || '' }];
        for (const img of planImages) {
          parts.push({ inline_data: { mime_type: img.mimeType, data: img.data } });
        }
        if (body.cropBase64) {
          parts.push({ inline_data: { mime_type: body.cropMime || 'image/jpeg', data: body.cropBase64 } });
        }
        parts.push({ inline_data: { mime_type: body.osmMime || 'image/jpeg', data: body.osmBase64 } });
        const tier = body.modelTier === 'flash' ? 'flash' : 'pro';
        const result = await callGeminiGenerate({ apiKey: key, fallbackApiKey: fbKey, parts, tier, maxModels: 5 });
        return sendJson(res, 200, result);
      } catch (err) {
        return sendJson(res, 500, { error: err.message });
      }
    }

    // Only serve explicitly whitelisted static frontend files (GET/HEAD)
    if (req.method === 'GET' || req.method === 'HEAD') {
      const allowedFile = ALLOWED_STATIC_FILES.get(url.pathname);
      if (allowedFile) {
        const filePath = path.join(__dirname, allowedFile);
        if (fs.existsSync(filePath) && !fs.statSync(filePath).isDirectory()) {
          const ext = path.extname(filePath).toLowerCase();
          res.writeHead(200, {
            ...SECURITY_HEADERS,
            'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
          });
          if (req.method === 'HEAD') return res.end();
          return fs.createReadStream(filePath).pipe(res);
        }
      }
    }

    res.writeHead(404, { ...SECURITY_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const server = createVejarbServer();
  server.listen(PORT, HOST, () => {
    console.log(`vejarb2 kører lokalt på http://${HOST}:${PORT}`);
  });
}
