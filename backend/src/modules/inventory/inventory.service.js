const pool = require('../../db/pool');
const AuditService = require('../../core/audit/audit.service');
const NotificationsService = require('../notifications/notifications.service');
const ChatService = require('../chat/chat.service');
const ChatRepository = require('../chat/chat.repository');
const {
  ValidationError,
  NotFoundError,
  ForbiddenError,
  ConflictError,
} = require('../../core/errors/apiError');

const MANAGER_ROLES = ['SUPER_ADMIN', 'ADMIN', 'MANAGER', 'OPERATIONS_MANAGER'];
const ADMIN_ROLES = ['SUPER_ADMIN', 'ADMIN', 'OWNER'];
const VALID_UOMS = ['PIECES', 'PACKS', 'BOTTLES', 'LITRES', 'MILLILITRES', 'KILOGRAMS', 'GRAMS', 'ROLLS', 'BOXES', 'SETS', 'METRES'];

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

class InventoryService {
  static validatePropertyScope(user, propertyId) {
    if (!user) return true;
    const role = String(user.role || '').toUpperCase();
    if (['SUPER_ADMIN', 'OWNER', 'ADMIN'].includes(role)) return true;
    if (['MANAGER', 'OPERATIONS_MANAGER', 'STAFF', 'RECEPTIONIST'].includes(role)) {
      if (!user.propertyId) {
        throw new ForbiddenError('Access denied: User is not assigned to any property.');
      }
      if (propertyId && propertyId !== 'all' && parseInt(user.propertyId, 10) !== parseInt(propertyId, 10)) {
        throw new ForbiddenError('Access denied: You do not have authorization for this property.');
      }
    }
    return true;
  }

  static requireManager(user, label = 'perform this inventory action') {
    const role = String(user?.role || '').toUpperCase();
    if (!MANAGER_ROLES.includes(role)) {
      throw new ForbiddenError(`Access denied: Only authorized managers or admins may ${label}.`);
    }
  }

  static async listCategories() {
    const res = await pool.query('SELECT * FROM inventory_categories WHERE is_active = TRUE ORDER BY name ASC');
    return extractRows(res);
  }

  static async listStores(user) {
    const role = String(user?.role || '').toUpperCase();
    const params = [];
    let where = 's.is_active = TRUE';
    if (!['SUPER_ADMIN', 'OWNER', 'ADMIN'].includes(role) && user?.propertyId) {
      where += ' AND (s.property_id = ? OR s.store_type = \'CENTRAL_STORE\')';
      params.push(parseInt(user.propertyId, 10));
    }
    const res = await pool.query(
      `SELECT s.*, p.name AS property_name
       FROM inventory_stores s
       LEFT JOIN properties p ON p.id = s.property_id
       WHERE ${where}
       ORDER BY CASE WHEN s.store_type = 'CENTRAL_STORE' THEN 0 ELSE 1 END, s.name ASC`,
      params
    );
    return extractRows(res);
  }

  static async createStore(data, user) {
    this.requireManager(user, 'create inventory stores');
    if (!data.name) throw new ValidationError('Store name is required.');
    const propertyId = data.property_id ? parseInt(data.property_id, 10) : null;
    if (propertyId) this.validatePropertyScope(user, propertyId);
    const storeCode = data.store_code || `STR-${Date.now().toString(36).toUpperCase()}`;
    const storeType = String(data.store_type || (propertyId ? 'PROPERTY_STORE' : 'CENTRAL_STORE')).toUpperCase();
    const res = await pool.query(
      `INSERT INTO inventory_stores (store_code, name, store_type, property_id, department, created_by_id)
       VALUES (?, ?, ?, ?, ?, ?) RETURNING *`,
      [storeCode, String(data.name).trim(), storeType, propertyId, data.department || null, user.id]
    );
    return extractRows(res)[0];
  }

  static async listItems({ categoryCode, search, activeOnly = true } = {}) {
    const params = [];
    const where = ['1=1'];
    if (activeOnly !== false && activeOnly !== 'false') where.push('i.is_active = TRUE');
    if (categoryCode && categoryCode !== 'ALL') {
      where.push('i.category_code = ?');
      params.push(String(categoryCode).toUpperCase());
    }
    if (search) {
      const q = `%${String(search).trim()}%`;
      where.push('(i.name ILIKE ? OR i.sku ILIKE ?)');
      params.push(q, q);
    }

    const res = await pool.query(
      `SELECT i.*, c.name AS category_name, s.name AS preferred_supplier_name,
              COALESCE(SUM(b.quantity_on_hand), 0) AS total_quantity_on_hand,
              COALESCE(SUM(b.reserved_quantity), 0) AS total_reserved_quantity
       FROM inventory_items i
       JOIN inventory_categories c ON c.code = i.category_code
       LEFT JOIN suppliers s ON s.id = i.preferred_supplier_id
       LEFT JOIN inventory_stock_balances b ON b.item_id = i.id
       WHERE ${where.join(' AND ')}
       GROUP BY i.id, c.name, s.name
       ORDER BY i.name ASC`,
      params
    );
    return extractRows(res);
  }

