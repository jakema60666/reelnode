/**
 * ReelNode — pure VLM-judge evidence validator.
 *
 * A vision-language judge's conclusion is only evidence when it can be
 * checked: every finding must carry a verbatim quote/evidence string AND a
 * time anchor (atSec), the judge model must be named, and the diagnostic
 * images + diagnostics it supposedly looked at must be present. Anything
 * missing downgrades the whole judgement to `indeterminate` — never to a
 * pass. Forged approved/passed/autoApproved/decision fields anywhere in the
 * input are ignored (and reported), severe findings route to a human.
 *
 * Evidence only — never approves: the verdict is strictly
 * `indeterminate` | `needs_human_review`, with evidenceOnly: true,
 * approved: false, autoApproved: false, requiresHumanReview: true.
 * Pure logic only: no fs, no network, never mutates inputs, never throws.
 */

export const VLM_JUDGE_EVIDENCE_SCHEMA = 'vlm-judge-evidence/v1';

export const VLM_JUDGE_VERDICTS = Object.freeze([
  'indeterminate',
  'needs_human_review',
]);

export const VLM_JUDGE_SEVERE_SEVERITIES = Object.freeze([
  'critical',
  'severe',
  'fatal',
  'blocker',
  'major',
  'high',
  'error',
]);

export const VLM_JUDGE_DROP_CODES = Object.freeze({
  FINDING_INVALID: 'FINDING_INVALID',
  CODE_MISSING: 'FINDING_CODE_MISSING',
  QUOTE_MISSING: 'FINDING_QUOTE_MISSING',
  AT_SEC_MISSING: 'FINDING_AT_SEC_MISSING',
  AT_SEC_OUT_OF_RANGE: 'FINDING_AT_SEC_OUT_OF_RANGE',
});

export const VLM_JUDGE_CODES = Object.freeze({
  JUDGE_RESULT_MISSING: 'JUDGE_RESULT_MISSING',
  MODEL_MISSING: 'JUDGE_MODEL_MISSING',
  CLAIMED_VERDICT_MISSING: 'JUDGE_VERDICT_MISSING',
  CLAIMED_VERDICT_UNKNOWN: 'JUDGE_VERDICT_UNKNOWN',
  FINDINGS_INVALID: 'JUDGE_FINDINGS_INVALID',
  CONCLUSION_WITHOUT_EVIDENCE: 'CONCLUSION_WITHOUT_EVIDENCE',
  IMAGES_MISSING: 'JUDGE_IMAGES_MISSING',
  IMAGE_LOCATOR_MISSING: 'JUDGE_IMAGE_LOCATOR_MISSING',
  IMAGE_SHA256_INVALID: 'JUDGE_IMAGE_SHA256_INVALID',
  IMAGE_SHA256_MISSING: 'JUDGE_IMAGE_SHA256_MISSING',
  DIAGNOSTICS_MISSING: 'DIAGNOSTICS_MISSING',
  DIAGNOSTICS_FAILED: 'DIAGNOSTICS_FAILED',
  FORGED_APPROVAL_IGNORED: 'FORGED_APPROVAL_IGNORED',
  SEVERE_FINDING: 'SEVERE_FINDING_PRESENT',
  CLAIM_CONTRADICTED: 'CLAIMED_PASS_CONTRADICTED_BY_FINDINGS',
});

const SHA256_HEX_RE = /^[0-9a-fA-F]{64}$/;
const SEVERE = new Set(VLM_JUDGE_SEVERE_SEVERITIES);
const FORGED_KEYS = ['approved', 'passed', 'autoApproved', 'decision'];
const PASS_CLAIMS = new Set(['pass', 'passed', 'approved', 'approve', 'ok', 'success', '合格', '通过']);
const FAIL_CLAIMS = new Set(['fail', 'failed', 'reject', 'rejected', '不通过', '不合格']);

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function cleanStr(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function finiteOrNull(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value.trim());
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function deepFreeze(value) {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const key of Object.keys(value)) deepFreeze(value[key]);
    Object.freeze(value);
  }
  return value;
}

