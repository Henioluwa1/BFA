const express = require('express');
const AnalyticsController = require('./analytics.controller');
const { requireAuth, requireRoles } = require('../../core/middleware/authContext');

const router = express.Router();

router.use(requireAuth);

router.get('/overview', requireRoles('SUPER_ADMIN', 'OWNER', 'ADMIN', 'MANAGER', 'OPERATIONS_MANAGER', 'RECEPTIONIST', 'AGENT'), AnalyticsController.getOverview);
router.get('/reservations', requireRoles('SUPER_ADMIN', 'OWNER', 'ADMIN', 'MANAGER', 'OPERATIONS_MANAGER', 'AGENT'), AnalyticsController.getReservations);
router.get('/apartments', requireRoles('SUPER_ADMIN', 'OWNER', 'ADMIN', 'MANAGER', 'OPERATIONS_MANAGER'), AnalyticsController.getApartments);
router.get('/agents', requireRoles('OWNER', 'ADMIN', 'OPERATIONS_MANAGER', 'AGENT'), AnalyticsController.getAgents);
router.get('/operations', requireRoles('SUPER_ADMIN', 'OWNER', 'ADMIN', 'MANAGER', 'OPERATIONS_MANAGER'), AnalyticsController.getOperations);

// Stage 2.8 Consolidated Operations Analytics & Exports (strict RBAC)
const mgmt28 = ['SUPER_ADMIN', 'OWNER', 'ADMIN', 'MANAGER', 'OPERATIONS_MANAGER'];
router.get('/stage28/executive', requireRoles(...mgmt28), AnalyticsController.getExecutive);
router.get('/stage28/properties', requireRoles(...mgmt28), AnalyticsController.getPropertyComparison);
router.get('/stage28/property-performance-candles', requireRoles(...mgmt28), AnalyticsController.getPropertyPerformanceCandles);
router.get('/stage28/housekeeping', requireRoles(...mgmt28), AnalyticsController.getHousekeeping);
router.get('/stage28/maintenance', requireRoles(...mgmt28), AnalyticsController.getMaintenance);
router.get('/stage28/workforce', requireRoles(...mgmt28), AnalyticsController.getWorkforce);
router.get('/stage28/inventory-procurement', requireRoles(...mgmt28), AnalyticsController.getInventoryProcurement);
router.get('/stage28/financial', requireRoles('OWNER', 'ADMIN', 'OPERATIONS_MANAGER'), AnalyticsController.getFinancialCost);
router.get('/stage28/bottlenecks', requireRoles(...mgmt28), AnalyticsController.getBottlenecks);
router.get('/stage28/front-office', requireRoles(...mgmt28, 'RECEPTIONIST'), AnalyticsController.getFrontOffice);
router.get('/stage28/my-performance', requireRoles('SUPER_ADMIN', 'ADMIN', 'MANAGER', 'OPERATIONS_MANAGER', 'STAFF'), AnalyticsController.getMyPerformance);
router.get('/stage28/export', requireRoles(...mgmt28), AnalyticsController.exportManagementReport);

module.exports = router;
