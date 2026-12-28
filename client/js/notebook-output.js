import { t } from './messages.js';
import {
  MAX_NOTEBOOK_OUTPUT_BYTES,
  MAX_NOTEBOOK_TOTAL_OUTPUT_BYTES,
  MAX_NOTEBOOK_IMAGE_BYTES,
} from '../../shared/notebook.js';

const OUTPUT_PURIFY_CONFIG = {
  ALLOWED_TAGS: [
    'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
    'p', 'br', 'hr', 'blockquote',
    'ul', 'ol', 'li',
    'pre', 'code',
    'em', 'strong', 'b', 'i', 'del', 'ins', 'sub', 'sup',
    'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'caption', 'colgroup', 'col',
    'span', 'div', 'img', 'details', 'summary',
  ],
  ALLOWED_ATTR: ['class', 'title', 'colspan', 'rowspan', 'align', 'valign', 'width', 'height', 'alt', 'src'],
  ALLOWED_URI_REGEXP: /^data:image\/(?:png|jpe?g|gif|webp);base64,[a-z0-9+/=\s]+$/i,
  ALLOW_DATA_ATTR: false,
  FORBID_TAGS: [
    'script', 'style', 'iframe', 'object', 'embed', 'form', 'input',
    'textarea', 'button', 'link', 'meta', 'base', 'svg', 'math',
    'video', 'audio', 'source', 'canvas',
  ],
  FORBID_ATTR: ['style'],
};

const RICH_IMAGE_MIMES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];

const TEXT_ENCODER = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;
const TEXT_DECODER = typeof TextDecoder !== 'undefined' ? new TextDecoder() : null;

function byteLength(value) {
  const text = String(value ?? '');
  if (TEXT_ENCODER) return TEXT_ENCODER.encode(text).length;
  return text.length * 2;
}

export function stripAnsi(value) {
  return String(value ?? '').replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '');
}

function joinText(value) {
  if (Array.isArray(value)) return value.map(item => String(item ?? '')).join('');
  return typeof value === 'string' ? value : '';
}

function truncateToBudget(text, budget) {
  const raw = String(text ?? '');
  const max = Math.min(MAX_NOTEBOOK_OUTPUT_BYTES, budget.remaining);
  if (max <= 0) return { text: '', truncated: false, omitted: true };
  if (TEXT_ENCODER && TEXT_DECODER) {
    const encoded = TEXT_ENCODER.encode(raw);
    if (encoded.length <= max) {
      budget.remaining -= encoded.length;
      return { text: raw, truncated: false, omitted: false };
    }
    let end = Math.min(encoded.length, max);
    while (end > 0 && (encoded[end] & 0xC0) === 0x80) end -= 1;
    const kept = TEXT_DECODER.decode(encoded.subarray(0, end));
    budget.remaining -= end;
    return { text: kept, truncated: true, omitted: false };
  }
  if (raw.length * 2 <= max) {
    budget.remaining -= raw.length * 2;
    return { text: raw, truncated: false, omitted: false };
  }
  let low = 0;
  let high = raw.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (raw.slice(0, mid).length * 2 <= max) low = mid;
    else high = mid - 1;
  }
  const kept = raw.slice(0, low);
  budget.remaining -= kept.length * 2;
  return { text: kept, truncated: true, omitted: false };
}

export function createOutputBudget() {
  return { remaining: MAX_NOTEBOOK_TOTAL_OUTPUT_BYTES };
}

export function outputNotice(text) {
  const notice = document.createElement('div');
  notice.className = 'nb-output-notice';
  notice.textContent = text;
  return notice;
}

function wrapOutput(node) {
  const row = document.createElement('div');
  row.className = 'nb-output';
  if (node) row.appendChild(node);
  return row;
}

function sanitizeOutputHtml(html) {
  if (typeof DOMPurify === 'undefined') return '';
  const clean = DOMPurify.sanitize(String(html || ''), OUTPUT_PURIFY_CONFIG);
  const template = document.createElement('template');
  template.innerHTML = clean;
  template.content.querySelectorAll('img').forEach(img => {
    const src = img.getAttribute('src') || '';
    if (!/^data:image\/(?:png|jpe?g|gif|webp);base64,[a-z0-9+/=\s]+$/i.test(src)) {
      img.remove();
      return;
    }
    if (!img.getAttribute('alt')) img.setAttribute('alt', '');
  });
  return template.innerHTML;
}

