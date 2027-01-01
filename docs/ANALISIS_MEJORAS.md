# Análisis de Usabilidad, Flujo de Caja Real y Mejoras — WealthGuide

**Fecha de auditoría:** 2027-01-01  
**Repositorio:** `RiAlvarezM/wealthguide-react` (`networth-algam-dev`)  
**Alcance:** Revisión completa de UX/UI, arquitectura Firestore, validación contable de Ingresos / Gastos Reales / Inversiones (`2018-07-21` → `2026-12-31`, 102 meses, 25,076 movimientos).

---

## 1. Validación Contable: Ingresos vs Gastos Reales vs Inversiones

Al auditar `data_completa.csv` (20,224 gastos, 1,974 ingresos, 2,878 transferencias) contra `src/lib/homebudgetParser.js`, se detectaron y corrigieron **3 distorsiones reales** en el Flujo de Caja:

1. **Gastos pagados desde cuentas de inversión mal clasificados como inversión (Corregido)**
   - Antes, cualquier gasto cuya cuenta fuera `Schwab`, `MiAngel` o `MMG` se clasificaba como inversión — incluso almuerzos (`Alimentos`), juguetes (`Compras`) o seguro médico (`Seguro/Médico`).
   - **Regla corregida (`isInvestmentExpense`):** Un gasto se separa como inversión únicamente si su categoría es `Inversion` o si corresponde a un fondo de retiro como `SIACAP` (23 registros, `$279.23`, anteriormente escondidos en `Impuestos`).
2. **Doble conteo en transferencias `BAC → MMG` + gasto `Inversion / MMG` (Corregido)**
   - Al transferir `$100` de `BAC → MMG` y luego registrar `$100` en `Inversion / MMG [MMG]` (ej. 10 y 12 de dic 2026), el parser contaba `$200` en lugar de `$100`.
   - **Regla corregida:** Se deduplican automáticamente las transferencias hacia una cuenta de inversión cuando existe un gasto `Inversion` en esa misma cuenta dentro de ±5 días y ±$1.00 (**4 transferencias deduplicadas**), conservando transferencias genuinas sin gasto asociado (como `BAC → MMG $1,150` del 29-dic-2026).
3. **Subestimación del total histórico de Gastos de Vida (Corregido)**
   - Antes, `totalLivingExpenses` restaba `totalInv` (que incluía transferencias) de `totalExpenses`. Ahora se suma directamente por mes y año.

### Cifras Validadas del Flujo de Caja Real

| Período | Ingresos | Gastos de Vida Reales | **Flujo de Caja Real (Excedente)** | **Aportes a Inversión** | **Caja Libre Neta** | Tasa Ahorro Real | Tasa Inversión |
|---|---:|---:|---:|---:|---:|---:|---:|
| **Diciembre 2026** | $33,971.98 | $17,854.35 | **+$16,117.63** | $6,106.28 | **+$10,011.35** | 47.4% | 18.0% |
| **Año 2026 (12m)** | $186,471.04 | $158,289.05 | **+$28,181.99** | $22,255.62 | **+$5,926.37** | 15.1% | 11.9% |
| **Histórico (102m)** | $1,122,452.15 | $1,036,460.50 | **+$85,991.65** | $91,526.14 | -$5,534.49 | 7.7% | 8.2% |

---

## 2. Problemas Detectados en la Web App y Soluciones Aplicadas Hoy

