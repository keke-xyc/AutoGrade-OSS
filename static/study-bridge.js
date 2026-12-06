/* Pure formatting and clipboard bridge linking blank papers, answers, explanations and homework grading.
 * Owns zero mutable application state; safe for both browser and offline Node unit tests. */
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.AutoGradeStudyBridge = api;
})(typeof window !== 'undefined' ? window : this, function () {
  'use strict';

  const copyTimers = typeof WeakMap !== 'undefined' ? new WeakMap() : null;
  let lastAnnounced = '';

  function plainMathText(raw) {
    let text = String(raw ?? '').trim();
    if (!text) return '';
    // Strip inline/display math delimiters while keeping expressions natural in plain text (WeChat/notes).
    text = text.replace(/\\\(([\s\S]*?)\\\)/g, '$1').replace(/\\\[([\s\S]*?)\\\]/g, '$1');
    text = text.replace(/\$([^$\n]+)\$/g, '$1');
    // Unwrap \text{...} / \mathrm{...} before \frac so Chinese-labeled fractions convert cleanly.
    text = text.replace(/\\text\{([^{}]*)\}/g, '$1').replace(/\\mathrm\{([^{}]*)\}/g, '$1');
    // Convert mixed numbers first so "8\frac{1}{3}" becomes "8又1/3", never "81/3".
    text = text.replace(/(?<![\d.])(\d+)\s*(?:又\s*)?\\(?:d|t)?frac\s*\{\s*(\d+)\s*\}\s*\{\s*(\d+)\s*\}/g, '$1又$2/$3');
    // Unwrap nested simple \frac{a}{b} / \dfrac / \tfrac up to 2 passes.
    for (let i = 0; i < 2; i++) {
      text = text.replace(/\\(?:d|t)?frac\s*\{([^{}]+)\}\s*\{([^{}]+)\}/g, '$1/$2');
    }
    const replacements = [
      [/\\times(?![A-Za-z])/g, '×'],
      [/\\div(?![A-Za-z])/g, '÷'],
      [/\\cdot(?![A-Za-z])/g, '·'],
      [/\\pm(?![A-Za-z])/g, '±'],
      [/\\leq?(?![A-Za-z])/g, '≤'],
      [/\\geq?(?![A-Za-z])/g, '≥'],
      [/\\neq?(?![A-Za-z])/g, '≠'],
      [/\\approx(?![A-Za-z])/g, '≈'],
      [/\\triangle(?![A-Za-z])/g, '△'],
      [/\\angle(?![A-Za-z])/g, '∠'],
      [/\^\{\s*\\circ\s*\}|\^\\circ|\\circ(?![A-Za-z])/g, '°'],
      [/\\%/g, '%'],
      [/\\cdots\\cdots|\\cdots(?![A-Za-z])|\\ldots(?![A-Za-z])/g, '……'],
      [/\\pi(?![A-Za-z])/g, 'π'],
      [/\\left|\\right/g, ''],
      [/\\,/g, ' '],
      [/\\;/g, ' '],
    ];
    for (const [pattern, target] of replacements) {
      text = text.replace(pattern, target);
    }
    return text.replace(/[ \t]{2,}/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
  }

  function formatPaperReferenceText(paper, maxLength = 5800) {
    if (!paper || !Array.isArray(paper.questions)) return '';
    const ready = paper.questions.filter(q => q.state === 'ready' && (q.expected_answer || q.question));
    const list = ready.length ? ready : paper.questions.filter(q => q.question || q.expected_answer);
    if (!list.length) return '';
    const header = `【关联试卷】${plainMathText(paper.title || '未命名试卷')}${paper.grade ? `（${plainMathText(paper.grade)}）` : ''}`;
    const blocks = [header];
    let length = header.length;
    for (const q of list) {
      const lines = [
        `第${plainMathText(q.number)}题：${plainMathText(q.question || '见原题')}`,
        q.expected_answer ? `参考答案：${plainMathText(q.expected_answer)}` : '',
        q.idea ? `破题思路：${plainMathText(q.idea)}` : '',
      ].filter(Boolean);
      const block = lines.join('\n');
      if (length + block.length + 2 > maxLength) break;
      blocks.push(block);
      length += block.length + 2;
    }
    return blocks.join('\n\n');
  }

  function formatPaperSolutionCopy(question, paperTitle = '') {
    if (!question) return '';
    const head = `【第${plainMathText(question.number)}题讲解】${paperTitle ? plainMathText(paperTitle) : ''}`.trim();
    const parts = [head];
    if (question.question) parts.push(`题目：${plainMathText(question.question)}`);
    if (question.expected_answer) parts.push(`参考答案：${plainMathText(question.expected_answer)}`);
    if (question.idea) parts.push(`破题思路：${plainMathText(question.idea)}`);
    if (Array.isArray(question.relations) && question.relations.length) {
      parts.push(`数量关系：\n${question.relations.map(r => `· ${plainMathText(r)}`).join('\n')}`);
    }
    if (Array.isArray(question.steps) && question.steps.length) {
      parts.push(`解题步骤：\n${question.steps.map((s, i) => `${i + 1}. ${plainMathText(s)}`).join('\n')}`);
    }
    if (question.knowledge_point) parts.push(`知识点：${plainMathText(question.knowledge_point)}`);
    return parts.join('\n');
  }

  function formatPaperAnswerSheetCopy(paper) {
    if (!paper || !Array.isArray(paper.questions) || !paper.questions.length) return '';
    const header = `【参考答案】${plainMathText(paper.title || '空白试卷')}${paper.grade ? `（${plainMathText(paper.grade)}）` : ''}`;
    const rows = paper.questions.map(q => {
      const ans = q.state === 'ready'
        ? plainMathText(q.expected_answer || '见步骤')
        : q.state === 'failed'
          ? '解答失败'
          : q.state === 'stale'
            ? '待解答'
            : '待补充条件';
      return `第${plainMathText(q.number)}题：${ans}`;
    });
    return `${header}\n${rows.join('\n')}`;
  }

  function formatReviewExplanationCopy(question, studentName = '') {
    if (!question) return '';
    const head = `【第${plainMathText(question.number)}题讲题参考】${studentName ? plainMathText(studentName) : ''}`.trim();
    const parts = [head];
    if (question.question) parts.push(`题目：${plainMathText(question.question)}`);
    if (question.student_answer) parts.push(`学生作答：${plainMathText(question.student_answer)}`);
    if (question.expected_answer) parts.push(`参考答案：${plainMathText(question.expected_answer)}`);
    if (question.explanation) parts.push(`思路与订正提示：${plainMathText(question.explanation)}`);
    if (question.knowledge_point) parts.push(`知识点：${plainMathText(question.knowledge_point)}`);
    return parts.join('\n');
  }

  function legacyCopy(text) {
    if (typeof document === 'undefined' || !document.body) return false;
    const previousFocus = document.activeElement;
    const field = Object.assign(document.createElement('textarea'), { value: text });
    field.setAttribute('readonly', '');
    field.style.cssText = 'position:fixed;inset-block-start:0;opacity:0;pointer-events:none';
    document.body.append(field);
    field.select();
    try {
      return Boolean(document.execCommand && document.execCommand('copy'));
    } catch {
      return false;
    } finally {
      field.remove();
      previousFocus?.focus?.({ preventScroll: true });
    }
  }

  async function copyText(text) {
    const clean = String(text ?? '').trim();
    if (!clean) return false;
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(clean);
        return true;
      }
    } catch {
      /* Fall back to synchronous textarea copy below when clipboard permission/context blocks writeText. */
    }
    return legacyCopy(clean);
  }

  function reportCopy(button, ok, okText = '已复制', failText = '复制失败') {
    if (!button || typeof button.setAttribute !== 'function') return;
    if (copyTimers) clearTimeout(copyTimers.get(button));
    button.removeAttribute('data-copied');
    button.removeAttribute('data-failed');
    let message = ok ? okText : failText;
    if (message === lastAnnounced) message += '\u00A0';
    lastAnnounced = message;
    const tip = button.nextElementSibling?.getAttribute?.('role') === 'status'
      ? button.nextElementSibling
      : null;
    if (tip) tip.textContent = '';
    button.setAttribute(ok ? 'data-copied' : 'data-failed', '');
    if (tip) {
      const write = () => { tip.textContent = message; };
      if (typeof requestAnimationFrame === 'function') requestAnimationFrame(write);
      else write();
    }
    if (copyTimers) {
      copyTimers.set(button, setTimeout(() => {
        button.removeAttribute('data-copied');
        button.removeAttribute('data-failed');
        if (tip) tip.textContent = '';
      }, 2000));
    }
  }

  return {
    plainMathText,
    formatPaperReferenceText,
    formatPaperSolutionCopy,
    formatPaperAnswerSheetCopy,
    formatReviewExplanationCopy,
    copyText,
    reportCopy,
  };
});
