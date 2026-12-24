import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { User, Product, StockItem, LogEntry, ItemStatus, PlantCode } from './types.ts';
import { db, supabase } from './services/database.ts';
import {
  PLANTS,
  SHARED_TABLES,
  SHARED_CATALOG_TABLES,
  getLastSelectedPlantKey,
  getPlantStorageKeys,
  getPlantTables,
  getRealtimeChannelName,
  isValidPlantCode,
} from './services/plantConfig.ts';
import { PlantProvider } from './contexts/PlantContext.tsx';
import Login from './components/Login.tsx';
import PlantSelectorModal from './components/PlantSelectorModal.tsx';
import Transactions from './components/Transactions.tsx';
import Inventory from './components/Inventory.tsx';
import History from './components/History.tsx';
import About from './components/About.tsx';
import LabelGenerator from './components/LabelGenerator.tsx';
import Dashboard from './components/Dashboard.tsx';
import SimpleInventoryModule from './components/SimpleInventoryModule.tsx';
import OnlineUsers from './components/OnlineUsers.tsx';
import SettingsComponent, { ThemeMode } from './components/Settings.tsx';
import UserAccessManager from './components/UserAccessManager.tsx';
import {
  ArrowLeftRight,
  Package,
  History as HistoryIcon,
  Info,
  LogOut,
  RefreshCw,
  Tag,
  LayoutDashboard,
  Settings,
  Sliders,
  Moon,
  Sun,
  Briefcase,
  AlertOctagon,
  AlertTriangle,
  ArrowDownCircle,
  X,
  Building2,
  ChevronDown,
  Check,
  ShieldCheck
} from 'lucide-react';

const SESSION_KEY = 'dwh_bsi_session';
const SESSION_TIMEOUT = 4 * 60 * 60 * 1000;

interface StockNotification {
  id: string;
  productName: string;
  productId: string;
  type: 'EMPTY' | 'CRITICAL' | 'INBOUND' | 'EXPIRED' | 'EXPIRING_SOON';
  message: string;
  timestamp: number;
}

const getInitialTabForRole = (role: User['role'], plant?: PlantCode | null): string => {
  if (role === 'UserMT') return plant === 'BDG' ? 'about' : 'mt';
  if (role === 'UserGA' || role === 'UserHRGA') return plant === 'BDG' ? 'about' : 'hrga';
  return 'dashboard';
};

