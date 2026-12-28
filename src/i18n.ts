/**
 * 画面に出す文言。
 *
 * --- なぜライブラリを入れないか ---
 * 文言は 30 個ほどしかなく、複数形も語形変化も要らない (日本語に複数形が無く、
 * 英語側も名詞の羅列で足りている)。i18next を入れると、辞書 1 つのために
 * 読み込み・初期化・非同期の待ちが増える。増やした分に見合う仕事が無い。
 *
 * --- 判定は 1 回だけ ---
 * 読み込んだ時点で決めて、以後変わらない。試合中に切り替える物ではないし、
 * 変わり得るものにすると、文言を読むところ全部を signal にする必要が出る。
 * 確かめたいときは `?lang=en` を付ける。
 *
 * --- 英語のまま残しているもの ---
 * `LOADOUT` `PRIMARY` `OK` `Leave` `Login` `VICTORY` などのラベルは**どちらの言語でも
 * 英語**。訳し漏れではなく、元のゲームがそう表示していた物を踏襲している。
 * 訳すのは説明文のほうだけ。
 */

export type Lang = 'ja' | 'en'

function detect(): Lang {
  // 確かめる用の抜け道。日本語環境から英語を見るのに要る
  const forced = new URLSearchParams(location.search).get('lang')
  if (forced === 'ja' || forced === 'en') return forced
  // ja / ja-JP / ja-jp のどれでも拾う。それ以外は英語
  return navigator.language.toLowerCase().startsWith('ja') ? 'ja' : 'en'
}

export const lang: Lang = detect()

// 読み上げと翻訳ツールのために宣言する。index.html は決め打ちなので上書きする
document.documentElement.lang = lang

