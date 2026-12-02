import React, { useState, useEffect, useMemo } from 'react';
import Card from '../../components/ui/Card';
import Button from '../../components/ui/Button';
import Badge from '../../components/ui/Badge';
import Modal from '../../components/ui/Modal';
import { inventoryService } from '../../services/api';
import { useProperty } from '../../context/PropertyContext';
import { useAuth } from '../../context/AuthContext';
import { useToast } from '../../context/ToastContext';
import { formatNaira } from '../../utils/currency';

const MANAGER_ROLES = ['SUPER_ADMIN', 'ADMIN', 'MANAGER', 'OPERATIONS_MANAGER'];
const FINANCE_ROLES = ['SUPER_ADMIN', 'OWNER', 'ADMIN', 'MANAGER', 'OPERATIONS_MANAGER'];
const UOMS = ['PIECES', 'PACKS', 'BOTTLES', 'LITRES', 'MILLILITRES', 'KILOGRAMS', 'GRAMS', 'ROLLS', 'BOXES', 'SETS', 'METRES'];

const TABS = [
  { key: 'OVERVIEW', label: '📊 Overview & Alerts' },
  { key: 'CATALOGUE', label: '📦 Catalogue & Stock' },
  { key: 'TRANSFERS', label: '🔄 Stores & Transfers' },
  { key: 'LEDGER', label: '📒 Movement Ledger' },
  { key: 'SUPPLIERS', label: '🏢 Suppliers' },
  { key: 'PRS', label: '📝 Purchase Requests' },
  { key: 'POS', label: '🛒 Purchase Orders & GRN' },
  { key: 'INVOICES', label: '💳 Invoices & Expenses' },
  { key: 'STOCKTAKE', label: '📋 Stocktaking' },
];

