// Regression checks for Modern Web Guidance fixes (popover/dialog, INP, AbortSignal, contrast, lazy vendor).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const appSource = fs.readFileSync(path.join(root, 'static/app.js'), 'utf8').replace(/\r\n/g, '\n');
const htmlSource = fs.readFileSync(path.join(root, 'static/index.html'), 'utf8').replace(/\r\n/g, '\n');
const cssSource = fs.readFileSync(path.join(root, 'static/style.css'), 'utf8').replace(/\r\n/g, '\n');
const workspaceCss = fs.readFileSync(path.join(root, 'static/workspace.css'), 'utf8').replace(/\r\n/g, '\n');

function sliceBlock(startMarker, endMarker) {
  const start = appSource.indexOf(startMarker);
  const end = appSource.indexOf(endMarker, start);
  assert.ok(start >= 0 && end > start, `Missing marker block: ${startMarker} -> ${endMarker}`);
  return appSource.slice(start, end);
}

function makeEl(extra = {}) {
  return {
    hidden: false,
    open: false,
    textContent: '',
    value: '',
    style: {},
    dataset: {},
    className: '',
    listeners: {},
    popShown: 0,
    popHidden: 0,
    popoverOpen: false,
    focused: 0,
    childrenList: [],
    classList: {
      set: new Set(),
      add(k) { this.set.add(k); },
      remove(k) { this.set.delete(k); },
      toggle(k, force) { force ? this.set.add(k) : this.set.delete(k); },
      contains(k) { return this.set.has(k); },
    },
    addEventListener(type, fn, opts) { (this.listeners[type] ??= []).push({fn, opts}); },
    removeEventListener(type, fn) {
      if (!this.listeners[type]) return;
      this.listeners[type] = this.listeners[type].filter(item => item.fn !== fn);
    },
    dispatchEvent(event) {
      const list = [...(this.listeners[event.type] || [])];
      for (const item of list) {
        if (item.opts?.once) this.removeEventListener(event.type, item.fn);
        item.fn(event);
      }
    },
    matches(sel) { return sel === ':popover-open' ? this.popoverOpen : false; },
    showPopover() {
      if (this.popoverOpen) throw new Error('InvalidStateError: popover already open');
      this.popoverOpen = true;
      this.popShown++;
    },
    hidePopover() {
      this.popoverOpen = false;
      this.popHidden++;
    },
    showModal() { this.open = true; },
    close(val) {
      if (val !== undefined) this.returnValue = val;
      this.open = false;
      this.dispatchEvent({type: 'close'});
    },
    focus() { this.focused++; },
    scrollIntoView() {},
    querySelector(sel) { return this.childrenMap?.[sel] ?? null; },
    querySelectorAll() { return []; },
    getBoundingClientRect() { return {top: 500, left: 100, right: 300, bottom: 300}; },
    ...extra,
  };
}

function relativeLuminance(hex) {
  const n = hex.replace('#', '');
  const rgb = [0, 2, 4].map(i => parseInt(n.slice(i, i + 2), 16) / 255).map(c =>
    c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  );
  return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
}

function contrastRatio(hexA, hexB) {
  const [l1, l2] = [relativeLuminance(hexA), relativeLuminance(hexB)].sort((a, b) => b - a);
  return (l1 + 0.05) / (l2 + 0.05);
}

