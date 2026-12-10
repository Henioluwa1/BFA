const express = require('express');
const UsersController = require('./users.controller');
const { requireRoles } = require('../../core/middleware/authContext');

const router = express.Router();

// Role details accessible to authenticated staff
router.get('/roles', requireRoles('SUPER_ADMIN', 'ADMIN', 'MANAGER', 'OWNER'), UsersController.getRoles);

// User administration
router.get('/', requireRoles('SUPER_ADMIN', 'ADMIN', 'MANAGER', 'OWNER'), UsersController.listUsers);
// Owners provision staff; Super Admin may provision only the single Owner.
router.post('/', requireRoles('SUPER_ADMIN', 'OWNER', 'ADMIN', 'MANAGER'), UsersController.createUser);
router.get('/:id', requireRoles('SUPER_ADMIN', 'ADMIN', 'MANAGER', 'OWNER'), UsersController.getUserById);
router.put('/:id', requireRoles('SUPER_ADMIN', 'ADMIN'), UsersController.updateUser);
router.delete('/:id', requireRoles('SUPER_ADMIN'), UsersController.deleteOwner);

module.exports = router;
