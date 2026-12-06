// Chromium smoke for redesigned login card consistency and admin API configuration workflow.
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const http = require("node:http");
const path = require("node:path");
const { chromium } = require("playwright");

const root = path.resolve(__dirname, "../..");
const shots = path.join(root, "test-results/browser");
const contentTypes = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".woff2": "font/woff2",
  ".svg": "image/svg+xml",
  ".png": "image/png"
};

const server = http.createServer(async (req, res) => {
  const pathname = new URL(req.url, "http://localhost").pathname;
  if (!pathname.startsWith("/static/")) {
    res.writeHead(404);
    res.end();
    return;
  }
  const file = path.resolve(root, "." + pathname);
  if (!file.startsWith(path.join(root, "static") + path.sep)) {
    res.writeHead(403);
    res.end();
    return;
  }
  try {
    const bytes = await fs.readFile(file);
    res.writeHead(200, { "content-type": contentTypes[path.extname(file)] || "application/octet-stream" });
    res.end(bytes);
  } catch {
    res.writeHead(404);
    res.end();
  }
});

const listen = () => new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const close = () => new Promise(resolve => server.close(resolve));

async function checkLoginViewport(browser, size, base, errors) {
  const page = await browser.newPage({ viewport: { width: size.width, height: size.height } });
  page.on("pageerror", e => errors.push(`login ${size.name}: ${e.message}`));
  await page.route("**/api/**", route =>
    route.fulfill({ status: 401, contentType: "application/json", body: JSON.stringify({ detail: "请先登录" }) })
  );
  await page.goto(base);
  await page.locator("#login-form").waitFor({ state: "visible" });

  const metrics = await page.evaluate(() => {
    const card = document.querySelector(".login-card").getBoundingClientRect();
    const user = document.querySelector("#username").getBoundingClientRect();
    const pass = document.querySelector("#password").getBoundingClientRect();
    const submit = document.querySelector(".login-submit").getBoundingClientRect();
    const eye = document.querySelector("#login-form .password-toggle").getBoundingClientRect();
    const userStyle = getComputedStyle(document.querySelector("#username"));
    const passStyle = getComputedStyle(document.querySelector("#password"));
    const submitStyle = getComputedStyle(document.querySelector(".login-submit"));
    return {
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      cardLeft: card.left,
      cardRightOffset: window.innerWidth - card.right,
      cardHeight: card.height,
      viewportHeight: window.innerHeight,
      user: { width: user.width, height: user.height, radius: userStyle.borderRadius, fontSize: parseFloat(userStyle.fontSize) },
      pass: { width: pass.width, height: pass.height, radius: passStyle.borderRadius, fontSize: parseFloat(passStyle.fontSize) },
      submit: { width: submit.width, height: submit.height, radius: submitStyle.borderRadius },
      eye: { width: eye.width, height: eye.height }
    };
  });

  assert(metrics.overflow <= 2, `${size.name}: login must not overflow horizontally (${metrics.overflow})`);
  assert(
    Math.abs(metrics.cardLeft - metrics.cardRightOffset) <= 2,
    `${size.name}: login card must be horizontally centered (${metrics.cardLeft} vs ${metrics.cardRightOffset})`
  );
  assert(
    metrics.cardHeight <= metrics.viewportHeight - 40,
    `${size.name}: login card should fit comfortably in viewport without looking stretched (${metrics.cardHeight} vs ${metrics.viewportHeight})`
  );
  assert(Math.abs(metrics.user.width - metrics.pass.width) <= 1, `${size.name}: username/password widths must match`);
  assert(Math.abs(metrics.user.width - metrics.submit.width) <= 1, `${size.name}: username/submit widths must match`);
  assert(Math.abs(metrics.user.height - metrics.pass.height) <= 1, `${size.name}: username/password heights must match`);
  assert(Math.abs(metrics.user.height - metrics.submit.height) <= 1, `${size.name}: username/submit heights must match`);
  assert(metrics.user.height >= 44, `${size.name}: controls meet 44px touch target`);
  assert.equal(metrics.user.radius, metrics.pass.radius, `${size.name}: input border-radius consistent`);
  assert.equal(metrics.user.radius, metrics.submit.radius, `${size.name}: input and submit border-radius consistent`);
  assert(metrics.eye.width >= 44 && metrics.eye.height >= 44, `${size.name}: password eye button >= 44x44`);
  if (size.width <= 900) {
    assert(metrics.user.fontSize >= 16 && metrics.pass.fontSize >= 16, `${size.name}: mobile inputs >= 16px`);
  }

  await page.screenshot({ path: path.join(shots, `login-${size.name}.png`), fullPage: true });
  if (size.name === "mobile") {
    await page.evaluate(() => (document.documentElement.dataset.theme = "dark"));
    await page.screenshot({ path: path.join(shots, "login-mobile-dark.png"), fullPage: true });
  }
  await page.close();
}

