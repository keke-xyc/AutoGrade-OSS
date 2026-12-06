'use strict';
const assert = require('node:assert/strict');
const Analytics = require('../static/student-analytics.js');

const sampleStudent = { id: 'stu-1', name: '小宇<script>', grade: '五年级' };
const sampleData = {
  student: sampleStudent,
  summary: {
    confirmed_jobs: 3,
    pending_jobs: 1,
    total_questions: 12,
    correct: 9,
    incorrect: 2,
    blank: 1,
    uncertain: 0,
    accuracy_pct: 75.0,
  },
  trend: [
    { job_id: 'j1', day: '2026-12-01', total: 4, correct: 2, wrong: 2, accuracy_pct: 50.0 },
    { job_id: 'j2', day: '2026-12-03', total: 4, correct: 3, wrong: 1, accuracy_pct: 75.0 },
    { job_id: 'j3', day: '2026-12-05', total: 4, correct: 4, wrong: 0, accuracy_pct: 100.0 },
  ],
  weak_points: [
    { knowledge_point: '分数除法', wrong_count: 2, total_count: 4, error_rate_pct: 50.0 },
    { knowledge_point: '解方程', wrong_count: 1, total_count: 3, error_rate_pct: 33.3 },
  ],
  mistakes: [
    {
      job_id: 'j1',
      question_id: 'q-3-1',
      day: '2026-12-01',
      page: 1,
      number: '3(1)',
      status: 'incorrect',
      question: String.raw`计算 \(\frac{3}{4}\div\frac{1}{2}\)`,
      student_answer: String.raw`\(\frac{3}{8}\)`,
      expected_answer: String.raw`\(\frac{3}{2}\)`,
      explanation: '除以一个数等于乘它的倒数',
      knowledge_point: '分数除法',
    },
    {
      job_id: 'j2',
      day: '2026-12-03',
      page: 1,
      number: '5',
      status: 'blank',
      question: '解方程 2x + 4 = 10',
      student_answer: '',
      expected_answer: 'x = 3',
      explanation: '未作答，先两边同时减4',
      knowledge_point: '解方程',
    },
  ],
};

// 1. Knowledge point filtering
assert.equal(Analytics.filterMistakes(sampleData.mistakes, '').length, 2);
assert.equal(Analytics.filterMistakes(sampleData.mistakes, '分数除法').length, 1);
assert.equal(Analytics.filterMistakes(sampleData.mistakes, '分数除法')[0].number, '3(1)');
assert.equal(Analytics.filterMistakes(sampleData.mistakes, '不存在').length, 0);

// 2. WeChat mistake-book formatting converts LaTeX into clean plain text and supports scope filtering
const copyAll = Analytics.formatMistakeBookCopy(sampleStudent, sampleData.mistakes, '');
assert.match(copyAll, /错题复盘清单（共2题）/);
assert.match(copyAll, /3\/4÷1\/2/);
assert.match(copyAll, /未作答/);
assert.ok(!copyAll.includes('\\frac'), 'plain WeChat copy must unwrap LaTeX fractions');

const copyScoped = Analytics.formatMistakeBookCopy(sampleStudent, sampleData.mistakes, '分数除法');
assert.match(copyScoped, /分数除法（共1题）/);
assert.ok(!copyScoped.includes('解方程'));

// Truncates cleanly beyond 30 items
const many = Array.from({ length: 35 }, (_, i) => ({
  job_id: 'j' + i, day: '2026-12-01', number: String(i + 1), status: 'incorrect',
  question: 'q' + i, student_answer: '1', expected_answer: '2', explanation: 'e', knowledge_point: '计算',
}));
const copyMany = Analytics.formatMistakeBookCopy(sampleStudent, many, '');
assert.match(copyMany, /其余 5 题/);

// 3. Drawer HTML: accessible tablist, focusgroup, hidden="until-found", XSS escaping & empty states
const html = Analytics.drawerHTML({
  student: sampleStudent,
  tab: 'analytics',
  analytics: sampleData,
  selectedPoint: '分数除法',
  historyItems: [{ id: 'j1' }],
  historyTotal: 1,
  historyPage: 1,
  jobCardHTML: j => `<article data-job="${j.id}"></article>`,
  paginationHTML: () => '',
});
assert.ok(!html.includes('<script>'), 'student name must be HTML-escaped');
assert.match(html, /role="tablist"[^>]*focusgroup="tablist nomemory"/);
assert.match(html, /id="student-tab-analytics"[^>]*aria-selected="true"[^>]*focusgroupstart/);
assert.match(html, /id="student-tab-jobs"[^>]*aria-selected="false"/);
assert.ok(!html.includes('aria-controls='), 'tabs should omit aria-controls per modern tabs guidance');
assert.match(html, /id="student-panel-jobs"[^>]*hidden="until-found"/);
assert.match(html, /75%/);
assert.match(html, /data-mistake-point="分数除法"[^>]*aria-pressed="true"/);
assert.match(html, /data-copy-mistakes/);
assert.match(html, /href="#review\/j1\?q=q-3-1"/, 'mistake card links directly to target question_id');
assert.match(html, /class="badge incorrect"/, 'incorrect mistakes must use red incorrect badge class');
assert.ok(!html.includes('class="badge bad"') && !html.includes('class="badge warn"'), 'invalid legacy badge classes must not appear');
const blankBody = Analytics.analyticsPanelBodyHTML({ analytics: sampleData, selectedPoint: '解方程' });
assert.match(blankBody, /class="badge blank"/, 'blank mistakes must use amber blank badge class');
assert.match(html, /class="job-pagination"[^>]*hidden/);

// 4. Empty state when 0 confirmed jobs
const emptyHTML = Analytics.drawerHTML({
  student: { id: 'stu-2', name: '乐乐', grade: '三年级' },
  tab: 'analytics',
  analytics: { summary: { confirmed_jobs: 0, pending_jobs: 2, total_questions: 0, correct: 0, incorrect: 0, blank: 0, uncertain: 0, accuracy_pct: null }, trend: [], weak_points: [], mistakes: [] },
  historyItems: [],
  historyTotal: 0,
  historyPage: 1,
  jobCardHTML: () => '',
  paginationHTML: () => '',
});
assert.match(emptyHTML, /暂无已确认学情/);
assert.match(emptyHTML, /2 份作业待复核归档/);

console.log('PASS: student-analytics view-model, mistake-book copy, accessible tabs and XSS guards.');
