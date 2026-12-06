import { factories, type Core } from '@strapi/strapi';
import { allowPasswordHashOnce } from '../content-types/test-request/lifecycles';
import { verifyAdminAccess } from '../domain/access';
import {
  createHistoryEntry,
  customerSafeHistory,
  formatDateOnly,
  isTestRequestStatus,
  matchesAdminSearch,
  normalizeStatusHistory,
  parseAdminUpdatePayload,
  serializeAdminDetail,
  serializeAdminSummary,
  serializeFileList,
  sortAdminRows,
  TEST_REQUEST_STATUSES,
  type AdminRequestRow,
  type MediaFileRecord,
  type TestRequestStatus,
} from '../domain/admin';
import {
  resolveDownloadTarget,
  validateIntakeFiles,
  validateResultFiles,
  type ResolvedDownload,
  type ValidatedFiles,
} from '../domain/files';
import { message, localeOf, type Locale } from '../domain/messages';
import {
  sendPasswordResetEmail,
  sendResultsUploadedEmail,
  sendStatusUpdateEmail,
  sendTestRequestEmails,
  type EmailDeliveryResult,
} from '../domain/notify';
import {
  DUMMY_PASSWORD_HASH,
  generatePassword,
  hashPassword,
  verifyPassword,
} from '../domain/password';
import { consumeRateLimit, type LimitedRoute } from '../domain/rate-limit';
import { counterFromReceipt, formatReceipt, seoulStamp } from '../domain/receipt';
import { validateIntake, type Failure, type IntakeData } from '../domain/validate';

const UID = 'api::test-request.test-request';
const EQUIPMENT_UID = 'api::test-equipment.test-equipment';
const CREATE_ATTEMPTS = 5;

const DETAIL_POPULATE = {
  test_equipments: true,
  sample: { populate: { specs: true } },
  report: true,
  client: true,
  businessRegistrationFile: true,
  applicationFiles: true,
  resultFiles: true,
} as const;

const SUMMARY_POPULATE = {
  test_equipments: true,
  sample: true,
  report: true,
  client: true,
  resultFiles: true,
} as const;

type EquipmentRow = {
  documentId?: string;
  name?: string | null;
  locale?: string | null;
  publishedAt?: string | Date | null;
};

type EquipmentConnectionTarget = {
  documentId: string;
  locale?: string;
  status: 'draft' | 'published';
};

type SavedRequest = {
  documentId?: string;
  receiptNo?: string;
  status?: string;
  receivedDate?: string | Date | null;
  sampleReceivedDate?: string | Date | null;
  confirmedCompletionDate?: string | Date | null;
  completedDate?: string | Date | null;
  statusHistory?: unknown;
  sample?: { sampleName?: string | null } | null;
  client?: { companyName?: string | null } | null;
  resultFiles?: MediaFileRecord[] | null;
  accessPasswordHash?: string | null;
};

type UploadService = {
  upload: (params: {
    data: Record<string, unknown>;
    files: unknown;
  }) => Promise<unknown[]>;
  remove: (file: {
    id?: number | string;
    provider?: string | null;
    formats?: Record<string, unknown> | null;
  }) => Promise<unknown>;
};

export type DownloadPayload = {
  target: ResolvedDownload;
  name: string;
  mime: string;
};