  static async createItem(data, user, req = null) {
    this.requireManager(user, 'create inventory items');
    if (!data.name || !data.category_code || !data.unit_of_measure) {
      throw new ValidationError('name, category_code, and unit_of_measure are required.');
    }
    const uom = String(data.unit_of_measure).toUpperCase();
    if (!VALID_UOMS.includes(uom)) {
      throw new ValidationError(`Invalid unit_of_measure '${uom}'.`);
    }
    const minStock = Number(data.min_stock_level ?? 5);
    const reorder = Number(data.reorder_level ?? 10);
    const unitCost = Number(data.unit_cost ?? 0);
    if (minStock < 0 || reorder < 0 || unitCost < 0) {
      throw new ValidationError('Stock thresholds and unit cost cannot be negative.');
    }

    const sku = data.sku ? String(data.sku).trim().toUpperCase() : `SKU-${Date.now().toString(36).toUpperCase()}-${Math.floor(Math.random() * 900 + 100)}`;
    const insRes = await pool.query(
      `INSERT INTO inventory_items
       (sku, name, description, category_code, subcategory, item_type, unit_of_measure,
        min_stock_level, reorder_level, max_stock_level, preferred_supplier_id, unit_cost, created_by_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`,
      [
        sku,
        String(data.name).trim(),
        data.description || null,
        String(data.category_code).toUpperCase(),
        data.subcategory || null,
        String(data.item_type || 'CONSUMABLE').toUpperCase(),
        uom,
        minStock,
        reorder,
        data.max_stock_level !== undefined && data.max_stock_level !== '' ? Number(data.max_stock_level) : null,
        data.preferred_supplier_id ? parseInt(data.preferred_supplier_id, 10) : null,
        unitCost,
        user.id,
      ]
    );
    const created = extractRows(insRes)[0];

    // Optional initial stock via ledger (never direct balance edit)
    const initialQty = Number(data.initial_quantity || 0);
    if (initialQty > 0 && data.initial_store_id) {
      await pool.withTransaction(async (conn) => {
        await this.recordMovement(conn, {
          itemId: created.id,
          storeId: parseInt(data.initial_store_id, 10),
          movementType: 'INITIAL_STOCK',
          quantityDelta: initialQty,
          unitCost,
          referenceType: 'ITEM_INIT',
          referenceId: created.id,
          referenceCode: created.sku,
          reason: 'Initial stock balance on item creation',
          actorUserId: user.id,
        });
      });
    }

    await AuditService.record({
      req,
      actorId: user.id,
      actorEmail: user.email,
      actorRole: user.role,
      action: 'INVENTORY_ITEM_CREATED',
      entityType: 'inventory_item',
      entityId: String(created.id),
      newValues: { sku, name: created.name, uom, unitCost },
    }).catch(() => {});

    return created;
  }

  static async updateItem(itemId, data, user, req = null) {
    this.requireManager(user, 'update inventory items');
    const existingRes = await pool.query('SELECT * FROM inventory_items WHERE id = ? LIMIT 1', [itemId]);
    const existing = extractRows(existingRes)[0];
    if (!existing) throw new NotFoundError(`Inventory item #${itemId} not found.`);

    if (data.unit_of_measure && !VALID_UOMS.includes(String(data.unit_of_measure).toUpperCase())) {
      throw new ValidationError('Invalid unit_of_measure.');
    }
    const minStock = data.min_stock_level !== undefined ? Number(data.min_stock_level) : Number(existing.min_stock_level);
    const reorder = data.reorder_level !== undefined ? Number(data.reorder_level) : Number(existing.reorder_level);
    const unitCost = data.unit_cost !== undefined ? Number(data.unit_cost) : Number(existing.unit_cost);
    if (minStock < 0 || reorder < 0 || unitCost < 0) {
      throw new ValidationError('Thresholds and unit cost cannot be negative.');
    }

    const res = await pool.query(
      `UPDATE inventory_items
       SET name = COALESCE(?, name),
           description = COALESCE(?, description),
           category_code = COALESCE(?, category_code),
           subcategory = COALESCE(?, subcategory),
           min_stock_level = ?,
           reorder_level = ?,
           unit_cost = ?,
           preferred_supplier_id = COALESCE(?, preferred_supplier_id),
           is_active = COALESCE(?, is_active),
           updated_by_id = ?,
           updated_at = NOW()
       WHERE id = ? RETURNING *`,
      [
        data.name ? String(data.name).trim() : null,
        data.description !== undefined ? data.description : null,
        data.category_code ? String(data.category_code).toUpperCase() : null,
        data.subcategory !== undefined ? data.subcategory : null,
        minStock,
        reorder,
        unitCost,
        data.preferred_supplier_id ? parseInt(data.preferred_supplier_id, 10) : null,
        data.is_active !== undefined ? Boolean(data.is_active) : null,
        user.id,
        itemId,
      ]
    );
    return extractRows(res)[0];
  }

