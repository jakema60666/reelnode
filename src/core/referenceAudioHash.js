/**
 * ReelNode — pure reference audio hash & verification validator.
 *
 * Validates referenceAudioMeta entries (from voicePipeline.mjs or caller state)
 * for SHA-256 format, verification truthfulness, production-mode completeness,
 * duplicate hashes across distinct locators, and conflicting hashes for the
 * same locator.
 *
 * Pure logic only: no fs, no network, no side effects, never mutates inputs.
 */

const SHA256_HEX_RE = /^[0-9a-fA-F]{64}$/;
const cleanStr = (v) => (typeof v === 'string' ? v.trim() : '');

function extractLocator(meta) {
  if (!meta || typeof meta !== 'object') return '';
  for (const key of ['url', 'uri', 'path', 'relPath']) {
    const val = cleanStr(meta[key]);
    if (val) return val;
  }
  return '';
}

function classifyKind(meta, locator) {
  const verification = cleanStr(meta?.verification);
  if (/^data:audio\//i.test(locator)) return 'inline';
  if (/^https?:\/\//i.test(locator)) return 'remote';
  if (/^\/api\//i.test(locator) || verification === 'route_shape') return 'route';
  if (verification === 'local_file_exists') return 'local';
  if (locator) return 'local';
  return 'unknown';
}

/**
 * Validate a list of reference audio metadata entries.
 *
 * @param {Array<object>} metaList
 * @param {object} [opts={}] - { production?: boolean, mode?: string }
 */
export function validateReferenceAudioHashes(metaList, opts = {}) {
  const production = opts?.production === true || opts?.mode === 'production';
  const errors = [];
  const warnings = [];
  const items = [];

  if (!Array.isArray(metaList)) {
    errors.push({
      code: 'META_LIST_INVALID',
      message: 'metaList 必须是数组',
      index: -1,
    });
    return {
      ok: false,
      errors,
      warnings,
      items,
      production,
      evidenceOnly: true,
      approved: false,
      autoApproved: false,
    };
  }

  const byHash = new Map();
  const byLocator = new Map();

  for (let index = 0; index < metaList.length; index += 1) {
    const raw = metaList[index];
    const meta = raw && typeof raw === 'object' ? raw : null;
    const locator = extractLocator(meta);
    const kind = classifyKind(meta, locator);
    const verified = meta?.verified === true;

    const rawSha = meta
      ? (meta.sha256 !== undefined ? meta.sha256 : meta.hash)
      : undefined;
    const hasSha = rawSha !== undefined
      && rawSha !== null
      && !(typeof rawSha === 'string' && rawSha.trim() === '');

    let sha256 = null;
    let shaValid = false;
    if (hasSha) {
      if (typeof rawSha === 'string' && SHA256_HEX_RE.test(rawSha.trim())) {
        sha256 = rawSha.trim().toLowerCase();
        shaValid = true;
      } else {
        errors.push({
          code: 'REFERENCE_AUDIO_SHA256_INVALID',
          message: `第 ${index} 项参考音频 sha256 格式非法（须为 64 位十六进制字符串）`,
          index,
          locator: locator || null,
        });
      }
    }

    if (!locator) {
      errors.push({
        code: 'REFERENCE_AUDIO_LOCATOR_MISSING',
        message: `第 ${index} 项参考音频缺少定位符（url/uri/path/relPath）`,
        index,
      });
    }

    if (verified && !hasSha) {
      errors.push({
        code: 'REFERENCE_AUDIO_VERIFIED_WITHOUT_HASH',
        message: `第 ${index} 项参考音频声明 verified=true 但缺少 sha256（虚假校验声明）`,
        index,
        locator: locator || null,
      });
    } else if (shaValid && !verified) {
      const target = production ? errors : warnings;
      target.push({
        code: 'REFERENCE_AUDIO_HASH_UNVERIFIED',
        message: `第 ${index} 项参考音频已有 sha256 但未通过 verified=true 校验`,
        index,
        locator: locator || null,
        sha256,
      });
    } else if (!hasSha && kind !== 'unknown') {
      if (kind === 'local' || kind === 'route') {
        const target = production ? errors : warnings;
        target.push({
          code: 'REFERENCE_AUDIO_SHA256_MISSING',
          message: `第 ${index} 项 ${kind} 参考音频缺少 sha256${production ? '（production 门阻断）' : ''}`,
          index,
          locator: locator || null,
          kind,
        });
      } else if (kind === 'remote' || kind === 'inline') {
        warnings.push({
          code: 'REFERENCE_AUDIO_SHA256_MISSING',
          message: `第 ${index} 项 ${kind} 参考音频缺少 sha256`,
          index,
          locator: locator || null,
          kind,
        });
      }
    }

    items.push({
      index,
      locator,
      kind,
      sha256,
      verified,
    });

    if (shaValid) {
      const hashGroup = byHash.get(sha256) || [];
      hashGroup.push({ index, locator });
      byHash.set(sha256, hashGroup);

      if (locator) {
        const locGroup = byLocator.get(locator) || [];
        locGroup.push({ index, sha256 });
        byLocator.set(locator, locGroup);
      }
    }
  }

  // Same hash across distinct locators -> warning (same hash + same locator is fine).
  for (const [sha256, group] of byHash.entries()) {
    const urls = [...new Set(group.map((g) => g.locator).filter(Boolean))];
    if (urls.length > 1) {
      warnings.push({
        code: 'DUPLICATE_AUDIO_HASH',
        message: `不同参考音频地址存在相同 sha256（${sha256.slice(0, 12)}…）：${urls.join(', ')}`,
        index: group[0].index,
        indexes: group.map((g) => g.index),
        urls,
        sha256,
      });
    }
  }

  // Same locator with conflicting hashes -> error.
  for (const [locator, group] of byLocator.entries()) {
    const hashes = [...new Set(group.map((g) => g.sha256))];
    if (hashes.length > 1) {
      errors.push({
        code: 'CONFLICTING_AUDIO_HASH',
        message: `同一参考音频地址出现不同 sha256：${locator}`,
        index: group[0].index,
        indexes: group.map((g) => g.index),
        urls: [locator],
        hashes,
      });
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    items,
    production,
    evidenceOnly: true,
    approved: false,
    autoApproved: false,
  };
}
