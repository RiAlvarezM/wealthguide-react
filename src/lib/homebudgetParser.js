/**
 * homebudgetParser.js
 * Robust parser for HomeBudget export CSV files.
 * Handles the 4 sections:
 *  1. Gastos (Expenses)
 *  2. Ingresos (Income)
 *  3. Presupuesto (Budgets)
 *  4. Transferencias (Transfers)
 * 
 * Supports RFC 4180 multiline quoted fields, whitespace/currency cleanup,
 * and pre-computes monthly and yearly aggregates for high-performance dashboard charts.
 */

import { isInvestmentExpense, classifyTransfer } from './accountClassification.js';

function daysBetweenIso(d1, d2) {
  const t1 = Date.parse(`${d1}T00:00:00Z`);
  const t2 = Date.parse(`${d2}T00:00:00Z`);
  if (Number.isNaN(t1) || Number.isNaN(t2)) return 999;
  return Math.abs(Math.round((t1 - t2) / 86400000));
}

export function buildTxFingerprint(tx) {
  const type = tx.type || 'expense';
  const date = (tx.date || '').trim();
  const amt = (Number(tx.amount) || 0).toFixed(2);
  if (type === 'income') {
    return `inc|${date}|${(tx.description || tx.payee || '').trim().toLowerCase()}|${amt}|${(tx.account || '').trim().toLowerCase()}`;
  }
  if (type === 'transfer') {
    return `trn|${date}|${(tx.fromAccount || tx.account || '').trim().toLowerCase()}|${(tx.toAccount || '').trim().toLowerCase()}|${amt}`;
  }
  return `exp|${date}|${(tx.category || '').trim().toLowerCase()}|${(tx.subcategory || '').trim().toLowerCase()}|${amt}|${(tx.account || '').trim().toLowerCase()}`;
}

export function parseCsvRows(text) {
  if (!text) return [];
  const rows = [];
  let currentRow = [];
  let currentField = '';
  let inQuotes = false;

  const len = text.length;
  for (let i = 0; i < len; i++) {
    const char = text[i];
    const nextChar = text[i + 1];

    if (inQuotes) {
      if (char === '"' && nextChar === '"') {
        currentField += '"';
        i++; // skip escaped quote
      } else if (char === '"') {
        inQuotes = false;
      } else {
        currentField += char;
      }
    } else {
      if (char === '"') {
        inQuotes = true;
      } else if (char === ',') {
        currentRow.push(currentField);
        currentField = '';
      } else if (char === '\r') {
        // skip carriage return
      } else if (char === '\n') {
        currentRow.push(currentField);
        rows.push(currentRow);
        currentRow = [];
        currentField = '';
      } else {
        currentField += char;
      }
    }
  }

  if (currentField || currentRow.length > 0) {
    currentRow.push(currentField);
    rows.push(currentRow);
  }

  return rows;
}

function parseAmount(val) {
  if (!val) return 0;
  const cleaned = String(val).replace(/,/g, '').trim();
  const num = parseFloat(cleaned);
  return isNaN(num) ? 0 : Math.round(num * 100) / 100;
}

function cleanString(val) {
  return (val || '').trim();
}