  /**
   * Authoritative Transactional Stock Ledger Engine
   * Must be called inside pool.withTransaction(conn)
   */
  static async recordMovement(conn, {
    itemId,
    storeId,
    counterpartyStoreId = null,
    movementType,
    quantityDelta,
    unitCost = 0,
    referenceType = null,
    referenceId = null,
    referenceCode = null,
    reason = null,
    actorUserId = null,
    approvedById = null,
    idempotencyKey = null,
  }) {
    const delta = Number(quantityDelta);
    if (!Number.isFinite(delta) || delta === 0) {
      throw new ValidationError('Movement quantity_delta must be non-zero.');
    }

    if (idempotencyKey) {
      const dupRes = await conn.query(
        'SELECT * FROM inventory_ledger_movements WHERE idempotency_key = ? LIMIT 1',
        [idempotencyKey]
      );
      const dup = extractRows(dupRes)[0];
      if (dup) {
        return { movement: dup, idempotentReplay: true };
      }
    }

    // Lock or initialize store balance row
    await conn.query(
      `INSERT INTO inventory_stock_balances (item_id, store_id, quantity_on_hand, reserved_quantity)
       VALUES (?, ?, 0, 0)
       ON CONFLICT (item_id, store_id) DO NOTHING`,
      [itemId, storeId]
    );
    const balRes = await conn.query(
      'SELECT * FROM inventory_stock_balances WHERE item_id = ? AND store_id = ? FOR UPDATE',
      [itemId, storeId]
    );
    const balRow = extractRows(balRes)[0];
    const prevBal = Number(balRow?.quantity_on_hand || 0);
    const nextBal = Number((prevBal + delta).toFixed(3));

    if (nextBal < 0) {
      throw new ConflictError(`Insufficient stock in store #${storeId} for item #${itemId}: available ${prevBal}, requested change ${delta}.`);
    }

    const movCode = `MOV-${Date.now().toString(36).toUpperCase()}-${Math.floor(Math.random() * 9000 + 1000)}`;
    const movRes = await conn.query(
      `INSERT INTO inventory_ledger_movements (
        movement_code, idempotency_key, item_id, store_id, counterparty_store_id,
        movement_type, quantity_delta, previous_balance, resulting_balance,
        unit_cost, reference_type, reference_id, reference_code, reason, actor_user_id, approved_by_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`,
      [
        movCode,
        idempotencyKey,
        itemId,
        storeId,
        counterpartyStoreId,
        movementType,
        delta,
        prevBal,
        nextBal,
        Number(unitCost || 0),
        referenceType,
        referenceId,
        referenceCode,
        reason,
        actorUserId,
        approvedById,
      ]
    );
    const movement = extractRows(movRes)[0];

    await conn.query(
      'UPDATE inventory_stock_balances SET quantity_on_hand = ?, last_movement_at = NOW(), updated_at = NOW() WHERE id = ?',
      [nextBal, balRow.id]
    );

    // Evaluate low-stock / out-of-stock alerts (deduplicated)
    await this.evaluateStockAlert(conn, itemId, storeId, nextBal);

    return { movement, idempotentReplay: false };
  }

  static async evaluateStockAlert(conn, itemId, storeId, currentQty) {
    const itemRes = await conn.query('SELECT id, name, min_stock_level, reorder_level FROM inventory_items WHERE id = ? LIMIT 1', [itemId]);
    const item = extractRows(itemRes)[0];
    if (!item) return;

    const minLvl = Number(item.min_stock_level || 0);
    const reorderLvl = Number(item.reorder_level || 0);

    // Resolve alerts if stock recovered above reorder level
    if (currentQty > reorderLvl) {
      await conn.query(
        "UPDATE inventory_alerts SET status = 'RESOLVED', resolved_at = NOW() WHERE item_id = ? AND store_id = ? AND status = 'ACTIVE'",
        [itemId, storeId]
      );
      return;
    }

    let alertType = null;
    let threshold = reorderLvl;
    if (currentQty <= 0) {
      alertType = 'OUT_OF_STOCK';
      threshold = 0;
    } else if (currentQty <= minLvl) {
      alertType = 'CRITICAL_STOCK';
      threshold = minLvl;
    } else if (currentQty <= reorderLvl) {
      alertType = 'LOW_STOCK';
      threshold = reorderLvl;
    }

    if (alertType) {
      await conn.query(
        `INSERT INTO inventory_alerts (item_id, store_id, alert_type, current_quantity, threshold_quantity, status)
         VALUES (?, ?, ?, ?, ?, 'ACTIVE')
         ON CONFLICT (item_id, store_id, alert_type) WHERE status = 'ACTIVE'
         DO UPDATE SET current_quantity = EXCLUDED.current_quantity`,
        [itemId, storeId, alertType, currentQty, threshold]
      );
    }
  }

  static async getStockBalances({ storeId, propertyId, lowStockOnly } = {}, user) {
    const role = String(user?.role || '').toUpperCase();
    const params = [];
    const where = ['i.is_active = TRUE', 's.is_active = TRUE'];

    if (!['SUPER_ADMIN', 'OWNER', 'ADMIN'].includes(role) && user?.propertyId) {
      where.push('(s.property_id = ? OR s.store_type = \'CENTRAL_STORE\')');
      params.push(parseInt(user.propertyId, 10));
    } else if (propertyId && propertyId !== 'all') {
      where.push('s.property_id = ?');
      params.push(parseInt(propertyId, 10));
    }

    if (storeId && storeId !== 'ALL') {
      where.push('s.id = ?');
      params.push(parseInt(storeId, 10));
    }

    if (lowStockOnly === true || lowStockOnly === 'true') {
      where.push('COALESCE(b.quantity_on_hand, 0) <= i.reorder_level');
    }

    const res = await pool.query(
      `SELECT b.id AS balance_id, i.id AS item_id, i.sku, i.name AS item_name, i.category_code, i.unit_of_measure,
              i.min_stock_level, i.reorder_level, i.unit_cost,
              s.id AS store_id, s.store_code, s.name AS store_name, s.store_type, s.property_id,
              COALESCE(b.quantity_on_hand, 0) AS quantity_on_hand,
              COALESCE(b.reserved_quantity, 0) AS reserved_quantity,
              ROUND(COALESCE(b.quantity_on_hand, 0) * i.unit_cost, 2) AS stock_value,
              b.last_movement_at
       FROM inventory_stock_balances b
       JOIN inventory_items i ON i.id = b.item_id
       JOIN inventory_stores s ON s.id = b.store_id
       WHERE ${where.join(' AND ')}
       ORDER BY s.name ASC, i.name ASC`,
      params
    );
    return extractRows(res);
  }

