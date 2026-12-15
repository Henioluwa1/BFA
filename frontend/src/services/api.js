import axios from 'axios';
import { buildDownloadFilename, extractFilenameFromHeaders } from '../utils/downloadFilename';

const API_BASE_URL = import.meta.env.VITE_API_URL || '/api/v1';

/**
 * Resolves a backend media URL (e.g. /api/v1/public/media/42) against the configured API origin.
 */
export function resolveMediaUrl(url) {
  if (!url) return '';
  if (url.startsWith('http://') || url.startsWith('https://') || url.startsWith('data:') || url.startsWith('blob:')) {
    return url;
  }
  if (API_BASE_URL.startsWith('http') && url.startsWith('/api/v1')) {
    const origin = API_BASE_URL.replace(/\/api\/v1\/?$/, '');
    return `${origin}${url}`;
  }
  // Older persisted assets use /uploads/... URLs. When the frontend and API
  // are hosted separately, resolve those URLs against the API origin too.
  if (API_BASE_URL.startsWith('http') && url.startsWith('/uploads')) {
    const origin = API_BASE_URL.replace(/\/api\/v1\/?$/, '');
    return `${origin}${url}`;
  }
  return url;
}

const api = axios.create({
  baseURL: API_BASE_URL,
  headers: {
    'Content-Type': 'application/json',
  },
  timeout: 15000,
});

// Request interceptor to attach active Property ID and Bearer Token
api.interceptors.request.use((config) => {
  const activePropertyId = localStorage.getItem('bfa_active_property_id');
  if (activePropertyId && activePropertyId !== 'all') {
    config.headers['X-Property-Id'] = activePropertyId;
  }

  // Attach authoritative Bearer token from login
  const token = localStorage.getItem('bfa_auth_token');
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }

  return config;
});

// Response interceptor for standardized error handling
api.interceptors.response.use(
  (response) => response.data,
  (error) => {
    const errorResponse = error.response?.data?.error || {
      code: error.response?.status === 401 ? 'UNAUTHORIZED' : 'NETWORK_ERROR',
      message: error.response?.data?.error?.message || error.message || 'Unable to connect to BFA API server.',
    };

    // If 401 UNAUTHORIZED on a protected route, trigger session cleanup
    if (error.response?.status === 401 && !window.location.pathname.startsWith('/login') && window.location.pathname !== '/') {
      localStorage.removeItem('bfa_auth_token');
      localStorage.removeItem('bfa_auth_user');
      window.location.href = '/login?expired=1';
    }

    return Promise.reject(errorResponse);
  }
);

export const authService = {
  login: (credentials) => api.post('/auth/login', credentials),
  getMe: () => api.get('/auth/me'),
  logout: () => api.post('/auth/logout'),
};

export const publicService = {
  getProperties: () => api.get('/public/properties'),
  getPropertyById: (id) => api.get(`/public/properties/${id}`),
  getRoomTypes: (propertyId) => api.get(`/public/properties/${propertyId}/room-types`),
  getApartments: (propertyId, params = {}) => api.get('/public/apartments', { params: { propertyId, ...params } }),
  getApartmentById: (id) => api.get(`/public/apartments/${id}`),
  checkAvailability: (data) => api.post('/public/check-availability', data),
  getQuote: (data) => api.post('/public/quote', data),
  getPaymentConfig: () => api.get('/public/payment-config'),
  uploadPaymentProof: (data) => api.post('/public/upload-proof', data),
  createBooking: (data) => api.post('/public/booking', data),
  createEventBooking: (data) => api.post('/public/event-bookings', data),
  trackBooking: (data) => api.post('/public/booking-tracking/lookup', data),
  cancelBooking: (data) => api.post('/public/booking-tracking/cancel', data),
  requestRoomChange: (data) => api.post('/public/booking-tracking/change-room', data),
  getAnnouncements: (params) => api.get('/public/announcements', { params }),
  verifyBooking: (data) => api.post('/public/booking-lookup', data),
};

export const systemService = {
  checkHealth: () => api.get('/health'),
  ping: () => api.get('/health/ping'),
  getSystemInfo: () => api.get('/system/info'),
  getSettings: () => api.get('/system/settings'),
  updateSettings: (data) => api.put('/system/settings', data),
  getOperationsOverview: () => api.get('/system/operations/overview'),
  getMigrationCatalog: () => api.get('/system/operations/migrations'),
  toggleModule: (moduleId, data) => api.put('/system/operations/modules/' + moduleId + '/toggle', data),
  createBackupSnapshot: () => api.post('/system/operations/backup'),
};

export const searchService = {
  search: (query, propertyId, type) =>
    api.get('/search', { params: { q: query, propertyId, type } }),
};

export const propertyService = {
  getAll: (params) => api.get('/properties', { params }),
  getById: (id) => api.get(`/properties/${id}`),
  getHierarchy: (id) => api.get(`/properties/${id}/hierarchy`),
  create: (data) => api.post('/properties', data),
  update: (id, data) => api.put(`/properties/${id}`, data),
  updateStatus: (id, data) => api.patch(`/properties/${id}/status`, data),
  archive: (id, mode = 'archive') => api.delete(`/properties/${id}`, { params: { mode } }),
  requestDeletion: (id, data) => api.post(`/properties/${id}/deletion-request`, data),
  getDeletionRequests: () => api.get('/properties/deletion-requests'),
  reviewDeletionRequest: (requestId, data) => api.post(`/properties/deletion-requests/${requestId}/review`, data),
  submitForApproval: (id) => api.post(`/properties/${id}/submit-approval`),
  getApartments: (id) => api.get(`/properties/${id}/apartments`),
  // Property media endpoints use the same `images` envelope as the
  // dedicated propertyMediaService. Keep this contract consistent so the
  // controller receives the actual media array, not { media: [...] }.
  uploadMedia: (id, media) => api.post(`/properties/${id}/media`, { images: media }),
  getMedia: (id) => api.get(`/properties/${id}/media`),
  setFeaturedHero: (id) => api.patch(`/properties/${id}/featured-hero`),
  saveAmenities: (id, amenities) => api.post(`/properties/${id}/amenities`, { amenities }),
  getAmenities: (id) => api.get(`/properties/${id}/amenities`),
  getAssignments: () => api.get('/properties/assignments'),
  assignUser: (data) => api.post('/properties/assignments', data),
  removeAssignment: (userId, propertyId) => api.delete(`/properties/assignments/${userId}/${propertyId}`),
};

export const eventSpaceService = {
  list: (propertyId) => api.get(`/event-spaces/property/${propertyId}`),
  get: (id) => api.get(`/event-spaces/${id}`),
  create: (propertyId, data) => api.post(`/event-spaces/property/${propertyId}`, data),
  update: (id, data) => api.put(`/event-spaces/${id}`, data),
  uploadMedia: (id, mediaItems) => api.post(`/event-spaces/${id}/media`, { images: mediaItems }),
  getMedia: (id) => api.get(`/event-spaces/${id}/media`),
};

export const eventBookingService = {
  list: (params) => api.get('/event-bookings', { params }),
  create: (data) => api.post('/event-bookings', data),
};

export const propertySubmissionService = {
  getSubmissions: (params) => api.get('/properties/submissions', { params }),
  getSubmissionById: (id) => api.get(`/properties/submissions/${id}`),
  getSubmissionDocument: (id) => api.get(`/properties/submissions/${id}/document`),
  downloadSubmissionPdf: (id) => api.get(`/properties/submissions/${id}/pdf`, { responseType: 'blob' }),
  createSubmission: (data) => api.post('/properties/submissions', data),
  reviewSubmission: (id, data) => api.post(`/properties/submissions/${id}/review`, data),
  publishSubmission: (id) => api.post(`/properties/submissions/${id}/publish`),
};

export const internalSpacesService = {
  getSpaces: (apartmentId) => api.get(`/apartments/${apartmentId}/spaces`),
  createSpace: (apartmentId, data) => api.post(`/apartments/${apartmentId}/spaces`, data),
  updateSpace: (spaceId, data) => api.put(`/apartments/spaces/${spaceId}`, data),
  deleteSpace: (spaceId) => api.delete(`/apartments/spaces/${spaceId}`),
  uploadMedia: (spaceId, mediaItems) => api.post(`/apartments/spaces/${spaceId}/media`, { images: mediaItems }),
  deleteMedia: (spaceId, mediaId) => api.delete(`/apartments/spaces/${spaceId}/media/${mediaId}`),
};

