import React, { useEffect, useMemo, useState } from 'react';
import { ownerOperationsService, propertyService } from '../../services/api';
import './OwnerStaffOperationsPage.css';

export default function OwnerStaffOperationsPage() {
  const [activeTab, setActiveTab] = useState('DIRECTORY'); // DIRECTORY | ASSIGN | HISTORY
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const [dashboard, setDashboard] = useState(null);
  const [properties, setProperties] = useState([]);
  const [history, setHistory] = useState([]);

  // Directory filters
  const [search, setSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState('ALL');
  const [statusFilter, setStatusFilter] = useState('ALL');

  // Create Staff Form (strictly ADMIN or MANAGER)
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [createForm, setCreateForm] = useState({
    name: '',
    email: '',
    phone: '',
    password: '',
    role: 'MANAGER',
    status: 'ACTIVE',
    propertyId: '',
    initialOperationKeys: [],
  });
  const [creating, setCreating] = useState(false);

  // Edit Staff inline modal
  const [editingStaff, setEditingStaff] = useState(null);
  const [editSaving, setEditSaving] = useState(false);

  // Assignment Centre
  const [selectedStaffId, setSelectedStaffId] = useState('');
  const [selectedKeys, setSelectedKeys] = useState([]);
  const [assignReason, setAssignReason] = useState('');
  const [assignBusy, setAssignBusy] = useState(false);
  const [assignAllPreview, setAssignAllPreview] = useState(null);

  // History filters
  const [historyOpFilter, setHistoryOpFilter] = useState('');
  const [historyUserFilter, setHistoryUserFilter] = useState('');

  const loadAll = async () => {
    setLoading(true);
    setError('');
    try {
      const [dashRes, histRes, propRes] = await Promise.all([
        ownerOperationsService.getDashboard(),
        ownerOperationsService.getHistory({ limit: 150 }),
        propertyService.getAll().catch(() => ({ data: { data: [] } })),
      ]);
      const dash = dashRes?.data?.data || dashRes?.data;
      setDashboard(dash);
      setHistory(histRes?.data?.data || histRes?.data || []);
      const propList = propRes?.data?.data?.items || propRes?.data?.data || propRes?.data || [];
      setProperties(Array.isArray(propList) ? propList : []);

      const staffList = dash?.staffDistribution || [];
      if (!selectedStaffId && staffList.length > 0) {
        const firstActive = staffList.find((s) => s.status === 'ACTIVE') || staffList[0];
        setSelectedStaffId(String(firstActive.id));
      }
    } catch (err) {
      setError(err?.response?.data?.error?.message || err?.response?.data?.message || 'Unable to load Staff & Operations Management.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadAll();
  }, []);

  const staffList = dashboard?.staffDistribution || [];
  const operations = dashboard?.operations || [];
  const metrics = dashboard?.metrics || {};

  const filteredStaff = useMemo(() => {
    return staffList.filter((s) => {
      if (roleFilter === 'ADMIN' && s.roleLabel !== 'ADMIN') return false;
      if (roleFilter === 'MANAGER' && s.roleLabel !== 'MANAGER') return false;
      if (statusFilter !== 'ALL' && s.status !== statusFilter) return false;
      if (search.trim()) {
        const q = search.trim().toLowerCase();
        if (!s.name.toLowerCase().includes(q) && !s.email.toLowerCase().includes(q)) return false;
      }
      return true;
    });
  }, [staffList, roleFilter, statusFilter, search]);

  const selectedStaff = useMemo(
    () => staffList.find((s) => String(s.id) === String(selectedStaffId)) || null,
    [staffList, selectedStaffId]
  );

  const groupedOperations = useMemo(() => {
    const groups = new Map();
    for (const op of operations) {
      if (!groups.has(op.category)) groups.set(op.category, []);
      groups.get(op.category).push(op);
    }
    return Array.from(groups.entries());
  }, [operations]);

  const isRoleEligible = (role, op) => {
    if (!op.isDelegable) return false;
    const upper = String(role || '').toUpperCase();
    return op.allowedRoles.includes(upper);
  };

  const handleCreateSubmit = async (e) => {
    e.preventDefault();
    setError('');
    setNotice('');
    setCreating(true);
    try {
      const payload = {
        name: createForm.name,
        email: createForm.email,
        phone: createForm.phone || null,
        password: createForm.password,
        role: createForm.role, // strictly ADMIN or MANAGER
        status: createForm.status,
        propertyId: createForm.propertyId ? Number(createForm.propertyId) : null,
        initialOperationKeys: createForm.initialOperationKeys,
      };
      const res = await ownerOperationsService.createStaff(payload);
      const created = res?.data?.data || res?.data;
      setNotice(`Created ${created?.roleLabel || createForm.role} account for ${created?.name || createForm.name}.`);
      setCreateForm({
        name: '',
        email: '',
        phone: '',
        password: '',
        role: 'MANAGER',
        status: 'ACTIVE',
        propertyId: '',
        initialOperationKeys: [],
      });
      setShowCreateForm(false);
      await loadAll();
    } catch (err) {
      setError(err?.response?.data?.error?.message || err?.response?.data?.message || 'Failed to create staff account.');
    } finally {
      setCreating(false);
    }
  };

  const handleToggleStatus = async (staff) => {
    setError('');
    setNotice('');
    const nextStatus = staff.status === 'ACTIVE' ? 'INACTIVE' : 'ACTIVE';
    try {
      await ownerOperationsService.updateStaff(staff.id, {
        status: nextStatus,
        reason: `Owner ${nextStatus === 'ACTIVE' ? 'activated' : 'deactivated'} account`,
      });
      setNotice(`${staff.name} is now ${nextStatus}.`);
      await loadAll();
    } catch (err) {
      setError(err?.response?.data?.error?.message || err?.response?.data?.message || 'Failed to update status.');
    }
  };

  const handleSaveEdit = async (e) => {
    e.preventDefault();
    if (!editingStaff) return;
    setEditSaving(true);
    setError('');
    setNotice('');
    try {
      await ownerOperationsService.updateStaff(editingStaff.id, {
        name: editingStaff.name,
        phone: editingStaff.phone,
        propertyId: editingStaff.propertyId || null,
      });
      setNotice(`Updated details for ${editingStaff.name}.`);
      setEditingStaff(null);
      await loadAll();
    } catch (err) {
      setError(err?.response?.data?.error?.message || err?.response?.data?.message || 'Failed to update staff.');
    } finally {
      setEditSaving(false);
    }
  };

  const handleOpenAssignAll = async () => {
    if (!selectedStaff) return;
    setError('');
    try {
      const res = await ownerOperationsService.previewAssignAll(selectedStaff.id);
      setAssignAllPreview(res?.data?.data || res?.data);
    } catch (err) {
      setError(err?.response?.data?.error?.message || err?.response?.data?.message || 'Unable to preview ASSIGN ALL.');
    }
  };

  const handleConfirmAssignAll = async () => {
    if (!selectedStaff) return;
    setAssignBusy(true);
    setError('');
    setNotice('');
    try {
      const res = await ownerOperationsService.assignAll(selectedStaff.id, {
        reason: assignReason || `ASSIGN ALL by Owner to ${selectedStaff.name}`,
      });
      const d = res?.data?.data || res?.data;
      setNotice(`ASSIGN ALL complete: ${d?.changedCount || 0} operation(s) assigned/transferred to ${selectedStaff.name}.`);
      setAssignAllPreview(null);
      setSelectedKeys([]);
      await loadAll();
    } catch (err) {
      setError(err?.response?.data?.error?.message || err?.response?.data?.message || 'ASSIGN ALL failed.');
    } finally {
      setAssignBusy(false);
    }
  };

  const handleAssignSelected = async (keysToAssign, method = 'SELECTIVE') => {
    if (!selectedStaff || !keysToAssign.length) return;
    setAssignBusy(true);
    setError('');
    setNotice('');
    try {
      const res = await ownerOperationsService.assignOperations({
        userId: selectedStaff.id,
        operationKeys: keysToAssign,
        method,
        reason: assignReason || undefined,
      });
      const d = res?.data?.data || res?.data;
      setNotice(`Updated ${d?.changedCount || 0} operational assignment(s) for ${selectedStaff.name}.`);
      setSelectedKeys([]);
      await loadAll();
    } catch (err) {
      setError(err?.response?.data?.error?.message || err?.response?.data?.message || 'Assignment failed.');
    } finally {
      setAssignBusy(false);
    }
  };

  const handleUnassign = async (opKey) => {
    setAssignBusy(true);
    setError('');
    setNotice('');
    try {
      await ownerOperationsService.unassignOperation(opKey, { reason: assignReason || 'Removed by Owner' });
      setNotice('Operation returned to Unassigned state.');
      await loadAll();
    } catch (err) {
      setError(err?.response?.data?.error?.message || err?.response?.data?.message || 'Unassign failed.');
    } finally {
      setAssignBusy(false);
    }
  };

  const filteredHistory = useMemo(() => {
    return (history || []).filter((h) => {
      if (historyOpFilter && h.operation_key !== historyOpFilter) return false;
      if (historyUserFilter && String(h.previous_user_id) !== historyUserFilter && String(h.new_user_id) !== historyUserFilter) {
        return false;
      }
      return true;
    });
  }, [history, historyOpFilter, historyUserFilter]);

  return (
    <div className="bfa-oso-page">
      <div className="bfa-oso-header">
        <div>
          <h1 className="bfa-oso-title">Staff &amp; Operations Management</h1>
          <p className="bfa-oso-subtitle">
            Owner-exclusive Admin &amp; Manager provisioning, operational responsibility delegation, and audit governance.
          </p>
        </div>
        <span className="bfa-oso-owner-pill">Owner Sovereign Governance</span>
      </div>

      {error && <div className="bfa-oso-alert error" role="alert">{error}</div>}
      {notice && <div className="bfa-oso-alert success" role="status">{notice}</div>}

      {/* Responsibility Dashboard Summary */}
      <div className="bfa-oso-kpi-grid">
        <div className="bfa-oso-kpi-card">
          <div className="bfa-oso-kpi-label">Total Admins</div>
          <div className="bfa-oso-kpi-val">{metrics.totalAdmins ?? 0}</div>
        </div>
        <div className="bfa-oso-kpi-card">
          <div className="bfa-oso-kpi-label">Total Managers</div>
          <div className="bfa-oso-kpi-val">{metrics.totalManagers ?? 0}</div>
        </div>
        <div className="bfa-oso-kpi-card">
          <div className="bfa-oso-kpi-label">Active / Inactive</div>
          <div className="bfa-oso-kpi-val">
            {metrics.activeStaff ?? 0} <span style={{ fontSize: '0.95rem', color: '#94a3b8' }}>/ {metrics.inactiveStaff ?? 0}</span>
          </div>
        </div>
        <div className="bfa-oso-kpi-card">
          <div className="bfa-oso-kpi-label">Employee Records</div>
          <div className="bfa-oso-kpi-val">
            {metrics.registeredEmployeeRecords ?? 0} <span style={{ fontSize: '0.95rem', color: '#94a3b8' }}>/ {metrics.totalInternalEmployeeAccounts ?? 0}</span>
          </div>
          <div className="bfa-oso-kpi-sub">registered / internal accounts</div>
        </div>
        <div className={`bfa-oso-kpi-card ${(metrics.awaitingOnboarding || 0) > 0 ? 'warn' : ''}`}>
          <div className="bfa-oso-kpi-label">Onboarding Status</div>
          <div className="bfa-oso-kpi-val">{metrics.awaitingOnboarding ?? 0}</div>
          <div className="bfa-oso-kpi-sub">awaiting completion</div>
        </div>
        <div className="bfa-oso-kpi-card">
          <div className="bfa-oso-kpi-label">Delegable Operations</div>
          <div className="bfa-oso-kpi-val">{metrics.totalDelegableOperations ?? 0}</div>
          <div className="bfa-oso-kpi-sub">{metrics.assignedOperationsCount ?? 0} assigned</div>
        </div>
        <div className={`bfa-oso-kpi-card ${(metrics.unassignedOperationsCount || 0) > 0 ? 'warn' : ''}`}>
          <div className="bfa-oso-kpi-label">Unassigned Operations</div>
          <div className="bfa-oso-kpi-val">{metrics.unassignedOperationsCount ?? 0}</div>
          <div className="bfa-oso-kpi-sub">
            {(metrics.unassignedOperationsCount || 0) > 0 ? 'Requires delegation' : 'All operations covered'}
          </div>
        </div>
        <div className="bfa-oso-kpi-card">
          <div className="bfa-oso-kpi-label">Highest Assignment Load</div>
          <div className="bfa-oso-kpi-val" style={{ fontSize: '1.1rem' }}>
            {metrics.topAssignee ? metrics.topAssignee.name : '—'}
          </div>
          <div className="bfa-oso-kpi-sub">
            {metrics.topAssignee ? `${metrics.topAssignee.assignedOperationsCount} operations (${metrics.topAssignee.roleLabel})` : 'No assignments yet'}
          </div>
        </div>
      </div>

      {/* Navigation Tabs */}
      <div className="bfa-oso-tabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'DIRECTORY'}
          className={`bfa-oso-tab ${activeTab === 'DIRECTORY' ? 'active' : ''}`}
          onClick={() => setActiveTab('DIRECTORY')}
        >
          Staff Directory &amp; Creation
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'ASSIGN'}
          className={`bfa-oso-tab ${activeTab === 'ASSIGN' ? 'active' : ''}`}
          onClick={() => setActiveTab('ASSIGN')}
        >
          Operations Assignment Centre
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'HISTORY'}
          className={`bfa-oso-tab ${activeTab === 'HISTORY' ? 'active' : ''}`}
          onClick={() => setActiveTab('HISTORY')}
        >
          Assignment Audit History ({history.length})
        </button>
      </div>

      {loading ? (
        <div className="bfa-oso-panel">Loading Staff &amp; Operations Management...</div>
      ) : activeTab === 'DIRECTORY' ? (
        <>
          <div className="bfa-oso-panel">
            <div className="bfa-oso-panel-head">
              <h2 className="bfa-oso-panel-title">Admin &amp; Manager Directory</h2>
              <button
                type="button"
                className="bfa-oso-btn bfa-oso-btn-primary"
                onClick={() => setShowCreateForm((v) => !v)}
              >
                {showCreateForm ? 'Close Creation Form' : '+ Create Admin / Manager'}
              </button>
            </div>

            {showCreateForm && (
              <form onSubmit={handleCreateSubmit} style={{ marginBottom: '1.25rem', padding: '1rem', borderRadius: 12, background: 'rgba(30,41,59,0.75)', border: '1px solid rgba(185,154,112,0.35)' }}>
                <h3 style={{ margin: '0 0 0.85rem', fontSize: '1rem', color: '#f3d5a5' }}>
                  Create New Staff Account (Admin or Manager Only)
                </h3>
                <div className="bfa-oso-form-grid">
                  <div className="bfa-oso-field">
                    <label htmlFor="oso-create-name">Full Name *</label>
                    <input
                      id="oso-create-name"
                      className="bfa-oso-input"
                      value={createForm.name}
                      onChange={(e) => setCreateForm((p) => ({ ...p, name: e.target.value }))}
                      placeholder="e.g. Amina Bello"
                      required
                    />
                  </div>
                  <div className="bfa-oso-field">
                    <label htmlFor="oso-create-email">Email Address *</label>
                    <input
                      id="oso-create-email"
                      type="email"
                      className="bfa-oso-input"
                      value={createForm.email}
                      onChange={(e) => setCreateForm((p) => ({ ...p, email: e.target.value }))}
                      placeholder="e.g. amina.manager@bfa.com"
                      required
                    />
                  </div>
                  <div className="bfa-oso-field">
                    <label htmlFor="oso-create-phone">Phone Number</label>
                    <input
                      id="oso-create-phone"
                      className="bfa-oso-input"
                      value={createForm.phone}
                      onChange={(e) => setCreateForm((p) => ({ ...p, phone: e.target.value }))}
                      placeholder="+2348030000000"
                    />
                  </div>
                  <div className="bfa-oso-field">
                    <label htmlFor="oso-create-password">Initial Password (min 8 chars) *</label>
                    <input
                      id="oso-create-password"
                      type="password"
                      className="bfa-oso-input"
                      value={createForm.password}
                      onChange={(e) => setCreateForm((p) => ({ ...p, password: e.target.value }))}
                      minLength={8}
                      required
                    />
                  </div>
                  <div className="bfa-oso-field">
                    <label htmlFor="oso-create-role">Role *</label>
                    <select
                      id="oso-create-role"
                      className="bfa-oso-select"
                      value={createForm.role}
                      onChange={(e) => setCreateForm((p) => ({ ...p, role: e.target.value, initialOperationKeys: [] }))}
                    >
                      <option value="MANAGER">Manager</option>
                      <option value="ADMIN">Admin</option>
                    </select>
                  </div>
                  <div className="bfa-oso-field">
                    <label htmlFor="oso-create-status">Activation Status</label>
                    <select
                      id="oso-create-status"
                      className="bfa-oso-select"
                      value={createForm.status}
                      onChange={(e) => setCreateForm((p) => ({ ...p, status: e.target.value }))}
                    >
                      <option value="ACTIVE">Active</option>
                      <option value="INACTIVE">Inactive</option>
                    </select>
                  </div>
                  <div className="bfa-oso-field">
                    <label htmlFor="oso-create-prop">Property Scope (Optional)</label>
                    <select
                      id="oso-create-prop"
                      className="bfa-oso-select"
                      value={createForm.propertyId}
                      onChange={(e) => setCreateForm((p) => ({ ...p, propertyId: e.target.value }))}
                    >
                      <option value="">Global / All Properties</option>
                      {properties.map((prop) => (
                        <option key={prop.id} value={prop.id}>
                          {prop.name}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div style={{ marginTop: '0.85rem' }}>
                  <div style={{ fontSize: '0.76rem', fontWeight: 700, color: '#cbd5e1', marginBottom: '0.4rem', textTransform: 'uppercase' }}>
                    Optional Initial Operation Assignments (Eligible for {createForm.role})
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.45rem', maxHeight: 130, overflowY: 'auto' }}>
                    {operations
                      .filter((op) => isRoleEligible(createForm.role, op))
                      .map((op) => {
                        const checked = createForm.initialOperationKeys.includes(op.key);
                        return (
                          <label
                            key={op.key}
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: '0.35rem',
                              padding: '0.3rem 0.55rem',
                              borderRadius: 8,
                              background: checked ? 'rgba(185,154,112,0.22)' : 'rgba(15,23,42,0.75)',
                              border: '1px solid rgba(148,163,184,0.25)',
                              fontSize: '0.76rem',
                              cursor: 'pointer',
                            }}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={(e) => {
                                setCreateForm((p) => ({
                                  ...p,
                                  initialOperationKeys: e.target.checked
                                    ? [...p.initialOperationKeys, op.key]
                                    : p.initialOperationKeys.filter((k) => k !== op.key),
                                }));
                              }}
                            />
                            {op.name}
                          </label>
                        );
                      })}
                  </div>
                </div>

                <div style={{ marginTop: '1rem', display: 'flex', gap: '0.6rem', justifyContent: 'flex-end' }}>
                  <button type="button" className="bfa-oso-btn bfa-oso-btn-secondary" onClick={() => setShowCreateForm(false)}>
                    Cancel
                  </button>
                  <button type="submit" className="bfa-oso-btn bfa-oso-btn-primary" disabled={creating}>
                    {creating ? 'Creating Account...' : 'Create Staff Account'}
                  </button>
                </div>
              </form>
            )}

            <div className="bfa-oso-filters">
              <input
                type="text"
                className="bfa-oso-input"
                placeholder="Search by name or email..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                aria-label="Search staff by name or email"
                style={{ flex: '1 1 220px' }}
              />
              <select
                className="bfa-oso-select"
                value={roleFilter}
                onChange={(e) => setRoleFilter(e.target.value)}
                aria-label="Filter by role"
              >
                <option value="ALL">All Roles (Admin &amp; Manager)</option>
                <option value="ADMIN">Admin Only</option>
                <option value="MANAGER">Manager Only</option>
              </select>
              <select
                className="bfa-oso-select"
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
                aria-label="Filter by status"
              >
                <option value="ALL">All Statuses</option>
                <option value="ACTIVE">Active</option>
                <option value="INACTIVE">Inactive</option>
              </select>
            </div>

            <div className="bfa-oso-staff-grid">
              {filteredStaff.map((staff) => (
                <div key={staff.id} className="bfa-oso-staff-card">
                  <div className="bfa-oso-staff-top">
                    <div>
                      <h3 className="bfa-oso-staff-name">{staff.name}</h3>
                      <div className="bfa-oso-staff-email">{staff.email}</div>
                      {staff.phone && <div className="bfa-oso-staff-email">{staff.phone}</div>}
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.3rem', alignItems: 'flex-end' }}>
                      <span className={`bfa-oso-badge ${staff.roleLabel === 'ADMIN' ? 'admin' : 'manager'}`}>
                        {staff.roleLabel}
                      </span>
                      <span className={`bfa-oso-badge ${staff.status === 'ACTIVE' ? 'active' : 'inactive'}`}>
                        {staff.status}
                      </span>
                    </div>
                  </div>

                  <div style={{ fontSize: '0.78rem', color: '#94a3b8' }}>
                    Created: {staff.createdAt ? new Date(staff.createdAt).toLocaleDateString() : '—'} • Assigned Operations:{' '}
                    <strong style={{ color: '#ffffff' }}>{staff.assignedOperationsCount}</strong>
                  </div>
                  <div style={{ fontSize: '0.78rem', color: staff.employeeId ? '#86efac' : '#fbbf24', marginTop: '0.35rem' }}>
                    Employee identity: {staff.employeeId ? `${staff.employeeCode || `#${staff.employeeId}`} · ${staff.onboardingStatus}` : 'Not registered'}
                  </div>

                  <div className="bfa-oso-ops-pills">
                    {staff.assignedOperations.length === 0 ? (
                      <span className="bfa-oso-op-pill" style={{ color: '#94a3b8' }}>No assigned operations</span>
                    ) : (
                      staff.assignedOperations.map((op) => (
                        <span key={op.operationKey} className="bfa-oso-op-pill">
                          {op.operationName}
                        </span>
                      ))
                    )}
                  </div>

                  <div className="bfa-oso-staff-actions">
                    <button
                      type="button"
                      className="bfa-oso-btn bfa-oso-btn-primary"
                      onClick={() => {
                        setSelectedStaffId(String(staff.id));
                        setSelectedKeys([]);
                        setActiveTab('ASSIGN');
                      }}
                    >
                      Assign Operations
                    </button>
                    <button
                      type="button"
                      className="bfa-oso-btn bfa-oso-btn-secondary"
                      onClick={() => setEditingStaff({ ...staff })}
                    >
                      Edit
                    </button>
                    <button
                      type="button"
                      className={`bfa-oso-btn ${staff.status === 'ACTIVE' ? 'bfa-oso-btn-danger' : 'bfa-oso-btn-secondary'}`}
                      onClick={() => handleToggleStatus(staff)}
                    >
                      {staff.status === 'ACTIVE' ? 'Deactivate' : 'Activate'}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </>
      ) : activeTab === 'ASSIGN' ? (
        <div className="bfa-oso-panel">
          <div className="bfa-oso-assign-toolbar">
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.65rem', alignItems: 'center', flex: '1 1 280px' }}>
              <label htmlFor="oso-staff-select" style={{ fontSize: '0.82rem', fontWeight: 700, color: '#e8d5b5' }}>
                Target Staff:
              </label>
              <select
                id="oso-staff-select"
                className="bfa-oso-select"
                value={selectedStaffId}
                onChange={(e) => {
                  setSelectedStaffId(e.target.value);
                  setSelectedKeys([]);
                }}
              >
                {staffList.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} ({s.roleLabel}) — {s.status} [{s.assignedOperationsCount} ops]
                  </option>
                ))}
              </select>
              <input
                type="text"
                className="bfa-oso-input"
                placeholder="Optional reason / note..."
                value={assignReason}
                onChange={(e) => setAssignReason(e.target.value)}
                style={{ minWidth: 180 }}
              />
            </div>

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.55rem' }}>
              <button
                type="button"
                className="bfa-oso-btn bfa-oso-btn-primary"
                disabled={assignBusy || !selectedStaff || selectedStaff.status !== 'ACTIVE' || selectedKeys.length === 0}
                onClick={() => handleAssignSelected(selectedKeys, 'SELECTIVE')}
              >
                Assign / Transfer Selected ({selectedKeys.length})
              </button>
              <button
                type="button"
                className="bfa-oso-btn bfa-oso-btn-assign-all"
                disabled={assignBusy || !selectedStaff || selectedStaff.status !== 'ACTIVE'}
                onClick={handleOpenAssignAll}
              >
                ASSIGN ALL
              </button>
            </div>
          </div>

          {selectedStaff && selectedStaff.status !== 'ACTIVE' && (
            <div className="bfa-oso-alert error">
              {selectedStaff.name} is INACTIVE. Activate this account in the Staff Directory before assigning operations.
            </div>
          )}

          {groupedOperations.map(([category, ops]) => (
            <div key={category} className="bfa-oso-cat-block">
              <h3 className="bfa-oso-cat-title">{category}</h3>
              <div className="bfa-oso-op-list">
                {ops.map((op) => {
                  const eligible = selectedStaff ? isRoleEligible(selectedStaff.role, op) : false;
                  const isSelf = Boolean(selectedStaff && op.primaryAssignee && Number(op.primaryAssignee.id) === Number(selectedStaff.id));
                  const isOther = Boolean(op.primaryAssignee && !isSelf);
                  const rowCls = !eligible ? 'disabled' : isSelf ? 'self' : isOther ? 'other' : '';
                  const checked = selectedKeys.includes(op.key);

                  return (
                    <div key={op.key} className={`bfa-oso-op-row ${rowCls}`}>
                      <div className="bfa-oso-op-main">
                        <input
                          type="checkbox"
                          disabled={!eligible || !selectedStaff || selectedStaff.status !== 'ACTIVE' || isSelf}
                          checked={checked}
                          aria-label={`Select ${op.name}`}
                          onChange={(e) => {
                            setSelectedKeys((prev) =>
                              e.target.checked ? [...prev, op.key] : prev.filter((k) => k !== op.key)
                            );
                          }}
                          style={{ marginTop: 4 }}
                        />
                        <div>
                          <div className="bfa-oso-op-name">{op.name}</div>
                          <div className="bfa-oso-op-desc">{op.description}</div>
                          <div style={{ fontSize: '0.74rem', color: '#94a3b8', marginTop: '0.25rem' }}>
                            Permitted Roles: {op.isDelegable ? op.allowedRoles.map((r) => (r === 'OPERATIONS_MANAGER' ? 'OPERATIONS MANAGER' : r)).filter((v, i, a) => a.indexOf(v) === i).join(', ') : 'OWNER ONLY (Non-delegable)'}
                            {op.lastUpdatedAt && ` • Last updated: ${new Date(op.lastUpdatedAt).toLocaleString()}`}
                          </div>
                        </div>
                      </div>

                      <div className="bfa-oso-op-meta">
                        {!op.isDelegable ? (
                          <span className="bfa-oso-badge unavailable">Owner-Only</span>
                        ) : !eligible ? (
                          <span className="bfa-oso-badge unavailable">Not Available to {selectedStaff?.roleLabel}</span>
                        ) : isSelf ? (
                          <span className="bfa-oso-badge assigned-self">Assigned to {selectedStaff?.name}</span>
                        ) : isOther ? (
                          <span className="bfa-oso-badge assigned-other">
                            {op.primaryAssignee.name} ({op.primaryAssignee.roleLabel})
                          </span>
                        ) : (
                          <span className="bfa-oso-badge unassigned">Unassigned</span>
                        )}

                        {eligible && selectedStaff?.status === 'ACTIVE' && !isSelf && (
                          <button
                            type="button"
                            className="bfa-oso-btn bfa-oso-btn-secondary"
                            disabled={assignBusy}
                            onClick={() => handleAssignSelected([op.key], 'INDIVIDUAL')}
                          >
                            {isOther ? 'Transfer Here' : 'Assign'}
                          </button>
                        )}
                        {op.isDelegable && op.assignmentStatus === 'ASSIGNED' && (
                          <button
                            type="button"
                            className="bfa-oso-btn bfa-oso-btn-danger"
                            disabled={assignBusy}
                            onClick={() => handleUnassign(op.key)}
                          >
                            Unassign
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="bfa-oso-panel">
          <div className="bfa-oso-panel-head">
            <h2 className="bfa-oso-panel-title">Assignment &amp; Staff Governance Audit History</h2>
          </div>

          <div className="bfa-oso-filters">
            <select
              className="bfa-oso-select"
              value={historyOpFilter}
              onChange={(e) => setHistoryOpFilter(e.target.value)}
              aria-label="Filter history by operation"
            >
              <option value="">All Operations</option>
              {operations.map((op) => (
                <option key={op.key} value={op.key}>{op.name}</option>
              ))}
            </select>
            <select
              className="bfa-oso-select"
              value={historyUserFilter}
              onChange={(e) => setHistoryUserFilter(e.target.value)}
              aria-label="Filter history by staff member"
            >
              <option value="">All Staff Members</option>
              {staffList.map((s) => (
                <option key={s.id} value={s.id}>{s.name} ({s.roleLabel})</option>
              ))}
            </select>
          </div>

          <div className="bfa-oso-table-wrap">
            <table className="bfa-oso-table">
              <thead>
                <tr>
                  <th>Timestamp</th>
                  <th>Operation</th>
                  <th>Action</th>
                  <th>Method</th>
                  <th>Previous Assignee</th>
                  <th>New Assignee</th>
                  <th>Performed By</th>
                  <th>Reason</th>
                </tr>
              </thead>
              <tbody>
                {filteredHistory.length === 0 ? (
                  <tr>
                    <td colSpan={8} style={{ textAlign: 'center', color: '#94a3b8' }}>No audit records found.</td>
                  </tr>
                ) : (
                  filteredHistory.map((h) => (
                    <tr key={h.id}>
                      <td>{new Date(h.created_at).toLocaleString()}</td>
                      <td><strong>{h.operation_name}</strong></td>
                      <td>{h.action}</td>
                      <td>{h.assignment_method}</td>
                      <td>{h.previous_user_name || '—'}</td>
                      <td>{h.new_user_name || '—'}</td>
                      <td>{h.performed_by_name || 'Owner'}</td>
                      <td>{h.reason || '—'}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Edit Staff Modal */}
      {editingStaff && (
        <div className="bfa-oso-modal-backdrop" role="dialog" aria-label="Edit Staff Details">
          <form className="bfa-oso-modal" onSubmit={handleSaveEdit}>
            <h3 style={{ margin: '0 0 1rem' }}>Edit Staff Details — {editingStaff.name}</h3>
            <div className="bfa-oso-form-grid">
              <div className="bfa-oso-field">
                <label>Full Name *</label>
                <input
                  className="bfa-oso-input"
                  value={editingStaff.name}
                  onChange={(e) => setEditingStaff((p) => ({ ...p, name: e.target.value }))}
                  required
                />
              </div>
              <div className="bfa-oso-field">
                <label>Phone</label>
                <input
                  className="bfa-oso-input"
                  value={editingStaff.phone || ''}
                  onChange={(e) => setEditingStaff((p) => ({ ...p, phone: e.target.value }))}
                />
              </div>
              <div className="bfa-oso-field">
                <label>Property Scope</label>
                <select
                  className="bfa-oso-select"
                  value={editingStaff.propertyId || ''}
                  onChange={(e) => setEditingStaff((p) => ({ ...p, propertyId: e.target.value ? Number(e.target.value) : null }))}
                >
                  <option value="">Global / All Properties</option>
                  {properties.map((prop) => (
                    <option key={prop.id} value={prop.id}>{prop.name}</option>
                  ))}
                </select>
              </div>
            </div>
            <div style={{ marginTop: '1rem', display: 'flex', justifyContent: 'flex-end', gap: '0.6rem' }}>
              <button type="button" className="bfa-oso-btn bfa-oso-btn-secondary" onClick={() => setEditingStaff(null)}>
                Cancel
              </button>
              <button type="submit" className="bfa-oso-btn bfa-oso-btn-primary" disabled={editSaving}>
                {editSaving ? 'Saving...' : 'Save Changes'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* ASSIGN ALL Confirmation Modal */}
      {assignAllPreview && (
        <div className="bfa-oso-modal-backdrop" role="dialog" aria-label="Confirm ASSIGN ALL">
          <div className="bfa-oso-modal">
            <h3 style={{ margin: '0 0 0.5rem' }}>
              Confirm ASSIGN ALL to {assignAllPreview.targetUser.name} ({assignAllPreview.targetUser.roleLabel})
            </h3>
            <p style={{ fontSize: '0.85rem', color: '#cbd5e1', marginTop: 0 }}>
              Review every operation that will be assigned or transferred before confirming. Owner-only and role-ineligible operations are automatically excluded.
            </p>

            {assignAllPreview.willAssign.length > 0 && (
              <div style={{ marginBottom: '0.85rem' }}>
                <strong style={{ color: '#86efac', fontSize: '0.82rem' }}>
                  Will Assign ({assignAllPreview.willAssign.length} unassigned):
                </strong>
                <ul style={{ margin: '0.35rem 0', paddingLeft: '1.2rem', fontSize: '0.82rem' }}>
                  {assignAllPreview.willAssign.map((o) => <li key={o.key}>{o.name}</li>)}
                </ul>
              </div>
            )}

            {assignAllPreview.willTransfer.length > 0 && (
              <div style={{ marginBottom: '0.85rem', padding: '0.65rem', borderRadius: 10, background: 'rgba(245,158,11,0.14)', border: '1px solid rgba(251,191,36,0.4)' }}>
                <strong style={{ color: '#fde68a', fontSize: '0.82rem' }}>
                  Will Transfer From Previous Assignees ({assignAllPreview.willTransfer.length}):
                </strong>
                <ul style={{ margin: '0.35rem 0', paddingLeft: '1.2rem', fontSize: '0.82rem' }}>
                  {assignAllPreview.willTransfer.map((o) => (
                    <li key={o.key}>
                      {o.name} — <em>currently assigned to {o.previousAssignee.name} ({o.previousAssignee.roleLabel})</em>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {assignAllPreview.ineligible.length > 0 && (
              <div style={{ marginBottom: '0.85rem' }}>
                <strong style={{ color: '#94a3b8', fontSize: '0.82rem' }}>
                  Excluded ({assignAllPreview.ineligible.length} Owner-only / role-restricted):
                </strong>
                <ul style={{ margin: '0.35rem 0', paddingLeft: '1.2rem', fontSize: '0.78rem', color: '#94a3b8' }}>
                  {assignAllPreview.ineligible.map((o) => <li key={o.key}>{o.name} — {o.reason}</li>)}
                </ul>
              </div>
            )}

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.6rem', marginTop: '1rem' }}>
              <button type="button" className="bfa-oso-btn bfa-oso-btn-secondary" onClick={() => setAssignAllPreview(null)}>
                Cancel
              </button>
              <button
                type="button"
                className="bfa-oso-btn bfa-oso-btn-assign-all"
                disabled={assignBusy || (assignAllPreview.willAssign.length === 0 && assignAllPreview.willTransfer.length === 0)}
                onClick={handleConfirmAssignAll}
              >
                {assignBusy ? 'Assigning...' : 'Confirm ASSIGN ALL'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