async function checkAdminApiConfig(browser, size, base, errors) {
  const page = await browser.newPage({ viewport: { width: size.width, height: size.height } });
  page.on("pageerror", e => errors.push(`api-config ${size.name}: ${e.message}`));
  let savedConfig = {
    provider: "deepseek",
    provider_label: "DeepSeek",
    base_url: "https://api.deepseek.com",
    model: "deepseek-flash",
    has_api_key: false,
    api_key_masked: "",
    api_key_source: "none",
    grading_thinking: "low",
    paper_thinking: "high",
    feedback_thinking: "off",
    price_currency: "CNY",
    price_input_miss: null,
    price_input_hit: null,
    price_output: null
  };

  await page.route("**/api/**", async route => {
    const req = route.request();
    const url = new URL(req.url());
    const p = url.pathname;
    if (p === "/api/me") {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          csrf: "offline-csrf",
          api_configured: savedConfig.has_api_key,
          model: savedConfig.model,
          provider: savedConfig.provider,
          provider_label: savedConfig.provider_label,
          user: { user_id: "admin-1", username: "admin", display_name: "管理员", is_admin: true, must_change_password: false }
        })
      });
    }
    if (p === "/api/students" || p === "/api/admin/users" || p === "/api/admin/usage") {
      return route.fulfill({ status: 200, contentType: "application/json", body: "[]" });
    }
    if (p === "/api/account/usage") {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ calls: 0, input_tokens: 0, output_tokens: 0, costs: {}, unpriced_calls: 0 })
      });
    }
    if (p === "/api/jobs") {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ items: [], total: 0, counts: { pending: 0, needs_attention: 0, processing: 0, confirmed_today: 0 } })
      });
    }
    if (p === "/api/admin/api-config" && req.method() === "GET") {
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(savedConfig) });
    }
    if (p === "/api/admin/api-config/models" && req.method() === "POST") {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          base_url: "https://generativelanguage.googleapis.com/v1beta",
          models: [
            { id: "gemini-2.5-flash", label: "Gemini 2.5 Flash", thinking: true },
            { id: "gemini-2.5-pro", label: "Gemini 2.5 Pro", thinking: true }
          ]
        })
      });
    }
    if (p === "/api/admin/api-config/test" && req.method() === "POST") {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ok: true,
          latency_ms: 85,
          model: "gemini-2.5-flash",
          usage: { prompt_tokens: 180, completion_tokens: 16 },
          vision_tested: true,
          message: "连接成功（85ms），支持图片输入与 JSON 输出。"
        })
      });
    }
    if (p === "/api/admin/api-config" && req.method() === "PUT") {
      const body = JSON.parse(req.postData());
      savedConfig = {
        ...savedConfig,
        provider: body.provider,
        provider_label: "Google Gemini",
        base_url: body.base_url,
        model: body.model,
        has_api_key: !body.clear_api_key,
        api_key_masked: body.clear_api_key ? "" : "AIza••••9988",
        api_key_source: body.clear_api_key ? "none" : "database",
        grading_thinking: body.grading_thinking,
        paper_thinking: body.paper_thinking,
        feedback_thinking: body.feedback_thinking,
        price_currency: body.price_currency
      };
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(savedConfig) });
    }
    return route.fulfill({ status: 404, contentType: "application/json", body: '{"detail":"Not in fixture"}' });
  });

  await page.goto(base + "#account");
  await page.locator('.api-config-entry a[href="#api-config"]').waitFor({ state: "visible" });
  await page.locator('.api-config-entry a[href="#api-config"]').click();
  await page.locator("#api-config-form").waitFor({ state: "visible" });

  await page.locator('[data-api-provider="gemini"]').click();
  assert.equal(await page.locator("#api-advanced-settings").evaluate(el => el.open), false, "api advanced settings start collapsed");
  await page.locator("#api-advanced-settings > summary").click();
  assert.equal(await page.locator("#api-base-url").inputValue(), "https://generativelanguage.googleapis.com/v1beta");
  await page.locator("#api-key-input").fill("AIzaSySmokeGeminiKey9988");
  await page.locator("#api-fetch-models").click();
  await page.locator("#api-model-select-wrap").waitFor({ state: "visible" });
  await page.locator("#api-model-select").selectOption("gemini-2.5-flash");
  await page.locator("#api-grading-thinking").selectOption("medium");
  await page.locator("#api-test-btn").click();
  await page.locator("#api-test-result.api-test-ok").waitFor({ state: "visible" });
  await page.locator("#api-save-btn").click();
  await page.waitForFunction(() => document.querySelector("#api-config-status").textContent.includes("已就绪"));
  assert.equal(await page.locator("#api-key-input").inputValue(), "");
  assert.equal(await page.locator("#api-banner").isHidden(), true);

  const layout = await page.evaluate(() => {
    const overflow = document.documentElement.scrollWidth - document.documentElement.clientWidth;
    const targets = [...document.querySelectorAll("#api-config-form button, #api-config-form input:not([type=checkbox]), #api-config-form select")]
      .filter(el => el.offsetParent !== null)
      .map(el => ({ id: el.id || el.dataset.apiProvider || el.tagName, rect: el.getBoundingClientRect(), fontSize: parseFloat(getComputedStyle(el).fontSize) }));
    return { overflow, targets };
  });
  assert(layout.overflow <= 2, `${size.name}: api-config must not overflow horizontally (${layout.overflow})`);
  for (const t of layout.targets) {
    assert(t.rect.height >= 44 && t.rect.width >= 44, `${size.name}: control ${t.id} >= 44x44 (${t.rect.width}x${t.rect.height})`);
    if (size.width <= 900 && !["BUTTON"].includes(t.id)) {
      assert(t.fontSize >= 16 || t.id.startsWith("gemini") || t.id.startsWith("openai") || t.id.startsWith("deepseek") || t.id.startsWith("api-fetch") || t.id.startsWith("api-test") || t.id.startsWith("api-save") || t.id.startsWith("api-clear"), `${size.name}: input ${t.id} font-size >= 16 (${t.fontSize})`);
    }
  }
  await page.screenshot({ path: path.join(shots, `api-config-${size.name}.png`), fullPage: true });
  await page.close();
}

