import React, { useState, useEffect } from 'react';
import Card from '../ui/Card';
import Button from '../ui/Button';
import Badge from '../ui/Badge';
import Modal from '../ui/Modal';
import { crmService, propertyService } from '../../services/api';
import { useAuth } from '../../context/AuthContext';
import { useProperty } from '../../context/PropertyContext';
import { useToast } from '../../context/ToastContext';

const SUMMARY_ROLES = ['SUPER_ADMIN', 'ADMIN', 'OWNER', 'MANAGER', 'OPERATIONS_MANAGER', 'RECEPTIONIST'];
const FULL_CRM_ROLES = ['ADMIN', 'MANAGER', 'OPERATIONS_MANAGER', 'RECEPTIONIST'];
const REPORT_ROLES = ['SUPER_ADMIN', 'ADMIN', 'OWNER', 'MANAGER', 'OPERATIONS_MANAGER'];

const CRM_REPORTS = [
  { key: 'activity', label: 'Guest Activity' },
  { key: 'retention', label: 'Guest Retention' },
  { key: 'repeat_guests', label: 'Repeat Guests' },
  { key: 'feedback', label: 'Guest Feedback' },
  { key: 'complaints', label: 'Complaints & Resolution' },
  { key: 'service_requests', label: 'Service Requests' },
  { key: 'communications', label: 'Communication Response' },
  { key: 'property_experience', label: 'Property Experience' },
];

