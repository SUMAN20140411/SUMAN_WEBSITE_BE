import { message, type Locale } from './messages';
import { seoulStamp } from './receipt';
import type { Failure } from './validate';

export const TEST_REQUEST_STATUSES = [
  'received',
  'sample_received',
  'in_progress',
  'on_hold',
  'completed',
  'cancelled',
] as const;

export type TestRequestStatus = (typeof TEST_REQUEST_STATUSES)[number];

export type StatusHistoryAction =
  | 'created'
  | 'status_changed'
  | 'schedule_updated'
  | 'results_uploaded'
  | 'result_deleted'
  | 'password_reset';

export type StatusHistoryEntry = {
  at: string;
  action: StatusHistoryAction;
  fromStatus?: string;
  toStatus?: string;
  detail?: string;
};

export type MediaFileRecord = {
  id?: number | string;
  documentId?: string;
  name?: string | null;
  ext?: string | null;
  mime?: string | null;
  size?: number | null;
  url?: string | null;
  provider?: string | null;
  formats?: Record<string, unknown> | null;
  createdAt?: string | Date | null;
};

export type SerializedFileMeta = {
  id: number;
  name: string;
  ext: string;
  mime: string;
  sizeKb: number;
  createdAt: string;
};

export type AdminUpdatePayload = {
  status?: TestRequestStatus;
  sampleReceivedDate?: string | null;
  confirmedCompletionDate?: string | null;
  completedDate?: string | null;
  notifyRequester: boolean;
};

export type AdminRequestRow = {
  id?: number | string;
  documentId?: string;
  receiptNo?: string | null;
  status?: string | null;
  receivedDate?: string | Date | null;
  sampleReceivedDate?: string | Date | null;
  confirmedCompletionDate?: string | Date | null;
  completedDate?: string | Date | null;
  statusHistory?: unknown;
  locale?: string | null;
  createdAt?: string | Date | null;
  updatedAt?: string | Date | null;
  privacyConsent?: boolean | null;
  damageConsent?: boolean | null;
  test_equipments?: Array<{
    documentId?: string;
    name?: string | null;
    locale?: string | null;
  }> | null;
  sample?: {
    sampleName?: string | null;
    quantity?: number | null;
    specs?: Array<{ label?: string | null; value?: string | null }> | null;
  } | null;
  report?: {
    receptionType?: string | null;
    purpose?: string | null;
    purposeDetail?: string | null;
    analysisPurpose?: string | null;
    desiredCompletionDate?: string | Date | null;
    copyCount?: number | null;
    receiveMethod?: string | null;
    shippingName?: string | null;
    recipientName?: string | null;
    recipientPhone?: string | null;
    postalCode?: string | null;
    deliveryAddress?: string | null;
    addressDetail?: string | null;
    sampleHandling?: string | null;
    hasAdditionalAnalysis?: boolean | null;
    additionalAnalysisDetail?: string | null;
  } | null;
  client?: {
    companyName?: string | null;
    businessRegistrationNumber?: string | null;
    contactName?: string | null;
    phone?: string | null;
    email?: string | null;
    companyPostalCode?: string | null;
    address?: string | null;
    companyAddressDetail?: string | null;
    remarks?: string | null;
  } | null;
  businessRegistrationFile?: MediaFileRecord | null;
  applicationFiles?: MediaFileRecord[] | null;
  resultFiles?: MediaFileRecord[] | null;
};

export type AdminSortKey =
  | 'newest'
  | 'oldest'
  | 'desired_asc'
  | 'desired_desc'
  | 'updated_desc';

export function isTestRequestStatus(value: unknown): value is TestRequestStatus {
  return (
    typeof value === 'string' &&
    (TEST_REQUEST_STATUSES as readonly string[]).includes(value)
  );
}

export function isValidIsoDate(value: string): boolean {
  const match = value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return (
    parsed.getUTCFullYear() === year &&
    parsed.getUTCMonth() === month - 1 &&
    parsed.getUTCDate() === day
  );
}

export function formatDateOnly(value: unknown): string {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return seoulStamp(value).iso;
  }
  if (typeof value === 'string') {
    const match = value.match(/^(\d{4}-\d{2}-\d{2})/);
    return match ? match[1] : '';
  }
  return '';
}

export function formatIsoTimestamp(value: unknown): string {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return value.toISOString();
  }
  if (typeof value === 'string' && value.trim()) {
    return value.trim();
  }
  return '';
}

