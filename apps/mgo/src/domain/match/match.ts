/**
 * 試合。**部屋 1 つ分の状態と、そこに座っている人たち。**
 *
 * server/index.ts から出したもう半分 (もう半分は player.ts)。ここに在るのは
 * 「誰が席に着いているか」「残機はいくつか」「いまどの段階か」で、
 * **誰にどう配るかは接続の話**なので入れない。
 *
 * 置き場所の決めごとは docs/design.md の 7。
 */
import { isSeated } from '../player/lifecycle'
import type { MatchPlayer, Team } from '../player/player'
import { MODES, type Mode, type ModeSpec } from './room'
import type { Target } from './target'
import type { Capture } from './capture'

/**
 * 試合の段階。
 *
 *     waiting     人を待っている
 *     assembled   揃った。「マッチを開始します」を 5 秒見せる
 *     countdown   全員を湧き地点へ戻してから数える
 *     playing     走っている
 *     over        決着。結果を読む時間
 */
export type Phase =
  /** 対戦者が足りない。**時計は回らない** */
  | 'waiting'
  /**
   * 揃った。**告知を見せてから支度へ。**
   *
   * 揃った瞬間に支度の画面へ切り替えていた頃は、何が起きたのか分からないまま
   * 装備の表が出た (2026-10-06 本人: 味気ない)。「対戦者が揃いました。マッチを
   * 開始します」を 5 秒出して、暗転してから支度へ入る。この間に誰かが抜ければ
   * 待ちへ戻る
   */
  | 'assembled'
  /**
   * 支度の時間。**全員が READY を押すか、60 秒経つと始まる。**
   *
   * 人が揃った瞬間に始めていた頃は、装備もスキルも選ぶ間が無かった。しかも
   * スキルは試合中に組み替えられないので、入った時に選び損ねると 1 試合ずっと
   * そのままになる。**始まる前に必ず一度、全員が同じ画面を見るようにする。
   *
   * 押さない人が居ても止まらない。席を離れた人 1 人で部屋が止まるのは、
   * 装備の打ち切り (lifecycle.ts の CHOOSE_TIMEOUT) と同じ理由で困る。
   */
  | 'ready'
  | 'countdown'
  | 'playing'
  /**
   * ラウンドの合間 (TSNE の先攻が終わった)。**「ROUND 1 OVER」を見せてから暗転して後攻へ**
   * (2026-10-17 本人)。撃っても効かない。終わると攻守を入れ替えて秒読み (countdown)
   */
  | 'break'
  | 'over'

/**
 * 試合を始めるのに要る対戦者数。
 *
 * 各陣営に 1 人。片方しか居ない状態で時計を回すと、誰も居ない相手に対して
 * 勝ったことになる。
 */
export const MIN_PLAYERS = 2

/**
 * 支度に使える時間 (秒)。押さなくてもここで始まる。
 *
 * 60 秒は「装備とスキルを選び直して、誰が居るか見る」に要る長さ。短くすると
 * 読む前に始まるし、長くすると全員が押した後に待たされる — 押せば早く始まる
 * ので、上限だけ決めておけばよい。
 */
export const READY_SECONDS = 60

/** 揃った告知を見せる長さ (秒)。最後の 1 秒ほどで暗転する (画面の側) */
export const ASSEMBLED_SECONDS = 5

/**
 * 支度の打ち切り (lifecycle.ts の CHOOSE_TIMEOUT) を止めておく段階か。
 *
 * 揃った告知 (assembled)・支度 (ready) の間は止める。人ごとの 30 秒で先に湧かせると、
 * 締め切り (60 秒) の前に待合室が閉じて、スキルを選んでいる途中で戦場に出された
 * (2026-10-09 本人)。
 *
 * **秒読み (countdown) からは止めない。** 武器を選ぶのはそこからで、30 秒で打ち切る
 * (2026-10-15 本人)。秒読みに入る時に 30 秒の時計を 0 にしてある (server/match.ts)
 */
export function holdsChoosing(phase: Phase): boolean {
  return phase === 'assembled' || phase === 'ready'
}

/**
 * 決着の「GAME SET / 試合終了」だけを見せる長さ (秒)。勝敗と成績表はこの後に開く。
 * 結果を見せる時間 (server/match.ts の INTERMISSION_MS 14.5 秒) の頭に置く
 */
export const GAME_SET_SECONDS = 2.4

/**
 * 席を空けて待つ時間 (ms)。
 *
 * リロードや一瞬の電波切れで戻ってこられる長さ。長くすると、抜けた相手を
 * 待って試合が始まらない時間も伸びるので、ほどほどに。
 */
export const RECONNECT_GRACE_MS = 30_000

