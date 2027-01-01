import { useState, useEffect } from 'react';
import { initializeApp, deleteApp } from 'firebase/app';
import { getAuth, createUserWithEmailAndPassword, updateProfile, signOut } from 'firebase/auth';
import { collection, doc, setDoc, deleteDoc, onSnapshot } from 'firebase/firestore';
import { db, firebaseConfig } from '../../firebase/config';
import { useAuthContext } from '../../context/AuthContext';

const MODULE_LIST = [
  { key: 'presupuesto', label: 'Dashboard Día a Día' },
  { key: 'gastos', label: 'Gastos & Inversiones' },
  { key: 'ingresos', label: 'Ingresos' },
  { key: 'tendencia', label: 'Tendencia & Flujo Real' },
  { key: 'conciliacion', label: 'Conciliación Cierre' },
  { key: 'compromisos', label: 'Compromisos & Radar' },
  { key: 'resumen', label: 'Resumen Patrimonial' },
  { key: 'patrimonio', label: 'Patrimonio Neto' },
  { key: 'inversiones', label: 'Rendimiento Inversiones' },
  { key: 'fire', label: 'Independencia FIRE' },
  { key: 'inmuebles', label: 'Bienes Raíces' },
  { key: 'prestamos', label: 'Préstamos' },
  { key: 'configuracion', label: 'Configuración & Usuarios' }
];

function roleDefaults(role) {
  const perms = {};
  for (const m of MODULE_LIST) {
    if (role === 'admin') perms[m.key] = true;
    else if (role === 'miembro') perms[m.key] = m.key !== 'configuracion';
    else perms[m.key] = m.key !== 'configuracion' && m.key !== 'conciliacion';
  }
  return perms;
}

const ROLE_LABELS = {
  admin: { label: 'Administrador', badge: 'bg-teal-100 text-teal-800 dark:bg-teal-950 dark:text-teal-300' },
  miembro: { label: 'Miembro', badge: 'bg-sky-100 text-sky-800 dark:bg-sky-950 dark:text-sky-300' },
  lectura: { label: 'Solo Lectura', badge: 'bg-slate-100 text-slate-700 dark:bg-zinc-800 dark:text-zinc-300' }
};

