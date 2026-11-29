import { useState } from 'react';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import { useApp } from '../../context/AppContext';
import { expenseCategories, type Trip, type TripExpense } from '../../types';
import { Modal } from '../social/Primitives';

const currency = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' });
const totalInr = (items: TripExpense[]) => items.reduce((total, expense) => total + Math.round(expense.amountInr * 100), 0) / 100;

export function TripExpenses({ trip }: { trip: Trip }) {
  const { journeys } = useApp();
  const [editor, setEditor] = useState<TripExpense | 'new'>();
  const [confirm, setConfirm] = useState(false);
  const expenses = trip.expenses ?? [];
  const editing = editor === 'new' ? undefined : editor;

  function close() {
    if (journeys.saving) return;
    journeys.clearError();
    setEditor(undefined);
    setConfirm(false);
  }

  return <>
    <details className="sn-panel sn-panel-padding sn-journey-collapsible">
      <summary>Trip spending <span>{currency.format(totalInr(expenses))} spent</span></summary>
      <div className="sn-secondary-stack">
        <dl className="sn-journey-facts">
          <div><dt>Planned</dt><dd>{currency.format(trip.totalBudgetInr)}</dd></div>
          <div><dt>Spent</dt><dd>{currency.format(totalInr(expenses))}</dd></div>
        </dl>
        {expenses.length > 0 && <ul className="sn-panel">
          {expenses.map(expense => <li className="sn-list-row" key={expense.id}>
            <div className="sn-list-text"><strong>{expense.label}</strong><p>{expense.category}</p></div>
            <strong>{currency.format(expense.amountInr)}</strong>
            {!journeys.readOnly && <button className="sn-icon" aria-label={`Edit expense ${expense.label}`} onClick={() => { journeys.clearError(); setEditor(expense); }}><Pencil size={16} /></button>}
          </li>)}
        </ul>}
        {!journeys.readOnly && <button className="sn-button secondary" disabled={expenses.length >= 250} onClick={() => { journeys.clearError(); setEditor('new'); }}>
          <Plus size={15} /> Add expense
        </button>}
      </div>
    </details>
    {editor && <Modal title={confirm ? 'Remove expense?' : editing ? 'Edit expense' : 'Add expense'} onClose={close}>
      <form className="sn-secondary-form" onSubmit={async event => {
        event.preventDefault();
        const fields = new FormData(event.currentTarget);
        const saved = confirm && editing ? await journeys.removeExpense(trip.id, editing.id)
          : await journeys.changeExpense(trip.id, {
            id: editing?.id, label: String(fields.get('label')), category: String(fields.get('category')) as TripExpense['category'],
            amountInr: Number(fields.get('amount')),
          });
        if (saved) close();
      }}>
        {confirm ? <p>Remove {editing?.label} from your actual spending?</p> : <>
          <label className="sn-secondary-label">Expense<input className="sn-field" name="label" required maxLength={100} defaultValue={editing?.label} autoFocus /></label>
          <label className="sn-secondary-label">Category<select className="sn-field" name="category" defaultValue={editing?.category ?? 'Transport'}>
            {expenseCategories.map(category => <option key={category}>{category}</option>)}
          </select></label>
          <label className="sn-secondary-label">Amount (₹)<input className="sn-field" name="amount" type="number" inputMode="decimal"
            min={0.01} max={1_000_000} step={0.01} required defaultValue={editing?.amountInr} /></label>
        </>}
        {journeys.error && <p className="sn-form-feedback" role="alert">{journeys.error}</p>}
        <div className="sn-secondary-actions">
          {editing && <button className="sn-button secondary" type="button" disabled={journeys.saving} onClick={() => setConfirm(!confirm)}>
            {confirm ? 'Keep expense' : <><Trash2 size={15} /> Remove</>}
          </button>}
          <button className="sn-button" disabled={journeys.saving}>{journeys.saving ? 'Saving…' : confirm ? 'Remove expense' : 'Save expense'}</button>
        </div>
      </form>
    </Modal>}
  </>;
}
