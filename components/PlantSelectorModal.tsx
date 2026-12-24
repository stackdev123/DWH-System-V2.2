import React from 'react';
import { PlantCode, User } from '../types.ts';
import { PLANTS } from '../services/plantConfig.ts';
import { Building2, ArrowRight, LogOut, ShieldCheck, RefreshCw } from 'lucide-react';

interface PlantSelectorModalProps {
  user: User;
  allowedPlants: PlantCode[];
  onSelectPlant: (plant: PlantCode) => void;
  onLogout: () => void;
  isLoading?: boolean;
  error?: string | null;
}

const PlantSelectorModal: React.FC<PlantSelectorModalProps> = ({
  user,
  allowedPlants,
  onSelectPlant,
  onLogout,
  isLoading = false,
  error = null,
}) => {
  return (
    <div className="min-h-screen bg-slate-950 flex items-center justify-center p-6 relative overflow-hidden">
      <div className="absolute top-[-10%] left-[-10%] w-[40%] h-[40%] bg-red-600/10 blur-[120px] rounded-full"></div>
      <div className="absolute bottom-[-10%] right-[-10%] w-[40%] h-[40%] bg-blue-600/10 blur-[120px] rounded-full"></div>

      <div className="w-full max-w-2xl animate-in fade-in zoom-in duration-300 relative z-10">
        <div className="bg-white/5 backdrop-blur-xl border border-white/10 p-6 sm:p-8 rounded-[2.5rem] shadow-2xl">
          <div className="flex flex-col items-center text-center mb-8">
            <img
              src="logo2.png"
              alt="BSI Logo"
              className="w-16 h-16 object-contain mb-4 drop-shadow-[0_0_15px_rgba(220,38,38,0.3)]"
              onError={(e) => {
                (e.target as HTMLImageElement).style.display = 'none';
              }}
            />
            <span className="text-[10px] font-black text-red-500 uppercase tracking-[0.2em]">
              Dry Warehouse Management System
            </span>
            <h1 className="text-xl sm:text-2xl font-black text-white uppercase tracking-tighter mt-1">
              Pilih Lokasi Plant
            </h1>
            <div className="mt-3 inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-white/5 border border-white/10">
              <ShieldCheck size={14} className="text-emerald-400" />
              <span className="text-[10px] font-black text-slate-300 uppercase tracking-wider">
                {user.username} • {user.role}
              </span>
            </div>
          </div>

          {error && (
            <div className="mb-6 bg-red-500/10 border border-red-500/30 p-4 rounded-2xl text-red-300 text-xs font-bold text-center">
              {error}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            {allowedPlants.map((code) => {
              const info = PLANTS[code];
              const isBandung = code === 'BDG';
              return (
                <button
                  key={code}
                  type="button"
                  disabled={isLoading}
                  onClick={() => onSelectPlant(code)}
                  className={`group text-left p-6 rounded-3xl border transition-all active:scale-[0.98] disabled:opacity-50 relative overflow-hidden ${
                    isBandung
                      ? 'bg-blue-500/10 border-blue-400/30 hover:bg-blue-500/20 hover:border-blue-400/60'
                      : 'bg-red-500/10 border-red-400/30 hover:bg-red-500/20 hover:border-red-400/60'
                  }`}
                >
                  <div className="flex items-start justify-between mb-4">
                    <div
                      className={`w-12 h-12 rounded-2xl flex items-center justify-center text-white shadow-lg ${
                        isBandung ? 'bg-blue-600' : 'bg-red-600'
                      }`}
                    >
                      <Building2 size={24} />
                    </div>
                    <span
                      className={`text-[10px] font-black font-mono uppercase px-2.5 py-1 rounded-lg border ${
                        isBandung
                          ? 'bg-blue-500/20 text-blue-200 border-blue-400/30'
                          : 'bg-red-500/20 text-red-200 border-red-400/30'
                      }`}
                    >
                      {code}
                    </span>
                  </div>

                  <h2 className="text-lg font-black text-white uppercase tracking-tight">
                    {info.name}
                  </h2>
                  <p className="text-[11px] font-bold text-slate-300 mt-1 leading-relaxed">
                    {info.description}
                  </p>

                  <div
                    className={`mt-5 flex items-center gap-2 text-[10px] font-black uppercase tracking-widest ${
                      isBandung ? 'text-blue-300' : 'text-red-300'
                    }`}
                  >
                    {isLoading ? (
                      <>
                        <RefreshCw size={14} className="animate-spin" />
                        <span>Membuka...</span>
                      </>
                    ) : (
                      <>
                        <span>Masuk ke {info.label}</span>
                        <ArrowRight size={14} className="group-hover:translate-x-1 transition-transform" />
                      </>
                    )}
                  </div>
                </button>
              );
            })}
          </div>

          <div className="mt-6 pt-5 border-t border-white/10 flex justify-center">
            <button
              type="button"
              disabled={isLoading}
              onClick={onLogout}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-xl text-[10px] font-black uppercase tracking-widest text-slate-400 hover:text-white hover:bg-white/10 transition-all"
            >
              <LogOut size={14} />
              Ganti Akun / Keluar
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

export default PlantSelectorModal;
