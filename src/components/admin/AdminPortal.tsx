import { useEffect, useState } from 'react';
import { useAuth } from '../../context/AuthContext';
import { useServerData } from '../../context/ServerDataContext';
import { timeAgo } from '../../lib/utils';
import type { ContentReport, EditorialRequest } from '../../types';
import { EmptyState, Modal } from '../social/Primitives';
import { CommunityCases } from '../common/AccountTools';
import { requestStorage } from '../../lib/serverStorage';

function BackupAndStorage() {
  const [summary, setSummary] = useState<{
    freeMiB: number; reserveMiB: number; warnMiB: number; warning: boolean; media: { files: number; bytes: number; recentBytes: number };
    backups: { configured: boolean; backupAt?: string; restoreAt?: string; error?: string };
  }>();
  const [error, setError] = useState('');
  const [opened, setOpened] = useState(false);
  useEffect(() => {
    if (!opened) return;
    const request = new AbortController();
    void requestStorage<NonNullable<typeof summary>>('admin/storage', { signal: request.signal }, true)
      .then(setSummary, error => { if (!request.signal.aborted) setError(error.message); });
    return () => request.abort();
  }, [opened]);
  return <details className="sn-secondary-stack" onToggle={event => setOpened(event.currentTarget.open)}>
    <summary>Storage and backups</summary>
    {error && <p role="alert">{error}</p>}
    {opened && !summary && !error && <p role="status">Checking disk space…</p>}
    {summary && <>
      {summary.warning && <p role="alert">Disk space warning. The server stops accepting uploads below {summary.reserveMiB} MB.</p>}
      <p>{summary.freeMiB.toLocaleString()} MB free · Warning at {summary.warnMiB.toLocaleString()} MB</p>
      <p>{summary.media.files.toLocaleString()} uploads · {Math.round(summary.media.bytes / 1024 / 1024).toLocaleString()} MB stored</p>
      <p>{Math.round(summary.media.recentBytes / 1024 / 1024).toLocaleString()} MB uploaded in the past seven days</p>
      {summary.backups.configured ? <>
        <p>Last backup · {summary.backups.backupAt ? new Date(summary.backups.backupAt).toLocaleString('en-IN') : 'None yet'}</p>
        <p>Last verified restore · {summary.backups.restoreAt ? new Date(summary.backups.restoreAt).toLocaleString('en-IN') : 'None yet'}</p>
        {summary.backups.error && <p role="alert">{summary.backups.error}</p>}
      </> : <p>Scheduled off-server backups are awaiting setup.</p>}
    </>}
  </details>;
}

type Queue = 'Reports' | 'Guide verification' | 'Destination claims';
const queues: Queue[] = ['Reports', 'Guide verification', 'Destination claims'];

export function AdminPortal() {
  const { isAdmin, isAdminPortalOpen, closeAdminPortal } = useAuth();
  return isAdmin && isAdminPortalOpen ? <Moderation onClose={closeAdminPortal} /> : null;
}