  static async listLedger({ itemId, storeId, movementType, limit = 100 } = {}, user) {
    const role = String(user?.role || '').toUpperCase();
    const params = [];
    const where = ['1=1'];
    if (!['SUPER_ADMIN', 'OWNER', 'ADMIN'].includes(role) && user?.propertyId) {
      where.push('(s.property_id = ? OR s.store_type = \'CENTRAL_STORE\')');
      params.push(parseInt(user.propertyId, 10));
    }
    if (itemId) {
      where.push('m.item_id = ?');
      params.push(parseInt(itemId, 10));
    }
    if (storeId) {
      where.push('m.store_id = ?');
      params.push(parseInt(storeId, 10));
    }
    if (movementType && movementType !== 'ALL') {
      where.push('m.movement_type = ?');
      params.push(String(movementType).toUpperCase());
    }
    params.push(Math.min(250, parseInt(limit, 10) || 100));

    const res = await pool.query(
      `SELECT m.*, i.sku, i.name AS item_name, i.unit_of_measure,
              s.name AS store_name, cs.name AS counterparty_store_name,
              u.name AS actor_name
       FROM inventory_ledger_movements m
       JOIN inventory_items i ON i.id = m.item_id
       JOIN inventory_stores s ON s.id = m.store_id
       LEFT JOIN inventory_stores cs ON cs.id = m.counterparty_store_id
       LEFT JOIN users u ON u.id = m.actor_user_id
       WHERE ${where.join(' AND ')}
       ORDER BY m.created_at DESC, m.id DESC
       LIMIT ?`,
      params
    );
    return extractRows(res);
  }

  /**
   * Store-to-Store Transfers (Pending -> Dispatched -> Partially Received / Completed)
   */
  static async listTransfers(user) {
    const res = await pool.query(
      `SELECT t.*, ss.name AS source_store_name, ds.name AS destination_store_name,
              u.name AS requested_by_name
       FROM inventory_transfers t
       JOIN inventory_stores ss ON ss.id = t.source_store_id
       JOIN inventory_stores ds ON ds.id = t.destination_store_id
       LEFT JOIN users u ON u.id = t.requested_by_id
       ORDER BY t.created_at DESC`
    );
    const transfers = extractRows(res);
    for (const tr of transfers) {
      const itemsRes = await pool.query(
        `SELECT ti.*, i.sku, i.name AS item_name, i.unit_of_measure
         FROM inventory_transfer_items ti JOIN inventory_items i ON i.id = ti.item_id WHERE ti.transfer_id = ?`,
        [tr.id]
      );
      tr.items = extractRows(itemsRes);
    }
    return transfers;
  }

  static async createTransfer({ sourceStoreId, destinationStoreId, items, notes }, user) {
    this.requireManager(user, 'create stock transfers');
    if (!sourceStoreId || !destinationStoreId || Number(sourceStoreId) === Number(destinationStoreId)) {
      throw new ValidationError('Distinct sourceStoreId and destinationStoreId are required.');
    }
    if (!Array.isArray(items) || items.length === 0) {
      throw new ValidationError('At least one transfer item is required.');
    }

    const code = `TRF-${Date.now().toString(36).toUpperCase()}-${Math.floor(Math.random() * 900 + 100)}`;
    const transferId = await pool.withTransaction(async (conn) => {
      const tRes = await conn.query(
        `INSERT INTO inventory_transfers (transfer_code, source_store_id, destination_store_id, status, notes, requested_by_id)
         VALUES (?, ?, ?, 'PENDING', ?, ?) RETURNING id`,
        [code, parseInt(sourceStoreId, 10), parseInt(destinationStoreId, 10), notes || null, user.id]
      );
      const id = extractInsertId(tRes);
      for (const it of items) {
        const qty = Number(it.quantity);
        if (!it.itemId || !Number.isFinite(qty) || qty <= 0) {
          throw new ValidationError('Each transfer item requires a positive quantity.');
        }
        await conn.query(
          'INSERT INTO inventory_transfer_items (transfer_id, item_id, quantity_requested) VALUES (?, ?, ?)',
          [id, parseInt(it.itemId, 10), qty]
        );
      }
      return id;
    });

    const list = await this.listTransfers(user);
    return list.find((t) => Number(t.id) === Number(transferId));
  }

  static async dispatchTransfer(transferId, user) {
    this.requireManager(user, 'dispatch stock transfers');
    await pool.withTransaction(async (conn) => {
      const tRes = await conn.query('SELECT * FROM inventory_transfers WHERE id = ? FOR UPDATE', [transferId]);
      const tr = extractRows(tRes)[0];
      if (!tr) throw new NotFoundError('Transfer not found.');
      if (tr.status !== 'PENDING') throw new ConflictError(`Transfer is already ${tr.status}.`);

      const itemsRes = await conn.query('SELECT * FROM inventory_transfer_items WHERE transfer_id = ?', [transferId]);
      const items = extractRows(itemsRes);
      for (const it of items) {
        await this.recordMovement(conn, {
          itemId: it.item_id,
          storeId: tr.source_store_id,
          counterpartyStoreId: tr.destination_store_id,
          movementType: 'PROPERTY_TRANSFER_OUT',
          quantityDelta: -Number(it.quantity_requested),
          referenceType: 'TRANSFER',
          referenceId: tr.id,
          referenceCode: tr.transfer_code,
          reason: `Dispatched transfer ${tr.transfer_code} to store #${tr.destination_store_id}`,
          actorUserId: user.id,
          idempotencyKey: `TRF_OUT_${tr.id}_${it.id}`,
        });
        await conn.query('UPDATE inventory_transfer_items SET quantity_dispatched = ? WHERE id = ?', [it.quantity_requested, it.id]);
      }

      await conn.query(
        "UPDATE inventory_transfers SET status = 'DISPATCHED', dispatched_by_id = ?, dispatched_at = NOW(), updated_at = NOW() WHERE id = ?",
        [user.id, transferId]
      );
    });

    const list = await this.listTransfers(user);
    return list.find((t) => Number(t.id) === Number(transferId));
  }