export const apartmentService = {
  getAll: (params) => api.get('/apartments', { params }),
  getById: (id) => api.get(`/apartments/${id}`),
  create: (data) => api.post('/apartments', data),
  update: (id, data) => api.put(`/apartments/${id}`, data),
  updateStatus: (id, data) => api.patch(`/apartments/${id}/status`, data),
  archive: (id, mode = 'archive') => api.delete(`/apartments/${id}`, { params: { mode } }),
  updateReadiness: (id, data) => api.patch(`/apartments/${id}/readiness`, data),
  checkAvailability: (id, params) => api.get(`/apartments/${id}/availability`, { params }),
  getBlockedPeriods: (id) => api.get(`/apartments/${id}/blocked-periods`),
  addBlockedPeriod: (id, data) => api.post(`/apartments/${id}/blocked-periods`, data),
  deleteBlockedPeriod: (id, blockId) => api.delete(`/apartments/${id}/blocked-periods/${blockId}`),
  uploadMedia: (id, media) => api.post(`/apartments/${id}/media`, { media }),
  getMedia: (id) => api.get(`/apartments/${id}/media`),
  setCoverMedia: (id, mediaId) => api.patch(`/apartments/${id}/media/${mediaId}/cover`),
  reorderMedia: (id, orderedIds) => api.put(`/apartments/${id}/media/reorder`, { orderedIds }),
  publishMedia: (id, mediaId, isPublished = true) => api.patch(`/apartments/${id}/media/${mediaId}/publish`, { isPublished }),
  deleteMedia: (id, mediaId) => api.delete(`/apartments/${id}/media/${mediaId}`),
  saveAmenities: (id, amenities) => api.post(`/apartments/${id}/amenities`, { amenities }),
  getAmenities: (id) => api.get(`/apartments/${id}/amenities`),
};

export const reservationService = {
  getAll: (params) => api.get('/reservations', { params }),
  getById: (id) => api.get(`/reservations/${id}`),
  create: (data) => api.post('/reservations', data),
  update: (id, data) => api.put(`/reservations/${id}`, data),
  confirm: (id) => api.post(`/reservations/${id}/confirm`),
  cancel: (id, data) => api.post(`/reservations/${id}/cancel`, data),
  checkIn: (id) => api.post(`/reservations/${id}/check-in`),
  checkOut: (id) => api.post(`/reservations/${id}/check-out`),
  noShow: (id, data) => api.post(`/reservations/${id}/no-show`, data),
  getHistory: (id) => api.get(`/reservations/${id}/history`),
};

export const calendarService = {
  getEvents: (params) => api.get('/calendar', { params }),
  getAvailability: (params) => api.get('/calendar/availability', { params }),
};

export const frontOfficeService = {
  getArrivals: (params) => api.get('/front-office/arrivals', { params }),
  getDepartures: (params) => api.get('/front-office/departures', { params }),
  getCurrentGuests: (params) => api.get('/front-office/current-guests', { params }),
  getPendingBookings: (params) => api.get('/front-office/pending-bookings', { params }),
  getUnclaimedBookings: (params) => api.get('/front-office/unclaimed-bookings', { params }),
  getLiveOperationalFeed: (params) => api.get('/front-office/live-feed', { params }),
  getStats: (params) => api.get('/front-office/stats', { params }),
  acceptReservation: (id) => api.post(`/front-office/reservations/${id}/accept`),
  claimReservation: (reservationId) => api.post('/front-office/claim', { reservationId }),
  approveReservation: (id) => api.post(`/front-office/reservations/${id}/approve`),
  declineReservation: (id, data) => api.post(`/front-office/reservations/${id}/decline`, data),
  getPaymentProofUrl: (id) => `/api/v1/front-office/reservations/${id}/payment-proof`,
  checkIn: (id) => api.post(`/front-office/reservations/${id}/check-in`),
  checkOut: (id) => api.post(`/front-office/reservations/${id}/check-out`),
  noShow: (id, data) => api.post(`/front-office/reservations/${id}/no-show`, data),
  clockIn: (propertyId) => api.post('/front-office/shift/clock-in', { propertyId }),
  clockOut: () => api.post('/front-office/shift/clock-out'),
  updateAvailability: (availabilityStatus) => api.patch('/front-office/availability', { availabilityStatus }),
  searchBookings: (params) => api.get('/front-office/search', { params }),
  reassignBooking: (id, data) => api.post(`/front-office/reservations/${id}/reassign`, data),
  getDocumentTypes: () => api.get('/front-office/document-types'),
  getReadiness: (id) => api.get(`/front-office/reservations/${id}/readiness`),
  getCheckinSession: (id) => api.get(`/front-office/reservations/${id}/checkin-session`),
  upsertCheckinSession: (id, data) => api.post(`/front-office/reservations/${id}/checkin-session`, data),
  listDocuments: (id) => api.get(`/front-office/reservations/${id}/documents`),
  uploadDocument: (id, data) => api.post(`/front-office/reservations/${id}/documents`, data),
  getDocumentFileUrl: (docId) => `/api/v1/front-office/documents/${docId}/file`,
  getPaymentRefs: (id) => api.get(`/front-office/reservations/${id}/payment-refs`),
  recordPaymentRef: (id, data) => api.post(`/front-office/reservations/${id}/payment-refs`, data),
};

export const contactService = {
  submitInquiry: (data) => api.post('/contact/submit', data),
  lookupByAccessCode: (data) => api.post('/contact/lookup', data),
  getClientInquiryDetail: (token) => api.get(`/contact/inquiry/${encodeURIComponent(token)}/detail`),
  addClientMessage: (token, data) => api.post(`/contact/inquiry/${encodeURIComponent(token)}/messages`, data),
  submitClientFeedback: (token, data) => api.post(`/contact/inquiry/${encodeURIComponent(token)}/feedback`, data),
  listInquiries: (params) => api.get('/contact/manage', { params }),
  getInquiryById: (id) => api.get(`/contact/manage/${id}`),
  claimInquiry: (id) => api.post(`/contact/manage/${id}/claim`),
  assignInquiry: (id, data) => api.post(`/contact/manage/${id}/assign`, data),
  addStaffMessage: (id, data) => api.post(`/contact/manage/${id}/messages`, data),
  closeInquiry: (id, data) => api.post(`/contact/manage/${id}/close`, data),
  reopenInquiry: (id, data) => api.post(`/contact/manage/${id}/reopen`, data),
};

export const ownerOperationsService = {
  getDashboard: () => api.get('/owner-operations/dashboard'),
  listStaff: (params) => api.get('/owner-operations/staff', { params }),
  createStaff: (data) => api.post('/owner-operations/staff', data),
  updateStaff: (id, data) => api.put(`/owner-operations/staff/${id}`, data),
  getOperations: () => api.get('/owner-operations/operations'),
  previewAssignAll: (id) => api.get(`/owner-operations/staff/${id}/assign-all-preview`),
  assignAll: (id, data) => api.post(`/owner-operations/staff/${id}/assign-all`, data),
  assignOperations: (data) => api.post('/owner-operations/assignments', data),
  unassignOperation: (operationKey, data) => api.delete(`/owner-operations/assignments/${encodeURIComponent(operationKey)}`, { data }),
  getHistory: (params) => api.get('/owner-operations/history', { params }),
};

export const extensionService = {
  publicRequest: (data) => api.post('/extensions/public/request', data),
  publicLookup: (data) => api.post('/extensions/public/lookup', data),
  publicRespond: (reference, data) => api.post(`/extensions/public/${encodeURIComponent(reference)}/respond`, data),
  publicPaymentProof: (reference, data) => api.post(`/extensions/public/${encodeURIComponent(reference)}/payment-proof`, data),
  list: (params) => api.get('/extensions', { params }),
  getOverdue: (params) => api.get('/extensions/overdue', { params }),
  getMetrics: (params) => api.get('/extensions/metrics', { params }),
  create: (data) => api.post('/extensions', data),
  getById: (id) => api.get(`/extensions/${id}`),
  review: (id, data) => api.post(`/extensions/${id}/review`, data),
  respondOnBehalf: (id, data) => api.post(`/extensions/${id}/respond`, data),
  processPayment: (id, data) => api.post(`/extensions/${id}/payment`, data),
  downloadPdf: (id) => api.get(`/extensions/${id}/pdf`, { responseType: 'blob' }),
};

