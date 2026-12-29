import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Account, AppState, SkillBundleInfo, StorageInfo, UpdateState } from './types';
import { getLang, setLang, t, type Lang } from './i18n';
import Board from './Board';
import GroupChat from './GroupChat';

const api = window.forgeDesk;

/** 账号卡额度行（手动维护，不走协议拉取） */
function quotaText(quotaNote?: string, resetAt?: number): string {
  const parts: string[] = [];
  if (quotaNote?.trim()) parts.push(`额度 ${quotaNote.trim()}`);
  if (resetAt && resetAt > 0) {
    const d = new Date(resetAt);
    const label = `${d.getMonth() + 1}月${d.getDate()}日 ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    const mins = Math.round((resetAt - Date.now()) / 60000);
    parts.push(mins <= 0 ? `重置已过（${label}）` : `${label} 重置（${mins >= 1440 ? `${Math.floor(mins / 1440)}天后` : mins >= 60 ? `${Math.floor(mins / 60)}小时后` : `${mins}分钟后`}）`);
  }
  return parts.join(' · ');
}

function fmtCountdown(endsAt: number, now: number): string {
  const s = Math.max(0, Math.floor((endsAt - now) / 1000));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${String(r).padStart(2, '0')}`;
}

/** 冷却倒计时隔离小组件：只有它自己每秒更新，主界面不因时钟重渲染 */
const CooldownChip = memo(function CooldownChip({ endsAt }: { endsAt: number }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const tick = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(tick);
  }, []);
  return <span className="chip cool">冷却 {fmtCountdown(endsAt, now)}</span>;
});

