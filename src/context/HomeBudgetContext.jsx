import { createContext, useContext, useState, useMemo, useEffect, useCallback } from 'react';
import {
  collection,
  addDoc,
  setDoc,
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
  isInvestmentAccount,
  classifyTransfer,
  groupAccountsByPool,
  normalizeIncomeSource
} from '../lib/accountClassification';
import { buildTxFingerprint } from '../lib/homebudgetParser';

const HomeBudgetContext = createContext(null);
const HB_COLLECTION = 'homebudgetTransactions';
const HB_OVERRIDES_COLLECTION = 'homebudgetOverrides';

function round2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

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

/**
 * Aplica (+1) o revierte (-1) una transacción sobre el mapa de resúmenes mensuales.
 */
function applyTxToMonthMap(map, t, sign = 1) {
  if (!t || !t.date || t.date.length < 7) return;
  const ym = t.date.substring(0, 7);
  if (!map.has(ym)) {
    if (sign < 0) return;
    map.set(ym, createEmptyMonth(ym));
  }
  const m = map.get(ym);
  const amt = (Number(t.amount) || 0) * sign;

  if (t.type === 'expense') {
    m.totalExpenses = round2(m.totalExpenses + amt);
    m.expensesCount = Math.max(0, (m.expensesCount || 0) + sign);
    const cat = t.category || 'Varias';
    m.expensesByCategory[cat] = round2((m.expensesByCategory[cat] || 0) + amt);
    if (Math.abs(m.expensesByCategory[cat]) < 0.005) delete m.expensesByCategory[cat];

    if (isInvestmentExpense(t)) {
      m.investmentSavings = round2(m.investmentSavings + amt);
      const target = t.subcategory || t.account || 'Inversión';
      m.investmentBySubcategory[target] = round2((m.investmentBySubcategory[target] || 0) + amt);
      if (Math.abs(m.investmentBySubcategory[target]) < 0.005) delete m.investmentBySubcategory[target];
    } else {
      m.livingExpenses = round2(m.livingExpenses + amt);
      m.livingExpensesByCategory[cat] = round2((m.livingExpensesByCategory[cat] || 0) + amt);
      if (Math.abs(m.livingExpensesByCategory[cat]) < 0.005) delete m.livingExpensesByCategory[cat];
    }
  } else if (t.type === 'income') {
    m.totalIncome = round2(m.totalIncome + amt);
    m.incomesCount = Math.max(0, (m.incomesCount || 0) + sign);
    const src = normalizeIncomeSource(t.description || t.payee || 'Otros');
    m.incomeBySource[src] = round2((m.incomeBySource[src] || 0) + amt);
    if (Math.abs(m.incomeBySource[src]) < 0.005) delete m.incomeBySource[src];
  } else if (t.type === 'transfer') {
    m.transfersCount = Math.max(0, (m.transfersCount || 0) + sign);
    if (!t.isFundingLeg) {
      const kind = classifyTransfer(t.fromAccount || t.account, t.toAccount);
      if (kind === 'investment_contribution') {
        m.investmentSavings = round2(m.investmentSavings + amt);
        const target = t.toAccount || 'Inversión';
        m.investmentBySubcategory[target] = round2((m.investmentBySubcategory[target] || 0) + amt);
        if (Math.abs(m.investmentBySubcategory[target]) < 0.005) delete m.investmentBySubcategory[target];
      } else if (kind === 'investment_withdrawal') {
        m.investmentSavings = round2(m.investmentSavings - amt);
      } else {
        m.internalTransfersCount = Math.max(0, (m.internalTransfersCount || 0) + sign);
        m.internalTransfersAmount = round2((m.internalTransfersAmount || 0) + amt);
      }
    }
  }
}

