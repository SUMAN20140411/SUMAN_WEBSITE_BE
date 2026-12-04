import { timingSafeEqual } from 'node:crypto';
import { isHourlyLimited, recordHourlyHit } from '../../../utils/hourly-rate-limit';
import { message, type Locale } from './messages';
import type { Failure } from './validate';

const MAX_PASSWORD_LENGTH = 200;
const ADMIN_AUTH_ROUTE = 'test-request-admin-auth';

export function testRequestAdminPasswordMatches(provided: string) {
  const expected = (process.env.TEST_REQUEST_ADMIN_PASSWORD ?? '').trim();
  const candidate = provided.trim();
  if (!expected || !candidate || candidate.length > MAX_PASSWORD_LENGTH) return false;

  const left = Buffer.from(candidate);
  const right = Buffer.from(expected);
  if (left.length !== right.length) {
    timingSafeEqual(left, left);
    return false;
  }
  return timingSafeEqual(left, right);
}

export function verifyAdminAccess(ip: string, provided: string, locale: Locale): Failure | null {
  if (isHourlyLimited(ip, ADMIN_AUTH_ROUTE)) {
    return {
      ok: false,
      status: 429,
      message: message(locale, 'rateLimited'),
    };
  }

  if (!testRequestAdminPasswordMatches(provided)) {
    recordHourlyHit(ip, ADMIN_AUTH_ROUTE);
    return {
      ok: false,
      status: 401,
      message: message(locale, 'adminUnauthorized'),
    };
  }

  return null;
}
