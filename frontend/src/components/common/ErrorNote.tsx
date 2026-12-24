import { AlertTriangle, X } from "lucide-react";
import { cn } from "../../utils/cn";

interface ErrorNoteProps {
  message: string;
  onDismiss?: () => void;
  className?: string;
}

export function ErrorNote({ message, onDismiss, className }: ErrorNoteProps) {
  return (
    <div
      role="alert"
      className={cn(
        "flex items-start gap-2.5 rounded-lg border border-danger/30 bg-danger/10 px-3.5 py-2.5 text-sm text-danger",
        className,
      )}
    >
      <AlertTriangle size={16} className="mt-0.5 shrink-0" />
      <p className="min-w-0 flex-1 leading-snug">{message}</p>
      {onDismiss && (
        <button
          type="button"
          aria-label="Dismiss"
          onClick={onDismiss}
          className="shrink-0 rounded p-0.5 text-danger/80 hover:bg-danger/15 hover:text-danger"
        >
          <X size={14} />
        </button>
      )}
    </div>
  );
}