export const receptionistMonitorService = {
  getLiveDashboard: (params) => api.get('/front-office/receptionist-monitor/live', { params }),
  getHistoricalDashboard: (params) => api.get('/front-office/receptionist-monitor/history', { params }),
  getReceptionistLogs: (receptionistId, params) => api.get(`/front-office/receptionist-monitor/receptionist/${receptionistId}`, { params }),
  clockIn: (propertyId) => api.post('/front-office/shift/clock-in', { propertyId }),
  clockOut: () => api.post('/front-office/shift/clock-out'),
  updateAvailability: (availabilityStatus) => api.patch('/front-office/availability', { availabilityStatus }),
};

export const guestService = {
  getAll: (params) => api.get('/guests', { params }),
  getById: (id) => api.get(`/guests/${id}`),
  getReservations: (id) => api.get(`/guests/${id}/reservations`),
  create: (data) => api.post('/guests', data),
  update: (id, data) => api.put(`/guests/${id}`, data),
  getDuplicates: () => api.get('/guests/duplicates'),
  merge: (data) => api.post('/guests/merge', data),
};

export const tenantService = guestService; // Backward-compatible alias

export const inspectionService = {
  getAll: (params) => api.get('/inspections', { params }),
  getById: (id) => api.get(`/inspections/${id}`),
  create: (data) => api.post('/inspections', data),
  update: (id, data) => api.put(`/inspections/${id}`, data),
  complete: (id, data) => api.post(`/inspections/${id}/complete`, data),
};

export const housekeepingService = {
  listTasks: (params) => api.get('/inspections/housekeeping/tasks', { params }),
  getTaskDetail: (taskId) => api.get(`/inspections/housekeeping/tasks/${taskId}`),
  createTask: (data) => api.post('/inspections/housekeeping/tasks', data),
  getEligibleAttendants: (propertyId) => api.get('/inspections/housekeeping/eligible-attendants', { params: { propertyId } }),
  assignTask: (taskId, data) => api.post(`/inspections/housekeeping/tasks/${taskId}/assign`, data),
  acceptTask: (taskId) => api.post(`/inspections/housekeeping/tasks/${taskId}/accept`),
  startCleaning: (taskId) => api.post(`/inspections/housekeeping/tasks/${taskId}/start`),
  updateChecklistItem: (taskId, itemId, isCompleted) =>
    api.patch(`/inspections/housekeeping/tasks/${taskId}/checklist/${itemId}`, { isCompleted }),
  recordProgress: (taskId, data) => api.post(`/inspections/housekeeping/tasks/${taskId}/progress`, data),
  uploadEvidence: (taskId, formData) =>
    api.post(`/inspections/housekeeping/tasks/${taskId}/evidence`, formData, {
      headers: { 'Content-Type': 'multipart/form-data' },
    }),
  getEvidenceBlob: (taskId, evidenceId) =>
    api.get(`/inspections/housekeeping/tasks/${taskId}/evidence/${evidenceId}/stream`, { responseType: 'blob' }),
  submitEvidenceExemption: (taskId, reason) =>
    api.post(`/inspections/housekeeping/tasks/${taskId}/evidence-exemptions`, { reason }),
  reviewEvidenceExemption: (taskId, exemptionId, data) =>
    api.post(`/inspections/housekeeping/tasks/${taskId}/evidence-exemptions/${exemptionId}/review`, data),
  submitForInspection: (taskId, notes) =>
    api.post(`/inspections/housekeeping/tasks/${taskId}/submit-inspection`, { notes }),
  inspectTask: (taskId, data) => api.post(`/inspections/housekeeping/tasks/${taskId}/inspect`, data),
  reportDefect: (taskId, data) => api.post(`/inspections/housekeeping/tasks/${taskId}/report-defect`, data),
  listTemplates: (params) => api.get('/inspections/housekeeping/templates', { params }),
  createTemplate: (data) => api.post('/inspections/housekeeping/templates', data),
  deleteTemplate: (templateId) => api.delete(`/inspections/housekeeping/templates/${templateId}`),
  escalateOverdue: () => api.post('/inspections/housekeeping/escalate-overdue'),
  getReadinessSummary: (params) => api.get('/inspections/housekeeping/readiness-summary', { params }),
  getMetrics: (params) => api.get('/inspections/housekeeping/metrics', { params }),
};

export const inventoryService = {
  listCategories: () => api.get('/inventory/categories'),
  listStores: () => api.get('/inventory/stores'),
  createStore: (data) => api.post('/inventory/stores', data),
  listItems: (params) => api.get('/inventory/items', { params }),
  createItem: (data) => api.post('/inventory/items', data),
  updateItem: (itemId, data) => api.put(`/inventory/items/${itemId}`, data),
  getBalances: (params) => api.get('/inventory/balances', { params }),
  listLedger: (params) => api.get('/inventory/ledger', { params }),
  listAlerts: () => api.get('/inventory/alerts'),
  acknowledgeAlert: (alertId) => api.post(`/inventory/alerts/${alertId}/acknowledge`),
  getReports: (params) => api.get('/inventory/reports', { params }),
  listTransfers: () => api.get('/inventory/transfers'),
  createTransfer: (data) => api.post('/inventory/transfers', data),
  dispatchTransfer: (id) => api.post(`/inventory/transfers/${id}/dispatch`),
  receiveTransfer: (id, data) => api.post(`/inventory/transfers/${id}/receive`, data),
  listAllocations: (params) => api.get('/inventory/allocations', { params }),
  requestMaterial: (data) => api.post('/inventory/allocations', data),
  issueMaterial: (id, data) => api.post(`/inventory/allocations/${id}/issue`, data),
  consumeAndReturn: (id, data) => api.post(`/inventory/allocations/${id}/consume-return`, data),
  listStockCounts: () => api.get('/inventory/stock-counts'),
  createStockCount: (data) => api.post('/inventory/stock-counts', data),
  approveStockCount: (id, data) => api.post(`/inventory/stock-counts/${id}/approve`, data),
  listSuppliers: () => api.get('/inventory/suppliers'),
  createSupplier: (data) => api.post('/inventory/suppliers', data),
  updateSupplier: (id, data) => api.put(`/inventory/suppliers/${id}`, data),
  getApprovalLimit: () => api.get('/inventory/procurement/approval-limit'),
  listPRs: () => api.get('/inventory/purchase-requests'),
  createPR: (data) => api.post('/inventory/purchase-requests', data),
  submitPR: (id) => api.post(`/inventory/purchase-requests/${id}/submit`),
  reviewPR: (id, data) => api.post(`/inventory/purchase-requests/${id}/review`, data),
  createPOFromPR: (prId, data) => api.post(`/inventory/purchase-requests/${prId}/create-po`, data),
  listPOs: () => api.get('/inventory/purchase-orders'),
  approvePO: (id) => api.post(`/inventory/purchase-orders/${id}/approve`),
  sendPO: (id) => api.post(`/inventory/purchase-orders/${id}/send`),
  getPOPdfBlob: (id) => api.get(`/inventory/purchase-orders/${id}/pdf`, { responseType: 'blob' }),
  recordGRN: (poId, data) => api.post(`/inventory/purchase-orders/${poId}/receive`, data),
  listGRNs: () => api.get('/inventory/goods-receipts'),
  listInvoices: () => api.get('/inventory/invoices'),
  recordInvoice: (data) => api.post('/inventory/invoices', data),
  createExpenseFromInvoice: (id) => api.post(`/inventory/invoices/${id}/create-expense`),
};

