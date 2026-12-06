"use strict";
(function (root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.AutoGradeApiSettings = api;
})(typeof window !== "undefined" ? window : this, function () {
  const PRESETS = {
    gemini: {
      label: "Google Gemini",
      baseUrl: "https://generativelanguage.googleapis.com/v1beta",
      model: "gemini-2.5-flash",
      currency: "USD",
      keyPlaceholder: "输入 Google AI Studio 密钥（AIza...）",
      hint: "直连 Google Gemini 官方接口，支持识图、列表获取与思考强度设置。"
    },
    openai: {
      label: "OpenAI 兼容接口",
      baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
      model: "gemini-2.5-flash",
      currency: "USD",
      keyPlaceholder: "输入兼容接口的 Bearer API 密钥",
      hint: "支持 OpenAI、OpenRouter 或兼容中转站，可在下方高级设置修改接口地址。"
    },
    deepseek: {
      label: "DeepSeek",
      baseUrl: "https://api.deepseek.com",
      model: "deepseek-flash",
      currency: "CNY",
      keyPlaceholder: "输入 DeepSeek API 密钥（sk-...）",
      hint: "DeepSeek 官方接口，支持思考开关与人民币估算。"
    }
  };

  function normalizeBaseUrl(provider, baseUrl) {
    let raw = String(baseUrl ?? "").trim().replace(/\/+$/, "");
    if (!raw) raw = PRESETS[provider]?.baseUrl || "";
    if (provider === "gemini" && raw === "https://generativelanguage.googleapis.com") {
      raw = "https://generativelanguage.googleapis.com/v1beta";
    }
    if ((provider === "openai" || provider === "deepseek") && raw.endsWith("/chat/completions")) {
      raw = raw.slice(0, -"/chat/completions".length).replace(/\/+$/, "");
    }
    return raw;
  }

  function endpointPreview(provider, baseUrl, model) {
    const cleanBase = normalizeBaseUrl(provider, baseUrl);
    let cleanModel = String(model ?? "").trim();
    if (provider === "gemini" && cleanModel.startsWith("models/")) {
      cleanModel = cleanModel.slice("models/".length);
    }
    if (provider === "gemini") {
      return `${cleanBase}/models/${cleanModel || "{model}"}:generateContent`;
    }
    return `${cleanBase}/chat/completions`;
  }

  function applyProviderSwitch({ provider: nextProvider, baseUrl = "", model = "", currency = "USD", hasCustomPrices = false }) {
    const preset = PRESETS[nextProvider] || PRESETS.gemini;
    const trimmedBase = String(baseUrl).trim().replace(/\/+$/, "");
    const knownBases = Object.values(PRESETS).map(item => item.baseUrl);
    const nextBaseUrl = !trimmedBase || knownBases.includes(trimmedBase) ? preset.baseUrl : trimmedBase;

    const trimmedModel = String(model).trim();
    const knownModels = Object.values(PRESETS).map(item => item.model);
    const nextModel = !trimmedModel || knownModels.includes(trimmedModel) ? preset.model : trimmedModel;

    const nextCurrency = hasCustomPrices ? currency : preset.currency;
    return {
      provider: nextProvider,
      baseUrl: nextBaseUrl,
      model: nextModel,
      priceCurrency: nextCurrency
    };
  }

  function formatThinkingNotice(provider, model) {
    const clean = String(model ?? "").trim().toLowerCase().replace(/^models\//, "");
    if (provider === "gemini") {
      if (clean.startsWith("gemini-4")) return "Gemini 4 系列将映射为 thinkingLevel（该系列不支持关闭思考，选“关闭/极简”将自动使用 low）。";
      if (clean.startsWith("gemini-3")) return "Gemini 3 系列将映射为 thinkingLevel（选“关闭”将自动使用 minimal）。";
      if (clean.startsWith("gemini-2.5")) return "Gemini 2.5 系列将映射为 thinkingBudget（2.5 Pro 最低保留 128 思考 Token）。";
      return "较早版本的 Gemini 模型若不支持思考配置，选“默认（自动）”可避免接口报错。";
    }
    if (provider === "openai") {
      return "OpenAI 兼容模式将按所选强度传递 reasoning_effort；选“默认（自动）”则交由服务端默认处理。";
    }
    return "DeepSeek 模式将按场景传递 thinking 开关及 reasoning_effort。";
  }

  let api = async () => { throw new Error("API 未初始化"); };
  let notify = () => {};
  let getUser = () => null;
  let onConfiguredChange = () => {};
  let confirmFn = message => (typeof confirm === "function" ? confirm(message) : true);
  let doc = typeof document !== "undefined" ? document : null;

  const state = {
    userId: null,
    provider: "gemini",
    config: null,
    models: [],
    dirty: false,
    busy: false,
    requestSerial: 0,
    bound: false
  };

  const el = id => doc?.getElementById(id) || null;
  const qsAll = selector => (doc ? [...doc.querySelectorAll(selector)] : []);

  function setBusy(busy) {
    state.busy = busy;
    const form = el("api-config-form");
    if (!form) return;
    form.querySelectorAll("input, select, button").forEach(control => {
      if (control.id === "api-clear-key") {
        control.disabled = busy || !canClearSavedKey();
      } else {
        control.disabled = busy;
      }
    });
  }

  function canClearSavedKey() {
    return Boolean(
      state.config?.has_api_key
      && state.config?.api_key_source === "database"
      && state.config?.provider === state.provider
    );
  }

  function setSummary({ configured, providerLabel, model } = {}) {
    const summary = el("admin-api-summary");
    if (!summary) return;
    if (configured) {
      summary.textContent = `当前生效：${providerLabel || "已配置服务商"} · ${model || "未指定模型"}`;
    } else {
      summary.textContent = "尚未配置 API 密钥，批改、试卷解析与图解暂不可用。";
    }
  }

  function updateEndpointAndKeyHint() {
    const preset = PRESETS[state.provider] || PRESETS.gemini;
    const baseInput = el("api-base-url");
    const modelInput = el("api-model-input");
    const preview = el("api-endpoint-preview");
    const providerHint = el("api-provider-hint");
    const thinkingHint = el("api-thinking-hint");
    const keyInput = el("api-key-input");
    const keyHint = el("api-key-hint");
    const clearBtn = el("api-clear-key");

    qsAll("[data-api-provider]").forEach(btn => {
      const active = btn.dataset.apiProvider === state.provider;
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-pressed", String(active));
    });

    if (preview) {
      preview.textContent = "实际调用：" + endpointPreview(state.provider, baseInput?.value, modelInput?.value);
    }
    if (providerHint) providerHint.textContent = preset.hint;
    if (thinkingHint) thinkingHint.textContent = formatThinkingNotice(state.provider, modelInput?.value);

    const sameProviderSaved = Boolean(state.config?.has_api_key && state.config?.provider === state.provider);
    if (keyInput) {
      keyInput.placeholder = sameProviderSaved
        ? `已保存密钥（${state.config.api_key_masked}），留空保持不变`
        : preset.keyPlaceholder;
    }
    if (keyHint) {
      if (sameProviderSaved) {
        const sourceLabel = state.config.api_key_source === "database" ? "网页已保存" : "环境变量 .env";
        keyHint.textContent = `当前已保存密钥：${state.config.api_key_masked}（来源：${sourceLabel}）。留空表示继续使用原密钥，输入新内容将覆盖。`;
      } else {
        keyHint.textContent = "当前服务商尚未保存密钥；填写后可直接获取模型列表或测试连接。";
      }
    }
    if (clearBtn) {
      clearBtn.hidden = !canClearSavedKey();
      clearBtn.disabled = state.busy || !canClearSavedKey();
    }
  }

  function renderStatusBadge() {
    const badge = el("api-config-status");
    if (!badge) return;
    if (!state.config) {
      badge.textContent = "未读取";
      badge.className = "badge";
      return;
    }
    if (state.config.has_api_key) {
      badge.textContent = `${state.config.provider_label} · 已就绪`;
      badge.className = "badge";
    } else {
      badge.textContent = "未配置密钥";
      badge.className = "badge uncertain";
    }
  }

  function renderModelList() {
    const wrap = el("api-model-select-wrap");
    const select = el("api-model-select");
    const currentModel = (el("api-model-input")?.value || "").trim();
    if (!wrap || !select) return;
    if (!state.models.length) {
      wrap.hidden = true;
      select.innerHTML = "";
      return;
    }
    wrap.hidden = false;
    const matched = state.models.some(item => item.id === currentModel);
    const placeholder = matched ? "" : `<option value="">已获取 ${state.models.length} 个模型，点击快速选择…</option>`;
    select.innerHTML = placeholder + state.models.map(item => {
      const label = item.label && item.label !== item.id ? `${item.id}（${item.label}）` : item.id;
      const suffix = item.thinking ? " · 支持思考" : "";
      const selected = item.id === currentModel ? "selected" : "";
      return `<option value="${escapeAttr(item.id)}" ${selected}>${escapeAttr(label + suffix)}</option>`;
    }).join("");
  }

  function escapeAttr(value) {
    return String(value ?? "").replace(/[&<>"']/g, ch => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    }[ch]));
  }

  function applyConfigToForm(cfg) {
    const prevProvider = state.provider;
    const nextProvider = PRESETS[cfg.provider] ? cfg.provider : "gemini";
    if (prevProvider !== nextProvider) state.models = [];
    state.config = cfg;
    state.provider = nextProvider;
    if (el("api-base-url")) el("api-base-url").value = cfg.base_url || PRESETS[state.provider].baseUrl;
    if (el("api-key-input")) el("api-key-input").value = "";
    if (el("api-model-input")) el("api-model-input").value = cfg.model || PRESETS[state.provider].model;
    if (el("api-grading-thinking")) el("api-grading-thinking").value = cfg.grading_thinking || "low";
    if (el("api-paper-thinking")) el("api-paper-thinking").value = cfg.paper_thinking || "high";
    if (el("api-feedback-thinking")) el("api-feedback-thinking").value = cfg.feedback_thinking || "off";
    if (el("api-price-currency")) el("api-price-currency").value = cfg.price_currency || PRESETS[state.provider].currency;
    if (el("api-price-miss")) el("api-price-miss").value = cfg.price_input_miss ?? "";
    if (el("api-price-hit")) el("api-price-hit").value = cfg.price_input_hit ?? "";
    if (el("api-price-output")) el("api-price-output").value = cfg.price_output ?? "";
    if (el("api-config-error")) el("api-config-error").textContent = "";
    state.dirty = false;
    renderStatusBadge();
    renderModelList();
    updateEndpointAndKeyHint();
    setSummary({ configured: cfg.has_api_key, providerLabel: cfg.provider_label, model: cfg.model });
  }

  function collectPrices() {
    const raw = [
      el("api-price-miss")?.value.trim() || "",
      el("api-price-hit")?.value.trim() || "",
      el("api-price-output")?.value.trim() || ""
    ];
    const present = raw.filter(Boolean).length;
    if (present !== 0 && present !== 3) {
      throw new Error("若配置自定义单价，请完整填写输入未命中、缓存命中和输出三项；不需要时请全部留空。");
    }
    if (present === 0) return { price_input_miss: null, price_input_hit: null, price_output: null };
    const values = raw.map(Number);
    if (values.some(v => !Number.isFinite(v) || v < 0)) {
      throw new Error("估算单价必须为非负数字");
    }
    return { price_input_miss: values[0], price_input_hit: values[1], price_output: values[2] };
  }

  function collectFormDraft() {
    return {
      provider: state.provider,
      base_url: el("api-base-url")?.value.trim() || "",
      api_key: el("api-key-input")?.value.trim() || "",
      model: el("api-model-input")?.value.trim() || "",
      grading_thinking: el("api-grading-thinking")?.value || "low",
      paper_thinking: el("api-paper-thinking")?.value || "high",
      feedback_thinking: el("api-feedback-thinking")?.value || "off",
      price_currency: el("api-price-currency")?.value || "USD"
    };
  }

  function handleProviderClick(nextProvider) {
    if (state.busy || !PRESETS[nextProvider] || nextProvider === state.provider) return;
    const hasCustomPrices = Boolean(
      el("api-price-miss")?.value.trim() || el("api-price-hit")?.value.trim() || el("api-price-output")?.value.trim()
    );
    const updated = applyProviderSwitch({
      provider: nextProvider,
      baseUrl: el("api-base-url")?.value,
      model: el("api-model-input")?.value,
      currency: el("api-price-currency")?.value,
      hasCustomPrices
    });
    state.provider = updated.provider;
    if (el("api-base-url")) el("api-base-url").value = updated.baseUrl;
    if (el("api-model-input")) el("api-model-input").value = updated.model;
    if (el("api-price-currency")) el("api-price-currency").value = updated.priceCurrency;
    state.models = [];
    state.dirty = true;
    if (el("api-test-result")) el("api-test-result").hidden = true;
    if (el("api-config-error")) el("api-config-error").textContent = "";
    renderModelList();
    updateEndpointAndKeyHint();
  }

  async function fetchModels() {
    if (state.busy) return;
    const serial = ++state.requestSerial;
    const draft = collectFormDraft();
    if (el("api-config-error")) el("api-config-error").textContent = "";
    setBusy(true);
    try {
      const result = await api("/api/admin/api-config/models", {
        method: "POST",
        body: JSON.stringify({
          provider: draft.provider,
          base_url: draft.base_url,
          api_key: draft.api_key,
          use_saved_key: true
        })
      });
      if (serial !== state.requestSerial) return;
      state.models = Array.isArray(result.models) ? result.models : [];
      if (result.base_url && el("api-base-url")) el("api-base-url").value = result.base_url;
      renderModelList();
      updateEndpointAndKeyHint();
      notify(state.models.length ? `已获取 ${state.models.length} 个可用模型` : "接口未返回可用生成模型，可手动填写模型名称");
    } catch (error) {
      if (serial !== state.requestSerial) return;
      if (el("api-config-error")) el("api-config-error").textContent = error.message;
      notify(error.message);
    } finally {
      if (serial === state.requestSerial) setBusy(false);
    }
  }

  async function testConnection() {
    if (state.busy) return;
    const serial = ++state.requestSerial;
    const draft = collectFormDraft();
    const resultBox = el("api-test-result");
    if (el("api-config-error")) el("api-config-error").textContent = "";
    if (!draft.model) {
      if (el("api-config-error")) el("api-config-error").textContent = "请先填写或选择一个模型名称";
      return;
    }
    setBusy(true);
    if (resultBox) {
      resultBox.hidden = false;
      resultBox.className = "notice";
      resultBox.textContent = "正在发送测试请求，请稍候…";
    }
    try {
      const result = await api("/api/admin/api-config/test", {
        method: "POST",
        timeout: 45000,
        body: JSON.stringify({
          provider: draft.provider,
          base_url: draft.base_url,
          api_key: draft.api_key,
          use_saved_key: true,
          model: draft.model,
          grading_thinking: draft.grading_thinking,
          test_vision: Boolean(el("api-test-vision")?.checked)
        })
      });
      if (serial !== state.requestSerial) return;
      if (resultBox) {
        resultBox.hidden = false;
        resultBox.className = "notice api-test-ok";
        const u = result.usage || {};
        const usageInfo = Number.isInteger(u.prompt_tokens)
          ? ` · 输入 ${u.prompt_tokens} / 输出 ${u.completion_tokens ?? 0} Token`
          : "";
        resultBox.textContent = `${result.message}（响应模型：${result.model}${usageInfo}）`;
      }
      notify("API 连接测试成功");
    } catch (error) {
      if (serial !== state.requestSerial) return;
      if (resultBox) {
        resultBox.hidden = false;
        resultBox.className = "notice api-test-fail";
        resultBox.textContent = `测试失败：${error.message}`;
      }
      if (el("api-config-error")) el("api-config-error").textContent = error.message;
    } finally {
      if (serial === state.requestSerial) setBusy(false);
    }
  }

  async function saveConfig(clearKey = false) {
    if (state.busy) return;
    const serial = ++state.requestSerial;
    const errorEl = el("api-config-error");
    if (errorEl) errorEl.textContent = "";
    let prices;
    try {
      prices = collectPrices();
    } catch (error) {
      if (el("api-advanced-settings")) el("api-advanced-settings").open = true;
      if (errorEl) errorEl.textContent = error.message;
      return;
    }
    const draft = collectFormDraft();
    if (!draft.model) {
      if (errorEl) errorEl.textContent = "模型名称不能为空";
      return;
    }
    setBusy(true);
    try {
      const saved = await api("/api/admin/api-config", {
        method: "PUT",
        body: JSON.stringify({
          ...draft,
          keep_existing_key: !clearKey,
          clear_api_key: clearKey,
          ...prices
        })
      });
      if (serial !== state.requestSerial) return;
      applyConfigToForm(saved);
      onConfiguredChange(saved);
      notify(clearKey ? "已清空保存的 API 密钥" : "模型与 API 配置已保存并立即生效");
    } catch (error) {
      if (serial !== state.requestSerial) return;
      if (errorEl) errorEl.textContent = error.message;
      notify(error.message);
    } finally {
      if (serial === state.requestSerial) setBusy(false);
    }
  }

  function bindEvents() {
    if (state.bound || !doc) return;
    const view = el("api-config-view");
    const form = el("api-config-form");
    if (!view || !form) return;
    state.bound = true;

    view.addEventListener("click", async event => {
      const providerBtn = event.target.closest("[data-api-provider]");
      if (providerBtn) {
        handleProviderClick(providerBtn.dataset.apiProvider);
        return;
      }
      if (event.target.closest("#api-fetch-models")) {
        fetchModels();
        return;
      }
      if (event.target.closest("#api-test-btn")) {
        testConnection();
        return;
      }
      if (event.target.closest("#api-clear-key")) {
        if (state.busy || !canClearSavedKey()) return;
        const answer = confirmFn("确认清空当前保存的 API 密钥？清空后将无法发起新的 AI 批改和试卷解析。", {
          title: "清空 API 密钥",
          okLabel: "清空密钥"
        });
        const ok = answer && typeof answer.then === "function" ? await answer : answer;
        if (!ok || state.busy || !canClearSavedKey()) return;
        saveConfig(true);
      }
    });

    form.addEventListener("input", event => {
      if (event.target?.id === "api-test-vision") return;
      state.dirty = true;
      updateEndpointAndKeyHint();
    });

    form.addEventListener("change", event => {
      if (event.target?.id === "api-test-vision") return;
      if (event.target?.id === "api-model-select") {
        if (!event.target.value) return;
        if (el("api-model-input")) el("api-model-input").value = event.target.value;
      }
      state.dirty = true;
      updateEndpointAndKeyHint();
    });

    form.addEventListener("invalid", event => {
      const panel = event.target?.closest?.("details");
      if (panel && !panel.open) panel.open = true;
    }, true);

    form.addEventListener("submit", event => {
      event.preventDefault();
      saveConfig(false);
    });
  }

  async function open() {
    bindEvents();
    const user = getUser?.();
    if (!user?.is_admin) return;
    const serial = ++state.requestSerial;
    const userId = user.user_id;
    if (el("api-test-result")) el("api-test-result").hidden = true;
    if (el("api-config-error")) el("api-config-error").textContent = "";
    setBusy(true);
    try {
      const cfg = await api("/api/admin/api-config");
      if (serial !== state.requestSerial || getUser?.()?.user_id !== userId) return;
      applyConfigToForm(cfg);
    } catch (error) {
      if (serial !== state.requestSerial) return;
      if (el("api-config-error")) el("api-config-error").textContent = error.message;
      notify(error.message);
    } finally {
      if (serial === state.requestSerial) setBusy(false);
    }
  }

  function activate(userId) {
    if (state.userId !== userId) {
      reset();
      state.userId = userId;
    }
  }

  function canLeave() {
    if (state.busy) {
      notify("正在请求或保存模型配置，请稍候再离开");
      return false;
    }
    if (state.dirty) {
      const answer = confirmFn("模型配置有未保存的修改，仍然离开吗？", {
        title: "离开模型配置",
        okLabel: "仍然离开"
      });
      if (answer && typeof answer.then === "function") {
        return answer.then(ok => {
          if (ok) state.dirty = false;
          return Boolean(ok);
        });
      }
      if (!answer) return false;
    }
    state.dirty = false;
    return true;
  }

  function close() {
    state.requestSerial++;
    state.busy = false;
    state.dirty = false;
    state.models = [];
    if (el("api-model-select-wrap")) el("api-model-select-wrap").hidden = true;
    if (el("api-model-select")) el("api-model-select").innerHTML = "";
  }

  function reset() {
    state.requestSerial++;
    state.userId = null;
    state.config = null;
    state.models = [];
    state.dirty = false;
    state.busy = false;
    const form = el("api-config-form");
    if (form) form.reset();
    if (el("api-model-select-wrap")) el("api-model-select-wrap").hidden = true;
    if (el("api-model-select")) el("api-model-select").innerHTML = "";
    if (el("api-test-result")) {
      el("api-test-result").hidden = true;
      el("api-test-result").textContent = "";
    }
    if (el("api-config-error")) el("api-config-error").textContent = "";
    if (el("admin-api-summary")) el("admin-api-summary").textContent = "";
  }

  function init(options = {}) {
    api = options.api || api;
    notify = options.notify || notify;
    getUser = options.getUser || getUser;
    onConfiguredChange = options.onConfiguredChange || onConfiguredChange;
    confirmFn = options.confirmFn || confirmFn;
    doc = options.document || doc;
    bindEvents();
  }

  return {
    PRESETS,
    normalizeBaseUrl,
    endpointPreview,
    applyProviderSwitch,
    formatThinkingNotice,
    init,
    activate,
    open,
    canLeave,
    close,
    reset,
    setSummary,
    _state: () => state
  };
});
