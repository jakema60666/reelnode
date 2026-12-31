/* Global asset link scope routes: one asset linked across projects/episodes;
   updating it marks linked nodes + downstream stale in each project canvas. */
import {
  listAssets, createLinkedAsset, updateLinkedAsset, deleteLinkedAsset,
  linkProjectAsset, unlinkProjectAsset,
} from '../assetLinks.mjs';

export async function handleAssetLinkRoutes(ctx) {
  const { req, res, url, config, readJsonBody } = ctx;
  const sendJson = (...args) => { ctx.sendJson(...args); return true; };
  const p = url.pathname;
  if (!p.startsWith('/api/asset-links')) return false;
  const reply = (result, okStatus = 200) =>
    sendJson(res, result?.ok ? okStatus : (result?.status || 422), result);
  try {
    if (p === '/api/asset-links' && req.method === 'GET') {
      return reply(listAssets(config.dataDir, { projectId: url.searchParams.get('projectId') || '' }));
    }
    if (p === '/api/asset-links/assets' && req.method === 'POST') {
      return reply(createLinkedAsset(config.dataDir, await readJsonBody(req)), 201);
    }
    if (p === '/api/asset-links/links' && req.method === 'POST') {
      return reply(linkProjectAsset(config.dataDir, await readJsonBody(req)), 201);
    }
    if (p === '/api/asset-links/links' && req.method === 'DELETE') {
      return reply(unlinkProjectAsset(config.dataDir, await readJsonBody(req)));
    }
    const m = /^\/api\/asset-links\/assets\/([^/]+)$/.exec(p);
    if (m && req.method === 'PATCH') {
      return reply(updateLinkedAsset(config.dataDir, decodeURIComponent(m[1]), await readJsonBody(req)));
    }
    if (m && req.method === 'DELETE') {
      return reply(deleteLinkedAsset(config.dataDir, decodeURIComponent(m[1])));
    }
    return sendJson(res, 404, { ok: false, error: 'ASSET_LINK_ROUTE_NOT_FOUND' });
  } catch (err) {
    return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
  }
}
