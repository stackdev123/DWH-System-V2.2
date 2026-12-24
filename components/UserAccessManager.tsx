import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { User, ManagedUser, PlantCode } from '../types.ts';
import { db } from '../services/database.ts';
import { usePlant } from '../contexts/PlantContext.tsx';
import { PLANTS, VALID_PLANT_CODES } from '../services/plantConfig.ts';
import {
  Users,
  Search,
  RefreshCw,
  Save,
  CheckCircle2,
  AlertCircle,
  UserPlus,
  KeyRound,
  Trash2,
  X,
  Eye,
  EyeOff,
  ShieldCheck,
  Info,
  ChevronDown,
  ChevronUp,
} from 'lucide-react';

interface UserAccessManagerProps {
  currentUser: User;
  onOwnPlantAccessUpdated?: (plants: PlantCode[]) => void;
  compact?: boolean;
}

const ROLE_OPTIONS: { value: User['role']; label: string; desc: string }[] = [
  { value: 'SuperAdmin', label: 'SuperAdmin', desc: 'Akses penuh seluruh modul, edit stok awal, dan kelola akun & akses user.' },
  { value: 'Admin', label: 'Admin', desc: 'Operasional gudang penuh (inbound, outbound, inventaris, opname, laporan, MT, HRGA).' },
  { value: 'AdminPPIC', label: 'AdminPPIC', desc: 'Akses gudang penuh ditambah modul Projection Stock & rencana PR.' },
  { value: 'User', label: 'User', desc: 'Operator gudang untuk transaksi, stiker, inventaris, laporan, MT, dan HRGA.' },
  { value: 'UserMT', label: 'UserMT', desc: 'Khusus modul Maintenance (MT).' },
  { value: 'UserGA', label: 'UserGA', desc: 'Khusus modul General Affair (GA).' },
  { value: 'UserHRGA', label: 'UserHRGA', desc: 'Khusus modul HR & GA (HRGA).' },
  { value: 'Viewer', label: 'Viewer', desc: 'Hanya lihat Beranda, Inventaris, dan Laporan (tanpa transaksi).' },
];

type AccessFilter = 'ALL' | 'PWK' | 'BDG' | 'BOTH' | 'NONE';

interface UserDraft {
  role: User['role'];
  plants: PlantCode[];
}

