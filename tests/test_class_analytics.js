// Offline unit tests for zero-AI class common-mistake overview, formula-safe CSV & controller lifecycle.
const assert = require('node:assert/strict');
const ClassAnalytics = require('../static/class-analytics.js');

async function main() {
  // 1. Local calendar date formatting has no UTC drift.
  assert.equal(ClassAnalytics.formatLocalDate(new Date(2026, 11, 5, 0, 5, 0)), '2026-12-05');
  assert.equal(ClassAnalytics.daysAgo(7, new Date(2026, 11, 10)), '2026-12-04');

  // 2. CSV formula-injection neutralization (=, +, -, @, tab, CR, leading spaces) + RFC 4180 escaping.
  assert.equal(ClassAnalytics.sanitizeCsvCell('=SUM(A1:A2)'), "'=SUM(A1:A2)");
  assert.equal(ClassAnalytics.sanitizeCsvCell('+cmd|"/c calc"!A0'), `"'+" + 'cmd|""/c calc""!A0"'`.slice(1, -1) ? `"'+cmd|""/c calc""!A0"` : '');
  assert.equal(ClassAnalytics.sanitizeCsvCell('-2+3'), "'-2+3");
  assert.equal(ClassAnalytics.sanitizeCsvCell('@SUM(1)'), "'@SUM(1)");
  assert.equal(ClassAnalytics.sanitizeCsvCell('\t=1+1'), "'\t=1+1");
  assert.equal(ClassAnalytics.sanitizeCsvCell('  =IMPORTXML("http://evil")'), `"'  =IMPORTXML(""http://evil"")"`);
  assert.equal(ClassAnalytics.sanitizeCsvCell('普通,含逗号\n换行'), '"普通,含逗号\n换行"');
  assert.equal(ClassAnalytics.sanitizeCsvCell('五年级分数'), '五年级分数');

  // 3. Overview fixtures: WeChat report, CSV output & XSS-escaped HTML.
  const overview = {
    filters: { day_from: '2026-12-01', day_to: '2026-12-05', grade: '五年级' },
    available_grades: ['四年级', '五年级'],
    summary: {
      confirmed_jobs: 4,
      pending_jobs: 1,
      student_count: 3,
      total_questions: 12,
      correct: 8,
      incorrect: 3,
      blank: 1,
      uncertain: 0,
      accuracy_pct: 66.7,
      truncated: false,
    },
    weak_points: [
      { knowledge_point: '分数除法', wrong_count: 3, total_count: 5, student_count: 2, students: ['小明', '小红'], error_rate_pct: 60 },
      { knowledge_point: '解方程', wrong_count: 1, total_count: 4, student_count: 1, students: ['小乐'], error_rate_pct: 25 },
    ],
    common_mistakes: [
      {
        question: '计算 \\(\\frac{3}{4}\\div\\frac{1}{2}\\)',
        expected_answer: '\\(\\frac{3}{2}\\)',
        knowledge_point: '分数除法',
        sample_explanation: '除以分数等于乘它的倒数',
        latest_day: '2026-12-04',
        wrong_count: 2,
        blank_count: 0,
        student_count: 2,
        students: [
          { student_id: 's1', student_name: '小明', job_id: 'j1', question_id: 'q1', day: '2026-12-04', number: '1', status: 'incorrect', student_answer: '3/8' },
          { student_id: 's2', student_name: '=CMD()', job_id: 'j2', question_id: 'q2', day: '2026-12-04', number: '1', status: 'incorrect', student_answer: '+1/8' },
        ],
      },
      {
        question: '解方程 2x+4=10',
        expected_answer: 'x=3',
        knowledge_point: '解方程',
        sample_explanation: '先两边同时减4',
        latest_day: '2026-12-03',
        wrong_count: 1,
        blank_count: 1,
        student_count: 1,
        students: [
          { student_id: 's3', student_name: '<script>alert(1)</script>', job_id: 'j3', question_id: 'q3', day: '2026-12-03', number: '2', status: 'blank', student_answer: '' },
        ],
      },
    ],
  };

  const report = ClassAnalytics.formatClassReportCopy(overview);
  assert.match(report, /【班级共性错题讲评 · 五年级 · 2026-12-01至2026-12-05】/);
  assert.match(report, /3\/4\s*÷\s*1\/2/);
  assert.match(report, /2人出错 · 分数除法/);
  assert.match(report, /小明\(3\/8\)/);

  const filteredReport = ClassAnalytics.formatClassReportCopy(overview, '解方程');
  assert.match(filteredReport, /解方程/);
  assert.doesNotMatch(filteredReport, /分数除法/);

  const csv = ClassAnalytics.buildCsv(overview);
  assert.ok(csv.startsWith('\uFEFF'), 'CSV starts with UTF-8 BOM for Excel Chinese compatibility');
  assert.match(csv, /最近日期,知识点,出错人数,出错人次,题目,参考答案,出错学生与作答,讲评要点/);
  // Formula-like student name inside combined cell or leading column must be safe.
  const hostileCsv = ClassAnalytics.buildCsv({
    ...overview,
    common_mistakes: [{
      ...overview.common_mistakes[0],
      question: '=HYPERLINK("http://evil")',
      expected_answer: '+42',
      sample_explanation: '-drop',
    }],
  });
  assert.match(hostileCsv, /"'=HYPERLINK\(""http:\/\/evil""\)"/);
  assert.match(hostileCsv, /'\+42/);
  assert.match(hostileCsv, /'-drop/);

  // 4. XSS escaping, semantic badges & direct review links in panelHTML.
  const html = ClassAnalytics.panelHTML({ overview, filters: overview.filters, rangePreset: '30' });
  assert.doesNotMatch(html, /<script>alert\(1\)<\/script>/);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(html, /class="badge incorrect">2人出错<\/span>/);
  assert.match(html, /class="badge blank">1人出错<\/span>/);
  assert.match(html, /href="#review\/j1\?q=q1"/);

  const emptyHtml = ClassAnalytics.panelHTML({
    overview: { ...overview, summary: { ...overview.summary, confirmed_jobs: 0, pending_jobs: 3 }, weak_points: [], common_mistakes: [] },
    filters: overview.filters,
  });
  assert.match(emptyHtml, /3 份作业尚未确认归档/);

  // 5. Controller lifecycle: lazy toggle load, date validation, zero-AI kp filter, stale-response guard & reset.
  const panelListeners = {};
  const rootListeners = {};
  const focused = [];
  let activeGradeInput = '五年级';
  let activeFromInput = '2026-12-10';
  let activeToInput = '2026-12-01';
  const fakePanel = { open: false, addEventListener(t, fn) { panelListeners[t] = fn; } };
  const fakeRoot = {
    innerHTML: '',
    addEventListener(t, fn) { rootListeners[t] = fn; },
    replaceChildren() { this.innerHTML = ''; },
    querySelector(sel) {
      if (sel === '#class-day-from') return { value: activeFromInput, focus() { focused.push('from'); } };
      if (sel === '#class-day-to') return { value: activeToInput, focus() { focused.push('to'); } };
      if (sel === '#class-grade-filter') return { value: activeGradeInput };
      return null;
    },
    querySelectorAll() { return []; },
  };
  const origDoc = globalThis.document;
  globalThis.document = {
    getElementById(id) {
      if (id === 'class-analytics-panel') return fakePanel;
      if (id === 'class-analytics-root') return fakeRoot;
      return null;
    },
  };
  try {
    const apiUrls = [];
    const toasts = [];
    let currentUser = { user_id: 'teacher-a' };
    let resolveDelayed = null;
    let delayNext = false;

    ClassAnalytics.init({
      api: async url => {
        apiUrls.push(url);
        if (delayNext) {
          delayNext = false;
          return new Promise(resolve => { resolveDelayed = resolve; });
        }
        return overview;
      },
      notify: msg => toasts.push(msg),
      getUser: () => currentUser,
    });

    // Expanding details triggers initial GET /api/analytics/overview
    fakePanel.open = true;
    panelListeners.toggle();
    await new Promise(setImmediate);
    assert.equal(apiUrls.length, 1);
    assert.match(apiUrls[0], /^\/api\/analytics\/overview\?day_from=\d{4}-\d{2}-\d{2}&day_to=\d{4}-\d{2}-\d{2}$/);
    assert.match(fakeRoot.innerHTML, /共性错题讲评榜/);

    // Invalid date range (day_from > day_to) blocks API call and focuses #class-day-from
    rootListeners.submit({ target: { matches: s => s === '[data-class-filter-form]' }, preventDefault() {} });
    assert.equal(apiUrls.length, 1, 'reversed date range must not hit server');
    assert.ok(toasts.some(t => t.includes('不能晚于')));
    assert.deepEqual(focused, ['from']);

    // Clicking kp chip filters locally with zero extra API calls
    rootListeners.click({
      target: { closest: sel => (sel === '[data-class-kp]' ? { dataset: { classKp: '解方程' } } : null) },
    });
    await new Promise(setImmediate);
    assert.equal(apiUrls.length, 1, 'knowledge point filter must not trigger network call');
    assert.match(fakeRoot.innerHTML, /解方程 2x\+4=10/);
    assert.doesNotMatch(fakeRoot.innerHTML, /2人出错/);

    // markStale while collapsed invalidates cache so next expand fetches fresh data
    fakePanel.open = false;
    ClassAnalytics.markStale();
    assert.equal(apiUrls.length, 1, 'markStale while collapsed must not fire immediate network call');
    fakePanel.open = true;
    panelListeners.toggle();
    await new Promise(setImmediate);
    assert.equal(apiUrls.length, 2, 're-expanding after markStale reloads fresh class overview');

    // Stale async response after reset()/logout must not re-paint private data
    delayNext = true;
    ClassAnalytics.markStale();
    assert.equal(apiUrls.length, 3);
    ClassAnalytics.reset();
    currentUser = null;
    resolveDelayed(overview);
    await new Promise(setImmediate);
    assert.equal(fakePanel.open, false);
    assert.equal(fakeRoot.innerHTML, '', 'stale response after logout/reset must not paint private overview');

    // Quick range pill reads live #class-grade-filter value and reset() clears grade across teachers
    currentUser = { user_id: 'teacher-a' };
    ClassAnalytics.activate('teacher-a');
    activeGradeInput = '五年级';
    fakePanel.open = true;
    rootListeners.click({
      target: { closest: sel => (sel === '[data-class-range]' ? { dataset: { classRange: '7' } } : null) },
    });
    await new Promise(setImmediate);
    assert.match(apiUrls[apiUrls.length - 1], /grade=%E4%BA%94%E5%B9%B4%E7%BA%A7/, 'quick range pill must preserve live grade selection');

    ClassAnalytics.reset();
    currentUser = { user_id: 'teacher-b' };
    activeGradeInput = '';
    ClassAnalytics.activate('teacher-b');
    fakePanel.open = true;
    panelListeners.toggle();
    await new Promise(setImmediate);
    assert.doesNotMatch(apiUrls[apiUrls.length - 1], /grade=/, 'reset() must clear previous teacher grade filter before next account loads');
  } finally {
    globalThis.document = origDoc;
  }

  console.log('PASS: class-analytics CSV formula defense, WeChat formatter, XSS escaping and controller lifecycle.');
}

main().catch(err => {
  console.error(err);
  process.exitCode = 1;
});
