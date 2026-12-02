import React, { useEffect, useState } from 'react';
import { maintenanceService } from '../../services/api';
import { useAuth } from '../../context/AuthContext';
import { useToast } from '../../context/ToastContext';

export default function Stage25BFieldAndReviewPanel({ workOrder, onUpdated }) {
  const { user } = useAuth();
  const { addToast } = useToast();
  const [timeline, setTimeline] = useState(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  // Technician action states
  const [rejectReason, setRejectReason] = useState('');
  const [showRejectBox, setShowRejectBox] = useState(false);
  const [progressText, setProgressText] = useState('');
  const [isBlocker, setIsBlocker] = useState(false);
  const [requestAssistance, setRequestAssistance] = useState(false);

  // Geofence & Exemption forms
  const [geoReason, setGeoReason] = useState('');
  const [showGeoForm, setShowGeoForm] = useState(false);
  const [exReason, setExReason] = useState('');
  const [showExForm, setShowExForm] = useState(false);

  // Completion report form
  const [showCompForm, setShowCompForm] = useState(false);
  const [compForm, setCompForm] = useState({
    workPerformed: '',
    rootCause: '',
    repairOutcome: 'FIXED',
    materialsUsed: '',
    labourMinutes: '',
    partsReplaced: '',
    outstandingIssues: '',
    recommendations: '',
    actualCost: '',
  });

  // Escalation
  const [escReason, setEscReason] = useState('');

  const role = String(user?.role || '').toUpperCase();
  const isManager = ['SUPER_ADMIN', 'ADMIN', 'MANAGER', 'OPERATIONS_MANAGER'].includes(role);

  const loadTimeline = async () => {
    if (!workOrder?.id) return;
    setLoading(true);
    try {
      const res = await maintenanceService.getExecutionTimeline(workOrder.id);
      setTimeline(res?.data?.data || res?.data || null);
    } catch {
      setTimeline(null);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadTimeline();
  }, [workOrder?.id]);

  const dispatch = timeline?.currentDispatch;
  const isAssignedTech = Boolean(dispatch && Number(dispatch.technician_user_id) === Number(user?.id));
  const isClosed = ['RESOLVED', 'CANCELLED'].includes(workOrder?.status);

  const runAction = async (fn, msg) => {
    setBusy(true);
    try {
      await fn();
      addToast(msg, 'success');
      await loadTimeline();
      onUpdated?.();
    } catch (err) {
      addToast(err?.response?.data?.error?.message || err.message || 'Action failed', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleRecordArrival = () => {
    if (typeof navigator !== 'undefined' && navigator.geolocation) {
      setBusy(true);
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          runAction(
            () => maintenanceService.recordArrival(workOrder.id, {
              latitude: pos.coords.latitude,
              longitude: pos.coords.longitude,
              accuracyMeters: pos.coords.accuracy,
            }),
            'Arrival telemetry recorded.'
          );
        },
        () => {
          runAction(
            () => maintenanceService.recordArrival(workOrder.id, {}),
            'Arrival recorded (location permission unavailable).'
          );
        },
        { timeout: 6000 }
      );
    } else {
      runAction(() => maintenanceService.recordArrival(workOrder.id, {}), 'Arrival recorded.');
    }
  };

  if (loading) {
    return <div style={{ padding: '0.75rem', fontSize: '0.84rem', color: 'var(--text-secondary)' }}>Loading Stage 2.5B dispatch &amp; field execution timeline...</div>;
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.9rem', marginTop: '1rem', paddingTop: '1rem', borderTop: '1px solid var(--border-subtle, rgba(148,163,184,0.22))' }}>
      <h4 style={{ margin: 0, fontSize: '0.95rem', fontWeight: 700, color: 'var(--text-primary)' }}>
        Stage 2.5B Dispatch &amp; Field Execution
      </h4>

      {/* Current Dispatch Status Banner */}
      {dispatch ? (
        <div style={{ padding: '0.75rem', borderRadius: 10, background: 'rgba(15, 23, 42, 0.55)', border: '1px solid rgba(148, 163, 184, 0.25)', fontSize: '0.82rem', display: 'flex', flexDirection: 'column', gap: '0.3rem' }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem', justifyContent: 'space-between' }}>
            <span><strong>Technician:</strong> {dispatch.technician_name} ({dispatch.employee_code || 'Mapped'})</span>
            <span><strong>Stage:</strong> {dispatch.execution_stage} • <strong>Acceptance:</strong> {dispatch.acceptance_status}</span>
          </div>
          <div>
            <strong>Arrival:</strong> {dispatch.arrival_status}
            {dispatch.arrival_distance_meters !== null && dispatch.arrival_distance_meters !== undefined && ` (${dispatch.arrival_distance_meters}m from property)`}
            {dispatch.workload_warning_acknowledged && ' • Workload Warning Acknowledged'}
          </div>
          {dispatch.dispatch_reason && <div><strong>Dispatch Reason:</strong> {dispatch.dispatch_reason}</div>}
          {dispatch.escalated_at && <div style={{ color: '#fca5a5' }}><strong>Escalated:</strong> {dispatch.escalation_reason}</div>}
        </div>
      ) : (
        <div style={{ fontSize: '0.82rem', color: 'var(--text-secondary)' }}>No technician dispatch recorded yet.</div>
      )}

      {/* Technician Field Execution Controls */}
      {isAssignedTech && !isClosed && (
        <div style={{ padding: '0.85rem', borderRadius: 10, background: 'rgba(30, 41, 59, 0.55)', border: '1px solid rgba(185, 154, 112, 0.35)', display: 'flex', flexDirection: 'column', gap: '0.65rem' }}>
          <div style={{ fontSize: '0.82rem', fontWeight: 700, color: '#fde68a' }}>Technician Field Actions</div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.45rem' }}>
            {dispatch.acceptance_status === 'PENDING_ACCEPTANCE' && (
              <>
                <button type="button" disabled={busy} onClick={() => runAction(() => maintenanceService.acceptDispatch(workOrder.id), 'Dispatch accepted.')} style={{ padding: '0.42rem 0.8rem', borderRadius: 8, border: 'none', background: '#16a34a', color: '#fff', fontWeight: 700, cursor: 'pointer', fontSize: '0.8rem' }}>
                  Accept Assignment
                </button>
                <button type="button" disabled={busy} onClick={() => setShowRejectBox((v) => !v)} style={{ padding: '0.42rem 0.8rem', borderRadius: 8, border: '1px solid rgba(248,113,113,0.45)', background: 'rgba(220,38,38,0.2)', color: '#fca5a5', fontWeight: 700, cursor: 'pointer', fontSize: '0.8rem' }}>
                  Reject Assignment
                </button>
              </>
            )}
            <button type="button" disabled={busy} onClick={handleRecordArrival} style={{ padding: '0.42rem 0.8rem', borderRadius: 8, border: 'none', background: '#2563eb', color: '#fff', fontWeight: 700, cursor: 'pointer', fontSize: '0.8rem' }}>
              Record Arrival (GPS)
            </button>
            <button type="button" disabled={busy} onClick={() => setShowGeoForm((v) => !v)} style={{ padding: '0.42rem 0.8rem', borderRadius: 8, border: '1px solid rgba(148,163,184,0.35)', background: 'rgba(15,23,42,0.7)', color: '#e2e8f0', fontWeight: 600, cursor: 'pointer', fontSize: '0.8rem' }}>
              Geofence Exception
            </button>
            <button type="button" disabled={busy} onClick={() => setShowExForm((v) => !v)} style={{ padding: '0.42rem 0.8rem', borderRadius: 8, border: '1px solid rgba(148,163,184,0.35)', background: 'rgba(15,23,42,0.7)', color: '#e2e8f0', fontWeight: 600, cursor: 'pointer', fontSize: '0.8rem' }}>
              Request Evidence Exemption
            </button>
            {!timeline?.completionReport && (
              <button type="button" disabled={busy} onClick={() => setShowCompForm((v) => !v)} style={{ padding: '0.42rem 0.8rem', borderRadius: 8, border: 'none', background: '#b99a70', color: '#0f172a', fontWeight: 700, cursor: 'pointer', fontSize: '0.8rem' }}>
                Submit Completion Report
              </button>
            )}
          </div>

          {showRejectBox && (
            <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap' }}>
              <input value={rejectReason} onChange={(e) => setRejectReason(e.target.value)} placeholder="Mandatory rejection reason..." style={{ flex: 1, minWidth: 180, padding: '0.45rem', borderRadius: 8, background: '#0f172a', color: '#f8fafc', border: '1px solid rgba(248,113,113,0.4)' }} />
              <button type="button" disabled={busy || !rejectReason.trim()} onClick={() => runAction(() => maintenanceService.rejectDispatch(workOrder.id, { reason: rejectReason }), 'Dispatch rejected.')} style={{ padding: '0.45rem 0.8rem', borderRadius: 8, border: 'none', background: '#dc2626', color: '#fff', fontWeight: 700, cursor: 'pointer' }}>
                Confirm Reject
              </button>
            </div>
          )}

          {showGeoForm && (
            <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap' }}>
              <input value={geoReason} onChange={(e) => setGeoReason(e.target.value)} placeholder="Explain GPS inaccuracy or unavailable signal..." style={{ flex: 1, minWidth: 180, padding: '0.45rem', borderRadius: 8, background: '#0f172a', color: '#f8fafc', border: '1px solid rgba(148,163,184,0.3)' }} />
              <button type="button" disabled={busy || !geoReason.trim()} onClick={() => runAction(() => maintenanceService.submitGeofenceException(workOrder.id, { reason: geoReason }), 'Geofence exception submitted.')} style={{ padding: '0.45rem 0.8rem', borderRadius: 8, border: 'none', background: '#f59e0b', color: '#0f172a', fontWeight: 700, cursor: 'pointer' }}>
                Submit Exception
              </button>
            </div>
          )}

          {showExForm && (
            <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap' }}>
              <input value={exReason} onChange={(e) => setExReason(e.target.value)} placeholder="Why cannot before/after photos be obtained?" style={{ flex: 1, minWidth: 180, padding: '0.45rem', borderRadius: 8, background: '#0f172a', color: '#f8fafc', border: '1px solid rgba(148,163,184,0.3)' }} />
              <button type="button" disabled={busy || !exReason.trim()} onClick={() => runAction(() => maintenanceService.submitEvidenceExemption(workOrder.id, { reason: exReason }), 'Evidence exemption requested.')} style={{ padding: '0.45rem 0.8rem', borderRadius: 8, border: 'none', background: '#f59e0b', color: '#0f172a', fontWeight: 700, cursor: 'pointer' }}>
                Request Exemption
              </button>
            </div>
          )}

          {/* Progress / Blocker / Assistance */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.45rem', paddingTop: '0.35rem', borderTop: '1px solid rgba(148,163,184,0.16)' }}>
            <input value={progressText} onChange={(e) => setProgressText(e.target.value)} placeholder="Progress update, delay/blocker, or assistance note..." style={{ padding: '0.45rem', borderRadius: 8, background: '#0f172a', color: '#f8fafc', border: '1px solid rgba(148,163,184,0.3)' }} />
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.75rem', alignItems: 'center', fontSize: '0.78rem' }}>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                <input type="checkbox" checked={isBlocker} onChange={(e) => setIsBlocker(e.target.checked)} /> Delay / Blocker
              </label>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                <input type="checkbox" checked={requestAssistance} onChange={(e) => setRequestAssistance(e.target.checked)} /> Request Assistance
              </label>
              <button
                type="button"
                disabled={busy || !progressText.trim()}
                onClick={() => runAction(async () => {
                  await maintenanceService.recordProgress(workOrder.id, { summary: progressText, isBlocker, requestAssistance });
                  setProgressText('');
                  setIsBlocker(false);
                  setRequestAssistance(false);
                }, 'Field progress recorded.')}
                style={{ marginLeft: 'auto', padding: '0.38rem 0.75rem', borderRadius: 8, border: 'none', background: '#334155', color: '#fff', fontWeight: 700, cursor: 'pointer' }}
              >
                Post Update
              </button>
            </div>
          </div>

          {showCompForm && !timeline?.completionReport && (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '0.5rem', padding: '0.65rem', borderRadius: 8, background: 'rgba(15,23,42,0.7)' }}>
              <input placeholder="Work performed *" value={compForm.workPerformed} onChange={(e) => setCompForm((p) => ({ ...p, workPerformed: e.target.value }))} style={{ padding: '0.45rem', borderRadius: 6, background: '#0f172a', color: '#f8fafc', border: '1px solid rgba(148,163,184,0.3)' }} />
              <input placeholder="Root cause / diagnosis *" value={compForm.rootCause} onChange={(e) => setCompForm((p) => ({ ...p, rootCause: e.target.value }))} style={{ padding: '0.45rem', borderRadius: 6, background: '#0f172a', color: '#f8fafc', border: '1px solid rgba(148,163,184,0.3)' }} />
              <select value={compForm.repairOutcome} onChange={(e) => setCompForm((p) => ({ ...p, repairOutcome: e.target.value }))} style={{ padding: '0.45rem', borderRadius: 6, background: '#0f172a', color: '#f8fafc', border: '1px solid rgba(148,163,184,0.3)' }}>
                <option value="FIXED">FIXED</option>
                <option value="PARTIAL_FIX">PARTIAL_FIX</option>
                <option value="TEMPORARY_MITIGATION">TEMPORARY_MITIGATION</option>
                <option value="REQUIRES_PARTS">REQUIRES_PARTS</option>
              </select>
              <input placeholder="Materials used" value={compForm.materialsUsed} onChange={(e) => setCompForm((p) => ({ ...p, materialsUsed: e.target.value }))} style={{ padding: '0.45rem', borderRadius: 6, background: '#0f172a', color: '#f8fafc', border: '1px solid rgba(148,163,184,0.3)' }} />
              <input type="number" placeholder="Labour minutes" value={compForm.labourMinutes} onChange={(e) => setCompForm((p) => ({ ...p, labourMinutes: e.target.value }))} style={{ padding: '0.45rem', borderRadius: 6, background: '#0f172a', color: '#f8fafc', border: '1px solid rgba(148,163,184,0.3)' }} />
              <input type="number" placeholder="Actual cost (NGN)" value={compForm.actualCost} onChange={(e) => setCompForm((p) => ({ ...p, actualCost: e.target.value }))} style={{ padding: '0.45rem', borderRadius: 6, background: '#0f172a', color: '#f8fafc', border: '1px solid rgba(148,163,184,0.3)' }} />
              <button
                type="button"
                disabled={busy || !compForm.workPerformed.trim() || !compForm.rootCause.trim()}
                onClick={() => runAction(() => maintenanceService.submitCompletionReport(workOrder.id, compForm), 'Completion report submitted for Manager resolution.')}
                style={{ gridColumn: '1 / -1', padding: '0.5rem', borderRadius: 8, border: 'none', background: '#16a34a', color: '#fff', fontWeight: 700, cursor: 'pointer' }}
              >
                Confirm &amp; Submit Completion Report
              </button>
            </div>
          )}
        </div>
      )}

      {/* Manager Escalation & Exception Review */}
      {isManager && !isClosed && dispatch && (
        <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap', alignItems: 'center' }}>
          <input value={escReason} onChange={(e) => setEscReason(e.target.value)} placeholder="Escalation note..." style={{ flex: 1, minWidth: 160, padding: '0.42rem', borderRadius: 8, background: '#0f172a', color: '#f8fafc', border: '1px solid rgba(148,163,184,0.3)', fontSize: '0.8rem' }} />
          <button type="button" disabled={busy} onClick={() => runAction(() => maintenanceService.escalateDispatch(workOrder.id, { reason: escReason || 'Overdue dispatch escalation' }), 'Dispatch escalated.')} style={{ padding: '0.42rem 0.8rem', borderRadius: 8, border: '1px solid rgba(248,113,113,0.45)', background: 'rgba(220,38,38,0.2)', color: '#fca5a5', fontWeight: 700, fontSize: '0.78rem', cursor: 'pointer' }}>
            Escalate Dispatch
          </button>
        </div>
      )}

      {/* Pending Geofence Exceptions */}
      {(timeline?.geofenceExceptions || []).length > 0 && (
        <div style={{ fontSize: '0.8rem' }}>
          <strong>Geofence Exceptions:</strong>
          {timeline.geofenceExceptions.map((g) => (
            <div key={g.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap', padding: '0.45rem 0.6rem', marginTop: '0.3rem', borderRadius: 8, background: 'rgba(15,23,42,0.55)' }}>
              <span>[{g.status}] {g.technician_name}: {g.reason}</span>
              {isManager && g.status === 'PENDING' && Number(g.technician_user_id) !== Number(user?.id) && (
                <div style={{ display: 'flex', gap: '0.35rem' }}>
                  <button type="button" disabled={busy} onClick={() => runAction(() => maintenanceService.reviewGeofenceException(workOrder.id, g.id, { decision: 'APPROVED' }), 'Geofence exception approved.')} style={{ padding: '0.25rem 0.55rem', borderRadius: 6, border: 'none', background: '#16a34a', color: '#fff', fontSize: '0.72rem', cursor: 'pointer' }}>Approve</button>
                  <button type="button" disabled={busy} onClick={() => runAction(() => maintenanceService.reviewGeofenceException(workOrder.id, g.id, { decision: 'REJECTED' }), 'Geofence exception rejected.')} style={{ padding: '0.25rem 0.55rem', borderRadius: 6, border: 'none', background: '#dc2626', color: '#fff', fontSize: '0.72rem', cursor: 'pointer' }}>Reject</button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {/* Pending Evidence Exemptions */}
      {(timeline?.evidenceExemptions || []).length > 0 && (
        <div style={{ fontSize: '0.8rem' }}>
          <strong>Evidence Exemptions:</strong>
          {timeline.evidenceExemptions.map((ex) => (
            <div key={ex.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap', padding: '0.45rem 0.6rem', marginTop: '0.3rem', borderRadius: 8, background: 'rgba(15,23,42,0.55)' }}>
              <span>[{ex.status}] ({ex.evidence_category}) {ex.requester_name}: {ex.reason}</span>
              {isManager && ex.status === 'PENDING' && Number(ex.requested_by_id) !== Number(user?.id) && (
                <div style={{ display: 'flex', gap: '0.35rem' }}>
                  <button type="button" disabled={busy} onClick={() => runAction(() => maintenanceService.reviewEvidenceExemption(workOrder.id, ex.id, { decision: 'APPROVED' }), 'Evidence exemption approved.')} style={{ padding: '0.25rem 0.55rem', borderRadius: 6, border: 'none', background: '#16a34a', color: '#fff', fontSize: '0.72rem', cursor: 'pointer' }}>Approve</button>
                  <button type="button" disabled={busy} onClick={() => runAction(() => maintenanceService.reviewEvidenceExemption(workOrder.id, ex.id, { decision: 'REJECTED' }), 'Evidence exemption rejected.')} style={{ padding: '0.25rem 0.55rem', borderRadius: 6, border: 'none', background: '#dc2626', color: '#fff', fontSize: '0.72rem', cursor: 'pointer' }}>Reject</button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {/* Completion Report Summary */}
      {timeline?.completionReport && (
        <div style={{ padding: '0.7rem', borderRadius: 10, background: 'rgba(22, 163, 74, 0.14)', border: '1px solid rgba(74, 222, 128, 0.35)', fontSize: '0.8rem' }}>
          <strong>Completion Report Submitted ({timeline.completionReport.repair_outcome})</strong>
          <div>Work Performed: {timeline.completionReport.work_performed}</div>
          <div>Root Cause: {timeline.completionReport.root_cause}</div>
          {timeline.completionReport.materials_used && <div>Materials: {timeline.completionReport.materials_used}</div>}
        </div>
      )}

      {/* Execution Timeline */}
      {(timeline?.executionEvents || []).length > 0 && (
        <div style={{ fontSize: '0.78rem' }}>
          <strong>Field Execution Timeline ({timeline.executionEvents.length}):</strong>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.3rem', marginTop: '0.35rem', maxHeight: 160, overflowY: 'auto' }}>
            {timeline.executionEvents.map((ev) => (
              <div key={ev.id} style={{ padding: '0.35rem 0.55rem', borderRadius: 6, background: 'rgba(15,23,42,0.45)', borderLeft: ev.is_blocker ? '3px solid #ef4444' : '3px solid #b99a70' }}>
                <span style={{ color: '#94a3b8' }}>{new Date(ev.created_at).toLocaleString()}</span> • <strong>{ev.event_type}</strong>: {ev.summary}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
