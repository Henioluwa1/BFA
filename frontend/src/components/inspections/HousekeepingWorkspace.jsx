import React, { useState, useEffect, useMemo } from 'react';
import Card from '../ui/Card';
import Button from '../ui/Button';
import Badge from '../ui/Badge';
import Modal from '../ui/Modal';
import { housekeepingService, apartmentService } from '../../services/api';
import { useProperty } from '../../context/PropertyContext';
import { useAuth } from '../../context/AuthContext';
import { useToast } from '../../context/ToastContext';
import HousekeepingTaskDrawer from './HousekeepingTaskDrawer';

const SUPERVISOR_ROLES = ['SUPER_ADMIN', 'ADMIN', 'MANAGER', 'OPERATIONS_MANAGER'];

const STATUS_TABS = [
  { key: 'ALL', label: 'All Tasks' },
  { key: 'UNASSIGNED', label: 'Unassigned' },
  { key: 'ASSIGNED', label: 'Assigned' },
  { key: 'IN_PROGRESS', label: 'In Progress' },
  { key: 'AWAITING_INSPECTION', label: 'Awaiting Inspection' },
  { key: 'FAILED_OR_RECLEAN', label: 'Failed / Re-Clean' },
  { key: 'MAINTENANCE_BLOCKED', label: 'Maint. Blocked' },
  { key: 'OVERDUE', label: 'Overdue' },
  { key: 'COMPLETED', label: 'Completed' },
];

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

