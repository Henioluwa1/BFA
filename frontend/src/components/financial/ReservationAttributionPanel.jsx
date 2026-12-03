import React, { useState, useEffect, useCallback } from 'react';
import { financialService } from '../../services/api';
import { useAuth } from '../../context/AuthContext';
import { useToast } from '../../context/ToastContext';

export default function ReservationAttributionPanel({ reservationId, propertyId }) {
  const { user } = useAuth();
  const { addToast } = useToast();
  const role = String(user?.role || '').toUpperCase();
  const isSuperAdmin = role === 'SUPER_ADMIN';
  const canManage = ['ADMIN', 'MANAGER', 'OPERATIONS_MANAGER'].includes(role);

  const [data, setData] = useState(null);
  const [staffOptions, setStaffOptions] = useState([]);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [showTransferForm, setShowTransferForm] = useState(false);
  const [form, setForm] = useState({
    requestType: 'TRANSFER',
    proposedUserId: '',
    effectiveAt: '',
    reason: '',
    supportingExplanation: '',
  });

  const loadAttribution = useCallback(async () => {
    if (!reservationId || isSuperAdmin) return;
    setLoading(true);
    try {
      const res = await financialService.getReservationAttribution(reservationId);
      setData(res.data?.data || res.data || null);
      if (canManage) {
        const optsRes = await financialService.getStaffOptions({ propertyId }).catch(() => ({ data: [] }));
        const opts = optsRes.data?.data || optsRes.data || [];
        setStaffOptions(Array.isArray(opts) ? opts : []);
      }
    } catch {
      setData(null);
    } finally {
      setLoading(false);
    }
  }, [reservationId, propertyId, isSuperAdmin, canManage]);

  useEffect(() => {
    loadAttribution();
  }, [loadAttribution]);

  if (isSuperAdmin || (!loading && !data)) return null;

  const handleRequestTransfer = async (e) => {
    e.preventDefault();
    if (!form.proposedUserId || !form.reason.trim()) {
      addToast('Select a staff/agent and provide a transfer reason.', 'warning');
      return;
    }
    setSubmitting(true);
    try {
      await financialService.requestAttributionTransfer(reservationId, {
        requestType: form.requestType,
        proposedUserId: Number(form.proposedUserId),
        effectiveAt: form.effectiveAt || undefined,
        reason: form.reason.trim(),
        supportingExplanation: form.supportingExplanation.trim() || undefined,
      });
      addToast('Financial attribution transfer request submitted for approval.', 'success');
      setShowTransferForm(false);
      setForm({ requestType: 'TRANSFER', proposedUserId: '', effectiveAt: '', reason: '', supportingExplanation: '' });
      loadAttribution();
    } catch (err) {
      addToast(err.response?.data?.error?.message || err.message || 'Transfer request failed.', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleReview = async (requestId, decision) => {
    setSubmitting(true);
    try {
      await financialService.reviewAttributionTransfer(requestId, {
        decision,
        reviewNotes: `${decision} by ${user?.name || role}`,
      });
      addToast(`Transfer request ${decision.toLowerCase()}.`, 'success');
      loadAttribution();
    } catch (err) {
      addToast(err.response?.data?.error?.message || err.message || 'Review failed.', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <section className="bfa-bdm-card" style={{ marginTop: '0.75rem' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem', marginBottom: '0.6rem' }}>
        <h3 className="bfa-bdm-card-title" style={{ margin: 0 }}>
          Financial Attribution &amp; Ownership History
        </h3>
        {canManage && (
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => setShowTransferForm((v) => !v)}
          >
            {showTransferForm ? 'Cancel Request' : 'Request Credit Transfer'}
          </button>
        )}
      </div>

      {loading && !data ? (
        <div style={{ fontSize: '0.82rem', color: 'var(--text-secondary)' }}>Loading attribution history...</div>
      ) : data ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
          <div className="bfa-bdm-kv-grid">
            <div>
              <span>Booking Source / Originator</span>
              <strong>
                {data.bookingSource?.source || 'DIRECT'}
                {data.bookingSource?.originatingAgentName
                  ? ` — Agent: ${data.bookingSource.originatingAgentName}`
                  : data.bookingSource?.createdByName
                  ? ` — Created by: ${data.bookingSource.createdByName}`
                  : ' — Public / Unattributed'}
              </strong>
            </div>
            <div>
              <span>Operational Assignee</span>
              <strong>{data.operationalAssignment?.assignedStaffName || 'Unassigned'}</strong>
            </div>
            <div>
              <span>Financially Credited</span>
              <strong>
                {data.currentFinancialAttribution?.length > 0 &&
                data.currentFinancialAttribution.some((a) => a.attribution_status !== 'UNATTRIBUTED')
                  ? data.currentFinancialAttribution
                      .map((a) =>
                        `${a.credited_agent_name ? `Agent: ${a.credited_agent_name}` : a.credited_user_name || `User #${a.credited_user_id}`} (${a.allocation_pct}%)`
                      )
                      .join(', ')
                  : 'Unattributed'}
              </strong>
            </div>
          </div>

          {showTransferForm && canManage && (
            <form onSubmit={handleRequestTransfer} style={{ padding: '0.75rem', border: '1px solid var(--border-default)', borderRadius: '8px', display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '0.6rem' }}>
              <div>
                <label style={{ fontSize: '0.72rem', fontWeight: 600 }}>Request Type</label>
                <select
                  value={form.requestType}
                  onChange={(e) => setForm({ ...form, requestType: e.target.value })}
                  style={{ width: '100%', padding: '0.4rem', borderRadius: '6px', border: '1px solid var(--border-default)' }}
                >
                  <option value="TRANSFER">Credit Transfer</option>
                  <option value="CORRECTION">Attribution Correction</option>
                </select>
              </div>
              <div>
                <label style={{ fontSize: '0.72rem', fontWeight: 600 }}>Proposed Credited Staff / Agent</label>
                <select
                  value={form.proposedUserId}
                  onChange={(e) => setForm({ ...form, proposedUserId: e.target.value })}
                  required
                  style={{ width: '100%', padding: '0.4rem', borderRadius: '6px', border: '1px solid var(--border-default)' }}
                >
                  <option value="">Select staff or agent...</option>
                  {staffOptions.map((s) => (
                    <option key={s.userId} value={s.userId}>
                      {s.name} ({s.role})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label style={{ fontSize: '0.72rem', fontWeight: 600 }}>Effective Date (Optional)</label>
                <input
                  type="datetime-local"
                  value={form.effectiveAt}
                  onChange={(e) => setForm({ ...form, effectiveAt: e.target.value })}
                  style={{ width: '100%', padding: '0.4rem', borderRadius: '6px', border: '1px solid var(--border-default)' }}
                />
              </div>
              <div style={{ gridColumn: '1 / -1' }}>
                <label style={{ fontSize: '0.72rem', fontWeight: 600 }}>Reason (Required)</label>
                <input
                  type="text"
                  value={form.reason}
                  onChange={(e) => setForm({ ...form, reason: e.target.value })}
                  placeholder="Explain why financial credit should be transferred or corrected"
                  required
                  style={{ width: '100%', padding: '0.4rem', borderRadius: '6px', border: '1px solid var(--border-default)' }}
                />
              </div>
              <div style={{ gridColumn: '1 / -1', display: 'flex', justifyContent: 'flex-end' }}>
                <button type="submit" className="btn btn-primary btn-sm" disabled={submitting}>
                  {submitting ? 'Submitting...' : 'Submit Transfer Request'}
                </button>
              </div>
            </form>
          )}

          {data.transferRequests?.length > 0 && (
            <div style={{ fontSize: '0.8rem' }}>
              <strong style={{ display: 'block', marginBottom: '0.35rem' }}>Transfer &amp; Correction Requests</strong>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
                {data.transferRequests.map((tr) => {
                  const isSelfRequest = Number(tr.requested_by_id) === Number(user?.id);
                  return (
                    <div key={tr.id} style={{ padding: '0.5rem 0.65rem', border: '1px solid var(--border-default)', borderRadius: '6px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
                      <div>
                        <strong>{tr.request_code}</strong> • {tr.request_type} • <strong>{tr.status}</strong>
                        <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}>
                          Proposed: {tr.proposed_user_name || `User #${tr.proposed_user_id}`} • Requested by {tr.requested_by_name} • Reason: {tr.reason}
                        </div>
                      </div>
                      {canManage && tr.status === 'PENDING' && (
                        <div style={{ display: 'flex', gap: '0.4rem' }}>
                          <button
                            type="button"
                            className="btn btn-primary btn-sm"
                            disabled={submitting || isSelfRequest}
                            title={isSelfRequest ? 'Separation of duties: requester cannot approve own request' : 'Approve transfer'}
                            onClick={() => handleReview(tr.id, 'APPROVED')}
                          >
                            Approve
                          </button>
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            disabled={submitting || isSelfRequest}
                            onClick={() => handleReview(tr.id, 'REJECTED')}
                          >
                            Reject
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {data.attributionEvents?.length > 0 && (
            <div style={{ fontSize: '0.78rem' }}>
              <strong style={{ display: 'block', marginBottom: '0.3rem' }}>Chronological Attribution &amp; Assignment History</strong>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.3rem', maxHeight: '160px', overflowY: 'auto' }}>
                {data.attributionEvents.map((ev) => (
                  <div key={ev.id} style={{ padding: '0.35rem 0.5rem', background: 'var(--bg-surface)', borderRadius: '4px', borderLeft: '3px solid var(--accent-gold, #c25e2e)' }}>
                    <strong>{ev.event_type}</strong> • {new Date(ev.effective_at || ev.created_at).toLocaleString()}
                    <div style={{ color: 'var(--text-secondary)' }}>
                      {ev.new_agent_name
                        ? `Agent: ${ev.new_agent_name}`
                        : ev.new_user_name
                        ? `User: ${ev.new_user_name}`
                        : 'Unattributed'}
                      {ev.reason ? ` — ${ev.reason}` : ''}
                      {ev.approved_by_name ? ` (Approved by ${ev.approved_by_name})` : ''}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      ) : null}
    </section>
  );
}
