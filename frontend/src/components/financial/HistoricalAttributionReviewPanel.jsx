import React, { useState, useEffect, useCallback } from 'react';
import Card from '../ui/Card';
import Button from '../ui/Button';
import Badge from '../ui/Badge';
import Modal from '../ui/Modal';
import { financialService } from '../../services/api';
import { useAuth } from '../../context/AuthContext';
import { useToast } from '../../context/ToastContext';
import { formatNaira } from '../../utils/currency';

const EVIDENCE_OPTIONS = [
  { key: 'BOOKING_ORIGIN', label: 'Booking Origin / Creator Metadata' },
  { key: 'AGENT_REFERRAL', label: 'Agent Referral Record' },
  { key: 'AUDIT_HISTORY', label: 'Audit Log History' },
  { key: 'PAYMENT_RECORD', label: 'Payment / Receipt Record' },
  { key: 'OPERATIONAL_ASSIGNEE', label: 'Operational Assignee (Insufficient Alone)' },
];

function statusVariant(status) {
  switch (status) {
    case 'APPROVED': return 'success';
    case 'REJECTED': return 'error';
    case 'SUBMITTED_FOR_APPROVAL': return 'warning';
    case 'UNDER_REVIEW':
    case 'RETURNED_FOR_MORE_EVIDENCE': return 'info';
    default: return 'neutral';
  }
}