export function parseAdminUpdatePayload(
  body: unknown,
  locale: Locale
): { ok: true; value: AdminUpdatePayload } | Failure {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, status: 400, message: message(locale, 'rejected') };
  }
  const record = body as Record<string, unknown>;
  const result: AdminUpdatePayload = {
    notifyRequester: record.notifyRequester === true,
  };

  if (record.status !== undefined) {
    if (!isTestRequestStatus(record.status)) {
      return { ok: false, status: 400, message: message(locale, 'invalidStatus') };
    }
    result.status = record.status;
  }

  for (const field of [
    'sampleReceivedDate',
    'confirmedCompletionDate',
    'completedDate',
  ] as const) {
    if (!(field in record) || record[field] === undefined) continue;
    const raw = record[field];
    if (raw === null || raw === '') {
      result[field] = null;
      continue;
    }
    if (typeof raw !== 'string' || !isValidIsoDate(raw.trim())) {
      return { ok: false, status: 400, message: message(locale, 'invalidDate') };
    }
    result[field] = raw.trim();
  }

  return { ok: true, value: result };
}

export function normalizeStatusHistory(raw: unknown): StatusHistoryEntry[] {
  if (!Array.isArray(raw)) return [];
  const entries: StatusHistoryEntry[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const at = typeof rec.at === 'string' ? rec.at : '';
    const action = typeof rec.action === 'string' ? (rec.action as StatusHistoryAction) : null;
    if (!at || !action) continue;
    entries.push({
      at,
      action,
      ...(typeof rec.fromStatus === 'string' && rec.fromStatus ? { fromStatus: rec.fromStatus } : {}),
      ...(typeof rec.toStatus === 'string' && rec.toStatus ? { toStatus: rec.toStatus } : {}),
      ...(typeof rec.detail === 'string' && rec.detail ? { detail: rec.detail } : {}),
    });
  }
  return entries;
}

export function createHistoryEntry(
  entry: Omit<StatusHistoryEntry, 'at'> & { at?: string }
): StatusHistoryEntry {
  return {
    at: entry.at ?? new Date().toISOString(),
    action: entry.action,
    ...(entry.fromStatus ? { fromStatus: entry.fromStatus } : {}),
    ...(entry.toStatus ? { toStatus: entry.toStatus } : {}),
    ...(entry.detail ? { detail: entry.detail } : {}),
  };
}

export function serializeFileMeta(file: MediaFileRecord | null | undefined): SerializedFileMeta | null {
  if (!file) return null;
  const id = typeof file.id === 'number' ? file.id : Number(file.id);
  if (!Number.isFinite(id) || id <= 0) return null;
  return {
    id,
    name: (file.name || '').trim() || `file_${id}`,
    ext: (file.ext || '').trim(),
    mime: (file.mime || '').trim() || 'application/octet-stream',
    sizeKb: typeof file.size === 'number' && Number.isFinite(file.size) ? file.size : 0,
    createdAt: formatIsoTimestamp(file.createdAt),
  };
}

export function serializeFileList(files: MediaFileRecord[] | null | undefined): SerializedFileMeta[] {
  if (!Array.isArray(files)) return [];
  return files
    .map((file) => serializeFileMeta(file))
    .filter((entry): entry is SerializedFileMeta => entry !== null);
}

export function uniqueEquipmentNames(
  equipments: AdminRequestRow['test_equipments']
): Array<{ documentId: string; name: string }> {
  if (!Array.isArray(equipments)) return [];
  const seen = new Map<string, string>();
  for (const eq of equipments) {
    if (!eq) continue;
    const key = eq.documentId || eq.name || '';
    if (!key) continue;
    const label = (eq.name || '').trim() || key;
    if (!seen.has(key) || eq.locale === 'ko-KR' || eq.locale === 'ko') {
      seen.set(key, label);
    }
  }
  return Array.from(seen.entries()).map(([documentId, name]) => ({
    documentId,
    name,
  }));
}

export function serializeAdminSummary(row: AdminRequestRow) {
  const equipments = uniqueEquipmentNames(row.test_equipments);
  const resultFiles = serializeFileList(row.resultFiles);
  return {
    documentId: row.documentId ?? '',
    receiptNo: row.receiptNo ?? '',
    status: row.status ?? 'received',
    receivedDate: formatDateOnly(row.receivedDate),
    desiredCompletionDate: formatDateOnly(row.report?.desiredCompletionDate),
    sampleReceivedDate: formatDateOnly(row.sampleReceivedDate),
    confirmedCompletionDate: formatDateOnly(row.confirmedCompletionDate),
    completedDate: formatDateOnly(row.completedDate),
    companyName: row.client?.companyName ?? '',
    contactName: row.client?.contactName ?? '',
    email: row.client?.email ?? '',
    phone: row.client?.phone ?? '',
    sampleName: row.sample?.sampleName ?? '',
    sampleQuantity: row.sample?.quantity ?? 0,
    equipmentCount: equipments.length,
    equipmentNames: equipments.map((item) => item.name),
    resultFileCount: resultFiles.length,
    locale: row.locale === 'en' ? 'en' : 'ko',
    createdAt: formatIsoTimestamp(row.createdAt),
    updatedAt: formatIsoTimestamp(row.updatedAt),
  };
}

