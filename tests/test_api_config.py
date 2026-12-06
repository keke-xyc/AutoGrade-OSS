"""Admin multi-provider API settings, Gemini protocol, model discovery, and backup scrubbing tests."""
import asyncio
import io
import json
import os
import sqlite3
import sys
import tempfile
import unittest
import uuid
import zipfile
from contextlib import closing
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import app
import llm_provider
import manage
import papers
from fastapi.testclient import TestClient
from PIL import Image

PASSWORD = "admin-config-test-password"
HASH = app.hash_password(PASSWORD)


async def idle_worker():
    await asyncio.Event().wait()


def jpeg():
    buf = io.BytesIO()
    Image.new("RGB", (80, 120), "white").save(buf, "JPEG")
    return buf.getvalue()


class ApiConfigTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        for attr, value in (
            ("DATA", Path(self.temp.name)),
            ("DB", Path(self.temp.name) / "homework.sqlite3"),
            ("worker", idle_worker),
            ("paper_worker", idle_worker),
        ):
            target = papers if attr == "paper_worker" else app
            patcher = patch.object(target, attr, value)
            patcher.start()
            self.addCleanup(patcher.stop)
        env = patch.dict(
            os.environ,
            {
                "ADMIN_PASSWORD_HASH": HASH,
                "DEEPSEEK_API_KEY": "env-deepseek-secret-1234",
                "DEEPSEEK_BASE_URL": "https://api.deepseek.com",
                "DEEPSEEK_MODEL": "deepseek-flash",
                "GEMINI_API_KEY": "",
                "COOKIE_SECURE": "false",
                "PUBLIC_ORIGIN": "",
            },
        )
        env.start()
        self.addCleanup(env.stop)
        app.login_attempts.clear()
        self.ctx = TestClient(app.app)
        self.admin = self.ctx.__enter__()
        self.addCleanup(self.ctx.__exit__, None, None, None)
        res = self.admin.post("/api/login", json={"username": "admin", "password": PASSWORD})
        self.assertEqual(res.status_code, 200)
        self.admin.headers["X-CSRF-Token"] = res.json()["csrf"]
        self.admin_id = self.admin.get("/api/me").json()["user"]["user_id"]

        # Create a regular teacher account to verify admin-only access boundaries.
        created = self.admin.post(
            "/api/admin/users",
            json={"username": "teacher1", "display_name": "李老师", "password": PASSWORD},
        )
        self.assertEqual(created.status_code, 201)
        self.teacher = TestClient(app.app)
        self.addCleanup(self.teacher.close)
        t_login = self.teacher.post("/api/login", json={"username": "teacher1", "password": PASSWORD})
        self.teacher.headers["X-CSRF-Token"] = t_login.json()["csrf"]
        self.assertEqual(
            self.teacher.put(
                "/api/account/password",
                json={"old_password": PASSWORD, "new_password": PASSWORD + "-new"},
            ).status_code,
            200,
        )
        t_login = self.teacher.post("/api/login", json={"username": "teacher1", "password": PASSWORD + "-new"})
        self.teacher.headers["X-CSRF-Token"] = t_login.json()["csrf"]

    def seed_job(self):
        student = self.admin.post("/api/students", json={"name": "测试学生", "grade": "五年级"}).json()["id"]
        job_id = uuid.uuid4().hex
        photo_id = uuid.uuid4().hex
        folder = app.DATA / "images" / job_id
        folder.mkdir(parents=True)
        paths = app.prepare_photo(jpeg(), folder, photo_id)
        with app.db() as c:
            c.execute(
                "INSERT INTO jobs(id,submit_key,user_id,student_id,day,status,created,updated) VALUES(?,?,?,?,?,'review',0,0)",
                (job_id, uuid.uuid4().hex, self.admin_id, student, "2026-11-26"),
            )
            c.execute(
                "INSERT INTO photos(id,job_id,page,name,original,full,thumb) VALUES(?,?,1,'p.jpg',?,?,?)",
                (photo_id, job_id, *paths),
            )
        return student, job_id, photo_id

    def test_permissions_csrf_validation_and_secret_masking(self):
        self.assertEqual(self.teacher.get("/api/admin/api-config").status_code, 403)
        self.assertEqual(
            self.teacher.put(
                "/api/admin/api-config",
                json={"provider": "gemini", "model": "gemini-2.5-flash", "api_key": "k"},
            ).status_code,
            403,
        )
        self.assertEqual(
            self.teacher.post(
                "/api/admin/api-config/models",
                json={"provider": "gemini", "api_key": "k"},
            ).status_code,
            403,
        )
        self.assertEqual(
            self.teacher.post(
                "/api/admin/api-config/test",
                json={"provider": "gemini", "model": "gemini-2.5-flash", "api_key": "k"},
            ).status_code,
            403,
        )

        # /api/me must never expose api_key or base_url.
        me = self.teacher.get("/api/me").json()
        self.assertTrue(me["api_configured"])
        self.assertNotIn("env-deepseek-secret-1234", json.dumps(me))
        self.assertNotIn("api_key", me)
        self.assertNotIn("base_url", me)

        # Initial admin config shows masked env secret, never plaintext.
        initial = self.admin.get("/api/admin/api-config")
        self.assertEqual(initial.status_code, 200)
        data = initial.json()
        self.assertEqual(data["provider"], "deepseek")
        self.assertEqual(data["api_key_source"], "env")
        self.assertEqual(data["api_key_masked"], "env-••••1234")
        self.assertNotIn("env-deepseek-secret-1234", initial.text)

        # Missing CSRF rejected.
        csrf = self.admin.headers.pop("X-CSRF-Token")
        self.assertEqual(
            self.admin.put(
                "/api/admin/api-config",
                json={"provider": "gemini", "model": "gemini-2.5-flash", "api_key": "AIzaTestKey123456"},
            ).status_code,
            403,
        )
        self.admin.headers["X-CSRF-Token"] = csrf

        # SSRF / URL / model / price validation.
        bad_urls = [
            "http://api.example.com/v1",
            "https://169.254.169.254/latest",
            "https://100.100.100.200/v1",
            "https://metadata.google.internal/v1",
            "https://user:pass@generativelanguage.googleapis.com/v1beta",
            "https://generativelanguage.googleapis.com/v1beta?key=abc",
            "ftp://generativelanguage.googleapis.com/v1beta",
        ]
        for url in bad_urls:
            with self.subTest(url=url):
                r = self.admin.put(
                    "/api/admin/api-config",
                    json={"provider": "gemini", "base_url": url, "model": "gemini-2.5-flash", "api_key": "AIzaKey1234567890"},
                )
                self.assertEqual(r.status_code, 422)

        with patch.dict(os.environ, {"COOKIE_SECURE": "true"}):
            r = self.admin.put(
                "/api/admin/api-config",
                json={"provider": "openai", "base_url": "http://127.0.0.1:11434/v1", "model": "qwen2.5", "api_key": "local-key"},
            )
            self.assertEqual(r.status_code, 422)

        # Local HTTP allowed when COOKIE_SECURE=false.
        r = self.admin.put(
            "/api/admin/api-config",
            json={"provider": "openai", "base_url": "http://127.0.0.1:11434/v1", "model": "qwen2.5", "api_key": "local-key-1234"},
        )
        self.assertEqual(r.status_code, 200)

        for bad_model in ("../secret", "bad model", ""):
            r = self.admin.put(
                "/api/admin/api-config",
                json={"provider": "gemini", "model": bad_model, "api_key": "AIzaKey1234567890"},
            )
            self.assertEqual(r.status_code, 422)

        # Partial custom pricing rejected.
        r = self.admin.put(
            "/api/admin/api-config",
            json={
                "provider": "gemini",
                "model": "gemini-2.5-flash",
                "api_key": "AIzaKey1234567890",
                "price_input_miss": 0.3,
            },
        )
        self.assertEqual(r.status_code, 422)

    def test_save_gemini_preserve_clear_and_backup_scrub(self):
        # Switching provider without supplying a key must not reuse another provider's key.
        missing_key = self.admin.put(
            "/api/admin/api-config",
            json={"provider": "gemini", "model": "gemini-2.5-flash", "api_key": ""},
        )
        self.assertEqual(missing_key.status_code, 422)

        # Save Gemini config with bare base_url and models/ prefix to verify normalization.
        saved = self.admin.put(
            "/api/admin/api-config",
            json={
                "provider": "gemini",
                "base_url": "https://generativelanguage.googleapis.com/",
                "api_key": "AIzaSyGeminiFreeCredit9988",
                "model": "models/gemini-2.5-flash",
                "grading_thinking": "medium",
                "paper_thinking": "high",
                "feedback_thinking": "off",
                "price_currency": "USD",
                "price_input_miss": 0.30,
                "price_input_hit": 0.075,
                "price_output": 2.50,
            },
        )
        self.assertEqual(saved.status_code, 200, saved.text)
        body = saved.json()
        self.assertEqual(body["provider"], "gemini")
        self.assertEqual(body["base_url"], "https://generativelanguage.googleapis.com/v1beta")
        self.assertEqual(body["model"], "gemini-2.5-flash")
        self.assertEqual(body["api_key_masked"], "AIza••••9988")
        self.assertEqual(body["api_key_source"], "database")
        self.assertNotIn("AIzaSyGeminiFreeCredit9988", saved.text)

        me = self.admin.get("/api/me").json()
        self.assertEqual(me["provider"], "gemini")
        self.assertEqual(me["model"], "gemini-2.5-flash")
        self.assertTrue(me["api_configured"])

        # Updating settings with blank api_key preserves stored database key.
        updated = self.admin.put(
            "/api/admin/api-config",
            json={
                "provider": "gemini",
                "base_url": "https://generativelanguage.googleapis.com/v1beta",
                "api_key": "",
                "keep_existing_key": True,
                "model": "gemini-2.5-pro",
                "grading_thinking": "high",
                "paper_thinking": "high",
                "feedback_thinking": "low",
                "price_currency": "USD",
            },
        )
        self.assertEqual(updated.status_code, 200, updated.text)
        self.assertEqual(updated.json()["api_key_masked"], "AIza••••9988")
        self.assertEqual(updated.json()["model"], "gemini-2.5-pro")

        # Backup must strip api_key while keeping non-secret model config.
        backup_zip = app.DATA / "backup-test.zip"
        manage.backup(backup_zip)
        with zipfile.ZipFile(backup_zip) as archive, tempfile.TemporaryDirectory() as tmp:
            archive.extract("homework.sqlite3", tmp)
            with closing(sqlite3.connect(Path(tmp) / "homework.sqlite3")) as c:
                row = c.execute("SELECT provider,model,api_key FROM api_settings WHERE id=1").fetchone()
                self.assertEqual(row, ("gemini", "gemini-2.5-pro", ""))

        # Clearing stored key disables API usage even if DEEPSEEK_API_KEY env var exists.
        cleared = self.admin.put(
            "/api/admin/api-config",
            json={
                "provider": "gemini",
                "base_url": "https://generativelanguage.googleapis.com/v1beta",
                "clear_api_key": True,
                "model": "gemini-2.5-pro",
            },
        )
        self.assertEqual(cleared.status_code, 200)
        self.assertFalse(cleared.json()["has_api_key"])
        self.assertEqual(cleared.json()["api_key_source"], "none")
        self.assertFalse(self.admin.get("/api/me").json()["api_configured"])

        student = self.admin.post("/api/students", json={"name": "停用测试", "grade": "三年级"}).json()["id"]
        sub = self.admin.post(
            "/api/jobs",
            data={"student_id": student, "day": "2026-11-26", "submit_key": uuid.uuid4().hex},
            files=[("files", ("p.jpg", jpeg(), "image/jpeg"))],
        )
        self.assertEqual(sub.status_code, 503)

    def test_fetch_models_and_connection_test_gemini_and_openai(self):
        # Gemini model discovery with pagination and filtering.
        page1 = {
            "models": [
                {"name": "models/embedding-001", "supportedGenerationMethods": ["embedContent"]},
                {"name": "models/gemini-2.5-flash", "displayName": "Gemini 2.5 Flash", "supportedGenerationMethods": ["generateContent"], "thinking": True},
            ],
            "nextPageToken": "page-2",
        }
        page2 = {
            "models": [
                {"name": "models/gemini-3-flash-preview", "displayName": "Gemini 3 Flash Preview", "supportedGenerationMethods": ["generateContent"]},
                {"name": "models/imagen-3.0-generate-002", "supportedGenerationMethods": ["generateContent"]},
            ]
        }
        with patch("app.httpx.Client") as client_cls:
            client = client_cls.return_value.__enter__.return_value
            client.get.side_effect = [
                app.httpx.Response(200, json=page1),
                app.httpx.Response(200, json=page2),
            ]
            res = self.admin.post(
                "/api/admin/api-config/models",
                json={"provider": "gemini", "base_url": "https://generativelanguage.googleapis.com", "api_key": "AIzaFetchKey123"},
            )
        self.assertEqual(res.status_code, 200, res.text)
        ids = [m["id"] for m in res.json()["models"]]
        self.assertEqual(ids, ["gemini-3-flash-preview", "gemini-2.5-flash"])
        self.assertEqual(client.get.call_args_list[0].kwargs["headers"]["x-goog-api-key"], "AIzaFetchKey123")

        # OpenAI-compatible model discovery for Gemini /v1beta/openai.
        with patch("app.httpx.Client") as client_cls:
            client = client_cls.return_value.__enter__.return_value
            client.get.return_value = app.httpx.Response(
                200,
                json={"data": [{"id": "models/gemini-2.5-flash"}, {"id": "models/text-embedding-004"}]},
            )
            res = self.admin.post(
                "/api/admin/api-config/models",
                json={
                    "provider": "openai",
                    "base_url": "https://generativelanguage.googleapis.com/v1beta/openai",
                    "api_key": "AIzaFetchKey123",
                },
            )
        self.assertEqual(res.status_code, 200)
        self.assertEqual([m["id"] for m in res.json()["models"]], ["gemini-2.5-flash"])

        # Connection test with vision must not write to calls table.
        gemini_ok = {
            "responseId": "resp-test-1",
            "modelVersion": "gemini-2.5-flash",
            "candidates": [
                {
                    "finishReason": "STOP",
                    "content": {
                        "parts": [
                            {"thought": True, "text": "internal thought"},
                            {"text": '{"ok": true, "status": "ready"}'},
                        ]
                    },
                }
            ],
            "usageMetadata": {"promptTokenCount": 300, "candidatesTokenCount": 12, "thoughtsTokenCount": 25},
        }
        with patch("app.httpx.Client") as client_cls:
            client = client_cls.return_value.__enter__.return_value
            client.post.return_value = app.httpx.Response(200, json=gemini_ok)
            test_res = self.admin.post(
                "/api/admin/api-config/test",
                json={
                    "provider": "gemini",
                    "base_url": "https://generativelanguage.googleapis.com/v1beta",
                    "api_key": "AIzaFetchKey123",
                    "model": "gemini-2.5-flash",
                    "grading_thinking": "low",
                    "test_vision": True,
                },
            )
        self.assertEqual(test_res.status_code, 200, test_res.text)
        self.assertTrue(test_res.json()["ok"])
        self.assertTrue(test_res.json()["vision_tested"])
        sent_body = client.post.call_args.kwargs["json"]
        self.assertEqual(sent_body["generationConfig"]["maxOutputTokens"], 4096)
        self.assertEqual(sent_body["generationConfig"]["thinkingConfig"], {"thinkingBudget": 1024})
        self.assertEqual(sent_body["contents"][0]["parts"][1]["inlineData"]["mimeType"], "image/jpeg")
        with app.db() as c:
            self.assertEqual(c.execute("SELECT COUNT(*) FROM calls").fetchone()[0], 0)

        # Invalid API key error handling.
        with patch("app.httpx.Client") as client_cls:
            client = client_cls.return_value.__enter__.return_value
            client.post.return_value = app.httpx.Response(
                400,
                json={"error": {"message": "API key not valid.", "details": [{"reason": "API_KEY_INVALID"}]}},
            )
            bad = self.admin.post(
                "/api/admin/api-config/test",
                json={
                    "provider": "gemini",
                    "api_key": "bad-key",
                    "model": "gemini-2.5-flash",
                    "test_vision": False,
                },
            )
        self.assertEqual(bad.status_code, 400)
        self.assertIn("密钥无效", bad.json()["detail"])

    def test_gemini_and_openai_model_calls_thinking_usage_and_paper_cache(self):
        _, job_id, photo_id = self.seed_job()
        self.assertEqual(
            self.admin.put(
                "/api/admin/api-config",
                json={
                    "provider": "gemini",
                    "base_url": "https://generativelanguage.googleapis.com/v1beta",
                    "api_key": "AIzaGeminiLiveKey99",
                    "model": "gemini-2.5-flash",
                    "grading_thinking": "medium",
                    "paper_thinking": "high",
                    "feedback_thinking": "off",
                    "price_currency": "USD",
                    "price_input_miss": 0.30,
                    "price_input_hit": 0.075,
                    "price_output": 2.50,
                },
            ).status_code,
            200,
        )

        # Paper cache key tracks provider, model, and paper_thinking changes.
        img = jpeg()
        key_a = papers.page_cache_key({"grade": "五年级"}, img)
        self.admin.put(
            "/api/admin/api-config",
            json={
                "provider": "gemini",
                "model": "gemini-2.5-flash",
                "grading_thinking": "medium",
                "paper_thinking": "low",
                "feedback_thinking": "off",
                "price_currency": "USD",
                "price_input_miss": 0.30,
                "price_input_hit": 0.075,
                "price_output": 2.50,
            },
        )
        key_b = papers.page_cache_key({"grade": "五年级"}, img)
        self.assertNotEqual(key_a, key_b)

        # Restore high for paper_thinking and verify Gemini native call for grading, paper_question, feedback.
        gemini_payload = {
            "responseId": "gem-resp-1",
            "modelVersion": "gemini-2.5-flash-001",
            "candidates": [
                {
                    "finishReason": "STOP",
                    "content": {
                        "parts": [
                            {"thought": True, "text": "let me verify"},
                            {"text": '```json\n{"ok": "yes"}\n```'},
                        ]
                    },
                }
            ],
            "usageMetadata": {
                "promptTokenCount": 1000,
                "cachedContentTokenCount": 400,
                "candidatesTokenCount": 200,
                "thoughtsTokenCount": 100,
            },
        }
        with patch("app.httpx.Client") as client_cls:
            post = client_cls.return_value.__enter__.return_value.post
            post.return_value = app.httpx.Response(200, json=gemini_payload)
            out = app.model_call(job_id, "grading", "批改测试", [img], photo_id=photo_id)
            self.assertEqual(out, {"ok": "yes"})
            req_url = post.call_args.args[0]
            req_headers = post.call_args.kwargs["headers"]
            req_json = post.call_args.kwargs["json"]
            self.assertEqual(req_url, "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent")
            self.assertEqual(req_headers["x-goog-api-key"], "AIzaGeminiLiveKey99")
            self.assertEqual(req_json["generationConfig"]["thinkingConfig"], {"thinkingBudget": 8192})
            self.assertEqual(req_json["contents"][0]["parts"][1]["inlineData"]["mimeType"], "image/jpeg")

            # Feedback uses feedback_thinking="off" -> thinkingBudget: 0 on 2.5 flash.
            app.model_call(job_id, "feedback", "评语测试")
            self.assertEqual(post.call_args.kwargs["json"]["generationConfig"]["thinkingConfig"], {"thinkingBudget": 0})

            # Check MAX_TOKENS truncation error.
            truncated = json.loads(json.dumps(gemini_payload))
            truncated["candidates"][0]["finishReason"] = "MAX_TOKENS"
            post.return_value = app.httpx.Response(200, json=truncated)
            with self.assertRaisesRegex(app.ModelOutputError, "截断"):
                app.model_call(job_id, "grading", "截断测试", [img], photo_id=photo_id)

            # Check SAFETY block.
            blocked = json.loads(json.dumps(gemini_payload))
            blocked["candidates"][0]["finishReason"] = "SAFETY"
            post.return_value = app.httpx.Response(200, json=blocked)
            with self.assertRaisesRegex(app.ModelOutputError, "安全策略"):
                app.model_call(job_id, "grading", "安全测试", [img], photo_id=photo_id)

        # Verify recorded usage and USD pricing.
        calls = app.fetch_job(job_id)["calls"]
        self.assertEqual(calls[0]["model"], "gemini-2.5-flash-001")
        self.assertEqual(calls[0]["input_tokens"], 1000)
        self.assertEqual(calls[0]["output_tokens"], 300)  # 200 + 100 thoughts
        self.assertEqual(calls[0]["usage"]["completion_tokens_details"]["reasoning_tokens"], 100)
        self.assertEqual(calls[0]["pricing"]["currency"], "USD")
        expected_usd = (400 * 0.075 + 600 * 0.30 + 300 * 2.50) / 1_000_000
        self.assertAlmostEqual(calls[0]["pricing"]["min"], expected_usd)
        self.assertAlmostEqual(calls[0]["pricing"]["max"], expected_usd)

        # Gemini 3 / Gemini 4 thinkingLevel mapping + OpenAI-compatible protocol.
        self.assertEqual(
            llm_provider._gemini_thinking_config("gemini-3-flash-preview", "off"),
            {"thinkingConfig": {"thinkingLevel": "minimal"}},
        )
        self.assertEqual(
            llm_provider._gemini_thinking_config("gemini-4-hydrogen", "off"),
            {"thinkingConfig": {"thinkingLevel": "low"}},
        )
        self.assertEqual(
            llm_provider._gemini_thinking_config("gemini-2.5-pro", "off"),
            {"thinkingConfig": {"thinkingBudget": 128}},
        )

        self.assertEqual(
            self.admin.put(
                "/api/admin/api-config",
                json={
                    "provider": "openai",
                    "base_url": "https://generativelanguage.googleapis.com/v1beta/openai",
                    "api_key": "AIzaOpenAICompat88",
                    "model": "gemini-3-flash-preview",
                    "grading_thinking": "low",
                    "paper_thinking": "high",
                    "feedback_thinking": "off",
                    "price_currency": "USD",
                },
            ).status_code,
            200,
        )
        with patch("app.httpx.Client") as client_cls:
            post = client_cls.return_value.__enter__.return_value.post
            post.return_value = app.httpx.Response(
                200,
                json={
                    "id": "oa-1",
                    "model": "gemini-3-flash-preview",
                    "choices": [{"finish_reason": "stop", "message": {"content": '{"ok":1}'}}],
                    "usage": {"prompt_tokens": 50, "completion_tokens": 10},
                },
            )
            self.assertEqual(app.model_call(job_id, "grading", "OpenAI 测试", [img], photo_id=photo_id), {"ok": 1})
            sent = post.call_args.kwargs["json"]
            self.assertNotIn("thinking", sent)
            self.assertEqual(sent["reasoning_effort"], "low")
            self.assertNotIn("detail", sent["messages"][0]["content"][1]["image_url"])

        # Built-in Gemini USD reference pricing when custom prices are unset.
        ref_flash = app.price_usage(
            "gemini-2.5-flash",
            {"prompt_tokens": 1_000_000, "prompt_cache_hit_tokens": 200_000, "completion_tokens": 100_000},
            cfg={"provider": "gemini", "base_url": "https://generativelanguage.googleapis.com/v1beta"},
        )
        self.assertEqual(ref_flash["currency"], "USD")
        self.assertAlmostEqual(ref_flash["min"], 200_000 / 1_000_000 * 0.03 + 800_000 / 1_000_000 * 0.30 + 100_000 / 1_000_000 * 2.50)
        self.assertEqual(ref_flash["min"], ref_flash["max"])

        ref_lite = app.price_usage(
            "gemini-2.5-flash-lite-preview-09-2025",
            {"prompt_tokens": 1_000_000, "prompt_cache_hit_tokens": 0, "completion_tokens": 1_000_000},
            cfg={"provider": "openai", "base_url": "https://generativelanguage.googleapis.com/v1beta/openai"},
        )
        self.assertEqual(ref_lite["currency"], "USD")
        self.assertAlmostEqual(ref_lite["min"], 0.10 + 0.40)

        ref_3 = app.price_usage(
            "gemini-3-flash-preview",
            {"prompt_tokens": 1_000_000, "prompt_cache_hit_tokens": 0, "completion_tokens": 1_000_000},
            cfg={"provider": "gemini", "base_url": "https://generativelanguage.googleapis.com/v1beta"},
        )
        self.assertEqual(ref_3["currency"], "USD")
        self.assertAlmostEqual(ref_3["min"], 0.75 + 3.75)

        self.assertIsNone(
            app.price_usage(
                "gemini-2.5-flash",
                {"prompt_tokens": 1000, "completion_tokens": 100},
                cfg={"provider": "openai", "base_url": "https://relay.example.com/v1"},
            )
        )

    def test_security_boundaries_zero_usage_and_null_details(self):
        _, job_id, photo_id = self.seed_job()

        # COOKIE_SECURE=true blocks localhost, non-canonical IPv4, CGNAT, private/loopback/reserved & DNS-resolved internal IPs.
        with patch.dict(os.environ, {"COOKIE_SECURE": "true"}):
            for blocked in (
                "https://127.0.0.1:8443/v1",
                "https://localhost:8443/v1",
                "https://sub.localhost/v1",
                "https://127.1/v1",
                "https://2130706433/v1",
                "https://0x7f000001/v1",
                "https://[::1]/v1",
                "https://[::ffff:127.0.0.1]/v1",
                "https://100.64.0.1/v1",
                "https://10.0.0.8/v1",
                "https://192.168.1.1/v1",
                "https://svc.local/v1",
                "https://meta.internal/v1",
            ):
                r = self.admin.put(
                    "/api/admin/api-config",
                    json={"provider": "openai", "base_url": blocked, "model": "gpt-4o", "api_key": "sk-test-123456"},
                )
                self.assertEqual(r.status_code, 422, blocked)
            with patch("llm_provider.socket.getaddrinfo", return_value=[(2, 1, 6, "", ("169.254.169.254", 0))]):
                r_dns = self.admin.put(
                    "/api/admin/api-config",
                    json={"provider": "openai", "base_url": "https://rebind.example.org/v1", "model": "gpt-4o", "api_key": "sk-test-123456"},
                )
                self.assertEqual(r_dns.status_code, 422)
        # Even when COOKIE_SECURE=false, non-loopback RFC1918 & CGNAT ranges stay blocked while localhost HTTP stays allowed.
        for blocked_dev in ("https://10.0.0.1/v1", "https://192.168.1.1/v1", "https://100.64.0.1/v1"):
            r = self.admin.put(
                "/api/admin/api-config",
                json={"provider": "openai", "base_url": blocked_dev, "model": "gpt-4o", "api_key": "sk-test-123456"},
            )
            self.assertEqual(r.status_code, 422, blocked_dev)
        with patch("llm_provider.socket.getaddrinfo", return_value=[(2, 1, 6, "", ("172.18.0.2", 0))]):
            with self.assertRaisesRegex(ValueError, "不允许"):
                llm_provider.fetch_models("openai", "https://docker-web.example.org/v1", "sk-test")

        # Save initial Gemini config with official endpoint.
        self.assertEqual(
            self.admin.put(
                "/api/admin/api-config",
                json={
                    "provider": "gemini",
                    "base_url": "https://generativelanguage.googleapis.com/v1beta",
                    "api_key": "AIzaBoundarySecret1234",
                    "model": "gemini-2.5-flash",
                },
            ).status_code,
            200,
        )

        # Changing hostname while keeping/using saved key must be rejected (prevents secret exfiltration).
        for route_path, payload in (
            ("/api/admin/api-config/models", {"provider": "gemini", "base_url": "https://attacker.example.com/v1beta", "use_saved_key": True}),
            ("/api/admin/api-config/test", {"provider": "gemini", "base_url": "https://attacker.example.com/v1beta", "model": "gemini-2.5-flash", "use_saved_key": True}),
            ("/api/admin/api-config", {"provider": "gemini", "base_url": "https://attacker.example.com/v1beta", "model": "gemini-2.5-flash", "keep_existing_key": True}),
        ):
            method = self.admin.put if route_path.endswith("/api-config") else self.admin.post
            res = method(route_path, json=payload)
            self.assertEqual(res.status_code, 422, (route_path, res.text))

        # Same host with different path still permits use_saved_key.
        with patch("app.httpx.Client") as client_cls:
            client = client_cls.return_value.__enter__.return_value
            client.get.return_value = app.httpx.Response(
                200,
                json={"models": [{"name": "models/gemini-2.5-flash", "supportedGenerationMethods": ["generateContent"]}]},
            )
            res = self.admin.post(
                "/api/admin/api-config/models",
                json={"provider": "gemini", "base_url": "https://generativelanguage.googleapis.com/v1beta", "use_saved_key": True},
            )
            self.assertEqual(res.status_code, 200)

        # Connection test caps thinking at low / 4096 tokens and turns truncated test output into 502.
        with patch("app.httpx.Client") as client_cls:
            post = client_cls.return_value.__enter__.return_value.post
            post.return_value = app.httpx.Response(
                200,
                json={
                    "candidates": [{"finishReason": "MAX_TOKENS", "content": {"parts": [{"text": '{"ok":'}]}}],
                    "usageMetadata": {"promptTokenCount": 200, "thoughtsTokenCount": 4000},
                },
            )
            trunc = self.admin.post(
                "/api/admin/api-config/test",
                json={"provider": "gemini", "model": "gemini-2.5-flash", "grading_thinking": "high", "use_saved_key": True},
            )
            self.assertEqual(trunc.status_code, 502)
            self.assertIn("截断", trunc.json()["detail"])
            sent = post.call_args.kwargs["json"]
            self.assertEqual(sent["generationConfig"]["maxOutputTokens"], 4096)
            self.assertEqual(sent["generationConfig"]["thinkingConfig"], {"thinkingBudget": 1024})

        # Gemini zero-omission in usageMetadata: cache miss + MAX_TOKENS with zero candidate tokens.
        with patch("app.httpx.Client") as client_cls:
            post = client_cls.return_value.__enter__.return_value.post
            post.return_value = app.httpx.Response(
                200,
                json={
                    "modelVersion": "gemini-2.5-flash",
                    "candidates": [{"finishReason": "STOP", "content": {"parts": [{"text": '{"ok":1}'}]}}],
                    "usageMetadata": {"promptTokenCount": 1000, "candidatesTokenCount": 100},
                },
            )
            self.assertEqual(app.model_call(job_id, "grading", "零缓存测试", [b"img"], photo_id=photo_id), {"ok": 1})

            post.return_value = app.httpx.Response(
                200,
                json={
                    "modelVersion": "gemini-2.5-flash",
                    "candidates": [{"finishReason": "MAX_TOKENS", "content": {"parts": []}}],
                    "usageMetadata": {"promptTokenCount": 500, "thoughtsTokenCount": 4096},
                },
            )
            with self.assertRaisesRegex(app.ModelOutputError, "截断"):
                app.model_call(job_id, "grading", "零正文截断测试", [b"img"], photo_id=photo_id)

            post.return_value = app.httpx.Response(
                200,
                json={
                    "candidates": [{"finishReason": "IMAGE_SAFETY", "content": {"parts": []}}],
                    "usageMetadata": {"promptTokenCount": 320, "thoughtsTokenCount": 40},
                },
            )
            with self.assertRaisesRegex(app.ModelOutputError, "安全策略"):
                app.model_call(job_id, "grading", "图片安全拦截", [b"img"], photo_id=photo_id)

        calls = app.fetch_job(job_id)["calls"]
        self.assertEqual(calls[0]["usage"]["prompt_cache_hit_tokens"], 0)
        self.assertEqual(calls[0]["pricing"]["min"], calls[0]["pricing"]["max"])
        self.assertNotIn("缓存用量缺失", calls[0]["pricing"]["note"])
        self.assertEqual(calls[1]["input_tokens"], 500)
        self.assertEqual(calls[1]["output_tokens"], 4096)
        # HTTP 200 safety-blocked response must still record billed tokens in calls ledger.
        self.assertEqual(calls[2]["input_tokens"], 320)
        self.assertEqual(calls[2]["output_tokens"], 40)

        # OpenAI compatible endpoint returning prompt_tokens_details=None must not fail with AttributeError.
        self.assertEqual(
            self.admin.put(
                "/api/admin/api-config",
                json={
                    "provider": "openai",
                    "base_url": "https://relay.example.com/v1",
                    "api_key": "sk-relay-secret-1234",
                    "model": "qwen-vl-max",
                },
            ).status_code,
            200,
        )
        with patch("app.httpx.Client") as client_cls:
            post = client_cls.return_value.__enter__.return_value.post
            post.return_value = app.httpx.Response(
                200,
                json={
                    "id": "vllm-1",
                    "model": "qwen-vl-max",
                    "choices": [{"finish_reason": "stop", "message": {"content": '{"ok":2}'}}],
                    "usage": {"prompt_tokens": 80, "completion_tokens": 20, "prompt_tokens_details": None},
                },
            )
            self.assertEqual(app.model_call(job_id, "grading", "兼容空详情", [b"img"], photo_id=photo_id), {"ok": 2})
            post.return_value = app.httpx.Response(
                200,
                json={
                    "id": "vllm-blocked",
                    "model": "qwen-vl-max",
                    "choices": [{"finish_reason": "content_filter", "message": {"content": None}}],
                    "usage": {"prompt_tokens": 90, "completion_tokens": 5},
                },
            )
            with self.assertRaisesRegex(app.ModelOutputError, "安全策略"):
                app.model_call(job_id, "grading", "OpenAI安全拦截", [b"img"], photo_id=photo_id)
        all_calls = app.fetch_job(job_id)["calls"]
        self.assertEqual(len(all_calls), 5)
        self.assertEqual((all_calls[4]["input_tokens"], all_calls[4]["output_tokens"]), (90, 5))

        # LaTeX control-character restoration must work even when followed directly by digits.
        restored = llm_provider.parse_json_content(r'{"expr":"2\times3","neq":"a\neq0","leq":"x\nleq5","frac":"\tfrac12"}')
        self.assertEqual(restored["expr"], r"2\times3")
        self.assertEqual(restored["neq"], r"a\neq0")
        self.assertEqual(restored["leq"], r"x\nleq5")
        self.assertEqual(restored["frac"], r"\tfrac12")

        # Connection test must respect auto/off instead of forcing reasoning_effort='low'.
        with patch("app.httpx.Client") as client_cls:
            post = client_cls.return_value.__enter__.return_value.post
            post.return_value = app.httpx.Response(
                200,
                json={
                    "model": "qwen-vl-max",
                    "choices": [{"finish_reason": "stop", "message": {"content": '{"ok":true,"status":"ready"}'}}],
                    "usage": {"prompt_tokens": 10, "completion_tokens": 10},
                },
            )
            res_auto = self.admin.post(
                "/api/admin/api-config/test",
                json={
                    "provider": "openai",
                    "base_url": "https://relay.example.com/v1",
                    "model": "qwen-vl-max",
                    "grading_thinking": "auto",
                    "use_saved_key": True,
                },
            )
            self.assertEqual(res_auto.status_code, 200, res_auto.text)
            self.assertNotIn("reasoning_effort", post.call_args.kwargs["json"])

            res_off = self.admin.post(
                "/api/admin/api-config/test",
                json={
                    "provider": "deepseek",
                    "api_key": "sk-deepseek-test-key",
                    "model": "deepseek-chat",
                    "grading_thinking": "off",
                },
            )
            self.assertEqual(res_off.status_code, 200, res_off.text)
            ds_sent = post.call_args.kwargs["json"]
            self.assertEqual(ds_sent.get("thinking"), {"type": "disabled"})
            self.assertNotIn("reasoning_effort", ds_sent)


if __name__ == "__main__":
    unittest.main()