export default function App() {
  const [state, setState] = useState<AppState | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [showAccountForm, setShowAccountForm] = useState<Account | 'new' | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [showSkill, setShowSkill] = useState(false);
  const [skillInfo, setSkillInfo] = useState<SkillBundleInfo | null>(null);
  const [findOpen, setFindOpen] = useState(false);
  const [findText, setFindText] = useState('');
  const [mini, setMini] = useState(false);
  const [boardOpen, setBoardOpen] = useState(false);
  const [groupOpen, setGroupOpen] = useState(false);
  const [pinInput, setPinInput] = useState('');
  const [pinError, setPinError] = useState('');
  const [cooldownFor, setCooldownFor] = useState<string | null>(null);
  const [cooldownMinutes, setCooldownMinutes] = useState('30');
  const [update, setUpdate] = useState<UpdateState | null>(null);
  const [updateDismissed, setUpdateDismissed] = useState(false);
  const [, setLangTick] = useState<Lang>(getLang());
  useEffect(() => {
    const h = () => setLangTick(getLang());
    window.addEventListener('forgedesk-lang', h);
    return () => window.removeEventListener('forgedesk-lang', h);
  }, []);
  const contentRef = useRef<HTMLDivElement>(null);
  const toastTimer = useRef<number | undefined>(undefined);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 4000);
  }, []);

  useEffect(() => {
    void api.setOverlay(Boolean(showAccountForm || showSettings || showSkill || cooldownFor || boardOpen || groupOpen));
  }, [showAccountForm, showSettings, showSkill, cooldownFor, boardOpen, groupOpen]);

  useEffect(() => {
    void api.getState().then((s) => setState(s as AppState));
    const off = api.onState((s) => setState(s as AppState));
    const offShortcut = api.onShortcut((action, payload) => {
      if (action === 'find') setFindOpen(true);
      if (action === 'mini') setMini(payload === 1);
    });
    void api.getUpdateState().then((u) => setUpdate(u as UpdateState));
    const offUpdate = api.onUpdateEvent((u) => setUpdate(u as UpdateState));
    const offDownload = api.onDownload((info) => {
      if (info.state === 'completed') showToast(`${t('下载完成')}：${info.filename}`);
      else if (info.state === 'cancelled') showToast(t('下载已取消'));
      else if (info.state === 'fallback') showToast(t('下载目录不可用，已回退系统默认保存'));
      else showToast(`${t('下载失败')}：${info.filename}`);
    });
    return () => {
      off();
      offShortcut();
      offDownload();
      offUpdate();
    };
  }, [showToast]);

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

  if (!state) return <div className="content-hint">{t('加载中…')}</div>;

  if (state.locked) {
    return (
      <div className="lock-screen">
        <div className="logo">Forge<b>Desk</b></div>
        <div style={{ color: 'var(--muted)' }}>{t('已锁定，输入 PIN 解锁')}</div>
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
            if (!ok) setPinError(t('PIN 不正确'));
            setPinInput('');
          }}
        />
        {pinError && <div className="error">{pinError}</div>}
        <button
          className="gold"
          onClick={async () => {
            const ok = (await api.verifyPin(pinInput)) as boolean;
            if (!ok) setPinError(t('PIN 不正确'));
            setPinInput('');
          }}
        >
          {t('解锁')}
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
    let raf = 0;
    let pendingRatio: number | null = null;
    const move = (ev: MouseEvent) => {
      pendingRatio = Math.min(0.75, Math.max(0.25, (ev.clientX - rect.left) / rect.width));
      if (!raf) {
        raf = window.requestAnimationFrame(() => {
          raf = 0;
          if (pendingRatio != null) void api.setSplitRatio(pendingRatio);
        });
      }
    };
    const up = () => {
      if (raf) window.cancelAnimationFrame(raf);
      if (pendingRatio != null) void api.setSplitRatio(pendingRatio);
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
          <span className="chip">{t('多 Muse 账号工作台')}</span>
          <button className={boardOpen ? 'gold' : undefined} onClick={() => setBoardOpen((v) => !v)}>
            {boardOpen ? t('返回账号') : t('🗺 画板')}
          </button>
          <button onClick={() => setGroupOpen(true)}>{t('👥 群聊')}</button>
          <div className="spacer" />
          <button onClick={() => void api.reload()}>{t('刷新 (Ctrl+R)')}</button>
          <button onClick={() => setFindOpen(true)}>{t('查找 (Ctrl+F)')}</button>
          <button
            onClick={async () => {
              const m = (await api.toggleMini()) as boolean;
              setMini(m);
            }}
          >
            {t('迷你小窗 (Ctrl+M)')}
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
            {t('导入技能包')}
          </button>
          <button onClick={() => setShowSettings(true)}>{t('设置')}</button>
          {state.pinSet && <button onClick={() => void api.lock()}>{t('锁定')}</button>}
        </div>
      )}

      {update && !updateDismissed && ['available', 'downloading', 'ready'].includes(update.phase) && (
        <div className="update-banner">
          <span>
            {update.phase === 'available' && `🆕 有新版 ForgeDesk v${update.latestVersion}（当前 v${update.currentVersion}）`}
            {update.phase === 'downloading' && `正在下载 v${update.latestVersion}… ${update.percent ?? 0}%`}
            {update.phase === 'ready' && (update.message ?? `v${update.latestVersion} 已下载好`)}
          </span>
          {update.phase === 'available' && (
            <button className="gold" onClick={() => void api.downloadUpdate()}>下载更新</button>
          )}
          {update.phase === 'ready' && (
            <button className="gold" onClick={() => void api.applyUpdate()}>重启完成更新</button>
          )}
          <button onClick={() => setUpdateDismissed(true)}>稍后</button>
        </div>
      )}

      <div className="body">
        {!mini && (
          <div className="sidebar">
            <div className="sidebar-head">
              <h2>账号（{state.accounts.length}）</h2>
              <button className="gold" onClick={() => setShowAccountForm('new')}>{t('＋ 添加')}</button>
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
                    onClick={() => {
                      setBoardOpen(false);
                      void api.activate(account.id);
                    }}
                  >
                    <div className="avatar">
                      {rt?.profileAvatar ? <img src={rt.profileAvatar} alt="" /> : (rt?.profileName ?? account.name).slice(0, 1)}
                      <span className={`badge ${badge}`} />
                    </div>
                    <div className="account-main">
                      <div className="account-name">
                        {rt?.profileName ?? account.name}
                        {account.pinned && <span className="chip">{t('置顶')}</span>}
                        <span className="chip">{account.tier === 'alt' ? t('小号') : t('主号')}</span>
                        {idx < 9 && <span className="kbd">Ctrl+{idx + 1}</span>}
                      </div>
                      <div className="account-sub">
                        {account.note && <div>{account.note}</div>}
                        {(account.quotaNote || account.resetAt) && (
                          <div>{quotaText(account.quotaNote, account.resetAt)}</div>
                        )}
                        <div>
                          {rt?.state === 'sleeping' ? t('休眠中') : rt?.memoryMB != null ? `${t('内存')} ≈ ${rt.memoryMB} MB${rt.degraded ? ` · ${t('降级中')}` : ''}` : t('运行中')}
                          {rt?.loggedOut && <> <span className="chip out">{t('掉登录')}</span></>}
                          {cd && <> <CooldownChip endsAt={cd.endsAt} /></>}
                        </div>
                      </div>
                    </div>
                    <div className="account-actions" onClick={(e) => e.stopPropagation()}>
                      {rt?.state !== 'sleeping' && !isActive && (
                        <button className="icon" title="休眠" onClick={() => void api.hibernate(account.id)}>💤</button>
                      )}
                      <button
                        className="icon"
                        title={splitRight === account.id ? t('关闭分屏') : t('分屏打开')}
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
                  {t('还没有账号。点「＋ 添加」建第一个，登录状态会独立保存在本机。')}
                </div>
              )}
            </div>
            <div className="sidebar-foot">
              <div className="shortcuts">
                <span className="kbd">Ctrl+1~9</span> {t('切账号 ·')} <span className="kbd">Ctrl+Tab</span> {t('轮换')}<br />
                <span className="kbd">Ctrl+F</span> {t('查找 ·')} <span className="kbd">Ctrl+R</span> {t('刷新')}<br />
                <span className="kbd">Ctrl+=/-</span> {t('缩放 ·')} <span className="kbd">Ctrl+M</span> {t('迷你窗')}
              </div>
              {state.memory && (
                <div style={{ color: 'var(--muted)', fontSize: 11 }}>
                  {t('总占用')} ≈ {state.memory.totalMB} MB
                  {state.memory.budgetMB > 0 && <> / {t('预算')} {state.memory.budgetMB} MB</>}
                  {' · '}{state.memory.awakeCount}/{state.accounts.length}
                </div>
              )}
              <div style={{ color: 'var(--muted)', fontSize: 11 }}>{t('数据全本地 · 零遥测 · 无自动更新')}</div>
            </div>
          </div>
        )}

        <div className="content" ref={contentRef}>
          {boardOpen && !mini && (
            <Board
              state={state}
              showToast={showToast}
              onOpenAccount={(id) => {
                setBoardOpen(false);
                void api.activate(id);
              }}
            />
          )}
          {!boardOpen && state.accounts.length === 0 && (
            <div className="content-hint">
              <div style={{ fontSize: 18 }}>{t('欢迎使用 ForgeDesk')}</div>
              <div>{t('添加一个 Muse 账号开始。每个账号的登录状态互相隔离、保存在本机。')}</div>
              <button className="gold" onClick={() => setShowAccountForm('new')}>{t('添加账号')}</button>
            </div>
          )}
          {!boardOpen && splitRight && (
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
                {t('退出迷你窗')}
              </button>
            </div>
          )}
          {active && !mini && !boardOpen && (
            <div style={{ position: 'absolute', bottom: 8, right: 12, color: 'var(--muted)', fontSize: 11, zIndex: 4 }}>
              当前：{active.name}
              {splitRight ? t(' · 分屏中（拖中间分割线调比例）') : ''}
            </div>
          )}
        </div>
      </div>

      {groupOpen && (
        <GroupChat accounts={state.accounts} onClose={() => setGroupOpen(false)} showToast={showToast} />
      )}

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
            <h3>{t('设定额度冷却')}</h3>
            <div className="field">
              <label>{t('冷却分钟数（到期桌面通知）')}</label>
              <input type="number" min={1} value={cooldownMinutes} onChange={(e) => setCooldownMinutes(e.target.value)} />
            </div>
            <div className="row">
              {[15, 30, 60, 120].map((m) => (
                <button key={m} onClick={() => setCooldownMinutes(String(m))}>{m} 分钟</button>
              ))}
            </div>
            <div className="row end">
              <button onClick={() => { void api.clearCooldown(cooldownFor); setCooldownFor(null); }}>{t('清除冷却')}</button>
              <button onClick={() => setCooldownFor(null)}>{t('取消')}</button>
              <button
                className="gold"
                onClick={() => {
                  void api.setCooldown(cooldownFor, Math.max(1, Number(cooldownMinutes) || 30));
                  setCooldownFor(null);
                  showToast('冷却已设定');
                }}
              >
                {t('设定')}
              </button>
            </div>
          </div>
        </div>
      )}

      {showSettings && (
        <SettingsModal
          update={update}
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
              <label>{t('导入提示词')}</label>
              <textarea className="prompt-box" readOnly value={skillInfo.prompt} />
            </div>
            <div className="row end">
              <button onClick={() => { void api.copyText(skillInfo.prompt); showToast('已复制到剪贴板'); }}>{t('复制提示词')}</button>
              <button onClick={() => setShowSkill(false)}>{t('关闭')}</button>
              <button
                className="gold"
                onClick={async () => {
                  const ok = (await api.fillPrompt(skillInfo.prompt)) as boolean;
                  setShowSkill(false);
                  showToast(ok ? t('已填入当前账号输入框，检查后按发送') : t('自动填入失败，提示词已复制到剪贴板，请手动粘贴'));
                }}
              >
                {t('填入当前账号')}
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
  const [proxy, setProxy] = useState(account?.proxy ?? '');
  const [tier, setTier] = useState<'main' | 'alt'>(account?.tier ?? 'main');
  const [quotaNote, setQuotaNote] = useState(account?.quotaNote ?? '');
  const [resetAt, setResetAt] = useState(
    account?.resetAt ? new Date(account.resetAt - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16) : '',
  );
  return (
    <div className="modal-mask" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h3>{account ? t('编辑账号') : t('添加账号')}</h3>
        <div className="field">
          <label>{t('账号名称')}</label>
          <input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="如：主号 / 备用号" />
        </div>
        <div className="field">
          <label>{t('备注')}</label>
          <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="可选" />
        </div>
        <div className="field">
          <label>{t('目标 URL')}</label>
          <input value={url} onChange={(e) => setUrl(e.target.value)} />
        </div>
        <div className="field">
          <label>{t('独立出口代理（可选）')}</label>
          <input value={proxy} onChange={(e) => setProxy(e.target.value)} placeholder="socks5://127.0.0.1:1080 或 http://127.0.0.1:7890，空=直连" />
        </div>
        <div className="field">
          <label>{t('账号级别（主号永不逆向直连；小号可试逆向通道）')}</label>
          <div className="row">
            <button className={tier === 'main' ? 'gold' : undefined} onClick={() => setTier('main')}>{t('主号')}</button>
            <button className={tier === 'alt' ? 'gold' : undefined} onClick={() => setTier('alt')}>{t('小号（闲置可试）')}</button>
          </div>
        </div>
        <div className="field">
          <label>{t('额度备注（手动维护，如：剩 60% / 周额度）')}</label>
          <input value={quotaNote} onChange={(e) => setQuotaNote(e.target.value)} placeholder="可选" />
        </div>
        <div className="field">
          <label>{t('额度重置时间（手动维护）')}</label>
          <input type="datetime-local" value={resetAt} onChange={(e) => setResetAt(e.target.value)} />
        </div>
        <label className="check">
          <input type="checkbox" checked={pinned} onChange={(e) => setPinned(e.target.checked)} />
          {t('置顶（防自动休眠）')}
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
              {t('删除账号')}
            </button>
          )}
          <button onClick={onClose}>{t('取消')}</button>
          <button
            className="gold"
            onClick={async () => {
              if (account) await api.updateAccount(account.id, { name, note, url, pinned, proxy: proxy.trim(), tier, quotaNote: quotaNote.trim(), resetAt: resetAt ? new Date(resetAt).getTime() : 0 });
              else {
                const created = (await api.addAccount({ name, note, url, proxy: proxy.trim(), tier, quotaNote: quotaNote.trim(), resetAt: resetAt ? new Date(resetAt).getTime() : undefined })) as Account;
                if (pinned) await api.updateAccount(created.id, { pinned });
              }
              onSaved();
            }}
          >
            {t('保存')}
          </button>
        </div>
      </div>
    </div>
  );
}

