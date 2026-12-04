import type { Core } from '@strapi/strapi';
import type { TestRequestStatus } from './admin';
import type { Locale } from './messages';
import type { IntakeData } from './validate';

type Notifier = Pick<Core.Strapi, 'plugin' | 'log'>;

export type EmailDeliveryResult = {
  sent: boolean;
  skipped?: boolean;
  error?: string;
};

const STATUS_LABELS: Record<Locale, Record<TestRequestStatus, string>> = {
  ko: {
    received: '접수',
    sample_received: '시료 수령',
    in_progress: '시험 중',
    on_hold: '보류',
    completed: '완료',
    cancelled: '취소',
  },
  en: {
    received: 'Received',
    sample_received: 'Sample received',
    in_progress: 'In progress',
    on_hold: 'On hold',
    completed: 'Completed',
    cancelled: 'Cancelled',
  },
};

export type RequestNotice = {
  documentId: string;
  receiptNo: string;
  password: string;
  equipmentNames: string[];
  data: IntakeData;
  businessRegistrationFileName: string;
  applicationFileNames: string[];
};

const PURPOSE_LABELS: Record<IntakeData['report']['purpose'], string> = {
  reference: '참고용',
  quality: '품질관리',
  customer: '거래처제출',
  other: '기타',
};

const RECEIVE_LABELS: Record<IntakeData['report']['receiveMethod'], string> = {
  visit: '방문',
  mail: '우편',
  email: '이메일',
};

let warnedMissingSite = false;
let warnedMissingManager = false;

export async function sendTestRequestEmails(strapi: Notifier, notice: RequestNotice) {
  const link = statusLink(notice.receiptNo, strapi);
  await sendRequesterEmail(strapi, notice, link);
  await sendManagerEmail(strapi, notice);
}

async function sendRequesterEmail(strapi: Notifier, notice: RequestNotice, link: string) {
  const english = notice.data.locale === 'en';
  const subject = english
    ? `[SUMAN] Test request received (${notice.receiptNo})`
    : `[수만] 시험 접수가 완료되었습니다 (${notice.receiptNo})`;
  const lines = english
    ? [
        'Your test request was received.',
        '',
        `Receipt number: ${notice.receiptNo}`,
        '',
        'Use the link below with this receipt number and password to check progress.',
        link || 'The progress page link is not configured yet.',
        '',
        `Password: ${notice.password}`,
        '',
        'This password is sent only in this email.',
      ]
    : [
        '시험 접수가 정상적으로 접수되었습니다.',
        '',
        `접수 번호: ${notice.receiptNo}`,
        '',
        '진행 상황은 아래 링크에서 접수 번호와 비밀번호로 확인할 수 있습니다.',
        link || '진행 확인 링크가 아직 설정되지 않았습니다.',
        '',
        `비밀번호: ${notice.password}`,
        '',
        '비밀번호는 이 메일에만 안내됩니다.',
      ];
  await deliver(strapi, {
    to: notice.data.client.email,
    subject,
    text: lines.join('\n'),
    receiptNo: notice.receiptNo,
  });
}

async function sendManagerEmail(strapi: Notifier, notice: RequestNotice) {
  const to = (process.env.TEST_CENTER_MANAGER_EMAIL || '').trim();
  if (!to) {
    if (!warnedMissingManager) {
      warnedMissingManager = true;
      strapi.log.warn(
        'TEST_CENTER_MANAGER_EMAIL is not set. Test request manager notifications are skipped.'
      );
    }
    return;
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) {
    strapi.log.error('TEST_CENTER_MANAGER_EMAIL is not a valid email. Manager notification skipped.');
    return;
  }

  const { sample, report, client } = notice.data;
  const lines = [
    `접수 번호: ${notice.receiptNo}`,
    `업체명: ${client.companyName}`,
    `사업자등록번호: ${client.businessRegistrationNumber || '-'}`,
    `사업자등록증: ${notice.businessRegistrationFileName}`,
    `담당자: ${client.contactName}`,
    `연락처: ${client.phone}`,
    `이메일: ${client.email}`,
    `시료명: ${sample.sampleName}`,
    `시료수: ${sample.quantity}`,
    `신청서 첨부파일: ${notice.applicationFileNames.length > 0 ? notice.applicationFileNames.join(', ') : '-'}`,
    `성적서 용도: ${PURPOSE_LABELS[report.purpose]}`,
    report.purposeDetail ? `제출처: ${report.purposeDetail}` : '',
    `분석 용도: ${report.analysisPurpose}`,
    `희망 완료일: ${report.desiredCompletionDate} (협의 필수)`,
    `수령방법: ${RECEIVE_LABELS[report.receiveMethod]}`,
    `추가 분석 요구사항: ${report.hasAdditionalAnalysis ? `있음 (${report.additionalAnalysisDetail})` : '없음'}`,
    `시험 항목: ${notice.equipmentNames.join(', ') || '-'}`,
    '',
    `관리 화면: ${adminEntryUrl(notice.documentId)}`,
  ].filter((line) => line !== '');

  await deliver(strapi, {
    to,
    subject: `[시험 접수] ${notice.receiptNo} / ${client.companyName}`,
    text: lines.join('\n'),
    receiptNo: notice.receiptNo,
  });
}