async function checkTeacherHidesAdminConfig(browser, base, errors) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.on("pageerror", e => errors.push(`teacher: ${e.message}`));
  await page.route("**/api/**", route => {
    const p = new URL(route.request().url()).pathname;
    const body = p === "/api/me"
      ? { csrf: "offline", api_configured: true, user: { user_id: "t1", username: "teacher", display_name: "张老师", is_admin: false, must_change_password: false } }
      : p === "/api/students" ? []
      : p === "/api/jobs" ? { items: [], total: 0, counts: { pending: 0, needs_attention: 0, processing: 0, confirmed_today: 0 } }
      : p === "/api/account/usage" ? { calls: 0, input_tokens: 0, output_tokens: 0, costs: {}, unpriced_calls: 0 } : null;
    return route.fulfill({ status: body ? 200 : 404, contentType: "application/json", body: JSON.stringify(body || {}) });
  });
  await page.goto(base + "#api-config");
  await page.locator("#queue-view").waitFor({ state: "visible" });
  assert.equal(await page.locator("#nav-api-config").isHidden(), true, "non-admin hides model config nav");
  assert.equal(await page.locator("#api-config-view").isHidden(), true, "non-admin redirected from #api-config");
  await page.close();
}

async function test() {
  await fs.mkdir(shots, { recursive: true });
  await listen();
  const browser = await chromium.launch({ headless: true });
  const errors = [];
  try {
    const base = `http://127.0.0.1:${server.address().port}/static/index.html`;
    for (const size of [
      { width: 320, height: 568, name: "compact" },
      { width: 390, height: 844, name: "mobile" },
      { width: 768, height: 1024, name: "tablet" },
      { width: 1280, height: 900, name: "desktop" }
    ]) {
      await checkLoginViewport(browser, size, base, errors);
    }
    for (const size of [
      { width: 320, height: 568, name: "compact" },
      { width: 390, height: 844, name: "mobile" },
      { width: 1280, height: 900, name: "desktop" }
    ]) {
      await checkAdminApiConfig(browser, size, base, errors);
    }
    await checkTeacherHidesAdminConfig(browser, base, errors);
    assert.deepEqual(errors, [], "no uncaught browser exceptions");
    console.log("Login card consistency & Admin API config Chromium smoke: PASS");
  } finally {
    await browser.close();
    await close();
  }
}

test().catch(e => {
  console.error(e);
  process.exitCode = 1;
  server.close();
});
