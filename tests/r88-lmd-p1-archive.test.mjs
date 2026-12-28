import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { createJsonProjectStore } from '../server/core.mjs';
import { saveTimelineEditorState, loadTimelineEditorState } from '../server/timelineExport.mjs';
import {
  ARCHIVE_FORMAT,
  ARCHIVE_VERSION,
  computeCrc32,
  computeManifestTotalSha256,
  exportProjectArchiveToFile,
  importProjectArchiveFromFile,
  planProjectArchiveExport,
} from '../server/projectArchive.mjs';

const LOOPBACK_IPV4 = ['127', '0', '0', '1'].join('.');
const SERVER_PATH = fileURLToPath(new URL('../server/index.mjs', import.meta.url));

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

/**
 * Helper to construct a raw ZIP32 buffer (STORE method 0) for crafting tamper / zip-slip / symlink test fixtures.
 */
function buildRawZip(entries) {
  const localParts = [];
  const cdParts = [];
  let offset = 0;

  for (const e of entries) {
    const nameBuf = Buffer.from(e.name, 'utf-8');
    const dataBuf = Buffer.isBuffer(e.data) ? e.data : Buffer.from(String(e.data || ''), 'utf-8');
    const crc = e.crcOverride !== undefined ? (e.crcOverride >>> 0) : computeCrc32(dataBuf, 0);
    const extAttr = e.externalAttrs !== undefined
      ? (e.externalAttrs >>> 0)
      : (((0o100644) << 16) >>> 0);

    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);
    lfh.writeUInt16LE(0x0800, 6);
    lfh.writeUInt16LE(0, 8); // STORE
    lfh.writeUInt16LE(0, 10);
    lfh.writeUInt16LE(0x0021, 12);
    lfh.writeUInt32LE(crc, 14);
    lfh.writeUInt32LE(dataBuf.length, 18);
    lfh.writeUInt32LE(dataBuf.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    lfh.writeUInt16LE(0, 28);
    localParts.push(lfh, nameBuf, dataBuf);

    const cdh = Buffer.alloc(46);
    cdh.writeUInt32LE(0x02014b50, 0);
    cdh.writeUInt16LE((3 << 8) | 20, 4);
    cdh.writeUInt16LE(20, 6);
    cdh.writeUInt16LE(0x0800, 8);
    cdh.writeUInt16LE(0, 10);
    cdh.writeUInt16LE(0, 12);
    cdh.writeUInt16LE(0x0021, 14);
    cdh.writeUInt32LE(crc, 16);
    cdh.writeUInt32LE(dataBuf.length, 20);
    cdh.writeUInt32LE(dataBuf.length, 24);
    cdh.writeUInt16LE(nameBuf.length, 28);
    cdh.writeUInt16LE(0, 30);
    cdh.writeUInt16LE(0, 32);
    cdh.writeUInt16LE(0, 34);
    cdh.writeUInt16LE(0, 36);
    cdh.writeUInt32LE(extAttr, 38);
    cdh.writeUInt32LE(offset, 42);
    cdParts.push(cdh, nameBuf);

    offset += 30 + nameBuf.length + dataBuf.length;
  }

  const cdBuf = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, cdBuf, eocd]);
}

function makeManifestForEntries(sourceId, sourceTitle, fileEntries, overrides = {}) {
  const files = fileEntries.map((e) => {
    const buf = Buffer.isBuffer(e.data) ? e.data : Buffer.from(String(e.data || ''), 'utf-8');
    return {
      path: e.name,
      category: e.name.startsWith('media/') ? 'media' : 'project',
      size: buf.length,
      sha256: sha256(buf),
      crc32: computeCrc32(buf, 0).toString(16).padStart(8, '0'),
      method: 'store',
    };
  });
  return {
    format: ARCHIVE_FORMAT,
    version: ARCHIVE_VERSION,
    archiveId: 'arch_test',
    createdAt: new Date().toISOString(),
    sourceProject: { id: sourceId, title: sourceTitle, revision: 1 },
    summary: { fileCount: files.length },
    files,
    totalSha256: computeManifestTotalSha256(files),
    ...overrides,
  };
}

