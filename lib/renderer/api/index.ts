export function invoke<T = unknown>(method: string, params?: unknown): Promise<T> {
  return window.elfsync.invoke<T>(method, params);
}

export function errorText(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error;
  return 'Something went wrong. Please try again.';
}
