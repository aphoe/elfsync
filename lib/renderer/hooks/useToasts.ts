import { useCallback, useRef, useState } from 'react';
import type { ToastItem } from '../components/feedback';

let toastCounter = 0;

export function useToasts(): {
  toasts: ToastItem[];
  showToast: (toast: Omit<ToastItem, 'id'>) => void;
  dismissToast: (id: string) => void;
} {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const dismissTimers = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());

  const dismissToast = useCallback((id: string): void => {
    const timer = dismissTimers.current.get(id);
    if (timer) clearTimeout(timer);
    dismissTimers.current.delete(id);
    setToasts((current) => current.filter((toast) => toast.id !== id));
  }, []);

  const showToast = useCallback(
    (toast: Omit<ToastItem, 'id'>): void => {
      toastCounter += 1;
      const id = `toast-${Date.now()}-${toastCounter}`;
      setToasts((current) => [...current.slice(-4), { ...toast, id }]);
      const timer = setTimeout(() => dismissToast(id), 6500);
      dismissTimers.current.set(id, timer);
    },
    [dismissToast],
  );

  return { toasts, showToast, dismissToast };
}
