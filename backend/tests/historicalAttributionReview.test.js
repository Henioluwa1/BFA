jest.mock('../src/db/pool', () => ({
  query: jest.fn(),
  withTransaction: jest.fn(),
}));

const pool = require('../src/db/pool');
const HistoricalAttributionReviewService = require('../src/modules/financial/historicalAttributionReview.service');
const NotificationsService = require('../src/modules/notifications/notifications.service');
const ChatRepository = require('../src/modules/chat/chat.repository');

describe('Historical Attribution Review, Notification Scoping & Chat Governance', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test('SUPER_ADMIN is completely excluded (403) and OWNER is read-only on historical attribution reviews', async () => {
    const superAdmin = { id: 1, role: 'SUPER_ADMIN' };
    await expect(HistoricalAttributionReviewService.getReviewDashboard(superAdmin)).rejects.toThrow(/SUPER_ADMIN/);
    await expect(HistoricalAttributionReviewService.getReviewEvidence(2, superAdmin)).rejects.toThrow(/SUPER_ADMIN/);
    await expect(HistoricalAttributionReviewService.startInvestigation(2, superAdmin)).rejects.toThrow(/SUPER_ADMIN/);
    await expect(HistoricalAttributionReviewService.submitCorrectionProposal(2, {}, superAdmin)).rejects.toThrow(/SUPER_ADMIN/);
    await expect(HistoricalAttributionReviewService.reviewCorrectionProposal(2, { decision: 'APPROVED' }, superAdmin)).rejects.toThrow(/SUPER_ADMIN/);

    // OWNER is read-only (403 on mutations)
    const owner = { id: 7, role: 'OWNER' };
    await expect(HistoricalAttributionReviewService.startInvestigation(2, owner)).rejects.toThrow(/read-only/i);
    await expect(HistoricalAttributionReviewService.submitCorrectionProposal(2, {}, owner)).rejects.toThrow(/read-only/i);
    await expect(HistoricalAttributionReviewService.closeWithoutAttribution(2, { reason: 'No proof found' }, owner)).rejects.toThrow(/read-only/i);
  });

  test('Correction based ONLY on operational assignee is rejected', async () => {
    pool.query.mockImplementation(async (sql) => {
      if (sql.includes('INSERT INTO historical_attribution_reviews')) return [];
      if (sql.includes('SELECT * FROM reservations WHERE id = ?')) {
        return [{ id: 3, property_id: 2, assigned_staff_id: 2, created_by: null, agent_id: null }];
      }
      return [];
    });

    await expect(
      HistoricalAttributionReviewService.submitCorrectionProposal(
        3,
        {
          proposedUserId: 2,
          supportingEvidenceTypes: ['OPERATIONAL_ASSIGNEE'],
          justification: 'Assigned staff claimed the booking later in front office.',
        },
        { id: 2, role: 'ADMIN' }
      )
    ).rejects.toThrow(/operational assignee alone is insufficient evidence/i);
  });

  test('Independent second-person approval blocks self-approval and preserves unattributed history on approval', async () => {
    const executedSql = [];
    const mockConn = {
      query: jest.fn(async (sql) => {
        executedSql.push(sql);
        if (sql.includes('FROM historical_attribution_reviews har') && sql.includes('FOR UPDATE')) {
          return [{
            id: 10,
            review_code: 'REV-00002',
            reservation_id: 2,
            review_status: 'SUBMITTED_FOR_APPROVAL',
            investigator_id: 3,
            proposed_user_id: 4,
            proposed_agent_id: null,
            proposed_allocation_pct: 100,
            proposed_effective_at: '2026-11-13T14:26:33.000Z',
            justification: 'Verified manual booking log reference.',
            property_id: 1,
            reservation_code: 'RES-BFA-1002',
            source: 'DIRECT',
          }];
        }
        if (sql.includes('FROM reservation_financial_attributions') && sql.includes('FOR UPDATE')) {
          return [{ id: 2, reservation_id: 2, attribution_status: 'UNATTRIBUTED', is_active: true }];
        }
        if (sql.includes('INSERT INTO reservation_financial_attributions')) return [{ id: 99 }];
        if (sql.includes('UPDATE historical_attribution_reviews')) return [{ id: 10, review_status: 'APPROVED', approved_attribution_id: 99 }];
        return [];
      }),
    };
    pool.withTransaction.mockImplementation(async (fn) => fn(mockConn));

    // Investigator (#3) cannot approve their own proposal
    await expect(
      HistoricalAttributionReviewService.reviewCorrectionProposal(
        2,
        { decision: 'APPROVED' },
        { id: 3, role: 'OPERATIONS_MANAGER', propertyId: 1 }
      )
    ).rejects.toThrow(/Separation of duties/);

    // Independent approver (#2 ADMIN) succeeds and closes old unattributed record + appends event
    const res = await HistoricalAttributionReviewService.reviewCorrectionProposal(
      2,
      { decision: 'APPROVED', notes: 'Verified independent approval' },
      { id: 2, role: 'ADMIN' }
    );
    expect(res.review_status).toBe('APPROVED');
    expect(executedSql.some((s) => s.includes('UPDATE reservation_financial_attributions') && s.includes('is_active = FALSE'))).toBe(true);
    expect(executedSql.some((s) => s.includes('INSERT INTO reservation_attribution_events') && s.includes('CORRECTION_APPROVED'))).toBe(true);
  });

  test('NotificationsService scopes targeted vs PUBLIC alerts cleanly and ChatRepository restricts group deletion above Manager', async () => {
    pool.query.mockResolvedValueOnce([]).mockResolvedValueOnce([{ unread_count: 0 }]);
    await NotificationsService.getUserNotifications({ user: { id: 5, role: 'STAFF' }, scope: 'PERSONAL' });
    expect(pool.query.mock.calls[0][0]).not.toContain("audience_scope");

    const mockConn = {
      query: jest.fn(async (sql) => {
        if (sql.includes('FROM chat_threads WHERE id = ? FOR UPDATE')) {
          return [[{ id: 5, thread_type: 'GROUP', title: 'Ops Group', status: 'ACTIVE', property_id: 1 }]];
        }
        return [];
      }),
    };
    pool.withTransaction.mockImplementation(async (fn) => fn(mockConn));

    await expect(
      ChatRepository.deleteGroupThread(5, { id: 3, role: 'MANAGER', propertyId: 1 })
    ).rejects.toThrow(/above Manager level/i);
  });
});
