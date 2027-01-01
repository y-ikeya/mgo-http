/**
 * キャラの試写の画面に出す物。**ボタンの並び・押せるか・今の判断の一行。**
 *
 * 画面 (screens) はここの答えを並べるだけで、押せるかどうかを自分で決めない。
 * 押せるかは domain (Player.options()) が答える。ここは写すだけで、決まりを組み立てない
 */
import { Player, GAITS, STANCES, type Down, type Gait, type Stance } from '../../domain/player'
import { firstLoadout } from '../../application/loadout'
import { HELDS, type Held } from '../../domain/weapon'
import { poseOf } from './pose'

/**
 * 選べる体 (素材の名前)。**的は X Bot** (mgo の練習の的の見た目)。
 * **soldier と的だけ。** ミニゲームにキャラの個性 (体つきの違い) は持ち込まない (2026-12-29 本人)。
 * 名無し・pepa は mgo の体
 */
export type Skin = 'soldier' | 'soldier_xbot'
export const SKINS: readonly { id: Skin; label: string }[] = [
  { id: 'soldier', label: 'soldier' },
  { id: 'soldier_xbot', label: '的 (doll)' },
]

/**
 * 見方。**3D** は回して眺める透視、ほかは立方体の 6 面から見る正投影 (Blender のテンキー 1・3・7 と、その裏)。
 * 正投影は遠近で歪まないので、背丈や姿勢の高さを目盛りと比べられる。
 * 左右は**見る人から見て** (Blender と同じ。右面 = 正面から見て右の側から見る。体の左手の側になる)
 */
export type View = 'perspective' | 'front' | 'back' | 'right' | 'left' | 'top' | 'bottom'
const VIEW_LABEL: Record<View, string> = { perspective: '3D', front: '前', back: '後', right: '右', left: '左', top: '上', bottom: '下' }
export const VIEWS: readonly View[] = ['perspective', 'front', 'back', 'right', 'left', 'top', 'bottom']

export function viewsOf(current: View): readonly Choice<View>[] {
  return VIEWS.map((id) => ({ id, label: VIEW_LABEL[id], on: id === current, off: false }))
}

/**
 * 骨の見せ方。**線** (親の関節 → 子の関節) か **armature** (Blender 風の八面体)。
 * 骨を出している間は体を薄くして、骨を透かす
 */
export type BoneView = 'none' | 'lines' | 'armature'
const BONE_LABEL: Record<BoneView, string> = { none: '出さない', lines: '線', armature: 'armature' }
export const BONE_VIEWS: readonly BoneView[] = ['none', 'lines', 'armature']
/** 骨を出している間の体の濃さ */
const BODY_OPACITY_WITH_BONES = 0.3

export function bonesOf(current: BoneView): { readonly choices: readonly Choice<BoneView>[]; readonly bodyOpacity: number } {
  return {
    choices: BONE_VIEWS.map((id) => ({ id, label: BONE_LABEL[id], on: id === current, off: false })),
    bodyOpacity: current === 'none' ? 1 : BODY_OPACITY_WITH_BONES,
  }
}

/**
 * 選んだ骨の札。「Head · 1.52m」。骨の名前は Mixamo の mixamorig:〜 (three では「:」が落ちる) の頭を外す。
 * 高さは床から (目盛りと同じ物差し)
 */
export function boneLabel(name: string, height: number): string {
  return `${name.replace(/^mixamorig:?/, '')} · ${height.toFixed(2)}m`
}

/**
 * 目盛りを出すか。**正投影 (正面・側面) の時だけ。** 透視は遠近で縮むので、目盛りと比べても高さは読めない
 * (2026-12-28 本人「メモリは透視の時は出さなくていい」)。上下から見る時も出さない
 */
export function rulerShown(view: View): boolean {
  // 上下から見ると高さは見えない
  return view !== 'perspective' && view !== 'top' && view !== 'bottom'
}

/** 目盛りの 1 本 (床からの高さ m) */
export interface Tick {
  readonly height: number
  /** 数字を添えるか (50cm ごと) */
  readonly label: string | null
}

export interface Ruler {
  /** 10cm ごと、床から 2m まで */
  readonly ticks: readonly Tick[]
  /** 今の姿勢の判定の頭の高さ (domain の HEAD_HEIGHT) */
  readonly head: { readonly height: number; readonly label: string }
}

const RULER_TOP = 2
const RULER_STEP = 0.1

export function rulerOf(player: Player): Ruler {
  const ticks: Tick[] = []
  for (let i = 0; i * RULER_STEP <= RULER_TOP + 1e-9; i++) {
    const height = Math.round(i * RULER_STEP * 100) / 100
    ticks.push({ height, label: i % 5 === 0 ? `${height.toFixed(1)}m` : null })
  }
  const head = player.headHeight
  return { ticks, head: { height: head, label: `頭 ${head.toFixed(2)}m (判定)` } }
}

/**
 * アクションの段のボタン。止まる・歩く・走るは domain の動き。ローリングは一度きりの動作 (domain の roll)。
 * 押すと 1 回転がり、押したまま長く押すと伏せて終わる (application の ROLL_HOLD)。
 * 前は終わったらまた転がるのを繰り返していた (2026-12-31 本人「ローリングし続けるのはやめよう」)
 */
