import React from 'react';
import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function Card({ className, children }: { className?: string, children: React.ReactNode }) {
  return (
    <div className={cn("bg-white rounded-xl border border-gray-200 shadow-sm overflow-hidden", className)}>
      {children}
    </div>
  );
}

export function CardHeader({ title, icon, description }: { title: string, icon?: React.ReactNode, description?: string }) {
  return (
    <div className="px-6 py-4 border-b border-slate-800/50 bg-slate-900/50">
      <div className="flex items-center gap-2">
        {icon && <div className="text-blue-500">{icon}</div>}
        <h3 className="font-semibold text-slate-100">{title}</h3>
      </div>
      {description && <p className="text-sm text-slate-400 mt-1">{description}</p>}
    </div>
  );
}

export function CardContent({ className, children }: { className?: string, children: React.ReactNode }) {
  return (
    <div className={cn("p-6", className)}>
      {children}
    </div>
  );
}
