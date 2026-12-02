import React, { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import Button from '../ui/Button';
import Badge from '../ui/Badge';
import { housekeepingService } from '../../services/api';

export default function FrontOfficeReadinessTab({ activePropertyId, onOpenReadiness }) {
  const navigate = useNavigate();
  const [summary, setSummary] = useState(null);
  const [loading, setLoading] = useState(false);

  const load = async () => {
    setLoading(true);
    try {
      const res = await housekeepingService.getReadinessSummary({
        propertyId: activePropertyId && activePropertyId !== 'all' ? activePropertyId : undefined,
      });
      setSummary(res.data || null);
    } catch {
      setSummary(null);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, [activePropertyId]);

  if (loading && !summary) {
    return <div style={{ padding: '2rem', textAlign: 'center', color: 'var(--text-muted)' }}>Loading live turnover &amp; unit readiness...</div>;
  }

  const c = summary?.counts || {};
  const affectedArrivals = summary?.affectedArrivals || [];
  const nonReadyUnits = (summary?.units || []).filter(
    (u) => !(u.housekeeping_status === 'INSPECTED_READY' && u.maintenance_status === 'OPERATIONAL' && ['AVAILABLE', 'READY', 'RESERVED'].includes(u.unit_status))
  );

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
      {/* Readiness Breakdown Strip */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(145px, 1fr))', gap: '0.65rem' }}>
        {[
          { label: 'Awaiting Cleaning', val: c.awaitingCleaning ?? 0, color: '#ea580c' },
          { label: 'Cleaning Now', val: c.cleaningInProgress ?? 0, color: '#d97706' },
          { label: 'Awaiting Inspection', val: c.awaitingInspection ?? 0, color: '#0284c7' },
          { label: 'Failed Inspection', val: c.failedInspection ?? 0, color: '#dc2626' },
          { label: 'Maint. Blocked', val: c.maintenanceBlocked ?? 0, color: '#dc2626' },
          { label: 'Ready for Check-In', val: c.readyForCheckIn ?? 0, color: '#16a34a' },
        ].map((item) => (
          <div key={item.label} style={{ padding: '0.75rem', border: '1px solid var(--border-default)', borderRadius: 'var(--radius-md)', background: 'var(--bg-card)' }}>
            <div style={{ fontSize: '0.72rem', color: 'var(--text-secondary)', fontWeight: 600 }}>{item.label}</div>
            <div style={{ fontSize: '1.35rem', fontWeight: 800, color: item.color, marginTop: '0.2rem' }}>{item.val}</div>
          </div>
        ))}
      </div>

      {/* Expected Arrivals Affected by Delayed Turnover */}
      {affectedArrivals.length > 0 && (
        <div style={{ padding: '0.85rem', background: 'rgba(239, 68, 68, 0.08)', border: '1px solid rgba(239, 68, 68, 0.3)', borderRadius: 'var(--radius-md)' }}>
          <div style={{ fontWeight: 700, fontSize: '0.86rem', color: '#dc2626', marginBottom: '0.45rem' }}>
            ⚠ Expected Arrivals Affected by Delayed Turnover ({affectedArrivals.length})
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
            {affectedArrivals.map((arr) => (
              <div key={arr.reservation_id} style={{ fontSize: '0.82rem', display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.5rem' }}>
                <span>
                  <strong>#{arr.reservation_code}</strong> ({arr.tenant_name}) — Unit {arr.unit_number} (Check-in: {arr.check_in_date})
                </span>
                <span style={{ color: '#dc2626', fontWeight: 600 }}>
                  Unit: {arr.unit_status} • HK: {arr.housekeeping_status} • Maint: {arr.maintenance_status}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Non-Ready / Turnover Units */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
        <div style={{ fontWeight: 700, fontSize: '0.9rem' }}>Turnover &amp; Non-Ready Units ({nonReadyUnits.length})</div>
        <Button size="small" variant="primary" onClick={() => navigate('/app/inspection')}>
          🧹 Open Full Housekeeping &amp; Inspection Queue
        </Button>
      </div>

      {nonReadyUnits.length === 0 ? (
        <div style={{ padding: '1.5rem', textAlign: 'center', color: 'var(--text-muted)' }}>
          All units are currently inspected &amp; ready or occupied.
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.65rem' }}>
          {nonReadyUnits.map((u) => (
            <div key={u.id} style={{ padding: '0.85rem', background: 'var(--bg-card)', border: '1px solid var(--border-default)', borderRadius: 'var(--radius-md)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.6rem' }}>
              <div>
                <div style={{ fontWeight: 700, fontSize: '0.92rem' }}>
                  Unit {u.unit_number} ({u.unit_name}) — {u.property_name}
                </div>
                <div style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', marginTop: '0.2rem' }}>
                  <strong>Status Reason:</strong> {u.readinessReason}
                  {u.active_task_code ? ` • Task: ${u.active_task_code} (${u.active_task_status})` : ''}
                </div>
              </div>
              <div style={{ display: 'flex', gap: '0.45rem', alignItems: 'center', flexWrap: 'wrap' }}>
                <Badge variant={u.maintenance_status !== 'OPERATIONAL' ? 'danger' : 'warning'}>{u.housekeeping_status}</Badge>
                {onOpenReadiness && (
                  <Button size="small" variant="outline" onClick={() => onOpenReadiness(u)}>
                    Readiness Details
                  </Button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
