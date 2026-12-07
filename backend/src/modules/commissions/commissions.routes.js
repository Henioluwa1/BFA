const express = require('express');
const CommissionsController = require('./commissions.controller');
const { requireAuth, requireRoles } = require('../../core/middleware/authContext');

const router = express.Router();

router.use(requireAuth);

router.get('/', requireRoles('OWNER', 'ADMIN', 'OPERATIONS_MANAGER', 'AGENT'), CommissionsController.getAll);
router.get('/summary', requireRoles('OWNER', 'ADMIN', 'OPERATIONS_MANAGER', 'AGENT'), CommissionsController.getSummary);
router.get('/:id', requireRoles('OWNER', 'ADMIN', 'OPERATIONS_MANAGER', 'AGENT'), CommissionsController.getById);

router.post('/calculate', requireRoles('OWNER', 'ADMIN'), CommissionsController.calculate);
router.patch('/:id/approve', requireRoles('OWNER', 'ADMIN'), CommissionsController.approve);
router.post('/:id/payout', requireRoles('OWNER', 'ADMIN'), CommissionsController.payout);
router.patch('/:id/payout', requireRoles('OWNER', 'ADMIN'), CommissionsController.payout);
router.patch('/:id/void', requireRoles('OWNER', 'ADMIN'), CommissionsController.voidCommission);

module.exports = router;
