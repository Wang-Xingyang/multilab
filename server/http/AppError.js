/**
 * Unified application error with stable code and HTTP status.
 * `message` is a diagnostic fallback; clients localize by `code`.
 */
export class AppError extends Error {
  constructor(code, message, { statusCode = 500, ...details } = {}) {
    super(message || code);
    this.name = 'AppError';
    this.code = code;
    this.statusCode = statusCode;
    if (Object.keys(details).length) this.details = details;
  }
}

export function appError(code, message, statusCode = 500, details = {}) {
  return new AppError(code, message, { statusCode, ...details });
}