export const App: React.FC = () => {
  const [currentUser, setCurrentUser] = useState<User | null>(() => {
    try {
      const savedSession = localStorage.getItem(SESSION_KEY);
      if (savedSession) {
        const { user, timestamp } = JSON.parse(savedSession);
        const now = Date.now();
        if (now - timestamp < SESSION_TIMEOUT && user?.username) {
          return user;
        }
        localStorage.removeItem(SESSION_KEY);
      }
    } catch (e) {
      console.error("Failed to load session", e);
    }
    return null;
  });

  // Multi-Plant state (never auto-fallback to PWK)
  const [allowedPlants, setAllowedPlants] = useState<PlantCode[]>([]);
  const [activePlant, setActivePlant] = useState<PlantCode | null>(null);
  const [isVerifyingAccess, setIsVerifyingAccess] = useState<boolean>(() => {
    try {
      const savedSession = localStorage.getItem(SESSION_KEY);
      if (savedSession) {
        const { user, timestamp } = JSON.parse(savedSession);
        return Date.now() - timestamp < SESSION_TIMEOUT && !!user?.username;
      }
    } catch { }
    return false;
  });
  const [plantAccessError, setPlantAccessError] = useState<string | null>(null);
  const [isSwitchingPlant, setIsSwitchingPlant] = useState(false);
  const [showPlantDropdown, setShowPlantDropdown] = useState(false);
  const plantDropdownRef = useRef<HTMLDivElement>(null);

  // Guard to ignore stale async responses after plant switch or logout
  const requestEpochRef = useRef(0);
  const sessionInitializedRef = useRef(false);

  // Manajemen Tema (Light / Dark / System) — shared across plants
  const [theme, setTheme] = useState<ThemeMode>(() => {
    try {
      return (localStorage.getItem('bsi_dwh_theme') as ThemeMode) || 'light';
    } catch {
      return 'light';
    }
  });

  // Preferensi Audio Alert — shared across plants
  const [audioAlertEnabled, setAudioAlertEnabled] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem('bsi_dwh_audio_alert');
      return saved !== null ? saved === 'true' : true;
    } catch {
      return true;
    }
  });

  const [activeTab, setActiveTab] = useState('dashboard');
  const [products, setProducts] = useState<Product[]>([]);
  const [stock, setStock] = useState<StockItem[]>([]);
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [notifications, setNotifications] = useState<StockNotification[]>([]);

  const prevStocksRef = useRef<Record<string, number>>({});

  // Close plant dropdown when clicking outside
  useEffect(() => {
    if (!showPlantDropdown) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (plantDropdownRef.current && !plantDropdownRef.current.contains(e.target as Node)) {
        setShowPlantDropdown(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [showPlantDropdown]);

  // Clear all operational UI state strictly
  const clearOperationalState = useCallback(() => {
    setProducts([]);
    setStock([]);
    setLogs([]);
    setNotifications([]);
    prevStocksRef.current = {};
  }, []);

  // Fungsi Notifikasi Native HP (System Banner)
  const sendSystemNotification = (title: string, body: string) => {
    if (!("Notification" in window)) return;

    if (Notification.permission === "granted") {
      try {
        if ('serviceWorker' in navigator) {
          navigator.serviceWorker.ready.then(registration => {
            registration.showNotification(title, {
              body: body,
              icon: '/logo2.png',
              badge: '/logo2.png',
              vibrate: [200, 100, 200],
              tag: 'dwh-bsi-system-alert'
            } as any);
          }).catch(() => {
            new Notification(title, { body, icon: '/logo2.png' });
          });
        } else {
          new Notification(title, { body, icon: '/logo2.png' });
        }
      } catch (e) {
        console.error("Native Notification failed", e);
      }
    }
  };

  const handleToggleAudioAlert = (enabled: boolean) => {
    setAudioAlertEnabled(enabled);
    try {
      localStorage.setItem('bsi_dwh_audio_alert', String(enabled));
    } catch (e) { }
  };

  const handleThemeChange = (newTheme: ThemeMode) => {
    setTheme(newTheme);
    try {
      localStorage.setItem('bsi_dwh_theme', newTheme);
      const isDark = newTheme === 'dark' || (newTheme === 'system' && window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
      if (isDark) {
        document.documentElement.classList.add('dark');
        document.documentElement.style.colorScheme = 'dark';
      } else {
        document.documentElement.classList.remove('dark');
        document.documentElement.style.colorScheme = 'light';
      }
    } catch (e) {
      console.error("Failed to apply theme", e);
    }
  };

  // Sinkronisasi tema aktif ke elemen root dokumen
  useEffect(() => {
    const applyCurrentTheme = () => {
      const isDark = theme === 'dark' || (theme === 'system' && window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
      if (isDark) {
        document.documentElement.classList.add('dark');
        document.documentElement.style.colorScheme = 'dark';
      } else {
        document.documentElement.classList.remove('dark');
        document.documentElement.style.colorScheme = 'light';
      }
    };

    applyCurrentTheme();

    if (window.matchMedia) {
      const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
      const handleChange = () => {
        if (theme === 'system') {
          applyCurrentTheme();
        }
      };
      mediaQuery.addEventListener('change', handleChange);
      return () => mediaQuery.removeEventListener('change', handleChange);
    }
  }, [theme]);

  const playAlertSound = (type: string) => {
    if (!audioAlertEnabled) return;
    try {
      const AudioContext = (window as any).AudioContext || (window as any).webkitAudioContext;
      if (!AudioContext) return;
      const ctx = new AudioContext();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.connect(gain);
      gain.connect(ctx.destination);

      if (type === 'EMPTY' || type === 'EXPIRED') {
        osc.frequency.setValueAtTime(440, ctx.currentTime);
        gain.gain.setValueAtTime(0.1, ctx.currentTime);
        osc.start();
        osc.stop(ctx.currentTime + 0.3);
      } else {
        osc.frequency.setValueAtTime(880, ctx.currentTime);
        gain.gain.setValueAtTime(0.05, ctx.currentTime);
        osc.start();
        osc.stop(ctx.currentTime + 0.1);
      }
    } catch (e) { }
  };

  const handleTestAudio = () => {
    playAlertSound('CRITICAL');
  };

  // Re-verify plant access strictly on page reload / restored session
  useEffect(() => {
    if (!currentUser || sessionInitializedRef.current) return;
    sessionInitializedRef.current = true;

    const verifyRestoredSession = async () => {
      if (currentUser.id === undefined || currentUser.id === null) {
        // Sesi lama sebelum multi-plant (tidak memiliki user id): wajib login ulang
        localStorage.removeItem(SESSION_KEY);
        db.clearActiveContext();
        setCurrentUser(null);
        setAllowedPlants([]);
        setActivePlant(null);
        setIsVerifyingAccess(false);
        return;
      }

      setIsVerifyingAccess(true);
      setPlantAccessError(null);
      try {
        const res = await db.getUserPlantAccess(currentUser.id);
        if (res.missingTable || res.error) {
          setAllowedPlants([]);
          setActivePlant(null);
          db.clearActiveContext();
          setPlantAccessError(res.error || 'Gagal memverifikasi hak akses plant.');
          return;
        }
        if (res.plants.length === 0) {
          setAllowedPlants([]);
          setActivePlant(null);
          db.clearActiveContext();
          setPlantAccessError(
            'Akun Anda belum memiliki akses plant. Silakan hubungi SuperAdmin untuk mengaktifkan akses Purwakarta atau Bandung.'
          );
          return;
        }

        setAllowedPlants(res.plants);
        if (res.plants.length === 1) {
          const single = res.plants[0];
          db.setActiveContext(currentUser.id, currentUser.role, res.plants, single);
          try {
            localStorage.setItem(getLastSelectedPlantKey(currentUser.id), single);
          } catch { }
          setActivePlant(single);
          setActiveTab(getInitialTabForRole(currentUser.role, single));
        } else {
          // Restore last selected plant per user only if still permitted
          let savedPlant: string | null = null;
          try {
            savedPlant = localStorage.getItem(getLastSelectedPlantKey(currentUser.id));
          } catch { }
          if (isValidPlantCode(savedPlant) && res.plants.includes(savedPlant)) {
            db.setActiveContext(currentUser.id, currentUser.role, res.plants, savedPlant);
            setActivePlant(savedPlant);
            setActiveTab(getInitialTabForRole(currentUser.role, savedPlant));
          } else {
            db.setActiveContext(currentUser.id, currentUser.role, res.plants, null);
            setActivePlant(null);
          }
        }
      } finally {
        setIsVerifyingAccess(false);
      }
    };

    verifyRestoredSession();
  }, [currentUser]);

  // Strict epoch-guarded data loader pinned to explicit plant
  const loadAllData = useCallback(
    async (silent = false, forceFresh = false, explicitPlant?: PlantCode) => {
      const targetPlant = explicitPlant || activePlant;
      if (!currentUser || !targetPlant) return;

      const epoch = requestEpochRef.current;
      const userStorageId = currentUser.id ?? currentUser.username;

      if (!silent) {
        const cached = db.getCachedProducts(targetPlant);
        if (cached.length === 0) setIsLoading(true);
      }

      try {
        const [p, s, l] = await Promise.all([
          db.getProducts(forceFresh, targetPlant),
          db.getAllStock(forceFresh, targetPlant),
          db.getAllLogs(forceFresh, targetPlant)
        ]);

        // Discard stale response if user switched plant or logged out mid-flight
        if (epoch !== requestEpochRef.current) return;

        const now = new Date();
        const todayDateStr = now.toISOString().split('T')[0];

        // LOGIKA LAPORAN PAGI JAM 08:00 (isolated per plant & user)
        const currentHour = now.getHours();
        const morningKey = getPlantStorageKeys(targetPlant, userStorageId).lastMorningReport;
        const lastMorningReport = localStorage.getItem(morningKey);

        if (currentHour >= 8 && lastMorningReport !== todayDateStr && p.length > 0) {
          const empty = p.filter(prod => prod.isActive !== false && (prod.stockToday || 0) <= 0).length;
          const critical = p.filter(prod => prod.isActive !== false && (prod.safetyStock || 0) > 0 && (prod.stockToday || 0) <= (prod.safetyStock || 0) && (prod.stockToday || 0) > 0).length;

          const oneMonthLater = new Date();
          oneMonthLater.setMonth(now.getMonth() + 1);

          const expired = s.filter(item => {
            if (item.quantity <= 0 || !item.expiryDate || item.expiryDate === '-' || item.expiryDate === 'NOEXP') return false;
            const prod = p.find(master => master.id === item.productId);
            return prod && prod.isActive !== false && new Date(item.expiryDate) <= now;
          }).length;

          const soon = s.filter(item => {
            if (item.quantity <= 0 || !item.expiryDate || item.expiryDate === '-' || item.expiryDate === 'NOEXP') return false;
            const prod = p.find(master => master.id === item.productId);
            const exp = new Date(item.expiryDate);
            return prod && prod.isActive !== false && exp > now && exp <= oneMonthLater;
          }).length;

          if (empty > 0 || critical > 0 || expired > 0 || soon > 0) {
            const plantLabel = PLANTS[targetPlant].label;
            const reportBody = `[${plantLabel}] Update 08:00 - ${empty} Habis, ${critical} Kritis, ${expired} Expired, ${soon} Segera Expired.`;
            sendSystemNotification(`Laporan Inventaris Pagi (${plantLabel})`, reportBody);
            playAlertSound('CRITICAL');

            setNotifications(prev => [{
              id: `MORNING-${targetPlant}-${Date.now()}`,
              productName: `RINGKASAN HARIAN (08:00) - ${plantLabel.toUpperCase()}`,
              productId: targetPlant,
              type: 'CRITICAL',
              message: reportBody,
              timestamp: Date.now()
            } as StockNotification, ...prev].slice(0, 5));
          }
          localStorage.setItem(morningKey, todayDateStr);
        }

        // Notifikasi Perubahan Stok Real-time
        if (silent && p.length > 0) {
          const newNotifs: StockNotification[] = [];
          p.forEach(prod => {
            const prevVal = prevStocksRef.current[prod.id];
            const newVal = prod.stockToday || 0;
            const safety = prod.safetyStock || 0;

            if (prevVal !== undefined) {
              if (prevVal > 0 && newVal <= 0) {
                newNotifs.push({
                  id: `EMPTY-${targetPlant}-${prod.id}-${Date.now()}`,
                  productName: prod.name,
                  productId: prod.id,
                  type: 'EMPTY',
                  message: `STOK HABIS (0) - ${PLANTS[targetPlant].name.toUpperCase()}`,
                  timestamp: Date.now()
                });
                sendSystemNotification(`CRITICAL: STOK HABIS (${PLANTS[targetPlant].name})`, `${prod.name} telah habis.`);
                playAlertSound('EMPTY');
              } else if (prevVal > safety && newVal <= safety && newVal > 0) {
                newNotifs.push({
                  id: `CRIT-${targetPlant}-${prod.id}-${Date.now()}`,
                  productName: prod.name,
                  productId: prod.id,
                  type: 'CRITICAL',
                  message: `STOK KRITIS (<${safety}) - ${PLANTS[targetPlant].name.toUpperCase()}`,
                  timestamp: Date.now()
                });
                sendSystemNotification(`WARNING: STOK KRITIS (${PLANTS[targetPlant].name})`, `${prod.name} di bawah safety stock.`);
                playAlertSound('CRITICAL');
              }
            }
            prevStocksRef.current[prod.id] = newVal;
          });

          if (newNotifs.length > 0) {
            setNotifications(prev => [...newNotifs, ...prev].slice(0, 5));
          }
        } else {
          p.forEach(prod => {
            prevStocksRef.current[prod.id] = prod.stockToday || 0;
          });
        }

        setProducts(p);
        setStock(s);
        setLogs(l);
      } catch (error) {
        if (epoch !== requestEpochRef.current) return;
        console.error("Failed to load data:", error);
      } finally {
        if (epoch === requestEpochRef.current) {
          setIsLoading(false);
          setIsSwitchingPlant(false);
        }
      }
    },
    [activePlant, currentUser]
  );

  // Realtime subscription & background sync strictly scoped to verified activePlant
  useEffect(() => {
    if (!currentUser || !activePlant) return;

    const currentPlant = activePlant;
    const tables = getPlantTables(currentPlant);
    const epoch = requestEpochRef.current;

    if ("Notification" in window && Notification.permission === "default") {
      Notification.requestPermission();
    }

    // Hydrate cached data for target plant immediately, then sync fresh
    const cachedP = db.getCachedProducts(currentPlant);
    const cachedS = db.getCachedStock(currentPlant);
    const cachedL = db.getCachedLogs(currentPlant);
    if (cachedP.length > 0) {
      setProducts(cachedP);
      setStock(cachedS);
      setLogs(cachedL);
      cachedP.forEach(prod => {
        prevStocksRef.current[prod.id] = prod.stockToday || 0;
      });
    }

    // Flush offline queue tagged for this plant once context is verified
    db.flushOfflineQueue().catch(() => { });
    loadAllData(cachedP.length > 0, false, currentPlant);

    let refreshTimeout: ReturnType<typeof setTimeout> | null = null;
    const scheduleDebouncedRefresh = () => {
      if (refreshTimeout) clearTimeout(refreshTimeout);
      refreshTimeout = setTimeout(() => {
        if (epoch === requestEpochRef.current && document.visibilityState === 'visible') {
          loadAllData(true, false, currentPlant);
        }
      }, 1500);
    };

    const channel = supabase
      .channel(getRealtimeChannelName(currentPlant, 'core'))
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: tables.products },
        () => {
          if (epoch !== requestEpochRef.current) return;
          db.invalidateProductsCache(currentPlant);
          scheduleDebouncedRefresh();
        }
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: tables.stockItems },
        () => {
          if (epoch !== requestEpochRef.current) return;
          db.invalidateStockCache(currentPlant);
          scheduleDebouncedRefresh();
        }
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: tables.logs },
        (payload) => {
          if (epoch !== requestEpochRef.current) return;
          if (payload.eventType === 'DELETE' || payload.eventType === 'UPDATE') {
            db.invalidateLogsCache(currentPlant);
          }
          scheduleDebouncedRefresh();
        }
      );

    // Fitur MT & HRGA hanya aktif untuk Purwakarta (PWK), tidak digunakan di Bandung (BDG)
    if (currentPlant !== 'BDG') {
      channel
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: tables.simpleTransactions },
          () => {
            if (epoch !== requestEpochRef.current) return;
            db.invalidateSimpleTxCache(undefined, currentPlant);
          }
        )
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: tables.simpleMasterItems },
          () => {
            if (epoch !== requestEpochRef.current) return;
            db.invalidateSimpleTxCache(undefined, currentPlant);
          }
        );
    }

    // Saat berada di plant non-PWK (BDG), dengarkan HANYA perubahan katalog bersama
    // (products) agar penambahan/rename master ikut tersinkron realtime.
    // Jangan pernah mendengarkan stock_items atau logs milik PWK!
    if (currentPlant !== 'PWK') {
      channel.on(
        'postgres_changes',
        { event: '*', schema: 'public', table: SHARED_CATALOG_TABLES.products },
        () => {
          if (epoch !== requestEpochRef.current) return;
          db.invalidateProductsCache(currentPlant);
          db.invalidateStockCache(currentPlant);
          db.invalidateLogsCache(currentPlant);
          scheduleDebouncedRefresh();
        }
      );
    }

    channel.subscribe();

    // Interval fallback efisien: 180 detik (3 menit)
    const syncInterval = setInterval(() => {
      if (epoch === requestEpochRef.current && document.visibilityState === 'visible') {
        loadAllData(true, false, currentPlant);
      }
    }, 180000);

    let lastFocusSync = Date.now();
    const handleVisibilityOrFocus = () => {
      if (document.visibilityState === 'visible' && epoch === requestEpochRef.current) {
        const now = Date.now();
        if (now - lastFocusSync > 60000) {
          lastFocusSync = now;
          scheduleDebouncedRefresh();
        }
      }
    };

    window.addEventListener('focus', handleVisibilityOrFocus);
    document.addEventListener('visibilitychange', handleVisibilityOrFocus);

    return () => {
      supabase.removeChannel(channel);
      clearInterval(syncInterval);
      if (refreshTimeout) clearTimeout(refreshTimeout);
      window.removeEventListener('focus', handleVisibilityOrFocus);
      document.removeEventListener('visibilitychange', handleVisibilityOrFocus);
    };
  }, [currentUser, activePlant, loadAllData]);

  // Listen for live revocation/changes on shared user_plant_access table for current user
  useEffect(() => {
    if (!currentUser?.id) return;
    const uid = currentUser.id;
    const accessChannel = supabase
      .channel(`dwh-access-watch-${uid}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: SHARED_TABLES.userPlantAccess },
        async (payload) => {
          const changedUserId = (payload.new as any)?.user_id ?? (payload.old as any)?.user_id;
          if (changedUserId !== undefined && String(changedUserId) !== String(uid)) return;

          const res = await db.getUserPlantAccess(uid);
          if (res.missingTable || res.error) return;

          setAllowedPlants(res.plants);
          if (res.plants.length === 0) {
            requestEpochRef.current += 1;
            clearOperationalState();
            db.clearActiveContext();
            setActivePlant(null);
            setPlantAccessError('Akses plant akun Anda telah dinonaktifkan oleh SuperAdmin.');
            return;
          }

          if (activePlant && !res.plants.includes(activePlant)) {
            requestEpochRef.current += 1;
            clearOperationalState();
            if (res.plants.length === 1) {
              const nextPlant = res.plants[0];
              db.setActiveContext(uid, currentUser.role, res.plants, nextPlant);
              setActivePlant(nextPlant);
            } else {
              db.setActiveContext(uid, currentUser.role, res.plants, null);
              setActivePlant(null);
            }
          } else if (activePlant) {
            db.setActiveContext(uid, currentUser.role, res.plants, activePlant);
          }
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(accessChannel);
    };
  }, [currentUser, activePlant, clearOperationalState]);

  const handleLoginSuccess = (user: User, userAllowedPlants: PlantCode[]) => {
    requestEpochRef.current += 1;
    sessionInitializedRef.current = true;
    clearOperationalState();
    setPlantAccessError(null);

    const sessionData = { user, timestamp: Date.now() };
    localStorage.setItem(SESSION_KEY, JSON.stringify(sessionData));
    setCurrentUser(user);
    setAllowedPlants(userAllowedPlants);
    setActiveTab(getInitialTabForRole(user.role, userAllowedPlants.length === 1 ? userAllowedPlants[0] : null));

    if (userAllowedPlants.length === 1) {
      const single = userAllowedPlants[0];
      db.setActiveContext(user.id ?? user.username, user.role, userAllowedPlants, single);
      try {
        localStorage.setItem(getLastSelectedPlantKey(user.id ?? user.username), single);
      } catch { }
      setActivePlant(single);
      setIsLoading(true);
    } else if (userAllowedPlants.length > 1) {
      // Prompt plant selection modal after login (before fetching any operational data)
      db.setActiveContext(user.id ?? user.username, user.role, userAllowedPlants, null);
      setActivePlant(null);
    } else {
      db.clearActiveContext();
      setActivePlant(null);
      setPlantAccessError('Akun Anda belum memiliki akses plant.');
    }
  };

  const handleSelectInitialPlant = async (plant: PlantCode) => {
    if (!currentUser || !allowedPlants.includes(plant)) return;
    setIsSwitchingPlant(true);
    setPlantAccessError(null);
    try {
      const res = await db.getUserPlantAccess(currentUser.id ?? currentUser.username);
      if (res.missingTable || res.error || !res.plants.includes(plant)) {
        setPlantAccessError(res.error || `Anda tidak memiliki akses ke ${PLANTS[plant].label}.`);
        setAllowedPlants(res.plants);
        setIsSwitchingPlant(false);
        return;
      }

      requestEpochRef.current += 1;
      clearOperationalState();
      setAllowedPlants(res.plants);
      db.setActiveContext(currentUser.id ?? currentUser.username, currentUser.role, res.plants, plant);
      try {
        localStorage.setItem(getLastSelectedPlantKey(currentUser.id ?? currentUser.username), plant);
      } catch { }
      setIsLoading(true);
      setActiveTab(getInitialTabForRole(currentUser.role, plant));
      setActivePlant(plant);
    } catch (err: any) {
      setPlantAccessError(err?.message || 'Gagal membuka plant.');
      setIsSwitchingPlant(false);
    }
  };

  const handleSwitchPlant = useCallback(async (target: PlantCode) => {
    if (!currentUser || target === activePlant) return;
    setShowPlantDropdown(false);
    setIsSwitchingPlant(true);

    try {
      // Validate access against database before switching
      const res = await db.getUserPlantAccess(currentUser.id ?? currentUser.username);
      if (res.missingTable || res.error || !res.plants.includes(target)) {
        alert(res.error || `Akses ke ${PLANTS[target].label} tidak diizinkan.`);
        setAllowedPlants(res.plants);
        if (res.plants.length === 0) {
          requestEpochRef.current += 1;
          clearOperationalState();
          db.clearActiveContext();
          setActivePlant(null);
          setPlantAccessError('Akun Anda belum memiliki akses plant.');
        }
        setIsSwitchingPlant(false);
        return;
      }

      // Cancel/ignore previous in-flight requests and clear old state
      requestEpochRef.current += 1;
      clearOperationalState();
      setAllowedPlants(res.plants);
      db.setActiveContext(currentUser.id ?? currentUser.username, currentUser.role, res.plants, target);
      try {
        localStorage.setItem(getLastSelectedPlantKey(currentUser.id ?? currentUser.username), target);
      } catch { }
      setIsLoading(true);
      setActiveTab(prev =>
        target === 'BDG' && (prev === 'mt' || prev === 'hrga')
          ? getInitialTabForRole(currentUser.role, target)
          : prev
      );
      setActivePlant(target);
    } catch (err: any) {
      alert(`Gagal berpindah plant: ${err?.message || 'Koneksi database terganggu'}`);
      setIsSwitchingPlant(false);
    }
  }, [currentUser, activePlant, clearOperationalState]);

  const handleLogout = (skipConfirm = false) => {
    if (!skipConfirm && !window.confirm("Keluar dari sistem?")) return;
    requestEpochRef.current += 1;
    sessionInitializedRef.current = false;
    localStorage.removeItem(SESSION_KEY);
    db.clearActiveContext();
    clearOperationalState();
    setCurrentUser(null);
    setAllowedPlants([]);
    setActivePlant(null);
    setPlantAccessError(null);
    setShowPlantDropdown(false);
    setActiveTab('dashboard');
  };

  const handleOwnPlantAccessUpdated = useCallback((updatedPlants: PlantCode[]) => {
    if (!currentUser) return;
    setAllowedPlants(updatedPlants);
    if (updatedPlants.length === 0) {
      requestEpochRef.current += 1;
      clearOperationalState();
      db.clearActiveContext();
      setActivePlant(null);
      setPlantAccessError('Akun Anda belum memiliki akses plant.');
      return;
    }
    if (activePlant && !updatedPlants.includes(activePlant)) {
      requestEpochRef.current += 1;
      clearOperationalState();
      const next = updatedPlants.length === 1 ? updatedPlants[0] : null;
      db.setActiveContext(currentUser.id ?? currentUser.username, currentUser.role, updatedPlants, next);
      setActivePlant(next);
    } else {
      db.setActiveContext(currentUser.id ?? currentUser.username, currentUser.role, updatedPlants, activePlant);
    }
  }, [currentUser, activePlant, clearOperationalState]);

  const removeNotification = (id: string) => {
    setNotifications(prev => prev.filter(n => n.id !== id));
  };

  const handleRegisterStock = async (items: StockItem[]) => {
    if (!activePlant) return;
    const opPlant = activePlant;
    try {
      await db.addStockItems(items, true, opPlant);
      await loadAllData(true, false, opPlant);
    } catch (error: any) {
      console.error("Gagal registrasi:", error);
      alert(`Gagal registrasi: ${error?.message || 'Koneksi database terganggu'}`);
    }
  };

  const handleInbound = async (items: StockItem[], note: string, isMigration: boolean = false) => {
    if (!currentUser || !activePlant) {
      alert("Sesi login atau plant aktif tidak valid. Silakan login kembali.");
      return;
    }
    if (!items || items.length === 0) return;
    const opPlant = activePlant;
    try {
      const logEntries: LogEntry[] = items.map(item => ({
        id: `LOG-IN-${Date.now()}-${Math.random().toString(36).substr(2, 6)}`,
        type: 'IN',
        stockItemId: item.uniqueId,
        productName: item.productName,
        timestamp: Date.now(),
        note: isMigration ? `Migrasi: ${note || 'Penerimaan'}` : (item.note || note || 'Penerimaan Barang'),
        quantityChange: item.quantity,
        user: currentUser.username
      }));

      await db.addStockItems(items.map(i => ({ ...i, status: ItemStatus.IN_STOCK, note: i.note || note })), true, opPlant);
      await db.addLogEntries(logEntries, true, opPlant);
      await loadAllData(true, false, opPlant);
    } catch (error: any) {
      console.error("Gagal inbound:", error);
      alert(`Gagal inbound: ${error?.message || 'Koneksi terganggu'}`);
      throw error;
    }
  };

  const handleOutbound = async (requests: { item: StockItem, qtyToTake: number, recipient: string, note: string }[]) => {
    if (!currentUser || !activePlant) {
      alert("Sesi login atau plant aktif tidak valid. Silakan login kembali.");
      return;
    }
    if (!requests || requests.length === 0) return;
    const opPlant = activePlant;

    const exceededReq = requests.find(req => !req.qtyToTake || req.qtyToTake <= 0 || req.qtyToTake > req.item.quantity);
    if (exceededReq) {
      const msg = `DILARANG! Pengeluaran ${exceededReq.item.productName} (${exceededReq.qtyToTake}) melebihi stok tersedia (${exceededReq.item.quantity}). Stok tidak boleh minus!`;
      throw new Error(msg);
    }

    try {
      const logEntries: LogEntry[] = requests.map(req => ({
        id: `LOG-OUT-${Date.now()}-${Math.random().toString(36).substr(2, 6)}`,
        type: 'OUT',
        stockItemId: req.item.uniqueId,
        productName: req.item.productName,
        timestamp: Date.now(),
        recipient: req.recipient,
        note: req.note || 'Pengeluaran Barang',
        quantityChange: -req.qtyToTake,
        user: currentUser.username
      }));
      for (const req of requests) {
        const newQty = req.item.quantity - req.qtyToTake;
        const updatedItem: StockItem = {
          ...req.item,
          quantity: newQty,
          status: newQty <= 0 ? ItemStatus.OUTBOUND : ItemStatus.IN_STOCK
        };
        await db.updateStockItem(updatedItem, true, opPlant);
      }
      await db.addLogEntries(logEntries, true, opPlant);
      await loadAllData(true, false, opPlant);
    } catch (error: any) {
      console.error("Gagal outbound:", error);
      alert(`Gagal outbound: ${error?.message || 'Koneksi terganggu'}`);
      throw error;
    }
  };

  const handleAdjustment = async (item: StockItem, newQty: number, note: string) => {
    if (!currentUser || !activePlant) {
      alert("Sesi login atau plant aktif tidak valid. Silakan login kembali.");
      return;
    }
    const opPlant = activePlant;
    try {
      const diff = newQty - item.quantity;
      if (diff === 0) return;
      const logEntry: LogEntry = {
        id: `LOG-ADJ-${Date.now()}-${Math.random().toString(36).substr(2, 6)}`,
        type: 'ADJUST',
        stockItemId: item.uniqueId,
        productName: item.productName,
        timestamp: Date.now(),
        note: note || 'Audit Stok',
        quantityChange: diff,
        user: currentUser.username
      };
      const updatedItem: StockItem = {
        ...item,
        quantity: newQty,
        status: newQty <= 0 ? ItemStatus.OUTBOUND : ItemStatus.IN_STOCK
      };
      await db.updateStockItem(updatedItem, false, opPlant);
      await db.addLogEntries([logEntry], false, opPlant);
      await loadAllData(true, true, opPlant);
    } catch (error: any) {
      console.error("Gagal adjustment:", error);
      alert(`Gagal penyesuaian stok: ${error?.message || 'Koneksi terganggu'}`);
      throw error;
    }
  };

  const handleBulkAdjust = async (adjustments: { item: StockItem, newQty: number, note: string }[]) => {
    if (!currentUser || !activePlant) {
      alert("Sesi login atau plant aktif tidak valid. Silakan login kembali.");
      return;
    }
    if (!adjustments || adjustments.length === 0) return;
    const opPlant = activePlant;

    const logEntries: LogEntry[] = [];
    for (const adj of adjustments) {
      const diff = adj.newQty - (Number(adj.item.quantity) || 0);
      if (diff === 0) continue;

      const updatedItem: StockItem = {
        ...adj.item,
        quantity: adj.newQty,
        status: adj.newQty <= 0 ? ItemStatus.OUTBOUND : ItemStatus.IN_STOCK
      };
      await db.updateStockItem(updatedItem, false, opPlant);

      logEntries.push({
        id: `LOG-ADJ-${Date.now()}-${Math.random().toString(36).substr(2, 6)}`,
        type: 'ADJUST',
        stockItemId: adj.item.uniqueId,
        productName: adj.item.productName,
        timestamp: Date.now(),
        note: adj.note || 'Audit Stok',
        quantityChange: diff,
        user: currentUser.username
      });
    }

    if (logEntries.length > 0) {
      await db.addLogEntries(logEntries, false, opPlant);
    }
    await loadAllData(true, true, opPlant);
  };

  const navItems = useMemo(() => {
    if (!currentUser) return [];
    const items = [];
    const isFullAccess = currentUser.role === 'SuperAdmin' || currentUser.role === 'Admin' || currentUser.role === 'AdminPPIC' || currentUser.role === 'User' || currentUser.username.toLowerCase() === 'adminppic';
    const isViewer = currentUser.role === 'Viewer';

    if (isFullAccess || isViewer) {
      items.push({ id: 'dashboard', label: 'Beranda', icon: <LayoutDashboard size={16} /> });
      items.push({ id: 'inventory', label: 'Inventaris', icon: <Package size={16} /> });
    }
    if (isFullAccess) {
      items.push({ id: 'sticker', label: 'Stiker', icon: <Tag size={16} /> });
      items.push({ id: 'transactions', label: 'Transaksi', icon: <ArrowLeftRight size={16} /> });
    }
    if (isFullAccess || isViewer) {
      items.push({ id: 'history', label: 'Laporan', icon: <HistoryIcon size={16} /> });
    }
    if (activePlant !== 'BDG' && (isFullAccess || currentUser.role === 'UserMT')) {
      items.push({ id: 'mt', label: 'MT', icon: <Settings size={16} /> });
    }
    if (activePlant !== 'BDG' && (isFullAccess || currentUser.role === 'UserGA' || currentUser.role === 'UserHRGA')) {
      items.push({ id: 'hrga', label: 'HRGA', icon: <Briefcase size={16} /> });
    }
    if (currentUser.role === 'SuperAdmin') {
      items.push({ id: 'access', label: 'Akses User', icon: <ShieldCheck size={16} /> });
    }
    items.push({ id: 'about', label: 'Tentang', icon: <Info size={16} /> });
    return items;
  }, [currentUser, activePlant]);

  // 1. Not logged in
  if (!currentUser) {
    return <Login onLoginSuccess={handleLoginSuccess} />;
  }

  // 2. Verifying plant access on session reload (block operational fetches)
  if (isVerifyingAccess) {
    return (
      <div className="min-h-screen bg-slate-950 flex flex-col items-center justify-center gap-4 text-white">
        <RefreshCw className="animate-spin text-red-500" size={32} />
        <span className="text-[10px] font-black uppercase tracking-widest text-slate-300">
          Memverifikasi hak akses plant...
        </span>
      </div>
    );
  }

  // 3. No plant access or missing table error
  if (allowedPlants.length === 0) {
    return (
      <div className="min-h-screen bg-slate-950 flex items-center justify-center p-6">
        <div className="max-w-md w-full bg-white/5 backdrop-blur-xl border border-white/10 p-8 rounded-[2.5rem] text-center shadow-2xl">
          <div className="w-16 h-16 bg-red-500/20 text-red-400 rounded-2xl flex items-center justify-center mx-auto mb-5 border border-red-500/30">
            <AlertOctagon size={32} />
          </div>
          <h2 className="text-xl font-black text-white uppercase tracking-tight">Akses Plant Ditolak</h2>
          <p className="text-xs font-bold text-slate-300 mt-3 leading-relaxed">
            {plantAccessError || 'Akun Anda belum memiliki akses plant. Silakan hubungi SuperAdmin.'}
          </p>
          <button
            type="button"
            onClick={() => handleLogout(true)}
            className="mt-6 w-full py-4 bg-red-600 hover:bg-red-700 text-white rounded-2xl font-black uppercase tracking-widest text-xs flex items-center justify-center gap-2 transition-all"
          >
            <LogOut size={16} />
            Kembali ke Login
          </button>
        </div>
      </div>
    );
  }

  // 4. Multi-plant user must choose active plant before entering app
  if (!activePlant) {
    return (
      <PlantSelectorModal
        user={currentUser}
        allowedPlants={allowedPlants}
        onSelectPlant={handleSelectInitialPlant}
        onLogout={() => handleLogout(true)}
        isLoading={isSwitchingPlant}
        error={plantAccessError}
      />
    );
  }

  const activePlantInfo = PLANTS[activePlant];
  const canSwitchPlant = allowedPlants.length > 1;
  const isBandung = activePlant === 'BDG';

  return (
    <PlantProvider
      activePlant={activePlant}
      allowedPlants={allowedPlants}
      isSwitchingPlant={isSwitchingPlant}
      onSwitchPlant={handleSwitchPlant}
    >
      <div className="min-h-screen bg-slate-50 flex flex-col">
        {/* Switching Plant Loading Overlay */}
        {isSwitchingPlant && (
          <div className="fixed inset-0 z-[9998] bg-slate-950/70 backdrop-blur-sm flex flex-col items-center justify-center gap-3">
            <RefreshCw className="animate-spin text-white" size={32} />
            <span className="text-[11px] font-black text-white uppercase tracking-widest">
              Berpindah ke {activePlantInfo.label}...
            </span>
          </div>
        )}

        {/* Toast Overlay untuk Notifikasi di dalam Aplikasi */}
        <div className="fixed top-20 right-4 left-4 md:left-auto md:w-96 z-[9999] pointer-events-none flex flex-col gap-3">
          {notifications.map((notif) => (
            <div key={notif.id} className={`pointer-events-auto p-4 rounded-2xl shadow-2xl flex items-start gap-4 animate-in slide-in-from-right-10 duration-300 border ${notif.type === 'EMPTY' || notif.type === 'EXPIRED' ? 'bg-red-600 text-white border-red-500' :
              notif.type === 'CRITICAL' || notif.type === 'EXPIRING_SOON' ? 'bg-amber-500 text-white border-amber-400' :
                'bg-emerald-600 text-white border-emerald-500'
              }`}>
              <div className="bg-white/20 p-2 rounded-xl shrink-0">
                {notif.type === 'EMPTY' || notif.type === 'EXPIRED' ? <AlertOctagon size={24} /> :
                  notif.type === 'CRITICAL' || notif.type === 'EXPIRING_SOON' ? <AlertTriangle size={24} /> :
                    <ArrowDownCircle size={24} />}
              </div>
              <div className="flex-1 min-w-0">
                <h4 className="text-[10px] font-black uppercase tracking-widest leading-none opacity-80">{notif.message}</h4>
                <p className="text-[12px] font-black uppercase mt-1 leading-tight truncate">{notif.productName}</p>
                <p className="text-[9px] font-mono opacity-70 mt-1 uppercase">ID: {notif.productId}</p>
              </div>
              <button onClick={() => removeNotification(notif.id)} className="p-1 hover:bg-black/10 rounded-lg transition-colors">
                <X size={18} />
              </button>
            </div>
          ))}
        </div>

        <header className="bg-white border-b border-slate-200 sticky top-0 z-[100] shadow-sm">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex justify-between items-center gap-2">
            <div className="flex items-center gap-2 sm:gap-3 min-w-0">
              <div className="flex items-center shrink-0">
                <img
                  src="logo2.png"
                  alt="Logo"
                  className="h-9 sm:h-10 w-auto object-contain"
                  onError={(e) => {
                    (e.target as HTMLImageElement).style.display = 'none';
                  }}
                />
              </div>
              <div className="flex flex-col ml-0.5 min-w-0">
                <span className="font-black uppercase tracking-tighter text-slate-900 leading-none text-[11px] md:text-sm truncate">Dry Warehouse System</span>
                {/* Active Plant Indicator / Switcher Dropdown */}
                <div className="relative mt-1" ref={plantDropdownRef}>
                  {canSwitchPlant ? (
                    <button
                      type="button"
                      onClick={() => setShowPlantDropdown(prev => !prev)}
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-lg border text-[9px] font-black uppercase tracking-wider transition-all ${
                        isBandung
                          ? 'bg-blue-50 text-blue-700 border-blue-200 hover:bg-blue-100'
                          : 'bg-red-50 text-red-700 border-red-200 hover:bg-red-100'
                      }`}
                    >
                      <Building2 size={10} />
                      <span>{activePlantInfo.label}</span>
                      <ChevronDown size={10} />
                    </button>
                  ) : (
                    <span
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-lg border text-[9px] font-black uppercase tracking-wider ${
                        isBandung
                          ? 'bg-blue-50 text-blue-700 border-blue-200'
                          : 'bg-red-50 text-red-700 border-red-200'
                      }`}
                    >
                      <Building2 size={10} />
                      <span>{activePlantInfo.label}</span>
                    </span>
                  )}

                  {canSwitchPlant && showPlantDropdown && (
                    <div className="absolute left-0 mt-1.5 w-52 bg-white border border-slate-200 rounded-2xl shadow-2xl z-[250] overflow-hidden animate-in fade-in slide-in-from-top-1 duration-150">
                      <div className="px-3 py-2 bg-slate-50 border-b border-slate-100 text-[8px] font-black uppercase tracking-widest text-slate-400">
                        Pindah Lokasi Plant
                      </div>
                      <div className="p-1.5 space-y-1">
                        {allowedPlants.map(code => {
                          const pInfo = PLANTS[code];
                          const selected = code === activePlant;
                          return (
                            <button
                              key={code}
                              type="button"
                              onClick={() => handleSwitchPlant(code)}
                              className={`w-full flex items-center justify-between px-3 py-2 rounded-xl text-left transition-all ${
                                selected
                                  ? (code === 'BDG' ? 'bg-blue-50 text-blue-700' : 'bg-red-50 text-red-700')
                                  : 'hover:bg-slate-50 text-slate-700'
                              }`}
                            >
                              <div className="flex flex-col">
                                <span className="text-[10px] font-black uppercase">{pInfo.label}</span>
                                <span className="text-[8px] font-mono text-slate-400">{code}</span>
                              </div>
                              {selected && <Check size={14} />}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </div>

            <div className="flex items-center gap-1.5 md:gap-3 shrink-0">
              <OnlineUsers currentUser={currentUser} />

              {/* Tombol Cepat Mode Gelap / Terang (Dark / Light) */}
              <button
                onClick={() => handleThemeChange(theme === 'dark' ? 'light' : 'dark')}
                title={theme === 'dark' ? 'Beralih ke Mode Terang' : 'Beralih ke Mode Gelap (Gudang Minim Cahaya)'}
                className={`p-2 rounded-xl border transition-all flex items-center justify-center ${theme === 'dark'
                  ? 'bg-slate-800 text-amber-400 border-slate-700 hover:bg-slate-700 shadow-sm'
                  : 'bg-slate-100 text-slate-600 border-slate-200 hover:text-red-600 hover:bg-slate-200'
                  }`}
              >
                {theme === 'dark' ? <Sun size={18} /> : <Moon size={18} />}
              </button>

              {/* Tombol Menu Pengaturan */}
              <button
                onClick={() => setActiveTab('settings')}
                title="Menu Pengaturan"
                className={`p-2 rounded-xl transition-all border ${activeTab === 'settings'
                  ? 'bg-red-50 text-red-600 border-red-200'
                  : 'text-slate-400 border-transparent hover:text-slate-700 hover:bg-slate-100'
                  }`}
              >
                <Sliders size={18} />
              </button>

              <div className="hidden md:flex flex-col text-right">
                <span className="text-[11px] font-black text-slate-900 uppercase leading-none">{currentUser.username}</span>
                <span className="text-[9px] font-black text-red-500 uppercase tracking-widest mt-0.5">{currentUser.role}</span>
              </div>
              <button onClick={() => handleLogout(false)} className="p-2 text-slate-400 hover:text-red-600 rounded-xl transition-all" title="Keluar">
                <LogOut size={20} />
              </button>
            </div>
          </div>
          <nav className="max-w-7xl mx-auto px-4 overflow-x-auto no-scrollbar hidden md:block border-t border-slate-50">
            <div className="flex gap-4">
              {navItems.map(item => (
                <button key={item.id} onClick={() => setActiveTab(item.id)} className={`flex items-center gap-2 px-4 py-3 border-b-2 font-black text-[10px] uppercase tracking-widest transition-all ${activeTab === item.id ? 'border-red-600 text-red-600' : 'border-transparent text-slate-400 hover:text-slate-600'}`}>{item.icon}{item.label}</button>
              ))}
            </div>
          </nav>
        </header>

        <main className="flex-1 max-w-7xl mx-auto w-full p-4 md:p-6 pb-24 md:pb-6 overflow-y-auto">
          {isLoading ? (
            <div className="flex flex-col items-center justify-center h-[50vh] gap-4">
              <RefreshCw className="animate-spin text-red-600" size={32} />
              <span className="text-[9px] font-black text-slate-400 uppercase tracking-widest">
                SINKRONISASI DATABASE {activePlantInfo.label.toUpperCase()}...
              </span>
            </div>
          ) : (
            <div key={activePlant} className="animate-in fade-in slide-in-from-bottom-2 duration-500">
              {activeTab === 'dashboard' && <Dashboard products={products} stock={stock} logs={logs} currentUser={currentUser} onRefresh={() => loadAllData(true, true, activePlant)} />}
              {activeTab === 'inventory' && <Inventory products={products} inventory={stock} logs={logs} currentUser={currentUser} onAdjust={handleAdjustment} onBulkAdjust={handleBulkAdjust} onRefresh={() => loadAllData(true, true, activePlant)} />}
              {activeTab === 'sticker' && <LabelGenerator products={products} stock={stock} onAddStock={handleRegisterStock} />}
              {activeTab === 'transactions' && <Transactions products={products} stock={stock} onInbound={handleInbound} onOutbound={handleOutbound} onRefresh={() => loadAllData(true, true, activePlant)} />}
              {activeTab === 'history' && <History logs={logs} products={products} stock={stock} currentUser={currentUser} onRefresh={() => loadAllData(true, true, activePlant)} onAdjust={handleAdjustment} />}
              {activeTab === 'mt' && activePlant !== 'BDG' && <SimpleInventoryModule module="MT" currentUser={currentUser} />}
              {activeTab === 'hrga' && activePlant !== 'BDG' && <SimpleInventoryModule module="GA" currentUser={currentUser} />}
              {activeTab === 'access' && currentUser.role === 'SuperAdmin' && (
                <UserAccessManager
                  currentUser={currentUser}
                  onOwnPlantAccessUpdated={handleOwnPlantAccessUpdated}
                />
              )}
              {activeTab === 'about' && <About />}
              {activeTab === 'settings' && (
                <SettingsComponent
                  currentUser={currentUser}
                  theme={theme}
                  onThemeChange={handleThemeChange}
                  audioAlertEnabled={audioAlertEnabled}
                  onToggleAudioAlert={handleToggleAudioAlert}
                  onTestAudio={handleTestAudio}
                  onOwnPlantAccessUpdated={handleOwnPlantAccessUpdated}
                />
              )}
            </div>
          )}
        </main>

        <nav className="md:hidden fixed bottom-0 left-0 right-0 bg-white border-t border-slate-200 px-1 py-1 flex items-center overflow-x-auto no-scrollbar gap-0.5 z-[100] shadow-[0_-4px_10px_rgba(0,0,0,0.05)]">
          {navItems.map(item => (
            <button key={item.id} onClick={() => setActiveTab(item.id)} className={`flex-1 min-w-[56px] flex flex-col items-center gap-1 p-2 rounded-xl transition-all shrink-0 ${activeTab === item.id ? 'text-red-600' : 'text-slate-400'}`}>
              {item.icon}
              <span className="text-[7px] font-black uppercase tracking-tighter text-center whitespace-nowrap">{item.label}</span>
            </button>
          ))}
        </nav>
      </div>
    </PlantProvider>
  );
};