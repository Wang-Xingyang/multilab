import {
  MAX_NOTEBOOK_OUTPUT_BYTES,
  MAX_NOTEBOOK_TOTAL_OUTPUT_BYTES,
  MAX_NOTEBOOK_IMAGE_BYTES,
} from '../../shared/notebook.js';

const RICH_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);

export const NOTEBOOK_OUTPUT_LIMITS = Object.freeze({
  outputBytes: MAX_NOTEBOOK_OUTPUT_BYTES,
  totalBytes: MAX_NOTEBOOK_TOTAL_OUTPUT_BYTES,
  imageBytes: MAX_NOTEBOOK_IMAGE_BYTES,
});

function byteLength(value) {
  return Buffer.byteLength(String(value ?? ''), 'utf8');
}

function textValue(value) {
  if (Array.isArray(value)) return value.map(item => String(item ?? '')).join('');
  if (value === null || value === undefined) return '';
  return String(value);
}

function truncateText(value, maxBytes) {
  const text = String(value ?? '');
  const max = Math.max(0, Number(maxBytes) || 0);
  if (byteLength(text) <= max) return { text, truncated: false };
  if (max <= 0) return { text: '', truncated: true };
  const buffer = Buffer.from(text, 'utf8');
  let end = Math.min(buffer.length, max);
  while (end > 0 && (buffer[end] & 0xC0) === 0x80) end -= 1;
  return { text: buffer.subarray(0, end).toString('utf8'), truncated: true };
}

function imageBytes(encoded) {
  const clean = String(encoded || '').replace(/\s+/g, '');
  if (!clean) return 0;
  return Math.floor((clean.length * 3) / 4);
}

function markTruncated(output) {
  if (!output.metadata || typeof output.metadata !== 'object') output.metadata = {};
  output.metadata.multilab_truncated = true;
}

/**
 * Defense-in-depth normalization for execution outputs. The Python bridge
 * already applies the same caps; this keeps persisted outputs bounded and
 * standard-shaped even if a bridge/driver changes.
 */
export function sanitizeNotebookOutputs(outputs, limits = {}) {
  const perOutput = Math.max(1, Number(limits.outputBytes) || NOTEBOOK_OUTPUT_LIMITS.outputBytes);
  const total = Math.max(1, Number(limits.totalBytes) || NOTEBOOK_OUTPUT_LIMITS.totalBytes);
  const perImage = Math.max(1, Number(limits.imageBytes) || NOTEBOOK_OUTPUT_LIMITS.imageBytes);
  let remaining = total;
  const result = [];
  const source = Array.isArray(outputs) ? outputs : [];
  for (const raw of source) {
    if (!raw || typeof raw !== 'object') continue;
    const type = raw.output_type;
    if (type === 'stream') {
      const name = raw.name === 'stderr' ? 'stderr' : 'stdout';
      let text = textValue(raw.text);
      let truncated = Boolean(raw.metadata?.multilab_truncated);
      const allowed = Math.min(perOutput, remaining);
      if (byteLength(text) > allowed) {
        const cut = truncateText(text, allowed);
        text = cut.text;
        truncated = true;
      }
      if (!text && !truncated) continue;
      const output = {
        output_type: 'stream',
        name,
        text,
        metadata: { ...(raw.metadata && typeof raw.metadata === 'object' ? raw.metadata : {}) },
      };
      if (truncated) markTruncated(output);
      remaining = Math.max(0, remaining - byteLength(text));
      result.push(output);
      continue;
    }
    if (type === 'execute_result' || type === 'display_data') {
      const data = {};
      let truncated = Boolean(raw.metadata?.multilab_truncated);
      const sourceData = raw.data && typeof raw.data === 'object' ? raw.data : {};
      for (const [mime, value] of Object.entries(sourceData)) {
        if (RICH_IMAGE_MIMES.has(mime)) {
          const encoded = textValue(value).replace(/\s+/g, '');
          const bytes = imageBytes(encoded);
          if (!encoded || bytes > perImage || bytes > remaining) {
            truncated = true;
            continue;
          }
          data[mime] = encoded;
          remaining = Math.max(0, remaining - bytes);
          continue;
        }
        const text = textValue(value);
        const allowed = Math.min(perOutput, remaining);
        const bytes = byteLength(text);
        if (bytes > allowed) {
          truncated = true;
          if (mime === 'text/plain' && allowed > 0) {
            const cut = truncateText(text, allowed);
            data[mime] = cut.text;
            remaining = Math.max(0, remaining - byteLength(cut.text));
          }
          continue;
        }
        data[mime] = Array.isArray(value) ? value.map(item => String(item ?? '')) : value;
        remaining = Math.max(0, remaining - bytes);
      }
      if (!Object.keys(data).length) continue;
      const output = {
        output_type: type,
        data,
        metadata: { ...(raw.metadata && typeof raw.metadata === 'object' ? raw.metadata : {}) },
      };
      if (type === 'execute_result') {
        output.execution_count = Number.isInteger(raw.execution_count) ? raw.execution_count : null;
      }
      if (truncated) markTruncated(output);
      result.push(output);
      continue;
    }
    if (type === 'error') {
      const ename = String(raw.ename || 'Error');
      const evalue = String(raw.evalue || '');
      let traceback = Array.isArray(raw.traceback)
        ? raw.traceback.map(line => String(line ?? ''))
        : (raw.traceback ? [String(raw.traceback)] : []);
      let truncated = Boolean(raw.metadata?.multilab_truncated);
      const joined = traceback.join('\n');
      const allowed = Math.min(perOutput, remaining);
      if (byteLength(joined) > allowed) {
        const cut = truncateText(joined, allowed);
        traceback = cut.text ? cut.text.split('\n') : [];
        truncated = true;
      }
      const output = {
        output_type: 'error',
        ename,
        evalue,
        traceback,
        metadata: { ...(raw.metadata && typeof raw.metadata === 'object' ? raw.metadata : {}) },
      };
      if (truncated) markTruncated(output);
      remaining = Math.max(0, remaining - byteLength(traceback.join('\n')));
      result.push(output);
    }
  }
  return result;
}