export const reportService = {
  getReservations: (params) => api.get('/reports/reservations', { params }),
  getFinancial: (params) => api.get('/reports/financial', { params }),
  getPayments: (params) => api.get('/reports/payments', { params }),
  getExpenses: (params) => api.get('/reports/expenses', { params }),
  getAgents: (params) => api.get('/reports/agents', { params }),
  getCommissions: (params) => api.get('/reports/commissions', { params }),
  getMaintenance: (params) => api.get('/reports/maintenance', { params }),
  getInspections: (params) => api.get('/reports/inspections', { params }),
  downloadCSV: (type, filename, params = {}) => {
    const fallback = filename || buildDownloadFilename({ title: `${type}_Report`, startDate: params.fromDate, endDate: params.toDate, extension: 'csv' });
    return api.get(`/reports/${type}`, { params: { ...params, format: 'csv' }, responseType: 'blob' }).then((res) => {
      const resolvedName = extractFilenameFromHeaders(res.headers, fallback);
      const url = window.URL.createObjectURL(new Blob([res.data], { type: 'text/csv;charset=utf-8;' }));
      const link = document.createElement('a');
      link.href = url;
      link.setAttribute('download', resolvedName);
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.URL.revokeObjectURL(url);
    });
  },
  downloadPDF: (type = 'financial', filename, params = {}) => {
    let actualType = type;
    let actualFilename = filename;
    if (typeof type === 'string' && type.endsWith('.pdf')) {
      actualType = 'financial';
      actualFilename = type;
    }
    const fallback = actualFilename || buildDownloadFilename({ title: `${actualType}_Executive_Summary`, startDate: params.fromDate, endDate: params.toDate, extension: 'pdf' });
    return api.get(`/reports/${actualType}`, { params: { ...params, format: 'pdf' }, responseType: 'blob' }).then((res) => {
      const resolvedName = extractFilenameFromHeaders(res.headers, fallback);
      const url = window.URL.createObjectURL(new Blob([res.data], { type: 'application/pdf' }));
      const link = document.createElement('a');
      link.href = url;
      link.setAttribute('download', resolvedName);
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.URL.revokeObjectURL(url);
    });
  },

  // Central Operational Reporting Engine
  getOperationalDaily: (params) => api.get('/reports/operational/daily', { params }),
  getOperationalMonthly: (params) => api.get('/reports/operational/monthly', { params }),
  finalizeOperationalSnapshot: (data) => api.post('/reports/operational/finalize', data),
  requestOperationalReport: (data) => api.post('/reports/operational/requests', data),
  listOperationalReportRequests: (params) => api.get('/reports/operational/requests', { params }),
  downloadOperationalPdf: (params = {}, filename) => {
    const fallback = filename || buildDownloadFilename({ title: 'Operational_Report', asOfDate: params.date, month: params.month, extension: 'pdf' });
    return api.get('/reports/operational/pdf', { params, responseType: 'blob' }).then((res) => {
      const resolvedName = extractFilenameFromHeaders(res.headers, fallback);
      const url = window.URL.createObjectURL(new Blob([res.data], { type: 'application/pdf' }));
      const link = document.createElement('a');
      link.href = url;
      link.setAttribute('download', resolvedName);
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.URL.revokeObjectURL(url);
    });
  },
  openOperationalPdfInTab: (params = {}) => {
    return api.get('/reports/operational/pdf', { params, responseType: 'blob' }).then((res) => {
      const url = window.URL.createObjectURL(new Blob([res.data], { type: 'application/pdf' }));
      window.open(url, '_blank');
    });
  },
};

export const auditService = {
  getLogs: (params) => api.get('/audit', { params }),
};

export const accessService = {
  getCapabilities: (params) => api.get('/access/capabilities', { params }),
  updateCapability: (key, data) => api.post('/access/capabilities/update', { capabilityName: key, ...data }),
  getApprovalRequests: (params) => api.get('/access/approvals', { params }),
  respondApprovalRequest: (id, data) => api.post(`/access/approvals/${id}/review`, data),
  forceOverride: (data) => api.post('/access/overrides/force', {
    ...data,
    confirmation: data?.confirmation || data?.confirmationPhrase,
    reason: data?.reason || data?.justification,
  }),
  requestApproval: (data) => api.post('/access/overrides/request', data),
  getOverrides: (params) => api.get('/access/overrides', { params }),
};

export const paymentService = {
  getTransactions: (params) => api.get('/payments', { params }),
  getById: (id) => api.get(`/payments/${id}`),
  processPayment: (data) => api.post('/payments/process', data),
  refund: (id, data) => api.post(`/payments/${id}/refund`, data),
  getGateways: () => api.get('/payments/gateways'),
};

export const maintenanceService = {
  getAll: (params) => api.get('/maintenance', { params }),
  getStats: (params) => api.get('/maintenance/stats', { params }),
  getById: (id) => api.get(`/maintenance/${id}`),
  create: (data) => api.post('/maintenance', data),
  update: (id, data) => api.patch(`/maintenance/${id}`, data),
  assign: (id, data) => api.post(`/maintenance/${id}/assign`, data),
  start: (id) => api.post(`/maintenance/${id}/start`),
  resolve: (id, data) => api.post(`/maintenance/${id}/resolve`, data),
  cancel: (id, data) => api.post(`/maintenance/${id}/cancel`, data),
  delete: (id) => api.delete(`/maintenance/${id}`),
  getEligibleTechnicians: (params) =>
    api.get('/maintenance/eligible-technicians', {
      params: typeof params === 'object' && params !== null ? params : { propertyId: params },
    }),
  uploadEvidence: (id, data) => api.post(`/maintenance/${id}/evidence`, data),
  listEvidence: (id) => api.get(`/maintenance/${id}/evidence`),
  streamEvidence: (id, evidenceId) =>
    api.get(`/maintenance/${id}/evidence/${evidenceId}/stream`, { responseType: 'blob' }),
  deleteEvidence: (id, evidenceId, data = {}) =>
    api.delete(`/maintenance/${id}/evidence/${evidenceId}`, { data }),
  documentExemption: (id, data) =>
    api.post(`/maintenance/${id}/evidence`, { isExemption: true, ...data }),
  // Stage 2.5B Dispatch & Field Execution
  getIdentityCandidates: () => api.get('/maintenance/identity-mappings/candidates'),
  confirmIdentityMapping: (data) => api.post('/maintenance/identity-mappings/confirm', data),
  unlinkIdentityMapping: (data) => api.post('/maintenance/identity-mappings/unlink', data),
  getMyAssignments: () => api.get('/maintenance/my-assignments'),
  getOverdueDispatches: (params) => api.get('/maintenance/overdue', { params }),
  getExecutionTimeline: (id) => api.get(`/maintenance/${id}/execution-timeline`),
  acceptDispatch: (id) => api.post(`/maintenance/${id}/dispatch/accept`),
  rejectDispatch: (id, data) => api.post(`/maintenance/${id}/dispatch/reject`, data),
  recordArrival: (id, data) => api.post(`/maintenance/${id}/arrival`, data),
  submitGeofenceException: (id, data) => api.post(`/maintenance/${id}/geofence-exceptions`, data),
  reviewGeofenceException: (id, exId, data) => api.post(`/maintenance/${id}/geofence-exceptions/${exId}/review`, data),
  recordProgress: (id, data) => api.post(`/maintenance/${id}/progress`, data),
  submitEvidenceExemption: (id, data) => api.post(`/maintenance/${id}/evidence-exemptions`, data),
  reviewEvidenceExemption: (id, exId, data) => api.post(`/maintenance/${id}/evidence-exemptions/${exId}/review`, data),
  submitCompletionReport: (id, data) => api.post(`/maintenance/${id}/completion-submit`, data),
  escalateDispatch: (id, data) => api.post(`/maintenance/${id}/escalate`, data),
};

export const expenseService = {
  getAll: (params) => api.get('/expenses', { params }),
  getStats: (params) => api.get('/expenses/stats', { params }),
  getById: (id) => api.get(`/expenses/${id}`),
  create: (data) => api.post('/expenses', data),
  update: (id, data) => api.put(`/expenses/${id}`, data),
  approve: (id) => api.post(`/expenses/${id}/approve`),
  void: (id, data) => api.post(`/expenses/${id}/void`, data),
};

