const express = require('express');
const ExtensionsController = require('./extensions.controller');
const { requireAuth, requireRoles } = require('../../core/middleware/authContext');

const router = express.Router();

// Public guest endpoints (verified by reservation code + email/phone)
router.post('/public/request', ExtensionsController.publicRequest);
router.post('/public/lookup', ExtensionsController.publicLookup);
router.post('/public/:reference/respond', ExtensionsController.publicRespondToQuotation);
router.post('/public/:reference/payment-proof', ExtensionsController.publicSubmitPaymentProof);

// Authenticated staff endpoints
router.use(requireAuth);
const staffViewRoles = ['SUPER_ADMIN', 'ADMIN', 'OWNER', 'MANAGER', 'OPERATIONS_MANAGER', 'RECEPTIONIST', 'STAFF'];
const staffCreateRoles = ['SUPER_ADMIN', 'ADMIN', 'MANAGER', 'OPERATIONS_MANAGER', 'RECEPTIONIST'];
const managerApprovalRoles = ['SUPER_ADMIN', 'ADMIN', 'MANAGER', 'OPERATIONS_MANAGER'];

router.get('/', requireRoles(...staffViewRoles), ExtensionsController.listExtensions);
router.get('/overdue', requireRoles(...staffViewRoles), ExtensionsController.getOverdueOccupiedStays);
router.get('/metrics', requireRoles(...staffViewRoles), ExtensionsController.getManagementMetrics);
router.post('/', requireRoles(...staffCreateRoles), ExtensionsController.createExtension);
router.get('/:id', requireRoles(...staffViewRoles), ExtensionsController.getById);
router.post('/:id/review', requireRoles(...managerApprovalRoles), ExtensionsController.reviewExtension);
router.post('/:id/respond', requireRoles(...staffCreateRoles), ExtensionsController.staffRespondOnBehalf);
router.post('/:id/payment', requireRoles(...staffCreateRoles), ExtensionsController.processPaymentAndConfirm);
router.get('/:id/pdf', requireRoles(...staffViewRoles), ExtensionsController.downloadPdf);

module.exports = router;
