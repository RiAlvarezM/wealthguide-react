// src/hooks/useAuth.js
//
// Hook de autenticación para WealthGuide, conectado a Firebase Auth real.
// El registro queda abierto, pero una cuenta nueva no puede leer/escribir
// ningún dato del dashboard hasta que el administrador la apruebe a mano
// desde la consola de Firebase (Firestore Database > users/{uid} >
// approved: true) — ver terraform/main/firestore.rules.

import { useState, useEffect, useCallback } from 'react';
import {
  onAuthStateChanged,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  signOut,
  updateProfile,
  sendPasswordResetEmail,
} from 'firebase/auth';
import { doc, setDoc, onSnapshot } from 'firebase/firestore';
import { auth, db } from '../firebase/config';

export function useAuth() {
  const [user, setUser] = useState(null);
  // null = todavía no se sabe (o no hay sesión); true/false = estado real.
  const [approved, setApproved] = useState(null);
  const [profile, setProfile] = useState(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [authError, setAuthError] = useState(null);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (firebaseUser) => {
      setUser(firebaseUser);
      setAuthLoading(false);
    });
    return unsubscribe;
  }, []);

  // Escucha en tiempo real perfil y estado de aprobación en Firestore.
  useEffect(() => {
    if (!user) {
      setApproved(null);
      setProfile(null);
      return;
    }
    const unsubscribe = onSnapshot(
      doc(db, 'users', user.uid),
      (snap) => {
        if (snap.exists()) {
          const data = snap.data();
          setProfile({ id: snap.id, ...data });
          setApproved(data.approved === true);
        } else {
          setProfile(null);
          setApproved(false);
        }
      },
      () => {
        setProfile(null);
        setApproved(false);
      }
    );
    return unsubscribe;
  }, [user]);

  /**
   * Inicia sesión con correo y contraseña.
   */
  const login = useCallback(async (email, password) => {
    setAuthError(null);
    try {
      const credentials = await signInWithEmailAndPassword(auth, email, password);
      setUser(credentials.user);
      return credentials.user;
    } catch (err) {
      setAuthError(err.message);
      throw err;
    }
  }, []);

  /**
   * Crea una cuenta nueva con nombre, correo y contraseña. Queda pendiente
   * de aprobación hasta que un administrador la active desde la consola.
   */
  const register = useCallback(async (fullName, email, password) => {
    setAuthError(null);
    try {
      const credentials = await createUserWithEmailAndPassword(auth, email, password);
      await updateProfile(credentials.user, { displayName: fullName });

      // Doc de perfil con approved:false — las reglas de Firestore impiden
      // que el propio usuario cambie este campo; solo el admin puede,
      // desde la consola (que opera con permisos de IAM, no de estas reglas).
      await setDoc(doc(db, 'users', credentials.user.uid), {
        approved: false,
        email,
        fullName,
      });

      setUser(credentials.user);
      return credentials.user;
    } catch (err) {
      setAuthError(err.message);
      throw err;
    }
  }, []);

  /**
   * Cierra la sesión del usuario actual.
   */
  const logout = useCallback(async () => {
    setAuthError(null);
    try {
      await signOut(auth);
      setUser(null);
    } catch (err) {
      setAuthError(err.message);
      throw err;
    }
  }, []);

  const updateOwnProfile = useCallback(async ({ fullName, alias, phone, timezone }) => {
    if (!user) throw new Error('No hay sesión activa');
    const trimmedName = (fullName || '').trim();
    if (trimmedName) {
      await updateProfile(user, { displayName: trimmedName });
    }
    await setDoc(
      doc(db, 'users', user.uid),
      {
        fullName: trimmedName || profile?.fullName || user.displayName || '',
        alias: (alias ?? profile?.alias ?? '').trim(),
        phone: (phone ?? profile?.phone ?? '').trim(),
        timezone: timezone || profile?.timezone || 'América/Panamá (EST)',
        email: user.email || profile?.email || '',
        approved: profile?.approved === true,
        ...(profile?.rol ? { rol: profile.rol } : {}),
        updatedAt: new Date().toISOString(),
      },
      { merge: true }
    );
  }, [user, profile]);

  const sendResetPassword = useCallback(async (targetEmail) => {
    const emailToUse = (targetEmail || user?.email || '').trim();
    if (!emailToUse) throw new Error('Correo requerido');
    await sendPasswordResetEmail(auth, emailToUse);
  }, [user]);

  const isAdmin = approved === true && (!profile?.rol || profile.rol === 'admin');

  return {
    user,
    profile,
    isAdmin,
    isAuthenticated: !!user,
    approved,
    authLoading,
    authError,
    login,
    register,
    logout,
    updateOwnProfile,
    sendResetPassword,
  };
}

export default useAuth;
