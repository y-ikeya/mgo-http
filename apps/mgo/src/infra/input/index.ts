import { advanceHold, newHold, takeTap, type Hold } from './hold'

/** 操作方法。auto は「最後に触ったほう」を使う */
export type InputDevice = 'auto' | 'keyboard' | 'gamepad'

/**
 * スティックの遊び。
 *
 * 安物のパッドは中立でも 0.1 前後を返し続けるので、これを取らないと
 * 手を離しているのにキャラが歩き、視点が回り続ける。
 */
/** もがきに数えるキー (眠っている間は歩けないので空いている) */
const STRUGGLE_KEYS = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD'])
/** もがきに数える左スティックの倒し具合。小さく揺らしても回したことにしない */
const STRUGGLE_STICK = 0.6

const STICK_DEADZONE = 0.12

/**
 * 視点スティックの応答カーブの指数。
 *
 * 1 (線形) だと、細かく狙う領域と素早く振り向く領域を 1 本のスティックで
 * 両立できない。2 乗にすると倒し始めがゆっくりで、大きく倒したときだけ速くなる。
 */
/** 一覧を 1 段送ったとみなすスティックの倒し具合 */
const LIST_THRESHOLD = 0.55
/** 倒しっぱなしのときに次の段へ送るまで (ms) */
const LIST_REPEAT = 180

const LOOK_CURVE = 2

/**
 * 視点スティックを倒し切ったときの速さ (px/秒 相当)。
 *
 * マウスの移動量 (px) と同じ単位に換算して camera.addLook へ渡すので、
 * 感度の設定はマウスと共有できる。
 */
const LOOK_SPEED = 1400

/**
 * ボタンの割り当て (標準マッピング)。
 *
 * PS5 のコントローラーはブラウザから "standard" として見えるので、
 * 添字で書ける。× □ ○ の位置は Xbox 系とも一致する。
 */
const PAD_BUTTONS = {
  /** R2 / RT。**R1 は持ち替えに使う**ので、撃つのは引き金だけ */
  fire: [7],
  /** L2 / LT */
  aim: [6],
  /** × / A */
  roll: [0],
  /** ○ / B。目の前の窓枠・塀を跳び越える (しゃがみの指から分けた。土嚢の前でしゃがめなかった) */
  vault: [1],
  /** □ / X */
  reload: [2],
  /** L3 / 左スティック押し込み。定型文のボイスの一覧を出す (続きは十字キー) */
  voice: [10],
  /**
   * L1。**単押しでダンボール、長押しで道具の一覧。**
   *
   * 鍵盤の C と同じ役。武器 (R1) と左右で対になっていて、どちらの系統を
   * 送っているかが指で分かる。構えている間も同じ (倍率は △)。
   */
  box: [4],
  /**
   * 十字キー。**支度の画面を送る。**
   *
   * 遊びの最中は上が支援の持ち替え、下が敬礼、左右は覗いている間の傾き (lean) に使う。
   * **支度の画面が開いている間は遊びの操作を読まない**ので、ぶつからない。
   */
  menuUp: [12],
  menuDown: [13],
  menuLeft: [14],
  menuRight: [15],
  /** 十字キー上。支援の道具 (手榴弾など) に持ち替える。遊びの最中は空いている */
  support: [12],
  /** 十字キー下。**支度の画面では行を送るほうに使う** */
  salute: [13],
  /**
   * OPTIONS / START と、**タッチパッドの押し込み** (DualShock 4 / DualSense の真ん中、標準マッピングの 17)。
   * 全画面で OPTIONS を 2 回目以降押すとブラウザの「Esc で全画面表示を終了」が出てメニューが開かない
   * 環境があった (2026-11-09 本人、DualShock 4。偽のパッドでは再現しない)。押しやすい真ん中でも開けるように
   */
  menu: [9, 17],
  /**
   * R1。**単押しで持ち替え、長押しで一覧。**
   *
   * 鍵盤の Q と同じ役。撃つ指 (R2) の隣に置いて、構えたまま持ち替えられる。
   */
  swap: [5],
  /**
   * △ / Y を**構えている間だけ**。倍率を 1 段上げる (一番上まで行ったら戻る)。
   *
   * MGO2 は構え中の △ で主観 / 倍率だった (2026-11-10 本人)。前は R3 だったが、R3 は肩の
   * 持ち替えに譲った。構えていない △ は置く / 拾う (drop が構えている間だけ手を引く)。
   *
   * **十字キー右は持たない。** 覗いている間は右へ傾く指 (lean の menuRight) で、両方に
   * 割り当てていた頃は傾こうとすると倍率が送られ、一番上を越えて主観から外れた (2026-10-17 本人)
   */
  zoom: [3],
  /**
   * R3 (右スティック押し込み) を**構えている間だけ**。肩越しの左右を持ち替える。
   *
   * MGO2 は構え中の R3 で左肩へ寄った (2026-11-10 本人)。持ち手は変わらず、カメラだけ
   */
  shoulder: [11],
  /** △ / Y。置く / 拾う。**構えている間は倍率 (zoom) に譲る** */
  drop: [3],
} as const

type PadAction = keyof typeof PAD_BUTTONS

