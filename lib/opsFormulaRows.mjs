// Ops Issues N:P are sheet-owned SLA/response formulas. DB -> sheet writes may
// fill these formulas only when appending a genuinely new row, and must copy an
// existing row's formula with its relative row references adjusted. Values and
// formulas in existing rows are never replaced by a sync.
export function opsFormulaRows(rows, sourceRow, targetRow) {
  return rows.slice(13, 16).map((formula) => {
    if (typeof formula !== 'string' || !formula.trim().startsWith('=')) return '';
    return formula.replace(/(\$?[A-Z]{1,3})(\$?)(\d+)/g, (_match, col, absolute, row) => absolute ? `${col}${absolute}${row}` : `${col}${Number(row) - sourceRow + targetRow}`);
  });
}

export function hasOpsFormulaTemplate(rows) {
  return rows.some((row, i) => i > 0 && String(row?.[0] ?? '').trim() && String(row?.[13] ?? '').trim().startsWith('='));
}