export default function HousekeepingWorkspace({ activeTab = 'QUEUE' }) {
  const { properties, activePropertyId } = useProperty();
  const { user } = useAuth();
  const { addToast } = useToast();

  const role = String(user?.role || '').toUpperCase();
  const isSupervisor = SUPERVISOR_ROLES.includes(role);

  const [tasks, setTasks] = useState([]);
  const [loading, setLoading] = useState(false);
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [categoryFilter, setCategoryFilter] = useState('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [assignedToMe, setAssignedToMe] = useState(role === 'STAFF');

  const [selectedTaskId, setSelectedTaskId] = useState(null);
  const [isDrawerOpen, setIsDrawerOpen] = useState(false);

  // Create Task Modal
  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const [apartments, setApartments] = useState([]);
  const [createForm, setCreateForm] = useState({
    property_id: activePropertyId && activePropertyId !== 'all' ? String(activePropertyId) : '',
    apartment_id: '',
    category: 'DEEP_CLEANING',
    priority: 'NORMAL',
    instructions: '',
  });

  // Templates & Metrics
  const [templates, setTemplates] = useState([]);
  const [tplForm, setTplForm] = useState({
    property_id: '',
    category: 'ALL',
    area_key: 'CONDITION',
    area_label: 'General Room Condition',
    item_label: '',
  });
  const [metrics, setMetrics] = useState(null);

  const loadTasks = async () => {
    setLoading(true);
    try {
      const res = await housekeepingService.listTasks({
        propertyId: activePropertyId && activePropertyId !== 'all' ? activePropertyId : undefined,
        status: statusFilter !== 'ALL' ? statusFilter : undefined,
        category: categoryFilter !== 'ALL' ? categoryFilter : undefined,
        assignedToMe: assignedToMe ? 'true' : undefined,
        search: searchQuery || undefined,
      });
      setTasks(res.data || []);
    } catch (err) {
      addToast(err.message || 'Failed to load housekeeping tasks', 'error');
    } finally {
      setLoading(false);
    }
  };

  const loadTemplates = async () => {
    try {
      const res = await housekeepingService.listTemplates({
        propertyId: activePropertyId && activePropertyId !== 'all' ? activePropertyId : undefined,
      });
      setTemplates(res.data || []);
    } catch {
      // ignore
    }
  };

  const loadMetrics = async () => {
    try {
      const res = await housekeepingService.getMetrics({
        propertyId: activePropertyId && activePropertyId !== 'all' ? activePropertyId : undefined,
      });
      setMetrics(res.data || null);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    if (activeTab === 'QUEUE') loadTasks();
    if (activeTab === 'TEMPLATES') loadTemplates();
    if (activeTab === 'METRICS') loadMetrics();
  }, [activeTab, activePropertyId, statusFilter, categoryFilter, assignedToMe]);

  useEffect(() => {
    if (isCreateOpen && createForm.property_id) {
      apartmentService
        .getAll({ propertyId: createForm.property_id })
        .then((res) => setApartments(res.data?.apartments || res.data || []))
        .catch(() => setApartments([]));
    }
  }, [isCreateOpen, createForm.property_id]);

  const handleCreateTask = async (e) => {
    e.preventDefault();
    try {
      await housekeepingService.createTask(createForm);
      addToast('Housekeeping task created', 'success');
      setIsCreateOpen(false);
      loadTasks();
    } catch (err) {
      addToast(err.message || 'Failed to create task', 'error');
    }
  };

  const handleEscalateOverdue = async () => {
    try {
      const res = await housekeepingService.escalateOverdue();
      addToast(`Escalated ${res.data?.escalatedCount || 0} overdue task(s)`, 'success');
      loadTasks();
    } catch (err) {
      addToast(err.message || 'Escalation failed', 'error');
    }
  };

  const handleAddTemplate = async (e) => {
    e.preventDefault();
    try {
      await housekeepingService.createTemplate({
        ...tplForm,
        property_id: tplForm.property_id || null,
      });
      addToast('Checklist template item added', 'success');
      setTplForm((p) => ({ ...p, item_label: '' }));
      loadTemplates();
    } catch (err) {
      addToast(err.message || 'Failed to add checklist item', 'error');
    }
  };

  const filteredTasks = useMemo(() => {
    if (!searchQuery.trim()) return tasks;
    const q = searchQuery.toLowerCase();
    return tasks.filter(
      (t) =>
        (t.task_code || '').toLowerCase().includes(q) ||
        (t.unit_number || '').toLowerCase().includes(q) ||
        (t.property_name || '').toLowerCase().includes(q) ||
        (t.assigned_staff_name || '').toLowerCase().includes(q)
    );
  }, [tasks, searchQuery]);

  if (activeTab === 'TEMPLATES') {
    return (
      <Card title="Configurable Housekeeping Checklist Templates">
        {isSupervisor && (
          <form onSubmit={handleAddTemplate} style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: '0.6rem', marginBottom: '1rem', alignItems: 'end' }}>
            <div>
              <label style={{ fontSize: '0.75rem', fontWeight: 600 }}>Property Scope</label>
              <select className="input-field" value={tplForm.property_id} onChange={(e) => setTplForm({ ...tplForm, property_id: e.target.value })}>
                <option value="">Global Default</option>
                {properties.map((p) => (
                  <option key={p.id} value={p.id}>{p.name}</option>
                ))}
              </select>
            </div>
            <div>
              <label style={{ fontSize: '0.75rem', fontWeight: 600 }}>Area</label>
              <input className="input-field" value={tplForm.area_label} onChange={(e) => setTplForm({ ...tplForm, area_label: e.target.value, area_key: e.target.value.toUpperCase().replace(/[^A-Z0-9]+/g, '_').slice(0, 40) })} required />
            </div>
            <div>
              <label style={{ fontSize: '0.75rem', fontWeight: 600 }}>Checklist Item</label>
              <input className="input-field" placeholder="e.g. Sanitize balcony railing" value={tplForm.item_label} onChange={(e) => setTplForm({ ...tplForm, item_label: e.target.value })} required />
            </div>
            <Button type="submit" variant="primary" size="small">+ Add Template Item</Button>
          </form>
        )}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.45rem' }}>
          {templates.map((tpl) => (
            <div key={tpl.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', padding: '0.55rem 0.75rem', border: '1px solid var(--border-default)', borderRadius: 'var(--radius-sm)', flexWrap: 'wrap' }}>
              <div style={{ fontSize: '0.84rem' }}>
                <Badge variant="info">{tpl.property_id ? `Property #${tpl.property_id}` : 'Global'}</Badge>{' '}
                <strong>{tpl.area_label}:</strong> {tpl.item_label}
              </div>
              {isSupervisor && (
                <Button size="small" variant="outline" onClick={() => housekeepingService.deleteTemplate(tpl.id).then(loadTemplates)}>
                  Remove
                </Button>
              )}
            </div>
          ))}
        </div>
      </Card>
    );
  }

  if (activeTab === 'METRICS') {
    const s = metrics?.summary || {};
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: '0.75rem' }}>
          {[
            { label: 'Total Tasks', value: s.total_tasks ?? 0 },
            { label: 'Unassigned', value: s.unassigned_tasks ?? 0 },
            { label: 'In Progress', value: s.in_progress_tasks ?? 0 },
            { label: 'Awaiting Inspection', value: s.awaiting_inspection_tasks ?? 0 },
            { label: 'Failed / Re-Clean', value: s.failed_or_reclean_tasks ?? 0 },
            { label: 'Total Re-Cleans', value: s.total_recleans ?? 0 },
            { label: 'Overdue Tasks', value: s.overdue_tasks ?? 0 },
            { label: 'Maint. Delays', value: s.maintenance_related_count ?? 0 },
            { label: 'Avg Checkout -> Start (min)', value: s.avg_checkout_to_start_mins ?? '—' },
            { label: 'Avg Cleaning Duration (min)', value: s.avg_cleaning_duration_mins ?? '—' },
            { label: 'Avg Checkout -> Ready (min)', value: s.avg_checkout_to_ready_mins ?? '—' },
          ].map((kpi) => (
            <Card key={kpi.label}>
              <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', fontWeight: 600 }}>{kpi.label}</div>
              <div style={{ fontSize: '1.35rem', fontWeight: 700, marginTop: '0.25rem' }}>{kpi.value}</div>
            </Card>
          ))}
        </div>

        <Card title="Attendant Completion & Re-Clean Performance">
          {(metrics?.attendantPerformance || []).length === 0 ? (
            <div style={{ color: 'var(--text-secondary)', fontSize: '0.85rem' }}>No attendant assignment metrics recorded yet for this scope.</div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.45rem' }}>
              {metrics.attendantPerformance.map((a) => (
                <div key={a.user_id} style={{ display: 'flex', justifyContent: 'space-between', padding: '0.5rem 0.75rem', border: '1px solid var(--border-default)', borderRadius: 'var(--radius-sm)', fontSize: '0.84rem' }}>
                  <strong>{a.name}</strong>
                  <span>Assigned: {a.assigned_count} • Completed: {a.completed_count} • Re-cleans: {a.reclean_count}</span>
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
      {/* Action & Filter Bar */}
      <Card>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
            <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center', flex: 1 }}>
              <input
                className="input-field"
                style={{ maxWidth: 260 }}
                placeholder="Search task code, unit, guest..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
              />
              <select className="input-field" style={{ maxWidth: 190 }} value={categoryFilter} onChange={(e) => setCategoryFilter(e.target.value)}>
                <option value="ALL">All Categories</option>
                <option value="CHECKOUT_TURNOVER">Checkout Turnover</option>
                <option value="STAYOVER_SERVICE">Stayover Service</option>
                <option value="DEEP_CLEANING">Deep Cleaning</option>
                <option value="CORRECTIVE_CLEANING">Corrective Cleaning</option>
              </select>
              <label style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', fontSize: '0.82rem', cursor: 'pointer' }}>
                <input type="checkbox" checked={assignedToMe} onChange={(e) => setAssignedToMe(e.target.checked)} />
                <span>My Assigned Tasks</span>
              </label>
            </div>
            {isSupervisor && (
              <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                <Button variant="outline" size="small" onClick={handleEscalateOverdue}>
                  ⚠ Escalate Overdue
                </Button>
                <Button variant="primary" size="small" onClick={() => setIsCreateOpen(true)}>
                  + New Cleaning Task
                </Button>
              </div>
            )}
          </div>

          <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
            {STATUS_TABS.map((t) => (
              <Button
                key={t.key}
                size="small"
                variant={statusFilter === t.key ? 'primary' : 'outline'}
                onClick={() => setStatusFilter(t.key)}
              >
                {t.label}
              </Button>
            ))}
          </div>
        </div>
      </Card>

      {/* Queue List (Responsive Cards for Mobile & Desktop) */}
      <Card title={`Housekeeping & Turnover Queue (${filteredTasks.length})`}>
        {loading ? (
          <div style={{ padding: '2rem', textAlign: 'center', color: 'var(--text-secondary)' }}>Loading housekeeping queue...</div>
        ) : filteredTasks.length === 0 ? (
          <div style={{ padding: '2rem', textAlign: 'center', color: 'var(--text-secondary)' }}>
            No housekeeping tasks match the active filters.
          </div>
        ) : (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 340px), 1fr))', gap: '0.85rem' }}>
            {filteredTasks.map((t) => (
              <div
                key={t.id}
                style={{
                  padding: '0.9rem',
                  border: '1px solid var(--border-default)',
                  borderRadius: 'var(--radius-md)',
                  background: 'var(--bg-surface)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '0.45rem',
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '0.5rem' }}>
                  <div>
                    <div style={{ fontSize: '0.75rem', fontWeight: 700, color: 'var(--accent-gold)', fontFamily: 'monospace' }}>{t.task_code}</div>
                    <div style={{ fontSize: '0.95rem', fontWeight: 700 }}>
                      Unit {t.unit_number} — {t.property_name}
                    </div>
                  </div>
                  <Badge variant={STATUS_BADGE[t.status] || 'secondary'}>{t.status.replace(/_/g, ' ')}</Badge>
                </div>

                <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
                  <span>{t.category.replace(/_/g, ' ')}</span>
                  <span>•</span>
                  <span>Priority: <strong>{t.priority}</strong></span>
                  {t.is_overdue && <Badge variant="danger">OVERDUE</Badge>}
                </div>

                <div style={{ fontSize: '0.8rem' }}>
                  <strong>Attendant:</strong> {t.assigned_staff_name || 'Unassigned'}
                </div>

                {t.maintenance_issue_code && (
                  <div style={{ fontSize: '0.76rem', color: '#dc2626' }}>
                    🔧 Maint: #{t.maintenance_issue_code} ({t.maintenance_request_status})
                  </div>
                )}

                <div style={{ marginTop: 'auto', paddingTop: '0.4rem', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>
                    Due: {t.expected_completion_at ? new Date(t.expected_completion_at).toLocaleString() : '—'}
                  </span>
                  <Button
                    size="small"
                    variant="primary"
                    onClick={() => {
                      setSelectedTaskId(t.id);
                      setIsDrawerOpen(true);
                    }}
                  >
                    Open Task
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </Card>

      {/* Create Task Modal */}
      <Modal isOpen={isCreateOpen} onClose={() => setIsCreateOpen(false)} title="Create Housekeeping Task" size="md">
        <form onSubmit={handleCreateTask} style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
          <div>
            <label>Property</label>
            <select value={createForm.property_id} onChange={(e) => setCreateForm({ ...createForm, property_id: e.target.value, apartment_id: '' })} required>
              <option value="">Select property...</option>
              {properties.map((p) => (
                <option key={p.id} value={p.id}>{p.name}</option>
              ))}
            </select>
          </div>
          <div>
            <label>Apartment Unit</label>
            <select value={createForm.apartment_id} onChange={(e) => setCreateForm({ ...createForm, apartment_id: e.target.value })} required>
              <option value="">Select unit...</option>
              {apartments.map((a) => (
                <option key={a.id} value={a.id}>Unit {a.unit_number} ({a.unit_name}) — {a.status}</option>
              ))}
            </select>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.6rem' }}>
            <div>
              <label>Category</label>
              <select value={createForm.category} onChange={(e) => setCreateForm({ ...createForm, category: e.target.value })}>
                <option value="CHECKOUT_TURNOVER">Checkout Turnover</option>
                <option value="STAYOVER_SERVICE">Stayover Service</option>
                <option value="DEEP_CLEANING">Deep Cleaning</option>
                <option value="CORRECTIVE_CLEANING">Corrective Cleaning</option>
              </select>
            </div>
            <div>
              <label>Priority</label>
              <select value={createForm.priority} onChange={(e) => setCreateForm({ ...createForm, priority: e.target.value })}>
                <option value="LOW">LOW</option>
                <option value="NORMAL">NORMAL</option>
                <option value="HIGH">HIGH</option>
                <option value="URGENT">URGENT</option>
              </select>
            </div>
          </div>
          <div>
            <label>Instructions</label>
            <textarea rows={3} value={createForm.instructions} onChange={(e) => setCreateForm({ ...createForm, instructions: e.target.value })} placeholder="Special setup or cleaning notes..." />
          </div>
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.5rem' }}>
            <Button type="button" variant="outline" onClick={() => setIsCreateOpen(false)}>Cancel</Button>
            <Button type="submit" variant="primary">Create Task</Button>
          </div>
        </form>
      </Modal>

      {/* Task Detail & Execution Drawer */}
      <HousekeepingTaskDrawer
        isOpen={isDrawerOpen}
        onClose={() => setIsDrawerOpen(false)}
        taskId={selectedTaskId}
        user={user}
        onUpdated={loadTasks}
      />
    </div>
  );
}
