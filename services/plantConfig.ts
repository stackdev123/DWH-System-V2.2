import { PlantCode } from '../types.ts';

export type { PlantCode };

export interface PlantInfo {
  code: PlantCode;
  name: string;
  label: string;
  description: string;
  badgeColor: string;
}

export const PLANTS: Record<PlantCode, PlantInfo> = {
  PWK: {
    code: 'PWK',
    name: 'Purwakarta',
    label: 'Plant Purwakarta',
    description: 'Operasional Dry Warehouse Purwakarta',
    badgeColor: 'red',
  },
  BDG: {
    code: 'BDG',
    name: 'Bandung',
    label: 'Plant Bandung',
    description: 'Operasional Dry Warehouse Bandung',
    badgeColor: 'blue',
  },
} as const;

export const VALID_PLANT_CODES: readonly PlantCode[] = ['PWK', 'BDG'] as const;

export function isValidPlantCode(code: unknown): code is PlantCode {
  return typeof code === 'string' && (VALID_PLANT_CODES as readonly string[]).includes(code);
}

export function assertValidPlantCode(code: unknown): PlantCode {
  if (!isValidPlantCode(code)) {
    throw new Error('Plant aktif belum ditentukan atau tidak valid. Pilih plant terlebih dahulu.');
  }
  return code;
}

export interface PlantTableMap {
  readonly products: string;
  readonly stockItems: string;
  readonly logs: string;
  readonly simpleMasterItems: string;
  readonly simpleTransactions: string;
  readonly opnameRequests: string;
}

export const PLANT_TABLES: Record<PlantCode, PlantTableMap> = {
  PWK: {
    products: 'products',
    stockItems: 'stock_items',
    logs: 'logs',
    simpleMasterItems: 'simple_master_items',
    simpleTransactions: 'simple_transactions',
    opnameRequests: 'opname_requests',
  },
  BDG: {
    products: 'products_bdg',
    stockItems: 'stock_items_bdg',
    logs: 'logs_bdg',
    simpleMasterItems: 'simple_master_items_bdg',
    simpleTransactions: 'simple_transactions_bdg',
    opnameRequests: 'opname_requests_bdg',
  },
} as const;

export const SHARED_TABLES = {
  users: 'users',
  userPlantAccess: 'user_plant_access',
} as const;

// Katalog bersama (Opsi 1): menggunakan tabel katalog PWK existing tanpa mengubah nama/data saldo PWK.
// Saldo (initial_stock, safety_stock, stock) tetap terpisah di tabel masing-masing plant (PLANT_TABLES).
export const SHARED_CATALOG_TABLES = {
  products: 'products',
  simpleMasterItems: 'simple_master_items',
} as const;

export const PLANT_RPCS = {
  shared: {
    authenticateUser: 'dwh_authenticate_user',
    getMyPlantAccess: 'dwh_get_my_plant_access',
    setUserPlantAccess: 'dwh_set_user_plant_access',
    renameProductCascade: 'dwh_rename_product_cascade',
    createUser: 'dwh_create_user',
    updateUserAccess: 'dwh_update_user_access',
    deleteUser: 'dwh_delete_user',
  },
  PWK: {},
  BDG: {},
} as const;

export function getPlantTables(plant: PlantCode | null | undefined): PlantTableMap {
  const validPlant = assertValidPlantCode(plant);
  return PLANT_TABLES[validPlant];
}

export function getPlantInfo(plant: PlantCode | null | undefined): PlantInfo {
  const validPlant = assertValidPlantCode(plant);
  return PLANTS[validPlant];
}

export function normalizeStorageSegment(value: string | number | null | undefined): string {
  const raw = String(value ?? 'anon').trim().toLowerCase();
  return raw.replace(/[^a-z0-9_-]/g, '_') || 'anon';
}

export interface PlantStorageKeys {
  products: string;
  stock: string;
  logs: string;
  offlineQueue: string;
  simpleItemsPrefix: string;
  simpleTxPrefix: string;
  prPlan: string;
  lastMorningReport: string;
}

export function getPlantStorageKeys(plant: PlantCode, userId: string | number): PlantStorageKeys {
  const validPlant = assertValidPlantCode(plant);
  const safeUser = normalizeStorageSegment(userId);
  const prefix = `bsi_dwh_${validPlant}_${safeUser}`;
  return {
    products: `${prefix}_products`,
    stock: `${prefix}_stock`,
    logs: `${prefix}_logs`,
    offlineQueue: `${prefix}_offline_queue`,
    simpleItemsPrefix: `${prefix}_s_items`,
    simpleTxPrefix: `${prefix}_s_tx`,
    prPlan: `${prefix}_packaging_pr_plan`,
    lastMorningReport: `${prefix}_last_morning_report_date`,
  };
}

export function getLastSelectedPlantKey(userId: string | number): string {
  return `bsi_dwh_last_plant_${normalizeStorageSegment(userId)}`;
}

export function getRealtimeChannelName(plant: PlantCode, scope: string): string {
  const validPlant = assertValidPlantCode(plant);
  const safeScope = normalizeStorageSegment(scope);
  return `dwh-realtime-${validPlant}-${safeScope}`;
}

export function getPresenceChannelName(plant: PlantCode): string {
  const validPlant = assertValidPlantCode(plant);
  return `dwh-presence-${validPlant}`;
}
