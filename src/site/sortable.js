// SPDX-FileCopyrightText: 2019-present Kyle A. Pearson and contributors
// SPDX-License-Identifier: MIT AND LicenseRef-ESL-Attribution
// SPDX-FileComment: Required citation: Pearson, Palafox & Griffith 2018, https://doi.org/10.1093/mnras/stx2761
// SPDX-FileComment: Required citation: Pearson 2019, https://doi.org/10.3847/1538-3881/ab4e1c
// SPDX-FileComment: Required citation: Pearson et al. 2022, https://doi.org/10.3847/1538-3881/ac8dee
// Tables sorted by clicking a column's title: every <table class="sortable"> under a root. Each header becomes a
// button (keyboard and touch), aria-sort tells screen readers the order; a second click reverses it. A cell's sort
// value is its data-sort attribute, else its text read as a number when it starts with one, else the text. Rows of
// class "night" (group headings) or a <tbody> that has them are left alone: group a table by tbody instead.
const numberOf = (s) => { const m = /^[\s±+−-]*([−-]?\d[\d,]*\.?\d*(?:e[+-]?\d+)?)/i.exec(s.replace(/−/g, '-')); return m ? parseFloat(m[1].replace(/,/g, '')) : NaN; };
const valueOf = (td) => { if (!td) return ''; const d = td.dataset.sort; if (d !== undefined) return Number.isFinite(+d) && d !== '' ? +d : d; const t = td.textContent.trim(), n = numberOf(t); return Number.isFinite(n) ? n : t.toLowerCase(); };

/** Sort a table's body rows by column col, dir 1 (ascending) or −1. Rows without a value go last. */
export function sortTable(table, col, dir) {
  for (const tb of table.tBodies) {
    const rows = [...tb.rows];
    rows.sort((a, b) => {
      const x = valueOf(a.cells[col]), y = valueOf(b.cells[col]), ex = x === '' || x === '—', ey = y === '' || y === '—';
      if (ex || ey) return ex - ey;
      return (typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), undefined, { numeric: true })) * dir;
    });
    tb.append(...rows);
  }
  [...table.tHead.rows[0].cells].forEach((th, i) => {
    th.setAttribute('aria-sort', i === col ? (dir > 0 ? 'ascending' : 'descending') : 'none');
    const b = th.querySelector('button.th-sort'); if (b) b.dataset.dir = i === col ? (dir > 0 ? '▲' : '▼') : '';
  });
  table.dataset.sortCol = col; table.dataset.sortDir = dir;
}

/** Make the sortable tables under root clickable. A table's initial order may be named by data-sort-col / data-sort-dir. */
export function makeSortable(root = document) {
  for (const table of root.querySelectorAll('table.sortable')) {
    if (table.dataset.wired || !table.tHead) continue;
    table.dataset.wired = '1';
    [...table.tHead.rows[0].cells].forEach((th, i) => {
      if (th.classList.contains('nosort')) return;
      const b = document.createElement('button'); b.type = 'button'; b.className = 'th-sort'; b.title = 'Sort by this column';
      b.append(...th.childNodes); th.append(b);
      th.setAttribute('aria-sort', 'none');
      b.addEventListener('click', () => {
        const same = +table.dataset.sortCol === i, dir = same ? -(+table.dataset.sortDir || 1) : (th.classList.contains('n') ? -1 : 1);
        sortTable(table, i, dir);
      });
    });
    if (table.dataset.sortCol !== undefined) sortTable(table, +table.dataset.sortCol, +table.dataset.sortDir || 1);
  }
}
