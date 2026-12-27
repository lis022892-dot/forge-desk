import { useEffect, useState } from 'react';
import type { Account } from './types';

const api = window.forgeDesk;

type Mode = 'parallel' | 'review' | 'relay' | 'commander';
const MODES: { id: Mode; label: string; hint: string }[] = [
  { id: 'parallel', label: '并行', hint: '同一句话并发群发给所有成员，各答各的' },
  { id: 'review', label: '评审', hint: '第一个成员先产出，其余依次评审改稿' },
  { id: 'relay', label: '接力', hint: '按顺序一棒接一棒，上一棒产出喂给下一棒' },
  { id: 'commander', label: '指挥官', hint: '第一个成员拆子任务，其余认领执行' },
];

interface StepLog {
  accountId: string;
  name: string;
  role: string;
  channel: string;
  status: 'running' | 'done' | 'failed';
  attempts?: number;
  error?: string;
  reply?: string;
}

export default function GroupChat({
  accounts,
  onClose,
  showToast,
}: {
  accounts: Account[];
  onClose: () => void;
  showToast: (m: string) => void;
}) {
  const [mode, setMode] = useState<Mode>('parallel');
  const [selected, setSelected] = useState<string[]>(accounts.map((a) => a.id));
  const [prompt, setPrompt] = useState('');
  const [reverse, setReverse] = useState(false);
  const [busy, setBusy] = useState(false);
  const [logs, setLogs] = useState<StepLog[]>([]);

  useEffect(() => {
    const off = api.onGroupEvent((raw) => {
      const ev = raw as { type: string } & Partial<StepLog> & { ok?: boolean };
      if (ev.type === 'step-start' && ev.accountId) {
        setLogs((prev) => [
          ...prev,
          { accountId: ev.accountId!, name: ev.name ?? '', role: ev.role ?? '', channel: ev.channel ?? 'web', status: 'running' },
        ]);
      } else if (ev.type === 'step-retry' && ev.accountId) {
        setLogs((prev) => {
          const next = [...prev];
          for (let i = next.length - 1; i >= 0; i--) {
            if (next[i].accountId === ev.accountId && next[i].status === 'running') {
              next[i] = { ...next[i], attempts: ev.attempts };
              break;
            }
          }
          return next;
        });
      } else if (ev.type === 'step-done' && ev.accountId) {
        setLogs((prev) => {
          const next = [...prev];
          for (let i = next.length - 1; i >= 0; i--) {
            if (next[i].accountId === ev.accountId && next[i].status === 'running') {
              next[i] = { ...next[i], status: ev.ok ? 'done' : 'failed', attempts: ev.attempts, error: ev.error, reply: ev.reply };
              break;
            }
          }
          return next;
        });
      }
    });
    return off;
  }, []);

  const toggle = (id: string) =>
    setSelected((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));

  const send = async () => {
    if (!prompt.trim() || selected.length === 0 || busy) return;
    setBusy(true);
    setLogs([]);
    try {
      const res = (await api.dispatchGroup({ mode, memberIds: selected, prompt, reverseEnabled: reverse })) as {
        ok: boolean;
        error?: string;
        steps?: { ok: boolean; attempts?: number }[];
      };
      const steps = res.steps ?? [];
      const okCount = steps.filter((s) => s.ok).length;
      const retried = steps.filter((s) => (s.attempts ?? 1) > 1).length;
      showToast(
        steps.length
          ? `群聊派活回执：${okCount}/${steps.length} 成功${retried ? `，${retried} 个重试过` : ''}`
          : res.ok
            ? '群聊派活完成'
            : `群聊派活有失败：${res.error ?? '看日志'}`,
      );
    } finally {
      setBusy(false);
    }
  };

  const altCount = accounts.filter((a) => selected.includes(a.id) && a.tier === 'alt').length;

  return (
    <div className="modal-mask" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()} style={{ width: 640, maxHeight: '88vh', overflowY: 'auto' }}>
        <h3>多 AI 群聊</h3>
        <div className="row" style={{ flexWrap: 'wrap', gap: 6 }}>
          {MODES.map((m) => (
            <button key={m.id} className={mode === m.id ? 'gold' : undefined} onClick={() => setMode(m.id)}>
              {m.label}
            </button>
          ))}
        </div>
        <div style={{ color: 'var(--muted)', fontSize: 12, margin: '6px 0 10px' }}>
          {MODES.find((m) => m.id === mode)?.hint}。成员顺序即角色顺序（第一个为作者/指挥官）。
        </div>
        <div className="field">
          <label>成员（勾选参与，顺序按账号列表）</label>
          <div className="row" style={{ flexWrap: 'wrap', gap: 6 }}>
            {accounts.map((a) => (
              <button key={a.id} className={selected.includes(a.id) ? 'gold' : undefined} onClick={() => toggle(a.id)}>
                {a.name}
                <span className="chip" style={{ marginLeft: 6 }}>{a.tier === 'alt' ? '小号' : '主号'}</span>
              </button>
            ))}
            {accounts.length === 0 && <span style={{ color: 'var(--muted)' }}>还没有账号</span>}
          </div>
        </div>
        <div className="field">
          <label>消息（@账号名 只发给它，@全体 发给所有成员，不写 @ 默认全员）</label>
          <textarea
            className="prompt-box"
            rows={4}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            placeholder="如：@全体 帮我把这段文案改得更抓人…"
          />
        </div>
        <label className="check">
          <input type="checkbox" checked={reverse} onChange={(e) => setReverse(e.target.checked)} />
          小号走逆向直连试跑（主号代码层硬拦，永远走网页；当前已选小号 {altCount} 个）
        </label>
        {logs.length > 0 && (
          <div style={{ marginTop: 12, display: 'grid', gap: 8 }}>
            {logs.map((l, i) => (
              <div key={i} style={{ border: '1px solid var(--border)', borderRadius: 8, padding: '8px 10px' }}>
                <div>
                  <b>{l.name}</b> <span className="chip">{l.role}</span>{' '}
                  <span className="chip">{l.channel === 'reverse' ? '逆向' : '网页'}</span>{' '}
                  {l.status === 'running'
                    ? (l.attempts ?? 1) > 1
                      ? '首次发送失败，正在重试…'
                      : '发送/等待回复中…'
                    : l.status === 'done'
                      ? `✓ 已发送${(l.attempts ?? 1) > 1 ? '（重试后成功）' : ''}`
                      : `✗ ${l.error ?? '失败'}${(l.attempts ?? 1) > 1 ? '（已重试 1 次）' : ''}`}
                </div>
                {l.reply && (
                  <div style={{ color: 'var(--muted)', fontSize: 12, whiteSpace: 'pre-wrap', marginTop: 6, maxHeight: 160, overflowY: 'auto' }}>
                    {l.reply}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
        <div className="row end" style={{ marginTop: 14 }}>
          <button onClick={onClose}>关闭</button>
          <button className="gold" disabled={busy || !prompt.trim() || selected.length === 0} onClick={() => void send()}>
            {busy ? '派活中…' : mode === 'parallel' ? '一键并发群发' : '开始协作'}
          </button>
        </div>
      </div>
    </div>
  );
}
