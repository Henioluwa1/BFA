import React from 'react';
import { User, Calendar, Sparkles, FileText, CreditCard, Phone, Mail, Clock, Users } from 'lucide-react';
import { formatNaira } from '../../utils/currency';
import { frontOfficeService } from '../../services/api';

/**
 * Parses client-submitted booking details from a reservation row
 * (supports both structured booking_details JSONB and legacy flat fields).
 */
export function extractClientBookingDetails(row) {
  if (!row) return {};
  let bd = {};
  const raw = row.bookingDetails ?? row.booking_details;
  if (raw) {
    if (typeof raw === 'string') {
      try {
        bd = JSON.parse(raw) || {};
      } catch {
        bd = {};
      }
    } else if (typeof raw === 'object') {
      bd = raw;
    }
  }

  return {
    guestsCount: bd.guestsCount ?? row.guestsCount ?? row.guests_count ?? null,
    additionalGuestNames: Array.isArray(bd.additionalGuestNames) ? bd.additionalGuestNames : [],
    estimatedArrivalTime: bd.estimatedArrivalTime ?? row.estimatedArrivalTime ?? row.estimated_arrival_time ?? null,
    stayPurpose: bd.stayPurpose ?? null,
    preferences: Array.isArray(bd.preferences) ? bd.preferences : [],
    vehiclePlate: bd.vehiclePlate ?? null,
    emergencyContactName: bd.emergencyContactName ?? row.emergencyContactName ?? row.emergency_contact_name ?? null,
    emergencyContactPhone: bd.emergencyContactPhone ?? row.emergencyContactPhone ?? row.emergency_contact_phone ?? null,
    specialRequests: bd.specialRequests ?? row.specialRequests ?? row.special_requests ?? null,
  };
}

/**
 * Organized, scannable panel displaying all Client-Submitted Booking Information
 * for Receptionists (Alert Modal, Claim Desk, Booking Details, and Check-In Dossier).
 */
