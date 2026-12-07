const express = require('express');
const AgentsController = require('./agents.controller');
const { requireAuth, requireRoles } = require('../../core/middleware/authContext');

const router = express.Router();

router.use(requireAuth);

router.get('/', requireRoles('OWNER', 'ADMIN', 'AGENT'), AgentsController.getAll);
router.get('/:id', requireRoles('OWNER', 'ADMIN', 'AGENT'), AgentsController.getById);
router.get('/:id/clients', requireRoles('OWNER', 'ADMIN', 'AGENT'), AgentsController.getClients);
router.get('/:id/performance', requireRoles('OWNER', 'ADMIN', 'AGENT'), AgentsController.getPerformance);

router.post('/', requireRoles('OWNER', 'ADMIN'), AgentsController.create);
router.put('/:id', requireRoles('OWNER', 'ADMIN'), AgentsController.update);
router.patch('/:id/status', requireRoles('OWNER', 'ADMIN'), AgentsController.updateStatus);
router.delete('/:id', requireRoles('OWNER', 'ADMIN'), AgentsController.remove);

module.exports = router;
