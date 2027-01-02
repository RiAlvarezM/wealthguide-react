import { useState, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import AppLayout from '../components/layout/AppLayout';
import { useHomeBudget } from '../context/HomeBudgetContext';
import { useHomeBudgetAccounts } from '../hooks/useHomeBudgetAccounts';
import { computeAccountLedger } from '../lib/hbAccountsEngine';
import QuickExpenseModal from '../components/gastos/QuickExpenseModal';
import ImportCsvModal from '../components/homebudget/ImportCsvModal';
import {
  AccountFormModal,
  RecurringTransfersModal,
  ImportOfxModal,
  AccountSettingsModal,
  AccountForecastModal
} from '../components/cuentas/AccountModals';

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

const TYPE_BADGE_COLORS = {
  Checking: 'bg-sky-100 text-sky-700 dark:bg-sky-950 dark:text-sky-300',
  Savings: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300',
  Credit: 'bg-rose-100 text-rose-700 dark:bg-rose-950 dark:text-rose-300',
  Debit: 'bg-indigo-100 text-indigo-700 dark:bg-indigo-950 dark:text-indigo-300',
  Cash: 'bg-amber-100 text-amber-700 dark:bg-amber-950 dark:text-amber-300',
  Inversión: 'bg-teal-100 text-teal-700 dark:bg-teal-950 dark:text-teal-300'
};

export default function CuentasDiaADia() {
  const navigate = useNavigate();
  const {
    summaryData,
    fullTransactions,
    existingFingerprints,
    handleSaveTransaction,
    handleDeleteTransaction,
    importCsvTransactions
  } = useHomeBudget();

  const {
    accounts,
    recurringTransfers,
    accountMeta,
    settings,
    createAccount,
    updateAccountConfig,
    toggleAccountHidden,
    deleteAccount,
    toggleReconciled,
    setBulkReconciled,
    saveRecurringTransfer,
    deleteRecurringTransfer,
    applyDueRecurringTransfers,
    updateSettings
  } = useHomeBudgetAccounts();

  // Cuenta seleccionada (null = vista lista general; id = vista detalle/conciliación de esa cuenta)
  const [selectedAccountId, setSelectedAccountId] = useState(null);
  const [searchTerm, setSearchTerm] = useState('');
  const [typeFilter, setTypeFilter] = useState('all'); // 'all' | 'bank' | 'credit'
  const [showHidden, setShowHidden] = useState(false);

  // Filtros en vista detalle de cuenta
  const [ledgerFilter, setLedgerFilter] = useState('since_asof'); // 'since_asof' | 'unreconciled' | 'reconciled' | 'all'
  const [txSearch, setTxSearch] = useState('');

  // Modales
  const [accountModalOpen, setAccountModalOpen] = useState(false);
  const [editingAccount, setEditingAccount] = useState(null);
  const [recurringModalOpen, setRecurringModalOpen] = useState(false);
  const [ofxModalOpen, setOfxModalOpen] = useState(false);
  const [csvModalOpen, setCsvModalOpen] = useState(false);
  const [settingsModalOpen, setSettingsModalOpen] = useState(false);
  const [forecastModalOpen, setForecastModalOpen] = useState(false);

  // Modal de transacción rápida (Gasto / Ingreso / Transferencia / Editar)
  const [txModalOpen, setTxModalOpen] = useState(false);
  const [txModalType, setTxModalType] = useState('transfer');
  const [editingTx, setEditingTx] = useState(null);

  // Precalcular saldos dinámicos y conciliados (excluye cuentas de inversión de esta vista)
  const accountCards = useMemo(() => {
    return accounts
      .filter((acc) => acc.pool !== 'inversion' && (acc.accountType || '').toLowerCase() !== 'inversión')
      .map((acc) => {
        const reconciledIds = accountMeta[acc.id]?.reconciledIds || {};
        const ledger = computeAccountLedger(acc, fullTransactions, reconciledIds);
        return {
          ...acc,
          ...ledger
        };
      });
  }, [accounts, fullTransactions, accountMeta]);

  const hiddenAccountsCount = useMemo(
    () => accountCards.filter((a) => a.hidden).length,
    [accountCards]
  );

  const selectedAccount = useMemo(
    () => accountCards.find((a) => a.id === selectedAccountId) || null,
    [accountCards, selectedAccountId]
  );

  // Resumen global de cuentas visibles (excluye ocultas y cuentas con includeInTotals === false, ej. Cash)
  const totals = useMemo(() => {
    let liquid = 0;
    let credit = 0;
    let reconciledTotal = 0;
    for (const a of accountCards) {
      if (a.hidden || a.includeInTotals === false) continue;
      reconciledTotal += a.reconciledBalance;
      if ((a.accountType || '').toLowerCase() === 'credit') {
        credit += a.currentBalance;
      } else {
        liquid += a.currentBalance;
      }
    }
    return {
      net: Math.round((liquid + credit) * 100) / 100,
      liquid: Math.round(liquid * 100) / 100,
      credit: Math.round(credit * 100) / 100,
      reconciled: Math.round(reconciledTotal * 100) / 100
    };
  }, [accountCards]);

  // Cuentas filtradas para la lista principal
  const visibleAccounts = useMemo(() => {
    return accountCards.filter((acc) => {
      if (!showHidden && acc.hidden) return false;
      if (settings.hideZeroBalance && !acc.hidden && Math.abs(acc.currentBalance) < 0.01 && acc.entriesSinceAsOf.length === 0) {
        return false;
      }
      if (searchTerm && !acc.name.toLowerCase().includes(searchTerm.toLowerCase()) && !(acc.accountType || '').toLowerCase().includes(searchTerm.toLowerCase())) {
        return false;
      }
      if (typeFilter === 'credit') return (acc.accountType || '').toLowerCase() === 'credit';
      if (typeFilter === 'bank') {
        return (acc.accountType || '').toLowerCase() !== 'credit';
      }
      return true;
    });
  }, [accountCards, showHidden, settings, searchTerm, typeFilter]);

  // Transacciones filtradas dentro de la vista detalle de cuenta
  const visibleLedgerEntries = useMemo(() => {
    if (!selectedAccount) return [];
    let list = ledgerFilter === 'all' ? selectedAccount.entries : selectedAccount.entriesSinceAsOf;
    if (ledgerFilter === 'unreconciled') list = selectedAccount.entriesSinceAsOf.filter((e) => !e.isReconciled);
    if (ledgerFilter === 'reconciled') list = selectedAccount.entriesSinceAsOf.filter((e) => e.isReconciled);
    if (txSearch.trim()) {
      const q = txSearch.trim().toLowerCase();
      list = list.filter(
        (e) =>
          (e.ledgerLabel || '').toLowerCase().includes(q) ||
          (e.payee || '').toLowerCase().includes(q) ||
          (e.notes || '').toLowerCase().includes(q) ||
          (e.date || '').includes(q)
      );
    }
    return list;
  }, [selectedAccount, ledgerFilter, txSearch]);

  // Solo cuentas visibles (no ocultas y no de inversión) para selectores de registro/transferencia
  const activeDayToDayAccounts = useMemo(
    () => accountCards.filter((a) => !a.hidden),
    [accountCards]
  );
  const accountNamesList = useMemo(
    () => activeDayToDayAccounts.map((a) => a.name),
    [activeDayToDayAccounts]
  );

  const handleSaveAccountForm = async (payload) => {
    if (payload.id) {
      await updateAccountConfig(payload.id, payload);
    } else {
      await createAccount(payload);
    }
  };

  const handleDeleteAccount = async (acc) => {
    const ok = window.confirm(
      `¿Eliminar la cuenta "${acc.name}"?\n\nLos gastos e ingresos asociados quedarán sin cuenta asignada y las transferencias desde/hacia esta cuenta se eliminarán.`
    );
    if (!ok) return;
    await deleteAccount(acc);
    if (selectedAccountId === acc.id) setSelectedAccountId(null);
  };

  const handleOpenNewTx = (type, prefillAccountName = '') => {
    setEditingTx(prefillAccountName ? { type, account: prefillAccountName, fromAccount: prefillAccountName, amount: 0, date: new Date().toISOString().slice(0, 10), _isPrefillOnly: true } : null);
    setTxModalType(type);
    setTxModalOpen(true);
  };

  const handleEditLedgerEntry = (entry) => {
    setEditingTx(entry);
    setTxModalType(entry.type || 'expense');
    setTxModalOpen(true);
  };

  const handleDeleteLedgerEntry = async (entry) => {
    if (!window.confirm(`¿Eliminar "${entry.ledgerLabel}" por ${formatMoney(Math.abs(entry.ledgerDelta))} (${entry.date})?`)) return;
    await handleDeleteTransaction(entry);
  };

  const dueRecurringCount = useMemo(() => {
    const today = new Date().toISOString().slice(0, 10);
    return recurringTransfers.filter((r) => r.active !== false && r.nextDate && r.nextDate <= today).length;
  }, [recurringTransfers]);

  return (
    <AppLayout title={selectedAccount ? `Cuenta: ${selectedAccount.name}` : 'Cuentas & Conciliación'}>
      {!selectedAccount ? (
        /* ══════════════════════════════════════════════════════════════════
         * VISTA 1: LISTA GENERAL DE CUENTAS (THE ACCOUNTS SCREEN)
         * ══════════════════════════════════════════════════════════════════ */
        <div className="space-y-5">
          {/* Header superior */}
          <div className="bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-2xl p-4 sm:p-5 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => navigate('/presupuesto')}
                className="w-9 h-9 rounded-xl border border-slate-200 dark:border-zinc-800 flex items-center justify-center text-slate-600 dark:text-zinc-400 hover:bg-slate-100 dark:hover:bg-zinc-800"
                title="Volver al Dashboard"
              >
                <span className="material-symbols-outlined text-lg">arrow_back</span>
              </button>
              <div>
                <h1 className="font-bold text-lg sm:text-xl text-slate-900 dark:text-zinc-100 flex items-center gap-2">
                  <span>Cuentas (Accounts)</span>
                  <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-teal-50 dark:bg-teal-950 text-teal-700 dark:text-teal-300 border border-teal-200/50">
                    {activeDayToDayAccounts.length} activas
                  </span>
                </h1>
                <p className="text-xs text-slate-500 dark:text-zinc-400">
                  Saldo dinámico desde fecha de corte, conciliación con ✓ verde, transferencias recurrentes, OFX y pronóstico.
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={() => {
                setEditingAccount(null);
                setAccountModalOpen(true);
              }}
              className="px-4 py-2.5 rounded-xl bg-teal-600 hover:bg-teal-700 text-white font-bold text-xs shadow-xs flex items-center justify-center gap-1.5"
            >
              <span className="material-symbols-outlined text-base">add</span>
              <span>Agregar Cuenta</span>
            </button>
          </div>

          {/* 4 KPIs de Resumen */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-xl p-4">
              <div className="text-[10px] font-bold uppercase text-slate-400">Balance Neto Cuentas</div>
              <div className={`text-lg sm:text-xl font-black font-mono mt-1 ${totals.net >= 0 ? 'text-slate-900 dark:text-zinc-100' : 'text-rose-600'}`}>
                {formatMoney(totals.net)}
              </div>
              <div className="text-[10px] text-slate-400">Calculado desde fecha corte</div>
            </div>
            <div className="bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-xl p-4">
              <div className="text-[10px] font-bold uppercase text-sky-600">Bancos / Ahorro (Liquidez)</div>
              <div className="text-lg sm:text-xl font-black font-mono text-sky-600 dark:text-sky-400 mt-1">
                {formatMoney(totals.liquid)}
              </div>
              <div className="text-[10px] text-slate-400">Excluye Cash (no validado)</div>
            </div>
            <div className="bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-xl p-4">
              <div className="text-[10px] font-bold uppercase text-rose-600">Tarjetas de Crédito</div>
              <div className="text-lg sm:text-xl font-black font-mono text-rose-600 dark:text-rose-400 mt-1">
                {formatMoney(totals.credit)}
              </div>
              <div className="text-[10px] text-slate-400">Saldos negativos = deuda</div>
            </div>
            <div className="bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-xl p-4">
              <div className="text-[10px] font-bold uppercase text-emerald-600">Conciliado Total (✓)</div>
              <div className="text-lg sm:text-xl font-black font-mono text-emerald-600 dark:text-emerald-400 mt-1">
                {formatMoney(totals.reconciled)}
              </div>
              <div className="text-[10px] text-slate-400">Solo movimientos marcados ✓</div>
            </div>
          </div>

          {/* Filtros y Buscador */}
          <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
            <div className="flex items-center gap-1.5 overflow-x-auto pb-1 sm:pb-0">
              {[
                { key: 'all', label: 'Todas' },
                { key: 'bank', label: 'Bancos & Ahorro' },
                { key: 'credit', label: 'Tarjetas (Credit)' }
              ].map((tab) => (
                <button
                  key={tab.key}
                  type="button"
                  onClick={() => setTypeFilter(tab.key)}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold shrink-0 transition-colors ${
                    typeFilter === tab.key
                      ? 'bg-slate-900 text-white dark:bg-zinc-100 dark:text-zinc-900'
                      : 'bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 text-slate-600 dark:text-zinc-400'
                  }`}
                >
                  {tab.label}
                </button>
              ))}

              <button
                type="button"
                onClick={() => setShowHidden((v) => !v)}
                className={`px-3 py-1.5 rounded-xl text-xs font-bold shrink-0 flex items-center gap-1 transition-colors ${
                  showHidden
                    ? 'bg-amber-600 text-white'
                    : 'bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 text-slate-500 dark:text-zinc-400 hover:text-slate-800'
                }`}
              >
                <span className="material-symbols-outlined text-sm">
                  {showHidden ? 'visibility' : 'visibility_off'}
                </span>
                <span>Ocultas ({hiddenAccountsCount})</span>
              </button>
            </div>

            <div className="relative sm:w-64">
              <span className="material-symbols-outlined absolute left-3 top-2.5 text-slate-400 text-sm">search</span>
              <input
                type="text"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="Buscar cuenta o tipo..."
                className="w-full pl-9 pr-3 py-2 text-xs bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-xl outline-none"
              />
            </div>
          </div>

          {/* Tip de rendimiento / calibración periódica */}
          <div className="bg-slate-50 dark:bg-zinc-900/60 border border-slate-200 dark:border-zinc-800 rounded-xl px-4 py-2.5 text-[11px] text-slate-500 dark:text-zinc-400 flex items-center gap-2">
            <span className="material-symbols-outlined text-teal-600 text-base shrink-0">tips_and_updates</span>
            <span>
              <strong>Tip:</strong> Haz clic en el lápiz de cualquier cuenta para fijar su <strong>Saldo Inicial</strong> y <strong>Fecha de corte (As-of Date)</strong> según tu estado de cuenta real; el saldo actual se calcula dinámicamente desde esa fecha hasta hoy.
            </span>
          </div>

          {/* Lista de cuentas */}
          <div className="bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-2xl overflow-hidden shadow-xs">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="bg-slate-50 dark:bg-zinc-800/60 text-slate-500 dark:text-zinc-400 border-b border-slate-200 dark:border-zinc-800 uppercase text-[11px]">
                    <th className="py-3 px-4">Cuenta</th>
                    <th className="py-3 px-3">Tipo</th>
                    <th className="py-3 px-3">Corte (As-of)</th>
                    <th className="py-3 px-3 text-right">Saldo Inicial</th>
                    <th className="py-3 px-3 text-right">Saldo Actual</th>
                    <th className="py-3 px-3 text-right">Conciliado (✓)</th>
                    <th className="py-3 px-4 text-right">Acciones</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-zinc-800/60">
                  {visibleAccounts.map((acc) => {
                    const badgeClass = TYPE_BADGE_COLORS[acc.accountType] || 'bg-slate-100 text-slate-700 dark:bg-zinc-800 dark:text-zinc-300';
                    return (
                      <tr
                        key={acc.id}
                        onClick={() => setSelectedAccountId(acc.id)}
                        className={`hover:bg-slate-50 dark:hover:bg-zinc-800/40 cursor-pointer transition-colors ${
                          acc.hidden ? 'opacity-55 bg-slate-50/40 dark:bg-zinc-950/30' : ''
                        }`}
                      >
                        <td className="py-3 px-4">
                          <div className="font-bold text-slate-900 dark:text-zinc-100 flex items-center gap-2 flex-wrap">
                            <span>{acc.name}</span>
                            <span className="text-[10px] font-mono text-slate-400">{acc.currency}</span>
                            {acc.hidden && (
                              <span className="text-[9px] font-bold px-1.5 py-0.5 rounded bg-slate-200 dark:bg-zinc-800 text-slate-600 dark:text-zinc-300">
                                Oculta / Cerrada
                              </span>
                            )}
                            {acc.includeInTotals === false && (
                              <span className="text-[9px] font-bold px-1.5 py-0.5 rounded bg-amber-50 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300 border border-amber-200/60">
                                No suma a liquidez
                              </span>
                            )}
                          </div>
                          <div className="text-[10px] text-slate-400">
                            {acc.entriesSinceAsOf.length} mov. desde corte • {acc.reconciledCount} ✓
                          </div>
                        </td>
                        <td className="py-3 px-3">
                          <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${badgeClass}`}>
                            {acc.accountType}
                          </span>
                        </td>
                        <td className="py-3 px-3 font-mono text-[11px] text-slate-500">
                          {acc.asOfDate}
                        </td>
                        <td className="py-3 px-3 text-right font-mono text-slate-500">
                          {formatMoney(acc.initialBalance, acc.currency)}
                        </td>
                        <td className={`py-3 px-3 text-right font-mono font-black ${
                          acc.currentBalance >= 0 ? 'text-slate-900 dark:text-zinc-100' : 'text-rose-600 dark:text-rose-400'
                        }`}>
                          {formatMoney(acc.currentBalance, acc.currency)}
                        </td>
                        <td className="py-3 px-3 text-right font-mono font-bold text-emerald-600 dark:text-emerald-400">
                          {formatMoney(acc.reconciledBalance, acc.currency)}
                        </td>
                        <td
                          className="py-3 px-4 text-right whitespace-nowrap"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => setSelectedAccountId(acc.id)}
                              title="Ver movimientos y conciliar"
                              className="px-2 py-1 rounded-lg bg-teal-50 dark:bg-teal-950/50 text-teal-700 dark:text-teal-300 font-bold text-[11px] hover:bg-teal-100"
                            >
                              Ver
                            </button>
                            <button
                              type="button"
                              onClick={() => toggleAccountHidden(acc)}
                              title={acc.hidden ? 'Volver a mostrar cuenta (reactivar)' : 'Ocultar cuenta cerrada (mantiene historial)'}
                              className={`p-1.5 rounded-lg transition-colors ${
                                acc.hidden
                                  ? 'text-emerald-600 hover:bg-emerald-50 dark:hover:bg-emerald-950/50'
                                  : 'text-slate-400 hover:text-amber-600 hover:bg-amber-50 dark:hover:bg-amber-950/50'
                              }`}
                            >
                              <span className="material-symbols-outlined text-base">
                                {acc.hidden ? 'visibility' : 'visibility_off'}
                              </span>
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setEditingAccount(acc);
                                setAccountModalOpen(true);
                              }}
                              title="Editar saldo inicial y fecha corte"
                              className="p-1.5 rounded-lg text-slate-400 hover:text-teal-600 hover:bg-slate-100 dark:hover:bg-zinc-800"
                            >
                              <span className="material-symbols-outlined text-base">edit</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDeleteAccount(acc)}
                              title="Eliminar cuenta"
                              className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/50"
                            >
                              <span className="material-symbols-outlined text-base">delete</span>
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* Barra Inferior de 4 Acciones (estilo HomeBudget: Transfer, Recurring, Import OFX/CSV, Settings) */}
          <div className="bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-2xl p-3 shadow-xs grid grid-cols-2 sm:grid-cols-4 gap-2">
            <button
              type="button"
              onClick={() => handleOpenNewTx('transfer')}
              className="flex items-center justify-center gap-2 py-2.5 px-3 rounded-xl bg-teal-50 dark:bg-teal-950/40 hover:bg-teal-100 text-teal-700 dark:text-teal-300 font-bold text-xs transition-colors"
            >
              <span className="material-symbols-outlined text-base">swap_horiz</span>
              <span>Transferencia</span>
            </button>

            <button
              type="button"
              onClick={() => setRecurringModalOpen(true)}
              className="flex items-center justify-center gap-2 py-2.5 px-3 rounded-xl bg-indigo-50 dark:bg-indigo-950/40 hover:bg-indigo-100 text-indigo-700 dark:text-indigo-300 font-bold text-xs transition-colors relative"
            >
              <span className="material-symbols-outlined text-base">repeat</span>
              <span>Recurrentes ({recurringTransfers.length})</span>
              {dueRecurringCount > 0 && (
                <span className="px-1.5 py-0.2 rounded-full bg-rose-600 text-white text-[10px]">
                  {dueRecurringCount}
                </span>
              )}
            </button>

            <div className="flex gap-1">
              <button
                type="button"
                onClick={() => setOfxModalOpen(true)}
                className="flex-1 flex items-center justify-center gap-1.5 py-2.5 px-2.5 rounded-xl bg-sky-50 dark:bg-sky-950/40 hover:bg-sky-100 text-sky-700 dark:text-sky-300 font-bold text-xs transition-colors"
              >
                <span className="material-symbols-outlined text-base">description</span>
                <span>OFX</span>
              </button>
              <button
                type="button"
                onClick={() => setCsvModalOpen(true)}
                className="flex-1 flex items-center justify-center gap-1.5 py-2.5 px-2.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 hover:bg-emerald-100 text-emerald-700 dark:text-emerald-300 font-bold text-xs transition-colors"
              >
                <span className="material-symbols-outlined text-base">upload_file</span>
                <span>CSV</span>
              </button>
            </div>

            <button
              type="button"
              onClick={() => setSettingsModalOpen(true)}
              className="flex items-center justify-center gap-2 py-2.5 px-3 rounded-xl bg-slate-100 dark:bg-zinc-800 hover:bg-slate-200 dark:hover:bg-zinc-700 text-slate-700 dark:text-zinc-200 font-bold text-xs transition-colors"
            >
              <span className="material-symbols-outlined text-base">tune</span>
              <span>Ajustes Cuentas</span>
            </button>
          </div>
        </div>
      ) : (
        /* ══════════════════════════════════════════════════════════════════
         * VISTA 2: DETALLE DE CUENTA, TRANSACCIONES, CONCILIACIÓN ✓ Y FORECAST (F)
         * ══════════════════════════════════════════════════════════════════ */
        <div className="space-y-5">
          {/* Header Cuenta */}
          <div className="bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-2xl p-4 sm:p-5 shadow-xs flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => setSelectedAccountId(null)}
                className="w-9 h-9 rounded-xl border border-slate-200 dark:border-zinc-800 flex items-center justify-center text-slate-600 dark:text-zinc-400 hover:bg-slate-100 dark:hover:bg-zinc-800"
                title="Volver a Cuentas"
              >
                <span className="material-symbols-outlined text-lg">arrow_back</span>
              </button>
              <div>
                <div className="flex items-center gap-2 flex-wrap">
                  <h1 className="font-bold text-lg sm:text-xl text-slate-900 dark:text-zinc-100">
                    {selectedAccount.name}
                  </h1>
                  <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-slate-100 dark:bg-zinc-800 text-slate-600 dark:text-zinc-300">
                    {selectedAccount.accountType}
                  </span>
                  <span className="text-[10px] font-mono font-bold px-2 py-0.5 rounded-full bg-teal-50 dark:bg-teal-950 text-teal-700 dark:text-teal-300">
                    {selectedAccount.currency}
                  </span>
                </div>
                <p className="text-xs text-slate-500 dark:text-zinc-400">
                  Saldo inicial {formatMoney(selectedAccount.initialBalance, selectedAccount.currency)} al{' '}
                  <strong className="font-mono">{selectedAccount.asOfDate}</strong>
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2 flex-wrap">
              {/* Botón F: Per-Account Forecast */}
              <button
                type="button"
                onClick={() => setForecastModalOpen(true)}
                title="Pronóstico de saldo de esta cuenta (Forecast)"
                className="px-3 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-black text-xs shadow-xs flex items-center gap-1.5"
              >
                <span className="w-5 h-5 rounded-md bg-white/20 flex items-center justify-center text-[11px]">F</span>
                <span>Pronóstico</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setEditingAccount(selectedAccount);
                  setAccountModalOpen(true);
                }}
                className="px-3 py-2 rounded-xl border border-slate-200 dark:border-zinc-700 text-slate-700 dark:text-zinc-200 font-bold text-xs hover:bg-slate-50 dark:hover:bg-zinc-800 flex items-center gap-1"
              >
                <span className="material-symbols-outlined text-sm">edit</span>
                <span>Saldo / Corte</span>
              </button>

              <button
                type="button"
                onClick={() => handleOpenNewTx('expense', selectedAccount.name)}
                className="px-3 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white font-bold text-xs"
              >
                + Gasto
              </button>
              <button
                type="button"
                onClick={() => handleOpenNewTx('income', selectedAccount.name)}
                className="px-3 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs"
              >
                + Ingreso
              </button>
              <button
                type="button"
                onClick={() => handleOpenNewTx('transfer', selectedAccount.name)}
                className="px-3 py-2 rounded-xl bg-teal-600 hover:bg-teal-700 text-white font-bold text-xs"
              >
                ⇄ Transferir
              </button>
            </div>
          </div>

          {/* 4 KPIs de Conciliación */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-xl p-4">
              <div className="text-[10px] font-bold uppercase text-slate-400">Saldo Inicial ({selectedAccount.asOfDate})</div>
              <div className="text-lg font-black font-mono text-slate-700 dark:text-zinc-200 mt-1">
                {formatMoney(selectedAccount.initialBalance, selectedAccount.currency)}
              </div>
              <div className="text-[10px] text-slate-400">Base del estado de cuenta</div>
            </div>
            <div className="bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-xl p-4">
              <div className="text-[10px] font-bold uppercase text-slate-400">Saldo Actual (Todos)</div>
              <div className={`text-lg font-black font-mono mt-1 ${selectedAccount.currentBalance >= 0 ? 'text-slate-900 dark:text-zinc-100' : 'text-rose-600'}`}>
                {formatMoney(selectedAccount.currentBalance, selectedAccount.currency)}
              </div>
              <div className="text-[10px] text-slate-400">
                +{formatMoney(selectedAccount.totalInflows)} / −{formatMoney(selectedAccount.totalOutflows)}
              </div>
            </div>
            <div className="bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800/60 rounded-xl p-4">
              <div className="text-[10px] font-bold uppercase text-emerald-700 dark:text-emerald-300">Saldo Conciliado (Solo ✓)</div>
              <div className="text-lg font-black font-mono text-emerald-700 dark:text-emerald-300 mt-1">
                {formatMoney(selectedAccount.reconciledBalance, selectedAccount.currency)}
              </div>
              <div className="text-[10px] text-emerald-600 dark:text-emerald-400">
                {selectedAccount.reconciledCount} marcados con ✓ verde
              </div>
            </div>
            <div className="bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-xl p-4">
              <div className="text-[10px] font-bold uppercase text-amber-600">Pendiente Sin Conciliar</div>
              <div className="text-lg font-black font-mono text-amber-600 dark:text-amber-400 mt-1">
                {formatMoney(selectedAccount.unreconciledDiff, selectedAccount.currency)}
              </div>
              <div className="text-[10px] text-slate-400">
                {selectedAccount.unreconciledCount} mov. sin check
              </div>
            </div>
          </div>

          {/* Barra de filtros y acciones masivas de conciliación */}
          <div className="flex flex-col md:flex-row items-stretch md:items-center justify-between gap-3">
            <div className="flex items-center gap-1.5 overflow-x-auto pb-1 md:pb-0">
              {[
                { key: 'since_asof', label: `Desde ${selectedAccount.asOfDate} (${selectedAccount.entriesSinceAsOf.length})` },
                { key: 'unreconciled', label: `Sin conciliar (${selectedAccount.unreconciledCount})` },
                { key: 'reconciled', label: `Conciliados (${selectedAccount.reconciledCount})` },
                { key: 'all', label: `Todo el histórico (${selectedAccount.entries.length})` }
              ].map((f) => (
                <button
                  key={f.key}
                  type="button"
                  onClick={() => setLedgerFilter(f.key)}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold shrink-0 ${
                    ledgerFilter === f.key
                      ? 'bg-slate-900 text-white dark:bg-zinc-100 dark:text-zinc-900'
                      : 'bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 text-slate-600 dark:text-zinc-400'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-2">
              <input
                type="text"
                value={txSearch}
                onChange={(e) => setTxSearch(e.target.value)}
                placeholder="Buscar movimiento..."
                className="flex-1 md:w-48 px-3 py-1.5 text-xs bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-xl outline-none"
              />
              <button
                type="button"
                onClick={() => setBulkReconciled(selectedAccount.id, selectedAccount.entriesSinceAsOf.map((e) => e.id), true)}
                className="px-2.5 py-1.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 text-[11px] font-bold whitespace-nowrap"
                title="Marcar todos los movimientos desde fecha de corte como conciliados"
              >
                ✓ Todos
              </button>
              <button
                type="button"
                onClick={() => setBulkReconciled(selectedAccount.id, selectedAccount.entriesSinceAsOf.map((e) => e.id), false)}
                className="px-2.5 py-1.5 rounded-xl bg-slate-100 dark:bg-zinc-800 text-slate-600 dark:text-zinc-300 text-[11px] font-bold whitespace-nowrap"
              >
                Limpiar
              </button>
            </div>
          </div>

          {/* Tabla de Movimientos de la Cuenta con Check Verde ✓ + Saldo Corrido + Editar/Borrar */}
          <div className="bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-2xl overflow-hidden shadow-xs">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="bg-slate-50 dark:bg-zinc-800/60 text-slate-500 dark:text-zinc-400 border-b border-slate-200 dark:border-zinc-800 uppercase text-[11px]">
                    <th className="py-3 px-3 text-center w-12">✓</th>
                    <th className="py-3 px-3">Fecha</th>
                    <th className="py-3 px-3">Concepto / Categoría</th>
                    <th className="py-3 px-3">Tipo</th>
                    <th className="py-3 px-3 text-right">Monto</th>
                    <th className="py-3 px-3 text-right">Saldo</th>
                    <th className="py-3 px-3 text-right">Acciones</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-zinc-800/60">
                  {visibleLedgerEntries.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="py-10 text-center text-slate-400">
                        No hay movimientos en esta vista.
                      </td>
                    </tr>
                  ) : (
                    visibleLedgerEntries.slice(0, 300).map((entry) => (
                      <tr
                        key={`${entry.type}_${entry.id}`}
                        className={`hover:bg-slate-50 dark:hover:bg-zinc-800/40 transition-colors ${
                          !entry.inPeriod ? 'opacity-50' : ''
                        }`}
                      >
                        <td className="py-2.5 px-3 text-center">
                          <button
                            type="button"
                            onClick={() => toggleReconciled(selectedAccount.id, entry.id)}
                            title={entry.isReconciled ? 'Conciliado (clic para desmarcar)' : 'Marcar como conciliado ✓'}
                            className={`w-6 h-6 rounded-full inline-flex items-center justify-center border transition-all ${
                              entry.isReconciled
                                ? 'bg-emerald-500 border-emerald-600 text-white shadow-xs'
                                : 'border-slate-300 dark:border-zinc-600 text-transparent hover:border-emerald-400 hover:text-emerald-400'
                            }`}
                          >
                            <span className="material-symbols-outlined text-[15px]">check</span>
                          </button>
                        </td>
                        <td className="py-2.5 px-3 font-mono text-[11px] text-slate-500 whitespace-nowrap">
                          {entry.date}
                        </td>
                        <td className="py-2.5 px-3">
                          <div className="font-semibold text-slate-900 dark:text-zinc-100">
                            {entry.ledgerLabel}
                          </div>
                          {(entry.payee || entry.notes) && (
                            <div className="text-[10px] text-slate-400 truncate max-w-xs">
                              {[entry.payee, entry.notes].filter(Boolean).join(' • ')}
                            </div>
                          )}
                        </td>
                        <td className="py-2.5 px-3">
                          <span className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                            entry.type === 'income'
                              ? 'bg-emerald-50 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300'
                              : entry.type === 'transfer'
                              ? 'bg-teal-50 dark:bg-teal-950 text-teal-700 dark:text-teal-300'
                              : 'bg-rose-50 dark:bg-rose-950 text-rose-700 dark:text-rose-300'
                          }`}>
                            {entry.ledgerKind}
                          </span>
                        </td>
                        <td className={`py-2.5 px-3 text-right font-mono font-bold whitespace-nowrap ${
                          entry.ledgerDelta >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'
                        }`}>
                          {entry.ledgerDelta >= 0 ? '+' : ''}{formatMoney(entry.ledgerDelta, selectedAccount.currency)}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono font-semibold text-slate-700 dark:text-zinc-300 whitespace-nowrap">
                          {entry.runningBalance !== null ? formatMoney(entry.runningBalance, selectedAccount.currency) : '—'}
                        </td>
                        <td className="py-2.5 px-3 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => handleEditLedgerEntry(entry)}
                              title="Editar movimiento"
                              className="p-1 rounded-lg text-slate-400 hover:text-teal-600 hover:bg-teal-50 dark:hover:bg-teal-950/50"
                            >
                              <span className="material-symbols-outlined text-base">edit</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDeleteLedgerEntry(entry)}
                              title="Eliminar movimiento"
                              className="p-1 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/50"
                            >
                              <span className="material-symbols-outlined text-base">delete</span>
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
            {visibleLedgerEntries.length > 300 && (
              <div className="p-3 text-center text-[11px] text-slate-400 border-t border-slate-100 dark:border-zinc-800">
                Mostrando los 300 movimientos más recientes de {visibleLedgerEntries.length}. Usa el buscador o fija una fecha de corte más reciente para agilizar.
              </div>
            )}
          </div>
        </div>
      )}

      {/* Modales */}
      <AccountFormModal
        isOpen={accountModalOpen}
        editingAccount={editingAccount}
        defaultCurrency={settings.defaultCurrency}
        onClose={() => setAccountModalOpen(false)}
        onSave={handleSaveAccountForm}
      />

      <RecurringTransfersModal
        isOpen={recurringModalOpen}
        accounts={activeDayToDayAccounts}
        recurringTransfers={recurringTransfers}
        onClose={() => setRecurringModalOpen(false)}
        onSaveRule={saveRecurringTransfer}
        onDeleteRule={deleteRecurringTransfer}
        onApplyDue={applyDueRecurringTransfers}
      />

      <ImportOfxModal
        isOpen={ofxModalOpen}
        accounts={activeDayToDayAccounts}
        defaultAccountName={selectedAccount?.name || ''}
        existingFingerprints={existingFingerprints}
        onClose={() => setOfxModalOpen(false)}
        onImportTransactions={importCsvTransactions}
        onUpdateAccountBalance={updateAccountConfig}
      />

      <ImportCsvModal
        isOpen={csvModalOpen}
        onClose={() => setCsvModalOpen(false)}
        existingFingerprints={existingFingerprints}
        onImport={importCsvTransactions}
      />

      <AccountSettingsModal
        isOpen={settingsModalOpen}
        settings={settings}
        onClose={() => setSettingsModalOpen(false)}
        onSave={updateSettings}
      />

      <AccountForecastModal
        isOpen={forecastModalOpen}
        account={selectedAccount}
        currentBalance={selectedAccount?.currentBalance || 0}
        recurringTransfers={recurringTransfers}
        entries={selectedAccount?.entriesSinceAsOf || []}
        onClose={() => setForecastModalOpen(false)}
      />

      <QuickExpenseModal
        isOpen={txModalOpen}
        initialType={txModalType}
        editingTx={editingTx?._isPrefillOnly ? null : editingTx}
        defaultAccount={editingTx?._isPrefillOnly ? editingTx.account : ''}
        onClose={() => {
          setTxModalOpen(false);
          setEditingTx(null);
        }}
        onSave={handleSaveTransaction}
        categories={summaryData.categories || []}
        accounts={accountNamesList}
        incomeSources={summaryData.incomeSources || []}
      />
    </AppLayout>
  );
}
