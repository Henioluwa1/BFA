import React, { useState, useEffect } from 'react';
import Card from '../ui/Card';
import Button from '../ui/Button';
import Badge from '../ui/Badge';
import { accountingService } from '../../services/api';
import { useAuth } from '../../context/AuthContext';
import { useToast } from '../../context/ToastContext';
import { formatNaira } from '../../utils/currency';

const SUB_VIEWS = [
  { key: 'readiness', label: '🛡 Readiness & Subledger Recon' },
  { key: 'historical', label: '🕰 Historical Reconciliation' },
  { key: 'opening', label: '📘 Opening Balances' },
  { key: 'posting', label: '⚙ Posting Queue & Exceptions' },
  { key: 'periods_mappings', label: '📅 Periods & Account Mappings' },
];

export default function Stage31AccountingOps({ propertyFilter }) {
  const { user } = useAuth();
  const { addToast } = useToast();
  const role = String(user?.role || '').toUpperCase();
  const isAdmin = role === 'ADMIN';
  const canApprove = ['ADMIN', 'OWNER'].includes(role);

  const [sub, setSub] = useState('readiness');
  const [loading, setLoading] = useState(false);
  const [readiness, setReadiness] = useState(null);
  const [histItems, setHistItems] = useState([]);
  const [openingExercises, setOpeningExercises] = useState([]);
  const [postingRecords, setPostingRecords] = useState([]);
  const [postingExceptions, setPostingExceptions] = useState([]);
  const [periods, setPeriods] = useState([]);
  const [mappings, setMappings] = useState([]);

  const params = {
    propertyId: propertyFilter && propertyFilter !== 'all' ? propertyFilter : undefined,
  };

  const loadSub = async () => {
    setLoading(true);
    try {
      if (sub === 'readiness') {
        setReadiness((await accountingService.getStage31Readiness(params)).data || null);
      } else if (sub === 'historical') {
        setHistItems((await accountingService.listHistoricalReconciliation(params)).data?.items || []);
      } else if (sub === 'opening') {
        setOpeningExercises((await accountingService.listOpeningBalances(params)).data?.exercises || []);
      } else if (sub === 'posting') {
        const [recRes, excRes] = await Promise.all([
          accountingService.listPostingRecords(params),
          accountingService.listPostingExceptions(params),
        ]);
        setPostingRecords(recRes.data?.records || recRes.data || []);
        setPostingExceptions(excRes.data?.exceptions || excRes.data || []);
      } else if (sub === 'periods_mappings') {
        const [pRes, mRes] = await Promise.all([
          accountingService.getPeriods(),
          accountingService.listAccountMappings(),
        ]);
        setPeriods(pRes.data?.periods || pRes.data || []);
        setMappings(mRes.data?.mappings || mRes.data || []);
      }
    } catch (err) {
      addToast(err.message || 'Failed to load accounting operations data', 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadSub();
  }, [sub, propertyFilter]);

  const handleScanHistorical = async () => {
    try {
      const res = await accountingService.scanHistoricalReconciliation();
      setHistItems(res.data?.items || []);
      addToast('Historical transaction reconciliation scan completed', 'success');
    } catch (err) {
      addToast(err.message || 'Scan failed', 'error');
    }
  };

  const handleReviewHistorical = async (id, action) => {
    try {
      await accountingService.reviewHistoricalItem(id, { action, reviewNotes: `Reviewed (${action}) via Accounting Ops` });
      addToast(`Item #${id} marked ${action}`, 'success');
      loadSub();
    } catch (err) {
      addToast(err.message || 'Review failed', 'error');
    }
  };

  const handleRunRecon = async () => {
    try {
      await accountingService.runSubledgerReconciliation(params);
      addToast('Subledger reconciliation snapshot recorded', 'success');
      loadSub();
    } catch (err) {
      addToast(err.message || 'Reconciliation failed', 'error');
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
      <Card>
        <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
          {SUB_VIEWS.map((v) => (
            <Button key={v.key} size="small" variant={sub === v.key ? 'primary' : 'outline'} onClick={() => setSub(v.key)}>
              {v.label}
            </Button>
          ))}
        </div>
      </Card>

      {loading ? (
        <Card><div style={{ padding: '2rem', textAlign: 'center', color: 'var(--text-secondary)' }}>Loading Stage 3.1 Accounting Operations...</div></Card>
      ) : (
        <>
          {sub === 'readiness' && readiness && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: '0.75rem' }}>
                {[
                  { l: 'Posted Journals', v: readiness.postedJournalsCount ?? 0 },
                  { l: 'Trial Balance Balanced', v: readiness.isBalanced ? 'YES' : 'NO' },
                  { l: 'Opening Balances Posted', v: readiness.openingBalancesReconciled ? 'YES' : 'NO' },
                  { l: 'Unposted Approved Exp', v: readiness.unpostedTransactionCount ?? 0 },
                  { l: 'Open Posting Exceptions', v: readiness.unresolvedPostingExceptions ?? 0 },
                  { l: 'Unreconciled Subledgers', v: readiness.unreconciledSubledgerCount ?? 0 },
                  { l: 'Statutory Ready', v: readiness.isStatutoryReady ? 'READY' : 'INCOMPLETE' },
                ].map((k) => (
                  <Card key={k.l}>
                    <div style={{ fontSize: '0.73rem', color: 'var(--text-secondary)', fontWeight: 600 }}>{k.l}</div>
                    <div style={{ fontSize: '1.15rem', fontWeight: 800, marginTop: 4 }}>{k.v}</div>
                  </Card>
                ))}
              </div>

              <Card
                title="7-Domain Subledger vs General Ledger Reconciliation"
                actions={<Button size="small" variant="primary" onClick={handleRunRecon}>↻ Run Reconciliation</Button>}
              >
                <div style={{ overflowX: 'auto' }}>
                  <table className="data-table">
                    <thead>
                      <tr><th>Domain</th><th>Source Balance</th><th>Ledger Balance</th><th>Difference</th><th>Missing Postings</th><th>Status</th></tr>
                    </thead>
                    <tbody>
                      {(readiness.subledgerDomains || []).map((d) => (
                        <tr key={d.domain}>
                          <td><strong>{d.domain}</strong></td>
                          <td>{formatNaira(d.sourceBalance)}</td>
                          <td>{formatNaira(d.ledgerBalance)}</td>
                          <td>{formatNaira(d.difference)}</td>
                          <td>{d.missingPostings}</td>
                          <td><Badge variant={d.status === 'MATCHED' ? 'success' : 'warning'}>{d.status}</Badge></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </Card>
            </div>
          )}

          {sub === 'historical' && (
            <Card
              title="Historical Transaction Reconciliation Workspace"
              actions={isAdmin && <Button size="small" variant="primary" onClick={handleScanHistorical}>🔍 Scan Historical Records</Button>}
            >
              <div style={{ overflowX: 'auto' }}>
                <table className="data-table">
                  <thead>
                    <tr><th>Source</th><th>Reference</th><th>Date</th><th>Amount</th><th>Classification</th><th>Evidence</th><th>Status</th><th>Action</th></tr>
                  </thead>
                  <tbody>
                    {histItems.length === 0 ? (
                      <tr><td colSpan="8" style={{ textAlign: 'center', color: 'var(--text-secondary)' }}>Click "Scan Historical Records" to classify existing transactions.</td></tr>
                    ) : histItems.map((it) => (
                      <tr key={it.id}>
                        <td>{it.source_type} #{it.source_id}</td>
                        <td><code>{it.source_reference || '—'}</code></td>
                        <td>{it.transaction_date ? String(it.transaction_date).slice(0, 10) : '—'}</td>
                        <td>{formatNaira(it.amount)}</td>
                        <td><Badge variant={it.classification === 'ALREADY_POSTED' ? 'success' : it.classification.includes('EXCLUDED') ? 'default' : 'warning'}>{it.classification}</Badge></td>
                        <td style={{ maxWidth: 260, fontSize: '0.78rem' }}>{it.evidence_summary}</td>
                        <td><Badge>{it.status}</Badge></td>
                        <td>
                          {canApprove && it.status === 'PENDING_REVIEW' && (
                            <Button size="small" variant="outline" onClick={() => handleReviewHistorical(it.id, 'EXCLUDE')}>Exclude</Button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          )}

          {sub === 'opening' && (
            <Card title="Controlled Opening Balance Exercises">
              <div style={{ overflowX: 'auto' }}>
                <table className="data-table">
                  <thead>
                    <tr><th>Code</th><th>Period</th><th>Total Debit</th><th>Total Credit</th><th>Balanced</th><th>Status</th></tr>
                  </thead>
                  <tbody>
                    {openingExercises.length === 0 ? (
                      <tr><td colSpan="6" style={{ textAlign: 'center', color: 'var(--text-secondary)' }}>No opening balance exercises created yet.</td></tr>
                    ) : openingExercises.map((ex) => (
                      <tr key={ex.id}>
                        <td><code>{ex.exercise_code}</code></td>
                        <td>{ex.period_name}</td>
                        <td>{formatNaira(ex.total_debit)}</td>
                        <td>{formatNaira(ex.total_credit)}</td>
                        <td><Badge variant={ex.is_balanced ? 'success' : 'danger'}>{ex.is_balanced ? 'BALANCED' : 'UNBALANCED'}</Badge></td>
                        <td><Badge>{ex.status}</Badge></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          )}

          {sub === 'posting' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
              <Card title={`Subledger Posting Queue (${Array.isArray(postingRecords) ? postingRecords.length : 0})`}>
                <div style={{ fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
                  {Array.isArray(postingRecords) && postingRecords.length > 0
                    ? `${postingRecords.length} idempotent subledger posting record(s) recorded.`
                    : 'No subledger posting records recorded yet.'}
                </div>
              </Card>
              <Card title={`Posting Exceptions (${Array.isArray(postingExceptions) ? postingExceptions.length : 0})`}>
                <div style={{ fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
                  {Array.isArray(postingExceptions) && postingExceptions.length > 0
                    ? `${postingExceptions.length} exception(s) logged for review.`
                    : 'Zero unresolved posting exceptions.'}
                </div>
              </Card>
            </div>
          )}

          {sub === 'periods_mappings' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
              <Card title="Accounting Periods">
                <div style={{ overflowX: 'auto' }}>
                  <table className="data-table">
                    <thead><tr><th>Period</th><th>Start</th><th>End</th><th>Status</th></tr></thead>
                    <tbody>
                      {(Array.isArray(periods) ? periods : []).map((p) => (
                        <tr key={p.id}>
                          <td><strong>{p.period_name}</strong></td>
                          <td>{String(p.start_date).slice(0, 10)}</td>
                          <td>{String(p.end_date).slice(0, 10)}</td>
                          <td><Badge variant={p.status === 'OPEN' ? 'success' : 'warning'}>{p.status}</Badge></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </Card>
              <Card title={`Account Mappings (${Array.isArray(mappings) ? mappings.length : 0})`}>
                <div style={{ overflowX: 'auto' }}>
                  <table className="data-table">
                    <thead><tr><th>Mapping Key</th><th>Event Type</th><th>Account</th><th>Active</th></tr></thead>
                    <tbody>
                      {(Array.isArray(mappings) ? mappings : []).map((m) => (
                        <tr key={m.mapping_key}>
                          <td><code>{m.mapping_key}</code></td>
                          <td>{m.event_type}</td>
                          <td>{m.account_code ? `${m.account_code} — ${m.account_name}` : `#${m.account_id}`}</td>
                          <td><Badge variant={m.is_active ? 'success' : 'danger'}>{m.is_active ? 'ACTIVE' : 'DISABLED'}</Badge></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </Card>
            </div>
          )}
        </>
      )}
    </div>
  );
}
