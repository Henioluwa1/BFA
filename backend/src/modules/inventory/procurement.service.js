const PDFDocument = require('pdfkit');
const pool = require('../../db/pool');
const AuditService = require('../../core/audit/audit.service');
const NotificationsService = require('../notifications/notifications.service');
const ExpensesService = require('../expenses/expenses.service');
const InventoryService = require('./inventory.service');
const {
  ValidationError,
  NotFoundError,
  ForbiddenError,
  ConflictError,
} = require('../../core/errors/apiError');

const MANAGER_ROLES = ['SUPER_ADMIN', 'ADMIN', 'MANAGER', 'OPERATIONS_MANAGER'];
const CORPORATE_APPROVER_ROLES = ['SUPER_ADMIN', 'ADMIN', 'OWNER'];

function extractRows(res) {
  if (!res) return [];
  if (Array.isArray(res)) {
    if (Array.isArray(res[0])) return res[0];
    return res;
  }
  if (Array.isArray(res.rows)) return res.rows;
  return [];
}

function extractInsertId(res) {
  if (!res) return null;
  if (Array.isArray(res)) {
    if (Array.isArray(res[0]) && res[0][0]?.id) return res[0][0].id;
    if (res[0]?.id) return res[0].id;
    if (res[0]?.insertId) return res[0].insertId;
  }
  if (res.rows?.[0]?.id) return res.rows[0].id;
  if (res.insertId) return res.insertId;
  return null;
}

class ProcurementService {
  static async getApprovalLimitNgn() {
    try {
      const res = await pool.query(
        "SELECT setting_value FROM system_settings WHERE setting_key = 'procurement_manager_approval_limit_ngn' LIMIT 1"
      );
      const val = Number(extractRows(res)[0]?.setting_value);
      if (Number.isFinite(val) && val > 0) return val;
    } catch {
      // fallback
    }
    return 250000;
  }

  // ── Suppliers Directory ───────────────────────────────────────────────
  static async listSuppliers(user) {
    const role = String(user?.role || '').toUpperCase();
    const res = await pool.query('SELECT * FROM suppliers ORDER BY name ASC');
    const rows = extractRows(res);
    if (!['SUPER_ADMIN', 'OWNER', 'ADMIN', 'MANAGER', 'OPERATIONS_MANAGER'].includes(role)) {
      return rows.map((s) => ({
        id: s.id,
        supplier_code: s.supplier_code,
        name: s.name,
        status: s.status,
        lead_time_days: s.lead_time_days,
      }));
    }
    return rows;
  }

  static async createSupplier(data, user, req = null) {
    InventoryService.requireManager(user, 'create suppliers');
    if (!data.name) throw new ValidationError('Supplier name is required.');
    const code = data.supplier_code || `SUP-${Date.now().toString(36).toUpperCase()}-${Math.floor(Math.random() * 900 + 100)}`;
    const res = await pool.query(
      `INSERT INTO suppliers (supplier_code, name, contact_person, phone, email, address, supplied_categories, payment_terms, lead_time_days, tax_id, notes, created_by_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`,
      [
        code,
        String(data.name).trim(),
        data.contact_person || null,
        data.phone || null,
        data.email || null,
        data.address || null,
        data.supplied_categories ? JSON.stringify(data.supplied_categories) : null,
        data.payment_terms || 'NET_30',
        parseInt(data.lead_time_days, 10) || 3,
        data.tax_id || null,
        data.notes || null,
        user.id,
      ]
    );
    const created = extractRows(res)[0];
    await AuditService.record({
      req,
      actorId: user.id,
      actorEmail: user.email,
      actorRole: user.role,
      action: 'SUPPLIER_CREATED',
      entityType: 'supplier',
      entityId: String(created.id),
      newValues: { supplier_code: code, name: created.name },
    }).catch(() => {});
    return created;
  }

