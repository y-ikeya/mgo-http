import { createEffect, createMemo, createSignal, For, onCleanup, Show } from 'solid-js'
import { GAME_SET_SECONDS } from '../../domain/match/match'
import { CRITICAL_HEALTH } from '../../domain/rule/damage'
import { t } from '../../i18n'
import { HELD, type HeldId, isSupport } from '../../domain/item/held'
import { canThrowWith } from '../../domain/player/cqc'
import { MODES } from '../../domain/match/room'
import { isTranquilizer } from '../../domain/item/weapons'
import { CAUTION_SECONDS, type GameStats } from '../scene/stats'
import { TARGET_RETURN_MS } from '../../domain/match/target'
import Orders from './Orders'
import TimeAttack from './TimeAttack'
import './Hud.css'

/**
 * HUD オーバーレイ。Solid が担当するのはこの層だけで、3D シーンには一切触れない。
 * 現時点では動作確認用の数値表示とクロスヘアのみ。警戒度メーターやミニマップはここに足していく。
 */
/**
 * 一覧の 1 枚。
 *
 * **武器カードと同じ大きさ・同じ並び。** 選んでいる物 (角のカード) と大きさが
 * 違うと、送るたびに列の形が変わって目が落ち着かない。数を上、名前を下にするのも
 * カードと同じ。
 */
function BrowseItem(props: { item: { id: HeldId; n: number | null } }) {
  return (
    <div
      class={{ 'hud-browse-item': true,
       'hud-browse-item-tranq': isTranquilizer(props.item.id) }}
      data-id={props.item.id}
    >
      <div class="hud-browse-n">{props.item.n ?? ''}</div>
      <div class="hud-browse-name">{HELD[props.item.id].label}</div>
    </div>
  )
}

/** 端で回った札が滑り込む距離 (px)。カード 1 枚より小さくして「動いた」だけを見せる */
const BROWSE_SLIDE = 26
/** 札が隣のマスへ移る長さ (ms) */
const BROWSE_SHIFT_MS = 160

/** 待合室を閉じる前に黒へ落とし始める (ms)。落ちきるのは CSS の transition (0.8 秒) */
const STANDBY_BLACK_MS = 1000
/**
 * 試合が始まる時 (待合室 → 秒読み) は、エンジンの音 (sense/audio.ts の engine、2.9 秒) が鳴っている間は
 * 黒のままにしてから明ける (2026-11-19 本人「試合開始の track エンジン音中は暗転していて」)
 */
const ENGINE_BLACK_MS = 2900

/** 影絵のある持ち物 (packages/assets/icons/<id>.png、apps/mgo/preview/icons.html で撮る) */
const HUD_ART: ReadonlySet<HeldId> = new Set<HeldId>([
  'smg', 'rifle', 'm4', 'sniper', 'mosin', 'shotgun', 'm9', 'm1911',
  'grenade', 'claymore', 'decoy', 'locator', 'doll', 'knife',
])

