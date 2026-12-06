"""Blank-paper workflow regressions. All model requests are replaced locally."""
import copy
import io
import json
import os
import tempfile
import threading
import time
import unittest
import uuid
import zipfile
from pathlib import Path
from unittest.mock import patch

import app
import papers
import manage
from fastapi.testclient import TestClient
from PIL import Image

SOLUTION = {"questions": [
    {"number": "1", "question": r"\(\frac{3}{4}+\frac{1}{6}\)", "expected_answer": r"\(\frac{11}{12}\)", "steps": [r"通分得 \(\frac{9}{12}+\frac{2}{12}=\frac{11}{12}\)。"], "requires_visual": False, "state": "ready", "anchor_ids": [1]},
    {"number": "2", "question": "图形缺失，求面积", "expected_answer": "", "steps": [], "state": "needs_input", "reason": "请补充图形", "anchor_ids": []}
], "warnings": []}
ANCHORS = [{"id": 1, "text": "3/4+1/6", "bbox": {"x": .1, "y": .1, "width": .4, "height": .2}}]


def model_response(*args, **kwargs):
    if args[1] == 'paper_identify':
        value = copy.deepcopy(SOLUTION)
        for q in value['questions']:
            if q['state'] == 'ready':
                q.update(state='stale', expected_answer='', steps=[])
        return value
    number = json.loads(args[2].split('\n目标题目：', 1)[1])['number']
    return {'questions': [copy.deepcopy(next(q for q in SOLUTION['questions'] if q['number'] == number))], 'warnings': []}


def photo():
    buffer = io.BytesIO()
    Image.new('RGB', (600, 900), 'white').save(buffer, 'JPEG')
    return buffer.getvalue()


def pdf():
    buffer = io.BytesIO()
    images = [Image.new('RGB', (300, 450), color) for color in ('white', 'gray')]
    images[0].save(buffer, 'PDF', save_all=True, append_images=images[1:])
    for image in images:
        image.close()
    return buffer.getvalue()


class PaperTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        for name, value in (("DATA", Path(self.temp.name)), ("DB", Path(self.temp.name)/'homework.sqlite3')):
            patcher = patch.object(app, name, value)
            patcher.start()
            self.addCleanup(patcher.stop)
        patcher = patch.dict(os.environ, {"ADMIN_PASSWORD_HASH": app.hash_password('offline-paper-password'), "DEEPSEEK_API_KEY": 'offline-paper-placeholder', "COOKIE_SECURE": 'false', "PUBLIC_ORIGIN": ''})
        patcher.start()
        self.addCleanup(patcher.stop)
        for name, value in (("detect_anchors", lambda _: copy.deepcopy(ANCHORS)), ("upright_photo", lambda image: image.copy())):
            patcher = patch.object(app, name, side_effect=value)
            patcher.start()
            self.addCleanup(patcher.stop)
        self.model = patch.object(app, 'model_call', side_effect=model_response).start()
        self.addCleanup(patch.stopall)
        self.context = TestClient(app.app)
        self.client = self.context.__enter__()
        self.addCleanup(self.context.__exit__, None, None, None)
        login = self.client.post('/api/login', json={'username': 'admin', 'password': 'offline-paper-password'})
        self.client.headers['X-CSRF-Token'] = login.json()['csrf']
        self.owner = self.client.get('/api/me').json()['user']['user_id']

    def submit(self, key=None, raw=None, name='paper.jpg'):
        return self.client.post('/api/papers', data={'submit_key': key or uuid.uuid4().hex, 'title': '分数练习', 'grade': '五年级'}, files=[('files', (name, raw or photo(), 'application/pdf' if name.endswith('.pdf') else 'image/jpeg'))])

    def wait(self, ident):
        for _ in range(160):
            result = self.client.get('/api/papers/'+ident).json()
            if result['status'] not in papers.BUSY:
                return result
            time.sleep(.025)
        self.fail('paper worker did not finish')

    def ready(self):
        response = self.submit()
        self.assertEqual(response.status_code, 202, response.text)
        result = self.wait(response.json()['id'])
        self.assertEqual(result['status'], 'ready', result)
        return result

    def body(self, paper, **updates):
        q = paper['questions'][0]
        return {'revision': paper['revision'], 'request_key': uuid.uuid4().hex, 'question_id': q['id'], 'page': q['page'], 'number': q['number'], 'question': q['question'], 'bbox': q['bbox'], 'mode': 'text', **updates}

    def test_independent_upload_pdf_and_idempotency_without_students(self):
        key = uuid.uuid4().hex
        response = self.submit(key, pdf(), 'paper.pdf')
        self.assertEqual(response.status_code, 202, response.text)
        paper = self.wait(response.json()['id'])
        self.assertEqual(len(paper['pages']), 2)
        self.assertEqual(len(paper['questions']), 4)
        self.assertTrue(all(p['completed'] for p in paper['pages']))
        listed = self.client.get('/api/papers').json()
        self.assertEqual(listed[0]['cover_page_id'], paper['pages'][0]['id'])
        self.assertEqual(paper['questions'][0]['state'], 'ready')
        self.assertIsNotNone(paper['questions'][0]['bbox'])
        self.assertEqual(paper['questions'][1]['expected_answer'], '')
        self.assertEqual(self.submit(key, pdf(), 'paper.pdf').json()['id'], paper['id'])
        self.assertEqual(self.model.call_count, 4)
        with app.db() as c:
            self.assertEqual(c.execute('SELECT COUNT(*) FROM students').fetchone()[0], 0)
            self.assertEqual(c.execute('SELECT COUNT(*) FROM jobs').fetchone()[0], 0)
            self.assertEqual(c.execute('SELECT COUNT(*) FROM papers').fetchone()[0], 1)
        self.assertTrue(self.client.get('/api/paper-images/'+paper['pages'][0]['id']+'?variant=original').content.startswith(b'%PDF-'))

    def test_single_resolve_is_stable_and_duplicate_key_never_calls_again(self):
        paper = self.ready()
        body = self.body(paper)
        other = copy.deepcopy(paper['questions'][1])
        self.model.return_value = None
        self.model.side_effect = lambda *a, **k: {'questions': [copy.deepcopy(SOLUTION['questions'][0])], 'warnings': []}
        response = self.client.post('/api/papers/'+paper['id']+'/solve', json=body)
        self.assertEqual(response.status_code, 200, response.text)
        solved = response.json()
        self.assertEqual(solved['questions'][0]['id'], body['question_id'])
        self.assertEqual(solved['questions'][1], other)
        calls = self.model.call_count
        duplicate = self.client.post('/api/papers/'+paper['id']+'/solve', json=body)
        self.assertEqual(duplicate.status_code, 200)
        self.assertEqual(self.model.call_count, calls)
        body['question'] = '1+1'
        self.assertEqual(self.client.post('/api/papers/'+paper['id']+'/solve', json=body).status_code, 409)
        self.assertEqual(self.client.get(f"/api/papers/{paper['id']}/actions/{body['request_key']}").json()['status'], 'done')

    def test_exact_page_cache_is_free_and_keeps_independent_question_ids(self):
        with patch.dict(SOLUTION, questions=SOLUTION['questions'][:1]):
            first = self.ready()
            calls = self.model.call_count
            uploaded = self.client.post('/api/papers', data={'submit_key': uuid.uuid4().hex, 'title': '重复页', 'grade': '五年级'}, files=[('files', ('one.jpg', photo(), 'image/jpeg')), ('files', ('two.jpg', photo(), 'image/jpeg'))])
            self.assertEqual(uploaded.status_code, 202, uploaded.text)
            reused = self.wait(uploaded.json()['id'])
        self.assertEqual(self.model.call_count, calls)
        self.assertFalse(first['pages'][0]['reused'])
        self.assertTrue(reused['pages'][0]['reused'])
        self.assertTrue(reused['pages'][1]['reused'])
        self.assertEqual([q['page'] for q in reused['questions']], [1, 2])
        self.assertEqual(len({q['id'] for q in first['questions']+reused['questions']}), 3)
        self.assertEqual(reused['calls'], [])
        original, copied = first['questions'][0], reused['questions'][0]
        self.assertNotEqual(original['id'], copied['id'])
        self.assertEqual({**original, 'id': copied['id']}, copied)
        deleted = self.client.request('DELETE', '/api/papers/'+first['id'], json={'revision': first['revision']})
        self.assertEqual(deleted.status_code, 200)
        self.assertEqual(self.client.get('/api/papers/'+reused['id']).json()['questions'], reused['questions'])

    def test_cache_requires_complete_page_and_same_owner(self):
        self.ready()  # A needs_input question makes the whole page ineligible.
        calls = self.model.call_count
        self.ready()
        self.assertGreater(self.model.call_count, calls)
        with patch.dict(SOLUTION, questions=SOLUTION['questions'][:1]):
            first = self.ready()
            with app.db() as c:
                c.execute('INSERT INTO users(id,username,display_name,password_hash,created) VALUES(?,?,?,?,?)', ('other', 'other', '另一老师', 'unused', time.time()))
                c.execute('UPDATE papers SET user_id=? WHERE id=?', ('other', first['id']))
            calls = self.model.call_count
            fresh = self.ready()
        self.assertGreater(self.model.call_count, calls)
        self.assertFalse(fresh['pages'][0]['reused'])

    def test_cache_key_tracks_input_grade_prompts_and_model_profile(self):
        paper, image = {'grade': '五年级'}, photo()
        key = papers.page_cache_key(paper, image)
        self.assertNotEqual(key, papers.page_cache_key({'grade': '四年级'}, image))
        self.assertNotEqual(key, papers.page_cache_key(paper, image+b'changed'))
        for name in ('IDENTIFY_PROMPT', 'SOLVE_PROMPT', 'CACHE_VERSION'):
            with self.subTest(name=name), patch.object(papers, name, getattr(papers, name)+'changed'):
                self.assertNotEqual(key, papers.page_cache_key(paper, image))
        for name in ('DEEPSEEK_MODEL', 'DEEPSEEK_BASE_URL'):
            with self.subTest(name=name), patch.dict(os.environ, {name: 'changed'}):
                self.assertNotEqual(key, papers.page_cache_key(paper, image))

    def test_visual_and_unclassified_pages_do_not_reuse_cache(self):
        for text in ('如图，求阴影面积', '小明有3个苹果，吃了2个，还剩几个'):
            question = {**SOLUTION['questions'][0], 'question': text, 'expected_answer': '1', 'steps': ['3-2=1']}
            if '如图' not in text:
                question.pop('requires_visual')
            with self.subTest(question=text), patch.dict(SOLUTION, questions=[question]):
                first = self.ready()
                self.assertTrue(first['questions'][0]['requires_visual'])
                with app.db() as c:
                    self.assertEqual(c.execute('SELECT cache_eligible FROM paper_pages WHERE paper_id=?', (first['id'],)).fetchone()[0], 0)
                    c.execute('UPDATE paper_pages SET cache_eligible=1 WHERE paper_id=?', (first['id'],))
                calls = self.model.call_count
                second = self.ready()
                self.assertEqual(self.model.call_count-calls, 2)
                self.assertFalse(second['pages'][0]['reused'])

    def test_auto_and_text_resolve_send_local_diagram_with_full_page(self):
        anchors = [{'id': i+1, 'text': '如图，求阴影面积', 'bbox': {'x': .1, 'y': y, 'width': .7, 'height': .04}} for i, y in enumerate((.1, .4))]
        questions = [{**SOLUTION['questions'][0], 'number': str(i+1), 'question': '如图，求阴影面积', 'requires_visual': True, 'anchor_ids': [i+1]} for i in range(2)]
        with patch.dict(SOLUTION, questions=questions), patch.object(app, 'detect_anchors', return_value=anchors):
            paper = self.ready()
            calls = [call for call in self.model.call_args_list if call.args[1] == 'paper_question']
            self.assertEqual(len(calls), 2)
            for call in calls:
                self.assertEqual(len(call.args[3]), 2)
                with Image.open(io.BytesIO(call.args[3][0])) as crop, Image.open(io.BytesIO(call.args[3][1])) as whole:
                    self.assertEqual(crop.width, whole.width)
                    self.assertLess(crop.height, whole.height)
            self.model.side_effect = lambda *a, **k: {'questions': [copy.deepcopy(questions[0])], 'warnings': []}
            corrected = self.client.post('/api/papers/'+paper['id']+'/solve', json=self.body(paper))
            self.assertEqual(corrected.status_code, 200, corrected.text)
            self.assertEqual(len(self.model.call_args.args[3]), 2)
            self.assertTrue(corrected.json()['questions'][0]['requires_visual'])

    def test_legacy_partial_page_can_resume_without_visual_metadata(self):
        paper = self.ready()
        with app.db() as c:
            row = c.execute('SELECT id,result FROM paper_pages WHERE paper_id=?', (paper['id'],)).fetchone()
            result = json.loads(row['result'])
            for question in result['questions']:
                question.pop('requires_visual', None)
            result['questions'][0].update(state='failed', expected_answer='', steps=[])
            c.execute('UPDATE paper_pages SET result=? WHERE id=?', (json.dumps(result), row['id']))
            c.execute("UPDATE papers SET status='failed' WHERE id=?", (paper['id'],))
        retry = self.client.post('/api/papers/'+paper['id']+'/retry', json={'revision': paper['revision'], 'request_key': uuid.uuid4().hex})
        self.assertEqual(retry.status_code, 202, retry.text)
        ready = self.wait(paper['id'])
        self.assertEqual(ready['status'], 'ready', ready)
        self.assertTrue(ready['questions'][0]['requires_visual'])

    def test_failed_correction_invalidates_all_same_owner_copies(self):
        with patch.dict(SOLUTION, questions=SOLUTION['questions'][:1]):
            first, reused = self.ready(), self.ready()
            self.assertTrue(reused['pages'][0]['reused'])
            self.model.side_effect = ValueError('offline model failure')
            corrected = self.client.post('/api/papers/'+reused['id']+'/solve', json=self.body(reused, question='更正后的条件'))
            self.assertEqual(corrected.status_code, 502)
            with app.db() as c:
                self.assertEqual([r[0] for r in c.execute('SELECT cache_eligible FROM paper_pages')], [0, 0])
            self.model.side_effect = model_response
            calls = self.model.call_count
            fresh = self.ready()
        self.assertGreater(self.model.call_count, calls)
        self.assertFalse(fresh['pages'][0]['reused'])
        self.assertEqual(self.client.get('/api/papers/'+first['id']).json()['questions'], first['questions'])

    def test_marker_move_keeps_cache_but_crop_and_delete_disable_it(self):
        with patch.dict(SOLUTION, questions=SOLUTION['questions'][:1]):
            first = self.ready()
            q = first['questions'][0]
            moved = self.client.put(f"/api/papers/{first['id']}/questions/{q['id']}/location", json={'revision': first['revision'], 'bbox': q['bbox'], 'answer_position': {'x': .7, 'y': .4}})
            self.assertEqual(moved.status_code, 200, moved.text)
            reused = self.ready()
            self.assertTrue(reused['pages'][0]['reused'])
            self.assertIsNone(reused['questions'][0]['answer_position'])
            cropped = self.client.put(f"/api/papers/{first['id']}/questions/{q['id']}/location", json={'revision': moved.json()['revision'], 'bbox': {'x': .2, 'y': .2, 'width': .4, 'height': .2}})
            self.assertEqual(cropped.status_code, 200)
            fresh = self.ready()
            self.assertFalse(fresh['pages'][0]['reused'])
            deleted = self.client.request('DELETE', f"/api/papers/{fresh['id']}/questions/{fresh['questions'][0]['id']}", json={'revision': fresh['revision']})
            self.assertEqual(deleted.status_code, 200)
            with app.db() as c:
                self.assertEqual({r[0] for r in c.execute('SELECT cache_eligible FROM paper_pages')}, {0})

    def test_failed_resolve_preserves_correction_and_requires_new_explicit_request(self):
        paper = self.ready()
        body = self.body(paper, question=r'\(\frac{1}{2}+\frac{1}{3}\)')
        self.model.side_effect = ValueError('offline model failure')
        response = self.client.post('/api/papers/'+paper['id']+'/solve', json=body)
        self.assertEqual(response.status_code, 502)
        failed = self.client.get('/api/papers/'+paper['id']).json()
        self.assertEqual(failed['questions'][0]['question'], body['question'])
        self.assertEqual(failed['questions'][0]['state'], 'failed')
        self.assertEqual(failed['questions'][1], paper['questions'][1])
        calls = self.model.call_count
        self.assertEqual(self.client.post('/api/papers/'+paper['id']+'/solve', json=body).status_code, 200)
        self.assertEqual(self.model.call_count, calls)
        corrected = copy.deepcopy(SOLUTION['questions'][0])
        corrected.update(question=body['question'], expected_answer=r'\(\frac{5}{6}\)', steps=[r'通分：\(\frac{3}{6}+\frac{2}{6}=\frac{5}{6}\)。'])
        self.model.side_effect = lambda *a, **k: {'questions': [corrected], 'warnings': []}
        body.update(revision=failed['revision'], request_key=uuid.uuid4().hex)
        response = self.client.post('/api/papers/'+paper['id']+'/solve', json=body)
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json()['questions'][0]['state'], 'ready')

    def test_partial_failure_retry_only_remaining_page(self):
        invocations = []
        def simulate(*args, **kwargs):
            invocations.append((args[1], kwargs['photo_id']))
            if len(invocations) == 3:
                raise ValueError('page two failed')
            return model_response(*args, **kwargs)
        self.model.side_effect = simulate
        response = self.submit(raw=pdf(), name='paper.pdf')
        failed = self.wait(response.json()['id'])
        self.assertEqual(failed['status'], 'failed')
        self.assertEqual([p['completed'] for p in failed['pages']], [True, False])
        first = copy.deepcopy(failed['questions'])
        self.client.post(f"/api/papers/{failed['id']}/retry", json={'revision': failed['revision'], 'request_key': uuid.uuid4().hex})
        ready = self.wait(failed['id'])
        self.assertEqual(ready['status'], 'ready')
        self.assertEqual(ready['questions'][:2], first)
        first_id, second_id = [p['id'] for p in failed['pages']]
        self.assertEqual(invocations, [('paper_identify', first_id), ('paper_question', first_id), ('paper_identify', second_id), ('paper_identify', second_id), ('paper_question', second_id)])

    def test_question_parallel_progress_and_stable_order(self):
        started, release, finished = threading.Event(), threading.Event(), threading.Event()
        self.addCleanup(release.set)
        def simulate(*args, **kwargs):
            if args[1] == 'paper_identify':
                return {'questions': [{'number': str(i), 'question': f'{i}+{i}', 'state': 'stale'} for i in range(1, 4)], 'warnings': []}
            target = json.loads(args[2].split('\n目标题目：', 1)[1])
            number = int(target['number'])
            self.assertEqual(len(args[3]), 1, 'each question retains full-page context')
            if number == 1:
                started.set()
                self.assertTrue(release.wait(3))
            else:
                self.assertTrue(started.wait(3))
                finished.set()
            return {'questions': [{'number': 'wrong model number', 'question': 'wrong model transcription', 'state': 'ready', 'expected_answer': str(number*2), 'steps': [f'{number}+{number}={number*2}']}], 'warnings': []}
        self.model.side_effect = simulate
        response = self.submit()
        try:
            self.assertTrue(finished.wait(3), 'another question finishes while the first is waiting')
            for _ in range(100):
                current = self.client.get('/api/papers/'+response.json()['id']).json()
                if any(q['state'] == 'ready' for q in current['questions']):
                    break
                time.sleep(.01)
            self.assertEqual(current['status'], 'processing')
            self.assertTrue(current['pages'][0]['identified'])
            self.assertFalse(current['pages'][0]['completed'])
            self.assertEqual(current['questions'][0]['state'], 'stale')
            ids = [q['id'] for q in current['questions']]
        finally:
            release.set()
        ready = self.wait(response.json()['id'])
        self.assertEqual(ready['status'], 'ready', ready)
        self.assertEqual([q['id'] for q in ready['questions']], ids)
        self.assertEqual([q['number'] for q in ready['questions']], ['1', '2', '3'])
        self.assertEqual([q['question'] for q in ready['questions']], ['1+1', '2+2', '3+3'])
        self.assertEqual([q['expected_answer'] for q in ready['questions']], ['2', '4', '6'])

    def test_failed_question_drains_inflight_success_and_retry_skips_it(self):
        second_started, release = threading.Event(), threading.Event()
        self.addCleanup(release.set)
        invocations = []
        stop_signals = []
        fail = True
        def simulate(*args, **kwargs):
            if args[1] == 'paper_identify':
                invocations.append('identify')
                return {'questions': [{'number': str(i), 'question': f'{i}+{i}', 'state': 'stale'} for i in range(1, 4)], 'warnings': []}
            number = int(json.loads(args[2].split('\n目标题目：', 1)[1])['number'])
            invocations.append(number)
            if fail and number == 1:
                stop_signals.append(kwargs['stop_event'])
                self.assertTrue(second_started.wait(3))
                raise ValueError('offline question failure')
            if fail and number == 2:
                second_started.set()
                self.assertTrue(release.wait(3))
            return {'questions': [{'number': str(number), 'question': f'{number}+{number}', 'state': 'ready', 'expected_answer': str(number*2), 'steps': ['离线模拟解答']}], 'warnings': []}
        self.model.side_effect = simulate
        with patch.object(app, 'MODEL_CONCURRENCY', 2):
            response = self.submit()
            try:
                self.assertTrue(second_started.wait(3))
                self.assertTrue(stop_signals[0].wait(3))
            finally:
                release.set()
            failed = self.wait(response.json()['id'])
        self.assertEqual(failed['status'], 'failed', failed)
        self.assertEqual([q['state'] for q in failed['questions']], ['failed', 'ready', 'stale'])
        self.assertEqual(invocations, ['identify', 1, 2], 'failure stops dispatching new paid questions')
        ids = [q['id'] for q in failed['questions']]
        fail = False
        key = uuid.uuid4().hex
        retry = {'revision': failed['revision'], 'request_key': key}
        self.assertEqual(self.client.post(f"/api/papers/{failed['id']}/retry", json=retry).status_code, 202)
        ready = self.wait(failed['id'])
        self.assertEqual(ready['status'], 'ready', ready)
        self.assertEqual([q['id'] for q in ready['questions']], ids)
        self.assertCountEqual(invocations, ['identify', 1, 2, 1, 3])
        calls = self.model.call_count
        self.client.post(f"/api/papers/{failed['id']}/retry", json=retry)
        self.assertEqual(self.model.call_count, calls, 'repeated retry key never charges again')

    def test_five_parallel_questions_isolate_format_failures_and_retry_only_failed(self):
        barrier, lock = threading.Barrier(papers.PAPER_SOLVE_CONCURRENCY), threading.Lock()
        active = peak = 0
        attempts = []
        fail = True
        def simulate(*args, **kwargs):
            nonlocal active, peak
            if args[1] == 'paper_identify':
                return {'questions': [{'number': str(n), 'question': f'{n}+{n}', 'state': 'stale'} for n in range(1, 8)], 'warnings': []}
            number = int(json.loads(args[2].split('\n目标题目：', 1)[1])['number'])
            with lock:
                attempts.append(number)
                active += 1
                peak = max(peak, active)
            try:
                if fail and number <= papers.PAPER_SOLVE_CONCURRENCY:
                    barrier.wait(3)
                if fail and number == 2:
                    raise app.ModelOutputError('模型返回内容无法读取')
                steps = [{'text': 'PRIVATE_RESPONSE_SECRET'}] if fail and number == 1 else ['离线解答']
                q = {'number': str(number), 'question': f'{number}+{number}', 'state': 'ready', 'expected_answer': str(2*number), 'steps': steps}
                if fail and number == 1:
                    q['PRIVATE_FIELD_SECRET'] = 'PRIVATE_VALUE_SECRET'
                return {'questions': [q], 'warnings': []}
            finally:
                with lock:
                    active -= 1
        self.model.side_effect = simulate
        with self.assertLogs('autograde.model', level='WARNING') as logs:
            response = self.submit()
            failed = self.wait(response.json()['id'])
        self.assertEqual(peak, 3)
        self.assertCountEqual(attempts, range(1, 8), 'one malformed answer does not stop new questions')
        self.assertEqual(failed['status'], 'failed')
        self.assertEqual([q['state'] for q in failed['questions']], ['failed', 'failed', 'ready', 'ready', 'ready', 'ready', 'ready'])
        self.assertIn('解题步骤', failed['questions'][0]['reason'])
        self.assertFalse(failed['pages'][0]['completed'])
        self.assertIn('questions.0.steps.0', '\n'.join(logs.output))
        self.assertIn('string_type', '\n'.join(logs.output))
        self.assertNotIn('PRIVATE_RESPONSE_SECRET', '\n'.join(logs.output))
        self.assertNotIn('PRIVATE_FIELD_SECRET', '\n'.join(logs.output))
        self.assertNotIn('PRIVATE_VALUE_SECRET', '\n'.join(logs.output))
        ids = [q['id'] for q in failed['questions']]
        fail = False
        self.client.post(f"/api/papers/{failed['id']}/retry", json={'revision': failed['revision'], 'request_key': uuid.uuid4().hex})
        ready = self.wait(failed['id'])
        self.assertEqual(ready['status'], 'ready', ready)
        self.assertEqual([q['id'] for q in ready['questions']], ids)
        self.assertCountEqual(attempts, [1, 2, 3, 4, 5, 6, 7, 1, 2])

    def test_question_format_failure_does_not_skip_next_page(self):
        first_page = None
        def simulate(*args, **kwargs):
            nonlocal first_page
            first_page = first_page or kwargs['photo_id']
            if args[1] == 'paper_question' and kwargs['photo_id'] == first_page:
                raise app.ModelOutputError('当前题格式无效')
            return model_response(*args, **kwargs)
        self.model.side_effect = simulate
        response = self.submit(raw=pdf(), name='paper.pdf')
        paper = self.wait(response.json()['id'])
        self.assertEqual(paper['status'], 'failed')
        self.assertEqual([p['completed'] for p in paper['pages']], [False, True])
        self.assertEqual([q['state'] for q in paper['questions']], ['failed', 'needs_input', 'ready', 'needs_input'])
        self.assertEqual(self.model.call_count, 4)

    def test_invalid_json_records_usage_and_safe_response_diagnostics(self):
        paper = self.ready()
        response = app.httpx.Response(200, json={'id': 'offline-response', 'model': 'offline', 'usage': {'prompt_tokens': 10, 'completion_tokens': 20}, 'choices': [{'finish_reason': 'stop', 'message': {'content': '{PRIVATE_RESPONSE_SECRET}'}}]})
        with self.assertLogs('autograde.model', level='WARNING') as logs, patch.object(app.httpx.Client, 'post', return_value=response) as post:
            with self.assertRaises(app.ModelOutputError):
                app.request_model(None, 'paper_question', 'offline', [], paper['pages'][0]['id'], paper_id=paper['id'], question_id=paper['questions'][0]['id'])
        text = '\n'.join(logs.output)
        self.assertIn('offline-response', text)
        self.assertIn(paper['questions'][0]['id'], text)
        self.assertIn('line=1 column=', text)
        self.assertIn('reason=Expecting property name enclosed in double quotes', text)
        self.assertNotIn('PRIVATE_RESPONSE_SECRET', text)
        self.assertEqual(post.call_count, 1, 'malformed output is never automatically requested again')
        self.assertEqual(self.client.get('/api/account/usage').json()['calls'], 1)
        call = self.client.get('/api/papers/'+paper['id']).json()['calls'][0]
        self.assertEqual(call['question_id'], paper['questions'][0]['id'])
        self.assertEqual(call['response_id'], 'offline-response')

    def test_identification_unrecoverable_json_reports_phase_without_retry(self):
        content = '{questions:[{"number":"23","question":"PRIVATE_RESPONSE_SECRET"}]}'
        response = app.httpx.Response(200, json={'id': 'offline-identify', 'usage': {'prompt_tokens': 10, 'completion_tokens': 20}, 'choices': [{'finish_reason': 'stop', 'message': {'content': content}}]})
        self.model.side_effect = lambda *a, **k: app.request_model(*a, **k)
        with self.assertLogs('autograde.model', level='WARNING') as logs, patch.object(app.httpx.Client, 'post', return_value=response) as post:
            submitted = self.client.request('POST', '/api/papers', data={'submit_key': uuid.uuid4().hex, 'title': '几何试卷', 'grade': '五年级'}, files=[('files', ('geometry.jpg', photo(), 'image/jpeg'))])
            self.assertEqual(submitted.status_code, 202, submitted.text)
            paper = self.wait(submitted.json()['id'])
        self.assertEqual(paper['status'], 'failed')
        self.assertIn('第1页题目识别失败', paper['error'])
        self.assertEqual(paper['questions'], [])
        self.assertFalse(paper['pages'][0]['identified'])
        self.assertEqual(post.call_count, 1)
        self.assertEqual(len(paper['calls']), 1, 'usage is recorded even if no questions can be parsed')
        text = '\n'.join(logs.output)
        self.assertIn('reason=Expecting property name enclosed in double quotes', text)
        self.assertIn('"category": "json"', text)
        self.assertNotIn('PRIVATE_RESPONSE_SECRET', text)

    def test_identification_repairs_single_backslash_latex_without_wasting_call(self):
        paper_id = self.ready()['id']
        content = r'{"questions":[{"number":"23","question":"已知 \(BD=\frac{2}{3}CB\)，求 \(1\div 2 \times 3\)","requires_visual":false,"state":"stale","anchor_ids":[]}],"warnings":[]}'
        response = app.httpx.Response(200, json={'id': 'offline-identify-latex', 'usage': {'prompt_tokens': 10, 'completion_tokens': 20}, 'choices': [{'finish_reason': 'stop', 'message': {'content': content}}]})
        with patch.object(app.httpx.Client, 'post', return_value=response) as post:
            parsed = app.request_model(None, 'paper_identify', 'offline', [], None, paper_id=paper_id)
        self.assertEqual(post.call_count, 1)
        self.assertEqual(parsed['questions'][0]['question'], r'已知 \(BD=\frac{2}{3}CB\)，求 \(1\div 2 \times 3\)')

    def test_embedded_visual_answer_conflict_downgrades_question_and_blocks_cache(self):
        raw = {
            'questions': [{
                'number': '1',
                'question': '男生36人，比女生2倍多6人，求女生人数',
                'expected_answer': '18人',
                'idea': '减去6人除以2',
                'relations': ['2×女生+6=36'],
                'steps': ['36-6=30', '错误算出18人'],
                'requires_visual': False,
                'state': 'ready',
                'anchor_ids': [],
                'visual': {
                    'title': '线段图',
                    'diagram': {
                        'kind': 'tape_diagram',
                        'unit': '人',
                        'bars': [{'id': 'b1', 'label': '女生', 'segments': [{'id': 's1', 'parts': 1, 'text': '?', 'role': 'target'}]}],
                        'check': {'equation': '2*x + 6 = 36', 'solve_for': 'x', 'answer_expr': 'x'},
                    },
                },
            }],
            'warnings': [],
        }
        checked = papers.checked_solution(raw, 1)
        q = checked['questions'][0]
        self.assertEqual(q['state'], 'needs_input')
        self.assertEqual(q['expected_answer'], '')
        self.assertIsNone(q['diagram'])
        self.assertIn('不一致', q['reason'])
        self.assertFalse(papers.is_page_cacheable(checked))

    def test_math_json_prompt_examples_preserve_latex(self):
        for prompt in (papers.IDENTIFY_PROMPT, papers.SOLVE_PROMPT):
            example = json.loads(prompt.split('例如 ', 1)[1].split('；', 1)[0])
            self.assertEqual(example['question'], r'已知 \(BD=\frac{2}{3}CB\)，求面积。')

    def test_blank_page_does_not_request_a_solution(self):
        self.model.side_effect = lambda *a, **k: {'questions': [], 'warnings': ['空白页']}
        paper = self.ready()
        self.assertEqual(paper['questions'], [])
        self.assertTrue(paper['pages'][0]['completed'])
        self.assertEqual([call.args[1] for call in self.model.call_args_list], ['paper_identify'])

    def test_paper_solving_uses_high_effort_and_identification_uses_low(self):
        paper = self.ready()
        response = app.httpx.Response(200, json={'choices': [{'finish_reason': 'stop', 'message': {'content': '{}'}}]})
        for kind, effort in [('paper_identify', 'low'), ('paper_solve', 'high'), ('paper_question', 'high'), ('paper_resolve', 'high')]:
            with self.subTest(kind=kind), patch.object(app.httpx.Client, 'post', return_value=response) as post:
                app.request_model(None, kind, 'offline', [], paper['pages'][0]['id'], paper_id=paper['id'])
                body = post.call_args.kwargs['json']
                self.assertEqual(body['reasoning_effort'], effort)
                self.assertEqual(body['thinking'], {'type': 'enabled'})

    def test_model_output_math_validation_and_placeholder_guard(self):
        value = copy.deepcopy(SOLUTION)
        value['questions'][0]['expected_answer'] = r'\(\frac{1}{2}\)'
        checked = papers.checked_solution(value, 1, ANCHORS)
        self.assertEqual(checked['questions'][0]['state'], 'needs_input')
        self.assertEqual(checked['questions'][0]['steps'], [])
        value['questions'][0]['question'] = '(1)1/2+1/3；(2)1/4+1/5'
        self.assertIn('多道独立小问', papers.checked_solution(value, 1, ANCHORS)['questions'][0]['reason'])
        paper = self.ready()
        body = self.body(paper, question=r'\frac{1}{\placeholder{}}')
        calls = self.model.call_count
        self.assertEqual(self.client.post('/api/papers/'+paper['id']+'/solve', json=body).status_code, 422)
        self.assertEqual(self.model.call_count, calls)

    def test_position_viewing_and_question_deletion_are_free(self):
        paper = self.ready()
        q = paper['questions'][0]
        calls = self.model.call_count
        for _ in range(2):
            self.assertEqual(self.client.get('/api/papers/'+paper['id']).json()['revision'], paper['revision'])
        body = {'revision': paper['revision'], 'bbox': {'x': .2, 'y': .2, 'width': .4, 'height': .2}, 'answer_position': {'x': .7, 'y': .4}}
        moved = self.client.put(f"/api/papers/{paper['id']}/questions/{q['id']}/location", json=body)
        self.assertEqual(moved.status_code, 200, moved.text)
        self.assertEqual(moved.json()['questions'][0]['state'], 'ready')
        self.assertEqual(moved.json()['questions'][0]['steps'], q['steps'])
        self.assertEqual(self.client.put(f"/api/papers/{paper['id']}/questions/{q['id']}/location", json=body).status_code, 409)
        deleted = self.client.request('DELETE', f"/api/papers/{paper['id']}/questions/{q['id']}", json={'revision': moved.json()['revision']})
        self.assertEqual(deleted.json()['questions'], paper['questions'][1:])
        self.assertEqual(self.model.call_count, calls)

    def test_manual_add_and_image_recognition_keep_existing_questions(self):
        paper = self.ready()
        self.model.side_effect = lambda *a, **k: {'questions': [copy.deepcopy(SOLUTION['questions'][0])], 'warnings': []}
        body = self.body(paper, question_id=None, number='3', question='3/4+1/6')
        added = self.client.post('/api/papers/'+paper['id']+'/solve', json=body)
        self.assertEqual(added.status_code, 200, added.text)
        result = added.json()
        self.assertEqual(result['questions'][:2], paper['questions'])
        self.assertEqual(len(result['questions']), 3)
        body = self.body(result, mode='image', bbox={'x': .1, 'y': .1, 'width': .5, 'height': .4})
        recognized = self.client.post('/api/papers/'+paper['id']+'/solve', json=body)
        self.assertEqual(recognized.status_code, 200, recognized.text)
        self.assertEqual(len(self.model.call_args.args[3]), 2)
        self.assertEqual(recognized.json()['questions'][0]['bbox_source'], 'teacher')

    def test_teacher_isolation_csrf_and_private_images(self):
        paper = self.ready()
        with app.db() as c:
            c.execute('INSERT INTO users(id,username,display_name,password_hash,created) VALUES(?,?,?,?,?)', ('other', 'other', '另一老师', app.hash_password('offline-paper-password'), time.time()))
        other = TestClient(app.app)
        login = other.post('/api/login', json={'username': 'other', 'password': 'offline-paper-password'})
        other.headers['X-CSRF-Token'] = login.json()['csrf']
        self.assertEqual(other.get('/api/papers').json(), [])
        paths = [f"/api/papers/{paper['id']}", f"/api/papers/{paper['id']}/actions/key", '/api/paper-images/'+paper['pages'][0]['id']]
        for path in paths:
            self.assertEqual(other.get(path).status_code, 404, path)
        self.assertEqual(other.post('/api/papers/'+paper['id']+'/solve', json=self.body(paper)).status_code, 404)
        other.headers['X-CSRF-Token'] = 'invalid'
        self.assertEqual(other.post('/api/papers/'+paper['id']+'/solve', json=self.body(paper)).status_code, 403)

    def test_interruption_preserves_results_and_shared_queue_limit(self):
        paper = self.ready()
        with app.db() as c:
            c.execute("UPDATE papers SET status='solving' WHERE id=?", (paper['id'],))
            c.execute("INSERT INTO paper_actions(paper_id,request_key,payload,status) VALUES(?,?,?,'pending')", (paper['id'], 'interrupted', '{}'))
        app.recover_interrupted_jobs()
        recovered = self.client.get('/api/papers/'+paper['id']).json()
        self.assertEqual(recovered['status'], 'failed')
        self.assertEqual(recovered['questions'], paper['questions'])
        with app.db() as c:
            for i in range(5):
                c.execute("INSERT INTO papers(id,user_id,submit_key,title,grade,status,created,updated) VALUES(?,?,?,?,?,'solving',?,?)", (uuid.uuid4().hex, self.owner, uuid.uuid4().hex, '占用名额', '五年级', time.time(), time.time()))
            with self.assertRaises(Exception) as raised:
                app.queue_room(c, self.owner)
            self.assertEqual(raised.exception.status_code, 429)

    def test_usage_is_owned_and_survives_paper_deletion(self):
        paper = self.ready()
        response = app.httpx.Response(200, json={'model': 'offline', 'usage': {'prompt_tokens': 10, 'completion_tokens': 20}, 'choices': [{'finish_reason': 'stop', 'message': {'content': json.dumps(SOLUTION)}}]})
        with patch.object(app.httpx.Client, 'post', return_value=response) as post:
            app.request_model(None, 'paper_solve', 'offline', [], paper['pages'][0]['id'], paper_id=paper['id'])
            self.assertEqual(post.call_count, 1)
        with app.db() as c:
            call = c.execute('SELECT * FROM calls WHERE paper_id=?', (paper['id'],)).fetchone()
            self.assertEqual(call['user_id'], self.owner)
            self.assertIsNone(call['job_id'])
            c.execute('UPDATE users SET enabled=0 WHERE id=?', (self.owner,))
        with patch.object(app.httpx.Client, 'post') as post:
            with self.assertRaises(ValueError):
                app.request_model(None, 'paper_solve', 'offline', [], None, paper_id=paper['id'])
            post.assert_not_called()
        with app.db() as c:
            c.execute('UPDATE users SET enabled=1 WHERE id=?', (self.owner,))
        deleted = self.client.request('DELETE', '/api/papers/'+paper['id'], json={'revision': paper['revision']})
        self.assertEqual(deleted.status_code, 200)
        usage = self.client.get('/api/account/usage').json()
        self.assertEqual(usage['calls'], 1)
        self.assertEqual(usage['input_tokens'], 10)
        with app.db() as c:
            self.assertIsNone(c.execute('SELECT paper_id FROM calls').fetchone()[0])

    def test_backup_includes_original_paper_and_page_images(self):
        paper = self.ready()
        destination = Path(self.temp.name)/'paper-backup.zip'
        manage.backup(destination)
        with app.db() as c:
            paths = list(c.execute('SELECT original,full,thumb FROM paper_pages WHERE paper_id=?', (paper['id'],)).fetchone())
        with zipfile.ZipFile(destination) as archive:
            self.assertIn('homework.sqlite3', archive.namelist())
            for item in paths:
                self.assertIn(Path(item).as_posix(), archive.namelist())

    def test_failed_added_question_can_retry_same_stable_id(self):
        paper = self.ready()
        body = self.body(paper, question_id=None, number='3', question='3/4+1/6')
        self.model.side_effect = ValueError('offline failure')
        self.assertEqual(self.client.post('/api/papers/'+paper['id']+'/solve', json=body).status_code, 502)
        failed = self.client.get('/api/papers/'+paper['id']).json()
        action = self.client.get(f"/api/papers/{paper['id']}/actions/{body['request_key']}").json()
        self.assertEqual(action['status'], 'failed')
        self.assertEqual(action['question_id'], failed['questions'][-1]['id'])
        body.update(revision=failed['revision'], question_id=action['question_id'], request_key=uuid.uuid4().hex)
        self.model.side_effect = lambda *a, **k: {'questions': [copy.deepcopy(SOLUTION['questions'][0])], 'warnings': []}
        solved = self.client.post('/api/papers/'+paper['id']+'/solve', json=body)
        self.assertEqual(solved.status_code, 200, solved.text)
        self.assertEqual(len(solved.json()['questions']), 3)

    def test_embedded_visual_degrades_safely_and_sympy_verifies_equations(self):
        tape_visual = {
            'title': '和倍线段图',
            'diagram': {
                'kind': 'tape_diagram',
                'unit': '人',
                'bars': [
                    {'id': 'b1', 'label': '男生', 'segments': [{'id': 's1', 'parts': 1, 'text': '1份', 'role': 'known'}, {'id': 's2', 'parts': 1, 'text': '1份', 'role': 'known'}, {'id': 's3', 'parts': 0.5, 'text': '多6人', 'role': 'extra'}]},
                    {'id': 'b2', 'label': '女生', 'segments': [{'id': 's4', 'parts': 1, 'text': '?', 'role': 'target'}]},
                ],
                'braces': [{'id': 'br1', 'bar_id': 'b1', 'from_seg': 0, 'to_seg': 2, 'side': 'top', 'text': '共36人'}],
                'check': {'equation': '2*x + 6 = 36', 'solve_for': 'x', 'answer_expr': 'x'},
            },
            'steps': [{'label': '去多余量', 'text': r'\(36-6=30\)', 'focus': ['b1', 's3']}],
        }
        rich_question = {
            'number': '1',
            'question': '男生36人，比女生的2倍多6人，女生有多少人？',
            'expected_answer': r'\(15\)人',
            'idea': '把女生看作1份，先去掉多出的6人，剩下的30人正好是2份。',
            'relations': ['男生人数 = 女生人数 × 2 + 6'],
            'steps': [r'先减多出的6人：\(36-6=30\)（人）。', r'再除以2份：\(30\div 2=15\)（人）。'],
            'visual': tape_visual,
            'knowledge_point': '和差倍线段图',
            'requires_visual': False,
            'state': 'ready',
            'anchor_ids': [1],
        }
        snapshot = copy.deepcopy(rich_question)
        with patch.dict(SOLUTION, questions=[rich_question]):
            paper = self.ready()
        self.assertEqual(rich_question, snapshot, 'embedding visual must not mutate caller dictionary')
        self.assertEqual(self.model.call_count, 2, 'embedded visual uses zero extra API calls (1 identify + 1 solve)')
        q0 = paper['questions'][0]
        self.assertEqual(q0['idea'], snapshot['idea'])
        self.assertEqual(q0['relations'], snapshot['relations'])
        self.assertIsNotNone(q0['diagram'])
        self.assertEqual(q0['diagram']['kind'], 'tape_diagram')
        self.assertTrue(q0['diagram']['verified'])
        self.assertFalse(q0['diagram']['answer_conflict'])

        # Malformed visual degrades safely to diagram=None without failing the text solution
        bad_visual_q = {**snapshot, 'visual': {'title': '损坏图', 'diagram': {'kind': 'tape_diagram', 'bars': []}}}
        checked_bad = papers.checked_solution({'questions': [bad_visual_q], 'warnings': []}, 1)
        self.assertEqual(checked_bad['questions'][0]['state'], 'ready')
        self.assertIsNone(checked_bad['questions'][0]['diagram'])

        # SymPy catches wrong linear equation answer and forces needs_input
        bad_eq = {
            'number': '2',
            'question': '解方程：3x + 5 = 20',
            'expected_answer': 'x = 6',
            'steps': ['3x=18, x=6'],
            'visual': tape_visual,
            'requires_visual': False,
            'state': 'ready',
        }
        checked_eq = papers.checked_solution({'questions': [bad_eq], 'warnings': []}, 1)
        self.assertEqual(checked_eq['questions'][0]['state'], 'needs_input')
        self.assertIn('独立方程求解不一致', checked_eq['questions'][0]['reason'])
        self.assertIsNone(checked_eq['questions'][0]['diagram'])

    def test_paper_manual_diagram_redraw_idempotency_guards_and_failure_preservation(self):
        paper = self.ready()
        q = paper['questions'][0]
        plan = {
            'title': '分数通分线段图',
            'idea': '统一份数后再相加。',
            'relations': ['3/4 = 9/12', '1/6 = 2/12'],
            'answer': r'\(\frac{11}{12}\)',
            'steps': [{'label': '找最小公分母', 'text': '统一分成12份', 'focus': ['s1', 's2']}],
            'diagram': {
                'kind': 'tape_diagram',
                'bars': [{'id': 'b1', 'label': '合并', 'segments': [{'id': 's1', 'parts': 9, 'text': '9/12', 'role': 'known'}, {'id': 's2', 'parts': 2, 'text': '2/12', 'role': 'target'}, {'id': 's3', 'parts': 1, 'text': '剩余', 'role': 'neutral'}]}],
                'braces': [{'id': 'br1', 'bar_id': 'b1', 'from_seg': 0, 'to_seg': 1, 'side': 'top', 'text': '和为11/12'}],
                'check': {'expr': '3/4 + 1/6'},
            },
        }
        req_key = uuid.uuid4().hex
        url = f"/api/papers/{paper['id']}/questions/{q['id']}/diagram"
        self.model.side_effect = lambda *a, **k: copy.deepcopy(plan)
        before_calls = self.model.call_count
        res = self.client.post(url, json={'revision': paper['revision'], 'request_key': req_key, 'preferred_kind': 'tape_diagram'})
        self.assertEqual(res.status_code, 200, res.text)
        data = res.json()
        self.assertEqual(data['diagram_status'], 'ready')
        self.assertEqual(self.model.call_count, before_calls + 1)
        self.assertEqual(self.model.call_args.args[1], 'paper_diagram')
        self.assertIn('kind=tape_diagram', self.model.call_args.args[2])
        updated_q = data['paper']['questions'][0]
        self.assertEqual(updated_q['expected_answer'], q['expected_answer'])
        self.assertEqual(updated_q['steps'], q['steps'])
        self.assertEqual(updated_q['diagram']['kind'], 'tape_diagram')
        self.assertTrue(updated_q['diagram']['verified'])

        # Duplicate request_key is idempotent; altered payload with same key returns 409
        dup = self.client.post(url, json={'revision': paper['revision'], 'request_key': req_key, 'preferred_kind': 'tape_diagram'})
        self.assertEqual(dup.status_code, 200)
        self.assertEqual(self.model.call_count, before_calls + 1)
        conflict_key = self.client.post(url, json={'revision': data['paper']['revision'], 'request_key': req_key, 'preferred_kind': 'motion_diagram'})
        self.assertEqual(conflict_key.status_code, 409)

        # Unsupported response preserves existing diagram
        self.model.side_effect = lambda *a, **k: {'title': '不适用', 'diagram': None, 'reason': '纯计算题不适用行程图'}
        unsup = self.client.post(url, json={'revision': data['paper']['revision'], 'request_key': uuid.uuid4().hex, 'preferred_kind': 'motion_diagram'})
        self.assertEqual(unsup.status_code, 200, unsup.text)
        self.assertEqual(unsup.json()['diagram_status'], 'unsupported')
        self.assertEqual(unsup.json()['paper']['questions'][0]['diagram']['kind'], 'tape_diagram')

        # Failure preserves existing diagram, restores previous error, and restores ready state without locking
        self.model.side_effect = ValueError('offline diagram failure')
        with app.db() as c:
            c.execute("UPDATE papers SET status='failed', error='原第2题解答失败' WHERE id=?", (paper['id'],))
        failed = self.client.post(url, json={'revision': unsup.json()['paper']['revision'], 'request_key': uuid.uuid4().hex, 'preferred_kind': 'number_line'})
        self.assertEqual(failed.status_code, 502)
        after_fail = self.client.get(f"/api/papers/{paper['id']}").json()
        self.assertEqual(after_fail['status'], 'failed')
        self.assertEqual(after_fail['error'], '原第2题解答失败', 'diagram failure must restore previous paper error instead of erasing it')
        self.assertEqual(after_fail['questions'][0]['diagram']['kind'], 'tape_diagram')
        with app.db() as c:
            c.execute("UPDATE papers SET status='ready', error='' WHERE id=?", (paper['id'],))

        # Stale revision and missing CSRF are rejected
        self.assertEqual(self.client.post(url, json={'revision': 0, 'request_key': uuid.uuid4().hex, 'preferred_kind': 'auto'}).status_code, 409)
        csrf = self.client.headers.pop('X-CSRF-Token')
        self.assertEqual(self.client.post(url, json={'revision': after_fail['revision'], 'request_key': uuid.uuid4().hex, 'preferred_kind': 'auto'}).status_code, 403)
        self.client.headers['X-CSRF-Token'] = csrf

    def test_paper_status_lightweight_endpoint_and_isolation(self):
        paper = self.ready()
        res = self.client.get(f"/api/papers/{paper['id']}/status")
        self.assertEqual(res.status_code, 200)
        payload = res.json()
        self.assertEqual((payload['id'], payload['status'], payload['revision']), (paper['id'], 'ready', paper['revision']))
        self.assertNotIn('questions', payload)
        self.assertNotIn('calls', payload)
        self.assertEqual(len(payload['pages']), len(paper['pages']))
        self.assertTrue(payload['pages'][0]['identified'])
        self.assertEqual(self.client.get('/api/papers/nonexistent/status').status_code, 404)

    def test_update_paper_meta_manual_question_edit_zero_ai_and_compact_ocr_prompt(self):
        paper = self.ready()
        # Verify identify_page_questions sends compact [x,y,w,h] coordinates rather than verbose dicts.
        identify_prompts = [call.args[2] for call in self.model.call_args_list if len(call.args) >= 3 and call.args[1] == 'paper_identify']
        self.assertTrue(identify_prompts, 'paper_identify call must be recorded')
        self.assertNotIn('"width":', identify_prompts[0])
        self.assertIn('[0.1,0.1,0.4,0.2]', identify_prompts[0])

        calls_before = self.model.call_count
        # 1. Free paper meta edit updates title & grade, bumps revision, rejects stale/blank/busy/other-teacher.
        meta_res = self.client.put(
            f"/api/papers/{paper['id']}",
            json={'revision': paper['revision'], 'title': '五年级期中精选卷', 'grade': '六年级'},
        )
        self.assertEqual(meta_res.status_code, 200, meta_res.text)
        updated = meta_res.json()
        self.assertEqual((updated['title'], updated['grade']), ('五年级期中精选卷', '六年级'))
        self.assertEqual(updated['revision'], paper['revision'] + 1)
        self.assertEqual(self.model.call_count, calls_before, 'meta edit must not call paid model')
        self.assertEqual(
            self.client.put(f"/api/papers/{paper['id']}", json={'revision': paper['revision'], 'title': '旧版本', 'grade': '五年级'}).status_code,
            409,
        )
        self.assertEqual(
            self.client.put(f"/api/papers/{paper['id']}", json={'revision': updated['revision'], 'title': '   ', 'grade': '五年级'}).status_code,
            422,
        )

        # Cross-teacher isolation on PUT /api/papers/{id}
        with app.db() as c:
            c.execute(
                'INSERT INTO users(id,username,display_name,password_hash,created) VALUES(?,?,?,?,?)',
                ('other-meta', 'other-meta', '另一老师', app.hash_password('OtherPass123!'), time.time()),
            )
        other = TestClient(app.app)
        self.addCleanup(other.close)
        other_login = other.post('/api/login', json={'username': 'other-meta', 'password': 'OtherPass123!'})
        other.headers['X-CSRF-Token'] = other_login.json()['csrf']
        self.assertEqual(
            other.put(f"/api/papers/{paper['id']}", json={'revision': updated['revision'], 'title': '越权修改', 'grade': '五年级'}).status_code,
            404,
        )

        # 2. Free manual question edit invalidates page cache, clears stale diagram when stem/answer changes, and recovers ready.
        q = updated['questions'][0]
        with app.db() as c:
            c.execute("UPDATE papers SET status='failed', error='原题识别有误' WHERE id=?", (paper['id'],))
            page_row = c.execute("SELECT id, result FROM paper_pages WHERE paper_id=? AND page=1", (paper['id'],)).fetchone()
            c.execute("UPDATE paper_pages SET cache_eligible=1 WHERE id=?", (page_row['id'],))
            # Mark question as failed and attach a stale diagram before manual recovery
            raw_res = json.loads(page_row['result'])
            raw_res['questions'][0]['state'] = 'failed'
            raw_res['questions'][0]['reason'] = '原题识别有误'
            raw_res['questions'][0]['diagram'] = {'kind': 'tape_diagram', 'title': '旧图解', 'verified': True}
            c.execute("UPDATE paper_pages SET result=? WHERE id=?", (json.dumps(raw_res, ensure_ascii=False), page_row['id']))

        # Placeholder in question or answer rejected with 422.
        self.assertEqual(
            self.client.put(
                f"/api/papers/{paper['id']}/questions/{q['id']}",
                json={'revision': updated['revision'], 'number': '1', 'question': r'\placeholder', 'expected_answer': '5', 'steps': ['1+4=5']},
            ).status_code,
            422,
        )

        manual_res = self.client.put(
            f"/api/papers/{paper['id']}/questions/{q['id']}",
            json={
                'revision': updated['revision'],
                'number': '1（改）',
                'question': '2 + 3 = ?',
                'expected_answer': '5',
                'idea': '直接把两个加数合并',
                'relations': ['和 = 加数 + 加数'],
                'steps': ['2 + 3 = 5'],
                'knowledge_point': '整数加法',
            },
        )
        self.assertEqual(manual_res.status_code, 200, manual_res.text)
        after_manual = manual_res.json()
        self.assertEqual(self.model.call_count, calls_before, 'manual question edit must not call paid model')
        self.assertEqual(after_manual['status'], 'ready', 'manually fixing the failed question recovers paper ready status')
        self.assertEqual(after_manual['error'], '')
        edited_q = next(item for item in after_manual['questions'] if item['id'] == q['id'])
        self.assertEqual(edited_q['number'], '1（改）')
        self.assertEqual(edited_q['expected_answer'], '5')
        self.assertEqual(edited_q['idea'], '直接把两个加数合并')
        self.assertEqual(edited_q['relations'], ['和 = 加数 + 加数'])
        self.assertEqual(edited_q['steps'], ['2 + 3 = 5'])
        self.assertEqual(edited_q['knowledge_point'], '整数加法')
        self.assertEqual(edited_q['state'], 'ready')
        self.assertIsNone(edited_q['diagram'], 'editing stem/answer manually must invalidate stale diagram')
        with app.db() as c:
            self.assertEqual(c.execute("SELECT cache_eligible FROM paper_pages WHERE id=?", (page_row['id'],)).fetchone()[0], 0)

        # Saving with empty steps marks question as needs_input instead of ready.
        incomplete = self.client.put(
            f"/api/papers/{paper['id']}/questions/{q['id']}",
            json={'revision': after_manual['revision'], 'number': '1', 'question': '2 + 3 = ?', 'expected_answer': '5', 'steps': []},
        )
        self.assertEqual(incomplete.status_code, 200, incomplete.text)
        inc_q = next(item for item in incomplete.json()['questions'] if item['id'] == q['id'])
        self.assertEqual(inc_q['state'], 'needs_input')

        # Busy paper rejects both meta and manual edits with 409.
        with app.db() as c:
            c.execute("UPDATE papers SET status='processing' WHERE id=?", (paper['id'],))
        self.assertEqual(
            self.client.put(f"/api/papers/{paper['id']}", json={'revision': incomplete.json()['revision'], 'title': '锁定', 'grade': '五年级'}).status_code,
            409,
        )
        self.assertEqual(
            self.client.put(f"/api/papers/{paper['id']}/questions/{q['id']}", json={'revision': incomplete.json()['revision'], 'number': '1', 'question': 'a', 'expected_answer': '1', 'steps': ['1']}).status_code,
            409,
        )


