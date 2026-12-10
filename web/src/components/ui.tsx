"use client";

import { useEffect, type ReactNode } from "react";

export function Modal({
  title,
  children,
  onClose,
  actions,
}: {
  title: string;
  children: ReactNode;
  onClose: () => void;
  actions: ReactNode;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-stone-900/40 px-4" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="w-full max-w-md rounded-xl bg-white p-5 shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 className="text-base font-semibold text-stone-900">{title}</h2>
        <div className="mt-2 text-sm text-stone-600">{children}</div>
        <div className="mt-5 flex flex-wrap justify-end gap-2">{actions}</div>
      </div>
    </div>
  );
}

const base = "rounded-md px-3 py-1.5 text-sm font-medium disabled:opacity-50";
export const btn = {
  primary: `${base} bg-teal-800 text-white hover:bg-teal-900`,
  danger: `${base} bg-red-700 text-white hover:bg-red-800`,
  ghost: `${base} text-stone-700 hover:bg-stone-100`,
  outline: `${base} border border-stone-300 text-stone-700 hover:bg-stone-50`,
};

export function Badge({ tone, children }: { tone: "green" | "amber" | "red" | "stone" | "blue"; children: ReactNode }) {
  const tones = {
    green: "bg-emerald-50 text-emerald-800 ring-emerald-600/20",
    amber: "bg-amber-50 text-amber-800 ring-amber-600/20",
    red: "bg-red-50 text-red-800 ring-red-600/20",
    stone: "bg-stone-100 text-stone-700 ring-stone-500/20",
    blue: "bg-sky-50 text-sky-800 ring-sky-600/20",
  };
  return (
    <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium ring-1 ring-inset ${tones[tone]}`}>
      {children}
    </span>
  );
}

export function Spinner({ className = "h-3 w-3" }: { className?: string }) {
  return <span className={`inline-block animate-spin rounded-full border-2 border-current border-t-transparent ${className}`} />;
}