export default function InventoryPage() {
  const { activePropertyId } = useProperty();
  const { user } = useAuth();
  const { addToast } = useToast();

  const role = String(user?.role || '').toUpperCase();
  const isManager = MANAGER_ROLES.includes(role);
  const isFinance = FINANCE_ROLES.includes(role);

  const [activeTab, setActiveTab] = useState('OVERVIEW');
  const [loading, setLoading] = useState(false);

  // Core data
  const [categories, setCategories] = useState([]);
  const [stores, setStores] = useState([]);
  const [items, setItems] = useState([]);
  const [balances, setBalances] = useState([]);
  const [ledger, setLedger] = useState([]);
  const [alerts, setAlerts] = useState([]);
  const [reports, setReports] = useState(null);
  const [transfers, setTransfers] = useState([]);
  const [suppliers, setSuppliers] = useState([]);
  const [prs, setPrs] = useState([]);
  const [pos, setPos] = useState([]);
  const [grns, setGrns] = useState([]);
  const [invoices, setInvoices] = useState([]);
  const [stockCounts, setStockCounts] = useState([]);
  const [approvalLimit, setApprovalLimit] = useState(250000);

  // Filters
  const [search, setSearch] = useState('');
  const [catFilter, setCatFilter] = useState('ALL');
  const [storeFilter, setStoreFilter] = useState('ALL');

  // Modals
  const [showItemModal, setShowItemModal] = useState(false);
  const [itemForm, setItemForm] = useState({
    name: '', sku: '', category_code: 'HOUSEKEEPING_CHEMICALS', unit_of_measure: 'PIECES',
    min_stock_level: 5, reorder_level: 10, unit_cost: 0, initial_quantity: 0, initial_store_id: '',
  });

  const [showSupplierModal, setShowSupplierModal] = useState(false);
  const [supForm, setSupForm] = useState({ name: '', contact_person: '', phone: '', email: '', payment_terms: 'NET_30', lead_time_days: 3 });

  const [showTransferModal, setShowTransferModal] = useState(false);
  const [trfForm, setTrfForm] = useState({ sourceStoreId: '', destinationStoreId: '', itemId: '', quantity: 1, notes: '' });

  const [showPrModal, setShowPrModal] = useState(false);
  const [prForm, setPrForm] = useState({ property_id: '', store_id: '', item_id: '', quantity_requested: 10, reason: '', priority: 'NORMAL', preferred_supplier_id: '', submitImmediately: true });

  const [showPoModal, setShowPoModal] = useState(false);
  const [poTargetPr, setPoTargetPr] = useState(null);
  const [poSupplierId, setPoSupplierId] = useState('');

  const [showGrnModal, setShowGrnModal] = useState(false);
  const [grnTargetPo, setGrnTargetPo] = useState(null);
  const [grnQtyMap, setGrnQtyMap] = useState({});
  const [grnNotes, setGrnNotes] = useState('');

  const [showInvModal, setShowInvModal] = useState(false);
  const [invForm, setInvForm] = useState({ purchase_order_id: '', invoice_number: '', invoiced_amount: '' });

  const [showCountModal, setShowCountModal] = useState(false);
  const [countForm, setCountForm] = useState({ storeId: '', itemId: '', countedQuantity: 0, reason: '' });

  const propParam = activePropertyId && activePropertyId !== 'all' ? activePropertyId : undefined;

  const loadBase = async () => {
    setLoading(true);
    try {
      const [catR, stR, itR, balR, alR, repR, supR, limR] = await Promise.all([
        inventoryService.listCategories(),
        inventoryService.listStores(),
        inventoryService.listItems({}),
        inventoryService.getBalances({ propertyId: propParam }),
        inventoryService.listAlerts(),
        inventoryService.getReports({ propertyId: propParam }),
        inventoryService.listSuppliers(),
        inventoryService.getApprovalLimit().catch(() => ({ data: { managerApprovalLimitNgn: 250000 } })),
      ]);
      setCategories(catR.data || []);
      setStores(stR.data || []);
      setItems(itR.data || []);
      setBalances(balR.data || []);
      setAlerts(alR.data || []);
      setReports(repR.data || null);
      setSuppliers(supR.data || []);
      setApprovalLimit(limR.data?.managerApprovalLimitNgn || 250000);
    } catch (err) {
      addToast(err.message || 'Failed to load inventory data', 'error');
    } finally {
      setLoading(false);
    }
  };

  const loadTabSpecific = async () => {
    try {
      if (activeTab === 'LEDGER') setLedger((await inventoryService.listLedger({})).data || []);
      if (activeTab === 'TRANSFERS') setTransfers((await inventoryService.listTransfers()).data || []);
      if (activeTab === 'PRS') setPrs((await inventoryService.listPRs()).data || []);
      if (activeTab === 'POS') {
        const [poR, grnR] = await Promise.all([inventoryService.listPOs(), inventoryService.listGRNs()]);
        setPos(poR.data || []);
        setGrns(grnR.data || []);
      }
      if (activeTab === 'INVOICES' && isFinance) {
        const [invR, poR] = await Promise.all([inventoryService.listInvoices(), inventoryService.listPOs()]);
        setInvoices(invR.data || []);
        setPos(poR.data || []);
      }
      if (activeTab === 'STOCKTAKE') setStockCounts((await inventoryService.listStockCounts()).data || []);
    } catch (err) {
      addToast(err.message || 'Failed to load tab data', 'error');
    }
  };

  useEffect(() => { loadBase(); }, [activePropertyId]);
  useEffect(() => { loadTabSpecific(); }, [activeTab, activePropertyId]);

  const filteredItems = useMemo(() => {
    return items.filter((it) => {
      if (catFilter !== 'ALL' && it.category_code !== catFilter) return false;
      if (search && !`${it.name} ${it.sku}`.toLowerCase().includes(search.toLowerCase())) return false;
      return true;
    });
  }, [items, catFilter, search]);

  const filteredBalances = useMemo(() => {
    return balances.filter((b) => {
      if (storeFilter !== 'ALL' && String(b.store_id) !== String(storeFilter)) return false;
      if (catFilter !== 'ALL' && b.category_code !== catFilter) return false;
      if (search && !`${b.item_name} ${b.sku} ${b.store_name}`.toLowerCase().includes(search.toLowerCase())) return false;
      return true;
    });
  }, [balances, storeFilter, catFilter, search]);

  const handleAction = async (fn, msg) => {
    try {
      await fn();
      addToast(msg, 'success');
      await Promise.all([loadBase(), loadTabSpecific()]);
    } catch (err) {
      addToast(err.message || 'Operation failed', 'error');
    }
  };

  const handleOpenPoPdf = async (poId) => {
    try {
      const blob = await inventoryService.getPOPdfBlob(poId);
      const url = URL.createObjectURL(blob);
      window.open(url, '_blank', 'noopener,noreferrer');
    } catch (err) {
      addToast(err.message || 'Failed to open PO PDF', 'error');
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
      {/* Header */}
      <div className="page-header">
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
            <h1 className="page-title" style={{ margin: 0 }}>Inventory, Supplies &amp; Procurement</h1>
            <Badge status="available">STAGE 2.7 LEDGER</Badge>
          </div>
          <p className="page-subtitle" style={{ marginTop: '0.35rem' }}>
            Central &amp; property stores, auditable stock movements, supplier procurement, goods receiving, and expense integration.
          </p>
        </div>
        {isManager && (
          <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
            <Button size="small" variant="outline" onClick={() => setShowPrModal(true)}>+ Purchase Request</Button>
            <Button size="small" variant="primary" onClick={() => setShowItemModal(true)}>+ New Inventory Item</Button>
          </div>
        )}
      </div>

      {/* Navigation Tabs */}
      <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
        {TABS.filter((t) => t.key !== 'INVOICES' || isFinance).map((t) => (
          <Button
            key={t.key}
            size="small"
            variant={activeTab === t.key ? 'primary' : 'outline'}
            onClick={() => setActiveTab(t.key)}
          >
            {t.label}
          </Button>
        ))}
      </div>

      {/* OVERVIEW & ALERTS */}
      {activeTab === 'OVERVIEW' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '0.85rem' }}>
            <Card>
              <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', fontWeight: 600 }}>Catalogued SKUs</div>
              <div style={{ fontSize: '1.5rem', fontWeight: 800, marginTop: '0.25rem' }}>{items.length}</div>
            </Card>
            <Card>
              <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', fontWeight: 600 }}>Total Stock Valuation</div>
              <div style={{ fontSize: '1.5rem', fontWeight: 800, marginTop: '0.25rem', color: '#10b981' }}>
                {formatNaira(reports?.valuation?.total_stock_value || 0)}
              </div>
            </Card>
            <Card>
              <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', fontWeight: 600 }}>Active Low/Out Alerts</div>
              <div style={{ fontSize: '1.5rem', fontWeight: 800, marginTop: '0.25rem', color: alerts.length > 0 ? '#ef4444' : '#10b981' }}>
                {alerts.length}
              </div>
            </Card>
            <Card>
              <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', fontWeight: 600 }}>Stores Configured</div>
              <div style={{ fontSize: '1.5rem', fontWeight: 800, marginTop: '0.25rem' }}>{stores.length}</div>
            </Card>
          </div>

          <Card title={`Low-Stock & Reorder Alerts (${alerts.length})`}>
            {alerts.length === 0 ? (
              <div style={{ color: 'var(--text-secondary)', fontSize: '0.85rem' }}>No active low-stock or out-of-stock alerts.</div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                {alerts.map((al) => (
                  <div key={al.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', padding: '0.65rem', border: '1px solid var(--border-default)', borderRadius: 'var(--radius-sm)', flexWrap: 'wrap' }}>
                    <div style={{ fontSize: '0.84rem' }}>
                      <Badge variant={al.alert_type === 'OUT_OF_STOCK' ? 'danger' : 'warning'}>{al.alert_type}</Badge>{' '}
                      <strong>{al.item_name}</strong> ({al.sku}) at <strong>{al.store_name}</strong> — Qty: {al.current_quantity} {al.unit_of_measure} (Threshold: {al.threshold_quantity})
                    </div>
                    {isManager && (
                      <div style={{ display: 'flex', gap: '0.4rem' }}>
                        <Button size="small" variant="outline" onClick={() => handleAction(() => inventoryService.acknowledgeAlert(al.id), 'Alert acknowledged')}>
                          Acknowledge
                        </Button>
                        <Button
                          size="small"
                          variant="primary"
                          onClick={() => {
                            setPrForm((f) => ({
                              ...f,
                              property_id: al.property_id || '1',
                              store_id: String(al.store_id),
                              item_id: String(al.item_id),
                              reason: `Replenish ${al.alert_type} for ${al.item_name}`,
                            }));
                            setShowPrModal(true);
                          }}
                        >
                          + Reorder PR
                        </Button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </Card>

          <Card title="Department Consumption Summary (Actual Ledger)">
            {(reports?.consumptionByDepartment || []).length === 0 ? (
              <div style={{ color: 'var(--text-secondary)', fontSize: '0.85rem' }}>No housekeeping or maintenance consumption movements recorded yet.</div>
            ) : (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '0.75rem' }}>
                {reports.consumptionByDepartment.map((c) => (
                  <div key={c.movement_type} style={{ padding: '0.75rem', border: '1px solid var(--border-default)', borderRadius: 'var(--radius-sm)' }}>
                    <div style={{ fontWeight: 700, fontSize: '0.84rem' }}>{c.movement_type.replace(/_/g, ' ')}</div>
                    <div style={{ fontSize: '0.82rem', marginTop: '0.25rem' }}>
                      Movements: {c.movement_count} • Qty: {c.total_qty} • Value: {formatNaira(c.total_value)}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </Card>
        </div>
      )}

      {/* CATALOGUE & STOCK BALANCES */}
      {activeTab === 'CATALOGUE' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
          <Card>
            <div style={{ display: 'flex', gap: '0.6rem', flexWrap: 'wrap' }}>
              <input className="input-field" style={{ maxWidth: 240 }} placeholder="Search SKU or item name..." value={search} onChange={(e) => setSearch(e.target.value)} />
              <select className="input-field" style={{ maxWidth: 220 }} value={catFilter} onChange={(e) => setCatFilter(e.target.value)}>
                <option value="ALL">All Categories</option>
                {categories.map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}
              </select>
              <select className="input-field" style={{ maxWidth: 220 }} value={storeFilter} onChange={(e) => setStoreFilter(e.target.value)}>
                <option value="ALL">All Stores</option>
                {stores.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            </div>
          </Card>

          <Card title={`Central Inventory Catalogue (${filteredItems.length})`}>
            <div style={{ overflowX: 'auto' }}>
              <table className="data-table">
                <thead>
                  <tr>
                    <th>SKU</th><th>Item</th><th>Category</th><th>UOM</th><th>Unit Cost</th><th>Min / Reorder</th><th>Total On Hand</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredItems.map((it) => (
                    <tr key={it.id}>
                      <td style={{ fontFamily: 'monospace', fontWeight: 700 }}>{it.sku}</td>
                      <td><strong>{it.name}</strong></td>
                      <td>{it.category_name}</td>
                      <td>{it.unit_of_measure}</td>
                      <td>{formatNaira(it.unit_cost)}</td>
                      <td>{it.min_stock_level} / {it.reorder_level}</td>
                      <td><strong>{it.total_quantity_on_hand}</strong></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>

          <Card title={`Store-Level Stock Balances (${filteredBalances.length})`}>
            <div style={{ overflowX: 'auto' }}>
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Store</th><th>SKU</th><th>Item</th><th>On Hand</th><th>Stock Value</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredBalances.map((b) => (
                    <tr key={b.balance_id}>
                      <td>{b.store_name}</td>
                      <td style={{ fontFamily: 'monospace' }}>{b.sku}</td>
                      <td>{b.item_name}</td>
                      <td><strong>{b.quantity_on_hand} {b.unit_of_measure}</strong></td>
                      <td>{formatNaira(b.stock_value)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        </div>
      )}

      {/* STORES & TRANSFERS */}
      {activeTab === 'TRANSFERS' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
          <Card title={`Stores (${stores.length})`} actions={isManager && <Button size="small" variant="primary" onClick={() => setShowTransferModal(true)}>+ New Stock Transfer</Button>}>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '0.65rem' }}>
              {stores.map((s) => (
                <div key={s.id} style={{ padding: '0.75rem', border: '1px solid var(--border-default)', borderRadius: 'var(--radius-sm)' }}>
                  <div style={{ fontWeight: 700 }}>{s.name}</div>
                  <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)' }}>{s.store_code} • {s.store_type}</div>
                </div>
              ))}
            </div>
          </Card>

          <Card title={`Stock Transfers (${transfers.length})`}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
              {transfers.map((tr) => (
                <div key={tr.id} style={{ padding: '0.75rem', border: '1px solid var(--border-default)', borderRadius: 'var(--radius-sm)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
                  <div>
                    <strong>{tr.transfer_code}</strong>: {tr.source_store_name} → {tr.destination_store_name} • <Badge variant={tr.status === 'COMPLETED' ? 'success' : 'info'}>{tr.status}</Badge>
                    <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', marginTop: 4 }}>
                      {(tr.items || []).map((i) => `${i.item_name}: ${i.quantity_requested} ${i.unit_of_measure}`).join(', ')}
                    </div>
                  </div>
                  {isManager && (
                    <div style={{ display: 'flex', gap: '0.4rem' }}>
                      {tr.status === 'PENDING' && <Button size="small" variant="primary" onClick={() => handleAction(() => inventoryService.dispatchTransfer(tr.id), 'Transfer dispatched')}>Dispatch</Button>}
                      {['DISPATCHED', 'PARTIALLY_RECEIVED'].includes(tr.status) && <Button size="small" variant="primary" onClick={() => handleAction(() => inventoryService.receiveTransfer(tr.id, {}), 'Transfer received')}>Receive All</Button>}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </Card>
        </div>
      )}

      {/* LEDGER */}
      {activeTab === 'LEDGER' && (
        <Card title={`Immutable Stock Movement Ledger (${ledger.length})`}>
          <div style={{ overflowX: 'auto' }}>
            <table className="data-table">
              <thead>
                <tr>
                  <th>Code</th><th>Type</th><th>Store</th><th>Item</th><th>Delta</th><th>Prev → Result</th><th>Reference</th><th>Actor</th><th>Time</th>
                </tr>
              </thead>
              <tbody>
                {ledger.map((m) => (
                  <tr key={m.id}>
                    <td style={{ fontFamily: 'monospace', fontSize: '0.76rem' }}>{m.movement_code}</td>
                    <td><Badge variant={Number(m.quantity_delta) > 0 ? 'success' : 'warning'}>{m.movement_type}</Badge></td>
                    <td>{m.store_name}</td>
                    <td>{m.item_name}</td>
                    <td style={{ fontWeight: 700, color: Number(m.quantity_delta) > 0 ? '#10b981' : '#ef4444' }}>
                      {Number(m.quantity_delta) > 0 ? `+${m.quantity_delta}` : m.quantity_delta}
                    </td>
                    <td>{m.previous_balance} → {m.resulting_balance}</td>
                    <td>{m.reference_code || '—'}</td>
                    <td>{m.actor_name || 'System'}</td>
                    <td style={{ fontSize: '0.76rem' }}>{new Date(m.created_at).toLocaleString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {/* SUPPLIERS */}
      {activeTab === 'SUPPLIERS' && (
        <Card title={`Suppliers Directory (${suppliers.length})`} actions={isManager && <Button size="small" variant="primary" onClick={() => setShowSupplierModal(true)}>+ Add Supplier</Button>}>
          <div style={{ overflowX: 'auto' }}>
            <table className="data-table">
              <thead>
                <tr><th>Code</th><th>Name</th><th>Contact</th><th>Terms</th><th>Lead Time</th><th>Status</th></tr>
              </thead>
              <tbody>
                {suppliers.map((s) => (
                  <tr key={s.id}>
                    <td style={{ fontFamily: 'monospace' }}>{s.supplier_code}</td>
                    <td><strong>{s.name}</strong></td>
                    <td>{s.contact_person || '—'} {s.phone ? `• ${s.phone}` : ''}</td>
                    <td>{s.payment_terms || 'Restricted'}</td>
                    <td>{s.lead_time_days} days</td>
                    <td><Badge variant="success">{s.status}</Badge></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {/* PURCHASE REQUESTS */}
      {activeTab === 'PRS' && (
        <Card title={`Purchase Requests (Mgr Limit: ${formatNaira(approvalLimit)})`} actions={isManager && <Button size="small" variant="primary" onClick={() => setShowPrModal(true)}>+ New PR</Button>}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.65rem' }}>
            {prs.map((pr) => (
              <div key={pr.id} style={{ padding: '0.85rem', border: '1px solid var(--border-default)', borderRadius: 'var(--radius-sm)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
                <div>
                  <strong>{pr.pr_code}</strong> • {pr.property_name} ({pr.store_name}) • Est: <strong>{formatNaira(pr.estimated_total_cost)}</strong> • <Badge variant={pr.status === 'APPROVED' || pr.status === 'CONVERTED_TO_PO' ? 'success' : pr.status === 'REJECTED' ? 'danger' : 'warning'}>{pr.status}</Badge>
                  <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', marginTop: 4 }}>
                    By {pr.requested_by_name} • Reason: {pr.reason}
                    {pr.rejection_reason ? ` • Rejected: ${pr.rejection_reason}` : ''}
                  </div>
                </div>
                <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
                  {pr.status === 'DRAFT' && <Button size="small" variant="outline" onClick={() => handleAction(() => inventoryService.submitPR(pr.id), 'PR submitted')}>Submit</Button>}
                  {isManager && pr.status === 'SUBMITTED' && Number(pr.requested_by_id) !== Number(user?.id) && (
                    <>
                      <Button size="small" variant="primary" onClick={() => handleAction(() => inventoryService.reviewPR(pr.id, { decision: 'APPROVED' }), 'PR approved')}>Approve</Button>
                      <Button size="small" variant="outline" onClick={() => handleAction(() => inventoryService.reviewPR(pr.id, { decision: 'REJECTED', rejectionReason: 'Rejected by reviewer' }), 'PR rejected')}>Reject</Button>
                    </>
                  )}
                  {isManager && pr.status === 'APPROVED' && (
                    <Button size="small" variant="primary" onClick={() => { setPoTargetPr(pr); setPoSupplierId(String(pr.preferred_supplier_id || suppliers[0]?.id || '')); setShowPoModal(true); }}>
                      Generate PO
                    </Button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </Card>
      )}

      {/* PURCHASE ORDERS & GRN */}
      {activeTab === 'POS' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
          <Card title={`Purchase Orders (${pos.length})`}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.65rem' }}>
              {pos.map((po) => (
                <div key={po.id} style={{ padding: '0.85rem', border: '1px solid var(--border-default)', borderRadius: 'var(--radius-sm)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
                  <div>
                    <strong>{po.po_code}</strong> • {po.supplier_name} • Total: <strong>{formatNaira(po.total_amount)}</strong> • <Badge variant={po.status === 'FULLY_RECEIVED' ? 'success' : 'info'}>{po.status}</Badge>
                    <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', marginTop: 4 }}>
                      {(po.items || []).map((i) => `${i.item_name}: ${i.quantity_received}/${i.quantity_ordered}`).join(' | ')}
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
                    <Button size="small" variant="outline" onClick={() => handleOpenPoPdf(po.id)}>📄 PDF</Button>
                    {isManager && ['DRAFT', 'PENDING_APPROVAL'].includes(po.status) && <Button size="small" variant="primary" onClick={() => handleAction(() => inventoryService.approvePO(po.id), 'PO approved')}>Approve</Button>}
                    {isManager && po.status === 'APPROVED' && <Button size="small" variant="outline" onClick={() => handleAction(() => inventoryService.sendPO(po.id), 'PO sent to supplier')}>Mark Sent</Button>}
                    {isManager && ['APPROVED', 'SENT_TO_SUPPLIER', 'PARTIALLY_RECEIVED'].includes(po.status) && (
                      <Button
                        size="small"
                        variant="primary"
                        onClick={() => {
                          setGrnTargetPo(po);
                          const initMap = {};
                          (po.items || []).forEach((it) => { initMap[it.id] = Math.max(0, Number(it.quantity_ordered) - Number(it.quantity_received)); });
                          setGrnQtyMap(initMap);
                          setShowGrnModal(true);
                        }}
                      >
                        Record Delivery (GRN)
                      </Button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </Card>

          <Card title={`Goods Receipts (${grns.length})`}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.45rem' }}>
              {grns.map((g) => (
                <div key={g.id} style={{ padding: '0.6rem', border: '1px solid var(--border-default)', borderRadius: 'var(--radius-sm)', fontSize: '0.82rem' }}>
                  <strong>{g.grn_code}</strong> (PO: {g.po_code}) • {g.supplier_name} → {g.store_name} • <Badge variant="info">{g.delivery_status}</Badge> • Value: {formatNaira(g.total_accepted_value)}
                </div>
              ))}
            </div>
          </Card>
        </div>
      )}

      {/* INVOICES & EXPENSES */}
      {activeTab === 'INVOICES' && isFinance && (
        <Card title={`Supplier Invoices & Expense Linkage (${invoices.length})`} actions={<Button size="small" variant="primary" onClick={() => setShowInvModal(true)}>+ Record Supplier Invoice</Button>}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
            {invoices.map((inv) => (
              <div key={inv.id} style={{ padding: '0.75rem', border: '1px solid var(--border-default)', borderRadius: 'var(--radius-sm)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
                <div style={{ fontSize: '0.84rem' }}>
                  <strong>{inv.invoice_number}</strong> (PO: {inv.po_code}) • {inv.supplier_name} • Amount: <strong>{formatNaira(inv.invoiced_amount)}</strong> • <Badge variant={inv.status === 'DISCREPANCY' ? 'danger' : 'success'}>{inv.status}</Badge>
                  {inv.expense_code && <span style={{ marginLeft: 8 }}>Linked Expense: <strong>{inv.expense_code}</strong> ({inv.expense_status})</span>}
                  {inv.discrepancy_notes && <div style={{ color: '#f87171', fontSize: '0.76rem' }}>{inv.discrepancy_notes}</div>}
                </div>
                {!inv.expense_id && (
                  <Button size="small" variant="primary" onClick={() => handleAction(() => inventoryService.createExpenseFromInvoice(inv.id), 'Expense created in Financial System')}>
                    Create Expense
                  </Button>
                )}
              </div>
            ))}
          </div>
        </Card>
      )}

      {/* STOCKTAKING */}
      {activeTab === 'STOCKTAKE' && (
        <Card title={`Physical Stock Counts & Adjustments (${stockCounts.length})`} actions={isManager && <Button size="small" variant="primary" onClick={() => setShowCountModal(true)}>+ Submit Stock Count</Button>}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
            {stockCounts.map((c) => (
              <div key={c.id} style={{ padding: '0.75rem', border: '1px solid var(--border-default)', borderRadius: 'var(--radius-sm)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
                <div>
                  <strong>{c.count_code}</strong> • {c.store_name} • <Badge variant={c.status === 'APPROVED' ? 'success' : 'warning'}>{c.status}</Badge>
                  <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', marginTop: 4 }}>
                    {(c.items || []).map((i) => `${i.item_name}: Sys ${i.system_quantity} vs Counted ${i.counted_quantity} (Var: ${i.variance_quantity})`).join(' | ')}
                  </div>
                </div>
                {isManager && c.status === 'SUBMITTED' && (
                  <Button size="small" variant="primary" onClick={() => handleAction(() => inventoryService.approveStockCount(c.id, { decision: 'APPROVED' }), 'Stock adjustment approved')}>
                    Approve Adjustment
                  </Button>
                )}
              </div>
            ))}
          </div>
        </Card>
      )}

      {/* MODALS */}
      <Modal isOpen={showItemModal} onClose={() => setShowItemModal(false)} title="Create Inventory Item" size="md">
        <form onSubmit={(e) => { e.preventDefault(); handleAction(() => inventoryService.createItem(itemForm), 'Item created').then(() => setShowItemModal(false)); }} style={{ display: 'flex', flexDirection: 'column', gap: '0.65rem' }}>
          <input placeholder="Item Name" value={itemForm.name} onChange={(e) => setItemForm({ ...itemForm, name: e.target.value })} required />
          <input placeholder="SKU (optional auto-generated)" value={itemForm.sku} onChange={(e) => setItemForm({ ...itemForm, sku: e.target.value })} />
          <select value={itemForm.category_code} onChange={(e) => setItemForm({ ...itemForm, category_code: e.target.value })}>
            {categories.map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}
          </select>
          <select value={itemForm.unit_of_measure} onChange={(e) => setItemForm({ ...itemForm, unit_of_measure: e.target.value })}>
            {UOMS.map((u) => <option key={u} value={u}>{u}</option>)}
          </select>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '0.5rem' }}>
            <div><label>Min Stock</label><input type="number" min="0" value={itemForm.min_stock_level} onChange={(e) => setItemForm({ ...itemForm, min_stock_level: e.target.value })} /></div>
            <div><label>Reorder</label><input type="number" min="0" value={itemForm.reorder_level} onChange={(e) => setItemForm({ ...itemForm, reorder_level: e.target.value })} /></div>
            <div><label>Unit Cost</label><input type="number" min="0" step="0.01" value={itemForm.unit_cost} onChange={(e) => setItemForm({ ...itemForm, unit_cost: e.target.value })} /></div>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.5rem' }}>
            <select value={itemForm.initial_store_id} onChange={(e) => setItemForm({ ...itemForm, initial_store_id: e.target.value })}>
              <option value="">Initial Store (optional)</option>
              {stores.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
            <input type="number" min="0" placeholder="Initial Qty" value={itemForm.initial_quantity} onChange={(e) => setItemForm({ ...itemForm, initial_quantity: e.target.value })} />
          </div>
          <Button type="submit" variant="primary">Save Item</Button>
        </form>
      </Modal>

      <Modal isOpen={showSupplierModal} onClose={() => setShowSupplierModal(false)} title="Add Supplier" size="md">
        <form onSubmit={(e) => { e.preventDefault(); handleAction(() => inventoryService.createSupplier(supForm), 'Supplier created').then(() => setShowSupplierModal(false)); }} style={{ display: 'flex', flexDirection: 'column', gap: '0.65rem' }}>
          <input placeholder="Supplier Name" value={supForm.name} onChange={(e) => setSupForm({ ...supForm, name: e.target.value })} required />
          <input placeholder="Contact Person" value={supForm.contact_person} onChange={(e) => setSupForm({ ...supForm, contact_person: e.target.value })} />
          <input placeholder="Phone" value={supForm.phone} onChange={(e) => setSupForm({ ...supForm, phone: e.target.value })} />
          <input placeholder="Email" value={supForm.email} onChange={(e) => setSupForm({ ...supForm, email: e.target.value })} />
          <input placeholder="Payment Terms (e.g. NET_30)" value={supForm.payment_terms} onChange={(e) => setSupForm({ ...supForm, payment_terms: e.target.value })} />
          <Button type="submit" variant="primary">Save Supplier</Button>
        </form>
      </Modal>

      <Modal isOpen={showTransferModal} onClose={() => setShowTransferModal(false)} title="Create Stock Transfer" size="md">
        <form onSubmit={(e) => { e.preventDefault(); handleAction(() => inventoryService.createTransfer({ sourceStoreId: trfForm.sourceStoreId, destinationStoreId: trfForm.destinationStoreId, items: [{ itemId: trfForm.itemId, quantity: trfForm.quantity }], notes: trfForm.notes }), 'Transfer created').then(() => setShowTransferModal(false)); }} style={{ display: 'flex', flexDirection: 'column', gap: '0.65rem' }}>
          <select value={trfForm.sourceStoreId} onChange={(e) => setTrfForm({ ...trfForm, sourceStoreId: e.target.value })} required>
            <option value="">Source Store...</option>
            {stores.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
          <select value={trfForm.destinationStoreId} onChange={(e) => setTrfForm({ ...trfForm, destinationStoreId: e.target.value })} required>
            <option value="">Destination Store...</option>
            {stores.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
          <select value={trfForm.itemId} onChange={(e) => setTrfForm({ ...trfForm, itemId: e.target.value })} required>
            <option value="">Select Item...</option>
            {items.map((i) => <option key={i.id} value={i.id}>{i.name} ({i.sku})</option>)}
          </select>
          <input type="number" min="0.01" step="0.01" value={trfForm.quantity} onChange={(e) => setTrfForm({ ...trfForm, quantity: e.target.value })} required />
          <Button type="submit" variant="primary">Create Transfer</Button>
        </form>
      </Modal>

      <Modal isOpen={showPrModal} onClose={() => setShowPrModal(false)} title="New Purchase Request" size="md">
        <form onSubmit={(e) => {
          e.preventDefault();
          const st = stores.find((s) => String(s.id) === String(prForm.store_id));
          handleAction(() => inventoryService.createPR({
            property_id: Number(prForm.property_id || st?.property_id || 1),
            store_id: Number(prForm.store_id),
            preferred_supplier_id: prForm.preferred_supplier_id || null,
            priority: prForm.priority,
            reason: prForm.reason,
            submitImmediately: true,
            items: [{ item_id: Number(prForm.item_id), quantity_requested: Number(prForm.quantity_requested) }],
          }), 'Purchase request submitted').then(() => setShowPrModal(false));
        }} style={{ display: 'flex', flexDirection: 'column', gap: '0.65rem' }}>
          <select value={prForm.store_id} onChange={(e) => setPrForm({ ...prForm, store_id: e.target.value })} required>
            <option value="">Destination Store...</option>
            {stores.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
          <select value={prForm.item_id} onChange={(e) => setPrForm({ ...prForm, item_id: e.target.value })} required>
            <option value="">Select Item...</option>
            {items.map((i) => <option key={i.id} value={i.id}>{i.name} ({i.sku}) — {formatNaira(i.unit_cost)}</option>)}
          </select>
          <input type="number" min="1" value={prForm.quantity_requested} onChange={(e) => setPrForm({ ...prForm, quantity_requested: e.target.value })} required />
          <input placeholder="Reason for replenishment..." value={prForm.reason} onChange={(e) => setPrForm({ ...prForm, reason: e.target.value })} required />
          <Button type="submit" variant="primary">Submit Purchase Request</Button>
        </form>
      </Modal>

      <Modal isOpen={showPoModal} onClose={() => setShowPoModal(false)} title={`Convert ${poTargetPr?.pr_code || ''} to Purchase Order`} size="md">
        <form onSubmit={(e) => { e.preventDefault(); handleAction(() => inventoryService.createPOFromPR(poTargetPr.id, { supplierId: Number(poSupplierId) }), 'Purchase Order created').then(() => setShowPoModal(false)); }} style={{ display: 'flex', flexDirection: 'column', gap: '0.65rem' }}>
          <select value={poSupplierId} onChange={(e) => setPoSupplierId(e.target.value)} required>
            <option value="">Select Supplier...</option>
            {suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
          <Button type="submit" variant="primary">Create Purchase Order</Button>
        </form>
      </Modal>

      <Modal isOpen={showGrnModal} onClose={() => setShowGrnModal(false)} title={`Record Goods Receipt (${grnTargetPo?.po_code || ''})`} size="md">
        <form onSubmit={(e) => {
          e.preventDefault();
          const payloadItems = (grnTargetPo?.items || []).map((it) => ({
            po_item_id: it.id,
            quantity_accepted: Number(grnQtyMap[it.id] || 0),
            quantity_damaged_rejected: 0,
          }));
          handleAction(() => inventoryService.recordGRN(grnTargetPo.id, { items: payloadItems, notes: grnNotes }), 'Goods receipt recorded').then(() => setShowGrnModal(false));
        }} style={{ display: 'flex', flexDirection: 'column', gap: '0.65rem' }}>
          {(grnTargetPo?.items || []).map((it) => (
            <div key={it.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem' }}>
              <span>{it.item_name} (Ordered: {it.quantity_ordered}, Recd: {it.quantity_received})</span>
              <input type="number" min="0" max={Number(it.quantity_ordered) - Number(it.quantity_received)} value={grnQtyMap[it.id] ?? 0} onChange={(e) => setGrnQtyMap({ ...grnQtyMap, [it.id]: e.target.value })} style={{ width: 90 }} />
            </div>
          ))}
          <input placeholder="Delivery notes..." value={grnNotes} onChange={(e) => setGrnNotes(e.target.value)} />
          <Button type="submit" variant="primary">Confirm Goods Receipt</Button>
        </form>
      </Modal>

      <Modal isOpen={showInvModal} onClose={() => setShowInvModal(false)} title="Record Supplier Invoice" size="md">
        <form onSubmit={(e) => { e.preventDefault(); handleAction(() => inventoryService.recordInvoice(invForm), 'Supplier invoice recorded').then(() => setShowInvModal(false)); }} style={{ display: 'flex', flexDirection: 'column', gap: '0.65rem' }}>
          <select value={invForm.purchase_order_id} onChange={(e) => setInvForm({ ...invForm, purchase_order_id: e.target.value })} required>
            <option value="">Select Purchase Order...</option>
            {pos.map((p) => <option key={p.id} value={p.id}>{p.po_code} — {p.supplier_name} ({formatNaira(p.total_amount)})</option>)}
          </select>
          <input placeholder="Supplier Invoice Number" value={invForm.invoice_number} onChange={(e) => setInvForm({ ...invForm, invoice_number: e.target.value })} required />
          <input type="number" min="0.01" step="0.01" placeholder="Invoiced Amount (NGN)" value={invForm.invoiced_amount} onChange={(e) => setInvForm({ ...invForm, invoiced_amount: e.target.value })} required />
          <Button type="submit" variant="primary">Record Invoice</Button>
        </form>
      </Modal>

      <Modal isOpen={showCountModal} onClose={() => setShowCountModal(false)} title="Submit Physical Stock Count" size="md">
        <form onSubmit={(e) => { e.preventDefault(); handleAction(() => inventoryService.createStockCount({ storeId: Number(countForm.storeId), items: [{ itemId: Number(countForm.itemId), countedQuantity: Number(countForm.countedQuantity), reason: countForm.reason }], notes: countForm.reason }), 'Stock count submitted').then(() => setShowCountModal(false)); }} style={{ display: 'flex', flexDirection: 'column', gap: '0.65rem' }}>
          <select value={countForm.storeId} onChange={(e) => setCountForm({ ...countForm, storeId: e.target.value })} required>
            <option value="">Select Store...</option>
            {stores.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
          <select value={countForm.itemId} onChange={(e) => setCountForm({ ...countForm, itemId: e.target.value })} required>
            <option value="">Select Item...</option>
            {items.map((i) => <option key={i.id} value={i.id}>{i.name} ({i.sku})</option>)}
          </select>
          <input type="number" min="0" step="0.01" placeholder="Physical Counted Quantity" value={countForm.countedQuantity} onChange={(e) => setCountForm({ ...countForm, countedQuantity: e.target.value })} required />
          <input placeholder="Count / Discrepancy Reason" value={countForm.reason} onChange={(e) => setCountForm({ ...countForm, reason: e.target.value })} required />
          <Button type="submit" variant="primary">Submit Count</Button>
        </form>
      </Modal>
    </div>
  );
}
