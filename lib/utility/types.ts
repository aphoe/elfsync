export interface ParentPortLike {
  on(event: 'message', listener: (event: { data: unknown }) => void): void;
  postMessage(message: unknown): void;
}

export interface EngineHostConfig {
  profileDir: string;
  drive:
    | { kind: 'fake'; dir: string; rootName: string }
    | { kind: 'google'; rootName: string; clientId?: string };
  deviceName: string;
  deviceId?: string;
  quietMs?: number;
  kdfFast?: boolean;
  autoStartTimers?: boolean;
}

export type RpcMessage =
  | { channel: 'elfsync-rpc'; type: 'request'; id: number; method: string; params?: unknown }
  | { channel: 'elfsync-rpc'; type: 'callback-response'; id: number; result?: unknown; error?: unknown };
