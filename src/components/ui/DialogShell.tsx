import { AlertTriangle, Eye, EyeOff, Loader2, X } from 'lucide-react';
import { useEffect, useRef, useState, type InputHTMLAttributes, type ReactNode } from 'react';

interface ModalShellProps {
  open: boolean;
  onClose: () => void;
  title?: string;
  subtitle?: string;
  maxWidthClass?: string;
  variant?: 'modal' | 'sheet';
  zIndexClass?: string;
  children: ReactNode;
}

export function ModalShell({
  open,
  onClose,
  title,
  subtitle,
  maxWidthClass = 'max-w-md',
  variant = 'modal',
  zIndexClass = 'z-50',
  children,
}: ModalShellProps) {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCloseRef.current();
    };
    document.addEventListener('keydown', handleKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', handleKey);
      document.body.style.overflow = prevOverflow;
    };
  }, [open]);

  if (!open) return null;

  const isSheet = variant === 'sheet';

  return (
    <div
      className={`fixed inset-0 ${zIndexClass} bg-stone-950/55 flex ${
        isSheet ? 'items-end sm:items-center' : 'items-center'
      } justify-center ${isSheet ? 'sm:p-4' : 'p-4'} overflow-y-auto tp-backdrop`}
      role="dialog"
      aria-modal="true"
      aria-label={title || 'Dialog'}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className={`bg-white border border-[#E5E2DC] w-full ${maxWidthClass} ${
          isSheet
            ? 'rounded-t-2xl sm:rounded-xl max-h-[90vh] tp-sheet'
            : 'rounded-xl max-h-[90vh] tp-dialog'
        } flex flex-col overflow-hidden shadow-lg`}
      >
        {title && (
          <div className="px-4 sm:px-5 py-4 border-b border-[#E5E2DC] flex items-start justify-between gap-3 shrink-0">
            <div className="min-w-0 flex-1">
              <h3 className="text-base sm:text-lg font-display font-bold text-stone-900 leading-snug break-words">
                {title}
              </h3>
              {subtitle && (
                <p className="text-xs sm:text-[13px] text-stone-500 mt-1 leading-relaxed break-words">
                  {subtitle}
                </p>
              )}
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close dialog"
              className="w-8 h-8 -mr-1 -mt-0.5 inline-flex items-center justify-center rounded-lg text-stone-500 hover:text-stone-900 hover:bg-stone-100 cursor-pointer shrink-0"
            >
              <X className="w-4 h-4" strokeWidth={1.75} />
            </button>
          </div>
        )}
        <div className="overflow-y-auto overflow-x-hidden flex-1 min-w-0">{children}</div>
      </div>
    </div>
  );
}

interface ConfirmDialogProps {
  open: boolean;
  title: string;
  description: string;
  confirmLabel?: string;
  cancelLabel?: string;
  destructive?: boolean;
  loading?: boolean;
  onConfirm: () => void | Promise<void>;
  onCancel: () => void;
}

export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  destructive = true,
  loading = false,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  return (
    <ModalShell open={open} onClose={loading ? () => {} : onCancel} maxWidthClass="max-w-sm" zIndexClass="z-[70]">
      <div className="p-5 space-y-4">
        <div className="flex items-start gap-3">
          <div
            className={`w-9 h-9 rounded-lg flex items-center justify-center shrink-0 ${
              destructive ? 'bg-red-50 text-red-700' : 'bg-amber-50 text-amber-700'
            }`}
          >
            <AlertTriangle className="w-4 h-4" strokeWidth={1.75} />
          </div>
          <div className="min-w-0">
            <h3 className="text-sm font-display font-bold text-stone-900">{title}</h3>
            <p className="mt-1 text-xs text-stone-600 leading-relaxed">{description}</p>
          </div>
        </div>
        <div className="flex items-center justify-end gap-2 pt-2 border-t border-[#E5E2DC]">
          <button
            type="button"
            disabled={loading}
            onClick={onCancel}
            className="h-9 px-3.5 text-xs font-medium text-stone-700 bg-white border border-stone-300 hover:bg-stone-50 rounded-lg disabled:opacity-50 cursor-pointer"
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            disabled={loading}
            onClick={() => void onConfirm()}
            className={`h-9 px-3.5 text-xs font-semibold text-white rounded-lg inline-flex items-center gap-1.5 disabled:opacity-50 cursor-pointer ${
              destructive ? 'bg-red-700 hover:bg-red-800' : 'bg-[#15803D] hover:bg-[#166534]'
            }`}
          >
            {loading && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            {confirmLabel}
          </button>
        </div>
      </div>
    </ModalShell>
  );
}

interface PasswordInputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> {
  inputClassName?: string;
}

export function PasswordInput({ inputClassName = '', ...props }: PasswordInputProps) {
  const [visible, setVisible] = useState(false);

  return (
    <div className="relative">
      <input
        {...props}
        type={visible ? 'text' : 'password'}
        className={`w-full h-10 pl-3 pr-10 text-sm text-stone-900 bg-white border border-stone-300 rounded-lg focus:border-[#15803D] ${inputClassName}`}
      />
      <button
        type="button"
        onClick={() => setVisible((prev) => !prev)}
        aria-label={visible ? 'Hide password' : 'Show password'}
        aria-pressed={visible}
        className="absolute inset-y-0 right-0 w-10 inline-flex items-center justify-center text-stone-500 hover:text-stone-900 rounded-r-lg cursor-pointer"
      >
        {visible ? <EyeOff className="w-4 h-4" strokeWidth={1.75} /> : <Eye className="w-4 h-4" strokeWidth={1.75} />}
      </button>
    </div>
  );
}
