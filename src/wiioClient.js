// Minimal HTTP client for the Wiio back office (app.wiio.io).
// It reproduces what the browser does: form login, then read the pages/export
// endpoints. Read-only by design: only GET pages and the two read-only POSTs
// (order list export request) are used.

const BASE = process.env.WIIO_BASE || 'https://app.wiio.io';

export class WiioAuthError extends Error {
  constructor(message) {
    super(message);
    this.name = 'WiioAuthError';
  }
}

export class WiioHttpError extends Error {
  constructor(message, status) {
    super(message);
    this.name = 'WiioHttpError';
    this.status = status;
  }
}

const UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36';

export class WiioClient {
  constructor({ email, password, base = BASE, fetchImpl = globalThis.fetch, timeoutMs = 30000 } = {}) {
    this.email = email;
    this.password = password;
    this.base = base.replace(/\/$/, '');
    this.fetch = fetchImpl;
    this.timeoutMs = timeoutMs;
    this.cookies = new Map();
    // Optional: start from a session captured in a browser (WIIO_COOKIE="a=1; b=2").
    // Useful when the account login is behind a human check.
    for (const part of String(process.env.WIIO_COOKIE || '').split(';')) {
      const idx = part.indexOf('=');
      if (idx > 0) this.cookies.set(part.slice(0, idx).trim(), part.slice(idx + 1).trim());
    }
    this.loggedInAt = null;
  }

  cookieHeader() {
    return [...this.cookies.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
  }

  storeCookies(res) {
    const raw = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
    for (const line of raw) {
      const [pair] = line.split(';');
      const idx = pair.indexOf('=');
      if (idx > 0) {
        const name = pair.slice(0, idx).trim();
        const value = pair.slice(idx + 1).trim();
        if (value === '' || /expires=Thu, 01 Jan 1970/i.test(line)) this.cookies.delete(name);
        else this.cookies.set(name, value);
      }
    }
  }

  async raw(path, { method = 'GET', body, headers = {}, redirect = 'follow' } = {}) {
    const url = path.startsWith('http') ? path : `${this.base}${path}`;
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), this.timeoutMs);
    try {
      const res = await this.fetch(url, {
        method,
        body,
        redirect,
        signal: ac.signal,
        headers: {
          'User-Agent': UA,
          Accept: 'text/html,application/json,application/xhtml+xml,*/*',
          'Accept-Language': 'en-US,en;q=0.9',
          ...(this.cookies.size ? { Cookie: this.cookieHeader() } : {}),
          ...headers,
        },
      });
      this.storeCookies(res);
      return res;
    } finally {
      clearTimeout(timer);
    }
  }

  async login() {
    if (!this.email || !this.password) {
      throw new WiioAuthError('WIIO_EMAIL / WIIO_PASSWORD not set');
    }
    const body = new URLSearchParams({
      email: this.email,
      password: this.password,
      loginname: '',
      type: '0',
    });
    const res = await this.raw('/RetailerLogin/User', {
      method: 'POST',
      body: body.toString(),
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        'X-Requested-With': 'XMLHttpRequest',
        Referer: `${this.base}/login/login.html`,
        Origin: this.base,
      },
    });
    const text = await res.text();
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      throw new WiioHttpError(`login: unexpected response (HTTP ${res.status}): ${text.slice(0, 200)}`, res.status);
    }
    if (data.HasError) {
      throw new WiioAuthError(`Wiio rejected the login: ${data.Message || 'unknown reason'}`);
    }
    this.loggedInAt = new Date().toISOString();
    return data;
  }

  // A request that needs a session. Logs in once if there is none, and retries
  // once if Wiio bounces us to the login page (expired session).
  async authed(path, opts = {}) {
    if (!this.cookies.size && !(this.email && this.password)) throw new WiioAuthError('no session: set WIIO_EMAIL/WIIO_PASSWORD or WIIO_COOKIE');
    if (!this.cookies.size) await this.login();
    let res = await this.raw(path, opts);
    if (await this.isLoginPage(res)) {
      await this.login();
      res = await this.raw(path, opts);
      if (await this.isLoginPage(res)) {
        throw new WiioAuthError('session lost after re-login');
      }
    }
    return res;
  }

  async isLoginPage(res) {
    if (res.status === 401) return true;
    const finalUrl = res.url || '';
    if (/\/login(\.html|\/login\.html)/.test(finalUrl)) return true;
    const ct = res.headers.get('content-type') || '';
    if (ct.includes('text/html')) {
      const text = await res.clone().text();
      return /id="loginbt"|doLogin\(\)/.test(text) && !/CustomPersonCenter/.test(text);
    }
    return false;
  }

  async getHtml(path) {
    const res = await this.authed(path);
    const text = await res.text();
    if (res.status >= 400) throw new WiioHttpError(`GET ${path} -> HTTP ${res.status}`, res.status);
    return text;
  }

  // Ask Wiio to build the order-list spreadsheet, then download it.
  // The generated file sits on a public path of the same host, so it can be
  // fetched with or without the session cookie.
  async fetchOrdersXlsx({ pageSize = 1000 } = {}) {
    const body = new URLSearchParams({
      hidPendingType: 'Full',
      ShopId: '',
      OrderNumber: '',
      ProductName: '',
      shoptype: '',
      country: '',
      MarkId: '',
      begindate: '',
      enddate: '',
      paymentStatus: '',
      fulfillmentStatus: '',
      customerOrderIds: '',
      pageSize: String(pageSize),
      pageIndex: '1',
    });
    const res = await this.authed('/CustomOrder/ExportWiioOrderData', {
      method: 'POST',
      body: body.toString(),
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        'X-Requested-With': 'XMLHttpRequest',
        Referer: `${this.base}/CustomOrder/Pending`,
        Origin: this.base,
      },
    });
    const text = await res.text();
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      throw new WiioHttpError(`export: unexpected response (HTTP ${res.status}): ${text.slice(0, 200)}`, res.status);
    }
    if (data.HasError || !data.ResultObject) {
      throw new WiioHttpError(`export failed: ${data.Message || 'no file returned'}`, res.status);
    }
    const fileRes = await this.raw(data.ResultObject);
    if (!fileRes.ok) throw new WiioHttpError(`export download -> HTTP ${fileRes.status}`, fileRes.status);
    return { url: data.ResultObject, buffer: Buffer.from(await fileRes.arrayBuffer()) };
  }

  // Order detail (dispatch status + Wiio's own logistics status).
  // Needs the Wiio internal OrderId, which the ticket list exposes.
  async fetchOrderDetail(orderId) {
    return this.getHtml(`/CustomAfterSale/OrderDetail?id=${encodeURIComponent(orderId)}`);
  }
}