export function serializeAdminDetail(row: AdminRequestRow) {
  const equipments = uniqueEquipmentNames(row.test_equipments);
  return {
    documentId: row.documentId ?? '',
    receiptNo: row.receiptNo ?? '',
    status: row.status ?? 'received',
    locale: row.locale === 'en' ? 'en' : 'ko',
    receivedDate: formatDateOnly(row.receivedDate),
    sampleReceivedDate: formatDateOnly(row.sampleReceivedDate),
    confirmedCompletionDate: formatDateOnly(row.confirmedCompletionDate),
    completedDate: formatDateOnly(row.completedDate),
    createdAt: formatIsoTimestamp(row.createdAt),
    updatedAt: formatIsoTimestamp(row.updatedAt),
    equipments,
    sample: {
      sampleName: row.sample?.sampleName ?? '',
      quantity: row.sample?.quantity ?? 0,
      specs: Array.isArray(row.sample?.specs)
        ? row.sample.specs
            .filter((spec) => spec && (spec.label || spec.value))
            .map((spec) => ({
              label: (spec.label ?? '').trim(),
              value: (spec.value ?? '').trim(),
            }))
        : [],
    },
    report: {
      receptionType: row.report?.receptionType ?? 'general',
      purpose: row.report?.purpose ?? '',
      purposeDetail: row.report?.purposeDetail ?? '',
      analysisPurpose: row.report?.analysisPurpose ?? '',
      desiredCompletionDate: formatDateOnly(row.report?.desiredCompletionDate),
      copyCount: row.report?.copyCount ?? 1,
      receiveMethod: row.report?.receiveMethod ?? '',
      shippingName: row.report?.shippingName ?? '',
      recipientName: row.report?.recipientName ?? '',
      recipientPhone: row.report?.recipientPhone ?? '',
      postalCode: row.report?.postalCode ?? '',
      deliveryAddress: row.report?.deliveryAddress ?? '',
      addressDetail: row.report?.addressDetail ?? '',
      sampleHandling: row.report?.sampleHandling ?? '',
      hasAdditionalAnalysis: Boolean(row.report?.hasAdditionalAnalysis),
      additionalAnalysisDetail: row.report?.additionalAnalysisDetail ?? '',
    },
    client: {
      companyName: row.client?.companyName ?? '',
      businessRegistrationNumber: row.client?.businessRegistrationNumber ?? '',
      contactName: row.client?.contactName ?? '',
      phone: row.client?.phone ?? '',
      email: row.client?.email ?? '',
      companyPostalCode: row.client?.companyPostalCode ?? '',
      address: row.client?.address ?? '',
      companyAddressDetail: row.client?.companyAddressDetail ?? '',
      remarks: row.client?.remarks ?? '',
    },
    businessRegistrationFile: serializeFileMeta(row.businessRegistrationFile),
    applicationFiles: serializeFileList(row.applicationFiles),
    resultFiles: serializeFileList(row.resultFiles),
    statusHistory: normalizeStatusHistory(row.statusHistory),
  };
}

export function matchesAdminSearch(row: AdminRequestRow, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  const fields = [
    row.receiptNo,
    row.client?.companyName,
    row.client?.contactName,
    row.client?.email,
    row.client?.phone,
    row.sample?.sampleName,
  ];
  return fields.some((value) => typeof value === 'string' && value.toLowerCase().includes(needle));
}

export function sortAdminRows(rows: AdminRequestRow[], sortRaw: unknown): AdminRequestRow[] {
  const sort = typeof sortRaw === 'string' ? (sortRaw as AdminSortKey) : 'newest';
  const copy = [...rows];
  copy.sort((left, right) => {
    switch (sort) {
      case 'oldest':
        return timestampOf(left.createdAt) - timestampOf(right.createdAt);
      case 'updated_desc':
        return timestampOf(right.updatedAt) - timestampOf(left.updatedAt);
      case 'desired_asc': {
        const a = formatDateOnly(left.report?.desiredCompletionDate) || '9999-12-31';
        const b = formatDateOnly(right.report?.desiredCompletionDate) || '9999-12-31';
        return a.localeCompare(b) || timestampOf(right.createdAt) - timestampOf(left.createdAt);
      }
      case 'desired_desc': {
        const a = formatDateOnly(left.report?.desiredCompletionDate) || '0000-01-01';
        const b = formatDateOnly(right.report?.desiredCompletionDate) || '0000-01-01';
        return b.localeCompare(a) || timestampOf(right.createdAt) - timestampOf(left.createdAt);
      }
      case 'newest':
      default:
        return timestampOf(right.createdAt) - timestampOf(left.createdAt);
    }
  });
  return copy;
}

function timestampOf(value: unknown): number {
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'string' && value) {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return 0;
}

export function customerSafeHistory(raw: unknown): StatusHistoryEntry[] {
  return normalizeStatusHistory(raw).filter(
    (entry) =>
      entry.action === 'created' ||
      entry.action === 'status_changed' ||
      entry.action === 'results_uploaded'
  );
}
