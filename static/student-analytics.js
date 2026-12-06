/* Pure view-model, WeChat mistake-book formatter, and accessible 2-tab drawer template
 * for zero-AI-cost student learning analytics & wrong-question tracking. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.AutoGradeStudentAnalytics = api;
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

  function filterMistakes(mistakes = [], selectedPoint = '') {
    const list = Array.isArray(mistakes) ? mistakes : [];
    const point = String(selectedPoint || '').trim();
    if (!point) return list;
    return list.filter(item => (item.knowledge_point || '未归类知识点') === point);
  }

  function formatMistakeBookCopy(student, mistakes = [], selectedPoint = '') {
    const filtered = filterMistakes(mistakes, selectedPoint);
    if (!filtered.length) return '';
    const name = plainMath(student?.name || '孩子');
    const scope = selectedPoint ? ` · ${plainMath(selectedPoint)}` : '';
    const lines = [`【${name}错题复盘清单${scope}（共${filtered.length}题）】`];
    filtered.slice(0, 30).forEach((m, idx) => {
      const kind = m.status === 'blank' ? '未作答' : '错题';
      const kp = m.knowledge_point ? ` · ${plainMath(m.knowledge_point)}` : '';
      lines.push(`${idx + 1}. [${m.day || ''} 第${plainMath(m.number)}题 · ${kind}${kp}]`);
      if (m.question) lines.push(`   题目：${plainMath(m.question)}`);
      if (m.student_answer) lines.push(`   孩子作答：${plainMath(m.student_answer)}`);
      if (m.expected_answer) lines.push(`   参考答案：${plainMath(m.expected_answer)}`);
      if (m.explanation) lines.push(`   订正提示：${plainMath(m.explanation)}`);
    });
    if (filtered.length > 30) {
      lines.push(`……其余 ${filtered.length - 30} 题可在工作台学生档案中查看。`);
    }
    return lines.join('\n');
  }

  function analyticsPanelBodyHTML({ analytics, loading, error, selectedPoint, mathHTML }) {
    const renderMath = typeof mathHTML === 'function' ? mathHTML : escapeHTML;
    if (loading && !analytics) {
      return '<div class="student-panel-body"><p class="fine" role="status">正在汇总已确认作业的学情与错题…</p></div>';
    }
    if (error && !analytics) {
      return `<div class="student-panel-body"><p class="error-text" role="alert">${escapeHTML(error)}</p><button type="button" class="button secondary" data-retry-analytics>重试加载</button></div>`;
    }
    const summary = analytics?.summary;
    if (!summary || summary.confirmed_jobs === 0) {
      const pendingHint = summary?.pending_jobs
        ? `当前有 ${summary.pending_jobs} 份作业待复核归档；确认归档后会自动计入学情与错题本。`
        : '确认并归档作业后，这里会自动汇总正确率趋势、薄弱知识点与错题本（不额外消耗 AI）。';
      return `<div class="student-panel-body"><div class="empty-state student-analytics-empty"><h3>暂无已确认学情</h3><p class="muted">${escapeHTML(pendingHint)}</p></div></div>`;
    }

    const wrongTotal = (summary.incorrect || 0) + (summary.blank || 0);
    const accText = summary.accuracy_pct === null || summary.accuracy_pct === undefined
      ? '—'
      : `${summary.accuracy_pct}%`;

    const metricsHTML = `<div class="student-metrics" aria-label="已确认学情概览">
      <div class="student-metric"><span>已确认作业</span><strong>${summary.confirmed_jobs}</strong><small>${summary.pending_jobs ? `另有 ${summary.pending_jobs} 份待处理` : '均已复核归档'}</small></div>
      <div class="student-metric"><span>综合正确率</span><strong>${escapeHTML(accText)}</strong><small>累计 ${summary.total_questions} 题</small></div>
      <div class="student-metric ${wrongTotal ? 'is-alert' : ''}"><span>错题与未答</span><strong>${wrongTotal}</strong><small>错 ${summary.incorrect} · 空 ${summary.blank}</small></div>
    </div>`;

    const trend = Array.isArray(analytics.trend) ? analytics.trend : [];
    const trendHTML = trend.length >= 2
      ? `<section class="student-trend-block" aria-label="近期正确率趋势">
          <div class="student-subhead"><h3>近期作业正确率</h3><span class="fine">最近 ${trend.length} 次已确认作业</span></div>
          <div class="student-trend-bars">${trend.map(item => {
            const pct = item.accuracy_pct === null || item.accuracy_pct === undefined ? 0 : Math.max(0, Math.min(100, item.accuracy_pct));
            const label = `${item.day}：正确率 ${item.accuracy_pct === null ? '无' : `${item.accuracy_pct}%`}（${item.correct}/${item.total}题）`;
            const shortDay = String(item.day || '').slice(5);
            const barClass = pct >= 85 ? 'is-good' : pct >= 60 ? 'is-mid' : 'is-low';
            return `<a class="student-trend-item" href="#review/${encodeURIComponent(item.job_id)}" aria-label="${escapeHTML(label)}" title="${escapeHTML(label)}">
              <span class="student-trend-pct">${item.accuracy_pct === null ? '—' : `${Math.round(pct)}%`}</span>
              <span class="student-trend-track"><span class="student-trend-fill ${barClass}" style="height:${Math.max(8, pct)}%"></span></span>
              <span class="student-trend-day">${escapeHTML(shortDay)}</span>
            </a>`;
          }).join('')}</div>
        </section>`
      : '';

    const weakPoints = Array.isArray(analytics.weak_points) ? analytics.weak_points : [];
    const allMistakes = Array.isArray(analytics.mistakes) ? analytics.mistakes : [];
    const activePoint = weakPoints.some(w => w.knowledge_point === selectedPoint) ? selectedPoint : '';
    const filteredMistakes = filterMistakes(allMistakes, activePoint);

    const chipsHTML = weakPoints.length
      ? `<div class="student-kp-chips" role="group" aria-label="按薄弱知识点筛选错题">
          <button type="button" class="kp-chip" data-mistake-point="" aria-pressed="${!activePoint}">全部错题 (${allMistakes.length})</button>
          ${weakPoints.map(item => `<button type="button" class="kp-chip" data-mistake-point="${escapeHTML(item.knowledge_point)}" aria-pressed="${activePoint === item.knowledge_point}">${escapeHTML(item.knowledge_point)} · 错${item.wrong_count}</button>`).join('')}
        </div>`
      : '';

    const mistakesBodyHTML = filteredMistakes.length
      ? `<div class="student-mistake-list">${filteredMistakes.map(item => {
          const isBlank = item.status === 'blank';
          const statusLabel = isBlank ? '未作答' : '错误';
          const reviewHref = item.question_id
            ? `#review/${encodeURIComponent(item.job_id)}?q=${encodeURIComponent(item.question_id)}`
            : `#review/${encodeURIComponent(item.job_id)}`;
          return `<article class="student-mistake-card">
            <div class="student-mistake-head">
              <span class="badge ${isBlank ? 'blank' : 'incorrect'}">${statusLabel}</span>
              <strong>第${escapeHTML(item.number)}题</strong>
              <span class="kp-pill">${escapeHTML(item.knowledge_point || '未归类知识点')}</span>
              <span class="fine student-mistake-day">${escapeHTML(item.day)}</span>
            </div>
            ${item.question ? `<div class="student-mistake-stem">${renderMath(item.question)}</div>` : ''}
            <dl class="student-mistake-answers">
              <div><dt>学生作答</dt><dd>${item.student_answer ? renderMath(item.student_answer) : '<span class="muted">未填写</span>'}</dd></div>
              <div><dt>参考答案</dt><dd>${item.expected_answer ? renderMath(item.expected_answer) : '<span class="muted">—</span>'}</dd></div>
            </dl>
            ${item.explanation ? `<p class="student-mistake-note">${renderMath(item.explanation)}</p>` : ''}
            <div class="student-mistake-foot">
              <a class="text-button" href="${reviewHref}">查看原作业与照片 →</a>
            </div>
          </article>`;
        }).join('')}</div>`
      : `<div class="empty-state student-analytics-empty"><p class="muted">已确认的 ${summary.confirmed_jobs} 份作业暂无错题记录，继续保持！</p></div>`;

    const mistakeSectionHTML = `<section class="student-mistakes-section" aria-label="学生错题本">
      <div class="student-subhead">
        <h3>错题本 <span class="count-pill">${filteredMistakes.length}</span></h3>
        ${filteredMistakes.length ? '<span class="copy-wrap"><button type="button" class="button secondary" data-copy-mistakes>复制错题清单</button><span class="copy-tip" role="status"></span></span>' : ''}
      </div>
      ${chipsHTML}
      ${mistakesBodyHTML}
    </section>`;

    return `<div class="student-panel-body">${metricsHTML}${trendHTML}${mistakeSectionHTML}</div>`;
  }

  function drawerHTML({
    student,
    tab = 'analytics',
    analytics = null,
    analyticsLoading = false,
    analyticsError = '',
    selectedPoint = '',
    historyItems = [],
    historyTotal = 0,
    historyPage = 1,
    jobCardHTML,
    paginationHTML,
    mathHTML,
  }) {
    const activeTab = tab === 'jobs' ? 'jobs' : 'analytics';
    const mistakeCount = analytics?.mistakes?.length;
    const analyticsBadge = Number.isInteger(mistakeCount) ? ` <span class="tab-count">${mistakeCount}</span>` : '';
    const jobsBadge = Number.isInteger(historyTotal) ? ` <span class="tab-count">${historyTotal}</span>` : '';
    const jobsBody = historyItems.length
      ? historyItems.map(jobCardHTML).join('')
      : '<div class="empty-state"><p class="muted">尚未关联作业。</p></div>';
    const navHTML = typeof paginationHTML === 'function' ? paginationHTML(historyPage, historyTotal, 'data-history-page') : '';

    return `<div class="student-history-heading">
        <div>
          <h2 tabindex="-1">${escapeHTML(student.name)} <span class="fine student-grade-inline">${escapeHTML(student.grade)}</span></h2>
        </div>
        <div class="student-history-actions">
          <button type="button" class="text-button" data-edit-student="${escapeHTML(student.id)}">编辑档案</button>
          <button type="button" class="text-button" id="close-history">收起</button>
        </div>
      </div>
      <div class="student-tabs">
        <div class="student-tablist" role="tablist" focusgroup="tablist nomemory" aria-label="学生档案视图">
          <button type="button" role="tab" id="student-tab-analytics" data-student-tab="analytics" aria-selected="${activeTab === 'analytics'}" tabindex="${activeTab === 'analytics' ? '0' : '-1'}" ${activeTab === 'analytics' ? 'focusgroupstart' : ''}>学情与错题本${analyticsBadge}</button>
          <button type="button" role="tab" id="student-tab-jobs" data-student-tab="jobs" aria-selected="${activeTab === 'jobs'}" tabindex="${activeTab === 'jobs' ? '0' : '-1'}" ${activeTab === 'jobs' ? 'focusgroupstart' : ''}>作业记录${jobsBadge}</button>
        </div>
        <div role="tabpanel" id="student-panel-analytics" data-student-panel="analytics" aria-labelledby="student-tab-analytics" ${activeTab === 'analytics' ? '' : 'hidden="until-found"'}>
          ${analyticsPanelBodyHTML({ analytics, loading: analyticsLoading, error: analyticsError, selectedPoint, mathHTML })}
        </div>
        <div role="tabpanel" id="student-panel-jobs" data-student-panel="jobs" aria-labelledby="student-tab-jobs" ${activeTab === 'jobs' ? '' : 'hidden="until-found"'}>
          <div class="student-panel-body">
            <div class="job-grid">${jobsBody}</div>
            <nav class="job-pagination" aria-label="学生作业分页" ${historyTotal <= 30 ? 'hidden' : ''}>${navHTML}</nav>
          </div>
        </div>
      </div>`;
  }

  return {
    filterMistakes,
    formatMistakeBookCopy,
    analyticsPanelBodyHTML,
    drawerHTML,
  };
});
