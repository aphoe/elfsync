export interface SerializedError {
  name?: string;
  message: string;
  code?: string;
  kind?: string;
}

export function serializeError(error: unknown): SerializedError {
  if (error && typeof error === 'object') {
    const anyError = error as { name?: string; message?: string; code?: string; kind?: string };
    return {
      ...(anyError.name ? { name: anyError.name } : {}),
      message: anyError.message ?? String(error),
      ...(anyError.code ? { code: anyError.code } : {}),
      ...(anyError.kind ? { kind: anyError.kind } : {}),
    };
  }
  return { message: String(error) };
}