export interface Match {
  /** この部屋のルール。部屋ごとに固定 (src/domain/match/room.ts) */
  mode: ModeSpec
  players: Map<string, MatchPlayer>
  /** 残機。0 にされた側が負け */
  blue: number
  red: number
  endsAt: number
  phase: Phase
  winner?: Team | 'draw'
  /** 個人戦の勝った人 (id)。倒した数が一番多い 1 人 (topKiller) */
  soloWinner?: string
  /** 個人戦で、時間切れ・残機切れの時に倒した数の一番が並んでいた。次に差が付いた所で終わる */
  suddenDeath?: boolean
  /** 最後に状態を配った時刻。1 秒ごとに配る */
  lastBroadcast: number
  /** 自分の本当の値を最後に配った時刻。**全員へ配る便とは別の時計** */
  lastSelfAt: number
  /** 最後に往復の時間を測りに行った時刻 (Date.now) */
  lastPingAt: number
  /** 最後に「切れた人の体」を配り直した時刻 */
  lastLimbo: number
  /**
   * いま走っている試合の身元。記録に要る。
   *
   * 始まった時に発番して、終わるまで変えない。**離脱した人はその場で書く**ので、
   * 試合が終わってから採番したのでは間に合わない。
   */
  matchId: string | null
  startedAt: number
  /**
   * この試合でどちらの陣営に座ったか (人の id から)。**入り直しても同じ側へ戻す。**
   *
   * 席を畳んだ後 (戻るで出た) や、古い接続が閉じる前に入り直した時 (リロード) は
   * 新しく来た人として割り振っていた。少ない側へ入るので、負けている側の人が
   * 入り直すだけで勝っている側へ移れた (2026-10-06 本人)。
   * 試合の頭で陣営を切り直す時 (shuffleTeams) に書き直す
   */
  teamsOf: Map<string, Team>
  /**
   * **攻める色** (攻める側と守る側に分かれる部屋だけ)。試合ごとに入れ替わる (sides.ts)
   */
  attack: Team
  /**
   * 攻める側のステルスが解けている期限 (Date.now)。**攻める側の誰かが当たるたびに延びる**
   * (sides.ts の disturbStealth)。**これが CAUTION** — 全員の画面に同じ秒数で出る
   */
  revealedUntil: number
  /** 最後に配ったステルスの状態。変わった時だけ配り直すため */
  stealthSent: boolean
  /** 最後に配った revealedUntil (CAUTION の切れる時刻)。延びた時だけ配り直すため */
  cautionSent: number
  /**
   * いま何ラウンド目か。**2 ラウンドで 1 試合の部屋** (sides.ts の twoRounds) で使う。
   * 攻守に分かれる部屋 (TSNE) は 1 = 先攻、2 = 後攻。前後半の部屋 (TDM / CAP) は 1 = 前半、2 = 後半
   */
  round: number
  /**
   * **陣地を入れ替えているか** (前後半の部屋の後半)。湧く基地と CAP の設置ポイントを
   * 相手の色の物にする。陣営から陣地を引く所は全部 sides.ts の homeOf を通す
   */
  basesSwapped: boolean
  /**
   * 前の半までの残り (前後半の部屋)。TDM は残機、CAP はカウント (ms)。
   * 半ごとに残機とカウントを戻すので、決着はこれと最後の半の残りを足して見る
   */
  carried: Record<Team, number>
  /** 色ごとに勝ったラウンドの数 */
  roundWins: Record<Team, number>
  /** TSNE のターゲット (domain/match/target.ts)。ラウンドが始まった時に置く。無い部屋・無いステージは null */
  target: Target | null
  /** このラウンドで攻める側がターゲットを自陣まで運んだか。運んだら攻める側の勝ち */
  targetDelivered: boolean
  /** CAP のカウント (domain/match/capture.ts)。試合が始まった時に置く。CAP でない部屋は null */
  capture: Capture | null
}

export function newMatch(mode: Mode): Match {
  return {
    mode: MODES[mode],
    players: new Map(),
    blue: 0,
    red: 0,
    endsAt: 0,
    phase: 'waiting',
    lastBroadcast: 0,
    lastSelfAt: 0,
    lastPingAt: 0,
    lastLimbo: 0,
    matchId: null,
    startedAt: 0,
    teamsOf: new Map(),
    attack: 'blue',
    revealedUntil: 0,
    stealthSent: false,
    cautionSent: 0,
    round: 1,
    roundWins: { blue: 0, red: 0 },
    basesSwapped: false,
    carried: { blue: 0, red: 0 },
    target: null,
    targetDelivered: false,
    capture: null,
  }
}

/** 席番号を配る。抜けた番号は空くまで使い回さない (取り違えを避ける) */
export function nextSlot(room: Match): number {
  const used = new Set([...room.players.values()].map((p) => p.slot))
  for (let i = 0; i < 0xffff; i++) if (!used.has(i)) return i
  return 0
}

