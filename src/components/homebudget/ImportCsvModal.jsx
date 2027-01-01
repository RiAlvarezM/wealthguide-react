import { useState, useMemo } from 'react';
import { parseHomeBudgetCsv, buildTxFingerprint } from '../../lib/homebudgetParser';
import { isInvestmentExpense, classifyTransfer } from '../../lib/accountClassification';

function formatCurrency(val) {
  return (Number(val) || 0).toLocaleString('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  });
}

export default function ImportCsvModal({
  isOpen,
  onClose,
  existingFingerprints,
  onImport
}) {
  const [fileName, setFileName] = useState('');
  const [parsed, setParsed] = useState(null);
  const [importing, setImporting] = useState(false);
  const [resultMsg, setResultMsg] = useState(null);
  const [errorMsg, setErrorMsg] = useState(null);

  const preview = useMemo(() => {
    if (!parsed) return null;

    const existing = existingFingerprints || new Set();
    const seenInFile = new Set();

    const newRows = [];
    let duplicateCount = 0;
    let newIncome = 0;
    let newLiving = 0;
    let newInvestment = 0;
    let newTransfers = 0;

    const pushIfNew = (tx) => {
      const fp = buildTxFingerprint(tx);
      if (existing.has(fp) || seenInFile.has(fp)) {
        duplicateCount++;
        return;
      }
      seenInFile.add(fp);
      newRows.push({ ...tx, fingerprint: fp });

      if (tx.type === 'income') {
        newIncome += tx.amount;
      } else if (tx.type === 'expense') {
        if (isInvestmentExpense(tx)) newInvestment += tx.amount;
        else newLiving += tx.amount;
      } else if (tx.type === 'transfer') {
        newTransfers++;
        if (!tx.isFundingLeg && classifyTransfer(tx.fromAccount, tx.toAccount) === 'investment_contribution') {
          newInvestment += tx.amount;
        }
      }
    };

    (parsed.expenses || []).forEach((e) => pushIfNew({ ...e, type: 'expense' }));
    (parsed.incomes || []).forEach((i) => pushIfNew({ ...i, type: 'income' }));
    (parsed.transfers || []).forEach((t) => pushIfNew({ ...t, type: 'transfer' }));

    const dates = newRows.map((r) => r.date).filter(Boolean).sort();

    return {
      totalParsed: (parsed.expenses?.length || 0) + (parsed.incomes?.length || 0) + (parsed.transfers?.length || 0),
      newRows,
      duplicateCount,
      newIncome: Math.round(newIncome * 100) / 100,
      newLiving: Math.round(newLiving * 100) / 100,
      newInvestment: Math.round(newInvestment * 100) / 100,
      newSurplus: Math.round((newIncome - newLiving) * 100) / 100,
      newTransfers,
      minDate: dates[0] || parsed.stats?.minDate || '',
      maxDate: dates[dates.length - 1] || parsed.stats?.maxDate || ''
    };
  }, [parsed, existingFingerprints]);

  if (!isOpen) return null;

  const handleFileChange = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setErrorMsg(null);
    setResultMsg(null);
    setFileName(file.name);
    try {
      const text = await file.text();
      const res = parseHomeBudgetCsv(text);
      const count = (res.expenses?.length || 0) + (res.incomes?.length || 0) + (res.transfers?.length || 0);
      if (count === 0) {
        setErrorMsg('No se detectaron secciones válidas de HomeBudget (Gastos, Ingresos o Transferencias).');
        setParsed(null);
        return;
      }
      setParsed(res);
    } catch (err) {
      setErrorMsg(err.message || 'No se pudo leer el archivo CSV.');
      setParsed(null);
    }
  };

  const handleConfirmImport = async () => {
    if (!preview || preview.newRows.length === 0) return;
    setImporting(true);
    setErrorMsg(null);
    try {
      const { imported } = await onImport(preview.newRows);
      setResultMsg(`Se sincronizaron ${imported} movimientos nuevos en Firestore (omitidos ${preview.duplicateCount} duplicados).`);
      setParsed(null);
    } catch (err) {
      setErrorMsg(err.message || 'Error al guardar en Firestore.');
    } finally {
      setImporting(false);
    }
  };

  const handleClose = () => {
    setParsed(null);
    setFileName('');
    setErrorMsg(null);
    setResultMsg(null);
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4">
      <div className="bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-2xl w-full max-w-2xl p-6 shadow-2xl max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between pb-3 border-b border-slate-100 dark:border-zinc-800 mb-4">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-teal-600 text-white flex items-center justify-center">
              <span className="material-symbols-outlined text-lg">upload_file</span>
            </div>
            <div>
              <h3 className="font-bold text-base text-slate-900 dark:text-zinc-100">
                Importar & Conciliar CSV de HomeBudget
              </h3>
              <p className="text-xs text-slate-500 dark:text-zinc-400">
                Separa automáticamente Gastos Reales vs Inversiones (incluye SIACAP) y evita duplicados.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={handleClose}
            className="w-8 h-8 rounded-full flex items-center justify-center text-slate-400 hover:text-slate-600"
          >
            <span className="material-symbols-outlined text-lg">close</span>
          </button>
        </div>

        {/* Selector de archivo */}
        <label className="block border-2 border-dashed border-slate-300 dark:border-zinc-700 hover:border-teal-500 rounded-2xl p-6 text-center cursor-pointer transition-colors bg-slate-50/50 dark:bg-zinc-950/30 mb-4">
          <input
            type="file"
            accept=".csv,text/csv"
            onChange={handleFileChange}
            className="hidden"
          />
          <span className="material-symbols-outlined text-3xl text-teal-600 dark:text-teal-400 mb-1 block">
            cloud_upload
          </span>
          <div className="text-sm font-bold text-slate-800 dark:text-zinc-200">
            {fileName ? `Archivo cargado: ${fileName}` : 'Haz clic para seleccionar tu exportación CSV de HomeBudget'}
          </div>
          <p className="text-xs text-slate-400 mt-1">
            Soporta archivos multi-sección (Gastos, Ingresos, Presupuesto y Transferencias). No afecta tu Patrimonio Neto.
          </p>
        </label>

        {errorMsg && (
          <div className="mb-4 p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 text-xs font-semibold">
            {errorMsg}
          </div>
        )}

        {resultMsg && (
          <div className="mb-4 p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300 text-xs font-semibold flex items-center gap-2">
            <span className="material-symbols-outlined text-base">check_circle</span>
            <span>{resultMsg}</span>
          </div>
        )}

        {preview && (
          <div className="space-y-4">
            {/* Conciliación nuevos vs duplicados */}
            <div className="grid grid-cols-3 gap-3">
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-zinc-800/60 border border-slate-200 dark:border-zinc-700">
                <div className="text-[10px] font-bold uppercase text-slate-400">Leídos en CSV</div>
                <div className="text-lg font-black text-slate-900 dark:text-zinc-100 font-mono">
                  {preview.totalParsed.toLocaleString()}
                </div>
              </div>
              <div className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800/60">
                <div className="text-[10px] font-bold uppercase text-emerald-600 dark:text-emerald-400">Nuevos a Importar</div>
                <div className="text-lg font-black text-emerald-700 dark:text-emerald-300 font-mono">
                  +{preview.newRows.length.toLocaleString()}
                </div>
              </div>
              <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/60">
                <div className="text-[10px] font-bold uppercase text-amber-600 dark:text-amber-400">Duplicados Omitidos</div>
                <div className="text-lg font-black text-amber-700 dark:text-amber-300 font-mono">
                  {preview.duplicateCount.toLocaleString()}
                </div>
              </div>
            </div>

            {preview.newRows.length > 0 ? (
              <div className="p-4 rounded-xl bg-slate-50 dark:bg-zinc-800/40 border border-slate-200 dark:border-zinc-700 space-y-2 text-xs">
                <div className="font-bold text-slate-700 dark:text-zinc-200 flex items-center justify-between">
                  <span>Flujo de Caja Real de los nuevos registros</span>
                  <span className="font-mono text-[11px] text-slate-400">{preview.minDate} → {preview.maxDate}</span>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-1 font-mono">
                  <div>
                    <div className="text-[10px] font-sans text-slate-400">Ingresos</div>
                    <div className="font-bold text-emerald-600 dark:text-emerald-400">+{formatCurrency(preview.newIncome)}</div>
                  </div>
                  <div>
                    <div className="text-[10px] font-sans text-slate-400">Gastos Reales</div>
                    <div className="font-bold text-rose-600 dark:text-rose-400">-{formatCurrency(preview.newLiving)}</div>
                  </div>
                  <div>
                    <div className="text-[10px] font-sans text-slate-400">Flujo Real</div>
                    <div className={`font-bold ${preview.newSurplus >= 0 ? 'text-emerald-600' : 'text-rose-600'}`}>
                      {formatCurrency(preview.newSurplus)}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] font-sans text-slate-400">Inversiones</div>
                    <div className="font-bold text-teal-600 dark:text-teal-400">{formatCurrency(preview.newInvestment)}</div>
                  </div>
                </div>
              </div>
            ) : (
              <div className="p-4 rounded-xl bg-teal-50 dark:bg-teal-950/30 border border-teal-200 dark:border-teal-800 text-teal-700 dark:text-teal-300 text-xs font-semibold">
                Tu base ya está 100% sincronizada con este archivo CSV — no hay movimientos nuevos por importar.
              </div>
            )}
          </div>
        )}

        <div className="flex items-center justify-end gap-2 mt-6 pt-4 border-t border-slate-100 dark:border-zinc-800">
          <button
            type="button"
            onClick={handleClose}
            className="px-4 py-2 rounded-xl border border-slate-200 dark:border-zinc-700 text-xs font-bold text-slate-600 dark:text-zinc-300 hover:bg-slate-50 dark:hover:bg-zinc-800"
          >
            Cerrar
          </button>
          {preview && preview.newRows.length > 0 && (
            <button
              type="button"
              onClick={handleConfirmImport}
              disabled={importing}
              className="px-5 py-2 rounded-xl bg-teal-600 hover:bg-teal-700 disabled:opacity-50 text-white text-xs font-bold shadow-xs flex items-center gap-1.5"
            >
              <span className="material-symbols-outlined text-sm">sync</span>
              <span>{importing ? 'Sincronizando...' : `Importar ${preview.newRows.length} nuevos a Firestore`}</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
