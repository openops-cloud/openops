/* eslint-disable @typescript-eslint/no-explicit-any */

import { ApplicationError } from '@openops/shared';
import { system } from '../system';
import { SharedSystemProp } from '../system/system-prop';

export const maxFieldLength = 2048;

const REDACTED = '[REDACTED]';

const SENSITIVE_PATTERNS = [
  'password',
  'token',
  'secret',
  'authorization',
  'apikey',
  'privatekey',
  'cookie',
  'session',
  'passphrase',
];

const SENSITIVE_FIELD_PATTERNS = SENSITIVE_PATTERNS.map(
  (pattern) =>
    new RegExp(String.raw`"[^"]*${pattern}[^"]*"\s*:\s*"[^"]*"`, 'gi'),
);

const URL_ENCODED_SENSITIVE_PATTERNS = SENSITIVE_PATTERNS.map(
  (pattern) =>
    new RegExp(String.raw`([&?]|^)([^&=]*${pattern}[^&=]*)=([^&]*)`, 'gi'),
);

const shouldRedactLogs = (): boolean => {
  return system.getBoolean(SharedSystemProp.LOG_REDACTION) ?? true;
};

const isSensitiveField = (key: string): boolean => {
  if (!shouldRedactLogs()) {
    return false;
  }
  const lowerKey = key.toLowerCase();
  return SENSITIVE_PATTERNS.some((pattern) => lowerKey.includes(pattern));
};

// Checked by flag rather than with axios.isAxiosError so this package does not depend on axios.
const isAxiosError = (value: any): boolean => value?.isAxiosError === true;

/**
 * Keeps what helps debug a failed HTTP call. The full error also carries the request body
 * (as a serialised string the redaction patterns cannot see into), the raw request headers
 * and the socket, so none of those are kept.
 */
const summarizeAxiosError = (error: any): Record<string, unknown> => ({
  code: error.code,
  method: error.config?.method,
  baseURL: error.config?.baseURL,
  url: error.config?.url,
  status: error.response?.status,
  statusText: error.response?.statusText,
  responseData: error.response?.data,
});

/**
 * Plain values set on the error itself: its message and name when it is nested in another
 * object, and the requestId and flowRunId that enrichEvent adds. The isAxiosError flag is left
 * out so redactSensitiveFields does not summarise the result again.
 */
const scalarFields = (
  fields: Record<string, unknown>,
): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(fields).filter(
      ([key, value]) =>
        key !== 'isAxiosError' && (value === null || typeof value !== 'object'),
    ),
  );

const redactSensitiveFields = (obj: any, visited = new WeakSet()): any => {
  try {
    if (obj === null || obj === undefined || typeof obj !== 'object') {
      return obj;
    }

    if (isAxiosError(obj)) {
      return redactSensitiveFields(
        { ...scalarFields(obj), ...summarizeAxiosError(obj) },
        visited,
      );
    }

    if (visited.has(obj)) {
      return '[Circular]';
    }

    visited.add(obj);

    if (Array.isArray(obj)) {
      return obj.map((item) => redactSensitiveFields(item, visited));
    }

    const redacted: any = {};
    for (const key in obj) {
      // Copying a function off a native object (e.g. URL.prototype.toJSON)
      // detaches it from its receiver and makes JSON.stringify throw.
      if (typeof obj[key] === 'function') {
        continue;
      }

      if (isSensitiveField(key)) {
        redacted[key] = REDACTED;
      } else if (typeof obj[key] === 'object' && obj[key] !== null) {
        redacted[key] = redactSensitiveFields(obj[key], visited);
      } else {
        redacted[key] = obj[key];
      }
    }
    return redacted;
  } catch (error) {
    return `[Error redacting object: ${error}]`;
  }
};

