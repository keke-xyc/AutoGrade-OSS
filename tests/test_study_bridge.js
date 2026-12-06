// Offline unit tests for static/study-bridge.js (paper-answer-understanding-grading bridge & clipboard UX).
const assert = require('node:assert/strict');
const bridge = require('../static/study-bridge.js');

async function main() {
  // 1. plainMathText: natural plain text for WeChat and reference notes.
  assert.equal(bridge.plainMathText(''), '');
  assert.equal(bridge.plainMathText(null), '');
  assert.equal(
    bridge.plainMathText('计算 \\(\\frac{3}{4} + \\frac{1}{6} \\times 2\\) 等于多少？'),
    '计算 3/4 + 1/6 × 2 等于多少？',
  );
  assert.equal(
    bridge.plainMathText('若 $\\angle A = 60^\\circ$，且 \\(\\triangle ABC\\) 满足 $x \\le 5, y \\ne 0$'),
    '若 ∠ A = 60°，且 △ ABC 满足 x ≤ 5, y ≠ 0',
  );
  assert.equal(
    bridge.plainMathText('\\[\\dfrac{\\text{路程}}{\\mathrm{时间}} = 12 \\div 3\\]'),
    '路程/时间 = 12 ÷ 3',
  );
  // Mixed fractions must become "8又1/3", never corrupted into "81/3".
  assert.equal(bridge.plainMathText('\\(8\\frac{1}{3} + 2\\dfrac{1}{6} - 1\\tfrac{1}{2}\\)'), '8又1/3 + 2又1/6 - 1又1/2');
  assert.equal(bridge.plainMathText('\\(30^{\\circ}\\)，占 \\(75\\%\\)，商 \\(3\\cdots\\cdots 2\\)'), '30°，占 75%，商 3…… 2');

  // 2. formatPaperReferenceText: ready questions + length ceiling.
  const paper = {
    id: 'p1',
    title: '五年级分数专题',
    grade: '五年级',
    questions: [
      {
        number: '1',
        state: 'ready',
        question: '计算 \\(\\frac{3}{4}+\\frac{1}{6}\\)',
        expected_answer: '\\(\\frac{11}{12}\\)',
        idea: '先通分为分母12，再把分子相加。',
        relations: ['\\(\\frac{3}{4}=\\frac{9}{12}\\)', '\\(\\frac{1}{6}=\\frac{2}{12}\\)'],
        steps: ['通分：\\(\\frac{3}{4}=\\frac{9}{12}\\)', '相加得 \\(\\frac{11}{12}\\)'],
        knowledge_point: '异分母分数加法',
      },
      {
        number: '2',
        state: 'needs_input',
        question: '求阴影面积',
        expected_answer: '',
      },
      {
        number: '3',
        state: 'failed',
        question: '行程问题',
        expected_answer: '',
      },
      {
        number: '4',
        state: 'stale',
        question: '待解答题',
        expected_answer: '',
      },
    ],
  };

  const ref = bridge.formatPaperReferenceText(paper);
  assert.match(ref, /^【关联试卷】五年级分数专题（五年级）/);
  assert.match(ref, /第1题：计算 3\/4\+1\/6/);
  assert.match(ref, /参考答案：11\/12/);
  assert.match(ref, /破题思路：先通分为分母12/);
  assert.doesNotMatch(ref, /第2题/, 'prefers ready solved questions when available');

  const bigPaper = {
    title: '长试卷',
    grade: '六年级',
    questions: Array.from({ length: 40 }, (_, i) => ({
      number: String(i + 1),
      state: 'ready',
      question: '题干'.repeat(40),
      expected_answer: '42',
      idea: '思路'.repeat(40),
    })),
  };
  const truncated = bridge.formatPaperReferenceText(bigPaper, 400);
  assert.ok(truncated.length <= 400, `reference text must obey ceiling, got ${truncated.length}`);
  assert.equal(bridge.formatPaperReferenceText({ title: '空卷', questions: [] }), '');

  // 3. formatPaperSolutionCopy & formatPaperAnswerSheetCopy.
  const solCopy = bridge.formatPaperSolutionCopy(paper.questions[0], paper.title);
  assert.match(solCopy, /【第1题讲解】五年级分数专题/);
  assert.match(solCopy, /参考答案：11\/12/);
  assert.match(solCopy, /数量关系：\n· 3\/4=9\/12\n· 1\/6=2\/12/);
  assert.match(solCopy, /解题步骤：\n1\. 通分：3\/4=9\/12\n2\. 相加得 11\/12/);
  assert.match(solCopy, /知识点：异分母分数加法/);

  const sheetCopy = bridge.formatPaperAnswerSheetCopy(paper);
  assert.match(sheetCopy, /【参考答案】五年级分数专题（五年级）/);
  assert.match(sheetCopy, /第1题：11\/12/);
  assert.match(sheetCopy, /第2题：待补充条件/);
  assert.match(sheetCopy, /第3题：解答失败/);
  assert.match(sheetCopy, /第4题：待解答/);

  // 4. formatReviewExplanationCopy.
  const reviewCopy = bridge.formatReviewExplanationCopy({
    number: '4',
    question: '\\(\\frac{3}{5}+\\frac{1}{5}\\)',
    student_answer: '\\(\\frac{4}{10}\\)',
    expected_answer: '\\(\\frac{4}{5}\\)',
    explanation: '同分母分数相加，分母不变，只把分子相加。',
    knowledge_point: '同分母分数加法',
  }, '小明');
  assert.match(reviewCopy, /【第4题讲题参考】小明/);
  assert.match(reviewCopy, /学生作答：4\/10/);
  assert.match(reviewCopy, /参考答案：4\/5/);
  assert.match(reviewCopy, /思路与订正提示：同分母分数相加/);

  // 5. copyText: modern Clipboard API and legacy fallback restoring focus.
  assert.equal(await bridge.copyText('   '), false);
  let clipboardText = '';
  const origNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const origDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  try {
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: { clipboard: { writeText: async text => { clipboardText = text; } } },
    });
    assert.equal(await bridge.copyText('11/12'), true);
    assert.equal(clipboardText, '11/12');

    // When Clipboard API rejects, fall back to execCommand and restore focus without leaving DOM garbage.
    let focusRestored = false;
    let appended = null;
    let removed = false;
    const prevFocus = { focus(opts) { focusRestored = Boolean(opts?.preventScroll); } };
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: { clipboard: { writeText: async () => { throw new Error('NotAllowedError'); } } },
    });
    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      value: {
        activeElement: prevFocus,
        body: { append(el) { appended = el; } },
        createElement() {
          return {
            style: {},
            setAttribute() {},
            select() {},
            remove() { removed = true; },
          };
        },
        execCommand(cmd) { return cmd === 'copy'; },
      },
    });
    assert.equal(await bridge.copyText('备用复制内容'), true);
    assert.equal(appended.value, '备用复制内容');
    assert.equal(removed, true, 'temporary textarea must be cleaned up');
    assert.equal(focusRestored, true, 'fallback copy must restore previous focus');
  } finally {
    if (origNavigator) Object.defineProperty(globalThis, 'navigator', origNavigator);
    else delete globalThis.navigator;
    if (origDocument) Object.defineProperty(globalThis, 'document', origDocument);
    else delete globalThis.document;
  }

  // 6. reportCopy: never disables button, updates role=status with VoiceOver dedupe, clears after timeout.
  const attrs = new Map();
  let scheduledClear = null;
  const origSetTimeout = globalThis.setTimeout;
  const origClearTimeout = globalThis.clearTimeout;
  const tip = {
    textContent: '',
    getAttribute(name) { return name === 'role' ? 'status' : null; },
  };
  const button = {
    disabled: false,
    nextElementSibling: tip,
    setAttribute(k, v) { attrs.set(k, v); },
    removeAttribute(k) { attrs.delete(k); },
  };
  try {
    globalThis.setTimeout = fn => { scheduledClear = fn; return 1; };
    globalThis.clearTimeout = () => {};
    bridge.reportCopy(button, true, '已复制', '复制失败');
    assert.equal(button.disabled, false, 'copy button must never be disabled during feedback');
    assert.equal(attrs.has('data-copied'), true);
    assert.equal(tip.textContent, '已复制');

    // Repeated identical announcement appends NBSP so VoiceOver re-announces.
    bridge.reportCopy(button, true, '已复制', '复制失败');
    assert.equal(tip.textContent, '已复制\u00A0');

    // Failure path clears copied attribute and sets failed attribute.
    bridge.reportCopy(button, false, '已复制', '复制失败');
    assert.equal(attrs.has('data-copied'), false);
    assert.equal(attrs.has('data-failed'), true);
    assert.equal(tip.textContent, '复制失败');

    // Timer cleans up attributes and live region.
    scheduledClear();
    assert.equal(attrs.size, 0);
    assert.equal(tip.textContent, '');
  } finally {
    globalThis.setTimeout = origSetTimeout;
    globalThis.clearTimeout = origClearTimeout;
  }

  console.log('PASS: study-bridge plainMathText, reference/copy formatters, fallback copy and accessible feedback.');
}

main().catch(err => {
  console.error(err);
  process.exitCode = 1;
});