/**
 * 操作の割り当て。**キーもパッドもここだけが知っている。**
 *
 * --- なぜ 1 か所に寄せたか ---
 * 前は呼ぶ側が `consumeAction('roll', 'Space')` のように**キーコードを持って**
 * いた。同じ割り当てが Game の中に 10 か所以上散っていて、しかも「見張るキー」
 * の一覧 (LOCK_KEYS) が別にあった。片方だけ直すと**画面には出るのに押しても
 * 効かない**が起きる — 実際、銃を 1 挺増やして装備の番号が 5・6 まで伸びた
 * ときに踏んだ。
 *
 * 表から見張るキーも導くので、足し忘れる場所が無くなる。
 *
 * --- 単押しと長押しもここで決める ---
 * `hold` がある操作は、**離すまで単押しか長押しか決まらない**。0.17 秒を
 * 超えたらその場で長押しが立ち、超える前に離せば単押しが立つ。
 *
 * 「Space をどれだけ押したか」は遊びのルールでも描画でもないので、数えるのは
 * ここ。呼ぶ側は**意味だけ**受け取る (しゃがむのか、転がるのか)。
 */
/** 右クリックの押下を、キーと同じ「押し始め」の控えに載せるための名前 (KeyboardEvent.code には無い名前) */
const MOUSE_RIGHT = 'MouseRight'

const BINDINGS = {
  /*
   * しゃがみ (単押し) と回避 (長押し)。どちらも「体を低くする」動作なので、
   * 同じ指で出せるほうが素直。しゃがむ延長に回避があり、深く押し込むと転がる。
   *
   * 0.17 秒 — 短すぎるとしゃがもうとして転がり、長すぎると避けようとして
   * 間に合わない。人がキーを叩く時間はおよそ 0.1 秒なので、その少し上。
   *
   * 長押しの意味は Game が姿勢で読み替える — しゃがんで移動を入れていなければ、
   * 転がらずにその場で伏せる (Game.ts の updateStanceInput)。
   */
  // 時間は設定画面で変えられる (lookScale.longPress)。ここは既定
  stance: { keys: ['Space'], pad: 'roll', hold: 0.17 },
  /** 跳び越え。目の前に枠や塀があるときだけ効く (無ければ何もしない) */
  vault: { keys: ['KeyF'], pad: 'vault' },
  reload: { keys: ['KeyR'], pad: 'reload' },
  menu: { keys: ['Tab'], pad: 'menu' },
  salute: { keys: ['KeyV'], pad: 'salute' },
  /** 定型文のボイス。T で番号の一覧を出し、1〜5 で言う (domain/player/voice.ts) */
  voice: { keys: ['KeyT'], pad: 'voice' },
  zoom: { keys: ['KeyZ'], pad: 'zoom', padOnlyWhenAiming: true },
  /** 肩越しの左右。パッドは構え中の R3 だけ (構えていない R3 は空き) */
  shoulder: { keys: ['KeyX'], pad: 'shoulder', padOnlyWhenAiming: true },
  /**
   * 武器の一覧。単押しで往復、押している間は一覧を送る。
   *
   * **構えている間の R1 は殺す刺突に譲る** (killStab)。構えたままでは持ち替え
   * られない (domain/item/inventory.ts) ので、構えている R1 は元々空いていた
   */
  swapWeapon: { keys: ['KeyQ'], pad: 'swap', yieldsWhenAiming: true },
  /**
   * ナイフを構えて殺す刺突。**パッドは R1。** 鍵盤は左クリック (引き金) が殺す
   * 刺突なので、ここにキーは無い (Game.ts の updateTrigger)
   */
  killStab: { keys: [], pad: 'swap' },
  /**
   * ナイフを構えて眠らせる刺突 (スタンナイフ)。**鍵盤は右クリック** (Mac のトラックパッドなら 2 本指)。
   * ナイフを持っている間は右クリックを構えに使わず、構えは Shift (rightClickStuns)。
   * X だった頃は手が遠かった (本人 2026-10-20)。パッドは R2 (引き金) なので、ここにボタンは無い。
   * 充電が満ちていなければ振らない
   */
  stunStab: { keys: [MOUSE_RIGHT] },
  /** 道具の一覧。単押しでダンボール、押している間は一覧 */
  swapTool: { keys: ['KeyC'], pad: 'box' },
  /** パッドの △ は構えている間は倍率 (zoom) が使う */
  drop: { keys: ['KeyG'], pad: 'drop', yieldsWhenAiming: true },
  toSupport: { keys: ['KeyE'], pad: 'support' },
  /**
   * 戦場へ出る / READY。**3 つ受ける** — 右手が置き場所によって違う。
   *
   * パッドは × (roll と同じボタン)。**遊びの最中は転がる**が、支度の画面が
   * 開いている間は転がれないので取り合いにならない。決定に × を使うのは、
   * 一覧を送る指 (十字キー) の反対側に置くため。
   */
  spawn: { keys: ['Enter', 'KeyL'], pad: 'roll' },
  /**
   * 支度の画面を送る。**遊びの最中は読まない** (呼ぶ側が支度中しか見ない)。
   *
   * 上下で枠を移り、左右でその枠の中を選ぶ。**選んだ時点で効く** — 数字キーで
   * 押したときと同じで、決定の一手間を挟まない。挟むと、選んだのに効いて
   * いない状態が生まれて、READY を押すまで気づけない。
   */
  menuUp: { keys: ['ArrowUp'], pad: 'menuUp' },
  menuDown: { keys: ['ArrowDown'], pad: 'menuDown' },
  menuLeft: { keys: ['ArrowLeft'], pad: 'menuLeft' },
  menuRight: { keys: ['ArrowRight'], pad: 'menuRight' },
} as const satisfies Record<
  string,
  { keys: readonly string[]; pad?: PadAction; hold?: number; yieldsWhenAiming?: boolean; padOnlyWhenAiming?: boolean }
>

export type Action = keyof typeof BINDINGS

/**
 * 装備を選ぶ数字。**並び順から出す。**
 *
 * 直に書くと、銃が 1 挺増えたときに番号が重なる / 見張り漏れが出る。
 * 枠の数だけ用意しておいて、いくつ使うかは呼ぶ側が決める。
 */
