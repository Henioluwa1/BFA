import React, { useEffect, useMemo, useState } from 'react';
import Card from '../../components/ui/Card';
import Button from '../../components/ui/Button';
import Badge from '../../components/ui/Badge';
import { analyticsService, resolveMediaUrl } from '../../services/api';
import { useProperty } from '../../context/PropertyContext';
import { useAuth } from '../../context/AuthContext';
import { useToast } from '../../context/ToastContext';
import { formatNaira } from '../../utils/currency';

const PRESETS = [
  { value: '7D', label: 'Last 7 days', days: 7 },
  { value: '30D', label: 'Last 30 days', days: 30 },
  { value: '90D', label: 'Last 90 days', days: 90 },
  { value: 'YTD', label: 'This year' },
  { value: 'CUSTOM', label: 'Custom' },
];

function dateString(date) {
  return date.toISOString().slice(0, 10);
}

function initialDates(preset = '30D') {
  const end = new Date();
  const start = new Date(end);
  if (preset === 'YTD') start.setMonth(0, 1);
  else start.setDate(end.getDate() - (preset === '7D' ? 7 : preset === '90D' ? 90 : 30));
  return { fromDate: dateString(start), toDate: dateString(end) };
}

function Metric({ label, value, detail, tone = 'var(--text-primary)' }) {
  return (
    <div style={{ padding: '0.85rem', border: '1px solid var(--border-color)', borderRadius: 'var(--radius-md)', background: 'var(--bg-surface)' }}>
      <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)', textTransform: 'uppercase', fontWeight: 700 }}>{label}</div>
      <div style={{ marginTop: '0.25rem', fontSize: '1.35rem', fontWeight: 800, color: tone }}>{value}</div>
      {detail && <div style={{ marginTop: '0.2rem', fontSize: '0.72rem', color: 'var(--text-secondary)' }}>{detail}</div>}
    </div>
  );
}