export default function UsersAdminTab() {
  const { user, isAdmin, sendResetPassword } = useAuthContext();
  const [users, setUsers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [alert, setAlert] = useState(null);

  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState(null);
  const [saving, setSaving] = useState(false);

  const [form, setForm] = useState({
    fullName: '',
    alias: '',
    email: '',
    password: '',
    rol: 'miembro',
    approved: true,
    permisos: roleDefaults('miembro')
  });

  const showAlert = (msg, type = 'success') => {
    setAlert({ msg, type });
    setTimeout(() => setAlert(null), 4500);
  };

  useEffect(() => {
    const unsubscribe = onSnapshot(
      collection(db, 'users'),
      (snap) => {
        const list = snap.docs.map((d) => {
          const r = d.data();
          const rol = r.rol || (d.id === user?.uid ? 'admin' : 'miembro');
          return {
            id: d.id,
            email: r.email || '',
            fullName: r.fullName || r.nombre || '',
            alias: r.alias || '',
            rol,
            approved: r.approved === true,
            permisos: r.permisos && Object.keys(r.permisos).length > 0 ? r.permisos : roleDefaults(rol),
            updatedAt: r.updatedAt || r.created_at || null
          };
        });
        list.sort((a, b) => (a.rol === 'admin' ? -1 : 1) - (b.rol === 'admin' ? -1 : 1));
        setUsers(list);
        setLoading(false);
        setError(null);
      },
      (err) => {
        setError(err.message);
        setLoading(false);
      }
    );
    return unsubscribe;
  }, [user]);

  const openCreate = () => {
    setEditing(null);
    setForm({
      fullName: '',
      alias: '',
      email: '',
      password: '',
      rol: 'miembro',
      approved: true,
      permisos: roleDefaults('miembro')
    });
    setModalOpen(true);
  };

  const openEdit = (u) => {
    setEditing(u);
    setForm({
      fullName: u.fullName,
      alias: u.alias,
      email: u.email,
      password: '',
      rol: u.rol,
      approved: u.approved,
      permisos: { ...roleDefaults(u.rol), ...(u.permisos || {}) }
    });
    setModalOpen(true);
  };

  const handleSave = async (e) => {
    e.preventDefault();
    if (!form.fullName.trim() || !form.email.trim()) return;
    setSaving(true);
    try {
      if (editing) {
        await setDoc(
          doc(db, 'users', editing.id),
          {
            fullName: form.fullName.trim(),
            alias: form.alias.trim(),
            email: form.email.trim().toLowerCase(),
            rol: form.rol,
            approved: editing.id === user?.uid ? true : Boolean(form.approved),
            permisos: form.permisos,
            updatedAt: new Date().toISOString()
          },
          { merge: true }
        );
        showAlert(`Usuario "${form.fullName.trim()}" actualizado correctamente.`);
      } else {
        if ((form.password || '').trim().length < 6) {
          showAlert('La contraseña inicial debe tener al menos 6 caracteres.', 'error');
          setSaving(false);
          return;
        }
        // Usar instancia secundaria temporal de Firebase App para crear cuenta en Auth sin cerrar la sesión del admin
        const secondaryName = `admin-user-creator-${Date.now()}`;
        const secondaryApp = initializeApp(firebaseConfig, secondaryName);
        const secondaryAuth = getAuth(secondaryApp);
        try {
          const cred = await createUserWithEmailAndPassword(
            secondaryAuth,
            form.email.trim().toLowerCase(),
            form.password.trim()
          );
          await updateProfile(cred.user, { displayName: form.fullName.trim() });
          const newUid = cred.user.uid;
          await signOut(secondaryAuth);
          await setDoc(doc(db, 'users', newUid), {
            email: form.email.trim().toLowerCase(),
            fullName: form.fullName.trim(),
            alias: form.alias.trim(),
            rol: form.rol,
            approved: Boolean(form.approved),
            permisos: form.permisos,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString()
          });
          showAlert(`Cuenta creada y ${form.approved ? 'aprobada' : 'pendiente'} para ${form.email.trim()}.`);
        } finally {
          await deleteApp(secondaryApp).catch(() => {});
        }
      }
      setModalOpen(false);
    } catch (err) {
      showAlert(err.message || 'No se pudo guardar el usuario.', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleToggleApproved = async (u) => {
    if (u.id === user?.uid) {
      showAlert('No puedes suspender tu propia cuenta de administrador.', 'error');
      return;
    }
    try {
      await setDoc(
        doc(db, 'users', u.id),
        { approved: !u.approved, updatedAt: new Date().toISOString() },
        { merge: true }
      );
      showAlert(u.approved ? `Acceso revocado para ${u.email}.` : `Usuario ${u.email} aprobado.`);
    } catch (err) {
      showAlert(err.message, 'error');
    }
  };

  const handleResetPwd = async (u) => {
    try {
      await sendResetPassword(u.email);
      showAlert(`Enlace de restablecimiento de contraseña enviado a ${u.email}.`);
    } catch (err) {
      showAlert(err.message, 'error');
    }
  };

  const handleDelete = async (u) => {
    if (u.id === user?.uid) return;
    if (!window.confirm(`¿Revocar y eliminar el perfil de ${u.email} del dashboard?`)) return;
    try {
      await deleteDoc(doc(db, 'users', u.id));
      showAlert(`Perfil de ${u.email} eliminado.`);
    } catch (err) {
      showAlert(err.message, 'error');
    }
  };

  const approvedCount = users.filter((u) => u.approved).length;
  const pendingCount = users.filter((u) => !u.approved).length;

  return (
    <div className="space-y-6">
      {alert && (
        <div
          className={`p-3.5 rounded-xl border text-xs font-semibold flex items-center gap-2 ${
            alert.type === 'error'
              ? 'bg-rose-50 dark:bg-rose-950/40 border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300'
              : 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300'
          }`}
        >
          <span className="material-symbols-outlined text-base">
            {alert.type === 'error' ? 'error' : 'check_circle'}
          </span>
          <span>{alert.msg}</span>
        </div>
      )}

      {error && (
        <div className="p-4 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 text-xs">
          <strong>Error cargando usuarios:</strong> {error}. Asegúrate de que las reglas actualizadas de Firestore estén publicadas.
        </div>
      )}

      {/* KPIs */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <div className="bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-xl p-4">
          <div className="text-[11px] font-bold uppercase text-slate-400">Total Usuarios</div>
          <div className="text-2xl font-black text-slate-900 dark:text-zinc-100 mt-1">{users.length}</div>
        </div>
        <div className="bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-xl p-4">
          <div className="text-[11px] font-bold uppercase text-emerald-600">Aprobados</div>
          <div className="text-2xl font-black text-emerald-600 mt-1">{approvedCount}</div>
        </div>
        <div className="bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-xl p-4">
          <div className="text-[11px] font-bold uppercase text-amber-600">Pendientes</div>
          <div className="text-2xl font-black text-amber-600 mt-1">{pendingCount}</div>
        </div>
        <div className="bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-xl p-4 flex items-center justify-between">
          <div>
            <div className="text-[11px] font-bold uppercase text-slate-400">Tu Rol</div>
            <div className="text-sm font-bold text-teal-600 mt-1">{isAdmin ? 'Administrador' : 'Miembro'}</div>
          </div>
          {isAdmin && (
            <button
              type="button"
              onClick={openCreate}
              className="px-3 py-2 rounded-xl bg-teal-600 hover:bg-teal-700 text-white text-xs font-bold flex items-center gap-1 shadow-xs"
            >
              <span className="material-symbols-outlined text-sm">person_add</span>
              <span>Nuevo</span>
            </button>
          )}
        </div>
      </div>

      {/* Tabla de Usuarios */}
      <div className="bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-2xl overflow-hidden shadow-xs">
        <div className="px-5 py-4 border-b border-slate-100 dark:border-zinc-800 flex items-center justify-between">
          <div>
            <h3 className="font-bold text-sm sm:text-base text-slate-900 dark:text-zinc-100">
              Consola de Usuarios Familiares (Firestore + Firebase Auth)
            </h3>
            <p className="text-xs text-slate-500 dark:text-zinc-400">
              Aprueba nuevos registros, asigna roles, alias (ej. R.A., G.G.) y módulos habilitados sin salir de la app.
            </p>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="bg-slate-50 dark:bg-zinc-800/60 text-slate-500 dark:text-zinc-400 border-b border-slate-200 dark:border-zinc-800 uppercase text-[11px]">
                <th className="py-3 px-4">Usuario</th>
                <th className="py-3 px-4">Alias</th>
                <th className="py-3 px-4">Rol</th>
                <th className="py-3 px-4">Estado</th>
                <th className="py-3 px-4">Módulos</th>
                <th className="py-3 px-4 text-right">Acciones</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-zinc-800/60">
              {loading ? (
                <tr>
                  <td colSpan={6} className="py-8 text-center text-slate-400">Cargando usuarios...</td>
                </tr>
              ) : users.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-8 text-center text-slate-400">No hay usuarios registrados.</td>
                </tr>
              ) : (
                users.map((u) => {
                  const isSelf = u.id === user?.uid;
                  const roleMeta = ROLE_LABELS[u.rol] || ROLE_LABELS.miembro;
                  const enabledModules = MODULE_LIST.filter((m) => u.permisos?.[m.key]).length;

                  return (
                    <tr key={u.id} className="hover:bg-slate-50/50 dark:hover:bg-zinc-800/30">
                      <td className="py-3 px-4">
                        <div className="font-bold text-slate-900 dark:text-zinc-100 flex items-center gap-2">
                          <span>{u.fullName || 'Sin nombre'}</span>
                          {isSelf && (
                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-100 dark:bg-zinc-800 text-slate-500">
                              Tú
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-slate-400">{u.email}</div>
                      </td>
                      <td className="py-3 px-4 text-slate-600 dark:text-zinc-300">{u.alias || '—'}</td>
                      <td className="py-3 px-4">
                        <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${roleMeta.badge}`}>
                          {roleMeta.label}
                        </span>
                      </td>
                      <td className="py-3 px-4">
                        {u.approved ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-50 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300">
                            <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                            Aprobado
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-50 dark:bg-amber-950 text-amber-700 dark:text-amber-300">
                            <span className="w-1.5 h-1.5 rounded-full bg-amber-500" />
                            Pendiente
                          </span>
                        )}
                      </td>
                      <td className="py-3 px-4 font-mono text-slate-500">
                        {enabledModules}/{MODULE_LIST.length}
                      </td>
                      <td className="py-3 px-4 text-right whitespace-nowrap">
                        {isAdmin && (
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => openEdit(u)}
                              title="Editar rol y permisos"
                              className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-zinc-800 text-slate-600 dark:text-zinc-300"
                            >
                              <span className="material-symbols-outlined text-base">edit</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => handleResetPwd(u)}
                              title="Enviar correo para restablecer contraseña"
                              className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-zinc-800 text-slate-600 dark:text-zinc-300"
                            >
                              <span className="material-symbols-outlined text-base">key</span>
                            </button>
                            {!isSelf && (
                              <>
                                <button
                                  type="button"
                                  onClick={() => handleToggleApproved(u)}
                                  title={u.approved ? 'Revocar acceso' : 'Aprobar acceso'}
                                  className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-zinc-800 text-amber-600"
                                >
                                  <span className="material-symbols-outlined text-base">
                                    {u.approved ? 'person_off' : 'how_to_reg'}
                                  </span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleDelete(u)}
                                  title="Eliminar perfil"
                                  className="p-1.5 rounded-lg hover:bg-rose-50 dark:hover:bg-rose-950 text-rose-600"
                                >
                                  <span className="material-symbols-outlined text-base">delete</span>
                                </button>
                              </>
                            )}
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Modal Crear / Editar Usuario */}
      {modalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4">
          <div className="bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-2xl w-full max-w-2xl p-6 shadow-2xl max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100 dark:border-zinc-800 mb-4">
              <h3 className="font-bold text-base text-slate-900 dark:text-zinc-100">
                {editing ? 'Editar Usuario y Permisos' : 'Crear Nuevo Usuario en Firebase Auth'}
              </h3>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="w-8 h-8 rounded-full flex items-center justify-center text-slate-400 hover:text-slate-600"
              >
                <span className="material-symbols-outlined text-lg">close</span>
              </button>
            </div>

            <form onSubmit={handleSave} className="space-y-4 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="font-bold text-slate-700 dark:text-zinc-300 block mb-1">Nombre completo</label>
                  <input
                    type="text"
                    required
                    value={form.fullName}
                    onChange={(e) => setForm((p) => ({ ...p, fullName: e.target.value }))}
                    placeholder="Ej. Graciela Gamboa"
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-zinc-700 bg-slate-50 dark:bg-zinc-800 text-slate-900 dark:text-zinc-100 outline-none focus:border-teal-500"
                  />
                </div>
                <div>
                  <label className="font-bold text-slate-700 dark:text-zinc-300 block mb-1">Alias / Iniciales</label>
                  <input
                    type="text"
                    value={form.alias}
                    onChange={(e) => setForm((p) => ({ ...p, alias: e.target.value }))}
                    placeholder="Ej. G.G. o R.A."
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-zinc-700 bg-slate-50 dark:bg-zinc-800 text-slate-900 dark:text-zinc-100 outline-none focus:border-teal-500"
                  />
                </div>
                <div>
                  <label className="font-bold text-slate-700 dark:text-zinc-300 block mb-1">Correo electrónico</label>
                  <input
                    type="email"
                    required
                    disabled={Boolean(editing)}
                    value={form.email}
                    onChange={(e) => setForm((p) => ({ ...p, email: e.target.value }))}
                    placeholder="familia@correo.com"
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-zinc-700 bg-slate-50 dark:bg-zinc-800 text-slate-900 dark:text-zinc-100 outline-none focus:border-teal-500 disabled:opacity-60"
                  />
                </div>
                <div>
                  <label className="font-bold text-slate-700 dark:text-zinc-300 block mb-1">Rol</label>
                  <select
                    value={form.rol}
                    onChange={(e) => {
                      const nextRol = e.target.value;
                      setForm((p) => ({ ...p, rol: nextRol, permisos: roleDefaults(nextRol) }));
                    }}
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-zinc-700 bg-slate-50 dark:bg-zinc-800 text-slate-900 dark:text-zinc-100 outline-none focus:border-teal-500"
                  >
                    <option value="admin">Administrador (control total)</option>
                    <option value="miembro">Miembro (operación y edición)</option>
                    <option value="lectura">Solo Lectura (consulta)</option>
                  </select>
                </div>

                {!editing && (
                  <div>
                    <label className="font-bold text-slate-700 dark:text-zinc-300 block mb-1">Contraseña inicial (mín. 6)</label>
                    <input
                      type="password"
                      required
                      minLength={6}
                      value={form.password}
                      onChange={(e) => setForm((p) => ({ ...p, password: e.target.value }))}
                      placeholder="••••••••"
                      className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-zinc-700 bg-slate-50 dark:bg-zinc-800 text-slate-900 dark:text-zinc-100 outline-none focus:border-teal-500"
                    />
                  </div>
                )}

                <div className="flex items-end pb-2">
                  <label className="flex items-center gap-2 cursor-pointer font-semibold text-slate-700 dark:text-zinc-300">
                    <input
                      type="checkbox"
                      checked={form.approved}
                      disabled={editing?.id === user?.uid}
                      onChange={(e) => setForm((p) => ({ ...p, approved: e.target.checked }))}
                      className="w-4 h-4 accent-teal-600"
                    />
                    Cuenta aprobada (acceso inmediato al dashboard)
                  </label>
                </div>
              </div>

              <div className="border-t border-slate-100 dark:border-zinc-800 pt-4">
                <div className="flex items-center justify-between mb-2">
                  <span className="font-bold uppercase tracking-wider text-[11px] text-slate-500">
                    Permisos por Módulo
                  </span>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => setForm((p) => ({ ...p, permisos: roleDefaults('admin') }))}
                      className="text-teal-600 font-bold hover:underline"
                    >
                      Marcar todos
                    </button>
                    <button
                      type="button"
                      onClick={() => setForm((p) => ({ ...p, permisos: roleDefaults('lectura') }))}
                      className="text-slate-500 font-bold hover:underline"
                    >
                      Solo lectura
                    </button>
                  </div>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                  {MODULE_LIST.map((m) => (
                    <label
                      key={m.key}
                      className="flex items-center gap-2 p-2 rounded-lg border border-slate-200 dark:border-zinc-800 bg-slate-50/50 dark:bg-zinc-800/40 cursor-pointer"
                    >
                      <input
                        type="checkbox"
                        checked={Boolean(form.permisos?.[m.key])}
                        onChange={() =>
                          setForm((p) => ({
                            ...p,
                            permisos: { ...p.permisos, [m.key]: !p.permisos?.[m.key] }
                          }))
                        }
                        className="accent-teal-600"
                      />
                      <span className="text-slate-700 dark:text-zinc-200">{m.label}</span>
                    </label>
                  ))}
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-3 border-t border-slate-100 dark:border-zinc-800">
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="px-4 py-2 rounded-xl border border-slate-200 dark:border-zinc-700 text-slate-600 dark:text-zinc-300 font-bold"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-5 py-2 rounded-xl bg-teal-600 hover:bg-teal-700 disabled:opacity-50 text-white font-bold"
                >
                  {saving ? 'Guardando...' : editing ? 'Guardar Cambios' : 'Crear Usuario'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