const SLOT_KEYS = Array.from({ length: 9 }, (_, i) => `Digit${i + 1}`)

/**
 * これを押したら視点を掴む。
 *
 * 何のキーでも掴むようにすると、リロード (F5) や開発者ツールを開こうとした
 * ときにも画面が飛ぶ。遊ぶ操作に限る。
 */
/**
 * 指でなぞった画素を、マウスの移動の何倍として扱うか。画面が小さいので、マウスと同じでは
 * 振り向くのに何度もなぞることになる
 */
const TOUCH_LOOK_GAIN = 1.6

/** ホイールを 1 段と見なす量 (画素)。マウスの 1 ノッチが 100 前後 */
const WHEEL_STEP = 40

/** 1 段動かしてから次まで空ける時間 (ms)。トラックパッドの一振りで飛ばないように */
const WHEEL_COOLDOWN = 140

/**
 * 見張るキー。**割り当ての表から導く。**
 *
 * 手で並べていた頃は、操作を足すたびに 2 か所を直すことになっていた
 * (BINDINGS のコメントに経緯)。移動と構えだけは表に無いので足す —
 * あちらは「押している間ずっと」なので、操作の名前ではなく生のキーで読む。
 */
const LOCK_KEYS = new Set<string>([
  'KeyW', 'KeyA', 'KeyS', 'KeyD',
  'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight',
  'ShiftLeft', 'ShiftRight',
  ...Object.values(BINDINGS).flatMap((bind) => [...bind.keys]),
  ...SLOT_KEYS,
])

/**
 * キーボード + マウス、およびゲームパッドの入力。
 *
 * キーは押下状態をポーリング、マウス移動は「前フレームからの差分」を溜めて
 * ゲームループ側が毎フレーム消費する。ポインタロック中しか視点操作は受け付けない。
 *
 * ゲームパッドは Gamepad API がイベントを出さないので毎フレーム読みに行く
 * (接続の抜き差しだけがイベント)。押した瞬間を取るために前フレームの状態を控える。
 */
export class Input {
  private readonly pressed = new Set<string>()
  /** このフレームに押し始めたキー。押しっぱなしの連続入力と区別するため */
  private readonly justPressed = new Set<string>()
  private target: HTMLElement | null = null

  /** 未消費のマウス移動量 (px) */
  private lookX = 0
  private lookY = 0

  /** 左ボタン押しっぱなし = フルオート射撃。発射レートはゲームループ側が管理する */
  private fireHeld = false
  /** 右ボタン押しっぱなし = 構え */
  private aimHeld = false

  /** どの操作方法を使うか */
  private device: InputDevice = 'auto'
  /** auto のときに実際に使っているほう。最後に入力があったデバイスへ倒れる */
  private lastUsed: 'keyboard' | 'gamepad' = 'keyboard'
  /** 接続中のパッドの index。無ければ null */
  private padIndex: number | null = null
  /** 前フレームのボタン状態。押した瞬間を取るのに使う */
  private padPrevious: boolean[] = []
  private padPressed: boolean[] = []
  /** スティックから作った、このフレームの視点移動量 (px 相当) */
  private padLookX = 0
  private padLookY = 0
  private padMoveX = 0
  private padMoveZ = 0

  /*
   * **指の入力** (スマホ、2026-12-28 本人「スマホで遊べるくらいにしたい」)。画面に重ねた板
   * (presentation/ui/TouchControls.tsx) が書き込む。移動はスティックと同じく倒し具合 (0..1)、
   * 視点はなぞった画素、撃つ・構えるは押している間。しゃがみ・装填は**キーを押したのと同じ** (touchKey) —
   * 短押し・長押しの決まりをキーボードと共有するため
   */
  private touchMoveX = 0
  private touchMoveZ = 0
  private touchFireHeld = false
  private touchAimHeld = false
  /** 一度でも指で触ったか。触ったら視点の掴み (pointer lock) 無しで操作を受け付ける */
  private touched = false

  private readonly onKeyDown = (e: KeyboardEvent) => {
    // Space はページスクロールを起こすので、操作中は既定動作を止める
    if (e.code === 'Space' && this.locked) e.preventDefault()
    // Tab は入力欄の移動に使われる。成績表を出すのに使うので押さえる
    if (e.code === 'Tab') e.preventDefault()

    // 動かそうとした時点で視点も掴む。
    //
    // ブラウザはユーザーの操作からしかポインタを掴ませてくれないので、
    // 画面を出した瞬間に自動で、というのはできない。ただ「まずクリック」を
    // 挟む必要は無い — 最初に押したキーがその操作を兼ねればいい。
    //
    // カーソルが要るときは Tab で外す、という約束にしたので、
    // 掴んでいない状態を待つ理由がそもそも無くなった。
    if (!this.locked && this.wantsLock && LOCK_KEYS.has(e.code)) this.requestLock()

    // 成績表を Tab で閉じるとき。掴み直すのはこの場でやる必要がある —
    // 実際に閉じるのは次の tick だが、その頃には「ユーザーの操作の最中」では
    // なくなっていて、ブラウザが掴ませてくれない。
    if (e.code === 'Tab' && !this.wantsLock) this.requestLock()
    // もがく (眠っている間に早く起きる)。**前と違うキー**を押した時だけ数える — 押しっぱなしや
    // 同じキーの連打では起きない。4 回で左スティック 1 回転ぶん
    if (!this.pressed.has(e.code) && STRUGGLE_KEYS.has(e.code) && e.code !== this.struggleKey) {
      this.struggleKey = e.code
      this.struggleUnits += 0.25
    }
    // keydown はキーリピートで繰り返し飛んでくるので、初回だけ立ち上がりとして記録する
    if (!this.pressed.has(e.code)) this.justPressed.add(e.code)
    this.pressed.add(e.code)
  }