function SettingsModal({
  state,
  update,
  onClose,
  showToast,
}: {
  state: AppState;
  update: UpdateState | null;
  onClose: () => void;
  showToast: (m: string) => void;
}) {
  const [hibernateMin, setHibernateMin] = useState(String(state.settings.autoHibernateMinutes));
  const [budgetMB, setBudgetMB] = useState(String(state.settings.memoryBudgetMB ?? 0));
  const [pin, setPin] = useState('');
  const [pinEnabled, setPinEnabled] = useState(state.settings.pinEnabled);
  const [lockOnStart, setLockOnStart] = useState(state.settings.lockOnStart);
  const [busy, setBusy] = useState(false);
  const [storage, setStorage] = useState<StorageInfo | null>(null);
  const [dataSize, setDataSize] = useState<number | null>(null);

  const refreshStorage = useCallback(async () => {
    const info = (await api.getStorageInfo()) as StorageInfo;
    setStorage(info);
    setDataSize(null);
    const size = (await api.getDataDirSize()) as number;
    setDataSize(size);
  }, []);
  useEffect(() => {
    void refreshStorage();
  }, [refreshStorage]);

  const fmtSize = (bytes: number) =>
    bytes >= 1024 ** 3
      ? `${(bytes / 1024 ** 3).toFixed(2)} GB`
      : bytes >= 1024 ** 2
        ? `${(bytes / 1024 ** 2).toFixed(1)} MB`
        : `${Math.max(1, Math.round(bytes / 1024))} KB`;

  return (
    <div className="modal-mask" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()} style={{ width: 500 }}>
        <h3>{t('设置')}</h3>

        <div className="field">
          <label>{t('后台账号自动休眠（分钟，0 = 关闭）')}</label>
          <input type="number" min={0} value={hibernateMin} onChange={(e) => setHibernateMin(e.target.value)} />
        </div>

        <div className="field">
          <label>{t('活跃内存预算（MB，默认 10240，0 = 不设；超预算按最久未用休眠后台账号）')}</label>
          <input type="number" min={0} step={256} value={budgetMB} onChange={(e) => setBudgetMB(e.target.value)} />
        </div>

        <div className="field">
          <label>{t('PIN 隐私锁（4–8 位数字，scrypt 哈希存储）')}</label>
          <div className="row">
            <input
              type="password"
              inputMode="numeric"
              placeholder={state.pinSet ? t('输入新 PIN 可更换') : t('设定 PIN')}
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
              {t('设定 PIN')}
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
          {t('启用 PIN 锁')}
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
          {t('启动时锁定')}
        </label>

        <div className="field" style={{ marginTop: 16 }}>
          <label>{t('环境备份（账号配置 + 登录分区数据，打包 zip）')}</label>
          <div className="row">
            <button
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                try {
                  const r = await api.exportBackup();
                  showToast(r ? t('备份已导出') : t('已取消'));
                } catch (err) {
                  showToast(`导出失败：${String(err)}`);
                } finally {
                  setBusy(false);
                }
              }}
            >
              {t('导出备份')}
            </button>
            <button
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                try {
                  const r = (await api.importBackup()) as { accounts: number } | null;
                  showToast(r ? `已导入 ${r.accounts} 个账号` : t('已取消'));
                } catch (err) {
                  showToast(`导入失败：${String(err)}`);
                } finally {
                  setBusy(false);
                }
              }}
            >
              {t('导入备份')}
            </button>
          </div>
          <div style={{ color: 'var(--muted)', fontSize: 11 }}>{t('备份包含登录 cookie 数据，请妥善保管，不要外发。PIN 哈希不随备份导出。')}</div>
        </div>

        <div className="field" style={{ marginTop: 16 }}>
          <label>{t('存储位置（账号、登录、工单、日志保存在这里）')}</label>
          <div style={{ color: 'var(--muted)', fontSize: 11, lineHeight: 1.8, wordBreak: 'break-all' }}>
            {t('当前数据目录')}: {storage?.currentDir ?? state.control?.userDataDir}{' '}
            <span className="chip">{storage?.isCustom ? t('自定义位置') : t('默认位置')}</span>
            <br />
            {t('占用')}: {dataSize == null ? t('计算中…') : fmtSize(dataSize)}
            {storage?.migratedFrom ? (
              <>
                <br />
                {t('已从旧目录迁移，旧目录保留未删，确认无误后可手动删除')}: {storage.migratedFrom}
              </>
            ) : null}
            {storage?.migrationError ? (
              <>
                <br />
                <span className="error">{t('迁移失败，已回退旧目录，数据未丢')}：{storage.migrationError}</span>
              </>
            ) : null}
            {storage?.pendingMigration ? (
              <>
                <br />
                {t('重启后迁移到')}: {storage.pendingMigration.to}
              </>
            ) : null}
          </div>
          <div className="row" style={{ marginTop: 6 }}>
            <button onClick={() => void api.openDataDir()}>{t('打开文件夹')}</button>
            <button
              disabled={busy}
              onClick={async () => {
                const picked = (await api.pickDataDir()) as
                  | { path?: string; hasExistingData?: boolean; error?: string }
                  | null;
                if (!picked) return;
                if (picked.error || !picked.path) return showToast(picked.error ?? t('已取消'));
                if (picked.hasExistingData && !window.confirm(t('目标已有 ForgeDesk 数据，切换过去将使用那份数据，不会覆盖合并。确定吗？'))) return;
                const r = (await api.applyDataDir(picked.path, picked.hasExistingData === true)) as { ok?: boolean; error?: string };
                if (r.error) return showToast(r.error);
                showToast(t('已设定，重启后自动迁移（旧目录保留不删）'));
                void refreshStorage();
              }}
            >
              {t('更改位置')}
            </button>
            <button
              disabled={busy || !storage?.isCustom}
              onClick={async () => {
                let r = (await api.restoreDefaultDataDir(false)) as {
                  ok?: boolean;
                  error?: string;
                  needsConfirm?: boolean;
                  alreadyDefault?: boolean;
                };
                if (r.needsConfirm) {
                  if (!window.confirm(t('目标已有 ForgeDesk 数据，切换过去将使用那份数据，不会覆盖合并。确定吗？'))) return;
                  r = (await api.restoreDefaultDataDir(true)) as typeof r;
                }
                if (r.error) return showToast(r.error);
                showToast(r.alreadyDefault ? t('已是默认位置') : t('已设定，重启后自动迁移（旧目录保留不删）'));
                void refreshStorage();
              }}
            >
              {t('恢复默认')}
            </button>
            {storage?.pendingMigration && (
              <>
                <button className="gold" onClick={() => void api.restartApp()}>{t('立即重启迁移')}</button>
                <button
                  onClick={async () => {
                    await api.cancelPendingMigration();
                    void refreshStorage();
                  }}
                >
                  {t('取消待迁移')}
                </button>
              </>
            )}
          </div>
        </div>

        <div className="field" style={{ marginTop: 16 }}>
          <label>{t('下载保存位置')}</label>
          <div style={{ color: 'var(--muted)', fontSize: 11, lineHeight: 1.8, wordBreak: 'break-all' }}>
            {t('当前下载目录')}: {storage?.downloadDir || storage?.systemDownloadDir || ''}{' '}
            {!storage?.downloadDir && <span className="chip">{t('系统默认')}</span>}
          </div>
          <div className="row" style={{ marginTop: 6 }}>
            <button onClick={() => void api.openDownloadDir()}>{t('打开文件夹')}</button>
            <button
              disabled={busy}
              onClick={async () => {
                const r = (await api.pickDownloadDir()) as { path?: string; error?: string } | null;
                if (!r) return;
                if (r.error) return showToast(r.error);
                showToast(t('设置已保存'));
                void refreshStorage();
              }}
            >
              {t('选择文件夹')}
            </button>
            <button
              disabled={busy || !storage?.downloadDir}
              onClick={async () => {
                await api.clearDownloadDir();
                void refreshStorage();
              }}
            >
              {t('恢复默认')}
            </button>
          </div>
        </div>

        <div className="field" style={{ marginTop: 16 }}>
          <label>{t('本地控制接口（仅 127.0.0.1 + token，让助手操作已登录账号）')}</label>
          <label className="check" style={{ marginBottom: 8 }}>
            <input
              type="checkbox"
              checked={state.settings.controlEnabled !== false}
              onChange={(e) => void api.updateSettings({ controlEnabled: e.target.checked })}
            />
            {t('启用控制接口')}
          </label>
          <div style={{ color: 'var(--muted)', fontSize: 11, lineHeight: 1.8, wordBreak: 'break-all' }}>
            {state.control?.enabled
              ? `${t('运行中')} · http://127.0.0.1:${state.control.port}`
              : t('未运行')}
            <br />
            Token: {state.control?.tokenPath}
            <br />
            {t('数据目录')}: {state.control?.userDataDir}
            {state.control?.migratedFrom ? (
              <>
                <br />
                {t('已从旧目录迁移，旧目录保留未删，确认无误后可手动删除')}: {state.control.migratedFrom}
              </>
            ) : null}
          </div>
          <label style={{ marginTop: 8 }}>{t('文件代理白名单目录（助手只能读写这些目录）')}</label>
          <div style={{ fontSize: 12, lineHeight: 1.9, wordBreak: 'break-all' }}>
            <div>
              {state.control?.exeDir} <span className="chip">{t('程序目录 · 默认')}</span>
            </div>
            {(state.settings.fileRoots ?? []).map((root) => (
              <div key={root} className="row" style={{ alignItems: 'center' }}>
                <span style={{ flex: 1 }}>{root}</span>
                <button
                  className="icon"
                  title={t('移除')}
                  onClick={() =>
                    void api.updateSettings({
                      fileRoots: (state.settings.fileRoots ?? []).filter((r) => r !== root),
                    })
                  }
                >
                  ✕
                </button>
              </div>
            ))}
          </div>
          <div className="row">
            <button
              onClick={async () => {
                const picked = (await api.pickControlRoot()) as string | null;
                if (!picked) return;
                const roots = state.settings.fileRoots ?? [];
                if (!roots.includes(picked)) void api.updateSettings({ fileRoots: [...roots, picked] });
              }}
            >
              {t('添加白名单目录')}
            </button>
          </div>
          <div style={{ color: 'var(--muted)', fontSize: 11 }}>
            {t('登录、扫码、密码、付款永远由你本人操作，接口不提供这些能力。')}
          </div>
        </div>

        <div className="field">
          <label>{t('语言 / Language / 言語')}</label>
          <div className="row">
            <button onClick={() => setLang('zh')}>中文</button>
            <button onClick={() => setLang('en')}>English</button>
            <button onClick={() => setLang('ja')}>日本語</button>
          </div>
        </div>

        <div className="field">
          <label>{t('版本与自动更新')}</label>
          <div className="row">
            <span className="chip">ForgeDesk v{state.version ?? '—'}</span>
            <button
              disabled={update?.phase === 'checking' || update?.phase === 'downloading'}
              onClick={() => void api.checkUpdate()}
            >
              {update?.phase === 'checking' ? t('检查中…') : t('检查更新')}
            </button>
            {update?.phase === 'available' && (
              <button className="gold" onClick={() => void api.downloadUpdate()}>
                {t('下载新版')} v{update.latestVersion}
              </button>
            )}
            {update?.phase === 'ready' && (
              <button className="gold" onClick={() => void api.applyUpdate()}>{t('重启完成更新')}</button>
            )}
          </div>
          <div style={{ color: 'var(--muted)', fontSize: 11 }}>
            {update?.phase === 'downloading'
              ? `${t('正在下载')} v${update.latestVersion}… ${update.percent ?? 0}%`
              : (update?.message ?? t('启动时自动检查新版，下载校验通过后点重启即可，账号数据不动。'))}
          </div>
        </div>

        <div className="row end">
          <button onClick={onClose}>{t('取消')}</button>
          <button
            className="gold"
            onClick={async () => {
              await api.updateSettings({
                autoHibernateMinutes: Math.max(0, Number(hibernateMin) || 0),
                memoryBudgetMB: Math.max(0, Number(budgetMB) || 0),
              });
              onClose();
              showToast('设置已保存');
            }}
          >
            {t('保存')}
          </button>
        </div>
      </div>
    </div>
  );
}
