import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { gzipSync } from 'node:zlib';

const ROOT = path.resolve('.next/static/chunks');
const KiB = 1024;
// Raised from 1600 to 1620 KiB for the Ops-KAM table, date filter and office-hour SLAs (PR #125),
// then to 1640 KiB for the Hub report drill-down (main was 1613.1 KiB; the drill-down adds about 8 KiB).
const TOTAL_RAW_LIMIT = Number(process.env.BUNDLE_RAW_LIMIT_KIB || 1640) * KiB;
const TOTAL_GZIP_LIMIT = Number(process.env.BUNDLE_GZIP_LIMIT_KIB || 500) * KiB;
const CHUNK_RAW_LIMIT = Number(process.env.BUNDLE_CHUNK_LIMIT_KIB || 300) * KiB;

async function jsFiles(dir) {
  const files = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...await jsFiles(full));
    else if (entry.isFile() && entry.name.endsWith('.js')) files.push(full);
  }
  return files;
}

try {
  if (!(await stat(ROOT)).isDirectory()) throw new Error(`Missing ${ROOT}; run the production build first.`);
  const files = await jsFiles(ROOT);
  if (!files.length) throw new Error(`No JavaScript chunks found in ${ROOT}.`);
  let raw = 0;
  let gzip = 0;
  let largest = { file: '', bytes: 0 };
  for (const file of files) {
    const bytes = await readFile(file);
    raw += bytes.length;
    gzip += gzipSync(bytes, { level: 9 }).length;
    if (bytes.length > largest.bytes) largest = { file: path.relative(ROOT, file), bytes: bytes.length };
  }
  const fmt = (bytes) => `${(bytes / KiB).toFixed(1)} KiB`;
  console.log(`Client JS: ${fmt(raw)} raw / ${fmt(gzip)} gzip across ${files.length} chunks; largest ${largest.file} (${fmt(largest.bytes)}).`);
  const failures = [];
  if (raw > TOTAL_RAW_LIMIT) failures.push(`raw total ${fmt(raw)} exceeds ${fmt(TOTAL_RAW_LIMIT)}`);
  if (gzip > TOTAL_GZIP_LIMIT) failures.push(`gzip total ${fmt(gzip)} exceeds ${fmt(TOTAL_GZIP_LIMIT)}`);
  if (largest.bytes > CHUNK_RAW_LIMIT) failures.push(`largest chunk ${fmt(largest.bytes)} exceeds ${fmt(CHUNK_RAW_LIMIT)}`);
  if (failures.length) throw new Error(`Bundle budget failed: ${failures.join('; ')}.`);
  console.log('Bundle budget passed.');
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
