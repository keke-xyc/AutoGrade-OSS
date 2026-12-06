// Offline unit regressions for paper-ui view-models, crop geometry, XSS escaping and upload reconciliation.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const AutoGradePaperUI = require('../static/paper-ui.js');
const source = fs.readFileSync(path.join(__dirname, '../static/paper-workbench.js'), 'utf8');

function createHarness() {
  const storage = new Map();
  const toasts = [];
  const apiCalls = [];
  let apiImpl = async () => ({ id: null });

  const elements = new Map();
  const root = {
    innerHTML: '',
    listeners: {},
    addEventListener(type, fn) {
      this.listeners[type] = fn;
    },
    replaceChildren() {
      this.innerHTML = '';
    },
    querySelector(selector) {
      return elements.get(selector) || null;
    },
    querySelectorAll() {
      return [];
    },
  };

  const windowObj = {
    addEventListener() {},
    AutoGradePaperUI,
    AutoGradeText: { mixedHTML: value => String(value ?? '') },
    AutoGradeMath: { mount() {} },
    CSS: { escape: value => String(value) },
    URL: {
      createObjectURL: () => 'blob:paper-test',
      revokeObjectURL() {},
    },
    localStorage: {
      getItem: key => (storage.has(key) ? storage.get(key) : null),
      setItem: (key, value) => storage.set(key, String(value)),
      removeItem: key => storage.delete(key),
    },
    location: { hash: '#papers/new' },
    matchMedia: () => ({ matches: true }),
    confirm: () => true,
    crypto: require('node:crypto').webcrypto,
    FormData,
    setTimeout: () => 1,
    clearTimeout() {},
    document: {
      body: { classList: { add() {}, remove() {} } },
      activeElement: null,
      getElementById: id => (id === 'papers-view' ? root : elements.get(`#${id}`) || null),
    },
  };
  Object.defineProperty(windowObj.localStorage, 'keys', {
    value: () => [...storage.keys()],
    enumerable: false,
  });

  const context = vm.createContext({
    ...windowObj,
    window: windowObj,
  });
  vm.runInContext(source, context);

  let currentUser = { user_id: 'teacher-1' };
  const gradedPapers = [];
  const papers = windowObj.AutoGradePapers;
  papers.init({
    api: async (url, options = {}) => {
      apiCalls.push({ url, options });
      return apiImpl(url, options);
    },
    notify: msg => toasts.push(msg),
    getUser: () => currentUser,
    configured: () => true,
    onGradePaper: doc => gradedPapers.push(doc),
  });

  return {
    papers,
    root,
    storage,
    toasts,
    apiCalls,
    gradedPapers,
    elements,
    location: windowObj.location,
    setApi: fn => {
      apiImpl = fn;
    },
    setUser: user => {
      currentUser = user;
    },
  };
}