export default function PropertyPerformancePage() {
  const { properties } = useProperty();
  const { user } = useAuth();
  const { addToast } = useToast();
  const role = String(user?.role || '').toUpperCase();
  const canViewRevenue = ['OWNER', 'ADMIN', 'OPERATIONS_MANAGER'].includes(role);
  const [selectedPropertyId, setSelectedPropertyId] = useState('');
  const [preset, setPreset] = useState('30D');
  const [dates, setDates] = useState(() => initialDates('30D'));
  const [performance, setPerformance] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const selectedProperty = useMemo(
    () => properties.find((property) => String(property.id) === String(selectedPropertyId)) || null,
    [properties, selectedPropertyId]
  );

  useEffect(() => {
    if (!selectedPropertyId && properties.length > 0) setSelectedPropertyId(String(properties[0].id));
  }, [properties, selectedPropertyId]);

  const loadPerformance = async () => {
    if (!selectedPropertyId) return;
    setLoading(true);
    setError('');
    try {
      const response = await analyticsService.getPropertyComparison({
        propertyId: selectedPropertyId,
        fromDate: dates.fromDate,
        toDate: dates.toDate,
      });
      const data = response.data?.data || response.data || {};
      setPerformance(data.properties?.[0] || null);
    } catch (err) {
      setPerformance(null);
      setError(err.message || 'Unable to load property performance.');
      addToast('Property performance could not be loaded.', 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { loadPerformance(); }, [selectedPropertyId, dates.fromDate, dates.toDate]);

  const handlePreset = (value) => {
    setPreset(value);
    if (value !== 'CUSTOM') setDates(initialDates(value));
  };

  const occupancy = Number(performance?.periodOccupancyRatePct ?? performance?.occupancyRatePct ?? 0);
  const overall = performance
    ? occupancy >= 70 && Number(performance.openWorkOrders || 0) === 0 ? 'Strong' : occupancy >= 40 ? 'Stable' : 'Needs attention'
    : 'Insufficient data';
  const coverUrl = resolveMediaUrl(selectedProperty?.primary_photo_url || selectedProperty?.main_photo);

  return (
    <div>
      <div className="page-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '1rem', flexWrap: 'wrap', marginBottom: '1.25rem' }}>
        <div>
          <h1 className="page-title">Property Performance</h1>
          <p className="page-subtitle">Evaluate occupancy, reservations, revenue access, guest service operations and maintenance using verified BFA records.</p>
        </div>
        <Badge status="info">LIVE RECORDS</Badge>
      </div>

      <div style={{ display: 'flex', gap: '1.25rem', alignItems: 'stretch', flexWrap: 'nowrap' }}>
        <section style={{ flex: '0 0 30%', minWidth: 260, maxWidth: 420 }}>
          <Card title="Select Property">
            <select className="input-field" value={selectedPropertyId} onChange={(event) => setSelectedPropertyId(event.target.value)} aria-label="Select Property" style={{ width: '100%', marginBottom: '1rem' }}>
              <option value="">Select Property</option>
              {properties.map((property) => <option key={property.id} value={property.id}>{property.name}</option>)}
            </select>
            <div style={{ height: 250, borderRadius: 'var(--radius-md)', overflow: 'hidden', border: '1px solid var(--border-color)', background: 'var(--bg-surface)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              {coverUrl ? <img src={coverUrl} alt={selectedProperty?.name || 'Property main picture'} style={{ width: '100%', height: '100%', objectFit: 'cover' }} /> : <div style={{ textAlign: 'center', color: 'var(--text-muted)', padding: '1rem' }}>No main picture uploaded for this property.</div>}
            </div>
            {selectedProperty && <div style={{ marginTop: '0.85rem' }}><strong>{selectedProperty.name}</strong><div style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>{selectedProperty.code || 'No property code'} · {selectedProperty.city || 'Location unavailable'}</div></div>}
          </Card>
        </section>

        <section style={{ flex: '1 1 70%', minWidth: 0 }}>
          <Card title="Property Performance" action={<Button variant="outline" size="sm" onClick={loadPerformance} disabled={loading}>{loading ? 'Loading…' : 'Refresh'}</Button>}>
            <div style={{ display: 'flex', gap: '0.45rem', alignItems: 'center', flexWrap: 'wrap', marginBottom: '1rem' }}>
              {PRESETS.map((item) => <Button key={item.value} variant={preset === item.value ? 'primary' : 'secondary'} size="sm" onClick={() => handlePreset(item.value)}>{item.label}</Button>)}
              {preset === 'CUSTOM' && <><input type="date" value={dates.fromDate} onChange={(event) => setDates((current) => ({ ...current, fromDate: event.target.value }))} aria-label="From date" /><input type="date" value={dates.toDate} onChange={(event) => setDates((current) => ({ ...current, toDate: event.target.value }))} aria-label="To date" /></>}
            </div>

            {error ? <div style={{ padding: '1rem', color: '#ef4444', background: 'rgba(239,68,68,0.08)', borderRadius: 'var(--radius-md)' }}>{error}</div> : !selectedProperty ? <div style={{ padding: '2rem', textAlign: 'center', color: 'var(--text-secondary)' }}>No authorized properties are available.</div> : loading && !performance ? <div style={{ padding: '2rem', textAlign: 'center', color: 'var(--text-secondary)' }}>Loading property performance…</div> : !performance ? <div style={{ padding: '2rem', textAlign: 'center', color: 'var(--text-secondary)' }}>No performance records are available for this period.</div> : <>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: '0.75rem', marginBottom: '1rem' }}>
                <Metric label="Overall evaluation" value={overall} tone={overall === 'Strong' ? '#10b981' : '#d4af37'} detail="Based only on available operational metrics" />
                <Metric label="Occupancy" value={`${occupancy}%`} detail={`${performance.totalUnits} total units`} tone="#38bdf8" />
                <Metric label="Reservations" value={performance.reservationVolume} detail={`${performance.confirmedReservations} confirmed · ${performance.cancelledReservations} cancelled`} />
                <Metric label="Maintenance" value={performance.openWorkOrders} detail={`${performance.workOrders} work orders in period`} tone={Number(performance.openWorkOrders) > 0 ? '#f59e0b' : '#10b981'} />
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: '0.75rem' }}>
                <Metric label="Vacant / available" value={Math.max(0, Number(performance.totalUnits || 0) - Number(performance.periodOccupiedUnits ?? performance.occupiedUnits ?? 0))} detail="Units without an overlapping eligible stay" />
                <Metric label="Average stay" value={performance.avgStayNights == null ? '—' : `${performance.avgStayNights} nights`} detail="Non-cancelled reservations" />
                <Metric label="Completed stays" value={performance.completedStays} detail="Reservations with completed status" tone="#10b981" />
                <Metric label="Housekeeping" value={performance.hkTasks} detail={performance.avgHkTurnaroundMins == null ? 'No reliable turnaround data' : `${performance.avgHkTurnaroundMins} min average turnaround`} />
                {canViewRevenue && <Metric label="Collected revenue" value={formatNaira(performance.revenue || 0)} detail="Successful payment transactions, net of refunds" tone="#10b981" />}
              </div>
              {!canViewRevenue && <div style={{ marginTop: '1rem', fontSize: '0.8rem', color: 'var(--text-muted)' }}>Financial metrics are hidden because this role does not have existing financial access.</div>}
              <div style={{ marginTop: '1rem', padding: '0.85rem', borderTop: '1px solid var(--border-color)', fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
                Reporting period: {dates.fromDate} → {dates.toDate}. Guest ratings and complaint trends are not displayed because the existing property analytics source does not provide a reliable property-linked review dataset.
              </div>
            </>}
          </Card>
        </section>
      </div>
    </div>
  );
}
