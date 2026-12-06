"use strict";
const assert = require("node:assert/strict");
const ApiSettings = require("../static/api-settings.js");

function createFakeDom() {
  const elements = new Map();
  const makeNode = (id, extra = {}) => {
    const node = {
      id,
      value: "",
      textContent: "",
      placeholder: "",
      innerHTML: "",
      hidden: false,
      disabled: false,
      checked: true,
      className: "",
      dataset: {},
      attrs: {},
      listeners: {},
      classList: {
        set: new Set(),
        toggle(name, force) {
          if (force === undefined) {
            if (this.set.has(name)) this.set.delete(name);
            else this.set.add(name);
          } else if (force) this.set.add(name);
          else this.set.delete(name);
        },
        contains(name) { return this.set.has(name); }
      },
      setAttribute(name, val) { this.attrs[name] = String(val); },
      getAttribute(name) { return this.attrs[name]; },
      addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); },
      dispatch(type, event = {}) {
        for (const fn of this.listeners[type] || []) fn({ target: this, preventDefault() {}, ...event });
      },
      querySelectorAll() { return []; },
      reset() {
        for (const child of elements.values()) {
          if ("value" in child && child.id !== "api-price-currency") child.value = "";
        }
      },
      ...extra
    };
    elements.set(id, node);
    return node;
  };

  const providerBtns = ["gemini", "openai", "deepseek"].map(p =>
    makeNode(`btn-${p}`, { dataset: { apiProvider: p }, closest: s => (s === "[data-api-provider]" ? elements.get(`btn-${p}`) : null) })
  );
  const view = makeNode("api-config-view");
  const form = makeNode("api-config-form", {
    querySelectorAll: () => [
      ...providerBtns,
      elements.get("api-base-url"),
      elements.get("api-key-input"),
      elements.get("api-model-input"),
      elements.get("api-fetch-models"),
      elements.get("api-model-select"),
      elements.get("api-clear-key"),
      elements.get("api-test-btn"),
      elements.get("api-save-btn")
    ]
  });

  for (const id of [
    "api-base-url", "api-endpoint-preview", "api-provider-hint", "api-thinking-hint",
    "api-key-input", "api-key-hint", "api-clear-key", "api-model-input",
    "api-fetch-models", "api-model-select-wrap", "api-model-select",
    "api-grading-thinking", "api-paper-thinking", "api-feedback-thinking",
    "api-price-currency", "api-price-miss", "api-price-hit", "api-price-output",
    "api-test-vision", "api-test-result", "api-config-error", "api-test-btn",
    "api-save-btn", "api-config-status", "admin-api-summary"
  ]) {
    makeNode(id);
  }

  return {
    elements,
    providerBtns,
    view,
    form,
    doc: {
      getElementById: id => elements.get(id) || null,
      querySelectorAll: selector => (selector === "[data-api-provider]" ? providerBtns : [])
    }
  };
}

