import type { EngineBridge } from '../engine-bridge';
import type { AuthService } from '../oauth';
import type { SecureStore } from '../secure-store';
import type { WindowManager } from '../window-manager';
import type { AppConfig } from '../config';

export interface ApiContext {
  config: AppConfig;
  secureStore: SecureStore;
  auth: AuthService;
  engine: EngineBridge;
  windows: WindowManager;
}
