import { useState } from 'react';
import { Info, RotateCw } from 'lucide-react';

export default function FlipCard({ children, infoTitle, infoText, infoIcon: InfoIcon, containerClassName = '' }) {
  const [isFlipped, setIsFlipped] = useState(false);

  return (
    <div className={`relative group ${containerClassName}`}>
      <div className="w-full h-full transition-all duration-300">
        {!isFlipped && (
          <div className="w-full h-full relative z-10">
            {children}
            <button
              onClick={() => setIsFlipped(true)}
              className="absolute top-2 right-2 p-1.5 bg-slate-100/80 hover:bg-teal-100 text-slate-400 hover:text-teal-600 rounded-full backdrop-blur-sm transition-all z-20 opacity-0 group-hover:opacity-100 shadow-sm no-print"
              title="What is this?"
            >
              <Info className="w-4 h-4" />
            </button>
          </div>
        )}

        {isFlipped && (
          <div className="w-full h-full bg-slate-50 border border-slate-200 rounded-xl p-4 flex flex-col justify-center items-center text-center shadow-inner z-0 overflow-y-auto no-print flex-1 min-h-0">
            <button
              onClick={() => setIsFlipped(false)}
              className="absolute top-2 right-2 p-1.5 bg-slate-200 hover:bg-slate-300 text-slate-600 rounded-full transition-colors z-20"
              title="Go back"
            >
              <RotateCw className="w-4 h-4" />
            </button>

            <div className="w-10 h-10 bg-teal-100 text-teal-600 rounded-full flex items-center justify-center mb-3 shrink-0">
              {InfoIcon ? <InfoIcon className="w-5 h-5" /> : <Info className="w-5 h-5" />}
            </div>
            <h4 className="font-bold text-slate-800 text-sm mb-1">{infoTitle}</h4>
            <p className="text-xs text-slate-600 leading-relaxed max-w-[90%]">{infoText}</p>
          </div>
        )}
      </div>
    </div>
  );
}
