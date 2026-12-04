/**
 * test-request controller
 */

import fs from 'node:fs';
import { Readable } from 'node:stream';
import { factories } from '@strapi/strapi';
import { buildContentDisposition, cleanupTempFiles } from '../domain/files';
import { localeOf, message } from '../domain/messages';
import type { Failure } from '../domain/validate';
import type { DownloadPayload } from '../services/test-request';

const UID = 'api::test-request.test-request';
const ADMIN_HEADER = 'x-test-request-admin-password';

type ServiceResult<T> = { ok: true; value: T } | Failure;

type TestRequestService = {
  rateLimit: (ip: string, route: 'intake' | 'status', locale: unknown) => string | null;
  intake: (
    body: unknown,
    files?: Record<string, unknown>
  ) => Promise<{ ok: true; receiptNo: string } | Failure>;
  status: (body: unknown) => Promise<ServiceResult<Record<string, unknown>>>;
  statusDownloadFile: (
    body: unknown,
    fileId: unknown
  ) => Promise<ServiceResult<DownloadPayload>>;
  adminList: (
    ip: string,
    password: string,
    query: Record<string, unknown>
  ) => Promise<ServiceResult<Record<string, unknown>>>;
  adminDetail: (
    ip: string,
    password: string,
    documentId: string,
    locale?: unknown
  ) => Promise<ServiceResult<Record<string, unknown>>>;
  adminUpdate: (
    ip: string,
    password: string,
    documentId: string,
    body: unknown
  ) => Promise<ServiceResult<Record<string, unknown>>>;
  adminUploadResults: (
    ip: string,
    password: string,
    documentId: string,
    body: unknown,
    files?: Record<string, unknown>
  ) => Promise<ServiceResult<Record<string, unknown>>>;
  adminDeleteResultFile: (
    ip: string,
    password: string,
    documentId: string,
    fileId: unknown,
    locale?: unknown
  ) => Promise<ServiceResult<Record<string, unknown>>>;
  adminResetPassword: (
    ip: string,
    password: string,
    documentId: string,
    locale?: unknown
  ) => Promise<ServiceResult<Record<string, unknown>>>;
  adminDownloadFile: (
    ip: string,
    password: string,
    documentId: string,
    fileId: unknown,
    locale?: unknown
  ) => Promise<ServiceResult<DownloadPayload>>;
};