export default factories.createCoreService(UID, ({ strapi }) => ({
  rateLimit(ip: string, route: LimitedRoute, locale: unknown) {
    if (consumeRateLimit(ip, route)) return null;
    return message(localeOf(locale), 'rateLimited');
  },

  async nextReceiptNo() {
    const { prefix } = seoulStamp();
    const rows = (await strapi.db.query(UID).findMany({
      where: { receiptNo: { $startsWith: prefix } },
      select: ['receiptNo'],
    })) as { receiptNo?: string }[];
    const max = rows.reduce(
      (highest, row) => Math.max(highest, counterFromReceipt(row.receiptNo || '', prefix)),
      0
    );
    return formatReceipt(prefix, max + 1);
  },

  async intake(
    body: unknown,
    rawFiles?: Record<string, unknown>
  ): Promise<{ ok: true; receiptNo: string } | Failure> {
    const validated = validateIntake(body);
    if (!validated.ok) {
      const failure = validated as Failure;
      return {
        ok: false,
        status: failure.status,
        message: failure.message,
      };
    }

    const filesResult = validateIntakeFiles(rawFiles, validated.value.locale);
    if (!filesResult.ok) {
      return filesResult as Failure;
    }

    const equipment = await publishedEquipment(strapi, validated.value.equipmentIds);
    if (!equipment.ok) {
      return {
        ok: false,
        status: 400,
        message: message(validated.value.locale, 'equipmentUnknown'),
      };
    }

    const password = generatePassword();
    const passwordHash = hashPassword(password);
    const saved = await createRequest(strapi, validated.value, passwordHash, equipment.targets);
    if (!saved.ok) return saved;

    const attached = await attachRequestFiles(
      strapi,
      saved.documentId,
      filesResult.value,
      validated.value.locale
    );
    if (!attached.ok) return attached as Failure;

    await sendTestRequestEmails(strapi, {
      documentId: saved.documentId,
      receiptNo: saved.receiptNo,
      password,
      equipmentNames: equipment.names,
      data: validated.value,
      businessRegistrationFileName: filesResult.value.businessRegistrationFile.safeName,
      applicationFileNames: filesResult.value.applicationFiles.map((item) => item.safeName),
    });

    return { ok: true, receiptNo: saved.receiptNo };
  },

  async status(body: unknown) {
    const record = asRecord(body);
    const locale = localeOf(record.locale);
    const receiptNo = typeof record.receiptNo === 'string' ? record.receiptNo.trim() : '';
    const password = typeof record.password === 'string' ? record.password : '';
    if (!receiptNo || !password.trim()) {
      return {
        ok: false as const,
        status: 400,
        message: message(locale, 'statusMissing'),
      };
    }

    const row = (await strapi.db.query(UID).findOne({
      where: { receiptNo },
      select: [
        'documentId',
        'receiptNo',
        'status',
        'receivedDate',
        'sampleReceivedDate',
        'confirmedCompletionDate',
        'completedDate',
        'statusHistory',
        'accessPasswordHash',
      ],
      populate: {
        sample: true,
        client: true,
        resultFiles: true,
      },
    })) as SavedRequest | null;

    const matches = verifyPassword(password, row?.accessPasswordHash || DUMMY_PASSWORD_HASH);
    if (!row?.accessPasswordHash || !matches) {
      return {
        ok: false as const,
        status: 401,
        message: message(locale, 'statusAuth'),
      };
    }

    return {
      ok: true as const,
      value: {
        receiptNo: row.receiptNo,
        status: row.status,
        receivedDate: formatDateOnly(row.receivedDate),
        sampleReceivedDate: formatDateOnly(row.sampleReceivedDate),
        confirmedCompletionDate: formatDateOnly(row.confirmedCompletionDate),
        completedDate: formatDateOnly(row.completedDate),
        sampleName: row.sample?.sampleName ?? '',
        companyName: row.client?.companyName ?? '',
        resultFiles: serializeFileList(row.resultFiles),
        statusHistory: customerSafeHistory(row.statusHistory),
      },
    };
  },

  async statusDownloadFile(
    body: unknown,
    fileIdRaw: unknown
  ): Promise<{ ok: true; value: DownloadPayload } | Failure> {
    const record = asRecord(body);
    const locale = localeOf(record.locale);
    const receiptNo = typeof record.receiptNo === 'string' ? record.receiptNo.trim() : '';
    const password = typeof record.password === 'string' ? record.password : '';
    if (!receiptNo || !password.trim()) {
      return {
        ok: false,
        status: 400,
        message: message(locale, 'statusMissing'),
      };
    }

    const fileId = parsePositiveInt(fileIdRaw, 0);
    if (!fileId) {
      return {
        ok: false,
        status: 404,
        message: message(locale, 'fileNotFound'),
      };
    }

    const row = (await strapi.db.query(UID).findOne({
      where: { receiptNo },
      select: ['receiptNo', 'accessPasswordHash'],
      populate: {
        resultFiles: true,
      },
    })) as SavedRequest | null;

    const matches = verifyPassword(password, row?.accessPasswordHash || DUMMY_PASSWORD_HASH);
    if (!row?.accessPasswordHash || !matches) {
      return {
        ok: false,
        status: 401,
        message: message(locale, 'statusAuth'),
      };
    }

    const matchedFile = (row.resultFiles ?? []).find((file) => Number(file?.id) === fileId);
    if (!matchedFile) {
      return {
        ok: false,
        status: 404,
        message: message(locale, 'fileNotFound'),
      };
    }

    const target = resolveDownloadTarget(strapi.dirs.static.public, matchedFile.url);
    if (!target) {
      return {
        ok: false,
        status: 404,
        message: message(locale, 'fileNotFound'),
      };
    }

    return {
      ok: true,
      value: {
        target,
        name: (matchedFile.name || '').trim() || `result_${fileId}`,
        mime: (matchedFile.mime || '').trim() || 'application/octet-stream',
      },
    };
  },

  async adminList(
    ip: string,
    password: string,
    query: Record<string, unknown>
  ): Promise<{ ok: true; value: Record<string, unknown> } | Failure> {
    const locale = localeOf(query.locale);
    const denied = verifyAdminAccess(ip, password, locale);
    if (denied) return denied;

    const page = parsePositiveInt(query.page, 1);
    const perPage = Math.min(parsePositiveInt(query.per_page, 10), 50);
    const statusFilter = typeof query.status === 'string' ? query.status.trim() : 'all';
    const search = typeof query.search === 'string' ? query.search.trim() : '';

    const rows = (await strapi.documents(UID).findMany({
      populate: SUMMARY_POPULATE as any,
    })) as unknown as AdminRequestRow[];
    await hydrateMissingEquipments(strapi, rows);

    const counts: Record<'total' | TestRequestStatus, number> = {
      total: rows.length,
      received: 0,
      sample_received: 0,
      in_progress: 0,
      on_hold: 0,
      completed: 0,
      cancelled: 0,
    };
    for (const row of rows) {
      if (isTestRequestStatus(row.status)) {
        counts[row.status] += 1;
      }
    }

    const filtered = rows.filter((row) => {
      if (statusFilter && statusFilter !== 'all' && row.status !== statusFilter) {
        return false;
      }
      return matchesAdminSearch(row, search);
    });

    const sorted = sortAdminRows(filtered, query.sort);
    const total = sorted.length;
    const totalPages = Math.max(1, Math.ceil(total / perPage));
    const safePage = Math.min(page, totalPages);
    const start = (safePage - 1) * perPage;
    const items = sorted.slice(start, start + perPage).map(serializeAdminSummary);

    return {
      ok: true,
      value: {
        page: safePage,
        per_page: perPage,
        total,
        total_pages: totalPages,
        counts,
        items,
      },
    };
  },

  async adminDetail(
    ip: string,
    password: string,
    documentId: string,
    localeRaw?: unknown
  ): Promise<{ ok: true; value: ReturnType<typeof serializeAdminDetail> } | Failure> {
    const locale = localeOf(localeRaw);
    const denied = verifyAdminAccess(ip, password, locale);
    if (denied) return denied;

    const row = await findAdminRow(strapi, documentId);
    if (!row) {
      return { ok: false, status: 404, message: message(locale, 'requestNotFound') };
    }

    return { ok: true, value: serializeAdminDetail(row) };
  },

  async adminUpdate(
    ip: string,
    password: string,
    documentId: string,
    body: unknown
  ): Promise<
    | {
        ok: true;
        value: {
          request: ReturnType<typeof serializeAdminDetail>;
          emailDelivery?: EmailDeliveryResult;
        };
      }
    | Failure
  > {
    const record = asRecord(body);
    const locale = localeOf(record.locale);
    const denied = verifyAdminAccess(ip, password, locale);
    if (denied) return denied;

    const parsed = parseAdminUpdatePayload(body, locale);
    if (!parsed.ok) return parsed as Failure;

    const existing = await findAdminRow(strapi, documentId);
    if (!existing) {
      return { ok: false, status: 404, message: message(locale, 'requestNotFound') };
    }

    const payload = parsed.value;
    const prevStatus = isTestRequestStatus(existing.status) ? existing.status : 'received';
    const nextStatus = payload.status ?? prevStatus;
    const today = seoulStamp().iso;

    const nextSampleReceivedDate =
      payload.sampleReceivedDate !== undefined
        ? payload.sampleReceivedDate
        : nextStatus === 'sample_received' && !formatDateOnly(existing.sampleReceivedDate)
          ? today
          : formatDateOnly(existing.sampleReceivedDate) || null;

    const nextConfirmedCompletionDate =
      payload.confirmedCompletionDate !== undefined
        ? payload.confirmedCompletionDate
        : formatDateOnly(existing.confirmedCompletionDate) || null;

    const nextCompletedDate =
      payload.completedDate !== undefined
        ? payload.completedDate
        : nextStatus === 'completed' && !formatDateOnly(existing.completedDate)
          ? today
          : formatDateOnly(existing.completedDate) || null;

    const history = normalizeStatusHistory(existing.statusHistory);
    const statusChanged = nextStatus !== prevStatus;
    const scheduleChanged =
      (nextSampleReceivedDate || '') !== formatDateOnly(existing.sampleReceivedDate) ||
      (nextConfirmedCompletionDate || '') !== formatDateOnly(existing.confirmedCompletionDate) ||
      (nextCompletedDate || '') !== formatDateOnly(existing.completedDate);

    if (statusChanged) {
      history.push(
        createHistoryEntry({
          action: 'status_changed',
          fromStatus: prevStatus,
          toStatus: nextStatus,
        })
      );
    }

    if (scheduleChanged) {
      const parts: string[] = [];
      if ((nextSampleReceivedDate || '') !== formatDateOnly(existing.sampleReceivedDate)) {
        parts.push(`sampleReceivedDate=${nextSampleReceivedDate || '-'}`);
      }
      if (
        (nextConfirmedCompletionDate || '') !== formatDateOnly(existing.confirmedCompletionDate)
      ) {
        parts.push(`confirmedCompletionDate=${nextConfirmedCompletionDate || '-'}`);
      }
      if ((nextCompletedDate || '') !== formatDateOnly(existing.completedDate)) {
        parts.push(`completedDate=${nextCompletedDate || '-'}`);
      }
      history.push(
        createHistoryEntry({
          action: 'schedule_updated',
          detail: parts.join(', '),
        })
      );
    }

    try {
      await strapi.documents(UID).update({
        documentId,
        data: {
          status: nextStatus,
          sampleReceivedDate: nextSampleReceivedDate,
          confirmedCompletionDate: nextConfirmedCompletionDate,
          completedDate: nextCompletedDate,
          statusHistory: history,
        } as any,
      });
    } catch (error) {
      strapi.log.error(`Failed to update test request ${documentId}.`);
      strapi.log.error(error);
      return { ok: false, status: 500, message: message(locale, 'updateFailed') };
    }

    let emailDelivery: EmailDeliveryResult | undefined;
    if (payload.notifyRequester && existing.client?.email && existing.receiptNo) {
      emailDelivery = await sendStatusUpdateEmail(strapi, {
        to: existing.client.email,
        locale: existing.locale === 'en' ? 'en' : 'ko',
        receiptNo: existing.receiptNo,
        status: nextStatus,
        sampleReceivedDate: nextSampleReceivedDate || undefined,
        confirmedCompletionDate: nextConfirmedCompletionDate || undefined,
        completedDate: nextCompletedDate || undefined,
      });
    }

    const updated = await findAdminRow(strapi, documentId);
    if (!updated) {
      return { ok: false, status: 500, message: message(locale, 'updateFailed') };
    }

    return {
      ok: true,
      value: {
        request: serializeAdminDetail(updated),
        ...(emailDelivery ? { emailDelivery } : {}),
      },
    };
  },

  async adminUploadResults(
    ip: string,
    password: string,
    documentId: string,
    body: unknown,
    rawFiles?: Record<string, unknown>
  ): Promise<
    | {
        ok: true;
        value: {
          request: ReturnType<typeof serializeAdminDetail>;
          uploadedCount: number;
          emailDelivery?: EmailDeliveryResult;
        };
      }
    | Failure
  > {
    const record = asRecord(body);
    const locale = localeOf(record.locale);
    const denied = verifyAdminAccess(ip, password, locale);
    if (denied) return denied;

    const existing = await findAdminRow(strapi, documentId);
    if (!existing) {
      return { ok: false, status: 404, message: message(locale, 'requestNotFound') };
    }

    const existingCount = Array.isArray(existing.resultFiles) ? existing.resultFiles.length : 0;
    const filesResult = validateResultFiles(rawFiles, existingCount, locale);
    if (!filesResult.ok) return filesResult as Failure;

    const uploadService = strapi.plugin('upload').service('upload') as UploadService;
    const uploaded: Array<{
      id?: number | string;
      provider?: string | null;
      formats?: Record<string, unknown> | null;
    }> = [];

    try {
      const createdFiles = await uploadService.upload({
        data: {
          ref: UID,
          refId: documentId,
          field: 'resultFiles',
          fileInfo: filesResult.value.map((item) => ({ name: item.safeName })),
        },
        files: filesResult.value.map((item) => item.uploadFile),
      });
      if (Array.isArray(createdFiles)) {
        uploaded.push(...(createdFiles as typeof uploaded));
      }
    } catch (error) {
      strapi.log.error(`Failed to upload result files for test request ${documentId}.`);
      strapi.log.error(error);
      await Promise.allSettled(
        uploaded
          .filter((entry) => entry && entry.id !== undefined)
          .map((entry) => uploadService.remove(entry))
      );
      if (isClientUploadError(error)) {
        return { ok: false, status: 400, message: message(locale, 'fileUploadInvalid') };
      }
      return { ok: false, status: 500, message: message(locale, 'updateFailed') };
    }

    const fileNames = filesResult.value.map((item) => item.safeName);
    const history = normalizeStatusHistory(existing.statusHistory);
    history.push(
      createHistoryEntry({
        action: 'results_uploaded',
        detail: fileNames.join(', '),
      })
    );

    try {
      await strapi.documents(UID).update({
        documentId,
        data: { statusHistory: history } as any,
      });
    } catch (error) {
      strapi.log.error(`Uploaded results for ${documentId}, but failed to save statusHistory.`);
      strapi.log.error(error);
    }

    const notifyRequester =
      record.notifyRequester === true || record.notifyRequester === 'true';
    let emailDelivery: EmailDeliveryResult | undefined;
    if (notifyRequester && existing.client?.email && existing.receiptNo) {
      emailDelivery = await sendResultsUploadedEmail(strapi, {
        to: existing.client.email,
        locale: existing.locale === 'en' ? 'en' : 'ko',
        receiptNo: existing.receiptNo,
        fileNames,
      });
    }

    const updated = await findAdminRow(strapi, documentId);
    if (!updated) {
      return { ok: false, status: 500, message: message(locale, 'updateFailed') };
    }

    return {
      ok: true,
      value: {
        request: serializeAdminDetail(updated),
        uploadedCount: filesResult.value.length,
        ...(emailDelivery ? { emailDelivery } : {}),
      },
    };
  },

  async adminDeleteResultFile(
    ip: string,
    password: string,
    documentId: string,
    fileIdRaw: unknown,
    localeRaw?: unknown
  ): Promise<
    { ok: true; value: { request: ReturnType<typeof serializeAdminDetail> } } | Failure
  > {
    const locale = localeOf(localeRaw);
    const denied = verifyAdminAccess(ip, password, locale);
    if (denied) return denied;

    const fileId = parsePositiveInt(fileIdRaw, 0);
    if (!fileId) {
      return { ok: false, status: 404, message: message(locale, 'fileNotFound') };
    }

    const existing = await findAdminRow(strapi, documentId);
    if (!existing) {
      return { ok: false, status: 404, message: message(locale, 'requestNotFound') };
    }

    const matched = (existing.resultFiles ?? []).find((file) => Number(file?.id) === fileId);
    if (!matched) {
      return { ok: false, status: 404, message: message(locale, 'fileNotFound') };
    }

    const uploadService = strapi.plugin('upload').service('upload') as UploadService;
    try {
      await uploadService.remove({
        id: matched.id,
        provider: matched.provider ?? undefined,
        formats: matched.formats ?? undefined,
      });
    } catch (error) {
      strapi.log.error(`Failed to delete result file ${fileId} from ${documentId}.`);
      strapi.log.error(error);
      return { ok: false, status: 500, message: message(locale, 'deleteFailed') };
    }

    const history = normalizeStatusHistory(existing.statusHistory);
    history.push(
      createHistoryEntry({
        action: 'result_deleted',
        detail: (matched.name || '').trim() || `file_${fileId}`,
      })
    );

    try {
      await strapi.documents(UID).update({
        documentId,
        data: { statusHistory: history } as any,
      });
    } catch (error) {
      strapi.log.error(`Deleted file ${fileId} from ${documentId}, but failed to save history.`);
      strapi.log.error(error);
    }

    const updated = await findAdminRow(strapi, documentId);
    if (!updated) {
      return { ok: false, status: 500, message: message(locale, 'deleteFailed') };
    }

    return { ok: true, value: { request: serializeAdminDetail(updated) } };
  },

  async adminResetPassword(
    ip: string,
    password: string,
    documentId: string,
    localeRaw?: unknown
  ): Promise<
    | {
        ok: true;
        value: {
          request: ReturnType<typeof serializeAdminDetail>;
          email: string;
          emailDelivery: EmailDeliveryResult;
        };
      }
    | Failure
  > {
    const locale = localeOf(localeRaw);
    const denied = verifyAdminAccess(ip, password, locale);
    if (denied) return denied;

    const existing = await findAdminRow(strapi, documentId);
    if (!existing) {
      return { ok: false, status: 404, message: message(locale, 'requestNotFound') };
    }

    const newPassword = generatePassword();
    const newHash = hashPassword(newPassword);
    const history = normalizeStatusHistory(existing.statusHistory);
    history.push(
      createHistoryEntry({
        action: 'password_reset',
        detail: existing.client?.email || undefined,
      })
    );

    const revokeUnlock = allowPasswordHashOnce(newHash);
    try {
      await strapi.documents(UID).update({
        documentId,
        data: {
          accessPasswordHash: newHash,
          statusHistory: history,
        } as any,
      });
    } catch (error) {
      strapi.log.error(`Failed to reset password for test request ${documentId}.`);
      strapi.log.error(error);
      return { ok: false, status: 500, message: message(locale, 'updateFailed') };
    } finally {
      revokeUnlock();
    }

    const recipient = existing.client?.email ?? '';
    const emailDelivery =
      recipient && existing.receiptNo
        ? await sendPasswordResetEmail(strapi, {
            to: recipient,
            locale: existing.locale === 'en' ? 'en' : 'ko',
            receiptNo: existing.receiptNo,
            password: newPassword,
          })
        : { sent: false, skipped: true };

    const updated = await findAdminRow(strapi, documentId);
    if (!updated) {
      return { ok: false, status: 500, message: message(locale, 'updateFailed') };
    }

    return {
      ok: true,
      value: {
        request: serializeAdminDetail(updated),
        email: recipient,
        emailDelivery,
      },
    };
  },

  async adminDownloadFile(
    ip: string,
    password: string,
    documentId: string,
    fileIdRaw: unknown,
    localeRaw?: unknown
  ): Promise<{ ok: true; value: DownloadPayload } | Failure> {
    const locale = localeOf(localeRaw);
    const denied = verifyAdminAccess(ip, password, locale);
    if (denied) return denied;

    const fileId = parsePositiveInt(fileIdRaw, 0);
    if (!fileId) {
      return { ok: false, status: 404, message: message(locale, 'fileNotFound') };
    }

    const existing = await findAdminRow(strapi, documentId);
    if (!existing) {
      return { ok: false, status: 404, message: message(locale, 'requestNotFound') };
    }

    const candidates: MediaFileRecord[] = [
      ...(existing.businessRegistrationFile ? [existing.businessRegistrationFile] : []),
      ...(Array.isArray(existing.applicationFiles) ? existing.applicationFiles : []),
      ...(Array.isArray(existing.resultFiles) ? existing.resultFiles : []),
    ];

    const matched = candidates.find((file) => Number(file?.id) === fileId);
    if (!matched) {
      return { ok: false, status: 404, message: message(locale, 'fileNotFound') };
    }

    const target = resolveDownloadTarget(strapi.dirs.static.public, matched.url);
    if (!target) {
      return { ok: false, status: 404, message: message(locale, 'fileNotFound') };
    }

    return {
      ok: true,
      value: {
        target,
        name: (matched.name || '').trim() || `attachment_${fileId}`,
        mime: (matched.mime || '').trim() || 'application/octet-stream',
      },
    };
  },
}));

