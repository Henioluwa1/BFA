import React, { useState, useEffect } from 'react';
import Card from '../ui/Card';
import Button from '../ui/Button';
import Badge from '../ui/Badge';
import { accountingService } from '../../services/api';
import { useAuth } from '../../context/AuthContext';
import { useToast } from '../../context/ToastContext';
import { formatNaira } from '../../utils/currency';

export default function Stage32CloseCompliance({ propertyFilter }) {
  const { user } = useAuth();
  const { addToast } = useToast();
  const isAdmin = String(user?.role || '').toUpperCase() === 'ADMIN';

  const [sub, setSub] = useState('close');
  const [loading, setLoading] = useState(false);
  const [dash, setDash] = useState(null);
  const [taxSummary, setTaxSummary] = useState(null);
  const [reopenReason, setReopenReason] = useState('');

  const params = {
    propertyId: propertyFilter && propertyFilter !== 'all' ? propertyFilter : undefined,
  };

  const loadData = async () => {
    setLoading(true);
    try {
      const [dRes, tRes] = await Promise.all([
        accountingService.getStage32CloseDashboard(params),
        accountingService.getStage32TaxSummary(params),
      ]);
      setDash(dRes.data || null);
      setTaxSummary(tRes.data || null);
    } catch (err) {
      addToast(err.message || 'Failed to load Stage 3.2 close & compliance data', 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, [propertyFilter]);

  const handlePreClose = async (periodId) => {
    try {
      const res = await accountingService.runStage32PreClose(periodId);
      const passed = res.data?.passed;
      addToast(passed ? 'Pre-close validation passed!' : 'Pre-close validation flagged unresolved items.', passed ? 'success' : 'warning');
      loadData();
    } catch (err) {
      addToast(err.message || 'Pre-close validation failed', 'error');
    }
  };

  const handleClosePeriod = async (periodId) => {
    try {
      await accountingService.closeStage32Period(periodId, { closeNotes: 'Closed via Stage 3.2 Close Console' });
      addToast('Accounting period closed', 'success');
      loadData();
    } catch (err) {
      addToast(err.message || 'Period close blocked', 'error');
    }
  };

  const handleReopenPeriod = async (periodId) => {
    if (!reopenReason || reopenReason.trim().length < 8) {
      addToast('Enter a reopening reason (at least 8 characters) in the field above first.', 'warning');
      return;
    }
    try {
      await accountingService.reopenStage32Period(periodId, { reason: reopenReason.trim() });
      addToast('Accounting period reopened with audit record', 'success');
      setReopenReason('');
      loadData();
    } catch (err) {
      addToast(err.message || 'Reopen failed', 'error');
    }
  };

  const handleToggleTax = async (t) => {
    try {
      await accountingService.upsertStage32TaxConfig({
        taxCode: t.tax_code,
        taxName: t.tax_name,
        taxType: t.tax_type,
        ratePct: Number(t.rate_pct),
        appliesTo: t.applies_to,
        isActive: !t.is_active,
        liabilityAccountId: t.liability_account_id,
      });
      addToast(`${t.tax_code} ${!t.is_active ? 'enabled' : 'disabled'}`, 'success');
      loadData();
    } catch (err) {
      addToast(err.message || 'Tax update failed', 'error');
    }
  };

  const r = dash?.readiness || {};

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
      <Card>
        <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
          <Button size="small" variant={sub === 'close' ? 'primary' : 'outline'} onClick={() => setSub('close')}>
            🔒 Financial Close & Pre-Close Checks
          </Button>
          <Button size="small" variant={sub === 'tax' ? 'primary' : 'outline'} onClick={() => setSub('tax')}>
            🧾 Tax & Statutory Compliance
          </Button>
        </div>
      </Card>

      {loading ? (
        <Card><div style={{ padding: '2rem', textAlign: 'center', color: 'var(--text-secondary)' }}>Loading Stage 3.2 Close & Compliance...</div></Card>
      ) : sub === 'close' ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: '0.75rem' }}>
            {[
              { l: 'Posted Journals', v: r.postedJournalsCount ?? 0 },
              { l: 'Pending Draft/Sub JEs', v: (dash?.pendingJournals || []).length },
              { l: 'Open Exceptions', v: r.unresolvedPostingExceptions ?? 0 },
              { l: 'Unreconciled Subledgers', v: r.unreconciledSubledgerCount ?? 0 },
              { l: 'Opening Balances Posted', v: r.openingBalancesReconciled ? 'YES' : 'NO' },
              { l: 'Statutory Readiness', v: r.isStatutoryReady ? 'READY' : 'INCOMPLETE' },
            ].map((k) => (
              <Card key={k.l}>
                <div style={{ fontSize: '0.73rem', color: 'var(--text-secondary)', fontWeight: 600 }}>{k.l}</div>
                <div style={{ fontSize: '1.15rem', fontWeight: 800, marginTop: 4 }}>{k.v}</div>
              </Card>
            ))}
          </div>

          <Card title="Accounting Period Close & Reopening Controls">
            {isAdmin && (
              <div style={{ marginBottom: '0.75rem' }}>
                <input
                  className="input-field"
                  style={{ maxWidth: 420 }}
                  placeholder="Mandatory reopening reason (min 8 chars, required to reopen CLOSED period)..."
                  value={reopenReason}
                  onChange={(e) => setReopenReason(e.target.value)}
                />
              </div>
            )}
            <div style={{ overflowX: 'auto' }}>
              <table className="data-table">
                <thead>
                  <tr><th>Period</th><th>Range</th><th>Status</th><th>Pre-Close Check</th><th>Actions</th></tr>
                </thead>
                <tbody>
                  {(dash?.periods || []).map((p) => (
                    <tr key={p.id}>
                      <td><strong>{p.period_name}</strong></td>
                      <td>{String(p.start_date).slice(0, 10)} → {String(p.end_date).slice(0, 10)}</td>
                      <td><Badge variant={p.status === 'OPEN' ? 'success' : 'warning'}>{p.status}</Badge></td>
                      <td>
                        <Badge variant={p.pre_close_passed ? 'success' : 'warning'}>
                          {p.pre_close_checked_at ? (p.pre_close_passed ? 'PASSED' : 'BLOCKED') : 'NOT RUN'}
                        </Badge>
                      </td>
                      <td>
                        {isAdmin && (
                          <div style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap' }}>
                            {p.status === 'OPEN' && (
                              <>
                                <Button size="small" variant="outline" onClick={() => handlePreClose(p.id)}>Validate</Button>
                                <Button size="small" variant="primary" onClick={() => handleClosePeriod(p.id)}>Close Period</Button>
                              </>
                            )}
                            {p.status === 'CLOSED' && (
                              <Button size="small" variant="outline" onClick={() => handleReopenPeriod(p.id)}>Reopen</Button>
                            )}
                          </div>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
          <Card title="Configurable Tax Categories & Rates">
            <div style={{ overflowX: 'auto' }}>
              <table className="data-table">
                <thead>
                  <tr><th>Code</th><th>Tax Name</th><th>Type</th><th>Rate %</th><th>Applies To</th><th>Status</th><th>Action</th></tr>
                </thead>
                <tbody>
                  {(dash?.taxConfigurations || []).map((t) => (
                    <tr key={t.id}>
                      <td><code>{t.tax_code}</code></td>
                      <td>{t.tax_name}</td>
                      <td>{t.tax_type}</td>
                      <td>{Number(t.rate_pct).toFixed(2)}%</td>
                      <td>{t.applies_to}</td>
                      <td><Badge variant={t.is_active ? 'success' : 'warning'}>{t.is_active ? 'ACTIVE' : 'INACTIVE'}</Badge></td>
                      <td>
                        {isAdmin && (
                          <Button size="small" variant="outline" onClick={() => handleToggleTax(t)}>
                            {t.is_active ? 'Disable' : 'Enable'}
                          </Button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>

          <Card title="Estimated Tax Liability Summary">
            {(taxSummary?.breakdown || []).length === 0 ? (
              <div style={{ fontSize: '0.85rem', color: 'var(--text-secondary)' }}>
                {taxSummary?.complianceDisclaimer || 'No active tax rates configured.'}
              </div>
            ) : (
              <div style={{ overflowX: 'auto' }}>
                <table className="data-table">
                  <thead>
                    <tr><th>Tax</th><th>Rate</th><th>Taxable Base</th><th>Estimated Tax</th><th>Basis</th></tr>
                  </thead>
                  <tbody>
                    {taxSummary.breakdown.map((b) => (
                      <tr key={b.taxCode}>
                        <td><strong>{b.taxName}</strong> ({b.taxCode})</td>
                        <td>{b.ratePct}%</td>
                        <td>{formatNaira(b.taxableBase)}</td>
                        <td><strong>{formatNaira(b.estimatedTaxAmount)}</strong></td>
                        <td><Badge>{b.basis}</Badge></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <div style={{ fontSize: '0.76rem', color: 'var(--text-secondary)', marginTop: 8 }}>
                  ℹ {taxSummary.complianceDisclaimer}
                </div>
              </div>
            )}
          </Card>
        </div>
      )}
    </div>
  );
}