| Área | Hallazgo | Solución aplicada |
|---|---|---|
| **Data desactualizada** | `homebudgetSummary.json` y `homebudgetTransactions.json` llegaban solo hasta `2026-10-21` (faltaban nov y dic 2026). | Regenerados con `data_completa.csv` hasta `2026-12-31` (102 meses). |
| **Persistencia Día a Día** | Los movimientos nuevos en `HomeBudgetContext` se guardaban solo en `localStorage` (no sincronizaban entre Mac/iPhone). | Conectado en vivo a Firestore (`homebudgetTransactions` con `onSnapshot`) + migración automática desde `localStorage`. |
| **Importación recurrente** | No había forma de subir nuevos CSV de HomeBudget desde la web. | Nuevo modal **Importar CSV** en el Dashboard con detección automática de duplicados (`buildTxFingerprint`) y vista previa de Flujo Real. |
| **Flujo de Caja Real** | No se distinguía claramente `Excedente Real` vs `Inversiones` vs `Caja Libre`. | Nueva cascada visual de 4 pasos en `HomeBudgetDashboard` + columnas `Flujo Real`, `Inversiones` y `Caja Libre` en `TendenciaFlujo` y su CSV. |
| **Gráfica Histórica rota** | En `TendenciaFlujo`, la pestaña `Análisis Histórico` repetía la gráfica de 12 meses. | Ahora grafica la comparativa anual en barras (`Ingresos`, `Gastos de Vida`, `Inversiones`). |
| **Tracker de Inversiones** | `InversionesTracker.jsx` leía `summaryData.rawExpenses` (siempre `[]`), mostrando solo costos estimados fijos. | Conectado a `fullTransactions` reales + soporte para `SIACAP`. |
| **Consola de Usuarios** | Aprobar usuarios requería editar Firestore manualmente; `Configuracion.jsx` mostraba el perfil falso *"Eleanor Vance"* y no guardaba en Firestore. | Nueva pestaña **Usuarios y Acceso** (aprobar/revocar, roles, alias, permisos por módulo, crear usuarios en Firebase Auth y enviar reset de contraseña) + perfil real conectado a Firestore. |
| **Reglas Firestore** | `terraform/firestore.rules` bloqueaba la edición de `users` y faltaban colecciones nuevas. | Actualizadas con `isAdmin()`, gestión segura de `users/{userId}` y permisos para `homebudgetTransactions`. |

---

## 3. Próximas Mejoras Recomendadas (Backlog Priorizado)

### Prioridad Alta (P1)
1. **Privacidad del repositorio GitHub:** Actualmente `RiAlvarezM/wealthguide-react` es **público** y contiene `homebudgetSummary.json` / `homebudgetTransactions.json` con tu historia financiera real. Se recomienda cambiar la visibilidad del repo a **Private** en GitHub (`Settings → Danger Zone → Change visibility`) o mover toda la lectura histórica exclusivamente a Firestore.
2. **Enforcing de permisos por módulo en el menú:** La consola de usuarios ya guarda `permisos` por módulo en `users/{uid}`; el siguiente paso natural es filtrar `Sidebar.jsx` y `ProtectedRoute.jsx` según esos permisos para miembros de solo lectura.
3. **Configurar CI/CD del ambiente `production` (`main`):** El workflow `deploy-prod.yml` actualmente falla porque el environment `production` en GitHub aún no tiene configurados `GCP_WORKLOAD_IDENTITY_PROVIDER`, `GCP_SERVICE_ACCOUNT_EMAIL` ni los secrets `VITE_FIREBASE_*` de `networth-algam`.

### Prioridad Media (P2)
4. **Presupuesto editable en Firestore:** Hoy `PresupuestoVsReal.jsx` deriva el presupuesto mensual del acumulado histórico del CSV; permitir guardar metas mensuales por categoría en `config/presupuesto` haría el semáforo de `Disponibilidad` 100% configurable mes a mes.
5. **Editar/eliminar transacciones en `GastosList` e `IngresosList`:** Permitir reclasificar una transacción individual (Gasto ↔ Inversión) o eliminar movimientos creados desde la web con confirmación visual (sin `window.confirm`).
6. **Búsqueda global funcional en `TopBar`:** Conectar el input de búsqueda de la barra superior para filtrar transacciones, cuentas o compromisos de forma inmediata.
7. **PWA / Cache Busting:** Verificar que `public/sw.js` use estrategia *network-first* para `index.html` y `/data/homebudgetTransactions.json` para evitar que iPhone/iPad muestren versiones viejas tras cada deploy.