  static async receiveTransfer(transferId, { receivedItems = null } = {}, user) {
    this.requireManager(user, 'receive stock transfers');
    await pool.withTransaction(async (conn) => {
      const tRes = await conn.query('SELECT * FROM inventory_transfers WHERE id = ? FOR UPDATE', [transferId]);
      const tr = extractRows(tRes)[0];
      if (!tr) throw new NotFoundError('Transfer not found.');
      if (!['DISPATCHED', 'PARTIALLY_RECEIVED'].includes(tr.status)) {
        throw new ConflictError(`Transfer in '${tr.status}' state cannot be received.`);
      }

      const itemsRes = await conn.query('SELECT * FROM inventory_transfer_items WHERE transfer_id = ?', [transferId]);
      const items = extractRows(itemsRes);
      let allComplete = true;

      for (const it of items) {
        const remaining = Number(it.quantity_dispatched) - Number(it.quantity_received);
        const override = Array.isArray(receivedItems) ? receivedItems.find((r) => Number(r.itemId) === Number(it.item_id)) : null;
        const qtyToReceive = override ? Number(override.quantityReceived) : remaining;
        if (qtyToReceive < 0 || qtyToReceive > remaining) {
          throw new ValidationError(`Invalid receive quantity for item #${it.item_id}. Remaining: ${remaining}.`);
        }
        if (qtyToReceive > 0) {
          await this.recordMovement(conn, {
            itemId: it.item_id,
            storeId: tr.destination_store_id,
            counterpartyStoreId: tr.source_store_id,
            movementType: 'PROPERTY_TRANSFER_IN',
            quantityDelta: qtyToReceive,
            referenceType: 'TRANSFER',
            referenceId: tr.id,
            referenceCode: tr.transfer_code,
            reason: `Received transfer ${tr.transfer_code} from store #${tr.source_store_id}`,
            actorUserId: user.id,
            idempotencyKey: `TRF_IN_${tr.id}_${it.id}_${Number(it.quantity_received) + qtyToReceive}`,
          });
          await conn.query('UPDATE inventory_transfer_items SET quantity_received = quantity_received + ? WHERE id = ?', [qtyToReceive, it.id]);
        }
        if (Number(it.quantity_received) + qtyToReceive < Number(it.quantity_dispatched)) {
          allComplete = false;
        }
      }

      await conn.query(
        `UPDATE inventory_transfers
         SET status = ?, received_by_id = ?, completed_at = CASE WHEN ? = 'COMPLETED' THEN NOW() ELSE completed_at END, updated_at = NOW()
         WHERE id = ?`,
        [allComplete ? 'COMPLETED' : 'PARTIALLY_RECEIVED', user.id, allComplete ? 'COMPLETED' : 'PARTIALLY_RECEIVED', transferId]
      );
    });

    const list = await this.listTransfers(user);
    return list.find((t) => Number(t.id) === Number(transferId));
  }

  /**
   * Housekeeping & Maintenance Material Requests, Issues, Consumption & Returns
   */
  static async listAllocations({ sourceModule, housekeepingTaskId, maintenanceId } = {}, user) {
    const params = [];
    const where = ['1=1'];
    if (sourceModule) {
      where.push('a.source_module = ?');
      params.push(String(sourceModule).toUpperCase());
    }
    if (housekeepingTaskId) {
      where.push('a.housekeeping_task_id = ?');
      params.push(parseInt(housekeepingTaskId, 10));
    }
    if (maintenanceId) {
      where.push('a.maintenance_id = ?');
      params.push(parseInt(maintenanceId, 10));
    }
    const role = String(user?.role || '').toUpperCase();
    if (!['SUPER_ADMIN', 'OWNER', 'ADMIN'].includes(role) && user?.propertyId) {
      where.push('a.property_id = ?');
      params.push(parseInt(user.propertyId, 10));
    }

    const res = await pool.query(
      `SELECT a.*, i.sku, i.name AS item_name, i.unit_of_measure, s.name AS store_name,
              COALESCE(b.quantity_on_hand, 0) AS store_available_quantity,
              u_req.name AS requested_by_name, u_iss.name AS issued_by_name
       FROM inventory_material_allocations a
       JOIN inventory_items i ON i.id = a.item_id
       JOIN inventory_stores s ON s.id = a.store_id
       LEFT JOIN inventory_stock_balances b ON b.item_id = a.item_id AND b.store_id = a.store_id
       LEFT JOIN users u_req ON u_req.id = a.requested_by_id
       LEFT JOIN users u_iss ON u_iss.id = a.issued_by_id
       WHERE ${where.join(' AND ')}
       ORDER BY a.created_at DESC`,
      params
    );
    return extractRows(res);
  }