export const financialService = {
  getOverview: (params) => api.get('/financial/overview', { params }),
  getMyContribution: (params) => api.get('/financial/my-contribution', { params }),
  getStaffOptions: (params) => api.get('/financial/staff-options', { params }),
  getReservationAttribution: (reservationId) => api.get(`/financial/reservations/${reservationId}/attribution`),
  requestAttributionTransfer: (reservationId, data) => api.post(`/financial/reservations/${reservationId}/attribution/transfer-requests`, data),
  listAttributionTransferRequests: (params) => api.get('/financial/attribution/transfer-requests', { params }),
  reviewAttributionTransfer: (requestId, data) => api.post(`/financial/attribution/transfer-requests/${requestId}/review`, data),
  listUnattributedBookings: (params) => api.get('/financial/attribution/unattributed', { params }),
  getHistoricalReviewDashboard: (params) => api.get('/financial/attribution/historical-reviews', { params }),
  getHistoricalReviewEvidence: (reservationId) => api.get(`/financial/attribution/historical-reviews/${reservationId}`),
  startHistoricalInvestigation: (reservationId) => api.post(`/financial/attribution/historical-reviews/${reservationId}/start`),
  submitHistoricalProposal: (reservationId, data) => api.post(`/financial/attribution/historical-reviews/${reservationId}/propose`, data),
  decideHistoricalProposal: (reservationId, data) => api.post(`/financial/attribution/historical-reviews/${reservationId}/decision`, data),
  closeHistoricalUnattributed: (reservationId, data) => api.post(`/financial/attribution/historical-reviews/${reservationId}/close-unattributed`, data),
  getLedger: (params) => api.get('/financial/ledger', { params }),
  getIncomeStatement: (params) => api.get('/financial/income-statement', { params }),
  getBalanceSheet: (params) => api.get('/financial/balance-sheet', { params }),
  getCashFlow: (params) => api.get('/financial/cash-flow', { params }),
  getReceivables: (params) => api.get('/financial/receivables', { params }),
  getRefundsReconciliation: (params) => api.get('/financial/refunds-reconciliation', { params }),
  // Stage 3.0 Financial Control, Revenue, Reconciliation, AP/AR, Budgets & Reports
  getStage30Revenue: (params) => api.get('/financial/stage30/revenue', { params }),
  listStage30Reconciliations: (params) => api.get('/financial/stage30/reconciliations', { params }),
  reconcileStage30Payment: (paymentId, data) => api.post(`/financial/stage30/reconciliations/${paymentId}/reconcile`, data),
  resolveStage30Discrepancy: (paymentId, data) => api.post(`/financial/stage30/reconciliations/${paymentId}/resolve`, data),
  getStage30Receivables: (params) => api.get('/financial/stage30/receivables', { params }),
  listStage30Payables: (params) => api.get('/financial/stage30/payables', { params }),
  payStage30Invoice: (invoiceId, data) => api.post(`/financial/stage30/payables/${invoiceId}/pay`, data),
  getStage30CashFlow: (params) => api.get('/financial/stage30/cash-flow', { params }),
  getStage30PropertyPnL: (params) => api.get('/financial/stage30/property-pnl', { params }),
  listStage30Budgets: (params) => api.get('/financial/stage30/budgets', { params }),
  createStage30Budget: (data) => api.post('/financial/stage30/budgets', data),
  reviewStage30Budget: (budgetId, data) => api.post(`/financial/stage30/budgets/${budgetId}/review`, data),
  reviseStage30Budget: (budgetId, data) => api.post(`/financial/stage30/budgets/${budgetId}/revise`, data),
  getStage30Report: (params) => api.get('/financial/stage30/reports', { params }),
  exportStage30ReportBlob: (params) => api.get('/financial/stage30/reports/export', { params, responseType: 'blob' }),
};

export const accountingService = {
  getTrialBalanceSummary: (params) => api.get('/accounting/trial-balance-summary', { params }),
  getLedger: (params) => api.get('/accounting/ledger', { params }),
  getAccounts: (params) => api.get('/accounting/accounts', { params }),
  getPeriods: (params) => api.get('/accounting/periods', { params }),
  getAccountById: (id) => api.get(`/accounting/accounts/${id}`),
  getIncomeStatement: (params) => api.get('/accounting/reports/income-statement', { params }),
  getBalanceSheet: (params) => api.get('/accounting/reports/balance-sheet', { params }),
  getCashFlow: (params) => api.get('/accounting/reports/cash-flow', { params }),
  getReceivables: (params) => api.get('/accounting/reports/receivables', { params }),
  getRefundsReconciliation: (params) => api.get('/accounting/reports/refunds-reconciliation', { params }),
  // Stage 3.1 Accounting Operations, Subledger & Historical Reconciliation
  getStage31Readiness: (params) => api.get('/accounting/stage31/readiness', { params }),
  scanHistoricalReconciliation: () => api.post('/accounting/stage31/historical-reconciliation/scan'),
  listHistoricalReconciliation: (params) => api.get('/accounting/stage31/historical-reconciliation', { params }),
  reviewHistoricalItem: (id, data) => api.post(`/accounting/stage31/historical-reconciliation/${id}/review`, data),
  listOpeningBalances: (params) => api.get('/accounting/stage31/opening-balances', { params }),
  createOpeningBalance: (data) => api.post('/accounting/stage31/opening-balances', data),
  submitOpeningBalance: (id) => api.post(`/accounting/stage31/opening-balances/${id}/submit`),
  reviewOpeningBalance: (id, data) => api.post(`/accounting/stage31/opening-balances/${id}/review`, data),
  postOpeningBalance: (id) => api.post(`/accounting/stage31/opening-balances/${id}/post`),
  runSubledgerReconciliation: (params) => api.post('/accounting/stage31/subledger-reconciliation/run', null, { params }),
  listPostingRecords: (params) => api.get('/accounting/posting-records', { params }),
  listPostingExceptions: (params) => api.get('/accounting/posting-exceptions', { params }),
  listAccountMappings: () => api.get('/accounting/account-mappings'),
  closePeriod: (id) => api.post(`/accounting/periods/${id}/close`),
  // Stage 3.2 Financial Close, Adjustments & Tax Compliance
  getStage32CloseDashboard: (params) => api.get('/accounting/stage32/close-dashboard', { params }),
  runStage32PreClose: (periodId) => api.post(`/accounting/stage32/periods/${periodId}/pre-close`),
  closeStage32Period: (periodId, data) => api.post(`/accounting/stage32/periods/${periodId}/close`, data),
  reopenStage32Period: (periodId, data) => api.post(`/accounting/stage32/periods/${periodId}/reopen`, data),
  createStage32Adjustment: (data) => api.post('/accounting/stage32/adjustments', data),
  listStage32TaxConfigs: () => api.get('/accounting/stage32/tax-configs'),
  upsertStage32TaxConfig: (data) => api.post('/accounting/stage32/tax-configs', data),
  getStage32TaxSummary: (params) => api.get('/accounting/stage32/tax-summary', { params }),
};

export const bookingAuthService = {
  verifyBooking: (data) => api.post('/booking-authentication/verify', data),
  lookupByQuery: (params) => api.get('/booking-authentication/lookup', { params }),
};

export const communicationService = {
  getAll: (params) => api.get('/communications', { params }),
  getById: (id) => api.get(`/communications/${id}`),
  create: (data) => api.post('/communications', data),
  update: (id, data) => api.put(`/communications/${id}`, data),
  submit: (id) => api.post(`/communications/${id}/submit`),
  approve: (id, data) => api.post(`/communications/${id}/approve`, data),
  reject: (id, data) => api.post(`/communications/${id}/reject`, data),
  send: (id) => api.post(`/communications/${id}/send`),
  getTemplates: () => api.get('/communications/templates'),
};

export const notificationService = {
  getAll: (params) => api.get('/notifications', { params }),
  getUnreadCount: () => api.get('/notifications/unread-count'),
  markAsRead: (id) => api.put(`/notifications/${id}/read`),
  markAllAsRead: () => api.post('/notifications/read-all'),
  getPreferences: () => api.get('/notifications/preferences'),
  updatePreferences: (data) => api.put('/notifications/preferences', data),
};

export const announcementService = {
  getAll: (params) => api.get('/announcements', { params }),
  getActive: (params) => api.get('/announcements/active', { params }),
  create: (data) => api.post('/announcements', data),
  toggle: (id, isActive) => api.patch(`/announcements/${id}/toggle`, { isActive }),
};

export const publicBookingService = {
  getLandingAnnouncements: (params) => api.get('/public/announcements', { params }),
  lookupBooking: (data) => api.post('/public/booking-lookup', data),
};

export const agentService = {
  getAll: (params) => api.get('/agents', { params }),
  getById: (id) => api.get(`/agents/${id}`),
  getClients: (id) => api.get(`/agents/${id}/clients`),
  getPerformance: (id) => api.get(`/agents/${id}/performance`),
  create: (data) => api.post('/agents', data),
  update: (id, data) => api.put(`/agents/${id}`, data),
  updateStatus: (id, status) => api.patch(`/agents/${id}/status`, { status }),
  delete: (id) => api.delete(`/agents/${id}`),
};

