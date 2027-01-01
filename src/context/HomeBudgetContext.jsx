import { createContext, useContext, useState, useMemo, useEffect, useCallback } from 'react';
import {
  collection,
  addDoc,
  updateDoc,
  deleteDoc,
  doc,
  onSnapshot,
  writeBatch,
  serverTimestamp
} from 'firebase/firestore';
import { db } from '../firebase/config';
import { useAuthContext } from './AuthContext';
import summaryData from '../data/homebudgetSummary.json';
import {
  isInvestmentExpense,
  classifyTransfer,
  groupAccountsByPool,
  normalizeIncomeSource
} from '../lib/accountClassification';
import { buildTxFingerprint } from '../lib/homebudgetParser';

const HomeBudgetContext = createContext(null);
const HB_COLLECTION = 'homebudgetTransactions';

function createEmptyMonth(monthStr) {
  const [y, m] = (monthStr || '2026-12').split('-').map(Number);
  return {
    month: monthStr,
    year: y || 2026,
    monthNum: m || 12,
    totalExpenses: 0,
    livingExpenses: 0,
    investmentSavings: 0,
    totalIncome: 0,
    netSavings: 0,
    realNetSavings: 0,
    freeCashFlow: 0,
    savingsRate: 0,
    operatingSavingsRate: 0,
    realSavingsRate: 0,
    expensesByCategory: {},
    livingExpensesByCategory: {},
    investmentBySubcategory: {},
    expensesBySubcategory: {},
    incomeBySource: {},
    expensesCount: 0,
    incomesCount: 0,
    transfersCount: 0,
    internalTransfersCount: 0,
    internalTransfersAmount: 0
  };
}