function seedRichProject(dataDir, projectId = 'drama_ep1') {
  const store = createJsonProjectStore(dataDir);
  const projectDir = path.join(dataDir, 'projects', projectId);
  const mediaDir = path.join(projectDir, 'media');
  fs.mkdirSync(mediaDir, { recursive: true });

  // Media: small PNG-like frame + ~2 MiB pseudo-video buffer to exercise multi-chunk streaming
  const firstFrameBuf = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), crypto.randomBytes(4096)]);
  const lastFrameBuf = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), crypto.randomBytes(4096)]);
  const largeVideoBuf = crypto.randomBytes(2 * 1024 * 1024 + 137);
  fs.writeFileSync(path.join(mediaDir, 'shot1_first.png'), firstFrameBuf);
  fs.writeFileSync(path.join(mediaDir, 'shot1_last.png'), lastFrameBuf);
  fs.writeFileSync(path.join(mediaDir, 'shot1_clip.mp4'), largeVideoBuf);

  const projectDoc = {
    version: '2.0.0',
    id: projectId,
    title: '夜雨回声 EP1',
    revision: 3,
    documentRevision: { revision: 3, integrityHash: 'abc123def4567890' },
    nodes: [
      { id: 'n_char_lin', type: 'character', position: { x: 0, y: 0 }, data: { name: '林晚', refUrl: `/api/media/${projectId}/shot1_first.png` } },
      { id: 'n_scene_alley', type: 'scene', position: { x: 200, y: 0 }, data: { name: '雨夜旧巷' } },
      { id: 'n_prop_umbrella', type: 'prop', position: { x: 400, y: 0 }, data: { name: '黑骨油纸伞' } },
      {
        id: 'n_shot_1',
        type: 'shot',
        position: { x: 200, y: 200 },
        data: {
          title: '镜头1：回眸',
          firstFramePath: 'media/shot1_first.png',
          lastFramePath: 'media/shot1_last.png',
          videoUrl: `/api/media/${projectId}/shot1_clip.mp4`,
          reviewDecision: 'approve',
        },
      },
    ],
    edges: [
      { id: 'e_1', source: 'n_char_lin', target: 'n_shot_1' },
      { id: 'e_2', source: 'n_scene_alley', target: 'n_shot_1' },
      { id: 'e_3', source: 'n_prop_umbrella', target: 'n_shot_1' },
    ],
    timelineOrder: ['n_shot_1'],
    reviewDecisions: [
      { nodeId: 'n_shot_1', decision: 'approve', reviewer: 'human', feedback: '首尾帧连贯' },
    ],
    snapshots: [
      { revision: 1, title: '夜雨回声 EP1', nodes: [{ id: 'n_char_lin', type: 'character' }] },
      { revision: 2, title: '夜雨回声 EP1', nodes: [{ id: 'n_char_lin', type: 'character' }, { id: 'n_shot_1', type: 'shot' }] },
    ],
    trash: [
      { shot: { id: 'shot_deleted_0', title: '废镜' }, deletedAt: '2026-12-20T00:00:00.000Z' },
    ],
  };
  store.save(projectId, projectDoc);

  // episode-spec.json with character/scene/prop cards & frame bindings
  fs.writeFileSync(path.join(projectDir, 'episode-spec.json'), JSON.stringify({
    projectId,
    title: '夜雨回声 EP1',
    characters: [{ id: 'char_lin', name: '林晚' }],
    scenes: [{ id: 'scene_alley', name: '雨夜旧巷' }],
    props: [{ id: 'prop_umbrella', name: '黑骨油纸伞' }],
    shots: [{ id: 'shot_1', firstFramePath: 'media/shot1_first.png', lastFramePath: 'media/shot1_last.png' }],
  }, null, 2));

  // consistency.json & production.json
  fs.writeFileSync(path.join(projectDir, 'consistency.json'), JSON.stringify({
    version: '1.0.0',
    projectId,
    characters: { char_lin: { name: '林晚', anchor: 'media/shot1_first.png' } },
    scenes: { scene_alley: { name: '雨夜旧巷' } },
    qaHistory: [{ shotId: 'shot_1', verdict: 'PASS' }],
  }, null, 2));
  fs.writeFileSync(path.join(projectDir, 'production.json'), JSON.stringify({
    version: '1.0.0',
    projectId,
    lockedAspectRatio: '9:16',
    shots: { shot_1: { status: 'kept', keptDraftId: 'd1', lastFramePath: 'media/shot1_last.png' } },
    dependencies: { n_char_lin: ['n_shot_1'] },
    inFlight: {},
  }, null, 2));

  // Sidecar: timeline editor & multicam-grid & character-wardrobe
  saveTimelineEditorState(dataDir, projectId, {
    projectId,
    aspectRatio: '9:16',
    fps: 24,
    clips: [
      { id: 'clip_1', trackId: 'video', label: '镜头1', sourceRef: `/api/media/${projectId}/shot1_clip.mp4`, startSec: 0, durationSec: 4, sourceInSec: 0, sourceOutSec: 4 },
    ],
  });
  fs.mkdirSync(path.join(dataDir, 'multicam-grid'), { recursive: true });
  fs.writeFileSync(path.join(dataDir, 'multicam-grid', `${projectId}.json`), JSON.stringify({
    version: 1,
    projectId,
    records: { shot_1: { selectedFirstFrame: 'media/shot1_first.png', versions: [{ v: 1 }] } },
  }, null, 2));
  fs.mkdirSync(path.join(dataDir, 'character-wardrobe'), { recursive: true });
  fs.writeFileSync(path.join(dataDir, 'character-wardrobe', `${projectId}.json`), JSON.stringify({
    version: 1,
    projectId,
    characters: { char_lin: { outfits: [{ id: 'o1', name: '风衣', versions: [{ v: 1 }] }] } },
  }, null, 2));

  // Shared runtime tasks & events (include another project to prove strict project scoping!)
  fs.writeFileSync(path.join(dataDir, 'agent-tasks.json'), JSON.stringify({
    tasks: [
      { id: 'task_ep1_1', projectId, nodeId: 'n_shot_1', status: 'approved', reviewDecision: 'approve' },
      { id: 'task_other_1', projectId: 'other_project', nodeId: 'n_x', status: 'pending' },
    ],
  }, null, 2));
  fs.writeFileSync(path.join(dataDir, 'agent-events.json'), JSON.stringify([
    { id: 'ev_ep1_1', projectId, nodeId: 'n_shot_1', taskId: 'task_ep1_1', type: 'review.decision', decision: 'approve' },
    { id: 'ev_other_1', projectId: 'other_project', nodeId: 'n_x', type: 'task.created' },
  ], null, 2));

  return {
    firstFrameSha: sha256(firstFrameBuf),
    lastFrameSha: sha256(lastFrameBuf),
    largeVideoSha: sha256(largeVideoBuf),
  };
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, LOOPBACK_IPV4, () => {
      const addr = srv.address();
      srv.close(() => resolve(addr.port));
    });
    srv.on('error', reject);
  });
}

