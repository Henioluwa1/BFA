const request = require('supertest');
const app = require('../src/app');
const pool = require('../src/db/pool');
const fs = require('fs');
const path = require('path');

describe('Phase 3 Role-Specific Dashboards Test Suite', () => {
  const tokens = {};
  const password = 'Bfa2026!Secure';
  let turnoverPropertyId = null;
  let turnoverApartmentId = null;

  const roleCredentials = {
    SUPER_ADMIN: 'superadmin@bfa.com',
    ADMIN: 'admin@bfa.com',
    MANAGER: 'manager@bfa.com',
    OPERATIONS_MANAGER: 'operationsmanager@bfa.com',
    RECEPTIONIST: 'receptionist@bfa.com',
    STAFF: 'staff@bfa.com',
    AGENT: 'agent@bfa.com',
    OWNER: 'owner@bfa.com',
  };

  beforeAll(async () => {
    // Authenticate all 8 authoritative roles.
    for (const [role, email] of Object.entries(roleCredentials)) {
      const res = await request(app)
        .post('/api/v1/auth/login')
        .send({ email, password });
      
      expect(res.status).toBe(200);
      expect(res.body?.data?.token).toBeDefined();
      tokens[role] = res.body.data.token;
    }

    const propertyRes = await request(app)
      .post('/api/v1/properties')
      .set('Authorization', `Bearer ${tokens.MANAGER}`)
      .send({
        name: 'Phase 3 Isolated Turnover Property',
        code: `P3-${Date.now().toString().slice(-8)}`,
        address: '2 Isolated Test Road',
        city: 'Akure',
      });
    expect(propertyRes.status).toBe(201);
    turnoverPropertyId = propertyRes.body.data.id;

    const assignmentRes = await request(app)
      .post('/api/v1/properties/assignments')
      .set('Authorization', `Bearer ${tokens.ADMIN}`)
      .send({ userId: 5, propertyId: turnoverPropertyId, isPrimary: false });
    expect(assignmentRes.status).toBe(200);

    const apartmentRes = await request(app)
      .post('/api/v1/apartments')
      .set('Authorization', `Bearer ${tokens.MANAGER}`)
      .send({
        property_id: turnoverPropertyId,
        unit_number: `P3-${Date.now().toString().slice(-6)}`,
        unit_name: 'Isolated Turnover Unit',
        rate_per_night: 100000,
      });
    expect(apartmentRes.status).toBe(201);
    turnoverApartmentId = apartmentRes.body.data.id;
  }, 30000);

  afterAll(async () => {
    if (!turnoverPropertyId) return;
    await pool.query('DELETE FROM user_property_assignments WHERE user_id = ? AND property_id = ?', [5, turnoverPropertyId]);
    await pool.query('DELETE FROM property_review_comments WHERE property_id = ?', [turnoverPropertyId]);
    await pool.query('DELETE FROM property_submissions WHERE property_id = ?', [turnoverPropertyId]);
    await pool.query('DELETE FROM media_assets WHERE entity_type = \'PROPERTY\' AND entity_id = ?', [turnoverPropertyId]);
    await pool.query('DELETE FROM property_amenities WHERE property_id = ?', [turnoverPropertyId]);
    if (turnoverApartmentId) await pool.query('DELETE FROM housekeeping_tasks WHERE apartment_id = ?', [turnoverApartmentId]);
    await pool.query('DELETE FROM apartments WHERE property_id = ?', [turnoverPropertyId]);
    await pool.query('DELETE FROM business_events WHERE property_id = ?', [turnoverPropertyId]).catch(() => {});
    await pool.query('DELETE FROM properties WHERE id = ?', [turnoverPropertyId]);
  });

  describe('1. Role-Based Access Control (RBAC) on Dashboard Data Endpoints', () => {
    test('RECEPTIONIST: Can access front-office stats and only personal financial attribution', async () => {
      // Allowed Front Office endpoints
      const foStatsRes = await request(app)
        .get('/api/v1/front-office/stats')
        .set('Authorization', `Bearer ${tokens.RECEPTIONIST}`);
      expect(foStatsRes.status).toBe(200);
      expect(foStatsRes.body?.data).toHaveProperty('todaysArrivals');
      expect(foStatsRes.body?.data).toHaveProperty('inHouseGuests');

      const arrRes = await request(app)
        .get('/api/v1/front-office/arrivals')
        .set('Authorization', `Bearer ${tokens.RECEPTIONIST}`);
      expect(arrRes.status).toBe(200);

      const depRes = await request(app)
        .get('/api/v1/front-office/departures')
        .set('Authorization', `Bearer ${tokens.RECEPTIONIST}`);
      expect(depRes.status).toBe(200);

      // The overview endpoint returns this user's personal attribution only.
      const finRes = await request(app)
        .get('/api/v1/financial/overview')
        .set('Authorization', `Bearer ${tokens.RECEPTIONIST}`);
      expect(finRes.status).toBe(200);
      expect(finRes.body?.data?.scope).toBe('PERSONAL');
      expect(finRes.body?.data?.isPersonalView).toBe(true);
    });

    test('STAFF: Can access maintenance stats and only personal financial attribution', async () => {
      // Allowed Maintenance stats
      const maintRes = await request(app)
        .get('/api/v1/maintenance/stats')
        .set('Authorization', `Bearer ${tokens.STAFF}`);
      expect(maintRes.status).toBe(200);
      const maintOverview = maintRes.body?.data?.overview || maintRes.body?.data;
      expect(maintOverview).toHaveProperty('open');

      // Forbidden Front Office (HTTP 403)
      const foRes = await request(app)
        .get('/api/v1/front-office/stats')
        .set('Authorization', `Bearer ${tokens.STAFF}`);
      expect(foRes.status).toBe(403);

      // The overview endpoint returns this user's personal attribution only.
      const finRes = await request(app)
        .get('/api/v1/financial/overview')
        .set('Authorization', `Bearer ${tokens.STAFF}`);
      expect(finRes.status).toBe(200);
      expect(finRes.body?.data?.scope).toBe('PERSONAL');
      expect(finRes.body?.data?.isPersonalView).toBe(true);
    });

    test('AGENT: Strictly isolated; only personal financial attribution and no front-office stats', async () => {
      // Forbidden Front Office (HTTP 403)
      const foRes = await request(app)
        .get('/api/v1/front-office/stats')
        .set('Authorization', `Bearer ${tokens.AGENT}`);
      expect(foRes.status).toBe(403);

      // The overview endpoint returns this user's personal attribution only.
      const finRes = await request(app)
        .get('/api/v1/financial/overview')
        .set('Authorization', `Bearer ${tokens.AGENT}`);
      expect(finRes.status).toBe(200);
      expect(finRes.body?.data?.scope).toBe('PERSONAL');
      expect(finRes.body?.data?.isPersonalView).toBe(true);

      // Allowed commissions summary
      const commRes = await request(app)
        .get('/api/v1/commissions/summary')
        .set('Authorization', `Bearer ${tokens.AGENT}`);
      expect([200, 404]).toContain(commRes.status);
    });

    test('OWNER: Can access financial overview, front-office stats, and maintenance stats', async () => {
      const finRes = await request(app)
        .get('/api/v1/financial/overview')
        .set('Authorization', `Bearer ${tokens.OWNER}`);
      expect(finRes.status).toBe(200);
      expect(finRes.body?.data).toHaveProperty('kpis');
      expect(finRes.body?.data?.kpis).toHaveProperty('grossCollected');

      const foRes = await request(app)
        .get('/api/v1/front-office/stats')
        .set('Authorization', `Bearer ${tokens.OWNER}`);
      expect(foRes.status).toBe(200);

      const maintRes = await request(app)
        .get('/api/v1/maintenance/stats')
        .set('Authorization', `Bearer ${tokens.OWNER}`);
      expect(maintRes.status).toBe(200);
    });

    test('ADMIN and OPERATIONS_MANAGER can view authorized financials; MANAGER cannot', async () => {
      for (const role of ['ADMIN', 'OPERATIONS_MANAGER']) {
        const foRes = await request(app)
          .get('/api/v1/front-office/stats')
          .set('Authorization', `Bearer ${tokens[role]}`);
        expect(foRes.status).toBe(200);

        const finRes = await request(app)
          .get('/api/v1/financial/overview')
          .set('Authorization', `Bearer ${tokens[role]}`);
        expect(finRes.status).toBe(200);

        const maintRes = await request(app)
          .get('/api/v1/maintenance/stats')
          .set('Authorization', `Bearer ${tokens[role]}`);
        expect(maintRes.status).toBe(200);
      }

      const managerFinancialRes = await request(app)
        .get('/api/v1/financial/overview')
        .set('Authorization', `Bearer ${tokens.MANAGER}`);
      expect(managerFinancialRes.status).toBe(403);
    });

    test('SUPER_ADMIN: Can access system health and telemetry, but not financials', async () => {
      const healthRes = await request(app)
        .get('/api/v1/health')
        .set('Authorization', `Bearer ${tokens.SUPER_ADMIN}`);
      expect(healthRes.status).toBe(200);
      expect(healthRes.body?.data).toHaveProperty('database');
      expect(healthRes.body?.data?.database).toHaveProperty('latencyMs');

      const finRes = await request(app)
        .get('/api/v1/financial/overview?propertyId=all')
        .set('Authorization', `Bearer ${tokens.SUPER_ADMIN}`);
      expect(finRes.status).toBe(403);
    });
  });

  describe('2. Property-Scoping Integrity on Dashboard Feeds', () => {
    test('Front-office stats respect propertyId scoping', async () => {
      const allRes = await request(app)
        .get('/api/v1/front-office/stats')
        .set('Authorization', `Bearer ${tokens.ADMIN}`);
      expect(allRes.status).toBe(200);

      const scopedRes = await request(app)
        .get('/api/v1/front-office/stats?propertyId=1')
        .set('Authorization', `Bearer ${tokens.ADMIN}`);
      expect(scopedRes.status).toBe(200);
      expect(scopedRes.body?.data).toHaveProperty('totalUnits');
    });

    test('Financial overview respects propertyId scoping', async () => {
      const scopedRes = await request(app)
        .get('/api/v1/financial/overview?propertyId=1')
        .set('Authorization', `Bearer ${tokens.ADMIN}`);
      expect(scopedRes.status).toBe(200);
      expect(scopedRes.body?.data?.kpis).toHaveProperty('netProfit');
    });
  });

  describe('3. Architectural Integrity: Frontend Role Mapping & Components', () => {
    test('portal DashboardPage implements explicit routing for all 8 distinct roles', () => {
      const dashboardPagePath = path.resolve(__dirname, '../../frontend/src/pages/portal/DashboardPage.jsx');
      expect(fs.existsSync(dashboardPagePath)).toBe(true);

      const content = fs.readFileSync(dashboardPagePath, 'utf8');
      const requiredRoles = ['SUPER_ADMIN', 'ADMIN', 'MANAGER', 'OPERATIONS_MANAGER', 'RECEPTIONIST', 'STAFF', 'AGENT', 'OWNER'];
      for (const role of requiredRoles) {
        expect(content).toContain(`'${role}'`);
      }
    });

    test('All 7 dedicated dashboard component files exist in frontend/src/components/dashboard/', () => {
      const dashboardDir = path.resolve(__dirname, '../../frontend/src/components/dashboard');
      const expectedFiles = [
        'SuperAdminDashboard.jsx',
        'AdminDashboard.jsx',
        'ManagerDashboard.jsx',
        'ReceptionistDashboard.jsx',
        'StaffDashboard.jsx',
        'AgentDashboard.jsx',
        'OwnerDashboard.jsx',
      ];

      for (const file of expectedFiles) {
        const filePath = path.join(dashboardDir, file);
        expect(fs.existsSync(filePath)).toBe(true);
      }
    });

    test('MANAGER remains distinct from OPERATIONS_MANAGER in dashboard and delegated actions', () => {
      const managerDashboardPath = path.resolve(__dirname, '../../frontend/src/components/dashboard/ManagerDashboard.jsx');
      const operationsPath = path.resolve(__dirname, '../../frontend/src/pages/portal/OwnerStaffOperationsPage.jsx');
      const dashboard = fs.readFileSync(managerDashboardPath, 'utf8');
      const operations = fs.readFileSync(operationsPath, 'utf8');

      expect(dashboard).toContain("=== 'MANAGER' ? 'Manager' : 'Operations Manager'");
      expect(operations).toContain('return op.allowedRoles.includes(upper);');
      expect(operations).not.toContain("upper === 'MANAGER' ? 'OPERATIONS_MANAGER'");
    });
  });

  describe('4. Targeted Remediation Verification (DEF-01 & DEF-02)', () => {
    const prepareUnitForTurnover = async () => {
      await pool.query(
        "UPDATE housekeeping_tasks SET status = 'COMPLETED' WHERE apartment_id = ? AND status NOT IN ('COMPLETED', 'CANCELLED')",
        [turnoverApartmentId]
      );
      await pool.query(
        "UPDATE apartments SET status = 'DIRTY', housekeeping_status = 'DIRTY', maintenance_status = 'OPERATIONAL' WHERE id = ?",
        [turnoverApartmentId]
      );
    };

    test('DEF-01: StaffDashboard.jsx maps maintenance overview object fields (open, inProgress, criticalOpen)', () => {
      const staffDashboardPath = path.resolve(__dirname, '../../frontend/src/components/dashboard/StaffDashboard.jsx');
      expect(fs.existsSync(staffDashboardPath)).toBe(true);

      const content = fs.readFileSync(staffDashboardPath, 'utf8');
      // Verifies inspection of overview object
      expect(content).toContain('overview.open');
      expect(content).toContain('overview.inProgress');
      expect(content).toContain('overview.criticalOpen');
      expect(content).toContain('statsRes.data.overview || statsRes.data');
    });

    test('DEF-01: API Contract provides overview object with expected numeric keys', async () => {
      const res = await request(app)
        .get('/api/v1/maintenance/stats')
        .set('Authorization', `Bearer ${tokens.STAFF}`);
      
      expect(res.status).toBe(200);
      expect(res.body?.data).toHaveProperty('overview');
      const overview = res.body.data.overview;
      expect(typeof overview.open).toBe('number');
      expect(typeof overview.inProgress).toBe('number');
      expect(typeof overview.criticalOpen).toBe('number');
      expect(typeof overview.total).toBe('number');
    });

    test('DEF-02: Backend state machine blocks direct DIRTY -> AVAILABLE bypass transition (HTTP 409)', async () => {
      // Isolate the test unit from prior suite activity and give it a known dirty state.
      await prepareUnitForTurnover();

      // Attempt invalid direct transition to AVAILABLE
      const invalidRes = await request(app)
        .patch(`/api/v1/apartments/${turnoverApartmentId}/status`)
        .set('Authorization', `Bearer ${tokens.STAFF}`)
        .send({ status: 'AVAILABLE' });

      expect(invalidRes.status).toBe(409);
      expect(invalidRes.body?.error?.message || invalidRes.body?.message).toMatch(/cannot become AVAILABLE|cannot bypass cleaning/i);
    });

    test('DEF-02: Progressive turnover transition (DIRTY -> CLEANING -> AVAILABLE) succeeds', async () => {
      // Ensure Unit 3 starts cleanly isolated in DIRTY state.
      await prepareUnitForTurnover();

      // Step 1: Valid transition from DIRTY to CLEANING
      const step1Res = await request(app)
        .patch(`/api/v1/apartments/${turnoverApartmentId}/status`)
        .set('Authorization', `Bearer ${tokens.STAFF}`)
        .send({ status: 'CLEANING' });

      expect(step1Res.status).toBe(200);
      expect(step1Res.body?.data?.status).toBe('CLEANING');

      // A Manager performs the required readiness inspection; attendants cannot self-approve it.
      const inspectionRes = await request(app)
        .patch(`/api/v1/apartments/${turnoverApartmentId}/readiness`)
        .set('Authorization', `Bearer ${tokens.MANAGER}`)
        .send({ housekeepingStatus: 'INSPECTED_READY', maintenanceStatus: 'OPERATIONAL' });
      expect(inspectionRes.status).toBe(200);
      expect(inspectionRes.body?.data?.housekeeping_status).toBe('INSPECTED_READY');

      // Step 2: Once inspected, the attendant can return the unit to availability.
      const step2Res = await request(app)
        .patch(`/api/v1/apartments/${turnoverApartmentId}/status`)
        .set('Authorization', `Bearer ${tokens.STAFF}`)
        .send({ status: 'AVAILABLE' });

      expect(step2Res.status).toBe(200);
      expect(step2Res.body?.data?.status).toBe('AVAILABLE');
    });

    test('DEF-02: StaffDashboard.jsx implements progressive buttons (Start Cleaning & Mark Available)', () => {
      const staffDashboardPath = path.resolve(__dirname, '../../frontend/src/components/dashboard/StaffDashboard.jsx');
      const content = fs.readFileSync(staffDashboardPath, 'utf8');

      expect(content).toContain("handleTurnoverTransition(unit, 'CLEANING')");
      expect(content).toContain("handleTurnoverTransition(unit, 'AVAILABLE')");
      expect(content).toContain('Start Cleaning');
      expect(content).toContain('Mark Available');
    });
  });
});

