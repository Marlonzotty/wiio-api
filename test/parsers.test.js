import test from 'node:test';
// Fixtures are real Wiio pages with customer data, so they are not in the repo.
// Put them in fixtures/ locally (the zip has them) and the tests run; without
// them they are skipped instead of failing.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseOrdersXlsx, parseTickets, parseFinance, parseOrderDetail, normalizeDate } from '../src/parsers.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = (name) => path.join(here, '..', 'fixtures', name);
const hasFixtures = fs.existsSync(fixture('orderlist.xls'));
const withFixtures = hasFixtures ? test : test.skip;

withFixtures('order export parses every order once, with tracking codes', () => {
  const orders = parseOrdersXlsx(fs.readFileSync(fixture('orderlist.xls')));
  assert.ok(orders.length > 200, `expected the full order list, got ${orders.length}`);
  assert.equal(new Set(orders.map((o) => o.orderNumber)).size, orders.length, 'order numbers must be unique');
  const o = orders.find((x) => x.orderNumber === '1213');
  assert.ok(o, 'order 1213 missing');
  assert.equal(o.trackingNumber, 'RGTS612230701110001');
  assert.equal(o.customerName, 'Miguel Carlos Pinho Telles');
  assert.equal(o.finalPrice, 11);
  assert.equal(o.orderTime.iso, '2026-12-22T22:25:26');
  assert.equal(orders.filter((x) => !x.trackingNumber).length, orders.length - 207);
});

withFixtures('multi-product orders keep every product', () => {
  const orders = parseOrdersXlsx(fs.readFileSync(fixture('orderlist.xls')));
  const multi = orders.filter((o) => o.products.length > 1);
  assert.ok(multi.length >= 1, 'expected at least one multi-product order');
});

withFixtures('ticket list parses protocol and internal order id', () => {
  const tickets = parseTickets(fs.readFileSync(fixture('tickets.html'), 'utf8'));
  assert.equal(tickets.length, 2);
  const t = tickets.find((x) => x.orderNo === '1213');
  assert.equal(t.protocol, 'PD000000735682');
  assert.equal(t.orderId, '108298730');
  assert.equal(t.type, 'No tracking information');
});

withFixtures('finance page gives the balance', () => {
  const fin = parseFinance(fs.readFileSync(fixture('finance.html'), 'utf8'));
  assert.equal(fin.balance, 0.25);
});

withFixtures('order detail gives dispatch and logistics status', () => {
  const d = parseOrderDetail(fs.readFileSync(fixture('orderdetail.html'), 'utf8'));
  assert.equal(d.orderNo, '1211');
  assert.equal(d.dispatchStatus, 'To be distributed');
  assert.equal(d.logisticsStatus, 'not found');
  assert.equal(d.trackingNumber, 'RGTS612170932370040');
  assert.equal(d.recipient, 'Joana Darc Teixeira');
});

test('dates normalize without timezone guessing', () => {
  assert.deepEqual(normalizeDate('2026/12/23 6:32:46'), { raw: '2026/12/23 6:32:46', iso: '2026-12-23T06:32:46' });
  assert.equal(normalizeDate(''), null);
});