const UserAccessManager: React.FC<UserAccessManagerProps> = ({
  currentUser,
  onOwnPlantAccessUpdated,
  compact = false,
}) => {
  const { activePlant } = usePlant();
  const isSuperAdmin = currentUser.role === 'SuperAdmin';

  const [managedUsers, setManagedUsers] = useState<ManagedUser[]>([]);
  const [drafts, setDrafts] = useState<Record<string, UserDraft>>({});
  const [userSearch, setUserSearch] = useState('');
  const [accessFilter, setAccessFilter] = useState<AccessFilter>('ALL');
  const [loadingUsers, setLoadingUsers] = useState(false);
  const [savingUserId, setSavingUserId] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [showRoleGuide, setShowRoleGuide] = useState(false);

  // Add User modal state
  const [showAddModal, setShowAddModal] = useState(false);
  const [addForm, setAddForm] = useState<{
    username: string;
    password: string;
    role: User['role'];
    plants: PlantCode[];
  }>({
    username: '',
    password: '',
    role: 'User',
    plants: ['PWK'],
  });
  const [showAddPassword, setShowAddPassword] = useState(false);
  const [isCreating, setIsCreating] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);

  // Reset Password modal state
  const [passwordTarget, setPasswordTarget] = useState<ManagedUser | null>(null);
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showResetPassword, setShowResetPassword] = useState(false);
  const [isResettingPassword, setIsResettingPassword] = useState(false);
  const [resetError, setResetError] = useState<string | null>(null);

  // Delete confirmation modal state
  const [deleteTarget, setDeleteTarget] = useState<ManagedUser | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  // Self-change confirmation modal state
  const [selfConfirm, setSelfConfirm] = useState<{
    target: ManagedUser;
    draft: UserDraft;
    message: string;
  } | null>(null);

  const loadManagedUsers = useCallback(async () => {
    if (!isSuperAdmin) return;
    setLoadingUsers(true);
    setNotice(null);
    try {
      const list = await db.getAllUsersWithPlantAccess();
      setManagedUsers(list);
      const nextDrafts: Record<string, UserDraft> = {};
      list.forEach(u => {
        nextDrafts[String(u.id)] = {
          role: u.role,
          plants: [...u.plants],
        };
      });
      setDrafts(nextDrafts);
    } catch (err: any) {
      setNotice({
        type: 'error',
        text: err?.message || 'Gagal memuat daftar user dan akses plant.',
      });
    } finally {
      setLoadingUsers(false);
    }
  }, [isSuperAdmin]);

  useEffect(() => {
    if (isSuperAdmin) {
      loadManagedUsers();
    }
  }, [isSuperAdmin, loadManagedUsers]);

  const toggleDraftPlant = (userId: string | number, plant: PlantCode) => {
    const key = String(userId);
    setNotice(null);
    setDrafts(prev => {
      const existing = prev[key];
      if (!existing) return prev;
      const hasPlant = existing.plants.includes(plant);
      const nextPlants = hasPlant
        ? existing.plants.filter(p => p !== plant)
        : [...existing.plants, plant];
      return {
        ...prev,
        [key]: { ...existing, plants: nextPlants },
      };
    });
  };

  const setDraftRole = (userId: string | number, role: User['role']) => {
    const key = String(userId);
    setNotice(null);
    setDrafts(prev => {
      const existing = prev[key];
      if (!existing) return prev;
      return {
        ...prev,
        [key]: { ...existing, role },
      };
    });
  };

  const executeSaveUser = async (target: ManagedUser, draft: UserDraft) => {
    const key = String(target.id);
    const isSelf = key === String(currentUser.id ?? currentUser.username);

    setSavingUserId(key);
    setNotice(null);
    try {
      await db.updateManagedUserAccess(
        target.id,
        {
          role: draft.role,
          plants: draft.plants,
        },
        currentUser
      );

      setManagedUsers(prev =>
        prev.map(u =>
          String(u.id) === key
            ? { ...u, role: draft.role, plants: [...draft.plants] }
            : u
        )
      );

      setNotice({
        type: 'success',
        text: `Hak akses untuk ${target.username.toUpperCase()} (${draft.role}) berhasil diperbarui.`,
      });

      if (isSelf && onOwnPlantAccessUpdated) {
        onOwnPlantAccessUpdated(draft.plants);
      }
    } catch (err: any) {
      setNotice({
        type: 'error',
        text: err?.message || `Gagal menyimpan akses untuk ${target.username}.`,
      });
    } finally {
      setSavingUserId(null);
    }
  };

  const handleSaveUserClick = (target: ManagedUser) => {
    const key = String(target.id);
    const draft = drafts[key];
    if (!draft) return;

    const isSelf = key === String(currentUser.id ?? currentUser.username);
    if (isSelf) {
      const losingCurrentPlant = Boolean(activePlant && !draft.plants.includes(activePlant));
      const losingSuperAdmin = draft.role !== 'SuperAdmin';
      if (losingCurrentPlant || losingSuperAdmin) {
        const warnings: string[] = [];
        if (losingCurrentPlant && activePlant) {
          warnings.push(`mencabut akses ${PLANTS[activePlant].label} dari akun Anda sendiri`);
        }
        if (losingSuperAdmin) {
          warnings.push(`mengubah role Anda sendiri dari SuperAdmin menjadi ${draft.role}`);
        }
        setSelfConfirm({
          target,
          draft,
          message: `Anda akan ${warnings.join(' dan ')}. Perubahan ini dapat membatasi akses Anda saat ini. Lanjutkan?`,
        });
        return;
      }
    }

    executeSaveUser(target, draft);
  };

  const handleToggleAddPlant = (code: PlantCode) => {
    setAddForm(prev => {
      const exists = prev.plants.includes(code);
      return {
        ...prev,
        plants: exists ? prev.plants.filter(p => p !== code) : [...prev.plants, code],
      };
    });
  };

  const handleCreateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    setAddError(null);
    setIsCreating(true);
    try {
      const created = await db.createManagedUser(addForm, currentUser);
      setManagedUsers(prev => {
        const next = [...prev, created];
        next.sort((a, b) => a.username.localeCompare(b.username));
        return next;
      });
      setDrafts(prev => ({
        ...prev,
        [String(created.id)]: { role: created.role, plants: [...created.plants] },
      }));
      setNotice({
        type: 'success',
        text: `User baru ${created.username.toUpperCase()} (${created.role}) berhasil ditambahkan.`,
      });
      setShowAddModal(false);
      setAddForm({ username: '', password: '', role: 'User', plants: ['PWK'] });
      setShowAddPassword(false);
    } catch (err: any) {
      setAddError(err?.message || 'Gagal menambah user baru.');
    } finally {
      setIsCreating(false);
    }
  };

  const handleResetPasswordSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!passwordTarget) return;
    setResetError(null);

    if (newPassword.length < 4) {
      setResetError('Password baru minimal 4 karakter.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setResetError('Konfirmasi password tidak cocok.');
      return;
    }

    setIsResettingPassword(true);
    try {
      const key = String(passwordTarget.id);
      const currentDraft = drafts[key] || {
        role: passwordTarget.role,
        plants: passwordTarget.plants,
      };
      await db.updateManagedUserAccess(
        passwordTarget.id,
        {
          role: currentDraft.role,
          plants: currentDraft.plants,
          newPassword,
        },
        currentUser
      );
      setNotice({
        type: 'success',
        text: `Password untuk ${passwordTarget.username.toUpperCase()} berhasil direset.`,
      });
      setPasswordTarget(null);
      setNewPassword('');
      setConfirmPassword('');
      setShowResetPassword(false);
    } catch (err: any) {
      setResetError(err?.message || 'Gagal mereset password user.');
    } finally {
      setIsResettingPassword(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleteError(null);
    setIsDeleting(true);
    try {
      await db.deleteManagedUser(deleteTarget.id, currentUser);
      const deletedKey = String(deleteTarget.id);
      setManagedUsers(prev => prev.filter(u => String(u.id) !== deletedKey));
      setDrafts(prev => {
        const next = { ...prev };
        delete next[deletedKey];
        return next;
      });
      setNotice({
        type: 'success',
        text: `Akun ${deleteTarget.username.toUpperCase()} berhasil dihapus.`,
      });
      setDeleteTarget(null);
    } catch (err: any) {
      setDeleteError(err?.message || 'Gagal menghapus akun user.');
    } finally {
      setIsDeleting(false);
    }
  };

  const stats = useMemo(() => {
    let pwk = 0;
    let bdg = 0;
    let both = 0;
    let none = 0;
    managedUsers.forEach(u => {
      const hasPwk = u.plants.includes('PWK');
      const hasBdg = u.plants.includes('BDG');
      if (hasPwk) pwk++;
      if (hasBdg) bdg++;
      if (hasPwk && hasBdg) both++;
      if (!hasPwk && !hasBdg) none++;
    });
    return { total: managedUsers.length, pwk, bdg, both, none };
  }, [managedUsers]);

  const filteredUsers = useMemo(() => {
    const q = userSearch.trim().toLowerCase();
    return managedUsers.filter(u => {
      const hasPwk = u.plants.includes('PWK');
      const hasBdg = u.plants.includes('BDG');
      if (accessFilter === 'PWK' && !hasPwk) return false;
      if (accessFilter === 'BDG' && !hasBdg) return false;
      if (accessFilter === 'BOTH' && !(hasPwk && hasBdg)) return false;
      if (accessFilter === 'NONE' && (hasPwk || hasBdg)) return false;
      if (!q) return true;
      return (
        u.username.toLowerCase().includes(q) ||
        u.role.toLowerCase().includes(q)
      );
    });
  }, [managedUsers, userSearch, accessFilter]);

  if (!isSuperAdmin) return null;

  return (
    <div className={compact ? 'bg-white p-6 md:p-8 rounded-[2.5rem] shadow-sm border border-slate-200' : 'space-y-6 max-w-6xl mx-auto pb-10 animate-in fade-in duration-300'}>
      {/* Self-change Confirmation Modal */}
      {selfConfirm && (
        <div className="fixed inset-0 z-[300] flex items-center justify-center bg-black/70 backdrop-blur-sm p-4">
          <div className="bg-white rounded-[2rem] shadow-2xl border border-slate-200 max-w-md w-full p-6 space-y-5">
            <div className="flex items-start gap-3">
              <div className="p-2.5 bg-amber-50 text-amber-600 rounded-xl shrink-0">
                <AlertCircle size={22} />
              </div>
              <div>
                <h3 className="text-sm font-black text-slate-900 uppercase tracking-tight">
                  Konfirmasi Perubahan Akun Sendiri
                </h3>
                <p className="text-xs font-medium text-slate-600 mt-1.5 leading-relaxed">
                  {selfConfirm.message}
                </p>
              </div>
            </div>
            <div className="flex gap-2 justify-end">
              <button
                type="button"
                onClick={() => setSelfConfirm(null)}
                className="px-4 py-2.5 rounded-xl border border-slate-200 text-slate-600 text-[10px] font-black uppercase tracking-wider hover:bg-slate-50"
              >
                Batal
              </button>
              <button
                type="button"
                onClick={() => {
                  const { target, draft } = selfConfirm;
                  setSelfConfirm(null);
                  executeSaveUser(target, draft);
                }}
                className="px-4 py-2.5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-[10px] font-black uppercase tracking-wider"
              >
                Ya, Simpan
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Add User Modal */}
      {showAddModal && (
        <div className="fixed inset-0 z-[300] flex items-center justify-center bg-black/70 backdrop-blur-sm p-4">
          <div className="bg-white rounded-[2rem] shadow-2xl border border-slate-200 max-w-md w-full p-6 md:p-7">
            <div className="flex items-center justify-between mb-5">
              <div className="flex items-center gap-2.5">
                <div className="p-2 bg-red-50 text-red-600 rounded-xl">
                  <UserPlus size={20} />
                </div>
                <div>
                  <h3 className="text-sm font-black text-slate-900 uppercase tracking-tight">
                    Tambah User Baru
                  </h3>
                  <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">
                    Password dienkripsi aman (bcrypt) di server
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowAddModal(false)}
                className="p-1.5 rounded-xl text-slate-400 hover:bg-slate-100"
              >
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleCreateUser} className="space-y-4">
              <div>
                <label className="block text-[10px] font-black text-slate-500 uppercase tracking-wider mb-1">
                  Username *
                </label>
                <input
                  type="text"
                  required
                  autoFocus
                  placeholder="Contoh: operator_bdg"
                  value={addForm.username}
                  onChange={e => setAddForm(prev => ({ ...prev, username: e.target.value }))}
                  className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold outline-none focus:border-red-500"
                />
              </div>

              <div>
                <label className="block text-[10px] font-black text-slate-500 uppercase tracking-wider mb-1">
                  Password *
                </label>
                <div className="relative">
                  <input
                    type={showAddPassword ? 'text' : 'password'}
                    required
                    minLength={4}
                    placeholder="Minimal 4 karakter"
                    value={addForm.password}
                    onChange={e => setAddForm(prev => ({ ...prev, password: e.target.value }))}
                    className="w-full pl-3.5 pr-10 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold outline-none focus:border-red-500"
                  />
                  <button
                    type="button"
                    onClick={() => setShowAddPassword(v => !v)}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                  >
                    {showAddPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                  </button>
                </div>
              </div>

              <div>
                <label className="block text-[10px] font-black text-slate-500 uppercase tracking-wider mb-1">
                  Role / Peran *
                </label>
                <select
                  value={addForm.role}
                  onChange={e => setAddForm(prev => ({ ...prev, role: e.target.value as User['role'] }))}
                  className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold outline-none focus:border-red-500"
                >
                  {ROLE_OPTIONS.map(opt => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
                <p className="text-[10px] text-slate-500 font-medium mt-1">
                  {ROLE_OPTIONS.find(o => o.value === addForm.role)?.desc}
                </p>
              </div>

              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="block text-[10px] font-black text-slate-500 uppercase tracking-wider">
                    Akses Plant
                  </label>
                  <button
                    type="button"
                    onClick={() => setAddForm(prev => ({ ...prev, plants: [...VALID_PLANT_CODES] }))}
                    className="text-[9px] font-black uppercase text-blue-600 hover:underline"
                  >
                    Pilih Keduanya
                  </button>
                </div>
                <div className="flex gap-2">
                  {VALID_PLANT_CODES.map(code => {
                    const checked = addForm.plants.includes(code);
                    return (
                      <label
                        key={code}
                        className={`flex-1 inline-flex items-center justify-center gap-2 px-3 py-2.5 rounded-xl border cursor-pointer text-[10px] font-black uppercase select-none transition-all ${
                          checked
                            ? code === 'BDG'
                              ? 'bg-blue-50 border-blue-300 text-blue-800'
                              : 'bg-red-50 border-red-300 text-red-800'
                            : 'bg-white border-slate-200 text-slate-500'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => handleToggleAddPlant(code)}
                          className="accent-slate-900 w-3.5 h-3.5"
                        />
                        <span>{PLANTS[code].name}</span>
                      </label>
                    );
                  })}
                </div>
              </div>

              {addError && (
                <div className="p-3 bg-red-50 border border-red-200 rounded-xl text-red-700 text-[10px] font-bold flex items-start gap-2">
                  <AlertCircle size={14} className="shrink-0 mt-0.5" />
                  <span>{addError}</span>
                </div>
              )}

              <div className="pt-2 flex gap-2">
                <button
                  type="button"
                  onClick={() => setShowAddModal(false)}
                  className="flex-1 py-2.5 rounded-xl border border-slate-200 text-slate-600 text-[10px] font-black uppercase tracking-wider hover:bg-slate-50"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={isCreating}
                  className="flex-1 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-white text-[10px] font-black uppercase tracking-wider flex items-center justify-center gap-1.5"
                >
                  {isCreating ? <RefreshCw size={13} className="animate-spin" /> : <UserPlus size={13} />}
                  Simpan User
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Reset Password Modal */}
      {passwordTarget && (
        <div className="fixed inset-0 z-[300] flex items-center justify-center bg-black/70 backdrop-blur-sm p-4">
          <div className="bg-white rounded-[2rem] shadow-2xl border border-slate-200 max-w-sm w-full p-6">
            <div className="flex items-center justify-between mb-4">
              <div className="flex items-center gap-2.5">
                <div className="p-2 bg-amber-50 text-amber-600 rounded-xl">
                  <KeyRound size={18} />
                </div>
                <div>
                  <h3 className="text-sm font-black text-slate-900 uppercase tracking-tight">
                    Reset Password
                  </h3>
                  <p className="text-[10px] font-bold text-slate-400 uppercase">
                    Akun: {passwordTarget.username}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setPasswordTarget(null)}
                className="p-1.5 rounded-xl text-slate-400 hover:bg-slate-100"
              >
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleResetPasswordSubmit} className="space-y-3.5">
              <div>
                <label className="block text-[10px] font-black text-slate-500 uppercase tracking-wider mb-1">
                  Password Baru
                </label>
                <div className="relative">
                  <input
                    type={showResetPassword ? 'text' : 'password'}
                    required
                    minLength={4}
                    autoFocus
                    placeholder="Minimal 4 karakter"
                    value={newPassword}
                    onChange={e => setNewPassword(e.target.value)}
                    className="w-full pl-3.5 pr-10 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold outline-none focus:border-amber-500"
                  />
                  <button
                    type="button"
                    onClick={() => setShowResetPassword(v => !v)}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                  >
                    {showResetPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                  </button>
                </div>
              </div>

              <div>
                <label className="block text-[10px] font-black text-slate-500 uppercase tracking-wider mb-1">
                  Konfirmasi Password
                </label>
                <input
                  type={showResetPassword ? 'text' : 'password'}
                  required
                  minLength={4}
                  placeholder="Ulangi password baru"
                  value={confirmPassword}
                  onChange={e => setConfirmPassword(e.target.value)}
                  className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold outline-none focus:border-amber-500"
                />
              </div>

              {resetError && (
                <div className="p-3 bg-red-50 border border-red-200 rounded-xl text-red-700 text-[10px] font-bold flex items-start gap-2">
                  <AlertCircle size={14} className="shrink-0 mt-0.5" />
                  <span>{resetError}</span>
                </div>
              )}

              <div className="pt-1 flex gap-2">
                <button
                  type="button"
                  onClick={() => setPasswordTarget(null)}
                  className="flex-1 py-2.5 rounded-xl border border-slate-200 text-slate-600 text-[10px] font-black uppercase tracking-wider hover:bg-slate-50"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={isResettingPassword}
                  className="flex-1 py-2.5 rounded-xl bg-amber-600 hover:bg-amber-700 disabled:opacity-50 text-white text-[10px] font-black uppercase tracking-wider flex items-center justify-center gap-1.5"
                >
                  {isResettingPassword ? <RefreshCw size={13} className="animate-spin" /> : <KeyRound size={13} />}
                  Reset
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Delete User Confirmation Modal */}
      {deleteTarget && (
        <div className="fixed inset-0 z-[300] flex items-center justify-center bg-black/70 backdrop-blur-sm p-4">
          <div className="bg-white rounded-[2rem] shadow-2xl border border-slate-200 max-w-sm w-full p-6 space-y-4">
            <div className="flex items-start gap-3">
              <div className="p-2.5 bg-red-50 text-red-600 rounded-xl shrink-0">
                <Trash2 size={20} />
              </div>
              <div>
                <h3 className="text-sm font-black text-slate-900 uppercase tracking-tight">
                  Hapus Akun User
                </h3>
                <p className="text-xs font-medium text-slate-600 mt-1 leading-relaxed">
                  Hapus akun <strong className="text-slate-900">{deleteTarget.username}</strong> ({deleteTarget.role}) beserta seluruh akses plant miliknya?
                </p>
              </div>
            </div>

            {deleteError && (
              <div className="p-3 bg-red-50 border border-red-200 rounded-xl text-red-700 text-[10px] font-bold flex items-start gap-2">
                <AlertCircle size={14} className="shrink-0 mt-0.5" />
                <span>{deleteError}</span>
              </div>
            )}

            <div className="flex gap-2 justify-end">
              <button
                type="button"
                onClick={() => {
                  setDeleteTarget(null);
                  setDeleteError(null);
                }}
                className="px-4 py-2.5 rounded-xl border border-slate-200 text-slate-600 text-[10px] font-black uppercase tracking-wider hover:bg-slate-50"
              >
                Batal
              </button>
              <button
                type="button"
                disabled={isDeleting}
                onClick={handleConfirmDelete}
                className="px-4 py-2.5 rounded-xl bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white text-[10px] font-black uppercase tracking-wider flex items-center gap-1.5"
              >
                {isDeleting ? <RefreshCw size={13} className="animate-spin" /> : <Trash2 size={13} />}
                Hapus
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Standalone Page Header */}
      {!compact && (
        <div className="bg-white p-6 md:p-8 rounded-[2.5rem] shadow-sm border border-slate-200 flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="flex items-center gap-4">
            <div className="w-14 h-14 bg-red-600 text-white rounded-2xl flex items-center justify-center shadow-lg shadow-red-600/20">
              <ShieldCheck size={28} />
            </div>
            <div>
              <h1 className="text-xl md:text-2xl font-black text-slate-900 uppercase tracking-tight">
                Manajemen Akses &amp; User
              </h1>
              <p className="text-xs font-bold text-slate-400 uppercase tracking-wider mt-1">
                Khusus SuperAdmin • Kelola akun, role fitur, dan akses plant PWK / BDG
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 self-start md:self-auto">
            <button
              type="button"
              onClick={loadManagedUsers}
              disabled={loadingUsers}
              className="px-4 py-2.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-[10px] font-black uppercase tracking-wider flex items-center gap-1.5"
            >
              <RefreshCw size={14} className={loadingUsers ? 'animate-spin' : ''} />
              Muat Ulang
            </button>
            <button
              type="button"
              onClick={() => {
                setAddError(null);
                setShowAddModal(true);
              }}
              className="px-4 py-2.5 bg-slate-900 hover:bg-slate-800 text-white rounded-xl text-[10px] font-black uppercase tracking-wider flex items-center gap-1.5 shadow-sm"
            >
              <UserPlus size={14} />
              Tambah User
            </button>
          </div>
        </div>
      )}

      {/* Main Card Container */}
      <div className={compact ? '' : 'bg-white p-6 md:p-8 rounded-[2.5rem] shadow-sm border border-slate-200'}>
        {compact && (
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-6">
            <div className="flex items-center gap-3">
              <div className="p-2.5 bg-red-600/10 text-red-600 rounded-xl">
                <Users size={22} />
              </div>
              <div>
                <h2 className="text-sm md:text-base font-black text-slate-900 uppercase tracking-tight">
                  Manajemen Akses &amp; User
                </h2>
                <p className="text-[10px] text-slate-400 font-bold uppercase tracking-wider mt-0.5">
                  Khusus SuperAdmin • Tambah akun, ubah role, reset password, dan akses plant
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2 self-start sm:self-auto">
              <button
                type="button"
                onClick={loadManagedUsers}
                disabled={loadingUsers}
                className="px-3.5 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-[9px] font-black uppercase tracking-wider flex items-center gap-1.5"
              >
                <RefreshCw size={13} className={loadingUsers ? 'animate-spin' : ''} />
                Muat Ulang
              </button>
              <button
                type="button"
                onClick={() => {
                  setAddError(null);
                  setShowAddModal(true);
                }}
                className="px-3.5 py-2 bg-slate-900 hover:bg-slate-800 text-white rounded-xl text-[9px] font-black uppercase tracking-wider flex items-center gap-1.5"
              >
                <UserPlus size={13} />
                Tambah User
              </button>
            </div>
          </div>
        )}

        {/* Quick Stats */}
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5 mb-5">
          {[
            { label: 'Total User', value: stats.total, tone: 'bg-slate-50 text-slate-900 border-slate-200' },
            { label: 'Akses PWK', value: stats.pwk, tone: 'bg-red-50/70 text-red-700 border-red-200' },
            { label: 'Akses BDG', value: stats.bdg, tone: 'bg-blue-50/70 text-blue-700 border-blue-200' },
            { label: 'PWK & BDG', value: stats.both, tone: 'bg-emerald-50/70 text-emerald-700 border-emerald-200' },
            { label: 'Tanpa Akses', value: stats.none, tone: 'bg-amber-50/70 text-amber-700 border-amber-200' },
          ].map(card => (
            <div key={card.label} className={`px-3.5 py-2.5 rounded-2xl border ${card.tone}`}>
              <span className="block text-[9px] font-black uppercase tracking-wider opacity-75">
                {card.label}
              </span>
              <span className="block text-lg font-black tabular-nums leading-tight mt-0.5">
                {card.value}
              </span>
            </div>
          ))}
        </div>

        {/* Search & Filter */}
        <div className="flex flex-col sm:flex-row gap-3 mb-4">
          <div className="relative flex-1">
            <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" size={15} />
            <input
              type="text"
              placeholder="Cari username atau role..."
              value={userSearch}
              onChange={e => setUserSearch(e.target.value)}
              className="w-full pl-10 pr-4 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold outline-none focus:border-red-500"
            />
          </div>
          <div className="flex flex-wrap gap-1.5">
            {(
              [
                { id: 'ALL', label: 'Semua' },
                { id: 'PWK', label: 'PWK' },
                { id: 'BDG', label: 'BDG' },
                { id: 'BOTH', label: 'Keduanya' },
                { id: 'NONE', label: 'Tanpa Akses' },
              ] as { id: AccessFilter; label: string }[]
            ).map(f => (
              <button
                key={f.id}
                type="button"
                onClick={() => setAccessFilter(f.id)}
                className={`px-3 py-2 rounded-xl border text-[9px] font-black uppercase tracking-wider transition-all ${
                  accessFilter === f.id
                    ? 'bg-slate-900 text-white border-slate-900'
                    : 'bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100'
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>
        </div>

        {notice && (
          <div
            className={`mb-4 p-3 rounded-xl border text-[10px] font-bold flex items-center gap-2 ${
              notice.type === 'success'
                ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                : 'bg-red-50 border-red-200 text-red-700'
            }`}
          >
            {notice.type === 'success' ? <CheckCircle2 size={14} className="shrink-0" /> : <AlertCircle size={14} className="shrink-0" />}
            <span>{notice.text}</span>
          </div>
        )}

        {/* User List */}
        {loadingUsers ? (
          <div className="py-12 flex items-center justify-center gap-2 text-slate-400 text-[10px] font-black uppercase tracking-widest">
            <RefreshCw size={16} className="animate-spin" />
            Memuat daftar user...
          </div>
        ) : (
          <div className="space-y-2.5">
            {filteredUsers.map(u => {
              const key = String(u.id);
              const draft = drafts[key] || { role: u.role, plants: [...u.plants] };
              const isSelf = key === String(currentUser.id ?? currentUser.username);
              const roleDirty = draft.role !== u.role;
              const plantsDirty = VALID_PLANT_CODES.some(
                code => draft.plants.includes(code) !== u.plants.includes(code)
              );
              const isDirty = roleDirty || plantsDirty;
              const isSaving = savingUserId === key;

              return (
                <div
                  key={key}
                  className={`p-4 rounded-2xl border transition-all flex flex-col lg:flex-row lg:items-center justify-between gap-3 ${
                    isDirty
                      ? 'bg-amber-50/40 border-amber-300'
                      : 'bg-slate-50 border-slate-200'
                  }`}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-black text-slate-900 uppercase truncate">
                        {u.username}
                      </span>
                      {isSelf && (
                        <span className="text-[8px] font-black uppercase px-2 py-0.5 rounded-lg bg-slate-900 text-white">
                          Anda
                        </span>
                      )}
                      {isDirty && (
                        <span className="text-[8px] font-black uppercase px-2 py-0.5 rounded-lg bg-amber-100 text-amber-800 border border-amber-200">
                          Belum disimpan
                        </span>
                      )}
                    </div>
                    <span className="text-[9px] font-bold text-slate-400 block mt-0.5">
                      Plant aktif saat ini:{' '}
                      {u.plants.length > 0
                        ? u.plants.map(p => PLANTS[p].name).join(', ')
                        : 'Belum ada akses'}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {/* Role Dropdown */}
                    <select
                      aria-label={`Role untuk ${u.username}`}
                      value={draft.role}
                      onChange={e => setDraftRole(u.id, e.target.value as User['role'])}
                      className="px-2.5 py-1.5 bg-white border border-slate-200 rounded-xl text-[10px] font-black uppercase text-slate-800 outline-none focus:border-red-500"
                    >
                      {ROLE_OPTIONS.map(opt => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>

                    {/* Plant Checkboxes */}
                    {VALID_PLANT_CODES.map(code => {
                      const checked = draft.plants.includes(code);
                      return (
                        <label
                          key={code}
                          className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl border cursor-pointer text-[10px] font-black uppercase select-none transition-all ${
                            checked
                              ? code === 'BDG'
                                ? 'bg-blue-50 border-blue-300 text-blue-800'
                                : 'bg-red-50 border-red-300 text-red-800'
                              : 'bg-white border-slate-200 text-slate-500'
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleDraftPlant(u.id, code)}
                            className="accent-slate-900 w-3.5 h-3.5"
                          />
                          <span>{PLANTS[code].name}</span>
                        </label>
                      );
                    })}

                    {/* Save Button */}
                    <button
                      type="button"
                      disabled={!isDirty || isSaving}
                      onClick={() => handleSaveUserClick(u)}
                      className="px-3 py-1.5 bg-slate-900 hover:bg-slate-800 disabled:opacity-35 text-white rounded-xl text-[9px] font-black uppercase tracking-wider flex items-center gap-1.5 transition-all"
                    >
                      {isSaving ? <RefreshCw size={12} className="animate-spin" /> : <Save size={12} />}
                      Simpan
                    </button>

                    {/* Reset Password Button */}
                    <button
                      type="button"
                      title={`Reset password ${u.username}`}
                      onClick={() => {
                        setResetError(null);
                        setNewPassword('');
                        setConfirmPassword('');
                        setShowResetPassword(false);
                        setPasswordTarget(u);
                      }}
                      className="p-1.5 bg-white hover:bg-amber-50 border border-slate-200 hover:border-amber-300 text-slate-500 hover:text-amber-700 rounded-xl transition-all"
                    >
                      <KeyRound size={14} />
                    </button>

                    {/* Delete User Button */}
                    <button
                      type="button"
                      disabled={isSelf}
                      title={isSelf ? 'Tidak dapat menghapus akun sendiri' : `Hapus akun ${u.username}`}
                      onClick={() => {
                        setDeleteError(null);
                        setDeleteTarget(u);
                      }}
                      className="p-1.5 bg-white hover:bg-red-50 border border-slate-200 hover:border-red-300 text-slate-500 hover:text-red-600 disabled:opacity-30 disabled:cursor-not-allowed rounded-xl transition-all"
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                </div>
              );
            })}

            {filteredUsers.length === 0 && (
              <div className="py-10 text-center text-xs font-bold text-slate-400">
                Tidak ada user yang cocok dengan filter saat ini.
              </div>
            )}
          </div>
        )}

        {/* Collapsible Role Guide */}
        <div className="mt-5 border border-slate-200 rounded-2xl overflow-hidden bg-slate-50/70">
          <button
            type="button"
            onClick={() => setShowRoleGuide(v => !v)}
            className="w-full px-4 py-3 flex items-center justify-between text-left text-[10px] font-black uppercase tracking-wider text-slate-600 hover:bg-slate-100/70 transition-all"
          >
            <span className="inline-flex items-center gap-2">
              <Info size={14} className="text-blue-600" />
              Panduan Hak Akses Role
            </span>
            {showRoleGuide ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
          </button>
          {showRoleGuide && (
            <div className="px-4 pb-4 pt-1 grid grid-cols-1 sm:grid-cols-2 gap-2 border-t border-slate-200/70">
              {ROLE_OPTIONS.map(r => (
                <div key={r.value} className="p-2.5 bg-white rounded-xl border border-slate-200/70">
                  <span className="text-[10px] font-black uppercase text-slate-900 block">
                    {r.label}
                  </span>
                  <span className="text-[10px] text-slate-500 font-medium leading-snug block mt-0.5">
                    {r.desc}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default UserAccessManager;
