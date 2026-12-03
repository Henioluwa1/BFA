import React, { useState, useEffect } from 'react';
import Card from '../ui/Card';
import Button from '../ui/Button';
import Badge from '../ui/Badge';
import Modal from '../ui/Modal';
import { financialService } from '../../services/api';
import { useAuth } from '../../context/AuthContext';
import { useToast } from '../../context/ToastContext';
import { formatNaira } from '../../utils/currency';

const SUB_VIEWS = [
  { key: 'revenue', label: '📈 Revenue Control' },
  { key: 'reconciliation', label: '🔄 Payment Reconciliation' },
  { key: 'receivables', label: '📥 Receivables & Ageing' },
  { key: 'payables', label: '📤 Accounts Payable' },
  { key: 'cash_pnl', label: '💹 Cash Flow & Property P&L' },
  { key: 'budgets', label: '🎯 Budgets & Controls' },
  { key: 'reports', label: '📑 15 Financial Reports' },
];

const REPORTS_15 = [
  { key: 'monthly_management', label: 'Monthly Management' },
  { key: 'revenue_report', label: 'Revenue Report' },
  { key: 'property_pnl', label: 'Property P&L' },
  { key: 'profit_and_loss', label: 'Profit & Loss' },
  { key: 'cash_flow', label: 'Cash Flow' },
  { key: 'trial_balance', label: 'Trial Balance' },
  { key: 'general_ledger', label: 'General Ledger' },
  { key: 'balance_sheet', label: 'Balance Sheet' },
  { key: 'accounts_receivable', label: 'Accounts Receivable' },
  { key: 'accounts_payable', label: 'Accounts Payable' },
  { key: 'expense_report', label: 'Expense Report' },
  { key: 'payment_reconciliation', label: 'Payment Reconciliation' },
  { key: 'supplier_statement', label: 'Supplier Statement' },
  { key: 'budget_vs_actual', label: 'Budget vs Actual' },
  { key: 'outstanding_commitments', label: 'Open Commitments' },
  { key: 'tax_summary', label: 'Tax Summary' },
  { key: 'period_end_adjustments', label: 'Period Adjustments' },
];

function formatReportValue(key, val) {
  if (val === null || val === undefined || val === '') return '—';
  if (typeof val === 'boolean') return val ? 'YES' : 'NO';
  if (typeof val === 'number' || (typeof val === 'string' && /^-?\d+(\.\d+)?$/.test(val))) {
    const k = String(key).toLowerCase();
    if (k.includes('pct') || k.includes('rate')) return `${Number(val).toFixed(1)}%`;
    if (
      k === 'id' ||
      k.endsWith('id') ||
      k.endsWith('_id') ||
      k.includes('count') ||
      k.includes('bookings') ||
      k.includes('units') ||
      k.includes('nights') ||
      k.includes('days') ||
      k.includes('year')
    ) {
      return String(val);
    }
    return formatNaira(Number(val));
  }
  return String(val);
}

