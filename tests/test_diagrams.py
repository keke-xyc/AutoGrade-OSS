"""Teacher diagram math, source invalidation and paid-request guards; no external model."""
import copy
import json
import os
import tempfile
import threading
import time
import unittest
import uuid
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import patch

import app
import diagrams
from fastapi.testclient import TestClient
from PIL import Image


PART = {"title": "整体与部分", "conditions": [r"共 \(84\) 本书，故事书占 \(\frac{5}{7}\)，求故事书数量。"],
        "diagram": {"kind": "part_whole", "total": 84, "parts": 7, "selected": 5, "whole_label": "全部图书", "part_label": "故事书", "unit": "本"}}
TRIANGLE = {"title": "原阴影的等积转换", "conditions": [r"\(S_{ABC}=10,AE=ED,BD:DC=2:1\)，阴影为AEF与BDE。"],
            "diagram": {"kind": "triangle_midpoint", "area": 10, "bd": 2, "dc": 1, "topology": "D_on_BC_E_midpoint_AD_BEF_collinear_F_on_AC", "shaded_regions": ["AEF", "BDE"]}}
CLASSIFY = {"title": "波斯猫最少叫声", "conditions": ["早晚分别最多相遇15次，同日可早晚都相遇；早晨总3声、猫1声，晚上总5声、猫3声，共61声。"],
            "diagram": {"kind": "classification", "capacity": 15, "mode": "independent", "first_label": "早晨", "second_label": "晚上", "first_total": 3, "second_total": 5, "first_target": 1, "second_target": 3, "total": 61, "target_label": "猫叫声", "unit": "声"}}


