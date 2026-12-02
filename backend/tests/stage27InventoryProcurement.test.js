jest.mock('../src/db/pool', () => ({
  query: jest.fn(),
  withTransaction: jest.fn(),
}));

jest.mock('../src/core/audit/audit.service', () => ({
  record: jest.fn().mockResolvedValue(true),
}));

jest.mock('../src/modules/notifications/notifications.service', () => ({
  dispatchNotification: jest.fn().mockResolvedValue(true),
}));

jest.mock('../src/modules/expenses/expenses.service', () => ({
  createExpense: jest.fn().mockResolvedValue({ id: 55, expense_code: 'EXP-55', status: 'RECORDED' }),
}));

const pool = require('../src/db/pool');
const InventoryService = require('../src/modules/inventory/inventory.service');
const ProcurementService = require('../src/modules/inventory/procurement.service');

describe('Stage 2.7 Inventory, Supplies & Procurement', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test('createItem validates UOM and rejects negative thresholds', async () => {
    await expect(
      InventoryService.createItem({ name: 'Bleach', category_code: 'HOUSEKEEPING_CHEMICALS', unit_of_measure: 'GALLONS' }, { id: 2, role: 'ADMIN' })
    ).rejects.toThrow(/Invalid unit_of_measure/);

    await expect(
      InventoryService.createItem({ name: 'Bleach', category_code: 'HOUSEKEEPING_CHEMICALS', unit_of_measure: 'LITRES', min_stock_level: -1 }, { id: 2, role: 'ADMIN' })
    ).rejects.toThrow(/cannot be negative/);
  });

  test('recordMovement enforces idempotency and blocks negative stock', async () => {
    const conn = { query: jest.fn() };
    // Idempotent replay
    conn.query.mockResolvedValueOnce([[{ id: 9, movement_code: 'MOV-9' }]]);
    const replay = await InventoryService.recordMovement(conn, {
      itemId: 1, storeId: 1, movementType: 'PURCHASE_RECEIPT', quantityDelta: 5, idempotencyKey: 'KEY-1',
    });
    expect(replay.idempotentReplay).toBe(true);

    // Negative stock rejection
    conn.query
      .mockResolvedValueOnce([[]]) // init balance
      .mockResolvedValueOnce([[{ id: 1, quantity_on_hand: 2 }]]); // FOR UPDATE
    await expect(
      InventoryService.recordMovement(conn, {
        itemId: 1, storeId: 1, movementType: 'STOCK_ISSUE', quantityDelta: -5,
      })
    ).rejects.toThrow(/Insufficient stock/);
  });

  test('recordConsumptionAndReturn rejects consumed + returned > issued', async () => {
    const conn = { query: jest.fn() };
    conn.query.mockResolvedValueOnce([[{ id: 10, allocation_code: 'MAT-10', status: 'ISSUED', quantity_issued: 4 }]]);
    pool.withTransaction.mockImplementation(async (fn) => fn(conn));

    await expect(
      InventoryService.recordConsumptionAndReturn(10, { quantityConsumed: 3, quantityReturned: 2 }, { id: 5, role: 'STAFF' })
    ).rejects.toThrow(/cannot exceed issued quantity/);
  });

  test('reviewPurchaseRequest enforces separation of duties and configurable manager approval threshold', async () => {
    pool.query.mockResolvedValueOnce([[{ setting_value: '250000' }]]); // limit

    const conn = { query: jest.fn() };
    pool.withTransaction.mockImplementation(async (fn) => fn(conn));

    // Self-approval blocked
    conn.query.mockResolvedValueOnce([[{ id: 1, property_id: 1, requested_by_id: 3, status: 'SUBMITTED', estimated_total_cost: 50000 }]]);
    await expect(
      ProcurementService.reviewPurchaseRequest(1, { decision: 'APPROVED' }, { id: 3, role: 'MANAGER', propertyId: 1 })
    ).rejects.toThrow(/Separation of duties/);

    // Exceeds manager threshold
    pool.query.mockResolvedValueOnce([[{ setting_value: '250000' }]]);
    conn.query.mockResolvedValueOnce([[{ id: 2, property_id: 1, requested_by_id: 5, status: 'SUBMITTED', estimated_total_cost: 300000 }]]);
    await expect(
      ProcurementService.reviewPurchaseRequest(2, { decision: 'APPROVED' }, { id: 3, role: 'MANAGER', propertyId: 1 })
    ).rejects.toThrow(/exceeds manager approval threshold/);
  });

  test('sendPO blocks unapproved PO and recordGoodsReceipt blocks over-delivery', async () => {
    pool.query.mockResolvedValueOnce([[{ id: 7, po_code: 'PO-7', status: 'PENDING_APPROVAL' }]]);
    await expect(
      ProcurementService.sendPO(7, { id: 3, role: 'MANAGER', propertyId: 1 })
    ).rejects.toThrow(/Unapproved PO cannot be sent/);

    const conn = { query: jest.fn() };
    pool.withTransaction.mockImplementation(async (fn) => fn(conn));
    conn.query
      .mockResolvedValueOnce([[{ id: 7, po_code: 'PO-7', property_id: 1, store_id: 1, supplier_id: 1, status: 'APPROVED' }]]) // lock PO
      .mockResolvedValueOnce([[{ id: 11, item_id: 1, quantity_ordered: 10, quantity_received: 6, unit_price: 100 }]]) // lock PO items
      .mockResolvedValueOnce([[{ id: 21, grn_code: 'GRN-21' }]]); // insert GRN

    await expect(
      ProcurementService.recordGoodsReceipt(7, { items: [{ po_item_id: 11, quantity_accepted: 5 }] }, { id: 3, role: 'MANAGER', propertyId: 1 })
    ).rejects.toThrow(/Over-delivery blocked/);
  });

  test('createExpenseFromInvoice prevents duplicate expense creation', async () => {
    pool.query.mockResolvedValueOnce([[{ id: 30, invoice_number: 'INV-30', expense_id: 99, property_id: 1 }]]);
    await expect(
      ProcurementService.createExpenseFromInvoice(30, { id: 2, role: 'ADMIN' })
    ).rejects.toThrow(/Duplicate expense blocked/);
  });
});
