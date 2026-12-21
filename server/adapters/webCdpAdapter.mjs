/**
 * 可选本地浏览器 CDP 附着脚手架（仅限 loopback 回环地址，防 SSRF）
 * - 不保存账号密码或 Cookies
 * - 不绕过 CAPTCHA / 2FA
 * - Chrome 未启动、未安装 Playwright 或检测到登录/验证码时，诚实降级为 MANUAL_HANDOFF_REQUIRED
 */

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

export function validateCdpEndpoint(rawEndpoint) {
  const endpoint = String(rawEndpoint || 'http://127.0.0.1:9222').trim();
  let parsed;
  try {
    parsed = new URL(endpoint);
  } catch {
    return { ok: false, error: 'INVALID_CDP_URL' };
  }
  if (!['http:', 'https:', 'ws:', 'wss:'].includes(parsed.protocol)) {
    return { ok: false, error: 'UNSUPPORTED_CDP_PROTOCOL' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: 'INVALID_CDP_USERINFO' };
  }
  const host = parsed.hostname.toLowerCase();
  if (!LOOPBACK_HOSTS.has(host)) {
    return { ok: false, error: 'CDP_LOOPBACK_ONLY' };
  }
  if (parsed.port) {
    const portNum = Number(parsed.port);
    if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
      return { ok: false, error: 'INVALID_CDP_PORT' };
    }
  }
  return { ok: true, endpoint: parsed.toString() };
}

export async function attemptCdpHandoff({ endpoint = process.env.CDP_ENDPOINT || 'http://127.0.0.1:9222', targetUrl, prompt }) {
  const check = validateCdpEndpoint(endpoint);
  if (!check.ok) {
    return { ok: false, error: check.error, fallback: 'MANUAL_HANDOFF_REQUIRED' };
  }

  // Probe local Chrome DevTools /json/version lightly before touching Playwright
  try {
    const versionUrl = new URL('/json/version', check.endpoint).toString();
    const res = await fetch(versionUrl, { method: 'GET', signal: AbortSignal.timeout(800) });
    if (!res.ok) {
      return {
        ok: false,
        error: 'MANUAL_HANDOFF_REQUIRED',
        reason: `CDP_HTTP_${res.status}`,
        targetUrl,
      };
    }
  } catch {
    return {
      ok: false,
      error: 'MANUAL_HANDOFF_REQUIRED',
      reason: 'CDP_NOT_RUNNING',
      targetUrl,
      hint: '可先用「一键复制提示词 + 打开网页」手动完成，或以 --remote-debugging-port=9222 启动本机 Chrome。',
    };
  }

  // Dynamic import so Playwright remains strictly optional
  let playwright;
  try {
    playwright = await import('playwright');
  } catch {
    return {
      ok: false,
      error: 'MANUAL_HANDOFF_REQUIRED',
      reason: 'PLAYWRIGHT_NOT_INSTALLED',
      targetUrl,
    };
  }

  try {
    const browser = await playwright.chromium.connectOverCDP(check.endpoint);
    const context = browser.contexts()[0];
    if (!context) {
      return { ok: false, error: 'MANUAL_HANDOFF_REQUIRED', reason: 'NO_BROWSER_CONTEXT', targetUrl };
    }
    const page = await context.newPage();
    await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 15000 });
    const title = await page.title();
    const bodyText = await page.textContent('body').catch(() => '');
    const needsAuth = /sign in|login|登录|verify you are human|captcha|two-step/i.test(`${title} ${String(bodyText || '').slice(0, 1200)}`);
    if (needsAuth) {
      return {
        ok: false,
        error: 'MANUAL_HANDOFF_REQUIRED',
        reason: 'AUTH_OR_CAPTCHA_DETECTED',
        targetUrl,
        hint: '检测到登录或人机验证，请在本机浏览器手动完成后再把成片放入 inbox。',
      };
    }
    return {
      ok: true,
      mode: 'CDP_ATTACHED',
      targetUrl,
      promptLength: String(prompt || '').length,
      note: '已打开目标标签页，请确认生成结果并保存到 bridge/inbox 目录自动入轨。',
    };
  } catch (err) {
    return {
      ok: false,
      error: 'MANUAL_HANDOFF_REQUIRED',
      reason: err?.message || 'CDP_ATTACH_FAILED',
      targetUrl,
    };
  }
}
