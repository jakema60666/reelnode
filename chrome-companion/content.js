(() => {
  'use strict';

  function findPromptInput() {
    const selectors = [
      'textarea',
      '[contenteditable="true"][role="textbox"]',
      'div[contenteditable="true"]',
      'input[type="text"]',
    ];
    for (const sel of selectors) {
      const nodes = document.querySelectorAll(sel);
      for (const el of nodes) {
        const rect = el.getBoundingClientRect();
        if (rect.width > 80 && rect.height > 20) {
          return el;
        }
      }
    }
    return null;
  }

  function showToast(text, isError = false) {
    const id = 'reelnode-companion-toast';
    const existing = document.getElementById(id);
    if (existing) existing.remove();

    const toast = document.createElement('div');
    toast.id = id;
    toast.textContent = String(text || '');
    toast.style.position = 'fixed';
    toast.style.right = '18px';
    toast.style.bottom = '18px';
    toast.style.zIndex = '2147483647';
    toast.style.padding = '8px 12px';
    toast.style.borderRadius = '8px';
    toast.style.fontSize = '12px';
    toast.style.fontFamily = '-apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    toast.style.color = '#ffffff';
    toast.style.background = isError ? 'rgba(180, 48, 48, 0.94)' : 'rgba(26, 32, 44, 0.94)';
    toast.style.border = isError ? '1px solid rgba(255, 140, 140, 0.5)' : '1px solid rgba(110, 160, 255, 0.45)';
    toast.style.boxShadow = '0 6px 18px rgba(0,0,0,0.35)';
    document.body.appendChild(toast);

    setTimeout(() => {
      toast.remove();
    }, 3200);
  }

  function setNativeValue(el, value) {
    const tag = el.tagName ? el.tagName.toLowerCase() : '';
    if (tag === 'textarea') {
      const proto = window.HTMLTextAreaElement && window.HTMLTextAreaElement.prototype;
      const setter = proto && Object.getOwnPropertyDescriptor(proto, 'value')?.set;
      if (setter) setter.call(el, value);
      else el.value = value;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    }
    if (tag === 'input') {
      const proto = window.HTMLInputElement && window.HTMLInputElement.prototype;
      const setter = proto && Object.getOwnPropertyDescriptor(proto, 'value')?.set;
      if (setter) setter.call(el, value);
      else el.value = value;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    }
    if (el.isContentEditable) {
      el.focus();
      el.textContent = value;
      el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: value }));
      return true;
    }
    return false;
  }

  if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onMessage) {
    chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
      if (!message || message.type !== 'FILL_PROMPT') return false;
      const prompt = String(message.prompt || '');
      if (!prompt.trim()) {
        showToast('ReelNode: 提示词为空', true);
        sendResponse({ ok: false, error: 'EMPTY_PROMPT' });
        return false;
      }

      const target = findPromptInput();
      if (!target) {
        showToast('ReelNode: 未找到输入框，请先复制粘贴', true);
        sendResponse({ ok: false, error: 'INPUT_NOT_FOUND' });
        return false;
      }

      target.focus();
      const applied = setNativeValue(target, prompt);
      if (applied) {
        showToast('ReelNode: 已填入提示词，请手动确认并发送');
        sendResponse({ ok: true });
      } else {
        showToast('ReelNode: 输入框不支持自动填入', true);
        sendResponse({ ok: false, error: 'UNSUPPORTED_INPUT' });
      }
      return false;
    });
  }
})();