  static async requestMaterial({ sourceModule, housekeepingTaskId = null, maintenanceId = null, dispatchId = null, storeId = null, itemId, quantityRequested, notes = null }, user) {
    const mod = String(sourceModule || '').toUpperCase();
    if (!['HOUSEKEEPING', 'MAINTENANCE'].includes(mod)) {
      throw new ValidationError('sourceModule must be HOUSEKEEPING or MAINTENANCE.');
    }
    const qty = Number(quantityRequested);
    if (!itemId || !Number.isFinite(qty) || qty <= 0) {
      throw new ValidationError('itemId and positive quantityRequested are required.');
    }

    let propertyId = null;
    if (mod === 'HOUSEKEEPING') {
      const tRes = await pool.query('SELECT id, property_id FROM housekeeping_tasks WHERE id = ? LIMIT 1', [housekeepingTaskId]);
      const task = extractRows(tRes)[0];
      if (!task) throw new NotFoundError('Housekeeping task not found.');
      propertyId = task.property_id;
    } else {
      const mRes = await pool.query('SELECT id, property_id FROM maintenance_requests WHERE id = ? LIMIT 1', [maintenanceId]);
      const maint = extractRows(mRes)[0];
      if (!maint) throw new NotFoundError('Maintenance work order not found.');
      propertyId = maint.property_id;
    }
    this.validatePropertyScope(user, propertyId);

    // Resolve default property store if storeId omitted
    let targetStoreId = storeId ? parseInt(storeId, 10) : null;
    if (!targetStoreId) {
      const sRes = await pool.query("SELECT id FROM inventory_stores WHERE property_id = ? AND is_active = TRUE ORDER BY id ASC LIMIT 1", [propertyId]);
      const st = extractRows(sRes)[0];
      if (!st) throw new NotFoundError(`No active store configured for property #${propertyId}.`);
      targetStoreId = st.id;
    }

    const balRes = await pool.query('SELECT quantity_on_hand FROM inventory_stock_balances WHERE item_id = ? AND store_id = ? LIMIT 1', [itemId, targetStoreId]);
    const available = Number(extractRows(balRes)[0]?.quantity_on_hand || 0);
    const isShortage = available < qty;

    const allocCode = `MAT-${Date.now().toString(36).toUpperCase()}-${Math.floor(Math.random() * 900 + 100)}`;
    const insRes = await pool.query(
      `INSERT INTO inventory_material_allocations
       (allocation_code, source_module, housekeeping_task_id, maintenance_id, dispatch_id, property_id, store_id, item_id,
        quantity_requested, status, shortage_flag, requested_by_id, notes)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`,
      [
        allocCode,
        mod,
        housekeepingTaskId || null,
        maintenanceId || null,
        dispatchId || null,
        propertyId,
        targetStoreId,
        parseInt(itemId, 10),
        qty,
        isShortage ? 'SHORTAGE' : 'REQUESTED',
        isShortage,
        user.id,
        notes,
      ]
    );
    const created = extractRows(insRes)[0];

    if (isShortage) {
      await NotificationsService.dispatchNotification({
        userId: user.id,
        type: 'INVENTORY_SHORTAGE',
        title: `Supply Shortage (${mod})`,
        message: `Requested ${qty} of item #${itemId}, but only ${available} available in store #${targetStoreId}.`,
        metadata: { allocationId: created.id, itemId, storeId: targetStoreId, propertyId },
      }).catch(() => {});
    }

    return created;
  }

  static async issueMaterial(allocationId, { quantityIssued = null } = {}, user) {
    this.requireManager(user, 'issue inventory supplies/materials');
    const result = await pool.withTransaction(async (conn) => {
      const aRes = await conn.query('SELECT * FROM inventory_material_allocations WHERE id = ? FOR UPDATE', [allocationId]);
      const alloc = extractRows(aRes)[0];
      if (!alloc) throw new NotFoundError('Material allocation not found.');
      if (['ISSUED', 'CONSUMED', 'RETURNED', 'CANCELLED'].includes(alloc.status)) {
        throw new ConflictError(`Allocation ${alloc.allocation_code} is already ${alloc.status}.`);
      }

      const qty = quantityIssued !== null && quantityIssued !== undefined ? Number(quantityIssued) : Number(alloc.quantity_requested);
      if (!Number.isFinite(qty) || qty <= 0) throw new ValidationError('Positive quantityIssued is required.');

      const itemRes = await conn.query('SELECT unit_cost FROM inventory_items WHERE id = ? LIMIT 1', [alloc.item_id]);
      const unitCost = Number(extractRows(itemRes)[0]?.unit_cost || 0);
      const movType = alloc.source_module === 'HOUSEKEEPING' ? 'HOUSEKEEPING_CONSUMPTION' : 'MAINTENANCE_CONSUMPTION';

      await this.recordMovement(conn, {
        itemId: alloc.item_id,
        storeId: alloc.store_id,
        movementType: movType,
        quantityDelta: -qty,
        unitCost,
        referenceType: alloc.source_module,
        referenceId: alloc.housekeeping_task_id || alloc.maintenance_id,
        referenceCode: alloc.allocation_code,
        reason: `Issued ${qty} for ${alloc.source_module} (${alloc.allocation_code})`,
        actorUserId: user.id,
        approvedById: user.id,
        idempotencyKey: `ALLOC_ISSUE_${alloc.id}`,
      });

      const updRes = await conn.query(
        `UPDATE inventory_material_allocations
         SET quantity_issued = ?, status = 'ISSUED', shortage_flag = FALSE, issued_by_id = ?, updated_at = NOW()
         WHERE id = ? RETURNING *`,
        [qty, user.id, allocationId]
      );
      return extractRows(updRes)[0];
    });
    return result;
  }

