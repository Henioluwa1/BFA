/**
 * Authoritative BFA Operational Responsibility Catalogue
 * Built strictly from existing BFA backend modules, routes, and RBAC capabilities.
 */

const OPERATIONS_CATALOGUE = [
  // ── Property & Apartment Management ──
  {
    key: 'PROPERTY_ADMIN_GOVERNANCE',
    name: 'Property & Rate Administration',
    category: 'Property & Apartment Management',
    description: 'Manage property records, pricing rate approvals, and system-wide property configuration.',
    moduleRoute: '/app/properties',
    allowedRoles: ['ADMIN'],
    isDelegable: true,
    requiresPropertyScope: false,
  },
  {
    key: 'PROPERTY_SUBMISSIONS_MEDIA',
    name: 'Property Content & Media Submissions',
    category: 'Property & Apartment Management',
    description: 'Submit and manage property architectural photos, media galleries, and content updates.',
    moduleRoute: '/app/properties',
    allowedRoles: ['ADMIN', 'OPERATIONS_MANAGER', 'MANAGER'],
    isDelegable: true,
    requiresPropertyScope: true,
  },
  {
    key: 'APARTMENT_UNIT_MANAGEMENT',
    name: 'Apartment Unit Management & Readiness',
    category: 'Property & Apartment Management',
    description: 'Oversee apartment unit inventory, unit galleries, specifications, and readiness status.',
    moduleRoute: '/app/apartments',
    allowedRoles: ['ADMIN', 'OPERATIONS_MANAGER', 'MANAGER'],
    isDelegable: true,
    requiresPropertyScope: true,
  },

  // ── Reservations & Bookings ──
  {
    key: 'RESERVATIONS_MANAGEMENT',
    name: 'Reservations & Booking Lifecycle',
    category: 'Reservations & Bookings',
    description: 'Review, confirm, modify, and manage guest reservations and booking details.',
    moduleRoute: '/app/reservations',
    allowedRoles: ['ADMIN', 'OPERATIONS_MANAGER', 'MANAGER'],
    isDelegable: true,
    requiresPropertyScope: true,
  },
  {
    key: 'BOOKING_AUTHENTICATION',
    name: 'Booking Verification & Access Key Control',
    category: 'Reservations & Bookings',
    description: 'Verify booking authenticity tokens and manage electronic check-in key activation.',
    moduleRoute: '/app/front-office',
    allowedRoles: ['ADMIN', 'OPERATIONS_MANAGER', 'MANAGER'],
    isDelegable: true,
    requiresPropertyScope: true,
  },
  {
    key: 'AGENT_COMMISSIONS',
    name: 'Agent & Partner Commissions',
    category: 'Reservations & Bookings',
    description: 'Supervise third-party booking agents, partner bookings, and commission settlements.',
    moduleRoute: '/app/agents',
    allowedRoles: ['ADMIN', 'OPERATIONS_MANAGER', 'MANAGER'],
    isDelegable: true,
    requiresPropertyScope: false,
  },

  // ── Front Office, Check-In/Out & Extensions ──
  {
    key: 'FRONT_OFFICE_OPERATIONS',
    name: 'Front Office Daily Desk & Allocation',
    category: 'Front Office Operations',
    description: 'Coordinate daily front-office arrivals, receptionist assignments, and guest desk workflows.',
    moduleRoute: '/app/front-office',
    allowedRoles: ['ADMIN', 'OPERATIONS_MANAGER', 'MANAGER'],
    isDelegable: true,
    requiresPropertyScope: true,
  },
  {
    key: 'CHECK_IN_OUT_MONITORING',
    name: 'Check-In, Check-Out & Live Monitor',
    category: 'Check-In & Check-Out',
    description: 'Monitor live receptionist check-ins, departures, and turnaround handovers.',
    moduleRoute: '/app/receptionist-monitor',
    allowedRoles: ['ADMIN', 'OPERATIONS_MANAGER', 'MANAGER'],
    isDelegable: true,
    requiresPropertyScope: true,
  },
  {
    key: 'OCCUPANCY_AVAILABILITY',
    name: 'Occupancy Calendar & Availability',
    category: 'Occupancy & Availability',
    description: 'Track unit occupancy schedules, room-change requests, and stay availability.',
    moduleRoute: '/app/calendar',
    allowedRoles: ['ADMIN', 'OPERATIONS_MANAGER', 'MANAGER'],
    isDelegable: true,
    requiresPropertyScope: true,
  },
  {
    key: 'GUEST_STAY_EXTENSIONS',
    name: 'Guest Stay Extensions & Overdue Stays',
    category: 'Guest Stay Extensions',
    description: 'Review 1-night stay extension requests, issue quotations, and monitor overdue stays.',
    moduleRoute: '/app/front-office?tab=EXTENSIONS',
    allowedRoles: ['ADMIN', 'OPERATIONS_MANAGER', 'MANAGER'],
    isDelegable: true,
    requiresPropertyScope: true,
  },

  // ── Guest Enquiries & Contact Desk ──
  {
    key: 'CONTACT_DESK_INQUIRIES',
    name: 'Contact Desk Enquiries & SLA Escalations',
    category: 'Guest Enquiries & Contact Desk',
    description: 'Claim and resolve Contact Desk guest enquiries, complaints, and 90-minute SLA escalations.',
    moduleRoute: '/app/front-office?tab=INQUIRIES',
    allowedRoles: ['ADMIN', 'OPERATIONS_MANAGER', 'MANAGER'],
    isDelegable: true,
    requiresPropertyScope: true,
  },
  {
    key: 'GUEST_DIRECTORY_RECORDS',
    name: 'Guest Profiles & Stay Records',
    category: 'Guest Enquiries & Contact Desk',
    description: 'Maintain verified guest profiles, stay histories, and emergency contact documentation.',
    moduleRoute: '/app/guests',
    allowedRoles: ['ADMIN', 'OPERATIONS_MANAGER', 'MANAGER'],
    isDelegable: true,
    requiresPropertyScope: true,
  },

  // ── Payments & Financial Operations ──
  {
    key: 'PAYMENT_VERIFICATION',
    name: 'Payment Verification & Reconciliation',
    category: 'Payment Verification',
    description: 'Verify bank-transfer proofs, reconcile booking/extension payments, and confirm receipts.',
    moduleRoute: '/app/financial',
    allowedRoles: ['ADMIN', 'OPERATIONS_MANAGER', 'MANAGER'],
    isDelegable: true,
    requiresPropertyScope: true,
  },
  {
    key: 'EXPENSES_APPROVAL',
    name: 'Operational Expenses & Payout Approvals',
    category: 'Payment Verification',
    description: 'Create and approve operational expenses, refunds, and vendor disbursements.',
    moduleRoute: '/app/financial',
    allowedRoles: ['ADMIN'],
    isDelegable: true,
    requiresPropertyScope: false,
  },
  {
    key: 'ACCOUNTING_LEDGER_CONTROL',
    name: 'Accounting Ledger, Periods & Posting',
    category: 'Payment Verification',
    description: 'Manage Chart of Accounts, fiscal periods, journal approvals, and subledger reconciliation.',
    moduleRoute: '/app/financial',
    allowedRoles: ['ADMIN'],
    isDelegable: true,
    requiresPropertyScope: false,
  },

  // ── Maintenance, Inspections & Workforce ──
  {
    key: 'MAINTENANCE_OPERATIONS',
    name: 'Maintenance Tickets & Technician Dispatch',
    category: 'Maintenance & Operational Tasks',
    description: 'Triage maintenance issues, verify repair evidence, and dispatch technicians.',
    moduleRoute: '/app/maintenance',
    allowedRoles: ['ADMIN', 'OPERATIONS_MANAGER', 'MANAGER'],
    isDelegable: true,
    requiresPropertyScope: true,
  },
  {
    key: 'UNIT_INSPECTIONS',
    name: 'Turnaround & Unit Inspections',
    category: 'Maintenance & Operational Tasks',
    description: 'Review apartment inspection checklists, cleanliness sign-offs, and damage reports.',
    moduleRoute: '/app/inspections',
    allowedRoles: ['ADMIN', 'OPERATIONS_MANAGER', 'MANAGER'],
    isDelegable: true,
    requiresPropertyScope: true,
  },
  {
    key: 'WORKFORCE_ROSTER_ATTENDANCE',
    name: 'Workforce Roster, Attendance & Leave',
    category: 'Maintenance & Operational Tasks',
    description: 'Manage staff shift rosters, attendance verification, timesheets, and leave reviews.',
    moduleRoute: '/app/workforce',
    allowedRoles: ['ADMIN', 'OPERATIONS_MANAGER', 'MANAGER'],
    isDelegable: true,
    requiresPropertyScope: true,
  },

  // ── Staff Communications, Reports & System Governance ──
  {
    key: 'STAFF_COMMUNICATIONS',
    name: 'Staff Collaboration Chat & Directives',
    category: 'Staff Communications',
    description: 'Lead internal staff channels, operational directives, and cross-team announcements.',
    moduleRoute: '/app/communications',
    allowedRoles: ['ADMIN', 'OPERATIONS_MANAGER', 'MANAGER'],
    isDelegable: true,
    requiresPropertyScope: false,
  },
  {
    key: 'REPORTS_ANALYTICS',
    name: 'Operational Reports & Analytics Export',
    category: 'Reports & Analytics',
    description: 'Generate and export occupancy, revenue, SLA, and operational performance reports.',
    moduleRoute: '/app/reports',
    allowedRoles: ['ADMIN', 'OPERATIONS_MANAGER', 'MANAGER'],
    isDelegable: true,
    requiresPropertyScope: false,
  },
  {
    key: 'SYSTEM_SETTINGS_ACCESS',
    name: 'System Settings, Kiosks & Access Control',
    category: 'System Administration',
    description: 'Configure system settings, register attendance kiosks, and administer staff access.',
    moduleRoute: '/app/settings',
    allowedRoles: ['ADMIN'],
    isDelegable: true,
    requiresPropertyScope: false,
  },

  // ── Owner-Only Non-Delegable Governance ──
  {
    key: 'OWNER_GOVERNANCE',
    name: 'Owner Sovereign Governance & Final Approvals',
    category: 'Owner Governance',
    description: 'Owner-only executive governance, Admin/Manager creation, and final publication authority.',
    moduleRoute: '/app/owner-staff-operations',
    allowedRoles: ['OWNER'],
    isDelegable: false,
    requiresPropertyScope: false,
  },
];

function getOperationByKey(key) {
  return OPERATIONS_CATALOGUE.find((op) => op.key === key) || null;
}

function isRoleEligibleForOperation(role, operation) {
  if (!operation || !operation.isDelegable) return false;
  const upper = String(role || '').toUpperCase();
  const normalized = upper === 'MANAGER' ? 'OPERATIONS_MANAGER' : upper;
  return operation.allowedRoles.includes(upper) || operation.allowedRoles.includes(normalized);
}

module.exports = {
  OPERATIONS_CATALOGUE,
  getOperationByKey,
  isRoleEligibleForOperation,
};