async function main() {
  const h = createHarness();
  const { computeProgress, cropBounds, uploadSummaryText, libraryHTML, uploadViewHTML } = AutoGradePaperUI;

  // 1. Progress calculation across paper lifecycle stages.
  const queued = computeProgress({
    status: 'queued',
    pages: [{ page: 1, identified: false, completed: false }],
    questions: [],
  });
  assert.equal(queued.progressTitle, '等待开始解析');
  assert.equal(queued.solving, false);
  assert.equal(queued.remaining, 1);

  const identifying = computeProgress({
    status: 'processing',
    pages: [
      { page: 1, identified: true, completed: true },
      { page: 2, identified: false, completed: false },
    ],
    questions: [{ id: 'q1', page: 1, state: 'ready' }],
  });
  assert.equal(identifying.progressTitle, '正在识别第 2 页');
  assert.equal(identifying.solving, false);
  assert.equal(identifying.solved, 1);

  const solvingPage = computeProgress({
    status: 'processing',
    pages: [
      { page: 1, identified: true, completed: false },
      { page: 2, identified: false, completed: false },
    ],
    questions: [
      { id: 'q1', page: 1, state: 'ready' },
      { id: 'q2', page: 1, state: 'stale' },
      { id: 'q3', page: 1, state: 'needs_input' },
    ],
  });
  assert.equal(solvingPage.progressTitle, '正在解答第 1 页');
  assert.equal(solvingPage.solving, true);
  assert.equal(solvingPage.processed, 2);
  assert.equal(solvingPage.workingQuestions.length, 3);
  assert.equal(solvingPage.needsInput, 1);

  const singleResolve = computeProgress({
    status: 'solving',
    pages: [{ page: 1, identified: true, completed: false }],
    questions: [{ id: 'q1', page: 1, state: 'stale' }],
  });
  assert.equal(singleResolve.progressTitle, '正在重新解答本题');

  // 2. Pure cropBounds geometry calculation anduploadSummaryText.
  const questions = [
    { id: 'q1', page: 1, bbox: { x: 0.1, y: 0.1, width: 0.8, height: 0.05 } },
    { id: 'q2', page: 1, bbox: { x: 0.1, y: 0.35, width: 0.8, height: 0.05 } },
  ];
  assert.equal(cropBounds(questions, 2, questions[0]), null, 'different page does not crop');
  assert.equal(cropBounds(questions, 1, { id: 'q3', page: 1, bbox: null }), null, 'missing bbox does not crop');
  const firstBounds = cropBounds(questions, 1, questions[0]);
  assert.ok(firstBounds.y <= 0.1 && firstBounds.y + firstBounds.height <= 0.341, 'stops before next question');
  const lastBounds = cropBounds(questions, 1, questions[1]);
  assert.ok(lastBounds.height >= 0.28, 'last question retains readable minimum vertical context');

  assert.match(uploadSummaryText([]), /支持 1—10 个图片或 PDF/);
  assert.match(uploadSummaryText([{ pages: 2 }, { pages: 3 }]), /已选择 2 个文件，预览共 5 页/);

  // 3. XSS escaping in pure templates.
  const hostileList = libraryHTML({
    items: [{ id: '"><script>', title: '<img src=x onerror=alert(1)>', grade: '五年级', pages: 1, status: 'ready' }],
  });
  assert.doesNotMatch(hostileList, /<script>|<img src=x/);
  const lockedUpload = uploadViewHTML({
    upload: { title: '测试', grade: '五年级', files: [], uncertain: true },
    disabled: true,
    pending: false,
    canSubmit: false,
  });
  assert.match(lockedUpload, /tabindex="-1" aria-disabled="true"/, 'disabled upload locks file picker labels');

  // 4. Silent auto-reconciliation when opening #papers/new with a pending upload key.
  h.storage.set(
    'autograde.paper:teacher-1:upload',
    JSON.stringify({
      submitKey: 'accepted-key-123',
      title: '五年级期中卷',
      grade: '五年级',
      savedAt: Date.now(),
    }),
  );
  h.setApi(async url => {
    if (url === '/api/papers/submissions/accepted-key-123') return { id: 'paper-accepted-99' };
    throw new Error(`unexpected ${url}`);
  });
  await h.papers.open('new');
  assert.equal(h.location.hash, '#papers/paper-accepted-99', 'already accepted submission jumps directly to paper detail');
  assert.equal(h.storage.has('autograde.paper:teacher-1:upload'), false, 'accepted upload clears pending upload key');
  assert.deepEqual(h.toasts, [], 'silent auto-check never shows an unnecessary warning toast');

  // 5. Unaccepted submission keeps recovery controls without firing a toast until explicitly requested.
  h.location.hash = '#papers/new';
  h.storage.set(
    'autograde.paper:teacher-1:upload',
    JSON.stringify({
      submitKey: 'unaccepted-key-456',
      title: '未受理试卷',
      grade: '六年级',
      savedAt: Date.now(),
    }),
  );
  h.setApi(async url => {
    if (url === '/api/papers/submissions/unaccepted-key-456') return { id: null };
    throw new Error(`unexpected ${url}`);
  });
  await h.papers.open('new');
  assert.equal(h.location.hash, '#papers/new');
  assert.match(h.root.innerHTML, /data-upload-check/, 'recovery controls are rendered when submission was not found');
  assert.deepEqual(h.toasts, [], 'initial open does not spam toast');

  // A recovered upload response cannot take over a route the teacher has left.
  for (const entry of ['open', 'resubmit']) {
    const stale = createHarness();
    const key = 'autograde.paper:teacher-1:upload';
    stale.storage.set(key, JSON.stringify({ submitKey: 'slow-key', title: '旧试卷', grade: '五年级', savedAt: Date.now() }));
    if (entry === 'resubmit') await stale.papers.open('new');
    let respond;
    stale.setApi(() => new Promise(resolve => { respond = resolve; }));
    const opening = entry === 'open' ? stale.papers.open('new') : null;
    if (!opening) stale.root.listeners.submit({ target: { matches: () => true }, preventDefault() {} });
    stale.papers.close();
    stale.location.hash = '#students';
    respond({ id: entry === 'open' ? 'accepted-old' : null });
    if (opening) await opening;
    await new Promise(setImmediate);
    assert.equal(stale.location.hash, '#students', entry+' must not navigate after leaving');
    assert.equal(stale.storage.has(key), true, 'superseded checks preserve the recovery key');
    assert.equal(stale.apiCalls.filter(call => call.options.method === 'POST').length, 0, 'superseded checks never resume a paid submission');
    assert.deepEqual(stale.toasts, [], 'superseded checks do not show a not-found toast');
  }

  const released = createHarness();
  released.storage.set('autograde.paper:teacher-1:upload', JSON.stringify({ submitKey: 'released-key', title: '旧试卷', grade: '五年级', savedAt: Date.now() }));
  await released.papers.open('new');
  let respondReleased;
  released.setApi(() => new Promise(resolve => { respondReleased = resolve; }));
  const clickRecovery = selector => released.root.listeners.click({ target: { closest: () => ({ matches: selectors => selectors.split(',').includes(selector) }) } });
  clickRecovery('[data-upload-check]');
  clickRecovery('[data-upload-release]');
  await new Promise(setImmediate);
  const editableForm = released.root.innerHTML;
  respondReleased({ id: 'released-old' });
  await new Promise(setImmediate);
  assert.equal(released.location.hash, '#papers/new', 'a released key cannot redirect the current upload page');
  assert.equal(released.root.innerHTML, editableForm, 'a released check does not replace the editable form');

  // File replacement keeps the visible title and submitted title in sync.
  const u = createHarness();
  await u.papers.open('new');
  const titleInput = { value: '' };
  u.elements.set('#paper-title', titleInput);
  u.elements.set('[data-paper-upload]', { querySelector: () => ({}) });
  u.elements.set('.paper-file-list', { hidden: true, innerHTML: '' });
  u.elements.set('[data-upload-summary]', { textContent: '' });
  const pick = name => u.root.listeners.change({ target: {
    id: 'paper-files', files: [{ name, type: 'image/jpeg', size: 1 }], value: name,
    matches: selector => selector === '#paper-files,#paper-camera',
  } });
  const remove = async () => {
    const button = {
      dataset: { fileRemove: '0' },
      matches: selector => selector.split(',').includes('[data-file-remove]'),
      hasAttribute: attribute => attribute === 'data-file-remove',
    };
    u.root.listeners.click({ target: { closest: () => button } });
    await new Promise(setImmediate);
  };
  pick('first.jpg');
  assert.equal(titleInput.value, 'first');
  await remove();
  assert.equal(titleInput.value, '', 'removing the final file clears its automatic title');
  pick('second.jpg');
  assert.equal(titleInput.value, 'second', 'replacement file supplies the new automatic title');
  titleInput.value = '老师自定试卷';
  u.root.listeners.input({ target: { id: 'paper-title', value: titleInput.value } });
  await remove();
  pick('third.jpg');
  assert.equal(titleInput.value, '老师自定试卷', 'manual titles survive file replacement');
  u.setApi(async () => ({ id: 'created' }));
  u.root.listeners.submit({ target: { matches: () => true }, preventDefault() {} });
  await new Promise(setImmediate);
  assert.equal(u.apiCalls.find(call => call.url === '/api/papers').options.body.get('title'), titleInput.value, 'submitted title matches the visible title');

  // Async Promise confirm + visibilitychange polling pause/resume.
  const visListeners = [];
  let hiddenFlag = false;
  let pollScheduledCount = 0;
  let asyncConfirmReply = false;
  let visPaperStatus = 'processing';
  const visStorage = new Map();
  const visEls = new Map();
  const visRoot = {
    innerHTML: '', listeners: {},
    addEventListener(type, fn) { this.listeners[type] = fn; },
    replaceChildren() { this.innerHTML = ''; },
    querySelector(sel) { return visEls.get(sel) || null; },
    querySelectorAll() { return []; },
  };
  const visWin = {
    addEventListener() {}, AutoGradePaperUI, AutoGradeText: { mixedHTML: v => String(v ?? '') }, AutoGradeMath: { mount() {} },
    CSS: { escape: v => String(v) }, URL: { createObjectURL: () => 'blob:x', revokeObjectURL() {} },
    localStorage: { getItem: k => visStorage.get(k) ?? null, setItem: (k, v) => visStorage.set(k, String(v)), removeItem: k => visStorage.delete(k) },
    location: { hash: '#papers/p1' }, matchMedia: () => ({ matches: true }),
    crypto: require('node:crypto').webcrypto, FormData,
    setTimeout: () => { pollScheduledCount++; return pollScheduledCount; },
    clearTimeout() {},
    document: {
      get hidden() { return hiddenFlag; },
      body: { classList: { add() {}, remove() {} } },
      activeElement: null,
      addEventListener(type, fn) { visListeners.push({ type, fn }); },
      getElementById: id => (id === 'papers-view' ? visRoot : visEls.get(`#${id}`) || null),
    },
  };
  Object.defineProperty(visWin.localStorage, 'keys', { value: () => [...visStorage.keys()], enumerable: false });
  const visCtx = vm.createContext({ ...visWin, window: visWin, document: visWin.document });
  vm.runInContext(source, visCtx);
  const visApiCalls = [];
  visWin.AutoGradePapers.init({
    api: async url => {
      visApiCalls.push(url);
      return { id: 'p1', title: 'P1', grade: '五年级', status: visPaperStatus, revision: 1, pages: [{ id: 'pg1', page: 1, identified: false, completed: false }], questions: [{ id: 'q1', page: 1, number: '1', question: '1+1', state: 'stale', bbox: null }], resources: [], calls: [] };
    },
    notify() {}, confirm: async () => asyncConfirmReply,
    getUser: () => ({ user_id: 'teacher-1' }), configured: () => true,
  });
  hiddenFlag = true;
  await visWin.AutoGradePapers.open('p1');
  assert.equal(pollScheduledCount, 0, 'hidden document must not schedule background paper polling');
  hiddenFlag = false;
  visListeners.filter(l => l.type === 'visibilitychange').forEach(l => l.fn());
  await new Promise(setImmediate);
  assert.ok(visApiCalls.length >= 2 && pollScheduledCount >= 1, 'returning visible refreshes and schedules polling');
  visPaperStatus = 'ready';
  await visWin.AutoGradePapers.open('p1');
  visRoot.listeners.click({ target: { closest: () => ({ matches: sel => sel.split(',').includes('[data-edit]') }) } });
  await new Promise(setImmediate);
  asyncConfirmReply = false;
  assert.equal(await visWin.AutoGradePapers.canLeave(), false, 'async confirm cancel blocks leaving dirty paper editor');
  asyncConfirmReply = true;
  assert.equal(await visWin.AutoGradePapers.canLeave(), true, 'async confirm accept allows leaving dirty paper editor');

  // Embedded diagram display, read-only step highlight, manual redraw & expired draft restore safety.
  const dg = createHarness();
  const tapeDiagram = {
    schema_version: 2,
    kind: 'tape_diagram',
    title: '男女生人数线段图',
    answer: '15人',
    verified: true,
    verification_note: '图中数量关系已通过 SymPy 独立验算',
    drawing: {
      max_parts: 2.5,
      bars: [
        { id: 'b1', label: '男生', segments: [{ id: 's1', parts: 1, text: '1份', role: 'known' }, { id: 's2', parts: 1, text: '1份', role: 'known' }, { id: 's3', parts: 0.5, text: '多6人', role: 'extra' }] },
        { id: 'b2', label: '女生', segments: [{ id: 's4', parts: 1, text: '?', role: 'target' }] },
      ],
      braces: [{ id: 'br1', bar_id: 'b1', from_seg: 0, to_seg: 2, side: 'top', text: '共36人', role: 'known' }],
    },
    steps: [{ label: '标出1份', text: '女生为1份', focus: ['b2', 's4'] }],
  };
  let paperDoc = {
    id: 'p-visual',
    title: '应用题专项',
    grade: '五年级',
    status: 'ready',
    revision: 2,
    pages: [{ id: 'pg1', page: 1, identified: true, completed: true }],
    questions: [{
      id: 'q1',
      page: 1,
      number: '1',
      question: '男生36人，比女生的2倍多6人，女生有多少人？',
      expected_answer: '15人',
      idea: '把女生看作1份，先减多出的6人。',
      relations: ['男生 = 女生 × 2 + 6'],
      steps: ['(36-6)÷2=15（人）'],
      diagram: tapeDiagram,
      state: 'ready',
      bbox: null,
    }],
    calls: [],
    warnings: [],
  };
  const paperWithDiagramHtml = AutoGradePaperUI.solutionSectionHTML({
    paper: paperDoc,
    question: paperDoc.questions[0],
    page: paperDoc.pages[0],
    identified: true,
    lock: false,
    editorBlockHTML: '',
    math: v => String(v ?? ''),
  });
  assert.match(paperWithDiagramHtml, /破题思路/);
  assert.match(paperWithDiagramHtml, /数量关系/);
  assert.match(paperWithDiagramHtml, /<svg[^>]+viewBox="0 0 540 /);
  assert.match(paperWithDiagramHtml, /data-paper-diagram-generate/);

  dg.setApi(async (url, opts) => {
    if (url === '/api/papers/p-visual') return paperDoc;
    if (url === '/api/papers/p-visual/questions/q1/diagram' && opts.method === 'POST') {
      const payload = JSON.parse(opts.body);
      assert.equal(payload.preferred_kind, 'motion_diagram');
      paperDoc = { ...paperDoc, revision: paperDoc.revision + 1 };
      return { paper: paperDoc, diagram_status: 'ready', diagram_message: '' };
    }
    throw new Error(`unexpected ${url}`);
  });
  await dg.papers.open('p-visual');
  const callsAfterOpen = dg.apiCalls.length;
  // Highlighting a diagram step is strictly read-only (zero API calls)
  dg.root.listeners.click({
    target: {
      closest: () => ({
        dataset: { diagramFocus: 'b2,s4' },
        matches: sel => sel.split(',').includes('[data-diagram-focus]'),
        hasAttribute: () => false,
      }),
    },
  });
  await new Promise(setImmediate);
  assert.equal(dg.apiCalls.length, callsAfterOpen, 'clicking diagram step highlight makes zero API calls');

  // Changing preferred diagram tool and confirming invokes POST /diagram
  dg.root.listeners.change({
    target: {
      value: 'motion_diagram',
      matches: sel => sel === '[data-paper-diagram-kind]',
    },
  });
  dg.root.listeners.click({
    target: {
      closest: () => ({
        dataset: {},
        matches: sel => sel.split(',').includes('[data-paper-diagram-generate]'),
        hasAttribute: () => false,
      }),
    },
  });
  await new Promise(setImmediate);
  assert.equal(dg.apiCalls.filter(c => c.url.endsWith('/diagram')).length, 1, 'confirmed diagram redraw posts to /diagram');

  // Clicking [data-restore] after draft expires does not crash
  dg.storage.delete('autograde.paper:teacher-1:p-visual');
  dg.root.listeners.click({
    target: {
      closest: () => ({
        dataset: {},
        matches: sel => sel.split(',').includes('[data-restore]'),
        hasAttribute: () => false,
      }),
    },
  });
  await new Promise(setImmediate);
  assert.ok(dg.toasts.some(msg => msg.includes('过期')), 'expired draft restore shows friendly notice instead of crashing');

  // 8. Overview answer sheet, swipeable question chips, self-test answer masking and grade-from-paper bridge.
  const multiPaper = {
    ...paperDoc,
    questions: [
      paperDoc.questions[0],
      { id: 'q2', page: 1, number: '2', question: '12×5=?', expected_answer: '60', steps: ['12×5=60'], state: 'ready', bbox: null },
    ],
  };
  const nav = AutoGradePaperUI.navigationHTML(multiPaper, 'q1', 0, false, false);
  assert.match(nav.topNav, /data-overview-toggle[^>]*aria-pressed="false"/);
  assert.match(nav.chipStrip, /data-jump-chip="q1"[^>]*aria-current="true"/);
  assert.match(nav.chipStrip, /data-jump-chip="q2"[^>]*aria-current="false"/);

  const overviewHTML = AutoGradePaperUI.overviewSheetHTML(multiPaper, { math: v => String(v ?? '') });
  assert.match(overviewHTML, /整卷答案速览/);
  assert.match(overviewHTML, /data-copy-overview/);
  assert.match(overviewHTML, /data-grade-from-paper/);
  assert.match(overviewHTML, /data-overview-pick="q2"/);

  const maskedHTML = AutoGradePaperUI.solutionSectionHTML({
    paper: multiPaper,
    question: multiPaper.questions[0],
    page: multiPaper.pages[0],
    identified: true,
    lock: false,
    editorBlockHTML: '',
    maskAnswer: true,
    math: v => String(v ?? ''),
  });
  assert.match(maskedHTML, /data-reveal-answer/);
  assert.match(maskedHTML, /paper-answer-masked/);
  assert.match(maskedHTML, /data-mask-answer[^>]*aria-pressed="true"/);

  // Triggering [data-grade-from-paper] passes the active paper document to onGradePaper with zero API calls.
  const callsBeforeBridge = dg.apiCalls.length;
  dg.root.listeners.click({
    target: {
      closest: () => ({
        dataset: {},
        matches: sel => sel.split(',').includes('[data-grade-from-paper]'),
        hasAttribute: () => false,
      }),
    },
  });
  await new Promise(setImmediate);
  assert.equal(dg.gradedPapers.length, 1, 'grade-from-paper invokes bridge callback');
  assert.equal(dg.gradedPapers[0].id, 'p-visual');
  assert.equal(dg.apiCalls.length, callsBeforeBridge, 'grade-from-paper makes zero extra API calls');

  // 9. Paper library search/grade filtering helper & UI threshold (>=2 papers).
  const samplePapers = [
    { id: 'p1', title: '五年级分数期中卷', grade: '五年级', pages: 2, status: 'ready' },
    { id: 'p2', title: '四年级小数的意义', grade: '四年级', pages: 1, status: 'ready' },
    { id: 'p3', title: '五年级方程专项', grade: '五年级', pages: 3, status: 'processing' },
  ];
  assert.equal(AutoGradePaperUI.filterLibrary(samplePapers, { query: '方程' }).length, 1);
  assert.equal(AutoGradePaperUI.filterLibrary(samplePapers, { grade: '五年级' }).length, 2);
  assert.equal(AutoGradePaperUI.filterLibrary(samplePapers, { query: '分数', grade: '五年级' })[0].id, 'p1');
  assert.ok(!AutoGradePaperUI.libraryHTML({ items: samplePapers.slice(0, 1) }).includes('paper-library-search'), 'single-paper library hides search noise');
  assert.match(AutoGradePaperUI.libraryHTML({ items: samplePapers }), /id="paper-library-search"/);

  // 10. Closing paper workbench mid-request clears pending lock so relogin/reopen never deadlocks.
  let resolvePending;
  const lockBench = createHarness();
  lockBench.setApi((url, options) => {
    if (url === '/api/papers/p-lock') return { id: 'p-lock', title: '锁测试卷', grade: '五年级', status: 'ready', revision: 1, pages: [{ id: 'pg1', page: 1, name: 'p1.jpg', identified: true, completed: true }], questions: [{ id: 'q1', page: 1, number: '1', question: '1+1', expected_answer: '2', steps: ['2'], state: 'ready', bbox: null }], warnings: [], calls: [] };
    if (url === '/api/papers/p-lock/questions/q1' && options?.method === 'DELETE') return new Promise(resolve => { resolvePending = resolve; });
    return [];
  });
  await lockBench.papers.open('p-lock');
  lockBench.root.listeners.click({
    target: {
      closest: () => ({
        dataset: { deleteQuestion: 'q1' },
        matches: sel => sel.split(',').includes('[data-delete-question]'),
        hasAttribute: () => false,
      }),
    },
  });
  await new Promise(setImmediate);
  assert.equal(lockBench.papers.canLeave(), false, 'in-flight delete locks navigation before close');
  lockBench.papers.close();
  assert.equal(lockBench.papers.canLeave(), true, 'close() must clear session.pending so subsequent navigation is not deadlocked');
  if (resolvePending) resolvePending({ id: 'p-lock', status: 'ready', revision: 2, pages: [], questions: [], warnings: [], calls: [] });
  await new Promise(setImmediate);

  // 11. Zero-AI paper metadata editing & manual question editing (PUT endpoints, zero /solve calls).
  const editBench = createHarness();
  let editPaper = {
    id: 'p-edit',
    title: '旧试卷名',
    grade: '五年级',
    status: 'ready',
    revision: 4,
    pages: [{ id: 'pg1', page: 1, name: 'p1.jpg', identified: true, completed: true }],
    questions: [{
      id: 'q1',
      page: 1,
      number: '1',
      question: '1+2=?',
      expected_answer: '3',
      idea: '原思路',
      relations: ['和=加数+加数'],
      steps: ['1+2=3'],
      knowledge_point: '加法',
      state: 'ready',
      bbox: null,
    }],
    warnings: [],
    calls: [],
  };
  editBench.setApi(async (url, opts = {}) => {
    if (url === '/api/papers/p-edit' && (!opts.method || opts.method === 'GET')) return editPaper;
    if (url === '/api/papers/p-edit' && opts.method === 'PUT') {
      const body = JSON.parse(opts.body);
      assert.equal(body.revision, editPaper.revision);
      editPaper = { ...editPaper, title: body.title, grade: body.grade, revision: editPaper.revision + 1 };
      return editPaper;
    }
    if (url === '/api/papers/p-edit/questions/q1' && opts.method === 'PUT') {
      const body = JSON.parse(opts.body);
      assert.equal(body.revision, editPaper.revision);
      editPaper = {
        ...editPaper,
        revision: editPaper.revision + 1,
        questions: [{ ...editPaper.questions[0], ...body, state: 'ready' }],
      };
      return editPaper;
    }
    throw new Error(`unexpected ${opts.method || 'GET'} ${url}`);
  });
  await editBench.papers.open('p-edit');
  editBench.root.listeners.click({
    target: { closest: () => ({ dataset: {}, matches: sel => sel.split(',').includes('[data-edit-paper-meta]'), hasAttribute: () => false }) },
  });
  await new Promise(setImmediate);
  assert.match(editBench.root.innerHTML, /data-paper-meta-form/);
  const metaTitle = { value: '新期中卷', removeAttribute() {}, setAttribute() {}, focus() {} };
  const metaGrade = { value: '六年级', focus() {} };
  editBench.elements.set('#paper-meta-title', metaTitle);
  editBench.elements.set('#paper-meta-grade', metaGrade);
  editBench.root.listeners.input({ target: { id: 'paper-meta-title', value: '新期中卷', removeAttribute() {} } });
  editBench.root.listeners.change({ target: { id: 'paper-meta-grade', value: '六年级', matches: () => false } });
  editBench.root.listeners.submit({ target: { matches: sel => sel === '[data-paper-meta-form]' }, preventDefault() {} });
  await new Promise(setImmediate);
  assert.equal(editPaper.title, '新期中卷');
  assert.equal(editPaper.grade, '六年级');

  // Open manual question editor & save via PUT without calling /solve
  editBench.root.listeners.click({
    target: { closest: () => ({ dataset: {}, matches: sel => sel.split(',').includes('[data-edit-manual]'), hasAttribute: () => false }) },
  });
  await new Promise(setImmediate);
  assert.match(editBench.root.innerHTML, /data-save-manual/);
  editBench.elements.set('#paper-edit-number', { value: '1（改）', disabled: false });
  editBench.elements.set('#paper-edit-question', { value: '2+4=?', disabled: false });
  editBench.elements.set('#paper-edit-answer', { value: '6', disabled: false });
  editBench.elements.set('#paper-edit-idea', { value: '凑整相加', disabled: false });
  editBench.elements.set('#paper-edit-relations', { value: '和 = 加数 + 加数\n交换律', disabled: false });
  editBench.elements.set('#paper-edit-steps', { value: '第一步：2+4=6', disabled: false });
  editBench.elements.set('#paper-edit-kp', { value: '整数加法', disabled: false });
  editBench.root.listeners.click({
    target: { closest: () => ({ dataset: {}, matches: sel => sel.split(',').includes('[data-save-manual]'), hasAttribute: () => false }) },
  });
  await new Promise(setImmediate);
  assert.equal(editPaper.questions[0].expected_answer, '6');
  assert.deepEqual(editPaper.questions[0].relations, ['和 = 加数 + 加数', '交换律']);
  assert.equal(editBench.apiCalls.filter(c => c.url.endsWith('/solve')).length, 0, 'manual save must never call paid /solve');

  // 12. Failed diagram redraw refetches paper to re-sync revision and prevent 409 lockouts.
  const diagFailBench = createHarness();
  let dfPaper = { ...editPaper, id: 'p-df', revision: 10 };
  let failDiagramOnce = true;
  diagFailBench.setApi(async (url, opts = {}) => {
    if (url === '/api/papers/p-df' && (!opts.method || opts.method === 'GET')) return dfPaper;
    if (url === '/api/papers/p-df/questions/q1/diagram' && opts.method === 'POST') {
      if (failDiagramOnce) {
        failDiagramOnce = false;
        dfPaper = { ...dfPaper, revision: dfPaper.revision + 2 };
        throw Object.assign(new Error('模拟图解超时'), { status: 502 });
      }
      const body = JSON.parse(opts.body);
      assert.equal(body.revision, 12, 'retry after diagram failure must carry refetched revision 12, not stale 10');
      dfPaper = { ...dfPaper, revision: dfPaper.revision + 2 };
      return { paper: dfPaper, diagram_status: 'ready', diagram_message: '' };
    }
    throw new Error(`unexpected ${opts.method || 'GET'} ${url}`);
  });
  await diagFailBench.papers.open('p-df');
  const clickGen = () => diagFailBench.root.listeners.click({
    target: { closest: () => ({ dataset: {}, matches: sel => sel.split(',').includes('[data-paper-diagram-generate]'), hasAttribute: () => false }) },
  });
  clickGen();
  await new Promise(setImmediate);
  await new Promise(setImmediate);
  clickGen();
  await new Promise(setImmediate);
  assert.equal(dfPaper.revision, 14, 'second diagram request succeeds with synced revision after prior failure');

  // 13. P0 cross-account addFiles async preview abort on logout/reset; P1 reload reselect idempotency; P1 draft restore & meta preservation.
  const leak = createHarness();
  leak.setUser({ user_id: 'teacher-a' });
  let rejectFirstPreview = null;
  leak.setApi(async (url, options = {}) => {
    if (url === '/api/materials/preview') {
      return new Promise((_, reject) => { rejectFirstPreview = reject; });
    }
    if (url.startsWith('/api/papers/submissions/')) return { id: null };
    if (url === '/api/papers' && options.method === 'POST') return { id: 'p-reselected' };
    return {};
  });
  await leak.papers.open('new');
  // Teacher A selects [A1.pdf, A2.jpg], logs out while A1.pdf preview is in flight, then Teacher B logs in.
  leak.root.listeners.change({
    target: {
      id: 'paper-files',
      files: [{ name: 'A1.pdf', type: 'application/pdf', size: 10 }, { name: 'A2.jpg', type: 'image/jpeg', size: 10 }],
      value: 'A1.pdf',
      matches: sel => sel === '#paper-files,#paper-camera',
    },
  });
  await new Promise(setImmediate);
  leak.papers.reset();
  leak.setUser({ user_id: 'teacher-b' });
  rejectFirstPreview(new Error('登录已失效'));
  await new Promise(setImmediate);
  await new Promise(setImmediate);
  assert.equal(leak.apiCalls.filter(c => c.url === '/api/materials/preview').length, 1, 'logout must abort multi-file preview loop');
  await leak.papers.open('new');
  assert.doesNotMatch(leak.root.innerHTML, /A1|A2/, 'Teacher B must never see Teacher A files or title after logout during preview');

  // Reloading uncertain upload unlocks file picker (reselect=true) while keeping title/grade locked and reusing original submitKey.
  leak.storage.set('autograde.paper:teacher-b:upload', JSON.stringify({ submitKey: 'retry-key-99', title: '锁定卷名', grade: '六年级', savedAt: Date.now() }));
  await leak.papers.open('new');
  assert.match(leak.root.innerHTML, /<fieldset >\s*<div class="paper-pick">/, 'reloaded uncertain upload must unlock file picker fieldset');
  assert.match(leak.root.innerHTML, /<fieldset disabled>\s*<div class="paper-upload-meta">/, 'reloaded uncertain upload must keep title/grade locked to submitKey');
  leak.root.listeners.change({
    target: {
      id: 'paper-files',
      files: [{ name: 'resumed.jpg', type: 'image/jpeg', size: 20 }],
      value: 'resumed.jpg',
      matches: sel => sel === '#paper-files,#paper-camera',
    },
  });
  await new Promise(setImmediate);
  leak.root.listeners.click({ target: { closest: () => ({ dataset: {}, matches: s => s.split(',').includes('[data-upload-again]'), hasAttribute: () => false }) } });
  await new Promise(setImmediate);
  await new Promise(setImmediate);
  const repost = leak.apiCalls.find(c => c.url === '/api/papers' && c.options.method === 'POST');
  assert.ok(repost, 're-selecting file after reload must allow idempotent retry submit');
  assert.equal(repost.options.body.get('submit_key'), 'retry-key-99', 're-selected retry must reuse original submitKey');
  assert.equal(repost.options.body.get('title'), '锁定卷名', 're-selected retry must keep locked original title');

  // Verify data-restore switches view.selected & view.pageNumber back to the draft's question/page,
  // and nav() preserves unsaved metaEditor.
  const multi = createHarness();
  const iter13MultiPaper = {
    id: 'p-multi',
    title: '多页试卷',
    grade: '五年级',
    status: 'ready',
    revision: 4,
    error: '',
    pages: [{ id: 'pg1', page: 1, name: 'p1.jpg', completed: true }, { id: 'pg2', page: 2, name: 'p2.jpg', completed: true }],
    questions: [
      { id: 'q1', page: 1, number: '1', question: '1+1', expected_answer: '2', steps: ['1+1=2'], state: 'ready', bbox: null },
      { id: 'q2', page: 2, number: '2', question: '2+2', expected_answer: '4', steps: ['2+2=4'], state: 'ready', bbox: null },
    ],
    warnings: [],
    calls: [],
  };
  multi.setApi(async url => (url === '/api/papers/p-multi' ? iter13MultiPaper : {}));
  await multi.papers.open('p-multi');
  assert.match(multi.root.innerHTML, /paper-photo-multipage/, 'multi-page paper marks photo heading so mobile keeps page selector visible');
  // Open meta editor, modify title, navigate to Q2 -> metaEditor must survive navigation!
  multi.root.listeners.click({ target: { closest: () => ({ dataset: {}, matches: s => s.split(',').includes('[data-edit-paper-meta]'), hasAttribute: () => false }) } });
  await new Promise(setImmediate);
  multi.root.listeners.input({ target: { id: 'paper-meta-title', value: '改名未保存', removeAttribute() {} } });
  multi.root.listeners.click({ target: { closest: () => ({ dataset: {}, matches: s => s.split(',').includes('[data-next]'), hasAttribute: () => false }) } });
  await new Promise(setImmediate);
  assert.match(multi.root.innerHTML, /data-paper-meta-form/, 'switching question must preserve unsaved paper meta editor');
  assert.match(multi.root.innerHTML, /value="改名未保存"/);
  // Save Q1 draft in storage while currently viewing Q2 (page 2), then click [data-restore] -> view must sync to Q1 (page 1)!
  multi.storage.set('autograde.paper:teacher-1:p-multi', JSON.stringify({
    question_id: 'q1', page: 1, number: '1', question: '1+10', revision: 4, mode: 'text', savedAt: Date.now(),
  }));
  multi.root.listeners.click({ target: { closest: () => ({ dataset: {}, matches: s => s.split(',').includes('[data-restore]'), hasAttribute: () => false }) } });
  await new Promise(setImmediate);
  assert.match(multi.root.innerHTML, /data-jump-chip="q1"[^>]*aria-current="true"/, 'restoring Q1 draft from Q2 must switch selected question back to Q1');
  assert.match(multi.root.innerHTML, /value="1" selected>第1页/, 'restoring Q1 draft from page 2 must switch page back to page 1');

  console.log('PASS: paper-ui pure models, crop geometry, XSS escaping, visual diagrams, filtering and silent upload reconciliation.');
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
