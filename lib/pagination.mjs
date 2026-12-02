// Page numbers to fetch after page 1 when an exact total is already known. Used to fan out
// independent database/API page reads concurrently while preserving page order at the caller.
// Run async jobs in stable batches so callers can bound concurrent page reads.
export async function mapInBatches(items, batchSize, mapper) {
  if (!Number.isInteger(batchSize) || batchSize < 1) throw new RangeError('batchSize must be a positive integer');
  const results = [];
  for (let start = 0; start < items.length; start += batchSize) {
    results.push(...await Promise.all(items.slice(start, start + batchSize).map(mapper)));
  }
  return results;
}

export function pagesAfterFirst(totalRows, pageSize, maxRows = Infinity) {
  if (!Number.isFinite(pageSize) || pageSize <= 0) throw new RangeError('pageSize must be positive');
  const parsedTotal = Number(totalRows);
  const total = Math.min(Number.isFinite(parsedTotal) ? Math.max(0, parsedTotal) : 0, maxRows);
  const pageCount = Math.ceil(total / pageSize);
  return Array.from({ length: Math.max(0, pageCount - 1) }, (_, i) => i + 2);
}

// Reads every row of a query in pages. PostgREST returns at most 1000 rows per request (and a plain
// select used to stop there without any error), so the page loop is the only safe way to read a large table.
// fetchPage(from, to) must return { data, error } for the inclusive range [from, to] and must use a stable order.
// maxRows caps the total. truncated is true when the read stopped at the cap while more rows may exist.
export async function readAllPages(fetchPage, { pageSize = 1000, maxRows = Infinity } = {}) {
  const rows = [];
  for (let from = 0; rows.length < maxRows; from += pageSize) {
    const { data, error } = await fetchPage(from, from + pageSize - 1);
    if (error) throw new Error(error.message || String(error));
    const page = data || [];
    rows.push(...page);
    if (page.length < pageSize) return { rows: rows.slice(0, maxRows), truncated: false };
  }
  return { rows: rows.slice(0, maxRows), truncated: true };
}