async function startServer(dataDir, token) {
  const port = await getFreePort();
  let stdout = '';
  let stderr = '';
  const child = spawn(process.execPath, [SERVER_PATH], {
    env: {
      ...process.env,
      HOST: LOOPBACK_IPV4,
      PORT: String(port),
      DATA_DIR: dataDir,
      REELNODE_ACCESS_TOKEN: token,
      GEMINI_API_KEY: '',
      OPENAI_API_KEY: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill('SIGTERM');
      reject(new Error(`Server start timeout: stdout=${stdout} stderr=${stderr}`));
    }, 6000);
    child.stdout.on('data', (chunk) => {
      stdout += String(chunk);
      if (stdout.includes('listening on')) {
        clearTimeout(timer);
        resolve();
      }
    });
    child.stderr.on('data', (chunk) => { stderr += String(chunk); });
    child.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Server exited early with ${code}: stderr=${stderr}`));
    });
  });
  const stop = () => new Promise((resolve) => {
    if (child.exitCode !== null) return resolve();
    const timer = setTimeout(() => { child.kill('SIGKILL'); resolve(); }, 2000);
    child.once('exit', () => { clearTimeout(timer); resolve(); });
    child.kill('SIGTERM');
  });
  return { baseUrl: `http://${LOOPBACK_IPV4}:${port}`, stop };
}

test('R88-1: export -> import roundtrip preserves full project state, revisions, trash, cards, reviews, frame bindings, sidecars, and streamed 2MiB media', async () => {
  const srcDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reelnode-r88-src-'));
  const dstDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reelnode-r88-dst-'));
  const zipPath = path.join(os.tmpdir(), `reelnode-r88-rt-${Date.now()}.zip`);

  try {
    const hashes = seedRichProject(srcDir, 'drama_ep1');
    const exp = await exportProjectArchiveToFile(srcDir, 'drama_ep1', zipPath);
    assert.equal(exp.ok, true);
    assert.equal(exp.format, ARCHIVE_FORMAT);
    assert.equal(exp.version, ARCHIVE_VERSION);
    assert.ok(exp.archiveBytes > 2 * 1024 * 1024);
    assert.equal(exp.manifest.summary.mediaCount, 3);
    assert.equal(exp.manifest.summary.nodeCount, 4);
    assert.equal(exp.manifest.summary.edgeCount, 3);
    assert.ok(exp.manifest.summary.characterCardCount >= 1);
    assert.ok(exp.manifest.summary.sceneCardCount >= 1);
    assert.ok(exp.manifest.summary.propCardCount >= 1);
    assert.ok(exp.manifest.summary.reviewDecisionCount >= 1);
    assert.equal(exp.manifest.summary.revisionCount, 2);
    assert.equal(exp.manifest.summary.trashCount, 1);
    assert.ok(exp.manifest.summary.frameBindingCount >= 2);
    assert.equal(exp.manifest.summary.taskCount, 1); // other_project excluded
    assert.equal(exp.manifest.summary.eventCount, 1); // other_project excluded

    // Verify media entries used STORE and JSON entries used DEFLATE
    const mediaManifestEntry = exp.manifest.files.find((f) => f.path === 'media/shot1_clip.mp4');
    const projectManifestEntry = exp.manifest.files.find((f) => f.path === 'project/project.json');
    assert.equal(mediaManifestEntry.method, 'store');
    assert.equal(projectManifestEntry.method, 'deflate');
    assert.equal(mediaManifestEntry.sha256, hashes.largeVideoSha);

    // Import into clean dataDir
    const imp = await importProjectArchiveFromFile(dstDir, zipPath);
    assert.equal(imp.ok, true);
    assert.equal(imp.projectId, 'drama_ep1');
    assert.equal(imp.remapped, false);
    assert.equal(imp.totalSha256, exp.manifest.totalSha256);

    const dstStore = createJsonProjectStore(dstDir);
    const dstProj = dstStore.get('drama_ep1');
    assert.equal(dstProj.title, '夜雨回声 EP1');
    assert.equal(dstProj.revision, 3);
    assert.deepEqual(dstProj.documentRevision, { revision: 3, integrityHash: 'abc123def4567890' });
    assert.equal(dstProj.nodes.length, 4);
    assert.equal(dstProj.edges.length, 3);
    assert.equal(dstProj.snapshots.length, 2);
    assert.equal(dstProj.trash.length, 1);
    assert.equal(dstProj.trash[0].shot.id, 'shot_deleted_0');
    assert.equal(dstProj.reviewDecisions[0].decision, 'approve');
    assert.equal(dstProj.nodes[3].data.firstFramePath, 'media/shot1_first.png');
    assert.equal(dstProj.nodes[3].data.lastFramePath, 'media/shot1_last.png');

    // Sidecars preserved
    const tl = loadTimelineEditorState(dstDir, 'drama_ep1');
    assert.equal(tl.ok, true);
    assert.equal(tl.exists, true);
    assert.equal(tl.timeline.clips.length, 1);
    assert.ok(fs.existsSync(path.join(dstDir, 'multicam-grid', 'drama_ep1.json')));
    assert.ok(fs.existsSync(path.join(dstDir, 'character-wardrobe', 'drama_ep1.json')));

    // Scoped tasks & events restored without leaking other_project
    const dstTasks = JSON.parse(fs.readFileSync(path.join(dstDir, 'agent-tasks.json'), 'utf-8'));
    assert.equal(dstTasks.tasks.length, 1);
    assert.equal(dstTasks.tasks[0].id, 'task_ep1_1');
    const dstEvents = JSON.parse(fs.readFileSync(path.join(dstDir, 'agent-events.json'), 'utf-8'));
    assert.equal(dstEvents.length, 1);
    assert.equal(dstEvents[0].id, 'ev_ep1_1');

    // Byte-for-byte media integrity
    const dstMedia = path.join(dstDir, 'projects', 'drama_ep1', 'media');
    assert.equal(sha256(fs.readFileSync(path.join(dstMedia, 'shot1_first.png'))), hashes.firstFrameSha);
    assert.equal(sha256(fs.readFileSync(path.join(dstMedia, 'shot1_last.png'))), hashes.lastFrameSha);
    assert.equal(sha256(fs.readFileSync(path.join(dstMedia, 'shot1_clip.mp4'))), hashes.largeVideoSha);
  } finally {
    fs.rmSync(srcDir, { recursive: true, force: true });
    fs.rmSync(dstDir, { recursive: true, force: true });
    fs.rmSync(zipPath, { force: true });
  }
});

test('R88-2: rejects sha256 tamper, totalSha256 tamper, bad format/version, and undeclared entries', async () => {
  const dstDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reelnode-r88-tamper-'));
  const tmpFiles = [];
  const writeZip = (name, buf) => {
    const p = path.join(os.tmpdir(), `reelnode-r88-${name}-${Date.now()}.zip`);
    fs.writeFileSync(p, buf);
    tmpFiles.push(p);
    return p;
  };

  try {
    const origProj = Buffer.from(JSON.stringify({ id: 'p1', title: 'Original', nodes: [], edges: [] }), 'utf-8');
    const tamperedProj = Buffer.from(JSON.stringify({ id: 'p1', title: 'Tampered', nodes: [], edges: [] }), 'utf-8');
    const media = Buffer.from('PNGDATA1234', 'utf-8');

    // A: per-file sha256 mismatch (even with valid ZIP CRC32)
    const manifestA = makeManifestForEntries('p1', 'Original', [
      { name: 'project/project.json', data: origProj },
      { name: 'media/a.png', data: media },
    ]);
    const zipA = writeZip('sha', buildRawZip([
      { name: 'project/project.json', data: tamperedProj },
      { name: 'media/a.png', data: media },
      { name: 'manifest.json', data: JSON.stringify(manifestA) },
    ]));
    const resA = await importProjectArchiveFromFile(dstDir, zipA);
    assert.equal(resA.ok, false);
    assert.equal(resA.error, 'ARCHIVE_SHA256_MISMATCH');
    assert.equal(resA.rolledBack, true);

    // B: totalSha256 mismatch
    const manifestB = makeManifestForEntries('p1', 'Original', [
      { name: 'project/project.json', data: origProj },
    ], { totalSha256: '0'.repeat(64) });
    const zipB = writeZip('totalsha', buildRawZip([
      { name: 'project/project.json', data: origProj },
      { name: 'manifest.json', data: JSON.stringify(manifestB) },
    ]));
    const resB = await importProjectArchiveFromFile(dstDir, zipB);
    assert.equal(resB.ok, false);
    assert.equal(resB.error, 'ARCHIVE_TOTAL_SHA256_MISMATCH');

    // C: bad format & version
    const manifestC = makeManifestForEntries('p1', 'Original', [
      { name: 'project/project.json', data: origProj },
    ], { format: 'other.format/v2' });
    const zipC = writeZip('fmt', buildRawZip([
      { name: 'project/project.json', data: origProj },
      { name: 'manifest.json', data: JSON.stringify(manifestC) },
    ]));
    const resC = await importProjectArchiveFromFile(dstDir, zipC);
    assert.equal(resC.ok, false);
    assert.equal(resC.error, 'ARCHIVE_FORMAT_MISMATCH');

    const manifestD = makeManifestForEntries('p1', 'Original', [
      { name: 'project/project.json', data: origProj },
    ], { version: 99 });
    const zipD = writeZip('ver', buildRawZip([
      { name: 'project/project.json', data: origProj },
      { name: 'manifest.json', data: JSON.stringify(manifestD) },
    ]));
    const resD = await importProjectArchiveFromFile(dstDir, zipD);
    assert.equal(resD.ok, false);
    assert.equal(resD.error, 'ARCHIVE_VERSION_MISMATCH');

    // E: undeclared extra file in ZIP
    const manifestE = makeManifestForEntries('p1', 'Original', [
      { name: 'project/project.json', data: origProj },
    ]);
    const zipE = writeZip('extra', buildRawZip([
      { name: 'project/project.json', data: origProj },
      { name: 'media/smuggled.png', data: media },
      { name: 'manifest.json', data: JSON.stringify(manifestE) },
    ]));
    const resE = await importProjectArchiveFromFile(dstDir, zipE);
    assert.equal(resE.ok, false);
    assert.equal(resE.error, 'ARCHIVE_UNDECLARED_FILE');

    // No half-baked project created
    assert.equal(fs.existsSync(path.join(dstDir, 'projects', 'p1')), false);
  } finally {
    fs.rmSync(dstDir, { recursive: true, force: true });
    for (const f of tmpFiles) fs.rmSync(f, { force: true });
  }
});

test('R88-3: rejects zip-slip (absolute path, .., backslash, symlink) on import and rejects symlink / 0-byte media on export', async () => {
  const dstDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reelnode-r88-slip-'));
  const expDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reelnode-r88-expguard-'));
  const tmpFiles = [];
  const writeZip = (name, buf) => {
    const p = path.join(os.tmpdir(), `reelnode-r88-${name}-${Date.now()}.zip`);
    fs.writeFileSync(p, buf);
    tmpFiles.push(p);
    return p;
  };

  try {
    // Absolute path
    const zAbs = writeZip('abs', buildRawZip([{ name: '/etc/passwd', data: 'x' }]));
    const rAbs = await importProjectArchiveFromFile(dstDir, zAbs);
    assert.equal(rAbs.ok, false);
    assert.equal(rAbs.error, 'ZIP_SLIP_ABSOLUTE_PATH');

    // Parent traversal ..
    const zDot = writeZip('dot', buildRawZip([{ name: 'project/../../escape.json', data: '{}' }]));
    const rDot = await importProjectArchiveFromFile(dstDir, zDot);
    assert.equal(rDot.ok, false);
    assert.ok(rDot.error.startsWith('ZIP_SLIP_'), `expected ZIP_SLIP_*, got ${rDot.error}`);

    // Backslash traversal
    const zBs = writeZip('bs', buildRawZip([{ name: 'media\\..\\escape.png', data: 'x' }]));
    const rBs = await importProjectArchiveFromFile(dstDir, zBs);
    assert.equal(rBs.ok, false);
    assert.equal(rBs.error, 'ZIP_SLIP_BACKSLASH');

    // Symlink entry (Unix S_IFLNK = 0o120000)
    const zSym = writeZip('sym', buildRawZip([{
      name: 'media/evil_link.png',
      data: '/etc/passwd',
      externalAttrs: ((0o120777) << 16) >>> 0,
    }]));
    const rSym = await importProjectArchiveFromFile(dstDir, zSym);
    assert.equal(rSym.ok, false);
    assert.equal(rSym.error, 'ZIP_SYMLINK_FORBIDDEN');

    // Export guards: 0-byte media file & symlink in media dir
    const store = createJsonProjectStore(expDir);
    store.save('p_empty', { id: 'p_empty', title: 'Empty Media', nodes: [], edges: [] });
    const emptyMediaDir = path.join(expDir, 'projects', 'p_empty', 'media');
    fs.mkdirSync(emptyMediaDir, { recursive: true });
    fs.writeFileSync(path.join(emptyMediaDir, 'zero.mp4'), Buffer.alloc(0));
    const emptyPlan = planProjectArchiveExport(expDir, 'p_empty');
    assert.equal(emptyPlan.ok, false);
    assert.equal(emptyPlan.error, 'MEDIA_EMPTY');

    store.save('p_sym', { id: 'p_sym', title: 'Symlink Media', nodes: [], edges: [] });
    const symMediaDir = path.join(expDir, 'projects', 'p_sym', 'media');
    fs.mkdirSync(symMediaDir, { recursive: true });
    const outsideFile = path.join(expDir, 'secret.txt');
    fs.writeFileSync(outsideFile, 'secret');
    fs.symlinkSync(outsideFile, path.join(symMediaDir, 'leak.png'));
    const symPlan = planProjectArchiveExport(expDir, 'p_sym');
    assert.equal(symPlan.ok, false);
    assert.equal(symPlan.error, 'SYMLINK_FORBIDDEN');
  } finally {
    fs.rmSync(dstDir, { recursive: true, force: true });
    fs.rmSync(expDir, { recursive: true, force: true });
    for (const f of tmpFiles) fs.rmSync(f, { force: true });
  }
});

test('R88-4: ID conflict remaps project/node/edge/task/event IDs without overwriting existing project, and conflictPolicy=error rejects same-ID / same-title', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reelnode-r88-remap-'));
  const zipPath = path.join(os.tmpdir(), `reelnode-r88-remap-${Date.now()}.zip`);

  try {
    seedRichProject(dataDir, 'drama_ep1');
    const exp = await exportProjectArchiveToFile(dataDir, 'drama_ep1', zipPath);
    assert.equal(exp.ok, true);

    const store = createJsonProjectStore(dataDir);
    const origBefore = store.get('drama_ep1');

    // conflictPolicy='error' blocks overwrite on same ID
    const errId = await importProjectArchiveFromFile(dataDir, zipPath, { conflictPolicy: 'error' });
    assert.equal(errId.ok, false);
    assert.equal(errId.status, 409);
    assert.equal(errId.error, 'PROJECT_ALREADY_EXISTS');

    // conflictPolicy='error' blocks overwrite on same title even with new targetProjectId
    const errTitle = await importProjectArchiveFromFile(dataDir, zipPath, { conflictPolicy: 'error', targetProjectId: 'brand_new_id' });
    assert.equal(errTitle.ok, false);
    assert.equal(errTitle.status, 409);
    assert.equal(errTitle.error, 'PROJECT_TITLE_CONFLICT');

    // Default remap policy creates new unique projectId & remaps internal IDs consistently
    const imp = await importProjectArchiveFromFile(dataDir, zipPath, { conflictPolicy: 'remap' });
    assert.equal(imp.ok, true);
    assert.equal(imp.remapped, true);
    assert.equal(imp.idConflict, true);
    assert.equal(imp.titleConflict, true);
    assert.notEqual(imp.projectId, 'drama_ep1');

    // Original untouched
    const origAfter = store.get('drama_ep1');
    assert.deepEqual(origAfter, origBefore);

    // Imported graph has remapped IDs & consistent edges / timelineOrder / media URLs
    const imported = store.get(imp.projectId);
    assert.equal(imported.id, imp.projectId);
    const origNodeIds = new Set(origBefore.nodes.map((n) => n.id));
    for (const n of imported.nodes) {
      assert.equal(origNodeIds.has(n.id), false, `node id should be remapped: ${n.id}`);
    }
    const impNodeIds = new Set(imported.nodes.map((n) => n.id));
    for (const e of imported.edges) {
      assert.equal(impNodeIds.has(e.source), true);
      assert.equal(impNodeIds.has(e.target), true);
    }
    for (const tid of imported.timelineOrder) {
      assert.equal(impNodeIds.has(tid), true);
    }
    const shotNode = imported.nodes.find((n) => n.type === 'shot');
    assert.ok(shotNode.data.videoUrl.startsWith(`/api/media/${imp.projectId}/`));

    // Tasks & events appended with unique remapped IDs
    const tasks = JSON.parse(fs.readFileSync(path.join(dataDir, 'agent-tasks.json'), 'utf-8')).tasks;
    const ep1Tasks = tasks.filter((t) => t.projectId === 'drama_ep1');
    const impTasks = tasks.filter((t) => t.projectId === imp.projectId);
    assert.equal(ep1Tasks.length, 1);
    assert.equal(impTasks.length, 1);
    assert.notEqual(impTasks[0].id, ep1Tasks[0].id);
    assert.equal(impNodeIds.has(impTasks[0].nodeId), true);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(zipPath, { force: true });
  }
});

