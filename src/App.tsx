import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Account, AppState, SkillBundleInfo } from './types';

const api = window.forgeDesk;

function fmtCountdown(endsAt: number, now: number): string {
  const s = Math.max(0, Math.floor((endsAt - now) / 1000));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${String(r).padStart(2, '0')}`;
}

export default function App() {
  const [state, setState] = useState<AppState | null>(null);
  const [now, setNow] = useState(Date.now());
  const [toast, setToast] = useState<string | null>(null);
  const [showAccountForm, setShowAccountForm] = useState<Account | 'new' | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [showSkill, setShowSkill] = useState(false);
  const [skillInfo, setSkillInfo] = useState<SkillBundleInfo | null>(null);
  const [findOpen, setFindOpen] = useState(false);
  const [findText, setFindText] = useState('');
  const [mini, setMini] = useState(false);
  const [pinInput, setPinInput] = useState('');
  const [pinError, setPinError] = useState('');
  const [cooldownFor, setCooldownFor] = useState<string | null>(null);
  const [cooldownMinutes, setCooldownMinutes] = useState('30');
  const contentRef = useRef<HTMLDivElement>(null);
  const toastTimer = useRef<number | undefined>(undefined);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 4000);
  }, []);

  useEffect(() => {
    void api.getState().then((s) => setState(s as AppState));
    const off = api.onState((s) => setState(s as AppState));
    const offShortcut = api.onShortcut((action, payload) => {
      if (action === 'find') setFindOpen(true);
      if (action === 'mini') setMini(payload === 1);
    });
    const tick = window.setInterval(() => setNow(Date.now()), 1000);
    return () => {
      off();
      offShortcut();
      window.clearInterval(tick);
    };
  }, []);

  const runtimeById = useMemo(() => {
    const m = new Map<string, AppState['runtime'][number]>();
    state?.runtime.forEach((r) => m.set(r.id, r));
    return m;
  }, [state]);

  const cooldownById = useMemo(() => {
    const m = new Map<string, AppState['cooldowns'][number]>();
    state?.cooldowns.forEach((c) => m.set(c.accountId, c));
    return m;
  }, [state]);

  if (!state) return <div className="content-hint">加载中…</div>;

  if (state.locked) {
    return (
      <div className="lock-screen">
        <div className="logo">Forge<b>Desk</b></div>
        <div style={{ color: 'var(--muted)' }}>已锁定，输入 PIN 解锁</div>
        <input
          className="pin-input"
          type="password"
          inputMode="numeric"
          autoFocus
          value={pinInput}
          onChange={(e) => setPinInput(e.target.value.replace(/\D/g, '').slice(0, 8))}
          onKeyDown={async (e) => {
            if (e.key !== 'Enter') return;
            const ok = (await api.verifyPin(pinInput)) as boolean;
            if (!ok) setPinError('PIN 不正确');
            setPinInput('');
          }}
        />
        {pinError && <div className="error">{pinError}</div>}
        <button
          className="gold"
          onClick={async () => {
            const ok = (await api.verifyPin(pinInput)) as boolean;
            if (!ok) setPinError('PIN 不正确');
            setPinInput('');
          }}
        >
          解锁
        </button>
      </div>
    );
  }

  const active = state.accounts.find((a) => a.id === state.activeAccountId);
  const splitRight = state.split.rightId;

  const onSplitterDown = (e: React.MouseEvent) => {
    e.preventDefault();
    const container = contentRef.current;
    if (!container) return;
    const rect = container.getBoundingClientRect();
    const move = (ev: MouseEvent) => {
      const ratio = (ev.clientX - rect.left) / rect.width;
      void api.setSplitRatio(Math.min(0.75, Math.max(0.25, ratio)));
    };
    const up = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };

  return (
    <div className="app">
      {!mini && (
        <div className="topbar">
          <div className="logo">Forge<b>Desk</b></div>
          <span className="chip">多 Muse 账号工作台</span>
          <div className="spacer" />
          <button onClick={() => void api.reload()}>刷新 (Ctrl+R)</button>
          <button onClick={() => setFindOpen(true)}>查找 (Ctrl+F)</button>
          <button
            onClick={async () => {
              const m = (await api.toggleMini()) as boolean;
              setMini(m);
            }}
          >
            迷你小窗 (Ctrl+M)
          </button>
          <button
            onClick={async () => {
              const info = (await api.pickSkillBundle()) as SkillBundleInfo | null;
              if (info) {
                setSkillInfo(info);
                setShowSkill(true);
              }
            }}
          >
            导入技能包
          </button>
          <button onClick={() => setShowSettings(true)}>设置</button>
          {state.pinSet && <button onClick={() => void api.lock()}>锁定</button>}
        </div>
      )}

      <div className="body">
        {!mini && (
          <div className="sidebar">
            <div className="sidebar-head">
              <h2>账号（{state.accounts.length}）</h2>
              <button className="gold" onClick={() => setShowAccountForm('new')}>＋ 添加</button>
            </div>
            <div className="account-list">
              {state.accounts.map((account, idx) => {
                const rt = runtimeById.get(account.id);
                const cd = cooldownById.get(account.id);
                const isActive = account.id === state.activeAccountId;
                const badge = rt?.loggedOut ? 'alert' : rt?.state === 'sleeping' ? 'sleep' : 'on';
                return (
                  <div
                    key={account.id}
                    className={`account${isActive ? ' active' : ''}`}
                    onClick={() => void api.activate(account.id)}
                  >
                    <div className="avatar">
                      {rt?.profileAvatar ? <img src={rt.profileAvatar} alt="" /> : (rt?.profileName ?? account.name).slice(0, 1)}
                      <span className={`badge ${badge}`} />
                    </div>
                    <div className="account-main">
                      <div className="account-name">
                        {rt?.profileName ?? account.name}
                        {account.pinned && <span className="chip">置顶</span>}
                        {idx < 9 && <span className="kbd">Ctrl+{idx + 1}</span>}
                      </div>
                      <div className="account-sub">
                        {account.note && <div>{account.note}</div>}
                        <div>
                          {rt?.state === 'sleeping' ? '休眠中' : rt?.memoryMB != null ? `内存 ≈ ${rt.memoryMB} MB` : '运行中'}
                          {rt?.loggedOut && <> <span className="chip out">掉登录</span></>}
                          {cd && <> <span className="chip cool">冷却 {fmtCountdown(cd.endsAt, now)}</span></>}
                        </div>
                      </div>
                    </div>
                    <div className="account-actions" onClick={(e) => e.stopPropagation()}>
                      {rt?.state !== 'sleeping' && !isActive && (
                        <button className="icon" title="休眠" onClick={() => void api.hibernate(account.id)}>💤</button>
                      )}
                      <button
                        className="icon"
                        title={splitRight === account.id ? '关闭分屏' : '分屏打开'}
                        onClick={() => void api.setSplit(splitRight === account.id ? null : account.id)}
                      >
                        ⧉
                      </button>
                      <button className="icon" title="设冷却" onClick={() => setCooldownFor(account.id)}>⏳</button>
                      <button className="icon" title="编辑" onClick={() => setShowAccountForm(account)}>✎</button>
                    </div>
                  </div>
                );
              })}
              {state.accounts.length === 0 && (
                <div style={{ color: 'var(--muted)', padding: 12, lineHeight: 1.7 }}>
                  还没有账号。点「＋ 添加」建第一个，登录状态会独立保存在本机。
                </div>
              )}
            </div>
            <div className="sidebar-foot">
              <div className="shortcuts">
                <span className="kbd">Ctrl+1~9</span> 切账号 · <span className="kbd">Ctrl+Tab</span> 轮换<br />
                <span className="kbd">Ctrl+F</span> 查找 · <span className="kbd">Ctrl+R</span> 刷新<br />
                <span className="kbd">Ctrl+=/-</span> 缩放 · <span className="kbd">Ctrl+M</span> 迷你窗
              </div>
              <div style={{ color: 'var(--muted)', fontSize: 11 }}>数据全本地 · 零遥测 · 无自动更新</div>
            </div>
          </div>
        )}

        <div className="content" ref={contentRef}>
          {state.accounts.length === 0 && (
            <div className="content-hint">
              <div style={{ fontSize: 18 }}>欢迎使用 ForgeDesk</div>
              <div>添加一个 Muse 账号开始。每个账号的登录状态互相隔离、保存在本机。</div>
              <button className="gold" onClick={() => setShowAccountForm('new')}>添加账号</button>
            </div>
          )}
          {splitRight && (
            <div
              className="splitter"
              style={{ left: `${state.split.ratio * 100}%` }}
              onMouseDown={onSplitterDown}
              title="拖动调整分屏比例"
            />
          )}
          {findOpen && (
            <div className="findbar">
              <input
                autoFocus
                placeholder="页内查找…"
                value={findText}
                onChange={(e) => {
                  setFindText(e.target.value);
                  void api.find(e.target.value);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void api.find(findText, !e.shiftKey);
                  if (e.key === 'Escape') {
                    setFindOpen(false);
                    void api.find('');
                  }
                }}
              />
              <button onClick={() => void api.find(findText, false)}>↑</button>
              <button onClick={() => void api.find(findText, true)}>↓</button>
              <button
                onClick={() => {
                  setFindOpen(false);
                  void api.find('');
                }}
              >
                ✕
              </button>
            </div>
          )}
          {mini && (
            <div style={{ position: 'absolute', top: 8, right: 8, zIndex: 10 }}>
              <button
                onClick={async () => {
                  const m = (await api.toggleMini()) as boolean;
                  setMini(m);
                }}
              >
                退出迷你窗
              </button>
            </div>
          )}
          {active && !mini && (
            <div style={{ position: 'absolute', bottom: 8, right: 12, color: 'var(--muted)', fontSize: 11, zIndex: 4 }}>
              当前：{active.name}
              {splitRight ? ' · 分屏中（拖中间分割线调比例）' : ''}
            </div>
          )}
        </div>
      </div>

      {showAccountForm && (
        <AccountForm
          account={showAccountForm === 'new' ? null : showAccountForm}
          onClose={() => setShowAccountForm(null)}
          onSaved={() => {
            setShowAccountForm(null);
            showToast('账号已保存');
          }}
          onDeleted={() => {
            setShowAccountForm(null);
            showToast('账号已删除（本机分区数据保留，可在备份中清理）');
          }}
        />
      )}

      {cooldownFor && (
        <div className="modal-mask" onClick={() => setCooldownFor(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h3>设定额度冷却</h3>
            <div className="field">
              <label>冷却分钟数（到期桌面通知）</label>
              <input type="number" min={1} value={cooldownMinutes} onChange={(e) => setCooldownMinutes(e.target.value)} />
            </div>
            <div className="row">
              {[15, 30, 60, 120].map((m) => (
                <button key={m} onClick={() => setCooldownMinutes(String(m))}>{m} 分钟</button>
              ))}
            </div>
            <div className="row end">
              <button onClick={() => { void api.clearCooldown(cooldownFor); setCooldownFor(null); }}>清除冷却</button>
              <button onClick={() => setCooldownFor(null)}>取消</button>
              <button
                className="gold"
                onClick={() => {
                  void api.setCooldown(cooldownFor, Math.max(1, Number(cooldownMinutes) || 30));
                  setCooldownFor(null);
                  showToast('冷却已设定');
                }}
              >
                设定
              </button>
            </div>
          </div>
        </div>
      )}

      {showSettings && (
        <SettingsModal
          state={state}
          onClose={() => setShowSettings(false)}
          showToast={showToast}
        />
      )}

      {showSkill && skillInfo && (
        <div className="modal-mask" onClick={() => setShowSkill(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()} style={{ width: 560 }}>
            <h3>技能包：{skillInfo.bundleName}</h3>
            <div style={{ color: 'var(--muted)', marginBottom: 8 }}>
              共 {skillInfo.skills.length} 个技能、{skillInfo.fileCount} 个文件。导入提示词如下，填入当前账号后由该账号的 Muse 执行迁移（连接器需你本人重新授权）。
            </div>
            <div className="skill-list">
              {skillInfo.skills.map((s) => (
                <div key={s.name}><b>{s.name}</b>{s.description ? <span style={{ color: 'var(--muted)' }}> — {s.description}</span> : null}</div>
              ))}
            </div>
            <div className="field" style={{ marginTop: 12 }}>
              <label>导入提示词</label>
              <textarea className="prompt-box" readOnly value={skillInfo.prompt} />
            </div>
            <div className="row end">
              <button onClick={() => { void api.copyText(skillInfo.prompt); showToast('已复制到剪贴板'); }}>复制提示词</button>
              <button onClick={() => setShowSkill(false)}>关闭</button>
              <button
                className="gold"
                onClick={async () => {
                  const ok = (await api.fillPrompt(skillInfo.prompt)) as boolean;
                  setShowSkill(false);
                  showToast(ok ? '已填入当前账号输入框，检查后按发送' : '自动填入失败，提示词已复制到剪贴板，请手动粘贴');
                }}
              >
                填入当前账号
              </button>
            </div>
          </div>
        </div>
      )}

      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}

function AccountForm({
  account,
  onClose,
  onSaved,
  onDeleted,
}: {
  account: Account | null;
  onClose: () => void;
  onSaved: () => void;
  onDeleted: () => void;
}) {
  const [name, setName] = useState(account?.name ?? '');
  const [note, setNote] = useState(account?.note ?? '');
  const [url, setUrl] = useState(account?.url ?? 'https://muse.ai');
  const [pinned, setPinned] = useState(account?.pinned ?? false);
  return (
    <div className="modal-mask" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h3>{account ? '编辑账号' : '添加账号'}</h3>
        <div className="field">
          <label>账号名称</label>
          <input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="如：主号 / 备用号" />
        </div>
        <div className="field">
          <label>备注</label>
          <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="可选" />
        </div>
        <div className="field">
          <label>目标 URL</label>
          <input value={url} onChange={(e) => setUrl(e.target.value)} />
        </div>
        <label className="check">
          <input type="checkbox" checked={pinned} onChange={(e) => setPinned(e.target.checked)} />
          置顶（防自动休眠）
        </label>
        <div className="row end">
          {account && (
            <button
              className="danger"
              onClick={async () => {
                if (window.confirm(`删除账号「${account.name}」？本机登录数据分区会保留。`)) {
                  await api.removeAccount(account.id);
                  onDeleted();
                }
              }}
            >
              删除账号
            </button>
          )}
          <button onClick={onClose}>取消</button>
          <button
            className="gold"
            onClick={async () => {
              if (account) await api.updateAccount(account.id, { name, note, url, pinned });
              else {
                const created = (await api.addAccount({ name, note, url })) as Account;
                if (pinned) await api.updateAccount(created.id, { pinned });
              }
              onSaved();
            }}
          >
            保存
          </button>
        </div>
      </div>
    </div>
  );
}

function SettingsModal({
  state,
  onClose,
  showToast,
}: {
  state: AppState;
  onClose: () => void;
  showToast: (m: string) => void;
}) {
  const [hibernateMin, setHibernateMin] = useState(String(state.settings.autoHibernateMinutes));
  const [pin, setPin] = useState('');
  const [pinEnabled, setPinEnabled] = useState(state.settings.pinEnabled);
  const [lockOnStart, setLockOnStart] = useState(state.settings.lockOnStart);
  const [busy, setBusy] = useState(false);

  return (
    <div className="modal-mask" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()} style={{ width: 500 }}>
        <h3>设置</h3>

        <div className="field">
          <label>后台账号自动休眠（分钟，0 = 关闭）</label>
          <input type="number" min={0} value={hibernateMin} onChange={(e) => setHibernateMin(e.target.value)} />
        </div>

        <div className="field">
          <label>PIN 隐私锁（4–8 位数字，scrypt 哈希存储）</label>
          <div className="row">
            <input
              type="password"
              inputMode="numeric"
              placeholder={state.pinSet ? '输入新 PIN 可更换' : '设定 PIN'}
              value={pin}
              onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 8))}
              style={{ flex: 1 }}
            />
            <button
              onClick={async () => {
                if (!/^\d{4,8}$/.test(pin)) return showToast('PIN 须为 4–8 位数字');
                await api.setPin(pin);
                setPin('');
                setPinEnabled(true);
                showToast('PIN 已设定');
              }}
            >
              设定 PIN
            </button>
          </div>
        </div>
        <label className="check" style={{ marginBottom: 8 }}>
          <input
            type="checkbox"
            checked={pinEnabled}
            onChange={(e) => {
              setPinEnabled(e.target.checked);
              void api.updateSettings({ pinEnabled: e.target.checked });
            }}
          />
          启用 PIN 锁
        </label>
        <label className="check">
          <input
            type="checkbox"
            checked={lockOnStart}
            onChange={(e) => {
              setLockOnStart(e.target.checked);
              void api.updateSettings({ lockOnStart: e.target.checked });
            }}
          />
          启动时锁定
        </label>

        <div className="field" style={{ marginTop: 16 }}>
          <label>环境备份（账号配置 + 登录分区数据，打包 zip）</label>
          <div className="row">
            <button
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                try {
                  const r = await api.exportBackup();
                  showToast(r ? '备份已导出' : '已取消');
                } catch (err) {
                  showToast(`导出失败：${String(err)}`);
                } finally {
                  setBusy(false);
                }
              }}
            >
              导出备份
            </button>
            <button
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                try {
                  const r = (await api.importBackup()) as { accounts: number } | null;
                  showToast(r ? `已导入 ${r.accounts} 个账号` : '已取消');
                } catch (err) {
                  showToast(`导入失败：${String(err)}`);
                } finally {
                  setBusy(false);
                }
              }}
            >
              导入备份
            </button>
          </div>
          <div style={{ color: 'var(--muted)', fontSize: 11 }}>备份包含登录 cookie 数据，请妥善保管，不要外发。PIN 哈希不随备份导出。</div>
        </div>

        <div className="field">
          <label>版本</label>
          <div className="row">
            <span className="chip">ForgeDesk v1.0.0</span>
            <button onClick={() => void api.openExternal('https://github.com')}>检查新版（打开 GitHub）</button>
          </div>
          <div style={{ color: 'var(--muted)', fontSize: 11 }}>无自动更新：新版手动下载替换即可。</div>
        </div>

        <div className="row end">
          <button onClick={onClose}>取消</button>
          <button
            className="gold"
            onClick={async () => {
              await api.updateSettings({ autoHibernateMinutes: Math.max(0, Number(hibernateMin) || 0) });
              onClose();
              showToast('设置已保存');
            }}
          >
            保存
          </button>
        </div>
      </div>
    </div>
  );
}