  static async updateSupplier(supplierId, data, user) {
    InventoryService.requireManager(user, 'update suppliers');
    const res = await pool.query(
      `UPDATE suppliers
       SET name = COALESCE(?, name),
           contact_person = COALESCE(?, contact_person),
           phone = COALESCE(?, phone),
           email = COALESCE(?, email),
           address = COALESCE(?, address),
           payment_terms = COALESCE(?, payment_terms),
           lead_time_days = COALESCE(?, lead_time_days),
           status = COALESCE(?, status),
           notes = COALESCE(?, notes),
           updated_by_id = ?,
           updated_at = NOW()
       WHERE id = ? RETURNING *`,
      [
        data.name || null,
        data.contact_person !== undefined ? data.contact_person : null,
        data.phone !== undefined ? data.phone : null,
        data.email !== undefined ? data.email : null,
        data.address !== undefined ? data.address : null,
        data.payment_terms || null,
        data.lead_time_days !== undefined ? parseInt(data.lead_time_days, 10) : null,
        data.status ? String(data.status).toUpperCase() : null,
        data.notes !== undefined ? data.notes : null,
        user.id,
        supplierId,
      ]
    );
    const updated = extractRows(res)[0];
    if (!updated) throw new NotFoundError('Supplier not found.');
    return updated;
  }

  // ── Purchase Requests ─────────────────────────────────────────────────
  static async listPurchaseRequests(user) {
    const role = String(user?.role || '').toUpperCase();
    const params = [];
    let where = '1=1';
    if (!['SUPER_ADMIN', 'OWNER', 'ADMIN'].includes(role) && user?.propertyId) {
      where = 'pr.property_id = ?';
      params.push(parseInt(user.propertyId, 10));
    }
    const res = await pool.query(
      `SELECT pr.*, p.name AS property_name, s.name AS store_name, sup.name AS preferred_supplier_name,
              u_req.name AS requested_by_name, u_rev.name AS reviewed_by_name
       FROM purchase_requests pr
       JOIN properties p ON p.id = pr.property_id
       JOIN inventory_stores s ON s.id = pr.store_id
       LEFT JOIN suppliers sup ON sup.id = pr.preferred_supplier_id
       LEFT JOIN users u_req ON u_req.id = pr.requested_by_id
       LEFT JOIN users u_rev ON u_rev.id = pr.reviewed_by_id
       WHERE ${where}
       ORDER BY pr.created_at DESC`,
      params
    );
    const prs = extractRows(res);
    for (const pr of prs) {
      const itemsRes = await pool.query(
        `SELECT pri.*, i.sku, i.name AS item_name
         FROM purchase_request_items pri JOIN inventory_items i ON i.id = pri.item_id
         WHERE pri.purchase_request_id = ?`,
        [pr.id]
      );
      pr.items = extractRows(itemsRes);
    }
    return prs;
  }

