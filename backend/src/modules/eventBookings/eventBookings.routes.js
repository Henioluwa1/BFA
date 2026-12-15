const express = require('express');
const controller = require('./eventBookings.controller');
const { requireRoles } = require('../../core/middleware/authContext');

const router = express.Router();
router.get('/', controller.list);
router.post('/', requireRoles('ADMIN', 'MANAGER', 'OWNER', 'RECEPTIONIST'), controller.create);

module.exports = router;
