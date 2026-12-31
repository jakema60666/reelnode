/* Project center routes: multi-project registry + series -> episode
   hierarchy. Canvas storage stays data/projects/<id>/project.json;
   the registry only carries metadata. Returns true when handled. */
import {
  listProjectCenter, createProject, updateProjectMeta, duplicateProject,
  trashProject, restoreProject, createSeries, updateSeries,
  createEpisode, promoteProjectToSeries, setProjectFavorite, archiveProject,
  unarchiveProject, projectPicker, searchProjectCenter,
} from '../projectCenter.mjs';

export async function handleProjectRoutes(ctx) {
  const { req, res, url, config, readJsonBody } = ctx;
  const sendJson = (...args) => { ctx.sendJson(...args); return true; };
  const p = url.pathname;
  const actorOf = (body) => String(req.headers['x-reelnode-actor'] || (body && body.actor) || '').slice(0, 80);
  if (!p.startsWith('/api/project-center')) return false;
  const reply = (result, okStatus = 200) =>
    sendJson(res, result?.ok ? okStatus : (result?.status || 422), result);
  try {
    if (p === '/api/project-center' && req.method === 'GET') {
      return reply(listProjectCenter(config.dataDir, {
        includeTrashed: url.searchParams.get('includeTrashed') === '1',
        includeArchived: url.searchParams.get('includeArchived') === '1',
      }));
    }
    if (p === '/api/project-center/picker' && req.method === 'GET') {
      return reply(projectPicker(config.dataDir, { includeArchived: url.searchParams.get('includeArchived') === '1' }));
    }
    if (p === '/api/project-center/search' && req.method === 'GET') {
      return reply(searchProjectCenter(config.dataDir, url.searchParams.get('q') || '', {
        includeTrashed: url.searchParams.get('includeTrashed') === '1',
        limit: Number(url.searchParams.get('limit')) || 50,
      }));
    }
    if (p === '/api/project-center/projects' && req.method === 'POST') {
      return reply(createProject(config.dataDir, await readJsonBody(req)), 201);
    }
    if (p === '/api/project-center/series' && req.method === 'POST') {
      return reply(createSeries(config.dataDir, await readJsonBody(req)), 201);
    }
    let m = /^\/api\/project-center\/projects\/([^/]+)$/.exec(p);
    if (m && req.method === 'PATCH') {
      const body = await readJsonBody(req);
      return reply(updateProjectMeta(config.dataDir, decodeURIComponent(m[1]), body, actorOf(body)));
    }
    m = /^\/api\/project-center\/projects\/([^/]+)\/(duplicate|trash|restore|promote-series|favorite|archive|unarchive)$/.exec(p);
    if (m && req.method === 'POST') {
      const id = decodeURIComponent(m[1]);
      const body = await readJsonBody(req).catch(() => ({}));
      const actor = actorOf(body);
      if (m[2] === 'favorite') return reply(setProjectFavorite(config.dataDir, id, body.favorite, actor));
      if (m[2] === 'archive') return reply(archiveProject(config.dataDir, id, actor));
      if (m[2] === 'unarchive') return reply(unarchiveProject(config.dataDir, id, actor));
      if (m[2] === 'duplicate') return reply(duplicateProject(config.dataDir, id, body, actor), 201);
      if (m[2] === 'trash') return reply(trashProject(config.dataDir, id, actor));
      if (m[2] === 'restore') return reply(restoreProject(config.dataDir, id, actor));
      return reply(promoteProjectToSeries(config.dataDir, id, body, actor), 201);
    }
    m = /^\/api\/project-center\/series\/([^/]+)$/.exec(p);
    if (m && req.method === 'PATCH') {
      return reply(updateSeries(config.dataDir, decodeURIComponent(m[1]), await readJsonBody(req)));
    }
    m = /^\/api\/project-center\/series\/([^/]+)\/episodes$/.exec(p);
    if (m && req.method === 'POST') {
      return reply(createEpisode(config.dataDir, decodeURIComponent(m[1]), await readJsonBody(req)), 201);
    }
    return sendJson(res, 404, { ok: false, error: 'PROJECT_CENTER_ROUTE_NOT_FOUND' });
  } catch (err) {
    return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
  }
}
