// Business layer: one place that knows how to fetch and shape Wiio data,
// with a small in-memory cache so a page load does not hit Wiio every time.

import fs from 'node:fs';
import path from 'node:path';
import { WiioClient } from './wiioClient.js';
import { parseOrdersXlsx, parseTickets, parseFinance, parseOrderDetail } from './parsers.js';

const FIXTURES = path.resolve(process.cwd(), 'fixtures');

export class WiioService {
  constructor({ email, password, ttlSeconds = 300, mock = false, base } = {}) {
    this.mock = mock;
    this.ttl = ttlSeconds * 1000;
    this.client = mock ? null : new WiioClient({ email, password, base });
    this.cache = new Map();
    this.inflight = new Map();
  }

  async cached(key, fn) {
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.at < this.ttl) return hit.value;
    if (this.inflight.has(key)) return this.inflight.get(key);
    const promise = (async () => {
      try {
        const value = await fn();
        this.cache.set(key, { at: Date.now(), value });
        return value;
      } finally {
        this.inflight.delete(key);
      }
    })();
    this.inflight.set(key, promise);
    return promise;
  }

  clearCache() {
    this.cache.clear();
  }

  async orders({ pageSize = 1000 } = {}) {
    return this.cached('orders', async () => {
      if (this.mock) {
        return parseOrdersXlsx(fs.readFileSync(path.join(FIXTURES, 'orderlist.xls')));
      }
      const { buffer, url } = await this.client.fetchOrdersXlsx({ pageSize });
      const orders = parseOrdersXlsx(buffer);
      return orders.map((o) => ({ ...o, exportUrl: url }));
    });
  }

  async tickets() {
    return this.cached('tickets', async () => {
      if (this.mock) return parseTickets(fs.readFileSync(path.join(FIXTURES, 'tickets.html'), 'utf8'));
      return parseTickets(await this.client.getHtml('/CustomAfterSale/Index'));
    });
  }

  async finance() {
    return this.cached('finance', async () => {
      if (this.mock) return parseFinance(fs.readFileSync(path.join(FIXTURES, 'finance.html'), 'utf8'));
      return parseFinance(await this.client.getHtml('/CustomSetting/Account'));
    });
  }

  async balance() {
    const fin = await this.finance();
    return { balance: fin.balance, currency: fin.currency };
  }

  // Wiio's own per-order status ("To be distributed", ...) needs its internal
  // OrderId, which only the ticket list exposes. So detail works for orders
  // that have (or had) a support ticket.
  async orderDetail(orderNumber) {
    const wanted = String(orderNumber).replace(/^#/, '');
    if (this.mock) {
      const fixture = parseOrderDetail(fs.readFileSync(path.join(FIXTURES, 'orderdetail.html'), 'utf8'));
      return fixture.orderNo === wanted ? fixture : null;
    }
    const tickets = await this.tickets();
    const ticket = tickets.find((t) => t.orderNo === wanted && t.orderId);
    if (!ticket) return null;
    const detail = parseOrderDetail(await this.client.fetchOrderDetail(ticket.orderId));
    return { ...detail, protocol: ticket.protocol, ticketType: ticket.type };
  }

  async sync() {
    const [orders, tickets, fin] = await Promise.all([this.orders(), this.tickets(), this.finance()]);
    const byStore = {};
    for (const o of orders) byStore[o.store] = (byStore[o.store] || 0) + 1;
    const missingTracking = orders.filter((o) => !o.trackingNumber);
    return {
      generatedAt: new Date().toISOString(),
      balance: { balance: fin.balance, currency: fin.currency },
      summary: {
        orders: orders.length,
        withTracking: orders.length - missingTracking.length,
        withoutTracking: missingTracking.length,
        byStore,
        ticketsOpen: tickets.length,
      },
      orders,
      tickets,
    };
  }
}
