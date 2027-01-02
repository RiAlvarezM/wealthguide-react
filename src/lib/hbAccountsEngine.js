/**
 * hbAccountsEngine.js
 * Motor de cálculo dinámico de saldos por cuenta (estilo HomeBudget):
 *  - Saldo inicial + Fecha de corte ("As-of date") editables en cualquier momento
 *  - Saldo actual = Saldo Inicial + Ingresos − Gastos + Transf. Entrantes − Transf. Salientes (>= asOfDate)
 *  - Saldo conciliado = Saldo Inicial + solo movimientos marcados con check verde (✓) (>= asOfDate)
 *  - Pronóstico por cuenta (Forecast a 30 / 60 / 90 días) usando transferencias recurrentes + patrones recurrentes
 */

import { isInvestmentAccount } from './accountClassification';

export const ACCOUNT_TYPE_SUGGESTIONS = [
  'Checking',
  'Savings',
  'Credit',
  'Debit',
  'Cash',
  'Current',
  'Inversión',
  'Vale'
];

export const CURRENCY_OPTIONS = ['USD', 'PAB', 'EUR', 'COP', 'MXN'];

function round2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

export function slugifyAccountId(name = '') {
  return String(name)
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '') || `acc_${Date.now()}`;
}

export function inferAccountType(name = '') {
  const n = name.toLowerCase();
  if (isInvestmentAccount(name)) return 'Inversión';
  if (n.includes('cash') && !n.includes('smartcash') && !n.includes('cashback')) return 'Cash';
  if (
    n.includes('amex') ||
    n.includes('visa') ||
    n.includes('mc') ||
    n.includes('mastercard') ||
    n.includes('smartcash') ||
    n.includes('unica') ||
    n.includes('link') ||
    n.includes('cashback') ||
    n.includes('estrellas')
  ) {
    return 'Credit';
  }
  if (n.includes('ahorro') || n.includes('emergencia')) return 'Savings';
  if (n.includes('vale') || n.includes('nequi') || n.includes('tap') || n.includes('online')) return 'Debit';
  return 'Checking';
}

/**
 * Calcula todos los movimientos de una cuenta y sus saldos dinámico y conciliado.
 */
