import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { checkMediaToolchain } from './timelinePlanner.mjs';
import { MCP_TOOL_SCHEMAS } from './mcp.mjs';

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_REPO_ROOT = path.resolve(MODULE_DIR, '..');
const LOOPBACK_IPV4 = ['127', '0', '0', '1'].join('.');
const EXPECTED_MCP_TOOL_COUNT = 39;

function checkNodeVersion(versionStr = process.versions.node) {
  const major = Number(String(versionStr || '0').split('.')[0]);
  const ok = Number.isFinite(major) && major >= 18;
  return {
    id: 'node_version',
    label: 'Node.js runtime (>= 18)',
    status: ok ? 'pass' : 'fail',
    required: true,
    detail: `v${versionStr}`,
    hint: ok ? '' : 'Install Node.js 18 or newer.',
  };
}

function checkDataDirWritable(dataDir) {
  const resolved = path.resolve(String(dataDir || path.join(DEFAULT_REPO_ROOT, 'data')));
  const existed = fs.existsSync(resolved);
  let created = false;
  try {
    if (!existed) {
      fs.mkdirSync(resolved, { recursive: true });
      created = true;
    }
    const probe = path.join(resolved, `.reelnode_doctor_${process.pid}_${Date.now()}.tmp`);
    fs.writeFileSync(probe, 'ok', 'utf-8');
    const back = fs.readFileSync(probe, 'utf-8');
    fs.unlinkSync(probe);
    if (back !== 'ok') {
      return {
        id: 'data_dir',
        label: 'DATA_DIR writable',
        status: 'fail',
        required: true,
        detail: `Probe readback mismatch in ${resolved}`,
        hint: 'Check filesystem permissions for DATA_DIR.',
      };
    }
    if (created) {
      try { fs.rmdirSync(resolved); } catch { /* leave if non-empty */ }
    }
    return {
      id: 'data_dir',
      label: 'DATA_DIR writable',
      status: 'pass',
      required: true,
      detail: resolved,
      hint: '',
    };
  } catch (err) {
    return {
      id: 'data_dir',
      label: 'DATA_DIR writable',
      status: 'fail',
      required: true,
      detail: err?.message || String(err),
      hint: 'Set DATA_DIR to a writable directory.',
    };
  }
}

function checkToolchain() {
  const tc = checkMediaToolchain();
  const ffOk = Boolean(tc?.ffmpeg?.available);
  const fpOk = Boolean(tc?.ffprobe?.available);
  const status = ffOk && fpOk ? 'pass' : 'warn';
  return {
    id: 'media_toolchain',
    label: 'FFmpeg & ffprobe toolchain',
    status,
    required: false,
    detail: `ffmpeg=${ffOk ? 'ok' : 'missing'}, ffprobe=${fpOk ? 'ok' : 'missing'}`,
    hint: status === 'pass' ? '' : (Array.isArray(tc?.hints) && tc.hints.join(' ')) || 'Install ffmpeg and ffprobe for MP4 stitching and frame extraction.',
  };
}

function checkPortAvailability(host = LOOPBACK_IPV4, port = 8787) {
  const targetPort = Number(port);
  if (!Number.isFinite(targetPort) || targetPort < 0 || targetPort > 65535) {
    return Promise.resolve({
      id: 'server_port',
      label: `Server port (${port})`,
      status: 'warn',
      required: false,
      detail: 'Invalid port value',
      hint: 'Use a TCP port between 1 and 65535.',
    });
  }
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.unref();
    srv.once('error', (err) => {
      resolve({
        id: 'server_port',
        label: `Server port (${targetPort})`,
        status: 'warn',
        required: false,
        detail: err?.code === 'EADDRINUSE' ? `Port ${targetPort} is currently in use` : (err?.message || String(err)),
        hint: `Stop the process bound to port ${targetPort} or set PORT=<other>.`,
      });
    });
    srv.listen(targetPort, host, () => {
      srv.close(() => {
        resolve({
          id: 'server_port',
          label: `Server port (${targetPort})`,
          status: 'pass',
          required: false,
          detail: `Port ${targetPort} is available on ${host}`,
          hint: '',
        });
      });
    });
  });
}

