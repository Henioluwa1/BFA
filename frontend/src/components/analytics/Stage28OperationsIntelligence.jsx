import React, { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import Card from '../ui/Card';
import Button from '../ui/Button';
import Badge from '../ui/Badge';
import { analyticsService } from '../../services/api';
import { buildDownloadFilename, extractFilenameFromHeaders } from '../../utils/downloadFilename';
import { useProperty } from '../../context/PropertyContext';
import { useAuth } from '../../context/AuthContext';
import { useToast } from '../../context/ToastContext';
import { formatNaira } from '../../utils/currency';

const MGMT_ROLES = ['SUPER_ADMIN', 'ADMIN', 'OWNER', 'MANAGER', 'OPERATIONS_MANAGER'];

const PRESETS = [
  { key: 'today', label: 'Today' },
  { key: 'yesterday', label: 'Yesterday' },
  { key: 'this_week', label: 'This Week' },
  { key: 'last_week', label: 'Last Week' },
  { key: 'this_month', label: 'This Month' },
  { key: 'last_month', label: 'Last Month' },
  { key: 'this_quarter', label: 'This Quarter' },
  { key: 'this_year', label: 'This Year' },
  { key: 'custom', label: 'Custom' },
];

const SUBTABS = [
  { key: 'executive', label: '🏛 Executive' },
  { key: 'properties', label: '🏢 Properties' },
  { key: 'housekeeping', label: '🧹 Housekeeping' },
  { key: 'maintenance', label: '🔧 Maintenance' },
  { key: 'workforce', label: '👥 Workforce' },
  { key: 'inventory', label: '📦 Inventory & Procurement' },
  { key: 'financial', label: '💳 Financial & Cost' },
  { key: 'bottlenecks', label: '⚠ Bottlenecks' },
];

export default function Stage28OperationsIntelligence() {
  const navigate = useNavigate();
  const { activePropertyId } = useProperty();
  const { user } = useAuth();
  const { addToast } = useToast();

  const role = String(user?.role || '').toUpperCase();
  const isSuperAdmin = role === 'SUPER_ADMIN';
  const isMgmt = MGMT_ROLES.includes(role);
  const isReceptionist = role === 'RECEPTIONIST';
  const isStaff = role === 'STAFF';
  const visibleSubTabs = isSuperAdmin ? SUBTABS.filter((t) => t.key !== 'financial') : SUBTABS;

  const [subTab, setSubTab] = useState('executive');
  const [preset, setPreset] = useState('this_month');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [loading, setLoading] = useState(false);
  const [data, setData] = useState(null);

  const queryParams = {
    propertyId: activePropertyId && activePropertyId !== 'all' ? activePropertyId : undefined,
    preset: preset !== 'custom' ? preset : undefined,
    fromDate: preset === 'custom' && fromDate ? fromDate : undefined,
    toDate: preset === 'custom' && toDate ? toDate : undefined,
  };

  const loadData = async () => {
    setLoading(true);
    setData(null);
    try {
      if (isStaff) {
        setData((await analyticsService.getMyPerformance()).data);
      } else if (isReceptionist) {
        setData((await analyticsService.getFrontOffice(queryParams)).data);
      } else if (isMgmt) {
        if (subTab === 'executive') setData((await analyticsService.getExecutive(queryParams)).data);
        else if (subTab === 'properties') setData((await analyticsService.getPropertyComparison(queryParams)).data);
        else if (subTab === 'housekeeping') setData((await analyticsService.getHousekeeping(queryParams)).data);
        else if (subTab === 'maintenance') setData((await analyticsService.getMaintenance(queryParams)).data);
        else if (subTab === 'workforce') setData((await analyticsService.getWorkforce(queryParams)).data);
        else if (subTab === 'inventory') setData((await analyticsService.getInventoryProcurement(queryParams)).data);
        else if (subTab === 'financial') setData((await analyticsService.getFinancialCost(queryParams)).data);
        else if (subTab === 'bottlenecks') setData((await analyticsService.getBottlenecks(queryParams)).data);
      }
    } catch (err) {
      addToast(err.message || 'Failed to load analytics', 'error');
      setData(null);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, [subTab, preset, activePropertyId, role]);

  const handleExport = async (format) => {
    try {
      const reportKey = subTab === 'bottlenecks' ? 'executive' : subTab;
      const res = await analyticsService.exportReportBlob({
        ...queryParams,
        reportType: reportKey,
        format,
      });
      const analyticsTitles = {
        executive: 'Executive_Operations_Dashboard',
        property: 'Property_Comparison_Report',
        housekeeping: 'Housekeeping_Performance_Report',
        maintenance: 'Maintenance_Work_Order_Report',
        workforce: 'Workforce_Performance_Report',
        inventory: 'Inventory_Stock_Movement_Report',
        procurement: 'Procurement_Analytics_Report',
        financial: 'Financial_Cost_Analytics_Report',
      };
      const fallback = buildDownloadFilename({
        title: analyticsTitles[reportKey] || `Operations_${reportKey}_Report`,
        filter: activePropertyId && activePropertyId !== 'all' ? `Property_${activePropertyId}` : '',
        startDate: queryParams.fromDate,
        endDate: queryParams.toDate,
        extension: format,
      });
      const blob = res?.data instanceof Blob
        ? res.data
        : new Blob([res?.data || res], { type: format === 'pdf' ? 'application/pdf' : 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = extractFilenameFromHeaders(res?.headers, fallback);
      a.click();
      URL.revokeObjectURL(url);
      addToast(`Exported ${subTab} ${format.toUpperCase()} report`, 'success');
    } catch (err) {
      addToast(err.message || 'Export failed', 'error');
    }
  };

  // ── STAFF PERSONAL VIEW ────────────────────────────────────────────────
  if (isStaff) {
    const hk = data?.housekeeping || {};
    const mt = data?.maintenance || {};
    return (
      <Card title={`My Personal Performance — ${user?.name || 'Staff'}`}>
        {loading ? (
          <div style={{ padding: '1.5rem', color: 'var(--text-secondary)' }}>Loading personal performance...</div>
        ) : (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: '0.85rem' }}>
            <div style={{ padding: '0.85rem', border: '1px solid var(--border-default)', borderRadius: 'var(--radius-sm)' }}>
              <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}>Housekeeping Assigned / Done</div>
              <div style={{ fontSize: '1.35rem', fontWeight: 800, marginTop: 4 }}>{hk.assigned_hk ?? 0} / {hk.completed_hk ?? 0}</div>
            </div>
            <div style={{ padding: '0.85rem', border: '1px solid var(--border-default)', borderRadius: 'var(--radius-sm)' }}>
              <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}>Maintenance Assigned / Resolved</div>
              <div style={{ fontSize: '1.35rem', fontWeight: 800, marginTop: 4 }}>{mt.assigned_maint ?? 0} / {mt.resolved_maint ?? 0}</div>
            </div>
            <div style={{ padding: '0.85rem', border: '1px solid var(--border-default)', borderRadius: 'var(--radius-sm)' }}>
              <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}>Attendance (Last 30 Days)</div>
              <div style={{ fontSize: '1.35rem', fontWeight: 800, marginTop: 4 }}>{data?.attendanceLast30Days ?? 0} day(s)</div>
            </div>
          </div>
        )}
      </Card>
    );
  }

  // ── RECEPTIONIST FRONT-OFFICE VIEW ─────────────────────────────────────
  if (isReceptionist) {
    const u = data?.units || {};
    const m = data?.movements || {};
    const delayed = data?.delayedArrivals || [];
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
        <Card title={`Front Office Readiness & Daily Movements (${data?.date || 'Today'})`}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '0.75rem' }}>
            {[
              { l: 'Occupied Units', v: u.occupied ?? 0 },
              { l: 'Ready for Check-In', v: u.ready_for_checkin ?? 0 },
              { l: 'Awaiting Cleaning', v: u.awaiting_cleaning ?? 0 },
              { l: 'Awaiting Inspection', v: u.awaiting_inspection ?? 0 },
              { l: 'Maint. Blocked', v: u.maintenance_blocked ?? 0 },
              { l: "Today's Arrivals", v: m.todays_arrivals ?? 0 },
              { l: "Today's Departures", v: m.todays_departures ?? 0 },
            ].map((k) => (
              <div key={k.l} style={{ padding: '0.75rem', border: '1px solid var(--border-default)', borderRadius: 'var(--radius-sm)' }}>
                <div style={{ fontSize: '0.74rem', color: 'var(--text-secondary)' }}>{k.l}</div>
                <div style={{ fontSize: '1.3rem', fontWeight: 800, marginTop: 4 }}>{k.v}</div>
              </div>
            ))}
          </div>
        </Card>
        <Card title={`Delayed Turnover Affecting Expected Arrivals (${delayed.length})`}>
          {delayed.length === 0 ? (
            <div style={{ color: 'var(--text-secondary)', fontSize: '0.84rem' }}>All expected arrival units are ready.</div>
          ) : (
            delayed.map((d) => (
              <div key={d.id} style={{ padding: '0.5rem 0', borderBottom: '1px solid var(--border-subtle)', fontSize: '0.84rem' }}>
                <strong>#{d.reservation_code}</strong> ({d.tenant_name}) — Unit {d.unit_number} ({d.unit_status} • HK: {d.housekeeping_status} • Maint: {d.maintenance_status})
              </div>
            ))
          )}
        </Card>
      </div>
    );
  }

  // ── MANAGEMENT & OWNER CONSOLIDATED DASHBOARD ──────────────────────────
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
      {/* Filter & Export Bar */}
      <Card>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.6rem' }}>
            <div style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap' }}>
              {PRESETS.map((p) => (
                <Button key={p.key} size="small" variant={preset === p.key ? 'primary' : 'outline'} onClick={() => setPreset(p.key)}>
                  {p.label}
                </Button>
              ))}
            </div>
            <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap' }}>
              <Button size="small" variant="outline" onClick={() => handleExport('csv')}>⬇ Export CSV</Button>
              <Button size="small" variant="primary" onClick={() => handleExport('pdf')}>📄 Export PDF</Button>
            </div>
          </div>

          {preset === 'custom' && (
            <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center' }}>
              <input type="date" className="input-field" style={{ maxWidth: 170 }} value={fromDate} onChange={(e) => setFromDate(e.target.value)} />
              <span>to</span>
              <input type="date" className="input-field" style={{ maxWidth: 170 }} value={toDate} onChange={(e) => setToDate(e.target.value)} />
              <Button size="small" variant="primary" onClick={loadData}>Apply Range</Button>
            </div>
          )}

          <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
            {visibleSubTabs.map((t) => (
              <Button key={t.key} size="small" variant={subTab === t.key ? 'primary' : 'outline'} onClick={() => setSubTab(t.key)}>
                {t.label}
              </Button>
            ))}
          </div>
        </div>
      </Card>

      {loading ? (
        <Card><div style={{ padding: '2rem', textAlign: 'center', color: 'var(--text-secondary)' }}>Aggregating live operational intelligence...</div></Card>
      ) : !data ? (
        <Card><div style={{ padding: '2rem', textAlign: 'center', color: 'var(--text-secondary)' }}>No analytics data available for this selection.</div></Card>
      ) : (
        <>
          {subTab === 'executive' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(175px, 1fr))', gap: '0.75rem' }}>
                {[
                  { l: 'Properties / Units', v: `${data.propertiesCount ?? 0} / ${data.apartments?.total ?? 0}` },
                  { l: 'Occupancy Rate', v: `${data.apartments?.occupancyRatePct ?? 0}% (${data.apartments?.occupied ?? 0})` },
                  { l: 'Available / Cleaning / Maint', v: `${data.apartments?.available ?? 0} / ${data.apartments?.awaitingCleaning ?? 0} / ${data.apartments?.underMaintenance ?? 0}` },
                  { l: 'Reservations (In / Out)', v: `${data.reservations?.reservation_volume ?? 0} (${data.reservations?.check_in_volume ?? 0} / ${data.reservations?.check_out_volume ?? 0})` },
                  ...(!isSuperAdmin
                    ? [
                        { l: 'Actual Revenue Collected', v: formatNaira(data.financials?.actual_revenue_collected || 0) },
                        { l: 'Approved Expenses', v: formatNaira(data.financials?.approved_expenses || 0) },
                        { l: 'Open PO Commitments', v: formatNaira(data.financials?.open_commitments || 0) },
                      ]
                    : []),
                  { l: 'Open Work Orders / HK', v: `${data.operations?.open_work_orders ?? 0} / ${data.operations?.active_hk_tasks ?? 0}` },
                ].map((k) => (
                  <Card key={k.l}>
                    <div style={{ fontSize: '0.73rem', color: 'var(--text-secondary)', fontWeight: 600 }}>{k.l}</div>
                    <div style={{ fontSize: '1.15rem', fontWeight: 800, marginTop: 4 }}>{k.v}</div>
                  </Card>
                ))}
              </div>
              {data.financials?.note && (
                <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)' }}>ℹ {data.financials.note}</div>
              )}
            </div>
          )}

          {subTab === 'properties' && (
            <Card title={`Property Performance Comparison (${data.period?.fromDate} → ${data.period?.toDate})`}>
              <div style={{ overflowX: 'auto' }}>
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Property</th><th>Units</th><th>Occ %</th><th>Ready %</th><th>Res</th>
                      {!isSuperAdmin && <><th>Revenue</th><th>Expenses</th></>}
                      <th>HK Mins</th><th>Open Maint</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(data.properties || []).map((p) => (
                      <tr key={p.propertyId}>
                        <td><strong>{p.propertyName}</strong></td>
                        <td>{p.totalUnits}</td>
                        <td>{p.occupancyRatePct}%</td>
                        <td>{p.readinessRatePct}%</td>
                        <td>{p.reservationVolume}</td>
                        {!isSuperAdmin && <><td>{formatNaira(p.revenue)}</td><td>{formatNaira(p.expenses)}</td></>}
                        <td>{p.avgHkTurnaroundMins ?? '—'}</td>
                        <td>{p.openWorkOrders}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          )}

          {subTab === 'housekeeping' && (
            <Card title="Housekeeping Performance Analytics (Stage 2.6)">
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(165px, 1fr))', gap: '0.75rem' }}>
                {[
                  { l: 'Total Tasks', v: data.summary?.total_tasks ?? 0 },
                  { l: 'Completed', v: data.summary?.completed ?? 0 },
                  { l: 'Overdue', v: data.summary?.overdue ?? 0 },
                  { l: 'Avg Checkout→Start (m)', v: data.summary?.avg_checkout_to_start_mins ?? '—' },
                  { l: 'Avg Clean Duration (m)', v: data.summary?.avg_cleaning_duration_mins ?? '—' },
                  { l: 'Inspection Pass %', v: data.summary?.inspection_pass_rate_pct != null ? `${data.summary.inspection_pass_rate_pct}%` : '—' },
                  { l: 'Re-Cleans', v: data.summary?.reclean_count ?? 0 },
                  { l: 'Supply Shortages', v: data.summary?.supply_shortages ?? 0 },
                ].map((k) => (
                  <div key={k.l} style={{ padding: '0.75rem', border: '1px solid var(--border-default)', borderRadius: 'var(--radius-sm)' }}>
                    <div style={{ fontSize: '0.73rem', color: 'var(--text-secondary)' }}>{k.l}</div>
                    <div style={{ fontSize: '1.2rem', fontWeight: 800, marginTop: 4 }}>{k.v}</div>
                  </div>
                ))}
              </div>
            </Card>
          )}

          {subTab === 'maintenance' && (
            <Card title="Maintenance & Technician Dispatch Analytics (Stages 2.5A & 2.5B)">
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(165px, 1fr))', gap: '0.75rem' }}>
                {[
                  { l: 'Total Work Orders', v: data.summary?.total_work_orders ?? 0 },
                  { l: 'Open / In Progress', v: `${data.summary?.open_count ?? 0} / ${data.summary?.in_progress_count ?? 0}` },
                  { l: 'Resolved', v: data.summary?.resolved_count ?? 0 },
                  { l: 'Blocking Units', v: data.summary?.active_blocking_units ?? 0 },
                  { l: 'Avg Resolution (hrs)', v: data.summary?.avg_resolution_hours ?? '—' },
                  { l: 'Avg Dispatch Accept (m)', v: data.dispatchMetrics?.avg_acceptance_mins ?? '—' },
                  { l: 'Geofence Exceptions', v: data.dispatchMetrics?.geofence_exceptions_count ?? 0 },
                  ...(!isSuperAdmin ? [{ l: 'Maintenance Cost', v: formatNaira(data.summary?.total_maintenance_cost || 0) }] : []),
                ].map((k) => (
                  <div key={k.l} style={{ padding: '0.75rem', border: '1px solid var(--border-default)', borderRadius: 'var(--radius-sm)' }}>
                    <div style={{ fontSize: '0.73rem', color: 'var(--text-secondary)' }}>{k.l}</div>
                    <div style={{ fontSize: '1.2rem', fontWeight: 800, marginTop: 4 }}>{k.v}</div>
                  </div>
                ))}
              </div>
            </Card>
          )}

          {subTab === 'workforce' && (
            <Card title={`Workforce & Staff Performance (${data.totalActiveStaff ?? 0} Active Staff)`}>
              <div style={{ overflowX: 'auto' }}>
                <table className="data-table">
                  <thead>
                    <tr><th>Staff</th><th>Role</th><th>Shifts</th><th>Attendance</th><th>Assigned</th><th>Completed</th><th>Rate</th></tr>
                  </thead>
                  <tbody>
                    {(data.staff || []).map((s, idx) => (
                      <tr key={s.userId || idx}>
                        <td><strong>{s.name || s.label}</strong></td>
                        <td>{s.role}</td>
                        <td>{s.scheduledShifts}</td>
                        <td>{s.attendanceDays}</td>
                        <td>{s.tasksAssigned}</td>
                        <td>{s.tasksCompleted}</td>
                        <td>{s.completionRatePct !== null ? `${s.completionRatePct}%` : '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          )}

          {subTab === 'inventory' && (
            <Card title="Inventory & Procurement Analytics (Stage 2.7)">
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(175px, 1fr))', gap: '0.75rem' }}>
                <div style={{ padding: '0.75rem', border: '1px solid var(--border-default)', borderRadius: 'var(--radius-sm)' }}>
                  <div style={{ fontSize: '0.73rem', color: 'var(--text-secondary)' }}>
                    {isSuperAdmin ? 'Stocked SKUs' : `Stock Valuation (${data.valuation?.stocked_skus ?? 0} SKUs)`}
                  </div>
                  <div style={{ fontSize: '1.25rem', fontWeight: 800, marginTop: 4 }}>
                    {isSuperAdmin ? (data.valuation?.stocked_skus ?? 0) : formatNaira(data.valuation?.stock_valuation || 0)}
                  </div>
                </div>
                <div style={{ padding: '0.75rem', border: '1px solid var(--border-default)', borderRadius: 'var(--radius-sm)' }}>
                  <div style={{ fontSize: '0.73rem', color: 'var(--text-secondary)' }}>GRNs Received ({data.goodsReceipts?.grn_count ?? 0})</div>
                  <div style={{ fontSize: '1.25rem', fontWeight: 800, marginTop: 4 }}>
                    {isSuperAdmin ? `${data.goodsReceipts?.partial_deliveries ?? 0} Partial` : formatNaira(data.goodsReceipts?.total_received_value || 0)}
                  </div>
                </div>
                {!isSuperAdmin && (
                  <div style={{ padding: '0.75rem', border: '1px solid var(--border-default)', borderRadius: 'var(--radius-sm)' }}>
                    <div style={{ fontSize: '0.73rem', color: 'var(--text-secondary)' }}>Supplier Invoices ({data.invoices?.invoice_count ?? 0})</div>
                    <div style={{ fontSize: '1.25rem', fontWeight: 800, marginTop: 4 }}>{formatNaira(data.invoices?.invoiced_total || 0)}</div>
                  </div>
                )}
                {isSuperAdmin && (
                  <div style={{ padding: '0.75rem', border: '1px solid var(--border-default)', borderRadius: 'var(--radius-sm)' }}>
                    <div style={{ fontSize: '0.73rem', color: 'var(--text-secondary)' }}>Active Stock Alerts</div>
                    <div style={{ fontSize: '1.25rem', fontWeight: 800, marginTop: 4 }}>
                      {(data.activeAlerts || []).reduce((acc, a) => acc + Number(a.count || 0), 0)}
                    </div>
                  </div>
                )}
              </div>
            </Card>
          )}

          {subTab === 'financial' && !isSuperAdmin && (
            <Card title="Financial & Operational Cost Analytics">
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(175px, 1fr))', gap: '0.75rem' }}>
                {[
                  { l: 'Cash Revenue Collected', v: formatNaira(data.cashRevenueCollected || 0) },
                  { l: 'Approved Expenses', v: formatNaira(data.totalApprovedExpenses || 0) },
                  { l: 'Open PO Commitments', v: formatNaira(data.openPurchaseCommitments || 0) },
                  { l: 'Outstanding Supplier Invoices', v: formatNaira(data.outstandingSupplierInvoices || 0) },
                  { l: 'Cost / Occupied Unit', v: data.costPerOccupiedUnit !== null ? formatNaira(data.costPerOccupiedUnit) : '—' },
                  { l: 'Cost / Completed Turnover', v: data.costPerCompletedTurnover !== null ? formatNaira(data.costPerCompletedTurnover) : '—' },
                ].map((k) => (
                  <div key={k.l} style={{ padding: '0.75rem', border: '1px solid var(--border-default)', borderRadius: 'var(--radius-sm)' }}>
                    <div style={{ fontSize: '0.73rem', color: 'var(--text-secondary)' }}>{k.l}</div>
                    <div style={{ fontSize: '1.2rem', fontWeight: 800, marginTop: 4 }}>{k.v}</div>
                  </div>
                ))}
              </div>
            </Card>
          )}

          {subTab === 'bottlenecks' && (
            <Card title={`Actionable Operational Bottlenecks (${data.count ?? 0})`}>
              {(data.bottlenecks || []).length === 0 ? (
                <div style={{ color: 'var(--text-secondary)', fontSize: '0.85rem' }}>No active operational bottlenecks detected in your scope.</div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                  {data.bottlenecks.map((b, idx) => (
                    <div key={idx} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', padding: '0.65rem', border: '1px solid var(--border-default)', borderRadius: 'var(--radius-sm)', flexWrap: 'wrap' }}>
                      <div style={{ fontSize: '0.84rem' }}>
                        <Badge variant={b.severity === 'CRITICAL' ? 'danger' : 'warning'}>{b.severity}</Badge>{' '}
                        <strong>{b.title}</strong>
                      </div>
                      <Button size="small" variant="outline" onClick={() => navigate(b.route)}>Open Module →</Button>
                    </div>
                  ))}
                </div>
              )}
            </Card>
          )}
        </>
      )}
    </div>
  );
}