  static async recordConsumptionAndReturn(allocationId, { quantityConsumed, quantityReturned = 0, notes = null }, user) {
    const consumed = Number(quantityConsumed);
    const returned = Number(quantityReturned || 0);
    if (!Number.isFinite(consumed) || consumed < 0 || !Number.isFinite(returned) || returned < 0) {
      throw new ValidationError('Consumed and returned quantities must be non-negative.');
    }

    return pool.withTransaction(async (conn) => {
      const aRes = await conn.query('SELECT * FROM inventory_material_allocations WHERE id = ? FOR UPDATE', [allocationId]);
      const alloc = extractRows(aRes)[0];
      if (!alloc) throw new NotFoundError('Material allocation not found.');
      if (alloc.status !== 'ISSUED') {
        throw new ConflictError(`Allocation must be ISSUED before recording consumption/return (current: ${alloc.status}).`);
      }
      if (consumed + returned > Number(alloc.quantity_issued)) {
        throw new ValidationError(`Consumed (${consumed}) + Returned (${returned}) cannot exceed issued quantity (${alloc.quantity_issued}).`);
      }

      if (returned > 0) {
        const itemRes = await conn.query('SELECT unit_cost FROM inventory_items WHERE id = ? LIMIT 1', [alloc.item_id]);
        const unitCost = Number(extractRows(itemRes)[0]?.unit_cost || 0);
        await this.recordMovement(conn, {
          itemId: alloc.item_id,
          storeId: alloc.store_id,
          movementType: 'INTERNAL_RETURN',
          quantityDelta: returned,
          unitCost,
          referenceType: alloc.source_module,
          referenceId: alloc.housekeeping_task_id || alloc.maintenance_id,
          referenceCode: alloc.allocation_code,
          reason: `Returned unused ${returned} from ${alloc.allocation_code}`,
          actorUserId: user.id,
          idempotencyKey: `ALLOC_RET_${alloc.id}`,
        });
      }

      const nextStatus = returned > 0 && consumed === 0 ? 'RETURNED' : returned > 0 ? 'PARTIALLY_RETURNED' : 'CONSUMED';
      const updRes = await conn.query(
        `UPDATE inventory_material_allocations
         SET quantity_consumed = ?, quantity_returned = ?, status = ?, notes = COALESCE(?, notes), updated_at = NOW()
         WHERE id = ? RETURNING *`,
        [consumed, returned, nextStatus, notes, allocationId]
      );
      return extractRows(updRes)[0];
    });
  }

  /**
   * Stocktaking & Controlled Adjustments
   */
  static async listStockCounts(user) {
    const res = await pool.query(
      `SELECT c.*, s.name AS store_name, u.name AS counted_by_name, ua.name AS approved_by_name
       FROM inventory_stock_counts c
       JOIN inventory_stores s ON s.id = c.store_id
       LEFT JOIN users u ON u.id = c.counted_by_id
       LEFT JOIN users ua ON ua.id = c.approved_by_id
       ORDER BY c.created_at DESC`
    );
    const counts = extractRows(res);
    for (const c of counts) {
      const itemsRes = await pool.query(
        `SELECT ci.*, i.sku, i.name AS item_name, i.unit_of_measure
         FROM inventory_stock_count_items ci JOIN inventory_items i ON i.id = ci.item_id WHERE ci.stock_count_id = ?`,
        [c.id]
      );
      c.items = extractRows(itemsRes);
    }
    return counts;
  }

  static async createStockCount({ storeId, items, notes }, user) {
    this.requireManager(user, 'submit physical stock counts');
    if (!storeId || !Array.isArray(items) || items.length === 0) {
      throw new ValidationError('storeId and counted items are required.');
    }
    const stRes = await pool.query('SELECT * FROM inventory_stores WHERE id = ? LIMIT 1', [storeId]);
    const store = extractRows(stRes)[0];
    if (!store) throw new NotFoundError('Store not found.');
    if (store.property_id) this.validatePropertyScope(user, store.property_id);

    const code = `CNT-${Date.now().toString(36).toUpperCase()}-${Math.floor(Math.random() * 900 + 100)}`;
    const countId = await pool.withTransaction(async (conn) => {
      const cRes = await conn.query(
        `INSERT INTO inventory_stock_counts (count_code, store_id, property_id, status, notes, counted_by_id)
         VALUES (?, ?, ?, 'SUBMITTED', ?, ?) RETURNING id`,
        [code, storeId, store.property_id, notes || null, user.id]
      );
      const id = extractInsertId(cRes);
      for (const it of items) {
        const counted = Number(it.countedQuantity);
        if (!it.itemId || !Number.isFinite(counted) || counted < 0) {
          throw new ValidationError('Counted quantity must be a non-negative number.');
        }
        const bRes = await conn.query(
          'SELECT quantity_on_hand FROM inventory_stock_balances WHERE item_id = ? AND store_id = ? LIMIT 1',
          [it.itemId, storeId]
        );
        const sysQty = Number(extractRows(bRes)[0]?.quantity_on_hand || 0);
        const variance = Number((counted - sysQty).toFixed(3));
        await conn.query(
          `INSERT INTO inventory_stock_count_items (stock_count_id, item_id, system_quantity, counted_quantity, variance_quantity, reason)
           VALUES (?, ?, ?, ?, ?, ?)`,
          [id, parseInt(it.itemId, 10), sysQty, counted, variance, it.reason || null]
        );
      }
      return id;
    });

    const list = await this.listStockCounts(user);
    return list.find((c) => Number(c.id) === Number(countId));
  }