export async function sendStatusUpdateEmail(
  strapi: Notifier,
  params: {
    to: string;
    locale: Locale;
    receiptNo: string;
    status: TestRequestStatus;
    confirmedCompletionDate?: string;
    sampleReceivedDate?: string;
    completedDate?: string;
  }
): Promise<EmailDeliveryResult> {
  const link = statusLink(params.receiptNo, strapi);
  const label = STATUS_LABELS[params.locale][params.status];
  const english = params.locale === 'en';

  const subject = english
    ? `[SUMAN] Test request status updated (${params.receiptNo})`
    : `[수만] 시험 진행 상태가 업데이트되었습니다 (${params.receiptNo})`;

  const lines = english
    ? [
        'Your test request status has been updated.',
        '',
        `Receipt number: ${params.receiptNo}`,
        `Current status: ${label}`,
        params.sampleReceivedDate ? `Sample received date: ${params.sampleReceivedDate}` : '',
        params.confirmedCompletionDate
          ? `Confirmed completion date: ${params.confirmedCompletionDate}`
          : '',
        params.completedDate ? `Completed date: ${params.completedDate}` : '',
        '',
        'Check the latest progress using the link below:',
        link || 'The progress page link is not configured yet.',
      ].filter((line, idx, arr) => !(line === '' && arr[idx - 1] === ''))
    : [
        '의뢰하신 시험의 진행 상태가 업데이트되었습니다.',
        '',
        `접수 번호: ${params.receiptNo}`,
        `현재 상태: ${label}`,
        params.sampleReceivedDate ? `시료 수령일: ${params.sampleReceivedDate}` : '',
        params.confirmedCompletionDate ? `확정 완료 예정일: ${params.confirmedCompletionDate}` : '',
        params.completedDate ? `시험 완료일: ${params.completedDate}` : '',
        '',
        '아래 링크에서 접수 번호와 비밀번호로 상세 진행 상황을 확인하실 수 있습니다.',
        link || '진행 확인 링크가 아직 설정되지 않았습니다.',
      ].filter((line, idx, arr) => !(line === '' && arr[idx - 1] === ''));

  return deliver(strapi, {
    to: params.to,
    subject,
    text: lines.join('\n'),
    receiptNo: params.receiptNo,
  });
}

export async function sendResultsUploadedEmail(
  strapi: Notifier,
  params: {
    to: string;
    locale: Locale;
    receiptNo: string;
    fileNames: string[];
  }
): Promise<EmailDeliveryResult> {
  const link = statusLink(params.receiptNo, strapi);
  const english = params.locale === 'en';
  const subject = english
    ? `[SUMAN] Test results uploaded (${params.receiptNo})`
    : `[수만] 시험 결과 파일이 등록되었습니다 (${params.receiptNo})`;

  const lines = english
    ? [
        'Test result files have been uploaded for your request.',
        '',
        `Receipt number: ${params.receiptNo}`,
        `Uploaded files: ${params.fileNames.join(', ')}`,
        '',
        'Download the result files on the progress lookup page using your receipt number and password:',
        link || 'The progress page link is not configured yet.',
      ]
    : [
        '의뢰하신 시험의 결과 파일이 등록되었습니다.',
        '',
        `접수 번호: ${params.receiptNo}`,
        `등록 파일: ${params.fileNames.join(', ')}`,
        '',
        '아래 링크에서 접수 번호와 비밀번호를 입력하여 결과 파일을 다운로드하실 수 있습니다.',
        link || '진행 확인 링크가 아직 설정되지 않았습니다.',
      ];

  return deliver(strapi, {
    to: params.to,
    subject,
    text: lines.join('\n'),
    receiptNo: params.receiptNo,
  });
}

