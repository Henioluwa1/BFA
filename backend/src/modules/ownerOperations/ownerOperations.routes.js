const express = require('express');
const OwnerOperationsController = require('./ownerOperations.controller');
const { requireAuth, requireRoles } = require('../../core/middleware/authContext');

const router = express.Router();

// Strictly OWNER-only governance boundary
router.use(requireAuth, requireRoles('OWNER'));

router.get('/dashboard', OwnerOperationsController.getDashboard);
router.get('/staff', OwnerOperationsController.listStaff);
router.post('/staff', OwnerOperationsController.createStaff);
router.put('/staff/:id', OwnerOperationsController.updateStaff);

router.get('/operations', OwnerOperationsController.getOperations);
router.get('/staff/:id/assign-all-preview', OwnerOperationsController.previewAssignAll);
router.post('/staff/:id/assign-all', OwnerOperationsController.assignAll);
router.post('/assignments', OwnerOperationsController.assignOperations);
router.delete('/assignments/:operationKey', OwnerOperationsController.unassignOperation);

router.get('/history', OwnerOperationsController.getHistory);

module.exports = router;