export default function ClientBookingDetailsPanel({ booking, compact = false }) {
  if (!booking) return null;
  const details = extractClientBookingDetails(booking);

  const guestName = booking.tenant_name || booking.tenantName || 'Guest';
  const guestEmail = booking.tenant_email || booking.tenantEmail || 'Not provided';
  const guestPhone = booking.tenant_phone || booking.tenantPhone || 'Not provided';
  const hasProof = Boolean(booking.payment_proof_path || booking.paymentProofPath);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: compact ? '0.6rem' : '0.85rem' }}>
      {/* 1. Client / Guest Information */}
      <div
        style={{
          padding: compact ? '0.65rem 0.8rem' : '0.85rem 1rem',
          borderRadius: '8px',
          background: 'rgba(15, 23, 42, 0.72)',
          border: '1px solid rgba(148, 163, 184, 0.22)',
          color: '#f8fafc',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '0.75rem', fontWeight: 700, color: '#fbbf24', textTransform: 'uppercase', marginBottom: '0.45rem' }}>
          <User size={13} /> Client-Submitted Guest Information
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: '0.5rem', fontSize: '0.82rem' }}>
          <div><span style={{ color: '#94a3b8', display: 'block', fontSize: '0.7rem' }}>Full Name</span><strong>{guestName}</strong></div>
          <div><span style={{ color: '#94a3b8', display: 'block', fontSize: '0.7rem' }}>Phone / WhatsApp</span><strong><Phone size={11} style={{ verticalAlign: 'middle' }} /> {guestPhone}</strong></div>
          <div><span style={{ color: '#94a3b8', display: 'block', fontSize: '0.7rem' }}>Email</span><strong style={{ wordBreak: 'break-word' }}><Mail size={11} style={{ verticalAlign: 'middle' }} /> {guestEmail}</strong></div>
          <div>
            <span style={{ color: '#94a3b8', display: 'block', fontSize: '0.7rem' }}>Emergency Contact</span>
            <strong>
              {details.emergencyContactName || details.emergencyContactPhone
                ? `${details.emergencyContactName || 'Contact'}${details.emergencyContactPhone ? ` (${details.emergencyContactPhone})` : ''}`
                : 'Not provided'}
            </strong>
          </div>
        </div>
      </div>

      {/* 2. Stay, Occupancy & Arrival */}
      <div
        style={{
          padding: compact ? '0.65rem 0.8rem' : '0.85rem 1rem',
          borderRadius: '8px',
          background: 'rgba(15, 23, 42, 0.72)',
          border: '1px solid rgba(148, 163, 184, 0.22)',
          color: '#f8fafc',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '0.75rem', fontWeight: 700, color: '#38bdf8', textTransform: 'uppercase', marginBottom: '0.45rem' }}>
          <Calendar size={13} /> Stay, Occupancy &amp; Arrival Preferences
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '0.5rem', fontSize: '0.82rem' }}>
          <div>
            <span style={{ color: '#94a3b8', display: 'block', fontSize: '0.7rem' }}>Guests Declared</span>
            <strong><Users size={11} style={{ verticalAlign: 'middle' }} /> {details.guestsCount ? `${details.guestsCount} Guest(s)` : 'Not specified'}</strong>
          </div>
          <div>
            <span style={{ color: '#94a3b8', display: 'block', fontSize: '0.7rem' }}>Estimated Arrival</span>
            <strong><Clock size={11} style={{ verticalAlign: 'middle' }} /> {details.estimatedArrivalTime || 'Not provided'}</strong>
          </div>
          <div>
            <span style={{ color: '#94a3b8', display: 'block', fontSize: '0.7rem' }}>Purpose of Stay</span>
            <strong>{details.stayPurpose || 'Not provided'}</strong>
          </div>
          {details.vehiclePlate && (
            <div>
              <span style={{ color: '#94a3b8', display: 'block', fontSize: '0.7rem' }}>Vehicle Plate</span>
              <strong style={{ color: '#34d399' }}>{details.vehiclePlate}</strong>
            </div>
          )}
        </div>
        {details.additionalGuestNames.length > 0 && (
          <div style={{ marginTop: '0.45rem', fontSize: '0.8rem', color: '#cbd5e1' }}>
            <strong style={{ color: '#94a3b8' }}>Accompanying Guests:</strong> {details.additionalGuestNames.join(', ')}
          </div>
        )}
      </div>

      {/* 3. Guest Preferences & Special Requests */}
      {(details.preferences.length > 0 || details.specialRequests) && (
        <div
          style={{
            padding: compact ? '0.65rem 0.8rem' : '0.85rem 1rem',
            borderRadius: '8px',
            background: 'rgba(120, 53, 15, 0.25)',
            border: '1px solid rgba(251, 191, 36, 0.35)',
            color: '#fef3c7',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '0.75rem', fontWeight: 700, color: '#fbbf24', textTransform: 'uppercase', marginBottom: '0.45rem' }}>
            <Sparkles size={13} /> Guest Preferences &amp; Special Instructions
          </div>
          {details.preferences.length > 0 && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.35rem', marginBottom: details.specialRequests ? '0.5rem' : 0 }}>
              {details.preferences.map((pref) => (
                <span
                  key={pref}
                  style={{
                    padding: '2px 8px',
                    borderRadius: '9999px',
                    background: 'rgba(251, 191, 36, 0.18)',
                    border: '1px solid rgba(251, 191, 36, 0.4)',
                    color: '#fde68a',
                    fontSize: '0.74rem',
                    fontWeight: 600,
                  }}
                >
                  ✓ {pref}
                </span>
              ))}
            </div>
          )}
          {details.specialRequests && (
            <div style={{ fontSize: '0.83rem', lineHeight: 1.5, color: '#fffbeb', whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
              <strong style={{ color: '#fbbf24' }}>Instructions:</strong> {details.specialRequests}
            </div>
          )}
        </div>
      )}

      {/* 4. Payment & Proof Attachment Summary */}
      {(booking.total_amount !== undefined || booking.totalAmount !== undefined || booking.payment_method || booking.paymentMethod || hasProof) && (
        <div
          style={{
            padding: compact ? '0.55rem 0.8rem' : '0.75rem 1rem',
            borderRadius: '8px',
            background: 'rgba(6, 78, 59, 0.25)',
            border: '1px solid rgba(16, 185, 129, 0.3)',
            color: '#ecfdf5',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: '0.5rem',
            fontSize: '0.8rem',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
            <CreditCard size={14} color="#34d399" />
            <span>
              Option: <strong>{booking.payment_method || booking.paymentMethod || 'BANK_TRANSFER'}</strong>
            </span>
            <span>
              Status: <strong>{booking.payment_status || booking.paymentStatus || 'PAYMENT_PENDING'}</strong>
            </span>
            <span>
              Proof:{' '}
              <strong style={{ color: hasProof ? '#6ee7b7' : '#fcd34d' }}>
                {hasProof ? 'Submitted' : 'Not Submitted'}
              </strong>
            </span>
            <span>
              Total: <strong>{formatNaira(booking.total_amount ?? booking.totalAmount ?? 0)}</strong>
            </span>
          </div>
          {hasProof && booking.id && (
            <a
              href={frontOfficeService.getPaymentProofUrl(booking.id)}
              target="_blank"
              rel="noopener noreferrer"
              style={{ color: '#6ee7b7', fontWeight: 700, textDecoration: 'underline', display: 'inline-flex', alignItems: 'center', gap: '4px' }}
            >
              <FileText size={13} /> View Uploaded Payment Proof
            </a>
          )}
        </div>
      )}
    </div>
  );
}
