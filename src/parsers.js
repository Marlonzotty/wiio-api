// Parsers for the data Wiio returns: the order-list spreadsheet, the support
// ticket page, the finance page and a single order detail page.

import * as XLSX from 'xlsx';
import * as cheerio from 'cheerio';

const clean = (v) => (v == null ? '' : String(v).replace(/\s+/g, ' ').trim());

// Wiio prints "2026/12/22 22:25:26" in the platform's own timezone. We keep the
// value as given and add a sortable ISO-ish twin; no timezone conversion.
export function normalizeDate(value) {
  const raw = clean(value);
  if (!raw) return null;
  const m = raw.match(/^(\d{4})[/-](\d{1,2})[/-](\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/);
  if (!m) return { raw };
  const [, y, mo, d, h = '00', mi = '00', s = '00'] = m;
  const pad = (n) => String(n).padStart(2, '0');
  return {
    raw,
    iso: `${y}-${pad(mo)}-${pad(d)}T${pad(h)}:${pad(mi)}:${pad(s)}`,
  };
}

const num = (v) => {
  if (typeof v === 'number') return v;
  const n = Number(String(v ?? '').replace(/[^0-9.-]/g, ''));
  return Number.isFinite(n) ? n : null;
};

// The order-list export ("Export" button on the Orders page).
export function parseOrdersXlsx(buffer) {
  const wb = XLSX.read(buffer, { type: 'buffer' });
  const sheet = wb.Sheets[wb.SheetNames[0]];
  const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '', raw: true });
  if (!rows.length) return [];
  const header = rows[0].map((h) => clean(h).toLowerCase());
  const col = (name) => header.indexOf(name);
  const c = {
    store: col('store'),
    orderNumber: col('order number'),
    orderTime: col('order time'),
    paymentTime: col('payment time'),
    wiioPaymentTime: col('wiio payment time'),
    country: col('country'),
    customer: col('customer name'),
    amount: col('amount'),
    tax: col('eu-tax/icms'),
    finalPrice: col('final price'),
    logistic: col('logistic'),
    tracking: col('tracking number'),
    product: col('product name'),
  };
  if (c.orderNumber < 0) throw new Error('order export: unexpected header, no "Order Number" column');

  const byOrder = new Map();
  for (const row of rows.slice(1)) {
    const number = clean(row[c.orderNumber]);
    if (!number) continue;
    const product = clean(row[c.product]);
    const entry = byOrder.get(number) || {
      orderNumber: number.replace(/^#/, ''),
      store: clean(row[c.store]),
      orderTime: normalizeDate(row[c.orderTime]),
      paymentTime: normalizeDate(row[c.paymentTime]),
      wiioPaymentTime: normalizeDate(row[c.wiioPaymentTime]),
      country: clean(row[c.country]),
      customerName: clean(row[c.customer]),
      amount: num(row[c.amount]),
      tax: num(row[c.tax]),
      finalPrice: num(row[c.finalPrice]),
      shippingMethod: clean(row[c.logistic]),
      trackingNumber: clean(row[c.tracking]) || null,
      products: [],
    };
    if (product && !entry.products.some((p) => p.name === product)) {
      entry.products.push({ name: product, amount: num(row[c.amount]) });
    }
    byOrder.set(number, entry);
  }
  return [...byOrder.values()];
}

const TICKET_TYPES = {
  查询不到物流信息: 'No tracking information',
  物流信息异常: 'Abnormal tracking',
  未收到货: 'Product not received',
  商品质量问题: 'Product quality issue',
  少发漏发: 'Missing item',
  发错货: 'Wrong item',
};

