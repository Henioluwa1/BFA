import React, { useState, useEffect } from 'react';
import Modal from '../ui/Modal';
import Button from '../ui/Button';
import Badge from '../ui/Badge';
import { housekeepingService } from '../../services/api';
import { useToast } from '../../context/ToastContext';
import MaterialAllocationPanel from '../inventory/MaterialAllocationPanel';

const SUPERVISOR_ROLES = ['SUPER_ADMIN', 'ADMIN', 'MANAGER', 'OPERATIONS_MANAGER'];

const STATUS_BADGE = {
  UNASSIGNED: 'warning',
  ASSIGNED: 'info',
  ACCEPTED: 'info',
  IN_PROGRESS: 'warning',
  AWAITING_INSPECTION: 'pending',
  INSPECTION_FAILED: 'danger',
  RECLEAN_REQUIRED: 'danger',
  MAINTENANCE_BLOCKED: 'danger',
  COMPLETED: 'success',
  CANCELLED: 'secondary',
};

export default function HousekeepingTaskDrawer({ isOpen, onClose, taskId, user, onUpdated }) {
  const { addToast } = useToast();
  const [task, setTask] = useState(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);

  // Supervisor assignment
  const [attendants, setAttendants] = useState([]);
  const [selectedStaffId, setSelectedStaffId] = useState('');
  const [assignPriority, setAssignPriority] = useState('');
  const [assignInstructions, setAssignInstructions] = useState('');

  // Attendant notes & defect
  const [attendantNotes, setAttendantNotes] = useState('');
  const [missingSupplies, setMissingSupplies] = useState('');
  const [accessIssue, setAccessIssue] = useState('');
  const [evidenceStage, setEvidenceStage] = useState('BEFORE');
  const [evidenceFile, setEvidenceFile] = useState(null);
  const [exemptionReason, setExemptionReason] = useState('');
  const [previewUrls, setPreviewUrls] = useState({});

  // Defect reporting
  const [showDefectForm, setShowDefectForm] = useState(false);
  const [defectTitle, setDefectTitle] = useState('');
  const [defectDesc, setDefectDesc] = useState('');
  const [defectCategory, setDefectCategory] = useState('PLUMBING');
  const [defectPriority, setDefectPriority] = useState('HIGH');
  const [defectBlocking, setDefectBlocking] = useState(false);

  // Inspection form
  const [inspectNotes, setInspectNotes] = useState('');
  const [overrideReason, setOverrideReason] = useState('');
  const [itemOutcomes, setItemOutcomes] = useState({});

  const role = String(user?.role || '').toUpperCase();
  const isSupervisor = SUPERVISOR_ROLES.includes(role);
  const isAssignedAttendant = task && Number(task.assigned_user_id) === Number(user?.id);

  const loadDetail = async () => {
    if (!taskId) return;
    setLoading(true);
    try {
      const res = await housekeepingService.getTaskDetail(taskId);
      const data = res.data;
      setTask(data);
      setAssignPriority(data.priority || 'NORMAL');
      setAttendantNotes(data.attendant_notes || '');
      setMissingSupplies(data.missing_supplies_note || '');
      setAccessIssue(data.access_issue_note || '');
      if (isSupervisor && data.property_id) {
        const attRes = await housekeepingService.getEligibleAttendants(data.property_id).catch(() => ({ data: [] }));
        setAttendants(attRes.data || []);
      }
    } catch (err) {
      addToast(err.message || 'Failed to load housekeeping task', 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (isOpen && taskId) {
      loadDetail();
    } else {
      setTask(null);
      setShowDefectForm(false);
    }
  }, [isOpen, taskId]);

  const runAction = async (fn, successMsg) => {
    setBusy(true);
    try {
      const res = await fn();
      if (res?.data) setTask(res.data);
      addToast(successMsg, 'success');
      onUpdated?.();
      await loadDetail();
    } catch (err) {
      addToast(err.message || 'Action failed', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleLoadEvidencePreview = async (evId) => {
    if (previewUrls[evId]) return;
    try {
      const blob = await housekeepingService.getEvidenceBlob(task.id, evId);
      const url = URL.createObjectURL(blob);
      setPreviewUrls((prev) => ({ ...prev, [evId]: url }));
    } catch {
      addToast('Unable to load private evidence preview', 'error');
    }
  };

  const handleUploadEvidence = async (e) => {
    e.preventDefault();
    if (!evidenceFile) return addToast('Please choose an image file (JPEG/PNG/WebP)', 'error');
    const fd = new FormData();
    fd.append('file', evidenceFile);
    fd.append('evidenceStage', evidenceStage);
    await runAction(() => housekeepingService.uploadEvidence(task.id, fd), `${evidenceStage} evidence uploaded`);
    setEvidenceFile(null);
  };

  const handleReportDefect = async (e) => {
    e.preventDefault();
    await runAction(
      () =>
        housekeepingService.reportDefect(task.id, {
          issueTitle: defectTitle,
          description: defectDesc,
          category: defectCategory,
          priority: defectPriority,
          blockingUnit: defectBlocking,
        }),
      'Maintenance defect reported and linked to unit'
    );
    setDefectTitle('');
    setDefectDesc('');
    setShowDefectForm(false);
  };

  const selectedCandidate = attendants.find((a) => String(a.userId) === String(selectedStaffId));

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      size="xl"
      title={task ? `${task.task_code} — Unit ${task.unit_number}` : 'Housekeeping Task Details'}
      subtitle={task ? `${task.property_name} • ${task.category.replace(/_/g, ' ')}` : 'Loading...'}
    >
      {loading && !task ? (
        <div style={{ padding: '2rem', textAlign: 'center', color: 'var(--text-secondary)' }}>Loading task details...</div>
      ) : !task ? (
        <div style={{ padding: '1.5rem', color: 'var(--text-secondary)' }}>Task not found.</div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
          {/* Status & Summary Header */}
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))',
              gap: '0.75rem',
              padding: '0.85rem',
              background: 'var(--bg-surface)',
              border: '1px solid var(--border-default)',
              borderRadius: 'var(--radius-md)',
            }}
          >
            <div>
              <div style={{ fontSize: '0.72rem', color: 'var(--text-secondary)', textTransform: 'uppercase' }}>Task Status</div>
              <div style={{ marginTop: '0.25rem', display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
                <Badge variant={STATUS_BADGE[task.status] || 'secondary'}>{task.status.replace(/_/g, ' ')}</Badge>
                {task.is_overdue && <Badge variant="danger">OVERDUE</Badge>}
                {task.reclean_count > 0 && <Badge variant="warning">Re-clean #{task.reclean_count}</Badge>}
              </div>
            </div>
            <div>
              <div style={{ fontSize: '0.72rem', color: 'var(--text-secondary)', textTransform: 'uppercase' }}>Unit Readiness</div>
              <div style={{ marginTop: '0.25rem', fontSize: '0.82rem', fontWeight: 600 }}>
                {task.apartment_status} • HK: {task.housekeeping_status} • Maint: {task.maintenance_status}
              </div>
            </div>
            <div>
              <div style={{ fontSize: '0.72rem', color: 'var(--text-secondary)', textTransform: 'uppercase' }}>Assigned Attendant</div>
              <div style={{ marginTop: '0.25rem', fontSize: '0.84rem', fontWeight: 600 }}>
                {task.assigned_staff_name ? `${task.assigned_staff_name} (${task.assigned_employee_code || 'EMP'})` : 'Unassigned'}
              </div>
            </div>
            <div>
              <div style={{ fontSize: '0.72rem', color: 'var(--text-secondary)', textTransform: 'uppercase' }}>Deadline / Linked Stay</div>
              <div style={{ marginTop: '0.25rem', fontSize: '0.8rem' }}>
                {task.expected_completion_at ? new Date(task.expected_completion_at).toLocaleString() : '—'}
                {task.reservation_code ? ` • #${task.reservation_code}` : ''}
              </div>
            </div>
          </div>

          {task.instructions && (
            <div style={{ padding: '0.75rem', background: 'var(--bg-card)', border: '1px solid var(--border-default)', borderRadius: 'var(--radius-sm)', fontSize: '0.85rem' }}>
              <strong>Instructions:</strong> {task.instructions}
            </div>
          )}

          {/* Linked Maintenance Work Order Banner */}
          {task.linked_maintenance_id && (
            <div style={{ padding: '0.75rem', background: 'rgba(239, 68, 68, 0.14)', border: '1px solid rgba(239, 68, 68, 0.35)', borderRadius: 'var(--radius-sm)', fontSize: '0.84rem' }}>
              🔧 <strong>Linked Maintenance Work Order:</strong> #{task.maintenance_issue_code} — {task.maintenance_issue_title} ({task.maintenance_request_status})
              {task.status === 'MAINTENANCE_BLOCKED' && (
                <div style={{ marginTop: '0.25rem', color: '#fca5a5' }}>
                  Unit readiness is blocked until maintenance resolves this work order and housekeeping completes inspection.
                </div>
              )}
            </div>
          )}

          {/* Supervisor Assignment Panel */}
          {isSupervisor && !['COMPLETED', 'CANCELLED'].includes(task.status) && (
            <div style={{ padding: '0.85rem', background: 'var(--bg-surface)', border: '1px solid var(--border-default)', borderRadius: 'var(--radius-md)' }}>
              <div style={{ fontSize: '0.82rem', fontWeight: 700, marginBottom: '0.5rem' }}>Assign / Reassign Eligible Attendant</div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '0.6rem', alignItems: 'end' }}>
                <div>
                  <label style={{ fontSize: '0.74rem' }}>Staff Member</label>
                  <select value={selectedStaffId} onChange={(e) => setSelectedStaffId(e.target.value)}>
                    <option value="">Select attendant...</option>
                    {attendants.map((a) => (
                      <option key={a.userId} value={a.userId}>
                        {a.name} ({a.employeeCode || 'No Emp'}) — {a.canAssign ? `${a.eligibilityStatus} • ${a.activeWorkload} active` : `⛔ ${a.eligibilityReason}`}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label style={{ fontSize: '0.74rem' }}>Priority</label>
                  <select value={assignPriority} onChange={(e) => setAssignPriority(e.target.value)}>
                    <option value="LOW">LOW</option>
                    <option value="NORMAL">NORMAL</option>
                    <option value="HIGH">HIGH</option>
                    <option value="URGENT">URGENT</option>
                  </select>
                </div>
                <div>
                  <Button
                    variant="primary"
                    size="small"
                    disabled={busy || !selectedStaffId || !selectedCandidate?.canAssign}
                    onClick={() =>
                      runAction(
                        () => housekeepingService.assignTask(task.id, { staffUserId: selectedStaffId, priority: assignPriority, instructions: assignInstructions || undefined }),
                        'Attendant assigned'
                      )
                    }
                  >
                    {task.assigned_user_id ? 'Reassign Task' : 'Assign Task'}
                  </Button>
                </div>
              </div>
              {selectedCandidate && !selectedCandidate.canAssign && (
                <div style={{ marginTop: '0.45rem', fontSize: '0.78rem', color: '#fca5a5' }}>
                  ⛔ Cannot assign {selectedCandidate.name}: {selectedCandidate.eligibilityReason}. Workforce schedule or on-duty attendance is required.
                </div>
              )}
            </div>
          )}

          {/* Attendant Primary Action Bar */}
          {(isAssignedAttendant || isSupervisor) && !['COMPLETED', 'CANCELLED'].includes(task.status) && (
            <div style={{ display: 'flex', gap: '0.6rem', flexWrap: 'wrap' }}>
              {isAssignedAttendant && task.status === 'ASSIGNED' && (
                <Button variant="primary" size="small" disabled={busy} onClick={() => runAction(() => housekeepingService.acceptTask(task.id), 'Task accepted')}>
                  ✓ Accept Task
                </Button>
              )}
              {['ASSIGNED', 'ACCEPTED', 'RECLEAN_REQUIRED', 'INSPECTION_FAILED'].includes(task.status) && (
                <Button variant="primary" size="small" disabled={busy} onClick={() => runAction(() => housekeepingService.startCleaning(task.id), 'Cleaning started')}>
                  🧹 {['RECLEAN_REQUIRED', 'INSPECTION_FAILED'].includes(task.status) ? 'Start Re-Clean' : 'Start Cleaning'}
                </Button>
              )}
              {task.status === 'IN_PROGRESS' && (
                <Button
                  variant="primary"
                  size="small"
                  disabled={busy}
                  onClick={() => runAction(() => housekeepingService.submitForInspection(task.id, attendantNotes), 'Submitted for supervisor inspection')}
                >
                  📋 Submit for Inspection
                </Button>
              )}
              <Button variant="outline" size="small" disabled={busy} onClick={() => setShowDefectForm((s) => !s)}>
                🔧 {showDefectForm ? 'Hide Defect Form' : 'Report Maintenance Defect'}
              </Button>
            </div>
          )}

          {/* Report Maintenance Defect Form */}
          {showDefectForm && (
            <form onSubmit={handleReportDefect} style={{ padding: '0.85rem', background: 'rgba(239, 68, 68, 0.08)', border: '1px solid rgba(239, 68, 68, 0.3)', borderRadius: 'var(--radius-md)', display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
              <div style={{ fontWeight: 700, fontSize: '0.84rem' }}>Create Linked Maintenance Work Order</div>
              <input placeholder="Defect title (e.g. Leaking bathroom tap)" value={defectTitle} onChange={(e) => setDefectTitle(e.target.value)} required />
              <textarea rows={2} placeholder="Detailed defect description..." value={defectDesc} onChange={(e) => setDefectDesc(e.target.value)} />
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '0.5rem' }}>
                <select value={defectCategory} onChange={(e) => setDefectCategory(e.target.value)}>
                  <option value="PLUMBING">PLUMBING</option>
                  <option value="ELECTRICAL">ELECTRICAL</option>
                  <option value="HVAC">HVAC</option>
                  <option value="APPLIANCE">APPLIANCE</option>
                  <option value="FURNITURE">FURNITURE</option>
                  <option value="GENERAL">GENERAL</option>
                </select>
                <select value={defectPriority} onChange={(e) => setDefectPriority(e.target.value)}>
                  <option value="LOW">LOW</option>
                  <option value="MEDIUM">MEDIUM</option>
                  <option value="HIGH">HIGH</option>
                  <option value="CRITICAL">CRITICAL</option>
                </select>
              </div>
              <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontSize: '0.82rem' }}>
                <input type="checkbox" checked={defectBlocking} onChange={(e) => setDefectBlocking(e.target.checked)} />
                <span>Unit is unsafe/unsuitable for occupancy (Block unit availability)</span>
              </label>
              <div>
                <Button type="submit" variant="primary" size="small" disabled={busy}>Submit Maintenance Defect</Button>
              </div>
            </form>
          )}

          {/* 11-Area Cleaning Checklist */}
          <div style={{ padding: '0.85rem', background: 'var(--bg-surface)', border: '1px solid var(--border-default)', borderRadius: 'var(--radius-md)' }}>
            <div style={{ fontSize: '0.84rem', fontWeight: 700, marginBottom: '0.5rem' }}>
              Cleaning Checklist ({(task.checklist || []).filter((i) => i.is_completed).length}/{(task.checklist || []).length})
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.45rem' }}>
              {(task.checklist || []).map((item) => (
                <div key={item.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', padding: '0.4rem 0.5rem', background: 'var(--bg-card)', borderRadius: 'var(--radius-sm)', flexWrap: 'wrap' }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontSize: '0.82rem', flex: 1, cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={Boolean(item.is_completed)}
                      disabled={busy || !['IN_PROGRESS', 'RECLEAN_REQUIRED', 'INSPECTION_FAILED'].includes(task.status)}
                      onChange={(e) => runAction(() => housekeepingService.updateChecklistItem(task.id, item.id, e.target.checked), 'Checklist updated')}
                    />
                    <span>
                      <strong>{item.area_label}:</strong> {item.item_label}
                    </span>
                  </label>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                    {item.inspection_status !== 'PENDING' && (
                      <Badge variant={item.inspection_status === 'PASSED' ? 'success' : 'danger'}>{item.inspection_status}</Badge>
                    )}
                    {isSupervisor && task.status === 'AWAITING_INSPECTION' && (
                      <select
                        style={{ width: 'auto', minHeight: 30, padding: '0.2rem 0.4rem', fontSize: '0.75rem' }}
                        value={itemOutcomes[item.id] || 'PASSED'}
                        onChange={(e) => setItemOutcomes((p) => ({ ...p, [item.id]: e.target.value }))}
                      >
                        <option value="PASSED">PASS</option>
                        <option value="FAILED">FAIL</option>
                      </select>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Notes, Missing Supplies & Access Issues */}
          <div style={{ padding: '0.85rem', background: 'var(--bg-surface)', border: '1px solid var(--border-default)', borderRadius: 'var(--radius-md)', display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
            <div style={{ fontSize: '0.82rem', fontWeight: 700 }}>Attendant Notes, Supplies & Access</div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '0.5rem' }}>
              <input placeholder="Cleaning notes..." value={attendantNotes} onChange={(e) => setAttendantNotes(e.target.value)} />
              <input placeholder="Missing supplies (e.g. towels, soap)..." value={missingSupplies} onChange={(e) => setMissingSupplies(e.target.value)} />
              <input placeholder="Access problem (if any)..." value={accessIssue} onChange={(e) => setAccessIssue(e.target.value)} />
            </div>
            <div>
              <Button
                variant="outline"
                size="small"
                disabled={busy}
                onClick={() =>
                  runAction(
                    () => housekeepingService.recordProgress(task.id, { attendantNotes, missingSuppliesNote: missingSupplies, accessIssueNote: accessIssue }),
                    'Progress & notes saved'
                  )
                }
              >
                Save Notes & Issues
              </Button>
            </div>
          </div>

          {/* Private Evidence & Exemptions */}
          <div style={{ padding: '0.85rem', background: 'var(--bg-surface)', border: '1px solid var(--border-default)', borderRadius: 'var(--radius-md)', display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
            <div style={{ fontSize: '0.82rem', fontWeight: 700 }}>Before / After Evidence ({(task.evidence || []).length})</div>
            {(task.evidence || []).length > 0 && (
              <div style={{ display: 'flex', gap: '0.6rem', flexWrap: 'wrap' }}>
                {task.evidence.map((ev) => (
                  <div key={ev.id} style={{ padding: '0.45rem', background: 'var(--bg-card)', borderRadius: 'var(--radius-sm)', fontSize: '0.76rem' }}>
                    <div><Badge variant="info">{ev.evidence_stage}</Badge> {ev.original_filename}</div>
                    {previewUrls[ev.id] ? (
                      <img src={previewUrls[ev.id]} alt={ev.original_filename} style={{ marginTop: '0.35rem', maxWidth: 160, maxHeight: 110, borderRadius: 4, display: 'block' }} />
                    ) : (
                      <button type="button" onClick={() => handleLoadEvidencePreview(ev.id)} style={{ marginTop: '0.3rem', fontSize: '0.74rem', color: 'var(--brand-accent)', background: 'none', border: 'none', cursor: 'pointer', padding: 0 }}>
                        👁 Preview Secure Photo
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
            <form onSubmit={handleUploadEvidence} style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center' }}>
              <select style={{ width: 'auto' }} value={evidenceStage} onChange={(e) => setEvidenceStage(e.target.value)}>
                <option value="BEFORE">BEFORE</option>
                <option value="AFTER">AFTER</option>
                <option value="DEFECT">DEFECT</option>
                <option value="INSPECTION">INSPECTION</option>
              </select>
              <input type="file" accept="image/jpeg,image/png,image/webp" onChange={(e) => setEvidenceFile(e.target.files?.[0] || null)} style={{ width: 'auto' }} />
              <Button type="submit" variant="outline" size="small" disabled={busy}>Upload Photo</Button>
            </form>

            {/* Evidence Exemption */}
            <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center', marginTop: '0.25rem' }}>
              <input style={{ flex: 1, minWidth: 200 }} placeholder="Reason if evidence unavailable (requests exemption)..." value={exemptionReason} onChange={(e) => setExemptionReason(e.target.value)} />
              <Button variant="outline" size="small" disabled={busy || exemptionReason.trim().length < 5} onClick={() => runAction(() => housekeepingService.submitEvidenceExemption(task.id, exemptionReason), 'Exemption requested')}>
                Request Exemption
              </Button>
            </div>
            {(task.exemptions || []).map((ex) => (
              <div key={ex.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', padding: '0.45rem', background: 'var(--bg-card)', borderRadius: 'var(--radius-sm)', fontSize: '0.78rem', flexWrap: 'wrap' }}>
                <span>Exemption by {ex.requested_by_name}: &ldquo;{ex.reason}&rdquo; — <Badge variant={ex.status === 'APPROVED' ? 'success' : ex.status === 'REJECTED' ? 'danger' : 'warning'}>{ex.status}</Badge></span>
                {isSupervisor && ex.status === 'PENDING' && Number(ex.requested_by_id) !== Number(user?.id) && (
                  <div style={{ display: 'flex', gap: '0.4rem' }}>
                    <Button size="small" variant="primary" disabled={busy} onClick={() => runAction(() => housekeepingService.reviewEvidenceExemption(task.id, ex.id, { decision: 'APPROVED' }), 'Exemption approved')}>Approve</Button>
                    <Button size="small" variant="outline" disabled={busy} onClick={() => runAction(() => housekeepingService.reviewEvidenceExemption(task.id, ex.id, { decision: 'REJECTED' }), 'Exemption rejected')}>Reject</Button>
                  </div>
                )}
              </div>
            ))}
          </div>

          {/* Supervisor Inspection Decision */}
          {isSupervisor && task.status === 'AWAITING_INSPECTION' && (
            <div style={{ padding: '0.9rem', background: 'rgba(16, 185, 129, 0.08)', border: '1px solid rgba(16, 185, 129, 0.35)', borderRadius: 'var(--radius-md)', display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
              <div style={{ fontSize: '0.86rem', fontWeight: 700 }}>Supervisor Quality Control Inspection</div>
              <textarea rows={2} placeholder="Inspection comments / re-clean feedback..." value={inspectNotes} onChange={(e) => setInspectNotes(e.target.value)} />
              {Number(task.assigned_user_id) === Number(user?.id) && (
                <input placeholder="Separation-of-duties override reason (required when inspecting own task)..." value={overrideReason} onChange={(e) => setOverrideReason(e.target.value)} />
              )}
              <div style={{ display: 'flex', gap: '0.6rem', flexWrap: 'wrap' }}>
                <Button
                  variant="primary"
                  size="small"
                  disabled={busy}
                  onClick={() =>
                    runAction(
                      () =>
                        housekeepingService.inspectTask(task.id, {
                          outcome: 'PASSED',
                          notes: inspectNotes,
                          overrideSeparationReason: overrideReason || undefined,
                          itemResults: Object.entries(itemOutcomes).map(([id, inspectionStatus]) => ({ id: Number(id), inspectionStatus })),
                        }),
                      'Inspection passed'
                    )
                  }
                >
                  ✓ Pass Inspection &amp; Release Unit
                </Button>
                <Button
                  variant="outline"
                  size="small"
                  disabled={busy}
                  onClick={() =>
                    runAction(
                      () =>
                        housekeepingService.inspectTask(task.id, {
                          outcome: 'FAILED',
                          notes: inspectNotes || 'Failed inspection; re-clean required.',
                          overrideSeparationReason: overrideReason || undefined,
                          itemResults: Object.entries(itemOutcomes).map(([id, inspectionStatus]) => ({ id: Number(id), inspectionStatus })),
                        }),
                      'Inspection failed — returned for re-clean'
                    )
                  }
                >
                  ✕ Fail Inspection (Return for Re-Clean)
                </Button>
              </div>
            </div>
          )}

          {/* Cleaning Supplies & Linen (Stage 2.7 Integration) */}
          <MaterialAllocationPanel sourceModule="HOUSEKEEPING" housekeepingTaskId={task.id} user={user} />

          {/* Activity Timeline */}
          <div style={{ padding: '0.85rem', background: 'var(--bg-surface)', border: '1px solid var(--border-default)', borderRadius: 'var(--radius-md)' }}>
            <div style={{ fontSize: '0.82rem', fontWeight: 700, marginBottom: '0.45rem' }}>Turnover &amp; Inspection Timeline</div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem', maxHeight: 200, overflowY: 'auto' }}>
              {(task.events || []).map((ev) => (
                <div key={ev.id} style={{ fontSize: '0.77rem', padding: '0.35rem 0.5rem', background: 'var(--bg-card)', borderRadius: 'var(--radius-sm)' }}>
                  <span style={{ color: 'var(--text-muted)' }}>{new Date(ev.created_at).toLocaleString()}</span> — <strong>{ev.actor_name || ev.actor_role || 'System'}:</strong> {ev.summary}
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </Modal>
  );
}