export function computeAccountLedger(account, fullTransactions, reconciledIds = {}) {
  const accName = (account?.name || '').trim();
  const accNorm = accName.toLowerCase();
  const asOfDate = account?.asOfDate || '2018-01-01';
  const initialBalance = round2(account?.initialBalance || 0);

  if (!accName || !fullTransactions) {
    return {
      entries: [],
      entriesSinceAsOf: [],
      currentBalance: initialBalance,
      reconciledBalance: initialBalance,
      unreconciledDiff: 0,
      unreconciledCount: 0,
      reconciledCount: 0,
      totalInflows: 0,
      totalOutflows: 0
    };
  }

  const rawEntries = [];

  for (const e of fullTransactions.expenses || []) {
    if ((e.account || '').trim().toLowerCase() !== accNorm) continue;
    const amt = Number(e.amount) || 0;
    rawEntries.push({
      ...e,
      type: 'expense',
      ledgerDelta: round2(-amt),
      ledgerLabel: e.subcategory ? `${e.category} · ${e.subcategory}` : (e.category || 'Gasto'),
      ledgerKind: 'Gasto'
    });
  }

  for (const i of fullTransactions.incomes || []) {
    if ((i.account || '').trim().toLowerCase() !== accNorm) continue;
    const amt = Number(i.amount) || 0;
    rawEntries.push({
      ...i,
      type: 'income',
      ledgerDelta: round2(amt),
      ledgerLabel: i.description || i.payee || 'Ingreso',
      ledgerKind: 'Ingreso'
    });
  }

  for (const t of fullTransactions.transfers || []) {
    const fromNorm = (t.fromAccount || t.account || '').trim().toLowerCase();
    const toNorm = (t.toAccount || '').trim().toLowerCase();
    const amt = Number(t.amount) || 0;

    if (fromNorm === accNorm && toNorm !== accNorm) {
      rawEntries.push({
        ...t,
        type: 'transfer',
        ledgerDelta: round2(-amt),
        ledgerLabel: `Transferencia → ${t.toAccount}`,
        ledgerKind: 'Transf. Salida'
      });
    } else if (toNorm === accNorm && fromNorm !== accNorm) {
      rawEntries.push({
        ...t,
        type: 'transfer',
        ledgerDelta: round2(amt),
        ledgerLabel: `Transferencia ← ${t.fromAccount || t.account}`,
        ledgerKind: 'Transf. Entrada'
      });
    }
  }

  // Orden cronológico ascendente para calcular saldo corrido
  rawEntries.sort((a, b) => (a.date || '').localeCompare(b.date || '') || String(a.id).localeCompare(String(b.id)));

  let running = initialBalance;
  let reconciledBalance = initialBalance;
  let totalInflows = 0;
  let totalOutflows = 0;
  let reconciledCount = 0;
  let unreconciledCount = 0;

  const entriesSinceAsOf = [];
  const allDecorated = rawEntries.map((entry) => {
    const inPeriod = (entry.date || '') >= asOfDate;
    const isReconciled = Boolean(reconciledIds[entry.id]);

    if (inPeriod) {
      running = round2(running + entry.ledgerDelta);
      if (entry.ledgerDelta >= 0) totalInflows = round2(totalInflows + entry.ledgerDelta);
      else totalOutflows = round2(totalOutflows + Math.abs(entry.ledgerDelta));

      if (isReconciled) {
        reconciledBalance = round2(reconciledBalance + entry.ledgerDelta);
        reconciledCount++;
      } else {
        unreconciledCount++;
      }

      const decorated = {
        ...entry,
        inPeriod: true,
        isReconciled,
        runningBalance: running
      };
      entriesSinceAsOf.push(decorated);
      return decorated;
    }

    return {
      ...entry,
      inPeriod: false,
      isReconciled,
      runningBalance: null
    };
  });

  return {
    entries: allDecorated.reverse(),
    entriesSinceAsOf: entriesSinceAsOf.reverse(),
    currentBalance: running,
    reconciledBalance,
    unreconciledDiff: round2(running - reconciledBalance),
    unreconciledCount,
    reconciledCount,
    totalInflows,
    totalOutflows
  };
}

export function advanceDateByFrequency(isoDate, frequency) {
  const [y, m, d] = (isoDate || new Date().toISOString().slice(0, 10)).split('-').map(Number);
  const dt = new Date(Date.UTC(y, (m || 1) - 1, d || 1));
  if (frequency === 'weekly') dt.setUTCDate(dt.getUTCDate() + 7);
  else if (frequency === 'biweekly') dt.setUTCDate(dt.getUTCDate() + 14);
  else if (frequency === 'quarterly') dt.setUTCMonth(dt.getUTCMonth() + 3);
  else if (frequency === 'yearly') dt.setUTCFullYear(dt.getUTCFullYear() + 1);
  else dt.setUTCMonth(dt.getUTCMonth() + 1);
  return dt.toISOString().slice(0, 10);
}

/**
 * Pronóstico de saldo por cuenta (F button) para los próximos N días
 * combinando transferencias recurrentes activas y ritmo promedio de gastos/ingresos de los últimos 3 meses.
 */
