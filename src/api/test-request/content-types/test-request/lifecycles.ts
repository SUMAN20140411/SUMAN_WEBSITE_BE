import type { Core } from '@strapi/strapi';

const UID = 'api::test-request.test-request';
const RECEIPT_LOCKED_FIELDS = ['receiptNo', 'receipt_no'];
const PASSWORD_LOCKED_FIELDS = ['accessPasswordHash', 'access_password_hash'];
const allowedPasswordHashes = new Set<string>();

function app() {
  return (global as { strapi: Core.Strapi }).strapi;
}

/**
 * Temporarily permits updating `accessPasswordHash` to a single newly generated hash
 * during an explicit admin password re-issue flow.
 */
export function allowPasswordHashOnce(hash: string) {
  allowedPasswordHashes.add(hash);
  return () => {
    allowedPasswordHashes.delete(hash);
  };
}

/**
 * Assigns a receipt number when an entry is created outside the intake route.
 * Receipt number stays fixed after create; password hash stays locked except during explicit reset.
 */
export default {
  async beforeCreate(event) {
    const data = event.params?.data;
    if (!data) return;
    if (typeof data.receiptNo === 'string' && data.receiptNo.trim()) return;
    const service = app().service(UID) as { nextReceiptNo: () => Promise<string> };
    data.receiptNo = await service.nextReceiptNo();
  },

  beforeUpdate(event) {
    const data = event.params?.data;
    if (!data) return;
    RECEIPT_LOCKED_FIELDS.forEach((field) => {
      delete data[field];
    });
    PASSWORD_LOCKED_FIELDS.forEach((field) => {
      const candidate = data[field];
      if (typeof candidate === 'string' && allowedPasswordHashes.has(candidate)) {
        allowedPasswordHashes.delete(candidate);
        return;
      }
      delete data[field];
    });
  },
};