test('R88-5: mid-import failure rolls back project dir, sidecars, and pre-existing global tasks/events byte-for-byte', async () => {
  const srcDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reelnode-r88-rb-src-'));
  const dstDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reelnode-r88-rb-dst-'));
  const zipPath = path.join(os.tmpdir(), `reelnode-r88-rb-${Date.now()}.zip`);

  try {
    seedRichProject(srcDir, 'drama_ep1');
    const exp = await exportProjectArchiveToFile(srcDir, 'drama_ep1', zipPath);
    assert.equal(exp.ok, true);

    // Pre-populate destination with existing global agent-tasks.json & agent-events.json
    const existingTasksRaw = `${JSON.stringify({ tasks: [{ id: 'keep_t1', projectId: 'existing_p' }] }, null, 2)}\n`;
    const existingEventsRaw = `${JSON.stringify([{ id: 'keep_e1', projectId: 'existing_p' }], null, 2)}\n`;
    fs.writeFileSync(path.join(dstDir, 'agent-tasks.json'), existingTasksRaw);
    fs.writeFileSync(path.join(dstDir, 'agent-events.json'), existingEventsRaw);

    // Fault injected at before_finalize (after project dir, media, sidecars, tasks, events were written)
    const imp = await importProjectArchiveFromFile(dstDir, zipPath, { _injectFailureAt: 'before_finalize' });
    assert.equal(imp.ok, false);
    assert.equal(imp.error, 'INJECTED_FAILURE');
    assert.equal(imp.rolledBack, true);

    // Verify ZERO half-baked artifacts remain
    assert.equal(fs.existsSync(path.join(dstDir, 'projects', 'drama_ep1')), false);
    assert.equal(fs.existsSync(path.join(dstDir, 'timeline', 'drama_ep1.json')), false);
    assert.equal(fs.existsSync(path.join(dstDir, 'multicam-grid', 'drama_ep1.json')), false);
    assert.equal(fs.existsSync(path.join(dstDir, 'character-wardrobe', 'drama_ep1.json')), false);
    assert.equal(fs.existsSync(path.join(dstDir, '.archive-staging')), false);

    // Verify pre-existing global files restored identically
    assert.equal(fs.readFileSync(path.join(dstDir, 'agent-tasks.json'), 'utf-8'), existingTasksRaw);
    assert.equal(fs.readFileSync(path.join(dstDir, 'agent-events.json'), 'utf-8'), existingEventsRaw);

    // Verify rollback on real FS failure: sidecar parent dir blocked by a regular file mid-commit
    const blockedId = 'blocked_sidecar_proj';
    const timelineBlocker = path.join(dstDir, 'timeline');
    fs.writeFileSync(timelineBlocker, 'not-a-directory');
    const impFs = await importProjectArchiveFromFile(dstDir, zipPath, { targetProjectId: blockedId });
    assert.equal(impFs.ok, false);
    assert.equal(impFs.rolledBack, true);
    assert.equal(fs.existsSync(path.join(dstDir, 'projects', blockedId)), false);
    assert.equal(fs.readFileSync(timelineBlocker, 'utf-8'), 'not-a-directory');
    assert.equal(fs.readFileSync(path.join(dstDir, 'agent-tasks.json'), 'utf-8'), existingTasksRaw);
    assert.equal(fs.readFileSync(path.join(dstDir, 'agent-events.json'), 'utf-8'), existingEventsRaw);
  } finally {
    fs.rmSync(srcDir, { recursive: true, force: true });
    fs.rmSync(dstDir, { recursive: true, force: true });
    fs.rmSync(zipPath, { force: true });
  }
});

