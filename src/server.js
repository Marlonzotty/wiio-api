// HTTP API in front of Wiio. Read-only: it exposes orders, tickets, balance and
// one order's detail. Nothing here can change anything inside Wiio.

import http from 'node:http';
import { WiioService } from './service.js';
import { WiioAuthError, WiioHttpError } from './wiioClient.js';

const PORT = Number(process.env.PORT || 8787);
const API_KEY = process.env.API_KEY || '';
const ORIGINS = (process.env.ALLOWED_ORIGINS || '*')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

export function createService() {
  return new WiioService({
    email: process.env.WIIO_EMAIL,
    password: process.env.WIIO_PASSWORD,
    base: process.env.WIIO_BASE,
    ttlSeconds: Number(process.env.CACHE_TTL_SECONDS || 300),
    mock: process.env.WIIO_MOCK === '1',
  });
}

const service = createService();

function setCors(req, res) {
  const origin = req.headers.origin;
  if (ORIGINS.includes('*')) res.setHeader('Access-Control-Allow-Origin', '*');
  else if (origin && ORIGINS.includes(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Api-Key');
  res.setHeader('Access-Control-Max-Age', '86400');
}

function send(res, status, payload) {
  const body = JSON.stringify(payload, null, 2);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}

function authorized(req, url) {
  if (!API_KEY) return true; // no key configured: open (dev/local use)
  const header = req.headers['x-api-key'];
  const query = url.searchParams.get('key');
  return header === API_KEY || query === API_KEY;
}

function filterOrders(orders, url) {
  let out = orders;
  const store = url.searchParams.get('store');
  if (store) out = out.filter((o) => o.store.toLowerCase() === store.toLowerCase());
  const days = Number(url.searchParams.get('days') || 0);
  if (days > 0) {
    const cutoff = Date.now() - days * 86400000;
    out = out.filter((o) => {
      const iso = o.orderTime?.iso;
      return iso ? Date.parse(iso) >= cutoff : true;
    });
  }
  if (url.searchParams.get('withTracking') === 'true') out = out.filter((o) => o.trackingNumber);
  if (url.searchParams.get('withTracking') === 'false') out = out.filter((o) => !o.trackingNumber);
  const q = url.searchParams.get('q');
  if (q) {
    const needle = q.toLowerCase();
    out = out.filter(
      (o) =>
        o.customerName.toLowerCase().includes(needle) ||
        o.orderNumber.includes(needle) ||
        (o.trackingNumber || '').toLowerCase().includes(needle)
    );
  }
  return out;
}

export async function handle(req, res) {
  setCors(req, res);
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  // On Vercel the rewrite in vercel.json hands us the original path as __path,
  // because req.url points at the function itself.
  const rawPath = url.searchParams.get('__path');
  const pathname = (rawPath != null ? `/${rawPath}` : url.pathname).replace(/\/+$/, '') || '/';

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    return res.end();
  }
  if (req.method !== 'GET') {
    return send(res, 405, { error: 'read-only API: only GET is supported' });
  }
  if (pathname !== '/health' && !authorized(req, url)) {
    return send(res, 401, { error: 'missing or wrong API key (send X-Api-Key header)' });
  }

  // ?refresh=1 skips the in-memory cache for this request (the panel's
  // "atualizar" button uses it) without hammering Wiio on every page load.
  if (url.searchParams.get('refresh') === '1') service.clearCache();

  try {
    if (pathname === '/' || pathname === '/health') {
      return send(res, 200, {
        ok: true,
        service: 'wiio-api',
        mode: service.mock ? 'mock (fixtures)' : 'live',
        endpoints: ['/orders', '/orders/:number', '/tickets', '/balance', '/sync', '/health'],
      });
    }
    if (pathname === '/sync') return send(res, 200, await service.sync());
    if (pathname === '/balance') return send(res, 200, await service.balance());
    if (pathname === '/tickets') return send(res, 200, { count: (await service.tickets()).length, tickets: await service.tickets() });
    if (pathname === '/orders') {
      const orders = filterOrders(await service.orders(), url);
      return send(res, 200, { count: orders.length, orders });
    }
    const m = pathname.match(/^\/orders\/([^/]+)$/);
    if (m) {
      const wanted = decodeURIComponent(m[1]).replace(/^#/, '');
      const orders = await service.orders();
      const order = orders.find((o) => o.orderNumber === wanted);
      if (!order) return send(res, 404, { error: `order #${wanted} not found in Wiio` });
      let detail = null;
      try {
        detail = await service.orderDetail(wanted);
      } catch (err) {
        detail = { error: err.message };
      }
      return send(res, 200, { order, detail });
    }
    return send(res, 404, { error: 'not found', endpoints: ['/orders', '/orders/:number', '/tickets', '/balance', '/sync'] });
  } catch (err) {
    const status = err instanceof WiioAuthError ? 502 : err instanceof WiioHttpError ? 502 : 500;
    return send(res, status, { error: err.message, kind: err.name });
  }
}

// Only start a listener when run directly (Vercel imports handle()).
if (process.env.VERCEL !== '1' && !process.env.WIIO_API_NO_LISTEN) {
  const server = http.createServer((req, res) => {
    handle(req, res).catch((err) => send(res, 500, { error: err.message }));
  });
  server.listen(PORT, () => {
    const mode = process.env.WIIO_MOCK === '1' ? 'mock fixtures' : 'live Wiio';
    console.log(`wiio-api on http://localhost:${PORT} (${mode})`);
  });
}

export default handle;
