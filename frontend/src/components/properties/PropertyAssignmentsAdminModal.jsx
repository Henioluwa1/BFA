import React, { useCallback, useEffect, useState } from 'react';
import Modal from '../ui/Modal';
import Button from '../ui/Button';
import { propertyService, userService } from '../../services/api';
import { useToast } from '../../context/ToastContext';

export default function PropertyAssignmentsAdminModal({ isOpen, onClose, properties = [] }) {
  const { addToast } = useToast();
  const [users, setUsers] = useState([]);
  const [assignments, setAssignments] = useState([]);
  const [userId, setUserId] = useState('');
  const [propertyId, setPropertyId] = useState('');
  const [isPrimary, setIsPrimary] = useState(false);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      const [userRes, assignmentRes] = await Promise.all([
        userService.getAll({ status: 'ACTIVE' }),
        propertyService.getAssignments(),
      ]);
      setUsers(Array.isArray(userRes?.data) ? userRes.data : []);
      setAssignments(Array.isArray(assignmentRes?.data) ? assignmentRes.data : []);
    } catch (err) {
      addToast(err.message || 'Unable to load property assignments.', 'error');
    } finally {
      setLoading(false);
    }
  }, [addToast]);

  useEffect(() => {
    if (isOpen) reload();
  }, [isOpen, reload]);

  const handleAssign = async (event) => {
    event.preventDefault();
    if (!userId || !propertyId) return;
    setSaving(true);
    try {
      await propertyService.assignUser({ userId: Number(userId), propertyId: Number(propertyId), isPrimary });
      addToast('Property assignment saved.', 'success');
      setIsPrimary(false);
      await reload();
    } catch (err) {
      addToast(err.message || 'Unable to assign user to property.', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleRemove = async (assignment) => {
    setSaving(true);
    try {
      await propertyService.removeAssignment(assignment.user_id, assignment.property_id);
      addToast('Property assignment removed.', 'success');
      await reload();
    } catch (err) {
      addToast(err.message || 'Unable to remove property assignment.', 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal isOpen={isOpen} onClose={onClose} title="User to Property Assignments" size="lg">
      <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
        <p style={{ margin: 0, color: 'var(--text-secondary)' }}>
          Assignments grant property access. They do not transfer ownership or change review authority.
        </p>
        <form onSubmit={handleAssign} style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '0.75rem', alignItems: 'end' }}>
          <label>User
            <select className="input-field" value={userId} onChange={(event) => setUserId(event.target.value)} required>
              <option value="">Select a user</option>
              {users.map((user) => <option key={user.id} value={user.id}>{user.name} · {user.role}</option>)}
            </select>
          </label>
          <label>Property
            <select className="input-field" value={propertyId} onChange={(event) => setPropertyId(event.target.value)} required>
              <option value="">Select a property</option>
              {properties.map((property) => <option key={property.id} value={property.id}>{property.name}</option>)}
            </select>
          </label>
          <label style={{ display: 'flex', gap: '0.45rem', alignItems: 'center' }}>
            <input type="checkbox" checked={isPrimary} onChange={(event) => setIsPrimary(event.target.checked)} /> Set as primary property
          </label>
          <Button type="submit" variant="primary" disabled={saving || loading}>{saving ? 'Saving…' : 'Assign user'}</Button>
        </form>

        {loading ? <p>Loading assignments…</p> : assignments.length === 0 ? <p>No explicit property assignments exist yet.</p> : (
          <div style={{ overflowX: 'auto' }}>
            <table className="data-table" style={{ width: '100%' }}>
              <thead><tr><th>User</th><th>Role</th><th>Property</th><th>Primary</th><th /></tr></thead>
              <tbody>{assignments.map((assignment) => (
                <tr key={assignment.id}>
                  <td>{assignment.user_name}<br /><small>{assignment.email}</small></td>
                  <td>{assignment.role}</td>
                  <td>{assignment.property_name}</td>
                  <td>{assignment.is_primary ? 'Yes' : 'No'}</td>
                  <td><Button size="sm" variant="ghost" disabled={saving} onClick={() => handleRemove(assignment)}>Remove</Button></td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        )}
        <div style={{ display: 'flex', justifyContent: 'flex-end' }}><Button variant="secondary" onClick={onClose}>Close</Button></div>
      </div>
    </Modal>
  );
}
