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
  { value: '1D', label: '1 day' }, { value: '1W', label: '1 week' },
  { value: '1M', label: '1 month' }, { value: '3M', label: '3 months' },
  { value: '6M', label: '6 months' }, { value: '1Y', label: '1 year' },
];

function dateString(date) {
  return date.toISOString().slice(0, 10);
}

function initialDates(preset = '1M') {
  const end = new Date();
  const start = new Date(end);
  const months = { '1D': 0, '1W': 0, '1M': 1, '3M': 3, '6M': 6, '1Y': 12 };
  if (preset === '1D') start.setDate(end.getDate());
  else if (preset === '1W') start.setDate(end.getDate() - 7);
  else start.setMonth(end.getMonth() - (months[preset] || 1));
  return { fromDate: dateString(start), toDate: dateString(end) };
}

function CandlestickChart({ candles }) {
  if (!candles?.length) return <div style={{ padding: '2rem', textAlign: 'center', color: 'var(--text-secondary)' }}>Insufficient historical data for a candlestick chart. Candles will appear after verified booking records exist in the selected period.</div>;
  const width = 760; const height = 270; const pad = { left: 48, right: 16, top: 18, bottom: 42 };
  const values = candles.flatMap((c) => [c.high, c.low]); const min = Math.min(...values); const max = Math.max(...values); const span = Math.max(1, max - min);
  const x = (i) => pad.left + (i * (width - pad.left - pad.right)) / Math.max(1, candles.length - 1);
  const y = (v) => pad.top + ((max - v) / span) * (height - pad.top - pad.bottom);
  return <div style={{ overflowX: 'auto' }}><svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label="Historical property performance candlestick chart" style={{ width: '100%', minWidth: 520, height: 'auto' }}>
    {[0, 0.25, 0.5, 0.75, 1].map((ratio) => <g key={ratio}><line x1={pad.left} x2={width - pad.right} y1={pad.top + ratio * (height - pad.top - pad.bottom)} y2={pad.top + ratio * (height - pad.top - pad.bottom)} stroke="var(--border-color)" strokeDasharray="3 4" /><text x={4} y={pad.top + ratio * (height - pad.top - pad.bottom) + 4} fontSize="10" fill="var(--text-muted)">{(max - ratio * span).toFixed(0)}</text></g>)}
    {candles.map((candle, i) => { const cx = x(i); const bullish = candle.close >= candle.open; const color = bullish ? '#10b981' : '#ef4444'; const top = y(Math.max(candle.open, candle.close)); const bottom = y(Math.min(candle.open, candle.close)); return <g key={`${candle.date}-${i}`}><title>{`${candle.label}: O ${candle.open} · H ${candle.high} · L ${candle.low} · C ${candle.close}`}</title><line x1={cx} x2={cx} y1={y(candle.high)} y2={y(candle.low)} stroke={color} strokeWidth="2" /><rect x={cx - 7} y={top} width="14" height={Math.max(3, bottom - top)} fill={color} rx="1" /><text x={cx} y={height - 20} textAnchor="middle" fontSize="9" fill="var(--text-muted)">{candle.date.slice(5)}</text></g>; })}
    <line x1={pad.left} x2={pad.left} y1={pad.top} y2={height - pad.bottom} stroke="var(--text-muted)" /><line x1={pad.left} x2={width - pad.right} y1={height - pad.bottom} y2={height - pad.bottom} stroke="var(--text-muted)" />
  </svg></div>;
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
  const [preset, setPreset] = useState('1M');
  const [dates, setDates] = useState(() => initialDates('1M'));
  const [performance, setPerformance] = useState(null);
  const [candles, setCandles] = useState(null);
  const [chartError, setChartError] = useState('');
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
    setChartError('');
    try {
      const params = {
        propertyId: selectedPropertyId,
        fromDate: dates.fromDate,
        toDate: dates.toDate,
      };
      const [response, candleResponse] = await Promise.allSettled([
        analyticsService.getPropertyComparison(params),
        analyticsService.getPropertyPerformanceCandles({ propertyId: selectedPropertyId, preset, fromDate: dates.fromDate, toDate: dates.toDate }),
      ]);
      if (response.status === 'rejected') throw response.reason;
      const data = response.data?.data || response.data || {};
      setPerformance(data.properties?.[0] || null);
      if (candleResponse.status === 'fulfilled') {
        setCandles(candleResponse.value.data?.data || candleResponse.value.data || {});
      } else {
        setCandles(null);
        setChartError(candleResponse.reason?.message || 'Historical performance chart is temporarily unavailable.');
      }
    } catch (err) {
      setPerformance(null);
      setCandles(null);
      setChartError('');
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

  const propertyType = String(performance?.propertyType || selectedProperty?.property_type || '').toUpperCase();
  const isEventVenue = propertyType === 'EVENT_VENUE';
  const occupancy = Number(performance?.periodOccupancyRatePct ?? performance?.occupancyRatePct ?? 0);
  const overall = performance
    ? (isEventVenue ? (Number(performance.reservationVolume || 0) > 0 ? 'Active' : 'Needs attention') : occupancy >= 70 && Number(performance.openWorkOrders || 0) === 0 ? 'Strong' : occupancy >= 40 ? 'Stable' : 'Needs attention')
    : 'Insufficient data';
  const coverUrl = selectedProperty?.primary_photo_preview_url || resolveMediaUrl(selectedProperty?.primary_photo_url || selectedProperty?.main_photo);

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
            </div>

            {error ? <div style={{ padding: '1rem', color: '#ef4444', background: 'rgba(239,68,68,0.08)', borderRadius: 'var(--radius-md)' }}>{error}</div> : !selectedProperty ? <div style={{ padding: '2rem', textAlign: 'center', color: 'var(--text-secondary)' }}>No authorized properties are available.</div> : loading && !performance ? <div style={{ padding: '2rem', textAlign: 'center', color: 'var(--text-secondary)' }}>Loading property performance…</div> : !performance ? <div style={{ padding: '2rem', textAlign: 'center', color: 'var(--text-secondary)' }}>No performance records are available for this period.</div> : <>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: '0.75rem', marginBottom: '1rem' }}>
                <Metric label="Overall evaluation" value={overall} tone={overall === 'Strong' ? '#10b981' : '#d4af37'} detail="Based only on available operational metrics" />
                {!isEventVenue ? <Metric label="Occupancy" value={`${occupancy}%`} detail={`${performance.totalUnits} total units`} tone="#38bdf8" /> : <Metric label="Event bookings" value={performance.reservationVolume} detail={`${performance.eventSpaceCount || 0} bookable spaces`} tone="#38bdf8" />}
                <Metric label="Reservations" value={performance.reservationVolume} detail={`${performance.confirmedReservations} confirmed · ${performance.cancelledReservations} cancelled`} />
                <Metric label="Maintenance" value={performance.openWorkOrders} detail={`${performance.workOrders} work orders in period`} tone={Number(performance.openWorkOrders) > 0 ? '#f59e0b' : '#10b981'} />
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: '0.75rem' }}>
                {!isEventVenue && <Metric label="Vacant / available" value={Math.max(0, Number(performance.totalUnits || 0) - Number(performance.periodOccupiedUnits ?? performance.occupiedUnits ?? 0))} detail="Units without an overlapping eligible stay" />}
                {!isEventVenue && <Metric label="Average stay" value={performance.avgStayNights == null ? '—' : `${performance.avgStayNights} nights`} detail="Non-cancelled reservations" />}
                <Metric label={isEventVenue ? 'Completed event bookings' : 'Completed stays'} value={performance.completedStays} detail="Verified completed records" tone="#10b981" />
                <Metric label="Housekeeping" value={performance.hkTasks} detail={performance.avgHkTurnaroundMins == null ? 'No reliable turnaround data' : `${performance.avgHkTurnaroundMins} min average turnaround`} />
                {canViewRevenue && <Metric label="Collected revenue" value={formatNaira(performance.revenue || 0)} detail="Successful payment transactions, net of refunds" tone="#10b981" />}
              </div>
              {!canViewRevenue && <div style={{ marginTop: '1rem', fontSize: '0.8rem', color: 'var(--text-muted)' }}>Financial metrics are hidden because this role does not have existing financial access.</div>}
              <div style={{ marginTop: '1rem', padding: '1rem', border: '1px solid var(--border-color)', borderRadius: 'var(--radius-md)' }}><div style={{ fontWeight: 800, marginBottom: '0.25rem' }}>Historical performance · {candles?.metric === 'event_booking_activity' ? 'event booking activity' : 'reservation activity'}</div><div style={{ fontSize: '0.76rem', color: 'var(--text-secondary)', marginBottom: '0.5rem' }}>OHLC candles aggregate verified BFA records; they are performance indicators, not financial-market prices.</div>{chartError ? <div style={{ padding: '1rem', color: '#f59e0b', background: 'rgba(245,158,11,0.08)', borderRadius: 'var(--radius-md)' }}>{chartError}</div> : <CandlestickChart candles={candles?.candles} />}</div>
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
