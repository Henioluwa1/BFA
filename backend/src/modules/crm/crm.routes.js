const express = require('express');
const CrmController = require('./crm.controller');
const { requireAuth, requireRoles } = require('../../core/middleware/authContext');

const router = express.Router();
router.use(requireAuth);

const SUMMARY = ['SUPER_ADMIN', 'ADMIN', 'OWNER', 'MANAGER', 'OPERATIONS_MANAGER', 'RECEPTIONIST'];
const FULL = ['ADMIN', 'MANAGER', 'OPERATIONS_MANAGER', 'RECEPTIONIST'];
const MANAGE = ['ADMIN', 'MANAGER', 'OPERATIONS_MANAGER'];

// Dashboard & Reports (Aggregated)
router.get('/dashboard', requireRoles(...SUMMARY), CrmController.getDashboard);
router.get('/reports', requireRoles(...SUMMARY), CrmController.getReport);
router.get('/reports/export', requireRoles('SUPER_ADMIN', 'ADMIN', 'OWNER', 'MANAGER', 'OPERATIONS_MANAGER'), CrmController.exportReport);

// Guest Directory, Profiles, Journey & Controlled Merge
router.get('/guests', requireRoles(...FULL), CrmController.listGuests);
router.get('/guests/:id', requireRoles(...FULL), CrmController.getGuestProfile);
router.patch('/guests/:id/crm', requireRoles(...FULL), CrmController.updateGuestProfile);
router.get('/guests/:id/duplicates', requireRoles(...MANAGE), CrmController.findDuplicates);
router.post('/guests/merge', requireRoles('ADMIN', 'MANAGER'), CrmController.mergeGuests);
router.get('/guests/:id/journey', requireRoles(...FULL), CrmController.getGuestJourney);

// Communication Centre (Extends Contact Desk)
router.get('/communications', requireRoles(...FULL), CrmController.listCommunications);
router.get('/communications/:id', requireRoles(...FULL), CrmController.getCommunicationThread);

// Service Requests (Integrates Stage 2.5 & 2.6)
router.get('/service-requests', requireRoles(...FULL, 'STAFF'), CrmController.listServiceRequests);
router.post('/service-requests', requireRoles(...FULL), CrmController.createServiceRequest);
router.patch('/service-requests/:id', requireRoles(...FULL, 'STAFF'), CrmController.updateServiceRequest);

// Feedback & Complaints
router.get('/feedback', requireRoles(...FULL), CrmController.listFeedback);
router.post('/feedback', requireRoles(...FULL), CrmController.submitFeedback);
router.get('/complaints', requireRoles(...FULL), CrmController.listComplaints);
router.post('/complaints', requireRoles(...FULL), CrmController.createComplaint);
router.patch('/complaints/:id', requireRoles(...MANAGE), CrmController.updateComplaint);

// Loyalty & Communication Automation
router.get('/loyalty/tiers', requireRoles(...FULL), CrmController.listLoyaltyTiers);
router.post('/loyalty/tiers', requireRoles('ADMIN'), CrmController.saveLoyaltyTier);
router.get('/automation/templates', requireRoles(...MANAGE), CrmController.listTemplates);
router.patch('/automation/templates/:eventKey', requireRoles('ADMIN'), CrmController.updateTemplate);
router.post('/automation/trigger', requireRoles(...FULL), CrmController.triggerAutomation);

module.exports = router;
