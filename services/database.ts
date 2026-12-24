import { createClient } from '@supabase/supabase-js';
import {
  StockItem,
  LogEntry,
  Product,
  User,
  ItemStatus,
  OpnameRequest,
  SimpleItem,
  SimpleTransaction,
  PlantCode,
  ManagedUser,
} from '../types.ts';
import { idbStorage } from './indexedDb.ts';
import {
  getPlantTables,
  getPlantStorageKeys,
  isValidPlantCode,
  assertValidPlantCode,
  SHARED_TABLES,
  SHARED_CATALOG_TABLES,
  PLANT_RPCS,
  VALID_PLANT_CODES,
} from './plantConfig.ts';

const SUPABASE_URL =
  (typeof import.meta !== 'undefined' && (import.meta as any).env?.VITE_SUPABASE_URL) ||
  'https://gkivokddqirabsqexdap.supabase.co';
const SUPABASE_ANON_KEY =
  (typeof import.meta !== 'undefined' && (import.meta as any).env?.VITE_SUPABASE_ANON_KEY) ||
  'sb_publishable_UMe4xlyFFKTvKJairJCLEQ_mVnPw59Z';

export const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

const PROJECT_ID = SUPABASE_URL.split('//')[1]?.split('.')[0] || 'default';

// Legacy cache keys (migrated safely to PWK only, never to BDG)
const LEGACY_CACHE_KEYS = {
  PRODUCTS: `bsi_dwh_cache_products_${PROJECT_ID}`,
  STOCK: `bsi_dwh_cache_stock_${PROJECT_ID}`,
  LOGS: `bsi_dwh_cache_logs_${PROJECT_ID}`,
  OFFLINE_QUEUE: `bsi_dwh_offline_queue_${PROJECT_ID}`,
  MIGRATED_FLAG: `bsi_dwh_legacy_migrated_to_pwk_${PROJECT_ID}`,
};

function safeGetStorage<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function safeSetStorage(key: string, val: any): void {
  try {
    localStorage.setItem(key, JSON.stringify(val));
  } catch { }
}

function safeRemoveStorage(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch { }
}

// --- OFFLINE RESILIENCE QUEUE (PER PLANT + PER USER) ---
export interface OfflineTask {
  id: string;
  plantCode: PlantCode;
  userId: string;
  type: 'STOCK_ITEMS' | 'LOGS' | 'SIMPLE_TX' | 'UPDATE_STOCK_ITEM' | 'PRODUCT_BALANCE';
  payload: any;
  timestamp: number;
}

// --- ISOLATED IN-MEMORY CACHE PER (PLANT, USER) ---
interface PlantMemoryState {
  plant: PlantCode;
  userId: string;
  products: Product[];
  lastProductsFetch: number;
  productsCacheDirty: boolean;
  productsFullySynced: boolean;

  stock: StockItem[];
  lastStockFetch: number;
  stockCacheDirty: boolean;
  stockFullySynced: boolean;

  logs: LogEntry[];
  lastLogsFetch: number;
  logsCacheDirty: boolean;
  logsFullySynced: boolean;

  simpleItemsCache: Record<string, { data: SimpleItem[]; timestamp: number }>;
  simpleTxCache: Record<string, { data: SimpleTransaction[]; timestamp: number }>;

  cachedOpname: OpnameRequest[] | null;
  lastOpnameFetch: number;

  offlineQueue: OfflineTask[];
  hydrated: boolean;
  hydrationPromise: Promise<void> | null;
}

interface ActiveContext {
  plant: PlantCode | null;
  userId: string | null;
  allowedPlants: PlantCode[];
  role: User['role'] | null;
}

const activeContext: ActiveContext = {
  plant: null,
  userId: null,
  allowedPlants: [],
  role: null,
};

const plantStates = new Map<string, PlantMemoryState>();

function makeStateKey(plant: PlantCode, userId: string): string {
  return `${plant}::${String(userId).trim().toLowerCase()}`;
}

function getOrCreatePlantState(plant: PlantCode, userId: string): PlantMemoryState {
  const validPlant = assertValidPlantCode(plant);
  const cleanUserId = String(userId || 'anon').trim();
  const key = makeStateKey(validPlant, cleanUserId);
  const existing = plantStates.get(key);
  if (existing) return existing;

  const storageKeys = getPlantStorageKeys(validPlant, cleanUserId);
  const initialProducts = safeGetStorage<Product[]>(storageKeys.products, []);
  const initialStock = safeGetStorage<StockItem[]>(storageKeys.stock, []);
  const initialLogs = safeGetStorage<LogEntry[]>(storageKeys.logs, []);
  const initialQueue = safeGetStorage<OfflineTask[]>(storageKeys.offlineQueue, []);

  const state: PlantMemoryState = {
    plant: validPlant,
    userId: cleanUserId,
    products: Array.isArray(initialProducts) ? initialProducts : [],
    lastProductsFetch: 0,
    productsCacheDirty: !Array.isArray(initialProducts) || initialProducts.length === 0,
    productsFullySynced: false,

    stock: Array.isArray(initialStock) ? initialStock : [],
    lastStockFetch: 0,
    stockCacheDirty: !Array.isArray(initialStock) || initialStock.length === 0,
    stockFullySynced: false,

    logs: Array.isArray(initialLogs) ? initialLogs : [],
    lastLogsFetch: 0,
    logsCacheDirty: !Array.isArray(initialLogs) || initialLogs.length === 0,
    logsFullySynced: false,

    simpleItemsCache: {},
    simpleTxCache: {},

    cachedOpname: null,
    lastOpnameFetch: 0,

    offlineQueue: Array.isArray(initialQueue) ? initialQueue : [],
    hydrated: false,
    hydrationPromise: null,
  };

  plantStates.set(key, state);
  return state;
}

interface ResolvedOpContext {
  plant: PlantCode;
  userId: string;
  tables: ReturnType<typeof getPlantTables>;
  storageKeys: ReturnType<typeof getPlantStorageKeys>;
  state: PlantMemoryState;
}

function resolveOpContext(explicitPlant?: PlantCode, explicitUserId?: string): ResolvedOpContext {
  const targetPlant = explicitPlant !== undefined ? explicitPlant : activeContext.plant;
  const validPlant = assertValidPlantCode(targetPlant);
  const targetUserId = explicitUserId || activeContext.userId;
  if (!targetUserId) {
    throw new Error('Sesi pengguna belum aktif. Silakan login kembali.');
  }
  if (
    activeContext.allowedPlants.length > 0 &&
    !activeContext.allowedPlants.includes(validPlant)
  ) {
    throw new Error(`Anda tidak memiliki akses ke plant ${validPlant}.`);
  }
  return {
    plant: validPlant,
    userId: targetUserId,
    tables: getPlantTables(validPlant),
    storageKeys: getPlantStorageKeys(validPlant, targetUserId),
    state: getOrCreatePlantState(validPlant, targetUserId),
  };
}

function savePlantOfflineQueue(ctx: ResolvedOpContext, queue: OfflineTask[]): void {
  ctx.state.offlineQueue = queue;
  try {
    localStorage.setItem(ctx.storageKeys.offlineQueue, JSON.stringify(queue));
  } catch (e) {
    console.warn('localStorage quota reached, persisted offline queue to IndexedDB only', e);
  }
  idbStorage.set(ctx.storageKeys.offlineQueue, queue).catch(() => { });
}

function enqueueOffline(
  ctx: ResolvedOpContext,
  type: OfflineTask['type'],
  payload: any
): void {
  const task: OfflineTask = {
    id: `queue-${ctx.plant}-${Date.now()}-${Math.random().toString(36).substr(2, 6)}`,
    plantCode: ctx.plant,
    userId: ctx.userId,
    type,
    payload,
    timestamp: Date.now(),
  };
  const updated = [...ctx.state.offlineQueue, task];
  savePlantOfflineQueue(ctx, updated);
  console.info(`[DWH Offline Queue][${ctx.plant}] Disimpan ke antrean offline: ${type}`);
}

async function ensureStateHydrated(ctx: ResolvedOpContext): Promise<void> {
  if (ctx.state.hydrated) return;
  if (!ctx.state.hydrationPromise) {
    ctx.state.hydrationPromise = (async () => {
      try {
        let [p, s, l, q] = await Promise.all([
          idbStorage.get<Product[]>(ctx.storageKeys.products, ctx.state.products),
          idbStorage.get<StockItem[]>(ctx.storageKeys.stock, ctx.state.stock),
          idbStorage.get<LogEntry[]>(ctx.storageKeys.logs, ctx.state.logs),
          idbStorage.get<OfflineTask[]>(ctx.storageKeys.offlineQueue, ctx.state.offlineQueue),
        ]);

        // Safe one-time migration of legacy single-plant cache into PWK ONLY (never BDG)
        if (
          ctx.plant === 'PWK' &&
          (!Array.isArray(p) || p.length === 0) &&
          (!Array.isArray(s) || s.length === 0) &&
          (!Array.isArray(l) || l.length === 0) &&
          !safeGetStorage<boolean>(LEGACY_CACHE_KEYS.MIGRATED_FLAG, false)
        ) {
          const [legacyP, legacyS, legacyL, legacyQ] = await Promise.all([
            idbStorage.get<Product[]>(LEGACY_CACHE_KEYS.PRODUCTS, []),
            idbStorage.get<StockItem[]>(LEGACY_CACHE_KEYS.STOCK, []),
            idbStorage.get<LogEntry[]>(LEGACY_CACHE_KEYS.LOGS, []),
            idbStorage.get<any[]>(LEGACY_CACHE_KEYS.OFFLINE_QUEUE, []),
          ]);

          if (Array.isArray(legacyP) && legacyP.length > 0) {
            p = legacyP;
            await idbStorage.set(ctx.storageKeys.products, legacyP);
            safeSetStorage(ctx.storageKeys.products, legacyP.slice(0, 500));
          }
          if (Array.isArray(legacyS) && legacyS.length > 0) {
            s = legacyS;
            await idbStorage.set(ctx.storageKeys.stock, legacyS);
            safeSetStorage(ctx.storageKeys.stock, legacyS.slice(0, 500));
          }
          if (Array.isArray(legacyL) && legacyL.length > 0) {
            l = legacyL;
            await idbStorage.set(ctx.storageKeys.logs, legacyL);
            safeSetStorage(ctx.storageKeys.logs, legacyL.slice(0, 500));
          }
          if (Array.isArray(legacyQ) && legacyQ.length > 0) {
            const migratedTasks: OfflineTask[] = legacyQ.map((t: any) => ({
              id: t.id || `migrated-${Date.now()}-${Math.random().toString(36).substr(2, 5)}`,
              plantCode: 'PWK',
              userId: ctx.userId,
              type: t.type,
              payload: t.payload,
              timestamp: t.timestamp || Date.now(),
            }));
            const currentIds = new Set((Array.isArray(q) ? q : []).map(item => item.id));
            q = [...(Array.isArray(q) ? q : []), ...migratedTasks.filter(m => !currentIds.has(m.id))];
            await idbStorage.set(ctx.storageKeys.offlineQueue, q);
            safeSetStorage(ctx.storageKeys.offlineQueue, q);
          }

          if (
            (Array.isArray(legacyP) && legacyP.length > 0) ||
            (Array.isArray(legacyS) && legacyS.length > 0) ||
            (Array.isArray(legacyL) && legacyL.length > 0) ||
            (Array.isArray(legacyQ) && legacyQ.length > 0)
          ) {
            safeSetStorage(LEGACY_CACHE_KEYS.MIGRATED_FLAG, true);
          }
        }

        if (Array.isArray(p) && p.length > 0) {
          ctx.state.products = p;
          ctx.state.productsCacheDirty = false;
        }
        if (Array.isArray(s) && s.length > 0) {
          ctx.state.stock = s;
          ctx.state.stockCacheDirty = false;
        }
        if (Array.isArray(l) && l.length > 0) {
          ctx.state.logs = l;
          ctx.state.logsCacheDirty = false;
        }
        if (Array.isArray(q) && q.length > 0) {
          const currentIds = new Set(ctx.state.offlineQueue.map(item => item.id));
          const mergedQueue = [
            ...ctx.state.offlineQueue,
            ...q.filter(item => !currentIds.has(item.id)),
          ];
          savePlantOfflineQueue(ctx, mergedQueue);
        }
      } catch (err) {
        console.warn(`[DWH][${ctx.plant}] IndexedDB hydration warning:`, err);
      } finally {
        ctx.state.hydrated = true;
      }
    })();
  }
  return ctx.state.hydrationPromise;
}