async function findAdminRow(
  strapi: Core.Strapi,
  documentId: string
): Promise<AdminRequestRow | null> {
  const trimmed = (documentId || '').trim();
  if (!trimmed) return null;
  const row = (await strapi.documents(UID).findOne({
    documentId: trimmed,
    populate: DETAIL_POPULATE as any,
  })) as unknown as AdminRequestRow | null;
  if (!row) return null;
  await hydrateMissingEquipments(strapi, [row]);
  return row;
}

async function hydrateMissingEquipments(strapi: Core.Strapi, rows: AdminRequestRow[]) {
  const missing = rows.filter(
    (row) => row.documentId && (!Array.isArray(row.test_equipments) || row.test_equipments.length === 0)
  );
  if (missing.length === 0) return;

  const fallbackRows = (await strapi.db.query(UID).findMany({
    where: {
      documentId: { $in: missing.map((row) => row.documentId as string) },
    },
    select: ['documentId'],
    populate: {
      test_equipments: {
        select: ['documentId', 'name', 'locale'],
      },
    },
  })) as Array<{
    documentId?: string;
    test_equipments?: AdminRequestRow['test_equipments'];
  }>;

  const byDocId = new Map<string, AdminRequestRow['test_equipments']>();
  for (const entry of fallbackRows) {
    if (entry.documentId && Array.isArray(entry.test_equipments) && entry.test_equipments.length > 0) {
      byDocId.set(entry.documentId, entry.test_equipments);
    }
  }

  for (const row of missing) {
    if (!row.documentId) continue;
    const equipments = byDocId.get(row.documentId);
    if (equipments?.length) {
      row.test_equipments = equipments;
    }
  }
}