const JA = {
  // --- 入り口 ---
  'login.name': '名前',
  'login.password': 'パスワード',
  'login.nameTooShort': '名前は 2 文字以上にしてください',
  'login.passwordTooShort': 'パスワードは 6 文字以上にしてください',
  'login.confirmSent': '登録しました。確認メールのリンクを開いてから Login してください',
  'login.failed': 'Login できませんでした',
  'login.toSignIn': 'アカウントを持っている場合は Login',
  'login.toSignUp': 'アカウントを作る (Sign up)',

  // --- 部屋の一覧 ---
  'lobby.waiting': '待機中',
  'lobby.assembled': 'まもなく開始',
  'lobby.ready': '支度中',
  'lobby.countdown': 'まもなく開始',
  'lobby.playing': '対戦中',
  'lobby.over': '結果表示',
  'lobby.unreachable': 'サーバーに繋がらない',
  'lobby.expired': '長時間操作がなかったため部屋から退出しました',
  'lobby.loading': '読み込み中…',
  'lobby.rotation': 'ローテ',
  'lobby.fixed': '固定',
  'lobby.random': 'ランダム',
  'lobby.rule': 'ルール',
  'lobby.stage': 'ステージ',
  'lobby.players': 'プレイヤー',
  'lobby.red': 'レッドチーム',
  'lobby.blue': 'ブルーチーム',
  'lobby.nobody': 'まだ誰も居ない',
  'lobby.shut': '準備中',
  'home.versus': '対戦',
  'home.versusHint': '部屋を選んで、他のプレイヤーと戦う',
  'home.training': '練習',
  'home.trainingHint': 'ひとりで動きと撃ち方を試す。的が立っている',
  'home.minigames': 'ミニゲーム',
  'home.minigamesHint': 'ひとりで遊ぶ小さな種目',
  'minigames.title': 'ミニゲーム',
  'minigames.back': '戻る',
  'minigames.timeAttack': 'タイムアタック',
  'minigames.timeAttackHint': 'BB。スタートラインを出たら計測開始、ゴールに入ったら終わり。道中の的を倒すと点。猫に近づくと捕まる',
  'ta.ready': 'スタートラインを出ると計測開始',
  'ta.goal': 'GOAL',
  'ta.retry': '再挑戦',
  'touch.rotate': '横向きにしてください',


  // --- 試合中 ---
  'hud.loading': '戦場を読み込んでいます',
  'hud.waitingForOpponent': '対戦相手を待っています',
  'hud.assembledTitle': '対戦者が揃いました',
  'hud.gameSet': '試合終了',
  'hud.assembledSub': 'マッチを開始します',
  'loadout.readyGuide': 'スキルを選んで READY を押してください',
  'readyroom.left': '開始まで 残り {left} 秒',
  'loadout.left': '{note} · 残り {left} 秒',
  'readyroom.locked': 'READY 中は変えられない (取り消すと直せる)',
  'readyroom.cost': '1 段ごとに {budget} のうち 1 を使う',
  'readyroom.hold': 'READY (長押し)',
  'readyroom.cancel': 'READY を取り消す',
  'hud.matchGone': 'その試合はすでに終了しています',
  'hud.scopeHint': 'Z / ホイールで覗く',
  'hud.climbHint': 'G / △ で梯子を登る',
  'hud.resupplyHint': 'G / △ で補給',
  'hud.patHint': 'G / △ で叩いて起こす',
  'hud.dropTargetHint': 'G / △ でターゲットを落とす',
  'hud.standUpHint': '移動で匍匐 · Space で起き上がる',
  // --- 装備 ---
  'loadout.note': '装備を選んでください',
  'loadout.deployIn': '出撃まで {n}',
  'loadout.none': '持たない',

  // --- 描けない機械 ---
  'gpu.title': 'GPU が使われていません',
  'gpu.lede':
    'この機械はいま、画面をすべて CPU で描いています。この状態では数 FPS しか出ず、' +
    '遊べないうえに、相手の画面でもあなたがカクついて見えます。' +
    '下のどれかで直ります。',
  'gpu.remote': 'リモートデスクトップ越しに開いていませんか。その PC の前で直接開いてください。',
  'gpu.accel':
    'Chrome の 設定 → システム →「ハードウェア アクセラレーションが使用可能な場合は使用する」' +
    'をオンにして、ブラウザを再起動してください。',
  'gpu.driver':
    'デバイスマネージャーの「ディスプレイ アダプター」が「Microsoft 基本ディスプレイ アダプター」' +
    'になっていたら、GPU のドライバを入れてください。',
  'gpu.recheck': '直したらこのページを開き直してください。',

  // --- 試合が始まった瞬間の指令 ---
  'orders.tdm.red': 'レッドチームを倒せ!',
  'orders.tdm.blue': 'ブルーチームを倒せ!',
  'orders.dm': '全員が敵だ。生き残れ!',
  'orders.tsne.attack': 'ターゲットを基地へ持ち帰れ!',
  'orders.cap': 'ターゲットを奪い、設置ポイントで守り抜け!',
  'orders.tsne.defence': 'ターゲットを守り抜け!',

  // --- 遅れが直らない人 ---
  'lag.title': '通信の遅れが大きすぎます',
  'lag.lede':
    'サーバーとの往復に 1 秒以上かかる状態が続いたため、接続を切りました。' +
    'この状態では、あなたの姿が相手の画面で飛び、撃っても当たらなくなります。' +
    '下のどれかで直ることがあります。',
  'lag.wifi': '無線なら有線に繋ぎ替えるか、ルーターの近くへ移ってください。',
  'lag.other':
    '同じ回線で大きな通信をしていませんか (動画・更新・バックアップ)。' +
    '止めてから入り直してください。',
  'lag.vpn': 'VPN やプロキシを通していたら、外して試してください。',
  'lag.recheck': 'このページを開き直すと入り直せます。',

  // --- 試合中に離れようとした ---
  'leave.title': '部屋を出ますか',
  'leave.lede':
    '試合の最中です。出ると、残った人は数の合わない試合を続けることになります。' +
    '席が畳まれるまでの間、あなたは「居るのに動かない人」として映ります。',

  // --- 成績表 ---
  'score.blue': '青',
  'score.red': '赤',
  'score.away': '再接続中',
  'score.empty': 'まだ誰も居ない',
  'score.back': '戻る',
  // --- 試合の前のルールの説明 (ui/Briefing.tsx)。見出しはどちらも英語 (domain/match/briefing.ts) ---
  'briefing.startsIn': '開始まで 残り {n} 秒',
  'rules.dm':
    'プレイヤー全員が敵の個人戦を行います。\n' +
    'チケット {tickets} 枚がなくなるか制限時間 {minutes} 分が過ぎた時、最も多く敵を倒したプレイヤーが勝利します。\n' +
    '1 位のプレイヤーは体が光り、居場所が全員に知られます。',
  'rules.tdm':
    'レッドチーム 対 ブルーチームのチーム戦を行います。\n' +
    '相手チームのプレイヤーを倒してチケット ({tickets} 枚) を減らし、先に 0 にしたチームが勝利します。\n' +
    '制限時間 {minutes} 分が過ぎた時は、チケットを多く残したチームが勝利します。',
  'rules.tsne':
    '攻撃チーム 対 防衛チームの潜入戦を、攻守を入れ替えて 2 ラウンド行います。\n' +
    '攻撃チームは姿を消して忍び込み、ターゲットを自陣の基地まで運べば勝利します。\n' +
    '防衛チームは制限時間 {minutes} 分までターゲットを守り切れば勝利します。\n' +
    '相手チーム全員を倒すか眠らせても勝利です。{lives}',
  'rules.cap':
    'レッドチーム 対 ブルーチームで 1 つのターゲットを奪い合います。\n' +
    'ターゲットを持って自陣のゴールに留まるとカウント ({count} 秒) が減り、先に 0 にしたチームが勝利します。\n' +
    '制限時間 {minutes} 分が過ぎた時は、カウントを多く減らしたチームが勝利します。',
  'rules.lives.any': '',
  'rules.lives.none': '復活はありません。',
  'rules.lives.n': '復活は 1 人 {lives} 回までです。',
} as const