test('R88-6: HTTP archive export/import streaming routes enforce auth and complete roundtrip with conflict remap & 409', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reelnode-r88-http-'));
  const token = 'r88-http-secret';
  const hashes = seedRichProject(dataDir, 'drama_ep1');
  const srv = await startServer(dataDir, token);

  try {
    // Unauthorized rejected
    const unauth = await fetch(`${srv.baseUrl}/api/projects/drama_ep1/archive/export`);
    assert.equal(unauth.status, 401);

    // Stream export
    const expRes = await fetch(`${srv.baseUrl}/api/projects/drama_ep1/archive/export`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(expRes.status, 200);
    assert.equal(expRes.headers.get('content-type'), 'application/zip');
    assert.equal(expRes.headers.get('x-reelnode-archive-format'), ARCHIVE_FORMAT);
    const zipBytes = Buffer.from(await expRes.arrayBuffer());
    assert.ok(zipBytes.length > 2 * 1024 * 1024);

    // Import same ZIP with conflictPolicy=error -> 409
    const errRes = await fetch(`${srv.baseUrl}/api/projects/archive/import?conflictPolicy=error`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/zip' },
      body: zipBytes,
    });
    assert.equal(errRes.status, 409);

    // Import same ZIP with default remap -> 201 + new projectId
    const impRes = await fetch(`${srv.baseUrl}/api/projects/archive/import`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/zip' },
      body: zipBytes,
    });
    assert.equal(impRes.status, 201);
    const impJson = await impRes.json();
    assert.equal(impJson.ok, true);
    assert.equal(impJson.remapped, true);
    assert.notEqual(impJson.projectId, 'drama_ep1');

    // Streamed 2MiB media is immediately served from the imported project with matching sha256
    const mediaRes = await fetch(`${srv.baseUrl}/api/media/${impJson.projectId}/shot1_clip.mp4`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(mediaRes.status, 200);
    const fetchedVideo = Buffer.from(await mediaRes.arrayBuffer());
    assert.equal(sha256(fetchedVideo), hashes.largeVideoSha);
  } finally {
    await srv.stop();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
