const express = require('express');
const controller = require('./eventSpaces.controller');
const { requireRoles } = require('../../core/middleware/authContext');

const router = express.Router();
router.get('/property/:propertyId', controller.list);
router.get('/:id', controller.get);
router.post('/property/:propertyId', requireRoles('MANAGER'), controller.create);
router.put('/:id', requireRoles('MANAGER', 'OPERATIONS_MANAGER'), controller.update);
router.get('/:id/media', controller.getMedia);
router.post('/:id/media', requireRoles('MANAGER', 'OPERATIONS_MANAGER'), controller.uploadMedia);

module.exports = router;