function normalizeClaimedVerdict(raw) {
  const value = cleanStr(raw).toLowerCase();
  if (!value) return null;
  if (PASS_CLAIMS.has(value)) return 'claimed_pass';
  if (FAIL_CLAIMS.has(value)) return 'claimed_fail';
  if (value === 'indeterminate') return 'indeterminate';
  if (value === 'needs_human_review' || value === 'human_review') return 'needs_human_review';
  return 'unknown';
}

function quoteOf(holder) {
  if (typeof holder === 'string') return holder.trim();
  if (!isPlainObject(holder)) return '';
  for (const key of ['quote', 'evidence', 'text', 'excerpt']) {
    const value = holder[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
    if (isPlainObject(value)) {
      const nested = quoteOf(value);
      if (nested) return nested;
    }
  }
  return '';
}

function atSecOf(holder) {
  if (!isPlainObject(holder)) return null;
  for (const key of ['atSec', 'timestampSec', 'timeSec', 'at']) {
    if (holder[key] !== undefined) return finiteOrNull(holder[key]);
  }
  if (isPlainObject(holder.evidence)) return atSecOf(holder.evidence);
  return null;
}

function severityOf(raw) {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    // Numeric severity is read on a 0–5 scale; >= 4 is severe.
    return { label: String(raw), isSevere: raw >= 4 };
  }
  const label = cleanStr(raw).toLowerCase() || 'unspecified';
  return { label, isSevere: SEVERE.has(label) };
}

function collectForged(holder, path, out) {
  if (!isPlainObject(holder)) return;
  for (const key of FORGED_KEYS) {
    if (holder[key] !== undefined && holder[key] !== null && holder[key] !== false) {
      out.push(`${path}.${key}`);
    }
  }
}

function normalizeImages(rawImages, errors, warnings, missing) {
  const C = VLM_JUDGE_CODES;
  let list = [];
  if (Array.isArray(rawImages)) {
    list = rawImages.map((image, index) => ({ key: String(index), image }));
  } else if (isPlainObject(rawImages)) {
    list = Object.entries(rawImages).map(([key, image]) => ({ key, image }));
  }
  if (list.length === 0) {
    missing.push('judgeResult.images');
    errors.push({
      code: C.IMAGES_MISSING,
      message: '裁判结论缺少诊断图证据（images 为空）',
    });
    return [];
  }
  return list.map(({ key, image }) => {
    const img = isPlainObject(image) ? image : {};
    const locator = cleanStr(img.url ?? img.path ?? img.relPath ?? img.mediaUrl) || null;
    const rawSha = img.sha256;
    const hasSha = rawSha !== undefined && rawSha !== null
      && !(typeof rawSha === 'string' && rawSha.trim() === '');
    let sha256 = null;
    if (!locator) {
      missing.push(`judgeResult.images.${key}`);
      errors.push({
        code: C.IMAGE_LOCATOR_MISSING,
        message: `诊断图 ${key} 缺少 url/path 定位符`,
        key,
      });
    }
    if (hasSha) {
      if (typeof rawSha === 'string' && SHA256_HEX_RE.test(rawSha.trim())) {
        sha256 = rawSha.trim().toLowerCase();
      } else {
        errors.push({
          code: C.IMAGE_SHA256_INVALID,
          message: `诊断图 ${key} sha256 须为 64 位十六进制`,
          key,
        });
      }
    } else if (locator) {
      warnings.push({
        code: C.IMAGE_SHA256_MISSING,
        message: `诊断图 ${key} 缺少 sha256，无法核对裁判看的是否这张图`,
        key,
      });
    }
    return { key, locator, sha256, evidenceOnly: true, approved: false };
  });
}

/**
 * Validate a VLM judge result against its evidence.
 *
 * @param {object} input - { judgeResult, diagnostics } or a bare judgeResult.
 * @param {object} [opts] - { diagnostics?, durationSec? }.
 */