  static async createPurchaseRequest(data, user, req = null) {
    const role = String(user?.role || '').toUpperCase();
    if (!MANAGER_ROLES.includes(role) && role !== 'STAFF') {
      throw new ForbiddenError('Access denied: Unauthorized to create purchase requests.');
    }
    const propertyId = parseInt(data.property_id, 10);
    const storeId = parseInt(data.store_id, 10);
    if (!propertyId || !storeId || !data.reason || !Array.isArray(data.items) || data.items.length === 0) {
      throw new ValidationError('property_id, store_id, reason, and at least one item are required.');
    }
    InventoryService.validatePropertyScope(user, propertyId);

    const prCode = `PR-${Date.now().toString(36).toUpperCase()}-${Math.floor(Math.random() * 900 + 100)}`;
    const initialStatus = data.submitImmediately ? 'SUBMITTED' : 'DRAFT';

    const prId = await pool.withTransaction(async (conn) => {
      let totalEst = 0;
      const validatedItems = [];
      for (const it of data.items) {
        const qty = Number(it.quantity_requested || it.quantity);
        if (!it.item_id || !Number.isFinite(qty) || qty <= 0) {
          throw new ValidationError('Each purchase request item must have a valid item_id and positive quantity.');
        }
        const iRes = await conn.query('SELECT id, unit_of_measure, unit_cost FROM inventory_items WHERE id = ? LIMIT 1', [it.item_id]);
        const item = extractRows(iRes)[0];
        if (!item) throw new NotFoundError(`Inventory item #${it.item_id} not found.`);
        const unitCost = it.estimated_unit_cost !== undefined ? Number(it.estimated_unit_cost) : Number(item.unit_cost || 0);
        totalEst += qty * unitCost;
        validatedItems.push({ itemId: item.id, qty, uom: item.unit_of_measure, unitCost, notes: it.notes || null });
      }

      const insRes = await conn.query(
        `INSERT INTO purchase_requests
         (pr_code, property_id, store_id, requested_by_id, preferred_supplier_id, priority, reason, required_by_date, estimated_total_cost, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
        [
          prCode,
          propertyId,
          storeId,
          user.id,
          data.preferred_supplier_id ? parseInt(data.preferred_supplier_id, 10) : null,
          String(data.priority || 'NORMAL').toUpperCase(),
          String(data.reason).trim(),
          data.required_by_date || null,
          Number(totalEst.toFixed(2)),
          initialStatus,
        ]
      );
      const id = extractInsertId(insRes);
      for (const vi of validatedItems) {
        await conn.query(
          `INSERT INTO purchase_request_items (purchase_request_id, item_id, quantity_requested, unit_of_measure, estimated_unit_cost, notes)
           VALUES (?, ?, ?, ?, ?, ?)`,
          [id, vi.itemId, vi.qty, vi.uom, vi.unitCost, vi.notes]
        );
      }
      return id;
    });

    await AuditService.record({
      req,
      actorId: user.id,
      actorEmail: user.email,
      actorRole: user.role,
      action: 'PURCHASE_REQUEST_CREATED',
      entityType: 'purchase_request',
      entityId: String(prId),
      newValues: { prCode, status: initialStatus },
    }).catch(() => {});

    const all = await this.listPurchaseRequests(user);
    return all.find((p) => Number(p.id) === Number(prId));
  }

  static async submitPurchaseRequest(prId, user) {
    const res = await pool.query('SELECT * FROM purchase_requests WHERE id = ? LIMIT 1', [prId]);
    const pr = extractRows(res)[0];
    if (!pr) throw new NotFoundError('Purchase request not found.');
    InventoryService.validatePropertyScope(user, pr.property_id);
    if (pr.status !== 'DRAFT') throw new ConflictError(`Only DRAFT requests can be submitted (current: ${pr.status}).`);
    await pool.query("UPDATE purchase_requests SET status = 'SUBMITTED', updated_at = NOW() WHERE id = ?", [prId]);
    const all = await this.listPurchaseRequests(user);
    return all.find((p) => Number(p.id) === Number(prId));
  }

  static async reviewPurchaseRequest(prId, { decision, rejectionReason = null }, user, req = null) {
    InventoryService.requireManager(user, 'review purchase requests');
    const role = String(user?.role || '').toUpperCase();
    const normDecision = String(decision || '').toUpperCase();
    if (!['APPROVED', 'REJECTED'].includes(normDecision)) {
      throw new ValidationError('Decision must be APPROVED or REJECTED.');
    }

    const mgrLimit = await this.getApprovalLimitNgn();

    await pool.withTransaction(async (conn) => {
      const prRes = await conn.query('SELECT * FROM purchase_requests WHERE id = ? FOR UPDATE', [prId]);
      const pr = extractRows(prRes)[0];
      if (!pr) throw new NotFoundError('Purchase request not found.');
      InventoryService.validatePropertyScope(user, pr.property_id);

      if (pr.status !== 'SUBMITTED') {
        throw new ConflictError(`Only SUBMITTED purchase requests can be reviewed (current: ${pr.status}).`);
      }
      if (Number(pr.requested_by_id) === Number(user.id)) {
        throw new ForbiddenError('Separation of duties: Requesters cannot approve or reject their own purchase request.');
      }
      if (normDecision === 'APPROVED' && Number(pr.estimated_total_cost) > mgrLimit && !CORPORATE_APPROVER_ROLES.includes(role)) {
        throw new ForbiddenError(`Purchase request total (${pr.estimated_total_cost} NGN) exceeds manager approval threshold (${mgrLimit} NGN). Admin or Owner approval required.`);
      }
      if (normDecision === 'REJECTED' && (!rejectionReason || String(rejectionReason).trim().length < 3)) {
        throw new ValidationError('Rejection reason is required when rejecting a purchase request.');
      }

      await conn.query(
        `UPDATE purchase_requests
         SET status = ?, reviewed_by_id = ?, reviewed_at = NOW(), rejection_reason = ?, updated_at = NOW()
         WHERE id = ?`,
        [normDecision, user.id, normDecision === 'REJECTED' ? String(rejectionReason).trim() : null, prId]
      );
    });

    await AuditService.record({
      req,
      actorId: user.id,
      actorEmail: user.email,
      actorRole: user.role,
      action: `PURCHASE_REQUEST_${normDecision}`,
      entityType: 'purchase_request',
      entityId: String(prId),
      newValues: { decision: normDecision, rejectionReason },
    }).catch(() => {});

    const all = await this.listPurchaseRequests(user);
    return all.find((p) => Number(p.id) === Number(prId));
  }

  // ── Purchase Orders & PDF Generation ──────────────────────────────────
  static async listPurchaseOrders(user) {
    const role = String(user?.role || '').toUpperCase();
    const params = [];
    let where = '1=1';
    if (!['SUPER_ADMIN', 'OWNER', 'ADMIN'].includes(role) && user?.propertyId) {
      where = 'po.property_id = ?';
      params.push(parseInt(user.propertyId, 10));
    }
    const res = await pool.query(
      `SELECT po.*, sup.name AS supplier_name, sup.supplier_code, p.name AS property_name, s.name AS store_name,
              u_c.name AS created_by_name, u_a.name AS approved_by_name
       FROM purchase_orders po
       JOIN suppliers sup ON sup.id = po.supplier_id
       JOIN properties p ON p.id = po.property_id
       JOIN inventory_stores s ON s.id = po.store_id
       LEFT JOIN users u_c ON u_c.id = po.created_by_id
       LEFT JOIN users u_a ON u_a.id = po.approved_by_id
       WHERE ${where}
       ORDER BY po.created_at DESC`,
      params
    );
    const pos = extractRows(res);
    for (const po of pos) {
      const itemsRes = await pool.query(
        `SELECT poi.*, i.sku, i.name AS item_name, i.unit_of_measure
         FROM purchase_order_items poi JOIN inventory_items i ON i.id = poi.item_id WHERE poi.purchase_order_id = ?`,
        [po.id]
      );
      po.items = extractRows(itemsRes);
    }
    return pos;
  }

  static async createPOFromPR(prId, { supplierId, taxAmount = 0, deliveryCharge = 0, expectedDeliveryDate = null, paymentTerms = null, notes = null }, user, req = null) {
    InventoryService.requireManager(user, 'create purchase orders');
    const supId = parseInt(supplierId, 10);
    if (!supId) throw new ValidationError('supplierId is required.');

    const poCode = `PO-${Date.now().toString(36).toUpperCase()}-${Math.floor(Math.random() * 900 + 100)}`;

    const poId = await pool.withTransaction(async (conn) => {
      const prRes = await conn.query('SELECT * FROM purchase_requests WHERE id = ? FOR UPDATE', [prId]);
      const pr = extractRows(prRes)[0];
      if (!pr) throw new NotFoundError('Purchase request not found.');
      InventoryService.validatePropertyScope(user, pr.property_id);
      if (pr.status !== 'APPROVED') {
        throw new ConflictError(`Only APPROVED purchase requests can be converted to PO (current: ${pr.status}).`);
      }

      const existingPo = await conn.query('SELECT id, po_code FROM purchase_orders WHERE purchase_request_id = ? LIMIT 1', [prId]);
      if (extractRows(existingPo).length > 0) {
        throw new ConflictError(`Purchase request already converted to PO #${extractRows(existingPo)[0].po_code}.`);
      }

      const itemsRes = await conn.query('SELECT * FROM purchase_request_items WHERE purchase_request_id = ?', [prId]);
      const prItems = extractRows(itemsRes);
      let subtotal = 0;
      for (const it of prItems) {
        subtotal += Number(it.quantity_requested) * Number(it.estimated_unit_cost || 0);
      }
      const tax = Number(taxAmount || 0);
      const deliv = Number(deliveryCharge || 0);
      const total = Number((subtotal + tax + deliv).toFixed(2));

      const insRes = await conn.query(
        `INSERT INTO purchase_orders
         (po_code, purchase_request_id, supplier_id, property_id, store_id, subtotal_amount, tax_amount, delivery_charge, total_amount,
          expected_delivery_date, payment_terms, notes, status, created_by_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING_APPROVAL', ?) RETURNING id`,
        [poCode, prId, supId, pr.property_id, pr.store_id, subtotal, tax, deliv, total, expectedDeliveryDate, paymentTerms || 'NET_30', notes, user.id]
      );
      const id = extractInsertId(insRes);

      for (const it of prItems) {
        const lineTotal = Number((Number(it.quantity_requested) * Number(it.estimated_unit_cost || 0)).toFixed(2));
        await conn.query(
          `INSERT INTO purchase_order_items (purchase_order_id, item_id, quantity_ordered, unit_price, line_total)
           VALUES (?, ?, ?, ?, ?)`,
          [id, it.item_id, it.quantity_requested, it.estimated_unit_cost || 0, lineTotal]
        );
      }

      await conn.query("UPDATE purchase_requests SET status = 'CONVERTED_TO_PO', updated_at = NOW() WHERE id = ?", [prId]);
      return id;
    });

    await AuditService.record({
      req,
      actorId: user.id,
      actorEmail: user.email,
      actorRole: user.role,
      action: 'PURCHASE_ORDER_CREATED',
      entityType: 'purchase_order',
      entityId: String(poId),
      newValues: { poCode, purchaseRequestId: prId },
    }).catch(() => {});

    const pos = await this.listPurchaseOrders(user);
    return pos.find((p) => Number(p.id) === Number(poId));
  }

