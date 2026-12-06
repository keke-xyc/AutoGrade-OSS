/* Zero-AI-cost class-wide common mistake overview, WeChat lecture formatter & formula-safe CSV export. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.AutoGradeClassAnalytics = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  function escapeHTML(value) {
    return String(value ?? '').replace(/[&<>"']/g, ch => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    }[ch]));
  }

  function plainMath(value) {
    if (typeof globalThis !== 'undefined' && globalThis.AutoGradeStudyBridge?.plainMathText) {
      return globalThis.AutoGradeStudyBridge.plainMathText(value);
    }
    if (typeof module === 'object' && module.exports) {
      try {
        return require('./study-bridge.js').plainMathText(value);
      } catch {
        /* fallback */
      }
    }
    return String(value ?? '').trim();
  }

  // Location-agnostic local calendar date (YYYY-MM-DD), avoiding UTC drift in non-UTC timezones.
  function formatLocalDate(dateObj = new Date()) {
    const y = dateObj.getFullYear();
    const m = String(dateObj.getMonth() + 1).padStart(2, '0');
    const d = String(dateObj.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  function daysAgo(days, now = new Date()) {
    const copy = new Date(now.getFullYear(), now.getMonth(), now.getDate() - Math.max(0, days - 1));
    return formatLocalDate(copy);
  }

  // Neutralize spreadsheet formula injection (=, +, -, @, tab, CR) and quote per RFC 4180.
  function sanitizeCsvCell(value) {
    let text = String(value ?? '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    if (/^[\s\u0000-\u001f]*[=+\-@\t\r]/.test(text)) {
      text = `'${text}`;
    }
    if (/[",\n]/.test(text)) {
      return `"${text.replace(/"/g, '""')}"`;
    }
    return text;
  }

  function filterCommonMistakes(mistakes = [], selectedPoint = '') {
    const list = Array.isArray(mistakes) ? mistakes : [];
    const point = String(selectedPoint || '').trim();
    if (!point) return list;
    return list.filter(item => (item.knowledge_point || '未归类知识点') === point);
  }

  function formatRangeLabel(filters = {}) {
    const from = filters.day_from || '';
    const to = filters.day_to || '';
    const grade = filters.grade || '';
    const datePart = from && to ? `${from}至${to}` : from ? `${from}起` : to ? `截至${to}` : '全部日期';
    return grade ? `${grade} · ${datePart}` : datePart;
  }

  function formatClassReportCopy(overview, selectedPoint = '') {
    if (!overview) return '';
    const filtered = filterCommonMistakes(overview.common_mistakes, selectedPoint);
    if (!filtered.length) return '';
    const scope = formatRangeLabel(overview.filters);
    const kpScope = selectedPoint ? ` · ${plainMath(selectedPoint)}` : '';
    const s = overview.summary || {};
    const acc = s.accuracy_pct === null || s.accuracy_pct === undefined ? '—' : `${s.accuracy_pct}%`;
    const lines = [
      `【班级共性错题讲评 · ${scope}${kpScope}】`,
      `共汇总 ${s.confirmed_jobs || 0} 份已确认作业（${s.student_count || 0} 位学生），综合正确率 ${acc}。`,
    ];
    if (!selectedPoint && Array.isArray(overview.weak_points) && overview.weak_points.length) {
      const topKp = overview.weak_points
        .slice(0, 5)
        .map(w => `${plainMath(w.knowledge_point)}(${w.student_count}人/${w.wrong_count}题)`)
        .join('、');
      lines.push(`高频薄弱点：${topKp}`);
    }
    lines.push('');
    filtered.slice(0, 20).forEach((item, idx) => {
      const stuList = (item.students || [])
        .slice(0, 8)
        .map(st => `${plainMath(st.student_name)}${st.status === 'blank' ? '(未答)' : st.student_answer ? `(${plainMath(st.student_answer)})` : ''}`)
        .join('、');
      const more = (item.students || []).length > 8 ? ` 等${item.student_count}人` : '';
      lines.push(`${idx + 1}. [${item.student_count}人出错 · ${plainMath(item.knowledge_point || '未归类知识点')}]`);
      if (item.question) lines.push(`   题目：${plainMath(item.question)}`);
      if (item.expected_answer) lines.push(`   参考答案：${plainMath(item.expected_answer)}`);
      if (stuList) lines.push(`   涉及学生：${stuList}${more}`);
      if (item.sample_explanation) lines.push(`   讲评要点：${plainMath(item.sample_explanation)}`);
    });
    if (filtered.length > 20) {
      lines.push(`……其余 ${filtered.length - 20} 题可在工作台学生页查看。`);
    }
    return lines.join('\n');
  }

  function buildCsv(overview, selectedPoint = '') {
    const headers = ['最近日期', '知识点', '出错人数', '出错人次', '题目', '参考答案', '出错学生与作答', '讲评要点'];
    const filtered = filterCommonMistakes(overview?.common_mistakes || [], selectedPoint);
    const rows = [headers.map(sanitizeCsvCell).join(',')];
    for (const item of filtered) {
      const stuText = (item.students || [])
        .map(st => `${plainMath(st.student_name)}(${st.status === 'blank' ? '未作答' : (plainMath(st.student_answer) || '错')})`)
        .join('；');
      const cells = [
        item.latest_day || '',
        plainMath(item.knowledge_point || '未归类知识点'),
        item.student_count ?? 0,
        item.wrong_count ?? 0,
        plainMath(item.question || ''),
        plainMath(item.expected_answer || ''),
        stuText,
        plainMath(item.sample_explanation || ''),
      ];
      rows.push(cells.map(sanitizeCsvCell).join(','));
    }
    return `\uFEFF${rows.join('\r\n')}\r\n`;
  }

  function panelHTML({ overview = null, filters = {}, rangePreset = '30', selectedPoint = '', loading = false, error = '', mathHTML } = {}) {
    const renderMath = typeof mathHTML === 'function' ? mathHTML : escapeHTML;
    const grades = Array.isArray(overview?.available_grades) ? overview.available_grades : [];
    const activeGrade = filters.grade || '';
    const gradeOptions = activeGrade && !grades.includes(activeGrade) ? [activeGrade, ...grades] : grades;

    const filterHTML = `<form class="class-filter-bar" data-class-filter-form aria-label="筛选班级共性错题">
      <div class="class-range-pills" role="group" aria-label="快捷日期范围">
        <button type="button" class="kp-chip" data-class-range="7" aria-pressed="${rangePreset === '7'}">近7天</button>
        <button type="button" class="kp-chip" data-class-range="30" aria-pressed="${rangePreset === '30'}">近30天</button>
        <button type="button" class="kp-chip" data-class-range="all" aria-pressed="${rangePreset === 'all'}">全部</button>
      </div>
      <div class="class-filter-inputs">
        <div class="class-filter-field">
          <label for="class-day-from">起始日期</label>
          <input id="class-day-from" name="day_from" type="date" value="${escapeHTML(filters.day_from || '')}">
        </div>
        <div class="class-filter-field">
          <label for="class-day-to">结束日期</label>
          <input id="class-day-to" name="day_to" type="date" value="${escapeHTML(filters.day_to || '')}">
        </div>
        <div class="class-filter-field">
          <label for="class-grade-filter">年级</label>
          <select id="class-grade-filter" name="grade">
            <option value="">全部年级</option>
            ${gradeOptions.map(g => `<option value="${escapeHTML(g)}" ${g === activeGrade ? 'selected' : ''}>${escapeHTML(g)}</option>`).join('')}
          </select>
        </div>
        <button type="submit" class="button secondary" ${loading ? 'disabled' : ''}>${loading ? '汇总中…' : '更新汇总'}</button>
      </div>
    </form>`;

    if (loading && !overview) {
      return `${filterHTML}<p class="fine" role="status">正在汇总已确认作业的共性错题（不消耗 AI）…</p>`;
    }
    if (error && !overview) {
      return `${filterHTML}<p class="error-text" role="alert">${escapeHTML(error)}</p><button type="button" class="button secondary" data-class-retry>重试加载</button>`;
    }
    const summary = overview?.summary;
    if (!summary || summary.confirmed_jobs === 0) {
      const hint = summary?.pending_jobs
        ? `当前筛选范围内有 ${summary.pending_jobs} 份作业尚未确认归档；复核确认后会自动计入班级共性错题。`
        : '当前筛选范围内暂无已确认归档的作业；可放宽日期或年级筛选。';
      return `${filterHTML}<div class="empty-state student-analytics-empty"><h3>暂无班级共性错题</h3><p class="muted">${escapeHTML(hint)}</p></div>`;
    }

    const wrongTotal = (summary.incorrect || 0) + (summary.blank || 0);
    const accText = summary.accuracy_pct === null || summary.accuracy_pct === undefined ? '—' : `${summary.accuracy_pct}%`;
    const metricsHTML = `<div class="student-metrics" aria-label="班级已确认作业概览">
      <div class="student-metric"><span>已确认作业</span><strong>${summary.confirmed_jobs}</strong><small>覆盖 ${summary.student_count} 位学生${summary.truncated ? '（近500份）' : ''}</small></div>
      <div class="student-metric"><span>班级正确率</span><strong>${escapeHTML(accText)}</strong><small>累计 ${summary.total_questions} 题</small></div>
      <div class="student-metric ${wrongTotal ? 'is-alert' : ''}"><span>错题与未答</span><strong>${wrongTotal}</strong><small>错 ${summary.incorrect} · 空 ${summary.blank}</small></div>
    </div>`;

    const weakPoints = Array.isArray(overview.weak_points) ? overview.weak_points : [];
    const allMistakes = Array.isArray(overview.common_mistakes) ? overview.common_mistakes : [];
    const activePoint = weakPoints.some(w => w.knowledge_point === selectedPoint) ? selectedPoint : '';
    const filtered = filterCommonMistakes(allMistakes, activePoint);

    const chipsHTML = weakPoints.length
      ? `<div class="student-kp-chips" role="group" aria-label="按薄弱知识点筛选共性错题">
          <button type="button" class="kp-chip" data-class-kp="" aria-pressed="${!activePoint}">全部共性题 (${allMistakes.length})</button>
          ${weakPoints.map(item => `<button type="button" class="kp-chip" data-class-kp="${escapeHTML(item.knowledge_point)}" aria-pressed="${activePoint === item.knowledge_point}">${escapeHTML(item.knowledge_point)} · ${item.student_count}人/${item.wrong_count}题</button>`).join('')}
        </div>`
      : '';

    const actionsHTML = filtered.length
      ? `<div class="class-actions">
          <span class="copy-wrap"><button type="button" class="button secondary" data-copy-class-report>复制讲评清单</button><span class="copy-tip" role="status"></span></span>
          <button type="button" class="button secondary" data-export-class-csv>导出 CSV 表格</button>
        </div>`
      : '';

    const listHTML = filtered.length
      ? `<div class="class-common-list">${filtered.map(item => {
          const isHigh = item.student_count >= 2;
          const studentChips = (item.students || []).map(st => {
            const href = st.question_id
              ? `#review/${encodeURIComponent(st.job_id)}?q=${encodeURIComponent(st.question_id)}`
              : `#review/${encodeURIComponent(st.job_id)}`;
            const ansHint = st.status === 'blank' ? '未答' : (plainMath(st.student_answer).slice(0, 14) || '错');
            return `<a class="class-student-link" href="${href}" aria-label="查看${escapeHTML(st.student_name)}第${escapeHTML(st.number)}题原作业">${escapeHTML(st.student_name)} <small>${escapeHTML(ansHint)}</small></a>`;
          }).join('');
          return `<article class="student-mistake-card class-common-card">
            <div class="student-mistake-head">
              <span class="badge ${isHigh ? 'incorrect' : 'blank'}">${item.student_count}人出错${item.wrong_count > item.student_count ? ` · ${item.wrong_count}次` : ''}</span>
              <span class="kp-pill">${escapeHTML(item.knowledge_point || '未归类知识点')}</span>
              <span class="fine student-mistake-day">${escapeHTML(item.latest_day)}</span>
            </div>
            ${item.question ? `<div class="student-mistake-stem">${renderMath(item.question)}</div>` : ''}
            ${item.expected_answer ? `<p class="class-expected-line"><span class="fine">参考答案：</span>${renderMath(item.expected_answer)}</p>` : ''}
            ${item.sample_explanation ? `<p class="student-mistake-note">${renderMath(item.sample_explanation)}</p>` : ''}
            <div class="class-student-links" aria-label="涉及学生">${studentChips}</div>
          </article>`;
        }).join('')}</div>`
      : '<div class="empty-state student-analytics-empty"><p class="muted">当前范围内已确认作业暂无错题记录。</p></div>';

    const errorBar = error ? `<p class="error-text" role="alert">${escapeHTML(error)}</p>` : '';
    return `${filterHTML}${errorBar}${metricsHTML}
      <div class="student-subhead">
        <h3>共性错题讲评榜 <span class="count-pill">${filtered.length}</span></h3>
        ${actionsHTML}
      </div>
      ${chipsHTML}
      ${listHTML}`;
  }

  /* ---------- Stateful Controller for #class-analytics-panel ---------- */
  let panelEl = null;
  let rootEl = null;
  let apiFn = null;
  let notifyFn = () => {};
  let getUserFn = () => null;
  let mathFn = escapeHTML;
  let copyBridge = null;

  const state = {
    owner: '',
    serial: 0,
    loaded: false,
    loading: false,
    error: '',
    rangePreset: '30',
    filters: { day_from: '', day_to: '', grade: '' },
    selectedPoint: '',
    overview: null,
  };

  function defaultFilters(preset = '30', grade = '') {
    const cleanGrade = String(grade || '').trim();
    if (preset === '7') return { day_from: daysAgo(7), day_to: formatLocalDate(), grade: cleanGrade };
    if (preset === '30') return { day_from: daysAgo(30), day_to: formatLocalDate(), grade: cleanGrade };
    return { day_from: '', day_to: '', grade: cleanGrade };
  }

  function render(restoreKpFocus = false) {
    if (!rootEl) return;
    rootEl.innerHTML = panelHTML({
      overview: state.overview,
      filters: state.filters,
      rangePreset: state.rangePreset,
      selectedPoint: state.selectedPoint,
      loading: state.loading,
      error: state.error,
      mathHTML: mathFn,
    });
    if (restoreKpFocus) {
      const target = [...rootEl.querySelectorAll('[data-class-kp]')].find(btn => (btn.dataset.classKp || '') === state.selectedPoint);
      target?.focus({ preventScroll: true });
    }
  }

  async function load() {
    if (!apiFn || !rootEl) return;
    const user = getUserFn();
    if (!user) return;
    const serial = ++state.serial;
    const owner = user.user_id;
    state.owner = owner;
    state.loading = true;
    state.error = '';
    render();
    try {
      const params = new URLSearchParams();
      if (state.filters.day_from) params.set('day_from', state.filters.day_from);
      if (state.filters.day_to) params.set('day_to', state.filters.day_to);
      if (state.filters.grade) params.set('grade', state.filters.grade);
      const qs = params.toString();
      const data = await apiFn(`/api/analytics/overview${qs ? `?${qs}` : ''}`);
      if (state.serial !== serial || getUserFn()?.user_id !== owner) return;
      state.overview = data;
      state.loaded = true;
      state.error = '';
      if (state.selectedPoint && !(data.weak_points || []).some(w => w.knowledge_point === state.selectedPoint)) {
        state.selectedPoint = '';
      }
    } catch (err) {
      if (state.serial !== serial || getUserFn()?.user_id !== owner) return;
      state.error = err?.message || '班级共性错题加载失败';
    } finally {
      if (state.serial === serial && getUserFn()?.user_id === owner) {
        state.loading = false;
        render();
      }
    }
  }

  function downloadCsv() {
    if (!state.overview) return;
    const csv = buildCsv(state.overview, state.selectedPoint);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    const stamp = formatRangeLabel(state.overview.filters).replace(/[^\w\u4e00-\u9fa5-]+/g, '_');
    link.href = url;
    link.download = `班级共性错题_${stamp}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    notifyFn('已导出班级共性错题 CSV');
  }

  function reset() {
    state.serial++;
    state.owner = '';
    state.loaded = false;
    state.loading = false;
    state.error = '';
    state.rangePreset = '30';
    state.filters = defaultFilters('30', '');
    state.selectedPoint = '';
    state.overview = null;
    if (panelEl) panelEl.open = false;
    if (rootEl) rootEl.replaceChildren();
  }

  function activate(userId) {
    if (state.owner && state.owner !== userId) reset();
    state.owner = userId || '';
    if (!state.filters.day_from && !state.filters.day_to && state.rangePreset === '30') {
      state.filters = defaultFilters('30', state.filters.grade);
    }
  }

  function refreshIfOpen() {
    if (panelEl?.open && getUserFn()) {
      load();
    }
  }

  function markStale() {
    state.loaded = false;
    if (panelEl?.open && getUserFn()) {
      load();
    }
  }

  function init(options = {}) {
    apiFn = options.api;
    if (options.notify) notifyFn = options.notify;
    if (options.getUser) getUserFn = options.getUser;
    if (options.mathHTML) mathFn = options.mathHTML;
    copyBridge = options.copyBridge || (typeof window !== 'undefined' ? window.AutoGradeStudyBridge : null);
    panelEl = typeof document !== 'undefined' ? document.getElementById('class-analytics-panel') : null;
    rootEl = typeof document !== 'undefined' ? document.getElementById('class-analytics-root') : null;
    state.filters = defaultFilters('30', '');
    if (!panelEl || !rootEl) return;

    panelEl.addEventListener('toggle', () => {
      if (panelEl.open && !state.loaded && !state.loading) {
        load();
      }
    });

    rootEl.addEventListener('submit', event => {
      if (!event.target.matches('[data-class-filter-form]')) return;
      event.preventDefault();
      const fromEl = rootEl.querySelector('#class-day-from');
      const toEl = rootEl.querySelector('#class-day-to');
      const gradeEl = rootEl.querySelector('#class-grade-filter');
      const nextFrom = (fromEl?.value || '').trim();
      const nextTo = (toEl?.value || '').trim();
      if (nextFrom && nextTo && nextFrom > nextTo) {
        notifyFn('起始日期不能晚于结束日期');
        fromEl?.focus();
        return;
      }
      state.filters = { day_from: nextFrom, day_to: nextTo, grade: (gradeEl?.value || '').trim() };
      state.rangePreset = !nextFrom && !nextTo ? 'all' : 'custom';
      load();
    });

    rootEl.addEventListener('click', async event => {
      const rangeBtn = event.target.closest('[data-class-range]');
      if (rangeBtn) {
        const preset = rangeBtn.dataset.classRange || '30';
        const gradeEl = rootEl.querySelector('#class-grade-filter');
        const currentGrade = gradeEl ? gradeEl.value : state.filters.grade;
        state.rangePreset = preset;
        state.filters = defaultFilters(preset, currentGrade);
        load();
        return;
      }
      const retryBtn = event.target.closest('[data-class-retry]');
      if (retryBtn) {
        load();
        return;
      }
      const kpBtn = event.target.closest('[data-class-kp]');
      if (kpBtn) {
        state.selectedPoint = kpBtn.dataset.classKp || '';
        render(true);
        return;
      }
      const copyBtn = event.target.closest('[data-copy-class-report]');
      if (copyBtn) {
        const bridge = copyBridge || (typeof window !== 'undefined' ? window.AutoGradeStudyBridge : null);
        const text = formatClassReportCopy(state.overview, state.selectedPoint);
        if (!text || !bridge) return;
        const ok = await bridge.copyText(text);
        bridge.reportCopy(copyBtn, ok, '已复制', '复制失败');
        notifyFn(ok ? '班级共性错题讲评清单已复制，可直接发微信' : '复制失败，请手动选中复制');
        return;
      }
      const csvBtn = event.target.closest('[data-export-class-csv]');
      if (csvBtn) {
        downloadCsv();
      }
    });
  }

  return {
    formatLocalDate,
    daysAgo,
    sanitizeCsvCell,
    filterCommonMistakes,
    formatClassReportCopy,
    buildCsv,
    panelHTML,
    init,
    activate,
    refreshIfOpen,
    markStale,
    reset,
    load,
  };
});
