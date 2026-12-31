import fs from 'node:fs';
import path from 'node:path';
import { createOrder, planImages, acceptResult, finishOrder } from '../../src/core/orderPipeline.js';
import {
  assertSafeSegment as defaultAssertSafeSegment,
  checkSymlinkEscape,
  readJsonStrictSync,
  writeJsonAtomicSync,
} from '../securityR2.mjs';

export async function handleOrderRoutes(ctx) {
  const { req, res, url, config, readJsonBody } = ctx;
  const p = url.pathname;
  if (p !== '/api/orders' && !p.startsWith('/api/orders/')) return false;

  const send = (status, body) => {
    ctx.sendJson(res, status, body);
    return true;
  };
  const safeSegment = typeof ctx.assertSafeSegment === 'function'
    ? ctx.assertSafeSegment
    : defaultAssertSafeSegment;

  const dir = path.resolve(config.dataDir, 'orders');

  const resolveOrderFile = (rawId) => {
    const check = safeSegment(rawId);
    if (!check.ok) {
      const err = new Error(check.error || '无效订单 ID');
      err.statusCode = 400;
      err.code = 'INVALID_ORDER_ID';
      throw err;
    }
    const candidate = path.resolve(dir, `${check.value}.json`);
    const sym = checkSymlinkEscape(candidate, dir);
    if (!sym.ok) {
      const err = new Error(sym.error || 'PATH_TRAVERSAL_BLOCKED');
      err.statusCode = sym.status || 403;
      err.code = 'PATH_TRAVERSAL_BLOCKED';
      throw err;
    }
    return candidate;
  };

  try {
    if (p === '/api/orders' && req.method === 'POST') {
      const b = await readJsonBody(req);
      const r = createOrder(b);
      if (!r.ok) return send(422, r);
      const filePath = resolveOrderFile(r.order.id);
      fs.mkdirSync(dir, { recursive: true });
      writeJsonAtomicSync(filePath, r.order);
      return send(200, r);
    }

    if (p === '/api/orders/images' && req.method === 'POST') {
      const b = await readJsonBody(req);
      const r = planImages(b, b?.pools);
      return send(r.ok ? 200 : 422, r);
    }

    if (p === '/api/orders/result' && req.method === 'POST') {
      const b = await readJsonBody(req);
      const filePath = resolveOrderFile(b?.orderId);
      let order;
      try {
        order = readJsonStrictSync(filePath);
      } catch (err) {
        if (err.code === 'ENOENT') return send(404, { ok: false, error: 'order not found' });
        throw err;
      }
      const r = acceptResult(order, b?.taskId, b?.artifact);
      if (r.ok) writeJsonAtomicSync(filePath, order);
      return send(r.ok ? 200 : 422, r);
    }

    if (p === '/api/orders/finish' && req.method === 'POST') {
      const b = await readJsonBody(req);
      const filePath = resolveOrderFile(b?.orderId);
      let order;
      try {
        order = readJsonStrictSync(filePath);
      } catch (err) {
        if (err.code === 'ENOENT') return send(404, { ok: false, error: 'order not found' });
        throw err;
      }
      const r = finishOrder(order, b?.qc);
      if (r.ok) writeJsonAtomicSync(filePath, order);
      return send(r.ok ? 200 : 422, r);
    }

    if (p === '/api/orders' && req.method === 'GET') {
      const filePath = resolveOrderFile(url.searchParams.get('id'));
      try {
        return send(200, { ok: true, order: readJsonStrictSync(filePath) });
      } catch (err) {
        if (err.code === 'ENOENT') return send(404, { ok: false, error: 'order not found' });
        throw err;
      }
    }

    return false;
  } catch (err) {
    return send(err.statusCode || 400, {
      ok: false,
      ...(err.code ? { code: err.code } : {}),
      error: err.message,
    });
  }
}