  static async approvePO(poId, user, req = null) {
    const role = String(user?.role || '').toUpperCase();
    if (!CORPORATE_APPROVER_ROLES.includes(role) && role !== 'MANAGER' && role !== 'OPERATIONS_MANAGER') {
      throw new ForbiddenError('Unauthorized to approve purchase orders.');
    }
    const mgrLimit = await this.getApprovalLimitNgn();

    await pool.withTransaction(async (conn) => {
      const poRes = await conn.query('SELECT * FROM purchase_orders WHERE id = ? FOR UPDATE', [poId]);
      const po = extractRows(poRes)[0];
      if (!po) throw new NotFoundError('Purchase order not found.');
      InventoryService.validatePropertyScope(user, po.property_id);
      if (!['DRAFT', 'PENDING_APPROVAL'].includes(po.status)) {
        throw new ConflictError(`PO #${po.po_code} is already ${po.status}.`);
      }
      if (Number(po.created_by_id) === Number(user.id) && !CORPORATE_APPROVER_ROLES.includes(role)) {
        throw new ForbiddenError('Separation of duties: PO creator cannot self-approve.');
      }
      if (Number(po.total_amount) > mgrLimit && !CORPORATE_APPROVER_ROLES.includes(role)) {
        throw new ForbiddenError(`PO total (${po.total_amount} NGN) exceeds manager limit (${mgrLimit} NGN). Admin or Owner approval required.`);
      }

      await conn.query(
        "UPDATE purchase_orders SET status = 'APPROVED', approved_by_id = ?, approved_at = NOW(), updated_at = NOW() WHERE id = ?",
        [user.id, poId]
      );
    });

    const pos = await this.listPurchaseOrders(user);
    return pos.find((p) => Number(p.id) === Number(poId));
  }

