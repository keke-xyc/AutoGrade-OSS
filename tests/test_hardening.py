import json
import os
import shutil
import tempfile
import threading
import time
import unittest
import uuid
from pathlib import Path
from unittest import mock

from fastapi.testclient import TestClient
from PIL import Image

import app
import llm_provider


class HardeningTests(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="autograde-hardening-"))
        self.orig_data = app.DATA
        self.orig_db = app.DB
        app.DATA = self.tmp
        app.DB = self.tmp / "homework.sqlite3"
        with app.login_lock:
            app.login_attempts.clear()

        self.env_patch = mock.patch.dict(
            os.environ,
            {"ADMIN_PASSWORD_HASH": "", "DEEPSEEK_API_KEY": "", "GEMINI_API_KEY": ""},
        )
        self.env_patch.start()
        self.client_ctx = TestClient(app.app)
        self.client = self.client_ctx.__enter__()

        now = time.time()
        self.admin_id = uuid.uuid4().hex
        self.teacher_id = uuid.uuid4().hex
        self.teacher2_id = uuid.uuid4().hex
        admin_hash = app.hash_password("AdminPass123!")
        teacher_hash = app.hash_password("TeacherPass123!")
        with app.db() as c:
            c.execute("BEGIN IMMEDIATE")
            c.execute(
                "INSERT INTO users(id,username,display_name,password_hash,is_admin,enabled,must_change_password,created) VALUES(?,?,?,?,1,1,0,?)",
                (self.admin_id, "admin", "管理员", admin_hash, now),
            )
            c.execute(
                "INSERT INTO users(id,username,display_name,password_hash,is_admin,enabled,must_change_password,created) VALUES(?,?,?,?,0,1,0,?)",
                (self.teacher_id, "teacher_a", "张老师", teacher_hash, now + 1),
            )
            c.execute(
                "INSERT INTO users(id,username,display_name,password_hash,is_admin,enabled,must_change_password,created) VALUES(?,?,?,?,0,1,0,?)",
                (self.teacher2_id, "teacher_b", "李老师", teacher_hash, now + 2),
            )

    def tearDown(self):
        try:
            self.client_ctx.__exit__(None, None, None)
        finally:
            self.env_patch.stop()
            app.DATA = self.orig_data
            app.DB = self.orig_db
            with app.login_lock:
                app.login_attempts.clear()
            shutil.rmtree(self.tmp, ignore_errors=True)

    def _login(self, username: str, password: str, user_id: str) -> dict[str, str]:
        res = self.client.post(
            "/api/login",
            json={"username": username, "password": password},
            headers={"Origin": "http://testserver"},
        )
        self.assertEqual(res.status_code, 200, res.text)
        csrf = res.json()["csrf"]
        return {
            "Origin": "http://testserver",
            "X-CSRF-Token": csrf,
            "X-User-ID": user_id,
        }

    def _seed_review_job_with_photo(self, user_id: str) -> tuple[str, str]:
        student_id = uuid.uuid4().hex
        job_id = uuid.uuid4().hex
        photo_id = uuid.uuid4().hex
        photo_dir = self.tmp / "photos" / job_id
        photo_dir.mkdir(parents=True, exist_ok=True)
        full_path = photo_dir / f"{photo_id}_full.jpg"
        thumb_path = photo_dir / f"{photo_id}_thumb.jpg"
        Image.new("RGB", (64, 64), "white").save(full_path, "JPEG")
        Image.new("RGB", (32, 32), "white").save(thumb_path, "JPEG")
        now = time.time()
        result_payload = {
            "questions": [
                {
                    "id": "q1",
                    "page": 1,
                    "number": "1",
                    "question": "1+1=?",
                    "student_answer": "2",
                    "expected_answer": "2",
                    "status": "correct",
                    "explanation": "正确",
                    "knowledge_point": "加法",
                    "bbox": None,
                    "bbox_source": "teacher",
                    "anchor_ids": [],
                    "source_match": "not_provided",
                    "reviewed": True,
                }
            ],
            "observations": [],
            "warnings": [],
            "image_notes": [],
            "warning_states": {},
            "note_links": {},
            "notes_pending": False,
        }
        with app.db() as c:
            c.execute("BEGIN IMMEDIATE")
            c.execute(
                "INSERT INTO students(id,name,grade,created,owner_id) VALUES(?,?,?,?,?)",
                (student_id, "小明", "三年级", now, user_id),
            )
            c.execute(
                "INSERT INTO jobs(id,submit_key,user_id,student_id,day,reference,status,result,revision,created,updated) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
                (
                    job_id,
                    uuid.uuid4().hex,
                    user_id,
                    student_id,
                    "2026-11-20",
                    "",
                    "review",
                    json.dumps(result_payload, ensure_ascii=False),
                    1,
                    now,
                    now,
                ),
            )
            c.execute(
                "INSERT INTO photos(id,job_id,page,name,original,full,thumb) VALUES(?,?,?,?,?,?,?)",
                (photo_id, job_id, 1, "p1.jpg", str(full_path), str(full_path), str(thumb_path)),
            )
        return job_id, photo_id

    def test_security_and_cache_headers(self):
        root_res = self.client.get("/")
        self.assertEqual(root_res.status_code, 200)
        self.assertEqual(root_res.headers.get("cross-origin-opener-policy"), "same-origin")
        self.assertEqual(root_res.headers.get("cross-origin-resource-policy"), "same-origin")
        self.assertIn("camera=()", root_res.headers.get("permissions-policy", ""))
        csp = root_res.headers.get("content-security-policy", "")
        self.assertIn("object-src 'none'", csp)
        self.assertIn("base-uri 'none'", csp)
        self.assertEqual(root_res.headers.get("cache-control"), "no-cache")

        app_js_res = self.client.get("/static/app.js")
        self.assertEqual(app_js_res.status_code, 200)
        self.assertEqual(app_js_res.headers.get("cache-control"), "no-cache")

        vendor_res = self.client.get("/static/vendor/katex/katex.min.js")
        self.assertEqual(vendor_res.status_code, 200)
        self.assertEqual(vendor_res.headers.get("cache-control"), "public, max-age=31536000, immutable")

        headers = self._login("admin", "AdminPass123!", self.admin_id)
        me_res = self.client.get("/api/me", headers=headers)
        self.assertEqual(me_res.status_code, 200)
        self.assertEqual(me_res.headers.get("cross-origin-opener-policy"), "same-origin")
        self.assertEqual(me_res.headers.get("cross-origin-resource-policy"), "same-origin")
        self.assertEqual(me_res.headers.get("cache-control"), "no-store")
        self.assertIn("Sec-Fetch-Site", me_res.headers.get("vary", ""))

    def test_fetch_metadata_on_api_and_images(self):
        headers = self._login("admin", "AdminPass123!", self.admin_id)
        _, photo_id = self._seed_review_job_with_photo(self.admin_id)

        blocked_api = self.client.get("/api/me", headers={**headers, "Sec-Fetch-Site": "cross-site"})
        self.assertEqual(blocked_api.status_code, 403)

        allowed_api = self.client.get("/api/me", headers={**headers, "Sec-Fetch-Site": "same-origin"})
        self.assertEqual(allowed_api.status_code, 200)

        blocked_img = self.client.get(f"/images/{photo_id}", headers={"Sec-Fetch-Site": "cross-site"})
        self.assertEqual(blocked_img.status_code, 403)

        allowed_img = self.client.get(f"/images/{photo_id}", headers={"Sec-Fetch-Site": "same-origin"})
        self.assertEqual(allowed_img.status_code, 200)
        self.assertEqual(allowed_img.headers.get("cache-control"), "no-store")
        self.assertIn("Sec-Fetch-Site", allowed_img.headers.get("vary", ""))

    def test_logout_and_logout_all_clear_site_data(self):
        for endpoint in ("/api/logout", "/api/logout-all"):
            headers = self._login("admin", "AdminPass123!", self.admin_id)
            res = self.client.post(endpoint, headers=headers)
            self.assertEqual(res.status_code, 200, res.text)
            clear_header = res.headers.get("clear-site-data", "")
            self.assertEqual(clear_header, '"cookies", "cache"')
            self.assertNotIn("storage", clear_header)
            set_cookie = res.headers.get("set-cookie", "")
            self.assertIn("autograde_session=", set_cookie)
            me_after = self.client.get("/api/me")
            self.assertEqual(me_after.status_code, 401)

    def test_crop_value_error_detail_passthrough(self):
        headers = self._login("teacher_a", "TeacherPass123!", self.teacher_id)
        job_id, photo_id = self._seed_review_job_with_photo(self.teacher_id)
        payload = {
            "revision": 1,
            "question_index": 0,
            "photo_id": photo_id,
            "x": 0.1,
            "y": 0.1,
            "width": 0.5,
            "height": 0.5,
        }
        unconfigured = self.client.post(f"/api/jobs/{job_id}/crop", json=payload, headers=headers)
        self.assertEqual(unconfigured.status_code, 503)

        with mock.patch.object(llm_provider, "is_api_configured", return_value=True), mock.patch.object(
            app, "model_call", side_effect=ValueError("自定义裁剪提示")
        ):
            res = self.client.post(f"/api/jobs/{job_id}/crop", json=payload, headers=headers)
        self.assertEqual(res.status_code, 502)
        self.assertIn("自定义裁剪提示", res.json()["detail"])

        detail = self.client.get(f"/api/jobs/{job_id}", headers=headers)
        self.assertEqual(detail.status_code, 200)
        self.assertEqual(detail.json()["status"], "review")

    def test_all_usage_single_query_aggregation(self):
        headers = self._login("admin", "AdminPass123!", self.admin_id)
        now = time.time()
        with app.db() as c:
            c.execute("BEGIN IMMEDIATE")
            c.execute(
                "INSERT INTO calls(job_id,user_id,kind,model,seconds,input_tokens,output_tokens,created,pricing_json) VALUES(?,?,?,?,?,?,?,?,?)",
                (None, self.admin_id, "grade", "test-model", 0.5, 100, 50, now, json.dumps({"currency": "CNY", "min": 0.01, "max": 0.02})),
            )
            c.execute(
                "INSERT INTO calls(job_id,user_id,kind,model,seconds,input_tokens,output_tokens,created,pricing_json) VALUES(?,?,?,?,?,?,?,?,?)",
                (None, self.teacher_id, "grade", "test-model", 0.7, 200, 80, now, json.dumps({"currency": "CNY", "min": 0.03, "max": 0.04})),
            )
            c.execute(
                "INSERT INTO calls(job_id,user_id,kind,model,seconds,input_tokens,output_tokens,created,pricing_json) VALUES(?,?,?,?,?,?,?,?,?)",
                (None, self.teacher_id, "crop", "test-model", 0.3, 40, 20, now, None),
            )

        res = self.client.get("/api/admin/usage", headers=headers)
        self.assertEqual(res.status_code, 200, res.text)
        by_name = {entry["username"]: entry for entry in res.json()}
        self.assertEqual(set(by_name), {"admin", "teacher_a", "teacher_b"})
        self.assertEqual(by_name["admin"]["calls"], 1)
        self.assertEqual(by_name["admin"]["input_tokens"], 100)
        self.assertAlmostEqual(by_name["admin"]["costs"]["CNY"]["min"], 0.01)

        self.assertEqual(by_name["teacher_a"]["calls"], 2)
        self.assertEqual(by_name["teacher_a"]["input_tokens"], 240)
        self.assertEqual(by_name["teacher_a"]["output_tokens"], 100)
        self.assertEqual(by_name["teacher_a"]["unpriced_calls"], 1)
        self.assertAlmostEqual(by_name["teacher_a"]["costs"]["CNY"]["max"], 0.04)

        self.assertEqual(by_name["teacher_b"]["calls"], 0)
        self.assertEqual(by_name["teacher_b"]["costs"], {})
        self.assertEqual(by_name["teacher_b"]["unpriced_calls"], 0)

    def test_caddyfile_and_dockerfile_hardening(self):
        root = Path(__file__).resolve().parent.parent
        caddy = (root / "Caddyfile").read_text(encoding="utf-8")
        self.assertIn("encode", caddy)
        self.assertIn('Strict-Transport-Security "max-age=31536000"', caddy)

        dockerfile = (root / "Dockerfile").read_text(encoding="utf-8")
        self.assertIn("HEALTHCHECK", dockerfile)
        self.assertIn("/health", dockerfile)

        compose = (root / "compose.yaml").read_text(encoding="utf-8")
        self.assertIn("stop_grace_period: 210s", compose)
        self.assertIn("max-size:", compose)
        self.assertIn("condition: service_healthy", compose)

    def test_crop_failure_preserves_confirmed_status(self):
        headers = self._login("teacher_a", "TeacherPass123!", self.teacher_id)
        job_id, photo_id = self._seed_review_job_with_photo(self.teacher_id)
        with app.db() as c:
            c.execute("UPDATE jobs SET status='confirmed' WHERE id=?", (job_id,))
        with mock.patch.object(llm_provider, "is_api_configured", return_value=True), \
             mock.patch.object(app, "model_call", side_effect=ValueError("模拟裁剪失败")):
            res = self.client.post(
                f"/api/jobs/{job_id}/crop",
                json={"revision": 1, "question_index": 0, "photo_id": photo_id, "x": 0.1, "y": 0.1, "width": 0.5, "height": 0.5},
                headers=headers,
            )
        self.assertEqual(res.status_code, 502)
        job = self.client.get(f"/api/jobs/{job_id}", headers=headers).json()
        self.assertEqual(job["status"], "confirmed")

    def test_deleted_job_still_records_call_billing(self):
        job_id, photo_id = self._seed_review_job_with_photo(self.teacher_id)

        def delete_mid_flight(*args, **kwargs):
            with app.db() as c:
                c.execute("DELETE FROM jobs WHERE id=?", (job_id,))
            return {
                "raw_text": '{"ok":1}',
                "actual_model": "gemini-2.5-flash",
                "usage": {"prompt_tokens": 123, "completion_tokens": 45},
                "response_id": "resp-deleted-job",
                "truncated": False,
            }

        with mock.patch.dict(os.environ, {"DEEPSEEK_API_KEY": "sk-test-123456"}), \
             mock.patch.object(llm_provider, "invoke_llm", side_effect=delete_mid_flight):
            with self.assertRaisesRegex(ValueError, "作业已删除"):
                app.model_call(job_id, "math_diagram", "test", photo_id=photo_id)

        with app.db() as c:
            row = c.execute("SELECT job_id,user_id,kind,input_tokens,output_tokens FROM calls").fetchone()
        self.assertIsNotNone(row)
        self.assertIsNone(row["job_id"])
        self.assertEqual(row["user_id"], self.teacher_id)
        self.assertEqual((row["kind"], row["input_tokens"], row["output_tokens"]), ("math_diagram", 123, 45))

    def test_worker_prioritizes_feedback_queued(self):
        student_id = uuid.uuid4().hex
        grade_job_id = uuid.uuid4().hex
        fb_job_id = uuid.uuid4().hex
        now = time.time()
        order = []
        finished = threading.Event()

        def record(kind):
            def fn(job):
                order.append((kind, job["id"]))
                with app.db() as c:
                    c.execute("UPDATE jobs SET status='review' WHERE id=?", (job["id"],))
                if len(order) >= 2:
                    finished.set()
            return fn

        with mock.patch.object(app, "feedback_job", side_effect=record("feedback")), \
             mock.patch.object(app, "grade_job", side_effect=record("grade")):
            with app.db() as c:
                c.execute("BEGIN IMMEDIATE")
                c.execute("INSERT INTO students(id,name,grade,created,owner_id) VALUES(?,?,?,?,?)", (student_id, "小明", "五年级", now, self.teacher_id))
                c.execute("INSERT INTO jobs(id,submit_key,user_id,student_id,day,status,created,updated) VALUES(?,?,?,?,?,'queued',?,?)",
                          (grade_job_id, uuid.uuid4().hex, self.teacher_id, student_id, "2026-11-27", now - 20, now - 20))
                c.execute("INSERT INTO jobs(id,submit_key,user_id,student_id,day,status,created,updated) VALUES(?,?,?,?,?,'feedback_queued',?,?)",
                          (fb_job_id, uuid.uuid4().hex, self.teacher_id, student_id, "2026-11-27", now - 5, now - 5))
            app.notify_worker()
            self.assertTrue(finished.wait(6.0), f"worker did not process both jobs in time: {order}")
        self.assertEqual(order, [("feedback", fb_job_id), ("grade", grade_job_id)])

    def test_login_rate_limit_isolated_per_client_and_success_refunds_ip(self):
        client_a = TestClient(app.app, client=("198.51.100.1", 50001))
        client_b = TestClient(app.app, client=("198.51.100.2", 50002))
        client_c = TestClient(app.app, client=("198.51.100.3", 50003))
        self.addCleanup(client_a.close)
        self.addCleanup(client_b.close)
        self.addCleanup(client_c.close)

        for _ in range(10):
            self.assertEqual(client_a.post("/api/login", json={"username": "teacher_a", "password": "wrong"}).status_code, 401)
        self.assertEqual(client_a.post("/api/login", json={"username": "teacher_a", "password": "TeacherPass123!"}).status_code, 429)

        # Another IP logging in legitimately as teacher_a must not be locked out by client_a's failures.
        self.assertEqual(client_b.post("/api/login", json={"username": "teacher_a", "password": "TeacherPass123!"}).status_code, 200)

        # 105 successful logins from the same office IP must not trigger the 100/10min IP failure limit.
        with mock.patch.object(app, "check_password", return_value=True):
            for _ in range(105):
                self.assertEqual(client_c.post("/api/login", json={"username": "teacher_b", "password": "ok"}).status_code, 200)

    def test_static_versioning_etag_and_app_version_header(self):
        root_res = self.client.get("/")
        self.assertEqual(root_res.status_code, 200)
        etag = root_res.headers.get("etag")
        self.assertTrue(etag)
        self.assertIn('meta name="app-version"', root_res.text)
        self.assertIn('meta name="mathlive-src"', root_res.text)
        app_js_ver = app._STATIC_HASHES["/static/app.js"]
        self.assertIn(f'/static/app.js?v={app_js_ver}', root_res.text)

        not_modified = self.client.get("/", headers={"If-None-Match": etag})
        self.assertEqual(not_modified.status_code, 304)

        versioned_js = self.client.get(f"/static/app.js?v={app_js_ver}")
        self.assertEqual(versioned_js.status_code, 200)
        self.assertEqual(versioned_js.headers.get("cache-control"), "public, max-age=31536000, immutable")

        stale_js = self.client.get("/static/app.js?v=stale00000")
        self.assertEqual(stale_js.status_code, 200)
        self.assertEqual(stale_js.headers.get("cache-control"), "no-cache")

        headers = self._login("admin", "AdminPass123!", self.admin_id)
        me_res = self.client.get("/api/me", headers=headers)
        self.assertEqual(me_res.headers.get("x-app-version"), app._APP_VERSION)
        self.assertEqual(me_res.json().get("app_version"), app._APP_VERSION)

    def test_cancelled_sync_endpoints_and_cropping_recovery(self):
        import asyncio
        headers = self._login("teacher_a", "TeacherPass123!", self.teacher_id)
        job_id, photo_id = self._seed_review_job_with_photo(self.teacher_id)

        # locate_page returns 503 when API is unconfigured (never leaves job stuck).
        unconfigured = self.client.post(f"/api/jobs/{job_id}/locate", json={"revision": 1, "photo_id": photo_id}, headers=headers)
        self.assertEqual(unconfigured.status_code, 503)

        # Simulated asyncio.CancelledError during judge_text rolls back job status out of BUSY.
        with app.db() as c:
            row = c.execute("SELECT * FROM users WHERE id=?", (self.teacher_id,)).fetchone()
        auth = {"user_id": row["id"], "username": row["username"], "display_name": row["display_name"], "is_admin": row["is_admin"], "must_change_password": 0}
        with mock.patch.object(llm_provider, "is_api_configured", return_value=True), \
             mock.patch.object(app, "model_call", side_effect=asyncio.CancelledError()):
            with self.assertRaises(asyncio.CancelledError):
                asyncio.run(app.judge_text(job_id, app.TextJudgment(revision=1, question_index=0), auth=auth))
        detail = self.client.get(f"/api/jobs/{job_id}", headers=headers)
        self.assertEqual(detail.json()["status"], "review")

        # recover_interrupted_jobs restores cropping back to location_previous_status instead of failed.
        with app.db() as c:
            c.execute("UPDATE jobs SET status='cropping', location_previous_status='confirmed' WHERE id=?", (job_id,))
        app.recover_interrupted_jobs()
        with app.db() as c:
            status = c.execute("SELECT status, location_previous_status FROM jobs WHERE id=?", (job_id,)).fetchone()
        self.assertEqual(status["status"], "confirmed")
        self.assertIsNone(status["location_previous_status"])

    def test_latex_json_repair_and_transient_retry_boundaries(self):
        # Single-backslash LaTeX escapes and silently corrupted control characters are faithfully restored.
        raw = 'Here is JSON:\n```json\n' + r'{"q":"已知 \(\frac{1}{2}\times 3\div 4 \neq \beta \right) \text{米}\)","ok":true}' + '\n```'
        parsed = llm_provider.parse_json_content(raw)
        self.assertEqual(parsed["q"], r"已知 \(\frac{1}{2}\times 3\div 4 \neq \beta \right) \text{米}\)")
        # Already-valid escaped JSON with genuine newline is preserved cleanly.
        valid = json.dumps({"note": "第一行\n第二行", "expr": r"\frac{3}{4}"}, ensure_ascii=False)
        self.assertEqual(llm_provider.parse_json_content(valid), {"note": "第一行\n第二行", "expr": r"\frac{3}{4}"})

        cfg = {
            "provider": "openai",
            "base_url": "https://api.example.com/v1",
            "api_key": "sk-test-retry",
            "model": "gpt-4o-mini",
            "grading_thinking": "low",
            "paper_thinking": "high",
            "feedback_thinking": "off",
        }
        ok_resp = app.httpx.Response(
            200,
            json={"id": "r-ok", "model": "gpt-4o-mini", "choices": [{"finish_reason": "stop", "message": {"content": '{"ok":1}'}}]},
        )

        # Transient 503 and ConnectError retry safely and succeed on the 3rd attempt.
        with mock.patch.object(llm_provider.time, "sleep") as sleep_mock, mock.patch("app.httpx.Client") as client_cls:
            post = client_cls.return_value.__enter__.return_value.post
            post.side_effect = [
                app.httpx.ConnectError("reset"),
                app.httpx.Response(503, text="overloaded"),
                ok_resp,
            ]
            out = llm_provider.invoke_llm(cfg, "feedback", "hi")
            self.assertEqual(out["raw_text"], '{"ok":1}')
            self.assertEqual(post.call_count, 3)
            self.assertEqual(sleep_mock.call_count, 2)

        # Quota-exhausted 429 and ReadTimeout must NEVER auto-retry (zero wasted latency or double-billing).
        with mock.patch.object(llm_provider.time, "sleep") as sleep_mock, mock.patch("app.httpx.Client") as client_cls:
            post = client_cls.return_value.__enter__.return_value.post
            post.return_value = app.httpx.Response(429, json={"error": {"message": "You exceeded your current quota"}})
            with self.assertRaisesRegex(ValueError, "余额或额度不足"):
                llm_provider.invoke_llm(cfg, "feedback", "hi")
            self.assertEqual(post.call_count, 1)
            sleep_mock.assert_not_called()

        with mock.patch.object(llm_provider.time, "sleep") as sleep_mock, mock.patch("app.httpx.Client") as client_cls:
            post = client_cls.return_value.__enter__.return_value.post
            post.side_effect = app.httpx.ReadTimeout("slow model")
            with self.assertRaises(app.httpx.ReadTimeout):
                llm_provider.invoke_llm(cfg, "feedback", "hi")
            self.assertEqual(post.call_count, 1)
            sleep_mock.assert_not_called()

        # OpenAI content_filter / refusal returns blocked_reason with usage so request_model records billed call before raising.
        with mock.patch("app.httpx.Client") as client_cls:
            post = client_cls.return_value.__enter__.return_value.post
            post.return_value = app.httpx.Response(
                200,
                json={"choices": [{"finish_reason": "content_filter", "message": {"content": ""}}], "usage": {"prompt_tokens": 12, "completion_tokens": 0}},
            )
            blocked_res = llm_provider.invoke_llm(cfg, "feedback", "hi")
            self.assertIn("安全策略", blocked_res["blocked_reason"])
            self.assertEqual(blocked_res["usage"]["prompt_tokens"], 12)

    def test_page_sanitizer_feedback_basis_strip_and_nonblocking_worker(self):
        # Harmless type/null/extra-field quirks are sanitized without crashing verify_draft or validate_grading.
        raw_page = {
            "extra_top": "ignored",
            "questions": [{
                "page": "1",
                "number": 1,
                "question": "2 + 3",
                "student_answer": 5,
                "expected_answer": 5,
                "status": "Correct",
                "explanation": None,
                "knowledge_point": "加法",
                "confidence": 0.99,
                "step_review": {"summary": "", "issues": []},
                "anchor_ids": [1, "bad"],
            }],
            "observations": ["第1页：工整", ""],
            "warnings": [],
            "image_notes": None,
        }
        sanitized = app._sanitize_page_grading(raw_page, page=1)
        verified = app.verify_draft(sanitized, page=1)
        validated = app.validate_grading(verified, 1)
        q = validated["questions"][0]
        self.assertEqual((q["number"], q["student_answer"], q["status"]), ("1", "5", "correct"))
        self.assertIsNone(q["step_review"])
        self.assertEqual(q["anchor_ids"], [1])

        # feedback_basis excludes internal positioning metadata (bbox, bbox_source, anchor_ids).
        q["bbox"] = {"x": 0.1, "y": 0.2, "width": 0.4, "height": 0.1}
        basis_q = app.feedback_basis(validated)["questions"][0]
        for hidden in ("bbox", "bbox_source", "anchor_ids", "step_review", "red_strokes"):
            self.assertNotIn(hidden, basis_q)

        # Non-blocking worker runs feedback_queued immediately even while a slow grade_job is active.
        student_id = uuid.uuid4().hex
        grade_id = uuid.uuid4().hex
        fb_id = uuid.uuid4().hex
        now = time.time()
        grade_started = threading.Event()
        release_grade = threading.Event()
        fb_done = threading.Event()

        def slow_grade(job):
            grade_started.set()
            release_grade.wait(5.0)
            with app.db() as c:
                c.execute("UPDATE jobs SET status='review' WHERE id=?", (job["id"],))

        def fast_feedback(job):
            with app.db() as c:
                c.execute("UPDATE jobs SET status='review' WHERE id=?", (job["id"],))
            fb_done.set()

        with mock.patch.object(app, "grade_job", side_effect=slow_grade), \
             mock.patch.object(app, "feedback_job", side_effect=fast_feedback):
            with app.db() as c:
                c.execute("BEGIN IMMEDIATE")
                c.execute("INSERT INTO students(id,name,grade,created,owner_id) VALUES(?,?,?,?,?)", (student_id, "小红", "四年级", now, self.teacher_id))
                c.execute("INSERT INTO jobs(id,submit_key,user_id,student_id,day,status,created,updated) VALUES(?,?,?,?,?,'queued',?,?)",
                          (grade_id, uuid.uuid4().hex, self.teacher_id, student_id, "2026-11-28", now - 10, now - 10))
            app.notify_worker()
            self.assertTrue(grade_started.wait(4.0), "slow grade_job did not start")
            with app.db() as c:
                c.execute("INSERT INTO jobs(id,submit_key,user_id,student_id,day,status,created,updated) VALUES(?,?,?,?,?,'feedback_queued',?,?)",
                          (fb_id, uuid.uuid4().hex, self.teacher_id, student_id, "2026-11-28", now, now))
            app.notify_worker()
            try:
                self.assertTrue(fb_done.wait(3.0), "feedback_queued was blocked behind active grade_job")
            finally:
                release_grade.set()

    def test_student_edit_and_zero_ai_analytics_isolation(self):
        teacher_headers = self._login("teacher_a", "TeacherPass123!", self.teacher_id)
        created = self.client.post("/api/students", json={"name": "小宇", "grade": "四年级"}, headers=teacher_headers)
        self.assertEqual(created.status_code, 200)
        stu_id = created.json()["id"]

        # Teacher can update student name & grade; blank input rejected with 422.
        updated = self.client.put(f"/api/students/{stu_id}", json={"name": "小宇（升级）", "grade": "五年级"}, headers=teacher_headers)
        self.assertEqual(updated.status_code, 200)
        self.assertEqual((updated.json()["name"], updated.json()["grade"]), ("小宇（升级）", "五年级"))
        self.assertEqual(self.client.put(f"/api/students/{stu_id}", json={"name": "   ", "grade": "五年级"}, headers=teacher_headers).status_code, 422)

        # Seed 2 confirmed jobs + 1 unconfirmed review job (unconfirmed must NOT pollute analytics).
        now = time.time()
        res_day1 = {
            "questions": [
                {"id": "q1", "page": 1, "number": "1", "question": "1/2+1/3", "student_answer": "5/6", "expected_answer": "5/6", "status": "correct", "explanation": "", "knowledge_point": "分数加法"},
                {"id": "q2", "page": 1, "number": "2", "question": "3/4÷1/2", "student_answer": "3/8", "expected_answer": "3/2", "status": "incorrect", "explanation": "未倒数", "knowledge_point": "分数除法"},
                {"id": "q3", "page": 1, "number": "3", "question": "看不清", "student_answer": "", "expected_answer": "", "status": "uncertain", "explanation": "", "knowledge_point": "分数除法"},
            ],
            "observations": [], "warnings": [], "image_notes": [], "warning_states": {}, "note_links": {},
        }
        res_day2 = {
            "questions": [
                {"id": "q4", "page": 1, "number": "1", "question": "2/3÷4/5", "student_answer": "8/15", "expected_answer": "5/6", "status": "incorrect", "explanation": "分子分母反了", "knowledge_point": "分数除法"},
                {"id": "q5", "page": 1, "number": "2", "question": "2x+4=10", "student_answer": "", "expected_answer": "x=3", "status": "blank", "explanation": "未作答", "knowledge_point": "解方程"},
                {"id": "q6", "page": 1, "number": "3", "question": "5+6", "student_answer": "11", "expected_answer": "11", "status": "correct", "explanation": "", "knowledge_point": "整数加法"},
            ],
            "observations": [], "warnings": [], "image_notes": [], "warning_states": {}, "note_links": {},
        }
        res_unconfirmed = {
            "questions": [
                {"id": "q7", "page": 1, "number": "1", "question": "未确认错题", "student_answer": "0", "expected_answer": "1", "status": "incorrect", "explanation": "不应计入", "knowledge_point": "未确认知识点"},
            ],
            "observations": [], "warnings": [], "image_notes": [], "warning_states": {}, "note_links": {},
        }
        with app.db() as c:
            c.execute("INSERT INTO jobs(id,submit_key,user_id,student_id,day,status,result,created,updated) VALUES(?,?,?,?,?,'confirmed',?,?,?)",
                      ("job-d1", uuid.uuid4().hex, self.teacher_id, stu_id, "2026-12-01", json.dumps(res_day1), now - 200, now - 200))
            c.execute("INSERT INTO jobs(id,submit_key,user_id,student_id,day,status,result,created,updated) VALUES(?,?,?,?,?,'confirmed',?,?,?)",
                      ("job-d2", uuid.uuid4().hex, self.teacher_id, stu_id, "2026-12-03", json.dumps(res_day2), now - 100, now - 100))
            c.execute("INSERT INTO jobs(id,submit_key,user_id,student_id,day,status,result,created,updated) VALUES(?,?,?,?,?,'review',?,?,?)",
                      ("job-rev", uuid.uuid4().hex, self.teacher_id, stu_id, "2026-12-04", json.dumps(res_unconfirmed), now - 10, now - 10))

        ana = self.client.get(f"/api/students/{stu_id}/analytics", headers=teacher_headers)
        self.assertEqual(ana.status_code, 200)
        data = ana.json()
        self.assertEqual(data["summary"]["confirmed_jobs"], 2)
        self.assertEqual(data["summary"]["pending_jobs"], 1)
        # 2 correct out of 5 graded (1 uncertain excluded from denominator -> 40.0%)
        self.assertEqual(data["summary"]["total_questions"], 6)
        self.assertEqual(data["summary"]["accuracy_pct"], 40.0)
        # Trend is chronological: 2026-12-01 then 2026-12-03
        self.assertEqual([t["day"] for t in data["trend"]], ["2026-12-01", "2026-12-03"])
        # Weak points sorted by wrong_count desc: 分数除法 (2) before 解方程 (1); unconfirmed excluded
        self.assertEqual([w["knowledge_point"] for w in data["weak_points"]], ["分数除法", "解方程"])
        self.assertEqual(len(data["mistakes"]), 3)
        self.assertTrue(all(m["knowledge_point"] != "未确认知识点" for m in data["mistakes"]))
        self.assertTrue(all(m.get("question_id") for m in data["mistakes"]), "mistakes must include question_id for direct review jump")

        # Cross-teacher isolation: admin cannot read/update teacher_a's student.
        other_client = TestClient(app.app)
        self.addCleanup(other_client.close)
        other_login = other_client.post("/api/login", json={"username": "admin", "password": "AdminPass123!"})
        other_headers = {"X-CSRF-Token": other_login.json()["csrf"], "X-User-ID": self.admin_id}
        self.assertEqual(other_client.put(f"/api/students/{stu_id}", json={"name": "窃改", "grade": "六年级"}, headers=other_headers).status_code, 404)
        self.assertEqual(other_client.get(f"/api/students/{stu_id}/analytics", headers=other_headers).status_code, 404)

    def test_chunked_json_cap_password_clear_site_data_distributed_throttle_and_backup_staging(self):
        import manage
        import zipfile

        # 1. Chunked non-upload JSON write exceeding MAX_JSON_REQUEST is rejected with 413 even without Content-Length.
        headers = self._login("teacher_a", "TeacherPass123!", self.teacher_id)
        with mock.patch.object(app, "MAX_JSON_REQUEST", 512):
            def oversized_chunks():
                yield b'{"name":"'
                yield b"a" * 600
                yield '","grade":"一年级"}'.encode("utf-8")

            res = self.client.post(
                "/api/students",
                content=oversized_chunks(),
                headers={**headers, "Content-Type": "application/json"},
            )
            self.assertEqual(res.status_code, 413)

        # 2. Password change clears cookies + cache via Clear-Site-Data header.
        pw_res = self.client.put(
            "/api/account/password",
            json={"old_password": "TeacherPass123!", "new_password": "NewTeacherPass456!"},
            headers=headers,
        )
        self.assertEqual(pw_res.status_code, 200)
        self.assertEqual(pw_res.headers.get("clear-site-data"), '"cookies", "cache"')

        # 3. Distributed brute-force across 50 distinct IPs triggers global per-account throttle on the 51st attempt.
        with mock.patch.object(app, "check_password", return_value=False):
            for i in range(50):
                c_ip = TestClient(app.app, client=(f"203.0.113.{i + 1}", 51000 + i))
                self.addCleanup(c_ip.close)
                self.assertEqual(c_ip.post("/api/login", json={"username": "teacher_b", "password": "bad"}).status_code, 401)
            c_51 = TestClient(app.app, client=("203.0.113.99", 51999))
            self.addCleanup(c_51.close)
            self.assertEqual(c_51.post("/api/login", json={"username": "teacher_b", "password": "bad"}).status_code, 429)

        # 4. manage.backup cleans up .partial on missing-photo failure, and manage.restore leaves DATA empty on invalid archive.
        job_id, photo_id = self._seed_review_job_with_photo(self.teacher_id)
        with app.db() as c:
            row = c.execute("SELECT full FROM photos WHERE id=?", (photo_id,)).fetchone()
        (app.DATA / row["full"]).unlink()
        bad_out = self.tmp / "broken-backup.zip"
        with self.assertRaises(SystemExit):
            manage.backup(bad_out)
        self.assertFalse(bad_out.exists())
        self.assertFalse(bad_out.with_suffix(".zip.partial").exists())

        corrupt_zip = self.tmp / "corrupt-restore.zip"
        with zipfile.ZipFile(corrupt_zip, "w") as z:
            z.writestr("homework.sqlite3", b"not-a-valid-sqlite-db")
        empty_target = self.tmp / "restore-empty-dir"
        empty_target.mkdir()
        orig_data, orig_db = app.DATA, app.DB
        try:
            app.DATA, app.DB = empty_target, empty_target / "homework.sqlite3"
            with self.assertRaises((SystemExit, app.sqlite3.DatabaseError)):
                manage.restore(corrupt_zip)
            self.assertEqual(list(empty_target.iterdir()), [], "staged restore failure must not leave partial files in DATA")
        finally:
            app.DATA, app.DB = orig_data, orig_db

    def test_pending_diagram_blocks_deletes_cancel_cleans_upload_and_edit_feedback_clears_error(self):
        headers = self._login("teacher_a", "TeacherPass123!", self.teacher_id)
        job_id, _ = self._seed_review_job_with_photo(self.teacher_id)
        with app.db() as c:
            student_id = c.execute("SELECT student_id FROM jobs WHERE id=?", (job_id,)).fetchone()[0]
            c.execute("UPDATE jobs SET status='failed', error='上次评语超时' WHERE id=?", (job_id,))
            c.execute(
                "INSERT INTO diagram_requests(job_id,question_id,request_key,source_key,status,created) VALUES(?, 'q1', 'rk-pending', 'sk-1', 'pending', ?)",
                (job_id, time.time()),
            )

        # Pending diagram must block both job deletion and student deletion with 409.
        self.assertEqual(self.client.delete(f"/api/jobs/{job_id}", headers=headers).status_code, 409)
        self.assertEqual(self.client.delete(f"/api/students/{student_id}", headers=headers).status_code, 409)

        # Saving feedback manually from failed state recovers review and clears stale error.
        with app.db() as c:
            c.execute("DELETE FROM diagram_requests WHERE job_id=?", (job_id,))
            c.execute("UPDATE jobs SET reviewed=1 WHERE id=?", (job_id,))
            rev = c.execute("SELECT revision FROM jobs WHERE id=?", (job_id,)).fetchone()[0]
        fb_res = self.client.put(
            f"/api/jobs/{job_id}/feedback",
            json={"revision": rev, "feedback": "家长您好，今日练习已核对。"},
            headers=headers,
        )
        self.assertEqual(fb_res.status_code, 200, fb_res.text)
        self.assertEqual(fb_res.json()["status"], "review")
        self.assertEqual(fb_res.json()["error"], "")

        # CancelledError during job upload must clean up orphan image directory.
        import asyncio
        import concurrent.futures
        import io
        from PIL import Image
        before_dirs = set((app.DATA / "images").iterdir()) if (app.DATA / "images").exists() else set()
        img_buf = io.BytesIO()
        Image.new("RGB", (80, 80), "white").save(img_buf, "JPEG")
        with mock.patch.object(app, "prepare_photo", side_effect=asyncio.CancelledError()), \
             mock.patch.object(app.llm_provider, "is_api_configured", return_value=True):
            with self.assertRaises((asyncio.CancelledError, concurrent.futures.CancelledError)):
                self.client.post(
                    "/api/jobs",
                    data={"student_id": student_id, "day": "2026-12-05", "submit_key": "cancel-upload-key"},
                    files=[("files", ("hw.jpg", img_buf.getvalue(), "image/jpeg"))],
                    headers=headers,
                )
        after_dirs = set((app.DATA / "images").iterdir()) if (app.DATA / "images").exists() else set()
        self.assertEqual(after_dirs, before_dirs, "CancelledError during job upload must not leak image folder")

    def test_crop_prompt_whitelist_decode_downsample_and_concurrent_feedback_worker(self):
        import io
        from PIL import Image

        # 1. decode_photo downsamples oversized photo before invoking upright_photo.
        seen_sizes = []

        def fake_upright(img):
            seen_sizes.append(img.size)
            return img.copy()

        big_buf = io.BytesIO()
        Image.new("RGB", (4000, 3000), "white").save(big_buf, "JPEG")
        with mock.patch.object(app, "upright_photo", side_effect=fake_upright):
            out, _ = app.decode_photo(big_buf.getvalue(), max_side=1600)
            out.close()
        self.assertEqual(seen_sizes, [(1600, 1200)])

        # 2. recognize_crop prompt strips red_strokes / anchor_ids / bbox / step_review.
        headers = self._login("teacher_a", "TeacherPass123!", self.teacher_id)
        job_id, photo_id = self._seed_review_job_with_photo(self.teacher_id)
        with app.db() as c:
            row = c.execute("SELECT result, revision FROM jobs WHERE id=?", (job_id,)).fetchone()
            photo_full = c.execute("SELECT full FROM photos WHERE id=?", (photo_id,)).fetchone()["full"]
            res_obj = json.loads(row["result"])
            res_obj["questions"][0]["red_strokes"] = [{"points": [{"x": 0.1, "y": 0.2}, {"x": 0.3, "y": 0.4}]}]
            res_obj["questions"][0]["anchor_ids"] = [11, 22, 33]
            res_obj["questions"][0]["bbox"] = {"x": 0.1, "y": 0.1, "width": 0.5, "height": 0.2}
            res_obj["questions"][0]["step_review"] = {"summary": "冗余长步骤分析", "issues": []}
            c.execute("UPDATE jobs SET result=? WHERE id=?", (json.dumps(res_obj, ensure_ascii=False), job_id))
            rev = row["revision"]
        Image.new("RGB", (400, 400), "white").save(app.DATA / photo_full, "JPEG")

        captured_prompt = []

        def fake_crop_model(jid, kind, prompt, images, photo_id=None):
            captured_prompt.append(prompt)
            return {
                "questions": [{
                    "page": 1, "number": "1", "question": "1+1",
                    "student_answer": "2", "expected_answer": "2", "status": "correct",
                    "explanation": "正确", "knowledge_point": "加法", "confidence": 0.98,
                }],
                "observations": [], "warnings": [], "image_notes": [],
            }

        with mock.patch.object(app, "model_call", side_effect=fake_crop_model), \
             mock.patch.object(app.llm_provider, "is_api_configured", return_value=True):
            crop_res = self.client.post(
                f"/api/jobs/{job_id}/crop",
                json={"revision": rev, "photo_id": photo_id, "question_index": 0, "x": 0.1, "y": 0.1, "width": 0.5, "height": 0.3},
                headers=headers,
            )
        self.assertEqual(crop_res.status_code, 200, crop_res.text)
        self.assertEqual(len(captured_prompt), 1)
        marker = "整页上下文如下（作答以新图片为准）："
        self.assertIn(marker, captured_prompt[0])
        ctx_part = captured_prompt[0].split(marker, 1)[1]
        for forbidden in ("red_strokes", "anchor_ids", "bbox", "step_review", "冗余长步骤分析"):
            self.assertNotIn(forbidden, ctx_part)

        # 3. A slow feedback_job must NOT block a queued grade_job from running concurrently.
        student_id = uuid.uuid4().hex
        fb_id = uuid.uuid4().hex
        grade_id = uuid.uuid4().hex
        now = time.time()
        fb_started = threading.Event()
        release_fb = threading.Event()
        grade_done = threading.Event()

        def slow_feedback(job):
            fb_started.set()
            release_fb.wait(5.0)
            with app.db() as c:
                c.execute("UPDATE jobs SET status='review' WHERE id=?", (job["id"],))

        def fast_grade(job):
            with app.db() as c:
                c.execute("UPDATE jobs SET status='review' WHERE id=?", (job["id"],))
            grade_done.set()

        with mock.patch.object(app, "feedback_job", side_effect=slow_feedback), \
             mock.patch.object(app, "grade_job", side_effect=fast_grade):
            with app.db() as c:
                c.execute("BEGIN IMMEDIATE")
                c.execute("INSERT INTO students(id,name,grade,created,owner_id) VALUES(?,?,?,?,?)", (student_id, "小明", "五年级", now, self.teacher_id))
                c.execute("INSERT INTO jobs(id,submit_key,user_id,student_id,day,status,created,updated) VALUES(?,?,?,?,?,'feedback_queued',?,?)",
                          (fb_id, uuid.uuid4().hex, self.teacher_id, student_id, "2026-12-05", now - 10, now - 10))
            app.notify_worker()
            self.assertTrue(fb_started.wait(4.0), "slow feedback_job did not start")
            with app.db() as c:
                c.execute("INSERT INTO jobs(id,submit_key,user_id,student_id,day,status,created,updated) VALUES(?,?,?,?,?,'queued',?,?)",
                          (grade_id, uuid.uuid4().hex, self.teacher_id, student_id, "2026-12-05", now, now))
            app.notify_worker()
            try:
                self.assertTrue(grade_done.wait(3.0), "queued grade_job was blocked behind slow feedback_job")
            finally:
                release_fb.set()

    def test_class_analytics_overview_filters_grouping_and_isolation(self):
        teacher_headers = self._login("teacher_a", "TeacherPass123!", self.teacher_id)
        s1 = self.client.post("/api/students", json={"name": "小明", "grade": "五年级"}, headers=teacher_headers).json()["id"]
        s2 = self.client.post("/api/students", json={"name": "小红", "grade": "五年级"}, headers=teacher_headers).json()["id"]
        s3 = self.client.post("/api/students", json={"name": "小乐", "grade": "四年级"}, headers=teacher_headers).json()["id"]

        now = time.time()
        # Same stem formatted differently across two students must group into one common mistake (student_count=2).
        r1 = {
            "questions": [
                {"id": "q1", "page": 1, "number": "1", "question": r"计算 \(\frac{3}{4} + \frac{1}{6}\)=", "student_answer": "4/10", "expected_answer": "11/12", "status": "incorrect", "explanation": "未通分", "knowledge_point": "异分母分数加法"},
                {"id": "q2", "page": 1, "number": "2", "question": "12×5=", "student_answer": "60", "expected_answer": "60", "status": "correct", "explanation": "", "knowledge_point": "乘法"},
                {"id": "q3", "page": 1, "number": "3", "question": "模糊题", "student_answer": "", "expected_answer": "", "status": "uncertain", "explanation": "", "knowledge_point": "乘法"},
            ],
            "observations": [], "warnings": [], "image_notes": [], "warning_states": {}, "note_links": {},
        }
        r2 = {
            "questions": [
                {"id": "q4", "page": 1, "number": "1", "question": r"计算 \frac{3}{4}+\frac{1}{6}", "student_answer": "", "expected_answer": "11/12", "status": "blank", "explanation": "未作答", "knowledge_point": "异分母分数加法"},
            ],
            "observations": [], "warnings": [], "image_notes": [], "warning_states": {}, "note_links": {},
        }
        r3 = {
            "questions": [
                {"id": "q5", "page": 1, "number": "1", "question": "25×4=", "student_answer": "110", "expected_answer": "100", "status": "incorrect", "explanation": "进位错误", "knowledge_point": "简便计算"},
            ],
            "observations": [], "warnings": [], "image_notes": [], "warning_states": {}, "note_links": {},
        }
        r_unconfirmed = {
            "questions": [
                {"id": "q6", "page": 1, "number": "1", "question": "未确认错题", "student_answer": "0", "expected_answer": "9", "status": "incorrect", "explanation": "不应计入", "knowledge_point": "未确认知识点"},
            ],
            "observations": [], "warnings": [], "image_notes": [], "warning_states": {}, "note_links": {},
        }
        with app.db() as c:
            c.execute("INSERT INTO jobs(id,submit_key,user_id,student_id,day,status,result,created,updated) VALUES(?,?,?,?,?,'confirmed',?,?,?)",
                      ("cls-j1", uuid.uuid4().hex, self.teacher_id, s1, "2026-12-04", json.dumps(r1), now - 30, now - 30))
            c.execute("INSERT INTO jobs(id,submit_key,user_id,student_id,day,status,result,created,updated) VALUES(?,?,?,?,?,'confirmed',?,?,?)",
                      ("cls-j2", uuid.uuid4().hex, self.teacher_id, s2, "2026-12-04", json.dumps(r2), now - 20, now - 20))
            c.execute("INSERT INTO jobs(id,submit_key,user_id,student_id,day,status,result,created,updated) VALUES(?,?,?,?,?,'confirmed',?,?,?)",
                      ("cls-j3", uuid.uuid4().hex, self.teacher_id, s3, "2026-12-01", json.dumps(r3), now - 100, now - 100))
            c.execute("INSERT INTO jobs(id,submit_key,user_id,student_id,day,status,result,created,updated) VALUES(?,?,?,?,?,'review',?,?,?)",
                      ("cls-rev", uuid.uuid4().hex, self.teacher_id, s1, "2026-12-04", json.dumps(r_unconfirmed), now - 10, now - 10))

        # Full range overview: 3 confirmed jobs, 1 pending, 1 correct out of 4 graded -> 25.0%, grouped common mistake #1.
        res = self.client.get("/api/analytics/overview", headers=teacher_headers)
        self.assertEqual(res.status_code, 200, res.text)
        data = res.json()
        self.assertEqual(data["summary"]["confirmed_jobs"], 3)
        self.assertEqual(data["summary"]["pending_jobs"], 1)
        self.assertEqual(data["summary"]["student_count"], 3)
        self.assertEqual(data["summary"]["accuracy_pct"], 25.0)
        self.assertEqual(data["available_grades"], ["五年级", "四年级"])
        self.assertEqual(len(data["common_mistakes"]), 2)
        top = data["common_mistakes"][0]
        self.assertEqual(top["knowledge_point"], "异分母分数加法")
        self.assertEqual((top["student_count"], top["wrong_count"], top["blank_count"]), (2, 2, 1))
        self.assertEqual({st["student_name"] for st in top["students"]}, {"小明", "小红"})
        self.assertTrue(all(st["question_id"] for st in top["students"]))
        self.assertTrue(all(w["knowledge_point"] != "未确认知识点" for w in data["weak_points"]))

        # Date range & grade filters narrow results cleanly.
        by_day = self.client.get("/api/analytics/overview?day_from=2026-12-03&day_to=2026-12-05", headers=teacher_headers).json()
        self.assertEqual(by_day["summary"]["confirmed_jobs"], 2)
        self.assertEqual(len(by_day["common_mistakes"]), 1)

        by_grade = self.client.get("/api/analytics/overview?grade=四年级", headers=teacher_headers).json()
        self.assertEqual(by_grade["summary"]["confirmed_jobs"], 1)
        self.assertEqual(by_grade["common_mistakes"][0]["knowledge_point"], "简便计算")

        # Invalid calendar dates or reversed ranges return 422.
        self.assertEqual(self.client.get("/api/analytics/overview?day_from=2026-02-31", headers=teacher_headers).status_code, 422)
        self.assertEqual(self.client.get("/api/analytics/overview?day_from=2026-12-10&day_to=2026-12-01", headers=teacher_headers).status_code, 422)

        # Strict teacher isolation: admin sees zero of teacher_a's confirmed jobs/students.
        other_client = TestClient(app.app)
        self.addCleanup(other_client.close)
        other_login = other_client.post("/api/login", json={"username": "admin", "password": "AdminPass123!"})
        other_headers = {"X-CSRF-Token": other_login.json()["csrf"], "X-User-ID": self.admin_id}
        other_data = other_client.get("/api/analytics/overview", headers=other_headers).json()
        self.assertEqual(other_data["summary"]["confirmed_jobs"], 0)
        self.assertEqual(other_data["common_mistakes"], [])

        # _mistake_group_key merges LaTeX fractions, unicode operators, fullwidth brackets & leading item index.
        k1 = app._mistake_group_key({"question": r"(1) \(\frac{1}{2}\times\frac{3}{4}\)="}, "2026-12-04")
        k2 = app._mistake_group_key({"question": "1. 1/2×3/4"}, "2026-12-04")
        k3 = app._mistake_group_key({"question": "① 1/2 * 3/4"}, "2026-12-04")
        self.assertEqual(k1, k2)
        self.assertEqual(k2, k3)

        # Judge-text and review-steps tolerate harmless scalar/null/uppercase/extra-field LLM quirks.
        clean_v = app._sanitize_text_verdict({"status": "Correct", "expected_answer": 42, "explanation": "计算正确", "knowledge_point": None, "extra": "ignored"})
        self.assertEqual(app.TextVerdict.model_validate(clean_v).model_dump(), {"status": "correct", "expected_answer": "42", "explanation": "计算正确", "knowledge_point": ""})
        clean_sr = app._sanitize_step_review({"summary": "步骤正确", "issues": None, "extra": 1}, allow_empty=True)
        self.assertEqual(app.StepReview.model_validate(clean_sr).model_dump(), {"summary": "步骤正确", "issues": []})

    def test_alpha_png_multipage_sanitize_posix_backup_invalidate_race_and_commit_cancel(self):
        import asyncio
        import io
        import manage
        import sqlite3
        import zipfile
        from contextlib import closing
        from PIL import Image

        # 1. Transparent RGBA & palette PNGs with black text must composite onto white, never pitch black.
        rgba = Image.new("RGBA", (80, 80), (0, 0, 0, 0))
        for x in range(20, 40):
            for y in range(20, 40):
                rgba.putpixel((x, y), (0, 0, 0, 255))
        rgba_buf = io.BytesIO()
        rgba.save(rgba_buf, "PNG")
        decoded_rgba, ext = app.decode_photo(rgba_buf.getvalue())
        self.assertEqual(ext, "png")
        self.assertEqual(decoded_rgba.getpixel((5, 5)), (255, 255, 255))
        self.assertEqual(decoded_rgba.getpixel((30, 30)), (0, 0, 0))
        decoded_rgba.close()

        pal = Image.new("P", (60, 60), 0)
        pal.putpalette([0, 0, 0, 10, 10, 10] + [0] * 762)
        for x in range(15, 30):
            for y in range(15, 30):
                pal.putpixel((x, y), 1)
        pal_buf = io.BytesIO()
        pal.save(pal_buf, "PNG", transparency=0)
        decoded_pal, _ = app.decode_photo(pal_buf.getvalue())
        self.assertEqual(decoded_pal.getpixel((2, 2)), (255, 255, 255))
        self.assertEqual(decoded_pal.getpixel((20, 20)), (10, 10, 10))
        decoded_pal.close()

        # 2. _sanitize_page_grading normalizes page == photo["page"] (int or str) to 1 for single-page validation,
        # while still rejecting genuinely out-of-range page numbers.
        p2_raw = {
            "questions": [
                {"page": 2, "number": "1", "question": "3+4", "student_answer": "7", "expected_answer": "7", "status": "correct", "explanation": "正确"},
                {"page": "2", "number": "2", "question": "5+6", "student_answer": "11", "expected_answer": "11", "status": "correct", "explanation": "正确"},
            ],
            "observations": [], "warnings": [], "image_notes": [],
        }
        p2_clean = app._sanitize_page_grading(p2_raw, page=2)
        validated = app.validate_grading(p2_clean, 1)
        self.assertEqual([q["page"] for q in validated["questions"]], [1, 1])

        bad_page = app._sanitize_page_grading(
            {"questions": [{"page": 9, "number": "1", "question": "1+1", "student_answer": "2", "expected_answer": "2", "status": "correct", "explanation": "对"}], "observations": [], "warnings": [], "image_notes": []},
            page=2,
        )
        with self.assertRaisesRegex(ValueError, "页码"):
            app.validate_grading(bad_page, 1)

        # 3. prepare_photo emits POSIX paths; manage.backup & manage.restore normalize legacy backslash paths & roll back cleanly.
        folder = app.DATA / "images" / "posix-job"
        folder.mkdir(parents=True, exist_ok=True)
        jpg_buf = io.BytesIO()
        Image.new("RGB", (80, 80), "white").save(jpg_buf, "JPEG")
        rel_paths = app.prepare_photo(jpg_buf.getvalue(), folder, "p-posix")
        self.assertTrue(all("\\" not in p for p in rel_paths), rel_paths)

        job_id, photo_id = self._seed_review_job_with_photo(self.teacher_id)
        with app.db() as c:
            row = c.execute("SELECT original,full,thumb FROM photos WHERE id=?", (photo_id,)).fetchone()
            # Simulate a legacy Windows DB row with relative backslash separators.
            rel_orig = str(Path(row["original"]).relative_to(app.DATA)).replace("/", "\\")
            rel_full = str(Path(row["full"]).relative_to(app.DATA)).replace("/", "\\")
            rel_thumb = str(Path(row["thumb"]).relative_to(app.DATA)).replace("/", "\\")
            c.execute(
                "UPDATE photos SET original=?,full=?,thumb=? WHERE id=?",
                (rel_orig, rel_full, rel_thumb, photo_id),
            )
        backup_zip = self.tmp / "posix-norm-backup.zip"
        manage.backup(backup_zip)
        with zipfile.ZipFile(backup_zip) as zf, tempfile.TemporaryDirectory() as tmp_check:
            zf.extract("homework.sqlite3", tmp_check)
            with closing(sqlite3.connect(Path(tmp_check) / "homework.sqlite3")) as c:
                norm_row = c.execute("SELECT original,full,thumb FROM photos WHERE id=?", (photo_id,)).fetchone()
                self.assertTrue(all("\\" not in v for v in norm_row), norm_row)

        # Restore into an empty directory succeeds and rollback cleans partial files if os.replace fails mid-way.
        restore_dir = self.tmp / "restore-atomic"
        restore_dir.mkdir()
        orig_data, orig_db = app.DATA, app.DB
        try:
            app.DATA, app.DB = restore_dir, restore_dir / "homework.sqlite3"
            orig_replace = os.replace
            calls = []
            def flaky_replace(src, dst):
                calls.append(dst)
                if len(calls) == 2:
                    raise OSError("simulated disk error")
                return orig_replace(src, dst)
            with mock.patch("manage.os.replace", side_effect=flaky_replace):
                with self.assertRaises(OSError):
                    manage.restore(backup_zip)
            self.assertEqual(list(restore_dir.iterdir()), [], "failed atomic restore must roll back partial files")
            manage.restore(backup_zip)
            self.assertTrue((restore_dir / "homework.sqlite3").is_file())
        finally:
            app.DATA, app.DB = orig_data, orig_db

        # 4. invalidate_history during in-flight review-steps / failure / restart must never re-confirm stale feedback.
        headers = self._login("teacher_a", "TeacherPass123!", self.teacher_id)
        job_a, _ = self._seed_review_job_with_photo(self.teacher_id)
        with app.db() as c:
            student_id = c.execute("SELECT student_id FROM jobs WHERE id=?", (job_a,)).fetchone()[0]
        job_b, photo_b = self._seed_review_job_with_photo(self.teacher_id)
        with app.db() as c:
            c.execute("UPDATE jobs SET student_id=?, status='confirmed', revision=2, feedback_revision=2, feedback='已参考上次' WHERE id=?", (student_id, job_a))
            ev = json.dumps([{"job_id": job_a, "day": "2026-12-04", "summary": "参考"}])
            c.execute(
                "UPDATE jobs SET student_id=?, status='judging', location_previous_status='confirmed', revision=3, feedback_revision=3, evidence=?, feedback='引用A' WHERE id=?",
                (student_id, ev, job_b),
            )
            job_a_row = dict(c.execute("SELECT * FROM jobs WHERE id=?", (job_a,)).fetchone())
            app.invalidate_history(c, job_a_row, "历史依据已修改，请重新核对家长回复。")
            after_inv = c.execute("SELECT status, location_previous_status, feedback_revision, error FROM jobs WHERE id=?", (job_b,)).fetchone()
            self.assertEqual(after_inv["status"], "judging")
            self.assertEqual(after_inv["location_previous_status"], "review")
            self.assertIsNone(after_inv["feedback_revision"])
        # Finish review-steps carrying stale in-memory job["status"] == "confirmed": DB must stay "review" and keep warning.
        job_b_mem = app.owned_job(job_b, {"user_id": self.teacher_id})
        job_b_mem["status"] = "confirmed"
        body = app.TextJudgment(revision=3, question_index=0)
        app._finish_review_steps(job_b, {"user_id": self.teacher_id}, body, job_b_mem, job_b_mem["result"]["questions"][0], [], {"summary": "步骤清晰", "issues": []})
        with app.db() as c:
            final_b = c.execute("SELECT status, feedback_revision, error, location_previous_status FROM jobs WHERE id=?", (job_b,)).fetchone()
            self.assertEqual(final_b["status"], "review", "stale in-memory confirmed status must not overwrite invalidated job")
            self.assertIsNone(final_b["feedback_revision"])
            self.assertIn("历史依据已修改", final_b["error"])
            self.assertIsNone(final_b["location_previous_status"])

        # 5. Late CancelledError after _record_submitted_job commits must NOT delete committed job images.
        real_record = app._record_submitted_job
        committed_ids = []
        orig_to_thread = app.asyncio.to_thread

        async def cancel_right_after_commit(fn, *args, **kwargs):
            if getattr(fn, "__name__", "") == "_commit_job":
                res = await orig_to_thread(fn, *args, **kwargs)
                raise asyncio.CancelledError()
            return await orig_to_thread(fn, *args, **kwargs)

        def spy_record(jid, *args, **kwargs):
            real_record(jid, *args, **kwargs)
            committed_ids.append(jid)

        import concurrent.futures
        with mock.patch.object(app, "_record_submitted_job", side_effect=spy_record), \
             mock.patch.object(app.asyncio, "to_thread", side_effect=cancel_right_after_commit), \
             mock.patch.object(app.llm_provider, "is_api_configured", return_value=True):
            with self.assertRaises((asyncio.CancelledError, concurrent.futures.CancelledError)):
                self.client.post(
                    "/api/jobs",
                    data={"student_id": student_id, "day": "2026-12-05", "submit_key": "late-cancel-after-commit"},
                    files=[("files", ("hw.jpg", jpg_buf.getvalue(), "image/jpeg"))],
                    headers=headers,
                )
        self.assertEqual(len(committed_ids), 1)
        saved_job_id = committed_ids[0]
        with app.db() as c:
            photo_full = c.execute("SELECT full FROM photos WHERE job_id=?", (saved_job_id,)).fetchone()["full"]
        self.assertTrue((app.DATA / photo_full).is_file(), "late CancelledError after DB commit must preserve committed photo files")


if __name__ == "__main__":
    unittest.main()