export type Motion = Gait | 'roll'
const MOTIONS: readonly Motion[] = [...GAITS, 'roll']
export const GAIT_LABEL: Record<Motion, string> = { still: '止まる', walk: '歩く', run: '走る', roll: 'ローリング' }
/**
 * 姿勢の段に並べる姿勢。**ぶら下がるは出さない** — 姿勢を変えるだけでは入れず (domain の hang-needs-grab)、
 * 押せないボタンになるだけなので。ぶら下がるのは物の段の「ぶら下がる」(手を掛ける動作) から (2026-12-29 本人)
 */
const STANCE_BUTTONS: readonly Stance[] = STANCES.filter((id) => id !== 'hang' && id !== 'ladder')
export const STANCE_LABEL: Record<Stance, string> = { stand: '立つ', crouch: 'しゃがむ', prone: '伏せる', hang: 'ぶら下がる', ladder: 'はしご' }

/**
 * 跳び越える・ぶら下がるのボタン。**目の前に物 (窓枠・縁) があるかは見ない** — 試写には物が無いので、あるものとする。
 * あるかどうかは舞台の話で、舞台を作る時に application で確かめる
 */
export type Move = 'vault' | 'vaultUp' | 'hang' | 'climb' | 'drop' | 'ladder' | 'ladderFromTop'
export const MOVES: readonly Move[] = ['vault', 'vaultUp', 'hang', 'climb', 'drop', 'ladder', 'ladderFromTop']
export const MOVE_LABEL: Record<Move, string> = { vault: '跳び越える', vaultUp: '乗り越える', hang: 'ぶら下がる', climb: '登る', drop: '手を離す', ladder: 'はしごを掴む', ladderFromTop: '上から掴む' }

/**
 * 試写で選ぶ「縁から足の下の床までの高さ」(m)。**縁という物が決めること** で、試写には縁が無いので選ぶ。
 * 4.1m を超えると強着地になって体力が減る (domain の FALL)。15m は落ちて死ぬ
 */
export const BELOWS = [1, 5, 10, 15] as const
export type Below = (typeof BELOWS)[number]
export const belowsOf = (below: Below): Choice<Below>[] => BELOWS.map((id) => ({ id, label: `${id}m`, on: id === below, off: false }))

/** はしごの上端までの高さ (m)。はしごという物 (舞台) が決めること (試写では選ぶ)。登る速さと進みは application の LADDER_SPEED (1 m/s) */
export const ABOVES = [3, 6, 10] as const
export type Above = (typeof ABOVES)[number]
export const abovesOf = (above: Above): Choice<Above>[] => ABOVES.map((id) => ({ id, label: `${id}m`, on: id === above, off: false }))

/** 吹き飛ぶ・死ぬ (外からの出来事。試写ではボタンで起こす) と、起き上がる */
export type Hit = 'blast' | 'sedate' | 'die' | 'standUp'
export const HITS: readonly Hit[] = ['blast', 'sedate', 'die', 'standUp']
export const HIT_LABEL: Record<Hit, string> = { blast: '吹き飛ぶ', sedate: '麻酔を受ける', die: '死ぬ', standUp: '起き上がる' }
export const DOWN_LABEL: Record<Down, string> = { none: 'なし', downed: '倒れている', asleep: '眠っている', dead: '死んでいる' }
export const HELD_LABEL: Record<Held, string> = { m4: 'M4', grenade: '手榴弾', none: '素手' }

export interface Choice<T> {
  readonly id: T
  readonly label: string
  readonly on: boolean
  /** 押せない (domain がその組み合わせを許さない) */
  readonly off: boolean
}

export interface PreviewModel {
  readonly gaits: readonly Choice<Motion>[]
  readonly stances: readonly Choice<Stance>[]
  readonly moves: readonly Choice<Move>[]
  readonly hits: readonly Choice<Hit>[]
  readonly helds: readonly Choice<Held>[]
  /** 構えない / 構える */
  readonly aims: readonly Choice<boolean>[]
  /**
   * 構えの段の 3 つ目のボタン。銃なら「撃つ」、投げる物なら「投擲」。押せるかは domain の use。
   * 素手は押せない「撃つ」
   */
  readonly fire: { readonly label: string; readonly off: boolean }
  /** 残りの数 (素手なら null)。例「残り 29 / 予備 90」 */
  readonly left: string | null
  /** リロードのボタン (銃でなければ null) */
  readonly reload: { readonly off: boolean } | null
  /**
   * 素材に無い物の知らせ (無ければ null)。型が glb に無い・持ち方が holds に無い。
   * 「〜の型が glb にありません。Blender で作ってください」
   */
  readonly missing: string | null
  /** 今の状態 → 流している型。例「走る · M4 · 立つ → 下 run_f / 上 relaxed_run」 */
  readonly verdict: string
}