  static async sendPO(poId, user) {
    InventoryService.requireManager(user, 'send purchase orders');
    const poRes = await pool.query('SELECT * FROM purchase_orders WHERE id = ? LIMIT 1', [poId]);
    const po = extractRows(poRes)[0];
    if (!po) throw new NotFoundError('Purchase order not found.');
    if (po.status !== 'APPROVED') {
      throw new ConflictError(`Unapproved PO cannot be sent to supplier (current: ${po.status}).`);
    }
    await pool.query("UPDATE purchase_orders SET status = 'SENT_TO_SUPPLIER', sent_at = NOW(), updated_at = NOW() WHERE id = ?", [poId]);
    const pos = await this.listPurchaseOrders(user);
    return pos.find((p) => Number(p.id) === Number(poId));
  }

  static async generatePOPdfBuffer(poId, user) {
    const pos = await this.listPurchaseOrders(user);
    const po = pos.find((p) => Number(p.id) === Number(poId));
    if (!po) throw new NotFoundError('Purchase order not found.');

    return new Promise((resolve, reject) => {
      const doc = new PDFDocument({ margin: 45, size: 'A4' });
      const chunks = [];
      doc.on('data', (c) => chunks.push(c));
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);

      doc.fontSize(18).text('BFA APARTMENTS MANAGEMENT SYSTEM', { align: 'left' });
      doc.fontSize(13).text(`PURCHASE ORDER: ${po.po_code}`, { align: 'left' });
      doc.moveDown(0.5);
      doc.fontSize(10).text(`Status: ${po.status}`);
      doc.text(`Supplier: ${po.supplier_name} (${po.supplier_code || ''})`);
      doc.text(`Property / Store: ${po.property_name} — ${po.store_name}`);
      doc.text(`Payment Terms: ${po.payment_terms || 'NET_30'}`);
      doc.text(`Expected Delivery: ${po.expected_delivery_date || 'TBD'}`);
      doc.moveDown(1);

      doc.fontSize(11).text('Line Items:', { underline: true });
      doc.moveDown(0.3);
      for (const it of po.items || []) {
        doc.fontSize(10).text(
          `• ${it.sku} — ${it.item_name}: ${it.quantity_ordered} ${it.unit_of_measure} @ NGN ${Number(it.unit_price).toFixed(2)} = NGN ${Number(it.line_total).toFixed(2)}`
        );
      }
      doc.moveDown(1);
      doc.fontSize(10).text(`Subtotal: NGN ${Number(po.subtotal_amount).toFixed(2)}`);
      doc.text(`Tax: NGN ${Number(po.tax_amount).toFixed(2)}`);
      doc.text(`Delivery Charge: NGN ${Number(po.delivery_charge).toFixed(2)}`);
      doc.fontSize(12).text(`Total Amount: NGN ${Number(po.total_amount).toFixed(2)}`, { bold: true });
      doc.moveDown(1);
      doc.fontSize(9).text(`Created by: ${po.created_by_name || 'N/A'} | Approved by: ${po.approved_by_name || 'Pending'}`);
      doc.end();
    });
  }

  // ── Goods Receiving (GRN) & Partial Delivery ──────────────────────────
  static async listGoodsReceipts(user) {
    const role = String(user?.role || '').toUpperCase();
    const params = [];
    let where = '1=1';
    if (!['SUPER_ADMIN', 'OWNER', 'ADMIN'].includes(role) && user?.propertyId) {
      where = 'g.property_id = ?';
      params.push(parseInt(user.propertyId, 10));
    }
    const res = await pool.query(
      `SELECT g.*, po.po_code, sup.name AS supplier_name, s.name AS store_name, u.name AS received_by_name
       FROM goods_receipts g
       JOIN purchase_orders po ON po.id = g.purchase_order_id
       JOIN suppliers sup ON sup.id = g.supplier_id
       JOIN inventory_stores s ON s.id = g.store_id
       LEFT JOIN users u ON u.id = g.received_by_id
       WHERE ${where}
       ORDER BY g.received_at DESC`,
      params
    );
    return extractRows(res);
  }

  static async recordGoodsReceipt(poId, { items, notes = null, idempotencyKey = null }, user, req = null) {
    InventoryService.requireManager(user, 'record goods receipts');
    if (!Array.isArray(items) || items.length === 0) {
      throw new ValidationError('At least one goods receipt item is required.');
    }

    const grnCode = `GRN-${Date.now().toString(36).toUpperCase()}-${Math.floor(Math.random() * 900 + 100)}`;

    const grn = await pool.withTransaction(async (conn) => {
      if (idempotencyKey) {
        const dup = await conn.query('SELECT * FROM goods_receipts WHERE idempotency_key = ? LIMIT 1', [idempotencyKey]);
        if (extractRows(dup).length > 0) return extractRows(dup)[0];
      }

      const poRes = await conn.query('SELECT * FROM purchase_orders WHERE id = ? FOR UPDATE', [poId]);
      const po = extractRows(poRes)[0];
      if (!po) throw new NotFoundError('Purchase order not found.');
      InventoryService.validatePropertyScope(user, po.property_id);
      if (!['APPROVED', 'SENT_TO_SUPPLIER', 'PARTIALLY_RECEIVED'].includes(po.status)) {
        throw new ConflictError(`Cannot receive goods against PO in '${po.status}' status.`);
      }

      const poItemsRes = await conn.query('SELECT * FROM purchase_order_items WHERE purchase_order_id = ? FOR UPDATE', [poId]);
      const poItems = extractRows(poItemsRes);
      const poItemMap = new Map(poItems.map((pi) => [Number(pi.id), pi]));

      let totalAcceptedVal = 0;
      let anyDamaged = false;
      let anyAccepted = false;

      const grnIns = await conn.query(
        `INSERT INTO goods_receipts (grn_code, idempotency_key, purchase_order_id, supplier_id, property_id, store_id, received_by_id, delivery_status, notes)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'PARTIAL', ?) RETURNING id, grn_code`,
        [grnCode, idempotencyKey, po.id, po.supplier_id, po.property_id, po.store_id, user.id, notes]
      );
      const grnId = extractInsertId(grnIns);
      const createdGrn = { id: grnId, grn_code: grnCode, purchase_order_id: po.id, supplier_id: po.supplier_id, property_id: po.property_id, store_id: po.store_id };

      for (const rec of items) {
        const poItem = poItemMap.get(Number(rec.po_item_id));
        if (!poItem) throw new NotFoundError(`PO line item #${rec.po_item_id} not found on PO #${po.po_code}.`);

        const accepted = Number(rec.quantity_accepted || 0);
        const rejected = Number(rec.quantity_damaged_rejected || 0);
        if (accepted < 0 || rejected < 0 || (accepted === 0 && rejected === 0)) {
          throw new ValidationError('Accepted or damaged/rejected quantity must be positive.');
        }

        const remaining = Number(poItem.quantity_ordered) - Number(poItem.quantity_received);
        if (accepted > remaining) {
          throw new ValidationError(`Over-delivery blocked: accepted (${accepted}) exceeds remaining ordered quantity (${remaining}).`);
        }

        if (accepted > 0) {
          anyAccepted = true;
          totalAcceptedVal += accepted * Number(poItem.unit_price);
          await InventoryService.recordMovement(conn, {
            itemId: poItem.item_id,
            storeId: po.store_id,
            movementType: 'PURCHASE_RECEIPT',
            quantityDelta: accepted,
            unitCost: Number(poItem.unit_price),
            referenceType: 'GOODS_RECEIPT',
            referenceId: createdGrn.id,
            referenceCode: createdGrn.grn_code,
            reason: `Received ${accepted} against PO #${po.po_code} (${createdGrn.grn_code})`,
            actorUserId: user.id,
            idempotencyKey: `GRN_IN_${createdGrn.id}_${poItem.id}`,
          });
        }
        if (rejected > 0) anyDamaged = true;

        await conn.query(
          `INSERT INTO goods_receipt_items (goods_receipt_id, po_item_id, item_id, quantity_accepted, quantity_damaged_rejected, unit_cost, batch_number, expiry_date, rejection_reason)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [createdGrn.id, poItem.id, poItem.item_id, accepted, rejected, poItem.unit_price, rec.batch_number || null, rec.expiry_date || null, rec.rejection_reason || null]
        );

        await conn.query(
          'UPDATE purchase_order_items SET quantity_received = quantity_received + ?, quantity_rejected = quantity_rejected + ? WHERE id = ?',
          [accepted, rejected, poItem.id]
        );
      }

      // Check whether PO is now fully received
      const updatedItemsRes = await conn.query('SELECT quantity_ordered, quantity_received FROM purchase_order_items WHERE purchase_order_id = ?', [poId]);
      const allReceived = extractRows(updatedItemsRes).every((i) => Number(i.quantity_received) >= Number(i.quantity_ordered));

      const grnStatus = !anyAccepted && anyDamaged ? 'REJECTED' : allReceived && !anyDamaged ? 'FULL' : anyDamaged ? 'DAMAGED' : 'PARTIAL';
      await conn.query(
        'UPDATE goods_receipts SET delivery_status = ?, total_accepted_value = ? WHERE id = ?',
        [grnStatus, Number(totalAcceptedVal.toFixed(2)), createdGrn.id]
      );

      await conn.query(
        'UPDATE purchase_orders SET status = ?, updated_at = NOW() WHERE id = ?',
        [allReceived ? 'FULLY_RECEIVED' : 'PARTIALLY_RECEIVED', poId]
      );

      return { ...createdGrn, delivery_status: grnStatus, total_accepted_value: Number(totalAcceptedVal.toFixed(2)) };
    });

    await AuditService.record({
      req,
      actorId: user.id,
      actorEmail: user.email,
      actorRole: user.role,
      action: 'GOODS_RECEIPT_RECORDED',
      entityType: 'goods_receipt',
      entityId: String(grn.id),
      newValues: { grnCode: grn.grn_code, poId, deliveryStatus: grn.delivery_status },
    }).catch(() => {});

    return grn;
  }

  // ── Supplier Invoices & Expenses Integration ──────────────────────────
  static async listInvoices(user) {
    const role = String(user?.role || '').toUpperCase();
    const params = [];
    let where = '1=1';
    if (!['SUPER_ADMIN', 'OWNER', 'ADMIN'].includes(role) && user?.propertyId) {
      where = 'inv.property_id = ?';
      params.push(parseInt(user.propertyId, 10));
    }
    const res = await pool.query(
      `SELECT inv.*, po.po_code, sup.name AS supplier_name, g.grn_code, g.total_accepted_value,
              e.expense_code, e.status AS expense_status
       FROM procurement_supplier_invoices inv
       JOIN purchase_orders po ON po.id = inv.purchase_order_id
       JOIN suppliers sup ON sup.id = inv.supplier_id
       LEFT JOIN goods_receipts g ON g.id = inv.goods_receipt_id
       LEFT JOIN expenses e ON e.id = inv.expense_id
       WHERE ${where}
       ORDER BY inv.created_at DESC`,
      params
    );
    return extractRows(res);
  }

  static async recordSupplierInvoice(data, user) {
    InventoryService.requireManager(user, 'record supplier invoices');
    const poRes = await pool.query('SELECT * FROM purchase_orders WHERE id = ? LIMIT 1', [data.purchase_order_id]);
    const po = extractRows(poRes)[0];
    if (!po) throw new NotFoundError('Purchase order not found.');
    InventoryService.validatePropertyScope(user, po.property_id);

    const amt = Number(data.invoiced_amount);
    if (!data.invoice_number || !Number.isFinite(amt) || amt <= 0) {
      throw new ValidationError('invoice_number and positive invoiced_amount are required.');
    }

    let expectedValue = Number(po.total_amount);
    if (data.goods_receipt_id) {
      const gRes = await pool.query('SELECT total_accepted_value FROM goods_receipts WHERE id = ? AND purchase_order_id = ? LIMIT 1', [data.goods_receipt_id, po.id]);
      const grn = extractRows(gRes)[0];
      if (!grn) throw new NotFoundError('Goods receipt not found for this purchase order.');
      expectedValue = Number(grn.total_accepted_value);
    }

    const isDiscrepancy = Math.abs(amt - expectedValue) > 0.01;
    const status = isDiscrepancy ? 'DISCREPANCY' : 'MATCHED';
    const discrepancyNotes = isDiscrepancy
      ? `Invoiced amount (${amt}) differs from expected accepted/PO value (${expectedValue}).`
      : null;

    const insRes = await pool.query(
      `INSERT INTO procurement_supplier_invoices
       (invoice_number, purchase_order_id, goods_receipt_id, supplier_id, property_id, invoiced_amount, invoice_date, due_date, status, discrepancy_notes, created_by_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`,
      [
        String(data.invoice_number).trim(),
        po.id,
        data.goods_receipt_id || null,
        po.supplier_id,
        po.property_id,
        amt,
        data.invoice_date || new Date().toISOString().slice(0, 10),
        data.due_date || null,
        status,
        discrepancyNotes,
        user.id,
      ]
    );
    return extractRows(insRes)[0];
  }

  static async createExpenseFromInvoice(invoiceId, user, req = null) {
    const role = String(user?.role || '').toUpperCase();
    if (!['SUPER_ADMIN', 'OWNER', 'ADMIN', 'MANAGER'].includes(role)) {
      throw new ForbiddenError('Unauthorized to post procurement invoices to expenses.');
    }

    const invRes = await pool.query(
      `SELECT inv.*, sup.name AS supplier_name, po.po_code
       FROM procurement_supplier_invoices inv
       JOIN suppliers sup ON sup.id = inv.supplier_id
       JOIN purchase_orders po ON po.id = inv.purchase_order_id
       WHERE inv.id = ? LIMIT 1`,
      [invoiceId]
    );
    const inv = extractRows(invRes)[0];
    if (!inv) throw new NotFoundError('Supplier invoice not found.');
    if (inv.expense_id) {
      throw new ConflictError(`Duplicate expense blocked: Invoice #${inv.invoice_number} already linked to expense #${inv.expense_id}.`);
    }

    // Reuse existing ExpensesService (never create a parallel expense system)
    const expense = await ExpensesService.createExpense(
      {
        property_id: inv.property_id,
        category: 'SUPPLIES',
        description: `Procurement Invoice ${inv.invoice_number} (PO ${inv.po_code}) — ${inv.supplier_name}`,
        amount: inv.invoiced_amount,
        expense_date: inv.invoice_date,
        vendor_payee: inv.supplier_name,
        payment_method: 'BANK_TRANSFER',
        notes: inv.discrepancy_notes || `Linked to Procurement Invoice #${inv.invoice_number}`,
      },
      user,
      req
    );

    await pool.query(
      "UPDATE procurement_supplier_invoices SET expense_id = ?, status = 'EXPENSE_CREATED' WHERE id = ?",
      [expense.id, invoiceId]
    );

    return { invoiceId, expense };
  }
}

module.exports = ProcurementService;