/**
 * Menjamin eksekusi fungsi database dengan mekanisme auto-retry, exponential backoff,
 * dan per-attempt connection timeout (12 detik).
 */
export async function withRetry<T>(
  fn: () => Promise<T>,
  maxRetries = 3,
  initialDelayMs = 400,
  timeoutMs = 12000
): Promise<T> {
  let lastError: any;
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      let timerId: any;
      const timeoutPromise = new Promise<never>((_, reject) => {
        timerId = setTimeout(
          () => reject(new Error(`Timeout koneksi database (${timeoutMs / 1000}s)`)),
          timeoutMs
        );
      });
      const result = await Promise.race([fn(), timeoutPromise]);
      clearTimeout(timerId);
      return result;
    } catch (err: any) {
      lastError = err;
      console.warn(
        `[DWH Network Retry] Percobaan ${attempt}/${maxRetries} gagal:`,
        err?.message || err
      );
      if (attempt < maxRetries) {
        await new Promise(resolve =>
          setTimeout(resolve, initialDelayMs * Math.pow(1.5, attempt - 1))
        );
      }
    }
  }
  throw lastError;
}

function isMissingRelationOrRpcError(error: any): boolean {
  if (!error) return false;
  const code = String(error.code || '');
  const msg = String(error.message || '').toLowerCase();
  return (
    code === '42P01' ||
    code === 'PGRST205' ||
    code === 'PGRST202' ||
    code === '42883' ||
    msg.includes('does not exist') ||
    msg.includes('could not find the function') ||
    msg.includes('could not find the table')
  );
}

function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, '\\$&');
}

function invalidateAllPlantsCatalogCache(): void {
  plantStates.forEach(st => {
    st.productsCacheDirty = true;
    st.productsFullySynced = false;
    st.lastProductsFetch = 0;
    st.simpleItemsCache = {};
  });
}

function invalidateAllPlantsOperationalCache(
  productId?: string,
  oldName?: string,
  newName?: string
): void {
  const cleanOldUpper = oldName ? oldName.trim().toUpperCase() : '';
  const cleanNew = newName ? newName.trim() : '';

  plantStates.forEach(st => {
    st.productsCacheDirty = true;
    st.productsFullySynced = false;
    st.lastProductsFetch = 0;

    st.stockCacheDirty = true;
    st.stockFullySynced = false;
    st.lastStockFetch = 0;

    st.logsCacheDirty = true;
    st.logsFullySynced = false;
    st.lastLogsFetch = 0;

    st.cachedOpname = null;
    st.lastOpnameFetch = 0;

    if (cleanNew && (productId || cleanOldUpper)) {
      if (st.products.length > 0) {
        st.products = st.products.map(p =>
          (productId && p.id === productId) ||
          (cleanOldUpper && (p.name || '').trim().toUpperCase() === cleanOldUpper)
            ? { ...p, name: cleanNew }
            : p
        );
      }
      if (st.stock.length > 0) {
        st.stock = st.stock.map(s =>
          (productId && s.productId === productId) ||
          (cleanOldUpper && (s.productName || '').trim().toUpperCase() === cleanOldUpper)
            ? { ...s, productName: cleanNew }
            : s
        );
      }
      if (st.logs.length > 0 && cleanOldUpper) {
        st.logs = st.logs.map(l =>
          (l.productName || '').trim().toUpperCase() === cleanOldUpper
            ? { ...l, productName: cleanNew }
            : l
        );
      }
    }
  });
}

async function fetchAllTableRows(
  tableName: string,
  selectColumns: string,
  orderBy: string,
  eqFilter?: { column: string; value: string }
): Promise<any[]> {
  let countQuery = supabase.from(tableName).select('id', { count: 'exact', head: true });
  if (eqFilter) countQuery = countQuery.eq(eqFilter.column, eqFilter.value);
  const { count, error: countErr } = await countQuery;
  if (countErr) throw countErr;

  const total = count || 0;
  const pageSize = 1000;
  const numPages = Math.max(1, Math.ceil(total / pageSize));
  const promises = [];
  for (let i = 0; i < numPages; i++) {
    promises.push(
      withRetry(async () => {
        let q = supabase.from(tableName).select(selectColumns);
        if (eqFilter) q = q.eq(eqFilter.column, eqFilter.value);
        const { data, error } = await q
          .order(orderBy, { ascending: true })
          .range(i * pageSize, (i + 1) * pageSize - 1);
        if (error) throw error;
        return data || [];
      })
    );
  }
  const chunks = await Promise.all(promises);
  return chunks.flat();
}