async function checkCoreImports(repoRoot) {
  const required = [
    'src/core/graphEngine.js',
    'src/core/studioFeatures.js',
    'server/core.mjs',
  ];
  const missing = [];
  const failed = [];
  for (const rel of required) {
    const abs = path.join(repoRoot, rel);
    if (!fs.existsSync(abs)) {
      missing.push(rel);
      continue;
    }
    try {
      await import(`file://${abs}`);
    } catch (err) {
      failed.push(`${rel} (${err?.message || String(err)})`);
    }
  }
  const ok = missing.length === 0 && failed.length === 0;
  const parts = [];
  if (missing.length) parts.push(`missing: ${missing.join(', ')}`);
  if (failed.length) parts.push(`import failed: ${failed.join(', ')}`);
  return {
    id: 'core_imports',
    label: 'Core module imports (fresh clone)',
    status: ok ? 'pass' : 'fail',
    required: true,
    detail: ok ? `verified=${required.join(', ')}` : parts.join('; '),
    hint: ok ? '' : 'Ensure src/core/graphEngine.js, src/core/studioFeatures.js, and server/core.mjs exist and import cleanly.',
  };
}

function checkCompanionManifest(repoRoot) {
  const manifestPath = path.join(repoRoot, 'chrome-companion', 'manifest.json');
  if (!fs.existsSync(manifestPath)) {
    return {
      id: 'companion_manifest',
      label: 'chrome-companion/manifest.json',
      status: 'fail',
      required: true,
      detail: 'File missing',
      hint: 'Restore chrome-companion/manifest.json from the repository.',
    };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
    const valid = parsed && parsed.manifest_version === 3 && Boolean(parsed.name) && Boolean(parsed.version);
    return {
      id: 'companion_manifest',
      label: 'chrome-companion/manifest.json',
      status: valid ? 'pass' : 'fail',
      required: true,
      detail: valid ? `MV${parsed.manifest_version} (${parsed.name} v${parsed.version})` : 'Invalid MV3 manifest fields',
      hint: valid ? '' : 'Ensure manifest_version=3, name, and version are set.',
    };
  } catch (err) {
    return {
      id: 'companion_manifest',
      label: 'chrome-companion/manifest.json',
      status: 'fail',
      required: true,
      detail: `Invalid JSON: ${err?.message || String(err)}`,
      hint: 'Fix JSON syntax in chrome-companion/manifest.json.',
    };
  }
}

function checkMcpToolCount(expectedCount = EXPECTED_MCP_TOOL_COUNT) {
  const names = Object.keys(MCP_TOOL_SCHEMAS || {});
  const ok = names.length === expectedCount;
  return {
    id: 'mcp_tools',
    label: `MCP tool schemas (${expectedCount})`,
    status: ok ? 'pass' : 'fail',
    required: true,
    detail: `loaded=${names.length}, expected=${expectedCount}`,
    hint: ok ? '' : `Expected ${expectedCount} MCP tool schemas in server/mcp.mjs.`,
  };
}

/**
 * Runs ReelNode pre-flight environment and integrity checks without shell execution.
 */
export async function runDoctorChecks(opts = {}) {
  const repoRoot = path.resolve(opts.repoRoot || DEFAULT_REPO_ROOT);
  const dataDir = opts.dataDir || process.env.DATA_DIR || path.join(repoRoot, 'data');
  const host = opts.host || process.env.HOST || LOOPBACK_IPV4;
  const port = opts.port ?? (process.env.PORT || 8787);
  const expectedMcpCount = Number(opts.expectedMcpCount ?? EXPECTED_MCP_TOOL_COUNT);

  const checks = [
    checkNodeVersion(opts.nodeVersion || process.versions.node),
    checkDataDirWritable(dataDir),
    checkToolchain(),
    await checkPortAvailability(host, port),
    checkCompanionManifest(repoRoot),
    await checkCoreImports(repoRoot),
    checkMcpToolCount(expectedMcpCount),
  ];

  const summary = {
    total: checks.length,
    pass: checks.filter((c) => c.status === 'pass').length,
    warn: checks.filter((c) => c.status === 'warn').length,
    fail: checks.filter((c) => c.status === 'fail').length,
  };

  return {
    ok: summary.fail === 0,
    summary,
    checks,
  };
}

async function runCli() {
  const result = await runDoctorChecks();
  console.log('ReelNode Doctor Pre-Flight Check');
  for (const c of result.checks) {
    const tag = c.status === 'pass' ? '[PASS]' : c.status === 'warn' ? '[WARN]' : '[FAIL]';
    const extra = c.hint ? ` — ${c.hint}` : '';
    console.log(`${tag} ${c.label}: ${c.detail}${extra}`);
  }
  console.log(`Summary: ${result.summary.pass} pass, ${result.summary.warn} warn, ${result.summary.fail} fail (total ${result.summary.total})`);
  process.exitCode = result.ok ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runCli();
}