export default function Stage29GuestCrmHub() {
  const { user } = useAuth();
  const { activePropertyId } = useProperty();
  const { addToast } = useToast();

  const role = String(user?.role || '').toUpperCase();
  const isStaff = role === 'STAFF';
  const canSummary = SUMMARY_ROLES.includes(role);
  const canFull = FULL_CRM_ROLES.includes(role);
  const canReports = REPORT_ROLES.includes(role);
  const isAdmin = role === 'ADMIN';

  const tabs = [
    ...(canSummary ? [{ key: 'dashboard', label: '📊 CRM Dashboard' }] : []),
    ...(canFull ? [{ key: 'directory', label: '👤 Guest Directory' }] : []),
    ...(canFull ? [{ key: 'communications', label: '💬 Communication Centre' }] : []),
    ...((canFull || isStaff) ? [{ key: 'service_requests', label: '🛎 Service Requests' }] : []),
    ...(canFull ? [{ key: 'feedback_complaints', label: '⭐ Feedback & Complaints' }] : []),
    ...(canFull ? [{ key: 'loyalty', label: '🏅 Loyalty & Automation' }] : []),
    ...(canReports ? [{ key: 'reports', label: '📑 CRM Reports' }] : []),
  ];

  const [tab, setTab] = useState(isStaff ? 'service_requests' : 'dashboard');
  const [loading, setLoading] = useState(false);
  const [dashboard, setDashboard] = useState(null);
  const [guests, setGuests] = useState([]);
  const [search, setSearch] = useState('');
  const [segment, setSegment] = useState('');
  const [comms, setComms] = useState([]);
  const [serviceRequests, setServiceRequests] = useState([]);
  const [feedback, setFeedback] = useState([]);
  const [complaints, setComplaints] = useState([]);
  const [tiers, setTiers] = useState([]);
  const [templates, setTemplates] = useState([]);
  const [reportType, setReportType] = useState('activity');
  const [reportData, setReportData] = useState(null);
  const [properties, setProperties] = useState([]);

  // Profile & Journey Modal
  const [selectedProfile, setSelectedProfile] = useState(null);
  const [journey, setJourney] = useState([]);
  const [srModalOpen, setSrModalOpen] = useState(false);
  const [srForm, setSrForm] = useState({ guestId: '', propertyId: '', category: 'GENERAL_ASSISTANCE', priority: 'NORMAL', description: '' });
  const [cmpModalOpen, setCmpModalOpen] = useState(false);
  const [cmpForm, setCmpForm] = useState({ guestId: '', propertyId: '', category: 'SERVICE', severity: 'MEDIUM', subject: '', description: '' });

  const propParam = activePropertyId && activePropertyId !== 'all' ? activePropertyId : undefined;

  useEffect(() => {
    propertyService.getAll().then((r) => setProperties(r.data || [])).catch(() => {});
  }, []);

  const loadTab = async () => {
    setLoading(true);
    try {
      if (tab === 'dashboard' && canSummary) {
        setDashboard((await crmService.getDashboard({ propertyId: propParam })).data);
      } else if (tab === 'directory' && canFull) {
        setGuests((await crmService.listGuests({ propertyId: propParam, search: search || undefined, segment: segment || undefined })).data?.guests || []);
      } else if (tab === 'communications' && canFull) {
        setComms((await crmService.listCommunications({ propertyId: propParam })).data?.conversations || []);
      } else if (tab === 'service_requests') {
        setServiceRequests((await crmService.listServiceRequests({ propertyId: propParam })).data?.serviceRequests || []);
      } else if (tab === 'feedback_complaints' && canFull) {
        const [fbRes, cmpRes] = await Promise.all([
          crmService.listFeedback({ propertyId: propParam }),
          crmService.listComplaints({ propertyId: propParam }),
        ]);
        setFeedback(fbRes.data?.feedback || []);
        setComplaints(cmpRes.data?.complaints || []);
      } else if (tab === 'loyalty' && canFull) {
        const tRes = await crmService.listLoyaltyTiers();
        setTiers(tRes.data?.tiers || []);
        if (['ADMIN', 'MANAGER', 'OPERATIONS_MANAGER'].includes(role)) {
          setTemplates((await crmService.listTemplates()).data?.templates || []);
        }
      } else if (tab === 'reports' && canReports) {
        setReportData((await crmService.getReport({ reportType, propertyId: propParam })).data);
      }
    } catch (err) {
      addToast(err.message || 'Failed to load CRM data', 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadTab();
  }, [tab, activePropertyId, segment, reportType]);

  const openGuestCrmModal = async (guestId) => {
    try {
      const [pRes, jRes] = await Promise.all([
        crmService.getGuestProfile(guestId),
        crmService.getGuestJourney(guestId),
      ]);
      setSelectedProfile(pRes.data);
      setJourney(jRes.data?.timeline || []);
    } catch (err) {
      addToast(err.message || 'Could not load guest profile', 'error');
    }
  };

  const handleCreateServiceRequest = async (e) => {
    e.preventDefault();
    try {
      await crmService.createServiceRequest({
        ...srForm,
        guestId: Number(srForm.guestId),
        propertyId: Number(srForm.propertyId || propParam || properties[0]?.id),
      });
      addToast('Service request created', 'success');
      setSrModalOpen(false);
      setSrForm({ guestId: '', propertyId: '', category: 'GENERAL_ASSISTANCE', priority: 'NORMAL', description: '' });
      loadTab();
    } catch (err) {
      addToast(err.message || 'Failed to create service request', 'error');
    }
  };

  const handleAdvanceServiceRequest = async (id, nextStatus) => {
    try {
      await crmService.updateServiceRequest(id, { status: nextStatus });
      addToast(`Service request updated to ${nextStatus}`, 'success');
      loadTab();
    } catch (err) {
      addToast(err.message || 'Update failed', 'error');
    }
  };

  const handleCreateComplaint = async (e) => {
    e.preventDefault();
    try {
      await crmService.createComplaint({
        ...cmpForm,
        guestId: Number(cmpForm.guestId),
        propertyId: Number(cmpForm.propertyId || propParam || properties[0]?.id),
      });
      addToast('Complaint registered', 'success');
      setCmpModalOpen(false);
      setCmpForm({ guestId: '', propertyId: '', category: 'SERVICE', severity: 'MEDIUM', subject: '', description: '' });
      loadTab();
    } catch (err) {
      addToast(err.message || 'Failed to register complaint', 'error');
    }
  };

  const handleComplaintAction = async (id, action) => {
    try {
      await crmService.updateComplaint(id, { action });
      addToast(`Complaint action ${action} applied`, 'success');
      loadTab();
    } catch (err) {
      addToast(err.message || 'Complaint update failed', 'error');
    }
  };

  const handleToggleTemplate = async (tpl) => {
    try {
      await crmService.updateTemplate(tpl.event_key, { isEnabled: !tpl.is_enabled });
      addToast(`${tpl.event_name} ${!tpl.is_enabled ? 'enabled' : 'disabled'}`, 'success');
      loadTab();
    } catch (err) {
      addToast(err.message || 'Failed to update template', 'error');
    }
  };

  const handleExportReport = async (format) => {
    try {
      const res = await crmService.exportReportBlob({ reportType, format, propertyId: propParam });
      const { buildDownloadFilename, extractFilenameFromHeaders } = await import('../../utils/downloadFilename');
      const crmTitles = {
        feedback: 'Guest_Feedback_Report',
        complaints: 'Guest_Complaints_Report',
        profiles: 'Guest_CRM_Directory_Report',
        guests: 'Guest_CRM_Directory_Report',
        activity: 'Guest_CRM_Activity_Report',
      };
      const fallback = buildDownloadFilename({
        title: crmTitles[String(reportType).toLowerCase()] || `Guest_CRM_${reportType}_Report`,
        filter: propParam ? `Property_${propParam}` : '',
        extension: format,
      });
      const blob = new Blob([res.data], { type: format === 'pdf' ? 'application/pdf' : 'text/csv' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = extractFilenameFromHeaders(res.headers, fallback);
      a.click();
      URL.revokeObjectURL(url);
      addToast(`Exported ${reportType} ${format.toUpperCase()}`, 'success');
    } catch (err) {
      addToast(err.message || 'Export failed', 'error');
    }
  };

  const m = dashboard?.metrics || {};

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
      <Card>
        <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap' }}>
          {tabs.map((t) => (
            <Button key={t.key} size="small" variant={tab === t.key ? 'primary' : 'outline'} onClick={() => setTab(t.key)}>
              {t.label}
            </Button>
          ))}
        </div>
      </Card>

      {loading ? (
        <Card><div style={{ padding: '2rem', textAlign: 'center', color: 'var(--text-secondary)' }}>Loading Guest CRM intelligence...</div></Card>
      ) : (
        <>
          {tab === 'dashboard' && canSummary && (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(175px, 1fr))', gap: '0.75rem' }}>
              {[
                { l: 'Total Guest Profiles', v: m.totalGuests ?? 0 },
                { l: 'New Guests (30d)', v: m.newGuests30d ?? 0 },
                { l: 'Repeat Guests', v: `${m.repeatGuests ?? 0} (${m.repeatGuestRatePct != null ? `${m.repeatGuestRatePct}%` : '—'})` },
                { l: 'Upcoming Arrivals (7d)', v: m.upcomingArrivals ?? 0 },
                { l: 'Currently Staying', v: m.currentlyStaying ?? 0 },
                { l: 'Recent Departures (7d)', v: m.recentDepartures ?? 0 },
                { l: 'Open Enquiries / Chats', v: `${m.openEnquiries ?? 0} / ${m.openConversations ?? 0}` },
                { l: 'Pending Service Requests', v: m.pendingServiceRequests ?? 0 },
                { l: 'Unresolved Complaints', v: m.unresolvedComplaints ?? 0 },
                { l: 'Avg Response (mins)', v: m.avgResponseMinutes ?? '—' },
                { l: 'Avg Resolution (hrs)', v: m.avgResolutionHours ?? '—' },
                { l: 'Avg Satisfaction', v: m.avgSatisfactionRating != null ? `${m.avgSatisfactionRating} / 5` : '—' },
                { l: 'Feedback Completion', v: m.feedbackCompletionPct != null ? `${m.feedbackCompletionPct}%` : '—' },
              ].map((k) => (
                <Card key={k.l}>
                  <div style={{ fontSize: '0.74rem', color: 'var(--text-secondary)', fontWeight: 600 }}>{k.l}</div>
                  <div style={{ fontSize: '1.2rem', fontWeight: 800, marginTop: 4 }}>{k.v}</div>
                </Card>
              ))}
            </div>
          )}

          {tab === 'directory' && canFull && (
            <Card title="Central Guest CRM Directory">
              <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', marginBottom: '0.85rem' }}>
                <input
                  type="text"
                  className="input-field"
                  style={{ maxWidth: 290 }}
                  placeholder="Search name, email, phone, guest/booking ref..."
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && loadTab()}
                />
                <select className="input-field" style={{ maxWidth: 170 }} value={segment} onChange={(e) => setSegment(e.target.value)}>
                  <option value="">All Segments</option>
                  <option value="REPEAT">Repeat Guests</option>
                  <option value="NEW">First-Time Guests</option>
                </select>
                <Button size="small" variant="primary" onClick={loadTab}>Search</Button>
              </div>
              <div style={{ overflowX: 'auto' }}>
                <table className="data-table">
                  <thead>
                    <tr><th>Ref</th><th>Guest</th><th>Contact</th><th>Stays</th><th>Last Stay</th><th>Next Stay</th><th>Action</th></tr>
                  </thead>
                  <tbody>
                    {guests.length === 0 ? (
                      <tr><td colSpan="7" style={{ textAlign: 'center', color: 'var(--text-secondary)' }}>No matching guest profiles.</td></tr>
                    ) : guests.map((g) => (
                      <tr key={g.id}>
                        <td><code>{g.guest_reference || `#${g.id}`}</code></td>
                        <td>
                          <strong>{g.display_name}</strong>{' '}
                          {Number(g.completed_stays) >= 2 && <Badge variant="success">Repeat</Badge>}
                        </td>
                        <td>{g.email} • {g.phone}</td>
                        <td>{g.total_reservations} ({g.completed_stays} done)</td>
                        <td>{g.last_stay_date ? String(g.last_stay_date).slice(0, 10) : '—'}</td>
                        <td>{g.next_reservation_date ? String(g.next_reservation_date).slice(0, 10) : '—'}</td>
                        <td><Button size="small" variant="outline" onClick={() => openGuestCrmModal(g.id)}>CRM & Journey</Button></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          )}

          {tab === 'communications' && canFull && (
            <Card title="Unified Guest Communication Centre">
              <div style={{ overflowX: 'auto' }}>
                <table className="data-table">
                  <thead>
                    <tr><th>Ref</th><th>Guest</th><th>Category</th><th>Property</th><th>Status</th><th>Unread</th><th>Submitted</th></tr>
                  </thead>
                  <tbody>
                    {comms.length === 0 ? (
                      <tr><td colSpan="7" style={{ textAlign: 'center', color: 'var(--text-secondary)' }}>No conversations found.</td></tr>
                    ) : comms.map((c) => (
                      <tr key={c.id}>
                        <td><code>{c.inquiry_reference}</code></td>
                        <td><strong>{c.client_name}</strong><div style={{ fontSize: '0.74rem', color: 'var(--text-secondary)' }}>{c.inquiry_subject || c.inquiry_department}</div></td>
                        <td>{c.inquiry_category || c.inquiry_department}</td>
                        <td>{c.property_name || 'All'}</td>
                        <td><Badge>{c.status}</Badge></td>
                        <td>{c.unread_count > 0 ? <Badge variant="warning">{c.unread_count} unread</Badge> : '0'}</td>
                        <td>{String(c.submitted_at).slice(0, 16).replace('T', ' ')}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          )}

          {tab === 'service_requests' && (
            <Card
              title="Guest Service Requests (Stage 2.5 & 2.6 Integrated)"
              actions={canFull && <Button size="small" variant="primary" onClick={() => setSrModalOpen(true)}>+ New Request</Button>}
            >
              <div style={{ overflowX: 'auto' }}>
                <table className="data-table">
                  <thead>
                    <tr><th>Code</th><th>Guest</th><th>Property / Unit</th><th>Category</th><th>Priority</th><th>Status</th><th>Actions</th></tr>
                  </thead>
                  <tbody>
                    {serviceRequests.length === 0 ? (
                      <tr><td colSpan="7" style={{ textAlign: 'center', color: 'var(--text-secondary)' }}>No service requests found.</td></tr>
                    ) : serviceRequests.map((sr) => (
                      <tr key={sr.id}>
                        <td><code>{sr.request_code}</code></td>
                        <td>{sr.guest_name}</td>
                        <td>{sr.property_name}{sr.unit_number ? ` • ${sr.unit_number}` : ''}</td>
                        <td>{sr.category}</td>
                        <td><Badge>{sr.priority}</Badge></td>
                        <td><Badge>{sr.status}</Badge></td>
                        <td>
                          <div style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap' }}>
                            {sr.status === 'OPEN' && <Button size="small" variant="outline" onClick={() => handleAdvanceServiceRequest(sr.id, 'IN_PROGRESS')}>Start</Button>}
                            {['OPEN', 'ASSIGNED', 'IN_PROGRESS', 'PENDING_GUEST'].includes(sr.status) && (
                              <Button size="small" variant="primary" onClick={() => handleAdvanceServiceRequest(sr.id, 'RESOLVED')}>Resolve</Button>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          )}

          {tab === 'feedback_complaints' && canFull && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
              <Card
                title="Guest Complaints & Escalations"
                actions={<Button size="small" variant="primary" onClick={() => setCmpModalOpen(true)}>+ Register Complaint</Button>}
              >
                <div style={{ overflowX: 'auto' }}>
                  <table className="data-table">
                    <thead>
                      <tr><th>Code</th><th>Guest</th><th>Subject</th><th>Severity</th><th>Status</th><th>Actions</th></tr>
                    </thead>
                    <tbody>
                      {complaints.length === 0 ? (
                        <tr><td colSpan="6" style={{ textAlign: 'center', color: 'var(--text-secondary)' }}>No complaints logged.</td></tr>
                      ) : complaints.map((c) => (
                        <tr key={c.id}>
                          <td><code>{c.complaint_code}</code></td>
                          <td>{c.guest_name}</td>
                          <td>{c.subject}</td>
                          <td><Badge variant={c.severity === 'CRITICAL' || c.severity === 'HIGH' ? 'danger' : 'warning'}>{c.severity}</Badge></td>
                          <td><Badge>{c.status}</Badge></td>
                          <td>
                            {['ADMIN', 'MANAGER', 'OPERATIONS_MANAGER'].includes(role) && (
                              <div style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap' }}>
                                {c.status !== 'ESCALATED' && c.status !== 'RESOLVED' && (
                                  <Button size="small" variant="outline" onClick={() => handleComplaintAction(c.id, 'ESCALATE')}>Escalate</Button>
                                )}
                                {c.status !== 'RESOLVED' && (
                                  <Button size="small" variant="primary" onClick={() => handleComplaintAction(c.id, 'RESOLVE')}>Resolve</Button>
                                )}
                                {c.status === 'RESOLVED' && (
                                  <Button size="small" variant="outline" onClick={() => handleComplaintAction(c.id, 'REOPEN')}>Reopen</Button>
                                )}
                              </div>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </Card>

              <Card title="Post-Checkout Guest Feedback">
                <div style={{ overflowX: 'auto' }}>
                  <table className="data-table">
                    <thead>
                      <tr><th>Code</th><th>Guest</th><th>Reservation</th><th>Property</th><th>Rating</th><th>Review</th></tr>
                    </thead>
                    <tbody>
                      {feedback.length === 0 ? (
                        <tr><td colSpan="6" style={{ textAlign: 'center', color: 'var(--text-secondary)' }}>No feedback submitted yet.</td></tr>
                      ) : feedback.map((f) => (
                        <tr key={f.id}>
                          <td><code>{f.feedback_code}</code></td>
                          <td>{f.guest_name}</td>
                          <td>{f.reservation_code}</td>
                          <td>{f.property_name}</td>
                          <td><strong>{f.overall_rating} / 5 ★</strong></td>
                          <td>{f.review_text || '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </Card>
            </div>
          )}

          {tab === 'loyalty' && canFull && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
              <Card title="Configurable Loyalty Membership Tiers (Non-Discount Perks)">
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: '0.75rem' }}>
                  {tiers.map((t) => (
                    <div key={t.id} style={{ padding: '0.85rem', border: '1px solid var(--border-default)', borderRadius: 'var(--radius-sm)' }}>
                      <div style={{ fontWeight: 800 }}>{t.tier_name} ({t.tier_code})</div>
                      <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', marginTop: 4 }}>Min Completed Stays: {t.min_completed_stays}</div>
                      <div style={{ fontSize: '0.8rem', marginTop: 6 }}>{t.benefits_description}</div>
                    </div>
                  ))}
                </div>
              </Card>

              {templates.length > 0 && (
                <Card title="Guest Communication Automation Triggers">
                  <div style={{ overflowX: 'auto' }}>
                    <table className="data-table">
                      <thead>
                        <tr><th>Event</th><th>Channel</th><th>Subject</th><th>Status</th><th>Action</th></tr>
                      </thead>
                      <tbody>
                        {templates.map((tpl) => (
                          <tr key={tpl.event_key}>
                            <td><strong>{tpl.event_name}</strong></td>
                            <td>{tpl.channel}</td>
                            <td>{tpl.subject_template}</td>
                            <td><Badge variant={tpl.is_enabled ? 'success' : 'warning'}>{tpl.is_enabled ? 'ENABLED' : 'DISABLED'}</Badge></td>
                            <td>
                              {isAdmin && (
                                <Button size="small" variant="outline" onClick={() => handleToggleTemplate(tpl)}>
                                  {tpl.is_enabled ? 'Disable' : 'Enable'}
                                </Button>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </Card>
              )}
            </div>
          )}

          {tab === 'reports' && canReports && (
            <Card title="Guest CRM Reports & Authorized Exports">
              <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap', marginBottom: '0.85rem', justifyContent: 'space-between' }}>
                <div style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap' }}>
                  {CRM_REPORTS.map((r) => (
                    <Button key={r.key} size="small" variant={reportType === r.key ? 'primary' : 'outline'} onClick={() => setReportType(r.key)}>
                      {r.label}
                    </Button>
                  ))}
                </div>
                <div style={{ display: 'flex', gap: '0.4rem' }}>
                  <Button size="small" variant="outline" onClick={() => handleExportReport('csv')}>⬇ Export CSV</Button>
                  <Button size="small" variant="primary" onClick={() => handleExportReport('pdf')}>📄 Export PDF</Button>
                </div>
              </div>
              <pre style={{ fontSize: '0.78rem', padding: '0.85rem', background: 'var(--bg-surface)', border: '1px solid var(--border-default)', borderRadius: 'var(--radius-sm)', overflowX: 'auto' }}>
                {JSON.stringify(reportData, null, 2)}
              </pre>
            </Card>
          )}
        </>
      )}

      {/* Guest Profile & Journey Timeline Modal */}
      <Modal isOpen={Boolean(selectedProfile)} onClose={() => setSelectedProfile(null)} title={selectedProfile ? `Guest CRM: ${selectedProfile.profile.display_name}` : 'Guest CRM'} size="large">
        {selectedProfile && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: '0.6rem' }}>
              <div><strong>Ref:</strong> {selectedProfile.profile.guest_reference}</div>
              <div><strong>Email:</strong> {selectedProfile.profile.email}</div>
              <div><strong>Phone:</strong> {selectedProfile.profile.phone}</div>
              <div><strong>Segment / Tier:</strong> {selectedProfile.loyalty?.segment} • {selectedProfile.loyalty?.tierName}</div>
              <div><strong>Completed Stays:</strong> {selectedProfile.profile.completedStays}</div>
            </div>
            <div>
              <h4 style={{ marginBottom: '0.4rem' }}>Complete Guest Journey Timeline</h4>
              {journey.length === 0 ? (
                <div style={{ fontSize: '0.84rem', color: 'var(--text-secondary)' }}>No journey events recorded yet.</div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem', maxHeight: 280, overflowY: 'auto' }}>
                  {journey.map((ev, i) => (
                    <div key={i} style={{ padding: '0.5rem 0.7rem', border: '1px solid var(--border-default)', borderRadius: 'var(--radius-sm)', display: 'flex', justifyContent: 'space-between', gap: '0.5rem', flexWrap: 'wrap' }}>
                      <div>
                        <strong>{ev.title}</strong>
                        <div style={{ fontSize: '0.74rem', color: 'var(--text-secondary)' }}>{ev.stage} • {ev.timestamp ? String(ev.timestamp).slice(0, 16).replace('T', ' ') : ''}</div>
                      </div>
                      <Badge>{ev.status}</Badge>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </Modal>

      {/* New Service Request Modal */}
      <Modal isOpen={srModalOpen} onClose={() => setSrModalOpen(false)} title="Create Guest Service Request">
        <form onSubmit={handleCreateServiceRequest} style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
          <input className="input-field" placeholder="Guest ID (e.g. 1)" required value={srForm.guestId} onChange={(e) => setSrForm({ ...srForm, guestId: e.target.value })} />
          <select className="input-field" value={srForm.category} onChange={(e) => setSrForm({ ...srForm, category: e.target.value })}>
            <option value="EXTRA_CLEANING">Extra Cleaning</option>
            <option value="LINEN_REPLACEMENT">Linen Replacement</option>
            <option value="ADDITIONAL_AMENITIES">Additional Amenities</option>
            <option value="MAINTENANCE_ASSISTANCE">Maintenance Assistance</option>
            <option value="INTERNET_CONNECTIVITY">Internet Connectivity</option>
            <option value="APPLIANCE_ISSUE">Appliance Issue</option>
            <option value="GENERAL_ASSISTANCE">General Assistance</option>
          </select>
          <select className="input-field" value={srForm.priority} onChange={(e) => setSrForm({ ...srForm, priority: e.target.value })}>
            <option value="LOW">LOW</option>
            <option value="NORMAL">NORMAL</option>
            <option value="HIGH">HIGH</option>
            <option value="URGENT">URGENT</option>
          </select>
          <textarea className="input-field" rows="3" required placeholder="Request details..." value={srForm.description} onChange={(e) => setSrForm({ ...srForm, description: e.target.value })} />
          <Button type="submit" variant="primary">Submit Service Request</Button>
        </form>
      </Modal>

      {/* New Complaint Modal */}
      <Modal isOpen={cmpModalOpen} onClose={() => setCmpModalOpen(false)} title="Register Guest Complaint">
        <form onSubmit={handleCreateComplaint} style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
          <input className="input-field" placeholder="Guest ID (e.g. 1)" required value={cmpForm.guestId} onChange={(e) => setCmpForm({ ...cmpForm, guestId: e.target.value })} />
          <input className="input-field" placeholder="Subject" required value={cmpForm.subject} onChange={(e) => setCmpForm({ ...cmpForm, subject: e.target.value })} />
          <select className="input-field" value={cmpForm.severity} onChange={(e) => setCmpForm({ ...cmpForm, severity: e.target.value })}>
            <option value="LOW">LOW</option>
            <option value="MEDIUM">MEDIUM</option>
            <option value="HIGH">HIGH</option>
            <option value="CRITICAL">CRITICAL</option>
          </select>
          <textarea className="input-field" rows="3" required placeholder="Complaint description..." value={cmpForm.description} onChange={(e) => setCmpForm({ ...cmpForm, description: e.target.value })} />
          <Button type="submit" variant="primary">Log Complaint</Button>
        </form>
      </Modal>
    </div>
  );
}
