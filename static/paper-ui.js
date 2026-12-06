/* Pure view-model calculations, geometry helpers and HTML templates for paper analysis. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.AutoGradePaperUI = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, () => {
  'use strict';

  const GRADES = ['一年级', '二年级', '三年级', '四年级', '五年级', '六年级'];
  const PAPER_STATES = {
    queued: '等待解析',
    processing: '正在解析',
    solving: '正在重解',
    ready: '已解析',
    failed: '待处理',
  };
  const CALL_KINDS = {
    paper_identify: '题目识别',
    paper_solve: '整页解析',
    paper_question: '逐题解答',
    paper_resolve: '单题重解',
    paper_diagram: '单题图解',
  };

  function getDiagrams() {
    if (typeof module === 'object' && module.exports) {
      try { return require('./math-diagram.js'); } catch { return null; }
    }
    return (typeof globalThis !== 'undefined' ? globalThis.AutoGradeDiagrams : null) || null;
  }

  function escapeHTML(value) {
    return String(value ?? '').replace(/[&<>"']/g, ch => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    }[ch]));
  }

  function busy(item) {
    return ['queued', 'processing', 'solving'].includes(item?.status);
  }

  function imageURL(item, variant = 'full') {
    return `/api/paper-images/${encodeURIComponent(item.id)}?variant=${variant}`;
  }

  function computeProgress(doc) {
    const pages = doc?.pages || [];
    const questions = doc?.questions || [];
    const completed = pages.filter(item => item.completed).length;
    const remaining = pages.length - completed;
    const solved = questions.filter(item => item.state === 'ready').length;
    const failed = questions.filter(item => item.state === 'failed').length;
    const needsInput = questions.filter(item => item.state === 'needs_input').length;
    const workingPage = pages.find(item => questions.some(q => q.page === item.page && q.state === 'stale'))
      || pages.find(item => !(item.identified ?? item.completed))
      || null;
    const workingQuestions = questions.filter(item => item.page === workingPage?.page);
    const processed = workingQuestions.filter(item => item.state !== 'stale').length;
    const solving = doc?.status === 'processing' && workingQuestions.length > 0;
    const progressTitle = doc?.status === 'queued'
      ? '等待开始解析'
      : doc?.status === 'solving'
        ? '正在重新解答本题'
        : workingPage
          ? `${solving ? '正在解答' : '正在识别'}第 ${workingPage.page} 页`
          : '正在整理解析结果';
    return {
      completed,
      remaining,
      solved,
      failed,
      needsInput,
      workingPage,
      workingQuestions,
      processed,
      solving,
      progressTitle,
    };
  }

  function uploadPageCount(files = []) {
    return files.reduce((sum, item) => sum + (item.pages || 1), 0);
  }

  function uploadSummaryText(files = []) {
    const count = uploadPageCount(files);
    return files.length
      ? `已选择 ${files.length} 个文件，预览共 ${count} 页（上限 10 页 / 100MB，预览不调用 AI）。`
      : '支持 1—10 个图片或 PDF（单文件 20MB 内、展开后最多 10 页）。预览不调用 AI。';
  }

  function cropBounds(questions, pageNumber, question) {
    if (!question || question.page !== pageNumber || !question.bbox) return null;
    const next = (questions || [])
      .filter(item => item.page === pageNumber && item.bbox && item.bbox.y > question.bbox.y + question.bbox.height)
      .sort((a, b) => a.bbox.y - b.bbox.y)[0];
    const width = Math.min(1, question.bbox.width * 1.08);
    const top = Math.max(0, question.bbox.y - 0.015);
    const bottom = next
      ? Math.max(question.bbox.y + question.bbox.height, next.bbox.y - 0.01)
      : Math.min(1, question.bbox.y + Math.max(question.bbox.height * 1.15, 0.28));
    const height = Math.min(1 - top, bottom - top);
    const x = Math.max(0, Math.min(1 - width, question.bbox.x - (width - question.bbox.width) / 2));
    return { x, y: top, width, height };
  }

  function filterLibrary(items = [], { query = '', grade = '' } = {}) {
    const q = String(query || '').trim().toLowerCase();
    const g = String(grade || '').trim();
    return (items || []).filter(item => {
      if (g && item.grade !== g) return false;
      if (q && !String(item.title || '').toLowerCase().includes(q) && !String(item.grade || '').toLowerCase().includes(q)) return false;
      return true;
    });
  }

  function libraryCardsHTML({ items = [], query = '', grade = '', isPending = false, deletingId = '' } = {}) {
    if (!items.length) {
      return '<div class="empty-state"><h2>还没有试卷</h2><p>上传图片或 PDF 后，答案与解析会保存在这里。</p></div>';
    }
    const filtered = filterLibrary(items, { query, grade });
    if (!filtered.length) {
      return '<div class="empty-state"><h2>没有匹配的试卷</h2><p>试试更换关键词或清除筛选条件。</p><button type="button" class="button secondary" data-paper-filter-clear>清除筛选</button></div>';
    }
    return filtered.map(item => {
      const isWorking = busy(item);
      const stateClass = isWorking ? 'working' : item.status === 'failed' ? 'interrupted' : '';
      const stateText = PAPER_STATES[item.status] || item.status;
      const coverHTML = item.cover_page_id
        ? `<img class="paper-cover" src="${imageURL({ id: item.cover_page_id }, 'thumb')}" alt="" loading="lazy">`
        : '';
      return `<article class="panel paper-list-card" data-paper-card="${escapeHTML(item.id)}">
        <div class="paper-card-preview">
          ${coverHTML}
          <div class="paper-card-info">
            <h2>${escapeHTML(item.title)}</h2>
            <p class="fine">${escapeHTML(item.grade)} · ${item.pages}页</p>
            <span class="paper-state ${stateClass}">${escapeHTML(stateText)}</span>
          </div>
        </div>
        ${item.error ? `<p class="error-text paper-card-error">${escapeHTML(item.error)}</p>` : ''}
        <div class="paper-card-actions">
          <a class="button secondary job-card-primary" href="#papers/${encodeURIComponent(item.id)}" data-open-paper="${escapeHTML(item.id)}" aria-label="查看《${escapeHTML(item.title)}》${isWorking ? '的解析进度' : '的答案与解析'}" ${isPending ? 'aria-disabled="true"' : ''}>${isWorking ? '查看进度' : '查看解析'} →</a>
          <details class="card-menu">
            <summary class="card-menu-trigger" aria-label="${escapeHTML(item.title)}的更多操作"><span aria-hidden="true">···</span></summary>
            <div class="card-menu-panel">
              <button type="button" class="text-button error-text" data-delete-list-paper="${escapeHTML(item.id)}" aria-label="删除试卷：${escapeHTML(item.title)}" ${isPending || isWorking ? 'disabled' : ''}>${deletingId === item.id ? '正在删除…' : '删除试卷'}</button>
            </div>
          </details>
        </div>
      </article>`;
    }).join('');
  }

  function libraryHTML({ items = [], query = '', grade = '', isPending = false, deletingId = '' } = {}) {
    const cardsHTML = libraryCardsHTML({ items, query, grade, isPending, deletingId });
    const hasFilter = Boolean(String(query || '').trim() || String(grade || '').trim());
    const availableGrades = [...new Set(items.map(i => i.grade).filter(Boolean))];
    const filterHTML = items.length >= 2
      ? `<search class="paper-library-filter" aria-label="筛选试卷">
          <label for="paper-library-search" class="visually-hidden">搜索试卷名称</label>
          <input id="paper-library-search" type="search" value="${escapeHTML(query)}" placeholder="搜索试卷名称…" enterkeyhint="search" maxlength="80">
          <label for="paper-library-grade" class="visually-hidden">按年级筛选</label>
          <select id="paper-library-grade">
            <option value="">全部年级</option>
            ${availableGrades.map(g => `<option value="${escapeHTML(g)}" ${g === grade ? 'selected' : ''}>${escapeHTML(g)}</option>`).join('')}
          </select>
          <button type="button" class="text-button" data-paper-filter-clear ${hasFilter ? '' : 'hidden'}>清除</button>
        </search>`
      : '';

    return `<div class="page-heading paper-library-heading">
        <div><h1>试卷解析</h1></div>
        <div class="paper-library-actions">
          <button type="button" class="text-button" data-refresh-papers aria-label="刷新试卷列表" ${isPending ? 'disabled' : ''}>刷新</button>
          <a href="#papers/new" class="button primary" ${isPending ? 'aria-disabled="true"' : ''}>＋ 上传试卷</a>
        </div>
      </div>
      ${filterHTML}
      ${isPending ? `<p class="fine" role="status">${deletingId ? '正在删除试卷…' : '正在刷新试卷…'}</p>` : ''}
      <div class="job-grid paper-library">${cardsHTML}</div>`;
  }

  function uploadFileListHTML(files = []) {
    return files.map((item, i) => `<article class="paper-file">
      <div class="paper-file-previews">${(item.urls || []).map((url, n) => `<img src="${escapeHTML(url)}" alt="${escapeHTML(item.file.name)}第${n + 1}页预览">`).join('')}</div>
      <strong>${escapeHTML(item.file.name)}</strong>
      <span class="fine">${item.error ? escapeHTML(item.error) : item.loading ? '正在生成预览…' : `${item.pages || 1}页`}</span>
      <div class="paper-file-actions">
        <button type="button" class="button secondary" data-file-up="${i}" aria-label="上移${escapeHTML(item.file.name)}" ${i === 0 ? 'disabled' : ''}>上移</button>
        <button type="button" class="button secondary" data-file-down="${i}" aria-label="下移${escapeHTML(item.file.name)}" ${i === files.length - 1 ? 'disabled' : ''}>下移</button>
        <button type="button" class="text-button" data-file-remove="${i}">移除</button>
      </div>
    </article>`).join('');
  }

  function uploadViewHTML({ upload, disabled = false, pickDisabled = disabled, pending = false, canSubmit = false }) {
    const pickerAttrs = pickDisabled ? 'tabindex="-1" aria-disabled="true"' : 'tabindex="0"';
    const uncertainMsg = upload.reselect
      ? (upload.files.length
          ? '已重新选择文件；请先检查提交结果，或点击「以相同内容继续提交」沿用原提交标识。'
          : '上次提交结果待确认；请先重新选择同一份文件，再继续使用原提交标识重试，避免重复收费。')
      : '上次提交结果待确认，请先检查，避免重复收费。';
    const againDisabled = pending || upload.files.some(item => item.loading || item.error);
    const footerControls = upload.uncertain
      ? `<p class="notice" role="status" data-upload-uncertain-notice>${uncertainMsg}</p>
         <div class="paper-tools">
           <button type="button" class="button primary" data-upload-check>检查提交结果</button>
           <button type="button" class="button secondary" data-upload-again ${againDisabled ? 'disabled' : ''}>以相同内容继续提交</button>
           <button type="button" class="text-button" data-upload-release>重新编辑</button>
         </div>`
      : `<button class="button primary" type="submit" ${canSubmit ? '' : 'disabled'}>${pending ? '正在上传，请保持页面打开…' : '生成答案与解析（付费 API）'}</button>`;

    return `<div class="page-heading">
        <div>
          <a href="#papers" class="text-button">← 我的试卷</a>
          <h1>上传空白试卷</h1>
          <p class="muted">核对页序与方向后生成答案，不需要选择学生。</p>
        </div>
      </div>
      <form data-paper-upload class="paper-upload panel">
        <fieldset ${pickDisabled ? 'disabled' : ''}>
          <div class="paper-pick">
            <label class="button primary" role="button" ${pickerAttrs} for="paper-files">选择图片或 PDF</label>
            <label class="button secondary" role="button" ${pickerAttrs} for="paper-camera">拍照</label>
            <input id="paper-files" type="file" multiple accept="image/*,.heic,.heif,.pdf,application/pdf">
            <input id="paper-camera" type="file" accept="image/*" capture="environment">
          </div>
          <div class="paper-file-list" ${upload.files.length ? '' : 'hidden'}>${uploadFileListHTML(upload.files)}</div>
        </fieldset>
        <fieldset ${disabled ? 'disabled' : ''}>
          <div class="paper-upload-meta">
            <div>
              <label for="paper-title">试卷名称</label>
              <input id="paper-title" name="title" maxlength="120" required value="${escapeHTML(upload.title)}" placeholder="选图后自动填入，也可自定义">
            </div>
            <div>
              <label for="paper-grade">年级</label>
              <select id="paper-grade" name="grade">${GRADES.map(value => `<option ${value === upload.grade ? 'selected' : ''}>${value}</option>`).join('')}</select>
            </div>
          </div>
        </fieldset>
        <p class="fine" data-upload-summary>${uploadSummaryText(upload.files)}</p>
        <p class="fine">同账号相同纯文字页自动复用；其余页面逐页识别并逐题解析（付费 API），查看与预览不收费。</p>
        ${footerControls}
      </form>`;
  }

  function headingHTML(paper, lock) {
    const canGrade = !busy(paper) && (paper.questions || []).some(item => item.state === 'ready');
    return `<header class="paper-heading paper-reader-heading">
      <a href="#papers" class="text-button" aria-label="返回我的试卷">←</a>
      <div>
        <h1>${escapeHTML(paper.title)}</h1>
        <p class="fine">${escapeHTML(paper.grade)} · ${paper.pages.length}页</p>
      </div>
      <details class="card-menu paper-header-menu">
        <summary class="card-menu-trigger" aria-label="试卷更多操作"><span aria-hidden="true">···</span></summary>
        <div class="card-menu-panel">
          ${canGrade ? `<button type="button" class="text-button" data-grade-from-paper ${lock ? 'disabled' : ''}>用这份试卷批改作业 →</button>` : ''}
          <button type="button" class="text-button" data-edit-paper-meta ${lock ? 'disabled' : ''}>编辑名称与年级</button>
          <button type="button" class="text-button error-text" data-delete-paper aria-label="删除整份试卷：${escapeHTML(paper.title)}" ${lock ? 'disabled' : ''}>删除整份试卷</button>
        </div>
      </details>
    </header>`;
  }

  function metaEditorHTML(meta, { lock = false, pending = false } = {}) {
    if (!meta) return '';
    return `<form class="panel paper-meta-editor" data-paper-meta-form aria-labelledby="paper-meta-heading">
      <h2 id="paper-meta-heading">编辑试卷名称与年级</h2>
      <fieldset ${lock ? 'disabled' : ''}>
        <legend class="visually-hidden">试卷基本信息</legend>
        <div class="paper-meta-fields">
          <div class="paper-meta-field">
            <label for="paper-meta-title">试卷名称</label>
            <input id="paper-meta-title" name="title" maxlength="120" required enterkeyhint="done" value="${escapeHTML(meta.title)}">
          </div>
          <div class="paper-meta-field">
            <label for="paper-meta-grade">年级</label>
            <select id="paper-meta-grade" name="grade">${GRADES.map(value => `<option value="${escapeHTML(value)}" ${value === meta.grade ? 'selected' : ''}>${escapeHTML(value)}</option>`).join('')}</select>
          </div>
        </div>
      </fieldset>
      <div class="paper-tools">
        <button type="submit" class="button primary" ${lock ? 'disabled' : ''}>${pending ? '正在保存…' : '保存修改（免费）'}</button>
        <button type="button" class="text-button" data-meta-cancel ${lock ? 'disabled' : ''}>取消</button>
      </div>
    </form>`;
  }

  function statusBannerHTML(paper, progress, lock) {
    const { remaining, solved, failed, needsInput, workingQuestions, processed, solving, progressTitle } = progress;
    const errorHTML = paper.error ? `<p class="notice" role="alert">${escapeHTML(paper.error)}</p>` : '';
    const progressHTML = busy(paper)
      ? `<section class="paper-progress" aria-label="试卷解析进度">
          <div class="paper-progress-heading">
            <strong role="status">${progressTitle}</strong>
            <span>${solving ? `本页 ${processed} / ${workingQuestions.length} 题` : `共 ${paper.pages.length} 页`}</span>
          </div>
          <progress class="paper-progress-meter" aria-label="${solving ? '本页解答进度' : progressTitle}" ${solving ? `max="${workingQuestions.length}" value="${processed}"` : ''}></progress>
          <p class="paper-progress-detail">${paper.status === 'solving' ? '其他题目的答案保留。' : `已完成 ${solved} 题${needsInput ? ` · ${needsInput} 题待补充条件` : ''}${failed ? ` · ${failed} 题解答失败，其他题继续处理。` : ''}`}</p>
          <p class="paper-progress-hint">${paper.questions.length ? '已完成的答案可先查看，解析会自动更新。' : '正在读取题干和图形，识别后逐题生成答案。'}</p>
        </section>`
      : '';
    const retryHTML = paper.status === 'failed' && remaining
      ? `<button type="button" class="button secondary" data-retry ${lock ? 'disabled' : ''}>继续未完成的解析（付费 API）</button>`
      : '';
    return errorHTML + progressHTML + retryHTML;
  }

  function navigationHTML(paper, selectedId, index, readLock, overview = false) {
    if (!paper.questions.length) return { topNav: '', chipStrip: '', bottomTurner: '' };
    const optionsHTML = paper.questions.map(item => {
      const suffix = item.state === 'ready'
        ? ''
        : item.state === 'failed'
          ? ' · 解答失败'
          : item.state === 'stale'
            ? ' · 待解答'
            : ' · 条件不足';
      return `<option value="${escapeHTML(item.id)}" ${item.id === selectedId ? 'selected' : ''}>第${escapeHTML(item.number)}题${suffix}</option>`;
    }).join('');
    const topNav = `<nav class="paper-navigation" aria-label="试卷题目导航">
      <select data-jump aria-label="选择题目" ${readLock ? 'disabled' : ''}>${optionsHTML}</select>
      <span class="paper-question-count">${index + 1} / ${paper.questions.length}</span>
      <button type="button" class="text-button paper-overview-toggle" data-overview-toggle aria-pressed="${overview}" ${readLock ? 'disabled' : ''}>${overview ? '返回逐题' : '整卷答案'}</button>
      <button type="button" class="text-button" data-view-source>查看整页</button>
    </nav>`;
    const chipStrip = !overview && paper.questions.length > 1
      ? `<nav class="paper-question-strip" aria-label="按题号快速切换">${paper.questions.map(item => {
          const active = item.id === selectedId;
          const statusMark = item.state === 'failed' ? '!' : item.state === 'needs_input' ? '?' : item.state === 'stale' ? '…' : '';
          const stateCls = item.state === 'ready' ? 'is-ready' : item.state === 'failed' ? 'is-failed' : 'is-pending';
          return `<button type="button" class="paper-q-chip ${stateCls}" data-jump-chip="${escapeHTML(item.id)}" aria-current="${active ? 'true' : 'false'}" aria-label="第${escapeHTML(item.number)}题${statusMark ? '（需关注）' : ''}" ${readLock ? 'disabled' : ''}><span>${escapeHTML(item.number)}</span>${statusMark ? `<i aria-hidden="true">${statusMark}</i>` : ''}</button>`;
        }).join('')}</nav>`
      : '';
    const bottomTurner = `<nav class="paper-turner" aria-label="切换题目">
      <button type="button" class="button secondary" data-prev ${readLock || index <= 0 ? 'disabled' : ''}>← 上一题</button>
      <button type="button" class="button primary" data-next ${readLock || index < 0 || index === paper.questions.length - 1 ? 'disabled' : ''}>下一题 →</button>
    </nav>`;
    return { topNav, chipStrip, bottomTurner };
  }

  function overviewSheetHTML(paper, { lock = false, readLock = false, math }) {
    const readyCount = paper.questions.filter(q => q.state === 'ready').length;
    const rows = paper.questions.map(item => {
      const answerHTML = item.state === 'ready'
        ? `<div class="paper-overview-answer">${math(item.expected_answer || '见步骤')}</div>`
        : `<div class="paper-overview-answer is-pending">${escapeHTML(item.state === 'failed' ? '解答失败' : item.state === 'stale' ? '待解答' : '待补充条件')}</div>`;
      return `<button type="button" class="paper-overview-item" data-overview-pick="${escapeHTML(item.id)}" ${readLock ? 'disabled' : ''}>
        <span class="paper-overview-num">${escapeHTML(item.number)}</span>
        <div class="paper-overview-main">
          <div class="paper-overview-stem">${math(item.question || '题干待补充')}</div>
          ${answerHTML}
        </div>
        <span class="paper-overview-meta">${item.diagram ? '<span class="paper-overview-tag">有图解</span>' : ''}<span aria-hidden="true">看解析 ›</span></span>
      </button>`;
    }).join('');
    return `<section class="panel paper-overview-sheet" aria-label="整卷答案速览">
      <div class="paper-overview-head">
        <div>
          <h2>整卷答案速览</h2>
          <p class="fine">共 ${paper.questions.length} 题${readyCount ? ` · 已解析 ${readyCount} 题` : ''} · 点击任意一题查看思路与图解</p>
        </div>
        <div class="paper-overview-actions">
          <span class="copy-wrap"><button type="button" class="button secondary" data-copy-overview>复制整卷答案</button><span class="copy-tip" role="status"></span></span>
          ${readyCount && !busy(paper) ? `<button type="button" class="button primary" data-grade-from-paper ${lock ? 'disabled' : ''}>用这份试卷批改作业 →</button>` : ''}
        </div>
      </div>
      <div class="paper-overview-list">${rows}</div>
    </section>`;
  }

  function editorHTML(ed, { lock = false, pending = false, pendingAction = 'solve', isConfigured = true, openMathSource = false, openManualFields = false, mathEditor }) {
    const conflictBanner = ed.conflict
      ? '<p class="notice">服务器版本已变化。更正草稿仍保留，请对照上方最新题干。</p><button type="button" class="button secondary" data-resolve-conflict>保留更正，使用当前版本继续</button>'
      : '';
    const manualExpanded = Boolean(ed.question_id && (openManualFields || ed.manualOpen));
    const savingManual = pending && pendingAction === 'manual';
    const solvingAI = pending && pendingAction === 'solve';
    const manualFieldsHTML = ed.question_id
      ? `<details class="paper-manual-fields" ${manualExpanded ? 'open' : ''}>
          <summary>手动修改参考答案、思路与步骤（免费保存）</summary>
          <div class="paper-manual-grid">
            <div class="paper-manual-field">
              <label for="paper-edit-answer">参考答案</label>
              <input id="paper-edit-answer" name="expected_answer" maxlength="3000" value="${escapeHTML(ed.expected_answer || '')}" placeholder="如：\\(24\\) 厘米">
            </div>
            <div class="paper-manual-field">
              <label for="paper-edit-idea">破题思路</label>
              <input id="paper-edit-idea" name="idea" maxlength="600" value="${escapeHTML(ed.idea || '')}" placeholder="一句话点破核心抓手（选填）">
            </div>
            <div class="paper-manual-field">
              <label for="paper-edit-relations">数量关系</label>
              <textarea id="paper-edit-relations" name="relations" rows="2" aria-describedby="paper-relations-hint">${escapeHTML(Array.isArray(ed.relations) ? ed.relations.join('\n') : String(ed.relations || ''))}</textarea>
              <p id="paper-relations-hint" class="fine">每行一条，最多 6 条（选填）。</p>
            </div>
            <div class="paper-manual-field">
              <label for="paper-edit-steps">解题步骤</label>
              <textarea id="paper-edit-steps" name="steps" rows="4" aria-describedby="paper-steps-hint">${escapeHTML(Array.isArray(ed.steps) ? ed.steps.join('\n') : String(ed.steps || ''))}</textarea>
              <p id="paper-steps-hint" class="fine">每行一步，最多 40 步；填满题干、答案与步骤后自动标记为已解析。</p>
            </div>
            <div class="paper-manual-field">
              <label for="paper-edit-kp">知识点标签</label>
              <input id="paper-edit-kp" name="knowledge_point" maxlength="100" value="${escapeHTML(ed.knowledge_point || '')}" placeholder="如：分数应用题（选填）">
            </div>
          </div>
        </details>`
      : '';
    const actionArea = ed.uncertain
      ? '<p class="notice">上次重解结果待确认，输入已保留。检查结果不会调用模型。</p><button type="button" class="button primary" data-check-action>检查重解结果</button>'
      : `<div class="paper-tools paper-editor-actions">${ed.question_id ? `<button type="button" class="button ${manualExpanded ? 'primary' : 'secondary'}" data-save-manual ${lock || ed.conflict ? 'disabled' : ''}>${savingManual ? '正在保存…' : '仅保存修改（免费）'}</button>` : ''}<button type="button" class="button ${ed.question_id && manualExpanded ? 'secondary' : 'primary'}" data-solve ${lock || ed.conflict || !isConfigured ? 'disabled' : ''}>${solvingAI ? '正在重新解答…' : '更正并重新解答（1次 API）'}</button><button type="button" class="text-button" data-edit-cancel ${lock ? 'disabled' : ''}>取消更正</button></div>`;

    return `<section class="panel paper-editor" aria-label="更正题目">
      <h2>${ed.question_id ? (manualExpanded ? '手动编辑题目与解析' : '更正题干') : '补录一道小题'}</h2>
      ${conflictBanner}
      <fieldset ${lock ? 'disabled' : ''}>
        <legend class="visually-hidden">题目编辑字段</legend>
        <label for="paper-edit-number">题号</label>
        <input id="paper-edit-number" name="number" maxlength="100" value="${escapeHTML(ed.number)}">
        <div class="math-mixed-input">
          <label for="paper-edit-question">题干与必要条件</label>
          <div class="math-preview">${mathEditor(ed.question)}</div>
          <details class="math-source" ${openMathSource ? 'open' : ''}>
            <summary>编辑文字</summary>
            <textarea id="paper-edit-question" name="question" maxlength="4000">${escapeHTML(ed.question)}</textarea>
          </details>
        </div>
        ${manualFieldsHTML}
        <p class="fine">${ed.question_id ? '点击公式编辑。直接点“仅保存修改（免费）”不调用 AI；点“更正并重新解答”将参考当前试卷页重新生成答案与步骤。' : '点击公式编辑。图形与表格仍参考当前试卷页；提交后只重新生成本题答案与步骤。'}</p>
      </fieldset>
      ${actionArea}
      <p class="fine">本机草稿按账号保留24小时，退出账号后清除。</p>
    </section>`;
  }

  function diagramSectionHTML({ q, diagramFocus = 'all', diagramKind = 'auto', diagramNotice = '', diagramPending = false, openDiagramTools = false, lock = false, isConfigured = true }) {
    const diagrams = getDiagrams();
    const toolOptions = diagrams?.TOOL_OPTIONS || [
      ['auto', '自动选择图解'],
      ['tape_diagram', '线段图（和差倍 / 分数 / 单位1）'],
      ['motion_diagram', '行程路线图（相遇 / 追及 / 往返）'],
      ['number_line', '数轴 / 时间轴（间隔 / 经过时间）'],
      ['logic_table', '推导 / 对比表（鸡兔同笼 / 枚举）'],
    ];
    const kindSelectHTML = `<label class="diagram-kind-select"><span>选择工具</span><select data-paper-diagram-kind aria-label="选择图解工具" ${lock || diagramPending ? 'disabled' : ''}>${toolOptions.map(([val, text]) => `<option value="${escapeHTML(val)}" ${val === diagramKind ? 'selected' : ''}>${escapeHTML(text)}</option>`).join('')}</select></label>`;
    const noticeHTML = diagramNotice ? `<p class="notice" role="status">${escapeHTML(diagramNotice)}</p>` : '';

    if (q.diagram && diagrams) {
      const report = diagrams.reportHTML(q.diagram, diagramFocus, true, {
        compact: true,
        hideAnswer: true,
        hideIdea: true,
        hideConditions: true,
      });
      return `<section class="paper-diagram-card" aria-label="可视化讲解图">
        ${report}
        ${noticeHTML}
        <div class="paper-diagram-footer">
          <button type="button" class="button secondary" data-paper-diagram-export ${lock || diagramPending ? 'disabled' : ''}>保存讲解图片</button>
          <details class="paper-diagram-redraw" ${openDiagramTools ? 'open' : ''}>
            <summary>换图解</summary>
            <div class="paper-diagram-controls">
              ${kindSelectHTML}
              <button type="button" class="button secondary" data-paper-diagram-generate ${lock || diagramPending || !isConfigured ? 'disabled' : ''}>${diagramPending ? '正在生成讲解图…' : '重新生成（1次 API）'}</button>
            </div>
          </details>
        </div>
      </section>`;
    }

    return `<details class="paper-diagram-builder" ${openDiagramTools || diagramNotice ? 'open' : ''}>
      <summary>＋ 生成讲解图</summary>
      ${noticeHTML}
      <div class="paper-diagram-controls">
        ${kindSelectHTML}
        <button type="button" class="button secondary" data-paper-diagram-generate ${lock || diagramPending || !isConfigured ? 'disabled' : ''}>${diagramPending ? '正在生成讲解图…' : '生成讲解图（1次 API）'}</button>
      </div>
      <p class="fine">适合应用题、分数、行程、时间或枚举题，不改动本题答案。</p>
    </details>`;
  }

  function solutionSectionHTML({
    paper,
    question: q,
    page: p,
    identified,
    lock,
    editorBlockHTML,
    openQuestionTools = false,
    openDiagramTools = false,
    diagramFocus = 'all',
    diagramKind = 'auto',
    diagramNotice = '',
    diagramPending = false,
    maskAnswer = false,
    isConfigured = true,
    math,
  }) {
    const stemHTML = q
      ? `<section class="paper-stem-column" tabindex="-1" aria-label="原题题干"><h2>原题</h2><div class="paper-recognized">${math(q.question || '请补充题干')}</div></section>`
      : '';
    let solutionCard;
    if (q) {
      const answerValueHTML = maskAnswer
        ? `<button type="button" class="paper-answer paper-answer-masked ${q.expected_answer.length > 12 ? 'paper-answer-long' : ''}" data-reveal-answer aria-label="参考答案已遮住，点击显示"><span>${math(q.expected_answer)}</span><small class="paper-mask-cue">点击显示答案</small></button>`
        : `<div class="paper-answer ${q.expected_answer.length > 12 ? 'paper-answer-long' : ''}">${math(q.expected_answer)}</div>`;
      const answerOrNotice = q.state === 'ready'
        ? `<div class="paper-answer-block"><div class="paper-answer-head"><span class="fine">参考答案</span><div class="paper-answer-tools"><button type="button" class="text-button paper-answer-tool" data-mask-answer aria-pressed="${maskAnswer}">${maskAnswer ? '显示答案' : '遮住自测'}</button><span class="copy-wrap"><button type="button" class="text-button paper-answer-tool" data-copy-solution>复制讲解</button><span class="copy-tip" role="status"></span></span></div></div>${answerValueHTML}</div>`
        : `<p class="notice" role="status">${escapeHTML(q.state === 'stale' ? (busy(paper) ? '本题等待解答，完成后会自动显示。' : '本题尚未解答，可点击上方继续未完成的解析。') : q.reason || '请更正题干或补充图形后重新解答。')}</p>`;
      const hasIdea = q.state === 'ready' && (q.idea || (Array.isArray(q.relations) && q.relations.length));
      const ideaHTML = hasIdea
        ? `<div class="paper-idea-card">${q.idea ? `<div class="paper-idea-main"><span class="paper-idea-label">破题思路</span><div>${math(q.idea)}</div></div>` : ''}${Array.isArray(q.relations) && q.relations.length ? `<div class="paper-relations"><span class="paper-idea-label">数量关系</span><ul>${q.relations.map(rel => `<li>${math(rel)}</li>`).join('')}</ul></div>` : ''}</div>`
        : '';
      const diagramHTML = q.state === 'ready'
        ? diagramSectionHTML({ q, diagramFocus, diagramKind, diagramNotice, diagramPending, openDiagramTools, lock, isConfigured })
        : '';
      const stepsHTML = q.state === 'ready'
        ? `<h3>解题步骤</h3><ol class="paper-steps">${q.steps.map(step => `<li>${math(step)}</li>`).join('')}</ol>${q.knowledge_point ? `<p class="paper-kp-tag">${math(q.knowledge_point)}</p>` : ''}`
        : '';
      const editLabel = q.state === 'failed' ? '检查题目并重新解答' : q.state === 'ready' ? '更正题干' : '更正题目';
      solutionCard = `<div class="panel paper-solution">
        ${answerOrNotice}
        ${ideaHTML}
        ${diagramHTML}
        ${stepsHTML}
        <div class="paper-correction">
          <button type="button" class="${q.state === 'ready' ? 'text-button' : 'button primary'}" data-edit ${lock ? 'disabled' : ''}>${editLabel}</button>
          <details class="paper-question-tools" ${openQuestionTools ? 'open' : ''}>
            <summary>更多工具</summary>
            <div class="paper-tools">
              <button type="button" class="button secondary" data-edit-manual ${lock ? 'disabled' : ''}>手动改答案 / 步骤（免费）</button>
              <button type="button" class="button secondary" data-add ${lock || !identified ? 'disabled' : ''}>补录漏题</button>
              <button type="button" class="button secondary" data-position ${lock ? 'disabled' : ''}>框选 / 调位置</button>
              <button type="button" class="text-button error-text" data-delete-question ${lock ? 'disabled' : ''}>删除本题</button>
            </div>
          </details>
        </div>
      </div>`;
    } else {
      const emptyHeading = p?.completed ? '这一页没有识别到题目' : paper.status === 'failed' ? '本页尚未完成识别' : '原图已上传';
      const emptyDesc = paper.status === 'failed'
        ? '原图已保留，可手动继续解析。'
        : p?.completed
          ? '可对照原图，补录遗漏的小题。'
          : '题目识别后会自动显示，可先查看原图。';
      solutionCard = `<div class="panel paper-solution">
        <h2>${emptyHeading}</h2>
        <p>${emptyDesc}</p>
        <button type="button" class="button secondary paper-reading-shortcut" data-view-source>查看原图</button>
        ${identified ? `<button type="button" class="button secondary" data-add ${lock ? 'disabled' : ''}>＋ 补录漏题</button>` : ''}
      </div>`;
    }
    return `<div class="paper-reading-column">
      ${stemHTML}
      <section class="paper-solution-column" aria-label="题目答案与解析" tabindex="-1">${solutionCard}${editorBlockHTML}</section>
    </div>`;
  }

  function photoSectionHTML({ paper, page: p, view, cropMode, selection, pending, readLock, openPhotoOptions = false, math }) {
    const regionsHTML = p
      ? paper.questions.filter(item => item.page === view.pageNumber && item.bbox).map(item => {
          const b = item.bbox;
          const pos = item.answer_position || { x: Math.min(0.94, b.x + b.width), y: Math.min(0.96, b.y + b.height) };
          const label = item.state === 'ready'
            ? (item.expected_answer.length > 12 ? '查看答案' : item.expected_answer)
            : item.state === 'failed'
              ? '解答失败'
              : item.state === 'stale'
                ? (busy(paper) ? '待解答' : '未解答')
                : '条件不足';
          return `<button type="button" class="paper-region ${item.id === view.selected ? 'selected' : ''}" data-region="${escapeHTML(item.id)}" aria-label="选择第${escapeHTML(item.number)}题" style="left:${b.x * 100}%;top:${b.y * 100}%;width:${b.width * 100}%;height:${b.height * 100}%" ${readLock ? 'disabled' : ''}><span>${escapeHTML(item.number)}</span></button><button type="button" class="paper-answer-pin" data-pin="${escapeHTML(item.id)}" aria-label="第${escapeHTML(item.number)}题答案，拖动可调整位置" style="left:${pos.x * 100}%;top:${pos.y * 100}%" ${readLock ? 'disabled' : ''}>${math(label)}</button>`;
        }).join('')
      : '';

    const helpText = cropMode
      ? '拖动框选一整道题；保存位置免费，重新识别会调用 AI。'
      : view.annotations
        ? '点击题目跳转，拖动答案标记可调整位置。'
        : '原图不叠加答案，开启标记后可查看和调整位置。';

    const viewportHTML = p
      ? `<div class="paper-viewport">
          <div class="paper-image-stage${cropMode ? ' paper-selecting' : ''}">
            <img data-paper-image src="${imageURL(p)}" alt="第${view.pageNumber}页试卷">
            <div class="paper-regions" ${view.annotations || cropMode ? '' : 'hidden'}>${regionsHTML}</div>
            <div class="paper-crop-selection" hidden></div>
          </div>
        </div>
        <p class="fine paper-photo-help">${helpText}</p>`
      : '';

    const cropToolsHTML = cropMode
      ? `<div class="paper-tools">
          <button type="button" class="button secondary" data-save-location ${pending || !selection ? 'disabled' : ''}>保存位置（免费）</button>
          <button type="button" class="button secondary" data-recognize ${pending || !selection ? 'disabled' : ''}>按框重识别并解答（1次 API）</button>
          <button type="button" class="button secondary" data-crop-cancel ${pending ? 'disabled' : ''}>取消框选</button>
        </div>`
      : '';

    const multiPageClass = paper.pages.length > 1 ? ' paper-photo-multipage' : '';
    return `<section class="paper-photo-column" aria-label="试卷原图" tabindex="-1">
      <div class="section-heading paper-photo-heading${multiPageClass}">
        <h2>${view.whole ? '试卷原图' : '本题原图'}</h2>
        <label class="paper-page-select">
          <span class="visually-hidden">页码</span>
          <select data-page aria-label="选择试卷页" ${readLock ? 'disabled' : ''}>${paper.pages.map(item => `<option value="${item.page}" ${item.page === view.pageNumber ? 'selected' : ''}>第${item.page}页${item.completed ? '' : ' · 待解析'}</option>`).join('')}</select>
        </label>
        <button type="button" class="button secondary paper-reading-shortcut" data-view-solution>返回解析</button>
      </div>
      <details class="paper-photo-options" ${openPhotoOptions ? 'open' : ''}>
        <summary>原图工具</summary>
        <div class="paper-tools paper-photo-tools">
          <button type="button" class="button secondary" data-whole aria-pressed="${view.whole}" ${readLock ? 'disabled' : ''}>${view.whole ? '聚焦本题' : '查看整页'}</button>
          <button type="button" class="button secondary" data-enlarge>放大原图</button>
          <button type="button" class="text-button" data-annotations aria-pressed="${view.annotations}" ${readLock || cropMode ? 'disabled' : ''}>${view.annotations ? '隐藏答案标记' : '显示答案标记'}</button>
        </div>
      </details>
      ${viewportHTML}
      ${cropToolsHTML}
    </section>`;
  }

  function resourcesPanelHTML(paper, openResources = false) {
    const inputTokens = paper.calls.reduce((sum, c) => sum + c.input_tokens, 0);
    const outputTokens = paper.calls.reduce((sum, c) => sum + c.output_tokens, 0);
    return `<details class="paper-resources" ${openResources ? 'open' : ''}>
      <summary>原件下载与调用记录</summary>
      <div class="paper-tools">${paper.pages.map(item => `<a href="${imageURL(item, 'original')}" download>下载第${item.page}页原件</a>`).join('')}</div>
      ${paper.pages.filter(item => item.reused).map(item => `<p class="fine">第${item.page}页初始解析复用已有结果，未新增调用；后续手动重解另计。</p>`).join('')}
      <p class="fine">${paper.calls.length}次调用 · 输入${inputTokens} Token · 输出${outputTokens} Token。实际费用以模型服务账单为准。</p>
      ${paper.calls.map(call => `<p class="fine">第${call.page || '?'}页 · ${escapeHTML(CALL_KINDS[call.kind] || call.kind)} · ${escapeHTML(call.model)} · ${call.seconds}秒${call.pricing ? ` · ${escapeHTML(call.pricing.currency)} ${call.pricing.min.toFixed(4)}—${call.pricing.max.toFixed(4)}` : ''}</p>`).join('')}
      ${paper.warnings.map(warning => `<p class="fine">${escapeHTML(warning)}</p>`).join('')}
    </details>`;
  }

  function sourceDialogHTML(q, p, pageNumber) {
    return `<dialog class="paper-image-dialog" aria-labelledby="paper-source-title">
      <div class="paper-source-heading">
        <div>
          <h2 id="paper-source-title">${q ? `第${escapeHTML(q.number)}题原图` : '试卷原图'}</h2>
          <p class="fine" data-source-subtitle>第${pageNumber}页 · 完整原图，无答案遮挡</p>
        </div>
        <button type="button" class="button secondary" data-image-close autofocus>返回解析</button>
      </div>
      <div class="paper-source-tools" role="group" aria-label="原图缩放">
        <button type="button" class="button secondary" data-image-zoom="-0.5" aria-label="缩小原图">−</button>
        <button type="button" class="text-button" data-image-fit aria-label="适应宽度" title="适应宽度"><span data-image-scale>100%</span></button>
        <button type="button" class="button secondary" data-image-zoom="0.5" aria-label="放大原图">＋</button>
        <span class="fine">放大后可左右滑动</span>
      </div>
      <div class="paper-source-scroll" tabindex="0" role="region" aria-label="可滚动的完整原图">
        <img src="${p ? imageURL(p) : ''}" alt="第${pageNumber}页完整试卷">
      </div>
    </dialog>`;
  }

  return {
    GRADES,
    PAPER_STATES,
    CALL_KINDS,
    escapeHTML,
    busy,
    imageURL,
    computeProgress,
    uploadPageCount,
    uploadSummaryText,
    cropBounds,
    filterLibrary,
    libraryCardsHTML,
    libraryHTML,
    uploadFileListHTML,
    uploadViewHTML,
    headingHTML,
    metaEditorHTML,
    statusBannerHTML,
    navigationHTML,
    overviewSheetHTML,
    editorHTML,
    solutionSectionHTML,
    photoSectionHTML,
    resourcesPanelHTML,
    sourceDialogHTML,
  };
});
