import pino from 'pino';

// Anything that can carry a secret or customer credential is removed before a log line is written.
export const REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers["x-api-key"]',
  'req.headers["x-hook-secret"]',
  'req.headers.cookie',
  '*.apiKey',
  '*.api_key',
  '*.accessToken',
  '*.access_token',
  '*.clientSecret',
  '*.client_secret',
  '*.password',
  '*.token',
  '*.credentials',
  '*.key',
];

export function createLogger({ level = 'info', destination } = {}) {
  return pino({ level, redact: { paths: REDACT_PATHS, censor: '[redacted]' } }, destination);
}