  private readonly onKeyUp = (e: KeyboardEvent) => {
    this.pressed.delete(e.code)
  }

  /** フォーカスを失うとキーの up を取りこぼすため、押しっぱなし状態を解除する */
  private readonly onBlur = () => {
    this.clearHeld()
  }

  private readonly onMouseDown = (e: MouseEvent) => {
    // ロック取得のためのクリックでは何も起こさない。効くのはロック中の押下だけ。
    if (!this.locked) {
      this.requestLock()
      return
    }
    if (e.button === 0) this.fireHeld = true
    if (e.button === 2) {
      // ナイフを持っている間は構えではなく眠らせる刺突 (stunStab)。構えは Shift
      if (this.rightClickStuns) {
        this.justPressed.add(MOUSE_RIGHT)
        this.lastUsed = 'keyboard'
      } else {
        this.aimHeld = true
      }
    }
  }

  /**
   * 右クリックを眠らせる刺突に使うか。**ナイフを持っている間だけ** (呼ぶ側が毎コマ立てる)。
   * その間の構えは Shift (右クリックを構えと刺突で取り合わない)
   */
  rightClickStuns = false

  private readonly onMouseUp = (e: MouseEvent) => {
    if (e.button === 0) this.fireHeld = false
    if (e.button === 2) this.aimHeld = false
  }

  /** 右クリックでブラウザのメニューが出ると構えが解除されるため潰す */
  private readonly onContextMenu = (e: Event) => {
    e.preventDefault()
  }

  /**
   * ホイールは倍率の上げ下げに使う。
   *
   * 送られてくる値が環境で桁違いに違うので、そのまま足すと使い物にならない。
   *
   *   マウス       1 ノッチで 100 前後 (画素) か 3 前後 (行)
   *   トラックパッド 2 本指で細かい値を大量に
   *
   * 単位を画素へ揃えたうえで、**一定時間に 1 段まで**に制限する。
   * 制限しないと、トラックパッドの一振りで 3 段飛ぶ。
   */
  private readonly onWheel = (e: WheelEvent) => {
    if (!this.locked) return
    e.preventDefault()

    // 1 = 行、2 = 画面。画素へ均す
    const pixels = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1)
    this.wheelAccum -= pixels
    if (Math.abs(this.wheelAccum) < WHEEL_STEP) return

