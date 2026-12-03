jest.mock('../src/db/pool', () => ({
  query: jest.fn(),
}));

const pool = require('../src/db/pool');
const FinancialService = require('../src/modules/financial/financial.service');
const FinancialAttributionService = require('../src/modules/financial/financialAttribution.service');
const EmployeePerformanceService = require('../src/modules/employees/employeePerformance.service');
const EmployeesRepository = require('../src/modules/employees/employees.repository');
const EmployeeActivitiesRepository = require('../src/modules/employees/employeeActivities.repository');
const EmployeeEvaluationsRepository = require('../src/modules/employees/employeeEvaluations.repository');

describe('Financial Overview Attribution, RBAC & Performance Integration', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test('1-4. STAFF, RECEPTIONIST, AGENT receive strictly personal contribution and cannot spoof staffUserId or propertyId', async () => {
    pool.query.mockImplementation(async (sql, params) => {
      if (sql.includes('SUM(CASE WHEN pt.parent_transaction_id IS NULL')) {
        if (sql.includes('TO_CHAR')) {
          return [{ bucket: '2026-12', gross_collected: '150000.00', total_refunded: '20000.00' }];
        }
        return [{ gross_collected: '150000.00', total_refunded: '20000.00', pending_payments: '50000.00', successful_payment_count: 2 }];
      }
      if (sql.includes('COUNT(r.id)::int AS total_bookings')) {
        return [{
          total_bookings: 3,
          successful_bookings: 2,
          completed_stays: 1,
          cancelled_bookings: 1,
          booked_value: '200000.00',
          paid_on_bookings: '130000.00',
          cancelled_value: '50000.00',
        }];
      }
      if (sql.includes('TO_CHAR(r.check_in_date')) {
        return [{ bucket: '2026-12', booked_value: '200000.00' }];
      }
      if (sql.includes('FROM reservations r') && sql.includes('LIMIT 50')) {
        return [{
          id: 10,
          reservation_code: 'RES-10',
          property_id: 1,
          property_name: 'Grand Horizon Tower',
          tenant_name: 'Ada Obi',
          check_in_date: '2026-12-01',
          check_out_date: '2026-12-03',
          status: 'CHECKED_OUT',
          payment_status: 'PAID',
          total_amount: '150000.00',
          paid_amount: '130000.00',
        }];
      }
      return [];
    });

    for (const user of [
      { id: 5, name: 'David Kalu', role: 'STAFF', propertyId: 1 },
      { id: 4, name: 'Elena Ramos', role: 'RECEPTIONIST', propertyId: 1 },
      { id: 6, name: 'Alexander Wright', role: 'AGENT', agentId: 1 },
    ]) {
      // Attempt to spoof staffUserId=2 (Admin) and propertyId=99
      const res = await FinancialService.getOverview({
        staffUserId: 2,
        propertyId: 99,
        fromDate: '2026-12-01',
        toDate: '2026-12-31',
        user,
      });

      expect(res.scope).toBe('PERSONAL');
      expect(res.isPersonalView).toBe(true);
      expect(res.employee.userId).toBe(user.id);
      expect(res.kpis.grossCollected).toBe(150000);
      expect(res.kpis.totalRefunded).toBe(20000);
      expect(res.kpis.netCollections).toBe(130000);
      expect(res.kpis.bookedValue).toBe(200000);
      expect(res.kpis.outstandingValue).toBe(70000);
      expect(res.kpis.pendingPayments).toBe(50000);
      expect(res.kpis.successfulBookingsCount).toBe(2);
      expect(res.kpis.completedStaysCount).toBe(1);
      expect(res.kpis.cancelledBookingsCount).toBe(1);
      // Must never leak company-wide fields
      expect(res.kpis.approvedExpenses).toBeUndefined();
      expect(res.kpis.netProfit).toBeUndefined();
      expect(res.categoryBreakdown).toBeUndefined();
      expect(res.unattributedSummary).toBeUndefined();
    }
  });

  test('5-9. SUPER_ADMIN is strictly blocked (403); MANAGER/OPERATIONS_MANAGER are property-scoped; ADMIN/OWNER can filter staff', async () => {
    const superAdmin = { id: 1, role: 'SUPER_ADMIN' };
    await expect(FinancialService.getOverview({ user: superAdmin })).rejects.toThrow(/SUPER_ADMIN/);
    await expect(FinancialAttributionService.getStaffOptions(superAdmin)).rejects.toThrow(/SUPER_ADMIN/);

    // Staff cannot list other staff options
    await expect(FinancialAttributionService.getStaffOptions({ id: 5, role: 'STAFF', propertyId: 1 })).rejects.toThrow(/Access denied/);

    // Manager scoped to property 1 cannot filter property 2 or staff from property 2
    const managerProp1 = { id: 3, role: 'MANAGER', propertyId: 1 };
    await expect(FinancialService.getOverview({ propertyId: 2, user: managerProp1 })).rejects.toThrow(/authorization for this property/);

    pool.query.mockResolvedValueOnce([
      { id: 9, name: 'Other Staff', email: 'other@bfa.com', role: 'STAFF', property_id: 2, agent_id: null },
    ]);
    await expect(FinancialService.getOverview({ staffUserId: 9, user: managerProp1 })).rejects.toThrow(/outside your authorized property scope/);

    // ADMIN filtering a valid staff member returns STAFF_FILTERED
    pool.query.mockImplementation(async (sql) => {
      if (sql.includes('FROM users u') && sql.includes('WHERE u.id = ?')) {
        return [{ id: 4, name: 'Elena Ramos', email: 'receptionist@bfa.com', role: 'RECEPTIONIST', property_id: 1, agent_id: null }];
      }
      return [];
    });
    const adminFiltered = await FinancialService.getOverview({
      staffUserId: 4,
      fromDate: '2026-12-01',
      toDate: '2026-12-31',
      user: { id: 2, role: 'ADMIN' },
    });
    expect(adminFiltered.scope).toBe('STAFF_FILTERED');
    expect(adminFiltered.selectedStaff.userId).toBe(4);
  });

  test('10-11. Performance evaluation integrates financial contribution and blocks SUPER_ADMIN & cross-staff peeking', async () => {
    jest.spyOn(EmployeesRepository, 'findById').mockResolvedValue({
      id: 3,
      user_id: 4,
      employee_code: 'BFA-EMP-003',
      full_name: 'Elena Ramos',
      department: 'FRONT_DESK',
      job_title: 'Receptionist',
      employment_status: 'ACTIVE',
      property_id: 1,
    });
    jest.spyOn(EmployeeActivitiesRepository, 'getSummary').mockResolvedValue({ totalActivities: 5, byCategory: {} });
    jest.spyOn(EmployeeEvaluationsRepository, 'findAll').mockResolvedValue({ evaluations: [] });

    pool.query.mockImplementation(async (sql) => {
      if (sql.includes('SELECT id, role, agent_id FROM users')) {
        return [{ id: 4, role: 'RECEPTIONIST', agent_id: null }];
      }
      if (sql.includes('SUM(CASE WHEN pt.parent_transaction_id IS NULL') && !sql.includes('TO_CHAR')) {
        return [{ gross_collected: '100000.00', total_refunded: '10000.00', pending_payments: '0.00', successful_payment_count: 1 }];
      }
      if (sql.includes('COUNT(r.id)::int AS total_bookings')) {
        return [{
          total_bookings: 2,
          successful_bookings: 2,
          completed_stays: 1,
          cancelled_bookings: 0,
          booked_value: '120000.00',
          paid_on_bookings: '90000.00',
          cancelled_value: '0.00',
        }];
      }
      return [];
    });

    // Staff #5 cannot view Employee #3 (user_id 4)
    await expect(
      EmployeePerformanceService.getEmployeePerformance(3, { requestingUser: { id: 5, role: 'STAFF', propertyId: 1 } })
    ).rejects.toThrow(/only view your own performance/);

    // SUPER_ADMIN gets financialContribution: null
    const superPerf = await EmployeePerformanceService.getEmployeePerformance(3, {
      requestingUser: { id: 1, role: 'SUPER_ADMIN' },
    });
    expect(superPerf.financialContribution).toBeNull();

    // ADMIN / OWNER / self gets financialContribution populated
    const adminPerf = await EmployeePerformanceService.getEmployeePerformance(3, {
      fromDate: '2026-12-01',
      toDate: '2026-12-31',
      requestingUser: { id: 2, role: 'ADMIN' },
    });
    expect(adminPerf.financialContribution).toBeTruthy();
    expect(adminPerf.financialContribution.netCollections).toBe(90000);
    expect(adminPerf.financialContribution.bookedValue).toBe(120000);
    expect(adminPerf.financialContribution.successfulBookingsCount).toBe(2);
    expect(adminPerf.financialContribution.completedStaysCount).toBe(1);
  });
});
