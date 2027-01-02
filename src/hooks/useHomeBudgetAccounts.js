import { useState, useEffect, useMemo, useCallback } from 'react';
import {
  collection,
  doc,
  setDoc,
  addDoc,
  updateDoc,
  deleteDoc,
  onSnapshot,
  writeBatch,
  serverTimestamp,
  deleteField
} from 'firebase/firestore';
import { db } from '../firebase/config';
import { useAuthContext } from '../context/AuthContext';
import { useHomeBudget } from '../context/HomeBudgetContext';
import {
  inferAccountType,
  slugifyAccountId,
  advanceDateByFrequency
} from '../lib/hbAccountsEngine';
import { isInvestmentAccount } from '../lib/accountClassification';
import { buildTxFingerprint } from '../lib/homebudgetParser';

const ACCOUNTS_COL = 'homebudgetAccounts';
const RECURRING_COL = 'homebudgetRecurringTransfers';
const META_COL = 'homebudgetAccountMeta';

export function useHomeBudgetAccounts() {
  const { user, approved } = useAuthContext();
  const {
    summaryData,
    fullTransactions,
    customTransactions,
    handleSaveTransaction,
    handleDeleteTransaction
  } = useHomeBudget();

  const [firestoreAccounts, setFirestoreAccounts] = useState([]);
  const [recurringTransfers, setRecurringTransfers] = useState([]);
  const [accountMeta, setAccountMeta] = useState({});
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!user || approved !== true) {
      setFirestoreAccounts([]);
      setRecurringTransfers([]);
      setAccountMeta({});
      setLoading(false);
      return;
    }

    const unsubAcc = onSnapshot(
      collection(db, ACCOUNTS_COL),
      (snap) => {
        setFirestoreAccounts(snap.docs.map((d) => ({ ...d.data(), id: d.id })));
        setLoading(false);
      },
      () => setLoading(false)
    );

    const unsubRec = onSnapshot(
      collection(db, RECURRING_COL),
      (snap) => {
        setRecurringTransfers(snap.docs.map((d) => ({ ...d.data(), id: d.id })));
      },
      () => {}
    );

    const unsubMeta = onSnapshot(
      collection(db, META_COL),
      (snap) => {
        const map = {};
        snap.docs.forEach((d) => {
          map[d.id] = d.data();
        });
        setAccountMeta(map);
      },
      () => {}
    );

    return () => {
      unsubAcc();
      unsubRec();
      unsubMeta();
    };
  }, [user, approved]);

  // Lista combinada de cuentas: todas las guardadas en Firestore + cuentas históricas aún no personalizadas
  // (excluyendo aquellas explícitamente marcadas deleted: true en Firestore)
  const accounts = useMemo(() => {
    const byId = new Map();
    const deletedNames = new Set();

    for (const acc of firestoreAccounts) {
      if (acc.deleted) {
        if (acc.name) deletedNames.add(acc.name.trim().toLowerCase());
        continue;
      }
      byId.set(acc.id, {
        ...acc,
        currency: acc.currency || 'USD',
        initialBalance: Number(acc.initialBalance) || 0,
        asOfDate: acc.asOfDate || '2018-07-01',
        accountType: acc.accountType || inferAccountType(acc.name),
        pool: acc.pool || (isInvestmentAccount(acc.name) && (acc.name || '').trim().toLowerCase() !== 'mmg' ? 'inversion' : 'liquidez'),
        includeInTotals: acc.includeInTotals !== undefined ? Boolean(acc.includeInTotals) : (acc.name || '').trim().toLowerCase() !== 'cash',
        hidden: Boolean(acc.hidden),
        isPersisted: true
      });
    }

    const existingNames = new Set(Array.from(byId.values()).map((a) => (a.name || '').trim().toLowerCase()));
    const histNames = summaryData?.accounts || [];

    for (const name of histNames) {
      const norm = name.trim().toLowerCase();
      if (existingNames.has(norm) || deletedNames.has(norm)) continue;
      const id = slugifyAccountId(name);
      const isMmg = norm === 'mmg';
      byId.set(id, {
        id,
        name,
        accountType: isMmg ? 'Savings' : inferAccountType(name),
        currency: 'USD',
        initialBalance: 0,
        asOfDate: summaryData?.stats?.minDate || '2018-07-21',
        pool: isMmg ? 'liquidez' : (isInvestmentAccount(name) ? 'inversion' : 'liquidez'),
        includeInTotals: norm !== 'cash',
        hidden: false,
        isPersisted: false
      });
    }

    return Array.from(byId.values()).sort((a, b) => a.name.localeCompare(b.name));
  }, [firestoreAccounts, summaryData]);

  // Settings globales de la sección Cuentas
  const settings = useMemo(() => {
    const raw = accountMeta._settings || {};
    return {
      defaultCurrency: raw.defaultCurrency || 'USD',
      hideZeroBalance: Boolean(raw.hideZeroBalance),
      showInvestmentAccounts: raw.showInvestmentAccounts !== false
    };
  }, [accountMeta]);

  const updateSettings = useCallback(async (patch) => {
    await setDoc(
      doc(db, META_COL, '_settings'),
      { ...settings, ...patch, updatedAt: serverTimestamp() },
      { merge: true }
    );
  }, [settings]);

  // Crear nueva cuenta
  const createAccount = useCallback(async ({ name, accountType, initialBalance, currency, asOfDate, pool, includeInTotals }) => {
    const cleanName = (name || '').trim();
    if (!cleanName) throw new Error('Nombre de cuenta requerido');
    const id = slugifyAccountId(cleanName);
    const defaultInclude = cleanName.toLowerCase() !== 'cash';
    await setDoc(
      doc(db, ACCOUNTS_COL, id),
      {
        name: cleanName,
        accountType: (accountType || 'Checking').trim(),
        currency: (currency || 'USD').trim().toUpperCase(),
        initialBalance: Math.round((Number(initialBalance) || 0) * 100) / 100,
        asOfDate: asOfDate || new Date().toISOString().slice(0, 10),
        pool: pool || (isInvestmentAccount(cleanName) ? 'inversion' : 'liquidez'),
        includeInTotals: includeInTotals !== undefined ? Boolean(includeInTotals) : defaultInclude,
        deleted: false,
        createdBy: user?.email || '',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp()
      },
      { merge: true }
    );
    return id;
  }, [user]);

  // Editar cuenta / sobrescribir saldo inicial y fecha de corte (currency bloqueada una vez creada)
  const updateAccountConfig = useCallback(async (accountId, updates) => {
    const existing = accounts.find((a) => a.id === accountId);
    const baseCurrency = existing?.currency || updates.currency || 'USD';
    await setDoc(
      doc(db, ACCOUNTS_COL, accountId),
      {
        name: (updates.name || existing?.name || '').trim(),
        accountType: (updates.accountType || existing?.accountType || 'Checking').trim(),
        currency: baseCurrency,
        initialBalance: Math.round((Number(updates.initialBalance) || 0) * 100) / 100,
        asOfDate: updates.asOfDate || existing?.asOfDate || new Date().toISOString().slice(0, 10),
        pool: updates.pool || existing?.pool || 'liquidez',
        includeInTotals: updates.includeInTotals !== undefined ? Boolean(updates.includeInTotals) : existing?.includeInTotals !== false,
        hidden: updates.hidden !== undefined ? Boolean(updates.hidden) : Boolean(existing?.hidden),
        deleted: false,
        updatedBy: user?.email || '',
        updatedAt: serverTimestamp()
      },
      { merge: true }
    );
  }, [accounts, user]);

  // Ocultar / volver a mostrar una cuenta cerrada sin borrar su historial
  const toggleAccountHidden = useCallback(async (account) => {
    if (!account) return;
    await setDoc(
      doc(db, ACCOUNTS_COL, account.id),
      {
        name: account.name,
        accountType: account.accountType || inferAccountType(account.name),
        currency: account.currency || 'USD',
        initialBalance: Math.round((Number(account.initialBalance) || 0) * 100) / 100,
        asOfDate: account.asOfDate || '2018-07-21',
        pool: account.pool || 'liquidez',
        includeInTotals: account.includeInTotals !== false,
        hidden: !account.hidden,
        deleted: false,
        updatedBy: user?.email || '',
        updatedAt: serverTimestamp()
      },
      { merge: true }
    );
  }, [user]);

  // Eliminar cuenta (desasocia gastos/ingresos y elimina transferencias desde/hacia esa cuenta)
  const deleteAccount = useCallback(async (account) => {
    if (!account) return;
    const accNorm = (account.name || '').trim().toLowerCase();

    // 1. Marcar cuenta como eliminada en Firestore (para ocultar también cuentas históricas semilla)
    await setDoc(
      doc(db, ACCOUNTS_COL, account.id),
      {
        name: account.name,
        deleted: true,
        deletedBy: user?.email || '',
        deletedAt: serverTimestamp()
      },
      { merge: true }
    );

    // 2. Desasociar gastos/ingresos y eliminar transferencias en transacciones nuevas de Firestore
    const fsAffected = (customTransactions || []).filter((t) => {
      const a = (t.account || '').trim().toLowerCase();
      const f = (t.fromAccount || '').trim().toLowerCase();
      const to = (t.toAccount || '').trim().toLowerCase();
      return a === accNorm || f === accNorm || to === accNorm;
    });

    for (const t of fsAffected) {
      if (t.type === 'transfer') {
        await handleDeleteTransaction(t);
      } else {
        await handleSaveTransaction({
          ...t,
          firestoreId: t.firestoreId || t.id,
          account: ''
        });
      }
    }

    // 3. Para registros históricos asociados, desasociar/eliminar en lotes vía overrides si hay <= 250
    if (fullTransactions) {
      const histTransfers = (fullTransactions.transfers || []).filter(
        (t) =>
          t.isHistorical &&
          ((t.fromAccount || '').trim().toLowerCase() === accNorm ||
            (t.toAccount || '').trim().toLowerCase() === accNorm)
      );
      for (const trn of histTransfers.slice(0, 200)) {
        await handleDeleteTransaction(trn);
      }
    }

    // 4. Eliminar transferencias recurrentes que involucren esta cuenta
    for (const rt of recurringTransfers) {
      if (
        (rt.fromAccount || '').trim().toLowerCase() === accNorm ||
        (rt.toAccount || '').trim().toLowerCase() === accNorm
      ) {
        await deleteDoc(doc(db, RECURRING_COL, rt.id));
      }
    }
  }, [user, customTransactions, fullTransactions, recurringTransfers, handleDeleteTransaction, handleSaveTransaction]);

  // Toggle check verde de conciliación por transacción (usa deleteField() para desconciliar en Firestore)
  const toggleReconciled = useCallback(async (accountId, txId) => {
    const currentMap = accountMeta[accountId]?.reconciledIds || {};
    const nextVal = !currentMap[txId];

    await setDoc(
      doc(db, META_COL, accountId),
      {
        reconciledIds: {
          [txId]: nextVal ? true : deleteField()
        },
        updatedAt: serverTimestamp()
      },
      { merge: true }
    );
  }, [accountMeta]);

  const setBulkReconciled = useCallback(async (accountId, txIds, value) => {
    const currentMap = { ...(accountMeta[accountId]?.reconciledIds || {}) };
    for (const id of txIds) {
      if (value) currentMap[id] = true;
      else delete currentMap[id];
    }
    await setDoc(
      doc(db, META_COL, accountId),
      { reconciledIds: currentMap, updatedAt: serverTimestamp() },
      { mergeFields: ['reconciledIds', 'updatedAt'] }
    );
  }, [accountMeta]);

  // CRUD Transferencias Recurrentes
  const saveRecurringTransfer = useCallback(async (rule) => {
    const payload = {
      fromAccount: (rule.fromAccount || '').trim(),
      toAccount: (rule.toAccount || '').trim(),
      amount: Math.round((Number(rule.amount) || 0) * 100) / 100,
      frequency: rule.frequency || 'monthly',
      nextDate: rule.nextDate || new Date().toISOString().slice(0, 10),
      endDate: rule.endDate || '',
      notes: (rule.notes || '').trim(),
      active: rule.active !== false,
      updatedAt: serverTimestamp()
    };

    if (rule.id) {
      await updateDoc(doc(db, RECURRING_COL, rule.id), payload);
    } else {
      await addDoc(collection(db, RECURRING_COL), {
        ...payload,
        createdBy: user?.email || '',
        createdAt: serverTimestamp()
      });
    }
  }, [user]);

  const deleteRecurringTransfer = useCallback(async (ruleId) => {
    await deleteDoc(doc(db, RECURRING_COL, ruleId));
  }, []);

  // Ejecutar todas las transferencias recurrentes vencidas hasta hoy
  const applyDueRecurringTransfers = useCallback(async () => {
    const todayIso = new Date().toISOString().slice(0, 10);
    let createdCount = 0;

    for (const rt of recurringTransfers) {
      if (rt.active === false) continue;
      let cursor = rt.nextDate;
      if (!cursor || cursor > todayIso) continue;

      let safety = 0;
      const batch = writeBatch(db);
      let ruleCreated = 0;

      while (cursor <= todayIso && safety < 24) {
        safety++;
        if (rt.endDate && cursor > rt.endDate) break;
        const txPayload = {
          type: 'transfer',
          date: cursor,
          amount: Math.round((Number(rt.amount) || 0) * 100) / 100,
          account: rt.fromAccount,
          fromAccount: rt.fromAccount,
          toAccount: rt.toAccount,
          category: 'Transferencia',
          subcategory: rt.toAccount,
          payee: `Transferencia recurrente a ${rt.toAccount}`,
          notes: rt.notes || 'Transferencia recurrente',
          device: 'Recurring Transfer',
          createdBy: user?.email || ''
        };
        txPayload.fingerprint = buildTxFingerprint(txPayload);
        const ref = doc(collection(db, 'homebudgetTransactions'));
        batch.set(ref, { ...txPayload, createdAt: serverTimestamp() });
        ruleCreated++;
        createdCount++;
        cursor = advanceDateByFrequency(cursor, rt.frequency || 'monthly');
      }

      if (ruleCreated > 0) {
        batch.update(doc(db, RECURRING_COL, rt.id), {
          nextDate: cursor,
          lastAppliedDate: todayIso,
          updatedAt: serverTimestamp()
        });
        await batch.commit();
      }
    }

    return createdCount;
  }, [recurringTransfers, user]);

  return {
    accounts,
    recurringTransfers,
    accountMeta,
    settings,
    loading,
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
  };
}
