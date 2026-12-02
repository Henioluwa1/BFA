const express = require('express');
const InventoryController = require('./inventory.controller');
const { requireAuth, requireRoles } = require('../../core/middleware/authContext');

const router = express.Router();
router.use(requireAuth);

const allOperational = ['SUPER_ADMIN', 'OWNER', 'ADMIN', 'MANAGER', 'OPERATIONS_MANAGER', 'STAFF'];
const readAll = ['SUPER_ADMIN', 'OWNER', 'ADMIN', 'MANAGER', 'OPERATIONS_MANAGER', 'RECEPTIONIST', 'STAFF'];
const managementRoles = ['SUPER_ADMIN', 'ADMIN', 'MANAGER', 'OPERATIONS_MANAGER'];
const financeRoles = ['SUPER_ADMIN', 'OWNER', 'ADMIN', 'MANAGER', 'OPERATIONS_MANAGER'];

// Catalogue, Stores, Balances & Ledger
router.get('/categories', requireRoles(...readAll), InventoryController.listCategories);
router.get('/stores', requireRoles(...readAll), InventoryController.listStores);
router.post('/stores', requireRoles(...managementRoles), InventoryController.createStore);
router.get('/items', requireRoles(...readAll), InventoryController.listItems);
router.post('/items', requireRoles(...managementRoles), InventoryController.createItem);
router.put('/items/:itemId', requireRoles(...managementRoles), InventoryController.updateItem);
router.get('/balances', requireRoles(...readAll), InventoryController.getStockBalances);
router.get('/ledger', requireRoles(...readAll), InventoryController.listLedger);
router.get('/alerts', requireRoles(...readAll), InventoryController.listAlerts);
router.post('/alerts/:alertId/acknowledge', requireRoles(...managementRoles), InventoryController.acknowledgeAlert);
router.get('/reports', requireRoles(...readAll), InventoryController.getReports);

// Store Transfers
router.get('/transfers', requireRoles(...readAll), InventoryController.listTransfers);
router.post('/transfers', requireRoles(...managementRoles), InventoryController.createTransfer);
router.post('/transfers/:transferId/dispatch', requireRoles(...managementRoles), InventoryController.dispatchTransfer);
router.post('/transfers/:transferId/receive', requireRoles(...managementRoles), InventoryController.receiveTransfer);

// Operational Material Allocations (Housekeeping & Maintenance)
router.get('/allocations', requireRoles(...readAll), InventoryController.listAllocations);
router.post('/allocations', requireRoles(...allOperational), InventoryController.requestMaterial);
router.post('/allocations/:allocationId/issue', requireRoles(...managementRoles), InventoryController.issueMaterial);
router.post('/allocations/:allocationId/consume-return', requireRoles(...allOperational), InventoryController.recordConsumptionAndReturn);

// Stocktaking & Adjustments
router.get('/stock-counts', requireRoles(...readAll), InventoryController.listStockCounts);
router.post('/stock-counts', requireRoles(...managementRoles), InventoryController.createStockCount);
router.post('/stock-counts/:countId/approve', requireRoles(...managementRoles, 'OWNER'), InventoryController.approveStockCount);

// Suppliers
router.get('/suppliers', requireRoles(...readAll), InventoryController.listSuppliers);
router.post('/suppliers', requireRoles(...managementRoles), InventoryController.createSupplier);
router.put('/suppliers/:supplierId', requireRoles(...managementRoles), InventoryController.updateSupplier);

// Purchase Requests & Orders & GRNs
router.get('/procurement/approval-limit', requireRoles(...readAll), InventoryController.getApprovalLimit);
router.get('/purchase-requests', requireRoles(...readAll), InventoryController.listPurchaseRequests);
router.post('/purchase-requests', requireRoles(...allOperational), InventoryController.createPurchaseRequest);
router.post('/purchase-requests/:prId/submit', requireRoles(...allOperational), InventoryController.submitPurchaseRequest);
router.post('/purchase-requests/:prId/review', requireRoles(...managementRoles, 'OWNER'), InventoryController.reviewPurchaseRequest);
router.post('/purchase-requests/:prId/create-po', requireRoles(...managementRoles), InventoryController.createPOFromPR);

router.get('/purchase-orders', requireRoles(...readAll), InventoryController.listPurchaseOrders);
router.post('/purchase-orders/:poId/approve', requireRoles(...managementRoles, 'OWNER'), InventoryController.approvePO);
router.post('/purchase-orders/:poId/send', requireRoles(...managementRoles), InventoryController.sendPO);
router.get('/purchase-orders/:poId/pdf', requireRoles(...readAll), InventoryController.downloadPOPdf);
router.post('/purchase-orders/:poId/receive', requireRoles(...managementRoles), InventoryController.recordGoodsReceipt);

router.get('/goods-receipts', requireRoles(...readAll), InventoryController.listGoodsReceipts);

// Supplier Invoices & Financial Integration
router.get('/invoices', requireRoles(...financeRoles), InventoryController.listInvoices);
router.post('/invoices', requireRoles(...financeRoles), InventoryController.recordSupplierInvoice);
router.post('/invoices/:invoiceId/create-expense', requireRoles(...financeRoles), InventoryController.createExpenseFromInvoice);

module.exports = router;
