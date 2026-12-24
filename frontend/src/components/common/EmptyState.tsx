import type { ReactNode } from "react";
import { cn } from "../../utils/cn";

interface EmptyStateProps {
  icon: ReactNode;
  title: string;
  description?: string;
  action?: ReactNode;
  compact?: boolean;
  className?: string;
}

export function EmptyState({ icon, title, description, action, compact, className }: EmptyStateProps) {
  return (
    <div
      className={cn(
        "flex flex-col items-center justify-center rounded-xl border border-dashed border-border text-center",
        compact ? "gap-1.5 px-5 py-6" : "gap-2 px-6 py-14",
        className,
      )}
    >
      <div
        className={cn(
          "mb-1 flex items-center justify-center rounded-full bg-panel-2 text-muted",
          compact ? "h-9 w-9" : "h-12 w-12",
        )}
      >
        {icon}
      </div>
      <h3 className={cn("font-medium text-text", compact ? "text-sm" : "text-base")}>{title}</h3>
      {description && (
        <p className={cn("max-w-md text-muted", compact ? "text-xs leading-relaxed" : "text-sm leading-relaxed")}>
          {description}
        </p>
      )}
      {action && <div className="mt-3">{action}</div>}
    </div>
  );
}