// Support ticket list (Support Ticket page). Each row is one ticket.
export function parseTickets(html) {
  const $ = cheerio.load(html);
  const tickets = [];
  $('table').each((_, table) => {
    const heads = $(table)
      .find('thead th')
      .map((__, th) => clean($(th).text()).toLowerCase())
      .get();
    if (!heads.includes('order no')) return;
    $(table)
      .find('tbody tr')
      .each((__, tr) => {
        const tds = $(tr).find('td');
        const cell = (i) => clean(tds.eq(i).text());
        const inputs = tds
          .find('input[type=hidden]')
          .map((___, inp) => clean($(inp).attr('value')))
          .get();
        const orderCell = cell(heads.indexOf('order no'));
        const typeRaw = cell(heads.indexOf('type of question'));
        tickets.push({
          shop: cell(heads.indexOf('shop name')),
          orderNo: (orderCell.match(/#(\d+)/) || [])[1] || null,
          wiioOrderNo: (orderCell.match(/^(\d{4}\d*-[\d-]+)/) || [])[1] || null,
          orderId: inputs.find((v) => /^\d{8,}$/.test(v)) || null,
          type: TICKET_TYPES[typeRaw] || typeRaw,
          typeRaw,
          description: cell(heads.indexOf('problem description')),
          result: cell(heads.indexOf('process result')),
          protocol: cell(heads.indexOf('latest tracking number')),
        });
      });
  });
  return tickets;
}

// Finance page: the balance widget plus the recharge records table.
export function parseFinance(html) {
  const $ = cheerio.load(html);
  const out = { balance: null, currency: 'USD', recharges: [], expenditures: [] };
  $('.stat-widget-two').each((_, w) => {
    const label = clean($(w).find('.stat-text').first().text()).toLowerCase();
    const isBalance = label === 'balance' || /balance/i.test(label);
    const digit = clean($(w).find('.stat-digit').first().text());
    if (isBalance) {
      const n = num(digit);
      if (n != null) out.balance = n;
    }
  });
  const table = (heads) => {
    let found = null;
    $('table').each((_, t) => {
      const h = $(t)
        .find('thead th')
        .map((__, th) => clean($(th).text()).toLowerCase())
        .get();
      if (heads.every((x) => h.includes(x))) found = { $, t, h };
    });
    return found;
  };
  const rec = table(['amount', 'status']);
  if (rec) {
    rec
      .$(rec.t)
      .find('tbody tr')
      .each((_, tr) => {
        const cells = rec.$(tr)
          .find('td')
          .map((__, td) => clean(rec.$(td).text()))
          .get();
        if (cells.length < 2) return;
        const amount = cells.find((v) => /^\$?\s*-?[\d.,]+$/.test(v));
        const status = cells.find((v) => /success|waiting|pending|failed|check/i.test(v));
        if (amount) {
          out.recharges.push({
            amount: num(amount),
            status: status || null,
            cells,
          });
        }
      });
  }
  return out;
}

// One order's detail page (Wiio internal OrderId required).
// Wiio labels its fields with Vue placeholders such as
// {{getWiioLocalize('Recipient')}}：<value>, so each cell is read as
// "<label>：<value>" and keyed by the label inside getWiioLocalize.
const COLON = /[:：]/;

function labelledCells($) {
  const map = {};
  $('td, .infotitle').each((_, el) => {
    const raw = clean($(el).text());
    if (!raw) return;
    const m = raw.match(/^(?:\{\{\s*getWiioLocalize\('([^']+)'\)\s*\}\})?\s*([^:：]{0,40})?[:：]\s*(.*)$/);
    if (!m) return;
    const key = clean(m[1] || m[2]).toLowerCase();
    const value = clean(m[3]);
    if (key && value && !(key in map)) map[key] = value;
  });
  return map;
}

export function parseOrderDetail(html) {
  const $ = cheerio.load(html);
  const cells = labelledCells($);
  const pick = (...keys) => {
    for (const k of keys) if (cells[k]) return cells[k];
    return null;
  };
  const header = clean($('h1.info_header').first().text());
  const orderNo = (header.match(/#(\d{3,})/) || [])[1] || null;
  const dispatchStatus = clean($('h1.info_header b.smstatus').first().text()) || null;
  const logisticsStatus = clean($('.fRed.smstatus').first().text()) || null;
  const trackingLink = $('a[href*="SmkjLogin"]').first();
  const trackingFromLink = clean($('a').filter((_, a) => /^[A-Z]{2,6}\d{6,}$/.test(clean($(a).text()))).first().text());
  return {
    orderNo,
    wiioOrderNo:
      $('title')
        .map((_, t) => clean($(t).text()))
        .get()
        .map((t) => (t.match(/^(\d{4}\d*-[\d-]+)/) || [])[1])
        .find(Boolean) || null,
    dispatchStatus,
    logisticsStatus,
    trackingNumber: trackingFromLink || null,
    printPreviewUrl: trackingLink.attr('href') || null,
    recipient: pick('recipient'),
    phone: pick('mobilephone'),
    telephone: pick('telephone'),
    document: pick('company'),
    zipCode: pick('zipcode'),
    country: pick('country'),
    province: pick('province'),
    city: pick('city'),
    address: [pick('address1', 'address'), pick('address2')].filter(Boolean).join(' ') || null,
    product: pick('productname'),
    sku: (clean($('body').text()).match(/SKU\s*[:：]\s*([A-Za-z0-9._-]+)/) || [])[1] || null,
    quantity: num(cells.quantity) ?? null,
  };
}