const redactSensitiveDataInString = (
  value: string | undefined,
): string | undefined => {
  if (!value || !shouldRedactLogs()) {
    return value;
  }
  let result = value;
  SENSITIVE_FIELD_PATTERNS.forEach((pattern) => {
    result = result.replace(pattern, (match) => {
      const colonIndex = match.indexOf(':');
      const keyPart = match.substring(0, colonIndex);
      return `${keyPart}:"${REDACTED}"`;
    });
  });
  URL_ENCODED_SENSITIVE_PATTERNS.forEach((pattern) => {
    result = result.replace(pattern, (_match, prefix, key) => {
      return `${prefix}${key}=${REDACTED}`;
    });
  });
  return result;
};

export const truncate = (
  value: string | undefined,
  maxLength: number = maxFieldLength,
): string | undefined => {
  return value && value.length > maxLength
    ? `${value.substring(0, maxLength - 3)}...`
    : value;
};

export const cleanLogEvent = (logEvent: any): any => {
  if (logEvent.message) {
    logEvent.message = redactSensitiveDataInString(truncate(logEvent.message));
  }

  if (!logEvent.event) {
    return logEvent;
  }

  const eventData: any = {};

  if (logEvent.event instanceof Error) {
    logEvent.event = { error: logEvent.event };
  }

  for (const key in logEvent.event) {
    const value = logEvent.event[key];
    if (value === null || value === undefined) {
      continue;
    }

    if (isSensitiveField(key)) {
      eventData[key] = REDACTED;
    } else if (key === 'res' && value?.raw) {
      extractRequestFields(value, eventData, logEvent);
    } else if (value instanceof Error) {
      extractErrorFields(key, value, eventData, logEvent);
    } else if (typeof value === 'number') {
      eventData[key] = Math.round(value * 100) / 100;
    } else if (typeof value === 'object') {
      eventData[key] = stringify(redactSensitiveFields(value));
    } else if (typeof value === 'string') {
      eventData[key] = redactSensitiveDataInString(truncate(value));
    } else {
      eventData[key] = truncate(value);
    }
  }

  logEvent.event = eventData;
  return logEvent;
};

function extractRequestFields(value: any, eventData: any, logEvent: any): void {
  const rawResponse = value.raw;
  eventData.requestMethod = rawResponse.req.method;
  eventData.requestPath = truncate(rawResponse.req.url);
  eventData.statusCode = rawResponse.statusCode;
  const responseTime = parseFloat(logEvent.event.responseTime);

  if (!isNaN(responseTime)) {
    eventData.responseTime = responseTime.toFixed();
  }

  logEvent['message'] = `Request completed [${eventData.requestMethod} ${
    eventData.requestPath
  } ${eventData.statusCode} ${eventData.responseTime ?? 0}ms]`;
  logEvent['level'] = 'debug';
}

function extractErrorFields(
  key: string,
  value: Error | ApplicationError,
  eventData: any,
  logEvent: any,
): void {
  const errorKey = key === 'err' ? 'error' : key;
  const { stack, message, name, ...context } = value;
  eventData[errorKey + 'Stack'] = redactSensitiveDataInString(truncate(stack));
  if (message) {
    eventData[errorKey + 'Message'] = redactSensitiveDataInString(
      truncate(message),
    );
    if (!logEvent.message) {
      logEvent.message = redactSensitiveDataInString(truncate(message));
    }
  }
  eventData[errorKey + 'Name'] = truncate(name);
  if (value instanceof ApplicationError) {
    eventData[errorKey + 'Code'] = truncate(value.error.code);
    eventData[errorKey + 'Params'] = redactSensitiveDataInString(
      stringify(redactSensitiveFields(value.error.params)),
    );
  } else if (context && Object.keys(context).length) {
    const safeContext = isAxiosError(value)
      ? { ...scalarFields(context), ...summarizeAxiosError(value) }
      : context;
    eventData[errorKey + 'Context'] = redactSensitiveDataInString(
      stringify(redactSensitiveFields(safeContext)),
    );
  }
}

function stringify(value: any): string | undefined {
  try {
    return truncate(JSON.stringify(value));
  } catch (error) {
    return `Logger error - could not stringify object. ${error}`;
  }
}
