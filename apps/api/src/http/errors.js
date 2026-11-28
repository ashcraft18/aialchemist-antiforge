import { CrmError } from '../crm/model.js';

export class HttpError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export const badRequest = (message, details) => new HttpError(400, 'bad_request', message, details);
export const unauthorized = (message = 'Missing or invalid API key. Send it in the x-api-key header.') =>
  new HttpError(401, 'unauthorized', message);
export const forbidden = (message) => new HttpError(403, 'forbidden', message);
export const notFound = (what = 'Resource') => new HttpError(404, 'not_found', `${what} not found`);
export const conflict = (message) => new HttpError(409, 'conflict', message);
export const unavailable = (message) => new HttpError(503, 'unavailable', message);

/** Parses `data` with a zod schema or throws a 400 listing each invalid field. */
export function validate(schema, data) {
  const result = schema.safeParse(data ?? {});
  if (!result.success) {
    throw new HttpError(
      400,
      'validation_error',
      'Request is invalid',
      result.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    );
  }
  return result.data;
}

const CRM_STATUS = {
  permission_denied: 403,
  not_configured: 409,
  invalid_config: 400,
  unsupported: 422,
  not_found: 404,
  auth_failed: 502,
  provider_error: 502,
};

export function errorHandler(logger) {
  // eslint-disable-next-line no-unused-vars
  return (err, req, res, _next) => {
    if (err instanceof HttpError) {
      return res.status(err.status).json({ error: { code: err.code, message: err.message, details: err.details } });
    }
    if (err instanceof CrmError) {
      const status = CRM_STATUS[err.code] ?? 502;
      logger.warn({ code: err.code, provider: err.provider, path: req.path }, 'crm error');
      return res.status(status).json({ error: { code: `crm_${err.code}`, message: err.message } });
    }
    if (err?.type === 'entity.parse.failed') {
      return res.status(400).json({ error: { code: 'invalid_json', message: 'Request body is not valid JSON' } });
    }
    logger.error({ err, path: req.path }, 'unhandled error');
    return res.status(500).json({ error: { code: 'internal', message: 'Something went wrong. Check the API logs.' } });
  };
}
