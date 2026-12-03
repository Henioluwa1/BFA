const InventoryService = require('./inventory.service');
const ProcurementService = require('./procurement.service');

const ok = (res, data, message = 'Success', status = 200) =>
  res.status(status).json({ success: true, message, data });

class InventoryController {
  static async listCategories(req, res, next) {
    try { return ok(res, await InventoryService.listCategories(), 'Categories retrieved'); } catch (e) { return next(e); }
  }
  static async listStores(req, res, next) {
    try { return ok(res, await InventoryService.listStores(req.user), 'Stores retrieved'); } catch (e) { return next(e); }
  }
  static async createStore(req, res, next) {
    try { return ok(res, await InventoryService.createStore(req.body, req.user), 'Store created', 201); } catch (e) { return next(e); }
  }
  static async listItems(req, res, next) {
    try { return ok(res, await InventoryService.listItems(req.query), 'Inventory items retrieved'); } catch (e) { return next(e); }
  }
  static async createItem(req, res, next) {
    try { return ok(res, await InventoryService.createItem(req.body, req.user, req), 'Inventory item created', 201); } catch (e) { return next(e); }
  }
  static async updateItem(req, res, next) {
    try { return ok(res, await InventoryService.updateItem(req.params.itemId, req.body, req.user, req), 'Inventory item updated'); } catch (e) { return next(e); }
  }
  static async getStockBalances(req, res, next) {
    try { return ok(res, await InventoryService.getStockBalances(req.query, req.user), 'Stock balances retrieved'); } catch (e) { return next(e); }
  }
  static async listLedger(req, res, next) {
    try { return ok(res, await InventoryService.listLedger(req.query, req.user), 'Stock ledger retrieved'); } catch (e) { return next(e); }
  }
  static async listTransfers(req, res, next) {
    try { return ok(res, await InventoryService.listTransfers(req.user), 'Transfers retrieved'); } catch (e) { return next(e); }
  }
  static async createTransfer(req, res, next) {
    try { return ok(res, await InventoryService.createTransfer(req.body, req.user), 'Transfer created', 201); } catch (e) { return next(e); }
  }
  static async dispatchTransfer(req, res, next) {
    try { return ok(res, await InventoryService.dispatchTransfer(req.params.transferId, req.user), 'Transfer dispatched'); } catch (e) { return next(e); }
  }
  static async receiveTransfer(req, res, next) {
    try { return ok(res, await InventoryService.receiveTransfer(req.params.transferId, req.body, req.user), 'Transfer received'); } catch (e) { return next(e); }
  }
  static async listAllocations(req, res, next) {
    try { return ok(res, await InventoryService.listAllocations(req.query, req.user), 'Material allocations retrieved'); } catch (e) { return next(e); }
  }
  static async requestMaterial(req, res, next) {
    try { return ok(res, await InventoryService.requestMaterial(req.body, req.user), 'Material request recorded', 201); } catch (e) { return next(e); }
  }
  static async issueMaterial(req, res, next) {
    try { return ok(res, await InventoryService.issueMaterial(req.params.allocationId, req.body, req.user), 'Material issued'); } catch (e) { return next(e); }
  }
  static async recordConsumptionAndReturn(req, res, next) {
    try { return ok(res, await InventoryService.recordConsumptionAndReturn(req.params.allocationId, req.body, req.user), 'Consumption/return recorded'); } catch (e) { return next(e); }
  }
  static async listStockCounts(req, res, next) {
    try { return ok(res, await InventoryService.listStockCounts(req.user), 'Stock counts retrieved'); } catch (e) { return next(e); }
  }
  static async createStockCount(req, res, next) {
    try { return ok(res, await InventoryService.createStockCount(req.body, req.user), 'Stock count submitted', 201); } catch (e) { return next(e); }
  }
  static async approveStockCount(req, res, next) {
    try { return ok(res, await InventoryService.approveStockCount(req.params.countId, req.body, req.user), 'Stock count reviewed'); } catch (e) { return next(e); }
  }
  static async listAlerts(req, res, next) {
    try { return ok(res, await InventoryService.listAlerts(req.user), 'Alerts retrieved'); } catch (e) { return next(e); }
  }
  static async acknowledgeAlert(req, res, next) {
    try { return ok(res, await InventoryService.acknowledgeAlert(req.params.alertId, req.user), 'Alert acknowledged'); } catch (e) { return next(e); }
  }
  static async getReports(req, res, next) {
    try { return ok(res, await InventoryService.getInventoryReports(req.query, req.user), 'Inventory reports retrieved'); } catch (e) { return next(e); }
  }