export function buildAccountForecast(account, currentBalance, recurringTransfers = [], recentEntries = [], daysAhead = 60) {
  const accNorm = (account?.name || '').trim().toLowerCase();
  const today = new Date();
  const startIso = today.toISOString().slice(0, 10);
  const endDate = new Date(today.getTime() + daysAhead * 86400000);
  const endIso = endDate.toISOString().slice(0, 10);

  const scheduledEvents = [];

  // 1. Transferencias recurrentes activas que afectan esta cuenta
  for (const rt of recurringTransfers) {
    if (rt.active === false) continue;
    const fromMatch = (rt.fromAccount || '').trim().toLowerCase() === accNorm;
    const toMatch = (rt.toAccount || '').trim().toLowerCase() === accNorm;
    if (!fromMatch && !toMatch) continue;

    let cursor = rt.nextDate || startIso;
    let safety = 0;
    while (cursor <= endIso && safety < 120) {
      safety++;
      if (rt.endDate && cursor > rt.endDate) break;
      if (cursor >= startIso) {
        const amt = Number(rt.amount) || 0;
        if (fromMatch && !toMatch) {
          scheduledEvents.push({
            date: cursor,
            label: `Transf. recurrente → ${rt.toAccount}`,
            delta: round2(-amt),
            source: 'recurring_transfer'
          });
        } else if (toMatch && !fromMatch) {
          scheduledEvents.push({
            date: cursor,
            label: `Transf. recurrente ← ${rt.fromAccount}`,
            delta: round2(amt),
            source: 'recurring_transfer'
          });
        }
      }
      cursor = advanceDateByFrequency(cursor, rt.frequency || 'monthly');
    }
  }

  // 2. Detectar gastos/ingresos recurrentes frecuentes de esta cuenta (últimos 90 días con nota recurrente o >=2 meses)
  const cutoff90 = new Date(today.getTime() - 90 * 86400000).toISOString().slice(0, 10);
  const recentNonTransfer = recentEntries.filter((e) => e.type !== 'transfer' && (e.date || '') >= cutoff90);
  const groupedRec = {};
  for (const e of recentNonTransfer) {
    const key = `${e.type}|${(e.ledgerLabel || '').toLowerCase()}`;
    if (!groupedRec[key]) groupedRec[key] = { label: e.ledgerLabel, type: e.type, items: [] };
    groupedRec[key].items.push(e);
  }

  for (const grp of Object.values(groupedRec)) {
    const months = new Set(grp.items.map((x) => (x.date || '').slice(0, 7)));
    const hasRecurringNote = grp.items.some((x) => (x.notes || '').toLowerCase().includes('recurr'));
    if (months.size >= 2 || hasRecurringNote) {
      const avgDelta = round2(grp.items.reduce((s, x) => s + x.ledgerDelta, 0) / grp.items.length);
      const typicalDay = Math.min(28, Number((grp.items[0].date || '2026-01-15').slice(8, 10)) || 15);
      // Proyectar una ocurrencia por mes dentro de la ventana
      const cur = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), typicalDay));
      for (let mOffset = 0; mOffset <= Math.ceil(daysAhead / 28) + 1; mOffset++) {
        const dt = new Date(Date.UTC(cur.getUTCFullYear(), cur.getUTCMonth() + mOffset, typicalDay));
        const iso = dt.toISOString().slice(0, 10);
        if (iso > startIso && iso <= endIso) {
          scheduledEvents.push({
            date: iso,
            label: `${grp.label} (est. recurrente)`,
            delta: avgDelta,
            source: 'detected_pattern'
          });
        }
      }
    }
  }

  scheduledEvents.sort((a, b) => a.date.localeCompare(b.date));

  // Construir puntos de saldo proyectado
  const points = [{ date: startIso, balance: round2(currentBalance) }];
  let running = round2(currentBalance);
  let minBalance = running;
  let maxBalance = running;

  const eventsWithBalance = scheduledEvents.map((ev) => {
    running = round2(running + ev.delta);
    if (running < minBalance) minBalance = running;
    if (running > maxBalance) maxBalance = running;
    points.push({ date: ev.date, balance: running });
    return { ...ev, projectedBalance: running };
  });

  if (points[points.length - 1].date !== endIso) {
    points.push({ date: endIso, balance: running });
  }

  return {
    startIso,
    endIso,
    startingBalance: round2(currentBalance),
    endingBalance: running,
    netChange: round2(running - currentBalance),
    minBalance,
    maxBalance,
    events: eventsWithBalance,
    points
  };
}