export const db = {
  // --- CONTEXT MANAGEMENT ---
  setActiveContext: (
    userId: string | number | null,
    role: User['role'] | null,
    allowedPlants: PlantCode[],
    plant: PlantCode | null
  ): void => {
    activeContext.userId = userId !== null && userId !== undefined ? String(userId) : null;
    activeContext.role = role;
    activeContext.allowedPlants = allowedPlants.filter(isValidPlantCode);
    activeContext.plant = plant && activeContext.allowedPlants.includes(plant) ? plant : null;
  },

  clearActiveContext: (): void => {
    activeContext.userId = null;
    activeContext.role = null;
    activeContext.allowedPlants = [];
    activeContext.plant = null;
  },

  getActivePlant: (): PlantCode | null => activeContext.plant,

  getActiveContext: () => ({ ...activeContext }),

  // --- CACHE ACCESSORS (STRICTLY SCOPED TO ACTIVE PLANT + USER) ---
  getCachedProducts: (plant?: PlantCode): Product[] => {
    try {
      const ctx = resolveOpContext(plant);
      return ctx.state.products;
    } catch {
      return [];
    }
  },

  getCachedStock: (plant?: PlantCode): StockItem[] => {
    try {
      const ctx = resolveOpContext(plant);
      return ctx.state.stock;
    } catch {
      return [];
    }
  },

  getCachedLogs: (plant?: PlantCode): LogEntry[] => {
    try {
      const ctx = resolveOpContext(plant);
      return ctx.state.logs;
    } catch {
      return [];
    }
  },

  invalidateProductsCache: (plant?: PlantCode) => {
    try {
      resolveOpContext(plant).state.productsCacheDirty = true;
    } catch { }
  },

  invalidateStockCache: (plant?: PlantCode) => {
    try {
      resolveOpContext(plant).state.stockCacheDirty = true;
    } catch { }
  },

  invalidateLogsCache: (plant?: PlantCode) => {
    try {
      resolveOpContext(plant).state.logsCacheDirty = true;
    } catch { }
  },

  invalidateSimpleTxCache: (mod?: 'MT' | 'GA' | 'HR', plant?: PlantCode) => {
    try {
      const cache = resolveOpContext(plant).state.simpleTxCache;
      if (mod) {
        delete cache[mod];
      } else {
        delete cache['MT'];
        delete cache['GA'];
        delete cache['HR'];
      }
    } catch { }
  },

  invalidateOpnameCache: (plant?: PlantCode) => {
    try {
      const st = resolveOpContext(plant).state;
      st.cachedOpname = null;
      st.lastOpnameFetch = 0;
    } catch { }
  },

  clearPlantCache: async (plant?: PlantCode, userId?: string): Promise<void> => {
    const ctx = resolveOpContext(plant, userId);
    ctx.state.products = [];
    ctx.state.stock = [];
    ctx.state.logs = [];
    ctx.state.simpleItemsCache = {};
    ctx.state.simpleTxCache = {};
    ctx.state.cachedOpname = null;
    ctx.state.lastOpnameFetch = 0;
    ctx.state.productsCacheDirty = true;
    ctx.state.stockCacheDirty = true;
    ctx.state.logsCacheDirty = true;
    ctx.state.productsFullySynced = false;
    ctx.state.stockFullySynced = false;
    ctx.state.logsFullySynced = false;
    ctx.state.lastProductsFetch = 0;
    ctx.state.lastStockFetch = 0;
    ctx.state.lastLogsFetch = 0;

    safeRemoveStorage(ctx.storageKeys.products);
    safeRemoveStorage(ctx.storageKeys.stock);
    safeRemoveStorage(ctx.storageKeys.logs);
    safeRemoveStorage(ctx.storageKeys.prPlan);
    await Promise.all([
      idbStorage.remove(ctx.storageKeys.products),
      idbStorage.remove(ctx.storageKeys.stock),
      idbStorage.remove(ctx.storageKeys.logs),
      idbStorage.remove(`${ctx.storageKeys.simpleItemsPrefix}_MT`),
      idbStorage.remove(`${ctx.storageKeys.simpleItemsPrefix}_GA`),
      idbStorage.remove(`${ctx.storageKeys.simpleItemsPrefix}_HR`),
      idbStorage.remove(`${ctx.storageKeys.simpleTxPrefix}_MT`),
      idbStorage.remove(`${ctx.storageKeys.simpleTxPrefix}_GA`),
      idbStorage.remove(`${ctx.storageKeys.simpleTxPrefix}_HR`),
    ]);
  },

  clearAllCache: (plant?: PlantCode) => {
    if (plant || activeContext.plant) {
      try {
        const ctx = resolveOpContext(plant);
        ctx.state.productsCacheDirty = true;
        ctx.state.stockCacheDirty = true;
        ctx.state.logsCacheDirty = true;
        ctx.state.productsFullySynced = false;
        ctx.state.stockFullySynced = false;
        ctx.state.logsFullySynced = false;
        ctx.state.simpleTxCache = {};
        ctx.state.simpleItemsCache = {};
        ctx.state.cachedOpname = null;
        ctx.state.lastOpnameFetch = 0;
        ctx.state.lastProductsFetch = 0;
        ctx.state.lastStockFetch = 0;
        ctx.state.lastLogsFetch = 0;
      } catch { }
    }
  },

  // --- AUTHENTICATION & SHARED USER / PLANT ACCESS ---
  getUserPlantAccess: async (
    userId: string | number
  ): Promise<{ plants: PlantCode[]; missingTable?: boolean; error?: string }> => {
    try {
      const { data, error } = await supabase
        .from(SHARED_TABLES.userPlantAccess)
        .select('plant_code, is_active')
        .eq('user_id', userId)
        .eq('is_active', true);

      if (error) {
        if (isMissingRelationOrRpcError(error)) {
          return {
            plants: [],
            missingTable: true,
            error:
              'Tabel user_plant_access belum tersedia di database. Jalankan SQL migration 03_create_plant_access.sql terlebih dahulu.',
          };
        }
        throw error;
      }

      const plants = Array.from(
        new Set(
          (data || [])
            .map((row: any) => row.plant_code)
            .filter(isValidPlantCode)
        )
      ) as PlantCode[];

      return { plants };
    } catch (e: any) {
      console.error('getUserPlantAccess error:', e);
      return {
        plants: [],
        error: e?.message || 'Gagal memverifikasi hak akses plant.',
      };
    }
  },

  login: async (
    user: string,
    pass: string
  ): Promise<{
    success: boolean;
    user?: User;
    allowedPlants?: PlantCode[];
    message?: string;
  }> => {
    try {
      const cleanUser = (user || '').trim();
      if (!cleanUser || !pass) {
        return { success: false, message: 'Username atau Password salah.' };
      }

      let authUser: { id: string | number; username: string; role: User['role'] } | null = null;

      // 1. Prioritaskan verifikasi server-side via RPC (setelah migration 04_functions_and_triggers.sql dijalankan)
      const { data: rpcData, error: rpcError } = await supabase.rpc(
        PLANT_RPCS.shared.authenticateUser,
        {
          p_username: cleanUser,
          p_password: pass,
        }
      );

      if (!rpcError) {
        const row = Array.isArray(rpcData) ? rpcData[0] : rpcData;
        if (!row || !row.username) {
          return { success: false, message: 'Username atau Password salah.' };
        }
        authUser = {
          id: row.id ?? row.user_id ?? row.username,
          username: row.username,
          role: row.role as User['role'],
        };
      } else if (isMissingRelationOrRpcError(rpcError)) {
        // Fallback kompatibilitas sementara sebelum RPC migration 04 dijalankan
        const { data, error } = await supabase
          .from(SHARED_TABLES.users)
          .select('id, username, role')
          .eq('username', cleanUser)
          .eq('password', pass)
          .single();

        if (error || !data) {
          return { success: false, message: 'Username atau Password salah.' };
        }
        authUser = {
          id: data.id ?? data.username,
          username: data.username,
          role: data.role as User['role'],
        };
      } else {
        return { success: false, message: 'Username atau Password salah.' };
      }

      // 2. Ambil daftar plant yang diizinkan dari tabel user_plant_access (TANPA fallback otomatis ke PWK)
      const accessRes = await db.getUserPlantAccess(authUser.id);
      if (accessRes.missingTable) {
        return { success: false, message: accessRes.error };
      }
      if (accessRes.error) {
        return { success: false, message: accessRes.error };
      }
      if (accessRes.plants.length === 0) {
        return {
          success: false,
          message:
            'Akun Anda belum memiliki akses plant. Silakan hubungi SuperAdmin untuk mengaktifkan akses Purwakarta atau Bandung.',
        };
      }

      return {
        success: true,
        user: {
          id: authUser.id,
          username: authUser.username,
          role: authUser.role,
          plantAccess: accessRes.plants,
        },
        allowedPlants: accessRes.plants,
      };
    } catch (e: any) {
      console.error('Login error:', e);
      return { success: false, message: 'Koneksi database gagal.' };
    }
  },

  verifyPassword: async (username: string, pass: string): Promise<boolean> => {
    const cleanUsername = (username || '').trim();
    if (!cleanUsername || !pass) return false;

    try {
      const { data: rpcData, error: rpcError } = await supabase.rpc(
        PLANT_RPCS.shared.authenticateUser,
        {
          p_username: cleanUsername,
          p_password: pass,
        }
      );
      if (!rpcError) {
        const row = Array.isArray(rpcData) ? rpcData[0] : rpcData;
        return !!row && !!row.username;
      }
      if (isMissingRelationOrRpcError(rpcError)) {
        const { data, error } = await supabase
          .from(SHARED_TABLES.users)
          .select('id')
          .eq('username', cleanUsername)
          .eq('password', pass)
          .single();
        return !!data && !error;
      }
      return false;
    } catch {
      return false;
    }
  },

  getAllUsersWithPlantAccess: async (): Promise<ManagedUser[]> => {
    if (activeContext.role !== 'SuperAdmin') {
      throw new Error('Hanya SuperAdmin yang dapat mengelola akses plant user.');
    }

    const [{ data: usersData, error: usersErr }, { data: accessData, error: accessErr }] =
      await Promise.all([
        supabase.from(SHARED_TABLES.users).select('id, username, role').order('username', { ascending: true }),
        supabase.from(SHARED_TABLES.userPlantAccess).select('user_id, plant_code, is_active'),
      ]);

    if (usersErr) throw usersErr;
    if (accessErr) throw accessErr;

    const accessMap = new Map<string, Set<PlantCode>>();
    (accessData || []).forEach((row: any) => {
      if (!row.is_active || !isValidPlantCode(row.plant_code)) return;
      const uid = String(row.user_id);
      if (!accessMap.has(uid)) accessMap.set(uid, new Set());
      accessMap.get(uid)!.add(row.plant_code);
    });

    return (usersData || []).map((u: any) => ({
      id: u.id,
      username: u.username,
      role: u.role as User['role'],
      plants: Array.from(accessMap.get(String(u.id)) || []),
    }));
  },

  setUserPlantAccess: async (
    targetUserId: string | number,
    plants: PlantCode[],
    actingUser: User
  ): Promise<void> => {
    if (actingUser.role !== 'SuperAdmin') {
      throw new Error('Hanya SuperAdmin yang berwenang mengubah akses plant.');
    }

    const validPlants = Array.from(new Set(plants.filter(isValidPlantCode)));

    // 1. Prioritaskan RPC aman (server-side validation)
    const { error: rpcError } = await supabase.rpc(PLANT_RPCS.shared.setUserPlantAccess, {
      p_acting_user_id: actingUser.id,
      p_target_user_id: targetUserId,
      p_plant_codes: validPlants,
    });

    if (!rpcError) return;
    if (!isMissingRelationOrRpcError(rpcError)) {
      throw rpcError;
    }

    // 2. Fallback langsung ke tabel user_plant_access jika RPC belum terpasang
    const nowIso = new Date().toISOString();
    const rows = VALID_PLANT_CODES.map(code => ({
      user_id: targetUserId,
      plant_code: code,
      is_active: validPlants.includes(code),
      updated_at: nowIso,
    }));

    const { error } = await supabase
      .from(SHARED_TABLES.userPlantAccess)
      .upsert(rows, { onConflict: 'user_id,plant_code' });
    if (error) throw error;
  },

  createManagedUser: async (
    payload: {
      username: string;
      password: string;
      role: User['role'];
      plants: PlantCode[];
    },
    actingUser: User
  ): Promise<ManagedUser> => {
    if (actingUser.role !== 'SuperAdmin') {
      throw new Error('Hanya SuperAdmin yang berwenang menambah user baru.');
    }

    const cleanUsername = (payload.username || '').trim();
    const password = payload.password || '';
    const validPlants = Array.from(new Set((payload.plants || []).filter(isValidPlantCode)));

    if (!cleanUsername || cleanUsername.length < 3) {
      throw new Error('Username minimal 3 karakter.');
    }
    if (!password || password.length < 4) {
      throw new Error('Password minimal 4 karakter.');
    }

    const { data, error: rpcError } = await supabase.rpc(PLANT_RPCS.shared.createUser, {
      p_acting_user_id: String(actingUser.id ?? ''),
      p_username: cleanUsername,
      p_password: password,
      p_role: payload.role,
      p_plant_codes: validPlants,
    });

    if (rpcError) {
      if (isMissingRelationOrRpcError(rpcError)) {
        throw new Error(
          'Fungsi tambah user belum aktif di database. Jalankan SQL migration 09_superadmin_user_management.sql terlebih dahulu agar password tersimpan aman (bcrypt).'
        );
      }
      throw rpcError;
    }

    const row = Array.isArray(data) ? data[0] : data;
    return {
      id: row?.id ?? cleanUsername,
      username: row?.username ?? cleanUsername,
      role: (row?.role ?? payload.role) as User['role'],
      plants: validPlants,
    };
  },

  updateManagedUserAccess: async (
    targetUserId: string | number,
    updates: {
      role: User['role'];
      plants: PlantCode[];
      newPassword?: string;
    },
    actingUser: User
  ): Promise<void> => {
    if (actingUser.role !== 'SuperAdmin') {
      throw new Error('Hanya SuperAdmin yang berwenang mengubah role atau akses user.');
    }

    const validPlants = Array.from(new Set((updates.plants || []).filter(isValidPlantCode)));
    const cleanNewPassword = updates.newPassword ? updates.newPassword : null;

    if (cleanNewPassword !== null && cleanNewPassword.length < 4) {
      throw new Error('Password baru minimal 4 karakter.');
    }

    // 1. Prioritaskan RPC server-side (validasi SuperAdmin + bcrypt untuk password)
    const { error: rpcError } = await supabase.rpc(PLANT_RPCS.shared.updateUserAccess, {
      p_acting_user_id: String(actingUser.id ?? ''),
      p_target_user_id: String(targetUserId),
      p_role: updates.role,
      p_plant_codes: validPlants,
      p_new_password: cleanNewPassword,
    });

    if (!rpcError) return;
    if (!isMissingRelationOrRpcError(rpcError)) {
      throw rpcError;
    }

    // 2. Fallback aman HANYA untuk role & plant access (reset password tetap wajib RPC bcrypt)
    if (cleanNewPassword !== null) {
      throw new Error(
        'Reset password membutuhkan fungsi database aman. Jalankan SQL migration 09_superadmin_user_management.sql terlebih dahulu.'
      );
    }

    const { error: roleErr } = await supabase
      .from(SHARED_TABLES.users)
      .update({ role: updates.role })
      .eq('id', targetUserId);
    if (roleErr) throw roleErr;

    await db.setUserPlantAccess(targetUserId, validPlants, actingUser);
  },

  deleteManagedUser: async (
    targetUserId: string | number,
    actingUser: User
  ): Promise<void> => {
    if (actingUser.role !== 'SuperAdmin') {
      throw new Error('Hanya SuperAdmin yang berwenang menghapus user.');
    }
    if (String(targetUserId) === String(actingUser.id ?? '')) {
      throw new Error('Anda tidak dapat menghapus akun Anda sendiri yang sedang aktif.');
    }

    const { error: rpcError } = await supabase.rpc(PLANT_RPCS.shared.deleteUser, {
      p_acting_user_id: String(actingUser.id ?? ''),
      p_target_user_id: String(targetUserId),
    });

    if (!rpcError) return;
    if (!isMissingRelationOrRpcError(rpcError)) {
      throw rpcError;
    }

    // Fallback hapus akses plant lalu akun user
    await supabase.from(SHARED_TABLES.userPlantAccess).delete().eq('user_id', targetUserId);
    const { error: delErr } = await supabase.from(SHARED_TABLES.users).delete().eq('id', targetUserId);
    if (delErr) throw delErr;
  },

  updatePresence: async (_username: string): Promise<void> => {
    // Pelacakan status online ditangani oleh Supabase Realtime Presence per plant
    return;
  },

  getOnlineUsers: async (): Promise<{ username: string; role: string }[]> => {
    return [];
  },

  // --- PRODUCTS (SHARED CATALOG OPSI 1 + ISOLATED SALDO PER PLANT) ---
  getProducts: async (forceFresh = false, plant?: PlantCode): Promise<Product[]> => {
    const ctx = resolveOpContext(plant);
    await ensureStateHydrated(ctx);
    const now = Date.now();

    if (
      !forceFresh &&
      !ctx.state.productsCacheDirty &&
      ctx.state.productsFullySynced &&
      ctx.state.products.length > 0 &&
      now - ctx.state.lastProductsFetch < 180000
    ) {
      return ctx.state.products;
    }

    try {
      let mapped: Product[];

      if (ctx.plant === 'PWK') {
        const allData = await fetchAllTableRows(
          ctx.tables.products,
          'id, name, category, unit, initial_stock, safety_stock, stock, is_active',
          'id'
        );

        mapped = allData.map(item => ({
          id: item.id,
          name: item.name,
          category: item.category,
          unit: item.unit,
          initialStock: item.initial_stock,
          safetyStock: item.safety_stock,
          stockToday: item.stock || 0,
          isActive: item.is_active !== false,
        }));
      } else {
        // Opsi 1: Ambil katalog bersama dari SHARED_CATALOG_TABLES.products,
        // lalu gabungkan saldo terpisah dari tabel plant aktif (products_bdg).
        const [catalogRows, plantBalanceRows] = await Promise.all([
          fetchAllTableRows(
            SHARED_CATALOG_TABLES.products,
            'id, name, category, unit, is_active',
            'id'
          ),
          fetchAllTableRows(
            ctx.tables.products,
            'id, initial_stock, safety_stock, stock',
            'id'
          ),
        ]);

        const balanceMap = new Map<
          string,
          { initialStock: number; safetyStock: number; stockToday: number }
        >();
        plantBalanceRows.forEach(row => {
          balanceMap.set(row.id, {
            initialStock: Number(row.initial_stock) || 0,
            safetyStock: Number(row.safety_stock) || 0,
            stockToday: Number(row.stock) || 0,
          });
        });

        mapped = catalogRows.map(item => {
          const bal = balanceMap.get(item.id);
          return {
            id: item.id,
            name: item.name,
            category: item.category,
            unit: item.unit,
            initialStock: bal ? bal.initialStock : 0,
            safetyStock: bal ? bal.safetyStock : 0,
            stockToday: bal ? bal.stockToday : 0,
            isActive: item.is_active !== false,
          };
        });
      }

      ctx.state.products = mapped;
      ctx.state.productsCacheDirty = false;
      ctx.state.productsFullySynced = true;
      ctx.state.lastProductsFetch = now;
      idbStorage.set(ctx.storageKeys.products, mapped);
      safeSetStorage(ctx.storageKeys.products, mapped.slice(0, 500));
      return mapped;
    } catch (e) {
      console.warn(`[DWH][${ctx.plant}] getProducts warning, using cached:`, e);
    }

    if (ctx.state.products.length > 0) return ctx.state.products;
    return [];
  },

  upsertProduct: async (
    product: Product,
    plant?: PlantCode,
    options?: { previousName?: string }
  ): Promise<void> => {
    const ctx = resolveOpContext(plant);
    const cleanName = (product.name || '').trim();
    const isActive = product.isActive !== false;
    const prevName = (options?.previousName || '').trim();
    const didRename = Boolean(prevName && cleanName && prevName !== cleanName);

    invalidateAllPlantsCatalogCache();

    if (ctx.plant === 'PWK') {
      const pwkPayload = {
        id: product.id,
        name: cleanName,
        category: product.category,
        unit: product.unit,
        initial_stock: product.initialStock || 0,
        safety_stock: product.safetyStock || 0,
        stock: product.stockToday || 0,
        is_active: isActive,
      };
      const { error } = await supabase
        .from(SHARED_CATALOG_TABLES.products)
        .upsert(pwkPayload);
      if (error) throw error;

      // Sinkronkan hanya metadata katalog ke tabel plant lain yang sudah memiliki baris,
      // TANPA menyentuh saldo initial_stock / safety_stock / stock milik plant lain.
      for (const otherPlant of VALID_PLANT_CODES) {
        if (otherPlant === 'PWK') continue;
        try {
          const otherTables = getPlantTables(otherPlant);
          await supabase
            .from(otherTables.products)
            .update({
              name: cleanName,
              category: product.category,
              unit: product.unit,
              is_active: isActive,
            })
            .eq('id', product.id);
        } catch {
          // Abaikan jika tabel plant lain belum tersedia
        }
      }
    } else {
      // Plant non-PWK (BDG): perbarui katalog bersama TANPA menimpa saldo PWK!
      const { data: existingCatalog, error: catLookupErr } = await supabase
        .from(SHARED_CATALOG_TABLES.products)
        .select('id')
        .eq('id', product.id)
        .maybeSingle();
      if (catLookupErr) throw catLookupErr;

      if (existingCatalog) {
        const { error: catUpdErr } = await supabase
          .from(SHARED_CATALOG_TABLES.products)
          .update({
            name: cleanName,
            category: product.category,
            unit: product.unit,
            is_active: isActive,
          })
          .eq('id', product.id);
        if (catUpdErr) throw catUpdErr;
      } else {
        const { error: catInsErr } = await supabase
          .from(SHARED_CATALOG_TABLES.products)
          .insert({
            id: product.id,
            name: cleanName,
            category: product.category,
            unit: product.unit,
            initial_stock: 0,
            safety_stock: 0,
            stock: 0,
            is_active: isActive,
          });
        if (catInsErr) throw catInsErr;
      }

      // Simpan saldo milik plant aktif (BDG) secara terpisah di products_bdg
      const plantPayload = {
        id: product.id,
        name: cleanName,
        category: product.category,
        unit: product.unit,
        initial_stock: product.initialStock || 0,
        safety_stock: product.safetyStock || 0,
        stock: product.stockToday || 0,
        is_active: isActive,
      };
      const { error: plantErr } = await supabase
        .from(ctx.tables.products)
        .upsert(plantPayload);
      if (plantErr) throw plantErr;
    }

    if (didRename) {
      await db.renameProductCascade(product.id, prevName, cleanName);
    }
  },

  renameProductCascade: async (
    productId: string,
    oldName: string,
    newName: string
  ): Promise<void> => {
    const cleanId = (productId || '').trim();
    const cleanOld = (oldName || '').trim();
    const cleanNew = (newName || '').trim();
    if (!cleanId || !cleanOld || !cleanNew || cleanOld === cleanNew) return;

    // 1. Prioritaskan RPC atomik di sisi server (mengubah PWK & BDG dalam 1 transaksi)
    try {
      const { error: rpcError } = await supabase.rpc(
        PLANT_RPCS.shared.renameProductCascade,
        {
          p_product_id: cleanId,
          p_old_name: cleanOld,
          p_new_name: cleanNew,
        }
      );
      if (!rpcError) {
        invalidateAllPlantsOperationalCache(cleanId, cleanOld, cleanNew);
        return;
      }
      if (!isMissingRelationOrRpcError(rpcError)) {
        throw rpcError;
      }
    } catch (err: any) {
      if (!isMissingRelationOrRpcError(err)) {
        throw err;
      }
    }

    // 2. Fallback kompatibilitas bila migrasi 08_shared_catalog_and_rename.sql belum dijalankan
    const escapedOld = escapeLikePattern(cleanOld);
    for (const plantCode of VALID_PLANT_CODES) {
      const tables = getPlantTables(plantCode);
      try {
        await supabase
          .from(tables.products)
          .update({ name: cleanNew })
          .eq('id', cleanId);

        await supabase
          .from(tables.stockItems)
          .update({ product_name: cleanNew })
          .eq('product_id', cleanId);

        await supabase
          .from(tables.stockItems)
          .update({ product_name: cleanNew })
          .ilike('product_name', escapedOld);

        await supabase
          .from(tables.logs)
          .update({ product_name: cleanNew })
          .ilike('product_name', escapedOld);

        await supabase
          .from(tables.opnameRequests)
          .update({ product_name: cleanNew })
          .eq('product_id', cleanId);

        await supabase
          .from(tables.opnameRequests)
          .update({ product_name: cleanNew })
          .ilike('product_name', escapedOld);
      } catch (fallbackErr) {
        console.warn(`[DWH][${plantCode}] renameProductCascade fallback warning:`, fallbackErr);
      }
    }

    invalidateAllPlantsOperationalCache(cleanId, cleanOld, cleanNew);
  },

  updateProductBalance: async (
    productName: string,
    qtyChange: number,
    allowQueue = true,
    plant?: PlantCode,
    userId?: string
  ): Promise<void> => {
    const ctx = resolveOpContext(plant, userId);
    ctx.state.productsCacheDirty = true;
    const cleanName = (productName || '').trim();
    if (!cleanName) return;
    const escapedName = escapeLikePattern(cleanName);

    try {
      let prod: any = null;
      await withRetry(async () => {
        const { data, error } = await supabase
          .from(ctx.tables.products)
          .select('id, stock')
          .eq('name', cleanName)
          .maybeSingle();

        if (!error && data) {
          prod = data;
          return;
        }

        const { data: dataIlike } = await supabase
          .from(ctx.tables.products)
          .select('id, stock')
          .ilike('name', escapedName)
          .maybeSingle();

        if (dataIlike) prod = dataIlike;
      });

      // Jika di BDG produk baru ada di katalog bersama namun belum punya baris saldo di products_bdg,
      // buatkan baris saldo awal 0 untuk BDG agar mutasi tidak hilang diam-diam.
      if (!prod && ctx.plant !== 'PWK') {
        let catalogProd: any = null;
        const { data: exactCat } = await supabase
          .from(SHARED_CATALOG_TABLES.products)
          .select('id, name, category, unit, is_active')
          .eq('name', cleanName)
          .maybeSingle();
        catalogProd = exactCat;

        if (!catalogProd) {
          const { data: ilikeCat } = await supabase
            .from(SHARED_CATALOG_TABLES.products)
            .select('id, name, category, unit, is_active')
            .ilike('name', escapedName)
            .maybeSingle();
          catalogProd = ilikeCat;
        }

        if (catalogProd) {
          const { error: insertErr } = await supabase.from(ctx.tables.products).insert({
            id: catalogProd.id,
            name: catalogProd.name,
            category: catalogProd.category,
            unit: catalogProd.unit,
            initial_stock: 0,
            safety_stock: 0,
            stock: qtyChange,
            is_active: catalogProd.is_active !== false,
          });

          if (!insertErr) {
            ctx.state.products = ctx.state.products.map(p =>
              p.id === catalogProd.id ? { ...p, stockToday: qtyChange } : p
            );
            idbStorage.set(ctx.storageKeys.products, ctx.state.products);
            safeSetStorage(ctx.storageKeys.products, ctx.state.products.slice(0, 500));
            return;
          }

          // Jika kalah race condition (23505), baca ulang baris yang baru dibuat
          const { data: refetched } = await supabase
            .from(ctx.tables.products)
            .select('id, stock')
            .eq('id', catalogProd.id)
            .maybeSingle();
          if (refetched) prod = refetched;
        }
      }

      if (!prod) return;

      const newStock = (Number(prod.stock) || 0) + qtyChange;
      await withRetry(async () => {
        const { error: updateErr } = await supabase
          .from(ctx.tables.products)
          .update({ stock: newStock })
          .eq('id', prod.id);
        if (updateErr) throw updateErr;
      });

      ctx.state.products = ctx.state.products.map(p =>
        p.id === prod.id ? { ...p, stockToday: newStock } : p
      );
      idbStorage.set(ctx.storageKeys.products, ctx.state.products);
      safeSetStorage(ctx.storageKeys.products, ctx.state.products.slice(0, 500));
    } catch (err) {
      console.error(`[DWH][${ctx.plant}] updateProductBalance error:`, err);
      if (allowQueue) {
        enqueueOffline(ctx, 'PRODUCT_BALANCE', { productName, qtyChange });
      } else {
        throw err;
      }
    }
  },

  updateStockItemBalance: async (
    uniqueId: string,
    qtyChange: number,
    plant?: PlantCode
  ): Promise<void> => {
    const ctx = resolveOpContext(plant);
    ctx.state.stockCacheDirty = true;
    if (!uniqueId || uniqueId === 'SYSTEM-MIGRATION') return;

    try {
      let item: any = null;
      await withRetry(async () => {
        const { data, error: fetchErr } = await supabase
          .from(ctx.tables.stockItems)
          .select('quantity')
          .eq('unique_id', uniqueId)
          .maybeSingle();
        if (!fetchErr && data) item = data;
      });

      if (!item) return;

      const newQty = (Number(item.quantity) || 0) + qtyChange;
      await withRetry(async () => {
        const { error: updateErr } = await supabase
          .from(ctx.tables.stockItems)
          .update({
            quantity: newQty,
            status: newQty > 0 ? ItemStatus.IN_STOCK : ItemStatus.OUTBOUND,
          })
          .eq('unique_id', uniqueId);
        if (updateErr) throw updateErr;
      });
    } catch (err) {
      console.error(`[DWH][${ctx.plant}] updateStockItemBalance error:`, err);
    }
  },

  deleteLogAndReverse: async (log: LogEntry, plant?: PlantCode): Promise<void> => {
    const ctx = resolveOpContext(plant);
    ctx.state.logsCacheDirty = true;
    ctx.state.productsCacheDirty = true;
    ctx.state.stockCacheDirty = true;

    const { error: logErr } = await supabase.from(ctx.tables.logs).delete().eq('id', log.id);
    if (logErr) throw logErr;

    ctx.state.logs = ctx.state.logs.filter(l => l.id !== log.id);
    idbStorage.set(ctx.storageKeys.logs, ctx.state.logs);
    safeSetStorage(ctx.storageKeys.logs, ctx.state.logs.slice(0, 500));

    await db.updateProductBalance(log.productName, -(log.quantityChange || 0), true, ctx.plant, ctx.userId);

    if (log.stockItemId && log.stockItemId !== 'SYSTEM-MIGRATION') {
      await db.updateStockItemBalance(log.stockItemId, -(log.quantityChange || 0), ctx.plant);
    }
  },

  updateLogAndAdjust: async (
    log: LogEntry,
    newQtyChange: number,
    updates: { note?: string; recipient?: string },
    plant?: PlantCode
  ): Promise<void> => {
    const ctx = resolveOpContext(plant);
    ctx.state.logsCacheDirty = true;
    ctx.state.productsCacheDirty = true;
    ctx.state.stockCacheDirty = true;
    const diff = newQtyChange - (log.quantityChange || 0);

    const { error: logErr } = await supabase
      .from(ctx.tables.logs)
      .update({
        quantity_change: newQtyChange,
        ...updates,
      })
      .eq('id', log.id);
    if (logErr) throw logErr;

    ctx.state.logs = ctx.state.logs.map(l =>
      l.id === log.id ? { ...l, quantityChange: newQtyChange, ...updates } : l
    );
    idbStorage.set(ctx.storageKeys.logs, ctx.state.logs);
    safeSetStorage(ctx.storageKeys.logs, ctx.state.logs.slice(0, 500));

    if (diff !== 0) {
      await db.updateProductBalance(log.productName, diff, true, ctx.plant, ctx.userId);
      if (log.stockItemId && log.stockItemId !== 'SYSTEM-MIGRATION') {
        await db.updateStockItemBalance(log.stockItemId, diff, ctx.plant);
      }
    }
  },

  recalculateProductStock: async (productId: string, plant?: PlantCode): Promise<void> => {
    const ctx = resolveOpContext(plant);
    ctx.state.productsCacheDirty = true;
    const { data: existingProduct } = await supabase
      .from(ctx.tables.products)
      .select('id, name, initial_stock')
      .eq('id', productId)
      .maybeSingle();

    let product: any = existingProduct;
    let isMissingInPlant = false;

    if (!product && ctx.plant !== 'PWK') {
      const { data: catalogProd } = await supabase
        .from(SHARED_CATALOG_TABLES.products)
        .select('id, name, category, unit, is_active')
        .eq('id', productId)
        .maybeSingle();
      if (catalogProd) {
        product = { ...catalogProd, initial_stock: 0 };
        isMissingInPlant = true;
      }
    }

    if (!product) return;

    const { count, error: countErr } = await supabase
      .from(ctx.tables.logs)
      .select('id', { count: 'exact', head: true })
      .eq('product_name', product.name);
    if (countErr) throw countErr;

    const total = count || 0;
    const pageSize = 1000;
    const numPages = Math.max(1, Math.ceil(total / pageSize));
    const chunks: any[][] = [];
    for (let i = 0; i < numPages; i++) {
      const { data: logs, error: lErr } = await supabase
        .from(ctx.tables.logs)
        .select('quantity_change')
        .eq('product_name', product.name)
        .order('id', { ascending: true })
        .range(i * pageSize, (i + 1) * pageSize - 1);
      if (lErr) throw lErr;
      chunks.push(logs || []);
    }

    const totalMutation = chunks
      .flat()
      .reduce((acc, l) => acc + (Number(l.quantity_change) || 0), 0);
    const correctStock = (Number(product.initial_stock) || 0) + totalMutation;

    if (isMissingInPlant) {
      const { error: iErr } = await supabase.from(ctx.tables.products).upsert({
        id: product.id,
        name: product.name,
        category: product.category,
        unit: product.unit,
        initial_stock: 0,
        safety_stock: 0,
        stock: correctStock,
        is_active: product.is_active !== false,
      });
      if (iErr) throw iErr;
    } else {
      const { error: uErr } = await supabase
        .from(ctx.tables.products)
        .update({ stock: correctStock })
        .eq('id', productId);
      if (uErr) throw uErr;
    }

    ctx.state.products = ctx.state.products.map(p =>
      p.id === productId
        ? { ...p, initialStock: Number(product.initial_stock) || 0, stockToday: correctStock }
        : p
    );
    idbStorage.set(ctx.storageKeys.products, ctx.state.products);
    safeSetStorage(ctx.storageKeys.products, ctx.state.products.slice(0, 500));
  },

  deleteProduct: async (productId: string, plant?: PlantCode): Promise<void> => {
    resolveOpContext(plant);
    invalidateAllPlantsCatalogCache();

    // Hapus baris saldo di tabel non-PWK terlebih dahulu agar tidak meninggalkan baris yatim
    for (const plantCode of VALID_PLANT_CODES) {
      if (plantCode === 'PWK') continue;
      try {
        const otherTables = getPlantTables(plantCode);
        await supabase.from(otherTables.products).delete().eq('id', productId);
      } catch {
        // Abaikan bila tabel plant lain belum ada
      }
    }

    const { error } = await supabase
      .from(SHARED_CATALOG_TABLES.products)
      .delete()
      .eq('id', productId);
    if (error) throw error;
  },

  getLogsSumSince: async (
    productName: string,
    startTs: number,
    plant?: PlantCode
  ): Promise<number> => {
    const ctx = resolveOpContext(plant);
    const { count } = await supabase
      .from(ctx.tables.logs)
      .select('id', { count: 'exact', head: true })
      .eq('product_name', productName)
      .gte('timestamp', startTs);

    const totalLogs = count || 0;
    const pageSize = 1000;
    const numPages = Math.max(1, Math.ceil(totalLogs / pageSize));
    let sumMutations = 0;

    for (let i = 0; i < numPages; i++) {
      const { data: logsInRange, error: logsErr } = await supabase
        .from(ctx.tables.logs)
        .select('quantity_change')
        .eq('product_name', productName)
        .gte('timestamp', startTs)
        .order('id', { ascending: true })
        .range(i * pageSize, (i + 1) * pageSize - 1);
      if (logsErr) throw logsErr;
      sumMutations += (logsInRange || []).reduce(
        (acc: number, l: any) => acc + (Number(l.quantity_change) || 0),
        0
      );
    }

    return sumMutations;
  },

  // --- STOCK ITEMS (DYNAMIC TABLE PER PLANT) ---
  getAllStock: async (forceFresh = false, plant?: PlantCode): Promise<StockItem[]> => {
    const ctx = resolveOpContext(plant);
    await ensureStateHydrated(ctx);
    const now = Date.now();

    if (
      !forceFresh &&
      !ctx.state.stockCacheDirty &&
      ctx.state.stockFullySynced &&
      ctx.state.stock.length > 0 &&
      now - ctx.state.lastStockFetch < 180000
    ) {
      return ctx.state.stock;
    }

    try {
      const { count, error: countErr } = await supabase
        .from(ctx.tables.stockItems)
        .select('unique_id', { count: 'exact', head: true });
      if (countErr) throw countErr;
      const total = count || 0;

      if (
        !forceFresh &&
        !ctx.state.stockCacheDirty &&
        ctx.state.stock.length >= total &&
        total > 0
      ) {
        ctx.state.stockFullySynced = true;
        ctx.state.lastStockFetch = now;
        return ctx.state.stock;
      }

      const pageSize = 1000;
      const numPages = Math.max(1, Math.ceil(total / pageSize));
      const promises = [];
      for (let i = 0; i < numPages; i++) {
        promises.push(
          withRetry(async () => {
            const { data, error } = await supabase
              .from(ctx.tables.stockItems)
              .select(
                'unique_id, product_id, product_name, batch_code, arrival_date, expiry_date, supplier, status, created_at_ts, quantity, note'
              )
              .order('created_at_ts', { ascending: false })
              .order('unique_id', { ascending: false })
              .range(i * pageSize, (i + 1) * pageSize - 1);
            if (error) throw error;
            return data || [];
          })
        );
      }

      const chunks = await Promise.all(promises);
      const allData = chunks.flat();

      const mapped: StockItem[] = allData.map(s => ({
        id: s.unique_id,
        uniqueId: s.unique_id,
        productId: s.product_id,
        productName: s.product_name,
        batchCode: s.batch_code,
        arrivalDate: s.arrival_date,
        expiryDate: s.expiry_date,
        supplier: s.supplier,
        status: s.status as ItemStatus,
        createdAt: s.created_at_ts,
        quantity: s.quantity,
        note: s.note,
      }));

      const fetchedUniqueIds = new Set(mapped.map(s => s.uniqueId));
      const nowTs = Date.now();
      const pendingLocal = ctx.state.stock.filter(
        s => !fetchedUniqueIds.has(s.uniqueId) && nowTs - (Number(s.createdAt) || 0) < 600000
      );

      ctx.state.offlineQueue.forEach(task => {
        if (
          task.plantCode === ctx.plant &&
          task.type === 'STOCK_ITEMS' &&
          Array.isArray(task.payload)
        ) {
          task.payload.forEach((item: StockItem) => {
            if (
              !fetchedUniqueIds.has(item.uniqueId) &&
              !pendingLocal.some(p => p.uniqueId === item.uniqueId)
            ) {
              pendingLocal.push(item);
            }
          });
        }
      });

      const mergedStock = [...mapped, ...pendingLocal];
      ctx.state.stock = mergedStock;
      ctx.state.stockCacheDirty = false;
      ctx.state.stockFullySynced = true;
      ctx.state.lastStockFetch = now;
      idbStorage.set(ctx.storageKeys.stock, mergedStock);
      safeSetStorage(ctx.storageKeys.stock, mergedStock.slice(0, 500));
      return mergedStock;
    } catch (e) {
      console.warn(`[DWH][${ctx.plant}] getAllStock warning, using cached:`, e);
    }

    if (ctx.state.stock.length > 0) return ctx.state.stock;
    return [];
  },

  // --- LOGS (DYNAMIC TABLE PER PLANT) ---
  getAllLogs: async (forceFresh = false, plant?: PlantCode): Promise<LogEntry[]> => {
    const ctx = resolveOpContext(plant);
    await ensureStateHydrated(ctx);
    const now = Date.now();

    try {
      if (!forceFresh && !ctx.state.logsCacheDirty && ctx.state.logs.length > 0) {
        if (ctx.state.logsFullySynced && now - ctx.state.lastLogsFetch < 45000) {
          return ctx.state.logs;
        }

        let cacheIsComplete = ctx.state.logsFullySynced;
        if (!cacheIsComplete) {
          const { count: serverCount, error: countErr } = await supabase
            .from(ctx.tables.logs)
            .select('id', { count: 'exact', head: true });
          if (!countErr && typeof serverCount === 'number' && ctx.state.logs.length >= serverCount) {
            cacheIsComplete = true;
            ctx.state.logsFullySynced = true;
          }
        }

        if (cacheIsComplete) {
          const maxTs = ctx.state.logs.reduce(
            (max, l) => ((Number(l.timestamp) || 0) > max ? Number(l.timestamp) : max),
            0
          );
          const { data: deltaLogs, error: deltaErr } = await supabase
            .from(ctx.tables.logs)
            .select(
              'id, type, stock_item_id, product_name, timestamp, recipient, note, quantity_change, user'
            )
            .gt('timestamp', maxTs)
            .order('timestamp', { ascending: false })
            .order('id', { ascending: false });

          if (!deltaErr && deltaLogs) {
            ctx.state.lastLogsFetch = now;
            if (deltaLogs.length === 0) {
              return ctx.state.logs;
            }

            const mappedDelta: LogEntry[] = deltaLogs.map(l => ({
              id: l.id,
              type: l.type,
              stockItemId: l.stock_item_id,
              productName: l.product_name,
              timestamp: Number(l.timestamp) || 0,
              recipient: l.recipient,
              note: l.note,
              quantityChange: Number(l.quantity_change) || 0,
              user: l.user,
            }));

            const idSet = new Set(mappedDelta.map(l => l.id));
            ctx.state.logs = [...mappedDelta, ...ctx.state.logs.filter(l => !idSet.has(l.id))];
            ctx.state.logs.sort((a, b) => (Number(b.timestamp) || 0) - (Number(a.timestamp) || 0));
            idbStorage.set(ctx.storageKeys.logs, ctx.state.logs);
            safeSetStorage(ctx.storageKeys.logs, ctx.state.logs.slice(0, 500));
            return ctx.state.logs;
          }
        }
      }

      const { count, error: countErr } = await supabase
        .from(ctx.tables.logs)
        .select('id', { count: 'exact', head: true });
      if (countErr) throw countErr;
      const total = count || 0;
      const pageSize = 1000;
      const numPages = Math.max(1, Math.ceil(total / pageSize));

      const promises = [];
      for (let i = 0; i < numPages; i++) {
        promises.push(
          withRetry(async () => {
            const { data, error } = await supabase
              .from(ctx.tables.logs)
              .select(
                'id, type, stock_item_id, product_name, timestamp, recipient, note, quantity_change, user'
              )
              .order('timestamp', { ascending: false })
              .order('id', { ascending: false })
              .range(i * pageSize, (i + 1) * pageSize - 1);
            if (error) throw error;
            return data || [];
          })
        );
      }

      const chunks = await Promise.all(promises);
      const allData = chunks.flat();

      const mapped: LogEntry[] = allData.map(l => ({
        id: l.id,
        type: l.type,
        stockItemId: l.stock_item_id,
        productName: l.product_name,
        timestamp: Number(l.timestamp) || 0,
        recipient: l.recipient,
        note: l.note,
        quantityChange: Number(l.quantity_change) || 0,
        user: l.user,
      }));

      const fetchedIdSet = new Set(mapped.map(l => l.id));
      const nowTs = Date.now();
      const pendingLocal = ctx.state.logs.filter(
        l => !fetchedIdSet.has(l.id) && nowTs - (Number(l.timestamp) || 0) < 600000
      );

      const offlineLogs: LogEntry[] = [];
      ctx.state.offlineQueue.forEach(task => {
        if (task.plantCode === ctx.plant && task.type === 'LOGS' && Array.isArray(task.payload)) {
          task.payload.forEach((item: LogEntry) => {
            if (
              !fetchedIdSet.has(item.id) &&
              !pendingLocal.some(p => p.id === item.id) &&
              !offlineLogs.some(o => o.id === item.id)
            ) {
              offlineLogs.push(item);
            }
          });
        }
      });

      const mergedLogs = [...pendingLocal, ...offlineLogs, ...mapped];
      mergedLogs.sort((a, b) => (Number(b.timestamp) || 0) - (Number(a.timestamp) || 0));

      ctx.state.logs = mergedLogs;
      ctx.state.logsCacheDirty = false;
      ctx.state.logsFullySynced = true;
      ctx.state.lastLogsFetch = now;
      idbStorage.set(ctx.storageKeys.logs, mergedLogs);
      safeSetStorage(ctx.storageKeys.logs, mergedLogs.slice(0, 500));
      return mergedLogs;
    } catch (e) {
      console.warn(`[DWH][${ctx.plant}] getAllLogs warning, using cached:`, e);
    }

    if (ctx.state.logs.length > 0) return ctx.state.logs;
    return [];
  },

  addStockItems: async (
    items: StockItem[],
    allowQueue = true,
    plant?: PlantCode,
    userId?: string
  ): Promise<void> => {
    if (!items || items.length === 0) return;
    const ctx = resolveOpContext(plant, userId);

    const dedupedMap = new Map<string, StockItem>();
    for (const item of items) {
      const uid = (item?.uniqueId || '').trim();
      if (!uid) continue;
      dedupedMap.set(uid, { ...item, uniqueId: uid });
    }
    const dedupedItems = Array.from(dedupedMap.values());
    if (dedupedItems.length === 0) return;

    ctx.state.stockCacheDirty = true;
    ctx.state.productsCacheDirty = true;

    const existingMap = new Map(ctx.state.stock.map(s => [s.uniqueId, s]));
    dedupedItems.forEach(item => existingMap.set(item.uniqueId, item));
    ctx.state.stock = Array.from(existingMap.values());
    idbStorage.set(ctx.storageKeys.stock, ctx.state.stock);
    safeSetStorage(ctx.storageKeys.stock, ctx.state.stock.slice(0, 500));

    try {
      const existingIds = new Set<string>();
      const allUids = dedupedItems.map(i => i.uniqueId);
      for (let i = 0; i < allUids.length; i += 200) {
        const chunk = allUids.slice(i, i + 200);
        try {
          const { data: existingRows, error: checkErr } = await supabase
            .from(ctx.tables.stockItems)
            .select('unique_id')
            .in('unique_id', chunk);
          if (!checkErr && Array.isArray(existingRows)) {
            existingRows.forEach((row: any) => {
              if (row?.unique_id) existingIds.add(row.unique_id);
            });
          }
        } catch { }
      }

      for (const item of dedupedItems) {
        await withRetry(async () => {
          const updateFields = {
            product_id: item.productId,
            product_name: item.productName,
            batch_code: item.batchCode || null,
            arrival_date: item.arrivalDate,
            expiry_date: item.expiryDate || null,
            supplier: item.supplier,
            status: item.status,
            created_at_ts: item.createdAt || Date.now(),
            quantity: item.quantity,
            note: item.note || null,
          };
          const payload = {
            unique_id: item.uniqueId,
            ...updateFields,
          };

          if (existingIds.has(item.uniqueId)) {
            const { error: updateErr } = await supabase
              .from(ctx.tables.stockItems)
              .update(updateFields)
              .eq('unique_id', item.uniqueId);
            if (updateErr) throw updateErr;
            return;
          }

          const { error } = await supabase
            .from(ctx.tables.stockItems)
            .upsert(payload, { onConflict: 'unique_id' });

          if (error) {
            const errMsg = String(error.message || '').toLowerCase();
            const isDuplicateKey =
              error.code === '23505' ||
              (error as any).status === 409 ||
              errMsg.includes('duplicate key') ||
              errMsg.includes('pkey');

            if (isDuplicateKey) {
              const { error: fallbackErr } = await supabase
                .from(ctx.tables.stockItems)
                .update(updateFields)
                .eq('unique_id', item.uniqueId);
              if (fallbackErr) throw fallbackErr;
              existingIds.add(item.uniqueId);
              return;
            }
            throw error;
          }
        });
      }
    } catch (err) {
      console.error(`[DWH][${ctx.plant}] addStockItems network error:`, err);
      if (allowQueue) {
        enqueueOffline(ctx, 'STOCK_ITEMS', dedupedItems);
      } else {
        throw err;
      }
    }
  },

  updateStockItem: async (
    item: StockItem,
    allowQueue = true,
    plant?: PlantCode,
    userId?: string
  ): Promise<void> => {
    const ctx = resolveOpContext(plant, userId);
    ctx.state.stockCacheDirty = true;
    ctx.state.productsCacheDirty = true;

    ctx.state.stock = ctx.state.stock.map(s => (s.uniqueId === item.uniqueId ? item : s));
    idbStorage.set(ctx.storageKeys.stock, ctx.state.stock);
    safeSetStorage(ctx.storageKeys.stock, ctx.state.stock.slice(0, 500));

    try {
      await withRetry(async () => {
        if (!item.uniqueId || item.uniqueId === item.productId || item.uniqueId === 'SYSTEM-MIGRATION') {
          return;
        }
        const { error } = await supabase
          .from(ctx.tables.stockItems)
          .update({
            status: item.status,
            quantity: item.quantity,
            note: item.note ?? null,
          })
          .eq('unique_id', item.uniqueId);
        if (error) throw error;
      });
    } catch (err) {
      console.error(`[DWH][${ctx.plant}] updateStockItem error:`, err);
      if (allowQueue) {
        enqueueOffline(ctx, 'UPDATE_STOCK_ITEM', item);
      } else {
        throw err;
      }
    }
  },

  extendExpiryDate: async (
    uniqueId: string,
    newExpiryDate: string,
    plant?: PlantCode
  ): Promise<void> => {
    const ctx = resolveOpContext(plant);
    ctx.state.stockCacheDirty = true;
    const { data: item } = await supabase
      .from(ctx.tables.stockItems)
      .select('note, expiry_date')
      .eq('unique_id', uniqueId)
      .single();
    let updatedNote = item?.note || '';
    if (!updatedNote.includes(`[EXT_FROM:${item?.expiry_date}]`)) {
      updatedNote = updatedNote
        ? updatedNote + ` [EXTENDED] [EXT_FROM:${item?.expiry_date}]`
        : `[EXTENDED] [EXT_FROM:${item?.expiry_date}]`;
    }
    await withRetry(async () => {
      const { error } = await supabase
        .from(ctx.tables.stockItems)
        .update({ expiry_date: newExpiryDate, note: updatedNote })
        .eq('unique_id', uniqueId);
      if (error) throw error;
    });
  },

  addLogEntries: async (
    logs: LogEntry[],
    allowQueue = true,
    plant?: PlantCode,
    userId?: string
  ): Promise<void> => {
    const ctx = resolveOpContext(plant, userId);
    ctx.state.logsCacheDirty = true;
    ctx.state.productsCacheDirty = true;

    const currentMap = new Map(ctx.state.logs.map(l => [l.id, l]));
    logs.forEach(l => currentMap.set(l.id, l));
    ctx.state.logs = Array.from(currentMap.values()).sort(
      (a, b) => (Number(b.timestamp) || 0) - (Number(a.timestamp) || 0)
    );
    idbStorage.set(ctx.storageKeys.logs, ctx.state.logs);
    safeSetStorage(ctx.storageKeys.logs, ctx.state.logs.slice(0, 500));

    const payload = logs.map(l => ({
      id: l.id,
      type: l.type,
      stock_item_id: l.stockItemId,
      product_name: l.productName,
      timestamp: l.timestamp,
      recipient: l.recipient,
      note: l.note,
      quantity_change: l.quantityChange,
      user: l.user,
    }));

    try {
      await withRetry(async () => {
        const { error } = await supabase
          .from(ctx.tables.logs)
          .upsert(payload, { onConflict: 'id' });
        if (error) throw error;
      });

      for (const log of logs) {
        if (log.quantityChange !== undefined && log.quantityChange !== 0) {
          await db.updateProductBalance(
            log.productName,
            log.quantityChange,
            allowQueue,
            ctx.plant,
            ctx.userId
          );
        }
      }
    } catch (err) {
      console.error(`[DWH][${ctx.plant}] addLogEntries network error:`, err);
      if (allowQueue) {
        enqueueOffline(ctx, 'LOGS', logs);
      } else {
        throw err;
      }
    }
  },

  // --- MT, GA & HR SPECIFIC FUNCTIONS (SHARED CATALOG OPSI 1 + SALDO PER PLANT) ---
  getSimpleItems: async (
    module: 'MT' | 'GA' | 'HR',
    forceFresh = false,
    plant?: PlantCode
  ): Promise<SimpleItem[]> => {
    const ctx = resolveOpContext(plant);
    await ensureStateHydrated(ctx);
    const now = Date.now();
    const cacheKey = `${ctx.storageKeys.simpleItemsPrefix}_${module}`;

    let cached = ctx.state.simpleItemsCache[module]?.data;
    if (!cached || cached.length === 0) {
      cached = await idbStorage.get<SimpleItem[]>(cacheKey, []);
      if (cached && cached.length > 0) {
        ctx.state.simpleItemsCache[module] = { data: cached, timestamp: now };
      }
    }

    if (
      !forceFresh &&
      cached &&
      cached.length > 0 &&
      now - (ctx.state.simpleItemsCache[module]?.timestamp || 0) < 180000
    ) {
      return cached;
    }

    try {
      let mapped: SimpleItem[];

      if (ctx.plant === 'PWK') {
        const allData = await fetchAllTableRows(
          ctx.tables.simpleMasterItems,
          'id, name, unit, module, initial_stock',
          'name',
          { column: 'module', value: module }
        );

        mapped = allData.map(item => ({
          id: item.id,
          name: item.name,
          unit: item.unit,
          module: item.module,
          initialStock: Number(item.initial_stock) || 0,
        }));
      } else {
        // Opsi 1: Gabungkan katalog bersama dari simple_master_items
        // dengan saldo awal terpisah milik BDG di simple_master_items_bdg.
        const [catalogRows, plantRows] = await Promise.all([
          fetchAllTableRows(
            SHARED_CATALOG_TABLES.simpleMasterItems,
            'id, name, unit, module',
            'name',
            { column: 'module', value: module }
          ),
          fetchAllTableRows(
            ctx.tables.simpleMasterItems,
            'id, name, unit, module, initial_stock',
            'name',
            { column: 'module', value: module }
          ),
        ]);

        const plantInitialMap = new Map<string, number>();
        plantRows.forEach(row => {
          plantInitialMap.set(
            (row.name || '').trim().toUpperCase(),
            Number(row.initial_stock) || 0
          );
        });

        const seenNames = new Set<string>();
        mapped = catalogRows.map(item => {
          const nameKey = (item.name || '').trim().toUpperCase();
          seenNames.add(nameKey);
          return {
            id: item.id,
            name: item.name,
            unit: item.unit,
            module: item.module,
            initialStock: plantInitialMap.get(nameKey) ?? 0,
          };
        });

        // Sertakan baris lokal BDG jika belum tercatat di katalog bersama (sebelum migrasi 08)
        plantRows.forEach(row => {
          const nameKey = (row.name || '').trim().toUpperCase();
          if (!seenNames.has(nameKey)) {
            mapped.push({
              id: row.id,
              name: row.name,
              unit: row.unit,
              module: row.module,
              initialStock: Number(row.initial_stock) || 0,
            });
          }
        });
        mapped.sort((a, b) => a.name.localeCompare(b.name));
      }

      ctx.state.simpleItemsCache[module] = { data: mapped, timestamp: now };
      idbStorage.set(cacheKey, mapped);
      return mapped;
    } catch {
      if (cached && cached.length > 0) return cached;
      return [];
    }
  },

  getSimpleTransactions: async (
    module: 'MT' | 'GA' | 'HR',
    forceFresh = false,
    plant?: PlantCode
  ): Promise<SimpleTransaction[]> => {
    const ctx = resolveOpContext(plant);
    await ensureStateHydrated(ctx);
    const now = Date.now();
    const cacheKey = `${ctx.storageKeys.simpleTxPrefix}_${module}`;

    let cached = ctx.state.simpleTxCache[module]?.data;
    if (!cached || cached.length === 0) {
      cached = await idbStorage.get<SimpleTransaction[]>(cacheKey, []);
      if (cached && cached.length > 0) {
        ctx.state.simpleTxCache[module] = { data: cached, timestamp: 0 };
      }
    }

    if (
      !forceFresh &&
      cached &&
      cached.length > 0 &&
      ctx.state.simpleTxCache[module]?.timestamp &&
      now - ctx.state.simpleTxCache[module].timestamp < 3000
    ) {
      return cached;
    }

    try {
      const { count, error: countErr } = await supabase
        .from(ctx.tables.simpleTransactions)
        .select('id', { count: 'exact', head: true })
        .eq('module', module);
      if (countErr) throw countErr;

      const total = count || 0;
      const pageSize = 1000;
      const numPages = Math.max(1, Math.ceil(total / pageSize));
      const promises = [];
      for (let i = 0; i < numPages; i++) {
        promises.push(
          withRetry(async () => {
            const { data, error } = await supabase
              .from(ctx.tables.simpleTransactions)
              .select(
                'id, timestamp, type, item_name, quantity, unit, supplier, recipient, officer, note, module'
              )
              .eq('module', module)
              .order('timestamp', { ascending: false })
              .order('id', { ascending: false })
              .range(i * pageSize, (i + 1) * pageSize - 1);
            if (error) throw error;
            return data || [];
          })
        );
      }

      const chunks = await Promise.all(promises);
      const allData = chunks.flat();

      const mapped: SimpleTransaction[] = (allData || []).map(t => ({
        id: t.id,
        timestamp: Number(t.timestamp) || 0,
        type: t.type,
        itemName: t.item_name,
        quantity: t.quantity,
        unit: t.unit,
        supplier: t.supplier,
        recipient: t.recipient,
        officer: t.officer,
        note: t.note,
        module: t.module,
      }));

      const fetchedIdSet = new Set(mapped.map(t => t.id));
      const pendingLocal: SimpleTransaction[] = [];
      ctx.state.offlineQueue.forEach(task => {
        if (
          task.plantCode === ctx.plant &&
          task.type === 'SIMPLE_TX' &&
          task.payload &&
          task.payload.module === module
        ) {
          const txItem = task.payload as SimpleTransaction;
          const isAlreadyInSupabase =
            fetchedIdSet.has(txItem.id) ||
            mapped.some(
              m =>
                m.itemName === txItem.itemName &&
                m.type === txItem.type &&
                Math.abs((Number(m.timestamp) || 0) - (Number(txItem.timestamp) || 0)) < 15000
            );
          if (!isAlreadyInSupabase && !pendingLocal.some(p => p.id === txItem.id)) {
            pendingLocal.push(txItem);
          }
        }
      });

      const merged = [...pendingLocal, ...mapped];
      merged.sort((a, b) => (Number(b.timestamp) || 0) - (Number(a.timestamp) || 0));

      ctx.state.simpleTxCache[module] = { data: merged, timestamp: now };
      idbStorage.set(cacheKey, merged);
      return merged;
    } catch {
      if (cached && cached.length > 0) return cached;
      return [];
    }
  },

  addSimpleTransaction: async (
    tx: SimpleTransaction,
    allowQueue = true,
    plant?: PlantCode,
    userId?: string
  ): Promise<SimpleTransaction> => {
    const ctx = resolveOpContext(plant, userId);
    delete ctx.state.simpleItemsCache[tx.module];

    const savedTx: SimpleTransaction = {
      id: tx.id || `tx-${Date.now()}-${Math.random().toString(36).substr(2, 5)}`,
      timestamp: tx.timestamp || Date.now(),
      type: tx.type,
      itemName: (tx.itemName || '').trim().toUpperCase(),
      quantity: Number(tx.quantity) || 0,
      unit: tx.unit || 'Pcs',
      supplier: tx.supplier || undefined,
      recipient: tx.recipient || undefined,
      officer: tx.officer,
      note: tx.note || undefined,
      module: tx.module,
    };

    const cacheKey = `${ctx.storageKeys.simpleTxPrefix}_${tx.module}`;
    const prevCached =
      ctx.state.simpleTxCache[tx.module]?.data ||
      (await idbStorage.get<SimpleTransaction[]>(cacheKey, []));
    const updated = [savedTx, ...prevCached.filter(t => t.id !== savedTx.id)];
    ctx.state.simpleTxCache[tx.module] = { data: updated, timestamp: Date.now() };
    await idbStorage.set(cacheKey, updated);

    try {
      try {
        const escapedItemName = escapeLikePattern(savedTx.itemName);
        await withRetry(
          async () => {
            // Pastikan item terdaftar di katalog bersama (dengan initial_stock: 0 jika baru,
            // tanpa pernah menimpa saldo PWK yang sudah ada)
            const { data: existingShared } = await supabase
              .from(SHARED_CATALOG_TABLES.simpleMasterItems)
              .select('id')
              .ilike('name', escapedItemName)
              .eq('module', savedTx.module)
              .maybeSingle();

            if (!existingShared) {
              await supabase.from(SHARED_CATALOG_TABLES.simpleMasterItems).insert({
                name: savedTx.itemName,
                unit: savedTx.unit,
                module: savedTx.module,
                initial_stock: 0,
              });
            }

            // Jika plant aktif bukan PWK, pastikan baris lokal di tabel plant aktif juga ada
            if (ctx.plant !== 'PWK') {
              const { data: existingPlant } = await supabase
                .from(ctx.tables.simpleMasterItems)
                .select('id')
                .ilike('name', escapedItemName)
                .eq('module', savedTx.module)
                .maybeSingle();

              if (!existingPlant) {
                await supabase.from(ctx.tables.simpleMasterItems).insert({
                  name: savedTx.itemName,
                  unit: savedTx.unit,
                  module: savedTx.module,
                  initial_stock: 0,
                });
              }
            }
          },
          2,
          200,
          5000
        );
      } catch (masterErr) {
        console.warn(`[DWH][${ctx.plant}] Registrasi simple master item warning:`, masterErr);
      }

      const payload = {
        timestamp: savedTx.timestamp,
        type: savedTx.type,
        item_name: savedTx.itemName,
        quantity: savedTx.quantity,
        unit: savedTx.unit,
        supplier: savedTx.supplier || null,
        recipient: savedTx.recipient || null,
        officer: savedTx.officer,
        note: savedTx.note || null,
        module: savedTx.module,
      };

      await withRetry(async () => {
        const { data, error = null } = await supabase
          .from(ctx.tables.simpleTransactions)
          .insert(payload)
          .select('id')
          .single();

        if (error) throw error;
        if (data?.id) {
          const oldTempId = savedTx.id;
          savedTx.id = data.id;
          if (oldTempId !== data.id) {
            const currentCached = ctx.state.simpleTxCache[savedTx.module]?.data || [];
            const synced = currentCached.map(t =>
              t.id === oldTempId ? { ...t, id: data.id } : t
            );
            ctx.state.simpleTxCache[savedTx.module] = { data: synced, timestamp: Date.now() };
            idbStorage.set(cacheKey, synced);
          }
        }
      });
    } catch (err) {
      console.error(`[DWH][${ctx.plant}] addSimpleTransaction error:`, err);
      if (allowQueue) {
        enqueueOffline(ctx, 'SIMPLE_TX', savedTx);
      } else {
        throw err;
      }
    }

    return savedTx;
  },

  // --- OFFLINE QUEUE FLUSH (ALWAYS SENDS TO TASK'S ORIGINAL PLANT!) ---
  flushOfflineQueue: async (): Promise<number> => {
    if (typeof navigator !== 'undefined' && !navigator.onLine) return 0;
    if (!activeContext.userId || activeContext.allowedPlants.length === 0) return 0;

    let totalProcessed = 0;

    for (const plantCode of activeContext.allowedPlants) {
      const ctx = resolveOpContext(plantCode, activeContext.userId);
      await ensureStateHydrated(ctx);
      const queue = ctx.state.offlineQueue;
      if (queue.length === 0) continue;

      const remaining: OfflineTask[] = [];
      for (const task of queue) {
        const taskPlant = isValidPlantCode(task.plantCode) ? task.plantCode : null;
        if (!taskPlant || !activeContext.allowedPlants.includes(taskPlant)) {
          // Do not flush unauthorized tasks or reroute them to another plant
          remaining.push(task);
          continue;
        }
        try {
          if (task.type === 'STOCK_ITEMS') {
            await db.addStockItems(task.payload, false, taskPlant, task.userId);
          } else if (task.type === 'LOGS') {
            await db.addLogEntries(task.payload, false, taskPlant, task.userId);
          } else if (task.type === 'SIMPLE_TX') {
            await db.addSimpleTransaction(task.payload, false, taskPlant, task.userId);
          } else if (task.type === 'UPDATE_STOCK_ITEM') {
            await db.updateStockItem(task.payload, false, taskPlant, task.userId);
          } else if (task.type === 'PRODUCT_BALANCE') {
            await db.updateProductBalance(
              task.payload.productName,
              task.payload.qtyChange,
              false,
              taskPlant,
              task.userId
            );
          }
          totalProcessed++;
        } catch (err: any) {
          const errMsg = String(err?.message || err);
          if (
            errMsg.includes('duplicate key') ||
            errMsg.includes('already exists') ||
            errMsg.includes('23505')
          ) {
            console.info(
              `[DWH Offline Queue][${taskPlant}] Task ${task.id} sudah ada di database, tandai selesai.`
            );
            totalProcessed++;
          } else {
            console.warn(
              `[DWH Offline Queue][${taskPlant}] Gagal memproses task ${task.id}:`,
              err
            );
            remaining.push(task);
          }
        }
      }

      savePlantOfflineQueue(ctx, remaining);
    }

    return totalProcessed;
  },

  getPendingOfflineCount: (plant?: PlantCode): number => {
    try {
      const ctx = resolveOpContext(plant);
      return ctx.state.offlineQueue.length;
    } catch {
      return 0;
    }
  },

  // --- OPNAME REQUESTS (PER PLANT) ---
  getOpnameRequests: async (forceFresh = false, plant?: PlantCode): Promise<OpnameRequest[]> => {
    const ctx = resolveOpContext(plant);
    const now = Date.now();
    if (
      !forceFresh &&
      ctx.state.cachedOpname &&
      now - ctx.state.lastOpnameFetch < 60000
    ) {
      return ctx.state.cachedOpname;
    }

    try {
      const { count } = await supabase
        .from(ctx.tables.opnameRequests)
        .select('id', { count: 'exact', head: true });
      const total = count || 0;
      const pageSize = 1000;
      const numPages = Math.max(1, Math.ceil(total / pageSize));

      const promises = [];
      for (let i = 0; i < numPages; i++) {
        promises.push(
          supabase
            .from(ctx.tables.opnameRequests)
            .select(
              'id, product_id, product_name, batch_code, system_qty, physical_qty, variance, note, is_initial_adj, reference_date, submitted_by, submitted_at, status'
            )
            .order('submitted_at', { ascending: false })
            .range(i * pageSize, (i + 1) * pageSize - 1)
            .then(r => r.data || [])
        );
      }

      const chunks = await Promise.all(promises);
      const allData = chunks.flat();

      const mapped: OpnameRequest[] = allData.map(r => ({
        id: r.id,
        productId: r.product_id,
        productName: r.product_name,
        batchCode: r.batch_code,
        systemQty: r.system_qty,
        physicalQty: r.physical_qty,
        variance: r.variance,
        note: r.note,
        isInitialStockAdjustment: r.is_initial_adj,
        referenceDate: r.reference_date,
        submittedBy: r.submitted_by,
        submittedAt: r.submitted_at,
        status: r.status,
      }));
      ctx.state.cachedOpname = mapped;
      ctx.state.lastOpnameFetch = now;
      return mapped;
    } catch {
      return ctx.state.cachedOpname || [];
    }
  },

  submitOpnameRequest: async (
    request: Partial<OpnameRequest>,
    plant?: PlantCode
  ): Promise<void> => {
    const ctx = resolveOpContext(plant);
    ctx.state.lastOpnameFetch = 0;
    const payload = {
      product_id: request.productId,
      product_name: request.productName,
      batch_code: request.batchCode,
      system_qty: request.systemQty,
      physical_qty: request.physicalQty,
      variance: request.variance,
      note: request.note,
      is_initial_adj: request.isInitialStockAdjustment,
      reference_date: request.referenceDate,
      submitted_by: request.submittedBy,
      submitted_at: Date.now(),
      status: 'PENDING',
    };
    const { error } = await supabase.from(ctx.tables.opnameRequests).insert(payload);
    if (error) throw error;
  },

  updateOpnameStatus: async (
    requestId: string,
    status: 'APPROVED' | 'REJECTED',
    plant?: PlantCode
  ): Promise<void> => {
    const ctx = resolveOpContext(plant);
    ctx.state.lastOpnameFetch = 0;
    const { error } = await supabase
      .from(ctx.tables.opnameRequests)
      .update({ status })
      .eq('id', requestId);
    if (error) throw error;
  },

  updateInitialStock: async (
    productId: string,
    newInitialQty: number,
    plant?: PlantCode
  ): Promise<void> => {
    const ctx = resolveOpContext(plant);
    ctx.state.productsCacheDirty = true;

    const { data: existing } = await supabase
      .from(ctx.tables.products)
      .select('id')
      .eq('id', productId)
      .maybeSingle();

    if (existing) {
      const { error } = await supabase
        .from(ctx.tables.products)
        .update({ initial_stock: newInitialQty })
        .eq('id', productId);
      if (error) throw error;
    } else if (ctx.plant !== 'PWK') {
      const { data: catalogProd, error: catErr } = await supabase
        .from(SHARED_CATALOG_TABLES.products)
        .select('id, name, category, unit, is_active')
        .eq('id', productId)
        .single();
      if (catErr || !catalogProd) throw catErr || new Error('Produk tidak ditemukan di katalog.');

      const { error: insErr } = await supabase.from(ctx.tables.products).upsert({
        id: catalogProd.id,
        name: catalogProd.name,
        category: catalogProd.category,
        unit: catalogProd.unit,
        initial_stock: newInitialQty,
        safety_stock: 0,
        stock: newInitialQty,
        is_active: catalogProd.is_active !== false,
      });
      if (insErr) throw insErr;
    } else {
      throw new Error('Produk tidak ditemukan.');
    }

    await db.recalculateProductStock(productId, ctx.plant);
  },
};

if (typeof window !== 'undefined') {
  window.addEventListener('online', () => {
    console.info('[DWH Offline Resilience] Perangkat kembali online, memproses antrean...');
    db.flushOfflineQueue();
  });
  setInterval(() => {
    if (typeof navigator !== 'undefined' && navigator.onLine) {
      db.flushOfflineQueue();
    }
  }, 20000);
}