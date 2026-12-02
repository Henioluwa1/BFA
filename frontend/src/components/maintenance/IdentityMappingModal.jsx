import React, { useEffect, useState } from 'react';
import { maintenanceService } from '../../services/api';
import { useToast } from '../../context/ToastContext';

export default function IdentityMappingModal({ onClose, onSuccess }) {
  const { addToast } = useToast();
  const [loading, setLoading] = useState(true);
  const [data, setData] = useState({
    unlinkedUsers: [],
    unlinkedEmployees: [],
    candidatePairs: [],
    confirmedMappings: [],
  });
  const [manualUserId, setManualUserId] = useState('');
  const [manualEmployeeId, setManualEmployeeId] = useState('');
  const [notes, setNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const load = async () => {
    setLoading(true);
    try {
      const res = await maintenanceService.getIdentityCandidates();
      setData(res?.data?.data || res?.data || { unlinkedUsers: [], unlinkedEmployees: [], candidatePairs: [], confirmedMappings: [] });
    } catch (err) {
      addToast(err?.response?.data?.error?.message || err.message || 'Failed to load identity candidates', 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  const handleConfirm = async (userId, employeeId, matchNotes) => {
    setSubmitting(true);
    try {
      await maintenanceService.confirmIdentityMapping({
        userId: Number(userId),
        employeeId: Number(employeeId),
        notes: matchNotes || notes.trim() || undefined,
      });
      addToast('Technician user-to-employee association confirmed.', 'success');
      setManualUserId('');
      setManualEmployeeId('');
      setNotes('');
      await load();
      onSuccess?.();
    } catch (err) {
      addToast(err?.response?.data?.error?.message || err.message || 'Confirmation failed', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleUnlink = async (employeeId) => {
    setSubmitting(true);
    try {
      await maintenanceService.unlinkIdentityMapping({ employeeId, notes: 'Admin unlinked mapping' });
      addToast('Mapping unlinked.', 'success');
      await load();
      onSuccess?.();
    } catch (err) {
      addToast(err?.response?.data?.error?.message || err.message || 'Unlink failed', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div style={{ position: 'fixed', inset: 0, background: 'rgba(2,6,23,0.75)', backdropFilter: 'blur(6px)', zIndex: 10050, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '1rem' }} role="dialog" aria-label="Technician Identity Mapping">
      <div style={{ width: '100%', maxWidth: 740, maxHeight: '86vh', overflowY: 'auto', background: 'var(--bg-surface, #0f172a)', border: '1px solid var(--border-default, rgba(148,163,184,0.3))', borderRadius: 16, padding: '1.25rem', color: 'var(--text-primary, #f8fafc)' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem' }}>
          <div>
            <h3 style={{ margin: 0, fontSize: '1.15rem' }}>Technician Identity Mapping Review</h3>
            <p style={{ margin: '0.25rem 0 0', fontSize: '0.82rem', color: 'var(--text-secondary, #94a3b8)' }}>
              Explicitly confirm user-to-employee associations. Corporate email matches are candidate signals only.
            </p>
          </div>
          <button type="button" onClick={onClose} style={{ background: 'transparent', border: '1px solid rgba(148,163,184,0.3)', borderRadius: 8, color: 'inherit', padding: '0.35rem 0.65rem', cursor: 'pointer' }}>✕</button>
        </div>

        {loading ? (
          <p>Loading identity records...</p>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
            <div>
              <h4 style={{ margin: '0 0 0.5rem', fontSize: '0.9rem', color: '#fde68a' }}>
                Corporate Email Candidate Matches ({data.candidatePairs.length})
              </h4>
              {data.candidatePairs.length === 0 ? (
                <div style={{ fontSize: '0.82rem', color: '#94a3b8', padding: '0.6rem', borderRadius: 8, background: 'rgba(15,23,42,0.5)' }}>
                  No unlinked email candidate pairs discovered.
                </div>
              ) : (
                data.candidatePairs.map((pair) => (
                  <div key={`${pair.user.id}-${pair.employee.id}`} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap', padding: '0.7rem', borderRadius: 10, background: 'rgba(245,158,11,0.12)', border: '1px solid rgba(251,191,36,0.35)', marginBottom: '0.5rem' }}>
                    <div style={{ fontSize: '0.82rem' }}>
                      <strong>User #{pair.user.id}:</strong> {pair.user.name} ({pair.user.email})<br />
                      <strong>Employee #{pair.employee.id}:</strong> {pair.employee.full_name} ({pair.employee.employee_code} • {pair.employee.employment_status})
                    </div>
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => handleConfirm(pair.user.id, pair.employee.id, 'Confirmed email candidate match')}
                      style={{ padding: '0.45rem 0.85rem', borderRadius: 8, border: 'none', background: '#16a34a', color: '#fff', fontWeight: 700, cursor: 'pointer' }}
                    >
                      Confirm Link
                    </button>
                  </div>
                ))
              )}
            </div>

            <div style={{ padding: '0.85rem', borderRadius: 10, background: 'rgba(30,41,59,0.55)', border: '1px solid rgba(148,163,184,0.22)' }}>
              <h4 style={{ margin: '0 0 0.6rem', fontSize: '0.9rem' }}>Manual Admin Association</h4>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '0.6rem' }}>
                <select value={manualUserId} onChange={(e) => setManualUserId(e.target.value)} style={{ padding: '0.5rem', borderRadius: 8, background: '#0f172a', color: '#f8fafc', border: '1px solid rgba(148,163,184,0.3)' }}>
                  <option value="">Select Unlinked User...</option>
                  {data.unlinkedUsers.map((u) => (
                    <option key={u.id} value={u.id}>#{u.id} {u.name} ({u.role})</option>
                  ))}
                </select>
                <select value={manualEmployeeId} onChange={(e) => setManualEmployeeId(e.target.value)} style={{ padding: '0.5rem', borderRadius: 8, background: '#0f172a', color: '#f8fafc', border: '1px solid rgba(148,163,184,0.3)' }}>
                  <option value="">Select Unlinked Employee...</option>
                  {data.unlinkedEmployees.map((emp) => (
                    <option key={emp.id} value={emp.id}>#{emp.id} {emp.full_name} ({emp.employee_code})</option>
                  ))}
                </select>
                <input
                  type="text"
                  placeholder="Verification note..."
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  style={{ padding: '0.5rem', borderRadius: 8, background: '#0f172a', color: '#f8fafc', border: '1px solid rgba(148,163,184,0.3)' }}
                />
              </div>
              <div style={{ marginTop: '0.65rem', display: 'flex', justifyContent: 'flex-end' }}>
                <button
                  type="button"
                  disabled={submitting || !manualUserId || !manualEmployeeId}
                  onClick={() => handleConfirm(manualUserId, manualEmployeeId)}
                  style={{ padding: '0.45rem 0.9rem', borderRadius: 8, border: 'none', background: '#b99a70', color: '#0f172a', fontWeight: 700, cursor: 'pointer' }}
                >
                  Confirm Manual Mapping
                </button>
              </div>
            </div>

            <div>
              <h4 style={{ margin: '0 0 0.5rem', fontSize: '0.9rem' }}>Confirmed Associations ({data.confirmedMappings.length})</h4>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
                {data.confirmedMappings.map((m) => (
                  <div key={m.employee_id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap', padding: '0.55rem 0.75rem', borderRadius: 8, background: 'rgba(15,23,42,0.65)', border: '1px solid rgba(148,163,184,0.18)', fontSize: '0.8rem' }}>
                    <span>
                      <strong>User #{m.user_id}</strong> {m.user_name} ↔ <strong>{m.employee_code}</strong> ({m.full_name} • {m.employment_status})
                    </span>
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => handleUnlink(m.employee_id)}
                      style={{ padding: '0.28rem 0.6rem', borderRadius: 6, border: '1px solid rgba(248,113,113,0.4)', background: 'rgba(220,38,38,0.15)', color: '#fca5a5', fontSize: '0.74rem', cursor: 'pointer' }}
                    >
                      Unlink
                    </button>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
