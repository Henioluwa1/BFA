import React, { useState, useEffect } from 'react';
import Button from '../ui/Button';
import Badge from '../ui/Badge';
import { inventoryService } from '../../services/api';
import { useToast } from '../../context/ToastContext';

const SUPERVISOR_ROLES = ['SUPER_ADMIN', 'ADMIN', 'MANAGER', 'OPERATIONS_MANAGER'];

export default function MaterialAllocationPanel({ sourceModule, housekeepingTaskId = null, maintenanceId = null, user }) {
  const { addToast } = useToast();
  const [allocations, setAllocations] = useState([]);
  const [items, setItems] = useState([]);
  const [itemId, setItemId] = useState('');
  const [qty, setQty] = useState('1');
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);

  const isSupervisor = SUPERVISOR_ROLES.includes(String(user?.role || '').toUpperCase());

  const load = async () => {
    try {
      const [allocRes, itemsRes] = await Promise.all([
        inventoryService.listAllocations({
          sourceModule,
          housekeepingTaskId: housekeepingTaskId || undefined,
          maintenanceId: maintenanceId || undefined,
        }),
        inventoryService.listItems({ activeOnly: true }),
      ]);
      setAllocations(allocRes.data || []);
      setItems(itemsRes.data || []);
    } catch {
      // silent fallback
    }
  };

  useEffect(() => {
    if (housekeepingTaskId || maintenanceId) load();
  }, [housekeepingTaskId, maintenanceId]);

  const handleRequest = async (e) => {
    e.preventDefault();
    if (!itemId) return;
    setBusy(true);
    try {
      await inventoryService.requestMaterial({
        sourceModule,
        housekeepingTaskId,
        maintenanceId,
        itemId: Number(itemId),
        quantityRequested: Number(qty),
        notes,
      });
      addToast('Supply / material request recorded', 'success');
      setItemId('');
      setQty('1');
      setNotes('');
      load();
    } catch (err) {
      addToast(err.message || 'Failed to request material', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleIssue = async (id) => {
    setBusy(true);
    try {
      await inventoryService.issueMaterial(id, {});
      addToast('Stock issued and ledger updated', 'success');
      load();
    } catch (err) {
      addToast(err.message || 'Issue failed', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleConsumeAll = async (alloc) => {
    setBusy(true);
    try {
      await inventoryService.consumeAndReturn(alloc.id, {
        quantityConsumed: Number(alloc.quantity_issued),
        quantityReturned: 0,
      });
      addToast('Consumption recorded', 'success');
      load();
    } catch (err) {
      addToast(err.message || 'Failed to record consumption', 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ padding: '0.85rem', background: 'var(--bg-surface)', border: '1px solid var(--border-default)', borderRadius: 'var(--radius-md)', display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
      <div style={{ fontSize: '0.84rem', fontWeight: 700 }}>
        📦 {sourceModule === 'HOUSEKEEPING' ? 'Cleaning Supplies & Linen' : 'Maintenance Materials'} ({allocations.length})
      </div>

      <form onSubmit={handleRequest} style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center' }}>
        <select value={itemId} onChange={(e) => setItemId(e.target.value)} style={{ flex: 2, minWidth: 160 }} required>
          <option value="">Select inventory item...</option>
          {items.map((it) => (
            <option key={it.id} value={it.id}>
              {it.name} ({it.sku}) — Stock: {it.total_quantity_on_hand} {it.unit_of_measure}
            </option>
          ))}
        </select>
        <input type="number" min="0.01" step="0.01" value={qty} onChange={(e) => setQty(e.target.value)} style={{ width: 85 }} required />
        <input placeholder="Note..." value={notes} onChange={(e) => setNotes(e.target.value)} style={{ flex: 1, minWidth: 120 }} />
        <Button type="submit" size="small" variant="outline" disabled={busy}>+ Request</Button>
      </form>

      {allocations.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
          {allocations.map((a) => (
            <div key={a.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', padding: '0.45rem 0.6rem', background: 'var(--bg-card)', borderRadius: 'var(--radius-sm)', fontSize: '0.78rem', flexWrap: 'wrap' }}>
              <div>
                <strong>{a.item_name}</strong> ({a.allocation_code}) — Req: {a.quantity_requested} {a.unit_of_measure}
                {a.quantity_issued > 0 ? ` • Issued: ${a.quantity_issued}` : ''}
                {a.quantity_consumed > 0 ? ` • Consumed: ${a.quantity_consumed}` : ''}
                {a.shortage_flag && <span style={{ color: '#f87171', marginLeft: 6 }}>⚠ Shortage (Avail: {a.store_available_quantity})</span>}
              </div>
              <div style={{ display: 'flex', gap: '0.4rem', alignItems: 'center' }}>
                <Badge variant={a.status === 'CONSUMED' ? 'success' : a.status === 'SHORTAGE' ? 'danger' : 'info'}>{a.status}</Badge>
                {isSupervisor && ['REQUESTED', 'SHORTAGE'].includes(a.status) && (
                  <Button size="small" variant="primary" disabled={busy} onClick={() => handleIssue(a.id)}>Issue</Button>
                )}
                {a.status === 'ISSUED' && (
                  <Button size="small" variant="outline" disabled={busy} onClick={() => handleConsumeAll(a)}>Mark Consumed</Button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