export async function sendPasswordResetEmail(
  strapi: Notifier,
  params: {
    to: string;
    locale: Locale;
    receiptNo: string;
    password: string;
  }
): Promise<EmailDeliveryResult> {
  const link = statusLink(params.receiptNo, strapi);
  const english = params.locale === 'en';
  const subject = english
    ? `[SUMAN] Test request lookup password re-issued (${params.receiptNo})`
    : `[수만] 시험 진행 조회 비밀번호가 재발급되었습니다 (${params.receiptNo})`;

  const lines = english
    ? [
        'A new lookup password has been issued for your test request.',
        '',
        `Receipt number: ${params.receiptNo}`,
        `New password: ${params.password}`,
        '',
        'Use the link below with your receipt number and the new password to check progress and download results:',
        link || 'The progress page link is not configured yet.',
        '',
        'Your previous password is no longer valid.',
      ]
    : [
        '시험 진행 조회 비밀번호가 새로 발급되었습니다.',
        '',
        `접수 번호: ${params.receiptNo}`,
        `새 비밀번호: ${params.password}`,
        '',
        '아래 링크에서 접수 번호와 새 비밀번호로 진행 조회 및 결과 파일 다운로드가 가능합니다.',
        link || '진행 확인 링크가 아직 설정되지 않았습니다.',
        '',
        '기존 비밀번호는 더 이상 사용할 수 없습니다.',
      ];

  return deliver(strapi, {
    to: params.to,
    subject,
    text: lines.join('\n'),
    receiptNo: params.receiptNo,
  });
}

async function deliver(
  strapi: Notifier,
  message: {
    to: string;
    subject: string;
    text: string;
    receiptNo: string;
  }
): Promise<EmailDeliveryResult> {
  const host = (process.env.SMTP_HOST || '').trim();
  const from = (process.env.SMTP_DEFAULT_FROM || '').trim();
  if (!host || !from) {
    logSkipped(strapi, message, !host ? 'SMTP_HOST' : 'SMTP_DEFAULT_FROM');
    return { sent: false, skipped: true };
  }

  try {
    await strapi.plugin('email').service('email').send({
      to: message.to,
      from,
      subject: message.subject,
      text: message.text,
      html: textToHtml(message.text),
    });
    return { sent: true };
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'unknown error';
    strapi.log.error(
      `Test request email for ${message.receiptNo} to ${message.to} failed: ${reason}`
    );
    return { sent: false, error: reason };
  }
}

function logSkipped(
  strapi: Notifier,
  message: {
    to: string;
    subject: string;
    text: string;
    receiptNo: string;
  },
  missing: string
) {
  if (process.env.NODE_ENV === 'production') {
    strapi.log.error(
      `Test request email for ${message.receiptNo} was not sent because ${missing} is not set.`
    );
    return;
  }
  strapi.log.info(
    `[test-request] ${missing} is unset. Email for ${message.receiptNo} was not sent.\nto: ${message.to}\nsubject: ${message.subject}\n${message.text}`
  );
}

function statusLink(receiptNo: string, strapi: Notifier) {
  const base = (process.env.PUBLIC_SITE_URL || '').trim().replace(/\/$/, '');
  if (!base) {
    if (!warnedMissingSite) {
      warnedMissingSite = true;
      strapi.log.warn('PUBLIC_SITE_URL is not set. Test request emails omit the progress link.');
    }
    return '';
  }
  try {
    const url = new URL('/test-center/status', `${base}/`);
    url.searchParams.set('receiptNo', receiptNo);
    return url.toString();
  } catch {
    strapi.log.warn('PUBLIC_SITE_URL is not a valid origin. Test request emails omit the progress link.');
    return '';
  }
}

function adminEntryUrl(documentId: string) {
  const configured = (process.env.STRAPI_PUBLIC_URL || '').trim().replace(/\/$/, '');
  const base = configured || `http://localhost:${process.env.PORT || 1337}`;
  return `${base}/admin/content-manager/collection-types/api::test-request.test-request/${documentId}`;
}

function textToHtml(text: string) {
  const escaped = text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  return `<pre style="font-family: sans-serif; white-space: pre-wrap;">${escaped}</pre>`;
}