    const now = performance.now()
    if (now - this.wheelAt < WHEEL_COOLDOWN) {
      // 溜まりすぎを捨てる。指を離すまで段が進み続けるのを防ぐ
      this.wheelAccum = Math.sign(this.wheelAccum) * WHEEL_STEP
      return
    }
    this.wheelAt = now
    this.wheelSteps += Math.sign(this.wheelAccum)
    this.wheelAccum = 0
  }

  private readonly onMouseMove = (e: MouseEvent) => {
    if (!this.locked) return
    this.lookX += e.movementX
    this.lookY += e.movementY
  }

  /** Esc でロックが外れた瞬間に押しっぱなしを解除する (up イベントが来ないため) */
  private readonly onLockChange = () => {
    if (!this.locked) this.clearHeld()
  }

  /** 操作方法を切り替える。auto なら最後に触ったデバイスに従う */
  setDevice(device: InputDevice): void {
    this.device = device
    this.clearHeld()
  }

  get inputDevice(): InputDevice {
    return this.device
  }

  /** 実際に効いているほう。パネルの表示に使う */
  get activeDevice(): 'keyboard' | 'gamepad' {
    return this.device === 'auto' ? this.lastUsed : this.device
  }

  /** パッドが繋がっているか */
  get gamepadConnected(): boolean {
    return this.padIndex !== null
  }

  /** もがいた量 (左スティックの回転、W A S D の交互の連打)。1 で 1 回転 */
  private struggleUnits = 0
  /** 最後にもがきに数えたキー。同じキーの連打は数えない */
  private struggleKey = ''
  /** 左スティックの前の角度。倒していなければ null */
  private struggleAngle: number | null = null

  /** 溜まったもがきを渡して 0 に戻す。眠っていない間も呼んで捨てる (起きる前の分を持ち越さない) */
  takeStruggle(): number {
    const units = this.struggleUnits
    this.struggleUnits = 0
    return units
  }

  attach(target: HTMLElement): void {
    this.target = target
    window.addEventListener('keydown', this.onKeyDown)
    window.addEventListener('keyup', this.onKeyUp)
    window.addEventListener('blur', this.onBlur)
    target.addEventListener('mousedown', this.onMouseDown)
    target.addEventListener('wheel', this.onWheel, { passive: false })
    target.addEventListener('contextmenu', this.onContextMenu)
    window.addEventListener('mouseup', this.onMouseUp)
    window.addEventListener('mousemove', this.onMouseMove)
    document.addEventListener('pointerlockchange', this.onLockChange)
    window.addEventListener('gamepadconnected', this.onPadConnected)
    window.addEventListener('gamepaddisconnected', this.onPadDisconnected)
    // 接続済みのパッドは connected イベントを出さない (ボタンを押すまで現れない
    // 実装もある)。読み込み時点で見えているものを拾っておく。
    this.findPad()
  }

  detach(): void {
    window.removeEventListener('keydown', this.onKeyDown)
    window.removeEventListener('keyup', this.onKeyUp)
    window.removeEventListener('blur', this.onBlur)
    this.target?.removeEventListener('mousedown', this.onMouseDown)
    this.target?.removeEventListener('wheel', this.onWheel)
    this.target?.removeEventListener('contextmenu', this.onContextMenu)
    window.removeEventListener('mouseup', this.onMouseUp)
    window.removeEventListener('mousemove', this.onMouseMove)
    document.removeEventListener('pointerlockchange', this.onLockChange)
    window.removeEventListener('gamepadconnected', this.onPadConnected)
    window.removeEventListener('gamepaddisconnected', this.onPadDisconnected)
    this.clearHeld()
    this.target = null
  }

  get locked(): boolean {
    return this.target !== null && document.pointerLockElement === this.target
  }

  /**
   * 操作を受け付けてよい状態か。
   *
   * マウスはポインタロックが要る (取らないと視点が回せず、クリックが
   * ロック要求に食われる)。パッドはロックと無関係に読めるので、
   * 繋がっていれば即座に操作できてよい。
   */
  get engaged(): boolean {
    return this.locked || (this.activeDevice === 'gamepad' && this.gamepadConnected) || this.touched
  }

  get firing(): boolean {
    return this.fireHeld || this.padDown('fire') || this.touchFireHeld
  }

  /** 引き金がパッドの R2 か。ナイフは R2 が眠らせる刺突、左クリックが殺す刺突 */
  get firingByPad(): boolean {
    return this.padDown('fire')
  }

  /**
   * 構え。右クリックのほかに Shift も受ける。
   *
   * トラックパッドでは「右クリックを保持したまま左クリック」ができない
   * (二本指タップは押しっぱなしにできず、ctrl+クリックの保持も無理がある)。
   * 左手で押せるキーを用意しておかないと、マウス以外で撃てなくなる。
   */
  get aiming(): boolean {
    return (
      this.aimHeld || this.isDown('ShiftLeft') || this.isDown('ShiftRight') || this.padDown('aim') || this.touchAimHeld
    )
  }

  /** 指: 移動のスティック。x 右が +、z 手前が + (moveAxis と同じ向き)。長さ 0..1 */
  touchMove(x: number, z: number): void {
    this.touched = true
    this.touchMoveX = x
    this.touchMoveZ = z
  }

  /** 指: 視点をなぞった量 (画素)。マウスの移動と同じ単位で溜める */
  touchLook(dx: number, dy: number): void {
    this.touched = true
    this.lookX += dx * TOUCH_LOOK_GAIN
    this.lookY += dy * TOUCH_LOOK_GAIN
  }

  /** 指: 撃つ釦を押している間 */
  touchFire(down: boolean): void {
    this.touched = true
    this.touchFireHeld = down
  }

  /** 指: 構えるか (釦で切り替える。親指 1 本で構えたまま撃つため) */
  touchAim(on: boolean): void {
    this.touched = true
    this.touchAimHeld = on
  }

  /** 指: キーを押した / 離したのと同じ (しゃがみは Space、装填は KeyR) */
  touchKey(code: string, down: boolean): void {
    this.touched = true
    if (down) {
      if (!this.pressed.has(code)) this.justPressed.add(code)
      this.pressed.add(code)
    } else {
      this.pressed.delete(code)
    }
  }

  /**
   * 溜まったマウス移動量を返してリセットする。呼び出しは 1 フレーム 1 回。
   */
  /**
   * 視点の感度の倍率 (設定画面で選ぶ)。**マウスとパッドで別。** 構えているかで
   * 使い分けるので、それぞれ 2 本。既定は 1。
   * 長押しと見なす時間 (longPress、秒) も同じ設定画面から来る。無ければ BINDINGS の hold
   */
  lookScale: { mouseHip: number; mouseAim: number; padHip: number; padAim: number; longPress?: number } = {
    mouseHip: 1,
    mouseAim: 1,
    padHip: 1,
    padAim: 1,
  }

  consumeLook(out: { x: number; y: number }, aiming = false): { x: number; y: number } {
    const mouse = aiming ? this.lookScale.mouseAim : this.lookScale.mouseHip
    const pad = aiming ? this.lookScale.padAim : this.lookScale.padHip
    out.x = this.lookX * mouse + this.padLookX * pad
    out.y = this.lookY * mouse + this.padLookY * pad
    this.lookX = 0
    this.lookY = 0
    return out
  }

  /**
   * WASD / 矢印キーを画面基準の移動入力に変換する。
   * x: 右が +、z: 奥(画面奥方向)が -。長さは 0..1 に正規化。
   */
  moveAxis(): { x: number; z: number } {
    // スティックが倒れていればそちらを優先する。倒し具合がそのまま速度になるので、
    // キーの 0/1 と混ぜると歩きたいのに走ってしまう。
    if (this.padMoveX !== 0 || this.padMoveZ !== 0) {
      return { x: this.padMoveX, z: this.padMoveZ }
    }
    if (this.touchMoveX !== 0 || this.touchMoveZ !== 0) {
      return { x: this.touchMoveX, z: this.touchMoveZ }
    }

    const forward = this.isDown('KeyW') || this.isDown('ArrowUp')
    const back = this.isDown('KeyS') || this.isDown('ArrowDown')
    const left = this.isDown('KeyA') || this.isDown('ArrowLeft')
    const right = this.isDown('KeyD') || this.isDown('ArrowRight')

    let x = (right ? 1 : 0) - (left ? 1 : 0)
    let z = (back ? 1 : 0) - (forward ? 1 : 0)

    const len = Math.hypot(x, z)
    if (len > 1) {
      x /= len
      z /= len
    }
    return { x, z }
  }

  isDown(code: string): boolean {
    return this.pressed.has(code)
  }

  /**
   * 覗きながら体を横へ出す向き。**鍵盤は Shift + A / D、パッドは十字キーの左右。**
   * -1 左 / 1 右 / 0 無し。両方なら無し。主観かどうかは呼ぶ側が見る
   */
  lean(): -1 | 0 | 1 {
    const shift = this.isDown('ShiftLeft') || this.isDown('ShiftRight')
    const left = (shift && this.isDown('KeyA')) || this.padDown('menuLeft')
    const right = (shift && this.isDown('KeyD')) || this.padDown('menuRight')
    if (left === right) return 0
    return left ? -1 : 1
  }

  /**
   * パッドを読む。フレームの先頭で 1 回だけ呼ぶ。
   *
   * Gamepad API はスナップショットを返すので、保持した参照は更新されない。
   * 毎回 getGamepads() を引き直す必要がある。
   *
   * @param dt 前フレームからの経過 (秒)。視点の速さを時間基準にするのに使う
   */
  pollGamepad(dt: number): void {
    this.padLookX = 0
    this.padLookY = 0
    this.padMoveX = 0
    this.padMoveZ = 0
    this.padPrevious = this.padPressed
    this.padPressed = []

    if (this.device === 'keyboard') return

    const pads = navigator.getGamepads?.() ?? []
    this.followTouchedPad(pads)
    const pad = this.padIndex === null ? null : pads[this.padIndex]
    if (!pad?.connected) return

    this.padPressed = pad.buttons.map((b) => b.pressed || b.value > 0.5)

    // 移動: 左スティック。倒し具合をそのまま速度に使うので、遊びを引いた後に
    // 0..1 へ引き伸ばす (引かないと、遊びの分だけ最高速に届かない)。
    const move = applyDeadzone(pad.axes[0] ?? 0, pad.axes[1] ?? 0)
    this.padMoveX = move.x
    this.padMoveZ = move.y

    // もがく: 左スティックを大きく倒して回した角度。1 回転で 1 (眠っている間に早く起きる)
    const sx = pad.axes[0] ?? 0
    const sy = pad.axes[1] ?? 0
    if (Math.hypot(sx, sy) > STRUGGLE_STICK) {
      const angle = Math.atan2(sy, sx)
      if (this.struggleAngle !== null) {
        let d = angle - this.struggleAngle
        if (d > Math.PI) d -= Math.PI * 2
        if (d < -Math.PI) d += Math.PI * 2
        this.struggleUnits += Math.abs(d) / (Math.PI * 2)
      }
      this.struggleAngle = angle
    } else {
      this.struggleAngle = null
    }

    // 一覧を開いている間は、右スティックは一覧を送るためのもの。視点は止める
    this.listAxis = this.listMode ? (pad.axes[3] ?? 0) : 0
    if (this.listMode) {
      this.padLookX = 0
      this.padLookY = 0
      if (this.padActive()) this.lastUsed = 'gamepad'
      return
    }

    // 視点: 右スティック。マウスの移動量と同じ単位 (px) に換算して渡す。
    const look = applyDeadzone(pad.axes[2] ?? 0, pad.axes[3] ?? 0)
    const magnitude = Math.hypot(look.x, look.y)
    if (magnitude > 0) {
      const scale = (Math.pow(magnitude, LOOK_CURVE) / magnitude) * LOOK_SPEED * dt
      this.padLookX = look.x * scale
      this.padLookY = look.y * scale
    }

    if (this.padActive()) this.lastUsed = 'gamepad'
  }

  /** 押しているか。パッドが無効なら常に false */
  private padDown(action: PadAction): boolean {
    if (this.device === 'keyboard') return false
    return PAD_BUTTONS[action].some((index) => this.padPressed[index])
  }

  /** このフレームに押し始めたか */
  private padJustPressed(action: PadAction): boolean {
    if (this.device === 'keyboard') return false
    return PAD_BUTTONS[action].some(
      (index) => this.padPressed[index] && !this.padPrevious[index],
    )
  }

  /** 何か触られているか。auto の切り替え判定に使う */
  private padActive(): boolean {
    if (this.padMoveX !== 0 || this.padMoveZ !== 0) return true
    if (this.padLookX !== 0 || this.padLookY !== 0) return true
    return this.padPressed.some(Boolean)
  }

  private readonly onPadConnected = (e: GamepadEvent) => {
    this.padIndex = e.gamepad.index
  }

  private readonly onPadDisconnected = (e: GamepadEvent) => {
    if (this.padIndex === e.gamepad.index) this.padIndex = null
    this.findPad()
  }

  /**
   * **触られたパッドへ乗り換える。** 今のパッドが触られていなくて、別のパッドのボタンかスティックが
   * 動いていれば、そちらを読む。
   *
   * 最初に見つかった 1 つだけを読んでいたので、2 つ繋ぐ (DualSense と PS4 のコントローラー) と
   * 使っていない方を読み続けて、手元のパッドが効かなかった (2026-10-25 本人)
   */
  private followTouchedPad(pads: readonly (Gamepad | null)[]): void {
    const current = this.padIndex === null ? null : pads[this.padIndex]
    if (current?.connected && padTouched(current)) return
    for (const pad of pads) {
      if (pad?.connected && pad.index !== this.padIndex && padTouched(pad)) {
        this.padIndex = pad.index
        return
      }
    }
  }

  /** 繋がっているパッドを探す。最初に見つかったものを使う */
  private findPad(): void {
    const pads = navigator.getGamepads?.() ?? []
    for (const pad of pads) {
      if (pad?.connected) {
        this.padIndex = pad.index
        return
      }
    }
    this.padIndex = null
  }

  /*
   * --- 操作として読む ---
   *
   * ここから下が呼ぶ側の窓口。**キーコードもボタン番号も出てこない。**
   */

  /**
   * 操作ごとの押し具合。**数え方は infra/hold.ts。**
   *
   * 装置に触らない部分を分けてある — 単押しと長押しの分け方は、鍵盤もパッドも
   * 無しで確かめられる。
   */
  private readonly holds = new Map<Action, Hold>(
    (Object.keys(BINDINGS) as Action[]).map((action) => [action, newHold()]),
  )

  /**
   * そのボタンを今この操作が握っているか。
   *
   * **同じボタンが構えの有無で別の役になる。** △ は素で置く / 拾う、構えて
   * いれば倍率。譲る側 (yieldsWhenAiming) が構えている間だけ手を引き、構えている間
   * だけの側 (padOnlyWhenAiming) が構えていない間は手を引くので、両方が同時に立つことがない。
   *
   * 譲るのはパッドだけ。鍵盤は指が別なのでぶつからない。
   */
  private padYields(action: Action): boolean {
    const bind = BINDINGS[action]
    if ('yieldsWhenAiming' in bind && bind.yieldsWhenAiming === true && this.aiming) return true
    // 構えている間だけ受け持つ側 (△ の倍率、R3 の肩)。構えていなければ手を引く
    return 'padOnlyWhenAiming' in bind && bind.padOnlyWhenAiming === true && !this.aiming
  }

  /**
   * 飲み込んでいる操作。**離すまで、押されていないものとして扱う** (holdBack)。
   * 離した所で外す (advance)
   */
  private readonly muted = new Set<Action>()

  /**
   * いま押されている操作を、**離すまで効かせない。** allowed に挙げた物は除く。
   *
   * 装備の画面は × で決めるが、同じ × がしゃがみ (短押し) と転がり (長押し) でもある。
   * 決めた押下が画面の閉じた後も押されたままだと、そこから長押しが成立して転がった
   * (2026-11-08 本人「決定の罰ボタン押すと決定だけでなくローリングしちゃう」)。
   * 画面が出ている間は毎コマ呼び、画面の操作以外の押下をまとめて飲み込む。
   * 押し直せば効く — 飲み込むのはその押下だけ
   */
  holdBack(allowed: readonly Action[]): void {
    for (const action of Object.keys(BINDINGS) as Action[]) {
      if (this.muted.has(action) || allowed.includes(action)) continue
      if (!this.physicallyDown(action)) continue
      this.muted.add(action)
      // 数えかけの押下を捨てる。残すと、離した所で単押しが立つ
      Object.assign(this.holds.get(action) ?? {}, newHold())
    }
  }

  /** その操作のキーかボタンが押されているか (飲み込んでいる物は押されていない) */
  private rawDown(action: Action): boolean {
    return !this.muted.has(action) && this.physicallyDown(action)
  }

  /** その操作のキーかボタンが、指の上で押されているか */
  private physicallyDown(action: Action): boolean {
    const bind = BINDINGS[action]
    if (bind.keys.some((code) => this.pressed.has(code))) return true
    if (this.padYields(action)) return false
    return 'pad' in bind && bind.pad !== undefined ? this.padDown(bind.pad) : false
  }

  /** その操作の立ち上がりを 1 回だけ取る */
  private rawPressed(action: Action): boolean {
    if (this.muted.has(action)) return false
    const bind = BINDINGS[action]
    let hit = false
    // **両方を評価する。** 片方で早く返すと、もう片方の立ち上がりが持ち越される
    for (const code of bind.keys) if (this.justPressed.delete(code)) hit = true
    if (hit) this.lastUsed = 'keyboard'
    const pad =
      !this.padYields(action) && 'pad' in bind && bind.pad !== undefined
        ? this.padJustPressed(bind.pad)
        : false
    return hit || pad
  }

  /**
   * 押している時間を進める。**フレームの頭で 1 回だけ呼ぶ。**
   *
   * 長押しは押している途中で立てる。離してから立てると、押していた時間ぶんの
   * 遅れが動作に乗る — 避ける動作でそれは致命的。
   * 単押しは離した時に立てる (押している間はまだどちらか決まらない)。
   */
  advance(dt: number): void {
    for (const action of this.muted) if (!this.physicallyDown(action)) this.muted.delete(action)
    for (const [action, hold] of this.holds) {
      const bind = BINDINGS[action]
      advanceHold(hold, this.rawDown(action), dt, 'hold' in bind ? (this.lookScale.longPress ?? bind.hold) : undefined)
    }
  }

  /** 押している間ずっと true */
  down(action: Action): boolean {
    return this.rawDown(action)
  }

  /**
   * 押した瞬間。**長押しの割り当てがあっても、押した時点で立つ。**
   *
   * `tapped` は離すまで待ち、長く押すと**一度も立たない**。押し始めに
   * 効かせたい操作 (梯子から手を離す) はこちらを使う — 掴んだ手を離すのに
   * 「短く押す」を要求すると、慌てて押し込んだときに落ちられない。
   *
   * 消費するので 1 回の押下につき 1 回だけ true。
   */
  pushed(action: Action): boolean {
    return this.rawPressed(action)
  }

  /**
   * 押して離した。**長押しの割り当てがある操作は、離すまで立たない。**
   *
   * 消費するので 1 回の押下につき 1 回だけ true。
   */
  tapped(action: Action): boolean {
    const bind = BINDINGS[action]
    if (!('hold' in bind) || bind.hold === undefined) return this.rawPressed(action)
    const hold = this.holds.get(action)
    return hold !== undefined && takeTap(hold)
  }

  /** 長押しが成立した瞬間。押している途中で 1 回だけ true */
  holding(action: Action): boolean {
    const bind = BINDINGS[action]
    if (!('hold' in bind) || bind.hold === undefined) return false
    // 押している間ずっと立つ。何度効かせるかは呼ぶ側が決める
    return this.holds.get(action)?.fired === true
  }

  /**
   * 装備の枠を選ぶ数字。**何番まで使うかは呼ぶ側が決める。**
   *
   * @param index 0 始まり。Digit1 が 0
   */
  slotPressed(index: number): boolean {
    const code = SLOT_KEYS[index]
    return code !== undefined && this.consumeKeyPress(code)
  }

  /** このフレームに押し始めたか。消費するので 1 回の押下につき 1 回だけ true */
  private consumeKeyPress(code: string): boolean {
    if (this.justPressed.delete(code)) {
      this.lastUsed = 'keyboard'
      return true
    }
    return false
  }

  /** フレーム末に呼ぶ。消費されなかった立ち上がりを持ち越さない */
  endFrame(): void {
    this.justPressed.clear()
  }

  /**
   * Esc 解除の直後に呼ぶとブラウザが SecurityError で弾くため、失敗は握り潰す。
   * (ユーザーがもう一度クリックすれば通る)
   */
  private requestLock(): void {
    const result = this.target?.requestPointerLock() as Promise<void> | undefined
    void result?.catch(() => {})
  }

  /**
   * 視点を掴んでよい状態か。成績表を開いている間は掴まない。
   *
   * 開いた側が閉じるまでカーソルを渡し続ける。裏で押したキーで掴み直すと、
   * ボタンを押そうとした瞬間に画面が飛ぶ。
   */
  wantsLock = true
  /** ホイールの溜め。1 段ぶん溜まったら steps へ移す */
  private wheelAccum = 0
  private wheelSteps = 0
  /** 直近に 1 段動かした時刻。連続で飛ばないように間隔を空ける */
  private wheelAt = 0

  /** ホイールが何段動いたか。読むと 0 に戻る (上が +) */
  consumeWheel(): number {
    const steps = this.wheelSteps
    this.wheelSteps = 0
    return steps
  }

  /**
   * 一覧を送っている間か。**右スティックを視点から取り上げる。**
   *
   * 一覧の中を動かすのに右スティックを使うので、そのまま視点にも渡すと
   * 選びながら画面が回る。開いている間は視点を止めて、段送りだけに使う。
   */
  setListMode(open: boolean): void {
    this.listMode = open
    if (!open) {
      this.listAxis = 0
      this.listAt = 0
    }
  }

  private listMode = false
  /** 一覧を送る向きを逆にする (設定画面) */
  listInvert = false
  /** 右スティックの上下。一覧を開いている間だけ拾う */
  private listAxis = 0
  /** 直近に 1 段送った時刻。倒しっぱなしで飛ばないように間隔を空ける */
  private listAt = 0

  /**
   * 右スティックで何段動かしたか。読むと 0 に戻る (上が +)。
   *
   * 倒し切ってから戻すまでを 1 段とはしない — 押しっぱなしで送れるほうが速い。
   * 代わりに間隔 (LIST_REPEAT) を空けて、勢いで飛びすぎないようにする。
   */
  consumeListStep(): number {
    if (!this.listMode || Math.abs(this.listAxis) < LIST_THRESHOLD) return 0
    const now = performance.now()
    if (now - this.listAt < LIST_REPEAT) return 0
    this.listAt = now
    // 画面の上が -1 (スティックの上倒しが負) なので、符号を返す前に反転する。
    // 設定で逆にしてあればさらに返す (listInvert)
    const step = this.listAxis < 0 ? 1 : -1
    return this.listInvert ? -step : step
  }

  /**
   * 視点を掴む。ユーザーの操作の最中から呼ぶこと。
   *
   * **パッドで遊んでいる間は掴まない。** パッドは掴まなくても操作できる (engaged) のに、
   * 掴むたびにブラウザが「Esc でカーソルを表示」の案内を出す。Start で成績表を閉じる・
   * × で装備の画面を閉じるたびに出ていた (2026-11-08 本人)。鍵盤やマウスに触れば、
   * そちらの入口 (onKeyDown / onMouseDown) が掴む
   */
  grab(): void {
    if (this.activeDevice === 'gamepad') return
    if (!this.locked) this.requestLock()
  }

  private clearHeld(): void {
    this.muted.clear()
    this.pressed.clear()
    this.justPressed.clear()
    this.fireHeld = false
    this.aimHeld = false
    this.touchFireHeld = false
    this.touchAimHeld = false
    this.touchMoveX = 0
    this.touchMoveZ = 0
    this.lookX = 0
    this.lookY = 0
    this.padPressed = []
    this.padPrevious = []
    this.padLookX = 0
    this.padLookY = 0
    this.padMoveX = 0
    this.padMoveZ = 0
  }
}

