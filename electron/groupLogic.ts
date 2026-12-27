// 群聊协作编排纯逻辑（方法参考「叠号」四模式的产品形态，自研实现，不搬代码）。
// 红线（2026-12-23 用户拍板）：主号绝不逆向直连，只走网页隔离；闲置小号可试逆向通道。
// 本文件是分界的唯一判定处：channelFor() 对主号永远返回 'web'，调用方不得绕过。

export type GroupMode = 'parallel' | 'review' | 'relay' | 'commander';
export type AccountTier = 'main' | 'alt';
export type DispatchChannel = 'web' | 'reverse';

export interface GroupMember {
  id: string;
  name: string;
  tier?: AccountTier; // 缺省 = main（安全默认，旧数据一律按主号对待）
}

export interface GroupStep {
  accountId: string;
  name: string;
  role: string;
  channel: DispatchChannel;
  /** 含 {{prev}} 占位时，执行层用上一步抓到的回复文本替换后再发送。 */
  prompt: string;
  dependsOnPrev: boolean;
}

/** 逆向通道硬门：只有显式标记为小号（alt）且用户为本次群聊开启逆向时才放行。 */
export function channelFor(member: GroupMember, reverseEnabled: boolean): DispatchChannel {
  if (!reverseEnabled) return 'web';
  return member.tier === 'alt' ? 'reverse' : 'web';
}

/** 解析 @点名：@全体/@all = 全部成员；@名字 = 指定成员；无 @ = 全部成员。返回命中的成员与去掉 @ 后的正文。 */
export function parseMentions(
  text: string,
  members: GroupMember[],
): { targets: GroupMember[]; body: string } {
  const mentioned = new Set<string>();
  let all = false;
  const body = text.replace(/@([^\s@]+)/g, (whole, token: string) => {
    if (token === '全体' || token.toLowerCase() === 'all') {
      all = true;
      return '';
    }
    const hit = members.find((m) => m.name === token);
    if (hit) {
      mentioned.add(hit.id);
      return '';
    }
    return whole; // 不是成员名的 @ 原样保留在正文里
  }).trim();
  const targets = all || mentioned.size === 0 ? members : members.filter((m) => mentioned.has(m.id));
  return { targets, body: body || text.trim() };
}

const PREV = '{{prev}}';

/** 按模式生成派活计划。members 顺序即角色顺序（第一个为作者/指挥官）。 */
export function buildPlan(
  mode: GroupMode,
  members: GroupMember[],
  prompt: string,
  reverseEnabled = false,
): GroupStep[] {
  if (members.length === 0) return [];
  const step = (m: GroupMember, role: string, p: string, dependsOnPrev: boolean): GroupStep => ({
    accountId: m.id,
    name: m.name,
    role,
    channel: channelFor(m, reverseEnabled),
    prompt: p,
    dependsOnPrev,
  });
  switch (mode) {
    case 'parallel':
      return members.map((m) => step(m, '并行', prompt, false));
    case 'review':
      return members.map((m, i) =>
        i === 0
          ? step(m, '作者', prompt, false)
          : step(
              m,
              '评审',
              `请评审下面这份产出，指出问题并给出修改版。原任务：${prompt}\n\n待评审产出：\n${PREV}`,
              true,
            ),
      );
    case 'relay':
      return members.map((m, i) =>
        i === 0
          ? step(m, '接力·起步', prompt, false)
          : step(
              m,
              `接力·第${i + 1}棒`,
              `接力任务：${prompt}\n\n上一棒的产出如下，请在此基础上继续推进，不要重复已完成部分：\n${PREV}`,
              true,
            ),
      );
    case 'commander':
      return members.map((m, i) =>
        i === 0
          ? step(
              m,
              '指挥官',
              `你是本群指挥官。任务：${prompt}\n请拆成可分派的子任务清单（编号、每条一句话、可独立执行），不要自己做完全部。`,
              false,
            )
          : step(
              m,
              '执行',
              `总任务：${prompt}\n\n指挥官拆出的子任务清单如下，请认领其中与你序号对应的一条并完成，产出直接给结果：\n${PREV}`,
              true,
            ),
      );
  }
}

export function fillPrev(prompt: string, prev: string): string {
  return prompt.split(PREV).join(prev || '（上一步未抓到回复文本，请按原任务自行完成）');
}

/** 账号卡额度展示（手动维护，不走协议拉取）：返回一行文案或 null。 */
export function quotaLine(
  quotaNote: string | undefined,
  resetAt: number | undefined,
  now: number,
): string | null {
  const parts: string[] = [];
  if (quotaNote?.trim()) parts.push(`额度 ${quotaNote.trim()}`);
  if (resetAt && resetAt > 0) {
    const d = new Date(resetAt);
    const label = `${d.getMonth() + 1}月${d.getDate()}日 ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    if (resetAt <= now) parts.push(`重置时间已过（${label}）`);
    else {
      const mins = Math.round((resetAt - now) / 60000);
      const rel = mins >= 1440 ? `${Math.floor(mins / 1440)}天后` : mins >= 60 ? `${Math.floor(mins / 60)}小时后` : `${mins}分钟后`;
      parts.push(`${label} 重置（${rel}）`);
    }
  }
  return parts.length ? parts.join(' · ') : null;
}
