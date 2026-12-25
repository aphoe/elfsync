import type { AuthStatus } from '../../common/api';
import type { ApiContext } from './types';

export async function getAuthStatus(ctx: ApiContext): Promise<AuthStatus> {
  return ctx.auth.status();
}

export async function signIn(ctx: ApiContext): Promise<AuthStatus> {
  const next = await ctx.auth.signIn();
  await ctx.engine.call('setAccount', { account: next.account }).catch(() => undefined);
  return next;
}

export async function signOut(ctx: ApiContext): Promise<AuthStatus> {
  const next = await ctx.auth.signOut();
  await ctx.engine.call('setAccount', { account: { signedIn: false } }).catch(() => undefined);
  return next;
}