type Key = keyof typeof JA

const EN: Record<Key, string> = {
  'login.name': 'Name',
  'login.password': 'Password',
  'login.nameTooShort': 'Name must be at least 2 characters',
  'login.passwordTooShort': 'Password must be at least 6 characters',
  'login.confirmSent': 'Account created. Open the link in the confirmation email, then Login.',
  'login.failed': 'Could not sign in',
  'login.toSignIn': 'Already have an account? Login',
  'login.toSignUp': 'Create an account (Sign up)',

  'lobby.waiting': 'Waiting',
  'lobby.assembled': 'Starting soon',
  'lobby.ready': 'Getting ready',
  'lobby.countdown': 'Starting soon',
  'lobby.playing': 'In progress',
  'lobby.over': 'Results',
  'lobby.unreachable': 'Cannot reach the server',
  'lobby.expired': 'You were removed from the room after a long period of inactivity',
  'lobby.loading': 'Loading…',
  'lobby.rotation': 'Rotation',
  'lobby.fixed': 'Fixed',
  'lobby.random': 'Random',
  'lobby.rule': 'Rule',
  'lobby.stage': 'Stage',
  'lobby.players': 'Players',
  'lobby.red': 'Red team',
  'lobby.blue': 'Blue team',
  'lobby.nobody': 'Nobody here yet',
  'lobby.shut': 'Not open yet',
  'home.versus': 'VERSUS',
  'home.versusHint': 'Pick a room and fight other players',
  'home.training': 'TRAINING',
  'home.trainingHint': 'Try movement and shooting on your own. Targets are set up',
  'home.minigames': 'MINI GAMES',
  'home.minigamesHint': 'Small games to play on your own',
  'minigames.title': 'MINI GAMES',
  'minigames.back': 'Back',
  'minigames.timeAttack': 'TIME ATTACK',
  'minigames.timeAttackHint': 'BB. Cross the start line to begin, reach the goal to finish. Down targets on the way for points. Cats will catch you',
  'ta.ready': 'Cross the start line to begin',
  'ta.goal': 'GOAL',
  'ta.retry': 'RETRY',
  'touch.rotate': 'Turn your phone sideways',


  'hud.loading': 'Loading the battlefield',
  'hud.waitingForOpponent': 'Waiting for an opponent',
  'hud.assembledTitle': 'Opponents assembled',
  'hud.gameSet': 'The match is over',
  'hud.assembledSub': 'The match is about to begin',
  'loadout.readyGuide': 'Choose your skills, then press READY',
  'readyroom.left': 'Starts in {left} s',
  'loadout.left': '{note} · {left} s left',
  'readyroom.locked': "Can't change while READY (cancel to edit)",
  'readyroom.cost': 'Each level uses 1 of your {budget} points',
  'readyroom.hold': 'READY (hold)',
  'readyroom.cancel': 'Cancel READY',
  'hud.matchGone': 'That match is already over',
  'hud.scopeHint': 'Z / wheel to scope',
  'hud.climbHint': 'G / △ to climb',
  'hud.resupplyHint': 'G / △ to resupply',
  'hud.patHint': 'G / △ to wake them',
  'hud.dropTargetHint': 'G / △ to drop the target',
  'hud.standUpHint': 'MOVE TO CRAWL · SPACE TO GET UP',
  'loadout.note': 'Choose your loadout',
  'loadout.deployIn': 'Deploy in {n}',
  'loadout.none': 'None',

  'gpu.title': 'GPU IS NOT BEING USED',
  'gpu.lede':
    'This machine is currently drawing everything on the CPU. That gives only a few frames ' +
    'per second — the game is unplayable, and you also stutter on everyone else\'s screen. ' +
    'One of the steps below will fix it.',
  'gpu.remote': 'Are you connected over Remote Desktop? Open the page on the machine itself.',
  'gpu.accel':
    'In Chrome, go to Settings → System and turn on "Use graphics acceleration when available", ' +
    'then restart the browser.',
  'gpu.driver':
    'If Device Manager shows "Microsoft Basic Display Adapter" under Display adapters, ' +
    'install your GPU driver.',
  'gpu.recheck': 'Reload this page once it is fixed.',

  'orders.tdm.red': 'ELIMINATE THE RED TEAM!',
  'orders.tdm.blue': 'ELIMINATE THE BLUE TEAM!',
  'orders.dm': 'EVERYONE IS HOSTILE. SURVIVE!',
  'orders.tsne.attack': 'BRING THE TARGET BACK TO BASE!',
  'orders.cap': 'SEIZE THE TARGET AND HOLD YOUR GOAL!',
  'orders.tsne.defence': 'GUARD THE TARGET!',

  'lag.title': 'YOUR CONNECTION IS TOO SLOW',
  'lag.lede':
    'The round trip to the server stayed above one second, so you were disconnected. ' +
    'At that latency you jump around on everyone else\'s screen and your shots stop landing. ' +
    'One of the steps below may fix it.',
  'lag.wifi': 'On Wi-Fi? Switch to a wired connection, or move closer to the router.',
  'lag.other':
    'Is something else on the same line using bandwidth (video, updates, backups)? ' +
    'Stop it and rejoin.',
  'lag.vpn': 'If you are behind a VPN or proxy, try without it.',
  'lag.recheck': 'Reload this page to rejoin.',

  'leave.title': 'LEAVE THE ROOM?',
  'leave.lede':
    'A match is in progress. If you leave, everyone else keeps playing a match that no ' +
    'longer has even sides — and until your seat is folded away you show up as someone ' +
    'who is there but never moves.',

  'score.blue': 'BLUE',
  'score.red': 'RED',
  'score.away': 'Reconnecting',
  'score.empty': 'Nobody yet',
  'score.back': 'Back',
  'briefing.startsIn': 'Starts in {n}s',
  'rules.dm':
    'Every player is your enemy.\n' +
    'When the {tickets} shared tickets run out or {minutes} minutes pass, the player with the most kills wins.\n' +
    'The player in first place glows, giving away their position.',
  'rules.tdm':
    'Red Team versus Blue Team.\n' +
    'Take down enemy players to drain their {tickets} tickets. The first team to bring the other to 0 wins.\n' +
    'If {minutes} minutes pass, the team with more tickets left wins.',
  'rules.tsne':
    'Attackers versus defenders, over two rounds with sides swapped.\n' +
    'Attackers are invisible. They win by carrying the target back to their own base.\n' +
    'Defenders win by guarding the target for {minutes} minutes.\n' +
    'Taking down or sleeping the whole enemy team also wins. {lives}',
  'rules.cap':
    'Red Team versus Blue Team, fighting over a single target.\n' +
    'Hold the target inside your goal to run down your {count}-second count. The first team to 0 wins.\n' +
    'If {minutes} minutes pass, the team that ran down more of its count wins.',
  'rules.lives.any': '',
  'rules.lives.none': 'No respawns.',
  'rules.lives.n': 'Each player can respawn {lives} times.',
}

const TABLE: Record<Lang, Record<Key, string>> = { ja: JA, en: EN }

/**
 * 文言を引く。
 *
 * @param params `{n}` の形の差し込み。数字を文の中へ入れる所だけで使う
 */
export function t(key: Key, params?: Record<string, string | number>): string {
  const text = TABLE[lang][key]
  if (!params) return text
  return text.replace(/\{(\w+)\}/g, (whole, name: string) =>
    name in params ? String(params[name]) : whole,
  )
}
