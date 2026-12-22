/** Structured JSON logger shared by the whole backend. */
import pino from 'pino';
import { config } from './config.js';

export const logger = pino({
  level: config.logLevel,
  redact: ['req.headers.authorization', 'password', '*.password', 'token', '*.token'],
});