export function parseHomeBudgetCsv(csvText) {
  const rows = parseCsvRows(csvText);

  let currentSection = null;
  const expenses = [];
  const incomes = [];
  const budgets = [];
  const transfers = [];

  let expIndex = 0;
  let incIndex = 0;
  let trnIndex = 0;

  for (const row of rows) {
    if (!row || row.length === 0 || (row.length === 1 && !row[0].trim())) {
      continue;
    }

    const first = cleanString(row[0]).toLowerCase();
    const second = cleanString(row[1]).toLowerCase();

    // Section header detection
    if (first === 'fecha' && second === 'categoría') {
      currentSection = 'EXPENSES';
      continue;
    }
    if (first === 'fecha' && second === 'descripción') {
      currentSection = 'INCOMES';
      continue;
    }
    if (first === 'categoría' && second === 'subcategoría') {
      currentSection = 'BUDGETS';
      continue;
    }
    if (first === 'fecha' && second === 'desde') {
      currentSection = 'TRANSFERS';
      continue;
    }

    if (currentSection === 'EXPENSES') {
      const date = cleanString(row[0]);
      if (!date || !date.match(/^\d{4}-\d{2}-\d{2}/)) continue;
      expIndex++;
      expenses.push({
        id: `exp_${expIndex}`,
        date,
        category: cleanString(row[1]),
        subcategory: cleanString(row[2]),
        amount: parseAmount(row[3]),
        account: cleanString(row[4]),
        payee: cleanString(row[5]),
        notes: cleanString(row[6]),
        device: cleanString(row[7])
      });
    } else if (currentSection === 'INCOMES') {
      const date = cleanString(row[0]);
      if (!date || !date.match(/^\d{4}-\d{2}-\d{2}/)) continue;
      incIndex++;
      incomes.push({
        id: `inc_${incIndex}`,
        date,
        description: cleanString(row[1]),
        amount: parseAmount(row[2]),
        account: cleanString(row[3]),
        notes: cleanString(row[4]),
        device: cleanString(row[5])
      });
    } else if (currentSection === 'BUDGETS') {
      const category = cleanString(row[0]);
      if (!category) continue;
      budgets.push({
        category,
        subcategory: cleanString(row[1]),
        budgetAmount: parseAmount(row[2]),
        actualExpense: parseAmount(row[3]),
        balance: parseAmount(row[4])
      });
    } else if (currentSection === 'TRANSFERS') {
      const date = cleanString(row[0]);
      if (!date || !date.match(/^\d{4}-\d{2}-\d{2}/)) continue;
      trnIndex++;
      transfers.push({
        id: `trn_${trnIndex}`,
        date,
        fromAccount: cleanString(row[1]),
        toAccount: cleanString(row[2]),
        amount: parseAmount(row[3]),
        notes: cleanString(row[4]),
        device: cleanString(row[5])
      });
    }
  }

  // 1. Catalogs
  const categoryMap = {};
  for (const e of expenses) {
    if (!e.category) continue;
    if (!categoryMap[e.category]) categoryMap[e.category] = new Set();
    if (e.subcategory) categoryMap[e.category].add(e.subcategory);
  }
  for (const b of budgets) {
    if (!b.category) continue;
    if (!categoryMap[b.category]) categoryMap[b.category] = new Set();
    if (b.subcategory) categoryMap[b.category].add(b.subcategory);
  }

  const categories = Object.keys(categoryMap).sort().map(cat => ({
    name: cat,
    subcategories: Array.from(categoryMap[cat]).sort()
  }));

  const accountsSet = new Set();
  const payeesSet = new Set();
  const incomeSourcesSet = new Set();

  expenses.forEach(e => {
    if (e.account) accountsSet.add(e.account);
    if (e.payee) payeesSet.add(e.payee);
  });
  incomes.forEach(i => {
    if (i.account) accountsSet.add(i.account);
    if (i.description) incomeSourcesSet.add(i.description);
  });
  transfers.forEach(t => {
    if (t.fromAccount) accountsSet.add(t.fromAccount);
    if (t.toAccount) accountsSet.add(t.toAccount);
  });

  const accounts = Array.from(accountsSet).sort();
  const payees = Array.from(payeesSet).sort();
  const incomeSources = Array.from(incomeSourcesSet).sort();

  // 2. Monthly aggregations (YYYY-MM)
  const monthlyMap = {};

  function getMonthObj(monthStr) {
    if (!monthlyMap[monthStr]) {
      const [y, m] = monthStr.split('-').map(Number);
      monthlyMap[monthStr] = {
        month: monthStr,
        year: y,
        monthNum: m,
        // Raw totals (HomeBudget tradicional)
        totalExpenses: 0,
        totalIncome: 0,
        netSavings: 0,
        savingsRate: 0,
        // Modelo 2 Bolsas: Liquidez vs Inversión (Ahorro Real)
        livingExpenses: 0,             // Costo de vida real (excluye Inversión)
        investmentSavings: 0,          // Aportes a inversión / Ahorro Real
        realNetSavings: 0,             // totalIncome - livingExpenses
        realSavingsRate: 0,            // (investmentSavings / totalIncome) * 100
        freeCashFlow: 0,               // totalIncome - livingExpenses - investmentSavings
        internalTransfersCount: 0,     // Traspasos dentro de la bolsa de liquidez
        internalTransfersAmount: 0,

        expensesByCategory: {},
        livingExpensesByCategory: {},  // Solo gastos de consumo real
        investmentBySubcategory: {},   // Jubilación, Schwab, Fortesza, etc.
        expensesBySubcategory: {},
        incomeBySource: {},
        expensesByAccount: {},
        expensesCount: 0,
        incomesCount: 0,
        transfersCount: 0
      };
    }
    return monthlyMap[monthStr];
  }

  // Acumulador histórico de aportes por destino de inversión
  const cumulativeInvestmentByTarget = {};
  const investmentExpenseIndex = [];

  for (const exp of expenses) {
    const month = exp.date.substring(0, 7);
    const m = getMonthObj(month);
    m.totalExpenses = Math.round((m.totalExpenses + exp.amount) * 100) / 100;
    m.expensesCount++;

    const cat = exp.category || 'Otros';
    const sub = exp.subcategory || 'General';
    const isInvestment = isInvestmentExpense(exp);

    if (isInvestment) {
      m.investmentSavings = Math.round((m.investmentSavings + exp.amount) * 100) / 100;
      m.investmentBySubcategory[sub] = Math.round(((m.investmentBySubcategory[sub] || 0) + exp.amount) * 100) / 100;
      cumulativeInvestmentByTarget[sub] = Math.round(((cumulativeInvestmentByTarget[sub] || 0) + exp.amount) * 100) / 100;
      investmentExpenseIndex.push({
        date: exp.date,
        account: (exp.account || '').trim().toLowerCase(),
        subcategory: sub.trim().toLowerCase(),
        amount: exp.amount,
        matched: false
      });
    } else {
      m.livingExpenses = Math.round((m.livingExpenses + exp.amount) * 100) / 100;
      m.livingExpensesByCategory[cat] = Math.round(((m.livingExpensesByCategory[cat] || 0) + exp.amount) * 100) / 100;
    }

    // By category
    m.expensesByCategory[cat] = Math.round(((m.expensesByCategory[cat] || 0) + exp.amount) * 100) / 100;

    // By subcategory
    if (!m.expensesBySubcategory[cat]) m.expensesBySubcategory[cat] = {};
    m.expensesBySubcategory[cat][sub] = Math.round(((m.expensesBySubcategory[cat][sub] || 0) + exp.amount) * 100) / 100;

    // By account
    if (exp.account) {
      m.expensesByAccount[exp.account] = Math.round(((m.expensesByAccount[exp.account] || 0) + exp.amount) * 100) / 100;
    }
  }

  for (const inc of incomes) {
    const month = inc.date.substring(0, 7);
    const m = getMonthObj(month);
    m.totalIncome = Math.round((m.totalIncome + inc.amount) * 100) / 100;
    m.incomesCount++;

    const src = inc.description || 'Otros';
    m.incomeBySource[src] = Math.round(((m.incomeBySource[src] || 0) + inc.amount) * 100) / 100;
  }

  let deduplicatedInvestmentTransfers = 0;

  for (const trn of transfers) {
    const month = trn.date.substring(0, 7);
    const m = getMonthObj(month);
    m.transfersCount++;

    const transferType = classifyTransfer(trn.fromAccount, trn.toAccount);
    if (transferType === 'investment_contribution') {
      // Evitar doble conteo cuando existe un gasto en categoría Inversión sobre la misma cuenta destino (±5 días y ±$1)
      const targetNorm = (trn.toAccount || '').trim().toLowerCase();
      const matchedExp = investmentExpenseIndex.find(
        (ie) =>
          !ie.matched &&
          (ie.account === targetNorm || ie.subcategory === targetNorm) &&
          Math.abs(ie.amount - trn.amount) <= 1.0 &&
          daysBetweenIso(ie.date, trn.date) <= 5
      );

      if (matchedExp) {
        matchedExp.matched = true;
        trn.isFundingLeg = true;
        deduplicatedInvestmentTransfers++;
        m.internalTransfersCount++;
        m.internalTransfersAmount = Math.round((m.internalTransfersAmount + trn.amount) * 100) / 100;
      } else {
        m.investmentSavings = Math.round((m.investmentSavings + trn.amount) * 100) / 100;
        const target = trn.toAccount || 'Inversión';
        m.investmentBySubcategory[target] = Math.round(((m.investmentBySubcategory[target] || 0) + trn.amount) * 100) / 100;
        cumulativeInvestmentByTarget[target] = Math.round(((cumulativeInvestmentByTarget[target] || 0) + trn.amount) * 100) / 100;
      }
    } else if (transferType === 'investment_withdrawal') {
      m.investmentSavings = Math.round((m.investmentSavings - trn.amount) * 100) / 100;
    } else {
      m.internalTransfersCount++;
      m.internalTransfersAmount = Math.round((m.internalTransfersAmount + trn.amount) * 100) / 100;
    }
  }

  // Calculate netSavings, realSavingsRate (tasa de inversión), operatingSavingsRate (tasa de ahorro real) & freeCashFlow per month
  const monthlySummaries = Object.values(monthlyMap).sort((a, b) => a.month.localeCompare(b.month));
  for (const m of monthlySummaries) {
    m.netSavings = Math.round((m.totalIncome - m.totalExpenses) * 100) / 100;
    if (m.totalIncome > 0) {
      m.savingsRate = Math.round(((m.totalIncome - m.totalExpenses) / m.totalIncome) * 1000) / 10;
    } else {
      m.savingsRate = m.totalExpenses > 0 ? -100 : 0;
    }

    // Flujo de Caja Real (2 Bolsas):
    // Excedente Real = Ingresos - Gastos de Vida (sin inversiones)
    // Caja Libre     = Excedente Real - Aportes a Inversión
    m.realNetSavings = Math.round((m.totalIncome - m.livingExpenses) * 100) / 100;
    m.freeCashFlow = Math.round((m.totalIncome - m.livingExpenses - m.investmentSavings) * 100) / 100;
    if (m.totalIncome > 0) {
      m.operatingSavingsRate = Math.round((m.realNetSavings / m.totalIncome) * 1000) / 10;
      m.realSavingsRate = Math.round((m.investmentSavings / m.totalIncome) * 1000) / 10;
    } else {
      m.operatingSavingsRate = 0;
      m.realSavingsRate = 0;
    }
  }

  // 3. Yearly aggregations (YYYY)
  const yearlyMap = {};
  for (const m of monthlySummaries) {
    const y = m.year;
    if (!yearlyMap[y]) {
      yearlyMap[y] = {
        year: y,
        totalExpenses: 0,
        livingExpenses: 0,
        investmentSavings: 0,
        totalIncome: 0,
        netSavings: 0,
        freeCashFlow: 0,
        savingsRate: 0,
        realSavingsRate: 0,
        expensesByCategory: {},
        livingExpensesByCategory: {},
        investmentBySubcategory: {},
        monthsCount: 0
      };
    }
    const yr = yearlyMap[y];
    yr.totalExpenses = Math.round((yr.totalExpenses + m.totalExpenses) * 100) / 100;
    yr.livingExpenses = Math.round((yr.livingExpenses + m.livingExpenses) * 100) / 100;
    yr.investmentSavings = Math.round((yr.investmentSavings + m.investmentSavings) * 100) / 100;
    yr.totalIncome = Math.round((yr.totalIncome + m.totalIncome) * 100) / 100;
    yr.monthsCount++;

    for (const [cat, amt] of Object.entries(m.expensesByCategory)) {
      yr.expensesByCategory[cat] = Math.round(((yr.expensesByCategory[cat] || 0) + amt) * 100) / 100;
    }
    for (const [cat, amt] of Object.entries(m.livingExpensesByCategory)) {
      yr.livingExpensesByCategory[cat] = Math.round(((yr.livingExpensesByCategory[cat] || 0) + amt) * 100) / 100;
    }
    for (const [sub, amt] of Object.entries(m.investmentBySubcategory)) {
      yr.investmentBySubcategory[sub] = Math.round(((yr.investmentBySubcategory[sub] || 0) + amt) * 100) / 100;
    }
  }

  const yearlySummaries = Object.values(yearlyMap).sort((a, b) => a.year - b.year);
  for (const yr of yearlySummaries) {
    yr.netSavings = Math.round((yr.totalIncome - yr.totalExpenses) * 100) / 100;
    yr.freeCashFlow = Math.round((yr.totalIncome - yr.livingExpenses - yr.investmentSavings) * 100) / 100;
    if (yr.totalIncome > 0) {
      yr.savingsRate = Math.round(((yr.totalIncome - yr.totalExpenses) / yr.totalIncome) * 1000) / 10;
      yr.realSavingsRate = Math.round((yr.investmentSavings / yr.totalIncome) * 1000) / 10;
    } else {
      yr.savingsRate = yr.totalExpenses > 0 ? -100 : 0;
      yr.realSavingsRate = 0;
    }
    yr.monthlyAvgExpense = yr.monthsCount > 0 ? Math.round((yr.totalExpenses / yr.monthsCount) * 100) / 100 : 0;
    yr.monthlyAvgLivingExpense = yr.monthsCount > 0 ? Math.round((yr.livingExpenses / yr.monthsCount) * 100) / 100 : 0;
    yr.monthlyAvgInvestment = yr.monthsCount > 0 ? Math.round((yr.investmentSavings / yr.monthsCount) * 100) / 100 : 0;
    yr.monthlyAvgIncome = yr.monthsCount > 0 ? Math.round((yr.totalIncome / yr.monthsCount) * 100) / 100 : 0;
  }

  // Overall Stats (sumados directamente desde monthlySummaries para evitar desfasajes por transferencias)
  const totalExp = Math.round(monthlySummaries.reduce((s, m) => s + m.totalExpenses, 0) * 100) / 100;
  const totalLiving = Math.round(monthlySummaries.reduce((s, m) => s + m.livingExpenses, 0) * 100) / 100;
  const totalInv = Math.round(monthlySummaries.reduce((s, m) => s + m.investmentSavings, 0) * 100) / 100;
  const totalInc = Math.round(monthlySummaries.reduce((s, m) => s + m.totalIncome, 0) * 100) / 100;
  const realNetSurplus = Math.round((totalInc - totalLiving) * 100) / 100;
  const freeCashFlowTotal = Math.round((totalInc - totalLiving - totalInv) * 100) / 100;

  const allDates = [
    ...expenses.map((e) => e.date),
    ...incomes.map((i) => i.date),
    ...transfers.map((t) => t.date)
  ].filter(Boolean).sort();

  return {
    expenses,
    incomes,
    budgets,
    transfers,
    categories,
    accounts,
    payees,
    incomeSources,
    monthlySummaries,
    yearlySummaries,
    cumulativeInvestmentByTarget,
    stats: {
      totalExpenses: totalExp,
      totalLivingExpenses: totalLiving,
      totalInvestmentSavings: totalInv,
      totalIncome: totalInc,
      netSavings: Math.round((totalInc - totalExp) * 100) / 100,
      realNetSavings: realNetSurplus,
      freeCashFlow: freeCashFlowTotal,
      operatingSavingsRate: totalInc > 0 ? Math.round((realNetSurplus / totalInc) * 1000) / 10 : 0,
      realSavingsRate: totalInc > 0 ? Math.round((totalInv / totalInc) * 1000) / 10 : 0,
      deduplicatedInvestmentTransfers,
      expensesCount: expenses.length,
      incomesCount: incomes.length,
      transfersCount: transfers.length,
      monthsCount: monthlySummaries.length,
      minDate: allDates[0] || '',
      maxDate: allDates[allDates.length - 1] || ''
    }
  };
}