async function publishedEquipment(strapi: Core.Strapi, equipmentIds: string[]) {
  const rows = (await strapi.db.query(EQUIPMENT_UID).findMany({
    where: {
      documentId: { $in: equipmentIds },
    },
    select: ['documentId', 'name', 'locale', 'publishedAt'],
  })) as EquipmentRow[];

  const byId = new Map<string, EquipmentRow[]>();
  rows.forEach((row) => {
    if (!row.documentId) return;
    const list = byId.get(row.documentId) ?? [];
    list.push(row);
    byId.set(row.documentId, list);
  });

  const names: string[] = [];
  const targets: EquipmentConnectionTarget[] = [];
  for (const id of equipmentIds) {
    const matches = byId.get(id) ?? [];
    const published = matches.filter((row) => row.publishedAt != null);
    if (!published.length) return { ok: false as const };

    const chosenPublished = preferredRow(published);
    names.push(chosenPublished?.name?.trim() || preferredName(published) || id);

    const drafts = matches.filter((row) => row.publishedAt == null);
    const chosenDraft =
      (chosenPublished?.locale
        ? drafts.find((row) => row.locale === chosenPublished.locale)
        : undefined) ?? preferredRow(drafts);

    const targetRow = chosenDraft ?? chosenPublished;
    const targetLocale = targetRow?.locale?.trim() || undefined;
    targets.push({
      documentId: id,
      ...(targetLocale ? { locale: targetLocale } : {}),
      status: chosenDraft ? 'draft' : 'published',
    });
  }
  return { ok: true as const, names, targets };
}