class DiagramMathTests(unittest.TestCase):
    def test_exact_fraction_and_part_whole_math(self):
        value, reason = diagrams.build_diagram(PART, {"question": "84本的5/7", "expected_answer": "60"})
        self.assertEqual(value["answer"], r"\(60\)本")
        self.assertEqual(value["drawing"]["unit_value"], "12")
        self.assertFalse(value["answer_conflict"])
        plan = {"title": "分数通分", "conditions": ["3/4+1/6"], "diagram": {"kind": "fraction_sum", "a": 3, "b": 4, "c": 1, "d": 6}}
        value, _ = diagrams.build_diagram(plan, {"question": "3/4+1/6", "expected_answer": "1/2"})
        self.assertEqual(value["answer"], r"\(\frac{11}{12}\)")
        self.assertEqual((value["drawing"]["denominator"], value["drawing"]["left"], value["drawing"]["right"]), (12, 9, 2))
        self.assertTrue(value["answer_conflict"])
        for changes in ({"b": 0}, {"a": True}, {"a": 4}, {"b": 23, "d": 19}):
            invalid = copy.deepcopy(plan)
            invalid["diagram"].update(changes)
            with self.assertRaises(ValueError):
                diagrams.build_diagram(invalid, {"question": "x", "expected_answer": ""})

    def test_q23_preserves_two_source_shadows_and_equality_proof(self):
        value, _ = diagrams.build_diagram(TRIANGLE, {"question": "求两块阴影面积和", "expected_answer": "4"})
        self.assertEqual(value["answer"], r"\(4\)")
        self.assertEqual(value["drawing"]["shaded_regions"], ["AEF", "BDE"])
        self.assertIn(r"S_{\triangle BDE}+S_{\triangle AEF}", value["steps"][1]["text"])
        for regions in (["BDF", "AEF"], ["AEF", "AEF"]):
            wrong = copy.deepcopy(TRIANGLE)
            wrong["diagram"]["shaded_regions"] = regions
            with self.assertRaises(ValueError):
                diagrams.build_diagram(wrong, {"question": "原阴影", "expected_answer": "4"})

    def test_q25_checks_all_feasible_solutions_and_minimum(self):
        value, _ = diagrams.build_diagram(CLASSIFY, {"question": "猫最少叫多少声", "expected_answer": "27"})
        self.assertEqual(value["drawing"]["options"], [{"first": 12, "second": 5, "target": 27}, {"first": 7, "second": 8, "target": 31}, {"first": 2, "second": 11, "target": 35}])
        wrong = copy.deepcopy(CLASSIFY)
        wrong["diagram"]["mode"] = "exclusive"
        value, _ = diagrams.build_diagram(wrong, {"question": "对照约束", "expected_answer": "27"})
        self.assertEqual(value["drawing"]["best"]["target"], 31)
        self.assertTrue(value["answer_conflict"], "an incorrectly inferred constraint must not be masked by the old answer")

    def test_unmatched_and_executable_model_output_are_not_diagrams(self):
        self.assertEqual(diagrams.build_diagram({"title": "暂不支持", "conditions": [], "diagram": None, "reason": "阴影看不清"}, {"question": "图形题"}), (None, "阴影看不清"))
        value = copy.deepcopy(PART)
        value["diagram"]["svg"] = '<svg onload="alert(1)"/>'
        with self.assertRaises(ValueError):
            diagrams.build_diagram(value, {"question": "测试"})

    def test_general_tape_motion_number_line_and_logic_table_with_sympy(self):
        tape_plan = {
            "title": "画线段图分析男女生人数",
            "idea": "把女生看作1份，先减去男生多出的6人，剩下的30人正好是2份。",
            "relations": ["男生人数 = 女生人数 × 2 + 6"],
            "conditions": ["男生36人", "男生比女生的2倍多6人"],
            "answer": r"\(15\)人",
            "steps": [
                {"label": "标出1份", "text": "把女生看作1份。", "focus": ["b2", "s4"]},
                {"label": "去掉多余量", "text": r"\(36-6=30\)（人），对应2份。", "focus": ["b1", "s3", "br1"]},
            ],
            "diagram": {
                "kind": "tape_diagram",
                "unit": "人",
                "bars": [
                    {
                        "id": "b1",
                        "label": "男生",
                        "segments": [
                            {"id": "s1", "parts": 1, "text": "1份", "value": "15", "role": "known"},
                            {"id": "s2", "parts": 1, "text": "1份", "value": "15", "role": "known"},
                            {"id": "s3", "parts": 0.4, "text": "多6人", "value": "6", "role": "extra"},
                        ],
                    },
                    {
                        "id": "b2",
                        "label": "女生",
                        "segments": [{"id": "s4", "parts": 1, "text": "?", "value": "", "role": "target"}],
                    },
                ],
                "braces": [
                    {"id": "br1", "bar_id": "b1", "from_seg": 0, "to_seg": 2, "side": "top", "text": "共36人", "value": "36", "role": "known"},
                    {"id": "br2", "bar_id": "all", "side": "right", "text": "总数", "role": "note"},
                ],
                "align_guides": [{"x_parts": 1, "label": "对齐1份"}],
                "check": {"equation": "2*x + 6 = 36", "solve_for": "x", "answer_expr": "x"},
            },
        }
        built, reason = diagrams.build_diagram(tape_plan, {"question": "男生36人，比女生2倍多6人，求女生", "expected_answer": "15人"})
        self.assertEqual(reason, "")
        self.assertEqual(built["schema_version"], 2)
        self.assertEqual(built["kind"], "tape_diagram")
        self.assertTrue(built["verified"])
        self.assertFalse(built["answer_conflict"])
        self.assertEqual(built["steps"][0]["focus"], ["b2", "s4"])

        # Mismatched expected answer flags answer_conflict even with unit suffix
        conflict, _ = diagrams.build_diagram(tape_plan, {"question": "测试", "expected_answer": "18人"})
        self.assertTrue(conflict["answer_conflict"])
        self.assertFalse(conflict["verified"])

        # Inconsistent segment sum vs brace value triggers conflict
        bad_sum = copy.deepcopy(tape_plan)
        bad_sum["diagram"]["braces"][0]["value"] = "40"
        inconsistent, _ = diagrams.build_diagram(bad_sum, {"question": "测试", "expected_answer": "15人"})
        self.assertTrue(inconsistent["answer_conflict"])

        # Motion diagram + SymPy check
        motion_plan = {
            "title": "相向而行相遇时间",
            "answer": r"\(\frac{18}{5}\)小时",
            "diagram": {
                "kind": "motion_diagram",
                "unit": "小时",
                "points": [{"id": "pa", "pos": 0, "label": "甲地"}, {"id": "pm", "pos": 0.6, "label": "相遇点", "emphasis": True}, {"id": "pb", "pos": 1, "label": "乙地"}],
                "tracks": [
                    {"id": "t1", "from_pos": 0, "to_pos": 0.6, "lane": "top", "label": "客车 60千米/时", "role": "known"},
                    {"id": "t2", "from_pos": 1, "to_pos": 0.6, "lane": "bottom", "label": "货车 40千米/时", "role": "target"},
                ],
                "spans": [{"id": "sp1", "from_pos": 0, "to_pos": 1, "text": "全程360千米"}],
                "check": {"equation": "(60 + 40)*t = 360", "solve_for": "t", "answer_expr": "t"},
            },
        }
        motion_built, _ = diagrams.build_diagram(motion_plan, {"question": "相遇问题", "expected_answer": "3.6小时"})
        self.assertTrue(motion_built["verified"])
        self.assertFalse(motion_built["answer_conflict"])

        # Number line + Logic table + embedded visual graceful degradation
        nl_plan = {
            "title": "经过时间计算",
            "answer": "45分钟",
            "diagram": {
                "kind": "number_line",
                "unit": "分钟",
                "ticks": [{"id": "k0", "pos": 0, "label": "8:15", "emphasis": True}, {"id": "k1", "pos": 1, "label": "9:00", "emphasis": True}],
                "jumps": [{"id": "j1", "from_pos": 0, "to_pos": 1, "label": "+45分", "role": "target"}],
                "highlights": [{"id": "h1", "from_pos": 0, "to_pos": 1, "label": "共45分钟"}],
                "check": {"expr": "15 + 30"},
            },
        }
        nl_built, _ = diagrams.build_diagram(nl_plan, {"question": "8:15到9:00经过几分", "expected_answer": "45分钟"})
        self.assertTrue(nl_built["verified"])

        table_plan = {
            "title": "鸡兔同笼假设表",
            "answer": "6只",
            "diagram": {
                "kind": "logic_table",
                "caption": "不同兔只数对应腿数",
                "headers": ["鸡（只）", "兔（只）", "总腿数"],
                "rows": [
                    {"id": "r1", "cells": ["10", "0", "20"], "role": "normal"},
                    {"id": "r2", "cells": ["4", "6", "32"], "role": "highlight"},
                ],
                "note": "每换1只兔多2条腿",
                "check": {"equations": ["x + y = 10", "2*x + 4*y = 32"], "answer_expr": "y"},
            },
        }
        table_built, _ = diagrams.build_diagram(table_plan, {"question": "鸡兔共10头32腿，求兔", "expected_answer": "6只"})
        self.assertTrue(table_built["verified"])

        # Embedded visual degrades safely on malformed input without throwing
        self.assertIsNone(diagrams.build_embedded_visual({"title": "坏图", "diagram": {"kind": "tape_diagram", "bars": []}}, {"number": "1", "question": "测试"}))

        # Legacy part_whole now detects conflict even when expected_answer has a unit
        unit_conflict, _ = diagrams.build_diagram(PART, {"question": "84本的5/7", "expected_answer": "55本"})
        self.assertTrue(unit_conflict["answer_conflict"])

        # Tape diagram supports mixed compatible units (1.2千米 + 800米 = 2千米) without bogus conflict
        mixed_unit_tape = {
            "title": "分段路程求和",
            "answer": "2千米",
            "diagram": {
                "kind": "tape_diagram",
                "unit": "千米",
                "bars": [{
                    "id": "b1",
                    "label": "全程",
                    "segments": [
                        {"id": "s1", "parts": 1.2, "text": "前半段", "value": "1.2千米", "role": "known"},
                        {"id": "s2", "parts": 0.8, "text": "后半段", "value": "800米", "role": "known"},
                    ],
                }],
                "braces": [{"id": "br1", "bar_id": "b1", "from_seg": 0, "to_seg": 1, "side": "top", "text": "全程", "value": "2千米", "role": "target"}],
                "check": {"expr": "1.2 + 0.8"},
            },
        }
        mixed_built, _ = diagrams.build_diagram(mixed_unit_tape, {"question": "求全程", "expected_answer": "2000米"})
        self.assertTrue(mixed_built["verified"])
        self.assertFalse(mixed_built["answer_conflict"])

        # Same number with wrong physical unit (2米 vs 2千米) MUST flag answer_conflict
        wrong_phys, _ = diagrams.build_diagram(mixed_unit_tape, {"question": "求全程", "expected_answer": "2米"})
        self.assertTrue(wrong_phys["answer_conflict"])
        self.assertFalse(wrong_phys["verified"])


