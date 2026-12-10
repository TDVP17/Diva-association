"use client";

import { useState } from "react";

interface DescriptionPillProps {
  description: string;
  label: string;
  className?: string;
  variant?: "pill" | "link";
  showArrow?: boolean;
}

export function DescriptionPill({
  description,
  label,
  className = "",
  variant = "pill",
  showArrow = false,
}: DescriptionPillProps) {
  const [isOpen, setIsOpen] = useState(false);

  return (
    <div className={`relative z-20 ${variant === "link" ? "mt-0.5" : "my-1 max-w-md"} ${className}`}>
      <button
        type="button"
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setIsOpen((prev) => !prev);
        }}
        className={
          variant === "link"
            ? "cursor-pointer inline-flex items-center gap-1 text-xs font-semibold text-emerald-600 hover:text-emerald-700 hover:underline transition-colors shrink-0"
            : "cursor-pointer inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-emerald-50 text-emerald-800 border border-emerald-200/80 font-medium text-[11px] hover:bg-emerald-100 transition-colors shadow-2xs"
        }
        aria-expanded={isOpen}
      >
        {variant !== "link" && <span className="text-[12px]">✨</span>}
        <span>{label}</span>
        {showArrow && <span aria-hidden="true">→</span>}
      </button>
      {isOpen && (
        <div
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
          }}
          className="font-body-sm text-xs text-slate-700 mt-1.5 bg-slate-50 p-2.5 rounded-xl border border-slate-200/80 leading-relaxed shadow-sm whitespace-pre-line text-left"
        >
          {description}
        </div>
      )}
    </div>
  );
}