function preferredRow(rows: EquipmentRow[]) {
  const ranked = [...rows].sort((left, right) => {
    const rankDiff = localeRank(left.locale) - localeRank(right.locale);
    if (rankDiff !== 0) return rankDiff;
    const leftNamed = left.name?.trim() ? 0 : 1;
    const rightNamed = right.name?.trim() ? 0 : 1;
    return leftNamed - rightNamed;
  });
  return ranked[0];
}

function preferredName(rows: EquipmentRow[]) {
  const ranked = [...rows].sort((left, right) => localeRank(left.locale) - localeRank(right.locale));
  return ranked.find((row) => row.name?.trim())?.name?.trim() || '';
}

function localeRank(locale?: string | null) {
  if (locale === 'ko-KR' || locale === 'ko') return 0;
  if (locale === 'en') return 1;
  return 2;
}

async function createRequest(
  strapi: Core.Strapi,
  value: IntakeData,
  passwordHash: string,
  equipmentTargets: EquipmentConnectionTarget[]
): Promise<{ ok: true; receiptNo: string; documentId: string } | Failure> {
  const receivedDate = seoulStamp().iso;
  const receiptNumbers = strapi.service(UID) as { nextReceiptNo: () => Promise<string> };
  const initialHistory = [
    createHistoryEntry({
      action: 'created',
      toStatus: 'received',
    }),
  ];
  let lastError: unknown;
  for (let attempt = 0; attempt < CREATE_ATTEMPTS; attempt += 1) {
    const receiptNo = await receiptNumbers.nextReceiptNo();
    try {
      const created = await strapi.documents(UID).create({
        data: {
          receiptNo,
          accessPasswordHash: passwordHash,
          status: 'received',
          receivedDate,
          statusHistory: initialHistory,
          locale: value.locale,
          test_equipments: {
            connect: equipmentTargets.map((target) => ({
              documentId: target.documentId,
              ...(target.locale ? { locale: target.locale } : {}),
              status: target.status,
            })),
          },
          sample: value.sample,
          report: value.report,
          client: value.client,
          privacyConsent: true,
          damageConsent: true,
        } as any,
      });
      if (!created?.documentId || !created.receiptNo) {
        throw new Error('Test request was saved without a receipt number.');
      }
      return { ok: true, receiptNo: created.receiptNo, documentId: created.documentId };
    } catch (error) {
      lastError = error;
      if (isUniqueViolation(error) && attempt < CREATE_ATTEMPTS - 1) continue;
      break;
    }
  }

  strapi.log.error('Failed to save test request.');
  strapi.log.error(lastError);
  return {
    ok: false,
    status: 500,
    message: message(value.locale, 'saveFailed'),
  };
}