export function HomeBudgetProvider({ children }) {
  const { user, approved } = useAuthContext();

  // Modo de vista: 'pools' (2 Bolsas: Costo de Vida vs Inversión) | 'classic' (HomeBudget Histórico)
  const [viewMode, setViewMode] = useState(() => {
    try {
      return localStorage.getItem('wealthguide_hb_viewmode') || 'pools';
    } catch {
      return 'pools';
    }
  });

  const toggleViewMode = () => {
    const next = viewMode === 'pools' ? 'classic' : 'pools';
    setViewMode(next);
    try { localStorage.setItem('wealthguide_hb_viewmode', next); } catch { /* noop */ }
  };

  // Transacciones adicionales/importadas sincronizadas en Firestore (colección `homebudgetTransactions`)
  const [customTransactions, setCustomTransactions] = useState([]);
  const [firestoreSynced, setFirestoreSynced] = useState(false);

  useEffect(() => {
    if (!user || approved !== true) {
      setCustomTransactions([]);
      setFirestoreSynced(false);
      return;
    }

    const colRef = collection(db, HB_COLLECTION);
    const unsubscribe = onSnapshot(
      colRef,
      (snap) => {
        const docs = snap.docs.map((d) => ({
          ...d.data(),
          id: d.id,
          firestoreId: d.id,
          isFirestore: true
        }));
        setCustomTransactions(docs);
        setFirestoreSynced(true);

        // Migración única silenciosa desde localStorage si había movimientos previos locales
        try {
          const legacyRaw = localStorage.getItem('wealthguide_custom_expenses');
          const migratedFlag = localStorage.getItem('wealthguide_custom_expenses_migrated');
          if (legacyRaw && !migratedFlag) {
            const legacy = JSON.parse(legacyRaw);
            if (Array.isArray(legacy) && legacy.length > 0) {
              const existingFps = new Set(docs.map((x) => x.fingerprint || buildTxFingerprint(x)));
              const toMigrate = legacy.filter((x) => !existingFps.has(buildTxFingerprint(x)));
              if (toMigrate.length > 0) {
                const batch = writeBatch(db);
                toMigrate.slice(0, 400).forEach((item) => {
                  const ref = doc(collection(db, HB_COLLECTION));
                  batch.set(ref, {
                    ...item,
                    fingerprint: buildTxFingerprint(item),
                    migratedFromLocal: true,
                    createdAt: serverTimestamp()
                  });
                });
                batch.commit().catch((err) => console.warn('Migración localStorage omitida:', err));
              }
            }
            localStorage.setItem('wealthguide_custom_expenses_migrated', 'true');
          }
        } catch {
          /* noop */
        }
      },
      (err) => {
        console.warn('No se pudo escuchar homebudgetTransactions en Firestore, usando localStorage:', err.message);
        try {
          const saved = localStorage.getItem('wealthguide_custom_expenses');
          setCustomTransactions(saved ? JSON.parse(saved) : []);
        } catch {
          setCustomTransactions([]);
        }
        setFirestoreSynced(false);
      }
    );

    return unsubscribe;
  }, [user, approved]);

  // Base histórica completa bajo demanda (20,224 gastos, 1,974 ingresos, 2,878 transferencias)
  const [fullTransactions, setFullTransactions] = useState(null);

  useEffect(() => {
    let isMounted = true;
    fetch('/data/homebudgetTransactions.json')
      .then((res) => res.json())
      .then((data) => {
        if (isMounted) setFullTransactions(data);
      })
      .catch((err) => console.log('Using pre-indexed summary transactions', err));
    return () => { isMounted = false; };
  }, []);

  // Índice de fingerprints existentes (histórico + Firestore) para evitar duplicados al importar CSV
  const existingFingerprints = useMemo(() => {
    const set = new Set();
    if (fullTransactions) {
      (fullTransactions.expenses || []).forEach((e) => set.add(buildTxFingerprint({ ...e, type: 'expense' })));
      (fullTransactions.incomes || []).forEach((i) => set.add(buildTxFingerprint({ ...i, type: 'income' })));
      (fullTransactions.transfers || []).forEach((t) => set.add(buildTxFingerprint({ ...t, type: 'transfer' })));
    } else {
      (summaryData.recentExpenses || []).forEach((e) => set.add(buildTxFingerprint({ ...e, type: 'expense' })));
      (summaryData.recentIncomes || []).forEach((i) => set.add(buildTxFingerprint({ ...i, type: 'income' })));
      (summaryData.recentTransfers || []).forEach((t) => set.add(buildTxFingerprint({ ...t, type: 'transfer' })));
    }
    customTransactions.forEach((c) => set.add(c.fingerprint || buildTxFingerprint(c)));
    return set;
  }, [fullTransactions, customTransactions]);

  // Consolidar resúmenes mensuales (históricos + meses con movimientos en Firestore)
  const monthlySummaries = useMemo(() => {
    const baseList = summaryData.monthlySummaries || [];
    const map = new Map();
    for (const m of baseList) {
      map.set(m.month, {
        ...m,
        expensesByCategory: { ...(m.expensesByCategory || {}) },
        livingExpensesByCategory: { ...(m.livingExpensesByCategory || {}) },
        investmentBySubcategory: { ...(m.investmentBySubcategory || {}) },
        incomeBySource: { ...(m.incomeBySource || {}) }
      });
    }

    for (const t of customTransactions) {
      if (!t.date || t.date.length < 7) continue;
      const ym = t.date.substring(0, 7);
      if (!map.has(ym)) map.set(ym, createEmptyMonth(ym));
      const m = map.get(ym);
      const amt = Number(t.amount) || 0;

      if (t.type === 'expense') {
        m.totalExpenses = Math.round((m.totalExpenses + amt) * 100) / 100;
        m.expensesCount = (m.expensesCount || 0) + 1;
        const cat = t.category || 'Varias';
        m.expensesByCategory[cat] = Math.round(((m.expensesByCategory[cat] || 0) + amt) * 100) / 100;
        if (isInvestmentExpense(t)) {
          m.investmentSavings = Math.round((m.investmentSavings + amt) * 100) / 100;
          const target = t.subcategory || t.account || 'Inversión';
          m.investmentBySubcategory[target] = Math.round(((m.investmentBySubcategory[target] || 0) + amt) * 100) / 100;
        } else {
          m.livingExpenses = Math.round((m.livingExpenses + amt) * 100) / 100;
          m.livingExpensesByCategory[cat] = Math.round(((m.livingExpensesByCategory[cat] || 0) + amt) * 100) / 100;
        }
      } else if (t.type === 'income') {
        m.totalIncome = Math.round((m.totalIncome + amt) * 100) / 100;
        m.incomesCount = (m.incomesCount || 0) + 1;
        const src = normalizeIncomeSource(t.description || t.payee || 'Otros');
        m.incomeBySource[src] = Math.round(((m.incomeBySource[src] || 0) + amt) * 100) / 100;
      } else if (t.type === 'transfer') {
        m.transfersCount = (m.transfersCount || 0) + 1;
        if (!t.isFundingLeg) {
          const kind = classifyTransfer(t.fromAccount || t.account, t.toAccount);
          if (kind === 'investment_contribution') {
            m.investmentSavings = Math.round((m.investmentSavings + amt) * 100) / 100;
            const target = t.toAccount || 'Inversión';
            m.investmentBySubcategory[target] = Math.round(((m.investmentBySubcategory[target] || 0) + amt) * 100) / 100;
          } else if (kind === 'investment_withdrawal') {
            m.investmentSavings = Math.round((m.investmentSavings - amt) * 100) / 100;
          } else {
            m.internalTransfersCount = (m.internalTransfersCount || 0) + 1;
            m.internalTransfersAmount = Math.round(((m.internalTransfersAmount || 0) + amt) * 100) / 100;
          }
        }
      }
    }

    const list = Array.from(map.values()).sort((a, b) => a.month.localeCompare(b.month));
    for (const m of list) {
      m.netSavings = Math.round((m.totalIncome - m.totalExpenses) * 100) / 100;
      m.realNetSavings = Math.round((m.totalIncome - m.livingExpenses) * 100) / 100;
      m.freeCashFlow = Math.round((m.totalIncome - m.livingExpenses - m.investmentSavings) * 100) / 100;
      m.savingsRate = m.totalIncome > 0 ? Math.round(((m.totalIncome - m.totalExpenses) / m.totalIncome) * 1000) / 10 : 0;
      m.operatingSavingsRate = m.totalIncome > 0 ? Math.round((m.realNetSavings / m.totalIncome) * 1000) / 10 : 0;
      m.realSavingsRate = m.totalIncome > 0 ? Math.round((m.investmentSavings / m.totalIncome) * 1000) / 10 : 0;
    }
    return list;
  }, [customTransactions]);

  // Recalcular resúmenes anuales incluyendo cualquier movimiento nuevo en Firestore
  const yearlySummaries = useMemo(() => {
    const map = {};
    for (const m of monthlySummaries) {
      const y = m.year;
      if (!map[y]) {
        map[y] = {
          year: y,
          totalExpenses: 0,
          livingExpenses: 0,
          investmentSavings: 0,
          totalIncome: 0,
          netSavings: 0,
          realNetSavings: 0,
          freeCashFlow: 0,
          savingsRate: 0,
          operatingSavingsRate: 0,
          realSavingsRate: 0,
          monthsCount: 0
        };
      }
      const yr = map[y];
      yr.totalExpenses = Math.round((yr.totalExpenses + m.totalExpenses) * 100) / 100;
      yr.livingExpenses = Math.round((yr.livingExpenses + m.livingExpenses) * 100) / 100;
      yr.investmentSavings = Math.round((yr.investmentSavings + m.investmentSavings) * 100) / 100;
      yr.totalIncome = Math.round((yr.totalIncome + m.totalIncome) * 100) / 100;
      yr.monthsCount++;
    }
    return Object.values(map)
      .sort((a, b) => a.year - b.year)
      .map((yr) => {
        yr.netSavings = Math.round((yr.totalIncome - yr.totalExpenses) * 100) / 100;
        yr.realNetSavings = Math.round((yr.totalIncome - yr.livingExpenses) * 100) / 100;
        yr.freeCashFlow = Math.round((yr.totalIncome - yr.livingExpenses - yr.investmentSavings) * 100) / 100;
        yr.savingsRate = yr.totalIncome > 0 ? Math.round((yr.netSavings / yr.totalIncome) * 1000) / 10 : 0;
        yr.operatingSavingsRate = yr.totalIncome > 0 ? Math.round((yr.realNetSavings / yr.totalIncome) * 1000) / 10 : 0;
        yr.realSavingsRate = yr.totalIncome > 0 ? Math.round((yr.investmentSavings / yr.totalIncome) * 1000) / 10 : 0;
        return yr;
      });
  }, [monthlySummaries]);

  const allMonths = useMemo(() => monthlySummaries.map((m) => m.month), [monthlySummaries]);

  // Mes por defecto: el último con movimientos registrados (Diciembre 2026 o más reciente)
  const defaultMonth = useMemo(() => {
    for (let i = monthlySummaries.length - 1; i >= 0; i--) {
      if (monthlySummaries[i].totalExpenses > 0 || monthlySummaries[i].totalIncome > 0) {
        return monthlySummaries[i].month;
      }
    }
    return monthlySummaries[monthlySummaries.length - 1]?.month || '2026-12';
  }, [monthlySummaries]);

  const [selectedMonth, setSelectedMonth] = useState(defaultMonth);

  const monthIndex = useMemo(() => allMonths.indexOf(selectedMonth), [allMonths, selectedMonth]);

  const handlePrevMonth = () => {
    if (monthIndex > 0) setSelectedMonth(allMonths[monthIndex - 1]);
  };

  const handleNextMonth = () => {
    if (monthIndex < allMonths.length - 1) setSelectedMonth(allMonths[monthIndex + 1]);
  };

  // Guardar nueva transacción manual en Firestore (o actualizar existente si trae firestoreId)
  const handleSaveTransaction = useCallback(async (newTx) => {
    const { id: _clientId, firestoreId, isFirestore: _isFs, ...rest } = newTx;
    const normalizedRest =
      rest.type === 'income'
        ? {
            ...rest,
            description: normalizeIncomeSource(rest.description || rest.payee),
            payee: normalizeIncomeSource(rest.payee || rest.description)
          }
        : rest;

    const payload = {
      ...normalizedRest,
      amount: Math.round((Number(normalizedRest.amount) || 0) * 100) / 100,
      device: normalizedRest.device || 'Web App',
      fingerprint: buildTxFingerprint(normalizedRest),
      updatedBy: user?.email || ''
    };

    try {
      if (firestoreId) {
        await updateDoc(doc(db, HB_COLLECTION, firestoreId), {
          ...payload,
          updatedAt: serverTimestamp()
        });
      } else {
        await addDoc(collection(db, HB_COLLECTION), {
          ...payload,
          createdBy: user?.email || '',
          createdAt: serverTimestamp()
        });
      }
    } catch (err) {
      console.warn('Guardado en Firestore falló, guardando en localStorage:', err);
      setCustomTransactions((prev) => {
        const updated = [{ ...payload, id: firestoreId || `local_${Date.now()}` }, ...prev];
        try { localStorage.setItem('wealthguide_custom_expenses', JSON.stringify(updated)); } catch { /* noop */ }
        return updated;
      });
    }

    if (payload.date && payload.date.length >= 7) {
      setSelectedMonth(payload.date.substring(0, 7));
    }
  }, [user]);

  const handleDeleteCustomTransaction = useCallback(async (txId) => {
    if (!txId) return;
    await deleteDoc(doc(db, HB_COLLECTION, txId));
  }, []);

  // Importar lote de transacciones nuevas desde CSV hacia Firestore en chunks de 400
  const importCsvTransactions = useCallback(async (newTxs = []) => {
    if (!newTxs.length) return { imported: 0 };
    const CHUNK = 400;
    let imported = 0;

    for (let i = 0; i < newTxs.length; i += CHUNK) {
      const slice = newTxs.slice(i, i + CHUNK);
      const batch = writeBatch(db);
      for (const tx of slice) {
        const ref = doc(collection(db, HB_COLLECTION));
        batch.set(ref, {
          ...tx,
          fingerprint: tx.fingerprint || buildTxFingerprint(tx),
          importedBy: user?.email || '',
          createdAt: serverTimestamp()
        });
        imported++;
      }
      await batch.commit();
    }

    const latestMonth = newTxs
      .map((t) => (t.date || '').substring(0, 7))
      .filter(Boolean)
      .sort()
      .at(-1);
    if (latestMonth) setSelectedMonth(latestMonth);

    return { imported };
  }, [user]);

  // Datos consolidados del mes activo
  const currentMonthData = useMemo(() => {
    return monthlySummaries.find((m) => m.month === selectedMonth) || createEmptyMonth(selectedMonth);
  }, [monthlySummaries, selectedMonth]);

  // Transacciones completas del mes activo
  const allCurrentMonthTransactions = useMemo(() => {
    let histExp = [];
    let histInc = [];
    let histTrn = [];

    if (fullTransactions) {
      histExp = (fullTransactions.expenses || []).filter((e) => e.date.startsWith(selectedMonth));
      histInc = (fullTransactions.incomes || []).filter((i) => i.date.startsWith(selectedMonth));
      histTrn = (fullTransactions.transfers || []).filter((t) => t.date.startsWith(selectedMonth));
    } else {
      histExp = (summaryData.recentExpenses || []).filter((e) => e.date.startsWith(selectedMonth));
      histInc = (summaryData.recentIncomes || []).filter((i) => i.date.startsWith(selectedMonth));
      histTrn = (summaryData.recentTransfers || []).filter((t) => t.date.startsWith(selectedMonth));
    }

    const manual = customTransactions.filter((t) => (t.date || '').startsWith(selectedMonth));

    const processedHistoricalExpenses = histExp.map((h) => {
      const isInv = isInvestmentExpense(h);
      return {
        ...h,
        type: 'expense',
        poolKind: isInv ? 'investment' : 'living',
        displayCategory: isInv ? 'Aporte Inversión' : h.category
      };
    });

    const processedHistoricalIncomes = histInc.map((h) => {
      const normalizedSrc = normalizeIncomeSource(h.description || h.payee || 'Ingreso');
      return {
        ...h,
        type: 'income',
        poolKind: 'income',
        displayCategory: 'Ingreso',
        description: normalizedSrc,
        payee: normalizedSrc
      };
    });

    const processedHistoricalTransfers = histTrn.map((t) => {
      const transferKind = t.isFundingLeg ? 'internal_liquidity' : classifyTransfer(t.fromAccount, t.toAccount);
      return {
        ...t,
        type: 'transfer',
        poolKind:
          transferKind === 'investment_contribution'
            ? 'investment'
            : transferKind === 'investment_withdrawal'
            ? 'investment_withdrawal'
            : 'internal',
        account: t.fromAccount,
        displayCategory: transferKind === 'investment_contribution' ? 'Aporte Inversión' : 'Traspaso Interno'
      };
    });

    const processedManual = manual.map((m) => {
      if (m.type === 'transfer') {
        const transferKind = m.isFundingLeg ? 'internal_liquidity' : classifyTransfer(m.fromAccount || m.account, m.toAccount);
        return {
          ...m,
          poolKind:
            transferKind === 'investment_contribution'
              ? 'investment'
              : transferKind === 'investment_withdrawal'
              ? 'investment_withdrawal'
              : 'internal',
          displayCategory: transferKind === 'investment_contribution' ? 'Aporte Inversión' : 'Traspaso Interno'
        };
      }
      if (m.type === 'income') {
        const normalizedSrc = normalizeIncomeSource(m.description || m.payee || 'Ingreso');
        return {
          ...m,
          poolKind: 'income',
          displayCategory: 'Ingreso',
          description: normalizedSrc,
          payee: normalizedSrc
        };
      }
      const isInv = isInvestmentExpense(m);
      return {
        ...m,
        poolKind: isInv ? 'investment' : 'living',
        displayCategory: isInv ? 'Aporte Inversión' : m.category
      };
    });

    return [
      ...processedManual,
      ...processedHistoricalExpenses,
      ...processedHistoricalIncomes,
      ...processedHistoricalTransfers
    ].sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  }, [selectedMonth, customTransactions, fullTransactions]);

  // Modales
  const [isQuickAddOpen, setIsQuickAddOpen] = useState(false);
  const [quickAddType, setQuickAddType] = useState('expense');
  const [isBeneficiariosOpen, setIsBeneficiariosOpen] = useState(false);
  const [isCuentasOpen, setIsCuentasOpen] = useState(false);

  const openQuickAdd = (type = 'expense') => {
    setQuickAddType(type);
    setIsQuickAddOpen(true);
  };

  const closeQuickAdd = () => setIsQuickAddOpen(false);

  // Cuentas agrupadas
  const groupedAccounts = useMemo(() => groupAccountsByPool(summaryData.accounts || []), []);

  return (
    <HomeBudgetContext.Provider
      value={{
        summaryData,
        fullTransactions,
        monthlySummaries,
        yearlySummaries,
        allMonths,
        selectedMonth,
        setSelectedMonth,
        monthIndex,
        handlePrevMonth,
        handleNextMonth,
        viewMode,
        setViewMode,
        toggleViewMode,
        customTransactions,
        firestoreSynced,
        existingFingerprints,
        handleSaveTransaction,
        handleDeleteCustomTransaction,
        importCsvTransactions,
        currentMonthData,
        allCurrentMonthTransactions,
        groupedAccounts,
        isQuickAddOpen,
        quickAddType,
        openQuickAdd,
        closeQuickAdd,
        isBeneficiariosOpen,
        setIsBeneficiariosOpen,
        isCuentasOpen,
        setIsCuentasOpen
      }}
    >
      {children}
    </HomeBudgetContext.Provider>
  );
}

export function useHomeBudget() {
  const context = useContext(HomeBudgetContext);
  if (!context) {
    throw new Error('useHomeBudget debe usarse dentro de un HomeBudgetProvider');
  }
  return context;
}
