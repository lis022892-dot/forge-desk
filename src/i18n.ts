// ForgeDesk i18n: zh (source) / en / ja. Language stored in localStorage,
// default follows system language. Missing keys fall back to Chinese.
export type Lang = 'zh' | 'en' | 'ja';

const KEY = 'forgedesk-lang';

export function getLang(): Lang {
  const saved = localStorage.getItem(KEY);
  if (saved === 'zh' || saved === 'en' || saved === 'ja') return saved;
  const sys = navigator.language.toLowerCase();
  if (sys.startsWith('ja')) return 'ja';
  if (sys.startsWith('zh')) return 'zh';
  return 'en';
}

export function setLang(lang: Lang): void {
  localStorage.setItem(KEY, lang);
  window.dispatchEvent(new CustomEvent('forgedesk-lang', { detail: lang }));
}

const DICT: Record<string, { en: string; ja: string }> = {
  '加载中…': { en: 'Loading…', ja: '読み込み中…' },
  '已锁定，输入 PIN 解锁': { en: 'Locked. Enter PIN to unlock', ja: 'ロック中。PINを入力して解除' },
  'PIN 不正确': { en: 'Wrong PIN', ja: 'PINが違います' },
  '解锁': { en: 'Unlock', ja: 'ロック解除' },
  '多 Muse 账号工作台': { en: 'Multi-account AI desk', ja: 'マルチアカウント作業台' },
  '刷新': { en: 'Reload', ja: '再読み込み' },
  '查找': { en: 'Find', ja: '検索' },
  '迷你小窗': { en: 'Mini window', ja: 'ミニウィンドウ' },
  '导入技能包': { en: 'Import skill bundle', ja: 'スキルバンドル取込' },
  '设置': { en: 'Settings', ja: '設定' },
  '锁定': { en: 'Lock', ja: 'ロック' },
  '账号': { en: 'Accounts', ja: 'アカウント' },
  '＋ 添加': { en: '＋ Add', ja: '＋ 追加' },
  '置顶': { en: 'Pinned', ja: '固定' },
  '休眠中': { en: 'Sleeping', ja: 'スリープ中' },
  '运行中': { en: 'Running', ja: '実行中' },
  '内存': { en: 'Memory', ja: 'メモリ' },
  '降级中': { en: 'Throttled', ja: '省メモリ中' },
  '总占用': { en: 'Total', ja: '合計' },
  '预算': { en: 'budget', ja: '予算' },
  '活跃内存预算（MB，默认 10240，0 = 不设；超预算按最久未用休眠后台账号）': {
    en: 'Active memory budget (MB, default 10240, 0 = off; over budget sleeps least-recently-used background accounts)',
    ja: 'アクティブメモリ予算（MB、デフォルト10240、0=オフ。超過時は最古のバックグラウンドをスリープ）',
  },
  '掉登录': { en: 'Logged out', ja: 'ログアウト' },
  '冷却': { en: 'Cooldown', ja: 'クールダウン' },
  '休眠': { en: 'Sleep', ja: 'スリープ' },
  '关闭分屏': { en: 'Close split', ja: '分割を閉じる' },
  '分屏打开': { en: 'Open in split', ja: '分割で開く' },
  '设冷却': { en: 'Set cooldown', ja: 'クールダウン設定' },
  '编辑': { en: 'Edit', ja: '編集' },
  '还没有账号。点「＋ 添加」建第一个，登录状态会独立保存在本机。': {
    en: 'No accounts yet. Click "＋ Add" to create the first one. Login sessions stay isolated on this machine.',
    ja: 'アカウントがまだありません。「＋ 追加」で最初の1つを作成。ログイン状態はこのPCに分離保存されます。',
  },
  '切账号': { en: 'switch account', ja: 'アカウント切替' },
  '轮换': { en: 'rotate', ja: 'ローテーション' },
  '缩放': { en: 'zoom', ja: 'ズーム' },
  '迷你窗': { en: 'mini window', ja: 'ミニウィンドウ' },
  '数据全本地 · 零遥测 · 无自动更新': { en: 'All local · Zero telemetry · No auto-update', ja: '全てローカル · テレメトリなし · 自動更新なし' },
  '欢迎使用 ForgeDesk': { en: 'Welcome to ForgeDesk', ja: 'ForgeDesk へようこそ' },
  '添加一个 Muse 账号开始。每个账号的登录状态互相隔离、保存在本机。': {
    en: 'Add an account to start. Every login session is isolated and stored locally. Works with Muse, Grok, Gemini, Doubao and any site URL.',
    ja: 'アカウントを追加して開始。各ログインは分離してローカル保存。Muse / Grok / Gemini / 豆包など任意のURLに対応。',
  },
  '添加账号': { en: 'Add account', ja: 'アカウント追加' },
  '拖动调整分屏比例': { en: 'Drag to resize split', ja: 'ドラッグで分割比率を調整' },
  '页内查找…': { en: 'Find in page…', ja: 'ページ内検索…' },
  '退出迷你窗': { en: 'Exit mini window', ja: 'ミニウィンドウ終了' },
  '当前：': { en: 'Current: ', ja: '現在：' },
  ' · 分屏中（拖中间分割线调比例）': { en: ' · Split view (drag divider to resize)', ja: ' · 分割表示中（仕切りをドラッグ）' },
  '账号已保存': { en: 'Account saved', ja: 'アカウントを保存しました' },
  '账号已删除（本机分区数据保留，可在备份中清理）': { en: 'Account deleted (local partition kept)', ja: 'アカウント削除（ローカルデータは保持）' },
  '设定额度冷却': { en: 'Set quota cooldown', ja: 'クォータ・クールダウン設定' },
  '冷却分钟数（到期桌面通知）': { en: 'Cooldown minutes (desktop notice when done)', ja: 'クールダウン分数（終了時に通知）' },
  '分钟': { en: 'min', ja: '分' },
  '清除冷却': { en: 'Clear cooldown', ja: 'クールダウン解除' },
  '取消': { en: 'Cancel', ja: 'キャンセル' },
  '冷却已设定': { en: 'Cooldown set', ja: 'クールダウンを設定しました' },
  '设定': { en: 'Set', ja: '設定' },
  '技能包：': { en: 'Skill bundle: ', ja: 'スキルバンドル：' },
  '导入提示词': { en: 'Import prompt', ja: '取込プロンプト' },
  '已复制到剪贴板': { en: 'Copied to clipboard', ja: 'クリップボードにコピーしました' },
  '复制提示词': { en: 'Copy prompt', ja: 'プロンプトをコピー' },
  '关闭': { en: 'Close', ja: '閉じる' },
  '已填入当前账号输入框，检查后按发送': { en: 'Filled into current account. Review, then send', ja: '現在のアカウントに入力済み。確認して送信' },
  '自动填入失败，提示词已复制到剪贴板，请手动粘贴': { en: 'Auto-fill failed. Prompt copied, paste manually', ja: '自動入力失敗。プロンプトをコピー済み、手動で貼付' },
  '填入当前账号': { en: 'Fill into current account', ja: '現在のアカウントに入力' },
  '编辑账号': { en: 'Edit account', ja: 'アカウント編集' },
  '账号名称': { en: 'Account name', ja: 'アカウント名' },
  '如：主号 / 备用号': { en: 'e.g. Main / Backup / Grok', ja: '例：メイン / サブ / Grok' },
  '备注': { en: 'Note', ja: 'メモ' },
  '可选': { en: 'Optional', ja: '任意' },
  '目标 URL': { en: 'Target URL', ja: '対象URL' },
  '置顶（防自动休眠）': { en: 'Pin (prevent auto-sleep)', ja: '固定（自動スリープ防止）' },
  '删除账号': { en: 'Delete account', ja: 'アカウント削除' },
  '保存': { en: 'Save', ja: '保存' },
  '后台账号自动休眠（分钟，0 = 关闭）': { en: 'Auto-sleep background accounts (minutes, 0 = off)', ja: 'バックグラウンド自動スリープ（分、0=オフ）' },
  'PIN 隐私锁（4–8 位数字，scrypt 哈希存储）': { en: 'PIN lock (4–8 digits, scrypt hashed)', ja: 'PINロック（4〜8桁、scryptハッシュ）' },
  '输入新 PIN 可更换': { en: 'Enter new PIN to change', ja: '新しいPINで変更' },
  '设定 PIN': { en: 'Set PIN', ja: 'PIN設定' },
  'PIN 须为 4–8 位数字': { en: 'PIN must be 4–8 digits', ja: 'PINは4〜8桁の数字' },
  'PIN 已设定': { en: 'PIN set', ja: 'PINを設定しました' },
  '启用 PIN 锁': { en: 'Enable PIN lock', ja: 'PINロック有効化' },
  '启动时锁定': { en: 'Lock on startup', ja: '起動時にロック' },
  '环境备份（账号配置 + 登录分区数据，打包 zip）': { en: 'Environment backup (accounts + login data, zip)', ja: '環境バックアップ（アカウント+ログインデータ、zip）' },
  '备份已导出': { en: 'Backup exported', ja: 'バックアップを書き出しました' },
  '已取消': { en: 'Cancelled', ja: 'キャンセルしました' },
  '导出失败：': { en: 'Export failed: ', ja: '書き出し失敗：' },
  '导出备份': { en: 'Export backup', ja: 'バックアップ書出' },
  '已导入': { en: 'Imported ', ja: '取込済み ' },
  '个账号': { en: ' accounts', ja: ' アカウント' },
  '导入失败：': { en: 'Import failed: ', ja: '取込失敗：' },
  '导入备份': { en: 'Import backup', ja: 'バックアップ取込' },
  '备份包含登录 cookie 数据，请妥善保管，不要外发。PIN 哈希不随备份导出。': {
    en: 'Backup contains login cookies. Keep it safe, never share. PIN hash is not exported.',
    ja: 'バックアップにはログインCookieが含まれます。安全に保管し共有しないでください。PINハッシュは含まれません。',
  },
  '版本': { en: 'Version', ja: 'バージョン' },
  '检查新版（打开 GitHub）': { en: 'Check for updates (GitHub)', ja: '更新確認（GitHub）' },
  '无自动更新：新版手动下载替换即可。': { en: 'No auto-update: download new versions manually.', ja: '自動更新なし：新版は手動ダウンロード。' },
  '设置已保存': { en: 'Settings saved', ja: '設定を保存しました' },
  '语言 / Language / 言語': { en: '语言 / Language / 言語', ja: '语言 / Language / 言語' },
  '本地控制接口（仅 127.0.0.1 + token，让助手操作已登录账号）': {
    en: 'Local control API (127.0.0.1 + token only; lets your assistant operate logged-in accounts)',
    ja: 'ローカル制御API（127.0.0.1 + トークンのみ。ログイン済みアカウントを操作）',
  },
  '启用控制接口': { en: 'Enable control API', ja: '制御APIを有効化' },
  '未运行': { en: 'Not running', ja: '停止中' },
  '数据目录': { en: 'Data directory', ja: 'データフォルダ' },
  '已从旧目录迁移，旧目录保留未删，确认无误后可手动删除': {
    en: 'Migrated from the old directory (kept, not deleted — remove it manually after verifying)',
    ja: '旧フォルダから移行済み（旧フォルダは保持。確認後に手動削除可）',
  },
  '文件代理白名单目录（助手只能读写这些目录）': {
    en: 'File-proxy whitelist directories (assistant can only read/write these)',
    ja: 'ファイル代理ホワイトリスト（このフォルダのみ読み書き可）',
  },
  '程序目录 · 默认': { en: 'App directory · default', ja: 'アプリフォルダ · 既定' },
  '移除': { en: 'Remove', ja: '削除' },
  '添加白名单目录': { en: 'Add whitelist directory', ja: 'ホワイトリストに追加' },
  '存储位置（账号、登录、工单、日志保存在这里）': {
    en: 'Storage location (accounts, logins, jobs and logs live here)',
    ja: '保存場所（アカウント・ログイン・ジョブ・ログ）',
  },
  '当前数据目录': { en: 'Current data directory', ja: '現在のデータフォルダ' },
  '占用': { en: 'Size', ja: '使用量' },
  '计算中…': { en: 'Calculating…', ja: '計算中…' },
  '打开文件夹': { en: 'Open folder', ja: 'フォルダを開く' },
  '更改位置': { en: 'Change location', ja: '場所を変更' },
  '恢复默认': { en: 'Restore default', ja: '既定に戻す' },
  '默认位置': { en: 'Default location', ja: '既定の場所' },
  '自定义位置': { en: 'Custom location', ja: 'カスタム場所' },
  '重启后迁移到': { en: 'Will migrate on restart to', ja: '再起動後に移行先' },
  '立即重启迁移': { en: 'Restart now to migrate', ja: '今すぐ再起動して移行' },
  '取消待迁移': { en: 'Cancel pending migration', ja: '移行をキャンセル' },
  '迁移失败，已回退旧目录，数据未丢': {
    en: 'Migration failed; fell back to the old directory, no data lost',
    ja: '移行失敗。旧フォルダに戻しました（データは無事）',
  },
  '目标已有 ForgeDesk 数据，切换过去将使用那份数据，不会覆盖合并。确定吗？': {
    en: 'The target already has ForgeDesk data. Switching will use that data without overwriting or merging. Continue?',
    ja: '移行先に既存のForgeDeskデータがあります。そのデータを使い、上書き・統合しません。続けますか？',
  },
  '已设定，重启后自动迁移（旧目录保留不删）': {
    en: 'Set. Migration runs on restart (old directory is kept)',
    ja: '設定済み。再起動時に移行します（旧フォルダは保持）',
  },
  '已是默认位置': { en: 'Already at the default location', ja: '既に既定の場所です' },
  '下载保存位置': { en: 'Download save location', ja: 'ダウンロード保存先' },
  '当前下载目录': { en: 'Current download directory', ja: '現在のダウンロードフォルダ' },
  '系统默认': { en: 'System default', ja: 'システム既定' },
  '选择文件夹': { en: 'Choose folder', ja: 'フォルダを選択' },
  '下载完成': { en: 'Download complete', ja: 'ダウンロード完了' },
  '下载失败': { en: 'Download failed', ja: 'ダウンロード失敗' },
  '下载已取消': { en: 'Download cancelled', ja: 'ダウンロードをキャンセルしました' },
  '下载目录不可用，已回退系统默认保存': {
    en: 'Download folder unavailable; fell back to system default',
    ja: 'ダウンロードフォルダが使えないためシステム既定にフォールバック',
  },
  '登录、扫码、密码、付款永远由你本人操作，接口不提供这些能力。': {
    en: 'Login, QR scan, password and payment are always yours — the API provides none of them.',
    ja: 'ログイン・QR・パスワード・支払いは常に本人操作。APIにはその機能はありません。',
  },
  '🗺 画板': { en: '🗺 Board', ja: '🗺 ボード' },
  '返回账号': { en: 'Back to accounts', ja: 'アカウントへ戻る' },
  '加载画板…': { en: 'Loading board…', ja: 'ボード読込中…' },
  '便签': { en: 'Note', ja: '付箋' },
  '笔记本': { en: 'Notebook', ja: 'ノート' },
  '群聊': { en: 'Group', ja: 'グループ' },
  '群聊派单': { en: 'Group dispatch', ja: 'グループ配分' },
  '员工': { en: 'Employee', ja: '従業員' },
  '工单': { en: 'Job', ja: 'タスク' },
  '适应画布': { en: 'Fit view', ja: '全体表示' },
  '刷新数据': { en: 'Refresh data', ja: 'データ更新' },
  '恢复隐藏节点': { en: 'Restore hidden', ja: '非表示を復元' },
  '小地图': { en: 'Minimap', ja: 'ミニマップ' },
  '滚轮缩放 · 拖空白平移 · 右侧圆点拖出连线 · Delete 删除选中': {
    en: 'Scroll to zoom · drag to pan · drag right dot to link · Delete removes selection',
    ja: 'ホイールで拡大 · ドラッグで移動 · 右の点から線を引く · Deleteで削除',
  },
  '打开': { en: 'Open', ja: '開く' },
  '分屏': { en: 'Split', ja: '分割' },
  '派单': { en: 'Dispatch', ja: '配分' },
  '已派单进工单队列': { en: 'Dispatched to job queue', ja: 'タスクキューへ配分済み' },
  '拖出连线': { en: 'Drag to link', ja: 'ドラッグで接続' },
};

let current: Lang = getLang();
window.addEventListener('forgedesk-lang', (e) => {
  current = (e as CustomEvent<Lang>).detail;
});

export function t(zh: string): string {
  if (current === 'zh') return zh;
  return DICT[zh]?.[current] ?? zh;
}