/**
 * スティックの遊びを取り除く。
 *
 * 軸ごとに切ると斜め方向の遊びが正方形になり、対角線だけ利きが変わる。
 * 長さで判定して、残りを 0..1 へ引き伸ばす。
 */
/**
 * パッドを乗り換えるほど触られたか (ボタン、またはスティックを半分以上)。
 * 遊びで判じると、スティックが少し流れるパッドが「触られた」ままになって乗り換えを奪う
 */
const PAD_TOUCH_STICK = 0.5
function padTouched(pad: Gamepad): boolean {
  if (pad.buttons.some((b) => b.pressed || b.value > 0.5)) return true
  return (
    Math.hypot(pad.axes[0] ?? 0, pad.axes[1] ?? 0) >= PAD_TOUCH_STICK ||
    Math.hypot(pad.axes[2] ?? 0, pad.axes[3] ?? 0) >= PAD_TOUCH_STICK
  )
}

function applyDeadzone(x: number, y: number): { x: number; y: number } {
  const magnitude = Math.hypot(x, y)
  if (magnitude < STICK_DEADZONE) return { x: 0, y: 0 }
  const scale = Math.min(1, (magnitude - STICK_DEADZONE) / (1 - STICK_DEADZONE)) / magnitude
  return { x: x * scale, y: y * scale }
}