function renderImageOutput(data, budget, ctx) {
  const svg = joinText(data['image/svg+xml']);
  if (svg) {
    const result = truncateToBudget(svg, budget);
    if (result.omitted) return wrapOutput(outputNotice(t('notebook.outputOmitted')));
    if (result.truncated) return wrapOutput(outputNotice(t('notebook.outputOmitted')));
    const img = document.createElement('img');
    img.className = 'nb-output-image';
    img.alt = ctx.alt;
    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(result.text)}`;
    return wrapOutput(img);
  }
  for (const mime of RICH_IMAGE_MIMES) {
    if (!data[mime]) continue;
    const encoded = joinText(data[mime]).replace(/\s+/g, '');
    if (!encoded || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) return null;
    const bytes = Math.floor((encoded.length * 3) / 4);
    if (bytes > MAX_NOTEBOOK_IMAGE_BYTES || bytes > budget.remaining) {
      return wrapOutput(outputNotice(t('notebook.outputOmitted')));
    }
    budget.remaining -= bytes;
    const img = document.createElement('img');
    img.className = 'nb-output-image';
    img.alt = ctx.alt;
    img.src = `data:${mime};base64,${encoded}`;
    return wrapOutput(img);
  }
  return null;
}

function renderPlainOutput(source, budget) {
  const result = truncateToBudget(stripAnsi(joinText(source)), budget);
  if (result.omitted && !result.text) return wrapOutput(outputNotice(t('notebook.outputOmitted')));
  const pre = document.createElement('pre');
  pre.className = 'nb-output-stream';
  pre.textContent = result.text;
  const row = wrapOutput(pre);
  if (result.truncated) row.appendChild(outputNotice(t('notebook.outputTruncated')));
  return row;
}

function renderRichOutput(data, budget, ctx) {
  const image = renderImageOutput(data, budget, ctx);
  if (image) return image;
  const html = joinText(data['text/html']);
  if (html) {
    const rawBytes = byteLength(html);
    if (rawBytes > MAX_NOTEBOOK_OUTPUT_BYTES || rawBytes > budget.remaining) {
      if (data['text/plain'] != null) return renderPlainOutput(data['text/plain'], budget);
      return wrapOutput(outputNotice(t('notebook.outputOmitted')));
    }
    const safe = sanitizeOutputHtml(html);
    if (safe) {
      budget.remaining -= rawBytes;
      const div = document.createElement('div');
      div.className = 'nb-output-html';
      div.innerHTML = safe;
      return wrapOutput(div);
    }
  }
  if (data['text/plain'] != null) return renderPlainOutput(data['text/plain'], budget);
  const types = Object.keys(data || {}).join(', ');
  return wrapOutput(outputNotice(t('notebook.outputUnsupported', { types })));
}

function withOutputTruncationNotice(row, output) {
  if (!row) return row;
  if (output?.metadata?.multilab_truncated && !row.querySelector('.nb-output-notice')) {
    row.appendChild(outputNotice(t('notebook.outputTruncated')));
  }
  return row;
}

export function renderSingleOutput(output, budget, ctx) {
  if (!output || typeof output !== 'object') return null;
  const type = output.output_type;
  if (type === 'stream') {
    const result = truncateToBudget(stripAnsi(joinText(output.text)), budget);
    if (result.omitted && !result.text) {
      return wrapOutput(outputNotice(t('notebook.outputOmitted')));
    }
    const pre = document.createElement('pre');
    pre.className = `nb-output-stream${output.name === 'stderr' ? ' nb-output-stderr' : ''}`;
    pre.textContent = result.text;
    const row = wrapOutput(pre);
    if (result.truncated) row.appendChild(outputNotice(t('notebook.outputTruncated')));
    return withOutputTruncationNotice(row, output);
  }
  if (type === 'execute_result' || type === 'display_data') {
    const data = output.data && typeof output.data === 'object' ? output.data : {};
    return withOutputTruncationNotice(renderRichOutput(data, budget, ctx), output);
  }
  if (type === 'error') {
    const trace = Array.isArray(output.traceback)
      ? output.traceback.join('\n')
      : '';
    const fallback = `${output.ename || 'Error'}: ${output.evalue || ''}`.trim();
    const result = truncateToBudget(stripAnsi(trace || fallback), budget);
    if (result.omitted && !result.text) {
      return wrapOutput(outputNotice(t('notebook.outputOmitted')));
    }
    const pre = document.createElement('pre');
    pre.className = 'nb-output-error';
    pre.textContent = result.text;
    const row = wrapOutput(pre);
    if (result.truncated) row.appendChild(outputNotice(t('notebook.outputTruncated')));
    return withOutputTruncationNotice(row, output);
  }
  return wrapOutput(outputNotice(t('notebook.outputUnsupported', { types: String(type || 'unknown') })));
}

export function renderOutputs(outputs, ctx) {
  if (!Array.isArray(outputs) || !outputs.length) return null;
  const host = document.createElement('div');
  host.className = 'nb-outputs';
  for (const output of outputs) {
    const row = renderSingleOutput(output, ctx.budget, ctx);
    if (row) host.appendChild(row);
  }
  return host.childNodes.length ? host : null;
}