/**
 * URL の後ろ (?skin=soldier_xbot&gait=run&stance=crouch&held=none&view=front) から始めの状態を読む。
 * 試写を撮る時と、人に状態ごと渡す時のため。**決まりは domain を通す** (伏せて走る、は這うに落ちる)
 */
export function startFrom(query: URLSearchParams): { player: Player; skin: Skin; view: View; bones: BoneView } {
  const pick = <T extends string>(key: string, from: readonly T[]): T | undefined => {
    const value = query.get(key)
    return from.find((v) => v === value)
  }
  const gait = pick('gait', GAITS)
  const stance = pick('stance', STANCES)
  const held = pick('held', HELDS)
  const aiming = query.get('aim') === '1'
  const patch = { ...(stance && { stance }), ...(gait && { gait }), ...(held && { held }), aiming }
  const player = Player.spawn(firstLoadout()).change(patch).player
  // ?gait=roll は開いた時に 1 回転がる (domain では動きではなく動作)
  const rolled = query.get('gait') === 'roll' ? player.roll(player.stance) : null
  return {
    player: rolled?.ok ? rolled.player : player,
    skin: pick('skin', SKINS.map((s) => s.id)) ?? 'soldier',
    view: pick('view', VIEWS) ?? 'perspective',
    bones: pick('bones', BONE_VIEWS) ?? 'none',
  }
}

export function previewOf(player: Player): PreviewModel {
  const can = player.options()
  const pose = poseOf(player)
  const motion: Motion = player.act === 'roll' ? 'roll' : player.gait
  const condition = [
    HELD_LABEL[player.held],
    ...(player.aiming ? ['構える'] : []),
    STANCE_LABEL[player.stance],
    ...(player.down === 'none' ? [] : [DOWN_LABEL[player.down]]),
    player.act !== null && player.act in MOVE_LABEL
      ? MOVE_LABEL[player.act as Move]
      : player.act === 'standUp'
        ? '起き上がる'
        : player.act === 'grab'
          ? '手を掛ける'
          : player.act === 'dropHard' || player.act === 'dropFatal'
            ? '手を離す (強着地)'
          : GAIT_LABEL[motion],
  ].join(' · ')
  // ボタンと domain の「できること」は 1 対 1 (使い回さない。決まりが同じとは限らない)
  const moveCan: Record<Move, boolean> = { vault: can.vault, vaultUp: can.vaultUp, hang: can.hang, climb: can.climb, drop: can.drop, ladder: can.ladder, ladderFromTop: can.ladderFromTop }
  const hitCan: Record<Hit, boolean> = { blast: can.blast, sedate: can.sedate, die: can.die, standUp: can.standUp }
  return {
    gaits: MOTIONS.map((id) => ({
      id,
      label: GAIT_LABEL[id],
      on: motion === id,
      off: id === 'roll' ? !can.roll : !can.gaits.includes(id),
    })),
    stances: STANCE_BUTTONS.map((id) => ({ id, label: STANCE_LABEL[id], on: player.stance === id, off: !can.stances.includes(id) })),
    moves: MOVES.map((id) => ({ id, label: MOVE_LABEL[id], on: id === 'ladder' ? player.stance === 'ladder' && player.act !== 'ladderTop' && player.act !== 'ladderMountDown' : id === 'ladderFromTop' ? player.act === 'ladderMountDown' : id === 'hang' ? player.stance === 'hang' && player.act !== 'climb' && player.act !== 'drop' && player.act !== 'dropHard' && player.act !== 'dropFatal' : id === 'drop' ? player.act === 'drop' || player.act === 'dropHard' || player.act === 'dropFatal' : player.act === id, off: !moveCan[id] })),
    hits: HITS.map((id) => ({
      id,
      label: HIT_LABEL[id],
      on: id === 'standUp' ? player.act === 'standUp' : id === 'die' ? player.down === 'dead' : id === 'sedate' ? player.down === 'asleep' : player.down === 'downed',
      off: !hitCan[id],
    })),
    helds: HELDS.map((id) => ({ id, label: HELD_LABEL[id], on: player.held === id, off: !can.helds.includes(id) })),
    aims: [false, true].map((id) => ({
      id,
      label: id ? '構える' : '構えない',
      on: player.aiming === id,
      off: id ? !can.aim : !can.unaim,
    })),
    fire: { label: can.use?.event === 'throw' ? '投擲' : '撃つ', off: !can.use?.can },
    left: player.left === null ? null : `残り ${player.left}${player.reserve === null ? '' : ` / 予備 ${player.reserve}`}`,
    reload: player.kind === 'gun' ? { off: !can.reload } : null,
    missing:
      [
        ...(pose.missing ? [`「${condition}」の型が glb にありません。Blender で作ってください (今は ${pose.clip} を代わりに流しています)`] : []),
        ...(pose.holdMissing ? [`${HELD_LABEL[player.held]}の持ち方が holds にありません。Blender で作ってください (手には出していません)`] : []),
      ].join('\n') || null,
    verdict: `${condition} → ${pose.clip}${pose.missing ? ' (代わり)' : ''}${pose.paused === 'start' ? ' (1 コマ目で止める)' : pose.paused === 'end' ? ' (最後のコマで止める)' : ''}`,
  }
}
