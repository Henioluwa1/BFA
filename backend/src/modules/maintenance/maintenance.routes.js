const express = require('express');
const MaintenanceController = require('./maintenance.controller');
const DispatchExecutionController = require('./dispatchExecution.controller');
const { requireAuth, requireRoles } = require('../../core/middleware/authContext');

const router = express.Router();

router.use(requireAuth);

const operationalRoles = ['SUPER_ADMIN', 'OWNER', 'ADMIN', 'MANAGER', 'OPERATIONS_MANAGER', 'STAFF', 'RECEPTIONIST'];
const managementRoles = ['SUPER_ADMIN', 'OWNER', 'ADMIN', 'MANAGER'];
const dispatchManagementRoles = ['SUPER_ADMIN', 'ADMIN', 'MANAGER', 'OPERATIONS_MANAGER'];
const identityAdminRoles = ['SUPER_ADMIN', 'ADMIN'];
const workerRoles = ['SUPER_ADMIN', 'OWNER', 'ADMIN', 'MANAGER', 'STAFF'];
const fieldExecutionRoles = ['SUPER_ADMIN', 'ADMIN', 'MANAGER', 'OPERATIONS_MANAGER', 'STAFF'];
const deleteRoles = ['SUPER_ADMIN', 'ADMIN'];

router.get('/stats', requireRoles(...operationalRoles), MaintenanceController.getStats);
router.get('/eligible-technicians', requireRoles(...dispatchManagementRoles), MaintenanceController.getEligibleTechnicians);

// Stage 2.5B Static Routes (before /:id)
router.get('/identity-mappings/candidates', requireRoles(...identityAdminRoles), DispatchExecutionController.getIdentityCandidates);
router.post('/identity-mappings/confirm', requireRoles(...identityAdminRoles), DispatchExecutionController.confirmIdentityMapping);
router.post('/identity-mappings/unlink', requireRoles(...identityAdminRoles), DispatchExecutionController.unlinkIdentityMapping);
router.get('/my-assignments', requireRoles(...fieldExecutionRoles), DispatchExecutionController.getMyAssignments);
router.get('/overdue', requireRoles(...dispatchManagementRoles, 'OWNER'), DispatchExecutionController.getOverdueDispatches);
router.post('/storage/reconcile', requireRoles(...identityAdminRoles), DispatchExecutionController.reconcileStorage);

router.get('/', requireRoles(...operationalRoles), MaintenanceController.getAll);
router.get('/:id', requireRoles(...operationalRoles), MaintenanceController.getById);

router.post('/', requireRoles(...managementRoles), MaintenanceController.create);
router.post('/:id/assign', requireRoles(...dispatchManagementRoles), MaintenanceController.assign);
router.patch('/:id', requireRoles(...managementRoles), MaintenanceController.update);
router.post('/:id/start', requireRoles(...workerRoles), MaintenanceController.start);
router.post('/:id/resolve', requireRoles(...dispatchManagementRoles), MaintenanceController.resolve);
router.post('/:id/cancel', requireRoles(...managementRoles), MaintenanceController.cancel);

// Stage 2.5B Dispatch & Field Execution Routes
router.get('/:id/execution-timeline', requireRoles(...operationalRoles), DispatchExecutionController.getExecutionTimeline);
router.post('/:id/dispatch/accept', requireRoles(...fieldExecutionRoles), DispatchExecutionController.acceptDispatch);
router.post('/:id/dispatch/reject', requireRoles(...fieldExecutionRoles), DispatchExecutionController.rejectDispatch);
router.post('/:id/arrival', requireRoles(...fieldExecutionRoles), DispatchExecutionController.recordArrival);
router.post('/:id/geofence-exceptions', requireRoles(...fieldExecutionRoles), DispatchExecutionController.submitGeofenceException);
router.post('/:id/geofence-exceptions/:exId/review', requireRoles(...dispatchManagementRoles), DispatchExecutionController.reviewGeofenceException);
router.post('/:id/progress', requireRoles(...fieldExecutionRoles), DispatchExecutionController.recordProgress);
router.post('/:id/evidence-exemptions', requireRoles(...fieldExecutionRoles), DispatchExecutionController.submitEvidenceExemption);
router.post('/:id/evidence-exemptions/:exId/review', requireRoles(...dispatchManagementRoles), DispatchExecutionController.reviewEvidenceExemption);
router.post('/:id/completion-submit', requireRoles(...fieldExecutionRoles), DispatchExecutionController.submitCompletionReport);
router.post('/:id/escalate', requireRoles(...dispatchManagementRoles), DispatchExecutionController.escalateDispatch);

// Evidence collection and streaming routes (Package C)
router.post('/:id/evidence', requireRoles(...workerRoles), MaintenanceController.uploadEvidence);
router.get('/:id/evidence', requireRoles(...operationalRoles), MaintenanceController.listEvidence);
router.get('/:id/evidence/:evidenceId/stream', requireRoles(...operationalRoles), MaintenanceController.streamEvidence);
router.get('/:id/evidence/:evidenceId', requireRoles(...operationalRoles), MaintenanceController.streamEvidence);
router.delete('/:id/evidence/:evidenceId', requireRoles(...managementRoles), MaintenanceController.deleteEvidence);

// Hardened Work Order Deletion (Package D - Admin only)
router.delete('/:id', requireRoles(...deleteRoles), MaintenanceController.delete);

// Exposed for authorization-matrix tests and API documentation.
router.accessPolicy = Object.freeze({
  operational: Object.freeze([...operationalRoles]),
  management: Object.freeze([...managementRoles]),
  worker: Object.freeze([...workerRoles]),
  delete: Object.freeze([...deleteRoles]),
});

module.exports = router;
