import React, { createContext, useContext, useMemo, useState, useCallback } from 'react';
import { PlantCode } from '../types.ts';
import {
  PlantInfo,
  PlantTableMap,
  PLANTS,
  getPlantTables,
  isValidPlantCode,
} from '../services/plantConfig.ts';

interface PlantContextValue {
  activePlant: PlantCode | null;
  activePlantInfo: PlantInfo | null;
  allowedPlants: PlantCode[];
  isSwitchingPlant: boolean;
  hasUnsavedChanges: boolean;
  setHasUnsavedChanges: (dirty: boolean) => void;
  getTables: () => PlantTableMap;
  switchPlant: (target: PlantCode) => Promise<void>;
}

const PlantContext = createContext<PlantContextValue | undefined>(undefined);

interface PlantProviderProps {
  activePlant: PlantCode | null;
  allowedPlants: PlantCode[];
  isSwitchingPlant: boolean;
  onSwitchPlant: (target: PlantCode) => Promise<void>;
  children: React.ReactNode;
}

export const PlantProvider: React.FC<PlantProviderProps> = ({
  activePlant,
  allowedPlants,
  isSwitchingPlant,
  onSwitchPlant,
  children,
}) => {
  const [hasUnsavedChanges, setHasUnsavedChanges] = useState(false);

  const activePlantInfo = useMemo(
    () => (isValidPlantCode(activePlant) ? PLANTS[activePlant] : null),
    [activePlant]
  );

  const getTables = useCallback(() => {
    return getPlantTables(activePlant);
  }, [activePlant]);

  const switchPlant = useCallback(
    async (target: PlantCode) => {
      if (!isValidPlantCode(target)) return;
      if (target === activePlant) return;
      if (!allowedPlants.includes(target)) {
        throw new Error(`Anda tidak memiliki akses ke ${PLANTS[target].label}.`);
      }
      if (hasUnsavedChanges) {
        const confirmed = window.confirm(
          `Terdapat perubahan form yang belum tersimpan. Yakin ingin berpindah ke ${PLANTS[target].label}?`
        );
        if (!confirmed) return;
        setHasUnsavedChanges(false);
      }
      await onSwitchPlant(target);
    },
    [activePlant, allowedPlants, hasUnsavedChanges, onSwitchPlant]
  );

  const value = useMemo<PlantContextValue>(
    () => ({
      activePlant,
      activePlantInfo,
      allowedPlants,
      isSwitchingPlant,
      hasUnsavedChanges,
      setHasUnsavedChanges,
      getTables,
      switchPlant,
    }),
    [activePlant, activePlantInfo, allowedPlants, isSwitchingPlant, hasUnsavedChanges, getTables, switchPlant]
  );

  return <PlantContext.Provider value={value}>{children}</PlantContext.Provider>;
};

export function usePlant(): PlantContextValue {
  const ctx = useContext(PlantContext);
  if (!ctx) {
    throw new Error('usePlant harus digunakan di dalam PlantProvider.');
  }
  return ctx;
}
