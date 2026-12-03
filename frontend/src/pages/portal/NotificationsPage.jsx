import React, { useState, useEffect } from 'react';
import Card from '../../components/ui/Card';
import Button from '../../components/ui/Button';
import Badge from '../../components/ui/Badge';
import { notificationService, propertySubmissionService } from '../../services/api';
import { useToast } from '../../context/ToastContext';
import { useNotifications } from '../../context/NotificationContext';
import { useNavigate } from 'react-router-dom';

export default function NotificationsPage() {
  const { addToast } = useToast();
  const { permission, requestPermission, isSupported } = useNotifications();
  const navigate = useNavigate();

  const [notifications, setNotifications] = useState([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [loading, setLoading] = useState(false);
  const [categoryFilter, setCategoryFilter] = useState('ALL');
  const [scopeFilter, setScopeFilter] = useState('ALL');
  const [unreadOnly, setUnreadOnly] = useState(false);

  const loadNotifications = async () => {
    setLoading(true);
    try {
      const res = await notificationService.getAll({
        category: categoryFilter !== 'ALL' ? categoryFilter : undefined,
        scope: scopeFilter !== 'ALL' ? scopeFilter : undefined,
        isRead: unreadOnly ? false : undefined,
      });
      setNotifications(res.data || []);
      setUnreadCount(res.unreadCount || 0);
    } catch (err) {
      addToast(err.response?.data?.message || 'Failed to load notifications.', 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadNotifications();
  }, [categoryFilter, scopeFilter, unreadOnly]);

  const handleMarkRead = async (id) => {
    try {
      await notificationService.markAsRead(id);
      setNotifications((prev) =>
        prev.map((n) => (n.id === id ? { ...n, is_read: 1 } : n))
      );
      setUnreadCount((c) => Math.max(0, c - 1));
      addToast('Marked as read', 'info');
    } catch (err) {
      addToast('Failed to mark notification as read.', 'error');
    }
  };

  const handleMarkAllRead = async () => {
    try {
      await notificationService.markAllAsRead();
      setNotifications((prev) => prev.map((n) => ({ ...n, is_read: 1 })));
      setUnreadCount(0);
      addToast('All notifications marked as read.', 'success');
    } catch (err) {
      addToast('Failed to mark all as read.', 'error');
    }
  };

  const handleNotificationClick = (notif) => {
    if (!notif.is_read) {
      handleMarkRead(notif.id);
    }
    if (notif.link_url) {
      navigate(notif.link_url);
    }
  };

  return (
    <div className="page-container">
      <div className="page-header" style={{ marginBottom: '1.5rem' }}>
        <div>
          <h1 className="page-title" style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            <span>🔔</span> Central Notifications Hub
          </h1>
          <p className="page-subtitle">
            System announcements, booking activities, security alerts, and operational directives.
          </p>
        </div>
        <div style={{ display: 'flex', gap: '0.75rem', alignItems: 'center' }}>
          {unreadCount > 0 && (
            <Badge status="danger">{unreadCount} Unread</Badge>
          )}
          <Button
            variant="secondary"
            onClick={handleMarkAllRead}
            disabled={unreadCount === 0}
          >
            ✓ Mark All as Read
          </Button>
          <Button variant="secondary" onClick={loadNotifications} disabled={loading}>
            {loading ? 'Refreshing...' : '↻ Refresh'}
          </Button>
        </div>
      </div>

      {/* Desktop Notifications Integration Card (Section 14 & 15) */}
      <Card style={{ marginBottom: '1.25rem', background: 'linear-gradient(135deg, #0f172a 0%, #1e293b 100%)', border: '1px solid rgba(255,255,255,0.14)' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '1rem' }}>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '0.25rem', flexWrap: 'wrap' }}>
              <strong style={{ color: '#f8fafc' }}>🖥️ Browser Desktop Notifications</strong>
              <span
                className="badge"
                style={{
                  background: permission === 'granted' ? '#059669' : permission === 'denied' ? '#dc2626' : '#475569',
                  color: '#ffffff',
                  border: '1px solid rgba(255, 255, 255, 0.28)',
                }}
              >
                {permission === 'granted' ? 'ENABLED' : permission === 'denied' ? 'BLOCKED IN BROWSER' : 'NOT CONFIGURED'}
              </span>
            </div>
            <p style={{ margin: 0, fontSize: '0.8125rem', color: '#cbd5e1' }}>
              {permission === 'granted'
                ? 'Active: Your browser will display real-time desktop alerts for incoming bookings, staff memos, and critical facility events.'
                : 'Enable native browser notifications to receive real-time alerts even when working in another tab or application.'}
            </p>
          </div>
          {isSupported && permission !== 'granted' && (
            <Button variant="primary" size="sm" onClick={requestPermission}>
              🔔 Enable Desktop Notifications
            </Button>
          )}
        </div>
      </Card>

      {/* Filter Toolbar */}
      <Card style={{ marginBottom: '1.5rem' }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.75rem', alignItems: 'center', justifyContent: 'space-between' }}>
          <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap' }}>
            {[
              { key: 'ALL', label: 'All Alerts' },
              { key: 'PERSONAL', label: 'My & Role Specific' },
              { key: 'PUBLIC', label: 'Public Announcements' },
            ].map((sc) => (
              <button
                key={sc.key}
                className={`btn btn-sm ${scopeFilter === sc.key ? 'btn-primary' : 'btn-secondary'}`}
                onClick={() => setScopeFilter(sc.key)}
              >
                {sc.label}
              </button>
            ))}
          </div>
          <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
            {['ALL', 'APPROVAL', 'SECURITY', 'BOOKING', 'PAYMENT', 'COMMUNICATION', 'MAINTENANCE', 'SYSTEM'].map((cat) => (
              <button
                key={cat}
                className={`btn btn-sm ${categoryFilter === cat ? 'btn-primary' : 'btn-secondary'}`}
                onClick={() => setCategoryFilter(cat)}
              >
                {cat}
              </button>
            ))}
          </div>

          <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontSize: '0.875rem', cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={unreadOnly}
              onChange={(e) => setUnreadOnly(e.target.checked)}
            />
            Show Unread Only
          </label>
        </div>
      </Card>

      {/* Notification Stream */}
      <Card title={`Notifications (${notifications.length})`}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
          {notifications.map((notif) => (
            <div
              key={notif.id}
              className="notification-item"
              onClick={() => handleNotificationClick(notif)}
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'flex-start',
                padding: '1rem',
                borderRadius: '8px',
                background: notif.is_read ? 'rgba(255,255,255,0.02)' : 'rgba(59,130,246,0.08)',
                borderLeft: `4px solid ${
                  notif.priority === 'CRITICAL'
                    ? '#ef4444'
                    : notif.priority === 'HIGH'
                    ? '#f59e0b'
                    : notif.is_read
                    ? 'transparent'
                    : '#3b82f6'
                }`,
                cursor: 'pointer',
                transition: 'background 0.2s',
              }}
            >
              <div style={{ flex: 1 }}>
                <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', marginBottom: '0.35rem' }}>
                  <Badge
                    status={
                      notif.priority === 'CRITICAL'
                        ? 'danger'
                        : notif.priority === 'HIGH'
                        ? 'warning'
                        : 'neutral'
                    }
                  >
                    {notif.category}
                  </Badge>
                  <strong style={{ fontSize: '0.9375rem', color: notif.is_read ? 'var(--text-secondary)' : 'var(--text-primary)' }}>
                    {notif.title}
                  </strong>
                  {!notif.is_read && (
                    <span style={{ width: '8px', height: '8px', borderRadius: '50%', background: '#3b82f6', display: 'inline-block' }} />
                  )}
                </div>
                <p style={{ margin: '0 0 0.35rem 0', fontSize: '0.875rem', color: 'var(--text-secondary)' }}>
                  {notif.message}
                </p>
                <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)', display: 'flex', flexWrap: 'wrap', gap: '0.75rem', alignItems: 'center' }}>
                  <span>{new Date(notif.created_at).toLocaleString()}</span>
                  {notif.source_entity_type === 'property_submission' && notif.source_entity_id && (
                    <span style={{ display: 'inline-flex', gap: '0.5rem' }} onClick={(e) => e.stopPropagation()}>
                      <button
                        type="button"
                        className="btn btn-sm btn-primary"
                        onClick={() => navigate(`/app/approvals?submission=${notif.source_entity_id}&viewDoc=1`)}
                      >
                        View Submission Document
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm btn-secondary"
                        onClick={async () => {
                          try {
                            const { buildDownloadFilename } = await import('../../utils/downloadFilename');
                            const blob = await propertySubmissionService.downloadSubmissionPdf(notif.source_entity_id);
                            const url = window.URL.createObjectURL(new Blob([blob], { type: 'application/pdf' }));
                            const a = document.createElement('a');
                            a.href = url;
                            a.download = buildDownloadFilename({
                              title: 'Property_Approval_Submission',
                              documentNumber: `SUB-${notif.source_entity_id}`,
                              extension: 'pdf',
                            });
                            document.body.appendChild(a);
                            a.click();
                            a.remove();
                            window.URL.revokeObjectURL(url);
                          } catch {
                            addToast('Failed to download PDF.', 'error');
                          }
                        }}
                      >
                        Download PDF
                      </button>
                    </span>
                  )}
                  {notif.link_url && (
                    <span style={{ color: 'var(--brand-accent)' }}>
                      Click to view linked resource ➔
                    </span>
                  )}
                </div>
              </div>

              {!notif.is_read && (
                <button
                  type="button"
                  className="btn btn-sm btn-secondary"
                  onClick={(e) => {
                    e.stopPropagation();
                    handleMarkRead(notif.id);
                  }}
                  title="Mark as read"
                >
                  ✓ Mark Read
                </button>
              )}
            </div>
          ))}

          {notifications.length === 0 && (
            <div style={{ textAlign: 'center', padding: '3rem', color: 'var(--text-secondary)' }}>
              <div style={{ fontSize: '2rem', marginBottom: '0.5rem' }}>🔕</div>
              No notifications matching current filters.
            </div>
          )}
        </div>
      </Card>
    </div>
  );
}
