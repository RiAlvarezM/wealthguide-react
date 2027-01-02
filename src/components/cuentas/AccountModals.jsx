import { useState, useEffect, useMemo } from 'react';
import ChartCanvas from '../ChartCanvas';
import {
  ACCOUNT_TYPE_SUGGESTIONS,
  CURRENCY_OPTIONS,
  buildAccountForecast
} from '../../lib/hbAccountsEngine';
import { parseOfxText } from '../../lib/ofxParser';
import { buildTxFingerprint } from '../../lib/homebudgetParser';
import { useTheme } from '../../context/ThemeContext';

function formatMoney(val, currency = 'USD') {
  const num = Number(val) || 0;
  try {
    return num.toLocaleString('en-US', {
      style: 'currency',
      currency: currency === 'PAB' ? 'USD' : currency,
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    });
  } catch {
    return `$${num.toFixed(2)}`;
  }
}

/* ──────────────────────────────────────────────────────────────────────────
 * 1. Modal: Agregar / Editar Cuenta (con override de Saldo Inicial + Fecha Corte)
 * ────────────────────────────────────────────────────────────────────────── */
export function AccountFormModal({
  isOpen,
  editingAccount = null,
  defaultCurrency = 'USD',
  onClose,
  onSave
}) {
  const [name, setName] = useState('');
  const [accountType, setAccountType] = useState('Checking');
  const [initialBalance, setInitialBalance] = useState('0');
  const [currency, setCurrency] = useState(defaultCurrency);
  const [asOfDate, setAsOfDate] = useState(new Date().toISOString().slice(0, 10));
  const [pool, setPool] = useState('liquidez');
  const [includeInTotals, setIncludeInTotals] = useState(true);
  const [hidden, setHidden] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    if (editingAccount) {
      setName(editingAccount.name || '');
      setAccountType(editingAccount.accountType || 'Checking');
      setInitialBalance(String(editingAccount.initialBalance ?? 0));
      setCurrency(editingAccount.currency || defaultCurrency);
      setAsOfDate(editingAccount.asOfDate || new Date().toISOString().slice(0, 10));
      setPool(editingAccount.pool || 'liquidez');
      setIncludeInTotals(editingAccount.includeInTotals !== false);
      setHidden(Boolean(editingAccount.hidden));
    } else {
      setName('');
      setAccountType('Checking');
      setInitialBalance('0');
      setCurrency(defaultCurrency);
      setAsOfDate(new Date().toISOString().slice(0, 10));
      setPool('liquidez');
      setIncludeInTotals(true);
      setHidden(false);
    }
  }, [isOpen, editingAccount, defaultCurrency]);

  if (!isOpen) return null;

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!name.trim()) return;
    setSaving(true);
    try {
      await onSave({
        id: editingAccount?.id,
        name: name.trim(),
        accountType: accountType.trim() || 'Checking',
        initialBalance: parseFloat(initialBalance) || 0,
        currency,
        asOfDate,
        pool,
        includeInTotals,
        hidden
      });
      onClose();
    } catch (err) {
      alert(err.message || 'No se pudo guardar la cuenta');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4">
      <div className="bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-2xl w-full max-w-lg p-6 shadow-2xl max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between pb-3 border-b border-slate-100 dark:border-zinc-800 mb-4">
          <div>
            <h3 className="font-bold text-base text-slate-900 dark:text-zinc-100">
              {editingAccount ? `Editar Cuenta: ${editingAccount.name}` : 'Nueva Cuenta'}
            </h3>
            <p className="text-xs text-slate-500 dark:text-zinc-400">
              {editingAccount
                ? 'Puedes actualizar el saldo inicial y la fecha de corte en cualquier momento para recalibrar.'
                : 'Usa un nombre corto. Para tarjetas de crédito con saldo deudor ingresa saldo negativo (ej. -450.00).'}
            </p>
          </div>
          <button type="button" onClick={onClose} className="w-8 h-8 rounded-full flex items-center justify-center text-slate-400 hover:text-slate-600">
            <span className="material-symbols-outlined text-lg">close</span>
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4 text-xs">
          <div>
            <label className="font-bold text-slate-700 dark:text-zinc-300 block mb-1">Nombre corto de la cuenta</label>
            <input
              type="text"
              required
              disabled={Boolean(editingAccount?.isPersisted === false && editingAccount)}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Ej. BAC, BG-Ahorro, Visa, Cash..."
              className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-zinc-700 bg-slate-50 dark:bg-zinc-800 text-slate-900 dark:text-zinc-100 outline-none focus:border-teal-500"
            />
          </div>

          <div>
            <label className="font-bold text-slate-700 dark:text-zinc-300 block mb-1">Tipo de cuenta (texto libre)</label>
            <input
              type="text"
              value={accountType}
              onChange={(e) => setAccountType(e.target.value)}
              placeholder="Checking, Savings, Credit, Debit, Cash..."
              className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-zinc-700 bg-slate-50 dark:bg-zinc-800 text-slate-900 dark:text-zinc-100 outline-none focus:border-teal-500 mb-2"
            />
            <div className="flex flex-wrap gap-1.5">
              {ACCOUNT_TYPE_SUGGESTIONS.filter((t) => t !== 'Inversión').map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => {
                    setAccountType(t);
                    setPool('liquidez');
                  }}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold transition-colors ${
                    accountType.toLowerCase() === t.toLowerCase()
                      ? 'bg-teal-600 text-white'
                      : 'bg-slate-100 dark:bg-zinc-800 text-slate-600 dark:text-zinc-300 hover:bg-slate-200'
                  }`}
                >
                  {t}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="font-bold text-slate-700 dark:text-zinc-300 block mb-1">
                Saldo Inicial (negativo si es deuda)
              </label>
              <input
                type="number"
                step="0.01"
                required
                value={initialBalance}
                onChange={(e) => setInitialBalance(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-zinc-700 bg-slate-50 dark:bg-zinc-800 font-mono font-bold text-slate-900 dark:text-zinc-100 outline-none focus:border-teal-500"
              />
            </div>

            <div>
              <label className="font-bold text-slate-700 dark:text-zinc-300 block mb-1">
                Fecha del Saldo (As-of Date)
              </label>
              <input
                type="date"
                required
                value={asOfDate}
                onChange={(e) => setAsOfDate(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-zinc-700 bg-slate-50 dark:bg-zinc-800 text-slate-900 dark:text-zinc-100 outline-none focus:border-teal-500"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="font-bold text-slate-700 dark:text-zinc-300 block mb-1">
                Moneda Base {editingAccount && <span className="text-[10px] font-normal text-slate-400">(bloqueada)</span>}
              </label>
              <select
                value={currency}
                disabled={Boolean(editingAccount)}
                onChange={(e) => setCurrency(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-zinc-700 bg-slate-50 dark:bg-zinc-800 text-slate-900 dark:text-zinc-100 outline-none disabled:opacity-60"
              >
                {CURRENCY_OPTIONS.map((c) => (
                  <option key={c} value={c}>{c}</option>
                ))}
              </select>
            </div>

            <div>
              <label className="font-bold text-slate-700 dark:text-zinc-300 block mb-1">Bolsa (Flujo Real)</label>
              <select
                value={pool}
                onChange={(e) => setPool(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-zinc-700 bg-slate-50 dark:bg-zinc-800 text-slate-900 dark:text-zinc-100 outline-none"
              >
                <option value="liquidez">Liquidez (Bancos, Tarjetas, Cash)</option>
                <option value="inversion">Inversión / Ahorro Real (Brokers)</option>
              </select>
            </div>
          </div>

          <div className="space-y-2">
            <label className="flex items-center gap-2 cursor-pointer text-xs text-slate-700 dark:text-zinc-200 font-semibold">
              <input
                type="checkbox"
                checked={includeInTotals}
                onChange={(e) => setIncludeInTotals(e.target.checked)}
                className="w-4 h-4 accent-teal-600"
              />
              <span>Incluir en la suma de Liquidez / Balance Neto</span>
            </label>

            <label className="flex items-center gap-2 cursor-pointer text-xs text-slate-700 dark:text-zinc-200 font-semibold">
              <input
                type="checkbox"
                checked={hidden}
                onChange={(e) => setHidden(e.target.checked)}
                className="w-4 h-4 accent-amber-600"
              />
              <span>Ocultar cuenta (cerrada — se mantiene en historial pero no sale al agregar gastos/ingresos)</span>
            </label>
          </div>

          <div className="p-3 rounded-xl bg-teal-50/70 dark:bg-teal-950/30 border border-teal-200/70 dark:border-teal-800/60 text-[11px] text-teal-800 dark:text-teal-300">
            <strong>Cálculo dinámico:</strong> El saldo actual se calcula automáticamente sumando ingresos/transferencias entrantes y restando gastos/transferencias salientes registrados desde <strong>{asOfDate}</strong> hasta hoy.
          </div>

          <div className="flex justify-end gap-2 pt-3 border-t border-slate-100 dark:border-zinc-800">
            <button type="button" onClick={onClose} className="px-4 py-2 rounded-xl border border-slate-200 dark:border-zinc-700 font-bold text-slate-600 dark:text-zinc-300">
              Cancelar
            </button>
            <button type="submit" disabled={saving} className="px-5 py-2 rounded-xl bg-teal-600 hover:bg-teal-700 disabled:opacity-50 text-white font-bold">
              {saving ? 'Guardando...' : editingAccount ? 'Actualizar Cuenta' : 'Crear Cuenta'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

/* ──────────────────────────────────────────────────────────────────────────
 * 2. Modal: Transferencias Recurrentes
 * ────────────────────────────────────────────────────────────────────────── */
const FREQ_LABELS = {
  weekly: 'Semanal',
  biweekly: 'Quincenal',
  monthly: 'Mensual',
  quarterly: 'Trimestral',
  yearly: 'Anual'
};

export function RecurringTransfersModal({
  isOpen,
  accounts = [],
  recurringTransfers = [],
  onClose,
  onSaveRule,
  onDeleteRule,
  onApplyDue
}) {
  const [fromAccount, setFromAccount] = useState('');
  const [toAccount, setToAccount] = useState('');
  const [amount, setAmount] = useState('');
  const [frequency, setFrequency] = useState('monthly');
  const [nextDate, setNextDate] = useState(new Date().toISOString().slice(0, 10));
  const [notes, setNotes] = useState('');
  const [applying, setApplying] = useState(false);
  const [feedback, setFeedback] = useState(null);

  useEffect(() => {
    if (isOpen && accounts.length >= 2) {
      if (!fromAccount) setFromAccount(accounts[0].name);
      if (!toAccount) setToAccount(accounts[1].name);
    }
  }, [isOpen, accounts, fromAccount, toAccount]);

  if (!isOpen) return null;

  const todayIso = new Date().toISOString().slice(0, 10);
  const dueCount = recurringTransfers.filter((r) => r.active !== false && r.nextDate && r.nextDate <= todayIso).length;

  const handleAdd = async (e) => {
    e.preventDefault();
    if (!fromAccount || !toAccount || fromAccount === toAccount || !(parseFloat(amount) > 0)) {
      setFeedback({ type: 'error', text: 'Selecciona dos cuentas distintas y un monto mayor a 0.' });
      return;
    }
    await onSaveRule({ fromAccount, toAccount, amount: parseFloat(amount), frequency, nextDate, notes, active: true });
    setAmount('');
    setNotes('');
    setFeedback({ type: 'success', text: 'Transferencia recurrente creada en Firestore.' });
  };

  const handleApply = async () => {
    setApplying(true);
    try {
      const n = await onApplyDue();
      setFeedback({
        type: 'success',
        text: n > 0 ? `Se generaron ${n} transferencias vencidas en Firestore.` : 'No hay transferencias vencidas pendientes hasta hoy.'
      });
    } catch (err) {
      setFeedback({ type: 'error', text: err.message });
    } finally {
      setApplying(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4">
      <div className="bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-2xl w-full max-w-2xl p-6 shadow-2xl max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between pb-3 border-b border-slate-100 dark:border-zinc-800 mb-4">
          <div>
            <h3 className="font-bold text-base text-slate-900 dark:text-zinc-100 flex items-center gap-2">
              <span className="material-symbols-outlined text-teal-600">repeat</span>
              Transferencias Recurrentes
            </h3>
            <p className="text-xs text-slate-500 dark:text-zinc-400">
              Automatiza traspasos periódicos (ej. ahorro quincenal, pago tarjeta, aporte a inversión) y aliméntalos en el pronóstico por cuenta.
            </p>
          </div>
          <button type="button" onClick={onClose} className="w-8 h-8 rounded-full flex items-center justify-center text-slate-400 hover:text-slate-600">
            <span className="material-symbols-outlined text-lg">close</span>
          </button>
        </div>

        {feedback && (
          <div className={`mb-4 p-3 rounded-xl text-xs font-semibold border ${
            feedback.type === 'error'
              ? 'bg-rose-50 dark:bg-rose-950/40 border-rose-200 text-rose-700 dark:text-rose-300'
              : 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 text-emerald-700 dark:text-emerald-300'
          }`}>
            {feedback.text}
          </div>
        )}

        {/* Formulario nueva regla */}
        <form onSubmit={handleAdd} className="bg-slate-50 dark:bg-zinc-800/40 border border-slate-200 dark:border-zinc-800 rounded-xl p-4 space-y-3 text-xs mb-5">
          <div className="font-bold text-slate-700 dark:text-zinc-200">Nueva Transferencia Recurrente</div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-[11px] font-semibold text-slate-500 mb-1">Desde cuenta</label>
              <select value={fromAccount} onChange={(e) => setFromAccount(e.target.value)} className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-900">
                {accounts.map((a) => <option key={a.id} value={a.name}>{a.name}</option>)}
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-slate-500 mb-1">Hacia cuenta</label>
              <select value={toAccount} onChange={(e) => setToAccount(e.target.value)} className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-900">
                {accounts.map((a) => <option key={a.id} value={a.name}>{a.name}</option>)}
              </select>
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block text-[11px] font-semibold text-slate-500 mb-1">Monto</label>
              <input type="number" step="0.01" required placeholder="0.00" value={amount} onChange={(e) => setAmount(e.target.value)} className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 font-mono font-bold" />
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-slate-500 mb-1">Frecuencia</label>
              <select value={frequency} onChange={(e) => setFrequency(e.target.value)} className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-900">
                {Object.entries(FREQ_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-slate-500 mb-1">Próxima fecha</label>
              <input type="date" required value={nextDate} onChange={(e) => setNextDate(e.target.value)} className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-900" />
            </div>
          </div>
          <div className="flex gap-2">
            <input type="text" placeholder="Notas opcionales (ej. Ahorro EDIOACC quincenal)" value={notes} onChange={(e) => setNotes(e.target.value)} className="flex-1 px-3 py-2 rounded-xl border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-900" />
            <button type="submit" className="px-4 py-2 rounded-xl bg-teal-600 hover:bg-teal-700 text-white font-bold whitespace-nowrap">
              + Agregar
            </button>
          </div>
        </form>

        {/* Lista de reglas activas */}
        <div className="flex items-center justify-between mb-2">
          <span className="text-xs font-bold text-slate-700 dark:text-zinc-200">
            Programadas ({recurringTransfers.length})
          </span>
          {dueCount > 0 && (
            <button
              type="button"
              disabled={applying}
              onClick={handleApply}
              className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold flex items-center gap-1"
            >
              <span className="material-symbols-outlined text-sm">play_arrow</span>
              <span>{applying ? 'Aplicando...' : `Aplicar ${dueCount} vencida(s) hoy`}</span>
            </button>
          )}
        </div>

        <div className="space-y-2">
          {recurringTransfers.length === 0 ? (
            <div className="p-6 text-center text-xs text-slate-400 border border-dashed border-slate-200 dark:border-zinc-800 rounded-xl">
              Aún no tienes transferencias recurrentes configuradas.
            </div>
          ) : (
            recurringTransfers.map((rt) => (
              <div key={rt.id} className="p-3 rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 flex items-center justify-between gap-3 text-xs">
                <div className="min-w-0">
                  <div className="font-bold text-slate-900 dark:text-zinc-100 flex items-center gap-1.5 flex-wrap">
                    <span>{rt.fromAccount}</span>
                    <span className="material-symbols-outlined text-sm text-teal-600">arrow_forward</span>
                    <span>{rt.toAccount}</span>
                    <span className="text-[10px] px-2 py-0.5 rounded-full bg-slate-100 dark:bg-zinc-800 text-slate-600 dark:text-zinc-300">
                      {FREQ_LABELS[rt.frequency] || rt.frequency}
                    </span>
                  </div>
                  <div className="text-[11px] text-slate-400 mt-0.5">
                    Próxima: <span className="font-mono text-slate-600 dark:text-zinc-300">{rt.nextDate}</span>
                    {rt.notes && ` • ${rt.notes}`}
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <span className="font-mono font-bold text-teal-600 dark:text-teal-400">{formatMoney(rt.amount)}</span>
                  <button
                    type="button"
                    onClick={() => onSaveRule({ ...rt, active: rt.active === false })}
                    title={rt.active === false ? 'Activar' : 'Pausar'}
                    className={`px-2 py-1 rounded-lg text-[10px] font-bold ${
                      rt.active === false ? 'bg-slate-100 text-slate-400' : 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300'
                    }`}
                  >
                    {rt.active === false ? 'Pausada' : 'Activa'}
                  </button>
                  <button type="button" onClick={() => onDeleteRule(rt.id)} className="p-1 text-slate-400 hover:text-rose-600">
                    <span className="material-symbols-outlined text-base">delete</span>
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}

/* ──────────────────────────────────────────────────────────────────────────
 * 3. Modal: Importar OFX / QFX Bancario a una Cuenta
 * ────────────────────────────────────────────────────────────────────────── */
export function ImportOfxModal({
  isOpen,
  accounts = [],
  defaultAccountName = '',
  existingFingerprints,
  onClose,
  onImportTransactions,
  onUpdateAccountBalance
}) {
  const [targetAccount, setTargetAccount] = useState(defaultAccountName || accounts[0]?.name || '');
  const [fileName, setFileName] = useState('');
  const [parsed, setParsed] = useState(null);
  const [syncBalance, setSyncBalance] = useState(false);
  const [importing, setImporting] = useState(false);
  const [msg, setMsg] = useState(null);

  useEffect(() => {
    if (isOpen) {
      setTargetAccount(defaultAccountName || accounts[0]?.name || '');
    }
  }, [isOpen, defaultAccountName, accounts]);

  const preview = useMemo(() => {
    if (!parsed) return null;
    const existing = existingFingerprints || new Set();
    const seen = new Set();
    const newRows = [];
    let dupes = 0;
    for (const tx of parsed.transactions) {
      const bound = { ...tx, account: targetAccount };
      const fp = buildTxFingerprint(bound);
      if (existing.has(fp) || seen.has(fp)) {
        dupes++;
      } else {
        seen.add(fp);
        newRows.push({ ...bound, fingerprint: fp });
      }
    }
    return { ...parsed, newRows, dupes };
  }, [parsed, targetAccount, existingFingerprints]);

  if (!isOpen) return null;

  const handleFile = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setFileName(file.name);
    setMsg(null);
    const text = await file.text();
    const res = parseOfxText(text, targetAccount);
    if (res.transactions.length === 0) {
      setMsg({ type: 'error', text: 'No se encontraron etiquetas <STMTTRN> válidas en este archivo OFX/QFX.' });
      setParsed(null);
      return;
    }
    setParsed(res);
  };

  const handleConfirm = async () => {
    if (!preview) return;
    setImporting(true);
    try {
      let imported = 0;
      if (preview.newRows.length > 0) {
        const res = await onImportTransactions(preview.newRows);
        imported = res.imported;
      }
      if (syncBalance && preview.ledgerBalance !== null && preview.ledgerDate && onUpdateAccountBalance) {
        const acc = accounts.find((a) => a.name === targetAccount);
        if (acc) {
          await onUpdateAccountBalance(acc.id, {
            initialBalance: preview.ledgerBalance,
            asOfDate: preview.ledgerDate
          });
        }
      }
      setMsg({ type: 'success', text: `Se importaron ${imported} movimientos OFX en ${targetAccount} (${preview.dupes} duplicados omitidos).` });
      setParsed(null);
    } catch (err) {
      setMsg({ type: 'error', text: err.message });
    } finally {
      setImporting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4">
      <div className="bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-2xl w-full max-w-xl p-6 shadow-2xl">
        <div className="flex items-center justify-between pb-3 border-b border-slate-100 dark:border-zinc-800 mb-4">
          <div>
            <h3 className="font-bold text-base text-slate-900 dark:text-zinc-100">Importar Estado Bancario OFX / QFX</h3>
            <p className="text-xs text-slate-500 dark:text-zinc-400">
              Carga movimientos directamente desde el archivo OFX de tu banco y asócialos a una cuenta.
            </p>
          </div>
          <button type="button" onClick={onClose} className="w-8 h-8 rounded-full flex items-center justify-center text-slate-400 hover:text-slate-600">
            <span className="material-symbols-outlined text-lg">close</span>
          </button>
        </div>

        <div className="space-y-4 text-xs">
          <div>
            <label className="font-bold text-slate-700 dark:text-zinc-300 block mb-1">Cuenta destino</label>
            <select value={targetAccount} onChange={(e) => setTargetAccount(e.target.value)} className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-zinc-700 bg-slate-50 dark:bg-zinc-800">
              {accounts.map((a) => <option key={a.id} value={a.name}>{a.name} ({a.accountType})</option>)}
            </select>
          </div>

          <label className="block border-2 border-dashed border-slate-300 dark:border-zinc-700 hover:border-teal-500 rounded-2xl p-6 text-center cursor-pointer bg-slate-50/50 dark:bg-zinc-950/30">
            <input type="file" accept=".ofx,.qfx,.xml,.txt" onChange={handleFile} className="hidden" />
            <span className="material-symbols-outlined text-3xl text-teal-600 block mb-1">description</span>
            <span className="font-bold text-slate-700 dark:text-zinc-200">
              {fileName || 'Seleccionar archivo .OFX / .QFX'}
            </span>
          </label>

          {msg && (
            <div className={`p-3 rounded-xl font-semibold border ${
              msg.type === 'error' ? 'bg-rose-50 border-rose-200 text-rose-700' : 'bg-emerald-50 border-emerald-200 text-emerald-700'
            }`}>
              {msg.text}
            </div>
          )}

          {preview && (
            <div className="p-4 rounded-xl bg-slate-50 dark:bg-zinc-800/40 border border-slate-200 dark:border-zinc-700 space-y-2">
              <div className="flex justify-between">
                <span>Movimientos leídos:</span>
                <strong>{preview.transactions.length}</strong>
              </div>
              <div className="flex justify-between text-emerald-600">
                <span>Nuevos por importar:</span>
                <strong>+{preview.newRows.length}</strong>
              </div>
              <div className="flex justify-between text-amber-600">
                <span>Duplicados omitidos:</span>
                <strong>{preview.dupes}</strong>
              </div>
              {preview.ledgerBalance !== null && (
                <label className="flex items-center gap-2 pt-2 border-t border-slate-200 dark:border-zinc-700 cursor-pointer">
                  <input type="checkbox" checked={syncBalance} onChange={(e) => setSyncBalance(e.target.checked)} className="accent-teal-600" />
                  <span>
                    También fijar saldo de corte en <strong>{formatMoney(preview.ledgerBalance, preview.currency)}</strong> al <strong>{preview.ledgerDate}</strong>
                  </span>
                </label>
              )}
            </div>
          )}

          <div className="flex justify-end gap-2 pt-3 border-t border-slate-100 dark:border-zinc-800">
            <button type="button" onClick={onClose} className="px-4 py-2 rounded-xl border border-slate-200 dark:border-zinc-700 font-bold">
              Cerrar
            </button>
            {preview && (
              <button type="button" disabled={importing} onClick={handleConfirm} className="px-5 py-2 rounded-xl bg-teal-600 hover:bg-teal-700 text-white font-bold">
                {importing ? 'Importando...' : `Importar ${preview.newRows.length} movimientos`}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

/* ──────────────────────────────────────────────────────────────────────────
 * 4. Modal: Ajustes de la Sección Cuentas
 * ────────────────────────────────────────────────────────────────────────── */
export function AccountSettingsModal({ isOpen, settings, onClose, onSave }) {
  const [defaultCurrency, setDefaultCurrency] = useState(settings.defaultCurrency || 'USD');
  const [hideZeroBalance, setHideZeroBalance] = useState(Boolean(settings.hideZeroBalance));
  const [showInvestmentAccounts, setShowInvestmentAccounts] = useState(settings.showInvestmentAccounts !== false);

  useEffect(() => {
    if (!isOpen) return;
    setDefaultCurrency(settings.defaultCurrency || 'USD');
    setHideZeroBalance(Boolean(settings.hideZeroBalance));
    setShowInvestmentAccounts(settings.showInvestmentAccounts !== false);
  }, [isOpen, settings]);

  if (!isOpen) return null;

  const handleSave = async () => {
    await onSave({ defaultCurrency, hideZeroBalance, showInvestmentAccounts });
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4">
      <div className="bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-2xl w-full max-w-md p-6 shadow-2xl space-y-4 text-xs">
        <div className="flex items-center justify-between pb-3 border-b border-slate-100 dark:border-zinc-800">
          <h3 className="font-bold text-base text-slate-900 dark:text-zinc-100">Ajustes de Cuentas</h3>
          <button type="button" onClick={onClose} className="w-8 h-8 rounded-full flex items-center justify-center text-slate-400">
            <span className="material-symbols-outlined text-lg">close</span>
          </button>
        </div>

        <div>
          <label className="font-bold block mb-1 text-slate-700 dark:text-zinc-300">Moneda por defecto para cuentas nuevas</label>
          <select value={defaultCurrency} onChange={(e) => setDefaultCurrency(e.target.value)} className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-zinc-700 bg-slate-50 dark:bg-zinc-800">
            {CURRENCY_OPTIONS.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
        </div>

        <label className="flex items-center gap-2.5 cursor-pointer">
          <input type="checkbox" checked={hideZeroBalance} onChange={(e) => setHideZeroBalance(e.target.checked)} className="w-4 h-4 accent-teal-600" />
          <span className="text-slate-700 dark:text-zinc-200">Ocultar cuentas con saldo $0.00 sin movimientos recientes</span>
        </label>

        <div className="flex justify-end gap-2 pt-3 border-t border-slate-100 dark:border-zinc-800">
          <button type="button" onClick={onClose} className="px-4 py-2 rounded-xl border border-slate-200 dark:border-zinc-700 font-bold">Cancelar</button>
          <button type="button" onClick={handleSave} className="px-5 py-2 rounded-xl bg-teal-600 hover:bg-teal-700 text-white font-bold">Guardar</button>
        </div>
      </div>
    </div>
  );
}

/* ──────────────────────────────────────────────────────────────────────────
 * 5. Modal: Pronóstico por Cuenta (Botón F - Per-Account Forecast)
 * ────────────────────────────────────────────────────────────────────────── */
export function AccountForecastModal({
  isOpen,
  account,
  currentBalance,
  recurringTransfers,
  entries,
  onClose
}) {
  const { theme } = useTheme();
  const isDark = theme === 'dark';
  const [horizon, setHorizon] = useState(60);

  const forecast = useMemo(() => {
    if (!isOpen || !account) return null;
    return buildAccountForecast(account, currentBalance, recurringTransfers, entries, horizon);
  }, [isOpen, account, currentBalance, recurringTransfers, entries, horizon]);

  const chartData = useMemo(() => {
    if (!forecast) return null;
    return {
      labels: forecast.points.map((p) => p.date.slice(5)),
      datasets: [
        {
          label: `Saldo Proyectado (${account?.name})`,
          data: forecast.points.map((p) => p.balance),
          borderColor: '#0d9488',
          backgroundColor: 'rgba(13, 148, 136, 0.14)',
          borderWidth: 2.5,
          fill: true,
          tension: 0.2,
          pointRadius: 3
        }
      ]
    };
  }, [forecast, account]);

  const chartOptions = useMemo(() => ({
    responsive: true,
    maintainAspectRatio: false,
    plugins: { legend: { display: false } },
    scales: {
      x: { ticks: { color: isDark ? '#a1a1aa' : '#64748b', font: { size: 11 } }, grid: { display: false } },
      y: {
        ticks: { color: isDark ? '#a1a1aa' : '#64748b', font: { size: 11 }, callback: (v) => `$${v}` },
        grid: { color: isDark ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.06)' }
      }
    }
  }), [isDark]);

  if (!isOpen || !account || !forecast) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4">
      <div className="bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-2xl w-full max-w-2xl p-6 shadow-2xl max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between pb-3 border-b border-slate-100 dark:border-zinc-800 mb-4">
          <div className="flex items-center gap-2.5">
            <span className="w-9 h-9 rounded-xl bg-indigo-600 text-white font-black flex items-center justify-center text-sm">
              F
            </span>
            <div>
              <h3 className="font-bold text-base text-slate-900 dark:text-zinc-100">
                Pronóstico de Cuenta: {account.name}
              </h3>
              <p className="text-xs text-slate-500 dark:text-zinc-400">
                Proyección basada en transferencias recurrentes y movimientos periódicos detectados.
              </p>
            </div>
          </div>
          <button type="button" onClick={onClose} className="w-8 h-8 rounded-full flex items-center justify-center text-slate-400">
            <span className="material-symbols-outlined text-lg">close</span>
          </button>
        </div>

        {/* Selector de horizonte */}
        <div className="flex items-center justify-between mb-4">
          <div className="flex bg-slate-100 dark:bg-zinc-800 p-1 rounded-xl text-xs font-bold">
            {[30, 60, 90].map((d) => (
              <button
                key={d}
                type="button"
                onClick={() => setHorizon(d)}
                className={`px-3 py-1 rounded-lg ${horizon === d ? 'bg-white dark:bg-zinc-900 text-indigo-600 shadow-xs' : 'text-slate-500'}`}
              >
                {d} días
              </button>
            ))}
          </div>
          <span className="text-xs text-slate-400 font-mono">{forecast.startIso} → {forecast.endIso}</span>
        </div>

        {/* KPIs Forecast */}
        <div className="grid grid-cols-3 gap-3 mb-4 text-xs">
          <div className="p-3 rounded-xl bg-slate-50 dark:bg-zinc-800/50 border border-slate-200 dark:border-zinc-700">
            <div className="text-[10px] uppercase font-bold text-slate-400">Saldo Hoy</div>
            <div className="text-base font-black font-mono text-slate-900 dark:text-zinc-100 mt-0.5">
              {formatMoney(forecast.startingBalance, account.currency)}
            </div>
          </div>
          <div className="p-3 rounded-xl bg-slate-50 dark:bg-zinc-800/50 border border-slate-200 dark:border-zinc-700">
            <div className="text-[10px] uppercase font-bold text-slate-400">Proyectado ({horizon}d)</div>
            <div className={`text-base font-black font-mono mt-0.5 ${forecast.endingBalance >= 0 ? 'text-emerald-600' : 'text-rose-600'}`}>
              {formatMoney(forecast.endingBalance, account.currency)}
            </div>
          </div>
          <div className="p-3 rounded-xl bg-slate-50 dark:bg-zinc-800/50 border border-slate-200 dark:border-zinc-700">
            <div className="text-[10px] uppercase font-bold text-slate-400">Saldo Mínimo</div>
            <div className={`text-base font-black font-mono mt-0.5 ${forecast.minBalance >= 0 ? 'text-teal-600' : 'text-rose-600'}`}>
              {formatMoney(forecast.minBalance, account.currency)}
            </div>
          </div>
        </div>

        <div className="h-[220px] w-full mb-4">
          {chartData && <ChartCanvas type="line" data={chartData} options={chartOptions} height={220} />}
        </div>

        {/* Tabla de eventos proyectados */}
        <div className="text-xs font-bold text-slate-700 dark:text-zinc-200 mb-2">
          Eventos Proyectados ({forecast.events.length})
        </div>
        {forecast.events.length === 0 ? (
          <div className="p-4 rounded-xl bg-slate-50 dark:bg-zinc-800/40 text-xs text-slate-400 text-center">
            No se detectaron transferencias recurrentes ni cargos fijos recientes para esta cuenta.
          </div>
        ) : (
          <div className="max-h-52 overflow-y-auto border border-slate-200 dark:border-zinc-800 rounded-xl divide-y divide-slate-100 dark:divide-zinc-800 text-xs">
            {forecast.events.map((ev, idx) => (
              <div key={idx} className="px-3 py-2 flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <span className="font-mono text-[11px] text-slate-400 mr-2">{ev.date}</span>
                  <span className="font-medium text-slate-800 dark:text-zinc-200 truncate">{ev.label}</span>
                </div>
                <div className="flex items-center gap-3 shrink-0 font-mono">
                  <span className={`font-bold ${ev.delta >= 0 ? 'text-emerald-600' : 'text-rose-600'}`}>
                    {ev.delta >= 0 ? '+' : ''}{formatMoney(ev.delta, account.currency)}
                  </span>
                  <span className="text-slate-500 w-24 text-right">{formatMoney(ev.projectedBalance, account.currency)}</span>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