async function testToastAndConfirmAndApi() {
  const nodes = new Map();
  const timers = [];
  let rafQueue = [];
  let previewCalls = [];
  const toastEl = makeEl({hidden: true});
  const imageStatus = makeEl({id: 'image-status', hidden: true});
  const studentError = makeEl({id: 'student-error', hidden: false});
  const imageDialog = makeEl({open: false, childrenMap: {'[data-dialog-status]': imageStatus}});
  const studentDialog = makeEl({open: false, childrenMap: {'[data-dialog-status]': studentError}});
  const confirmDialog = makeEl({open: false, returnValue: ''});
  const confirmTitle = makeEl();
  const confirmMsg = makeEl();
  const confirmOk = makeEl();
  const confirmCancel = makeEl();
  nodes.set('#toast', toastEl);
  nodes.set('#confirm-dialog', confirmDialog);
  nodes.set('#confirm-dialog-title', confirmTitle);
  nodes.set('#confirm-dialog-message', confirmMsg);
  nodes.set('#confirm-dialog-ok', confirmOk);
  nodes.set('#confirm-dialog-cancel', confirmCancel);

  let activeOpenDialog = null;
  let fetchCalls = [];
  let fetchImpl = async () => ({ok: true, json: async () => ({ok: true})});

  const ctx = vm.createContext({
    state: {csrf: 'csrf-1', authEpoch: 0, generation: 1, user: {user_id: 'u-1'}, job: {id: 'job-1'}},
    innerHeight: 800,
    AbortSignal,
    AbortController,
    clearTimeout: () => {},
    setTimeout: (fn, ms) => { timers.push({fn, ms}); return timers.length; },
    requestAnimationFrame: fn => { rafQueue.push(fn); return rafQueue.length; },
    updateTextPreview: target => previewCalls.push(target),
    expireSession: () => {},
    apiErrorMessage: d => d || 'err',
    $: sel => {
      if (sel === 'dialog[open]') return activeOpenDialog;
      return nodes.get(sel);
    },
    $$: () => [],
    document: {querySelector: () => null, createElement: () => makeEl(), head: {append() {}}},
    window: globalThis,
    fetch: (url, opts) => {
      fetchCalls.push({url, opts});
      return fetchImpl(url, opts);
    },
  });

  vm.runInContext(
    sliceBlock('function toast(', 'function clearPrivateState('),
    ctx
  );

  // 1. toast routes into active modal's [data-dialog-status] when open
  activeOpenDialog = imageDialog;
  ctx.toast('局部识别失败');
  assert.equal(imageStatus.textContent, '局部识别失败');
  assert.equal(imageStatus.hidden, false);
  assert.equal(toastEl.popShown, 0);

  ctx.clearDialogStatus(imageDialog);
  assert.equal(imageStatus.textContent, '');
  assert.equal(imageStatus.hidden, true);

  activeOpenDialog = studentDialog;
  ctx.clearDialogStatus(studentDialog);
  assert.equal(studentError.hidden, false, 'alert slot must not stay hidden on clear');
  ctx.toast('姓名不能为空');
  assert.equal(studentError.textContent, '姓名不能为空');
  assert.equal(studentError.hidden, false);

  // 2. toast uses Popover API when no status-bearing modal is open
  activeOpenDialog = null;
  ctx.toast('已保存');
  assert.equal(toastEl.textContent, '已保存');
  assert.equal(toastEl.hidden, false);
  assert.equal(toastEl.popShown, 1);
  // Repeating toast while open must hide first instead of throwing InvalidStateError
  ctx.toast('再次保存');
  assert.equal(toastEl.popHidden, 1);
  assert.equal(toastEl.popShown, 2);
  timers.at(-1).fn();
  assert.equal(toastEl.hidden, true);
  assert.equal(toastEl.popoverOpen, false);

  // 3. scheduleTextPreview coalesces rapid calls via rAF and skips disconnected targets
  const liveTarget = makeEl({isConnected: true});
  const detachedTarget = makeEl({isConnected: false});
  ctx.scheduleTextPreview(liveTarget);
  ctx.scheduleTextPreview(liveTarget);
  ctx.scheduleTextPreview(detachedTarget);
  assert.equal(rafQueue.length, 1);
  rafQueue.shift()();
  assert.deepEqual(previewCalls, [liveTarget]);

  // 4. askConfirm lifecycle, focus, returnValue reset, and re-entrancy
  const p1 = ctx.askConfirm('确认删除吗？', {title: '删除确认', okLabel: '删除'});
  assert.equal(confirmDialog.open, true);
  assert.equal(confirmTitle.textContent, '删除确认');
  assert.equal(confirmMsg.textContent, '确认删除吗？');
  assert.equal(confirmOk.textContent, '删除');
  assert.equal(confirmCancel.focused, 1);
  const p2 = ctx.askConfirm('第二个确认');
  assert.equal(await p1, false, 're-entrant askConfirm must resolve previous call false');
  confirmDialog.close('confirm');
  assert.equal(await p2, true);

  // 5. api() sets AbortSignal + optional priority and maps TimeoutError/AbortError cleanly
  await ctx.api('/api/jobs', {priority: 'low'});
  assert.equal(fetchCalls.at(-1).opts.priority, 'low');
  assert.ok(fetchCalls.at(-1).opts.signal instanceof AbortSignal);
  await ctx.api('/api/jobs');
  assert.equal('priority' in fetchCalls.at(-1).opts, false);

  fetchImpl = async () => { throw Object.assign(new Error('timed out'), {name: 'TimeoutError'}); };
  await assert.rejects(() => ctx.api('/api/jobs'), /等待超时，修改已保留/);
  fetchImpl = async () => { throw Object.assign(new Error('aborted'), {name: 'AbortError'}); };
  await assert.rejects(() => ctx.api('/api/jobs'), /等待超时，修改已保留/);
}

