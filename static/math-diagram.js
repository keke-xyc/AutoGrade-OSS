/* Unified teaching diagram renderer (SVG primitives + legacy templates) and review panel controller.
 * Owns only diagram rendering, step highlights, export and job-review diagram requests.
 * Never mutates grading drafts or review verdicts. */
(() => {
  'use strict';

  const TOOL_OPTIONS = [
    ['auto', '自动选择图解'],
    ['tape_diagram', '线段图（和差倍 / 分数 / 单位1）'],
    ['motion_diagram', '行程路线图（相遇 / 追及 / 往返）'],
    ['number_line', '数轴 / 时间轴（间隔 / 经过时间）'],
    ['logic_table', '推导 / 对比表（鸡兔同笼 / 枚举）'],
  ];

  const KIND_LABELS = {
    tape_diagram: '线段图',
    motion_diagram: '行程路线图',
    number_line: '数轴 / 时间轴',
    logic_table: '推导 / 对比表',
    part_whole: '整体与部分图',
    fraction_sum: '分数通分条',
    classification: '枚举对比表',
    triangle_midpoint: '等积转换图',
  };

  let markerSeq = 0;

  const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));

  const math = value => (
    typeof module !== 'undefined' && module.exports
      ? require('./math-preview.js')
      : window.AutoGradeText
  ).mixedHTML(value);

  const svg = (body, width = 360, height = 68, label = '数量关系图') => (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="${esc(label)}">${body}</svg>`
  );

  function focusSet(focus) {
    if (!focus || focus === 'all') return null;
    if (Array.isArray(focus)) {
      const items = focus.filter(Boolean).map(String);
      return items.length ? new Set(items) : null;
    }
    if (typeof focus === 'string' && focus.includes(',')) {
      const items = focus.split(',').map(s => s.trim()).filter(Boolean);
      return items.length ? new Set(items) : null;
    }
    return new Set([String(focus)]);
  }

  function encodeFocus(focus) {
    if (Array.isArray(focus)) return focus.filter(Boolean).join(',');
    return String(focus || 'all');
  }

  function focusMatches(currentFocus, stepFocus) {
    return encodeFocus(currentFocus) === encodeFocus(stepFocus);
  }

  function highlightClass(fset, ...ids) {
    if (!fset) return '';
    return ids.some(id => id && fset.has(String(id))) ? ' diagram-el-active' : ' diagram-el-dim';
  }

  /* Smooth textbook-style horizontal curly brace between (x1, y) and (x2, y). */
  function bracePathH(x1, x2, y, side = 'top') {
    const mid = (x1 + x2) / 2;
    const span = Math.max(12, x2 - x1);
    const r = Math.min(8, span / 6);
    const dir = side === 'top' ? -1 : 1;
    const yArm = y + dir * r;
    const yTip = y + dir * (r * 2);
    return (
      `M ${x1.toFixed(1)} ${y.toFixed(1)} `
      + `Q ${x1.toFixed(1)} ${yArm.toFixed(1)} ${(x1 + r).toFixed(1)} ${yArm.toFixed(1)} `
      + `L ${(mid - r).toFixed(1)} ${yArm.toFixed(1)} `
      + `Q ${mid.toFixed(1)} ${yArm.toFixed(1)} ${mid.toFixed(1)} ${yTip.toFixed(1)} `
      + `Q ${mid.toFixed(1)} ${yArm.toFixed(1)} ${(mid + r).toFixed(1)} ${yArm.toFixed(1)} `
      + `L ${(x2 - r).toFixed(1)} ${yArm.toFixed(1)} `
      + `Q ${x2.toFixed(1)} ${yArm.toFixed(1)} ${x2.toFixed(1)} ${y.toFixed(1)}`
    );
  }

  /* Smooth vertical curly brace on the right side from y1 to y2. */
  function bracePathV(x, y1, y2) {
    const mid = (y1 + y2) / 2;
    const span = Math.max(16, y2 - y1);
    const r = Math.min(8, span / 6);
    const xArm = x + r;
    const xTip = x + r * 2;
    return (
      `M ${x.toFixed(1)} ${y1.toFixed(1)} `
      + `Q ${xArm.toFixed(1)} ${y1.toFixed(1)} ${xArm.toFixed(1)} ${(y1 + r).toFixed(1)} `
      + `L ${xArm.toFixed(1)} ${(mid - r).toFixed(1)} `
      + `Q ${xArm.toFixed(1)} ${mid.toFixed(1)} ${xTip.toFixed(1)} ${mid.toFixed(1)} `
      + `Q ${xArm.toFixed(1)} ${mid.toFixed(1)} ${xArm.toFixed(1)} ${(mid + r).toFixed(1)} `
      + `L ${xArm.toFixed(1)} ${(y2 - r).toFixed(1)} `
      + `Q ${xArm.toFixed(1)} ${y2.toFixed(1)} ${x.toFixed(1)} ${y2.toFixed(1)}`
    );
  }

  /* ---------- General Primitive 1: Tape Diagram (通用线段图) ---------- */

  function renderTapeDiagram(diagram, focus) {
    const p = diagram.drawing || {};
    const bars = p.bars || [];
    const braces = p.braces || [];
    const guides = p.align_guides || [];
    const fset = focusSet(focus);

    const hasRightBrace = braces.some(br => br.bar_id === 'all' && br.side === 'right');
    const hasGuideLabels = guides.some(g => g.label);
    const W = 540;
    const LEFT = 74;
    const RIGHT = hasRightBrace ? 92 : 18;
    const TRACK_W = W - LEFT - RIGHT;
    const BAR_H = 38;

    const maxParts = Math.max(
      Number(p.max_parts) || 0,
      ...bars.map(bar => (bar.segments || []).reduce((sum, seg) => sum + Number(seg.parts || 1), 0)),
      1,
    );
    const unitPx = TRACK_W / maxParts;

    let y = 10;
    const rowLayouts = bars.map(bar => {
      const topBraces = braces.filter(br => br.bar_id === bar.id && br.side === 'top');
      const bottomBraces = braces.filter(br => br.bar_id === bar.id && br.side === 'bottom');
      const padTop = topBraces.length ? 38 : 10;
      const padBottom = bottomBraces.length ? 40 : 14;
      const barY = y + padTop;
      let cursor = LEFT;
      const segs = (bar.segments || []).map(seg => {
        const w = Math.max(16, Number(seg.parts || 1) * unitPx);
        const box = { seg, x: cursor, y: barY, w, h: BAR_H };
        cursor += w;
        return box;
      });
      y = barY + BAR_H + padBottom;
      return { bar, barY, segs, endX: cursor, topBraces, bottomBraces };
    });

    const totalH = Math.max(104, y + (hasGuideLabels ? 20 : 6));
    let body = '';

    // Alignment vertical dashed guides across all bars; labels sit cleanly below all bars.
    if (rowLayouts.length > 0) {
      const topY = rowLayouts[0].barY - 4;
      const botY = rowLayouts[rowLayouts.length - 1].barY + BAR_H + 8;
      for (const guide of guides) {
        const gx = LEFT + Number(guide.x_parts || 0) * unitPx;
        body += `<line x1="${gx.toFixed(1)}" y1="${topY.toFixed(1)}" x2="${gx.toFixed(1)}" y2="${botY.toFixed(1)}" class="diagram-guide"/>`;
        if (guide.label) {
          body += `<text x="${gx.toFixed(1)}" y="${(botY + 15).toFixed(1)}" text-anchor="middle" class="diagram-guide-text">${esc(guide.label)}</text>`;
        }
      }
    }

    // Bars and segments.
    for (const row of rowLayouts) {
      const barCls = highlightClass(fset, row.bar.id, ...row.segs.map(s => s.seg.id));
      body += `<text x="${(LEFT - 10).toFixed(1)}" y="${(row.barY + BAR_H / 2 + 5).toFixed(1)}" text-anchor="end" class="diagram-bar-label${barCls}">${esc(row.bar.label)}</text>`;
      for (const item of row.segs) {
        const { seg, x, y: sy, w, h } = item;
        const role = seg.role || 'known';
        const segCls = `diagram-seg diagram-seg-${esc(role)}${highlightClass(fset, seg.id, row.bar.id)}`;
        const innerLabel = seg.text || seg.value || (role === 'target' ? '?' : '');
        const fontSize = innerLabel.length > 7 || w < 56 ? 13 : 15;
        body += `<g data-el="${esc(seg.id)}" class="${segCls}">`
          + `<rect x="${(x + 0.75).toFixed(1)}" y="${sy.toFixed(1)}" width="${Math.max(4, w - 1.5).toFixed(1)}" height="${h}" rx="5"/>`
          + (innerLabel ? `<text x="${(x + w / 2).toFixed(1)}" y="${(sy + h / 2 + 5).toFixed(1)}" text-anchor="middle" font-size="${fontSize}">${esc(innerLabel)}</text>` : '')
          + `</g>`;
      }

      // Top and bottom braces for this bar.
      for (const br of [...row.topBraces, ...row.bottomBraces]) {
        const startSeg = row.segs[br.from_seg];
        const endSeg = row.segs[br.to_seg];
        if (!startSeg || !endSeg) continue;
        const x1 = startSeg.x + 2;
        const x2 = endSeg.x + endSeg.w - 2;
        const midX = (x1 + x2) / 2;
        const isTop = br.side === 'top';
        const anchorY = isTop ? row.barY - 4 : row.barY + BAR_H + 4;
        const textY = isTop ? anchorY - 19 : anchorY + 29;
        const cls = `diagram-brace diagram-brace-${esc(br.role || 'known')}${highlightClass(fset, br.id, row.bar.id)}`;
        body += `<g data-el="${esc(br.id)}" class="${cls}">`
          + `<path d="${bracePathH(x1, x2, anchorY, br.side)}"/>`
          + `<text x="${midX.toFixed(1)}" y="${textY.toFixed(1)}" text-anchor="middle">${esc(br.text)}</text>`
          + `</g>`;
      }
    }

    // Overall right-side total brace across all bars.
    const rightBraces = braces.filter(br => br.bar_id === 'all' && br.side === 'right');
    if (rightBraces.length && rowLayouts.length) {
      const rx = LEFT + TRACK_W + 8;
      const y1 = rowLayouts[0].barY + 2;
      const y2 = rowLayouts[rowLayouts.length - 1].barY + BAR_H - 2;
      const br = rightBraces[0];
      const cls = `diagram-brace diagram-brace-${esc(br.role || 'known')}${highlightClass(fset, br.id)}`;
      body += `<g data-el="${esc(br.id)}" class="${cls}">`
        + `<path d="${bracePathV(rx, y1, y2)}"/>`
        + `<text x="${(rx + 22).toFixed(1)}" y="${((y1 + y2) / 2 + 5).toFixed(1)}" text-anchor="start">${esc(br.text)}</text>`
        + `</g>`;
    }

    const caption = diagram.title || '线段图数量关系';
    return `<figure class="diagram-figure">${svg(body, W, totalH, caption)}<figcaption>按份数比例绘制；实框表示已知量，琥珀色框表示所求量，虚线框表示多出或缺少部分。</figcaption></figure>`;
  }

  /* ---------- General Primitive 2: Motion Diagram (行程路线图) ---------- */

  function renderMotionDiagram(diagram, focus) {
    const p = diagram.drawing || {};
    const points = p.points || [];
    const tracks = p.tracks || [];
    const spans = p.spans || [];
    const fset = focusSet(focus);

    const W = 540;
    const PAD = 42;
    const SPAN_W = W - PAD * 2;
    const xAt = pos => PAD + Math.max(0, Math.min(1, Number(pos) || 0)) * SPAN_W;

    const topTracks = tracks.filter(t => t.lane !== 'bottom');
    const bottomTracks = tracks.filter(t => t.lane === 'bottom');
    const axisY = 24 + topTracks.length * 38 + 18;
    const bottomStart = axisY + 38;
    const spanStart = bottomStart + bottomTracks.length * 36;
    const totalH = Math.max(135, spanStart + spans.length * 36 + 18);

    const mid = ++markerSeq;
    let body = `<defs>`
      + `<marker id="diag-arrow-known-${mid}" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 0 1.5 L 9 5 L 0 8.5 z" class="diagram-marker-known"/></marker>`
      + `<marker id="diag-arrow-target-${mid}" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 0 1.5 L 9 5 L 0 8.5 z" class="diagram-marker-target"/></marker>`
      + `<marker id="diag-arrow-extra-${mid}" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 0 1.5 L 9 5 L 0 8.5 z" class="diagram-marker-extra"/></marker>`
      + `</defs>`;

    // Main route axis.
    body += `<line x1="${PAD}" y1="${axisY}" x2="${W - PAD}" y2="${axisY}" class="diagram-axis"/>`;

    // Top & bottom motion tracks.
    const drawTrack = (tr, laneY, textAbove) => {
      const x1 = xAt(tr.from_pos);
      const x2 = xAt(tr.to_pos);
      const midX = (x1 + x2) / 2;
      const role = tr.role || 'known';
      const marker = `url(#diag-arrow-${role === 'target' ? 'target' : role === 'extra' ? 'extra' : 'known'}-${mid})`;
      const cls = `diagram-track diagram-track-${esc(role)}${highlightClass(fset, tr.id)}`;
      body += `<g data-el="${esc(tr.id)}" class="${cls}">`
        + `<line x1="${x1.toFixed(1)}" y1="${laneY}" x2="${x2.toFixed(1)}" y2="${laneY}" marker-end="${marker}"/>`
        + `<text x="${midX.toFixed(1)}" y="${(textAbove ? laneY - 8 : laneY + 17).toFixed(1)}" text-anchor="middle">${esc(tr.label)}</text>`
        + `</g>`;
    };

    topTracks.forEach((tr, idx) => drawTrack(tr, axisY - 26 - idx * 36, true));
    bottomTracks.forEach((tr, idx) => drawTrack(tr, bottomStart + idx * 36, false));

    // Location points along the route.
    for (const pt of points) {
      const px = xAt(pt.pos);
      const cls = `diagram-point${pt.emphasis ? ' diagram-point-emphasis' : ''}${highlightClass(fset, pt.id)}`;
      body += `<g data-el="${esc(pt.id)}" class="${cls}">`
        + `<circle cx="${px.toFixed(1)}" cy="${axisY}" r="${pt.emphasis ? 6 : 4.5}"/>`
        + `<text x="${px.toFixed(1)}" y="${axisY + 21}" text-anchor="middle">${esc(pt.label)}</text>`
        + `</g>`;
    }

    // Distance spans with braces underneath.
    spans.forEach((spItem, idx) => {
      const x1 = xAt(spItem.from_pos);
      const x2 = xAt(spItem.to_pos);
      const midX = (x1 + x2) / 2;
      const sy = spanStart + idx * 36;
      const cls = `diagram-brace diagram-brace-${esc(spItem.role || 'known')}${highlightClass(fset, spItem.id)}`;
      body += `<g data-el="${esc(spItem.id)}" class="${cls}">`
        + `<path d="${bracePathH(x1, x2, sy, 'bottom')}"/>`
        + `<text x="${midX.toFixed(1)}" y="${sy + 29}" text-anchor="middle">${esc(spItem.text)}</text>`
        + `</g>`;
    });

    const caption = diagram.title || '行程路线图';
    return `<figure class="diagram-figure">${svg(body, W, totalH, caption)}<figcaption>箭头表示运动方向与速度/时间，下方括号标注总路程或分段路程。</figcaption></figure>`;
  }

  /* ---------- General Primitive 3: Number Line / Time Axis (数轴与时间轴) ---------- */

  function renderNumberLine(diagram, focus) {
    const p = diagram.drawing || {};
    const ticks = p.ticks || [];
    const jumps = p.jumps || [];
    const highlights = p.highlights || [];
    const fset = focusSet(focus);

    const W = 540;
    const PAD = 38;
    const SPAN_W = W - PAD * 2;
    const xAt = pos => PAD + Math.max(0, Math.min(1, Number(pos) || 0)) * SPAN_W;

    const axisY = jumps.length ? 76 : 36;
    const totalH = axisY + 34 + highlights.length * 30 + 10;

    const mid = ++markerSeq;
    let body = `<defs>`
      + `<marker id="diag-nl-arrow-${mid}" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M 0 1.5 L 9 5 L 0 8.5 z" class="diagram-marker-known"/></marker>`
      + `</defs>`;

    // Highlight bands below axis.
    highlights.forEach((h, idx) => {
      const x1 = xAt(h.from_pos);
      const x2 = xAt(h.to_pos);
      const midX = (x1 + x2) / 2;
      const hy = axisY + 32 + idx * 30;
      const cls = `diagram-span diagram-span-${esc(h.role || 'target')}${highlightClass(fset, h.id)}`;
      body += `<g data-el="${esc(h.id)}" class="${cls}">`
        + `<rect x="${x1.toFixed(1)}" y="${(axisY - 5).toFixed(1)}" width="${Math.max(4, x2 - x1).toFixed(1)}" height="10" rx="4"/>`
        + `<path d="${bracePathH(x1, x2, hy, 'bottom')}"/>`
        + `<text x="${midX.toFixed(1)}" y="${hy + 26}" text-anchor="middle">${esc(h.label)}</text>`
        + `</g>`;
    });

    // Main number line with end arrow.
    body += `<line x1="${PAD - 8}" y1="${axisY}" x2="${W - PAD + 14}" y2="${axisY}" class="diagram-axis" marker-end="url(#diag-nl-arrow-${mid})"/>`;

    // Jump arcs above axis.
    jumps.forEach(j => {
      const x1 = xAt(j.from_pos);
      const x2 = xAt(j.to_pos);
      const midX = (x1 + x2) / 2;
      const arcH = Math.min(48, Math.max(24, Math.abs(x2 - x1) * 0.24));
      const ctrlY = axisY - arcH * 1.45;
      const labelY = axisY - arcH * 0.85 - 8;
      const cls = `diagram-jump diagram-jump-${esc(j.role || 'known')}${highlightClass(fset, j.id)}`;
      body += `<g data-el="${esc(j.id)}" class="${cls}">`
        + `<path d="M ${x1.toFixed(1)} ${(axisY - 5).toFixed(1)} Q ${midX.toFixed(1)} ${ctrlY.toFixed(1)} ${x2.toFixed(1)} ${(axisY - 5).toFixed(1)}" marker-end="url(#diag-nl-arrow-${mid})"/>`
        + `<text x="${midX.toFixed(1)}" y="${Math.max(14, labelY).toFixed(1)}" text-anchor="middle">${esc(j.label)}</text>`
        + `</g>`;
    });

    // Ticks & labels.
    for (const tk of ticks) {
      const tx = xAt(tk.pos);
      const cls = `diagram-tick${tk.emphasis ? ' diagram-tick-emphasis' : ''}${highlightClass(fset, tk.id)}`;
      body += `<g data-el="${esc(tk.id)}" class="${cls}">`
        + `<line x1="${tx.toFixed(1)}" y1="${axisY - 7}" x2="${tx.toFixed(1)}" y2="${axisY + 7}"/>`
        + (tk.emphasis ? `<circle cx="${tx.toFixed(1)}" cy="${axisY}" r="4.5"/>` : '')
        + `<text x="${tx.toFixed(1)}" y="${axisY + 23}" text-anchor="middle">${esc(tk.label)}</text>`
        + `</g>`;
    }

    const caption = diagram.title || '数轴与时间轴图解';
    return `<figure class="diagram-figure">${svg(body, W, totalH, caption)}<figcaption>上方弧线表示每段变化或间隔，下方标注总体跨度。</figcaption></figure>`;
  }

  /* ---------- General Primitive 4: Logic / Comparison Table (推导与对比表) ---------- */

  function renderLogicTable(diagram, focus) {
    const p = diagram.drawing || {};
    const headers = p.headers || [];
    const rows = p.rows || [];
    const fset = focusSet(focus);
    const captionText = p.caption || diagram.title || '推导对比表';

    const bodyRows = rows.map(row => {
      const classes = [];
      if (row.role === 'highlight') classes.push('diagram-best');
      if (row.role === 'dim') classes.push('diagram-row-muted');
      if (fset) classes.push(fset.has(String(row.id)) ? 'diagram-row-active' : 'diagram-el-dim');
      const cells = (row.cells || []).map((cell, idx) => (
        `<td>${math(cell)}${row.role === 'highlight' && idx === (row.cells.length - 1) ? ' <span class="diagram-row-tag">✓ 符合</span>' : ''}</td>`
      )).join('');
      return `<tr data-el="${esc(row.id)}" class="${classes.join(' ')}">${cells}</tr>`;
    }).join('');

    return `<figure class="diagram-figure">`
      + `<div class="diagram-table-wrap" tabindex="0" role="region" aria-label="${esc(captionText)}">`
      + `<table class="diagram-table"><caption>${esc(captionText)}</caption><thead><tr>${headers.map(h => `<th scope="col">${math(h)}</th>`).join('')}</tr></thead><tbody>${bodyRows}</tbody></table>`
      + `</div>`
      + (p.note ? `<figcaption>${math(p.note)}</figcaption>` : '')
      + `</figure>`;
  }

  /* ---------- Legacy Templates (100% backward compatible) ---------- */

  function strip(parts, selected, second = 0) {
    const gap = 3;
    const width = (360 - gap * (parts - 1)) / parts;
    return svg(
      Array.from({ length: parts }, (_, i) => (
        `<rect x="${i * (width + gap)}" y="10" width="${width}" height="46" class="${i < selected ? 'diagram-fill' : i < selected + second ? 'diagram-fill-second' : 'diagram-empty'}"/>`
      )).join(''),
      360,
      68,
      '数量关系图',
    );
  }

  function figureHTML(diagram, focus = 'all') {
    const p = diagram.drawing || {};
    if (diagram.kind === 'tape_diagram') return renderTapeDiagram(diagram, focus);
    if (diagram.kind === 'motion_diagram') return renderMotionDiagram(diagram, focus);
    if (diagram.kind === 'number_line') return renderNumberLine(diagram, focus);
    if (diagram.kind === 'logic_table') return renderLogicTable(diagram, focus);
    if (diagram.kind === 'part_whole') {
      return `<figure><figcaption>${esc(p.whole_label)} · ${math(`\\(${p.total}\\)`)}${esc(p.unit)}</figcaption>${strip(focus === 'whole' ? 1 : p.parts, focus === 'whole' ? 1 : focus === 'divide' ? p.parts : p.selected)}<figcaption>${focus === 'whole' ? '一个完整的整体' : `每份 ${math(`\\(${p.unit_value}\\)`)}${esc(p.unit)}，${esc(p.part_label)}占 ${math(`\\(${p.selected}\\)`)} 份`}</figcaption></figure>`;
    }
    if (diagram.kind === 'fraction_sum') {
      const original = focus === 'whole';
      return `<figure class="diagram-fractions"><div>${math(`\\(\\frac{${p.a}}{${p.b}}\\)`)}${strip(original ? p.b : p.denominator, original ? p.a : p.left)}</div><div>${math(`\\(\\frac{${p.c}}{${p.d}}\\)`)}${strip(original ? p.d : p.denominator, 0, original ? p.c : p.right)}</div><div>${math(`\\(\\frac{${p.left + p.right}}{${p.denominator}}\\)`)}${strip(p.denominator, p.left, p.right)}</div><figcaption>每条长度相同，代表同样大小的一个整体；最后一条合并两部分。</figcaption></figure>`;
    }
    if (diagram.kind === 'classification') {
      return `<figure><figcaption>满足条件的全部整数方案；突出显示最小值。</figcaption><div class="diagram-table-wrap" tabindex="0" role="region" aria-label="可行整数方案枚举表"><table class="diagram-table"><thead><tr><th scope="col">${esc(p.first_label)}次数</th><th scope="col">${esc(p.second_label)}次数</th><th scope="col">${esc(p.target_label)}${p.unit ? `（${esc(p.unit)}）` : ''}</th></tr></thead><tbody>${p.options.map(row => `<tr class="${row.target === p.best.target ? 'diagram-best' : ''}"><td>${esc(row.first)}</td><td>${esc(row.second)}</td><td>${esc(row.target)}${row.target === p.best.target ? ' · 最小' : ''}</td></tr>`).join('')}</tbody></table></div></figure>`;
    }
    const A = [110, 28], B = [20, 215], C = [338, 215];
    const ratio = p.bd / (p.bd + p.dc);
    const D = [20 + 318 * ratio, 215];
    const E = [(A[0] + D[0]) / 2, (A[1] + D[1]) / 2];
    const F = [A[0] + (C[0] - A[0]) * ratio / (1 + ratio), A[1] + (C[1] - A[1]) * ratio / (1 + ratio)];
    const poly = (points, cls) => `<polygon points="${points.map(point => point.join(',')).join(' ')}" class="${cls}"/>`;
    const line = (a, b, cls = 'diagram-line') => `<line x1="${a[0]}" y1="${a[1]}" x2="${b[0]}" y2="${b[1]}" class="${cls}"/>`;
    let body = poly([A, E, F], 'diagram-fill') + poly([B, D, E], 'diagram-fill');
    if (focus === 'equivalent') body += poly([D, E, F], 'diagram-fill-second');
    if (focus === 'result') body = poly([B, D, F], 'diagram-fill');
    body += poly([A, B, C], 'diagram-outline') + line(A, D) + line(B, F);
    if (focus !== 'whole') body += line(D, F, 'diagram-auxiliary');
    for (const [name, point, dx, dy] of [['A', A, 0, -10], ['B', B, -10, 21], ['C', C, 10, 21], ['D', D, 0, 21], ['E', E, -12, -6], ['F', F, 12, -5]]) {
      body += `<text x="${point[0] + dx}" y="${point[1] + dy}" text-anchor="middle">${name}</text>`;
    }
    for (const t of [0.25, 0.75]) {
      const x = A[0] + (D[0] - A[0]) * t, y = A[1] + (D[1] - A[1]) * t;
      body += line([x - 5, y + 3], [x + 5, y - 3]);
    }
    const captions = {
      whole: '保留原题的两块阴影：\\(\\triangle AEF\\) 与 \\(\\triangle BDE\\)。',
      equivalent: '虚线 \\(DF\\) 为新增辅助线；\\(\\triangle AEF\\) 与 \\(\\triangle DEF\\) 等面积。',
      divide: `辅助分块面积比为 \\(${p.bd}:${p.bd}:${p.dc}\\)。`,
      result: '等积替换后的 \\(\\triangle BDF\\)，用来计算原阴影面积和。',
      all: '原阴影为 \\(\\triangle AEF\\) 与 \\(\\triangle BDE\\)；虚线 \\(DF\\) 为新增辅助线。',
    };
    return `<figure>${svg(body, 360, 245, '三角形ABC中两块原阴影的等积转换')}<figcaption>${math(captions[focus] || captions.all)}</figcaption></figure>`;
  }

  function verificationBadgeHTML(diagram) {
    if (diagram.answer_conflict) {
      return `<p class="notice" role="alert">⚠ ${esc(diagram.verification_note || '图解结果与当前参考答案不一致，请对照原题核对；没有修改批改判定。')}</p>`;
    }
    if (diagram.verified) {
      return `<p class="diagram-verified-badge" role="status"><span aria-hidden="true">✓</span> ${esc(diagram.verification_note || '图中数量关系已通过程序独立验算')}</p>`;
    }
    return '';
  }

  function reportHTML(diagram, focus = 'all', interactive = true, opts = {}) {
    const kindTag = KIND_LABELS[diagram.kind] || '教学图解';
    const ideaHTML = !opts.hideIdea && diagram.idea
      ? `<div class="diagram-idea"><strong>破题思路</strong><div>${math(diagram.idea)}</div></div>`
      : '';
    const relationsHTML = !opts.hideIdea && Array.isArray(diagram.relations) && diagram.relations.length
      ? `<div class="diagram-relations"><span>数量关系</span><ul>${diagram.relations.map(rel => `<li>${math(rel)}</li>`).join('')}</ul></div>`
      : '';
    const conditionsHTML = !opts.hideConditions && Array.isArray(diagram.conditions) && diagram.conditions.length
      ? `<details class="diagram-conditions" ${interactive ? '' : 'open'}><summary>识别的条件与求解目标</summary><ul>${diagram.conditions.map(text => `<li>${math(text)}</li>`).join('')}</ul></details>`
      : '';
    const answerHTML = !opts.hideAnswer && diagram.answer
      ? `<div class="diagram-answer"><span>图解计算结果</span><strong>${math(diagram.answer)}</strong></div>`
      : '';
    const steps = Array.isArray(diagram.steps) ? diagram.steps : [];
    const stepsHTML = steps.length
      ? `<ol class="diagram-steps">${steps.map(step => {
          const focusValue = encodeFocus(step.focus);
          const hasFocus = Boolean(focusValue && focusValue !== 'all');
          const pressed = hasFocus && focusMatches(focus, step.focus);
          const head = interactive && hasFocus
            ? `<button type="button" class="text-button" data-diagram-focus="${esc(focusValue)}" aria-pressed="${pressed}">${esc(step.label)}</button>`
            : `<strong>${esc(step.label)}</strong>`;
          return `<li>${head}<div>${math(step.text)}</div></li>`;
        }).join('')}</ol>`
      : '';
    const hasInteractiveSteps = interactive && steps.some(s => {
      const v = encodeFocus(s.focus);
      return Boolean(v && v !== 'all');
    });
    const resetBtn = hasInteractiveSteps && encodeFocus(focus) !== 'all'
      ? '<button type="button" class="text-button diagram-reset-focus" data-diagram-focus="all">显示完整关系图</button>'
      : '';

    return `<div class="diagram-report${opts.compact ? ' diagram-report-compact' : ''}">`
      + `<div class="diagram-header"><h3>${esc(diagram.title)}</h3><span class="diagram-kind-pill">${esc(kindTag)}</span></div>`
      + ideaHTML
      + relationsHTML
      + conditionsHTML
      + figureHTML(diagram, focus)
      + verificationBadgeHTML(diagram)
      + answerHTML
      + stepsHTML
      + resetBtn
      + `</div>`;
  }

  /* Pure canvas fallback when SVG foreignObject is blocked/tainted (e.g. iOS Safari / WeChat WebView). */
  async function exportCanvasFallback(diagram, number, svgNode) {
    const W = 1680;
    const pad = 72;
    const lines = [
      `第${number}题 · ${diagram.title || '教学图解'}`,
      diagram.question ? `题目：${diagram.question}` : '',
      diagram.idea ? `思路：${diagram.idea}` : '',
      ...(diagram.steps || []).map((s, i) => `${i + 1}. ${s.label}：${s.text}`),
      diagram.answer ? `参考答案：${diagram.answer}` : '',
    ].filter(Boolean);

    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    ctx.font = '32px sans-serif';
    const wrapped = [];
    for (const raw of lines) {
      const clean = (typeof window !== 'undefined' && window.AutoGradeStudyBridge?.plainMathText)
        ? window.AutoGradeStudyBridge.plainMathText(raw)
        : raw.replace(/(?<![\d.])(\d+)\s*(?:又\s*)?\\(?:d|t)?frac\s*\{\s*(\d+)\s*\}\s*\{\s*(\d+)\s*\}/g, '$1又$2/$3')
          .replace(/\\[()[\]]/g, '')
          .replace(/\\(?:d|t)?frac\{([^{}]+)\}\{([^{}]+)\}/g, '$1/$2')
          .replace(/\\times(?![A-Za-z])/g, '×')
          .replace(/\\div(?![A-Za-z])/g, '÷');
      let current = '';
      for (const ch of clean) {
        if (ctx.measureText(current + ch).width > W - pad * 2) {
          wrapped.push(current);
          current = ch;
        } else {
          current += ch;
        }
      }
      if (current) wrapped.push(current);
    }

    let svgImg = null;
    let svgDrawH = 0;
    if (svgNode) {
      const cloneSvg = svgNode.cloneNode(true);
      const vb = (cloneSvg.getAttribute('viewBox') || '0 0 540 240').split(/\s+/).map(Number);
      const sw = vb[2] || 540, sh = vb[3] || 240;
      const targetW = W - pad * 2;
      svgDrawH = Math.round(targetW * sh / sw);
      cloneSvg.setAttribute('width', String(targetW));
      cloneSvg.setAttribute('height', String(svgDrawH));
      const inlineAll = (src, dst) => {
        const st = getComputedStyle(src);
        const keep = ['fill', 'stroke', 'stroke-width', 'stroke-dasharray', 'opacity', 'font-size', 'font-weight', 'font-family', 'text-anchor'];
        dst.setAttribute('style', keep.map(k => `${k}:${st.getPropertyValue(k)}`).join(';'));
      };
      const origEls = [svgNode, ...svgNode.querySelectorAll('*')];
      const copyEls = [cloneSvg, ...cloneSvg.querySelectorAll('*')];
      origEls.forEach((n, i) => inlineAll(n, copyEls[i]));
      const dataUrl = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(new XMLSerializer().serializeToString(cloneSvg));
      svgImg = await new Promise(resolve => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => resolve(null);
        img.src = dataUrl;
      });
    }

    const totalH = Math.max(820, pad * 2 + 64 + (svgImg ? svgDrawH + 40 : 0) + wrapped.length * 46 + 40);
    canvas.width = W;
    canvas.height = totalH;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, W, totalH);
    let cy = pad + 38;
    ctx.fillStyle = '#263d36';
    ctx.font = 'bold 40px sans-serif';
    ctx.fillText(wrapped[0] || `第${number}题 · 教学图解`, pad, cy);
    cy += 44;
    if (svgImg) {
      ctx.drawImage(svgImg, pad, cy, W - pad * 2, svgDrawH);
      cy += svgDrawH + 46;
    }
    ctx.font = '30px sans-serif';
    ctx.fillStyle = '#263d36';
    for (const line of wrapped.slice(1)) {
      ctx.fillText(line, pad, cy);
      cy += 44;
    }
    return new Promise((resolve, reject) => {
      canvas.toBlob(blob => (blob ? resolve(blob) : reject(new Error('图片生成失败'))), 'image/png');
    });
  }

  async function exportPNG(diagram, number, opts = {}) {
    const holder = document.createElement('div');
    holder.className = 'diagram-export';
    holder.innerHTML = `<h2>第${esc(number)}题 · AI 图解</h2><div>${math(diagram.question || '')}</div>${reportHTML(diagram, 'all', false)}<p>图中数量关系由结构化工具生成；题干条件与最终解答请结合原题核对。</p>`;
    document.body.append(holder);
    try {
      await document.fonts.ready;
      const height = Math.ceil(holder.getBoundingClientRect().height);
      let blob;
      try {
        const clone = holder.cloneNode(true);
        const originals = [holder, ...holder.querySelectorAll('*')];
        const copies = [clone, ...clone.querySelectorAll('*')];
        originals.forEach((node, index) => {
          const style = getComputedStyle(node);
          copies[index].setAttribute('style', Array.from(style).map(key => `${key}:${style.getPropertyValue(key)}`).join(';'));
        });
        clone.style.position = 'static';
        clone.style.left = 'auto';
        clone.style.top = 'auto';
        const documentSVG = `<svg xmlns="http://www.w3.org/2000/svg" width="840" height="${height}"><foreignObject width="840" height="${height}">${new XMLSerializer().serializeToString(clone)}</foreignObject></svg>`;
        const image = new Image();
        await new Promise((resolve, reject) => {
          image.onload = resolve;
          image.onerror = () => reject(new Error('foreignObject render failed'));
          image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(documentSVG);
        });
        const canvas = document.createElement('canvas');
        canvas.width = 1680;
        canvas.height = height * 2;
        canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
        blob = await new Promise((resolve, reject) => {
          canvas.toBlob(value => (value ? resolve(value) : reject(new Error('toBlob failed'))), 'image/png');
        });
      } catch {
        blob = await exportCanvasFallback(diagram, number, holder.querySelector('svg'));
      }
      const filename = `第${String(number).replace(/[\\/:*?"<>|]/g, '')}题-AI图解.png`;
      if (typeof opts.onBlob === 'function') {
        opts.onBlob(blob, filename);
        return blob;
      }
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = filename;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
      return blob;
    } finally {
      holder.remove();
    }
  }

  /* ---------- Homework Review Diagram Controller (#review) ---------- */

  let options, root, entries = new Map(), owner = '', bound = false;
  const context = () => options.getContext();
  const panel = entry => [...root.querySelectorAll('[data-diagram-question]')].find(node => node.dataset.diagramQuestion === entry.id);

  function basis(entry) {
    const job = context().job;
    const q = job?.result?.questions.find(item => item.id === entry.id);
    return q ? JSON.stringify([job.grade, q.page, q.question, q.expected_answer, q.bbox, q.source_match, job.photos.find(photo => photo.page === q.page)]) : '';
  }

  const current = entry => (
    entries.get(entry.id) === entry
    && context().job?.id === entry.job
    && context().generation === entry.generation
    && entry.basis === basis(entry)
  );
  const path = entry => `/api/jobs/${encodeURIComponent(entry.job)}/questions/${encodeURIComponent(entry.id)}/diagram`;

  function show(entry) {
    if (!current(entry)) return;
    const target = panel(entry)?.querySelector('[data-diagram-content]');
    if (!target) return;
    const active = document.activeElement;
    const restore = target.contains(active)
      ? { command: active.dataset.diagramCommand, focus: active.dataset.diagramFocus }
      : null;
    const value = entry.value;
    const pending = entry.posting || value?.status === 'pending';
    const selectedKind = entry.preferredKind || 'auto';
    const kindSelect = `<label class="diagram-kind-select"><span>图解工具</span><select data-diagram-kind aria-label="选择图解工具" ${pending ? 'disabled' : ''}>${TOOL_OPTIONS.map(([val, text]) => `<option value="${esc(val)}" ${val === selectedKind ? 'selected' : ''}>${esc(text)}</option>`).join('')}</select></label>`;

    target.innerHTML = `<p class="notice" data-diagram-unsaved hidden>当前有未保存的更正，请先保存后再生成或导出图解。</p>`
      + (pending ? '<p role="status"><span class="spinner"></span> 图解生成中，返回本题可继续查看结果。</p>' : '')
      + (entry.error || value?.error ? `<p class="notice" role="alert">${esc(entry.error || value.error)}</p>` : '')
      + (value?.diagram ? reportHTML(value.diagram, entry.focus) : !pending ? '<p class="fine">支持线段图、行程路线图、数轴时间轴、推导表与等积转换，SymPy 独立核验；不适用时会说明原因。</p>' : '')
      + `<div class="diagram-actions">${kindSelect}<button type="button" class="button secondary" data-diagram-command="generate" ${pending ? 'disabled' : ''}>${value?.diagram ? '重新生成' : '生成图解'}（1次付费 API）</button>${value?.diagram ? '<button type="button" class="button secondary" data-diagram-command="export">保存讲解图片</button>' : ''}${pending || entry.uncertain ? '<button type="button" class="text-button" data-diagram-command="read">查询生成结果（免费）</button>' : ''}</div>`;
    sync();
    if (restore) {
      for (const button of target.querySelectorAll('[data-diagram-command],[data-diagram-focus]')) {
        if (!button.disabled && ((restore.command && button.dataset.diagramCommand === restore.command) || (restore.focus && button.dataset.diagramFocus === restore.focus))) {
          button.focus({ preventScroll: true });
          break;
        }
      }
    }
    clearTimeout(entry.timer);
    if (value?.status === 'pending' && panel(entry)?.open) {
      entry.timer = setTimeout(() => read(entry), document.hidden ? 5000 : 2000);
    }
  }

  async function read(entry) {
    if (entry.reading || !current(entry)) return;
    const input = entry.basis;
    entry.reading = true;
    try {
      const value = await options.api(path(entry));
      if (!current(entry) || entry.basis !== input) return;
      if (entry.value?.source_key !== value.source_key) entry.focus = 'all';
      entry.value = value;
      entry.error = '';
      entry.uncertain = false;
      show(entry);
    } catch (error) {
      if (current(entry)) {
        entry.error = error.message;
        show(entry);
      }
    } finally {
      entry.reading = false;
      if (current(entry) && entry.basis !== input && panel(entry)?.open) read(entry);
    }
  }

  function sync() {
    if (!options || !root) return;
    const ctx = context(), locked = ctx.locked || ctx.dirty;
    root.querySelectorAll('[data-diagram-unsaved]').forEach(node => { node.hidden = !ctx.dirty; });
    for (const entry of entries.values()) {
      const box = panel(entry);
      if (!box) continue;
      const input = basis(entry);
      if (entry.basis !== input) {
        entry.basis = input;
        entry.value = null;
        entry.error = '题目来源已变化，正在免费核对已保存的图解。';
        entry.focus = 'all';
        show(entry);
        if (box.open) read(entry);
        continue;
      }
      const pending = entry.posting || entry.value?.status === 'pending';
      const generate = box.querySelector('[data-diagram-command="generate"]');
      if (generate) generate.disabled = !!(locked || pending || entry.uncertain || !ctx.configured || !current(entry));
      const kindSelect = box.querySelector('[data-diagram-kind]');
      if (kindSelect) kindSelect.disabled = !!(locked || pending || entry.uncertain || !current(entry));
      const save = box.querySelector('[data-diagram-command="export"]');
      if (save) save.disabled = !!(locked || entry.exporting || !current(entry));
    }
  }

  function close() {
    for (const entry of entries.values()) clearTimeout(entry.timer);
    entries = new Map();
    owner = '';
  }

  function mount() {
    const ctx = context();
    if (!ctx.job) return;
    if (owner !== ctx.job.id) {
      close();
      owner = ctx.job.id;
    }
    for (const node of root.querySelectorAll('[data-diagram-question]')) {
      const id = node.dataset.diagramQuestion;
      let entry = entries.get(id);
      if (!entry) {
        entry = { id, job: ctx.job.id, generation: ctx.generation, focus: 'all', preferredKind: 'auto' };
        entries.set(id, entry);
      }
      const input = basis(entry);
      if (entry.basis !== input) {
        entry.basis = input;
        entry.value = null;
        entry.error = '';
        entry.focus = 'all';
      }
      show(entry);
      if (entry.open) node.open = true;
    }
    sync();
  }

  function init(settings) {
    options = settings;
    root = document.getElementById('review-view');
    if (bound || !root) return;
    bound = true;
    root.addEventListener('toggle', event => {
      const node = event.target;
      if (!node.matches('[data-diagram-question]')) return;
      const entry = entries.get(node.dataset.diagramQuestion);
      if (!entry) return;
      entry.open = node.open;
      clearTimeout(entry.timer);
      if (node.open) read(entry);
    }, true);
    root.addEventListener('change', event => {
      const select = event.target.closest('[data-diagram-kind]');
      if (!select) return;
      const box = select.closest('[data-diagram-question]');
      const entry = box && entries.get(box.dataset.diagramQuestion);
      if (entry) entry.preferredKind = select.value || 'auto';
    });
    root.addEventListener('click', async event => {
      const button = event.target.closest('[data-diagram-command],[data-diagram-focus]');
      if (!button) return;
      const box = button.closest('[data-diagram-question]');
      const entry = box && entries.get(box.dataset.diagramQuestion);
      if (!entry || !current(entry) || button.disabled) return;
      const ctx = context();
      try {
        if (button.dataset.diagramFocus) {
          const nextFocus = button.dataset.diagramFocus;
          entry.focus = nextFocus !== 'all' && encodeFocus(entry.focus) === nextFocus ? 'all' : nextFocus;
          show(entry);
          return;
        }
        if (button.dataset.diagramCommand === 'read') {
          await read(entry);
          return;
        }
        if (ctx.dirty || ctx.locked) throw new Error('请先保存当前更正，并等待已有保存完成');
        if (button.dataset.diagramCommand === 'export') {
          entry.exporting = true;
          sync();
          try {
            await exportPNG(entry.value.diagram, ctx.job.result.questions.find(q => q.id === entry.id).number, { onBlob: options?.onExportBlob });
          } finally {
            entry.exporting = false;
            sync();
          }
          return;
        }
        if (entry.posting || entry.value?.status === 'pending' || entry.uncertain) return;
        if (!entry.value) {
          await read(entry);
          if (!entry.value) return;
        }
        if (!current(entry) || context().dirty || context().locked) return;
        const input = entry.basis;
        entry.posting = true;
        entry.error = '';
        show(entry);
        try {
          const payload = {
            revision: context().job.revision,
            source_key: entry.value.source_key,
            request_key: entry.value.next_request_key,
          };
          if (entry.preferredKind && entry.preferredKind !== 'auto') {
            payload.preferred_kind = entry.preferredKind;
          }
          const value = await options.api(path(entry), { method: 'POST', body: JSON.stringify(payload), timeout: 210000 });
          if (current(entry) && entry.basis === input) {
            entry.value = value;
            entry.focus = 'all';
          }
        } catch (error) {
          if (current(entry)) {
            entry.uncertain = true;
            entry.error = error.message + '。请先免费查询生成结果，避免重复付费。';
          }
        } finally {
          if (current(entry)) {
            entry.posting = false;
            show(entry);
            if (entry.basis !== input) read(entry);
          }
        }
      } catch (error) {
        options.notify(error.message);
      }
    });
  }

  const api = {
    TOOL_OPTIONS,
    KIND_LABELS,
    init,
    mount,
    sync,
    close,
    figureHTML,
    reportHTML,
    exportPNG,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else window.AutoGradeDiagrams = api;
})();
