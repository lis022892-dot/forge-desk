// 后端注册表（纯函数，无 Electron 依赖）。
// 方法参考 OpenHands Agent Canvas 的「多后端统一描述 + 切换」思路
// （https://github.com/OpenHands/OpenHands，MIT）；本文件为自研实现，
// 不搬运其代码、不引入其依赖。见 docs/agent-backends.md。
import type {
  Account,
  AccountRuntime,
  BackendDescriptor,
  BackendHealthState,
  Cooldown,
} from './types';

export interface AccountStateLike {
  id: string;
  name: string;
  url: string;
  active: boolean;
  loggedOut: boolean;
  hasView: boolean;
}

export interface BackendRegistryInput {
  accounts: Account[];
  states: AccountStateLike[];
  runtimes: AccountRuntime[];
  cooldowns: Cooldown[];
  activeId: string | null;
  locked: boolean;
  fileRoots: string[];
  now?: number;
}

/** 固定控制能力：与 controlServer 现有端点一一对应，不含 shell / 任意 JS。 */
export const BACKEND_CAPABILITIES = ['switch', 'read', 'type', 'click', 'screenshot', 'files'] as const;

function hostnameOf(url: string): string | null {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return host || null;
  } catch {
    return null;
  }
}

/** 由 hostname 诚实派生 provider；认不出的就用 hostname 本身，不编造。 */
export function providerOf(url: string): string {
  const host = hostnameOf(url);
  if (!host) return 'web';
  if (host === 'muse.ai' || host.endsWith('.muse.ai')) return 'muse';
  if (host === 'grok.com' || host.endsWith('.grok.com') || host === 'x.ai' || host.endsWith('.x.ai')) return 'grok';
  if (host === 'chatgpt.com' || host.endsWith('.chatgpt.com') || host.endsWith('.openai.com')) return 'chatgpt';
  if (host === 'gemini.google.com') return 'gemini';
  if (host === 'doubao.com' || host.endsWith('.doubao.com')) return 'doubao';
  return host;
}

export function deriveBackends(input: BackendRegistryInput): BackendDescriptor[] {
  const now = input.now ?? Date.now();
  const stateById = new Map(input.states.map((s) => [s.id, s]));
  const runtimeById = new Map(input.runtimes.map((r) => [r.id, r]));
  const cooldownById = new Map(input.cooldowns.map((c) => [c.accountId, c]));

  return input.accounts.map((account) => {
    const state = stateById.get(account.id);
    const runtime = runtimeById.get(account.id);
    const cooldown = cooldownById.get(account.id);
    const cooldownEndsAt = cooldown && cooldown.endsAt > now ? cooldown.endsAt : null;
    const loggedOut = state?.loggedOut ?? runtime?.loggedOut ?? false;
    const hasView = state?.hasView ?? (runtime ? runtime.state === 'active' || runtime.state === 'background' : false);
    const host = hostnameOf(account.url);

    let healthState: BackendHealthState;
    if (input.locked) healthState = 'locked';
    else if (cooldownEndsAt !== null) healthState = 'cooldown';
    else if (loggedOut) healthState = 'logged-out';
    else if (runtime) healthState = runtime.state;
    else healthState = hasView ? 'background' : 'not-created';

    return {
      id: account.id,
      kind: 'web-account',
      provider: providerOf(account.url),
      displayName: account.name,
      url: account.url,
      active: account.id === input.activeId,
      capabilities: [...BACKEND_CAPABILITIES],
      sandbox: {
        level: 'account-partition',
        // 与 viewManager.ensureView 的 session partition 命名保持一致。
        partition: `persist:forge-acct-${account.id}`,
        // 诚实口径：只有账号 URL 的 hostname。页面实际可跳转登录域等，
        // 这里不冒充完整导航白名单。
        allowedHosts: host ? [host] : [],
        fileRoots: [...input.fileRoots],
        shell: false,
        evalJs: false,
      },
      health: {
        state: healthState,
        hasView,
        loggedOut,
        cooldownEndsAt,
        memoryMB: runtime?.memoryMB ?? null,
        lastCheckedAt: now,
      },
    };
  });
}