  // Procurement
  static async listSuppliers(req, res, next) {
    try { return ok(res, await ProcurementService.listSuppliers(req.user), 'Suppliers retrieved'); } catch (e) { return next(e); }
  }
  static async createSupplier(req, res, next) {
    try { return ok(res, await ProcurementService.createSupplier(req.body, req.user, req), 'Supplier created', 201); } catch (e) { return next(e); }
  }
  static async updateSupplier(req, res, next) {
    try { return ok(res, await ProcurementService.updateSupplier(req.params.supplierId, req.body, req.user), 'Supplier updated'); } catch (e) { return next(e); }
  }
  static async listPurchaseRequests(req, res, next) {
    try { return ok(res, await ProcurementService.listPurchaseRequests(req.user), 'Purchase requests retrieved'); } catch (e) { return next(e); }
  }
  static async createPurchaseRequest(req, res, next) {
    try { return ok(res, await ProcurementService.createPurchaseRequest(req.body, req.user, req), 'Purchase request created', 201); } catch (e) { return next(e); }
  }
  static async submitPurchaseRequest(req, res, next) {
    try { return ok(res, await ProcurementService.submitPurchaseRequest(req.params.prId, req.user), 'Purchase request submitted'); } catch (e) { return next(e); }
  }
  static async reviewPurchaseRequest(req, res, next) {
    try { return ok(res, await ProcurementService.reviewPurchaseRequest(req.params.prId, req.body, req.user, req), 'Purchase request reviewed'); } catch (e) { return next(e); }
  }
  static async listPurchaseOrders(req, res, next) {
    try { return ok(res, await ProcurementService.listPurchaseOrders(req.user), 'Purchase orders retrieved'); } catch (e) { return next(e); }
  }
  static async createPOFromPR(req, res, next) {
    try { return ok(res, await ProcurementService.createPOFromPR(req.params.prId, req.body, req.user, req), 'Purchase order created', 201); } catch (e) { return next(e); }
  }
  static async approvePO(req, res, next) {
    try { return ok(res, await ProcurementService.approvePO(req.params.poId, req.user, req), 'Purchase order approved'); } catch (e) { return next(e); }
  }
  static async sendPO(req, res, next) {
    try { return ok(res, await ProcurementService.sendPO(req.params.poId, req.user), 'Purchase order sent to supplier'); } catch (e) { return next(e); }
  }
  static async downloadPOPdf(req, res, next) {
    try {
      const pdfBuf = await ProcurementService.generatePOPdfBuffer(req.params.poId, req.user);
      const { buildDownloadFilename, buildContentDisposition } = require('../../core/utils/downloadFilename');
      const filename = buildDownloadFilename({
        title: 'Purchase_Order',
        documentNumber: `PO-${req.params.poId}`,
        extension: 'pdf',
      });
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', buildContentDisposition(filename, true));
      return res.send(pdfBuf);
    } catch (e) {
      return next(e);
    }
  }
  static async listGoodsReceipts(req, res, next) {
    try { return ok(res, await ProcurementService.listGoodsReceipts(req.user), 'Goods receipts retrieved'); } catch (e) { return next(e); }
  }
  static async recordGoodsReceipt(req, res, next) {
    try { return ok(res, await ProcurementService.recordGoodsReceipt(req.params.poId, req.body, req.user, req), 'Goods receipt recorded', 201); } catch (e) { return next(e); }
  }
  static async listInvoices(req, res, next) {
    try { return ok(res, await ProcurementService.listInvoices(req.user), 'Supplier invoices retrieved'); } catch (e) { return next(e); }
  }
  static async recordSupplierInvoice(req, res, next) {
    try { return ok(res, await ProcurementService.recordSupplierInvoice(req.body, req.user), 'Supplier invoice recorded', 201); } catch (e) { return next(e); }
  }
  static async createExpenseFromInvoice(req, res, next) {
    try { return ok(res, await ProcurementService.createExpenseFromInvoice(req.params.invoiceId, req.user, req), 'Expense created from supplier invoice', 201); } catch (e) { return next(e); }
  }
  static async getApprovalLimit(req, res, next) {
    try { return ok(res, { managerApprovalLimitNgn: await ProcurementService.getApprovalLimitNgn() }, 'Approval limit retrieved'); } catch (e) { return next(e); }
  }
}

module.exports = InventoryController;