export default factories.createCoreController(UID, ({ strapi }) => ({
  async intake(ctx) {
    const rawFiles = ctx.request.files as Record<string, unknown> | undefined;
    try {
      let payload: unknown = ctx.request.body;
      const bodyRecord = asRecord(ctx.request.body);
      if (typeof bodyRecord.data === 'string') {
        try {
          payload = JSON.parse(bodyRecord.data);
        } catch {
          ctx.status = 400;
          ctx.body = { message: message(localeOf(bodyRecord.locale), 'rejected') };
          return;
        }
      }

      const service = strapi.service(UID) as TestRequestService;
      const locale = asRecord(payload).locale ?? bodyRecord.locale;
      const limited = service.rateLimit(ctx.ip, 'intake', locale);
      if (limited) {
        ctx.status = 429;
        ctx.body = { message: limited };
        return;
      }

      const result = await service.intake(payload, rawFiles);
      if (!result.ok) {
        const failure = result as Failure;
        ctx.status = failure.status;
        ctx.body = { message: failure.message };
        return;
      }

      ctx.status = 201;
      ctx.body = { receiptNo: result.receiptNo };
    } finally {
      await cleanupTempFiles(rawFiles);
    }
  },

  async status(ctx) {
    const service = strapi.service(UID) as TestRequestService;
    const limited = service.rateLimit(ctx.ip, 'status', ctx.request.body?.locale);
    if (limited) {
      ctx.status = 429;
      ctx.body = { message: limited };
      return;
    }

    const result = await service.status(ctx.request.body);
    if (!result.ok) {
      const failure = result as Failure;
      ctx.status = failure.status;
      ctx.body = { message: failure.message };
      return;
    }

    ctx.status = 200;
    ctx.body = result.value;
  },

  async statusDownloadFile(ctx) {
    const service = strapi.service(UID) as TestRequestService;
    const limited = service.rateLimit(ctx.ip, 'status', ctx.request.body?.locale);
    if (limited) {
      ctx.status = 429;
      ctx.body = { message: limited };
      return;
    }

    const result = await service.statusDownloadFile(ctx.request.body, ctx.params.fileId);
    if (!result.ok) {
      const failure = result as Failure;
      ctx.status = failure.status;
      ctx.body = { message: failure.message };
      return;
    }

    await streamDownload(ctx, result.value, localeOf(ctx.request.body?.locale));
  },

  async adminList(ctx) {
    const service = strapi.service(UID) as TestRequestService;
    const result = await service.adminList(
      ctx.ip,
      ctx.get(ADMIN_HEADER),
      asRecord(ctx.query)
    );
    if (!result.ok) {
      const failure = result as Failure;
      ctx.status = failure.status;
      ctx.body = { message: failure.message };
      return;
    }

    ctx.status = 200;
    ctx.body = result.value;
  },

  async adminDetail(ctx) {
    const service = strapi.service(UID) as TestRequestService;
    const result = await service.adminDetail(
      ctx.ip,
      ctx.get(ADMIN_HEADER),
      ctx.params.documentId,
      ctx.query.locale
    );
    if (!result.ok) {
      const failure = result as Failure;
      ctx.status = failure.status;
      ctx.body = { message: failure.message };
      return;
    }

    ctx.status = 200;
    ctx.body = result.value;
  },

  async adminUpdate(ctx) {
    const service = strapi.service(UID) as TestRequestService;
    const result = await service.adminUpdate(
      ctx.ip,
      ctx.get(ADMIN_HEADER),
      ctx.params.documentId,
      ctx.request.body
    );
    if (!result.ok) {
      const failure = result as Failure;
      ctx.status = failure.status;
      ctx.body = { message: failure.message };
      return;
    }

    ctx.status = 200;
    ctx.body = result.value;
  },

  async adminUploadResults(ctx) {
    const rawFiles = ctx.request.files as Record<string, unknown> | undefined;
    try {
      const service = strapi.service(UID) as TestRequestService;
      const result = await service.adminUploadResults(
        ctx.ip,
        ctx.get(ADMIN_HEADER),
        ctx.params.documentId,
        ctx.request.body,
        rawFiles
      );
      if (!result.ok) {
        const failure = result as Failure;
        ctx.status = failure.status;
        ctx.body = { message: failure.message };
        return;
      }

      ctx.status = 200;
      ctx.body = result.value;
    } finally {
      await cleanupTempFiles(rawFiles);
    }
  },

  async adminDeleteResultFile(ctx) {
    const service = strapi.service(UID) as TestRequestService;
    const result = await service.adminDeleteResultFile(
      ctx.ip,
      ctx.get(ADMIN_HEADER),
      ctx.params.documentId,
      ctx.params.fileId,
      ctx.query.locale
    );
    if (!result.ok) {
      const failure = result as Failure;
      ctx.status = failure.status;
      ctx.body = { message: failure.message };
      return;
    }

    ctx.status = 200;
    ctx.body = result.value;
  },

  async adminResetPassword(ctx) {
    const service = strapi.service(UID) as TestRequestService;
    const result = await service.adminResetPassword(
      ctx.ip,
      ctx.get(ADMIN_HEADER),
      ctx.params.documentId,
      asRecord(ctx.request.body).locale ?? ctx.query.locale
    );
    if (!result.ok) {
      const failure = result as Failure;
      ctx.status = failure.status;
      ctx.body = { message: failure.message };
      return;
    }

    ctx.status = 200;
    ctx.body = result.value;
  },

  async adminDownloadFile(ctx) {
    const service = strapi.service(UID) as TestRequestService;
    const result = await service.adminDownloadFile(
      ctx.ip,
      ctx.get(ADMIN_HEADER),
      ctx.params.documentId,
      ctx.params.fileId,
      ctx.query.locale
    );
    if (!result.ok) {
      const failure = result as Failure;
      ctx.status = failure.status;
      ctx.body = { message: failure.message };
      return;
    }

    await streamDownload(ctx, result.value, localeOf(ctx.query.locale));
  },
}));

async function streamDownload(
  ctx: {
    status: number;
    body: unknown;
    set: (name: string, value: string) => void;
  },
  download: DownloadPayload,
  locale: 'ko' | 'en'
) {
  ctx.set('Content-Type', download.mime);
  ctx.set('Content-Disposition', buildContentDisposition(download.name));
  ctx.set('Cache-Control', 'private, no-store');

  if (download.target.kind === 'local') {
    ctx.status = 200;
    ctx.body = fs.createReadStream(download.target.absolutePath);
    return;
  }

  try {
    const upstream = await fetch(download.target.url);
    if (!upstream.ok || !upstream.body) {
      ctx.status = 404;
      ctx.body = { message: message(locale, 'fileNotFound') };
      return;
    }
    ctx.status = 200;
    ctx.body = Readable.fromWeb(upstream.body as any);
  } catch {
    ctx.status = 502;
    ctx.body = { message: message(locale, 'fileNotFound') };
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}