export const commissionService = {
  getAll: (params) => api.get('/commissions', { params }),
  getSummary: (params) => api.get('/commissions/summary', { params }),
  getById: (id) => api.get(`/commissions/${id}`),
  calculate: (data) => api.post('/commissions/calculate', data),
  approve: (id) => api.patch(`/commissions/${id}/approve`),
  payout: (id, data) => api.post(`/commissions/${id}/payout`, data),
  void: (id, data) => api.patch(`/commissions/${id}/void`, data),
};

export const analyticsService = {
  getOverview: (params) => api.get('/analytics/overview', { params }),
  getReservations: (params) => api.get('/analytics/reservations', { params }),
  getApartments: (params) => api.get('/analytics/apartments', { params }),
  getAgents: (params) => api.get('/analytics/agents', { params }),
  getOperations: (params) => api.get('/analytics/operations', { params }),
  // Stage 2.8 Consolidated Operations Intelligence
  getExecutive: (params) => api.get('/analytics/stage28/executive', { params }),
  getPropertyComparison: (params) => api.get('/analytics/stage28/properties', { params }),
  getPropertyPerformanceCandles: (params) => api.get('/analytics/stage28/property-performance-candles', { params }),
  getHousekeeping: (params) => api.get('/analytics/stage28/housekeeping', { params }),
  getMaintenance: (params) => api.get('/analytics/stage28/maintenance', { params }),
  getWorkforce: (params) => api.get('/analytics/stage28/workforce', { params }),
  getInventoryProcurement: (params) => api.get('/analytics/stage28/inventory-procurement', { params }),
  getFinancialCost: (params) => api.get('/analytics/stage28/financial', { params }),
  getBottlenecks: (params) => api.get('/analytics/stage28/bottlenecks', { params }),
  getFrontOffice: (params) => api.get('/analytics/stage28/front-office', { params }),
  getMyPerformance: () => api.get('/analytics/stage28/my-performance'),
  exportReportBlob: (params) => api.get('/analytics/stage28/export', { params, responseType: 'blob' }),
};



export const employeeService = {
  getAll: (params) => api.get('/employees', { params }),
  getEmployees: (params) => api.get('/employees', { params }),
  getStats: (params) => api.get('/employees/stats', { params }),
  getById: (id) => api.get(`/employees/${id}`),
  create: (data) => api.post('/employees', data),
  update: (id, data) => api.put(`/employees/${id}`, data),
  updateStatus: (id, statusOrData) => {
    const payload = typeof statusOrData === 'string' ? { employment_status: statusOrData } : statusOrData;
    return api.put(`/employees/${id}/status`, payload);
  },
  uploadPhoto: (id, data) => api.post(`/employees/${id}/photo`, data),
  uploadMyPhoto: (data) => api.post('/employees/me/photo', data),
  dismissWelcomePopup: () => api.post('/employees/me/welcome-dismiss'),
  listOnboardingRequests: (params) => api.get('/employees/onboarding-requests', { params }),
  createOnboardingRequest: (data) => api.post('/employees/onboarding-requests', data),
  reviewOnboardingRequest: (id, data) => api.post(`/employees/onboarding-requests/${id}/review`, data),
  getPerformance: (id, params) => api.get(`/employees/${id}/performance`, { params }),
  getEmployeePerformance: (id, params) => api.get(`/employees/${id}/performance`, { params }),
  getEvaluations: (arg1, arg2) => {
    if (typeof arg1 === 'object' || arg1 === undefined) {
      return api.get('/employees/evaluations', { params: arg1 });
    }
    return api.get(`/employees/${arg1}/evaluations`, { params: arg2 });
  },
  getEvaluationById: (id) => api.get(`/employees/evaluations/${id}`),
  getEvaluationCriteria: () => api.get('/employees/evaluation-criteria'),
  createEvaluation: (data) => api.post('/employees/evaluations', data),
  updateEvaluation: (evalId, data) => api.put(`/employees/evaluations/${evalId}`, data),
  submitEvaluation: (evalId) => api.put(`/employees/evaluations/${evalId}/submit`),
  finalizeEvaluation: (evalId) => api.put(`/employees/evaluations/${evalId}/finalize`),
  getIdCards: (params) => api.get('/employees/id-cards', { params }),
  getEmployeeIdCard: (id) => api.get(`/employees/${id}/id-card`),
  generateIdCard: (empIdOrData, payload = {}) => {
    if (typeof empIdOrData === 'object' && empIdOrData !== null) {
      return api.post('/employees/id-cards/generate', empIdOrData);
    }
    return api.post(`/employees/${empIdOrData}/id-card`, payload);
  },
  reissueIdCard: (id, data = {}) => api.post(`/employees/${id}/id-card/reissue`, data),
  revokeIdCard: (arg1, arg2, arg3 = {}) => {
    if (arg3 && typeof arg3 === 'object' && Object.keys(arg3).length > 0) {
      // Called as revokeIdCard(empId, cardId, data)
      return api.put(`/employees/${arg1}/id-card/${arg2}/revoke`, arg3);
    }
    if (typeof arg2 === 'object') {
      // Called as revokeIdCard(cardId, data)
      return api.put(`/employees/id-cards/${arg1}/revoke`, arg2);
    }
    return api.put(`/employees/id-cards/${arg1}/revoke`, {});
  },
  downloadIdCardPdf: (id) => api.get(`/employees/${id}/id-card/pdf`, { responseType: 'blob' }),
  downloadIdCardPDF: (id) => api.get(`/employees/${id}/id-card/pdf`, { responseType: 'blob' }),
  verifyIdCardToken: (token) => api.get(`/employees/verify-id-card/${token}`),
  getActivities: (arg1, arg2) => {
    if (typeof arg1 === 'object' || arg1 === undefined) {
      return api.get('/employees/activities', { params: arg1 });
    }
    if (arg1 === 'me') {
      return api.get('/employees/me/activities', { params: arg2 });
    }
    return api.get(`/employees/${arg1}/activities`, { params: arg2 });
  },
  logActivity: (arg1, arg2) => {
    if (typeof arg1 === 'object' && arg1 !== null) {
      const empId = arg1.employeeId || arg1.employee_id;
      return api.post(empId ? `/employees/${empId}/activities` : '/employees/activities', arg1);
    }
    return api.post(`/employees/${arg1}/activities`, arg2);
  },
  getMyProfile: () => api.get('/employees/me/profile'),
  updateMyProfile: (data) => api.put('/employees/me/profile', data),
  getMyPerformance: (params) => api.get('/employees/me/performance', { params }),
  getMyActivities: (params) => api.get('/employees/me/activities', { params }),
  getMyEvaluations: (params) => api.get('/employees/me/evaluations', { params }),
  getMyIdCard: () => api.get('/employees/me/id-card'),
};

export const userService = {
  getAll: (params) => api.get('/users', { params }),
  getUsers: (params) => api.get('/users', { params }),
  getById: (id) => api.get(`/users/${id}`),
  create: (data) => api.post('/users', data),
  update: (id, data) => api.put(`/users/${id}`, data),
  deleteOwner: (id) => api.delete(`/users/${id}`),
  getRoles: () => api.get('/users/roles'),
};

export const teamService = userService;

export const propertyMediaService = {
  getMedia: (propertyId) => api.get(`/properties/${propertyId}/media`),
  uploadMedia: (propertyId, mediaItems) => api.post(`/properties/${propertyId}/media`, { images: mediaItems }),
  setCover: (propertyId, mediaId) => api.patch(`/properties/${propertyId}/media/${mediaId}/cover`),
  reorderMedia: (propertyId, orderList) => api.put(`/properties/${propertyId}/media/reorder`, { orderList }),
  publishMedia: (propertyId, mediaId, isPublished) => api.patch(`/properties/${propertyId}/media/${mediaId}/publish`, { isPublished }),
  deleteMedia: (propertyId, mediaId) => api.delete(`/properties/${propertyId}/media/${mediaId}`),
};