class DiagramAPITests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        for name, value in (("DATA", Path(temp.name)), ("DB", Path(temp.name)/"homework.sqlite3")):
            patcher = patch.object(app, name, value)
            patcher.start()
            self.addCleanup(patcher.stop)
        patcher = patch.dict(os.environ, {"ADMIN_PASSWORD_HASH": app.hash_password("offline-diagrams"), "DEEPSEEK_API_KEY": "offline-placeholder", "COOKIE_SECURE": "false", "PUBLIC_ORIGIN": ""})
        patcher.start()
        self.addCleanup(patcher.stop)
        client = TestClient(app.app)
        self.client = client.__enter__()
        self.addCleanup(client.__exit__, None, None, None)
        login = self.client.post('/api/login', json={"username": "admin", "password": "offline-diagrams"})
        self.client.headers['X-CSRF-Token'] = login.json()['csrf']
        owner = self.client.get('/api/me').json()['user']['user_id']
        student = self.client.post('/api/students', json={"name": "合成测试", "grade": "五年级"}).json()['id']
        self.ident = uuid.uuid4().hex
        result = app.validate_grading({"questions": [
            {"id": "q1", "page": 1, "number": "1", "question": "84本书，故事书占5/7，求故事书数量", "student_answer": "60", "expected_answer": "60", "status": "correct", "explanation": "离线数据", "knowledge_point": "分数"},
            {"id": "q2", "page": 1, "number": "2", "question": "1+1", "student_answer": "2", "expected_answer": "2", "status": "correct", "explanation": "离线数据", "knowledge_point": "加法"}], "warnings": [], "observations": []}, 1)
        for index, question in enumerate(result['questions'], 1):
            question['id'] = f'q{index}'
        Image.new('RGB', (200, 300), 'white').save(app.DATA/'synthetic.jpg')
        with app.db() as c:
            c.execute("INSERT INTO jobs(id,submit_key,user_id,student_id,day,status,result,created,updated) VALUES(?,?,?,?,?,'review',?,?,?)", (self.ident, self.ident, owner, student, '2026-10-29', json.dumps(result), time.time(), time.time()))
            c.execute("INSERT INTO photos(id,job_id,page,name,original,full,thumb) VALUES(?,?,1,'synthetic.jpg','synthetic.jpg','synthetic.jpg','synthetic.jpg')", (uuid.uuid4().hex, self.ident))
        self.url = f'/api/jobs/{self.ident}/questions/q1/diagram'

    def job(self):
        return self.client.get('/api/jobs/'+self.ident).json()

    def body(self):
        response = self.client.get(self.url)
        self.assertEqual(response.status_code, 200, response.text)
        return {"revision": self.job()['revision'], "source_key": response.json()['source_key'], "request_key": response.json()['next_request_key']}

    def generate(self):
        body = self.body()
        with patch.object(app, 'model_call', return_value=PART) as model:
            response = self.client.post(self.url, json=body)
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json()['status'], 'ready', response.text)
        self.assertEqual(model.call_count, 1)
        return response.json(), body

    def change(self, index=0, **updates):
        job = self.job()
        job['result']['questions'][index].update(updates)
        with app.db() as c:
            c.execute('UPDATE jobs SET result=?,revision=revision+1 WHERE id=?', (json.dumps(job['result']), self.ident))

    def test_results_persist_without_changing_review_and_request_is_idempotent(self):
        before = self.job()
        self.assertEqual(self.body()['request_key'], self.body()['request_key'], "queries before acceptance must return the same submission key")
        value, body = self.generate()
        self.assertEqual(self.job(), before)
        self.assertEqual(self.client.get(self.url).json()['diagram'], value['diagram'])
        with patch.object(app, 'model_call') as model:
            self.assertEqual(self.client.post(self.url, json=body).json()['status'], 'ready')
            self.assertEqual(self.client.post(self.url.replace('q1', 'q2'), json=body).status_code, 409)
            model.assert_not_called()

    def test_only_actual_source_changes_invalidate_diagram(self):
        value, _ = self.generate()
        self.change(1, question='2+2')
        self.change(student_answer='字迹更正')
        self.assertEqual(self.client.get(self.url).json()['source_key'], value['source_key'])
        self.change(bbox={"x": .1, "y": .1, "width": .5, "height": .4})
        stale = self.client.get(self.url).json()
        self.assertEqual(stale['status'], 'stale')
        self.assertIsNone(stale['diagram'])

    def test_failed_regeneration_keeps_last_good_result_and_never_retries(self):
        value, _ = self.generate()
        body = self.body()
        with patch.object(app, 'model_call', side_effect=TimeoutError('offline timeout')) as model:
            response = self.client.post(self.url, json=body)
            self.assertEqual(response.json()['status'], 'failed')
            self.assertEqual(response.json()['diagram'], value['diagram'])
            self.client.post(self.url, json=body)
            self.assertEqual(model.call_count, 1)

    def test_generation_discards_changed_or_deleted_question_and_releases_pending(self):
        for remove in (False, True):
            body = self.body()
            def model(*args, **kwargs):
                if remove:
                    job = self.job()
                    job['result']['questions'] = job['result']['questions'][1:]
                    with app.db() as c:
                        c.execute('UPDATE jobs SET result=? WHERE id=?', (json.dumps(job['result']), self.ident))
                else:
                    self.change(question='更正后的另一道题')
                return PART
            with patch.object(app, 'model_call', side_effect=model):
                response = self.client.post(self.url, json=body)
            self.assertEqual(response.status_code, 404 if remove else 200, response.text)
            if not remove:
                self.assertEqual(response.json()['status'], 'stale')
                self.assertIsNone(response.json()['diagram'])
            with app.db() as c:
                self.assertEqual(c.execute("SELECT COUNT(*) FROM diagram_requests WHERE status='pending'").fetchone()[0], 0)

    def test_concurrent_clicks_call_model_once(self):
        entered, release = threading.Event(), threading.Event()
        body = self.body()
        def model(*args, **kwargs):
            entered.set()
            self.assertTrue(release.wait(5))
            return PART
        with ThreadPoolExecutor(1) as pool, patch.object(app, 'model_call', side_effect=model) as called:
            first = pool.submit(self.client.post, self.url, json=body)
            self.assertTrue(entered.wait(5))
            try:
                other = {**body, "request_key": uuid.uuid4().hex}
                self.assertEqual(self.client.post(self.url, json=other).json()['status'], 'pending')
                self.assertEqual(called.call_count, 1)
            finally:
                release.set()
            self.assertEqual(first.result().json()['status'], 'ready')

    def test_csrf_owner_revision_and_recovery_guards(self):
        body = self.body()
        with patch.object(app, 'model_call') as model:
            token = self.client.headers.pop('X-CSRF-Token')
            self.assertEqual(self.client.post(self.url, json=body).status_code, 403)
            self.client.headers['X-CSRF-Token'] = token
            self.assertEqual(self.client.post(self.url, json={**body, "revision": 99}).status_code, 409)
            self.assertEqual(self.client.get(self.url.replace(self.ident, 'foreign-job')).status_code, 404)
            model.assert_not_called()
        with app.db() as c:
            encoded = c.execute("SELECT password_hash FROM users WHERE username='admin'").fetchone()[0]
            c.execute("INSERT INTO users(id,username,display_name,password_hash,created) VALUES('other','other','隔离老师',?,?)", (encoded, time.time()))
        other = TestClient(app.app)
        token = other.post('/api/login', json={"username": "other", "password": "offline-diagrams"}).json()['csrf']
        other.headers['X-CSRF-Token'] = token
        with patch.object(app, 'model_call') as model:
            self.assertEqual(other.get(self.url).status_code, 404)
            self.assertEqual(other.post(self.url, json=body).status_code, 404)
            model.assert_not_called()
        with app.db() as c:
            c.execute("INSERT INTO diagram_requests(job_id,question_id,request_key,source_key,status,created) VALUES(?, 'q1', 'interrupted', ?, 'pending', ?)", (self.ident, body['source_key'], time.time()))
        app.recover_interrupted_jobs()
        self.assertEqual(self.client.get(self.url).json()['status'], 'failed')

    def test_preferred_kind_is_passed_into_prompt_guidance(self):
        body = {**self.body(), "preferred_kind": "tape_diagram"}
        captured = {}
        def fake_model(job_id, kind, prompt, images, **kwargs):
            captured["prompt"] = prompt
            return PART
        with patch.object(app, 'model_call', side_effect=fake_model):
            res = self.client.post(self.url, json=body)
        self.assertEqual(res.status_code, 200, res.text)
        self.assertIn("kind=tape_diagram", captured["prompt"])

    def test_general_diagram_fallback_uses_dimension_aware_unit_comparison(self):
        raw_km = {
            "title": "行程示意图",
            "idea": "统一单位后求总路程",
            "conditions": ["全长2千米"],
            "answer": "2000米",
            "steps": [{"label": "步骤1", "text": "2千米=2000米", "focus": ["p1"]}],
            "diagram": {
                "kind": "motion_diagram",
                "points": [{"id": "p1", "pos": 0.0, "label": "甲"}, {"id": "p2", "pos": 1.0, "label": "乙"}],
                "tracks": [{"id": "t1", "from_pos": 0.0, "to_pos": 1.0, "label": "2000米", "role": "known"}],
            },
        }
        diag_ok, _ = diagrams.build_diagram(raw_km, {"question": "甲乙相距多少？", "expected_answer": "2千米"})
        self.assertIsNotNone(diag_ok)
        self.assertFalse(diag_ok["answer_conflict"], "equivalent physical units must not trigger conflict")

        raw_bad_unit = {**raw_km, "answer": "2米"}
        diag_bad, _ = diagrams.build_diagram(raw_bad_unit, {"question": "甲乙相距多少？", "expected_answer": "2千米"})
        self.assertIsNotNone(diag_bad)
        self.assertTrue(diag_bad["answer_conflict"], "mismatched physical units must trigger conflict")

    def test_diagram_contextual_fen_and_incompatible_non_physical_units(self):
        from fractions import Fraction
        # Contextual "分" converts cleanly against time (hours/seconds) and currency (yuan).
        self.assertIs(diagrams._answer_matches_computed("1.5小时", Fraction(90), "分"), True)
        self.assertIs(diagrams._answer_matches_computed("2小时", Fraction(90), "分"), False)
        self.assertIs(diagrams._answer_matches_computed("90分", Fraction(3, 2), "小时"), True)
        self.assertIs(diagrams._answer_matches_computed("3.5元", Fraction(350), "分"), True)
        # Incompatible count units ("盒" vs "个") must return None rather than stripping units and comparing 2 != 24.
        self.assertIsNone(diagrams._answer_matches_computed("2盒", Fraction(24), "个"))

        raw_time = {
            "title": "经过时间数轴",
            "idea": "把两段时间相加",
            "conditions": ["上半场45分", "下半场45分"],
            "answer": "90分",
            "steps": [{"label": "求和", "text": "45+45=90分=1.5小时", "focus": ["m1"]}],
            "diagram": {
                "kind": "number_line",
                "unit": "分",
                "ticks": [{"id": "m1", "pos": 0.0, "label": "0"}, {"id": "m2", "pos": 1.0, "label": "90分"}],
                "check": {"expr": "45 + 45"},
            },
        }
        diag_time, _ = diagrams.build_diagram(raw_time, {"question": "两场共多少小时？", "expected_answer": r"\(1.5\)小时"})
        self.assertIsNotNone(diag_time)
        self.assertTrue(diag_time["verified"])
        self.assertFalse(diag_time["answer_conflict"])

        # Fallback path without check: 1.5小时 vs 90分 matches; 2盒 vs 24个 does not falsely conflict; 1.5小时 vs 120分 conflicts.
        raw_no_check = {
            "title": "对比图",
            "idea": "看图核对",
            "conditions": [],
            "answer": "90分",
            "steps": [{"label": "步骤1", "text": "共90分", "focus": ["p1"]}],
            "diagram": {
                "kind": "motion_diagram",
                "points": [{"id": "p1", "pos": 0.0, "label": "起"}, {"id": "p2", "pos": 1.0, "label": "终"}],
                "tracks": [{"id": "t1", "from_pos": 0.0, "to_pos": 1.0, "label": "90分", "role": "known"}],
            },
        }
        d_ok, _ = diagrams.build_diagram(raw_no_check, {"question": "共多久？", "expected_answer": r"\(1.5\)小时"})
        self.assertFalse(d_ok["answer_conflict"])
        d_mismatch, _ = diagrams.build_diagram({**raw_no_check, "answer": "120分"}, {"question": "共多久？", "expected_answer": r"\(1.5\)小时"})
        self.assertTrue(d_mismatch["answer_conflict"])
        d_count, _ = diagrams.build_diagram({**raw_no_check, "answer": "24个"}, {"question": "可以装几盒？", "expected_answer": "2盒"})
        self.assertFalse(d_count["answer_conflict"])

    def test_source_include_images_false_matches_key_and_caches_file_hash(self):
        diagrams._cached_file_sha256.cache_clear()
        owner = self.client.get('/api/me').json()['user']['user_id']
        auth = {"user_id": owner}
        with app.db() as c:
            _, _, full_images, full_key = diagrams.source(c, self.ident, 'q1', auth, include_images=True)
            _, _, fast_images, fast_key = diagrams.source(c, self.ident, 'q1', auth, include_images=False)
        self.assertEqual(fast_key, full_key, "include_images=False must produce identical source_key")
        self.assertEqual(fast_images, [])
        self.assertTrue(len(full_images) >= 1)

        # Repeated GET /diagram polling hits _cached_file_sha256 without re-hashing disk bytes.
        before_hits = diagrams._cached_file_sha256.cache_info().hits
        res1 = self.client.get(self.url)
        res2 = self.client.get(self.url)
        self.assertEqual(res1.status_code, 200)
        self.assertEqual(res2.status_code, 200)
        self.assertGreaterEqual(diagrams._cached_file_sha256.cache_info().hits, before_hits + 2)


if __name__ == '__main__':
    unittest.main()
