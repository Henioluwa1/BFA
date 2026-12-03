import React from 'react';
import {
  Zap,
  Wifi,
  ShieldCheck,
  Headphones,
  KeyRound,
  Building2,
} from 'lucide-react';
import { resolveMediaUrl } from '../../../services/api';
import './HospitalityIntroSection.css';

/**
 * HospitalityIntroSection — 2-Column Editorial Architectural Specification Split
 */
export default function HospitalityIntroSection({ properties = [] }) {
  const featuredProp = properties.find((p) => p.is_featured_hero) || properties[0];
  const featuredPhotoUrl = featuredProp ? resolveMediaUrl(featuredProp.primary_photo_url || featuredProp.main_photo) : '';
  const pillars = [
    {
      num: '01',
      icon: <Zap size={18} aria-hidden="true" />,
      title: 'Dual-Grid Uninterrupted Power',
      description:
        'Industrial Cummins diesel generation coupled to high-capacity solar inverter systems guarantees constant power across all residences.',
    },
    {
      num: '02',
      icon: <Wifi size={18} aria-hidden="true" />,
      title: 'Enterprise Dedicated Fiber Wi-Fi 6',
      description:
        'Dedicated high-bandwidth fiber connectivity in every suite, engineered for remote corporate executive workflows and HD streaming.',
    },
    {
      num: '03',
      icon: <ShieldCheck size={18} aria-hidden="true" />,
      title: 'Cryptographic Stay Verification',
      description:
        'Front-desk verified payment reconciliation with electronic key codes revealed only upon authorized confirmation.',
    },
    {
      num: '04',
      icon: <Headphones size={18} aria-hidden="true" />,
      title: '24/7 Resident Concierge Dispatch',
      description:
        'Direct round-the-clock access to on-site property management, prompt maintenance technicians, and airport chauffeur transfers.',
    },
  ];

  return (
    <section className="bfa-intro-section" aria-label="BFA Hospitality Standards">
      <div className="bfa-intro-container">
        <div className="bfa-intro-editorial-split">
          {/* Left Column: Editorial Headline + Architectural Photo + Protocol */}
          <div className="bfa-intro-left-col">
            <h2 className="bfa-intro-serif-title">
              Engineered for Reliability, <em>Privacy</em>, and Restful Living
            </h2>
            <p className="bfa-intro-lead">
              Every BFA residence is purpose-built for total infrastructural autonomy and discreet executive hospitality in Akure.
            </p>

            <div className="bfa-intro-photo-frame">
              {featuredPhotoUrl ? (
                <img
                  src={featuredPhotoUrl}
                  alt={featuredProp?.name ? `${featuredProp.name} exterior` : 'BFA Apartments residence'}
                  className="bfa-intro-photo"
                  loading="lazy"
                  decoding="async"
                />
              ) : (
                <div style={{ minHeight: 280, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', background: 'linear-gradient(135deg, #0f172a 0%, #1e293b 100%)', color: '#e2e8f0', gap: '0.5rem' }}>
                  <Building2 size={36} />
                  <span style={{ fontSize: '0.9rem', fontWeight: 600 }}>{featuredProp?.name || 'BFA Apartments'}</span>
                </div>
              )}
            </div>

            <div className="bfa-intro-protocol-banner">
              <div className="bfa-protocol-left">
                <KeyRound className="bfa-protocol-icon" size={20} aria-hidden="true" />
                <div>
                  <h4 className="bfa-protocol-heading">Discreet Front-Desk Check-In Protocol</h4>
                  <p className="bfa-protocol-text">
                    Every reservation undergoes payment verification by an assigned front-office receptionist before electronic key passcodes are activated.
                  </p>
                </div>
              </div>
              <span className="bfa-protocol-tag">Verified Stays Only</span>
            </div>
          </div>

          {/* Right Column: Numbered 01–04 Architectural Specification Ledger */}
          <div className="bfa-intro-specs-ledger">
            {pillars.map((pillar) => (
              <div key={pillar.num} className="bfa-intro-spec-row">
                <div className="bfa-spec-num-col">
                  <div className="bfa-spec-icon">{pillar.icon}</div>
                </div>
                <div className="bfa-spec-body">
                  <h3 className="bfa-pillar-title">{pillar.title}</h3>
                  <p className="bfa-pillar-desc">{pillar.description}</p>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}
