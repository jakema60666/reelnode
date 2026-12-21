const SETTINGS_KEY = 'reelnodeCompanionSettings';
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
const ALLOWED_TARGET_HOSTS = new Set(['gemini.google.com', 'labs.google']);

export function validateStudioUrl(rawUrl) {
  const text = String(rawUrl || '').trim().replace(/\/+$/, '');
  let parsed;
  try {
    parsed = new URL(text);
  } catch {
    return { ok: false, error: '服务地址无效' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, error: '仅允许 http/https 协议' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: '禁止在地址中包含凭据' };
  }
  if (!LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())) {
    return { ok: false, error: '仅允许连接本机 loopback 地址（127.0.0.1 / localhost）' };
  }
  return { ok: true, origin: parsed.origin };
}

export function isAllowedTargetUrl(rawUrl) {
  try {
    const parsed = new URL(String(rawUrl || ''));
    return parsed.protocol === 'https:' && ALLOWED_TARGET_HOSTS.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

function setFeedback(text, kind = '') {
  const el = document.getElementById('feedback');
  if (!el) return;
  el.textContent = text;
  el.className = kind ? `feedback ${kind}` : 'feedback';
}

function setBadge(text, kind = '') {
  const el = document.getElementById('statusBadge');
  if (!el) return;
  el.textContent = text;
  el.className = kind ? `badge ${kind}` : 'badge';
}

async function loadSettings() {
  const data = await chrome.storage.local.get(SETTINGS_KEY);
  const s = data[SETTINGS_KEY] || {};
  return {
    studioUrl: s.studioUrl || 'http://127.0.0.1:8787',
    projectId: s.projectId || 'default',
    accessToken: s.accessToken || '',
  };
}

async function saveSettingsFromForm() {
  const urlInput = document.getElementById('studioUrl');
  const projInput = document.getElementById('projectId');
  const tokInput = document.getElementById('accessToken');

  const check = validateStudioUrl(urlInput.value);
  if (!check.ok) {
    setFeedback(check.error, 'err');
    setBadge('地址无效', 'err');
    return null;
  }
  const settings = {
    studioUrl: check.origin,
    projectId: String(projInput.value || 'default').trim() || 'default',
    accessToken: String(tokInput.value || '').trim(),
  };
  await chrome.storage.local.set({ [SETTINGS_KEY]: settings });
  urlInput.value = settings.studioUrl;
  setFeedback('设置已保存至本机 storage', 'ok');
  return settings;
}

function buildClipboardText(job) {
  const lines = [];
  if (job.providerLabel) lines.push(`[${job.providerLabel}]`);
  if (job.prompt) lines.push(String(job.prompt).trim());
  if (Array.isArray(job.entityTags) && job.entityTags.length > 0) {
    lines.push(`参考主体: ${job.entityTags.join(' ')}`);
  }
  if (job.cameraSpecs) lines.push(`镜头参数: ${job.cameraSpecs}`);
  if (job.expectedFilename) lines.push(`建议保存文件名: ${job.expectedFilename}`);
  return lines.join('\n');
}

async function setNextDownload(job) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(
      {
        type: 'SET_NEXT_DOWNLOAD',
        expectedFilename: job.expectedFilename,
        nodeId: job.nodeId,
        jobId: job.jobId,
      },
      (res) => resolve(res || { ok: false, error: 'NO_RESPONSE' })
    );
  });
}

async function openTargetAndFill(job) {
  if (!isAllowedTargetUrl(job.targetUrl)) {
    setFeedback('目标地址不在允许域名列表中', 'err');
    return;
  }
  const promptText = String(job.prompt || '').trim();
  const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });

  if (activeTab && activeTab.id && isAllowedTargetUrl(activeTab.url)) {
    try {
      const resp = await chrome.tabs.sendMessage(activeTab.id, { type: 'FILL_PROMPT', prompt: promptText });
      if (resp && resp.ok) {
        setFeedback('已在当前标签页填入提示词（需手动发送）', 'ok');
        return;
      }
    } catch {
      // Fallback to opening target tab below
    }
  }

  const created = await chrome.tabs.create({ url: job.targetUrl, active: true });
  setFeedback('已打开目标网页，页面加载完成后可再次点击填入或直接粘贴', 'ok');

  if (created && created.id && promptText) {
    const tabId = created.id;
    const onUpdated = (updatedId, info) => {
      if (updatedId === tabId && info.status === 'complete') {
        chrome.tabs.onUpdated.removeListener(onUpdated);
        chrome.tabs.sendMessage(tabId, { type: 'FILL_PROMPT', prompt: promptText }).catch(() => {});
      }
    };
    chrome.tabs.onUpdated.addListener(onUpdated);
    setTimeout(() => chrome.tabs.onUpdated.removeListener(onUpdated), 20000);
  }
}

