/* Owns paper navigation, upload memory and correction drafts; no grading state. */
(() => {
  'use strict';

  const STORAGE_PREFIX = 'autograde.paper:';
  const DRAFT_TTL = 24 * 60 * 60 * 1000;
  const UI = window.AutoGradePaperUI;
  const esc = UI.escapeHTML;
  const busy = UI.busy;
  const math = value => AutoGradeText.mixedHTML(value || '');
  const mathEditor = text => AutoGradeText.mixedHTML(text || '', true);

  let root, api, notify, getUser, configured, onGradePaper, onExportBlob;
  let confirmDialog = message => (typeof confirm === 'function' ? confirm(message) : true);
  let paper = null;
  let library = [];

  const session = {
    owner: '',
    generation: 0,
    active: false,
    pending: false,
    pendingAction: '',
    deletingId: '',
    storageWarning: false,
    timer: null,
  };

  // Read-only navigation and display state. Never marks drafts dirty or triggers paid calls.
  const view = {
    selected: '',
    pageNumber: 1,
    whole: false,
    annotations: false,
    overview: false,
    maskAnswer: false,
    sourceZoom: 1,
    sourceReturn: '',
    diagramFocus: 'all',
    diagramKind: 'auto',
    diagramNotice: '',
    diagramPending: false,
    suppressPinClick: false,
    libraryQuery: '',
    libraryGrade: '',
  };

  // Upload workflow state (#papers/new).
  const upload = {
    files: [],
    title: '',
    autoTitle: '',
    grade: '五年级',
    submitKey: '',
    uncertain: false,
    reselect: false,
  };

  // Correction editor and interactive region selection state (#papers/:id).
  const draft = {
    editor: null,
    metaEditor: null,
    cropMode: false,
    selection: null,
    startPoint: null,
    dragPin: null,
  };

  const $ = selector => root?.querySelector(selector) || null;
  function createRequestKey() {
    if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
      return Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');
    }
    return `${Date.now().toString(16)}${Math.random().toString(16).slice(2)}`;
  }
  function paperFileKind(file) {
    const type = String(file?.type || '').toLowerCase();
    const name = String(file?.name || '');
    if (/^image\/hei[cf](?:-sequence)?$/.test(type) || /\.hei[cf]$/i.test(name)) return 'heif';
    if (['image/jpeg', 'image/png', 'image/webp', 'image/mpo'].includes(type) || /\.(jpe?g|png|webp|mpo)$/i.test(name)) return 'image';
    if (type === 'application/pdf' || /\.pdf$/i.test(name)) return 'pdf';
    return '';
  }
  async function localPaperThumbnail(file) {
    if (typeof document === 'undefined' || typeof createImageBitmap !== 'function') {
      return URL.createObjectURL(file);
    }
    let bitmap = null;
    try {
      bitmap = await createImageBitmap(file);
      const width = bitmap.width || 0;
      const height = bitmap.height || 0;
      if (!width || !height) return URL.createObjectURL(file);
      const scale = Math.min(1, 600 / Math.max(width, height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(width * scale));
      canvas.height = Math.max(1, Math.round(height * scale));
      const ctx = canvas.getContext('2d');
      if (!ctx) return URL.createObjectURL(file);
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.82));
      return blob ? URL.createObjectURL(blob) : URL.createObjectURL(file);
    } catch {
      return URL.createObjectURL(file);
    } finally {
      bitmap?.close?.();
    }
  }
  const storageKey = id => `${STORAGE_PREFIX}${session.owner}:${id}`;
  const isCurrent = serial => session.active && session.generation === serial && getUser()?.user_id === session.owner;
  const isLocked = () => session.pending || busy(paper) || Boolean(draft.editor?.uncertain);
  const isReadLocked = () => session.pending || Boolean(draft.editor?.uncertain);
  const currentQuestion = () => paper?.questions.find(q => q.id === view.selected) || null;
  const currentPage = () => paper?.pages.find(p => p.page === view.pageNumber) || null;

  function store(id, value) {
    try {
      if (value) localStorage.setItem(storageKey(id), JSON.stringify({ ...value, savedAt: Date.now() }));
      else localStorage.removeItem(storageKey(id));
    } catch {
      if (!session.storageWarning) {
        session.storageWarning = true;
        notify('本机草稿无法保存，请保持页面打开并及时提交更正。');
      }
    }
  }

  function load(id) {
    try {
      const value = JSON.parse(localStorage.getItem(storageKey(id)) || 'null');
      if (value && Date.now() - value.savedAt >= 0 && Date.now() - value.savedAt < DRAFT_TTL) return value;
      localStorage.removeItem(storageKey(id));
    } catch {
      /* Browser storage is optional. */
    }
    return null;
  }

  function persist() {
    if (paper && draft.editor) store(paper.id, draft.editor);
  }

  function disposeUploadFiles() {
    for (const item of upload.files) {
      item.disposed = true;
      for (const url of item.urls || []) {
        if (url.startsWith('blob:')) URL.revokeObjectURL(url);
      }
    }
    upload.files = [];
  }

  function clearReaderDraftState(keepMeta = false) {
    draft.editor = null;
    if (!keepMeta) draft.metaEditor = null;
    draft.cropMode = false;
    draft.selection = null;
    draft.startPoint = null;
    draft.dragPin = null;
  }

  function hasDirtyMeta() {
    return Boolean(draft.metaEditor && paper && (draft.metaEditor.title.trim() !== paper.title || draft.metaEditor.grade !== paper.grade));
  }

  function normalizeDraft(saved) {
    const q = saved?.question_id ? paper?.questions?.find(item => item.id === saved.question_id) : null;
    return {
      ...saved,
      expected_answer: typeof saved.expected_answer === 'string' ? saved.expected_answer : (q?.expected_answer || ''),
      idea: typeof saved.idea === 'string' ? saved.idea : (q?.idea || ''),
      relations: Array.isArray(saved.relations) ? saved.relations : (Array.isArray(q?.relations) ? [...q.relations] : []),
      steps: Array.isArray(saved.steps) ? saved.steps : (Array.isArray(q?.steps) ? [...q.steps] : []),
      knowledge_point: typeof saved.knowledge_point === 'string' ? saved.knowledge_point : (q?.knowledge_point || ''),
      manualOpen: Boolean(saved.manualOpen),
    };
  }

  function reset() {
    clearTimeout(session.timer);
    session.generation++;
    session.active = false;
    session.pending = false;
    session.pendingAction = '';
    session.deletingId = '';
    document.body?.classList?.remove('paper-reading');
    paper = null;
    library = [];
    view.libraryQuery = '';
    view.libraryGrade = '';
    clearReaderDraftState();
    disposeUploadFiles();
    upload.title = '';
    upload.autoTitle = '';
    upload.grade = '五年级';
    upload.submitKey = '';
    upload.uncertain = false;
    upload.reselect = false;
    try {
      Object.keys(localStorage).filter(k => k.startsWith(STORAGE_PREFIX)).forEach(k => localStorage.removeItem(k));
    } catch {
      /* No credentials are stored. */
    }
    if (root) root.replaceChildren();
    session.owner = '';
  }

  function canLeave() {
    if (session.pending || draft.editor?.uncertain) {
      notify('提交处理中或结果待确认，请先检查结果。');
      return false;
    }
    if (draft.editor || hasDirtyMeta()) {
      const msg = draft.editor
        ? '更正尚未提交，离开后可从本机草稿恢复。仍然离开吗？'
        : '试卷名称或年级修改尚未保存，仍然离开吗？';
      const answer = confirmDialog(msg, { title: '离开当前试卷', okLabel: '仍然离开' });
      if (answer && typeof answer.then === 'function') {
        return answer.then(ok => {
          if (ok) persist();
          return Boolean(ok);
        });
      }
      if (!answer) return false;
    }
    persist();
    return true;
  }

  function activate(userId) {
    if (session.owner && session.owner !== userId) {
      reset();
    } else if (!session.owner && (upload.files.length || upload.title || upload.submitKey || paper || draft.editor || draft.metaEditor)) {
      disposeUploadFiles();
      upload.title = '';
      upload.autoTitle = '';
      upload.grade = '五年级';
      upload.submitKey = '';
      upload.uncertain = false;
      upload.reselect = false;
      paper = null;
      library = [];
      clearReaderDraftState();
    }
    session.owner = userId;
    try {
      Object.keys(localStorage)
        .filter(k => k.startsWith(STORAGE_PREFIX) && !k.startsWith(`${STORAGE_PREFIX}${userId}:`))
        .forEach(k => localStorage.removeItem(k));
    } catch {
      /* Storage may be disabled. */
    }
  }

  function close() {
    persist();
    clearTimeout(session.timer);
    session.generation++;
    session.active = false;
    session.pending = false;
    session.pendingAction = '';
    session.deletingId = '';
    view.diagramPending = false;
    document.body?.classList?.remove('paper-reading');
    $('.paper-image-dialog[open]')?.close();
  }

  async function nav(index) {
    if (isReadLocked()) return false;
    const serial = session.generation;
    if (draft.editor) {
      const answer = confirmDialog('更正尚未提交，切题后保留为本机草稿。继续吗？', { title: '切换题目', okLabel: '继续' });
      const ok = answer && typeof answer.then === 'function' ? await answer : answer;
      if (!ok || !isCurrent(serial) || isReadLocked()) return false;
    }
    persist();
    clearReaderDraftState(true);
    const q = paper.questions[index];
    if (!q) return false;
    const focusSelector = document.activeElement?.matches('[data-prev]')
      ? '[data-prev]'
      : document.activeElement?.matches('[data-next]')
        ? '[data-next]'
        : document.activeElement?.matches('[data-jump]')
          ? '[data-jump]'
          : null;
    view.selected = q.id;
    view.pageNumber = q.page;
    view.overview = false;
    view.diagramFocus = 'all';
    view.diagramNotice = '';
    renderPaper({ resetQuestionTools: true });
    ($('.paper-stem-column') || $('.paper-solution-column'))?.scrollIntoView({ block: 'start' });
    const control = focusSelector && $(focusSelector);
    if (control && !control.disabled) control.focus({ preventScroll: true });
    else $('.paper-solution-column')?.focus({ preventScroll: true });
    return true;
  }

  async function open(id) {
    if (!root) return;
    const user = getUser();
    if (!user) return;
    activate(user.user_id);
    close();
    session.active = true;
    paper = null;
    clearReaderDraftState();
    view.annotations = false;
    view.overview = false;
    view.maskAnswer = false;
    view.diagramFocus = 'all';
    view.diagramKind = 'auto';
    view.diagramNotice = '';
    view.diagramPending = false;
    const serial = session.generation;
    root.innerHTML = '<p class="notice" role="status">正在打开试卷…</p>';
    try {
      if (id === 'new') {
        const previous = load('upload');
        if (previous) {
          upload.submitKey = previous.submitKey;
          upload.title = previous.title;
          upload.autoTitle = '';
          upload.grade = previous.grade;
          upload.uncertain = true;
          upload.reselect = upload.files.length === 0;
          try {
            if (await checkUpload(true)) return;
          } catch {
            /* Keep recovery controls when status check cannot be completed. */
          }
        } else {
          upload.reselect = false;
        }
        if (isCurrent(serial)) renderUpload();
        return;
      }
      if (!id) {
        const items = await api('/api/papers');
        if (isCurrent(serial)) renderList(items);
        return;
      }
      const value = await api(`/api/papers/${encodeURIComponent(id)}`);
      if (!isCurrent(serial)) return;
      paper = value;
      view.selected = paper.questions[0]?.id || '';
      view.pageNumber = paper.questions[0]?.page || 1;
      view.whole = matchMedia('(min-width:761px)').matches;
      const savedDraft = load(id);
      if (savedDraft && typeof savedDraft.question === 'string' && savedDraft.question.length <= 4000 && Number.isInteger(savedDraft.revision)) {
        draft.editor = normalizeDraft(savedDraft);
        if (draft.editor.question_id && paper.questions.some(q => q.id === draft.editor.question_id)) {
          view.selected = draft.editor.question_id;
          view.pageNumber = draft.editor.page;
        }
        draft.editor.conflict = draft.editor.revision !== paper.revision;
        if (draft.editor.request_key) await reconcile(serial);
      }
      if (isCurrent(serial)) {
        renderPaper({ resetQuestionTools: true });
        schedule();
      }
    } catch (error) {
      if (isCurrent(serial)) {
        root.innerHTML = `<p class="notice" role="alert">${esc(error.message)}</p><a href="#papers" class="button secondary">返回我的试卷</a>`;
      }
    }
  }

  /* ---------- Paper Library View (#papers) ---------- */

  function renderList(items) {
    library = items;
    if (items.length < 2) {
      view.libraryQuery = '';
      view.libraryGrade = '';
    } else if (view.libraryGrade && !items.some(item => item.grade === view.libraryGrade)) {
      view.libraryGrade = '';
    }
    root.innerHTML = UI.libraryHTML({
      items,
      query: view.libraryQuery,
      grade: view.libraryGrade,
      isPending: session.pending,
      deletingId: session.deletingId,
    });
  }

  function syncLibraryCards() {
    const grid = $('.paper-library');
    if (!grid) return;
    grid.innerHTML = UI.libraryCardsHTML({
      items: library,
      query: view.libraryQuery,
      grade: view.libraryGrade,
      isPending: session.pending,
      deletingId: session.deletingId,
    });
    const clearBtn = $('[data-paper-filter-clear]');
    if (clearBtn) clearBtn.hidden = !(view.libraryQuery.trim() || view.libraryGrade);
  }

  async function deletePaper(item, fromList = false) {
    if (!item || session.pending || busy(item) || draft.editor?.uncertain) return;
    const serial = session.generation;
    const savedDraft = draft.editor || load(item.id);
    const answer = confirmDialog(`删除《${item.title}》？试卷原件和全部解析将被永久删除。${savedDraft ? '\n本机未提交的更正草稿也会删除。' : ''}`, { title: '删除试卷', okLabel: '删除' });
    const ok = answer && typeof answer.then === 'function' ? await answer : answer;
    if (!ok || !isCurrent(serial) || session.pending || busy(item) || draft.editor?.uncertain) return;
    const index = library.findIndex(value => value.id === item.id);
    let removed = false;
    session.pending = true;
    session.deletingId = item.id;
    if (fromList) renderList(library);
    else renderPaper();
    try {
      await api(`/api/papers/${encodeURIComponent(item.id)}`, {
        method: 'DELETE',
        body: JSON.stringify({ revision: item.revision }),
      });
      if (!isCurrent(serial)) return;
      store(item.id, null);
      removed = true;
      if (fromList) {
        library = library.filter(value => value.id !== item.id);
      } else {
        clearReaderDraftState();
        paper = null;
        session.pending = false;
        location.hash = '#papers';
      }
      notify('试卷已删除');
    } finally {
      if (isCurrent(serial)) {
        session.pending = false;
        session.deletingId = '';
        if (fromList) {
          renderList(library);
          const next = library[Math.min(index, library.length - 1)];
          const target = removed
            ? (next ? `[data-open-paper="${CSS.escape(next.id)}"]` : 'a[href="#papers/new"]')
            : `[data-paper-card="${CSS.escape(item.id)}"] .card-menu-trigger`;
          $(target)?.focus({ preventScroll: true });
        } else if (!removed) {
          renderPaper();
          $('.paper-header-menu .card-menu-trigger')?.focus({ preventScroll: true });
        }
      }
    }
  }

  /* ---------- Upload View (#papers/new) ---------- */

  function canSubmitUpload() {
    const count = UI.uploadPageCount(upload.files);
    return !session.pending
      && upload.files.length > 0
      && count <= 10
      && !upload.files.some(item => item.loading || item.error)
      && configured();
  }

  function syncUploadForm() {
    if (!session.active || location.hash !== '#papers/new') return;
    const form = $('[data-paper-upload]');
    if (!form) {
      renderUpload();
      return;
    }
    const titleInput = $('#paper-title');
    if (titleInput && titleInput.value !== upload.title) {
      titleInput.value = upload.title;
    }
    const listEl = $('.paper-file-list');
    if (listEl) {
      listEl.hidden = upload.files.length === 0;
      listEl.innerHTML = UI.uploadFileListHTML(upload.files);
    }
    const summaryEl = $('[data-upload-summary]');
    if (summaryEl) {
      summaryEl.textContent = UI.uploadSummaryText(upload.files);
    }
    const uncertainNotice = $('[data-upload-uncertain-notice]');
    if (uncertainNotice && upload.uncertain && upload.reselect) {
      uncertainNotice.textContent = upload.files.length
        ? '已重新选择文件；请先检查提交结果，或点击「以相同内容继续提交」沿用原提交标识。'
        : '上次提交结果待确认；请先重新选择同一份文件，再继续使用原提交标识重试，避免重复收费。';
    }
    const againBtn = form.querySelector('[data-upload-again]');
    if (againBtn) {
      againBtn.disabled = session.pending || upload.files.some(item => item.loading || item.error);
    }
    const submitBtn = form.querySelector('button[type="submit"]');
    if (submitBtn) {
      submitBtn.disabled = !canSubmitUpload();
      submitBtn.textContent = session.pending ? '正在上传，请保持页面打开…' : '生成答案与解析（付费 API）';
    }
  }

  function renderUpload() {
    root.innerHTML = UI.uploadViewHTML({
      upload,
      disabled: session.pending || upload.uncertain,
      pickDisabled: session.pending || (upload.uncertain && !upload.reselect),
      pending: session.pending,
      canSubmit: canSubmitUpload(),
    });
  }

  async function addFiles(chosen) {
    if (session.pending || (upload.uncertain && !upload.reselect)) return;
    const serial = session.generation;
    const owner = session.owner;
    if (!owner || getUser()?.user_id !== owner) return;
    const stillValid = () => (
      isCurrent(serial)
      && session.active
      && session.owner === owner
      && getUser()?.user_id === owner
      && !session.pending
      && (!upload.uncertain || upload.reselect)
    );
    for (const file of chosen) {
      if (!stillValid()) return;
      const kind = paperFileKind(file);
      if (!kind) {
        notify('试卷支持 JPG、PNG、WebP、HEIC / HEIF 图片和 PDF 文件。');
        continue;
      }
      const totalBytes = upload.files.reduce((sum, x) => sum + x.file.size, file.size);
      if (upload.files.length === 10 || file.size > 20 * 1024 * 1024 || totalBytes > 100 * 1024 * 1024) {
        notify('最多10个文件，每个20MB，合计100MB。');
        break;
      }
      const item = { file, urls: [], loading: true, disposed: false };
      upload.files.push(item);
      if (!upload.title && !upload.uncertain) {
        upload.autoTitle = file.name.replace(/\.[^.]+$/, '');
        upload.title = upload.autoTitle;
      }
      syncUploadForm();
      try {
        if (kind === 'pdf') {
          const form = new FormData();
          form.append('file', file);
          const value = await api('/api/materials/preview', { method: 'POST', body: form });
          if (!stillValid()) return;
          if (item.disposed) continue;
          item.urls = value.pages.map(p => p.preview);
          item.pages = value.page_count;
        } else if (kind === 'heif') {
          const form = new FormData();
          form.append('file', file);
          const blob = await api('/api/photos/preview', { method: 'POST', body: form, responseType: 'blob' });
          if (!stillValid()) return;
          if (item.disposed) continue;
          item.urls = [URL.createObjectURL(blob)];
          item.pages = 1;
        } else {
          const thumbUrl = await localPaperThumbnail(file);
          if (!stillValid()) {
            if (thumbUrl.startsWith('blob:')) URL.revokeObjectURL(thumbUrl);
            return;
          }
          if (item.disposed) {
            if (thumbUrl.startsWith('blob:')) URL.revokeObjectURL(thumbUrl);
            continue;
          }
          item.urls = [thumbUrl];
          item.pages = 1;
        }
      } catch (error) {
        if (!stillValid()) return;
        item.error = `预览失败：${error.message}`;
      } finally {
        item.loading = false;
        if (stillValid() && location.hash === '#papers/new') syncUploadForm();
      }
    }
  }

  async function checkUpload(silent = false) {
    if (!upload.submitKey) return false;
    const serial = session.generation;
    const submitKey = upload.submitKey;
    const value = await api(`/api/papers/submissions/${encodeURIComponent(submitKey)}`);
    if (!isCurrent(serial) || upload.submitKey !== submitKey) return false;
    if (value.id) {
      store('upload', null);
      upload.submitKey = '';
      upload.uncertain = false;
      upload.reselect = false;
      disposeUploadFiles();
      location.hash = `#papers/${value.id}`;
      return true;
    }
    if (!silent) notify('目前未找到已受理的试卷，可保持相同文件和提交标识继续提交。');
    return false;
  }

  async function submit() {
    if (session.pending) return;
    const serial = session.generation;
    if (upload.uncertain) {
      const submitKey = upload.submitKey;
      if (await checkUpload() || !isCurrent(serial) || upload.submitKey !== submitKey) return;
    }
    if (!upload.files.length) {
      upload.reselect = true;
      renderUpload();
      notify('请重新选择同一份文件，继续使用原提交标识。');
      return;
    }
    if (upload.files.some(item => item.error)) {
      notify('请先移除预览失败的文件后再提交。');
      return;
    }
    if (!upload.uncertain) {
      const answer = confirmDialog('图片与解析配置相同、已完成且不依赖图形或表格的页面可复用本账号结果；其余页面将逐页识别、逐题调用付费 AI。继续吗？', { title: '确认上传试卷', okLabel: '开始解析' });
      const ok = answer && typeof answer.then === 'function' ? await answer : answer;
      if (!ok || !isCurrent(serial) || session.pending || !upload.files.length) return;
    }
    upload.submitKey ||= createRequestKey();
    store('upload', { submitKey: upload.submitKey, title: upload.title, grade: upload.grade });
    const form = new FormData();
    form.append('submit_key', upload.submitKey);
    form.append('title', upload.title);
    form.append('grade', upload.grade);
    upload.files.forEach(item => form.append('files', item.file));
    session.pending = true;
    upload.uncertain = false;
    upload.reselect = false;
    renderUpload();
    try {
      const value = await api('/api/papers', { method: 'POST', body: form, timeout: 120000 });
      if (isCurrent(serial)) {
        store('upload', null);
        upload.submitKey = '';
        session.pending = false;
        disposeUploadFiles();
        location.hash = `#papers/${value.id}`;
      }
    } catch (error) {
      if (isCurrent(serial)) {
        upload.uncertain = !error.status || error.status >= 500;
        notify(error.message);
        if (!upload.uncertain) {
          store('upload', null);
          upload.submitKey = '';
        }
      }
    } finally {
      if (isCurrent(serial)) {
        session.pending = false;
        if (location.hash === '#papers/new') renderUpload();
      }
    }
  }

  /* ---------- Paper Reader & Editor View (#papers/:id) ---------- */

  function syncSourceDialog(q, p) {
    const dialog = $('.paper-image-dialog');
    if (!dialog) return;
    const titleEl = dialog.querySelector('#paper-source-title');
    if (titleEl) titleEl.textContent = q ? `第${q.number}题原图` : '试卷原图';
    const subEl = dialog.querySelector('[data-source-subtitle]');
    if (subEl) subEl.textContent = `第${view.pageNumber}页 · 完整原图，无答案遮挡`;
    const imgEl = dialog.querySelector('.paper-source-scroll img');
    if (imgEl) {
      const nextSrc = p ? UI.imageURL(p) : '';
      if (imgEl.getAttribute('src') !== nextSrc) imgEl.setAttribute('src', nextSrc);
      imgEl.alt = `第${view.pageNumber}页完整试卷`;
    }
  }

  function renderPaper(options = {}) {
    document.body.classList.add('paper-reading');
    const openPhotoOptions = Boolean($('.paper-photo-options')?.open);
    const openResources = Boolean($('.paper-resources')?.open);
    const openMathSource = Boolean($('.paper-editor .math-source')?.open);
    const manualDetails = $('.paper-manual-fields');
    const openManualFields = manualDetails ? Boolean(manualDetails.open) : Boolean(draft.editor?.manualOpen);
    if (draft.editor && manualDetails) draft.editor.manualOpen = openManualFields;
    const openQuestionTools = !options.resetQuestionTools && Boolean($('.paper-question-tools')?.open);
    const openDiagramTools = !options.resetQuestionTools && Boolean($('.paper-diagram-redraw, .paper-diagram-builder')?.open);

    const q = currentQuestion();
    const p = currentPage();
    const index = paper.questions.findIndex(item => item.id === view.selected);
    const lock = isLocked();
    const readLock = isReadLocked();
    const identified = p?.identified ?? p?.completed;
    const progress = UI.computeProgress(paper);
    const { topNav, chipStrip, bottomTurner } = UI.navigationHTML(paper, view.selected, index, readLock, view.overview);

    const editorBlockHTML = draft.editor
      ? UI.editorHTML(draft.editor, {
          lock,
          pending: session.pending,
          pendingAction: session.pendingAction,
          isConfigured: configured(),
          openMathSource,
          openManualFields,
          mathEditor,
        })
      : load(paper.id)
        ? '<button type="button" class="button secondary" data-restore>恢复上次更正草稿</button>'
        : '';

    const mainSectionHTML = view.overview && paper.questions.length
      ? UI.overviewSheetHTML(paper, { lock, readLock, math })
      : `<div class="paper-layout ${q ? 'paper-has-question' : ''} ${draft.cropMode ? 'paper-locating' : ''}">`
        + `${UI.solutionSectionHTML({
          paper,
          question: q,
          page: p,
          identified,
          lock,
          editorBlockHTML,
          openQuestionTools,
          openDiagramTools,
          diagramFocus: view.diagramFocus,
          diagramKind: view.diagramKind,
          diagramNotice: view.diagramNotice,
          diagramPending: view.diagramPending,
          maskAnswer: view.maskAnswer,
          isConfigured: configured(),
          math,
        })}`
        + `${UI.photoSectionHTML({ paper, page: p, view, cropMode: draft.cropMode, selection: draft.selection, pending: session.pending, readLock, openPhotoOptions, math })}`
        + `</div>${bottomTurner}`;

    const metaEditorBlock = UI.metaEditorHTML(draft.metaEditor, {
      lock,
      pending: session.pending && session.pendingAction === 'meta',
    });
    const readerBodyHTML = `${UI.headingHTML(paper, lock)}${metaEditorBlock}${UI.statusBannerHTML(paper, progress, lock)}${topNav}${chipStrip}${mainSectionHTML}${UI.resourcesPanelHTML(paper, openResources)}`;

    const existingBody = $('.paper-reader-body');
    const existingDialog = $('.paper-image-dialog');
    if (existingBody && existingDialog) {
      existingBody.innerHTML = readerBodyHTML;
      syncSourceDialog(q, p);
    } else {
      root.innerHTML = `<div class="paper-reader-body">${readerBodyHTML}</div>${UI.sourceDialogHTML(q, p, view.pageNumber)}`;
      const sourceDialog = $('.paper-image-dialog');
      sourceDialog?.addEventListener('close', () => {
        if (session.active && sourceDialog.isConnected) $(view.sourceReturn)?.focus({ preventScroll: true });
      });
    }

    const activeChip = $('.paper-q-chip[aria-current="true"]');
    if (activeChip && typeof activeChip.scrollIntoView === 'function') {
      try { activeChip.scrollIntoView({ block: 'nearest', inline: 'nearest' }); } catch { /* Optional smooth alignment. */ }
    }
    const image = $('[data-paper-image]');
    if (image) {
      image.addEventListener('load', () => {
        if ($('[data-paper-image]') === image) layoutImage();
      }, { once: true });
      if (image.complete) layoutImage();
    }
    if (draft.editor) {
      for (const id of ['#paper-edit-number', '#paper-edit-question', '#paper-edit-answer', '#paper-edit-idea', '#paper-edit-relations', '#paper-edit-steps', '#paper-edit-kp']) {
        const field = $(id);
        if (field) field.disabled = lock;
      }
      for (const button of root.querySelectorAll('.paper-editor .math-edit')) button.disabled = lock;
      const editorEl = $('.paper-editor');
      if (editorEl) AutoGradeMath.mount(editorEl);
    }
  }

  function showSource(position = null) {
    const dialog = $('.paper-image-dialog');
    const scroll = $('.paper-source-scroll');
    const image = scroll.querySelector('img');
    const q = currentQuestion();
    image.style.width = `${view.sourceZoom * 100}%`;
    $('[data-image-scale]').textContent = `${Math.round(view.sourceZoom * 100)}%`;
    $('[data-image-zoom="-0.5"]').disabled = view.sourceZoom <= 1;
    $('[data-image-zoom="0.5"]').disabled = view.sourceZoom >= 3;
    if (!dialog.open) dialog.showModal();
    const locate = () => {
      if (!dialog.open || !dialog.isConnected) return;
      if (position) {
        scroll.scrollLeft = position.left;
        scroll.scrollTop = position.top;
      } else if (q?.bbox) {
        scroll.scrollLeft = Math.max(0, (q.bbox.x + q.bbox.width / 2) * image.clientWidth - scroll.clientWidth / 2);
        scroll.scrollTop = Math.max(0, q.bbox.y * image.clientHeight - 16);
      } else {
        scroll.scrollLeft = 0;
        scroll.scrollTop = 0;
      }
    };
    if (image.complete) locate();
    else image.addEventListener('load', locate, { once: true });
  }

  function zoomSource(value) {
    const scroll = $('.paper-source-scroll');
    const image = scroll?.querySelector('img');
    if (!image || !image.clientWidth || !image.clientHeight) return;
    const centerX = (scroll.scrollLeft + scroll.clientWidth / 2) / image.clientWidth;
    const centerY = (scroll.scrollTop + scroll.clientHeight / 2) / image.clientHeight;
    view.sourceZoom = Math.max(1, Math.min(3, value));
    image.style.width = `${view.sourceZoom * 100}%`;
    $('[data-image-scale]').textContent = `${Math.round(view.sourceZoom * 100)}%`;
    $('[data-image-zoom="-0.5"]').disabled = view.sourceZoom <= 1;
    $('[data-image-zoom="0.5"]').disabled = view.sourceZoom >= 3;
    scroll.scrollLeft = centerX * image.clientWidth - scroll.clientWidth / 2;
    scroll.scrollTop = centerY * image.clientHeight - scroll.clientHeight / 2;
  }

  function updateEditor() {
    if (!draft.editor || isLocked()) return;
    const qEl = $('#paper-edit-question');
    const nEl = $('#paper-edit-number');
    const text = qEl ? qEl.value : draft.editor.question;
    const number = nEl ? nEl.value : draft.editor.number;
    if (draft.editor.question !== text || draft.editor.number !== number) draft.editor.request_key = '';
    draft.editor.question = text;
    draft.editor.number = number;
    const ansEl = $('#paper-edit-answer');
    if (ansEl) draft.editor.expected_answer = ansEl.value;
    const ideaEl = $('#paper-edit-idea');
    if (ideaEl) draft.editor.idea = ideaEl.value;
    const relEl = $('#paper-edit-relations');
    if (relEl) draft.editor.relations = relEl.value === '' ? [] : relEl.value.split(/\r?\n/);
    const stepsEl = $('#paper-edit-steps');
    if (stepsEl) draft.editor.steps = stepsEl.value === '' ? [] : stepsEl.value.split(/\r?\n/);
    const kpEl = $('#paper-edit-kp');
    if (kpEl) draft.editor.knowledge_point = kpEl.value;
    const manualDetails = $('.paper-manual-fields');
    if (manualDetails) draft.editor.manualOpen = Boolean(manualDetails.open);
    const preview = $('.paper-editor .math-preview');
    if (preview && !preview.querySelector('math-field')) preview.innerHTML = mathEditor(draft.editor.question);
    persist();
  }

  async function beginEdit(add = false, manual = false) {
    if (isLocked()) return;
    const serial = session.generation;
    if (draft.editor) persist();
    const q = add ? null : currentQuestion();
    const previous = load(paper.id);
    if (previous && previous.question_id !== (q?.id || null)) {
      const answer = confirmDialog('开始这道题的更正会替换上一次本机草稿，继续吗？', { title: '替换未提交草稿', okLabel: '继续' });
      const ok = answer && typeof answer.then === 'function' ? await answer : answer;
      if (!ok || !isCurrent(serial) || isLocked()) return;
    }
    draft.editor = {
      revision: paper.revision,
      question_id: q?.id || null,
      page: view.pageNumber,
      number: q?.number || String(paper.questions.filter(item => item.page === view.pageNumber).length + 1),
      question: q?.question || '',
      expected_answer: q?.expected_answer || '',
      idea: q?.idea || '',
      relations: Array.isArray(q?.relations) ? [...q.relations] : [],
      steps: Array.isArray(q?.steps) ? [...q.steps] : [],
      knowledge_point: q?.knowledge_point || '',
      manualOpen: Boolean(manual && q),
      bbox: q?.bbox || null,
      mode: 'text',
      request_key: '',
      conflict: false,
      uncertain: false,
    };
    persist();
    renderPaper({ resetQuestionTools: true });
    $('.paper-editor')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    if (add) {
      const mathDetails = $('.paper-editor .math-source');
      if (mathDetails) mathDetails.open = true;
      $('#paper-edit-question')?.focus();
    } else if (manual && q) {
      $('#paper-edit-answer')?.focus({ preventScroll: true });
    } else {
      ($('.paper-editor .math-edit') || $('#paper-edit-number'))?.focus({ preventScroll: true });
    }
  }

  async function savePaperMeta() {
    if (isLocked() || !paper || !draft.metaEditor) return;
    const titleEl = $('#paper-meta-title');
    const gradeEl = $('#paper-meta-grade');
    const title = String(titleEl ? titleEl.value : draft.metaEditor.title).trim();
    const grade = String(gradeEl ? gradeEl.value : draft.metaEditor.grade).trim();
    draft.metaEditor.title = title;
    draft.metaEditor.grade = grade;
    if (!title) {
      titleEl?.setAttribute('aria-invalid', 'true');
      notify('请填写试卷名称');
      titleEl?.focus();
      return;
    }
    if (!grade) {
      notify('请选择年级');
      gradeEl?.focus();
      return;
    }
    if (title === paper.title && grade === paper.grade) {
      draft.metaEditor = null;
      renderPaper();
      notify('试卷信息未变化');
      $('.paper-header-menu .card-menu-trigger')?.focus({ preventScroll: true });
      return;
    }
    const serial = session.generation;
    const oldRevision = paper.revision;
    session.pending = true;
    session.pendingAction = 'meta';
    renderPaper();
    try {
      const value = await api(`/api/papers/${encodeURIComponent(paper.id)}`, {
        method: 'PUT',
        body: JSON.stringify({ revision: paper.revision, title, grade }),
      });
      if (isCurrent(serial)) {
        paper = value;
        const idx = library.findIndex(item => item.id === paper.id);
        if (idx >= 0) library[idx] = { ...library[idx], title: paper.title, grade: paper.grade, revision: paper.revision };
        draft.metaEditor = null;
        if (draft.editor && !draft.editor.conflict && draft.editor.revision === oldRevision) {
          draft.editor.revision = paper.revision;
          persist();
        }
        notify('试卷名称与年级已保存');
      }
    } catch (error) {
      if (isCurrent(serial)) notify(error.message);
    } finally {
      if (isCurrent(serial)) {
        session.pending = false;
        session.pendingAction = '';
        renderPaper();
        if (!draft.metaEditor) $('.paper-header-menu .card-menu-trigger')?.focus({ preventScroll: true });
        else $('#paper-meta-title')?.focus({ preventScroll: true });
      }
    }
  }

  async function saveManualQuestion() {
    if (isLocked() || !paper || !draft.editor?.question_id || draft.editor.conflict) return;
    updateEditor();
    const number = String(draft.editor.number || '').trim();
    const question = String(draft.editor.question || '').trim();
    const expected_answer = String(draft.editor.expected_answer || '').trim();
    const idea = String(draft.editor.idea || '').trim();
    const knowledge_point = String(draft.editor.knowledge_point || '').trim();
    const rawRelations = Array.isArray(draft.editor.relations) ? draft.editor.relations : String(draft.editor.relations || '').split(/\r?\n/);
    const rawSteps = Array.isArray(draft.editor.steps) ? draft.editor.steps : String(draft.editor.steps || '').split(/\r?\n/);
    const relations = rawRelations.map(line => line.trim()).filter(Boolean);
    const steps = rawSteps.map(line => line.trim()).filter(Boolean);
    if (!number) {
      notify('请填写题号');
      $('#paper-edit-number')?.focus();
      return;
    }
    if (/\\placeholder\b/.test(question) || /\\placeholder\b/.test(expected_answer)) {
      notify('请补全公式占位符后再保存');
      return;
    }
    if (relations.length > 6) {
      notify('数量关系最多填写 6 条，请精简后再保存');
      $('#paper-edit-relations')?.focus();
      return;
    }
    if (relations.some(line => line.length > 200)) {
      notify('单条数量关系不超过 200 字，请精简后再保存');
      $('#paper-edit-relations')?.focus();
      return;
    }
    if (steps.length > 40) {
      notify('解题步骤最多填写 40 步，请精简后再保存');
      $('#paper-edit-steps')?.focus();
      return;
    }
    if (steps.some(line => line.length > 2000)) {
      notify('单步讲解不超过 2000 字，请精简后再保存');
      $('#paper-edit-steps')?.focus();
      return;
    }
    const serial = session.generation;
    const targetId = draft.editor.question_id;
    session.pending = true;
    session.pendingAction = 'manual';
    renderPaper();
    try {
      const value = await api(`/api/papers/${encodeURIComponent(paper.id)}/questions/${encodeURIComponent(targetId)}`, {
        method: 'PUT',
        body: JSON.stringify({
          revision: paper.revision,
          number,
          question,
          expected_answer,
          idea,
          relations,
          steps,
          knowledge_point,
        }),
      });
      if (isCurrent(serial)) {
        paper = value;
        view.selected = targetId;
        store(paper.id, null);
        draft.editor = null;
        notify('题目修改已免费保存');
      }
    } catch (error) {
      if (isCurrent(serial)) notify(error.message);
    } finally {
      if (isCurrent(serial)) {
        session.pending = false;
        session.pendingAction = '';
        renderPaper({ resetQuestionTools: !draft.editor });
        if (!draft.editor) $('.paper-solution-column')?.focus({ preventScroll: true });
      }
    }
  }

  function layoutImage() {
    // A queued image load can run after deletion clears the paper but before navigation removes the reader.
    if (!session.active || !paper) return;
    const activeChip = $('.paper-q-chip[aria-current="true"]');
    if (activeChip && typeof activeChip.scrollIntoView === 'function') {
      try { activeChip.scrollIntoView({ block: 'nearest', inline: 'nearest' }); } catch { /* Optional smooth alignment. */ }
    }
    const image = $('[data-paper-image]');
    const viewport = $('.paper-viewport');
    const stage = $('.paper-image-stage');
    const q = currentQuestion();
    if (!image?.naturalWidth || !viewport || !stage) return;
    const box = !view.whole && !draft.cropMode ? UI.cropBounds(paper.questions, view.pageNumber, q) : null;
    viewport.style.aspectRatio = box ? String(box.width * image.naturalWidth / (box.height * image.naturalHeight)) : '';
    stage.style.position = box ? 'absolute' : 'relative';
    stage.style.width = box ? `${100 / box.width}%` : '100%';
    stage.style.left = box ? `${-box.x / box.width * 100}%` : '0';
    stage.style.top = box ? `${-box.y / box.height * 100}%` : '0';
    for (const pin of root.querySelectorAll('[data-pin]')) {
      if (!stage.offsetWidth || !stage.offsetHeight) continue;
      const item = paper.questions.find(entry => entry.id === pin.dataset.pin);
      const pinWidth = pin.offsetWidth / stage.offsetWidth;
      const pinHeight = pin.offsetHeight / stage.offsetHeight;
      const position = item.answer_position || { x: item.bbox.x + item.bbox.width, y: item.bbox.y + item.bbox.height - pinHeight };
      pin.style.left = `${Math.max(Math.min(1, pinWidth), Math.min(1, position.x)) * 100}%`;
      pin.style.top = `${Math.max(0, Math.min(1 - pinHeight, position.y)) * 100}%`;
    }
    viewport.classList.toggle('paper-cropped', Boolean(box));
    drawSelection();
  }

  function drawSelection() {
    const box = $('.paper-crop-selection');
    if (!box) return;
    box.hidden = !draft.selection || !draft.cropMode;
    if (draft.selection) {
      Object.assign(box.style, {
        left: `${draft.selection.x * 100}%`,
        top: `${draft.selection.y * 100}%`,
        width: `${draft.selection.width * 100}%`,
        height: `${draft.selection.height * 100}%`,
      });
    }
    const invalid = session.pending || !draft.selection || draft.selection.width < 0.01 || draft.selection.height < 0.01;
    for (const button of root.querySelectorAll('[data-save-location],[data-recognize]')) button.disabled = invalid;
  }

  function pointer(event) {
    const stage = $('.paper-image-stage');
    const rect = stage?.getBoundingClientRect();
    if (!rect || !rect.width || !rect.height) return null;
    return {
      x: Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)),
      y: Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height)),
    };
  }

  async function saveLocation(box, position = null, targetQuestion = null) {
    if (isLocked()) return;
    const serial = session.generation;
    const q = targetQuestion || currentQuestion();
    if (!q) return;
    const exitedCrop = draft.cropMode;
    session.pending = true;
    renderPaper();
    try {
      const value = await api(`/api/papers/${paper.id}/questions/${q.id}/location`, {
        method: 'PUT',
        body: JSON.stringify({ revision: paper.revision, bbox: box, answer_position: position }),
      });
      if (isCurrent(serial)) {
        paper = value;
        draft.cropMode = false;
        draft.selection = null;
        if (draft.editor) {
          if (draft.editor.question_id === q.id) draft.editor.bbox = box;
          if (!draft.editor.conflict) draft.editor.revision = paper.revision;
          persist();
        }
      }
    } catch (error) {
      if (isCurrent(serial)) notify(error.message);
    } finally {
      if (isCurrent(serial)) {
        session.pending = false;
        renderPaper();
        if (exitedCrop && !draft.cropMode) {
          ($('.paper-question-tools > summary') || $('.paper-photo-column'))?.focus({ preventScroll: true });
        }
      }
    }
  }

  async function reconcile(serial = session.generation) {
    if (!draft.editor?.request_key) return;
    const status = await api(`/api/papers/${paper.id}/actions/${encodeURIComponent(draft.editor.request_key)}`);
    if (!isCurrent(serial)) return;
    const value = await api(`/api/papers/${paper.id}`);
    if (!isCurrent(serial)) return;
    paper = value;
    if (status.question_id && !draft.editor.question_id) draft.editor.question_id = status.question_id;
    if (status.status === 'done') {
      if (status.question_id) view.selected = status.question_id;
      store(paper.id, null);
      draft.editor = null;
      notify('已取得本题解答，没有重复调用。');
    } else if (status.status === 'pending') {
      draft.editor.uncertain = true;
      persist();
    } else {
      draft.editor.uncertain = false;
      if (status.status === 'failed') {
        const saved = paper.questions.find(q => q.id === draft.editor.question_id);
        draft.editor.conflict = !saved || saved.question !== draft.editor.question;
        if (!draft.editor.conflict) draft.editor.revision = paper.revision;
        draft.editor.request_key = '';
      } else {
        draft.editor.conflict = draft.editor.revision !== paper.revision;
      }
      persist();
    }
  }

  async function solve(mode = 'text') {
    if (session.pending || busy(paper) || draft.editor?.conflict) return;
    if (!draft.editor) {
      await beginEdit();
      if (!draft.editor || session.pending || busy(paper) || draft.editor?.conflict) return;
    }
    if (mode === 'image') {
      draft.editor.mode = 'image';
      draft.editor.bbox = draft.selection;
    } else {
      updateEditor();
      draft.editor.mode = 'text';
    }
    if (mode === 'text' && (!draft.editor.question.trim() || /\\placeholder\b/.test(draft.editor.question))) {
      notify('请填完整题干与公式空格。');
      return;
    }
    const serial = session.generation;
    const answer = confirmDialog('将调用1次付费 AI，只重新解答本题。继续吗？', { title: '重新解答本题', okLabel: '重新解答' });
    const ok = answer && typeof answer.then === 'function' ? await answer : answer;
    if (!ok || !isCurrent(serial) || session.pending || busy(paper) || !draft.editor || draft.editor?.conflict) return;
    draft.editor.request_key ||= createRequestKey();
    draft.editor.uncertain = false;
    persist();
    session.pending = true;
    session.pendingAction = 'solve';
    renderPaper();
    const { revision, request_key, question_id, page, number, question, bbox, mode: inputMode } = draft.editor;
    try {
      const value = await api(`/api/papers/${paper.id}/solve`, {
        method: 'POST',
        body: JSON.stringify({ revision, request_key, question_id, page, number, question, bbox, mode: inputMode }),
        timeout: 330000,
      });
      if (isCurrent(serial)) {
        paper = value;
        view.selected = question_id || paper.questions.filter(q => q.page === page).at(-1)?.id || view.selected;
        view.pageNumber = page;
        store(paper.id, null);
        clearReaderDraftState();
      }
    } catch (error) {
      if (isCurrent(serial)) {
        notify(error.message);
        draft.editor.uncertain = !error.status || error.status >= 500;
        persist();
        try {
          await reconcile(serial);
        } catch {
          /* Keep the request key until its outcome can be checked. */
        }
      }
    } finally {
      if (isCurrent(serial)) {
        session.pending = false;
        session.pendingAction = '';
        renderPaper();
        schedule();
      }
    }
  }

  const isHidden = () => typeof document !== 'undefined' && Boolean(document.hidden);

  async function refresh() {
    if (!paper || session.pending || isHidden()) return;
    const serial = session.generation;
    try {
      const statusInfo = await api(`/api/papers/${encodeURIComponent(paper.id)}/status`, { priority: 'low' });
      if (!isCurrent(serial)) return;
      const changed = statusInfo.revision !== paper.revision || statusInfo.status !== paper.status || statusInfo.updated !== paper.updated;
      if (changed) {
        const value = await api(`/api/papers/${encodeURIComponent(paper.id)}`);
        if (!isCurrent(serial)) return;
        paper = value;
        if (!view.selected && paper.questions.length) {
          view.selected = paper.questions[0].id;
          view.pageNumber = paper.questions[0].page;
        }
        if (draft.editor?.uncertain) await reconcile(serial);
        if (isCurrent(serial)) renderPaper();
      }
    } catch (error) {
      if (isCurrent(serial)) notify(error.message);
    } finally {
      if (isCurrent(serial)) schedule();
    }
  }

  function schedule() {
    clearTimeout(session.timer);
    if (session.active && paper && !isHidden() && (busy(paper) || draft.editor?.uncertain)) {
      session.timer = setTimeout(refresh, 2500);
    }
  }

  async function generateDiagram() {
    if (isLocked() || !configured()) return;
    const q = currentQuestion();
    if (!q || !q.question?.trim()) return;
    const serial = session.generation;
    const preferredKind = view.diagramKind || 'auto';
    const answer = confirmDialog(
      '将调用 1 次付费 AI 为本题生成或更换可视化讲解图，不改动原题干、答案与文字步骤。继续吗？',
      { title: '生成可视化讲解图', okLabel: '生成图解' },
    );
    const ok = answer && typeof answer.then === 'function' ? await answer : answer;
    if (!ok || !isCurrent(serial) || isLocked()) return;
    const request_key = createRequestKey();
    session.pending = true;
    view.diagramPending = true;
    view.diagramNotice = '';
    renderPaper();
    try {
      const response = await api(`/api/papers/${encodeURIComponent(paper.id)}/questions/${encodeURIComponent(q.id)}/diagram`, {
        method: 'POST',
        body: JSON.stringify({ revision: paper.revision, request_key, preferred_kind: preferredKind }),
        timeout: 330000,
      });
      if (!isCurrent(serial)) return;
      if (response?.paper) paper = response.paper;
      view.diagramFocus = 'all';
      if (response?.diagram_status === 'unsupported') {
        view.diagramNotice = response.diagram_message || '本题暂不适合所选图解工具，原解答与已有图解已保留。';
      } else {
        view.diagramNotice = '';
        notify('讲解图已更新');
      }
    } catch (error) {
      if (isCurrent(serial)) {
        view.diagramNotice = `${error.message}。原解答与已有图解已保留；没有自动重试。`;
        notify(error.message);
        try {
          const latest = await api(`/api/papers/${encodeURIComponent(paper.id)}`);
          if (isCurrent(serial)) paper = latest;
        } catch {
          /* Best-effort revision sync after diagram failure. */
        }
      }
    } finally {
      if (isCurrent(serial)) {
        session.pending = false;
        view.diagramPending = false;
        renderPaper();
        schedule();
      }
    }
  }

  function focusSection(selector) {
    const section = $(selector);
    if (!section) return;
    section.scrollIntoView({ block: 'start' });
    section.focus({ preventScroll: true });
  }

  /* ---------- Action Dispatch (Read-Only vs Write-Locked) ---------- */

  async function handleReadonlyOrUploadAction(button) {
    if (button.matches('[data-image-close]')) {
      $('.paper-image-dialog')?.close();
      return true;
    }
    if (button.matches('[data-enlarge],[data-view-source]')) {
      view.sourceReturn = button.hasAttribute('data-enlarge')
        ? '[data-enlarge]'
        : button.closest('.paper-navigation')
          ? '.paper-navigation [data-view-source]'
          : '.paper-solution [data-view-source]';
      view.sourceZoom = 1;
      showSource();
      return true;
    }
    if (button.matches('[data-image-zoom]')) {
      zoomSource(view.sourceZoom + Number(button.dataset.imageZoom));
      return true;
    }
    if (button.matches('[data-image-fit]')) {
      zoomSource(1);
      return true;
    }
    if (button.matches('[data-view-solution]')) {
      focusSection('.paper-solution-column');
      return true;
    }
    if (button.matches('[data-upload-check]')) {
      await checkUpload();
      return true;
    }
    if (button.matches('[data-upload-again]')) {
      await submit();
      return true;
    }
    if (button.matches('[data-upload-release]')) {
      const serial = session.generation;
      const answer = confirmDialog('原提交可能稍后受理。重新编辑并再次提交可能重复收费，继续吗？', { title: '放弃重试并编辑', okLabel: '放弃重试' });
      const ok = answer && typeof answer.then === 'function' ? await answer : answer;
      if (ok && isCurrent(serial) && !session.pending) {
        upload.uncertain = false;
        upload.reselect = false;
        upload.submitKey = '';
        store('upload', null);
        renderUpload();
      }
      return true;
    }
    if (button.matches('[data-file-up],[data-file-down],[data-file-remove]')) {
      if (session.pending || (upload.uncertain && !upload.reselect)) return true;
      const index = Number(button.dataset.fileUp ?? button.dataset.fileDown ?? button.dataset.fileRemove);
      let focusTarget = '';
      if (button.hasAttribute('data-file-remove')) {
        const [item] = upload.files.splice(index, 1);
        item.disposed = true;
        (item.urls || []).filter(u => u.startsWith('blob:')).forEach(URL.revokeObjectURL);
        if (!upload.files.length && upload.title === upload.autoTitle) {
          upload.title = '';
          upload.autoTitle = '';
        }
        const nextIdx = Math.min(index, upload.files.length - 1);
        focusTarget = nextIdx >= 0 ? `[data-file-remove="${nextIdx}"]` : 'label[for="paper-files"]';
      } else {
        const isUp = button.hasAttribute('data-file-up');
        const other = index + (isUp ? -1 : 1);
        [upload.files[index], upload.files[other]] = [upload.files[other], upload.files[index]];
        const primary = `[data-file-${isUp ? 'up' : 'down'}="${other}"]`;
        const fallback = `[data-file-${isUp ? 'down' : 'up'}="${other}"]`;
        focusTarget = `${primary}:not(:disabled),${fallback}:not(:disabled)`;
      }
      syncUploadForm();
      $(focusTarget)?.focus({ preventScroll: true });
      return true;
    }
    if (button.matches('[data-check-action]')) {
      await reconcile();
      renderPaper();
      schedule();
      return true;
    }
    if (button.matches('[data-prev]')) {
      await nav(paper.questions.findIndex(q => q.id === view.selected) - 1);
      return true;
    }
    if (button.matches('[data-next]')) {
      await nav(paper.questions.findIndex(q => q.id === view.selected) + 1);
      return true;
    }
    if (button.matches('[data-overview-toggle]')) {
      if (isReadLocked()) return true;
      view.overview = !view.overview;
      renderPaper();
      $('[data-overview-toggle]')?.focus({ preventScroll: true });
      return true;
    }
    if (button.matches('[data-overview-pick],[data-jump-chip]')) {
      if (isReadLocked()) return true;
      const targetId = button.dataset.overviewPick || button.dataset.jumpChip;
      const targetIndex = paper.questions.findIndex(q => q.id === targetId);
      if (targetIndex < 0) return true;
      await nav(targetIndex);
      return true;
    }
    if (button.matches('[data-mask-answer]')) {
      view.maskAnswer = !view.maskAnswer;
      renderPaper();
      $('[data-mask-answer]')?.focus({ preventScroll: true });
      return true;
    }
    if (button.matches('[data-reveal-answer]')) {
      view.maskAnswer = false;
      renderPaper();
      $('[data-mask-answer]')?.focus({ preventScroll: true });
      return true;
    }
    if (button.matches('[data-copy-solution],[data-copy-overview]')) {
      const bridge = window.AutoGradeStudyBridge;
      if (!bridge) return true;
      const text = button.hasAttribute('data-copy-overview')
        ? bridge.formatPaperAnswerSheetCopy(paper)
        : bridge.formatPaperSolutionCopy(currentQuestion(), paper?.title);
      const ok = await bridge.copyText(text);
      bridge.reportCopy(button, ok, '已复制', '复制失败');
      notify(ok ? (button.hasAttribute('data-copy-overview') ? '整卷答案已复制，可直接发微信' : '本题讲解已复制，可直接发微信') : '复制失败，请手动选中文字复制');
      return true;
    }
    if (button.matches('[data-grade-from-paper]')) {
      if (isLocked() || !paper || typeof onGradePaper !== 'function') return true;
      onGradePaper(paper);
      return true;
    }
    if (button.matches('[data-diagram-focus]')) {
      const rawFocus = button.dataset.diagramFocus || 'all';
      const nextFocus = rawFocus !== 'all' && rawFocus === view.diagramFocus ? 'all' : rawFocus;
      view.diagramFocus = nextFocus;
      renderPaper();
      $(`[data-diagram-focus="${CSS.escape(nextFocus === 'all' ? rawFocus : nextFocus)}"]`)?.focus({ preventScroll: true });
      return true;
    }
    if (button.matches('[data-paper-diagram-export]')) {
      const q = currentQuestion();
      if (!q?.diagram || !window.AutoGradeDiagrams?.exportPNG || session.pending) return true;
      button.disabled = true;
      try {
        await window.AutoGradeDiagrams.exportPNG(q.diagram, q.number, { onBlob: onExportBlob });
      } finally {
        if (button.isConnected) button.disabled = isLocked();
      }
      return true;
    }
    if (button.matches('[data-region],[data-pin]')) {
      if (button.hasAttribute('data-pin') && view.suppressPinClick) {
        view.suppressPinClick = false;
        return true;
      }
      await nav(paper.questions.findIndex(q => q.id === (button.dataset.region || button.dataset.pin)));
      return true;
    }
    if (button.matches('[data-whole]')) {
      if (isReadLocked()) return true;
      view.whole = !view.whole;
      renderPaper();
      $('[data-whole]')?.focus({ preventScroll: true });
      return true;
    }
    if (button.matches('[data-annotations]')) {
      if (isReadLocked()) return true;
      view.annotations = !view.annotations;
      renderPaper();
      $('[data-annotations]')?.focus({ preventScroll: true });
      return true;
    }
    return false;
  }

  async function handleMutatingAction(button) {
    if (isLocked()) return;
    if (button.matches('[data-delete-list-paper]')) {
      return deletePaper(library.find(item => item.id === button.dataset.deleteListPaper), true);
    }
    if (button.matches('[data-paper-filter-clear]')) {
      view.libraryQuery = '';
      view.libraryGrade = '';
      const searchInput = $('#paper-library-search');
      const gradeSelect = $('#paper-library-grade');
      if (searchInput) searchInput.value = '';
      if (gradeSelect) gradeSelect.value = '';
      syncLibraryCards();
      searchInput?.focus({ preventScroll: true });
      return true;
    }
    if (button.matches('[data-refresh-papers]')) {
      const serial = session.generation;
      session.pending = true;
      renderList(library);
      try {
        const items = await api('/api/papers');
        if (isCurrent(serial)) library = items;
      } finally {
        if (isCurrent(serial)) {
          session.pending = false;
          renderList(library);
          $('[data-refresh-papers]')?.focus({ preventScroll: true });
        }
      }
      return;
    }
    if (button.matches('[data-edit-paper-meta]')) {
      if (!paper) return;
      draft.metaEditor = { title: paper.title, grade: paper.grade };
      renderPaper();
      $('#paper-meta-title')?.focus();
      return;
    }
    if (button.matches('[data-meta-cancel]')) {
      draft.metaEditor = null;
      renderPaper();
      $('.paper-header-menu .card-menu-trigger')?.focus({ preventScroll: true });
      return;
    }
    if (button.matches('[data-edit]')) return beginEdit(false, false);
    if (button.matches('[data-edit-manual]')) return beginEdit(false, true);
    if (button.matches('[data-add]')) return beginEdit(true, false);
    if (button.matches('[data-save-manual]')) return saveManualQuestion();
    if (button.matches('[data-edit-cancel]')) {
      const serial = session.generation;
      const answer = confirmDialog('放弃本题尚未提交的更正吗？', { title: '放弃更正', okLabel: '放弃' });
      const ok = answer && typeof answer.then === 'function' ? await answer : answer;
      if (ok && isCurrent(serial) && !isLocked()) {
        store(paper.id, null);
        draft.editor = null;
        renderPaper();
        ($('[data-edit]') || $('[data-add]') || $('.paper-solution-column'))?.focus({ preventScroll: true });
      }
      return;
    }
    if (button.matches('[data-restore]')) {
      const loaded = load(paper.id);
      if (!loaded) {
        notify('本机更正草稿已过期');
        renderPaper();
        return;
      }
      const restored = normalizeDraft(loaded);
      if (restored.question_id) {
        const target = paper.questions.find(q => q.id === restored.question_id);
        if (target) {
          view.selected = target.id;
          view.pageNumber = target.page;
        } else {
          restored.question_id = null;
          restored.page = paper.pages.some(p => p.page === restored.page) ? restored.page : view.pageNumber;
          view.pageNumber = restored.page;
        }
      } else if (paper.pages.some(p => p.page === restored.page)) {
        view.pageNumber = restored.page;
      }
      draft.editor = restored;
      draft.editor.conflict = draft.editor.revision !== paper.revision;
      renderPaper();
      ($('.paper-editor .math-edit') || $('#paper-edit-number'))?.focus({ preventScroll: true });
      return;
    }
    if (button.matches('[data-paper-diagram-generate]')) return generateDiagram();
    if (button.matches('[data-resolve-conflict]')) {
      draft.editor.revision = paper.revision;
      draft.editor.request_key = '';
      draft.editor.conflict = false;
      persist();
      renderPaper();
      $('[data-solve]')?.focus({ preventScroll: true });
      return;
    }
    if (button.matches('[data-solve]')) return solve();
    if (button.matches('[data-position]')) {
      draft.cropMode = true;
      view.whole = true;
      draft.selection = currentQuestion()?.bbox || null;
      renderPaper({ resetQuestionTools: true });
      focusSection('.paper-photo-column');
      return;
    }
    if (button.matches('[data-crop-cancel]')) {
      draft.cropMode = false;
      draft.selection = null;
      renderPaper();
      ($('.paper-question-tools > summary') || $('.paper-photo-column'))?.focus({ preventScroll: true });
      return;
    }
    if (button.matches('[data-save-location]')) {
      return saveLocation(draft.selection, currentQuestion()?.answer_position);
    }
    if (button.matches('[data-recognize]')) return solve('image');
    if (button.matches('[data-retry]')) {
      const serial = session.generation;
      const answer = confirmDialog('只继续未完成的识别或题目解答，会产生新的 API 费用；已完成解答保留。继续吗？', { title: '继续处理试卷', okLabel: '继续处理' });
      const ok = answer && typeof answer.then === 'function' ? await answer : answer;
      if (!ok || !isCurrent(serial) || isLocked()) return;
      session.pending = true;
      renderPaper();
      try {
        const value = await api(`/api/papers/${paper.id}/retry`, {
          method: 'POST',
          body: JSON.stringify({ revision: paper.revision, request_key: createRequestKey() }),
        });
        if (isCurrent(serial)) paper = value;
      } finally {
        if (isCurrent(serial)) {
          session.pending = false;
          renderPaper();
          schedule();
        }
      }
      return;
    }
    if (button.matches('[data-delete-paper]')) return deletePaper(paper);
    if (button.matches('[data-delete-question]')) {
      const serial = session.generation;
      const removedId = view.selected;
      const hasDraft = (draft.editor || load(paper.id))?.question_id === removedId;
      const answer = confirmDialog(`删除这一条重复或误识别题目？其他题目保留。${hasDraft ? '\n本题未提交的更正也会删除。' : ''}`, { title: '删除题目记录', okLabel: '删除' });
      const ok = answer && typeof answer.then === 'function' ? await answer : answer;
      if (!ok || !isCurrent(serial) || isLocked()) return;
      const index = paper.questions.findIndex(item => item.id === removedId);
      let removed = false;
      session.pending = true;
      renderPaper({ resetQuestionTools: true });
      try {
        const value = await api(`/api/papers/${paper.id}/questions/${removedId}`, {
          method: 'DELETE',
          body: JSON.stringify({ revision: paper.revision }),
        });
        if (isCurrent(serial)) {
          paper = value;
          removed = true;
          if (hasDraft) {
            store(paper.id, null);
            draft.editor = null;
          }
          view.selected = paper.questions[Math.min(index, paper.questions.length - 1)]?.id || '';
          view.pageNumber = currentQuestion()?.page || view.pageNumber;
        }
      } finally {
        if (isCurrent(serial)) {
          session.pending = false;
          renderPaper({ resetQuestionTools: true });
          if (removed) focusSection('.paper-solution-column');
        }
      }
    }
  }

  async function action(event) {
    const button = event.target.closest('button,a');
    if (!button) return;
    if (button.matches('a') && session.pending) {
      event.preventDefault();
      return;
    }
    if (await handleReadonlyOrUploadAction(button)) return;
    await handleMutatingAction(button);
  }

  function init(options) {
    ({ api, notify, getUser, configured, onGradePaper, onExportBlob } = options);
    if (options.confirm) confirmDialog = options.confirm;
    root = document.getElementById('papers-view');
    root.addEventListener('click', event => {
      action(event).catch(error => notify(error.message));
    });
    root.addEventListener('submit', event => {
      if (event.target.matches('[data-paper-upload]')) {
        event.preventDefault();
        submit().catch(error => notify(error.message));
      } else if (event.target.matches('[data-paper-meta-form]')) {
        event.preventDefault();
        savePaperMeta().catch(error => notify(error.message));
      }
    });
    root.addEventListener('input', event => {
      if (event.target.id === 'paper-library-search') {
        view.libraryQuery = event.target.value;
        syncLibraryCards();
        return;
      }
      if (event.target.id === 'paper-title') {
        upload.title = event.target.value;
        upload.autoTitle = '';
      }
      if (event.target.id === 'paper-meta-title' && draft.metaEditor) {
        draft.metaEditor.title = event.target.value;
        event.target.removeAttribute?.('aria-invalid');
        return;
      }
      if (['paper-edit-number', 'paper-edit-question', 'paper-edit-answer', 'paper-edit-idea', 'paper-edit-relations', 'paper-edit-steps', 'paper-edit-kp'].includes(event.target.id)) {
        updateEditor();
      }
    });
    root.addEventListener('change', event => {
      if (event.target.id === 'paper-library-grade') {
        view.libraryGrade = event.target.value;
        syncLibraryCards();
        return;
      }
      if (event.target.id === 'paper-grade') upload.grade = event.target.value;
      if (event.target.id === 'paper-meta-grade' && draft.metaEditor) {
        draft.metaEditor.grade = event.target.value;
        return;
      }
      if (event.target.matches('#paper-files,#paper-camera')) {
        const chosen = [...event.target.files];
        event.target.value = '';
        addFiles(chosen);
      }
      if (event.target.matches('[data-paper-diagram-kind]')) {
        view.diagramKind = event.target.value || 'auto';
        return;
      }
      if (event.target.matches('[data-jump]')) {
        const select = event.target;
        nav(paper.questions.findIndex(q => q.id === select.value))
          .then(moved => { if (!moved && select.isConnected) select.value = view.selected; })
          .catch(error => notify(error.message));
      }
      if (event.target.matches('[data-page]') && !isReadLocked()) {
        const nextPage = Number(event.target.value);
        const switchPage = async () => {
          const serial = session.generation;
          if (draft.editor) {
            const answer = confirmDialog('更正尚未提交，切页后保留为本机草稿。继续吗？', { title: '切换试卷页', okLabel: '继续' });
            const ok = answer && typeof answer.then === 'function' ? await answer : answer;
            if (!ok || !isCurrent(serial) || isReadLocked()) {
              event.target.value = String(view.pageNumber);
              return;
            }
            persist();
          }
          clearReaderDraftState(true);
          view.pageNumber = nextPage;
          view.selected = paper.questions.find(q => q.page === view.pageNumber)?.id || '';
          view.diagramFocus = 'all';
          view.diagramNotice = '';
          view.whole = true;
          renderPaper({ resetQuestionTools: true });
          $('[data-page]')?.focus({ preventScroll: true });
        };
        switchPage().catch(error => notify(error.message));
      }
    });
    root.addEventListener('keydown', event => {
      if (event.target.id === 'paper-library-search' && event.key === 'Enter') {
        if (event.isComposing || event.keyCode === 229) return;
        event.preventDefault();
        return;
      }
      if (!session.pending && (!upload.uncertain || upload.reselect) && event.target.matches('label[role="button"]') && ['Enter', ' '].includes(event.key)) {
        event.preventDefault();
        document.getElementById(event.target.htmlFor).click();
      }
    });
    root.addEventListener('pointerdown', event => {
      if (isLocked() || !event.target.closest('.paper-image-stage')) return;
      const pin = event.target.closest('[data-pin]');
      if (pin && !draft.cropMode) {
        const q = paper.questions.find(entry => entry.id === pin.dataset.pin);
        if (q?.bbox) {
          const pos = pointer(event);
          if (!pos) return;
          draft.dragPin = {
            id: q.id,
            box: q.bbox,
            position: pos,
            startX: event.clientX,
            startY: event.clientY,
            moved: false,
          };
          pin.setPointerCapture(event.pointerId);
        }
        return;
      }
      if (draft.cropMode) {
        const pos = pointer(event);
        if (!pos) return;
        draft.startPoint = pos;
        event.target.closest('.paper-image-stage').setPointerCapture(event.pointerId);
        event.preventDefault();
      }
    });
    root.addEventListener('pointermove', event => {
      if (draft.dragPin) {
        const pos = pointer(event);
        if (!pos) return;
        const pin = root.querySelector(`[data-pin="${CSS.escape(draft.dragPin.id)}"]`);
        const stage = $('.paper-image-stage');
        if (!pin || !stage || !stage.offsetWidth || !stage.offsetHeight) return;
        pos.x = Math.max(Math.min(1, pin.offsetWidth / stage.offsetWidth), pos.x);
        pos.y = Math.min(Math.max(0, 1 - pin.offsetHeight / stage.offsetHeight), pos.y);
        draft.dragPin.position = pos;
        draft.dragPin.moved ||= Math.abs(event.clientX - draft.dragPin.startX) + Math.abs(event.clientY - draft.dragPin.startY) > 5;
        pin.style.left = `${pos.x * 100}%`;
        pin.style.top = `${pos.y * 100}%`;
        event.preventDefault();
      } else if (draft.startPoint) {
        const end = pointer(event);
        if (!end) return;
        draft.selection = {
          x: Math.min(draft.startPoint.x, end.x),
          y: Math.min(draft.startPoint.y, end.y),
          width: Math.abs(end.x - draft.startPoint.x),
          height: Math.abs(end.y - draft.startPoint.y),
        };
        drawSelection();
        event.preventDefault();
      }
    });
    root.addEventListener('pointerup', event => {
      draft.startPoint = null;
      if (draft.dragPin) {
        const pin = draft.dragPin;
        draft.dragPin = null;
        if (pin.moved) {
          const pinQuestion = paper.questions.find(entry => entry.id === pin.id) || null;
          if (!draft.editor && pinQuestion) view.selected = pinQuestion.id;
          view.suppressPinClick = true;
          setTimeout(() => { view.suppressPinClick = false; }, 0);
          saveLocation(pin.box, pin.position, pinQuestion).catch(error => notify(error.message));
          event.preventDefault();
        }
      }
    });
    root.addEventListener('pointercancel', () => {
      draft.startPoint = null;
      draft.dragPin = null;
    });
    window.addEventListener('resize', () => {
      if (session.active && paper) layoutImage();
    });
    window.addEventListener('pagehide', persist);
    window.addEventListener('beforeunload', event => {
      persist();
      if (session.pending || draft.editor || hasDirtyMeta() || upload.uncertain) {
        event.preventDefault();
        event.returnValue = '';
      }
    });
    document.addEventListener?.('visibilitychange', () => {
      if (!session.active) return;
      if (isHidden()) {
        persist();
        clearTimeout(session.timer);
      } else if (paper && (busy(paper) || draft.editor?.uncertain)) {
        refresh();
      }
    });
  }

  window.AutoGradePapers = {
    init,
    open,
    close,
    reset,
    canLeave,
    activate,
    computeProgress: UI.computeProgress,
  };
})();