class PaperImageTests(unittest.TestCase):
    def setUp(self):
        image = Image.new('RGB', (200, 300), 'white')
        image.paste('blue', (170, 70, 195, 90))  # Diagram below and to the right of the text box.
        image.paste('red', (170, 125, 195, 145))  # The next question must stay outside the crop.
        buffer = io.BytesIO()
        image.save(buffer, 'JPEG', quality=95)
        image.close()
        self.image = buffer.getvalue()
        self.questions = [papers.PaperQuestion(id=str(i), number=str(i), question='如图', bbox={'x': .1, 'y': y, 'width': .7, 'height': .04}).model_dump() for i, y in enumerate((.1, .4, .7))]

    def test_crop_includes_diagram_below_text_and_preserves_original(self):
        images = papers.question_images(self.image, self.questions[0], self.questions)
        self.assertEqual(images[1], self.image)
        with Image.open(io.BytesIO(images[0])) as crop:
            self.assertEqual(crop.size, (200, 90))
            red, green, blue = crop.getpixel((180, 53))
            self.assertGreater(blue, 180)
            self.assertLess(red, 50)
        last = papers.question_images(self.image, self.questions[-1], self.questions)
        with Image.open(io.BytesIO(last[0])) as crop:
            self.assertEqual(crop.size, (200, 93))

    def test_ambiguous_layouts_and_text_only_questions_keep_whole_page(self):
        cases = []
        for change in ({'bbox': None}, {'bbox': {'x': .55, 'y': .4, 'width': .4, 'height': .04}}, {'bbox': {'x': .1, 'y': .12, 'width': .7, 'height': .04}}):
            questions = copy.deepcopy(self.questions)
            questions[1].update(change)
            cases.append(questions)
        cases.append(list(reversed(self.questions)))
        cases.append(self.questions[:1])
        text = copy.deepcopy(self.questions)
        text[0]['requires_visual'] = False
        cases.append(text)
        for questions in cases:
            with self.subTest(questions=questions):
                self.assertEqual(papers.question_images(self.image, questions[0], questions), [self.image])


    def test_page_completion_cacheability_and_question_merge_helpers(self):
        self.assertFalse(papers.is_page_completed(None))
        self.assertFalse(papers.is_page_completed({'questions': [{'state': 'stale'}]}))
        self.assertFalse(papers.is_page_completed({'questions': [{'state': 'failed'}]}))
        self.assertTrue(papers.is_page_completed({'questions': [{'state': 'ready'}, {'state': 'needs_input'}]}))
        self.assertFalse(papers.is_page_cacheable(None))
        self.assertFalse(papers.is_page_cacheable({'questions': []}))
        self.assertFalse(papers.is_page_cacheable({'questions': [{'state': 'ready', 'requires_visual': True}]}))
        self.assertFalse(papers.is_page_cacheable({'questions': [{'state': 'needs_input', 'requires_visual': False}]}))
        self.assertTrue(papers.is_page_cacheable({'questions': [{'state': 'ready', 'requires_visual': False}]}))
        original = {
            'id': 'q-fixed',
            'number': '1(1)',
            'bbox': {'x': .1, 'y': .2, 'width': .5, 'height': .1},
            'bbox_source': 'teacher',
            'anchor_ids': [3],
            'answer_position': {'x': .6, 'y': .3},
            'requires_visual': True,
        }
        solved = {
            'id': 'model-temp-id',
            'number': 'wrong-number',
            'bbox': None,
            'bbox_source': 'ocr',
            'anchor_ids': [],
            'answer_position': None,
            'requires_visual': False,
            'expected_answer': '42',
        }
        merged = papers.merge_solved_question(original, solved, number='1(2)')
        self.assertEqual(merged['id'], 'q-fixed')
        self.assertEqual(merged['number'], '1(2)')
        self.assertEqual(merged['bbox'], original['bbox'])
        self.assertEqual(merged['bbox_source'], 'teacher')
        self.assertEqual(merged['anchor_ids'], [3])
        self.assertEqual(merged['answer_position'], {'x': .6, 'y': .3})
        self.assertTrue(merged['requires_visual'])
        raw_input = copy.deepcopy(SOLUTION)
        snapshot = copy.deepcopy(raw_input)
        papers.checked_solution(raw_input, 1, ANCHORS)
        self.assertEqual(raw_input, snapshot, 'checked_solution must not mutate caller dictionary in place')
        self.assertEqual(papers.PAPER_SOLVE_CONCURRENCY, 3)

        bad_wrapped = {
            'questions': [{
                'number': '1',
                'question': r'计算：\(\frac{1}{2}+\frac{1}{3}\)=',
                'expected_answer': r'\(\frac{2}{5}\)',
                'steps': ['通分相加'],
                'knowledge_point': '分数加法',
                'requires_visual': False,
                'state': 'ready',
                'reason': '',
            }],
            'warnings': [],
        }
        checked = papers.checked_solution(bad_wrapped, 1)
        self.assertEqual(checked['questions'][0]['state'], 'needs_input')
        self.assertIn('独立分数计算不一致', checked['questions'][0]['reason'])

        # Single fraction stem (e.g., reciprocal prompt) must not be falsely downgraded to needs_input.
        single_frac = {
            'questions': [{
                'number': '2',
                'question': r'\frac{3}{4}',
                'expected_answer': r'\frac{4}{3}',
                'steps': ['分子分母互换得倒数'],
                'knowledge_point': '倒数',
                'requires_visual': False,
                'state': 'ready',
                'reason': '',
            }],
            'warnings': [],
        }
        checked_single = papers.checked_solution(single_frac, 1)
        self.assertEqual(checked_single['questions'][0]['state'], 'ready')
        self.assertEqual(checked_single['questions'][0]['expected_answer'], r'\frac{4}{3}')

        # Approximate steps ("保留两位小数") must not wipe paid solution; wrong remainder/compare MUST flag needs_input.
        approx_paper = {
            'questions': [{
                'number': '3', 'question': '10 ÷ 3', 'expected_answer': '3.33',
                'steps': ['竖式计算，得数保留两位小数约等于 3.33'], 'knowledge_point': '小数除法',
                'requires_visual': False, 'state': 'ready', 'reason': '',
            }], 'warnings': [],
        }
        self.assertEqual(papers.checked_solution(approx_paper, 1)['questions'][0]['state'], 'ready')
        bad_rem = {
            'questions': [{
                'number': '4', 'question': '17 ÷ 5', 'expected_answer': '3……1',
                'steps': ['17÷5=3……1'], 'knowledge_point': '有余数除法',
                'requires_visual': False, 'state': 'ready', 'reason': '',
            }], 'warnings': [],
        }
        self.assertEqual(papers.checked_solution(bad_rem, 1)['questions'][0]['state'], 'needs_input')
        exact_zero_rem = {
            'questions': [{
                'number': '4b', 'question': '15 ÷ 5', 'expected_answer': '3……0',
                'steps': ['15÷5=3……0'], 'knowledge_point': '表内除法',
                'requires_visual': False, 'state': 'ready', 'reason': '',
            }], 'warnings': [],
        }
        self.assertEqual(papers.checked_solution(exact_zero_rem, 1)['questions'][0]['state'], 'needs_input')
        time_visual_paper = {
            'questions': [{
                'number': '4c', 'question': '两段各45分钟，共几小时？', 'expected_answer': r'\(1.5\)小时',
                'steps': ['45+45=90分=1.5小时'], 'knowledge_point': '经过时间',
                'requires_visual': False, 'state': 'ready', 'reason': '',
                'visual': {
                    'title': '时间数轴',
                    'diagram': {
                        'kind': 'number_line', 'unit': '分',
                        'ticks': [{'id': 'm1', 'pos': 0.0, 'label': '0'}, {'id': 'm2', 'pos': 1.0, 'label': '90分'}],
                        'check': {'expr': '45 + 45'},
                    },
                    'steps': [{'label': '求和', 'text': '90分=1.5小时', 'focus': ['m2']}],
                },
            }], 'warnings': [],
        }
        checked_time = papers.checked_solution(time_visual_paper, 1)['questions'][0]
        self.assertEqual(checked_time['state'], 'ready')
        self.assertTrue(checked_time['diagram']['verified'])
        self.assertFalse(checked_time['diagram']['answer_conflict'])
        bad_cmp = {
            'questions': [{
                'number': '5', 'question': '3/4 ○ 2/3', 'expected_answer': '<',
                'steps': ['3/4 < 2/3'], 'knowledge_point': '分数比大小',
                'requires_visual': False, 'state': 'ready', 'reason': '',
            }], 'warnings': [],
        }
        self.assertEqual(papers.checked_solution(bad_cmp, 1)['questions'][0]['state'], 'needs_input')

    def test_delete_last_failed_question_recovers_paper_ready_and_cancel_cleans_folder(self):
        import asyncio
        from unittest.mock import patch

        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        orig_data, orig_db = app.DATA, app.DB
        app.DATA = Path(tmp.name)
        app.DB = app.DATA / 'homework.sqlite3'
        try:
            app.init_db()
            with app.db() as c:
                c.execute(
                    "INSERT INTO users(id,username,display_name,password_hash,created) VALUES('t1','t1','老师',?,?)",
                    (app.hash_password('Pass1234!'), time.time()),
                )
            client = TestClient(app.app)
            self.addCleanup(client.close)
            login = client.post('/api/login', json={'username': 't1', 'password': 'Pass1234!'}).json()
            headers = {'X-CSRF-Token': login['csrf'], 'X-User-ID': 't1'}

            # Seed a failed paper with one ready question and one failed question.
            now = time.time()
            page_result = {
                'questions': [
                    {'id': 'q-ok', 'page': 1, 'number': '1', 'question': '2+3', 'expected_answer': '5', 'steps': ['2+3=5'], 'idea': '', 'relations': [], 'knowledge_point': '加法', 'requires_visual': False, 'diagram': None, 'state': 'ready', 'reason': '', 'bbox': None, 'bbox_source': 'ocr', 'anchor_ids': [], 'answer_position': None},
                    {'id': 'q-fail', 'page': 1, 'number': '2', 'question': '误识别页眉', 'expected_answer': '', 'steps': [], 'idea': '', 'relations': [], 'knowledge_point': '', 'requires_visual': False, 'diagram': None, 'state': 'failed', 'reason': '超时失败', 'bbox': None, 'bbox_source': 'ocr', 'anchor_ids': [], 'answer_position': None},
                ],
                'warnings': [],
            }
            with app.db() as c:
                c.execute(
                    "INSERT INTO papers(id,user_id,submit_key,title,grade,status,error,revision,created,updated) VALUES('p-recover','t1','sk-rec','期中卷','五年级','failed','超时失败',1,?,?)",
                    (now, now),
                )
                c.execute(
                    "INSERT INTO paper_pages(id,paper_id,page,name,original,full,thumb,result) VALUES('pg-1','p-recover',1,'p1.jpg','o','f','t',?)",
                    (json.dumps(page_result, ensure_ascii=False),),
                )
            res = client.request('DELETE', '/api/papers/p-recover/questions/q-fail', json={'revision': 1}, headers=headers)
            self.assertEqual(res.status_code, 200, res.text)
            body = res.json()
            self.assertEqual(body['status'], 'ready', 'deleting the only failed question must recover paper status to ready')
            self.assertEqual(body['error'], '')

            # Tiny image-mode bbox (<32px) must be rejected with 422 BEFORE wiping existing solution or bumping revision.
            img_rel = 'images/p-recover-page1.jpg'
            (app.DATA / 'images').mkdir(parents=True, exist_ok=True)
            (app.DATA / img_rel).write_bytes(self.image)
            with app.db() as c:
                c.execute("UPDATE paper_pages SET full=? WHERE id='pg-1'", (img_rel,))
            rev_before = body['revision']
            with patch.object(app.llm_provider, 'is_api_configured', return_value=True):
                tiny_res = client.post(
                    '/api/papers/p-recover/solve',
                    json={
                        'request_key': 'rk-tiny-bbox',
                        'revision': rev_before,
                        'question_id': 'q-ok',
                        'page': 1,
                        'number': '1',
                        'question': '2+3',
                        'mode': 'image',
                        'bbox': {'x': 0.1, 'y': 0.1, 'width': 0.05, 'height': 0.05},
                    },
                    headers=headers,
                )
            self.assertEqual(tiny_res.status_code, 422, tiny_res.text)
            self.assertIn('框选范围太小', tiny_res.json()['detail'])
            after_tiny = client.get('/api/papers/p-recover', headers=headers).json()
            self.assertEqual(after_tiny['status'], 'ready')
            self.assertEqual(after_tiny['revision'], rev_before)
            kept_q = next(item for item in after_tiny['questions'] if item['id'] == 'q-ok')
            self.assertEqual(kept_q['state'], 'ready')
            self.assertEqual(kept_q['expected_answer'], '5')
            self.assertEqual(kept_q['steps'], ['2+3=5'])

            # CancelledError during submit_paper must clean up orphan image directory.
            import concurrent.futures
            before_dirs = set((app.DATA / 'images').iterdir()) if (app.DATA / 'images').exists() else set()
            with patch.object(app, 'prepare_material', side_effect=asyncio.CancelledError()):
                with patch.object(app.llm_provider, 'is_api_configured', return_value=True):
                    with self.assertRaises((asyncio.CancelledError, concurrent.futures.CancelledError)):
                        client.post(
                            '/api/papers',
                            data={'submit_key': 'sk-cancel', 'title': '中断卷', 'grade': '五年级'},
                            files=[('files', ('p.jpg', self.image, 'image/jpeg'))],
                            headers=headers,
                        )
            after_dirs = set((app.DATA / 'images').iterdir()) if (app.DATA / 'images').exists() else set()
            self.assertEqual(after_dirs, before_dirs, 'CancelledError during paper upload must not leak image folder')
        finally:
            app.DATA, app.DB = orig_data, orig_db


if __name__ == '__main__':
    unittest.main()