export default function HistoricalAttributionReviewPanel({ properties = [], staffOptions = [], onApprovedChange }) {
  const { user } = useAuth();
  const { addToast } = useToast();
  const role = String(user?.role || '').toUpperCase();
  const canAct = ['ADMIN', 'MANAGER', 'OPERATIONS_MANAGER'].includes(role);

  const [loading, setLoading] = useState(false);
  const [summary, setSummary] = useState({});
  const [reviews, setReviews] = useState([]);
  const [filters, setFilters] = useState({
    propertyId: 'all',
    reviewStatus: 'ALL',
    source: 'ALL',
    bookingRef: '',
    fromDate: '',
    toDate: '',
    proposedUserId: '',
  });

  const [selectedResId, setSelectedResId] = useState(null);
  const [evidenceData, setEvidenceData] = useState(null);
  const [evidenceLoading, setEvidenceLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const [proposalForm, setProposalForm] = useState({
    proposedUserId: '',
    proposedAttributionType: 'CORRECTION_APPROVED',
    proposedAllocationPct: '100',
    proposedEffectiveAt: '',
    supportingEvidenceTypes: [],
    justification: '',
    limitationsAndConflicts: '',
  });
  const [decisionNotes, setDecisionNotes] = useState('');
  const [closeReason, setCloseReason] = useState('');

  const loadDashboard = useCallback(async () => {
    setLoading(true);
    try {
      const res = await financialService.getHistoricalReviewDashboard({
        propertyId: filters.propertyId !== 'all' ? filters.propertyId : undefined,
        reviewStatus: filters.reviewStatus !== 'ALL' ? filters.reviewStatus : undefined,
        source: filters.source !== 'ALL' ? filters.source : undefined,
        bookingRef: filters.bookingRef || undefined,
        fromDate: filters.fromDate || undefined,
        toDate: filters.toDate || undefined,
        proposedUserId: filters.proposedUserId || undefined,
      });
      const d = res.data?.data || res.data || {};
      setSummary(d.summary || {});
      setReviews(Array.isArray(d.reviews) ? d.reviews : []);
    } catch (err) {
      addToast(err.response?.data?.error?.message || err.message || 'Failed to load historical attribution queue.', 'error');
    } finally {
      setLoading(false);
    }
  }, [filters, addToast]);

  useEffect(() => {
    loadDashboard();
  }, [loadDashboard]);

  const openReviewModal = async (reservationId) => {
    setSelectedResId(reservationId);
    setEvidenceLoading(true);
    setDecisionNotes('');
    setCloseReason('');
    try {
      const res = await financialService.getHistoricalReviewEvidence(reservationId);
      const d = res.data?.data || res.data || null;
      setEvidenceData(d);
      if (d?.review) {
        setProposalForm({
          proposedUserId: d.review.proposed_user_id ? String(d.review.proposed_user_id) : '',
          proposedAttributionType: d.review.proposed_attribution_type || 'CORRECTION_APPROVED',
          proposedAllocationPct: String(d.review.proposed_allocation_pct || 100),
          proposedEffectiveAt: d.review.proposed_effective_at ? String(d.review.proposed_effective_at).slice(0, 16) : '',
          supportingEvidenceTypes: Array.isArray(d.review.supporting_evidence_types) ? d.review.supporting_evidence_types : [],
          justification: d.review.justification || '',
          limitationsAndConflicts: d.review.limitations_and_conflicts || '',
        });
      }
    } catch (err) {
      addToast(err.response?.data?.error?.message || err.message || 'Failed to load evidence.', 'error');
      setSelectedResId(null);
    } finally {
      setEvidenceLoading(false);
    }
  };

  const refreshModalAndQueue = async () => {
    await loadDashboard();
    if (selectedResId) await openReviewModal(selectedResId);
  };

  const handleStartInvestigation = async () => {
    setSubmitting(true);
    try {
      await financialService.startHistoricalInvestigation(selectedResId);
      addToast('Investigation started.', 'success');
      await refreshModalAndQueue();
    } catch (err) {
      addToast(err.response?.data?.error?.message || err.message || 'Failed to start investigation.', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const toggleEvidenceType = (key) => {
    setProposalForm((prev) => ({
      ...prev,
      supportingEvidenceTypes: prev.supportingEvidenceTypes.includes(key)
        ? prev.supportingEvidenceTypes.filter((x) => x !== key)
        : [...prev.supportingEvidenceTypes, key],
    }));
  };

  const handleSubmitProposal = async (e) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      await financialService.submitHistoricalProposal(selectedResId, {
        proposedUserId: proposalForm.proposedUserId ? Number(proposalForm.proposedUserId) : null,
        proposedAttributionType: proposalForm.proposedAttributionType,
        proposedAllocationPct: Number(proposalForm.proposedAllocationPct || 100),
        proposedEffectiveAt: proposalForm.proposedEffectiveAt || undefined,
        supportingEvidenceTypes: proposalForm.supportingEvidenceTypes,
        justification: proposalForm.justification,
        limitationsAndConflicts: proposalForm.limitationsAndConflicts,
      });
      addToast('Correction proposal submitted for independent approval.', 'success');
      await refreshModalAndQueue();
    } catch (err) {
      addToast(err.response?.data?.error?.message || err.message || 'Submission failed.', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDecision = async (decision) => {
    setSubmitting(true);
    try {
      await financialService.decideHistoricalProposal(selectedResId, { decision, notes: decisionNotes });
      addToast(`Proposal marked ${decision}.`, 'success');
      await refreshModalAndQueue();
      if (decision === 'APPROVED' && onApprovedChange) onApprovedChange();
    } catch (err) {
      addToast(err.response?.data?.error?.message || err.message || 'Decision failed.', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCloseUnattributed = async () => {
    setSubmitting(true);
    try {
      await financialService.closeHistoricalUnattributed(selectedResId, { reason: closeReason });
      addToast('Booking closed without attribution.', 'success');
      await refreshModalAndQueue();
    } catch (err) {
      addToast(err.response?.data?.error?.message || err.message || 'Close failed.', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const rev = evidenceData?.review;
  const isSelfInvestigator = rev && Number(rev.investigator_id) === Number(user?.id);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
      {/* Summary KPI Grid */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(145px, 1fr))', gap: '0.75rem' }}>
        {[
          { label: 'Total Unattributed', val: summary.totalUnattributed ?? 0 },
          { label: 'Awaiting Review', val: summary.unreviewed ?? 0 },
          { label: 'Under Investigation', val: summary.underReview ?? 0 },
          { label: 'Awaiting Approval', val: summary.submittedForApproval ?? 0 },
          { label: 'Approved', val: summary.approved ?? 0, color: '#10b981' },
          { label: 'Rejected', val: summary.rejected ?? 0, color: '#ef4444' },
          { label: 'Closed Unattributed', val: summary.closedUnattributed ?? 0 },
          { label: 'Outstanding', val: summary.outstandingReviews ?? 0, color: '#f59e0b' },
        ].map((k) => (
          <Card key={k.label}>
            <div style={{ fontSize: '0.7rem', color: 'var(--text-secondary)', textTransform: 'uppercase', fontWeight: 700 }}>{k.label}</div>
            <div style={{ fontSize: '1.4rem', fontWeight: 800, color: k.color || 'var(--text-primary)', marginTop: '0.2rem' }}>{k.val}</div>
          </Card>
        ))}
      </div>

      {/* Filters */}
      <Card>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '0.75rem', alignItems: 'end' }}>
          <div>
            <label style={{ fontSize: '0.72rem', fontWeight: 600 }}>Booking Ref</label>
            <input
              type="text"
              placeholder="e.g. RES-BFA-"
              value={filters.bookingRef}
              onChange={(e) => setFilters({ ...filters, bookingRef: e.target.value })}
              style={{ width: '100%', padding: '0.45rem', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border-default)' }}
            />
          </div>
          <div>
            <label style={{ fontSize: '0.72rem', fontWeight: 600 }}>Property</label>
            <select
              value={filters.propertyId}
              onChange={(e) => setFilters({ ...filters, propertyId: e.target.value })}
              style={{ width: '100%', padding: '0.45rem', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border-default)' }}
            >
              <option value="all">All Properties</option>
              {properties.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </div>
          <div>
            <label style={{ fontSize: '0.72rem', fontWeight: 600 }}>Source</label>
            <select
              value={filters.source}
              onChange={(e) => setFilters({ ...filters, source: e.target.value })}
              style={{ width: '100%', padding: '0.45rem', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border-default)' }}
            >
              <option value="ALL">All Sources</option>
              <option value="DIRECT">DIRECT</option>
              <option value="ONLINE">ONLINE</option>
              <option value="AGENT">AGENT</option>
            </select>
          </div>
          <div>
            <label style={{ fontSize: '0.72rem', fontWeight: 600 }}>Review Status</label>
            <select
              value={filters.reviewStatus}
              onChange={(e) => setFilters({ ...filters, reviewStatus: e.target.value })}
              style={{ width: '100%', padding: '0.45rem', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border-default)' }}
            >
              <option value="ALL">All Statuses</option>
              <option value="UNREVIEWED">UNREVIEWED</option>
              <option value="UNDER_REVIEW">UNDER_REVIEW</option>
              <option value="SUBMITTED_FOR_APPROVAL">SUBMITTED_FOR_APPROVAL</option>
              <option value="RETURNED_FOR_MORE_EVIDENCE">RETURNED_FOR_MORE_EVIDENCE</option>
              <option value="APPROVED">APPROVED</option>
              <option value="REJECTED">REJECTED</option>
              <option value="CLOSED_UNATTRIBUTED">CLOSED_UNATTRIBUTED</option>
            </select>
          </div>
          <div>
            <label style={{ fontSize: '0.72rem', fontWeight: 600 }}>Proposed Staff</label>
            <select
              value={filters.proposedUserId}
              onChange={(e) => setFilters({ ...filters, proposedUserId: e.target.value })}
              style={{ width: '100%', padding: '0.45rem', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border-default)' }}
            >
              <option value="">Any</option>
              {staffOptions.map((s) => <option key={s.userId} value={s.userId}>{s.name}</option>)}
            </select>
          </div>
          <div>
            <label style={{ fontSize: '0.72rem', fontWeight: 600 }}>From / To</label>
            <div style={{ display: 'flex', gap: '0.35rem' }}>
              <input type="date" value={filters.fromDate} onChange={(e) => setFilters({ ...filters, fromDate: e.target.value })} style={{ width: '50%', padding: '0.4rem', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border-default)' }} />
              <input type="date" value={filters.toDate} onChange={(e) => setFilters({ ...filters, toDate: e.target.value })} style={{ width: '50%', padding: '0.4rem', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border-default)' }} />
            </div>
          </div>
        </div>
      </Card>

      {/* Review Queue Table */}
      <Card>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem', flexWrap: 'wrap', gap: '0.5rem' }}>
          <h3 style={{ margin: 0, fontSize: '1rem', fontWeight: 700 }}>Historical Attribution Review Queue</h3>
          <Button size="small" variant="secondary" onClick={loadDashboard} disabled={loading}>
            {loading ? 'Refreshing...' : 'Refresh Queue'}
          </Button>
        </div>

        <div style={{ overflowX: 'auto' }}>
          <table className="data-table">
            <thead>
              <tr>
                <th>Review #</th>
                <th>Reservation</th>
                <th>Property</th>
                <th>Source</th>
                <th>Booking Date</th>
                <th>Value</th>
                <th>Attribution</th>
                <th>Review Status</th>
                <th>Proposed</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>
              {reviews.length === 0 ? (
                <tr><td colSpan="10" style={{ textAlign: 'center', padding: '1.5rem', color: 'var(--text-secondary)' }}>No historical attribution review records match the current filters.</td></tr>
              ) : (
                reviews.map((row) => (
                  <tr key={row.id}>
                    <td><strong>{row.review_code}</strong></td>
                    <td>{row.reservation_code}</td>
                    <td>{row.property_name || `Property #${row.property_id}`}</td>
                    <td>{row.booking_source || 'DIRECT'}</td>
                    <td>{String(row.booking_created_at || '').slice(0, 10)}</td>
                    <td>{formatNaira(row.total_amount)}</td>
                    <td><Badge variant={row.attribution_status === 'ATTRIBUTED' ? 'success' : 'warning'}>{row.attribution_status}</Badge></td>
                    <td><Badge variant={statusVariant(row.review_status)}>{row.review_status}</Badge></td>
                    <td>{row.proposed_user_name || '—'}</td>
                    <td>
                      <Button size="small" variant="primary" onClick={() => openReviewModal(row.reservation_id)}>
                        Inspect &amp; Review
                      </Button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </Card>

      {/* Evidence & Independent Approval Modal */}
      <Modal
        isOpen={Boolean(selectedResId)}
        onClose={() => { setSelectedResId(null); setEvidenceData(null); }}
        title={`Historical Attribution Investigation — ${evidenceData?.reservation?.reservationCode || ''}`}
      >
        {evidenceLoading || !evidenceData ? (
          <div style={{ padding: '1.5rem', textAlign: 'center' }}>Loading historical evidence...</div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem', maxHeight: '75vh', overflowY: 'auto' }}>
            {/* Side-by-Side Current State vs Proposed Correction */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '0.75rem' }}>
              <div style={{ padding: '0.75rem', border: '1px solid var(--border-default)', borderRadius: '8px' }}>
                <div style={{ fontSize: '0.72rem', fontWeight: 700, textTransform: 'uppercase', color: 'var(--text-secondary)' }}>Current Attribution State</div>
                <div style={{ marginTop: '0.35rem', fontSize: '0.86rem' }}>
                  <strong>{evidenceData.evidence.financialHistory.attributions[0]?.attribution_status || 'UNATTRIBUTED'}</strong>
                  <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
                    Booking Value: {formatNaira(evidenceData.reservation.totalAmount)} • Paid: {formatNaira(evidenceData.reservation.paidAmount)}
                  </div>
                </div>
              </div>
              <div style={{ padding: '0.75rem', border: '1px solid var(--border-default)', borderRadius: '8px' }}>
                <div style={{ fontSize: '0.72rem', fontWeight: 700, textTransform: 'uppercase', color: 'var(--text-secondary)' }}>Review Lifecycle &amp; Proposal</div>
                <div style={{ marginTop: '0.35rem', fontSize: '0.86rem' }}>
                  <Badge variant={statusVariant(rev?.review_status)}>{rev?.review_status}</Badge>
                  <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', marginTop: '0.25rem' }}>
                    Investigator: {rev?.investigator_name || 'Unassigned'} • Proposed: {rev?.proposed_user_name || 'None'}
                  </div>
                </div>
              </div>
            </div>

            {/* Evidence Classification */}
            <div style={{ padding: '0.75rem', border: '1px solid var(--border-default)', borderRadius: '8px', fontSize: '0.8rem' }}>
              <strong>Evidence Reliability Classification</strong>
              {evidenceData.evidence.classification.verifiedSourceEvidence.map((x, i) => <div key={`v-${i}`} style={{ color: '#10b981', marginTop: 3 }}>✓ Verified: {x}</div>)}
              {evidenceData.evidence.classification.supportingEvidence.map((x, i) => <div key={`s-${i}`} style={{ color: 'var(--text-secondary)', marginTop: 3 }}>• Supporting: {x}</div>)}
              {evidenceData.evidence.classification.missingEvidence.map((x, i) => <div key={`m-${i}`} style={{ color: '#f59e0b', marginTop: 3 }}>⚠ Missing: {x}</div>)}
              {evidenceData.evidence.classification.conflictingEvidence.map((x, i) => <div key={`c-${i}`} style={{ color: '#ef4444', marginTop: 3 }}>✕ Conflicting: {x}</div>)}
            </div>

            {/* 4 Separated Evidence Sections */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: '0.75rem', fontSize: '0.78rem' }}>
              <div style={{ padding: '0.65rem', background: 'var(--bg-surface)', borderRadius: '6px' }}>
                <strong>1. Booking Origin</strong>
                <div>Source: {evidenceData.evidence.bookingOrigin.source}</div>
                <div>Creator: {evidenceData.evidence.bookingOrigin.createdByName || 'NULL (Missing)'}</div>
                <div>Agent: {evidenceData.evidence.bookingOrigin.agentName || 'None'}</div>
                <div>Created: {new Date(evidenceData.evidence.bookingOrigin.createdAt).toLocaleString()}</div>
              </div>
              <div style={{ padding: '0.65rem', background: 'var(--bg-surface)', borderRadius: '6px' }}>
                <strong>2. Operational History</strong>
                <div>Current Assignee: {evidenceData.evidence.operationalHistory.currentAssignedStaffName}</div>
                <div>Assignment Events: {evidenceData.evidence.operationalHistory.assignments.length}</div>
              </div>
              <div style={{ padding: '0.65rem', background: 'var(--bg-surface)', borderRadius: '6px' }}>
                <strong>3. Financial History</strong>
                <div>Payments: {evidenceData.evidence.financialHistory.payments.length}</div>
                <div>Attribution Events: {evidenceData.evidence.financialHistory.attributionEvents.length}</div>
                <div>Journals: {evidenceData.evidence.financialHistory.accountingReferences.length}</div>
              </div>
              <div style={{ padding: '0.65rem', background: 'var(--bg-surface)', borderRadius: '6px' }}>
                <strong>4. Audit History</strong>
                {evidenceData.evidence.auditHistory.length === 0 ? (
                  <div>No reservation audit entries.</div>
                ) : (
                  evidenceData.evidence.auditHistory.slice(0, 5).map((a) => (
                    <div key={a.id}>{a.action} ({a.actor_role}) — {new Date(a.created_at).toLocaleDateString()}</div>
                  ))
                )}
              </div>
            </div>

            {/* Investigator Actions */}
            {canAct && ['UNREVIEWED', 'UNDER_REVIEW', 'RETURNED_FOR_MORE_EVIDENCE', 'REJECTED'].includes(rev?.review_status) && (
              <div style={{ padding: '0.75rem', border: '1px solid var(--border-default)', borderRadius: '8px', display: 'flex', flexDirection: 'column', gap: '0.65rem' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
                  <strong>Evidence-Based Correction Proposal</strong>
                  {rev?.review_status !== 'UNDER_REVIEW' && (
                    <Button size="small" variant="secondary" disabled={submitting} onClick={handleStartInvestigation}>
                      Start / Resume Investigation
                    </Button>
                  )}
                </div>

                <form onSubmit={handleSubmitProposal} style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '0.6rem' }}>
                  <div>
                    <label style={{ fontSize: '0.72rem', fontWeight: 600 }}>Proposed Credited Staff / Agent</label>
                    <select
                      value={proposalForm.proposedUserId}
                      onChange={(e) => setProposalForm({ ...proposalForm, proposedUserId: e.target.value })}
                      required
                      style={{ width: '100%', padding: '0.4rem', borderRadius: '6px', border: '1px solid var(--border-default)' }}
                    >
                      <option value="">Select staff or agent...</option>
                      {staffOptions.map((s) => <option key={s.userId} value={s.userId}>{s.name} ({s.role})</option>)}
                    </select>
                  </div>
                  <div>
                    <label style={{ fontSize: '0.72rem', fontWeight: 600 }}>Effective Date</label>
                    <input
                      type="datetime-local"
                      value={proposalForm.proposedEffectiveAt}
                      onChange={(e) => setProposalForm({ ...proposalForm, proposedEffectiveAt: e.target.value })}
                      style={{ width: '100%', padding: '0.4rem', borderRadius: '6px', border: '1px solid var(--border-default)' }}
                    />
                  </div>
                  <div style={{ gridColumn: '1 / -1' }}>
                    <label style={{ fontSize: '0.72rem', fontWeight: 600 }}>Supporting Evidence Identified</label>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem', marginTop: '0.25rem' }}>
                      {EVIDENCE_OPTIONS.map((opt) => (
                        <label key={opt.key} style={{ fontSize: '0.75rem', display: 'flex', alignItems: 'center', gap: '0.25rem' }}>
                          <input
                            type="checkbox"
                            checked={proposalForm.supportingEvidenceTypes.includes(opt.key)}
                            onChange={() => toggleEvidenceType(opt.key)}
                          />
                          {opt.label}
                        </label>
                      ))}
                    </div>
                  </div>
                  <div style={{ gridColumn: '1 / -1' }}>
                    <label style={{ fontSize: '0.72rem', fontWeight: 600 }}>Justification (min 15 chars)</label>
                    <textarea
                      rows="2"
                      value={proposalForm.justification}
                      onChange={(e) => setProposalForm({ ...proposalForm, justification: e.target.value })}
                      required
                      style={{ width: '100%', padding: '0.4rem', borderRadius: '6px', border: '1px solid var(--border-default)' }}
                    />
                  </div>
                  <div style={{ gridColumn: '1 / -1' }}>
                    <label style={{ fontSize: '0.72rem', fontWeight: 600 }}>Missing / Conflicting Evidence &amp; Limitations</label>
                    <input
                      type="text"
                      value={proposalForm.limitationsAndConflicts}
                      onChange={(e) => setProposalForm({ ...proposalForm, limitationsAndConflicts: e.target.value })}
                      style={{ width: '100%', padding: '0.4rem', borderRadius: '6px', border: '1px solid var(--border-default)' }}
                    />
                  </div>
                  <div style={{ gridColumn: '1 / -1', display: 'flex', justifyContent: 'flex-end' }}>
                    <Button type="submit" size="small" variant="primary" disabled={submitting}>
                      {submitting ? 'Submitting...' : 'Submit Proposal for Independent Approval'}
                    </Button>
                  </div>
                </form>

                {/* Close Without Attribution */}
                <div style={{ borderTop: '1px solid var(--border-default)', paddingTop: '0.6rem', display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center' }}>
                  <input
                    type="text"
                    placeholder="Reason for closing without attribution (min 10 chars)..."
                    value={closeReason}
                    onChange={(e) => setCloseReason(e.target.value)}
                    style={{ flex: 1, minWidth: '200px', padding: '0.4rem', borderRadius: '6px', border: '1px solid var(--border-default)' }}
                  />
                  <Button size="small" variant="secondary" disabled={submitting} onClick={handleCloseUnattributed}>
                    Close Unattributed
                  </Button>
                </div>
              </div>
            )}

            {/* Independent Second-Person Approval Controls */}
            {canAct && rev?.review_status === 'SUBMITTED_FOR_APPROVAL' && (
              <div style={{ padding: '0.75rem', border: '1px solid var(--border-default)', borderRadius: '8px', display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
                <strong>Independent Approval Decision</strong>
                {isSelfInvestigator ? (
                  <div style={{ fontSize: '0.8rem', color: '#f59e0b' }}>
                    Separation of duties: You submitted this investigation and cannot approve, reject, or return it yourself.
                  </div>
                ) : (
                  <>
                    <input
                      type="text"
                      placeholder="Decision notes / reason (required for Reject or Return)..."
                      value={decisionNotes}
                      onChange={(e) => setDecisionNotes(e.target.value)}
                      style={{ width: '100%', padding: '0.4rem', borderRadius: '6px', border: '1px solid var(--border-default)' }}
                    />
                    <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                      <Button size="small" variant="primary" disabled={submitting} onClick={() => handleDecision('APPROVED')}>Approve Correction</Button>
                      <Button size="small" variant="secondary" disabled={submitting} onClick={() => handleDecision('RETURNED_FOR_MORE_EVIDENCE')}>Return for Evidence</Button>
                      <Button size="small" variant="danger" disabled={submitting} onClick={() => handleDecision('REJECTED')}>Reject</Button>
                    </div>
                  </>
                )}
              </div>
            )}
          </div>
        )}
      </Modal>
    </div>
  );
}