async function attachRequestFiles(
  strapi: Core.Strapi,
  documentId: string,
  files: ValidatedFiles,
  locale: Locale
): Promise<{ ok: true } | Failure> {
  const uploadService = strapi.plugin('upload').service('upload') as UploadService;
  const uploaded: Array<{ id?: number | string; provider?: string; formats?: Record<string, unknown> }> = [];

  try {
    const bizUploaded = await uploadService.upload({
      data: {
        ref: UID,
        refId: documentId,
        field: 'businessRegistrationFile',
        fileInfo: { name: files.businessRegistrationFile.safeName },
      },
      files: files.businessRegistrationFile.uploadFile,
    });
    if (Array.isArray(bizUploaded)) {
      uploaded.push(...(bizUploaded as typeof uploaded));
    }

    if (files.applicationFiles.length > 0) {
      const appUploaded = await uploadService.upload({
        data: {
          ref: UID,
          refId: documentId,
          field: 'applicationFiles',
          fileInfo: files.applicationFiles.map((item) => ({ name: item.safeName })),
        },
        files: files.applicationFiles.map((item) => item.uploadFile),
      });
      if (Array.isArray(appUploaded)) {
        uploaded.push(...(appUploaded as typeof uploaded));
      }
    }

    return { ok: true };
  } catch (error) {
    strapi.log.error('Failed to upload test request attachments.');
    strapi.log.error(error);

    await Promise.allSettled(
      uploaded
        .filter((entry) => entry && entry.id !== undefined)
        .map((entry) => uploadService.remove(entry))
    );
    await strapi
      .documents(UID)
      .delete({ documentId })
      .catch((cleanupError) => {
        strapi.log.error(`Failed to roll back test request ${documentId}.`);
        strapi.log.error(cleanupError);
      });

    if (isClientUploadError(error)) {
      return {
        ok: false,
        status: 400,
        message: message(locale, 'fileUploadInvalid'),
      };
    }

    return {
      ok: false,
      status: 500,
      message: message(locale, 'saveFailed'),
    };
  }
}

