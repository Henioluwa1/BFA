import React, { useState, useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import { contactService, extensionService, publicService } from '../../services/api';
import './FloatingChatWidget.css';

const CATEGORY_OPTIONS = [
  { value: 'GENERAL_ENQUIRY', label: 'General Enquiry' },
  { value: 'COMPLAINT', label: 'Complaint / Service Issue' },
  { value: 'BOOKING_ENQUIRY', label: 'Booking Enquiry' },
  { value: 'PAYMENT_ENQUIRY', label: 'Payment Enquiry' },
  { value: 'STAY_EXTENSION', label: 'Stay Extension (+1 Night)' },
  { value: 'ACCOMMODATION_ENQUIRY', label: 'Accommodation Enquiry' },
  { value: 'OTHER', label: 'Other' },
];

const readFileAsBase64 = (file) =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });

const FloatingChatWidget = () => {
  const location = useLocation();
  const [isOpen, setIsOpen] = useState(false);
  const [activeTab, setActiveTab] = useState('NEW'); // 'NEW' | 'TRACK'

  // Tab A: New Enquiry / Complaint / Stay Extension state (preserved across minimize/reopen)
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [inquiryCategory, setInquiryCategory] = useState('GENERAL_ENQUIRY');
  const [propertyInterest, setPropertyInterest] = useState('ALL');
  const [properties, setProperties] = useState([]);
  const [bookingReference, setBookingReference] = useState('');
  const [subject, setSubject] = useState('');
  const [message, setMessage] = useState('');
  const [attachmentFile, setAttachmentFile] = useState(null);
  const [sending, setSending] = useState(false);
  const [formError, setFormError] = useState('');
  const [submittedResult, setSubmittedResult] = useState(null);
  const [copiedCode, setCopiedCode] = useState(false);

  // Tab B: Track Existing Enquiry / Extension state
  const [trackRef, setTrackRef] = useState('');
  const [trackVerifier, setTrackVerifier] = useState('');
  const [trackLoading, setTrackLoading] = useState(false);
  const [trackError, setTrackError] = useState('');
  const [trackedSession, setTrackedSession] = useState(null); // { token, inquiry, messages }
  const [replyText, setReplyText] = useState('');
  const [replySending, setReplySending] = useState(false);

  // Extension response / payment proof state inside Track tab
  const [extPaymentMethod, setExtPaymentMethod] = useState('BANK_TRANSFER');
  const [extTxRef, setExtTxRef] = useState('');
  const [extProofFile, setExtProofFile] = useState(null);
  const [extActionLoading, setExtActionLoading] = useState(false);
  const [extActionMessage, setExtActionMessage] = useState('');

  useEffect(() => {
    let active = true;
    publicService.getProperties().then((res) => {
      if (active) setProperties(Array.isArray(res?.data) ? res.data : []);
    }).catch(() => { if (active) setProperties([]); });
    return () => { active = false; };
  }, []);

  // Close widget cleanly when navigating to /app/* staff routes
  useEffect(() => {
    if (location.pathname.startsWith('/app')) {
      setIsOpen(false);
    }
  }, [location.pathname]);

  // Do not render on staff portal routes
  if (location.pathname.startsWith('/app')) {
    return null;
  }

  const handleSubmitNew = async (e) => {
    e.preventDefault();
    setFormError('');
    if (!fullName.trim() || !email.trim() || !phone.trim() || !message.trim()) {
      setFormError('Full name, email, phone/WhatsApp, and message are required.');
      return;
    }
    if (inquiryCategory === 'STAY_EXTENSION' && !bookingReference.trim()) {
      setFormError('Your active Booking Reference (e.g. BFA-202611-0001) is required for a Stay Extension request.');
      return;
    }

    setSending(true);
    try {
      let attachmentPayload = {};
      if (attachmentFile) {
        const b64 = await readFileAsBase64(attachmentFile);
        attachmentPayload = {
          attachmentBase64: b64,
          attachmentFilename: attachmentFile.name,
          attachmentMime: attachmentFile.type,
        };
      }

      const res = await contactService.submitInquiry({
        fullName: fullName.trim(),
        email: email.trim(),
        phone: phone.trim(),
        inquiryDepartment: inquiryCategory,
        inquiryCategory,
        propertyInterest,
        bookingReference: bookingReference.trim() || undefined,
        subject: subject.trim() || undefined,
        message: message.trim(),
        ...attachmentPayload,
      });

      const data = res?.data?.data || res?.data || {};
      setSubmittedResult({
        inquiryReference: data.inquiryReference,
        clientAccessCode: data.clientAccessCode,
        linkedExtensionReference: data.linkedExtensionReference || null,
        linkedExtensionStatus: data.linkedExtensionStatus || null,
        email: email.trim(),
        phone: phone.trim(),
      });
    } catch (err) {
      setFormError(
        err?.response?.data?.message ||
          err?.response?.data?.error ||
          'Unable to submit your request right now. Please verify your details and try again.'
      );
    } finally {
      setSending(false);
    }
  };

  const resetNewForm = () => {
    setSubmittedResult(null);
    setSubject('');
    setMessage('');
    setAttachmentFile(null);
    setFormError('');
  };

  const performLookup = async (refVal, verifierVal) => {
    setTrackError('');
    setExtActionMessage('');
    const cleanRef = (refVal || '').trim().toUpperCase();
    const cleanVer = (verifierVal || '').trim();
    if (!cleanRef || !cleanVer) {
      setTrackError('Enter your Reference (BFA-INQ-... or BFA-EXT-...) and your Access Code.');
      return;
    }

    const payload = { inquiryReference: cleanRef, accessCode: cleanVer };

    setTrackLoading(true);
    try {
      const res = await contactService.lookupByAccessCode(payload);
      const data = res?.data?.data || res?.data;
      setTrackedSession({
        token: data.token,
        inquiry: data.inquiry,
        messages: data.messages || [],
        verifierValue: cleanVer,
      });
    } catch (err) {
      setTrackError(
        err?.response?.data?.message ||
          err?.response?.data?.error ||
          'Could not verify that reference and access code.'
      );
    } finally {
      setTrackLoading(false);
    }
  };

  const handleTrackSubmit = (e) => {
    e.preventDefault();
    performLookup(trackRef, trackVerifier);
  };

  const handleSendFollowUp = async (e) => {
    e.preventDefault();
    if (!replyText.trim() || !trackedSession?.token) return;
    setReplySending(true);
    setTrackError('');
    try {
      await contactService.addClientMessage(trackedSession.token, {
        messageBody: replyText.trim(),
      });
      setReplyText('');
      const refreshed = await contactService.getClientInquiryDetail(trackedSession.token);
      const d = refreshed?.data?.data || refreshed?.data;
      setTrackedSession((prev) => ({
        ...prev,
        inquiry: d.inquiry,
        messages: d.messages || [],
      }));
    } catch (err) {
      setTrackError(err?.response?.data?.message || 'Unable to send reply.');
    } finally {
      setReplySending(false);
    }
  };

  const handleExtensionDecision = async (decision) => {
    const ext = trackedSession?.inquiry?.linkedExtension;
    if (!ext) return;
    setExtActionLoading(true);
    setTrackError('');
    setExtActionMessage('');
    try {
      await extensionService.publicRespond(ext.extension_reference, {
        accessCode: trackedSession.verifierValue,
        bookingReference: trackedSession.inquiry.bookingReference,
        guestEmail: trackedSession.inquiry.clientEmail,
        guestPhone: trackedSession.inquiry.clientPhone,
        decision,
        paymentMethod: extPaymentMethod,
      });
      setExtActionMessage(
        decision === 'ACCEPTED'
          ? 'Quotation accepted! You may now submit payment proof or pay at front desk.'
          : 'Quotation declined.'
      );
      const refreshed = await contactService.getClientInquiryDetail(trackedSession.token);
      const d = refreshed?.data?.data || refreshed?.data;
      setTrackedSession((prev) => ({ ...prev, inquiry: d.inquiry, messages: d.messages || [] }));
    } catch (err) {
      setTrackError(err?.response?.data?.message || 'Unable to submit quotation response.');
    } finally {
      setExtActionLoading(false);
    }
  };

  const handleUploadExtProof = async (e) => {
    e.preventDefault();
    const ext = trackedSession?.inquiry?.linkedExtension;
    if (!ext) return;
    setExtActionLoading(true);
    setTrackError('');
    setExtActionMessage('');
    try {
      let proofPayload = {};
      if (extProofFile) {
        const b64 = await readFileAsBase64(extProofFile);
        proofPayload = {
          proofBase64: b64,
          proofFileName: extProofFile.name,
          proofMimeType: extProofFile.type,
        };
      }
      await extensionService.publicPaymentProof(ext.extension_reference, {
        accessCode: trackedSession.verifierValue,
        bookingReference: trackedSession.inquiry.bookingReference,
        guestEmail: trackedSession.inquiry.clientEmail,
        guestPhone: trackedSession.inquiry.clientPhone,
        paymentMethod: extPaymentMethod,
        transactionRef: extTxRef.trim() || undefined,
        ...proofPayload,
      });
      setExtTxRef('');
      setExtProofFile(null);
      setExtActionMessage('Payment proof submitted! Front Office will verify and confirm your extended checkout.');
      const refreshed = await contactService.getClientInquiryDetail(trackedSession.token);
      const d = refreshed?.data?.data || refreshed?.data;
      setTrackedSession((prev) => ({ ...prev, inquiry: d.inquiry, messages: d.messages || [] }));
    } catch (err) {
      setTrackError(err?.response?.data?.message || 'Unable to upload payment proof.');
    } finally {
      setExtActionLoading(false);
    }
  };

  const linkedExt = trackedSession?.inquiry?.linkedExtension;

  return (
    <div className="bfa-floating-chat-root">
      {isOpen && (
        <div className="bfa-chat-window bfa-contact-desk-window" role="dialog" aria-label="BFA Guest Contact Desk">
          {/* Header */}
          <div className="bfa-chat-header">
            <div className="bfa-chat-header-info">
              <div className="bfa-chat-avatar-badge">
                <span className="bfa-status-indicator" />
                BFA
              </div>
              <div>
                <h4 className="bfa-chat-title">Guest Contact Desk</h4>
                <p className="bfa-chat-subtitle">Direct Manager & Front Office Support</p>
              </div>
            </div>
            <button
              type="button"
              className="bfa-chat-close-btn"
              onClick={() => setIsOpen(false)}
              aria-label="Minimize Contact Desk"
              title="Minimize"
            >
              ✕
            </button>
          </div>

          {/* Navigation Tabs */}
          <div className="bfa-desk-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'NEW'}
              className={`bfa-desk-tab ${activeTab === 'NEW' ? 'active' : ''}`}
              onClick={() => setActiveTab('NEW')}
            >
              New Request
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'TRACK'}
              className={`bfa-desk-tab ${activeTab === 'TRACK' ? 'active' : ''}`}
              onClick={() => setActiveTab('TRACK')}
            >
              Track Enquiry / Extension
            </button>
          </div>

          {/* Body */}
          <div className="bfa-chat-body">
            {activeTab === 'NEW' ? (
              submittedResult ? (
                <div className="bfa-chat-success">
                  <div className="bfa-success-icon">✓</div>
                  <h4>Dispatched to Management</h4>
                  <p>
                    Reference: <strong>{submittedResult.inquiryReference}</strong>
                  </p>
                  {submittedResult.clientAccessCode && (
                    <div className="bfa-desk-code-box">
                      <span>Access Code: <strong>{submittedResult.clientAccessCode}</strong></span>
                      <button
                        type="button"
                        className="bfa-desk-copy-btn"
                        onClick={() => {
                          navigator.clipboard?.writeText(submittedResult.clientAccessCode);
                          setCopiedCode(true);
                          setTimeout(() => setCopiedCode(false), 2000);
                        }}
                      >
                        {copiedCode ? 'Copied' : 'Copy'}
                      </button>
                    </div>
                  )}
                  {submittedResult.linkedExtensionReference && (
                    <div className="bfa-desk-ext-pill">
                      Stay Extension Ref: <strong>{submittedResult.linkedExtensionReference}</strong> ({submittedResult.linkedExtensionStatus})
                    </div>
                  )}
                  <div className="bfa-desk-success-actions">
                    <button
                      type="button"
                      className="bfa-chat-submit-btn"
                      onClick={() => {
                        setTrackRef(submittedResult.inquiryReference);
                        setTrackVerifier(submittedResult.clientAccessCode || submittedResult.email);
                        setActiveTab('TRACK');
                        performLookup(
                          submittedResult.inquiryReference,
                          submittedResult.clientAccessCode || submittedResult.email
                        );
                      }}
                    >
                      Track This Request →
                    </button>
                    <button type="button" className="bfa-chat-reset-btn" onClick={resetNewForm}>
                      Submit Another Request
                    </button>
                  </div>
                </div>
              ) : (
                <form onSubmit={handleSubmitNew} className="bfa-chat-form">
                  <div className="bfa-form-group-compact">
                    <label>Category *</label>
                    <select value={inquiryCategory} onChange={(e) => setInquiryCategory(e.target.value)}>
                      {CATEGORY_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  {inquiryCategory === 'STAY_EXTENSION' && (
                    <div className="bfa-desk-info-note">
                      Stay extensions are strictly limited to <strong>1 additional night</strong> at your approved booking rate and require Manager approval before checkout is updated.
                    </div>
                  )}

                  <div className="bfa-desk-two-col">
                    <div className="bfa-form-group-compact">
                      <label>Full Name *</label>
                      <input
                        type="text"
                        placeholder="e.g. Adebayo Adeleke"
                        value={fullName}
                        onChange={(e) => setFullName(e.target.value)}
                        required
                      />
                    </div>
                    <div className="bfa-form-group-compact">
                      <label>Phone / WhatsApp *</label>
                      <input
                        type="tel"
                        placeholder="+234 803..."
                        value={phone}
                        onChange={(e) => setPhone(e.target.value)}
                        required
                      />
                    </div>
                  </div>

                  <div className="bfa-desk-two-col">
                    <div className="bfa-form-group-compact">
                      <label>Email Address *</label>
                      <input
                        type="email"
                        placeholder="you@example.com"
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        required
                      />
                    </div>
                    <div className="bfa-form-group-compact">
                      <label>Residence</label>
                      <select value={propertyInterest} onChange={(e) => setPropertyInterest(e.target.value)}>
                        <option value="ALL">All Residences / General</option>
                        {properties.map((property) => (
                          <option key={property.id} value={String(property.id)}>
                            {property.name}{property.address ? ` (${property.address})` : ''}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div className="bfa-form-group-compact">
                    <label>
                      Booking Reference {inquiryCategory === 'STAY_EXTENSION' ? '*' : '(Optional)'}
                    </label>
                    <input
                      type="text"
                      placeholder="e.g. BFA-202611-0001"
                      value={bookingReference}
                      onChange={(e) => setBookingReference(e.target.value)}
                      required={inquiryCategory === 'STAY_EXTENSION'}
                    />
                  </div>

                  <div className="bfa-form-group-compact">
                    <label>Subject (Optional)</label>
                    <input
                      type="text"
                      placeholder="Short summary of your request"
                      value={subject}
                      onChange={(e) => setSubject(e.target.value)}
                    />
                  </div>

                  <div className="bfa-form-group-compact">
                    <label>Message / Details *</label>
                    <textarea
                      rows={3}
                      placeholder={
                        inquiryCategory === 'STAY_EXTENSION'
                          ? 'Briefly explain your 1-night stay extension request...'
                          : 'How can our management & front-office team assist you?'
                      }
                      value={message}
                      onChange={(e) => setMessage(e.target.value)}
                      required
                    />
                  </div>

                  <div className="bfa-form-group-compact">
                    <label>Attachment (Optional — JPG/PNG/PDF, max 10MB)</label>
                    <div className="bfa-desk-upload-row">
                      <label className="bfa-desk-upload-btn">
                        <span>📎 {attachmentFile ? 'Change File' : 'Upload File'}</span>
                        <input
                          type="file"
                          accept=".jpg,.jpeg,.png,.webp,.pdf"
                          onChange={(e) => setAttachmentFile(e.target.files?.[0] || null)}
                          className="bfa-desk-file-hidden"
                        />
                      </label>
                      <span className="bfa-desk-upload-name">
                        {attachmentFile ? attachmentFile.name : 'No file selected'}
                      </span>
                      {attachmentFile && (
                        <button
                          type="button"
                          className="bfa-desk-upload-clear"
                          onClick={() => setAttachmentFile(null)}
                          aria-label="Remove attachment"
                        >
                          ✕
                        </button>
                      )}
                    </div>
                  </div>

                  {formError && <div className="bfa-desk-error">{formError}</div>}

                  <button type="submit" className="bfa-chat-submit-btn" disabled={sending}>
                    {sending ? 'Dispatching...' : 'Send to Contact Desk →'}
                  </button>
                </form>
              )
            ) : !trackedSession ? (
              <form onSubmit={handleTrackSubmit} className="bfa-chat-form">
                <div className="bfa-chat-welcome-banner">
                  <span className="bfa-welcome-tag">Track Status & Replies</span>
                  <p className="bfa-welcome-sub">
                    Enter your Enquiry or Stay Extension reference and the Access Code provided when you submitted your request.
                  </p>
                </div>
                <div className="bfa-form-group-compact">
                  <label>Reference Number *</label>
                  <input
                    type="text"
                    placeholder="BFA-INQ-2026-00001 or BFA-EXT-2026-00001"
                    value={trackRef}
                    onChange={(e) => setTrackRef(e.target.value)}
                    required
                  />
                </div>
                <div className="bfa-form-group-compact">
                  <label>Access Code *</label>
                  <input
                    type="text"
                    placeholder="Enter your 12-character Access Code"
                    value={trackVerifier}
                    onChange={(e) => setTrackVerifier(e.target.value)}
                    required
                  />
                </div>
                {trackError && <div className="bfa-desk-error">{trackError}</div>}
                <button type="submit" className="bfa-chat-submit-btn" disabled={trackLoading}>
                  {trackLoading ? 'Verifying...' : 'Look Up Request →'}
                </button>
              </form>
            ) : (
              <div className="bfa-desk-track-view">
                <div className="bfa-desk-track-head">
                  <div>
                    <div className="bfa-desk-ref">{trackedSession.inquiry.inquiryReference}</div>
                    <div className="bfa-desk-meta">
                      {trackedSession.inquiry.inquiryCategory} • Status:{' '}
                      <span className="bfa-desk-status-pill">{trackedSession.inquiry.status}</span>
                    </div>
                    {trackedSession.inquiry.claimedByManagerName && (
                      <div className="bfa-desk-meta">
                        Handled by: <strong>{trackedSession.inquiry.claimedByManagerName}</strong>
                      </div>
                    )}
                  </div>
                  <button
                    type="button"
                    className="bfa-desk-switch-btn"
                    onClick={() => setTrackedSession(null)}
                  >
                    Switch
                  </button>
                </div>

                {linkedExt && (
                  <div className="bfa-desk-ext-card">
                    <div className="bfa-desk-ext-card-title">
                      Stay Extension {linkedExt.extension_reference}
                      <span className="bfa-desk-status-pill">{linkedExt.status}</span>
                    </div>
                    <div className="bfa-desk-meta">
                      {linkedExt.property_name} • Unit {linkedExt.unit_name} (#{linkedExt.unit_number})
                    </div>
                    <div className="bfa-desk-meta">
                      Checkout: {String(linkedExt.original_check_out_date).slice(0, 10)} →{' '}
                      <strong>{String(linkedExt.requested_check_out_date).slice(0, 10)}</strong> (+1 night)
                    </div>
                    <div className="bfa-desk-meta">
                      Total Quotation: <strong>₦{Number(linkedExt.extension_total_amount).toLocaleString()}</strong> (Payment: {linkedExt.payment_status})
                    </div>

                    {linkedExt.status === 'APPROVED_AWAITING_GUEST' && (
                      <div className="bfa-desk-ext-actions">
                        <select
                          value={extPaymentMethod}
                          onChange={(e) => setExtPaymentMethod(e.target.value)}
                          className="bfa-desk-inline-select"
                        >
                          <option value="BANK_TRANSFER">Bank Transfer</option>
                          <option value="PAY_AT_PROPERTY">Pay at Property</option>
                        </select>
                        <div className="bfa-desk-btn-row">
                          <button
                            type="button"
                            disabled={extActionLoading}
                            className="bfa-desk-accept-btn"
                            onClick={() => handleExtensionDecision('ACCEPTED')}
                          >
                            Accept Quotation
                          </button>
                          <button
                            type="button"
                            disabled={extActionLoading}
                            className="bfa-desk-decline-btn"
                            onClick={() => handleExtensionDecision('DECLINED')}
                          >
                            Decline
                          </button>
                        </div>
                      </div>
                    )}

                    {linkedExt.status === 'GUEST_ACCEPTED_AWAITING_PAYMENT' && (
                      <form onSubmit={handleUploadExtProof} className="bfa-desk-ext-actions">
                        <input
                          type="text"
                          placeholder="Transfer / Receipt Reference"
                          value={extTxRef}
                          onChange={(e) => setExtTxRef(e.target.value)}
                        />
                        <div className="bfa-desk-upload-row">
                          <label className="bfa-desk-upload-btn">
                            <span>📎 {extProofFile ? 'Change Proof' : 'Upload Receipt'}</span>
                            <input
                              type="file"
                              accept=".jpg,.jpeg,.png,.webp"
                              onChange={(e) => setExtProofFile(e.target.files?.[0] || null)}
                              className="bfa-desk-file-hidden"
                            />
                          </label>
                          <span className="bfa-desk-upload-name">
                            {extProofFile ? extProofFile.name : 'No file selected'}
                          </span>
                          {extProofFile && (
                            <button
                              type="button"
                              className="bfa-desk-upload-clear"
                              onClick={() => setExtProofFile(null)}
                              aria-label="Remove proof file"
                            >
                              ✕
                            </button>
                          )}
                        </div>
                        <button type="submit" disabled={extActionLoading} className="bfa-desk-accept-btn">
                          {extActionLoading ? 'Uploading...' : 'Submit Extension Payment Proof'}
                        </button>
                      </form>
                    )}
                  </div>
                )}

                {extActionMessage && <div className="bfa-desk-success-msg">{extActionMessage}</div>}
                {trackError && <div className="bfa-desk-error">{trackError}</div>}

                <div className="bfa-desk-thread">
                  <div className="bfa-desk-msg guest">
                    <div className="bfa-desk-msg-sender">{trackedSession.inquiry.clientName}</div>
                    <div>{trackedSession.inquiry.inquiryMessage}</div>
                  </div>
                  {(trackedSession.messages || []).map((m) => (
                    <div
                      key={m.id}
                      className={`bfa-desk-msg ${m.sender_type === 'CLIENT' ? 'guest' : 'staff'}`}
                    >
                      <div className="bfa-desk-msg-sender">
                        {m.sender_display_name || m.sender_type}
                      </div>
                      <div>{m.message_body}</div>
                    </div>
                  ))}
                </div>

                <form onSubmit={handleSendFollowUp} className="bfa-desk-reply-form">
                  <input
                    type="text"
                    placeholder="Write a follow-up message..."
                    value={replyText}
                    onChange={(e) => setReplyText(e.target.value)}
                    required
                  />
                  <button type="submit" disabled={replySending}>
                    {replySending ? '...' : 'Send'}
                  </button>
                </form>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Floating Toggle Button */}
      <button
        type="button"
        className={`bfa-floating-chat-trigger ${isOpen ? 'active' : ''}`}
        onClick={() => setIsOpen((prev) => !prev)}
        aria-label="Toggle BFA Guest Contact Desk"
        aria-expanded={isOpen}
      >
        <span className="bfa-trigger-icon">{isOpen ? '✕' : '💬'}</span>
        <span className="bfa-trigger-label">Contact Desk</span>
        <span className="bfa-trigger-dot" />
      </button>
    </div>
  );
};

export default FloatingChatWidget;
