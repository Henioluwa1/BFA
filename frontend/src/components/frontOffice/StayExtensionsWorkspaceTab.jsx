import React, { useState, useEffect, useCallback } from 'react';
import { extensionService } from '../../services/api';
import { useToast } from '../../context/ToastContext';
import { formatNaira } from '../../utils/currency';
import Badge from '../ui/Badge';
import Button from '../ui/Button';

export default function StayExtensionsWorkspaceTab({ activePropertyId, user }) {
  const { addToast } = useToast();
  const role = String(user?.role || '').toUpperCase();
  const canApprove = ['SUPER_ADMIN', 'ADMIN', 'MANAGER', 'OPERATIONS_MANAGER'].includes(role);
  const canCreateOrPay = ['SUPER_ADMIN', 'ADMIN', 'MANAGER', 'OPERATIONS_MANAGER', 'RECEPTIONIST'].includes(role);

  const [extensions, setExtensions] = useState([]);
  const [overdue, setOverdue] = useState([]);
  const [metrics, setMetrics] = useState(null);
  const [loading, setLoading] = useState(false);
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [search, setSearch] = useState('');

  // Create form state
  const [resCode, setResCode] = useState('');
  const [reason, setReason] = useState('');
  const [payMethod, setPayMethod] = useState('BANK_TRANSFER');
  const [submitting, setSubmitting] = useState(false);

  // Action modal state
  const [reviewTarget, setReviewTarget] = useState(null);
  const [reviewDecision, setReviewDecision] = useState('APPROVED');
  const [extraCharges, setExtraCharges] = useState('0');
  const [rejectionReason, setRejectionReason] = useState('');
  const [managerNotes, setManagerNotes] = useState('');

  const [payTarget, setPayTarget] = useState(null);
  const [txRef, setTxRef] = useState('');
  const [actionBusy, setActionBusy] = useState(false);

  const loadAll = useCallback(async () => {
    setLoading(true);
    const params = activePropertyId && activePropertyId !== 'all' ? { propertyId: activePropertyId } : {};
    try {
      const [extRes, ovRes, metRes] = await Promise.all([
        extensionService.list({ ...params, status: statusFilter, search: search.trim() || undefined }),
        extensionService.getOverdue(params),
        extensionService.getMetrics(params),
      ]);
      setExtensions(extRes?.data?.data || extRes?.data || []);
      setOverdue(ovRes?.data?.data || ovRes?.data || []);
      setMetrics(metRes?.data?.data || metRes?.data || null);
    } catch (err) {
      addToast(err?.response?.data?.message || 'Failed to load stay extensions.', 'error');
    } finally {
      setLoading(false);
    }
  }, [activePropertyId, statusFilter, search, addToast]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const handleCreate = async (e) => {
    e.preventDefault();
    if (!resCode.trim()) return;
    setSubmitting(true);
    try {
      const res = await extensionService.create({
        reservationCode: resCode.trim(),
        reason: reason.trim() || 'Guest requested 1-night stay extension',
        paymentMethod: payMethod,
        requestedNights: 1,
      });
      const created = res?.data?.data || res?.data;
      addToast(`Extension ${created?.extension_reference || ''} created and sent to Manager.`, 'success');
      setResCode('');
      setReason('');
      loadAll();
    } catch (err) {
      addToast(err?.response?.data?.message || 'Could not create stay extension.', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleReviewSubmit = async (e) => {
    e.preventDefault();
    if (!reviewTarget) return;
    setActionBusy(true);
    try {
      await extensionService.review(reviewTarget.id, {
        decision: reviewDecision,
        additionalCharges: Number(extraCharges || 0),
        rejectionReason: rejectionReason.trim() || undefined,
        managerNotes: managerNotes.trim() || undefined,
      });
      addToast(`Extension ${reviewTarget.extension_reference} ${reviewDecision.toLowerCase()}.`, 'success');
      setReviewTarget(null);
      setExtraCharges('0');
      setRejectionReason('');
      setManagerNotes('');
      loadAll();
    } catch (err) {
      addToast(err?.response?.data?.message || 'Failed to review extension.', 'error');
    } finally {
      setActionBusy(false);
    }
  };

  const handleConfirmPayment = async (e) => {
    e.preventDefault();
    if (!payTarget) return;
    setActionBusy(true);
    try {
      if (payTarget.status === 'APPROVED_AWAITING_GUEST') {
        await extensionService.respondOnBehalf(payTarget.id, {
          decision: 'ACCEPTED',
          paymentMethod: payTarget.payment_method || 'BANK_TRANSFER',
        });
      }
      await extensionService.processPayment(payTarget.id, {
        paymentMethod: payTarget.payment_method || 'BANK_TRANSFER',
        transactionRef: txRef.trim() || undefined,
        verifyPayment: true,
      });
      addToast(`Payment verified & ${payTarget.extension_reference} confirmed!`, 'success');
      setPayTarget(null);
      setTxRef('');
      loadAll();
    } catch (err) {
      addToast(err?.response?.data?.message || 'Failed to verify payment.', 'error');
    } finally {
      setActionBusy(false);
    }
  };

  const handleDownloadPdf = async (ext) => {
    try {
      const res = await extensionService.downloadPdf(ext.id);
      const { buildDownloadFilename, extractFilenameFromHeaders } = await import('../../utils/downloadFilename');
      const fallback = buildDownloadFilename({
        title: 'Stay_Extension_Receipt',
        documentNumber: ext.extension_reference,
        extension: 'pdf',
      });
      const blob = new Blob([res.data], { type: 'application/pdf' });
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = extractFilenameFromHeaders(res.headers, fallback);
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.URL.revokeObjectURL(url);
    } catch {
      addToast('Failed to download extension PDF.', 'error');
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
      {/* Reporting Metrics Summary */}
      {metrics && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: '0.75rem' }}>
          <div style={{ padding: '0.85rem', borderRadius: '10px', border: '1px solid var(--border-default)', background: 'var(--bg-card-hover)' }}>
            <div style={{ fontSize: '0.72rem', fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase' }}>Total Extensions</div>
            <div style={{ fontSize: '1.45rem', fontWeight: 800, color: 'var(--text-primary)' }}>{metrics.extensions?.total || 0}</div>
            <div style={{ fontSize: '0.74rem', color: 'var(--text-secondary)' }}>Pending: {metrics.extensions?.pending || 0} • Confirmed: {metrics.extensions?.confirmed || 0}</div>
          </div>
          <div style={{ padding: '0.85rem', borderRadius: '10px', border: '1px solid var(--border-default)', background: 'var(--bg-card-hover)' }}>
            <div style={{ fontSize: '0.72rem', fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase' }}>Extension Revenue</div>
            <div style={{ fontSize: '1.35rem', fontWeight: 800, color: '#16a34a' }}>{formatNaira(metrics.extensions?.additionalRevenue || 0)}</div>
            <div style={{ fontSize: '0.74rem', color: 'var(--text-secondary)' }}>Overdue Occupied: {metrics.extensions?.overdueOccupied || 0}</div>
          </div>
          <div style={{ padding: '0.85rem', borderRadius: '10px', border: '1px solid var(--border-default)', background: 'var(--bg-card-hover)' }}>
            <div style={{ fontSize: '0.72rem', fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase' }}>Contact Desk</div>
            <div style={{ fontSize: '1.45rem', fontWeight: 800, color: 'var(--text-primary)' }}>{metrics.enquiries?.total || 0}</div>
            <div style={{ fontSize: '0.74rem', color: 'var(--text-secondary)' }}>Unclaimed: {metrics.enquiries?.unassigned || 0} • Complaints: {metrics.enquiries?.complaints || 0}</div>
          </div>
          <div style={{ padding: '0.85rem', borderRadius: '10px', border: '1px solid var(--border-default)', background: 'var(--bg-card-hover)' }}>
            <div style={{ fontSize: '0.72rem', fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase' }}>Avg SLA Speed</div>
            <div style={{ fontSize: '1.35rem', fontWeight: 800, color: 'var(--brand-accent)' }}>
              {metrics.enquiries?.avgResponseMinutes != null ? `${metrics.enquiries.avgResponseMinutes}m` : '—'}
            </div>
            <div style={{ fontSize: '0.74rem', color: 'var(--text-secondary)' }}>
              Avg Resolution: {metrics.enquiries?.avgResolutionMinutes != null ? `${metrics.enquiries.avgResolutionMinutes}m` : '—'}
            </div>
          </div>
        </div>
      )}

      {/* Overdue Occupied Stays Alert */}
      {overdue.length > 0 && (
        <div style={{ padding: '1rem', borderRadius: '10px', border: '1px solid #f59e0b', background: 'rgba(245, 158, 11, 0.08)' }}>
          <div style={{ fontWeight: 800, fontSize: '0.9rem', color: '#b45309', marginBottom: '0.5rem' }}>
            ⚠ Overdue Occupied Stays ({overdue.length})
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.45rem' }}>
            {overdue.map((item) => (
              <div key={item.reservation_id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem', fontSize: '0.82rem', padding: '0.45rem 0.65rem', background: 'var(--bg-card)', borderRadius: '8px', border: '1px solid var(--border-default)' }}>
                <div>
                  <strong>{item.reservation_code}</strong> • {item.tenant_name} • Unit {item.unit_number} ({item.property_name}) — Checkout was {String(item.check_out_date).slice(0, 10)}
                  {item.extension_reference && (
                    <span style={{ marginLeft: '0.5rem', color: '#2563eb', fontWeight: 600 }}>
                      [{item.extension_reference}: {item.extension_status}]
                    </span>
                  )}
                </div>
                {canCreateOrPay && !item.extension_reference && (
                  <Button
                    size="sm"
                    onClick={() => {
                      setResCode(item.reservation_code);
                      setReason('Overdue occupied stay — guest requested 1-night extension');
                    }}
                  >
                    Prepare 1-Night Extension
                  </Button>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Create Extension Form (Receptionist / Manager) */}
      {canCreateOrPay && (
        <form onSubmit={handleCreate} style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '0.65rem', padding: '0.9rem', borderRadius: '10px', border: '1px solid var(--border-default)', background: 'var(--bg-card-hover)', alignItems: 'end' }}>
          <div>
            <label style={{ display: 'block', fontSize: '0.75rem', fontWeight: 700, marginBottom: '0.25rem' }}>Reservation Code *</label>
            <input
              type="text"
              placeholder="e.g. BFA-202611-0001"
              value={resCode}
              onChange={(e) => setResCode(e.target.value)}
              required
              style={{ width: '100%', padding: '0.48rem 0.65rem', borderRadius: '8px', border: '1px solid var(--border-default)', background: 'var(--bg-card)', color: 'var(--text-primary)', fontSize: '0.84rem' }}
            />
          </div>
          <div>
            <label style={{ display: 'block', fontSize: '0.75rem', fontWeight: 700, marginBottom: '0.25rem' }}>Reason (+1 Night Rule)</label>
            <input
              type="text"
              placeholder="Reason for 1-night extension"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              style={{ width: '100%', padding: '0.48rem 0.65rem', borderRadius: '8px', border: '1px solid var(--border-default)', background: 'var(--bg-card)', color: 'var(--text-primary)', fontSize: '0.84rem' }}
            />
          </div>
          <div>
            <label style={{ display: 'block', fontSize: '0.75rem', fontWeight: 700, marginBottom: '0.25rem' }}>Payment Option</label>
            <select
              value={payMethod}
              onChange={(e) => setPayMethod(e.target.value)}
              style={{ width: '100%', padding: '0.48rem 0.65rem', borderRadius: '8px', border: '1px solid var(--border-default)', background: 'var(--bg-card)', color: 'var(--text-primary)', fontSize: '0.84rem' }}
            >
              <option value="BANK_TRANSFER">Bank Transfer</option>
              <option value="PAY_AT_PROPERTY">Pay at Property</option>
            </select>
          </div>
          <Button type="submit" disabled={submitting}>
            {submitting ? 'Submitting...' : 'Request 1-Night Extension'}
          </Button>
        </form>
      )}

      {/* Filter & Search Bar */}
      <div style={{ display: 'flex', gap: '0.65rem', flexWrap: 'wrap', alignItems: 'center' }}>
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          style={{ padding: '0.45rem 0.65rem', borderRadius: '8px', border: '1px solid var(--border-default)', background: 'var(--bg-card)', color: 'var(--text-primary)', fontSize: '0.82rem' }}
        >
          <option value="ALL">All Statuses</option>
          <option value="PENDING_MANAGER_REVIEW">Pending Manager Review</option>
          <option value="APPROVED_AWAITING_GUEST">Approved (Awaiting Guest)</option>
          <option value="GUEST_ACCEPTED_AWAITING_PAYMENT">Awaiting Payment Verification</option>
          <option value="CONFIRMED">Confirmed</option>
          <option value="REJECTED">Rejected</option>
        </select>
        <input
          type="text"
          placeholder="Search ref, booking code, guest..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          style={{ flex: 1, minWidth: '200px', padding: '0.45rem 0.65rem', borderRadius: '8px', border: '1px solid var(--border-default)', background: 'var(--bg-card)', color: 'var(--text-primary)', fontSize: '0.82rem' }}
        />
        <Button size="sm" variant="secondary" onClick={loadAll}>Refresh</Button>
      </div>

      {/* Extensions Table */}
      {loading ? (
        <div style={{ padding: '2rem', textAlign: 'center', color: 'var(--text-muted)' }}>Loading stay extensions...</div>
      ) : extensions.length === 0 ? (
        <div style={{ padding: '2rem', textAlign: 'center', color: 'var(--text-muted)' }}>No stay extensions match the current filter.</div>
      ) : (
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.82rem' }}>
            <thead>
              <tr style={{ borderBottom: '1px solid var(--border-default)', textAlign: 'left', color: 'var(--text-muted)' }}>
                <th style={{ padding: '0.55rem' }}>Extension Ref</th>
                <th style={{ padding: '0.55rem' }}>Guest & Unit</th>
                <th style={{ padding: '0.55rem' }}>Stay Dates</th>
                <th style={{ padding: '0.55rem' }}>Total</th>
                <th style={{ padding: '0.55rem' }}>Status</th>
                <th style={{ padding: '0.55rem', textAlign: 'right' }}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {extensions.map((ext) => (
                <tr key={ext.id} style={{ borderBottom: '1px solid var(--border-default)' }}>
                  <td style={{ padding: '0.6rem 0.55rem' }}>
                    <div style={{ fontWeight: 700 }}>{ext.extension_reference}</div>
                    <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>Booking: {ext.original_reservation_code}</div>
                    {ext.is_overdue_stay && <Badge variant="warning">OVERDUE</Badge>}
                  </td>
                  <td style={{ padding: '0.6rem 0.55rem' }}>
                    <div style={{ fontWeight: 600 }}>{ext.guest_name}</div>
                    <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>{ext.property_name} • Unit {ext.unit_number}</div>
                  </td>
                  <td style={{ padding: '0.6rem 0.55rem' }}>
                    <div>{String(ext.original_check_out_date).slice(0, 10)} → <strong>{String(ext.requested_check_out_date).slice(0, 10)}</strong></div>
                    <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>+1 Night ({formatNaira(ext.approved_nightly_rate)}/night)</div>
                  </td>
                  <td style={{ padding: '0.6rem 0.55rem', fontWeight: 700 }}>
                    {formatNaira(ext.extension_total_amount)}
                    <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)', fontWeight: 500 }}>{ext.payment_status}</div>
                  </td>
                  <td style={{ padding: '0.6rem 0.55rem' }}>
                    <Badge variant={ext.status === 'CONFIRMED' ? 'success' : ext.status === 'REJECTED' ? 'danger' : 'warning'}>
                      {ext.status}
                    </Badge>
                  </td>
                  <td style={{ padding: '0.6rem 0.55rem', textAlign: 'right' }}>
                    <div style={{ display: 'inline-flex', gap: '0.35rem', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                      {canApprove && ext.status === 'PENDING_MANAGER_REVIEW' && (
                        <>
                          <Button
                            size="sm"
                            onClick={() => {
                              setReviewTarget(ext);
                              setReviewDecision('APPROVED');
                            }}
                          >
                            Approve Quote
                          </Button>
                          <Button
                            size="sm"
                            variant="danger"
                            onClick={() => {
                              setReviewTarget(ext);
                              setReviewDecision('REJECTED');
                            }}
                          >
                            Reject
                          </Button>
                        </>
                      )}
                      {canCreateOrPay && ['APPROVED_AWAITING_GUEST', 'GUEST_ACCEPTED_AWAITING_PAYMENT'].includes(ext.status) && (
                        <Button size="sm" variant="primary" onClick={() => setPayTarget(ext)}>
                          Verify & Confirm
                        </Button>
                      )}
                      <Button size="sm" variant="secondary" onClick={() => handleDownloadPdf(ext)}>
                        PDF
                      </Button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Manager Review Modal */}
      {reviewTarget && (
        <div style={{ padding: '1rem', borderRadius: '10px', border: '2px solid var(--brand-accent)', background: 'var(--bg-card)' }}>
          <h4 style={{ margin: '0 0 0.5rem' }}>
            {reviewDecision === 'APPROVED' ? 'Approve & Send Quotation' : 'Reject Extension'}: {reviewTarget.extension_reference}
          </h4>
          <form onSubmit={handleReviewSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
            {reviewDecision === 'APPROVED' ? (
              <div>
                <label style={{ fontSize: '0.78rem', fontWeight: 700 }}>Additional Charges (NGN, optional)</label>
                <input
                  type="number"
                  min="0"
                  value={extraCharges}
                  onChange={(e) => setExtraCharges(e.target.value)}
                  style={{ width: '100%', padding: '0.45rem', borderRadius: '6px', border: '1px solid var(--border-default)' }}
                />
              </div>
            ) : (
              <div>
                <label style={{ fontSize: '0.78rem', fontWeight: 700 }}>Rejection Reason *</label>
                <input
                  type="text"
                  required
                  value={rejectionReason}
                  onChange={(e) => setRejectionReason(e.target.value)}
                  placeholder="Provide reason for rejecting extension"
                  style={{ width: '100%', padding: '0.45rem', borderRadius: '6px', border: '1px solid var(--border-default)' }}
                />
              </div>
            )}
            <div>
              <label style={{ fontSize: '0.78rem', fontWeight: 700 }}>Manager Notes (Internal)</label>
              <input
                type="text"
                value={managerNotes}
                onChange={(e) => setManagerNotes(e.target.value)}
                placeholder="Optional internal audit notes"
                style={{ width: '100%', padding: '0.45rem', borderRadius: '6px', border: '1px solid var(--border-default)' }}
              />
            </div>
            <div style={{ display: 'flex', gap: '0.5rem' }}>
              <Button type="submit" disabled={actionBusy}>
                {actionBusy ? 'Saving...' : `Confirm ${reviewDecision}`}
              </Button>
              <Button type="button" variant="secondary" onClick={() => setReviewTarget(null)}>Cancel</Button>
            </div>
          </form>
        </div>
      )}

      {/* Payment Verification Modal */}
      {payTarget && (
        <div style={{ padding: '1rem', borderRadius: '10px', border: '2px solid #16a34a', background: 'var(--bg-card)' }}>
          <h4 style={{ margin: '0 0 0.5rem' }}>
            Verify Extension Payment & Update Checkout: {payTarget.extension_reference}
          </h4>
          <p style={{ fontSize: '0.82rem', margin: '0 0 0.65rem' }}>
            Total Due: <strong>{formatNaira(payTarget.extension_total_amount)}</strong> • New Checkout: <strong>{String(payTarget.requested_check_out_date).slice(0, 10)}</strong>
          </p>
          <form onSubmit={handleConfirmPayment} style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center' }}>
            <input
              type="text"
              placeholder="Transaction / POS Reference (optional)"
              value={txRef}
              onChange={(e) => setTxRef(e.target.value)}
              style={{ flex: 1, minWidth: '200px', padding: '0.45rem', borderRadius: '6px', border: '1px solid var(--border-default)' }}
            />
            <Button type="submit" disabled={actionBusy}>
              {actionBusy ? 'Confirming...' : 'Verify Payment & Confirm Extension'}
            </Button>
            <Button type="button" variant="secondary" onClick={() => setPayTarget(null)}>Cancel</Button>
          </form>
        </div>
      )}
    </div>
  );
}
