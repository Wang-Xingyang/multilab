/**
 * Unified HTTP/WS error serialization.
 * Response shape: { error, code, ...details }.
 */
export function errorStatus(err, fallbackStatus = 500) {
  return Number.isInteger(err?.statusCode) ? err.statusCode : fallbackStatus;
}

export function errorPayload(err, { fallbackStatus = 500, fallbackCode = 'internal_error', extra = {} } = {}) {
  const body = {
    error: err?.message || String(err),
    code: err?.code || fallbackCode,
    ...(err?.details && typeof err.details === 'object' ? err.details : {}),
    ...extra,
  };
  return {
    statusCode: errorStatus(err, fallbackStatus),
    body,
  };
}

export function sendError(res, err, opts = {}) {
  const { statusCode, body } = errorPayload(err, opts);
  res.status(statusCode).json(body);
}

export function wsErrorPayload(err, opts = {}) {
  const { body } = errorPayload(err, opts);
  const { error, ...rest } = body;
  return { type: 'error', message: error, ...rest };
}

export function errorHandler(err, req, res, next) {
  if (res.headersSent) return next(err);
  sendError(res, err);
}
