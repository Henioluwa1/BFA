const express = require('express');
const multer = require('multer');
const InspectionsController = require('./inspections.controller');
const HousekeepingController = require('./housekeeping.controller');
const { requireAuth, requireRoles } = require('../../core/middleware/authContext');

const router = express.Router();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
});

router.use(requireAuth);

const allowedRoles = ['SUPER_ADMIN', 'OWNER', 'ADMIN', 'MANAGER', 'OPERATIONS_MANAGER', 'STAFF'];
const readAllRoles = ['SUPER_ADMIN', 'OWNER', 'ADMIN', 'MANAGER', 'OPERATIONS_MANAGER', 'RECEPTIONIST', 'STAFF'];
const supervisorRoles = ['SUPER_ADMIN', 'ADMIN', 'MANAGER', 'OPERATIONS_MANAGER'];

// Stage 2.6 Housekeeping & Unit Turnover Routes (static prefixes before /:id)
router.get('/housekeeping/tasks', requireRoles(...readAllRoles), HousekeepingController.listTasks);
router.post('/housekeeping/tasks', requireRoles(...supervisorRoles), HousekeepingController.createTask);
router.get('/housekeeping/eligible-attendants', requireRoles(...supervisorRoles), HousekeepingController.getEligibleAttendants);
router.get('/housekeeping/readiness-summary', requireRoles(...readAllRoles), HousekeepingController.getFrontOfficeReadinessSummary);
router.get('/housekeeping/metrics', requireRoles(...readAllRoles), HousekeepingController.getReportingMetrics);
router.post('/housekeeping/escalate-overdue', requireRoles(...supervisorRoles), HousekeepingController.escalateOverdueTasks);

router.get('/housekeeping/templates', requireRoles(...readAllRoles), HousekeepingController.listChecklistTemplates);
router.post('/housekeeping/templates', requireRoles(...supervisorRoles), HousekeepingController.createChecklistTemplate);
router.delete('/housekeeping/templates/:templateId', requireRoles(...supervisorRoles), HousekeepingController.deleteChecklistTemplate);

router.get('/housekeeping/tasks/:taskId', requireRoles(...readAllRoles), HousekeepingController.getTaskDetail);
router.post('/housekeeping/tasks/:taskId/assign', requireRoles(...supervisorRoles), HousekeepingController.assignTask);
router.post('/housekeeping/tasks/:taskId/accept', requireRoles(...allowedRoles), HousekeepingController.acceptTask);
router.post('/housekeeping/tasks/:taskId/start', requireRoles(...allowedRoles), HousekeepingController.startCleaning);
router.patch('/housekeeping/tasks/:taskId/checklist/:itemId', requireRoles(...allowedRoles), HousekeepingController.updateChecklistItem);
router.post('/housekeeping/tasks/:taskId/progress', requireRoles(...allowedRoles), HousekeepingController.recordProgress);
router.post('/housekeeping/tasks/:taskId/evidence', requireRoles(...allowedRoles), upload.single('file'), HousekeepingController.uploadEvidence);
router.get('/housekeeping/tasks/:taskId/evidence/:evidenceId/stream', requireRoles(...readAllRoles), HousekeepingController.streamEvidence);
router.post('/housekeeping/tasks/:taskId/evidence-exemptions', requireRoles(...allowedRoles), HousekeepingController.submitEvidenceExemption);
router.post('/housekeeping/tasks/:taskId/evidence-exemptions/:exemptionId/review', requireRoles(...supervisorRoles), HousekeepingController.reviewEvidenceExemption);
router.post('/housekeeping/tasks/:taskId/submit-inspection', requireRoles(...allowedRoles), HousekeepingController.submitForInspection);
router.post('/housekeeping/tasks/:taskId/inspect', requireRoles(...supervisorRoles), HousekeepingController.inspectTask);
router.post('/housekeeping/tasks/:taskId/report-defect', requireRoles(...allowedRoles), HousekeepingController.reportDefect);

// Legacy & Core Inspection Routes
router.get('/', requireRoles(...allowedRoles), InspectionsController.getAll);
router.get('/:id', requireRoles(...allowedRoles), InspectionsController.getById);
router.post('/', requireRoles(...allowedRoles), InspectionsController.create);
router.put('/:id', requireRoles(...allowedRoles), InspectionsController.update);
router.post('/:id/complete', requireRoles(...allowedRoles), InspectionsController.complete);

module.exports = router;