export default function Hud(props: { stats: GameStats | null; selfId: string; onRetry?: () => void; touch?: boolean }) {
  const locked = () => props.stats?.locked ?? false
  // 残り時間の表示だけは秒ごとに動かす。stats は 0.1 秒ごとに来るが、
  // 終了時刻からの引き算なので、こちらでも時計を進める必要がある。
  const [now, setNow] = createSignal(Date.now())
  const timer = setInterval(() => setNow(Date.now()), 250)
  onCleanup(() => clearInterval(timer))

  // **段階が変わった時だけ動く値にする。** stats は 0.1 秒ごとに差し替わるので、
  // そのまま読むと下の時計が 0.1 秒ごとに作り直され (onCleanup で消され)、鳴らない
  const phase = createMemo(() => props.stats?.match?.phase)
  /*
   * **揃った告知から支度へ、暗転を挟む。** 告知の終わりで黒へ落とし (CSS の
   * hud-assembled-black)、支度に入ったら黒から明ける。告知を経ずに支度へ入った
   * (結果画面の後など) 時は明けない
   */
  const [dawn, setDawn] = createSignal<false | 'plain' | 'engine'>(false)
  /*
   * **決着は 2 段で出す。** まず「試合終了」だけを帯で告げ、間を置いてから勝敗を
   * 開ける。終わった瞬間に VICTORY / DEFEAT を出すと、どちらだったかを待つ間が
   * 無くて味気なかった (2026-10-06 本人)。結果を見せる時間は 10 秒あるので
   * (server/match.ts の INTERMISSION_MS)、2.4 秒は前に置ける
   */
  const [revealed, setRevealed] = createSignal(true)
  let lastResultPhase: string | undefined
  createEffect(
    () => phase(),
    (now) => {
      let cleanup: (() => void) | undefined
      if (now === 'over' && lastResultPhase !== 'over') {
        setRevealed(false)
        const timer = setTimeout(() => setRevealed(true), GAME_SET_SECONDS * 1000)
        cleanup = () => clearTimeout(timer)
      }
      lastResultPhase = now
      return cleanup
    },
  )
  let lastPhase: string | undefined
  createEffect(
    () => phase(),
    (now) => {
      let cleanup: (() => void) | undefined
      // 待合室 (ready) から試合 (countdown) へも同じく黒から明ける (2026-10-09 本人)。
      // **TSNE の先攻から後攻へ** (合間 → countdown) も。攻守が入れ替わって湧き地点へ飛ぶのを黒で隠す
      if (
        (lastPhase === 'assembled' && now === 'ready') ||
        (lastPhase === 'ready' && now === 'countdown') ||
        (lastPhase === 'break' && now === 'countdown')
      ) {
        const engine = lastPhase === 'ready' && now === 'countdown'
        setDawn(engine ? 'engine' : 'plain')
        const timer = setTimeout(() => setDawn(false), 900 + (engine ? ENGINE_BLACK_MS : 0))
        cleanup = () => clearTimeout(timer)
      }
      lastPhase = now
      return cleanup
    },
  )
  /**
   * 待合室の締め切りの最後の 1 秒で黒へ落とす。**締め切りから毎回測る** — 全員が
   * READY で縮んだ締め切りにも効き、誰かが取り消して締め切りが戻れば黒も引く
   */
  const standbyClosing = () =>
    (phase() === 'ready' || phase() === 'break') &&
    (props.stats?.match?.endsAt ?? Infinity) - now() <= STANDBY_BLACK_MS
  /** その部屋のルール。届く前は陣営戦として描く (いちばん普通の形) */
  const mode = () => props.stats?.match?.mode ?? 'TDM'
  const teams = () => MODES[mode()].teams
  /** 1 人でも成立する部屋か。**相手待ちを出さない** (練習・休憩) */
  const soloRoom = () => MODES[mode()].solo
  /**
   * 上部に残機を出すか。**攻める側と守る側に分かれる部屋 (TSNE) は出さない** — 勝ち負けは
   * ターゲットを持ち帰れるかで決まり、残り敵兵数を争うわけではない (本人 2026-10-20)
   */
  const showScore = () => !MODES[mode()].sides
  /**
   * 上部の数字。**CAP は残機ではなくカウント** (残り秒、0 にした側が勝ち。domain/match/capture.ts)
   */
  const capture = () => props.stats?.match?.capture
  const scoreOf = (team: 'blue' | 'red') => {
    const counts = capture()
    return counts ? Math.ceil(counts[team]) : (props.stats?.match?.[team] ?? 0)
  }
  /** いまカウントを進めている陣営の数字を脈打たせる (target を持った人が設置ポイントに居る) */
  const holding = (team: 'blue' | 'red') => capture()?.holding === team
  /** 個人戦の勝った人の行。**個人戦の勝ち負けは陣営でなく人で決まる** (server/match.ts の topKiller) */
  const soloWinner = () => {
    const id = props.stats?.match?.soloWinner
    return id ? props.stats?.match?.players.find((p) => p.id === id) : undefined
  }
  const won = () => {
    if (!teams()) return soloWinner() !== undefined && soloWinner()!.id === props.selfId
    const winner = props.stats?.match?.winner
    return winner !== undefined && winner !== 'draw' && winner === props.stats?.team
  }
  const lost = () => {
    if (!teams()) return soloWinner() !== undefined && soloWinner()!.id !== props.selfId
    const winner = props.stats?.match?.winner
    return winner !== undefined && winner !== 'draw' && winner !== props.stats?.team
  }
  /**
   * カードに出す物。
   *
   * **一覧を開いている間は、選んでいる物を映す。** カードが選択の印を兼ねるので、
   * 送るたびに中身が入れ替わって「これを選んだらこうなる」が見える。
   */
  const held = () => {
    const browsing = props.stats?.browsing
    // 武器の一覧を送っている間だけ、カードが選んでいる物を映す。
    // 道具の一覧を送っても武器のカードは変わらない
    if (browsing && props.stats?.browsingFamily === 'weapon') {
      return browsing.items[browsing.at]?.id ?? props.stats.weaponHeld
    }
    return props.stats?.weaponHeld ?? 'rifle'
  }
  /** 武器の一覧を送っている間、いま指している物。それ以外は null */
  const browsedItem = () => {
    const browsing = props.stats?.browsing
    if (!browsing || props.stats?.browsingFamily !== 'weapon') return null
    return browsing.items[browsing.at] ?? null
  }

  /**
   * 左下のカードに出す道具。
   *
   * **一覧を送っている間は、指している物を映す。** 武器のカード (held) と同じ
   * ドメインルール — 角のカードが選択の印を兼ねているので、送っても変わらないと
   * 「これを選んだらこうなる」が読めない (ずっと NONE のままに見えていた)。
   */
  const shownTool = (): HeldId => {
    const browsing = props.stats?.browsing
    if (browsing && props.stats?.browsingFamily === 'tool') {
      return browsing.items[browsing.at]?.id ?? props.stats.tool
    }
    return props.stats?.tool ?? 'none'
  }

  const heldLabel = () => HELD[held()].label
  /** 麻酔銃を手にしているか。**色で殺傷と分ける** */
  const heldIsTranq = () => isTranquilizer(held())
  const heldIsGun = () => HELD[held()].shoots
  /** 武器の影絵 (packages/assets/icons/<id>.png)。**無い物は出さない** (弾倉・箱・NONE) */
  const artOf = (id: HeldId): string | null =>
    HUD_ART.has(id) ? `${import.meta.env.BASE_URL}icons/${id}.png?v=2` : null

  /**
   * カードの大きい数字。**持っている弾の総数** (装填分 + 予備)。
   *
   * 予備だけを出すと、弾倉に 30 発あるのに 0 と出る瞬間がある。数字は
   * 「あと何発撃てるか」の答えでいてほしい。装填の内訳は下の目盛りが持つ。
   *
   * 一覧を送っている間は、指している銃の総数 (サーバーが総数で載せている)。
   */
  const heldTotal = () => browsedItem()?.n ?? (props.stats?.ammo ?? 0) + (props.stats?.reserve ?? 0)

  /** 投げ物の残り。銃なら null */
  const heldCount = () => {
    const stats = props.stats
    if (!stats || heldIsGun()) return null
    if (held() === 'magazine') return stats.throwables
    // **述語で聞く。** 並べて書いていたので decoy を足したときに数え漏れた
    if (isSupport(held())) return stats.grenades
    return null
  }

  /**
   * 装填弾の目盛り。撃った分から消えていく。
   *
   * 弾倉の大きさぶん並べる。P90 のように 50 発ある銃だと細かくなるが、
   * **数字を読まずに残りが分かる**ことのほうが要る。
   */
  const ticks = () => {
    const browsed = browsedItem()
    const size = browsed?.mag ?? props.stats?.magazine ?? 0
    const left = browsed?.loaded ?? props.stats?.ammo ?? 0
    return Array.from({ length: size }, (_, i) => i < left)
  }

  /**
   * 角の次に来る物の位置。
   *
   * **並びは輪になっている** (送ると端で回る) ので、最後を選んだら次は先頭。
   * 端で「次が無い」にすると、そこだけ左が空いて形が変わる。
   */
  const nextAt = () => {
    const browsing = props.stats?.browsing
    if (!browsing || browsing.items.length === 0) return -1
    return (browsing.at + 1) % browsing.items.length
  }

  /**
   * 角の左に出す物。**1 つだけ。**
   *
   * 何枚も左へ伸ばすと画面を横切るので、左は 1 枚に決めて残りは上へ積む
   * (weapons.png がそうなっていた)。
   */
  const beside = () => {
    const browsing = props.stats?.browsing
    const at = nextAt()
    if (!browsing || at < 0 || at === browsing.at) return null
    return browsing.items[at]
  }

  /*
   * **送ったら、札が隣のマスへ移っていく** (2026-11-04 本人「その場で消えて次のマスに現れてる…
   * 次のマスまで shift するような animation が欲しい」)。
   *
   * 送るたびに、前に居たマスから今のマスへ滑らせる (FLIP: 前の位置を覚えておき、新しい位置から
   * 差のぶん戻した所で始めて 0 へ)。角の物 (武器・道具のカード) も同じで、角へ入った札の居た所から
   * 滑り込む。**端で回った札 (列の一番上 ⇔ 角の隣) だけは**、画面を横切らせずに今まで通り来た方向から
   * 少し滑り込ませる (本人「次のがなくて loop するコマに関しては今のでいい」)。
   *
   * 位置は毎回の描き直しの後に測って覚える。Solid は中身が変わっても要素を作り直さないよう、
   * 一覧は名前 (id) で並べている — 札の物は 0.1 秒ごとに新しく届くので、物で並べると毎回作り直されて
   * 滑っている途中で消える
   */
  let columnEl: HTMLDivElement | undefined
  let rowEl: HTMLDivElement | undefined
  let weaponCardEl: HTMLDivElement | undefined
  let toolCardEl: HTMLDivElement | undefined
  type Slot = 'top' | 'column' | 'row' | 'corner'
  /** 前に描いた時の、札ごとの位置とマス */
  let placed = new Map<string, { rect: DOMRect; slot: Slot }>()
  let browsedAt = -1
  createEffect(
    () => {
      const browsing = props.stats?.browsing
      if (!browsing || browsing.at === undefined) return null
      return { browsing, at: browsing.at, tool: props.stats?.browsingFamily === 'tool' }
    },
    (input) => {
      if (!input) {
        browsedAt = -1
        placed = new Map()
        return
      }
      const { browsing, at, tool } = input
      const corner = tool ? toolCardEl : weaponCardEl
      // いまの札とマス。列の一番上 (先頭の子) は「端で回る」の起点なので分けて持つ
      const now = new Map<string, { el: HTMLElement; rect: DOMRect; slot: Slot }>()
      const columnItems = [...(columnEl?.querySelectorAll<HTMLElement>('.hud-browse-item') ?? [])]
      columnItems.forEach((el, i) => {
        const id = el.dataset.id
        if (id) now.set(id, { el, rect: el.getBoundingClientRect(), slot: i === 0 ? 'top' : 'column' })
      })
      for (const el of rowEl?.querySelectorAll<HTMLElement>('.hud-browse-item') ?? []) {
        const id = el.dataset.id
        if (id) now.set(id, { el, rect: el.getBoundingClientRect(), slot: 'row' })
      }
      const cornerId = browsing.items[at]?.id
      if (corner && cornerId) now.set(cornerId, { el: corner, rect: corner.getBoundingClientRect(), slot: 'corner' })

      const from = browsedAt
      browsedAt = at
      if (from >= 0 && from !== at) {
        // 一覧は輪になっているので、端で回った分は近いほうの向きとして扱う
        const count = browsing.items.length
        const raw = at - from
        const step = Math.abs(raw) > count / 2 ? -Math.sign(raw) : Math.sign(raw)
        for (const [id, here] of now) {
          const before = placed.get(id)
          if (!before) continue
          const looped =
            (before.slot === 'top' && here.slot === 'row') || (before.slot === 'row' && here.slot === 'top')
          if (looped) {
            // 武器は上下 (列)、道具は左右 (行) に伸びるので、滑る向きも合わせる
            const shift = step * BROWSE_SLIDE
            here.el.animate(
              [
                { transform: tool ? `translateX(${-shift}px)` : `translateY(${shift}px)`, opacity: 0.35 },
                { transform: 'translate(0, 0)', opacity: 1 },
              ],
              { duration: 130, easing: 'cubic-bezier(0.2, 0.8, 0.3, 1)' },
            )
            continue
          }
          const dx = before.rect.left - here.rect.left
          const dy = before.rect.top - here.rect.top
          if (dx === 0 && dy === 0) continue
          here.el.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'translate(0, 0)' }], {
            duration: BROWSE_SHIFT_MS,
            easing: 'cubic-bezier(0.2, 0.8, 0.3, 1)',
          })
        }
      }
      placed = new Map([...now].map(([id, here]) => [id, { rect: here.rect, slot: here.slot }]))
    },
  )

  /** 角の上に積む物。選んでいる物と、左に出した物を除いた残り */
  const above = () => {
    const browsing = props.stats?.browsing
    if (!browsing) return []
    /*
     * **角のすぐ上が 1 つ前、その上が 2 つ前 …。** 送る順と並びを揃える。
     *
     * 一覧の順のまま上から積んでいた頃は、角 (M9) のすぐ上に KNIFE、一番上に MOSIN が
     * 並び、上へ送ると 1 つ前の MOSIN (一番上の札) が出てきた (2026-10-19 本人)。
     * 列は上から描くので、遠い (前へ遡った) 物から並べる
     */
    const n = browsing.items.length
    const out = []
    for (let k = n - 2; k >= 1; k--) {
      const i = (browsing.at - k + n) % n
      if (i === nextAt()) continue
      out.push(browsing.items[i]!)
    }
    return out
  }

  /** 眠りが明けるまで。眠っていなければ 0 */
  const asleep = () => props.stats?.asleep === true
  /**
   * 暗がりが開いている割合 (%)。**深いほど狭い。**
   *
   * 眠った瞬間は隅から中央近くまで黒く、時間が経つほど黒が隅へ引いていく。
   * 起きる直前には画面のほとんどが見えている。
   */
  const sleepOpen = () => {
    const depth = props.stats?.sleepDepth ?? 0
    return Math.round(6 + (1 - depth) * 94)
  }

  const health = () => {
    const max = props.stats?.maxHealth ?? 100
    return max > 0 ? ((props.stats?.health ?? max) / max) * 100 : 0
  }

  /** 残り時間。サーバーが持っている終了時刻から出す */
  const remaining = () => {
    const endsAt = props.stats?.match?.endsAt ?? 0
    return Math.max(0, Math.ceil((endsAt - now()) / 1000))
  }
  /**
   * 試合の時計。**ラウンドの合間 (break) は 0:00 のまま** — 合間の締め切りへ減っていく数は試合の
   * 時間ではない (2026-11-09 本人「あれは試合用の時計だから break 中は 0:00 でいい」)
   */
  const clock = () => {
    const t = phase() === 'break' ? 0 : remaining()
    return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`
  }

  return (
    <div
      class={{ 'hud': true,
        // スマホの操作板を重ねている。右下の釦と重ならないように、武器のカードを左下へ移す (TouchControls.css)
        'hud-touch': props.touch === true,
        // 一覧を開いている側。その角のカードだけ暗くする幕の上に出す (Hud.css の .hud-browse-mask)
        'hud-browsing-weapon': !!props.stats?.browsing && props.stats?.browsingFamily === 'weapon',
        'hud-browsing-tool': !!props.stats?.browsing && props.stats?.browsingFamily === 'tool',
      }}
    >
      {/*
        残機と残り時間。画面上部の中央。
        自分の陣営を左に置かない。どちらが青でどちらが赤かが固定されているほうが、
        相手の画面と話が通じる。

        **数字は残機**で、減っていく。0 にした側が勝ち。
        種目名を上に置くのは、これから他の種目 (SNE / RES …) を足すため —
        入った部屋が何なのかが画面から読めるようにしておく。
      */}
      {/* タイムアタック (ミニゲーム) は残機が無いので、対戦の時計の代わりに走った時間と点を出す */}
      <Show when={props.stats?.timeAttack}>{(run) => <TimeAttack run={run()} onRetry={() => props.onRetry?.()} />}</Show>
      <Show when={!props.stats?.timeAttack && (phase() === 'playing' || phase() === 'over')}>
        <div class={{ 'hud-match': true,  'hud-match-solo': !teams() }}>
          <span class="hud-mode">{mode()}</span>
          {/*
            陣営で分かれない部屋 (個人戦) は残機が 1 つ。左右に分けて出すと
            **味方が居るように読める**ので、真ん中に 1 つだけ出す。
          */}
          <Show
            when={teams()}
            fallback={
              <Show when={showScore()}>
                <span class="hud-score hud-score-own">{props.stats?.match?.blue ?? 0}</span>
              </Show>
            }
          >
            <Show when={showScore()}>
              <span
                class={{ 'hud-score': true, 'hud-score-blue': true,
                 'hud-score-own': props.stats?.team === 'blue', 'hud-score-holding': holding('blue') }}
              >
                {scoreOf('blue')}
              </span>
            </Show>
          </Show>
          <span class="hud-clock">{clock()}</span>
          <Show when={teams() && showScore()}>
            <span
              class={{ 'hud-score': true, 'hud-score-red': true,
               'hud-score-own': props.stats?.team === 'red', 'hud-score-holding': holding('red') }}
            >
              {scoreOf('red')}
            </span>
          </Show>
        </div>
      </Show>

      {/*
        CAUTION (MGO2)。**守る側の攻撃や CQC が攻める側に当たると出る** (攻める側全員の STEALTH が
        解けている間)。自分も敵も同じ秒数を見る。当たった瞬間に満タンで、左右から真ん中へ縮み、
        落ち合った所で 0 秒。数えていない時は出さない (2026-10-17 本人)
      */}
      <Show when={(props.stats?.caution ?? 0) > 0 && phase() === 'playing'}>
        <div class="hud-caution">
          <span class="hud-caution-label">CAUTION</span>
          <span class="hud-caution-track">
            <span
              class="hud-caution-bar"
              style={{ transform: `scaleX(${Math.min(1, (props.stats?.caution ?? 0) / CAUTION_SECONDS)})` }}
            />
          </span>
          <span class="hud-caution-count">{String(Math.ceil(props.stats?.caution ?? 0)).padStart(2, '0')}</span>
        </div>
      </Show>

      {/*
        落ちたターゲット (TSNE) が置き場所へ戻るまで。**攻める側も守る側も同じ秒数を見る。**
        少しずつ運んでは落とす作戦を、戻るまでの残りが見えることで縛る。取り直すと消え、
        次に落とした時はまた 30 秒から (2026-10-25 本人)
      */}
      <Show when={(props.stats?.targetReturn ?? 0) > 0 && phase() === 'playing'}>
        <div class="hud-caution hud-target-return">
          <span class="hud-caution-label">TARGET RETURN</span>
          <span class="hud-caution-track">
            <span
              class="hud-caution-bar"
              style={{ transform: `scaleX(${Math.min(1, (props.stats?.targetReturn ?? 0) / (TARGET_RETURN_MS / 1000))})` }}
            />
          </span>
          <span class="hud-caution-count">{String(Math.ceil(props.stats?.targetReturn ?? 0)).padStart(2, '0')}</span>
        </div>
      </Show>

      {/*
        CAP の時間切れで並んだ。**先にカウントを進めた側の勝ち** (domain/match/capture.ts)。
        個人戦は倒した数の一番が並んだ時。**次に倒した人の勝ち** (server/match.ts の topKiller)
      */}
      <Show when={(capture()?.suddenDeath || props.stats?.match?.suddenDeath) && phase() === 'playing'}>
        <div class="hud-caution hud-sudden-death">
          <span class="hud-caution-label">SUDDEN DEATH</span>
        </div>
      </Show>

      {/*
        倒れたまま、支度に移るまでの残り。**倒されるたびに延びる部屋 (CAP) だけ**。延びていくのが
        見えることで、倒されてもすぐ戻って特攻すればいい、を思い留まらせる (2026-10-26 本人)
      */}
      <Show when={(props.stats?.downLeft ?? 0) > 0}>
        <div class="hud-caution hud-respawn">
          <span class="hud-caution-label">RESPAWN</span>
          <span class="hud-caution-track">
            <span
              class="hud-caution-bar"
              style={{ transform: `scaleX(${Math.min(1, (props.stats?.downLeft ?? 0) / Math.max(1, props.stats?.downFor ?? 1))})` }}
            />
          </span>
          <span class="hud-caution-count">{String(Math.ceil(props.stats?.downLeft ?? 0)).padStart(2, '0')}</span>
        </div>
      </Show>

      {/*
        自分が光っている (個人戦の 1 位)。**位置が全員に漏れている。**

        勝っていることの代償なので、隠さずに出す — 気づかないまま追われるのは
        理不尽で、知っていれば動き方を変えられる。
      */}
      <Show when={props.stats?.leaking && phase() === 'playing'}>
        <div class="hud-leak">位置が漏れている</div>
      </Show>

      {/* 定型文のボイス。T で出て、1〜5 で言う。3 秒で畳む (domain/player/voice.ts) */}
      <Show when={props.stats?.voiceMenu}>
        <div class="hud-voice-menu">
          <span class="hud-voice-title">{props.stats?.voiceMenu?.title}</span>
          <For each={props.stats?.voiceMenu?.items ?? []}>
            {(label, i) => (
              <span class="hud-voice-item">
                <span class="hud-voice-key">{props.stats?.voiceMenu?.pad ? ['↑', '→', '↓', '←'][i()] : i() + 1}</span>
                {label}
              </span>
            )}
          </For>
        </div>
      </Show>

      {/*
        人待ち。時計は動かない。

        **相手を待たない部屋では出さない** (練習・休憩)。1 人で成立するので、
        待っている物が無いのに「STANDBY」と出ると、始まらないのを待たされて
        いるように見える。段階が playing に固定される前の一瞬もここで消える
        (ドメインルールは domain/match/room.ts の solo)。
      */}
      <Show when={phase() === 'waiting' && !soloRoom()}>
        <div class="hud-standby">
          <div class="hud-standby-title">STANDBY</div>
          <div class="hud-standby-sub">
            {t('hud.waitingForOpponent')} &nbsp; {props.stats?.match?.present ?? 1} /{' '}
            {props.stats?.match?.required ?? 2}
          </div>
        </div>
      </Show>

      {/*
        揃った。**何が起きたかを言ってから支度へ。** 告知は始まる時と同じ指令の帯
        (Orders)。5 秒 (domain/match/match.ts の ASSEMBLED_SECONDS) のうち最後の 1 秒で
        暗転する。支度の画面はその黒から明ける
      */}
      <Show when={phase() === 'assembled'}>
        {/* 告知そのものは指令の帯 (Orders) が出す。ここは最後の暗転だけ */}
        <div class="hud-assembled-black" />
      </Show>
      <Show when={dawn()}>
        <div class={{ 'hud-dawn': true,  'hud-dawn-engine': dawn() === 'engine' }} style={{ '--hud-dawn-hold': `${ENGINE_BLACK_MS}ms` }} />
      </Show>
      {/* 待合室から試合へ。締め切りの最後で黒へ落ち、秒読みに入ると上の hud-dawn で明ける */}
      <div class={{ 'hud-standby-black': true,  'hud-standby-black-on': standbyClosing() }} />

      {/*
        支度。湧き地点へ戻してから数える。

        **帯が上、数字が下。** 数えている間は指令 (Orders) が出るので、
        「何をするか」を先に読ませて、「あと何秒か」を目の高さに残す。
        数字のほうが動くので、そちらを中央寄りに置く。

        「まもなく開始」の一行は出さない。**数字がそれを言っている**うえ、
        下には指令が出ている。
      */}
      <Show when={phase() === 'countdown'}>
        <div class="hud-standby hud-standby-under">
          <div class="hud-standby-count">{remaining()}</div>
        </div>
      </Show>

      {/*
        始まった瞬間の指令。**何をすれば勝ちかを、一度だけ言う。**

        出す長さも消え方も Orders が持つ。ここは段階と陣営を渡すだけ。
      */}
      <Orders mode={mode()} team={props.stats?.team} phase={phase()} attack={props.stats?.match?.attack} />

      {/*
        ラウンドの合間 (TSNE の先攻が終わった)。「ROUND 1 OVER」と、このラウンドの勝ち負け。
        最後の 1 秒で黒へ落ち (standbyClosing)、後攻の秒読みで明ける
      */}
      <Show when={phase() === 'break'}>
        <div class="orders orders-solo hud-game-set">
          <div class="orders-band">
            <div class="orders-heading">ROUND {props.stats?.match?.round ?? 1} OVER</div>
            <div class="orders-rule" />
            <div class="orders-text">
              {props.stats?.match?.winner === 'draw' ? 'DRAW' : won() ? 'ROUND WIN' : 'ROUND LOSE'}
            </div>
          </div>
        </div>
      </Show>

      {/*
        ターゲット (TSNE) を取った / 手放した。**全員に**、始まりの指令 (Orders) と同じ帯で 4 秒。
        色はその人の陣営、最後に同じく割れて退く (Game.ts の targetNotice)
      */}
      <Show when={props.stats?.targetNotice}>
        {(notice) => (
          <div
            class={{ 'orders': true,
             [`orders-${notice().team}`]: true, 'orders-leaving': notice().leaving }}
          >
            <div class="orders-band">
              <div class="orders-heading">TARGET</div>
              <div class="orders-rule" />
              <div class="orders-text">{notice().text}</div>
            </div>
          </div>
        )}
      </Show>

      {/* 決着の 1 段目。「試合終了」だけを指令と同じ帯で告げる */}
      <Show when={phase() === 'over' && !revealed()}>
        <div class="orders orders-solo hud-game-set">
          <div class="orders-band">
            <div class="orders-heading">GAME SET</div>
            <div class="orders-rule" />
            <div class="orders-text">{t('hud.gameSet')}</div>
          </div>
        </div>
      </Show>

      {/* 決着の 2 段目。次の支度が始まるまでの間だけ出る */}
      <Show when={phase() === 'over' && revealed()}>
        <div class="hud-result hud-result-reveal">
          <div
            class={{ 'hud-result-title': true,
             'hud-result-win': won(), 'hud-result-lose': lost() }}
          >
            {won() ? 'VICTORY' : lost() ? 'DEFEAT' : 'DRAW'}
          </div>
          {/* 個人戦は勝った人と倒した数。残機は部屋で 1 つの池なので点差にならない */}
          <div class="hud-result-score">
            {teams()
              ? `${props.stats?.match?.blue ?? 0} — ${props.stats?.match?.red ?? 0}`
              : soloWinner()
                ? `${soloWinner()!.name}  ${soloWinner()!.kills} KILLS`
                : ''}
          </div>
          <div class="hud-result-next">NEXT MATCH IN {remaining()}</div>
        </div>
      </Show>
      {/*
        左上の列。体力と、その下にキル表示。
        細かい数値 (FPS や座標) は調整パネルへ移した。対戦中に読むものではないので、
        視界の一等地を占めているのがおかしかった。
      */}
      {/*
        傷は画面の縁で見せる。数字やバーを出さないのは、体力を「読む」ものから
        「感じる」ものにするため。残りいくつかを正確に知る代わりに、
        視界が狭まっていくことで危うさが伝わる。

        ただしこの見せ方が成り立つのは、体力が回復する場合に限る。
        回復しないなら「あと何発耐えられるか」は判断に直結する情報なので、
        曖昧にすると押すか引くかを決められなくなる。
      */}
      <div
        class={{ 'hud-damage': true,
         'hud-damage-critical': health() <= CRITICAL_HEALTH }}
        style={{ opacity: `${1 - health() / 100}` }}
      />

      {/*
        麻酔を受けている。**曇るだけ。数字も棒も出さない。**

        棒を出していたが、撃ち合いの最中に読む人は居なかった。しかも眠って
        いる間は 0 のまま動かないので、空の枠が残るだけになる。

        効いているのは手ブレのほうで (scene/Game.ts)、こちらは「そろそろ
        危ない」を知らせるだけ。当たるかどうかには効かない。

        中央は残す。曇らせるのは視界の縁で、狙っている先まで見えなくなると
        撃ち合いにならない。
      */}
      <Show when={(props.stats?.stamina ?? 0) > 0.02 && !asleep()}>
        <div
          class="hud-drowsy"
          style={{ '--drowsy': `${(props.stats?.stamina ?? 0).toFixed(3)}` }}
        />
      </Show>

      {/*
        近くで爆ぜた。**画面がぼやけて、戻る。**

        カメラを揺らしていたが、**回すと画面が斜めに傾いて見えて**、殴られた
        のではなく「傾いた」に読めた。狙いが軸そのものなので (scene 側)、
        揺らせば狙いも動く。**目のほうを効かなくするほうが、爆風で頭を
        殴られた感じに近い。**

        keyed にしてあるので、爆ぜるたびに div ごと作り直される。**同じ場所で
        続けて爆ぜても掛かり直す** — class を付け替えるだけだと、既に流れて
        いる CSS の動きは最初へ戻らない。

        濃さと長さは CSS が持つ。scene から届くのは近さ (power) だけ。
      */}
      <Show when={props.stats?.shock} keyed>
        {(shock) => <div class="hud-shock" style={{ '--shock': `${shock.power.toFixed(3)}` }} />}
      </Show>

      {/*
        眠らされている間。**画面を伏せる。**

        操作は既に効かない (scene 側で止めている) が、それだけだと壊れたように
        見える。何が起きているかを言葉で出す。
      */}
      <Show when={asleep()}>
        <div class="hud-asleep" style={{ '--sleep-open': `${sleepOpen()}%` }}>
          <span class="hud-asleep-word" style={{ opacity: `${props.stats?.sleepDepth ?? 0}` }}>
            SLEEP
          </span>
          {/* もがいて早く起きる (domain/player/stamina.ts の struggle) */}
          <span class="hud-asleep-hint">
            {props.stats?.padActive ? 'ROTATE L STICK TO WAKE' : 'TAP W A S D TO WAKE'}
          </span>
        </div>
      </Show>

      <div class="hud-left">
        {/*
          キル表示。MGO2 と同じ 倒した人 ▶ 倒された人 (武器) の形。
          ヘッドショットは矢印に髑髏を添える。
        */}
        <For each={props.stats?.links ?? []}>
          {(name) => (
            <div class="hud-link">
              <span class="hud-link-mark">⁝⁝</span> {name} と繋がった
            </div>
          )}
        </For>

        <div class="hud-kills">
          <For each={props.stats?.kills ?? []}>
            {(item) => item.type === 'presence' ? (
              /* 抜けた / 戻りを待っている。戻りを待つ間は 🫥、抜けたら 🏃‍♀️🚪 */
              <div class="hud-kill hud-voice">
                <span class="hud-voice-text">{item.state === 'away' ? '🫥' : '🏃‍♀️🚪'}&nbsp;</span>
                <span class={`hud-kill-name hud-kill-${item.team}`}>{item.name}</span>
              </div>
            ) : item.type === 'voice' ? (
              /* 誰かのボイス。倒した行と同じ欄に「名前：セリフ」。言った直後に倒せば 2 段に積まれる */
              <div class={{ 'hud-kill': true, 'hud-voice': true,  'hud-kill-mine': item.id === props.selfId }}>
                <span class={`hud-kill-name hud-kill-${item.team}`}>{item.name}</span>
                <span class="hud-voice-text">：{item.text}</span>
              </div>
            ) : (() => { const kill = item; return (
              <div
                class={{ 'hud-kill': true,
                  'hud-kill-mine': kill.killer === props.selfId,
                  'hud-kill-death': kill.victim === props.selfId,
                }}
              >
                <span class={`hud-kill-name hud-kill-${kill.killerTeam}`}>{kill.killerName}</span>
                {/*
                  三角の色で**何が起きたか**を出す。赤が殺傷、青が麻酔。
                  眠らせた側は残機を削っていないので、同じ色だと戦況を読み違える。
                */}
                <span
                  class={{ 'hud-kill-arrow': true,
                   'hud-kill-arrow-stun': kill.stun === true }}
                >
                  {kill.headshot ? '▶💀' : '▶'}
                </span>
                <span class={`hud-kill-name hud-kill-${kill.victimTeam}`}>{kill.victimName}</span>
                <span class="hud-kill-weapon">({kill.weapon})</span>
              </div>
            ) })()}
          </For>
        </div>
      </div>

      {/* 照準は画面中央固定。カメラの視線軸がそのまま弾道になる */}
      {/* スコープ。覗いている間だけ */}
      {/*
        銃の照準器を覗いている (突撃銃の主観) 間は、照門と照星は主観用の銃そのもの。
        **ホロサイトだけ輪と点を出す** — 窓のガラスは透けない作りなので主観用の銃から
        削ってあり、ガラスに描かれていた輪も一緒に消えている
      */}
      <Show when={props.stats?.scoped && props.stats?.sight === 'holo'}>
        <div class="sight-holo">
          <div class="sight-holo-dot" />
        </div>
      </Show>
      <Show when={props.stats?.scoped && !props.stats?.sight}>
        {/*
          眼鏡の中身は銃ごとに違う。**モシンナガンは古い眼鏡** — 目盛りも
          測距も無く、柱と横線だけ。XM2010 の目盛りを出すと、置き撃ちで
          勘に頼る銃に「測れる」と嘘をつくことになる。
        */}
        <div class={{ 'scope': true,  'scope-plain': props.stats?.weaponHeld === 'mosin' }}>
          <div class="scope-glass">
            {/*
              柱 (post)。**上・左・右の 3 本。**

              実物の狙撃眼鏡は、太い線が縁から伸びて中心の手前で止まる。
              太いのは覗いた瞬間に線を見つけるためで、中心を空けるのは
              的を隠さないため。下だけ無いのは、そこに距離の目盛りが入るから。
            */}
            <div class="scope-post scope-post-t" />
            <div class="scope-post scope-post-l" />
            <div class="scope-post scope-post-r" />
            {/* 柱の先から中心までの細かい刻み。ここで的の大きさを測る */}
            <div class="scope-fine scope-fine-t" />
            <div class="scope-fine scope-fine-l" />
            <div class="scope-fine scope-fine-r" />
            {/*
              中心の赤い縦線。**着弾はこの線の上に来る。**

              黒い線だけだと、暗い的に重ねた瞬間にどこを狙っているか分からなくなる。
            */}
            <div class="scope-red" />
            {/*
              距離の目盛り。**中央を空けて左右に分ける。**

              真ん中を点で埋めると、狙っている所が点に隠れる。実物も中心線の
              両脇に刻む。下へ行くほど広がるのは、遠いほど弾が落ちるから。
            */}
            <div class="scope-mils">
              <div><span /><span /></div>
              <div><span /><span /></div>
              <div><span /><span /></div>
              <div><span /><span /></div>
            </div>
            {/*
              古い眼鏡の照準。**下から伸びる柱と、中心を空けた横線。**

              柱の先が尖っているのは、太いまま中心まで来ると的が隠れるため。
              尖りの頂点が着弾点で、横線はその高さを示している。
            */}
            <Show when={props.stats?.weaponHeld === 'mosin'}>
              <div class="scope-plain-bar scope-plain-bar-l" />
              <div class="scope-plain-bar scope-plain-bar-r" />
              <div class="scope-plain-post" />
              <div class="scope-plain-tip" />
            </Show>
            <div class="scope-zoom">{props.stats?.zoom}</div>
          </div>
        </div>
      </Show>

      {/* 覗ける状態のとき、肩越しのまま何もしていない人に操作を伝える */}
      <Show when={props.stats?.canZoom && !props.stats?.scoped}>
        <div class="scope-hint">{t('hud.scopeHint')}</div>
      </Show>

      {/* 梯子の前。**押す物が別の指**なので、そこに在ることを言う */}
      <Show when={props.stats?.debug}>
        {(debug) => (
          <div class="hud-debug">
            <div>{debug().locomotion}</div>
            <div>{debug().flags}</div>
            <div>{debug().blocked}</div>
            <div>{debug().where}</div>
          </div>
        )}
      </Show>
      <Show when={props.stats?.canClimb}>
        <div class="scope-hint">{t('hud.climbHint')}</div>
      </Show>

      {/* 基地の上。同じ指が補給になる */}
      {/* 眠っている人を叩いて起こす (1 回で 20 秒縮む)。補給より先 (同じ指で叩くほうが勝つ) */}
      <Show when={props.stats?.canDropTarget}>
        <div class="scope-hint">{t('hud.dropTargetHint')}</div>
      </Show>
      <Show when={props.stats?.canPat && !props.stats?.canDropTarget}>
        <div class="scope-hint">{t('hud.patHint')}</div>
      </Show>
      <Show when={props.stats?.canResupply && !props.stats?.canPat && !props.stats?.canDropTarget}>
        <div class="scope-hint">{t('hud.resupplyHint')}</div>
      </Show>

      {/*
        構えようとしたが、銃口の先が塞がっていて構えられない。**輪の代わりに ✕。**
        カメラは構えの寄りになるので、なぜ撃てないかを印で言う (2026-10-12 本人)
      */}
      <Show when={locked() && props.stats?.aimBlocked && !props.stats?.aiming}>
        <div class="crosshair">
          <span class="crosshair-blocked">✕</span>
        </div>
      </Show>

      {/*
        刃物では出さない。**十字も輪も「そこへ飛ぶ」ための印**で、
        届く範囲が体の前 2m しかない刃物には言うことが無い。
      */}
      <Show
        when={
          locked() &&
          props.stats?.aiming &&
          !props.stats?.scoped &&
          props.stats?.weaponHeld !== 'knife'
        }
      >
        {/*
          **大きさも位置も動かさない。**

          散布界に応じて開いたり閉じたりしていたが、**動く輪は読みにくい** —
          見ている先の景色が変わらないのに枠だけ呼吸するので、目がそちらへ
          持っていかれる。散らばり具合は当たらなかったことで分かるので、
          常時わざわざ出す必要がない。

          手ブレも同じ理由でここには出ない。あれは**画面ごと揺れる** (カメラの
          向きに差し込んである) ので、輪は中央に据わったまま。
        */}
        <div class="crosshair">
          {/*
            **輪。十字にしない。**

            十字は「その一点へ 1 発飛ぶ」の形で、**どこへ飛ぶかを答えて
            しまう**。実際には散布の円錐のどこかへ飛ぶので、答えられない
            はずのものを答えている。中心の点も同じ理由で置かない。

            輪なら「この中のどこか」しか言わない。撃つ前に**分からないまま
            決める**ことになるので、詰めるか待つかの読み合いが残る。
          */}
          <span
            // **散弾だけ点線。** 1 発が 8 粒に割れて散らばる、という
            // 銃そのものの性質。輪の大きさは据え置きなので、粒の話は
            // 線の切れ方で言う
            class={{ 'crosshair-ring': true, 'crosshair-ring-scatter': (props.stats?.pelletSpread ?? 0) > 0 }}
          />
        </div>
      </Show>

      {/* 命中した部位。倍率が違うので、どこに当たったかが分かると狙いを直せる */}
      <Show when={props.stats?.hitZone}>
        <div class={{ 'hud-hit': true,  'hud-hit-tranq': props.stats?.hitTranq === true }}>
          {props.stats?.hitZone}
        </div>
      </Show>

      {/* 倒れている間。復帰の時計はサーバーが持っているので秒数は出さない */}
      <Show when={props.stats?.dead}>
        <div class="hud-down">
          <div class="hud-down-title">DOWN</div>
          <div class="hud-down-sub">WAITING FOR RESPAWN</div>
        </div>
      </Show>

      {/*
        いま手にある物。**1 つだけ出す。**

        持ち替えて使う形にした以上、持っていない物の数を並べても判断に使えない。
        MGO2 も手にしている物だけを出していた (docs/design.md の 5)。

        装填弾は**目盛り**、持っている総数は**数字**。撃っている最中に数字を
        読ませない — 減っていくのが目に入るだけで足りるし、視線を画面の隅へ
        動かす回数が減る。
      */}
      <div
        ref={weaponCardEl}
        class={{
          'hud-weapon': true,
          'hud-weapon-picking': !!props.stats?.browsing,
          'hud-weapon-switching': props.stats?.switching,
          // 道具を手にしている間。**弾数は正しいまま薄くする** — 0 と出すと
          // 「弾が無い」に見えるが、実際は手が塞がっているだけ
          'hud-weapon-idle': props.stats?.toolInHand,
          // 送っている間は指している銃の装填で見る。空の銃が赤いまま並ぶ
          'hud-weapon-empty':
            heldIsGun() && (browsedItem()?.loaded ?? props.stats?.ammo ?? 0) === 0,
          // 殺傷か麻酔か。**装備画面の札と同じ色** — 選んだ物と手にある物が繋がる
          'hud-weapon-tranq': heldIsTranq(),
        }}
      >
        {/* 手にある物で CQC を掛けられる (片手で持つ物)。長物では出ない */}
        <Show when={canThrowWith(held())}>
          <div class="hud-weapon-cqc">CQC</div>
        </Show>
        {/*
          上の段。**武器の輪郭** (影絵の縁を線に) と、銃なら持っている弾の総数。
          輪郭は MGO2 のカード (2026-10-19 本人)。殺傷は赤、麻酔は青 (装備画面の札と同じ色)
        */}
        <svg class="hud-weapon-filters" aria-hidden="true">
          <filter id="hud-outline-lethal">
            <feMorphology in="SourceAlpha" operator="dilate" radius="1.2" result="grown" />
            <feComposite in="grown" in2="SourceAlpha" operator="out" result="edge" />
            <feFlood flood-color="#ff5a3c" />
            <feComposite in2="edge" operator="in" />
          </filter>
          <filter id="hud-outline-tranq">
            <feMorphology in="SourceAlpha" operator="dilate" radius="1.2" result="grown" />
            <feComposite in="grown" in2="SourceAlpha" operator="out" result="edge" />
            <feFlood flood-color="#7ab8ff" />
            <feComposite in2="edge" operator="in" />
          </filter>
        </svg>
        <Show when={artOf(held())}>
          {(url) => (
            <img
              class={{ 'hud-weapon-art': true,
               'hud-weapon-art-tranq': heldIsTranq() }}
              src={url()}
              alt=""
            />
          )}
        </Show>
        <div class="hud-weapon-top">
          <Show when={heldIsGun()}>
            <div class="hud-weapon-spare">{heldTotal()}</div>
          </Show>
        </div>
        <div class="hud-weapon-name">{heldLabel()}</div>
        <Show when={heldIsGun()}>
          <div class="hud-weapon-mag">
            <For each={ticks()}>
              {(filled) => (
                <span class={{ 'hud-weapon-tick': true,  'hud-weapon-tick-on': filled }} />
              )}
            </For>
          </div>
        </Show>
        {/*
          スタンナイフの充電。**弾の目盛りの場所に 1 本の棒。** 一定の時間で溜まり、
          満ちたら明るくなる (構えて R2 / 右クリックで眠らせる刺突が出せる)。MGO2 と同じ置き方
        */}
        <Show when={props.stats?.weaponHeld === 'knife' && !props.stats?.browsing}>
          <div class="hud-weapon-charge-row">
            <span class="hud-weapon-charge-label">CHARGE</span>
            <div
              class={{ 'hud-weapon-charge': true,
               'hud-weapon-charge-full': (props.stats?.stunCharge ?? 0) >= 1 }}
            >
              <div class="hud-weapon-charge-fill" style={{ width: `${Math.round((props.stats?.stunCharge ?? 0) * 100)}%` }} />
            </div>
          </div>
        </Show>
        {/* 投げ物は装填が無い。残りの数だけ */}
        <Show when={!heldIsGun() && heldCount() !== null}>
          <div class="hud-weapon-count">× {heldCount()}</div>
        </Show>

      </div>

      {/*
        点の増減。**倒した / 倒された瞬間だけ、右下に短く出す。**

        誰が誰を倒したかの一覧 (hud-kills) は別に出ている。あれは記録として
        読むもので、こちらは**自分に何が起きたか**の手応え。武器のカードの
        真上に積んで、2.5 秒で消える。
      */}
      <div class="hud-points">
        <For each={props.stats?.points ?? []}>
          {(entry) => (
            <div class={{ 'hud-point': true,  'hud-point-minus': entry.delta < 0 }}>
              <span class="hud-point-label">{entry.label}</span>
              <span class="hud-point-delta">
                {entry.delta > 0 ? '+' : ''}
                {entry.delta}
              </span>
            </div>
          )}
        </For>
      </div>

      {/*
        状態の行。**カードの外、真下に置く。**

        中に積むとカードの高さが変わり、撃っている最中に枠が伸び縮みする。
        目盛りを見ている目がそのたびに引っ張られるので、位置は動かさない。
      */}
      <div class="hud-weapon-states">
        <Show when={props.stats?.switching}>
          <div class="hud-weapon-state">SWITCHING</div>
        </Show>
        <Show when={!props.stats?.switching && props.stats?.reloading}>
          <div class="hud-weapon-state">RELOADING</div>
        </Show>
        <Show
          when={
            !props.stats?.switching &&
            !props.stats?.reloading &&
            // 道具を手にしている間は R を押しても入れ替わらない。促さない
            !props.stats?.toolInHand &&
            heldIsGun() &&
            props.stats?.ammo === 0
          }
        >
          <div class="hud-weapon-state hud-weapon-state-warn">
            {(props.stats?.reserve ?? 0) > 0 ? 'PRESS R' : 'NO AMMO'}
          </div>
        </Show>
        {/* 近くに落ちている武器。**押せば拾える**とだけ出す */}
        <Show when={props.stats?.canPickUp}>
          <div class="hud-weapon-state hud-weapon-state-pick">G で拾う</div>
        </Show>
        {/* 転んだら自分で起きる。撃つか起きるかを選ばせたいので、時間では立たない */}
        <Show when={props.stats?.downed}>
          <div class="hud-weapon-state hud-weapon-state-warn">{t('hud.standUpHint')}</div>
        </Show>
      </div>

      {/*
        持ち替えの一覧。
        **1 本のリストを L 字に折る。** 縦一列だと画面の真ん中を塞ぐ。現在の位置を
        角に置いて、前半を上へ、後半を右へ伸ばす。見えていることが勝敗を決める
        ゲームなので、UI が視界を奪わない (MGO2 がそうしていた)。
      */}
      <Show when={props.stats?.browsing}>
        <div
          class={{ 'hud-browse': true,
           'hud-browse-tool': props.stats?.browsingFamily === 'tool' }}
        >
          {/* 一覧と角のカード以外を少し暗くする幕 (本人 2026-11-15)。重なりは Hud.css の .hud-browse-mask */}
          <div class="hud-browse-mask" />
            {/*
              角は出さない。**角にあるのは武器のカードそのもの** (下の hud-weapon)。
              選んでいる物の弾数まで出ているカードが、そのまま選択の印になる。
              別にカードを出すと同じ名前が 2 つ並ぶ。
            */}
          {/* **名前で並べる** — 札の物は 0.1 秒ごとに新しく届くので、物で並べると毎回作り直されて滑りが切れる */}
          <div class="hud-browse-column" ref={columnEl}>
            <For each={above().map((item) => item.id)}>
              {(id) => <Show when={above().find((item) => item.id === id)}>{(item) => <BrowseItem item={item()} />}</Show>}
            </For>
          </div>
          <div class="hud-browse-row" ref={rowEl}>
            <For each={beside() ? [beside()!.id] : []}>
              {() => <Show when={beside()}>{(item) => <BrowseItem item={item()} />}</Show>}
            </For>
          </div>
        </div>
      </Show>

      {/*
        持っている道具。**左下。** 右下は武器のカードが使っている。

        ダンボールを被っていても武器のカードは銃のまま出る。手にある物をそのまま
        出すと、被った瞬間にカードが C.BOX になって「抜けば構える銃」が分からなく
        なる (MGO2 も道具は左下で、武器のカードは別に出ていた)。
      */}
      <Show when={props.stats?.tool}>
        <div ref={toolCardEl} class={{ 'hud-tool': true, 'hud-tool-on': props.stats?.toolInHand || props.stats?.wearingStealth }}>
          <div class="hud-tool-key">C</div>
          <div class="hud-tool-name">{HELD[shownTool()].label}</div>
        </div>
      </Show>


    </div>
  )
}
