/**
 * Server-side Structured Script Importer Service (ReelNode #1)
 *
 * Exposes safe, atomic wrappers for:
 *   - POST /api/script/parse
 *   - POST /api/script/import
 */

import {
  SAMPLE_STRUCTURED_SCRIPT,
  parseStructuredScript,
  buildCanvasGraphFromStructured,
} from '../src/core/scriptImporter.js';
import { withProjectLock } from './concurrency.mjs';

export { SAMPLE_STRUCTURED_SCRIPT };

export function parseScriptRequest(body = {}) {
  const rawText = String(body.text ?? body.script ?? '');
  if (!rawText.trim()) {
    return {
      ok: false,
      statusCode: 400,
      error: 'EMPTY_SCRIPT_TEXT',
    };
  }
  const parsed = parseStructuredScript(rawText, {
    defaultDuration: body.defaultDuration,
  });
  return {
    ok: true,
    ...parsed,
  };
}

export async function importScriptToProject(store, lockDir, projectId, body = {}) {
  let structured = body.structured && typeof body.structured === 'object' ? body.structured : null;
  if (!structured) {
    const parsed = parseScriptRequest(body);
    if (!parsed.ok) return parsed;
    structured = parsed;
  }

  const ratio = String(body.ratio || '3:4');
  const mergeExisting = body.mergeExisting !== false;
  const persist = body.persist !== false;

  const result = await withProjectLock(lockDir, projectId, () => {
    const existing = store.load ? store.load(projectId) : null;
    const existingNodes = mergeExisting && existing && Array.isArray(existing.nodes) ? existing.nodes : [];
    const existingEdges = mergeExisting && existing && Array.isArray(existing.edges) ? existing.edges : [];

    const graph = buildCanvasGraphFromStructured(structured, {
      ratio,
      mergeExisting,
      existingNodes,
      title: body.title,
      idPrefix: body.idPrefix || `si_${Date.now().toString(36)}`,
    });

    const mergedNodes = mergeExisting ? [...existingNodes, ...graph.nodes] : graph.nodes;
    const edgeSeen = new Set(existingEdges.map((e) => `${e.from}->${e.to}`));
    const newUniqueEdges = graph.edges.filter((e) => !edgeSeen.has(`${e.from}->${e.to}`));
    const mergedEdges = mergeExisting ? [...existingEdges, ...newUniqueEdges] : graph.edges;

    const projectData = {
      ...(existing || {}),
      id: projectId,
      title: body.title || (existing && existing.title) || projectId,
      ratio,
      nodes: mergedNodes,
      edges: mergedEdges,
      lastScriptImport: {
        importedAt: new Date().toISOString(),
        stats: graph.stats,
        warningCount: Array.isArray(structured.warnings) ? structured.warnings.length : 0,
      },
      updatedAt: new Date().toISOString(),
    };

    if (persist && store.save) {
      store.save(projectId, projectData);
    }

    return {
      ok: true,
      projectId,
      persisted: persist,
      mergeExisting,
      structured: {
        characters: structured.characters || [],
        scenes: structured.scenes || [],
        shots: structured.shots || [],
        warnings: structured.warnings || [],
        unrecognizedLines: structured.unrecognizedLines || [],
        dedupSummary: structured.dedupSummary || { mergedCharacters: 0, mergedScenes: 0, events: [] },
        stats: structured.stats || {},
      },
      graph,
      totalNodes: mergedNodes.length,
      totalEdges: mergedEdges.length,
    };
  });

  return result;
}