function Moderation({ onClose }: { onClose: () => void }) {
  const { snapshot, loading, write } = useServerData();
  const [queue, setQueue] = useState<Queue>('Reports');
  const [showHistory, setShowHistory] = useState(false);
  const [appeals, setAppeals] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [confirm, setConfirm] = useState<{ label: string; run: () => Promise<unknown> }>();
  const reports = [...new Map((snapshot?.reports ?? [])
    .filter(report => showHistory || !report.reviewed || report.hidden)
    .map(report => [report.kind + ':' + report.target, report])).values()];
  const requests = (queue === 'Guide verification' ? snapshot?.guideApplications : snapshot?.managerClaims)?.filter(item =>
    item.kind !== 'transfer' && (showHistory || item.status === 'pending' || item.kind === 'guide' && item.status === 'approved')) ?? [];

  function moderate(report: ContentReport, action: 'hide' | 'restore' | 'dismiss') {
    const label = { hide: 'Hide this content', restore: 'Restore this content', dismiss: 'Dismiss this report' }[action];
    setConfirm({ label, run: () => write('public', 'moderation', report.target, { kind: report.kind, action }) });
  }

  function decide(item: EditorialRequest, status: 'approved' | 'rejected' | 'revoked') {
    const guide = item.kind === 'guide';
    setConfirm({ label: status === 'approved' ? 'Approve this request' : status === 'rejected' ? 'Decline this request' : 'Revoke verification',
      run: () => write('public', guide ? 'guideDecisions' : 'managerDecisions', guide ? item.accountId : item.target, { status, accountId: item.accountId }) });
  }

  async function saveDecision() {
    if (!confirm || busy) return;
    setBusy(true); setError('');
    try { await confirm.run(); setConfirm(undefined); }
    catch (failure) { setError(failure instanceof Error ? failure.message : 'Could not save this decision.'); }
    finally { setBusy(false); }
  }

  return <Modal title="Moderation" onClose={() => { if (!busy) onClose(); }}>
    <div className="sn-secondary-form sn-secondary-stack">
      <div className="sn-segment" role="group" aria-label="Moderation queues">
        {queues.map(item => <button type="button" key={item} aria-pressed={item === queue} disabled={busy}
          onClick={() => { setQueue(item); setConfirm(undefined); setError(''); }}>{item}</button>)}
      </div>
      <label><input type="checkbox" checked={showHistory} onChange={event => setShowHistory(event.target.checked)} /> Include reviewed items</label>
      <button className="sn-community-link" onClick={() => setAppeals(true)}>Open moderation appeals</button>
      <BackupAndStorage />
      {queue === 'Reports' ? reports.map(report => <article className="sn-panel sn-panel-padding sn-secondary-stack" key={report.kind + report.target}>
        <div className="sn-row-heading"><h3>{report.reason}</h3><span className="sn-meta">{report.hidden ? 'Hidden' : report.reviewed ? 'Reviewed' : 'New'}</span></div>
        <p className="sn-secondary-body">{report.title}</p>
        {report.detail && <p className="sn-secondary-body">{report.detail}</p>}
        <span className="sn-meta">{timeAgo(report.createdAt)}</span>
        <div className="sn-secondary-actions">
          {report.hidden
            ? <button type="button" className="sn-button secondary" disabled={busy} onClick={() => moderate(report, 'restore')}>Restore content</button>
            : <button type="button" className="sn-button secondary" disabled={busy} onClick={() => moderate(report, 'hide')}>Hide content</button>}
          {!report.reviewed && <button type="button" className="sn-community-link" disabled={busy} onClick={() => moderate(report, 'dismiss')}>Dismiss</button>}
        </div>
      </article>) : requests.map(item => <article className="sn-panel sn-panel-padding sn-secondary-stack" key={item.accountId + item.target}>
        <div className="sn-row-heading"><h3>{item.accountName}{item.placeName ? ' · ' + item.placeName : ''}</h3><span className="sn-meta">{item.status}</span></div>
        <p className="sn-secondary-body">{item.evidence}</p>
        {item.expiresAt && <span className="sn-meta">Expires {item.expiresAt.slice(0, 10)}</span>}
        <div className="sn-secondary-actions">
          {item.status === 'pending' && <>
            <button type="button" className="sn-button secondary" disabled={busy} onClick={() => decide(item, 'approved')}>Approve</button>
            <button type="button" className="sn-community-link" disabled={busy} onClick={() => decide(item, 'rejected')}>Decline</button>
          </>}
          {item.kind === 'guide' && item.status === 'approved' && <button type="button" className="sn-button secondary" disabled={busy} onClick={() => decide(item, 'revoked')}>Revoke verification</button>}
        </div>
      </article>)}
      {(queue === 'Reports' ? reports.length === 0 : requests.length === 0) && <EmptyState
        title={loading ? 'Loading queue…' : 'Queue is clear'} description={loading ? '' : 'New requests will appear here.'} />}
      {error && !confirm && <p className="sn-form-feedback" role="alert">{error}</p>}
    </div>
    {appeals && <CommunityCases moderation close={() => setAppeals(false)} />}
    {confirm && <Modal title={confirm.label + '?'} onClose={() => { if (!busy) setConfirm(undefined); }}>
      <div className="sn-secondary-form sn-secondary-stack">
        {error && <p className="sn-form-feedback" role="alert">{error}</p>}
        <div className="sn-secondary-actions">
          <button type="button" className="sn-button secondary" disabled={busy} onClick={() => { setConfirm(undefined); setError(''); }}>Cancel</button>
          <button type="button" className="sn-button" disabled={busy} onClick={() => void saveDecision()}>{busy ? 'Saving…' : 'Confirm'}</button>
        </div>
      </div>
    </Modal>}
  </Modal>;
}
