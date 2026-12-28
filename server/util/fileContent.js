import { TextDecoder } from 'util';

/**
 * File-content boundary helpers.
 *
 * Runtime providers, host saves, packages, and archives carry raw bytes
 * (`Buffer`/`Uint8Array`). Only the presentation helpers in this module
 * decide whether those bytes are UTF-8 text or binary and shape file objects
 * for JSON/HTTP clients.
 */

const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true });
const CONTROL_ALLOWLIST = new Set([0x08, 0x09, 0x0a, 0x0c, 0x0d, 0x1b]);

export function toFileBytes(content, encoding = null) {
  if (Buffer.isBuffer(content)) return content;
  if (content instanceof Uint8Array) {
    return Buffer.from(content.buffer, content.byteOffset, content.byteLength);
  }
  if (content === undefined || content === null) return Buffer.alloc(0);
  if (typeof content === 'string') {
    return encoding === 'base64'
      ? Buffer.from(content, 'base64')
      : Buffer.from(content, 'utf8');
  }
  return Buffer.from(String(content), 'utf8');
}

export function isBinaryBuffer(buffer) {
  const bytes = toFileBytes(buffer);
  if (bytes.length === 0) return false;
  if (bytes.indexOf(0) !== -1) return true;
  try {
    UTF8_DECODER.decode(bytes);
  } catch {
    return true;
  }
  let control = 0;
  for (const byte of bytes) {
    if (byte < 0x20 && !CONTROL_ALLOWLIST.has(byte)) control += 1;
  }
  return control > 0 && control * 10 > bytes.length;
}

export function fileBytes(file) {
  return toFileBytes(file?.content, file?.encoding || null);
}

export function isBinaryFile(file) {
  return isBinaryBuffer(fileBytes(file));
}

export function presentFileForClient(file) {
  if (!file || file.type === 'dir') return { name: file?.name, type: 'dir' };
  const bytes = fileBytes(file);
  const base = { name: file.name, type: 'file' };
  if (file.language) base.language = file.language;
  if (file.version) base.version = file.version;
  if (isBinaryBuffer(bytes)) {
    return {
      ...base,
      binary: true,
      encoding: 'base64',
      content: bytes.toString('base64'),
      size: bytes.length,
    };
  }
  return {
    ...base,
    content: bytes.toString('utf8'),
  };
}

export function presentFilesForClient(files) {
  return (files || []).map(presentFileForClient);
}

/** Content-related fields only, used by read/check/conflict payloads. */
export function presentFileContent(file) {
  const presented = presentFileForClient(file);
  if (presented.binary) {
    return {
      binary: true,
      encoding: presented.encoding,
      content: presented.content,
      size: presented.size,
    };
  }
  return { content: presented.content ?? '' };
}

export function presentTutorialForClient(tutorial) {
  if (!tutorial || !Array.isArray(tutorial.steps)) return tutorial;
  return {
    ...tutorial,
    steps: tutorial.steps.map(step => ({
      ...step,
      ...(Array.isArray(step.files) ? { files: presentFilesForClient(step.files) } : {}),
      ...(Array.isArray(step.solution_files)
        ? { solution_files: presentFilesForClient(step.solution_files) }
        : {}),
    })),
  };
}