  static async approveStockCount(countId, { decision = 'APPROVED' } = {}, user) {
    const role = String(user?.role || '').toUpperCase();
    if (!ADMIN_ROLES.includes(role) && role !== 'MANAGER' && role !== 'OPERATIONS_MANAGER') {
      throw new ForbiddenError('Unauthorized to approve stocktaking adjustments.');
    }

    await pool.withTransaction(async (conn) => {
      const cRes = await conn.query('SELECT * FROM inventory_stock_counts WHERE id = ? FOR UPDATE', [countId]);
      const count = extractRows(cRes)[0];
      if (!count) throw new NotFoundError('Stock count not found.');
      if (count.status !== 'SUBMITTED') throw new ConflictError(`Stock count is already ${count.status}.`);
      if (Number(count.counted_by_id) === Number(user.id) && !['SUPER_ADMIN', 'OWNER', 'ADMIN'].includes(role)) {
        throw new ForbiddenError('Separation of duties: Counter cannot approve their own stock adjustment.');
      }

      if (decision === 'APPROVED') {
        const itemsRes = await conn.query('SELECT * FROM inventory_stock_count_items WHERE stock_count_id = ?', [countId]);
        for (const it of extractRows(itemsRes)) {
          const variance = Number(it.variance_quantity);
          if (variance !== 0) {
            await this.recordMovement(conn, {
              itemId: it.item_id,
              storeId: count.store_id,
              movementType: 'APPROVED_ADJUSTMENT',
              quantityDelta: variance,
              referenceType: 'STOCK_COUNT',
              referenceId: count.id,
              referenceCode: count.count_code,
              reason: it.reason || `Approved physical count adjustment (${count.count_code})`,
              actorUserId: count.counted_by_id,
              approvedById: user.id,
              idempotencyKey: `CNT_ADJ_${count.id}_${it.id}`,
            });
          }
        }
      }

      await conn.query(
        'UPDATE inventory_stock_counts SET status = ?, approved_by_id = ?, approved_at = NOW() WHERE id = ?',
        [decision === 'APPROVED' ? 'APPROVED' : 'REJECTED', user.id, countId]
      );
    });

    const list = await this.listStockCounts(user);
    return list.find((c) => Number(c.id) === Number(countId));
  }

  static async listAlerts(user) {
    const role = String(user?.role || '').toUpperCase();
    const params = [];
    let propFilter = '';
    if (!['SUPER_ADMIN', 'OWNER', 'ADMIN'].includes(role) && user?.propertyId) {
      propFilter = "AND (s.property_id = ? OR s.store_type = 'CENTRAL_STORE')";
      params.push(parseInt(user.propertyId, 10));
    }
    const res = await pool.query(
      `SELECT a.*, i.sku, i.name AS item_name, i.unit_of_measure, i.preferred_supplier_id,
              s.name AS store_name, s.property_id
       FROM inventory_alerts a
       JOIN inventory_items i ON i.id = a.item_id
       JOIN inventory_stores s ON s.id = a.store_id
       WHERE a.status IN ('ACTIVE', 'ACKNOWLEDGED') ${propFilter}
       ORDER BY CASE a.alert_type WHEN 'OUT_OF_STOCK' THEN 0 WHEN 'CRITICAL_STOCK' THEN 1 ELSE 2 END, a.created_at DESC`,
      params
    );
    return extractRows(res);
  }

  static async acknowledgeAlert(alertId, user) {
    this.requireManager(user, 'acknowledge inventory alerts');
    await pool.query("UPDATE inventory_alerts SET status = 'ACKNOWLEDGED', acknowledged_by_id = ? WHERE id = ?", [user.id, alertId]);
    return { acknowledged: true, id: alertId };
  }

  static async getInventoryReports({ propertyId } = {}, user) {
    const role = String(user?.role || '').toUpperCase();
    const params = [];
    let propClause = '';
    if (!['SUPER_ADMIN', 'OWNER', 'ADMIN'].includes(role) && user?.propertyId) {
      propClause = 'AND s.property_id = ?';
      params.push(parseInt(user.propertyId, 10));
    } else if (propertyId && propertyId !== 'all') {
      propClause = 'AND s.property_id = ?';
      params.push(parseInt(propertyId, 10));
    }

    const [valRes, consRes, alertCountRes, poCountRes] = await Promise.all([
      pool.query(
        `SELECT COUNT(DISTINCT b.item_id)::int AS stocked_skus,
                COALESCE(SUM(b.quantity_on_hand * i.unit_cost), 0)::numeric(12,2) AS total_stock_value
         FROM inventory_stock_balances b
         JOIN inventory_items i ON i.id = b.item_id
         JOIN inventory_stores s ON s.id = b.store_id
         WHERE i.is_active = TRUE ${propClause}`,
        params
      ),
      pool.query(
        `SELECT m.movement_type, COUNT(*)::int AS movement_count,
                COALESCE(SUM(ABS(m.quantity_delta)), 0)::numeric(12,2) AS total_qty,
                COALESCE(SUM(ABS(m.quantity_delta) * m.unit_cost), 0)::numeric(12,2) AS total_value
         FROM inventory_ledger_movements m
         JOIN inventory_stores s ON s.id = m.store_id
         WHERE m.movement_type IN ('HOUSEKEEPING_CONSUMPTION', 'MAINTENANCE_CONSUMPTION') ${propClause}
         GROUP BY m.movement_type`,
        params
      ),
      pool.query(
        `SELECT COUNT(*)::int AS active_alerts FROM inventory_alerts a JOIN inventory_stores s ON s.id = a.store_id WHERE a.status = 'ACTIVE' ${propClause}`,
        params
      ),
      pool.query(
        `SELECT status, COUNT(*)::int AS count, COALESCE(SUM(total_amount), 0)::numeric(12,2) AS total_amount
         FROM purchase_orders po JOIN inventory_stores s ON s.id = po.store_id
         WHERE 1=1 ${propClause}
         GROUP BY status`,
        params
      ),
    ]);

    return {
      valuation: extractRows(valRes)[0] || { stocked_skus: 0, total_stock_value: 0 },
      consumptionByDepartment: extractRows(consRes),
      activeAlerts: extractRows(alertCountRes)[0]?.active_alerts || 0,
      purchaseOrdersByStatus: extractRows(poCountRes),
    };
  }
}

module.exports = InventoryService;
