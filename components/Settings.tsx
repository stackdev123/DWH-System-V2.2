import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { User, ManagedUser, PlantCode } from '../types.ts';
import { db } from '../services/database.ts';
import { usePlant } from '../contexts/PlantContext.tsx';
import { PLANTS, VALID_PLANT_CODES, getPlantStorageKeys } from '../services/plantConfig.ts';
import {
    Sliders,
    Moon,
    Sun,
    Monitor,
    Volume2,
    VolumeX,
    ShieldCheck,
    User as UserIcon,
    Database,
    HardDrive,
    CheckCircle2,
    RefreshCw,
    Sparkles,
    Building2,
    Users,
    Search,
    Save,
    AlertCircle
} from 'lucide-react';

export type ThemeMode = 'light' | 'dark' | 'system';

interface SettingsProps {
    currentUser: User;
    theme: ThemeMode;
    onThemeChange: (newTheme: ThemeMode) => void;
    audioAlertEnabled?: boolean;
    onToggleAudioAlert?: (enabled: boolean) => void;
    onTestAudio?: () => void;
    onOwnPlantAccessUpdated?: (plants: PlantCode[]) => void;
}

const Settings: React.FC<SettingsProps> = ({
    currentUser,
    theme,
    onThemeChange,
    audioAlertEnabled = true,
    onToggleAudioAlert,
    onTestAudio,
    onOwnPlantAccessUpdated
}) => {
    const { activePlant, activePlantInfo } = usePlant();
    const [clearingCache, setClearingCache] = useState(false);
    const [clearedNotice, setClearedNotice] = useState(false);

    // SuperAdmin Plant Access Management state
    const isSuperAdmin = currentUser.role === 'SuperAdmin';
    const [managedUsers, setManagedUsers] = useState<ManagedUser[]>([]);
    const [draftAccess, setDraftAccess] = useState<Record<string, PlantCode[]>>({});
    const [userSearch, setUserSearch] = useState('');
    const [loadingUsers, setLoadingUsers] = useState(false);
    const [savingUserId, setSavingUserId] = useState<string | null>(null);
    const [accessNotice, setAccessNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

    // Periksa apakah peran pengguna memiliki akses Projection Stock
    const hasPpicAccess = currentUser.role === 'AdminPPIC' || currentUser.username.toLowerCase() === 'adminppic' || currentUser.role === 'SuperAdmin';

    const loadManagedUsers = useCallback(async () => {
        if (!isSuperAdmin) return;
        setLoadingUsers(true);
        setAccessNotice(null);
        try {
            const list = await db.getAllUsersWithPlantAccess();
            setManagedUsers(list);
            const nextDraft: Record<string, PlantCode[]> = {};
            list.forEach(u => {
                nextDraft[String(u.id)] = [...u.plants];
            });
            setDraftAccess(nextDraft);
        } catch (err: any) {
            setAccessNotice({
                type: 'error',
                text: err?.message || 'Gagal memuat daftar user dan akses plant.'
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

    const toggleUserPlant = (userId: string | number, plant: PlantCode) => {
        const key = String(userId);
        setAccessNotice(null);
        setDraftAccess(prev => {
            const current = prev[key] || [];
            const exists = current.includes(plant);
            const updated = exists ? current.filter(p => p !== plant) : [...current, plant];
            return { ...prev, [key]: updated };
        });
    };

    const handleSaveUserPlantAccess = async (target: ManagedUser) => {
        const key = String(target.id);
        const nextPlants = draftAccess[key] || [];
        const isSelf = String(target.id) === String(currentUser.id ?? currentUser.username);

        if (isSelf && activePlant && !nextPlants.includes(activePlant)) {
            const confirmed = window.confirm(
                `Anda sedang mencabut akses ${PLANTS[activePlant].label} dari akun Anda sendiri. Anda akan dikeluarkan dari plant ini. Lanjutkan?`
            );
            if (!confirmed) return;
        }

        setSavingUserId(key);
        setAccessNotice(null);
        try {
            await db.setUserPlantAccess(target.id, nextPlants, currentUser);
            setManagedUsers(prev =>
                prev.map(u => (String(u.id) === key ? { ...u, plants: [...nextPlants] } : u))
            );
            setAccessNotice({
                type: 'success',
                text: `Akses plant untuk ${target.username.toUpperCase()} berhasil diperbarui.`
            });
            if (isSelf && onOwnPlantAccessUpdated) {
                onOwnPlantAccessUpdated(nextPlants);
            }
        } catch (err: any) {
            setAccessNotice({
                type: 'error',
                text: err?.message || `Gagal menyimpan akses plant untuk ${target.username}.`
            });
        } finally {
            setSavingUserId(null);
        }
    };

    const filteredManagedUsers = useMemo(() => {
        const q = userSearch.trim().toLowerCase();
        if (!q) return managedUsers;
        return managedUsers.filter(
            u => u.username.toLowerCase().includes(q) || u.role.toLowerCase().includes(q)
        );
    }, [managedUsers, userSearch]);

    const handleClearCache = () => {
        const label = activePlantInfo?.label || 'plant aktif';
        if (window.confirm(`Bersihkan cache lokal browser untuk ${label}? Data stok di server tetap aman.`)) {
            setClearingCache(true);
            (async () => {
                try {
                    if (activePlant) {
                        const uid = String(currentUser.id ?? currentUser.username);
                        const keys = getPlantStorageKeys(activePlant, uid);
                        localStorage.removeItem(keys.prPlan);
                        localStorage.removeItem(keys.lastMorningReport);
                        await db.clearPlantCache(activePlant, uid);
                    }
                } catch (e) {
                    console.error(e);
                } finally {
                    setClearingCache(false);
                    setClearedNotice(true);
                    setTimeout(() => setClearedNotice(false), 3000);
                }
            })();
        }
    };

    return (
        <div className="space-y-6 max-w-4xl mx-auto pb-10 animate-in fade-in duration-300">
            {/* HEADER SECTION */}
            <div className="bg-white p-6 md:p-8 rounded-[2.5rem] shadow-sm border border-slate-200 relative overflow-hidden">
                <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 relative z-10">
                    <div className="flex items-center gap-4">
                        <div className="w-14 h-14 bg-red-600 text-white rounded-2xl flex items-center justify-center shadow-lg shadow-red-600/20">
                            <Sliders size={28} />
                        </div>
                        <div>
                            <h1 className="text-xl md:text-2xl font-black text-slate-900 uppercase tracking-tight">
                                Pengaturan Sistem
                            </h1>
                            <p className="text-xs font-bold text-slate-400 uppercase tracking-wider mt-1">
                                Preferensi Tampilan & Konfigurasi Operasional Gudang
                            </p>
                        </div>
                    </div>

                    <div className="flex items-center gap-2 self-start md:self-auto bg-slate-100 px-3 py-1.5 rounded-full border border-slate-200">
                        <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse"></span>
                        <span className="text-[9px] font-black uppercase tracking-widest text-slate-600">
                            Versi v2.1.4
                        </span>
                    </div>
                </div>
            </div>

            {/* 1. TEMA & PENCAHAYAAN GUDANG (CORE FEATURE) */}
            <div className="bg-white p-6 md:p-8 rounded-[2.5rem] shadow-sm border border-slate-200">
                <div className="flex items-start justify-between gap-4 mb-6">
                    <div className="flex items-center gap-3">
                        <div className="p-2.5 bg-amber-500/10 text-amber-600 rounded-xl">
                            <Moon size={22} />
                        </div>
                        <div>
                            <h2 className="text-sm md:text-base font-black text-slate-900 uppercase tracking-tight flex items-center gap-2">
                                Mode Tampilan & Pencahayaan
                                <span className="text-[8px] bg-red-50 text-red-600 font-black px-2 py-0.5 rounded-full border border-red-100 uppercase tracking-widest">
                                    Gudang
                                </span>
                            </h2>
                            <p className="text-[10px] text-slate-400 font-bold uppercase tracking-wider mt-0.5">
                                Optimasi visual untuk kenyamanan mata dan penghematan daya di area pencahayaan minim
                            </p>
                        </div>
                    </div>
                </div>

                {/* Pilihan Kartu Tema */}
                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                    {/* OPSI 1: MODE TERANG */}
                    <button
                        onClick={() => onThemeChange('light')}
                        className={`p-5 rounded-2xl border text-left transition-all relative flex flex-col justify-between group ${theme === 'light'
                                ? 'bg-red-50/20 border-red-500 ring-2 ring-red-500/20 shadow-md'
                                : 'bg-slate-50 hover:bg-slate-100 border-slate-200'
                            }`}
                    >
                        <div>
                            <div className="flex items-center justify-between mb-3">
                                <div className={`p-2 rounded-xl ${theme === 'light' ? 'bg-amber-500 text-white shadow-md shadow-amber-500/30' : 'bg-slate-200 text-slate-600'}`}>
                                    <Sun size={20} />
                                </div>
                                {theme === 'light' && (
                                    <span className="flex items-center gap-1 text-[8px] font-black uppercase tracking-widest bg-red-600 text-white px-2 py-0.5 rounded-full">
                                        <CheckCircle2 size={10} /> Aktif
                                    </span>
                                )}
                            </div>
                            <h3 className="text-xs font-black text-slate-900 uppercase tracking-tight">
                                Mode Terang (Light)
                            </h3>
                            <p className="text-[10px] text-slate-500 font-medium mt-1 leading-relaxed">
                                Tampilan terang bersih. Ideal untuk ruangan kantor atau area gudang dengan pencahayaan lampu maksimal di siang hari.
                            </p>
                        </div>

                        {/* Mini preview card */}
                        <div className="mt-4 p-2 bg-white rounded-xl border border-slate-200 shadow-sm">
                            <div className="h-1.5 w-12 bg-slate-200 rounded mb-1.5"></div>
                            <div className="h-2.5 w-20 bg-slate-900 rounded"></div>
                        </div>
                    </button>

                    {/* OPSI 2: MODE GELAP (REKOMENDASI GUDANG) */}
                    <button
                        onClick={() => onThemeChange('dark')}
                        className={`p-5 rounded-2xl border text-left transition-all relative flex flex-col justify-between group ${theme === 'dark'
                                ? 'bg-slate-900 text-white border-blue-500 ring-2 ring-blue-500/30 shadow-xl'
                                : 'bg-slate-50 hover:bg-slate-100 border-slate-200'
                            }`}
                    >
                        <div>
                            <div className="flex items-center justify-between mb-3">
                                <div className={`p-2 rounded-xl ${theme === 'dark' ? 'bg-blue-600 text-white shadow-md shadow-blue-600/30' : 'bg-slate-200 text-slate-600'}`}>
                                    <Moon size={20} />
                                </div>
                                {theme === 'dark' ? (
                                    <span className="flex items-center gap-1 text-[8px] font-black uppercase tracking-widest bg-blue-600 text-white px-2 py-0.5 rounded-full">
                                        <CheckCircle2 size={10} /> Aktif
                                    </span>
                                ) : (
                                    <span className="text-[7px] font-black uppercase tracking-widest bg-blue-50 text-blue-600 border border-blue-200 px-1.5 py-0.5 rounded-md">
                                        Rekomendasi
                                    </span>
                                )}
                            </div>
                            <h3 className={`text-xs font-black uppercase tracking-tight ${theme === 'dark' ? 'text-white' : 'text-slate-900'}`}>
                                Mode Gelap (Dark Mode)
                            </h3>
                            <p className={`text-[10px] font-medium mt-1 leading-relaxed ${theme === 'dark' ? 'text-slate-300' : 'text-slate-500'}`}>
                                Latar gelap kontras tinggi. Sangat nyaman untuk mata di area gudang minim cahaya, lorong rak tinggi, atau shift malam.
                            </p>
                        </div>

                        {/* Mini preview card */}
                        <div className="mt-4 p-2 bg-[#0b0f19] rounded-xl border border-slate-800 shadow-sm">
                            <div className="h-1.5 w-12 bg-slate-700 rounded mb-1.5"></div>
                            <div className="h-2.5 w-20 bg-blue-400 rounded"></div>
                        </div>
                    </button>

                    {/* OPSI 3: OTOMATIS (IKUTI SISTEM) */}
                    <button
                        onClick={() => onThemeChange('system')}
                        className={`p-5 rounded-2xl border text-left transition-all relative flex flex-col justify-between group ${theme === 'system'
                                ? 'bg-red-50/20 border-red-500 ring-2 ring-red-500/20 shadow-md'
                                : 'bg-slate-50 hover:bg-slate-100 border-slate-200'
                            }`}
                    >
                        <div>
                            <div className="flex items-center justify-between mb-3">
                                <div className={`p-2 rounded-xl ${theme === 'system' ? 'bg-purple-600 text-white shadow-md shadow-purple-600/30' : 'bg-slate-200 text-slate-600'}`}>
                                    <Monitor size={20} />
                                </div>
                                {theme === 'system' && (
                                    <span className="flex items-center gap-1 text-[8px] font-black uppercase tracking-widest bg-red-600 text-white px-2 py-0.5 rounded-full">
                                        <CheckCircle2 size={10} /> Aktif
                                    </span>
                                )}
                            </div>
                            <h3 className="text-xs font-black text-slate-900 uppercase tracking-tight">
                                Ikuti Sistem (Auto)
                            </h3>
                            <p className="text-[10px] text-slate-500 font-medium mt-1 leading-relaxed">
                                Menyesuaikan otomatis dengan preferensi tema perangkat atau sistem operasi Android/iOS/Windows Anda.
                            </p>
                        </div>

                        {/* Mini preview card */}
                        <div className="mt-4 p-2 bg-gradient-to-r from-white to-[#0b0f19] rounded-xl border border-slate-300 shadow-sm flex items-center justify-between">
                            <div className="h-2 w-8 bg-slate-900 rounded"></div>
                            <div className="h-2 w-8 bg-blue-400 rounded"></div>
                        </div>
                    </button>
                </div>

                {/* Tip Kenyamanan Gudang */}
                <div className="mt-6 p-4 rounded-2xl bg-blue-50/60 border border-blue-200 flex items-start gap-3">
                    <div className="p-1.5 bg-blue-600 text-white rounded-lg shrink-0 mt-0.5">
                        <Sparkles size={14} />
                    </div>
                    <div className="text-[10px] text-slate-700 leading-relaxed">
                        <strong className="font-black text-blue-900 uppercase block mb-0.5">
                            Kenyamanan Operator Gudang:
                        </strong>
                        Saat melakukan inspeksi stok di malam hari atau area penyimpanan dengan pencahayaan temaram, gunakan <strong>Mode Gelap</strong> untuk mencegah silau layar pemindai QR dan menghemat daya baterai perangkat scanner mobile.
                    </div>
                </div>
            </div>

            {/* 2. PREFERENSI SUARA & NOTIFIKASI GUDANG */}
            <div className="bg-white p-6 md:p-8 rounded-[2.5rem] shadow-sm border border-slate-200">
                <div className="flex items-center gap-3 mb-6">
                    <div className="p-2.5 bg-red-600/10 text-red-600 rounded-xl">
                        <Volume2 size={22} />
                    </div>
                    <div>
                        <h2 className="text-sm md:text-base font-black text-slate-900 uppercase tracking-tight">
                            Peringatan Audio & Notifikasi
                        </h2>
                        <p className="text-[10px] text-slate-400 font-bold uppercase tracking-wider mt-0.5">
                            Pengaturan sinyal suara peringatan saat stok kosong, kritis, atau scan berhasil
                        </p>
                    </div>
                </div>

                <div className="space-y-4">
                    <div className="flex items-center justify-between p-4 rounded-2xl bg-slate-50 border border-slate-100">
                        <div className="flex items-center gap-3">
                            <div className={`p-2 rounded-xl ${audioAlertEnabled ? 'bg-emerald-500 text-white' : 'bg-slate-300 text-slate-600'}`}>
                                {audioAlertEnabled ? <Volume2 size={18} /> : <VolumeX size={18} />}
                            </div>
                            <div>
                                <span className="text-xs font-black text-slate-900 uppercase block">
                                    Efek Suara Peringatan (Audio Alert)
                                </span>
                                <span className="text-[10px] text-slate-500 font-medium block">
                                    Memutar bunyi peringatan saat ada notifikasi stok habis, stok kritis, atau mutasi baru.
                                </span>
                            </div>
                        </div>

                        <div className="flex items-center gap-3">
                            {onTestAudio && audioAlertEnabled && (
                                <button
                                    onClick={onTestAudio}
                                    className="px-3 py-1.5 bg-slate-200 hover:bg-slate-300 text-slate-700 rounded-xl text-[9px] font-black uppercase tracking-wider transition-all"
                                >
                                    Uji Suara
                                </button>
                            )}
                            {onToggleAudioAlert && (
                                <button
                                    onClick={() => onToggleAudioAlert(!audioAlertEnabled)}
                                    className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors focus:outline-none ${audioAlertEnabled ? 'bg-emerald-600' : 'bg-slate-300'
                                        }`}
                                >
                                    <span
                                        className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${audioAlertEnabled ? 'translate-x-6' : 'translate-x-1'
                                            }`}
                                    />
                                </button>
                            )}
                        </div>
                    </div>
                </div>
            </div>

            {/* 3. PROFIL PENGGUNA & HAK AKSES */}
            <div className="bg-white p-6 md:p-8 rounded-[2.5rem] shadow-sm border border-slate-200">
                <div className="flex items-center gap-3 mb-6">
                    <div className="p-2.5 bg-purple-600/10 text-purple-600 rounded-xl">
                        <UserIcon size={22} />
                    </div>
                    <div>
                        <h2 className="text-sm md:text-base font-black text-slate-900 uppercase tracking-tight">
                            Profil & Hak Akses Pengguna
                        </h2>
                        <p className="text-[10px] text-slate-400 font-bold uppercase tracking-wider mt-0.5">
                            Identitas sesi saat ini dan batasan modul sistem
                        </p>
                    </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div className="p-4 rounded-2xl bg-slate-50 border border-slate-100 flex items-center gap-3">
                        <div className="w-10 h-10 rounded-xl bg-slate-900 text-white flex items-center justify-center font-black uppercase text-sm">
                            {currentUser.username.slice(0, 2).toUpperCase()}
                        </div>
                        <div>
                            <span className="text-[8px] font-bold text-slate-400 uppercase tracking-wider block">Username</span>
                            <span className="text-xs font-black text-slate-900 uppercase">{currentUser.username}</span>
                        </div>
                    </div>

                    <div className="p-4 rounded-2xl bg-slate-50 border border-slate-100 flex items-center gap-3">
                        <div className="p-2.5 rounded-xl bg-red-50 text-red-600 border border-red-100">
                            <ShieldCheck size={20} />
                        </div>
                        <div>
                            <span className="text-[8px] font-bold text-slate-400 uppercase tracking-wider block">Peran / Hak Akses</span>
                            <span className="text-xs font-black text-red-600 uppercase">{currentUser.role}</span>
                        </div>
                    </div>
                </div>

                {/* Status Akses Projection Stock */}
                <div className="mt-4 p-4 rounded-2xl bg-slate-50 border border-slate-100 flex items-center justify-between">
                    <div>
                        <span className="text-xs font-black text-slate-800 uppercase block">
                            Akses Modul Proyeksi Stok (PPIC)
                        </span>
                        <span className="text-[9px] text-slate-500 font-medium">
                            {hasPpicAccess
                                ? 'Akun Anda memiliki hak akses penuh ke modul Projection Stock & Perencanaan PR.'
                                : 'Akses terbatas khusus untuk AdminPPIC. Akun Admin biasa tidak dapat melihat modul ini.'}
                        </span>
                    </div>
                    <span className={`text-[9px] font-black uppercase px-2.5 py-1 rounded-full ${hasPpicAccess ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-200 text-slate-600'
                        }`}>
                        {hasPpicAccess ? 'Diizinkan' : 'Dibatasi'}
                    </span>
                </div>

                {/* Plant Aktif */}
                <div className="mt-3 p-4 rounded-2xl bg-slate-50 border border-slate-100 flex items-center justify-between">
                    <div className="flex items-center gap-2.5">
                        <Building2 size={18} className={activePlant === 'BDG' ? 'text-blue-600' : 'text-red-600'} />
                        <div>
                            <span className="text-xs font-black text-slate-800 uppercase block">Plant Aktif Saat Ini</span>
                            <span className="text-[9px] text-slate-500 font-medium">
                                Seluruh data operasional pada sesi ini terisolasi ke {activePlantInfo?.label || '-'}.
                            </span>
                        </div>
                    </div>
                    <span className={`text-[9px] font-black uppercase px-2.5 py-1 rounded-full ${activePlant === 'BDG' ? 'bg-blue-100 text-blue-800' : 'bg-red-100 text-red-800'}`}>
                        {activePlantInfo?.label || '-'}
                    </span>
                </div>
            </div>

            {/* 3B. MANAJEMEN AKSES PLANT USER (KHUSUS SUPERADMIN) */}
            {isSuperAdmin && (
                <div className="bg-white p-6 md:p-8 rounded-[2.5rem] shadow-sm border border-slate-200">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-6">
                        <div className="flex items-center gap-3">
                            <div className="p-2.5 bg-red-600/10 text-red-600 rounded-xl">
                                <Users size={22} />
                            </div>
                            <div>
                                <h2 className="text-sm md:text-base font-black text-slate-900 uppercase tracking-tight">
                                    Manajemen Akses Plant User
                                </h2>
                                <p className="text-[10px] text-slate-400 font-bold uppercase tracking-wider mt-0.5">
                                    Khusus SuperAdmin • Atur akses Purwakarta (PWK) dan Bandung (BDG) per akun
                                </p>
                            </div>
                        </div>

                        <button
                            type="button"
                            onClick={loadManagedUsers}
                            disabled={loadingUsers}
                            className="px-3.5 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-[9px] font-black uppercase tracking-wider flex items-center gap-1.5 self-start sm:self-auto"
                        >
                            <RefreshCw size={13} className={loadingUsers ? 'animate-spin' : ''} />
                            Muat Ulang
                        </button>
                    </div>

                    <div className="relative mb-4">
                        <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" size={15} />
                        <input
                            type="text"
                            placeholder="Cari username atau role..."
                            value={userSearch}
                            onChange={(e) => setUserSearch(e.target.value)}
                            className="w-full pl-10 pr-4 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold outline-none focus:border-red-500"
                        />
                    </div>

                    {accessNotice && (
                        <div className={`mb-4 p-3 rounded-xl border text-[10px] font-bold flex items-center gap-2 ${
                            accessNotice.type === 'success'
                                ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                                : 'bg-red-50 border-red-200 text-red-700'
                        }`}>
                            {accessNotice.type === 'success' ? <CheckCircle2 size={14} /> : <AlertCircle size={14} />}
                            <span>{accessNotice.text}</span>
                        </div>
                    )}

                    {loadingUsers ? (
                        <div className="py-10 flex items-center justify-center gap-2 text-slate-400 text-[10px] font-black uppercase tracking-widest">
                            <RefreshCw size={16} className="animate-spin" />
                            Memuat daftar user...
                        </div>
                    ) : (
                        <div className="space-y-2.5 max-h-[420px] overflow-y-auto pr-1">
                            {filteredManagedUsers.map((u) => {
                                const key = String(u.id);
                                const draft = draftAccess[key] || [];
                                const isDirty =
                                    VALID_PLANT_CODES.some(code => draft.includes(code) !== u.plants.includes(code));
                                const isSaving = savingUserId === key;

                                return (
                                    <div
                                        key={key}
                                        className="p-4 rounded-2xl bg-slate-50 border border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                                    >
                                        <div className="min-w-0">
                                            <div className="flex items-center gap-2">
                                                <span className="text-xs font-black text-slate-900 uppercase truncate">
                                                    {u.username}
                                                </span>
                                                <span className="text-[8px] font-black uppercase px-2 py-0.5 rounded-full bg-slate-200 text-slate-700">
                                                    {u.role}
                                                </span>
                                            </div>
                                            <span className="text-[9px] font-bold text-slate-400 block mt-0.5">
                                                Akses saat ini:{' '}
                                                {u.plants.length > 0
                                                    ? u.plants.map(p => PLANTS[p].name).join(', ')
                                                    : 'Belum ada akses'}
                                            </span>
                                        </div>

                                        <div className="flex flex-wrap items-center gap-3 shrink-0">
                                            {VALID_PLANT_CODES.map((code) => {
                                                const checked = draft.includes(code);
                                                return (
                                                    <label
                                                        key={code}
                                                        className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-xl border cursor-pointer text-[10px] font-black uppercase select-none transition-all ${
                                                            checked
                                                                ? (code === 'BDG'
                                                                    ? 'bg-blue-50 border-blue-300 text-blue-800'
                                                                    : 'bg-red-50 border-red-300 text-red-800')
                                                                : 'bg-white border-slate-200 text-slate-500'
                                                        }`}
                                                    >
                                                        <input
                                                            type="checkbox"
                                                            checked={checked}
                                                            onChange={() => toggleUserPlant(u.id, code)}
                                                            className="accent-slate-900 w-3.5 h-3.5"
                                                        />
                                                        <span>{PLANTS[code].name}</span>
                                                    </label>
                                                );
                                            })}

                                            <button
                                                type="button"
                                                disabled={!isDirty || isSaving}
                                                onClick={() => handleSaveUserPlantAccess(u)}
                                                className="px-3.5 py-1.5 bg-slate-900 hover:bg-slate-800 disabled:opacity-40 text-white rounded-xl text-[9px] font-black uppercase tracking-wider flex items-center gap-1.5 transition-all"
                                            >
                                                {isSaving ? <RefreshCw size={12} className="animate-spin" /> : <Save size={12} />}
                                                Simpan
                                            </button>
                                        </div>
                                    </div>
                                );
                            })}
                            {filteredManagedUsers.length === 0 && (
                                <div className="py-8 text-center text-xs font-bold text-slate-400">
                                    Tidak ada user yang cocok.
                                </div>
                            )}
                        </div>
                    )}
                </div>
            )}

            {/* 4. PENYIMPANAN LOKAL & SINKRONISASI */}
            <div className="bg-white p-6 md:p-8 rounded-[2.5rem] shadow-sm border border-slate-200">
                <div className="flex items-center gap-3 mb-6">
                    <div className="p-2.5 bg-emerald-600/10 text-emerald-600 rounded-xl">
                        <HardDrive size={22} />
                    </div>
                    <div>
                        <h2 className="text-sm md:text-base font-black text-slate-900 uppercase tracking-tight">
                            Penyimpanan Lokal & Data Offline
                        </h2>
                        <p className="text-[10px] text-slate-400 font-bold uppercase tracking-wider mt-0.5">
                            Manajemen cache browser dan sinkronisasi real-time
                        </p>
                    </div>
                </div>

                <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-4 p-4 rounded-2xl bg-slate-50 border border-slate-100">
                    <div className="flex items-center gap-3">
                        <div className="p-2 bg-slate-200 text-slate-600 rounded-xl">
                            <Database size={18} />
                        </div>
                        <div>
                            <span className="text-xs font-black text-slate-900 uppercase block">
                                Cache Rencana PR & Tampilan
                            </span>
                            <span className="text-[10px] text-slate-500 font-medium block">
                                Reset data sementara tersimpan pada peramban ini jika tampilan terasa lambat.
                            </span>
                        </div>
                    </div>

                    <button
                        onClick={handleClearCache}
                        disabled={clearingCache}
                        className="px-4 py-2.5 bg-slate-900 hover:bg-slate-800 text-white rounded-xl text-[10px] font-black uppercase tracking-wider transition-all flex items-center justify-center gap-2 self-start sm:self-auto shrink-0"
                    >
                        <RefreshCw size={14} className={clearingCache ? 'animate-spin' : ''} />
                        {clearingCache ? 'Membersihkan...' : 'Bersihkan Cache'}
                    </button>
                </div>

                {clearedNotice && (
                    <div className="mt-3 p-3 bg-emerald-50 text-emerald-800 text-[10px] font-bold rounded-xl border border-emerald-200 flex items-center gap-2 animate-in fade-in">
                        <CheckCircle2 size={14} className="text-emerald-600" />
                        Cache browser berhasil dibersihkan. Pengaturan tampilan tetap tersimpan.
                    </div>
                )}
            </div>
        </div>
    );
};

export default Settings;