export const workforceService = {
  // Templates
  getTemplates: (params) => api.get('/workforce/templates', { params }),
  createTemplate: (data) => api.post('/workforce/templates', data),
  // Rosters
  getRosters: (params) => api.get('/workforce/rosters', { params }),
  createRoster: (data) => api.post('/workforce/rosters', data),
  getRosterById: (id) => api.get(`/workforce/rosters/${id}`),
  publishRoster: (id) => api.post(`/workforce/rosters/${id}/publish`),
  // Shifts
  getShifts: (params) => api.get('/workforce/shifts', { params }),
  scheduleShift: (data) => api.post('/workforce/shifts', data),
  updateShift: (id, data) => api.put(`/workforce/shifts/${id}`, data),
  deleteShift: (id) => api.delete(`/workforce/shifts/${id}`),
  // Availability
  submitAvailability: (data) => api.post('/workforce/availability', data),
  getAvailability: (params) => api.get('/workforce/availability', { params }),
  // Swaps
  requestSwap: (data) => api.post('/workforce/swaps', data),
  getSwaps: (params) => api.get('/workforce/swaps', { params }),
  reviewSwap: (id, data) => api.patch(`/workforce/swaps/${id}/review`, data),
  // Attendance & Time Tracking
  clockIn: (data) => api.post('/workforce/attendance/clock-in', data),
  clockOut: (data) => api.post('/workforce/attendance/clock-out', data),
  startBreak: (data) => api.post('/workforce/attendance/break-start', data),
  endBreak: (data) => api.post('/workforce/attendance/break-end', data),
  getAttendance: (params) => api.get('/workforce/attendance', { params }),
  verifyAttendance: (id, data) => api.patch(`/workforce/attendance/${id}/verify`, data),
  // Attendance Corrections
  requestCorrection: (data) => api.post('/workforce/attendance/corrections', data),
  getCorrections: (params) => api.get('/workforce/attendance/corrections', { params }),
  reviewCorrection: (id, data) => api.patch(`/workforce/attendance/corrections/${id}/review`, data),
  // Leave
  getLeaveCategories: () => api.get('/workforce/leave/categories'),
  getLeaveBalances: (employeeId) => api.get(`/workforce/leave/balances${employeeId ? `/${employeeId}` : ''}`),
  submitLeave: (data) => api.post('/workforce/leave/requests', data),
  getLeaveRequests: (params) => api.get('/workforce/leave/requests', { params }),
  reviewLeave: (id, data) => api.patch(`/workforce/leave/requests/${id}/review`, data),
  // Timesheets
  getTimesheets: (params) => api.get('/workforce/timesheets', { params }),
  exportTimesheetsUrl: (params) => {
    const q = new URLSearchParams(params || {}).toString();
    return `/api/v1/workforce/timesheets/export${q ? `?${q}` : ''}`;
  },
  // Kiosks & Policies
  kioskClock: (data) => api.post('/workforce/attendance/kiosk-clock', data),
  recordManualAttendance: (data) => api.post('/workforce/attendance/manual', data),
  getPolicy: (propertyId) => api.get(`/workforce/attendance/policies${propertyId ? `/${propertyId}` : ''}`),
  updatePolicy: (propertyId, data) => api.put(`/workforce/attendance/policies${propertyId ? `/${propertyId}` : ''}`, data),
  registerKiosk: (data) => api.post('/workforce/kiosks', data),
  listKiosks: (params) => api.get('/workforce/kiosks', { params }),
  updateKioskStatus: (id, data) => api.patch(`/workforce/kiosks/${id}/status`, data),
  rotateKioskSecret: (id, data = {}) => api.post(`/workforce/kiosks/${id}/rotate-secret`, data),
  escalateLeave: (id, data) => api.patch(`/workforce/leave/requests/${id}/escalate`, data),
};

export const operationsService = {
  // Assignments
  listAssignments: (params) => api.get('/workforce/assignments', { params }),
  getAssignmentById: (id) => api.get(`/workforce/assignments/${id}`),
  createAssignment: (data) => api.post('/workforce/assignments', data),
  updateAssignmentStatus: (id, data) => api.patch(`/workforce/assignments/${id}/status`, data),
  getAssignmentPdfUrl: (id) => `/api/v1/workforce/assignments/${id}/pdf`,
  downloadAssignmentPdf: (id, filename) => {
    const fallback = filename || buildDownloadFilename({ title: 'Staff_Assignment_Notice', documentNumber: `ASG-${id}`, extension: 'pdf' });
    return api.get(`/workforce/assignments/${id}/pdf`, { responseType: 'blob' }).then((res) => {
      const resolvedName = extractFilenameFromHeaders(res.headers, fallback);
      const url = window.URL.createObjectURL(new Blob([res.data], { type: 'application/pdf' }));
      const link = document.createElement('a');
      link.href = url;
      link.setAttribute('download', resolvedName);
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.URL.revokeObjectURL(url);
    });
  },

  // Operational Tasks & Blockers
  listTasks: (params) => api.get('/workforce/tasks', { params }),
  getTaskById: (id) => api.get(`/workforce/tasks/${id}`),
  createTask: (data) => api.post('/workforce/tasks', data),
  updateTaskProgress: (id, data) => api.patch(`/workforce/tasks/${id}/progress`, data),
  reportBlocker: (id, data) => api.post(`/workforce/tasks/${id}/blockers`, data),
  resolveBlocker: (blockerId, data) => api.patch(`/workforce/blockers/${blockerId}/resolve`, data),
  reviewTask: (id, data) => api.patch(`/workforce/tasks/${id}/review`, data),

  // Disciplinary & Show-Cause (Owner barred)
  listQueries: (params) => api.get('/workforce/disciplinary/queries', { params }),
  getQueryById: (id) => api.get(`/workforce/disciplinary/queries/${id}`),
  issueQuery: (data) => api.post('/workforce/disciplinary/queries', data),
  submitQueryResponse: (id, data) => api.post(`/workforce/disciplinary/queries/${id}/respond`, data),
  concludeQuery: (id, data) => api.patch(`/workforce/disciplinary/queries/${id}/conclude`, data),
  reviewSanction: (id, data) => api.patch(`/workforce/disciplinary/queries/${id}/sanction-review`, data),

  // Performance Improvement Plans (PIPs) & Positive Recognition (Owner barred)
  listPips: (params) => api.get('/workforce/disciplinary/pips', { params }),
  createPip: (data) => api.post('/workforce/disciplinary/pips', data),
  updatePip: (id, data) => api.patch(`/workforce/disciplinary/pips/${id}`, data),

  // Admin Directives & Manager Execution Plans
  listDirectives: (params) => api.get('/workforce/directives', { params }),
  getDirectiveById: (id) => api.get(`/workforce/directives/${id}`),
  createDirective: (data) => api.post('/workforce/directives', data),
  submitDirectivePlan: (id, data) => api.post(`/workforce/directives/${id}/plan`, data),
  updateDirectiveStatus: (id, data) => api.patch(`/workforce/directives/${id}/status`, data),

  // Staff Reports & Manager Non-Destructive Review
  listStaffReports: (params) => api.get('/workforce/staff-reports', { params }),
  getStaffReportById: (id) => api.get(`/workforce/staff-reports/${id}`),
  submitStaffReport: (data) => api.post('/workforce/staff-reports', data),
  reviewStaffReport: (id, data) => api.patch(`/workforce/staff-reports/${id}/review`, data),

  // Performance Engine
  getPerformanceConfig: () => api.get('/workforce/performance/weights'),
  updatePerformanceConfig: (data) => api.put('/workforce/performance/weights', data),
  getPersonalPerformance: (params) => api.get('/workforce/performance/personal', { params }),
  getStaffPerformance: (userId, params) => api.get(`/workforce/performance/staff/${userId}`, { params }),
  getPerformanceOverview: (params) => api.get('/workforce/performance/overview', { params }),
};