/**
 * 今つながっている**人**だけ。離脱中の席は配信に入れない。
 *
 * **的 (bot) は入らない。** 接続を持たないので、送る相手にも数にもならない。
 */
export function connected(room: Match): MatchPlayer[] {
  return [...room.players.values()].filter((p) => isSeated(p.life) && !p.bot)
}

/**
 * 席に着いている者。**的 (bot) を含む。**
 *
 * 撃たれる相手・爆風に巻き込まれる相手・名簿に出る相手はこちら。
 * 「送る相手」(connected) と「居る者」を分けておかないと、的に向かって
 * 配信しようとして落ちる。
 */
export function present(room: Match): MatchPlayer[] {
  return [...room.players.values()].filter((p) => isSeated(p.life))
}

/**
 * 席を持っている人。**一瞬の離脱を数に入れる。**
 *
 * 試合を続けるかどうかはこちらで数える。繋がっている人だけで数えていた頃は、
 * 片方がリロードした瞬間に人数が割れて待ちへ戻り、戻ってきたときに
 * countdown からやり直しになっていた — 得点も試合の時計も最初から。
 *
 * 席は RECONNECT_GRACE_MS の間だけ空けて待つ、と決めてある。
 * 人数もその間は空けて待つのが筋で、そうでないと「席を残す」という仕掛けが試合の側から台無しにされる。
 * 戻ってこなければ席ごと消えて、そこで初めて人数が割れる。
 */
export function holdingSeats(room: Match, now: number): MatchPlayer[] {
  return [...room.players.values()].filter(
    (p) => isSeated(p.life) || now - p.lifeAt < RECONNECT_GRACE_MS,
  )
}

/**
 * 少ないほうへ入れる。同数なら青。
 *
 * 本人に選ばせない。人数が偏ったまま始まると、腕前より頭数で決まってしまう。
 */
export function assignTeam(room: Match, id?: string): Team {
  // **1 人で的と遊ぶ部屋は色が決まっている** (練習は青、タイムアタックは赤)。反対の色は的の側で、そこへ人を入れる意味が無い
  if (room.mode.selfTeam) return room.mode.selfTeam
  // 陣営で分かれない部屋 (個人戦・休憩) は全員同じ色。色が分かれていると
  // 「味方が居る」と読めてしまう
  if (!room.mode.teams) return 'blue'
  // この試合で座ったことがあれば同じ側 (Match の teamsOf)
  const before = id === undefined ? undefined : room.teamsOf.get(id)
  if (before) return before
  let blue = 0
  let red = 0
  for (const player of connected(room)) {
    // 自分の古い席は数えない (閉じる前の接続が残っている間に入り直した時)
    if (player.id === id) continue
    if (player.team === 'blue') blue++
    else red++
  }
  const team = blue <= red ? 'blue' : 'red'
  if (id !== undefined) room.teamsOf.set(id, team)
  return team
}

/**
 * 試合の頭で陣営を切り直す。**毎回、顔ぶれが変わる。**
 *
 * --- なぜ切り直すか ---
 * 入室のときに 1 回決めたきりだと、**同じ面子が同じ側で何試合も続く**。
 * 強い人が固まった側が勝ち続け、負けている側は抜ける。人が少ないうちほど
 * 効いてしまう。
 *
 * --- どう切るか ---
 * 順番を混ぜてから、半分ずつに割る。**人数の偏りは作らない** — 偏ったまま
 * 始まると腕前より頭数で決まる、というのは入室のときと同じ (assignTeam)。
 *
 * 奇数なら青が 1 人多い。どちらかに寄せるしかないので、決め打ちにして
 * 揺らさない。
 *
 * @param roll 0..1 の一様乱数を返す関数。**時計も乱数もここでは引かない** —
 *   引くと同じ引数で答えが変わり、試験が書けなくなる
 */
export function shuffleTeams(room: Match, roll: () => number): void {
  // 陣営で分かれない部屋 (個人戦・休憩・練習) は切り直す物が無い
  if (!room.mode.teams || room.mode.selfTeam) return

  const seats = connected(room)
  // Fisher-Yates。後ろから順に、まだ決まっていない範囲と入れ替える
  for (let i = seats.length - 1; i > 0; i--) {
    const j = Math.floor(roll() * (i + 1))
    ;[seats[i], seats[j]] = [seats[j], seats[i]]
  }
  const half = Math.ceil(seats.length / 2)
  room.teamsOf.clear()
  seats.forEach((player, index) => {
    player.team = index < half ? 'blue' : 'red'
    room.teamsOf.set(player.id, player.team)
  })
}