function buildSnapshot(tx) {
  if (!tx) return null;
  return {
    id: tx.id || '',
    type: tx.type || 'expense',
    date: tx.date || '',
    amount: Number(tx.amount) || 0,
    category: tx.category || '',
    subcategory: tx.subcategory || '',
    account: tx.account || '',
    fromAccount: tx.fromAccount || '',
    toAccount: tx.toAccount || '',
    description: tx.description || '',
    payee: tx.payee || '',
    notes: tx.notes || '',
    isFundingLeg: Boolean(tx.isFundingLeg)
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

  // Transacciones nuevas/importadas en Firestore (`homebudgetTransactions`)
  const [customTransactions, setCustomTransactions] = useState([]);
  // Ediciones y borrados sobre registros históricos (`homebudgetOverrides`)
  const [historicalOverrides, setHistoricalOverrides] = useState({});
  // Configuración de cuentas del Día a Día (`homebudgetAccounts`, para ocultar cerradas en modales)
  const [hbAccountDocs, setHbAccountDocs] = useState([]);
  const [firestoreSynced, setFirestoreSynced] = useState(false);

  useEffect(() => {
    if (!user || approved !== true) {
      setCustomTransactions([]);
      setHistoricalOverrides({});
      setHbAccountDocs([]);
      setFirestoreSynced(false);
      return;
    }

    const colRef = collection(db, HB_COLLECTION);
    const unsubCustom = onSnapshot(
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
        console.warn('No se pudo escuchar homebudgetTransactions en Firestore:', err.message);
        setFirestoreSynced(false);
      }
    );

    const overridesRef = collection(db, HB_OVERRIDES_COLLECTION);
    const unsubOverrides = onSnapshot(
      overridesRef,
      (snap) => {
        const map = {};
        snap.docs.forEach((d) => {
          map[d.id] = { ...d.data(), originalId: d.id };
        });
        setHistoricalOverrides(map);
      },
      (err) => {
        console.warn('No se pudo escuchar homebudgetOverrides en Firestore:', err.message);
      }
    );

    const accountsRef = collection(db, 'homebudgetAccounts');
    const unsubAccounts = onSnapshot(
      accountsRef,
      (snap) => {
        setHbAccountDocs(snap.docs.map((d) => ({ ...d.data(), id: d.id })));
      },
      () => {}
    );

    return () => {
      unsubCustom();
      unsubOverrides();
      unsubAccounts();
    };
  }, [user, approved]);

  // Base histórica completa bajo demanda (20,224 gastos, 1,974 ingresos, 2,878 transferencias)
  const [rawFullTransactions, setRawFullTransactions] = useState(null);

  useEffect(() => {
    let isMounted = true;
    fetch('/data/homebudgetTransactions.json')
      .then((res) => res.json())
      .then((data) => {
        if (isMounted) setRawFullTransactions(data);
      })
      .catch((err) => console.log('Using pre-indexed summary transactions', err));
    return () => { isMounted = false; };
  }, []);

  // Aplicar overrides y transacciones nuevas sobre fullTransactions para toda la app (Tracker, Conciliación, Radar, etc.)
  const fullTransactions = useMemo(() => {
    if (!rawFullTransactions) return null;

    const applyOverrides = (list, defaultType) => {
      const out = [];
      for (const item of list || []) {
        const ov = historicalOverrides[item.id];
        if (ov?.deleted) continue;
        if (ov) {
          // Si cambió de tipo (ej. gasto -> transferencia), se incluirá en el bucket correspondiente abajo
          if ((ov.type || defaultType) !== defaultType) continue;
          out.push({ ...item, ...ov, id: item.id, isHistorical: true, isEdited: true });
        } else {
          out.push({ ...item, type: defaultType, isHistorical: true });
        }
      }
      return out;
    };

    const expenses = applyOverrides(rawFullTransactions.expenses, 'expense');
    const incomes = applyOverrides(rawFullTransactions.incomes, 'income');
    const transfers = applyOverrides(rawFullTransactions.transfers, 'transfer');

    // Incluir registros históricos que fueron convertidos a otro tipo (ej. gasto -> transferencia)
    for (const [origId, ov] of Object.entries(historicalOverrides)) {
      if (ov.deleted) continue;
      const origType = ov.originalSnapshot?.type;
      if (origType && ov.type && origType !== ov.type) {
        const converted = { ...ov, id: origId, isHistorical: true, isEdited: true };
        if (ov.type === 'expense') expenses.push(converted);
        else if (ov.type === 'income') incomes.push(converted);
        else if (ov.type === 'transfer') transfers.push(converted);
      }
    }

    // Incluir también transacciones nuevas de Firestore
    for (const c of customTransactions) {
      if (c.type === 'income') incomes.push(c);
      else if (c.type === 'transfer') transfers.push(c);
      else expenses.push(c);
    }

    return { expenses, incomes, transfers };
  }, [rawFullTransactions, historicalOverrides, customTransactions]);

  // Índice de fingerprints existentes (histórico + Firestore) para evitar duplicados al importar CSV
  const existingFingerprints = useMemo(() => {
    const set = new Set();
    if (rawFullTransactions) {
      (rawFullTransactions.expenses || []).forEach((e) => set.add(buildTxFingerprint({ ...e, type: 'expense' })));
      (rawFullTransactions.incomes || []).forEach((i) => set.add(buildTxFingerprint({ ...i, type: 'income' })));
      (rawFullTransactions.transfers || []).forEach((t) => set.add(buildTxFingerprint({ ...t, type: 'transfer' })));
    } else {
      (summaryData.recentExpenses || []).forEach((e) => set.add(buildTxFingerprint({ ...e, type: 'expense' })));
      (summaryData.recentIncomes || []).forEach((i) => set.add(buildTxFingerprint({ ...i, type: 'income' })));
      (summaryData.recentTransfers || []).forEach((t) => set.add(buildTxFingerprint({ ...t, type: 'transfer' })));
    }
    customTransactions.forEach((c) => set.add(c.fingerprint || buildTxFingerprint(c)));
    return set;
  }, [rawFullTransactions, customTransactions]);

  // Consolidar resúmenes mensuales (históricos - originales modificados/borrados + editados + nuevos en Firestore)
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

    // 1. Aplicar overrides de registros históricos (restar original y sumar nuevo si no está eliminado)
    for (const ov of Object.values(historicalOverrides)) {
      if (ov.originalSnapshot) {
        applyTxToMonthMap(map, ov.originalSnapshot, -1);
      }
      if (!ov.deleted) {
        applyTxToMonthMap(map, ov, +1);
      }
    }

    // 2. Sumar transacciones nuevas/importadas en Firestore
    for (const t of customTransactions) {
      applyTxToMonthMap(map, t, +1);
    }

    const list = Array.from(map.values()).sort((a, b) => a.month.localeCompare(b.month));
    for (const m of list) {
      m.netSavings = round2(m.totalIncome - m.totalExpenses);
      m.realNetSavings = round2(m.totalIncome - m.livingExpenses);
      m.freeCashFlow = round2(m.totalIncome - m.livingExpenses - m.investmentSavings);
      m.savingsRate = m.totalIncome > 0 ? Math.round(((m.totalIncome - m.totalExpenses) / m.totalIncome) * 1000) / 10 : 0;
      m.operatingSavingsRate = m.totalIncome > 0 ? Math.round((m.realNetSavings / m.totalIncome) * 1000) / 10 : 0;
      m.realSavingsRate = m.totalIncome > 0 ? Math.round((m.investmentSavings / m.totalIncome) * 1000) / 10 : 0;
    }
    return list;
  }, [customTransactions, historicalOverrides]);

  // Recalcular resúmenes anuales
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
      yr.totalExpenses = round2(yr.totalExpenses + m.totalExpenses);
      yr.livingExpenses = round2(yr.livingExpenses + m.livingExpenses);
      yr.investmentSavings = round2(yr.investmentSavings + m.investmentSavings);
      yr.totalIncome = round2(yr.totalIncome + m.totalIncome);
      yr.monthsCount++;
    }
    return Object.values(map)
      .sort((a, b) => a.year - b.year)
      .map((yr) => {
        yr.netSavings = round2(yr.totalIncome - yr.totalExpenses);
        yr.realNetSavings = round2(yr.totalIncome - yr.livingExpenses);
        yr.freeCashFlow = round2(yr.totalIncome - yr.livingExpenses - yr.investmentSavings);
        yr.savingsRate = yr.totalIncome > 0 ? Math.round((yr.netSavings / yr.totalIncome) * 1000) / 10 : 0;
        yr.operatingSavingsRate = yr.totalIncome > 0 ? Math.round((yr.realNetSavings / yr.totalIncome) * 1000) / 10 : 0;
        yr.realSavingsRate = yr.totalIncome > 0 ? Math.round((yr.investmentSavings / yr.totalIncome) * 1000) / 10 : 0;
        return yr;
      });
  }, [monthlySummaries]);

  const allMonths = useMemo(() => monthlySummaries.map((m) => m.month), [monthlySummaries]);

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

  // Guardar nueva transacción, actualizar una de Firestore, o guardar override sobre cualquier registro histórico
  const handleSaveTransaction = useCallback(async (newTx) => {
    const {
      id: _clientId,
      firestoreId,
      isFirestore: _isFs,
      historicalId,
      originalSnapshot,
      ...rest
    } = newTx;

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
      amount: round2(normalizedRest.amount),
      device: normalizedRest.device || 'Web App',
      fingerprint: buildTxFingerprint(normalizedRest),
      updatedBy: user?.email || ''
    };

    if (firestoreId) {
      await updateDoc(doc(db, HB_COLLECTION, firestoreId), {
        ...payload,
        updatedAt: serverTimestamp()
      });
    } else if (historicalId) {
      const prevOverride = historicalOverrides[historicalId];
      const baseOriginal = prevOverride?.originalSnapshot || originalSnapshot || null;
      await setDoc(doc(db, HB_OVERRIDES_COLLECTION, historicalId), {
        ...payload,
        originalId: historicalId,
        originalSnapshot: baseOriginal,
        deleted: false,
        updatedAt: serverTimestamp()
      });
    } else {
      await addDoc(collection(db, HB_COLLECTION), {
        ...payload,
        createdBy: user?.email || '',
        createdAt: serverTimestamp()
      });
    }

    if (payload.date && payload.date.length >= 7) {
      setSelectedMonth(payload.date.substring(0, 7));
    }
  }, [user, historicalOverrides]);

  // Eliminar CUALQUIER transacción (de Firestore o histórica mediante tombstone override en Firestore)
  const handleDeleteTransaction = useCallback(async (txOrId) => {
    if (!txOrId) return;
    if (typeof txOrId === 'string') {
      await deleteDoc(doc(db, HB_COLLECTION, txOrId));
      return;
    }

    if (txOrId.isFirestore || txOrId.firestoreId) {
      const docId = txOrId.firestoreId || txOrId.id;
      await deleteDoc(doc(db, HB_COLLECTION, docId));
      return;
    }

    const histId = txOrId.historicalId || txOrId.id;
    if (!histId) return;
    const prevOverride = historicalOverrides[histId];
    const baseOriginal = prevOverride?.originalSnapshot || txOrId.originalSnapshot || buildSnapshot(txOrId);

    await setDoc(doc(db, HB_OVERRIDES_COLLECTION, histId), {
      originalId: histId,
      originalSnapshot: baseOriginal,
      deleted: true,
      deletedBy: user?.email || '',
      deletedAt: serverTimestamp()
    });
  }, [user, historicalOverrides]);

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
        const normalized =
          tx.type === 'income'
            ? {
                ...tx,
                description: normalizeIncomeSource(tx.description || tx.payee),
                payee: normalizeIncomeSource(tx.payee || tx.description)
              }
            : tx;
        batch.set(ref, {
          ...normalized,
          fingerprint: normalized.fingerprint || buildTxFingerprint(normalized),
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

  // Transacciones completas del mes activo (históricas con overrides aplicados + Firestore)
  const allCurrentMonthTransactions = useMemo(() => {
    const srcExp = rawFullTransactions ? (rawFullTransactions.expenses || []) : (summaryData.recentExpenses || []);
    const srcInc = rawFullTransactions ? (rawFullTransactions.incomes || []) : (summaryData.recentIncomes || []);
    const srcTrn = rawFullTransactions ? (rawFullTransactions.transfers || []) : (summaryData.recentTransfers || []);

    const decorate = (tx, meta) => {
      if (tx.type === 'transfer') {
        const transferKind = tx.isFundingLeg ? 'internal_liquidity' : classifyTransfer(tx.fromAccount || tx.account, tx.toAccount);
        return {
          ...tx,
          ...meta,
          type: 'transfer',
          account: tx.fromAccount || tx.account || '',
          poolKind:
            transferKind === 'investment_contribution'
              ? 'investment'
              : transferKind === 'investment_withdrawal'
              ? 'investment_withdrawal'
              : 'internal',
          displayCategory: transferKind === 'investment_contribution' ? 'Aporte Inversión' : 'Traspaso Interno'
        };
      }
      if (tx.type === 'income') {
        const normalizedSrc = normalizeIncomeSource(tx.description || tx.payee || 'Ingreso');
        return {
          ...tx,
          ...meta,
          type: 'income',
          poolKind: 'income',
          displayCategory: 'Ingreso',
          description: normalizedSrc,
          payee: normalizedSrc
        };
      }
      const isInv = isInvestmentExpense(tx);
      return {
        ...tx,
        ...meta,
        type: 'expense',
        poolKind: isInv ? 'investment' : 'living',
        displayCategory: isInv ? 'Aporte Inversión' : tx.category
      };
    };

    const combined = [];
    const handledOverrideIds = new Set();

    const processHistoricalList = (list, defaultType) => {
      for (const h of list) {
        const ov = historicalOverrides[h.id];
        if (ov) {
          handledOverrideIds.add(h.id);
          if (ov.deleted) continue;
          if ((ov.date || '').startsWith(selectedMonth)) {
            combined.push(
              decorate(
                { ...h, ...ov, type: ov.type || defaultType },
                {
                  id: h.id,
                  historicalId: h.id,
                  isHistorical: true,
                  isEdited: true,
                  originalSnapshot: ov.originalSnapshot || buildSnapshot({ ...h, type: defaultType })
                }
              )
            );
          }
        } else if ((h.date || '').startsWith(selectedMonth)) {
          combined.push(
            decorate(
              { ...h, type: defaultType },
              {
                id: h.id,
                historicalId: h.id,
                isHistorical: true,
                isEdited: false,
                originalSnapshot: buildSnapshot({ ...h, type: defaultType })
              }
            )
          );
        }
      }
    };

    processHistoricalList(srcExp, 'expense');
    processHistoricalList(srcInc, 'income');
    processHistoricalList(srcTrn, 'transfer');

    // Overrides cuya fecha fue movida a selectedMonth pero cuyo registro base aún no está en recentExpenses
    for (const [histId, ov] of Object.entries(historicalOverrides)) {
      if (handledOverrideIds.has(histId) || ov.deleted) continue;
      if ((ov.date || '').startsWith(selectedMonth)) {
        combined.push(
          decorate(
            { ...ov, type: ov.type || ov.originalSnapshot?.type || 'expense' },
            {
              id: histId,
              historicalId: histId,
              isHistorical: true,
              isEdited: true,
              originalSnapshot: ov.originalSnapshot || null
            }
          )
        );
      }
    }

    // Transacciones nuevas/importadas de Firestore
    for (const m of customTransactions) {
      if ((m.date || '').startsWith(selectedMonth)) {
        combined.push(decorate(m, { id: m.id, firestoreId: m.firestoreId || m.id, isFirestore: true }));
      }
    }

    return combined.sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  }, [selectedMonth, customTransactions, rawFullTransactions, historicalOverrides]);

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

  // Cuentas visibles/activas (excluye cuentas ocultas, eliminadas y cuentas de inversión excepto MMG) para Gastos/Ingresos y conteos
  const activeAccountNames = useMemo(() => {
    const hiddenOrDeleted = new Set();
    const invPoolOverride = new Set();
    const addedVisible = new Set();

    for (const acc of hbAccountDocs) {
      const name = (acc.name || '').trim();
      if (!name) continue;
      const norm = name.toLowerCase();
      if (acc.deleted || acc.hidden) {
        hiddenOrDeleted.add(norm);
      } else {
        addedVisible.add(name);
        if (acc.pool === 'inversion' || (acc.accountType || '').toLowerCase() === 'inversión') {
          invPoolOverride.add(norm);
        }
      }
    }

    const isExcludedInv = (name) => {
      const norm = name.trim().toLowerCase();
      if (invPoolOverride.has(norm)) return true;
      if (norm === 'mmg') return false;
      return isInvestmentAccount(name);
    };

    const result = new Set();
    for (const name of summaryData.accounts || []) {
      const norm = name.trim().toLowerCase();
      if (!hiddenOrDeleted.has(norm) && !isExcludedInv(name)) {
        result.add(name);
      }
    }
    for (const name of addedVisible) {
      const norm = name.trim().toLowerCase();
      if (!hiddenOrDeleted.has(norm) && !isExcludedInv(name)) {
        result.add(name);
      }
    }
    return Array.from(result).sort();
  }, [hbAccountDocs]);

  const groupedAccounts = useMemo(() => groupAccountsByPool(activeAccountNames), [activeAccountNames]);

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
        historicalOverrides,
        firestoreSynced,
        existingFingerprints,
        activeAccountNames,
        handleSaveTransaction,
        handleDeleteCustomTransaction: handleDeleteTransaction,
        handleDeleteTransaction,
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
