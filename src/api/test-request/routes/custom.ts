/**
 * Public intake, customer progress/download, and password-gated admin routes.
 * The generated collection routes stay closed to the public role.
 */

export default {
  routes: [
    {
      method: 'POST',
      path: '/test-requests/intake',
      handler: 'test-request.intake',
      config: {
        auth: false,
      },
    },
    {
      method: 'POST',
      path: '/test-requests/status',
      handler: 'test-request.status',
      config: {
        auth: false,
      },
    },
    {
      method: 'POST',
      path: '/test-requests/status/files/:fileId',
      handler: 'test-request.statusDownloadFile',
      config: {
        auth: false,
      },
    },
    {
      method: 'GET',
      path: '/test-requests/admin',
      handler: 'test-request.adminList',
      config: {
        auth: false,
      },
    },
    {
      method: 'GET',
      path: '/test-requests/admin/:documentId',
      handler: 'test-request.adminDetail',
      config: {
        auth: false,
      },
    },
    {
      method: 'PATCH',
      path: '/test-requests/admin/:documentId',
      handler: 'test-request.adminUpdate',
      config: {
        auth: false,
      },
    },
    {
      method: 'POST',
      path: '/test-requests/admin/:documentId/results',
      handler: 'test-request.adminUploadResults',
      config: {
        auth: false,
      },
    },
    {
      method: 'DELETE',
      path: '/test-requests/admin/:documentId/results/:fileId',
      handler: 'test-request.adminDeleteResultFile',
      config: {
        auth: false,
      },
    },
    {
      method: 'POST',
      path: '/test-requests/admin/:documentId/reset-password',
      handler: 'test-request.adminResetPassword',
      config: {
        auth: false,
      },
    },
    {
      method: 'GET',
      path: '/test-requests/admin/:documentId/files/:fileId',
      handler: 'test-request.adminDownloadFile',
      config: {
        auth: false,
      },
    },
  ],
};
