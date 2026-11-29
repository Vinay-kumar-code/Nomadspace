import { useState, type FormEvent } from 'react';
import { useAuth } from '../../context/AuthContext';
import { useServerData } from '../../context/ServerDataContext';
import { hasServerStorage } from '../../lib/serverStorage';
import type { ContentReportKind } from '../../types';
import { Modal } from './Primitives';

const reasons = ['Spam', 'Inaccurate or unsafe information', 'Harassment', 'Other'];

export function ReportContent({ kind, id, buttonClass = 'sn-community-link' }: { kind: ContentReportKind; id: string; buttonClass?: string }) {
  const { profile, openAuthModal } = useAuth();
  const { write } = useServerData();
  const [opened, setOpened] = useState(false);
  const [busy, setBusy] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [error, setError] = useState('');

  if (!hasServerStorage) return null;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const fields = new FormData(event.currentTarget);
    setBusy(true);
    setError('');
    try {
      await write('public', 'reports', id, { kind, reason: fields.get('reason'), detail: fields.get('detail') });
      setSubmitted(true);
    } catch (failure) { setError(failure instanceof Error ? failure.message : 'Could not send the report.'); }
    finally { setBusy(false); }
  }

  function open() {
    if (!profile) { openAuthModal(); return; }
    setError('');
    setSubmitted(false);
    setOpened(true);
  }

  return <>
    <button type="button" className={buttonClass} onClick={open}>Report</button>
    {opened && <Modal title="Report content" onClose={() => { if (!busy) setOpened(false); }}>
      {submitted ? <div className="sn-secondary-form sn-secondary-stack">
        <p role="status">Your report was sent for review.</p>
        <button type="button" className="sn-button" onClick={() => setOpened(false)}>Done</button>
      </div> : <form className="sn-secondary-form sn-secondary-stack" onSubmit={submit}>
        <label className="sn-secondary-label">Reason<select name="reason" className="sn-field" required defaultValue="">
          <option value="" disabled>Choose a reason</option>
          {reasons.map(reason => <option key={reason}>{reason}</option>)}
        </select></label>
        <label className="sn-secondary-label">Details, optional<textarea className="sn-field" name="detail" maxLength={500} rows={3} /></label>
        {error && <p className="sn-form-feedback" role="alert">{error}</p>}
        <button className="sn-button" disabled={busy}>{busy ? 'Sending…' : 'Send report'}</button>
      </form>}
    </Modal>}
  </>;
}