export const centralOperationsService = {
  listOperations: (params) => api.get('/workforce/operations', { params }),
  getSummary: (params) => api.get('/workforce/operations/summary', { params }),
  getAckSlaConfig: () => api.get('/workforce/operations/sla-config'),
  updateAckSlaConfig: (data) => api.put('/workforce/operations/sla-config', data),
  getOperationById: (id) => api.get(`/workforce/operations/${id}`),
  createOperation: (data) => api.post('/workforce/operations', data),
  claimOperation: (id) => api.post(`/workforce/operations/${id}/claim`),
  assignOperation: (id, targetUserIdOrPayload, notes, reason) => {
    const payload = typeof targetUserIdOrPayload === 'object' && targetUserIdOrPayload !== null
      ? targetUserIdOrPayload
      : { targetUserId: targetUserIdOrPayload, notes, reason };
    return api.post(`/workforce/operations/${id}/assign`, payload);
  },
  acknowledgeOperation: (id, note) => api.post(`/workforce/operations/${id}/acknowledge`, { note }),
  startExecution: (id, data = {}) => api.post(`/workforce/operations/${id}/start`, data),
  requestClarification: (id, data) => api.post(`/workforce/operations/${id}/clarification`, data),
  respondClarification: (id, data) => api.post(`/workforce/operations/${id}/clarification/respond`, data),
  reportBlocker: (id, data) => api.post(`/workforce/operations/${id}/blockers`, data),
  resolveBlocker: (id, data = {}) => api.post(`/workforce/operations/${id}/blockers/resolve`, data),
  requestExtension: (id, data) => api.post(`/workforce/operations/${id}/extension-request`, data),
  reviewExtension: (id, data) => api.post(`/workforce/operations/${id}/extension-review`, data),
  updateProgress: (id, data) => api.post(`/workforce/operations/${id}/progress`, data),
  uploadEvidence: (id, data) => api.post(`/workforce/operations/${id}/evidence`, data),
  createLinkedTask: (id, data) => api.post(`/workforce/operations/${id}/tasks`, data),
  submitCompletion: (id, data) => api.post(`/workforce/operations/${id}/completion`, data),
  reviewOperation: (id, data) => api.post(`/workforce/operations/${id}/review`, data),
  rejectTicket: (id, data) => api.post(`/workforce/operations/${id}/reject`, data),
  closeTicket: (id, data = {}) => api.post(`/workforce/operations/${id}/close`, data),
  reopenTicket: (id, data) => api.post(`/workforce/operations/${id}/reopen`, data),
  amendOperation: (id, data) => api.post(`/workforce/operations/${id}/amend`, data),
  cancelOperation: (id, data) => api.post(`/workforce/operations/${id}/cancel`, data),
  getMemoPdfUrl: (memoId, operationId) => {
    if (memoId && memoId !== 'undefined') {
      return `${api.defaults.baseURL}/workforce/operations/memos/${memoId}/pdf`;
    }
    return `${api.defaults.baseURL}/workforce/operations/${operationId}/memo/pdf`;
  },
  downloadMemoPdf: async (memoIdOrOpts, fallbackFilename = 'operations_memo.pdf') => {
    let memoId = null;
    let operationId = null;
    let filename = fallbackFilename;

    if (typeof memoIdOrOpts === 'object' && memoIdOrOpts !== null) {
      memoId = memoIdOrOpts.memoId;
      operationId = memoIdOrOpts.operationId;
      filename = memoIdOrOpts.filename || fallbackFilename;
    } else {
      memoId = memoIdOrOpts;
    }

    let url;
    if (memoId && memoId !== 'undefined' && memoId !== 'null') {
      url = `${api.defaults.baseURL}/workforce/operations/memos/${memoId}/pdf`;
    } else if (operationId && operationId !== 'undefined' && operationId !== 'null') {
      url = `${api.defaults.baseURL}/workforce/operations/${operationId}/memo/pdf`;
    } else {
      throw new Error('A valid Memo ID or Operation ID is required to download the memorandum.');
    }

    const token = localStorage.getItem('bfa_auth_token');
    const res = await axios({
      url,
      method: 'GET',
      responseType: 'blob',
      headers: {
        Authorization: token ? `Bearer ${token}` : '',
      },
    });

    const contentType = res.headers['content-type'] || res.data?.type || '';
    if (contentType.includes('application/json') || contentType.includes('text/html')) {
      const text = await res.data.text();
      let errorMsg = 'Failed to generate PDF memorandum.';
      try {
        const json = JSON.parse(text);
        errorMsg = json.message || json.error?.message || errorMsg;
      } catch {
        if (text.includes('<html')) {
          errorMsg = 'Received invalid server response instead of PDF.';
        }
      }
      throw new Error(errorMsg);
    }

    // Validate PDF magic bytes (%PDF)
    const arrayBuffer = await res.data.slice(0, 5).arrayBuffer();
    const headerStr = new TextDecoder('utf-8').decode(arrayBuffer);
    if (!headerStr.startsWith('%PDF')) {
      throw new Error('The downloaded document is corrupted or not a valid PDF.');
    }

    const fallbackName = filename.endsWith('.pdf')
      ? filename
      : buildDownloadFilename({ title: 'Operations_Memorandum', documentNumber: filename, extension: 'pdf' });
    const safeFilename = extractFilenameFromHeaders(res.headers, fallbackName);
    const blobUrl = window.URL.createObjectURL(new Blob([res.data], { type: 'application/pdf' }));

    if (memoIdOrOpts?.preview || memoIdOrOpts?.action === 'preview') {
      window.open(blobUrl, '_blank');
      setTimeout(() => window.URL.revokeObjectURL(blobUrl), 60000);
      return true;
    }

    const link = document.createElement('a');
    link.href = blobUrl;
    link.setAttribute('download', safeFilename);
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => window.URL.revokeObjectURL(blobUrl), 1000);
    return true;
  },
  previewMemoPdf: async (memoIdOrOpts) => {
    const opts = typeof memoIdOrOpts === 'object' && memoIdOrOpts !== null ? memoIdOrOpts : { memoId: memoIdOrOpts };
    return centralOperationsService.downloadMemoPdf({ ...opts, preview: true });
  },
  downloadEvidenceFile: async (operationId, docId, filename = 'ticket_evidence', preview = false) => {
    const res = await api.get(`/workforce/operations/${operationId}/evidence/${docId}`, {
      responseType: 'blob',
    });
    const mime = res.headers?.['content-type'] || res.data?.type || 'application/octet-stream';
    const blobUrl = window.URL.createObjectURL(new Blob([res.data], { type: mime }));
    if (preview) {
      window.open(blobUrl, '_blank');
      setTimeout(() => window.URL.revokeObjectURL(blobUrl), 60000);
      return true;
    }
    const link = document.createElement('a');
    link.href = blobUrl;
    link.setAttribute('download', filename || 'ticket_evidence');
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => window.URL.revokeObjectURL(blobUrl), 1000);
    return true;
  },
};

export { chatService } from './chatService';

export const automationService = {
  getActions: () => api.get('/automation/actions'),
  execute: (data) => api.post('/automation/execute', data),
  confirm: (data) => api.post('/automation/confirm', data),
  cancel: (data) => api.post('/automation/cancel', data),
  chat: (data) => api.post('/automation/assistant/chat', data),
};

export const crmService = {
  getDashboard: (params) => api.get('/crm/dashboard', { params }),
  listGuests: (params) => api.get('/crm/guests', { params }),
  getGuestProfile: (id) => api.get(`/crm/guests/${id}`),
  updateGuestCrm: (id, data) => api.patch(`/crm/guests/${id}/crm`, data),
  findDuplicates: (id) => api.get(`/crm/guests/${id}/duplicates`),
  mergeGuests: (data) => api.post('/crm/guests/merge', data),
  getGuestJourney: (id) => api.get(`/crm/guests/${id}/journey`),
  listCommunications: (params) => api.get('/crm/communications', { params }),
  getCommunicationThread: (id) => api.get(`/crm/communications/${id}`),
  listServiceRequests: (params) => api.get('/crm/service-requests', { params }),
  createServiceRequest: (data) => api.post('/crm/service-requests', data),
  updateServiceRequest: (id, data) => api.patch(`/crm/service-requests/${id}`, data),
  listFeedback: (params) => api.get('/crm/feedback', { params }),
  submitFeedback: (data) => api.post('/crm/feedback', data),
  listComplaints: (params) => api.get('/crm/complaints', { params }),
  createComplaint: (data) => api.post('/crm/complaints', data),
  updateComplaint: (id, data) => api.patch(`/crm/complaints/${id}`, data),
  listLoyaltyTiers: () => api.get('/crm/loyalty/tiers'),
  saveLoyaltyTier: (data) => api.post('/crm/loyalty/tiers', data),
  listTemplates: () => api.get('/crm/automation/templates'),
  updateTemplate: (eventKey, data) => api.patch(`/crm/automation/templates/${eventKey}`, data),
  triggerAutomation: (data) => api.post('/crm/automation/trigger', data),
  getReport: (params) => api.get('/crm/reports', { params }),
  exportReportBlob: (params) => api.get('/crm/reports/export', { params, responseType: 'blob' }),
};

export { api };
export default api;
