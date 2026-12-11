import { useEffect } from "react";

export interface Undo {
  /** what just happened: "Оголошення сховано" */
  label: string;
  restore: () => void;
}

/** "Сховано · Повернути" for a few seconds after hiding a listing or blocking a seller */
export function UndoToast({ undo, onClose, ms = 6000 }: { undo: Undo | null; onClose: () => void; ms?: number }) {
  useEffect(() => {
    if (!undo) return;
    const t = setTimeout(onClose, ms);
    return () => clearTimeout(t);
  }, [undo, onClose, ms]);
  if (!undo) return null;
  return (
    <div className="toast" role="status">
      <span>{undo.label}</span>
      <button
        className="btn-ghost"
        onClick={() => {
          undo.restore();
          onClose();
        }}
      >
        Повернути
      </button>
    </div>
  );
}