function isClientUploadError(error: unknown) {
  if (error && typeof error === 'object' && 'name' in error) {
    const name = String((error as { name?: unknown }).name || '');
    if (name === 'ApplicationError' || name === 'ValidationError') {
      return true;
    }
  }
  const text = errorText(error).toLowerCase();
  return text.includes('valid image') || text.includes('file name');
}

function isUniqueViolation(error: unknown) {
  return errorText(error).toLowerCase().includes('unique') || errorText(error).includes('23505');
}

function errorText(error: unknown) {
  const parts: string[] = [];
  const visit = (value: unknown, depth: number) => {
    if (!value || depth > 5) return;
    if (typeof value === 'string') {
      parts.push(value);
      return;
    }
    if (value instanceof Error) {
      parts.push(value.message);
      visit((value as Error & { cause?: unknown }).cause, depth + 1);
      return;
    }
    if (typeof value === 'object') {
      const record = value as Record<string, unknown>;
      visit(record.message, depth + 1);
      visit(record.code, depth + 1);
      visit(record.error, depth + 1);
      visit(record.details, depth + 1);
    }
  };
  visit(error, 0);
  return parts.join(' ');
}

function asRecord(body: unknown) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return {};
  return body as Record<string, unknown>;
}

function parsePositiveInt(value: unknown, fallback: number) {
  const raw = Array.isArray(value) ? value[0] : value;
  const parsed = Number.parseInt(String(raw ?? ''), 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return parsed;
}
