const { requireRoles } = require('../src/core/middleware/authContext');
const express = require('express');
const request = require('supertest');
const analyticsRoutes = require('../src/modules/analytics/analytics.routes');
const reportRoutes = require('../src/modules/reports/reports.routes');
const accountingRoutes = require('../src/modules/accounting/accounting.routes');
const expenseRoutes = require('../src/modules/expenses/expenses.routes');
const paymentRoutes = require('../src/modules/payments/payments.routes');
const commissionRoutes = require('../src/modules/commissions/commissions.routes');
const agentRoutes = require('../src/modules/agents/agents.routes');
const financialRoutes = require('../src/modules/financial/financial.routes');
const { getRolePermissions } = require('../src/modules/auth/auth.service');
const AgentsService = require('../src/modules/agents/agents.service');
const Stage30ControlService = require('../src/modules/financial/stage30Control.service');

describe('role boundaries', () => {
  test('MANAGER does not inherit Operations Manager approval authority', () => {
    const req = { user: { id: 12, role: 'MANAGER' } };
    const res = {
      statusCode: 200,
      body: null,
      status(code) { this.statusCode = code; return this; },
      json(body) { this.body = body; return this; },
    };
    let passed = false;

    requireRoles('OWNER', 'OPERATIONS_MANAGER')(req, res, () => { passed = true; });

    expect(passed).toBe(false);
    expect(res.statusCode).toBe(403);
  });

  test('MANAGER remains authorized when a route explicitly grants that role', () => {
    const req = { user: { id: 12, role: 'MANAGER' } };
    const res = { status() { return this; }, json() { return this; } };
    let passed = false;

    requireRoles('MANAGER')(req, res, () => { passed = true; });

    expect(passed).toBe(true);
  });

  test('MANAGER and OPERATIONS_MANAGER retain distinct permission profiles', () => {
    expect(getRolePermissions('MANAGER')).not.toContain('workforce:leave:review');
    expect(getRolePermissions('MANAGER')).not.toContain('financial:read');
    expect(getRolePermissions('OPERATIONS_MANAGER')).toContain('workforce:leave:review');
    expect(getRolePermissions('OPERATIONS_MANAGER')).toContain('financial:read');
    expect(getRolePermissions('ADMIN')).toContain('financial:read');
    expect(getRolePermissions('OWNER')).toContain('financial:read');
    expect(getRolePermissions('SUPER_ADMIN')).not.toContain('financial:read');
  });

  test.each(['ADMIN', 'OWNER', 'OPERATIONS_MANAGER'])('%s retains authorized Stage 3.0 financial access', (role) => {
    expect(Stage30ControlService.enforceRole({ id: 8, role })).toBe(role);
  });

  test.each(['MANAGER', 'SUPER_ADMIN'])('%s is denied Stage 3.0 financial access by the service', (role) => {
    expect(() => Stage30ControlService.enforceRole({ id: 9, role })).toThrow(/not authorized/);
  });

  test('agent service denies unauthorized direct Manager calls', async () => {
    await expect(AgentsService.listAgents({}, { user: { id: 3, role: 'MANAGER', propertyId: 1 } }))
      .rejects.toMatchObject({ statusCode: 403 });
    await expect(AgentsService.getAgentById(1, { user: { id: 3, role: 'MANAGER', propertyId: 1 } }))
      .rejects.toMatchObject({ statusCode: 403 });
  });

  test.each([
    ['/analytics', analyticsRoutes, '/stage28/financial'],
    ['/reports', reportRoutes, '/financial'],
  ])('financial endpoint rejects MANAGER at the API boundary: %s%s', async (prefix, router, path) => {
    const app = express();
    app.use((req, _res, next) => { req.user = { id: 17, role: 'MANAGER', propertyId: 2 }; next(); });
    app.use(prefix, router);

    const response = await request(app).get(`${prefix}${path}`);

    expect(response.status).toBe(403);
  });

  test('financial analytics service rejects SUPER_ADMIN even when called outside its route', async () => {
    const service = require('../src/modules/analytics/operationsAnalytics.service');
    await expect(service.getFinancialCostAnalytics({}, { id: 3, role: 'SUPER_ADMIN' }))
      .rejects.toMatchObject({ statusCode: 403 });
  });

  test.each([
    ['/accounting', accountingRoutes, '/ledger'],
    ['/accounting', accountingRoutes, '/stage31/readiness'],
    ['/expenses', expenseRoutes, '/'],
    ['/payments', paymentRoutes, '/'],
    ['/commissions', commissionRoutes, '/'],
    ['/agents', agentRoutes, '/'],
  ])('financial or commission endpoint rejects MANAGER: %s%s', async (prefix, router, path) => {
    const app = express();
    app.use((req, _res, next) => { req.user = { id: 17, role: 'MANAGER', propertyId: 2 }; next(); });
    app.use(prefix, router);

    const response = await request(app).get(`${prefix}${path}`);

    expect(response.status).toBe(403);
  });

  test.each([
    ['/financial', financialRoutes, '/stage30/revenue'],
    ['/accounting', accountingRoutes, '/ledger'],
    ['/expenses', expenseRoutes, '/'],
    ['/payments', paymentRoutes, '/'],
    ['/commissions', commissionRoutes, '/'],
    ['/agents', agentRoutes, '/'],
  ])('financial or commission endpoint rejects SUPER_ADMIN: %s%s', async (prefix, router, path) => {
    const app = express();
    app.use((req, _res, next) => { req.user = { id: 18, role: 'SUPER_ADMIN', propertyId: null }; next(); });
    app.use(prefix, router);

    const response = await request(app).get(`${prefix}${path}`);

    expect(response.status).toBe(403);
  });
});