function FormattedReportView({ report }) {
  if (!report) {
    return <div style={{ padding: '1.5rem', textAlign: 'center', color: 'var(--text-secondary)' }}>No report data available for this selection.</div>;
  }
  const meta = report.metadata || {};
  const data = report.data || {};

  const scalarEntries = [];
  const tableEntries = [];
  for (const [k, v] of Object.entries(data)) {
    if (Array.isArray(v)) {
      tableEntries.push({ key: k, rows: v });
    } else if (v !== null && typeof v === 'object') {
      for (const [subK, subV] of Object.entries(v)) {
        if (Array.isArray(subV)) {
          tableEntries.push({ key: `${k} — ${subK}`, rows: subV });
        } else if (subV !== null && typeof subV === 'object') {
          for (const [leafK, leafV] of Object.entries(subV)) {
            if (!Array.isArray(leafV) && typeof leafV !== 'object') {
              scalarEntries.push({ key: `${subK}.${leafK}`, label: `${subK.replace(/_/g, ' ')} • ${leafK.replace(/_/g, ' ')}`, value: leafV });
            }
          }
        } else {
          scalarEntries.push({ key: subK, label: subK.replace(/_/g, ' '), value: subV });
        }
      }
    } else {
      scalarEntries.push({ key: k, label: k.replace(/_/g, ' '), value: v });
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: '0.65rem', padding: '0.75rem', border: '1px solid var(--border-default)', borderRadius: 'var(--radius-sm)', background: 'var(--bg-surface)' }}>
        <div><div style={{ fontSize: '0.72rem', color: 'var(--text-secondary)' }}>Period</div><strong>{meta.period?.fromDate} → {meta.period?.toDate}</strong></div>
        <div><div style={{ fontSize: '0.72rem', color: 'var(--text-secondary)' }}>Scope / Currency</div><strong>{meta.scope || 'All'} ({meta.currency || 'NGN'})</strong></div>
        <div><div style={{ fontSize: '0.72rem', color: 'var(--text-secondary)' }}>Posted Journals</div><strong>{meta.postedJournalsCount ?? 0}</strong></div>
        <div>
          <div style={{ fontSize: '0.72rem', color: 'var(--text-secondary)' }}>Statutory Status</div>
          <Badge variant={meta.isStatutoryReady ? 'success' : 'warning'}>{meta.isStatutoryReady ? 'STATUTORY READY' : 'INCOMPLETE LEDGER'}</Badge>
        </div>
      </div>

      {meta.exclusions && (
        <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', padding: '0.55rem 0.75rem', borderLeft: '3px solid var(--accent-gold, #c25e2e)', background: 'var(--bg-surface)' }}>
          ℹ <strong>Basis &amp; Exclusions:</strong> {meta.exclusions}
        </div>
      )}

      {scalarEntries.length > 0 && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(175px, 1fr))', gap: '0.65rem' }}>
          {scalarEntries.map((item, idx) => (
            <div key={`${item.key}-${idx}`} style={{ padding: '0.7rem', border: '1px solid var(--border-default)', borderRadius: 'var(--radius-sm)' }}>
              <div style={{ fontSize: '0.72rem', color: 'var(--text-secondary)', textTransform: 'capitalize' }}>{item.label}</div>
              <div style={{ fontSize: '1.05rem', fontWeight: 800, marginTop: 3 }}>{formatReportValue(item.key, item.value)}</div>
            </div>
          ))}
        </div>
      )}

      {tableEntries.map((tbl) => (
        <div key={tbl.key} style={{ overflowX: 'auto' }}>
          <h4 style={{ margin: '0 0 0.4rem', textTransform: 'capitalize', fontSize: '0.9rem' }}>{tbl.key.replace(/_/g, ' ')}</h4>
          {tbl.rows.length === 0 ? (
            <div style={{ fontSize: '0.82rem', color: 'var(--text-secondary)', padding: '0.5rem 0' }}>No records in this section for the selected period.</div>
          ) : typeof tbl.rows[0] !== 'object' || tbl.rows[0] === null ? (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.4rem', padding: '0.25rem 0' }}>
              {tbl.rows.slice(0, 50).map((item, idx) => (
                <Badge key={idx} variant="neutral">{String(item)}</Badge>
              ))}
            </div>
          ) : (
            <table className="data-table">
              <thead>
                <tr>
                  {Object.keys(tbl.rows[0]).filter((col) => typeof tbl.rows[0][col] !== 'object' || tbl.rows[0][col] === null).map((col) => (
                    <th key={col} style={{ textTransform: 'capitalize' }}>{col.replace(/_/g, ' ')}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {tbl.rows.slice(0, 50).map((row, rIdx) => (
                  <tr key={rIdx}>
                    {Object.keys(tbl.rows[0]).filter((col) => typeof tbl.rows[0][col] !== 'object' || tbl.rows[0][col] === null).map((col) => (
                      <td key={col}>{formatReportValue(col, row[col])}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      ))}
    </div>
  );
}

export default function Stage30ControlCentre({ propertyFilter, fromDate, toDate }) {
  const { user } = useAuth();
  const { addToast } = useToast();
  const role = String(user?.role || '').toUpperCase();
  const canWrite = ['ADMIN', 'MANAGER', 'OPERATIONS_MANAGER'].includes(role);
  const canApprove = ['ADMIN', 'OWNER'].includes(role);

  const [sub, setSub] = useState('revenue');
  const [loading, setLoading] = useState(false);
  const [revenue, setRevenue] = useState(null);
  const [recons, setRecons] = useState([]);
  const [arData, setArData] = useState(null);
  const [apData, setApData] = useState(null);
  const [cashFlow, setCashFlow] = useState(null);
  const [pnl, setPnl] = useState(null);
  const [budgets, setBudgets] = useState([]);
  const [reportType, setReportType] = useState('monthly_management');
  const [reportData, setReportData] = useState(null);

  const [budgetModalOpen, setBudgetModalOpen] = useState(false);
  const [budgetForm, setBudgetForm] = useState({ periodType: 'MONTHLY', fiscalYear: new Date().getFullYear(), periodNumber: 1, category: 'MAINTENANCE', allocatedAmount: '' });

  const params = {
    propertyId: propertyFilter && propertyFilter !== 'all' ? propertyFilter : undefined,
    fromDate: fromDate || undefined,
    toDate: toDate || undefined,
  };

  const loadSub = async () => {
    setLoading(true);
    try {
      if (sub === 'revenue') {
        setRevenue((await financialService.getStage30Revenue(params)).data || null);
      } else if (sub === 'reconciliation') {
        setRecons((await financialService.listStage30Reconciliations(params)).data?.reconciliations || []);
      } else if (sub === 'receivables') {
        setArData((await financialService.getStage30Receivables(params)).data || null);
      } else if (sub === 'payables') {
        setApData((await financialService.listStage30Payables(params)).data || null);
      } else if (sub === 'cash_pnl') {
        const [cfRes, pnlRes] = await Promise.all([
          financialService.getStage30CashFlow(params),
          financialService.getStage30PropertyPnL(params),
        ]);
        setCashFlow(cfRes.data || null);
        setPnl(pnlRes.data || null);
      } else if (sub === 'budgets') {
        setBudgets((await financialService.listStage30Budgets(params)).data?.budgets || []);
      } else if (sub === 'reports') {
        setReportData((await financialService.getStage30Report({ ...params, reportType })).data || null);
      }
    } catch (err) {
      addToast(err.message || 'Failed to load Stage 3.0 financial data', 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadSub();
  }, [sub, propertyFilter, fromDate, toDate, reportType]);

  const handleReconcile = async (paymentId, status) => {
    try {
      await financialService.reconcileStage30Payment(paymentId, {
        status,
        discrepancyReason: status === 'DISCREPANCY' ? 'Flagged for amount/reference review' : undefined,
      });
      addToast(`Payment #${paymentId} marked ${status}`, 'success');
      loadSub();
    } catch (err) {
      addToast(err.message || 'Reconciliation failed', 'error');
    }
  };

  const handleCreateBudget = async (e) => {
    e.preventDefault();
    try {
      await financialService.createStage30Budget({
        ...budgetForm,
        propertyId: propertyFilter && propertyFilter !== 'all' ? Number(propertyFilter) : undefined,
        allocatedAmount: Number(budgetForm.allocatedAmount),
      });
      addToast('Budget submitted for approval', 'success');
      setBudgetModalOpen(false);
      setBudgetForm({ periodType: 'MONTHLY', fiscalYear: new Date().getFullYear(), periodNumber: 1, category: 'MAINTENANCE', allocatedAmount: '' });
      loadSub();
    } catch (err) {
      addToast(err.message || 'Failed to create budget', 'error');
    }
  };

  const handleReviewBudget = async (budgetId, action) => {
    try {
      await financialService.reviewStage30Budget(budgetId, {
        action,
        rejectionReason: action === 'REJECT' ? 'Rejected during financial review' : undefined,
      });
      addToast(`Budget ${action.toLowerCase()}d`, 'success');
      loadSub();
    } catch (err) {
      addToast(err.message || 'Budget review failed', 'error');
    }
  };

  const handleExport = async (format) => {
    try {
      const res = await financialService.exportStage30ReportBlob({ ...params, reportType, format });
      const { buildDownloadFilename, extractFilenameFromHeaders } = await import('../../utils/downloadFilename');
      const finTitles = {
        'financial-overview': 'Financial_Overview',
        overview: 'Financial_Overview',
        'income-statement': 'Income_Statement',
        'balance-sheet': 'Balance_Sheet',
        'cash-flow': 'Cash_Flow_Statement',
        'revenue-control': 'Revenue_Control_Report',
        reconciliation: 'Financial_Reconciliation_Report',
        receivables: 'Accounts_Receivable_Report',
        payables: 'Accounts_Payable_Report',
        'budget-variance': 'Budget_Variance_Report',
        'tax-summary': 'Tax_Compliance_Summary',
        'trial-balance': 'Trial_Balance_Report',
        'general-ledger': 'General_Ledger_Export',
      };
      const rKey = String(reportType || 'financial').toLowerCase();
      const fallback = buildDownloadFilename({
        title: finTitles[rKey] || `Financial_${rKey}_Report`,
        startDate: params?.fromDate,
        endDate: params?.toDate,
        extension: format,
      });
      const blob = new Blob([res.data], { type: format === 'pdf' ? 'application/pdf' : 'text/csv' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = extractFilenameFromHeaders(res.headers, fallback);
      a.click();
      URL.revokeObjectURL(url);
      addToast(`Exported ${reportType} ${format.toUpperCase()}`, 'success');
    } catch (err) {
      addToast(err.message || 'Export failed', 'error');
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
      <Card>
        <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
          {SUB_VIEWS.map((v) => (
            <Button key={v.key} size="small" variant={sub === v.key ? 'primary' : 'outline'} onClick={() => setSub(v.key)}>
              {v.label}
            </Button>
          ))}
        </div>
      </Card>

      {loading ? (
        <Card><div style={{ padding: '2rem', textAlign: 'center', color: 'var(--text-secondary)' }}>Loading Stage 3.0 Financial Control data...</div></Card>
      ) : (
        <>
          {sub === 'revenue' && revenue && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(175px, 1fr))', gap: '0.75rem' }}>
                {[
                  { l: 'Gross Booking Value', v: formatNaira(revenue.summary?.gross_booking_value || 0) },
                  { l: 'Billed Amount', v: formatNaira(revenue.summary?.billed_amount || 0) },
                  { l: 'Net Collected (After Refunds)', v: formatNaira(revenue.summary?.net_collected || 0) },
                  { l: 'Recognised (Completed)', v: formatNaira(revenue.summary?.recognised_completed_revenue || 0) },
                  { l: 'Outstanding Receivables', v: formatNaira(revenue.summary?.outstanding_receivables || 0) },
                  { l: 'Refunds / Cancelled', v: `${formatNaira(revenue.summary?.total_refunds || 0)} / ${revenue.summary?.cancelled_count ?? 0}` },
                  { l: 'Stay Extensions Value', v: formatNaira(revenue.summary?.extensions?.extension_value || 0) },
                  { l: 'Partial Payment Bookings', v: revenue.summary?.partial_payment_bookings ?? 0 },
                ].map((k) => (
                  <Card key={k.l}>
                    <div style={{ fontSize: '0.73rem', color: 'var(--text-secondary)', fontWeight: 600 }}>{k.l}</div>
                    <div style={{ fontSize: '1.15rem', fontWeight: 800, marginTop: 4 }}>{k.v}</div>
                  </Card>
                ))}
              </div>
              <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)' }}>ℹ {revenue.accountingBasisNote}</div>
            </div>
          )}

          {sub === 'reconciliation' && (
            <Card title="Payment Register & Reconciliation Control">
              <div style={{ overflowX: 'auto' }}>
                <table className="data-table">
                  <thead>
                    <tr><th>Ref</th><th>Reservation / Guest</th><th>Property</th><th>Method</th><th>Amount</th><th>Status</th><th>Actions</th></tr>
                  </thead>
                  <tbody>
                    {recons.length === 0 ? (
                      <tr><td colSpan="7" style={{ textAlign: 'center', color: 'var(--text-secondary)' }}>No payment records in scope.</td></tr>
                    ) : recons.map((r) => (
                      <tr key={r.payment_id}>
                        <td><code>{r.transaction_reference || `#${r.payment_id}`}</code> {r.isDuplicateReference && <Badge variant="danger">DUP</Badge>}</td>
                        <td>{r.reservation_code} • {r.tenant_name}</td>
                        <td>{r.property_name} ({r.unit_number})</td>
                        <td>{r.payment_method}</td>
                        <td>{formatNaira(r.amount)}</td>
                        <td><Badge variant={r.reconciliation_status === 'MATCHED' || r.reconciliation_status === 'RESOLVED' ? 'success' : r.reconciliation_status === 'DISCREPANCY' ? 'danger' : 'warning'}>{r.reconciliation_status}</Badge></td>
                        <td>
                          {canWrite && r.reconciliation_status === 'UNRECONCILED' && (
                            <div style={{ display: 'flex', gap: '0.35rem' }}>
                              <Button size="small" variant="primary" onClick={() => handleReconcile(r.payment_id, 'MATCHED')}>Match</Button>
                              <Button size="small" variant="outline" onClick={() => handleReconcile(r.payment_id, 'DISCREPANCY')}>Flag</Button>
                            </div>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          )}

          {sub === 'receivables' && arData && (
            <Card title={`Accounts Receivable & Ageing (${formatNaira(arData.totalReceivable || 0)})`}>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(145px, 1fr))', gap: '0.65rem', marginBottom: '1rem' }}>
                {[
                  { l: 'Current', v: formatNaira(arData.ageingBuckets?.current || 0) },
                  { l: '1–30 Days', v: formatNaira(arData.ageingBuckets?.days_1_30 || 0) },
                  { l: '31–60 Days', v: formatNaira(arData.ageingBuckets?.days_31_60 || 0) },
                  { l: '61–90 Days', v: formatNaira(arData.ageingBuckets?.days_61_90 || 0) },
                  { l: '90+ Days', v: formatNaira(arData.ageingBuckets?.days_90_plus || 0) },
                ].map((b) => (
                  <div key={b.l} style={{ padding: '0.65rem', border: '1px solid var(--border-default)', borderRadius: 'var(--radius-sm)' }}>
                    <div style={{ fontSize: '0.73rem', color: 'var(--text-secondary)' }}>{b.l}</div>
                    <div style={{ fontSize: '1.05rem', fontWeight: 800, marginTop: 3 }}>{b.v}</div>
                  </div>
                ))}
              </div>
              <div style={{ overflowX: 'auto' }}>
                <table className="data-table">
                  <thead>
                    <tr><th>Reservation</th><th>Guest</th><th>Property</th><th>Checkout</th><th>Total</th><th>Paid</th><th>Outstanding</th><th>Bucket</th></tr>
                  </thead>
                  <tbody>
                    {(arData.receivables || []).length === 0 ? (
                      <tr><td colSpan="8" style={{ textAlign: 'center', color: 'var(--text-secondary)' }}>Zero outstanding receivables.</td></tr>
                    ) : arData.receivables.map((r) => (
                      <tr key={r.reservation_id}>
                        <td><code>{r.reservation_code}</code></td>
                        <td>{r.tenant_name}</td>
                        <td>{r.property_name}</td>
                        <td>{String(r.check_out_date).slice(0, 10)}</td>
                        <td>{formatNaira(r.total_amount)}</td>
                        <td>{formatNaira(r.paid_amount)}</td>
                        <td><strong>{formatNaira(r.outstanding_balance)}</strong></td>
                        <td><Badge>{r.ageingBucket}</Badge></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          )}

          {sub === 'payables' && apData && (
            <Card title={`Accounts Payable & Supplier Invoices (Outstanding: ${formatNaira(apData.totalPayable || 0)} | Overdue: ${formatNaira(apData.overduePayable || 0)})`}>
              <div style={{ overflowX: 'auto' }}>
                <table className="data-table">
                  <thead>
                    <tr><th>Invoice #</th><th>Supplier</th><th>PO / GRN</th><th>Invoiced</th><th>Paid</th><th>Outstanding</th><th>Status</th></tr>
                  </thead>
                  <tbody>
                    {(apData.invoices || []).length === 0 ? (
                      <tr><td colSpan="7" style={{ textAlign: 'center', color: 'var(--text-secondary)' }}>No supplier invoices recorded.</td></tr>
                    ) : apData.invoices.map((i) => (
                      <tr key={i.id}>
                        <td><code>{i.invoice_number}</code></td>
                        <td>{i.supplier_name}</td>
                        <td>{i.po_code || '—'} / {i.grn_code || '—'}</td>
                        <td>{formatNaira(i.invoiced_amount)}</td>
                        <td>{formatNaira(i.amount_paid)}</td>
                        <td><strong>{formatNaira(i.outstanding_payable)}</strong></td>
                        <td><Badge variant={i.isOverdue ? 'danger' : 'warning'}>{i.isOverdue ? 'OVERDUE' : i.status}</Badge></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          )}

          {sub === 'cash_pnl' && cashFlow && pnl && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
              <Card title="Actual Cash Flow Statement (Settled Receipts vs Paid Disbursements)">
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(175px, 1fr))', gap: '0.75rem' }}>
                  <div style={{ padding: '0.75rem', border: '1px solid var(--border-default)', borderRadius: 'var(--radius-sm)' }}>
                    <div style={{ fontSize: '0.73rem', color: 'var(--text-secondary)' }}>Actual Cash Inflows</div>
                    <div style={{ fontSize: '1.2rem', fontWeight: 800 }}>{formatNaira(cashFlow.actualCashInflows || 0)}</div>
                  </div>
                  <div style={{ padding: '0.75rem', border: '1px solid var(--border-default)', borderRadius: 'var(--radius-sm)' }}>
                    <div style={{ fontSize: '0.73rem', color: 'var(--text-secondary)' }}>Actual Cash Outflows</div>
                    <div style={{ fontSize: '1.2rem', fontWeight: 800 }}>{formatNaira(cashFlow.actualCashOutflows || 0)}</div>
                  </div>
                  <div style={{ padding: '0.75rem', border: '1px solid var(--border-default)', borderRadius: 'var(--radius-sm)' }}>
                    <div style={{ fontSize: '0.73rem', color: 'var(--text-secondary)' }}>Net Cash Movement</div>
                    <div style={{ fontSize: '1.2rem', fontWeight: 800 }}>{formatNaira(cashFlow.netCashMovement || 0)}</div>
                  </div>
                </div>
                <div style={{ fontSize: '0.76rem', color: 'var(--text-secondary)', marginTop: 8 }}>ℹ {cashFlow.methodologyNote}</div>
              </Card>

              <Card title="Property Profit & Loss (Recognised Revenue vs Approved Costs)">
                <div style={{ overflowX: 'auto' }}>
                  <table className="data-table">
                    <thead>
                      <tr><th>Property</th><th>Units</th><th>Recognised Rev</th><th>Operating Exp</th><th>Inventory Cost</th><th>Gross Result</th><th>Cost/Occ Night</th></tr>
                    </thead>
                    <tbody>
                      {(pnl.properties || []).map((p) => (
                        <tr key={p.propertyId}>
                          <td><strong>{p.propertyName}</strong></td>
                          <td>{p.totalUnits}</td>
                          <td>{formatNaira(p.recognisedRevenue)}</td>
                          <td>{formatNaira(p.operatingExpenses)}</td>
                          <td>{formatNaira(p.inventoryConsumptionCost)}</td>
                          <td><strong>{formatNaira(p.grossOperatingResult)}</strong></td>
                          <td>{p.costPerOccupiedNight != null ? formatNaira(p.costPerOccupiedNight) : '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', marginTop: 8 }}>
                  Included: {(pnl.includedCostCategories || []).join(', ')} | Excluded: {(pnl.excludedCostCategories || []).join(', ')}
                </div>
              </Card>
            </div>
          )}

          {sub === 'budgets' && (
            <Card
              title="Configurable Financial Budgets & Variance Control"
              actions={canWrite && <Button size="small" variant="primary" onClick={() => setBudgetModalOpen(true)}>+ New Budget</Button>}
            >
              <div style={{ overflowX: 'auto' }}>
                <table className="data-table">
                  <thead>
                    <tr><th>Code</th><th>Period</th><th>Category</th><th>Allocated</th><th>Actual Spent</th><th>Utilisation</th><th>Status</th><th>Actions</th></tr>
                  </thead>
                  <tbody>
                    {budgets.length === 0 ? (
                      <tr><td colSpan="8" style={{ textAlign: 'center', color: 'var(--text-secondary)' }}>No budgets configured.</td></tr>
                    ) : budgets.map((b) => (
                      <tr key={b.id}>
                        <td><code>{b.budget_code}</code></td>
                        <td>{b.period_type} {b.fiscal_year}</td>
                        <td>{b.category}</td>
                        <td>{formatNaira(b.allocated_amount)}</td>
                        <td>{formatNaira(b.actual_spent)}</td>
                        <td>{b.utilisationPct != null ? `${b.utilisationPct}%` : '—'} {b.isExceeded && <Badge variant="danger">EXCEEDED</Badge>}</td>
                        <td><Badge>{b.status}</Badge></td>
                        <td>
                          {canApprove && b.status === 'PENDING_APPROVAL' && Number(b.created_by_id) !== Number(user?.id) && (
                            <div style={{ display: 'flex', gap: '0.35rem' }}>
                              <Button size="small" variant="primary" onClick={() => handleReviewBudget(b.id, 'APPROVE')}>Approve</Button>
                              <Button size="small" variant="outline" onClick={() => handleReviewBudget(b.id, 'REJECT')}>Reject</Button>
                            </div>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          )}

          {sub === 'reports' && (
            <Card title="Unified Financial Reporting Centre (15 Reports)">
              <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.5rem', marginBottom: '0.85rem' }}>
                <div style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap' }}>
                  {REPORTS_15.map((r) => (
                    <Button key={r.key} size="small" variant={reportType === r.key ? 'primary' : 'outline'} onClick={() => setReportType(r.key)}>
                      {r.label}
                    </Button>
                  ))}
                </div>
                <div style={{ display: 'flex', gap: '0.4rem' }}>
                  <Button size="small" variant="outline" onClick={() => handleExport('csv')}>⬇ Export CSV</Button>
                  <Button size="small" variant="primary" onClick={() => handleExport('pdf')}>📄 Export PDF</Button>
                </div>
              </div>
              <FormattedReportView report={reportData} />
            </Card>
          )}
        </>
      )}

      <Modal isOpen={budgetModalOpen} onClose={() => setBudgetModalOpen(false)} title="Create Financial Budget">
        <form onSubmit={handleCreateBudget} style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
          <select className="input-field" value={budgetForm.periodType} onChange={(e) => setBudgetForm({ ...budgetForm, periodType: e.target.value })}>
            <option value="MONTHLY">MONTHLY</option>
            <option value="QUARTERLY">QUARTERLY</option>
            <option value="ANNUAL">ANNUAL</option>
          </select>
          <input type="number" className="input-field" placeholder="Fiscal Year" required value={budgetForm.fiscalYear} onChange={(e) => setBudgetForm({ ...budgetForm, fiscalYear: e.target.value })} />
          <input className="input-field" placeholder="Category (e.g. MAINTENANCE, UTILITIES)" required value={budgetForm.category} onChange={(e) => setBudgetForm({ ...budgetForm, category: e.target.value })} />
          <input type="number" step="0.01" className="input-field" placeholder="Allocated Amount (NGN)" required value={budgetForm.allocatedAmount} onChange={(e) => setBudgetForm({ ...budgetForm, allocatedAmount: e.target.value })} />
          <Button type="submit" variant="primary">Submit Budget</Button>
        </form>
      </Modal>
    </div>
  );
}