/**
 * 残機を 1 減らす。**残機が動く道はここ 1 本だけ**にする。
 *
 * 以前は点を 2 箇所 (銃と手榴弾) で別々に動かしていた。片方に足し忘れても
 * 試合はそれらしく進むので気づけない。
 *
 * **死因を問わない。** 撃たれても自爆しても自陣の残機が 1 減り、倒した側には
 * 何も入らない。これで「殺されるくらいなら自死する」が成り立たなくなる —
 * どちらで死んでも自陣の損は同じで、敵の得も同じ (ゼロ)。
 */
export function loseTicket(room: Match, team: Team): void {
  // **CAP は残機で決まらない** (カウント。domain/match/capture.ts)。倒しても減らさない
  if (room.mode.capture) return
  /*
   * **個人戦は部屋で 1 つの残機を削る。**
   *
   * 陣営ごとに持つと「どちらが 0 になったか」で決まるが、個人戦では割り振る先が
   * 無い。全員で 1 つの砂時計を削る形にすると、**誰が死んでも試合が終わりに
   * 近づく** — 生き延びること自体に意味が出る。
   *
   * 数は blue に入れておく (赤は使わない)。通信の形を分けるより、読む側が
   * 「陣営で分かれる部屋か」を見るほうが増やしやすい。
   */
  if (!room.mode.teams) {
    room.blue = Math.max(0, room.blue - 1)
    return
  }
  if (team === 'blue') room.blue = Math.max(0, room.blue - 1)
  else room.red = Math.max(0, room.red - 1)
}

/**
 * いま 1 位の人。**倒した数が一番多い人。同数なら居ない。**
 *
 * 同数で誰も選ばないのは、序盤に全員 0 の状態で「最初に 1 人倒した人」だけが
 * 延々と狙われるのを避けるため。0 キルの人は 1 位にならない。
 *
 * 個人戦ではこの人が光って位置が漏れる (docs/design.md の 2)。
 */
export function leaderOf(room: Match): MatchPlayer | null {
  let best: MatchPlayer | null = null
  let tied = false
  for (const player of room.players.values()) {
    if (player.bot || player.kills <= 0) continue
    if (!best || player.kills > best.kills) {
      best = player
      tied = false
    } else if (player.kills === best.kills) {
      tied = true
    }
  }
  return tied ? null : best
}

/**
 * 位置が公になっている人。**光っている人。**
 *
 * --- なぜ問いにするか ---
 * 「1 位が光るか」(`mode.leaderGlows`) は素の値で、それを使う側が
 * `leaderGlows && leaderOf(room)?.id === id` と**条件を組み立てていた**。
 * 同じ式が配る側 (relay) と名簿 (matchState) の 2 か所にあり、片方だけ直せば
 * 静かにずれる。しかも壁を無視して位置を配るかどうかを決めている式なので、
 * ずれたときの出方が「表示がおかしい」で済まない。
 *
 * **光る理由はこれから増える。** リンクを抜かれた相手も同じフラグに乗る
 * (docs/design.md の 3)。理由が増えても**ここだけが増える**形にしておく。
 *
 * 蓄えずに毎回導くのは、1 位が得点から決まるため。フラグにすると、倒した /
 * 自爆した / 離脱した / 仕切り直した のすべてで書き直すことになり、1 つ
 * 忘れると 2 人光るか誰も光らない。`respawnAt` や `protectedUntil` を消して
 * `lifeElapsed` に寄せたのと同じ判断。
 */
export function leakingOf(room: Match): MatchPlayer | null {
  return room.mode.leaderGlows ? leaderOf(room) : null
}

/** その人の位置が公になっているか */
export function isLeaking(room: Match, player: MatchPlayer): boolean {
  return leakingOf(room)?.id === player.id
}

/**
 * 残っているのが片側だけならその陣営。両方居るか、誰も居なければ null。
 *
 * 不戦勝を出すかどうかの判断に使う。
 */
export function soleTeam(seats: MatchPlayer[]): Team | null {
  const blue = seats.some((p) => p.team === 'blue')
  const red = seats.some((p) => p.team === 'red')
  if (blue === red) return null
  return blue ? 'blue' : 'red'
}

/**
 * 個人戦の勝ち。**倒した数が一番多い 1 人。** 一番が並んでいれば null (サドンデスで続ける。
 * 2026-11-19 本人「勝った人で、draw だったらサドンデスにしよう」)。的 (bot) は数えない
 */
export function topKiller(players: Iterable<Pick<MatchPlayer, 'id' | 'kills'> & { bot?: boolean }>): string | null {
  let top: string | null = null
  let best = -1
  let tied = false
  for (const p of players) {
    if (p.bot) continue
    if (p.kills > best) {
      top = p.id
      best = p.kills
      tied = false
    } else if (p.kills === best) tied = true
  }
  return tied ? null : top
}