function testMarkQuestionChangedOptimization() {
  let scopedCalls = 0;
  const job = {
    result: {
      observations: ['字迹清晰'],
      warnings: ['第1题数字略淡'],
      warning_states: {'第1题数字略淡': 'pending'},
      note_links: {
        'observation:字迹清晰': {scope: 'all', question_ids: [], checked: false, superseded: false},
        'warning:第1题数字略淡': {scope: 'questions', question_ids: ['q1'], checked: true},
      },
      questions: [
        {id: 'q1', page: 1, number: '1', question: '1+1', student_answer: '2', status: 'correct', reviewed: true, judgment_pending: false},
      ],
    },
  };
  const ctx = vm.createContext({
    state: {job},
    updateScopedReview: () => { scopedCalls++; },
    refreshInk: () => {},
  });
  const noteStart = appSource.indexOf('function noteEntries(');
  const noteEnd = appSource.indexOf('\n}', noteStart) + 2;
  const markStart = appSource.indexOf('function markQuestionChanged(');
  const markEnd = appSource.indexOf('\n}', markStart) + 2;
  vm.runInContext(
    appSource.slice(noteStart, noteEnd) + '\n' + appSource.slice(markStart, markEnd),
    ctx
  );

  // Keystroke 1 in student_answer flips reviewed, judgment_pending, and observation/warning links -> updates once.
  ctx.markQuestionChanged(0, 'student_answer', '20');
  assert.equal(scopedCalls, 1);
  assert.equal(job.result.questions[0].reviewed, false);
  assert.equal(job.result.questions[0].judgment_pending, true);
  assert.equal(job.result.note_links['observation:字迹清晰'].superseded, true);
  assert.equal(job.result.note_links['warning:第1题数字略淡'].checked, false);

  // Repeated keystrokes with no review-state changes do not rescan the review.
  ctx.markQuestionChanged(0, 'student_answer', '202');
  ctx.markQuestionChanged(0, 'explanation', '计算细致');
  assert.equal(scopedCalls, 1, 'subsequent keystrokes must not rescan scoped review');

  // Changing status or source_match still updates scoped review UI.
  ctx.markQuestionChanged(0, 'status', 'incorrect');
  assert.equal(scopedCalls, 2);
}

function testInputListenerAndQuestionFocus() {
  assert.ok(
    appSource.includes("if(event.target.dataset.field){\n    (typeof scheduleTextPreview==='function'?scheduleTextPreview:updateTextPreview)(event.target);\n    const card=event.target.closest('[data-question]');\n    markQuestionChanged(Number(card.dataset.question),event.target.dataset.field,event.target.value);"),
    'review input listener must coalesce preview updates via scheduleTextPreview and avoid collectReview() per keystroke'
  );
  assert.ok(
    appSource.includes("card.querySelector('math-field:not([hidden]), textarea:not([hidden])')?.focus();"),
    '#question-form submit must focus visible math-field or textarea'
  );
  assert.ok(
    appSource.includes("$('#question-error').textContent='每页最多200题，请拆分作业页';$('#question-error').hidden=false;"),
    '#question-form >=200 guard must surface error in #question-error inside the modal'
  );
}

function testStaticMarkupStylesAndContrast() {
  assert.ok(htmlSource.includes('<meta name="text-scale" content="scale">'));
  assert.ok(htmlSource.includes('<main class="login-card"'));
  assert.ok(htmlSource.includes('<search '));
  assert.ok(htmlSource.includes('<dialog id="confirm-dialog"'));
  assert.ok(htmlSource.includes('closedby="any"'));
  assert.ok(htmlSource.includes('popover="manual"'));
  assert.ok(htmlSource.includes('<script src="/static/vendor/katex/katex.min.js" defer></script>'), 'KaTeX JS must remain deferred');
  assert.equal(htmlSource.includes('vendor/mathlive/mathlive.min.js'), false, 'MathLive JS must load lazily');

  assert.ok(cssSource.includes('color-scheme:light dark'));
  assert.ok(cssSource.includes('@media(prefers-color-scheme:dark)'));
  assert.ok(cssSource.includes('dialog::backdrop'));
  assert.ok(cssSource.includes('overscroll-behavior:contain'));
  assert.ok(cssSource.includes('content-visibility:auto'));
  assert.ok(cssSource.includes('@media(forced-colors:active)'));
  assert.ok(cssSource.includes("content:'＋' / ''"));
  assert.ok(cssSource.includes('--focus-ring:#2c6b50'));
  assert.equal(cssSource.includes('solid #93bda5'), false, 'hardcoded #93bda5 focus rings in style.css must use var(--focus-ring)');
  assert.equal(workspaceCss.includes('#93bda5'), false, 'hardcoded #93bda5 in workspace.css must use var(--focus-ring)');
  assert.equal(cssSource.includes('clip:rect('), false, 'deprecated clip:rect must be replaced with clip-path');

  assert.ok(contrastRatio('#a3463a', '#ffffff') >= 4.5, '--red on --paper must meet WCAG AA >= 4.5:1');
  assert.ok(contrastRatio('#44577f', '#edf0f7') >= 4.5, '--info-ink on --info-bg must meet WCAG AA >= 4.5:1');
  assert.ok(contrastRatio('#3c563b', '#e7ece3') >= 4.5, '--pill-ink on --pill-bg must meet WCAG AA >= 4.5:1');
  assert.ok(contrastRatio('#2c6b50', '#f4f1ea') >= 3.0, '--focus-ring on --bg must meet >= 3.0:1');
  assert.ok(contrastRatio('#93bda5', '#1b2722') >= 3.0, 'dark --focus-ring on dark --paper must meet >= 3.0:1');
}

async function main() {
  await testToastAndConfirmAndApi();
  testMarkQuestionChangedOptimization();
  testInputListenerAndQuestionFocus();
  testStaticMarkupStylesAndContrast();
  console.log('Modern UI fixes (AbortSignal timeout, Popover/dialog, INP, focus, contrast, lazy assets): OK');
}

main().catch(err => {
  console.error(err);
  process.exitCode = 1;
});
