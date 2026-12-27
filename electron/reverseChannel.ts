// 逆向直连通道（仅小号试跑，2026-12-23 用户拍板：主号不碰、小号可以逆向试）。
// 双重硬门：groupLogic.channelFor 先判一次，这里执行前再判一次——
// tier 不是显式 'alt' 的账号（包括缺省/旧数据）直接抛错，绝不进入协议层。
// 协议适配器本体尚未接入：需要用户提供闲置小号并在其会话上试跑验证后才启用，
// 在此之前小号走 reverse 也只会得到明确的未配置错误，不会静默降级冒充成功。

import type { Account } from './types';

export class ReverseChannelBlocked extends Error {}

export async function sendViaReverse(account: Account, _text: string): Promise<{ ok: boolean; error?: string }> {
  if (account.tier !== 'alt') {
    throw new ReverseChannelBlocked(
      `账号「${account.name}」是主号（或未标记小号），逆向通道硬拦：主号只走网页隔离路线。`,
    );
  }
  return {
    ok: false,
    error: '小号逆向适配器未配置：需先用闲置小号试跑验证协议会话后启用（当前请关掉逆向开关走网页通道）',
  };
}