function renderJobs(jobs) {
  const list = document.getElementById('jobsList');
  const countEl = document.getElementById('jobCount');
  list.replaceChildren();
  countEl.textContent = String(jobs.length);

  if (jobs.length === 0) {
    const empty = document.createElement('li');
    empty.className = 'empty-state';
    empty.textContent = '暂无 Web Bridge 任务';
    list.appendChild(empty);
    return;
  }

  for (const job of jobs) {
    const card = document.createElement('li');
    card.className = 'job-card';

    const meta = document.createElement('div');
    meta.className = 'job-meta';
    const left = document.createElement('span');
    left.textContent = `${job.nodeId || 'node'} · ${job.providerLabel || job.providerId || 'WEB_BRIDGE'}`;
    const right = document.createElement('span');
    right.textContent = job.status || 'dispatched';
    meta.appendChild(left);
    meta.appendChild(right);

    const prompt = document.createElement('p');
    prompt.className = 'job-prompt';
    prompt.textContent = String(job.prompt || '（空提示词）');

    const buttons = document.createElement('div');
    buttons.className = 'job-buttons';

    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'btn small';
    copyBtn.textContent = '复制提示词';
    copyBtn.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(buildClipboardText(job));
        setFeedback('已复制提示词与文件名建议', 'ok');
      } catch {
        setFeedback('剪贴板写入失败', 'err');
      }
    });

    const openBtn = document.createElement('button');
    openBtn.type = 'button';
    openBtn.className = 'btn small primary';
    openBtn.textContent = '打开目标网页并填入';
    openBtn.addEventListener('click', () => {
      openTargetAndFill(job).catch(() => setFeedback('打开或填入失败', 'err'));
    });

    const dlBtn = document.createElement('button');
    dlBtn.type = 'button';
    dlBtn.className = 'btn small';
    dlBtn.textContent = '设为下次下载文件名';
    dlBtn.addEventListener('click', async () => {
      const res = await setNextDownload(job);
      if (res.ok) {
        setFeedback(`已武装 10 分钟下载命名: ${res.filename}`, 'ok');
      } else {
        setFeedback(`命名设置失败: ${res.error}`, 'err');
      }
    });

    buttons.appendChild(copyBtn);
    buttons.appendChild(openBtn);
    buttons.appendChild(dlBtn);

    card.appendChild(meta);
    card.appendChild(prompt);
    card.appendChild(buttons);
    list.appendChild(card);
  }
}

async function refreshJobs() {
  const settings = await saveSettingsFromForm();
  if (!settings) return;

  const headers = {};
  if (settings.accessToken) {
    headers.Authorization = `Bearer ${settings.accessToken}`;
  }

  const endpoint = `${settings.studioUrl}/api/bridge/jobs?projectId=${encodeURIComponent(settings.projectId)}`;
  setFeedback('正在读取任务...');
  try {
    const res = await fetch(endpoint, { method: 'GET', headers });
    if (!res.ok) {
      setBadge(`HTTP ${res.status}`, 'err');
      setFeedback(`拉取失败（HTTP ${res.status}）`, 'err');
      renderJobs([]);
      return;
    }
    const data = await res.json();
    const jobs = Array.isArray(data.jobs) ? data.jobs : [];
    setBadge('已连接', 'ok');
    setFeedback(`已加载 ${jobs.length} 条任务`, 'ok');
    renderJobs(jobs);
  } catch {
    setBadge('离线', 'err');
    setFeedback('无法连接本地 ReelNode 服务', 'err');
    renderJobs([]);
  }
}

if (typeof document !== 'undefined') {
  document.addEventListener('DOMContentLoaded', async () => {
    const settings = await loadSettings();
    document.getElementById('studioUrl').value = settings.studioUrl;
    document.getElementById('projectId').value = settings.projectId;
    document.getElementById('accessToken').value = settings.accessToken;

    document.getElementById('saveBtn').addEventListener('click', () => {
      saveSettingsFromForm().catch(() => setFeedback('保存失败', 'err'));
    });
    document.getElementById('refreshBtn').addEventListener('click', () => {
      refreshJobs().catch(() => setFeedback('刷新失败', 'err'));
    });

    refreshJobs().catch(() => {});
  });
}
