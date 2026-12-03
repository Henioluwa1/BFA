import React, { useState } from 'react';
import chatService from '../../services/chatService';

export default function ForwardMessageModal({ message, threads = [], onClose, onForwarded, addToast }) {
  const [selectedIds, setSelectedIds] = useState([]);
  const [sending, setSending] = useState(false);

  if (!message) return null;

  const toggleThread = (id) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const handleForward = async () => {
    if (selectedIds.length === 0) return;
    setSending(true);
    try {
      await chatService.forwardMessage(message.id, selectedIds);
      if (addToast) addToast(`Message forwarded to ${selectedIds.length} conversation(s).`, 'success');
      if (onForwarded) onForwarded();
      onClose();
    } catch (err) {
      if (addToast) addToast(err.response?.data?.message || 'Failed to forward message.', 'error');
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="chat-modal-overlay" onClick={onClose}>
      <div className="chat-modal-card" onClick={(e) => e.stopPropagation()} style={{ maxWidth: '420px', width: '92%' }}>
        <div className="chat-modal-header">
          <h3>Forward Message</h3>
          <button type="button" className="chat-modal-close" onClick={onClose}>✕</button>
        </div>
        <div style={{ padding: '0.85rem 1rem', display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
          <div style={{ padding: '0.5rem 0.75rem', borderRadius: '6px', background: 'rgba(255,255,255,0.05)', fontSize: '0.78rem', color: '#cbd5e1', maxHeight: '80px', overflow: 'hidden' }}>
            {message.content || 'Attachment'}
          </div>
          <div style={{ maxHeight: '240px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
            {threads.map((th) => (
              <label key={th.id} style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', padding: '0.45rem 0.6rem', borderRadius: '6px', background: selectedIds.includes(th.id) ? 'rgba(59,130,246,0.16)' : 'rgba(255,255,255,0.03)', cursor: 'pointer', fontSize: '0.82rem', color: '#f8fafc' }}>
                <input type="checkbox" checked={selectedIds.includes(th.id)} onChange={() => toggleThread(th.id)} />
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{th.title}</span>
              </label>
            ))}
          </div>
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.5rem' }}>
            <button type="button" className="chat-btn-header" onClick={onClose}>Cancel</button>
            <button type="button" className="chat-btn-action" disabled={sending || selectedIds.length === 0} onClick={handleForward}>
              {sending ? 'Forwarding...' : `Forward (${selectedIds.length})`}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