async function main() {
  // 1. Pure preset switching & endpoint preview helpers.
  const switched = ApiSettings.applyProviderSwitch({
    provider: "gemini",
    baseUrl: "https://api.deepseek.com",
    model: "deepseek-flash",
    currency: "CNY",
    hasCustomPrices: false
  });
  assert.equal(switched.baseUrl, "https://generativelanguage.googleapis.com/v1beta");
  assert.equal(switched.model, "gemini-2.5-flash");
  assert.equal(switched.priceCurrency, "USD");

  const customKept = ApiSettings.applyProviderSwitch({
    provider: "openai",
    baseUrl: "https://my-proxy.example/v1",
    model: "custom-math-model",
    currency: "CNY",
    hasCustomPrices: true
  });
  assert.equal(customKept.baseUrl, "https://my-proxy.example/v1");
  assert.equal(customKept.model, "custom-math-model");
  assert.equal(customKept.priceCurrency, "CNY");

  assert.equal(
    ApiSettings.endpointPreview("gemini", "https://generativelanguage.googleapis.com", "models/gemini-2.5-flash"),
    "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent"
  );
  assert.equal(
    ApiSettings.endpointPreview("openai", "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions", "gemini-2.5-flash"),
    "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions"
  );

  // 2. Full controller workflow: load, switch, fetch models, test, save failure retains input, save success updates configured state.
  const dom = createFakeDom();
  const notices = [];
  const configuredChanges = [];
  let confirmReply = false;
  let shouldFailSave = true;
  let apiCalls = [];

  ApiSettings.init({
    document: dom.doc,
    getUser: () => ({ user_id: "admin-1", is_admin: true }),
    notify: msg => notices.push(msg),
    onConfiguredChange: cfg => configuredChanges.push(cfg),
    confirmFn: () => confirmReply,
    api: async (url, options = {}) => {
      apiCalls.push({ url, options });
      if (url === "/api/admin/api-config" && !options.method) {
        return {
          provider: "deepseek",
          provider_label: "DeepSeek",
          base_url: "https://api.deepseek.com",
          model: "deepseek-flash",
          has_api_key: true,
          api_key_masked: "sk-1••••9999",
          api_key_source: "env",
          grading_thinking: "low",
          paper_thinking: "high",
          feedback_thinking: "off",
          price_currency: "CNY",
          price_input_miss: null,
          price_input_hit: null,
          price_output: null
        };
      }
      if (url === "/api/admin/api-config/models") {
        return {
          base_url: "https://generativelanguage.googleapis.com/v1beta",
          models: [
            { id: "gemini-2.5-flash", label: "Gemini 2.5 Flash", thinking: true },
            { id: "gemini-3-flash-preview", label: "Gemini 3 Flash Preview", thinking: true }
          ]
        };
      }
      if (url === "/api/admin/api-config/test") {
        return { ok: true, latency_ms: 120, model: "gemini-3-flash-preview", usage: { prompt_tokens: 50, completion_tokens: 12 }, message: "连接成功（120ms），支持图片输入与 JSON 输出。" };
      }
      if (url === "/api/admin/api-config" && options.method === "PUT") {
        if (shouldFailSave) throw new Error("保存失败：模拟网络错误");
        const body = JSON.parse(options.body);
        return {
          provider: body.provider,
          provider_label: "Google Gemini",
          base_url: body.base_url,
          model: body.model,
          has_api_key: !body.clear_api_key,
          api_key_masked: body.clear_api_key ? "" : "AIza••••8888",
          api_key_source: body.clear_api_key ? "none" : "database",
          grading_thinking: body.grading_thinking,
          paper_thinking: body.paper_thinking,
          feedback_thinking: body.feedback_thinking,
          price_currency: body.price_currency,
          price_input_miss: body.price_input_miss,
          price_input_hit: body.price_input_hit,
          price_output: body.price_output
        };
      }
      throw new Error("Unexpected call " + url);
    }
  });

  ApiSettings.activate("admin-1");
  await ApiSettings.open();
  assert.equal(dom.elements.get("api-model-input").value, "deepseek-flash");
  assert.equal(dom.elements.get("api-key-input").value, "");
  assert.match(dom.elements.get("api-key-hint").textContent, /sk-1••••9999/);
  assert.equal(ApiSettings.canLeave(), true, "unmodified config allows navigation");

  // Click Gemini provider button.
  dom.view.dispatch("click", { target: { closest: s => (s === "[data-api-provider]" ? dom.providerBtns[0] : null) } });
  assert.equal(dom.elements.get("api-base-url").value, "https://generativelanguage.googleapis.com/v1beta");
  assert.equal(dom.elements.get("api-model-input").value, "gemini-2.5-flash");
  assert.equal(ApiSettings.canLeave(), false, "unsaved change blocks navigation when declined");

  // Fetch models and select gemini-3-flash-preview.
  dom.elements.get("api-key-input").value = "AIzaTestFreeCredit8888";
  dom.view.dispatch("click", { target: { closest: s => (s === "#api-fetch-models" ? dom.elements.get("api-fetch-models") : null) } });
  await new Promise(r => setTimeout(r, 10));
  assert.equal(dom.elements.get("api-model-select-wrap").hidden, false);
  assert.match(dom.elements.get("api-model-select").innerHTML, /gemini-3-flash-preview/);

  dom.elements.get("api-model-select").value = "gemini-3-flash-preview";
  dom.form.dispatch("change", { target: dom.elements.get("api-model-select") });
  assert.equal(dom.elements.get("api-model-input").value, "gemini-3-flash-preview");

  // Run connection test.
  dom.view.dispatch("click", { target: { closest: s => (s === "#api-test-btn" ? dom.elements.get("api-test-btn") : null) } });
  await new Promise(r => setTimeout(r, 10));
  assert.equal(dom.elements.get("api-test-result").hidden, false);
  assert.match(dom.elements.get("api-test-result").textContent, /连接成功/);

  // Save failure preserves user's entered key & model.
  dom.form.dispatch("submit");
  await new Promise(r => setTimeout(r, 10));
  assert.equal(dom.elements.get("api-key-input").value, "AIzaTestFreeCredit8888");
  assert.equal(dom.elements.get("api-config-error").textContent, "保存失败：模拟网络错误");

  // Save success clears raw key input, updates masked hint and allows leaving.
  shouldFailSave = false;
  dom.form.dispatch("submit");
  await new Promise(r => setTimeout(r, 10));
  assert.equal(dom.elements.get("api-key-input").value, "");
  assert.match(dom.elements.get("api-key-hint").textContent, /AIza••••8888/);
  assert.equal(configuredChanges.length, 1);
  assert.equal(configuredChanges[0].has_api_key, true);
  assert.equal(ApiSettings.canLeave(), true);

  // Reset clears sensitive state on logout/switch.
  ApiSettings.reset();
  assert.equal(dom.elements.get("api-model-select-wrap").hidden, true);
  assert.equal(dom.elements.get("admin-api-summary").textContent, "");

  // Async Promise confirmFn support in canLeave().
  let asyncReply = false;
  ApiSettings.init({
    document: dom.doc,
    getUser: () => ({ user_id: "admin-1", is_admin: true }),
    notify: msg => notices.push(msg),
    onConfiguredChange: cfg => configuredChanges.push(cfg),
    confirmFn: async () => asyncReply,
    api: async url => url === "/api/admin/api-config" ? {
      provider: "gemini", provider_label: "Google Gemini", base_url: "https://generativelanguage.googleapis.com/v1beta",
      model: "gemini-2.5-flash", has_api_key: true, api_key_masked: "AIza••••8888", api_key_source: "database",
      grading_thinking: "low", paper_thinking: "high", feedback_thinking: "off", price_currency: "USD",
      price_input_miss: null, price_input_hit: null, price_output: null
    } : {},
  });
  ApiSettings.activate("admin-1");
  await ApiSettings.open();
  // Read-only vision test toggle and empty model placeholder option must NOT dirty config.
  dom.form.dispatch("change", { target: { id: "api-test-vision" } });
  dom.form.dispatch("input", { target: { id: "api-test-vision" } });
  dom.form.dispatch("change", { target: { id: "api-model-select", value: "" } });
  assert.equal(ApiSettings.canLeave(), true, "read-only test checkbox and empty select must not dirty config");
  dom.elements.get("api-model-input").value = "gemini-3-flash-preview";
  dom.form.dispatch("input", { target: dom.elements.get("api-model-input") });
  assert.equal(await ApiSettings.canLeave(), false, "async decline keeps user on api-config");
  assert.equal(ApiSettings._state().dirty, true);
  asyncReply = true;
  assert.equal(await ApiSettings.canLeave(), true, "async confirm allows navigation and clears dirty flag");
  assert.equal(ApiSettings._state().dirty, false);

  // Switching to an unsaved provider hides/disables clear-key, and close() clears fetched model list before reopen.
  let putCount = 0;
  let clearConfirmCalled = false;
  ApiSettings.init({
    document: dom.doc,
    getUser: () => ({ user_id: "admin-1", is_admin: true }),
    notify: msg => notices.push(msg),
    onConfiguredChange: cfg => configuredChanges.push(cfg),
    confirmFn: () => { clearConfirmCalled = true; return true; },
    api: async (url, options = {}) => {
      if (url === "/api/admin/api-config" && !options.method) {
        return {
          provider: "gemini", provider_label: "Google Gemini", base_url: "https://generativelanguage.googleapis.com/v1beta",
          model: "gemini-2.5-flash", has_api_key: true, api_key_masked: "AIza••••8888", api_key_source: "database",
          grading_thinking: "low", paper_thinking: "high", feedback_thinking: "off", price_currency: "USD",
          price_input_miss: null, price_input_hit: null, price_output: null
        };
      }
      if (url === "/api/admin/api-config/models") {
        return { base_url: "https://api.deepseek.com", models: [{ id: "deepseek-chat", label: "DeepSeek Chat", thinking: false }] };
      }
      if (url === "/api/admin/api-config" && options.method === "PUT") { putCount++; return {}; }
      throw new Error("Unexpected call " + url);
    }
  });
  ApiSettings.activate("admin-1");
  await ApiSettings.open();
  assert.equal(dom.elements.get("api-clear-key").hidden, false, "saved Gemini database key shows clear button on Gemini tab");
  // Switch to DeepSeek tab without saving.
  dom.view.dispatch("click", { target: { closest: s => (s === "[data-api-provider]" ? dom.providerBtns[2] : null) } });
  assert.equal(dom.elements.get("api-clear-key").hidden, true, "clear button must be hidden on unsaved different provider tab");
  assert.equal(dom.elements.get("api-clear-key").disabled, true, "clear button must be disabled on unsaved different provider tab");
  dom.view.dispatch("click", { target: { closest: s => (s === "#api-clear-key" ? dom.elements.get("api-clear-key") : null) } });
  await new Promise(r => setTimeout(r, 10));
  assert.equal(clearConfirmCalled, false, "clicking hidden clear button on another provider must not confirm");
  assert.equal(putCount, 0, "clicking clear button on another provider must never overwrite live provider");
  // Fetch DeepSeek models, abandon via close(), reopen Gemini -> stale DeepSeek models must be cleared.
  dom.elements.get("api-key-input").value = "sk-deepseek-temp";
  dom.view.dispatch("click", { target: { closest: s => (s === "#api-fetch-models" ? dom.elements.get("api-fetch-models") : null) } });
  await new Promise(r => setTimeout(r, 10));
  assert.match(dom.elements.get("api-model-select").innerHTML, /deepseek-chat/);
  ApiSettings.close();
  await ApiSettings.open();
  assert.equal(dom.elements.get("api-model-select-wrap").hidden, true, "close() + reopen must clear stale models from abandoned provider");
  assert.equal(dom.elements.get("api-model-select").innerHTML, "");

  console.log("API settings preset switch, model discovery, test, dirty guard & reset: OK");
}

main().catch(err => {
  console.error(err);
  process.exitCode = 1;
});