export function evaluateVlmJudgeEvidence(input, opts = {}) {
  const safeOpts = isPlainObject(opts) ? opts : {};
  const root = isPlainObject(input) ? input : {};
  const judge = isPlainObject(root.judgeResult)
    ? root.judgeResult
    : (isPlainObject(root.judge) ? root.judge : (root.model !== undefined || root.findings !== undefined || root.verdict !== undefined ? root : null));
  const diagnostics = isPlainObject(root.diagnostics)
    ? root.diagnostics
    : (isPlainObject(safeOpts.diagnostics) ? safeOpts.diagnostics : null);

  const errors = [];
  const warnings = [];
  const missing = [];
  const forgedFieldsIgnored = [];
  const C = VLM_JUDGE_CODES;
  const D = VLM_JUDGE_DROP_CODES;

  collectForged(root, 'input', forgedFieldsIgnored);
  if (judge && judge !== root) collectForged(judge, 'judgeResult', forgedFieldsIgnored);
  collectForged(diagnostics, 'diagnostics', forgedFieldsIgnored);

  const durationSec = finiteOrNull(
    safeOpts.durationSec ?? judge?.durationSec ?? diagnostics?.durationSec
    ?? diagnostics?.source?.durationSec,
  );

  let model = null;
  let claimedVerdict = null;
  let images = [];
  const findings = [];
  const dropped = [];

  if (!judge) {
    missing.push('judgeResult');
    errors.push({ code: C.JUDGE_RESULT_MISSING, message: '缺少 judgeResult，裁判结论无从核对' });
  } else {
    model = cleanStr(judge.model) || null;
    if (!model) {
      missing.push('judgeResult.model');
      errors.push({ code: C.MODEL_MISSING, message: '裁判未声明 model，结论不可追溯' });
    }

    claimedVerdict = normalizeClaimedVerdict(judge.verdict ?? judge.conclusion);
    if (claimedVerdict === null) {
      missing.push('judgeResult.verdict');
      errors.push({ code: C.CLAIMED_VERDICT_MISSING, message: '裁判未给出 verdict 结论' });
    } else if (claimedVerdict === 'unknown') {
      errors.push({
        code: C.CLAIMED_VERDICT_UNKNOWN,
        message: `裁判 verdict 无法识别：${cleanStr(judge.verdict ?? judge.conclusion)}`,
      });
    }

    images = normalizeImages(judge.images ?? root.images, errors, warnings, missing);

    const rawFindings = judge.findings;
    if (rawFindings !== undefined && !Array.isArray(rawFindings)) {
      errors.push({ code: C.FINDINGS_INVALID, message: 'judgeResult.findings 必须是数组' });
    }
    const findingList = Array.isArray(rawFindings) ? rawFindings : [];

    findingList.forEach((raw, index) => {
      collectForged(raw, `judgeResult.findings[${index}]`, forgedFieldsIgnored);
      if (!isPlainObject(raw)) {
        dropped.push({ index, code: null, reasons: [D.FINDING_INVALID] });
        return;
      }
      const code = cleanStr(raw.code) || null;
      const quote = quoteOf(raw);
      const atSec = atSecOf(raw);
      const severity = severityOf(raw.severity);
      const reasons = [];
      if (!code) reasons.push(D.CODE_MISSING);
      if (quote.length < 2) reasons.push(D.QUOTE_MISSING);
      if (atSec === null || atSec < 0) reasons.push(D.AT_SEC_MISSING);
      else if (durationSec !== null && durationSec > 0 && atSec > durationSec + 0.5) {
        reasons.push(D.AT_SEC_OUT_OF_RANGE);
      }
      if (reasons.length > 0) {
        dropped.push({ index, code, severity: severity.label, reasons });
        return;
      }
      findings.push({
        index,
        code,
        severity: severity.label,
        isSevere: severity.isSevere,
        quote,
        atSec,
        message: cleanStr(raw.message) || null,
        evidenceOnly: true,
        approved: false,
      });
    });

    if (dropped.length > 0) {
      missing.push('judgeResult.findings.evidence');
      errors.push({
        code: C.CONCLUSION_WITHOUT_EVIDENCE,
        message: `${dropped.length} 条裁判 finding 缺时间证据/引证，已降级 indeterminate`,
        indexes: dropped.map((d) => d.index),
      });
    }

    // A bare conclusion with no findings still needs its own evidence anchor.
    if (findingList.length === 0 && claimedVerdict !== null && claimedVerdict !== 'unknown') {
      const quote = quoteOf(judge);
      const atSec = atSecOf(judge);
      const anchored = quote.length >= 2 && atSec !== null && atSec >= 0
        && (durationSec === null || durationSec <= 0 || atSec <= durationSec + 0.5);
      if (!anchored) {
        missing.push('judgeResult.evidence');
        errors.push({
          code: C.CONCLUSION_WITHOUT_EVIDENCE,
          message: '裁判结论无 findings 且无 quote+atSec 证据锚点，降级 indeterminate',
        });
      }
    }
  }

  /* ---- diagnostics cross-check ---- */
  let diagnosticsSummary = { present: false, ok: null, durationSec: null };
  if (!diagnostics || Object.keys(diagnostics).length === 0) {
    missing.push('diagnostics');
    errors.push({
      code: C.DIAGNOSTICS_MISSING,
      message: '缺少 diagnostics，无法核对裁判结论与客观诊断是否一致',
    });
  } else {
    diagnosticsSummary = {
      present: true,
      ok: typeof diagnostics.ok === 'boolean' ? diagnostics.ok : null,
      durationSec: finiteOrNull(diagnostics.durationSec ?? diagnostics.source?.durationSec),
    };
    if (diagnostics.ok === false) {
      errors.push({
        code: C.DIAGNOSTICS_FAILED,
        message: 'diagnostics 本身失败（ok=false），裁判结论不可采信',
      });
    }
  }

  const severeFindings = findings.filter((f) => f.isSevere);
  if (severeFindings.length > 0) {
    warnings.push({
      code: C.SEVERE_FINDING,
      message: `${severeFindings.length} 条 severe finding，必须人工复核`,
      indexes: severeFindings.map((f) => f.index),
    });
    if (claimedVerdict === 'claimed_pass') {
      warnings.push({
        code: C.CLAIM_CONTRADICTED,
        message: '裁判声称通过，但存在 severe finding，声称不予采信',
      });
    }
  }
  if (forgedFieldsIgnored.length > 0) {
    warnings.push({
      code: C.FORGED_APPROVAL_IGNORED,
      message: `输入中的伪造批准字段已忽略：${forgedFieldsIgnored.join(', ')}`,
      fields: [...forgedFieldsIgnored],
    });
  }

  const complete = errors.length === 0 && missing.length === 0;
  // Severe findings never auto-fail either: they force the human gate.
  const verdict = complete ? 'needs_human_review' : 'indeterminate';

  return deepFreeze({
    kind: 'vlm_judge_evidence',
    schema: VLM_JUDGE_EVIDENCE_SCHEMA,
    version: 1,
    ok: complete,
    verdict,
    model,
    claimedVerdict,
    hasSevereFindings: severeFindings.length > 0,
    errors,
    warnings,
    missing,
    findings,
    dropped,
    images,
    diagnostics: diagnosticsSummary,
    forgedFieldsIgnored,
    counts: {
      findings: findings.length + dropped.length,
      supported: findings.length,
      dropped: dropped.length,
      severe: severeFindings.length,
      images: images.length,
    },
    evidenceOnly: true,
    approved: false,
    autoApproved: false,
    passed: false,
    requiresHumanReview: true,
    decision: null,
  });
}

export const validateVlmJudgeEvidence = evaluateVlmJudgeEvidence;
export const auditVlmJudgeEvidence = evaluateVlmJudgeEvidence;
