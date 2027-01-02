/**
 * 体の状態 → **どの型を流すか** (見た目の判断)。
 *
 * **型は全身に 1 本だけ流す。** 上半身と下半身に別の型を流す (mgo の分け方) のはやめた — 止まる型と
 * 動く型を繋ぐと、止まる側が不自然に揺れた (2026-12-28 本人)。銃の構えが要る所は、構えの型を全身に流す。
 * 組み合わせが足りない所は Blender で全身の型を作ってもらう
 *
 * 型の名前は素材 (packages/assets/models/soldier*.glb) の中の名前。どの体も同じ名前の型を持つ。
 * three も DOM も読まない。描く側 (scene) はここの答えを流すだけ
 */
import type { Player, Gait, Stance } from '../../domain/player'

export interface Pose {
  /** 全身に流す型 */
  readonly clip: string
  /**
   * 止めるか、どこで止めるか。start は 1 コマ目 (伏せて止まる時の這う型。mgo も同じ)、
   * end は最後のコマ (ぶら下がって待つ時の、手を掛ける型 hang_drop の終わり。mgo の前の作りと同じ)。止めなければ null
   */
  readonly paused: 'start' | 'end' | null
  /**
   * 体を縁の下へ下げるか。**試写だけの見せ方** (domain の話ではない、2026-12-29 本人)。
   * 手を掛ける型 (hang_drop) は縁の上に立つ形から始まるので、手を掛けている間だけ、試写の床を縁の上面とみなして
   * 足元を床にそろえる分だけ下げる — 重心が落ちるのが見える (本人「その足までの高さ分だけ落ちてみて」)。
   * **手を掛け終わったら戻す** (本人「hang し終わったらまた上に戻していい」)。下げる量は描く側が型から測る
   */
  readonly onLedge: boolean
  /** 1 回だけ流して最後のコマで止めるか (振りかぶり・最中の動作)。でなければ繰り返す */
  readonly once: boolean
  /**
   * 最中の動作 (無ければ null)。**同じ動作の間に型が替わったら、型の時間を引き継ぐ** — 転がっている途中で
   * 伏せて終わるに変わった時 (長押し)、伏せて終わる型の同じ所から続ける (始めから流し直さない)。どちらの型も始めは同じ動き
   */
  readonly act: Player['act']
  /**
   * 流す長さ (秒)。domain が長さを持つ動作 (リロード) だけ — 型をこの長さに伸び縮みさせて、
   * 弾が移る時・終わる時と見た目を揃える。ほかは null (型の長さのまま)
   */
  readonly length: number | null
  /**
   * 型のどこからどこまでを流すか (秒)。全部なら null。length があればこの区間をその長さで流し、区間の終わりで最中の動作を終える
   */
  readonly segment: { readonly from: number; readonly to: number } | null
  /** 最中の動作の型を、どこから流し始めるか (型の長さの割合 0〜1)。始めからなら null。縁が近くて乗る型の踏み出しを飛ばす時 (application が決める) */
  readonly startAt: number | null
  /** 手の M4 の持ち方 (M4 でなければ null)。名前は mgo の holds の持ち方の名前 */
  readonly hold: 'standHold' | 'crouchHold' | 'proneHold' | null
  /**
   * 右手に手榴弾を出すか。持ち方は 1 つ (scene の GRENADE_HOLD、Blender の見本から書き出す)。
   * 投げている最中 (throw) は手を離れるので出さない
   */
  readonly grenade: boolean
  /**
   * **この状態の型が素材に無い。** clip は代わりに流している型。Blender で作ってもらう印
   * (2026-12-28 本人「今ない型は toast で、Blender で作成してください」)
   */
  readonly missing: boolean
}

/** 表の 1 つ。名前だけなら本物の型、stand_in なら「本物が無いので代わりに流している」型 */
type Entry = string | { readonly standIn: string }
type Table = Record<Stance, Record<Gait, Entry>>

/**
 * ぶら下がっている時。**持ち物・構えによらない** (両手は縁に掛かっている)。
 * 待つのは手を掛ける型 (hang_drop) の最後のコマで止める — 手を掛けて重心が落ちきった形 (2026-12-29 本人)。
 * 横へ動く型は hang_right (試写では「歩く = 右へ」、2026-12-29 本人)。左は hang_left。
 * 手の高さ (縁の高さ) は、hang_climb・hang_left・hang_right の始めを hang_drop の終わり (1.75m) にそろえてある。
 * そろえたのは alacarte の写しだけ (tools/clips、2026-12-30)。共有の glb はそろっていない
 */
const HANG: Record<Gait, Entry> = { still: 'hang_drop', walk: 'hang_right', run: 'hang_right' }

/**
 * はしご (2026-12-31)。**登る輪 ladder_climb** (共有の glb の climb の腰を上げ、足を桟に、手を登り切る型の始めにそろえた alacarte の型)。
 * 止まっている時は輪の 1 コマ目で止める。持ち物によらず同じ型 (武器は見せない、2026-12-31 本人「m4 などの武器は非表示でいい」)
 */
const LADDER: Record<Gait, Entry> = { still: 'ladder_climb', walk: 'ladder_climb', run: 'ladder_climb' }


/** 本物の型が無い所。代わりにこの型を流して、無いことを知らせる */
const standIn = (clip: string): Entry => ({ standIn: clip })

/**
 * 転がる型。共有の roll は起き上がりで M4 を目の高さに構える作りで、「転がって構える」はおかしい
 * (2026-12-29 本人「シンプルなローリングだけが欲しい」)。
 * どれも始めと終わりを持ち物ごとの立つ形にした alacarte の型 (tools/compose の TAIL。続けて転がっても頭が跳ばない)。
 * M4 は rifle_roll。素手・手榴弾は、体は roll、腕は Mixamo の DiveRoll から借りた roll_unarmed・roll_grenade
 */
const ROLL_BY_KIND = { gun: 'rifle_roll', throwable: 'roll_grenade', none: 'roll_unarmed' } as const
/**
 * 始めた姿勢 → 終える姿勢 (domain の ENDS) ごとの型。しゃがんで転がってしゃがんで終わるのは、始めと終わりをしゃがんで止まる形に
 * そろえた <型>_crouch (tools/compose の TAIL、2026-12-31 本人「しゃがんだまま roll した場合は crouch で終わって欲しい」)。
 * 表に無い組み合わせは、立って転がる型を代わりに流して知らせる
 */
const ROLL_BY_ENDS: Partial<Record<string, (base: string) => string>> = {
  'stand>stand': (b) => b,
  'crouch>crouch': (b) => `${b}_crouch`,
  // 長押しで伏せて終わる (application の ROLL_HOLD)。立ちからは <型>_prone、しゃがみからは <型>_crouch_prone
  'stand>prone': (b) => `${b}_prone`,
  'crouch>prone': (b) => `${b}_crouch_prone`,
}
const ROLL = (player: Player): Entry => {
  const base = ROLL_BY_KIND[player.kind ?? 'none']
  const name = ROLL_BY_ENDS[`${player.stance}>${player.actEnds ?? player.stance}`]
  return name ? name(base) : standIn(base)
}

/**
 * M4 を持っている時。rifle_*_relaxed は 1 コマだけの構えの型 (止まっている時)。
 * 歩く型は混ぜた alacarte の型 (tools/compose): 立ちは上半身 rifle_relaxed_idle・下半身 walk、
 * しゃがみは上半身 rifle_crouch_relaxed・下半身 crouch_f (頭の上がりは 15cm)
 */
const M4: Table = {
  stand: { still: 'rifle_relaxed_idle', walk: 'rifle_walk', run: 'relaxed_run' },
  crouch: { still: 'rifle_crouch_relaxed', walk: 'rifle_crouch_walk', run: 'rifle_crouch_run' },
  // 伏せて走ることはない (domain の gaitsFor)。表を埋めるためだけの値
  prone: { still: 'rifle_prone_relaxed', walk: 'crawl_f', run: 'crawl_f' },
  hang: HANG,
  ladder: LADDER,
}

/**
 * M4 を構えている時。rifle_*_aim は 1 コマだけの構えの型。
 * **構えて歩く・走る型は、上半身を構えの型、下半身を歩き・走りの型にして混ぜた alacarte の型** (tools/compose、2026-12-31)。
 * 胸の向きは構えの型と同じにそろえてある。**構えて這う型は無い** (腕で這うので混ぜられない)
 */
const M4_AIM: Table = {
  stand: { still: 'rifle_aim', walk: 'rifle_aim_walk', run: 'rifle_aim_run' },
  crouch: { still: 'rifle_crouch_aim', walk: 'rifle_crouch_aim_walk', run: 'rifle_crouch_aim_run' },
  prone: { still: 'rifle_prone_aim', walk: standIn('rifle_prone_aim'), run: standIn('rifle_prone_aim') },
  hang: HANG,
  ladder: LADDER,
}

/**
 * 素手の時。止まる型は alacarte だけの型 (2026-12-30): 立ちは idle_unarmed (Mixamo の Breathing Idle)、
 * しゃがみは crouch_idle_unarmed (ライフルの crouch_idle の体に、素手のしゃがみ歩き crouch_unarmed の腕をならして載せた物)
 */
const UNARMED: Table = {
  stand: { still: 'idle_unarmed', walk: 'walk_unarmed', run: 'run_unarmed' },
  crouch: { still: 'crouch_idle_unarmed', walk: 'crouch_unarmed', run: 'crouch_unarmed' },
  prone: { still: 'crawl_f', walk: 'crawl_f', run: 'crawl_f' },
  hang: HANG,
  ladder: LADDER,
}

/**
 * 手榴弾を振りかぶっている時。throw_windup は振りかぶって止まる型 (1 回流して最後で止める)。
 * しゃがんで振りかぶる型・振りかぶって動く型は無い
 */
/**
 * 手榴弾を持って構えていない時。腕は素手と同じで、**右手の指だけ握っている** alacarte の型 (2026-12-31)。
 * 指はライフルの右手の握り (人差し指は中指と同じ曲げ) — 型のもとは素手の型 (伏せは crawl_f)
 */
const GRENADE: Table = {
  stand: { still: 'idle_grenade', walk: 'walk_grenade', run: 'run_grenade' },
  crouch: { still: 'crouch_idle_grenade', walk: 'crouch_walk_grenade', run: 'crouch_walk_grenade' },
  prone: { still: 'crawl_f_grenade', walk: 'crawl_f_grenade', run: 'crawl_f_grenade' },
  hang: HANG,
  ladder: LADDER,
}

/**
 * 手榴弾を構えている時。止まって立つ時は構える型そのもの。**動く・しゃがむ時は、上半身を構えの最後の形、
 * 下半身を手榴弾を持つ型にして混ぜた alacarte の型** (tools/compose、2026-12-31)。胸の向きは構えの型と同じにそろえてある
 */
const GRENADE_AIM: Table = {
  stand: { still: 'throw_windup', walk: 'throw_windup_walk', run: 'throw_windup_run' },
  crouch: { still: 'throw_windup_crouch', walk: 'throw_windup_crouch_walk', run: 'throw_windup_crouch_walk' },
  prone: { still: 'prone_throw_windup', walk: standIn('prone_throw_windup'), run: standIn('prone_throw_windup') },
  hang: HANG,
  ladder: LADDER,
}

/**
 * リロードの型。しゃがみは、上半身を reload のコマごと、下半身を rifle_crouch_relaxed で止めて混ぜた alacarte の型
 * (tools/compose、2026-12-31)。長さは reload と同じ
 */
const RELOAD: Record<Exclude<Stance, 'hang' | 'ladder'>, Entry> = { stand: 'reload', crouch: 'reload_crouch', prone: 'prone_reload' }

/**
 * 跳び越える・登る・手を離す・起き上がるの型 (どれも 1 回流して、終わったら domain の finish)。
 * 跳び越えるは vault、上へ乗り越えるは vault_up (mgo と同じ)。手を掛けるは hang_drop (縁から体を落として手を掛ける。
 * mgo が縁から降りる時に流す型)。登るは hang_climb (登り切ってしゃがむ)。
 * 手を離すは hang_release (alacarte だけの型、2026-12-30)。ぶら下がりから手を離して銃を持ち、膝で受けて着地し、銃を持って立つ。
 * グリップが尽きて手が離れた時も同じ型。
 * 下まで高い時の強着地 (dropHard) は hang_release_hard (alacarte だけの型、2026-12-30)。手を離して足が着いたら深くかがんで堪え、起き上がって立つ。
 * 落ちて死ぬ時 (dropFatal) は hang_release_fatal。着地して堪え、しゃがんで死ぬ型 (crouch_death) の始めの形で終わる — 終わると
 * domain がしゃがみで死んでいるにするので、そのまま crouch_death が流れて崩れる (2026-12-30 本人「しっかり着地した上で死んで欲しい」)。
 * 起き上がるは stand_front (仰向けから起きる。mgo の STAND_CLIP、2.4 秒)。
 * しゃがんで跳び越えてしゃがんで終わる時は vault_crouch・vault_up_crouch (始めと終わりをしゃがんで止まる形にそろえた alacarte の型)
 */
/**
 * 伏せ ⇔ しゃがみ (alacarte の型、2026-12-31)。M4 は伏せからしゃがむ Prone2Crouch、しゃがみから伏せるは同じ型を逆に並べた物。
 * 素手・手榴弾は体が同じ型で、腕だけ伏せの形 (crawl_f) からしゃがみの形へ移す。
 * 伏せから立つは prone_to_stand (Prone2Crouch の 20 コマ目から Crouch2Standing へ重ねて移した alacarte の型)。
 * しゃがみから立つは crouch_to_stand (しゃがんで待つ形から Crouch2Standing へ移した型)
 */
const PRONE_ACTS: Record<'gun' | 'throwable' | 'none', Record<'proneRise' | 'proneDown' | 'proneStand' | 'crouchStand' | 'standProne', string>> = {
  gun: { proneRise: 'prone_to_crouch', proneDown: 'crouch_to_prone', proneStand: 'prone_to_stand', crouchStand: 'crouch_to_stand', standProne: 'stand_to_prone' },
  throwable: { proneRise: 'prone_to_crouch_grenade', proneDown: 'crouch_to_prone_grenade', proneStand: 'prone_to_stand_grenade', crouchStand: 'crouch_to_stand_grenade', standProne: 'stand_to_prone_grenade' },
  none: { proneRise: 'prone_to_crouch_unarmed', proneDown: 'crouch_to_prone_unarmed', proneStand: 'prone_to_stand_unarmed', crouchStand: 'crouch_to_stand_unarmed', standProne: 'stand_to_prone_unarmed' },
}

const MOVE_ACTS = { vault: 'vault', vaultUp: 'vault_up', grab: 'hang_drop', climb: 'hang_climb', drop: 'hang_release', dropHard: 'hang_release_hard', dropFatal: 'hang_release_fatal', land: 'landing', landHard: 'hard_land', standUp: 'stand_front', ladderMount: 'ladder_mount', ladderMountDown: 'ladder_mount_down', ladderTop: 'ladder_top' } as const

/**
 * 倒れている時。**爆風で倒れる sweep を 1 回流して、最後のコマ (仰向け) で止める** (mgo と同じ)。
 * 倒れたまま構える型は無い — 構えても sweep のまま (代わりの印を出す)
 */
const DOWNED = 'sweep'

/**
 * 死んだ時の型 (1 回流して最後で止める)。姿勢ごと。倒れている所から死ぬと伏せの prone_death (うつ伏せ) になる —
 * 仰向けから死ぬ型は無い。ぶら下がったまま死ぬことは domain で起きない (落ちて伏せになる)。表を埋めるためだけの値
 */
/** 眠っている時の型 (麻酔でスタミナが 0)。素材の sleep をそのまま流す */
const ASLEEP = 'sleep'

const DEATH: Record<Stance, Entry> = { stand: 'death', crouch: 'crouch_death', prone: 'prone_death', hang: 'prone_death', ladder: 'prone_death' }


/** 投げる物を構えていない時は、素手の腕で右手だけ握った型 (GRENADE) */
const tableOf = (player: Player): Table => {
  const kind = player.kind
  if (kind === 'gun') return player.aiming ? M4_AIM : M4
  if (kind === 'throwable') return player.aiming ? GRENADE_AIM : GRENADE
  return UNARMED
}

/** 最中の動作の型 (1 回流して、終わったら domain の finish)。投げるは伏せなら伏せて投げる型 */
const actEntry = (player: Player): Entry | null => {
  const act = player.act
  if (act === null) return null
  if (act === 'roll') return ROLL(player)
  // 落ちている間の型はまだ無い (jump loop は使わない)。その姿勢の型のまま落ちる
  if (act === 'fall') return null
  if ((act === 'vault' || act === 'vaultUp') && player.stance === 'crouch' && player.actEnds === 'crouch') return `${MOVE_ACTS[act]}_crouch`
  if (act === 'throw') return { prone: 'prone_throw_release', crouch: 'throw_release_crouch' }[player.stance as string] ?? 'throw_release'
  if (act === 'reload') return player.stance === 'hang' || player.stance === 'ladder' ? null : RELOAD[player.stance]
  // 振りかぶる。しゃがみは上半身を throw_windup のコマごと、下半身をしゃがんで止めた型 (終わると throw_windup_crouch へ移る)
  if (act === 'windup') return { prone: 'prone_throw_windup', crouch: 'crouch_throw_windup' }[player.stance as string] ?? 'throw_windup'
  if (act === 'proneRise' || act === 'proneDown' || act === 'proneStand' || act === 'crouchStand' || act === 'standProne') return PRONE_ACTS[player.kind ?? 'none'][act]
  return MOVE_ACTS[act]
}

/** 倒れている・死んでいる時の型 (最中の動作より先に見ない。起き上がりは動作) */
const downEntry = (player: Player): Entry | null => {
  if (player.down === 'dead') return DEATH[player.stance]
  if (player.down === 'asleep') return ASLEEP
  if (player.down === 'downed' && player.act === null) return player.aiming ? standIn(DOWNED) : DOWNED
  return null
}

/** 止まっている時に止めて流す型と、止める所 */
// 振りかぶる型は、振りかぶる動作 (windup) の時だけ流す。構えて止まっている時は振りかぶり切った最後のコマで止める —
// しゃがみから立つ・歩いて止まる度に振りかぶり直さない (2027-01-02 本人「毎回閉まっちゃってる」)
/**
 * 一部だけ流す型。軽い着地 (landing、30fps) は足が着く 12 コマ目から、立ち姿に戻る 34 コマ目まで
 * (mgo の animation.ts LANDING_TOUCHDOWN・soldier.ts LANDING_TIME と同じ区間)。前は宙で脚を縮めている
 */
const SEGMENTS: Record<string, { from: number; to: number }> = { landing: { from: 11 / 30, to: 34 / 30 } }

const PAUSED_STILL: Record<string, 'start' | 'end'> = { crawl_f: 'start', crawl_f_grenade: 'start', hang_drop: 'end', ladder_climb: 'start', throw_windup: 'end', prone_throw_windup: 'end' }
/** 1 回流して最後のコマで止める型 (振りかぶり・倒れる・死ぬ) */
const ONCE = new Set(['throw_windup', 'prone_throw_windup', DOWNED, ASLEEP, 'death', 'crouch_death', 'prone_death'])
/**
 * M4 の持ち方。**ぶら下がり・倒れている・死んでいる時の持ち方は holds に無い** — 手に何も出さない。
 * 持ち方は Blender から書き出す (make holds)。コードで当てない
 */
const HOLDS: Partial<Record<Stance, 'standHold' | 'crouchHold' | 'proneHold'>> = { stand: 'standHold', crouch: 'crouchHold', prone: 'proneHold' }

export function poseOf(player: Player): Pose {
  const act = player.down === 'dead' ? null : actEntry(player)
  const entry = downEntry(player) ?? act ?? tableOf(player)[player.stance][player.gait]
  const clip = typeof entry === 'string' ? entry : entry.standIn
  const plain = player.down === 'none'
  const onLadder = player.stance === 'ladder'
  // 手を離して着地したら姿勢は立つ (domain の fell)。型 (hang_release・hang_release_hard) は途中から武器を持つので、
  // M4 も手榴弾も立ちの持ち方で出す。ぶら下がっている間はどちらも出さない (2027-01-01 本人「m4 と同じ風に」)
  const holdStance = player.stance
  const weaponShown = plain && !onLadder && holdStance !== 'hang'
  return {
    clip,
    missing: typeof entry !== 'string',
    // 這う型を止まっている時に流すなら 1 コマ目、ぶら下がって待つなら手を掛ける型の最後のコマで止める
    paused: act === null && plain && player.gait === 'still' ? (PAUSED_STILL[clip] ?? null) : null,
    onLedge: plain && player.act === 'grab',
    once: act !== null || ONCE.has(clip),
    act: player.down === 'dead' ? null : player.act,
    length: player.actLength,
    segment: act !== null ? (SEGMENTS[clip] ?? null) : null,
    startAt: null,
    // はしごの間 (掴む・登り切るも) は武器を見せない (2026-12-31 本人「m4 などの武器は非表示でいい」)。
    // 吹き飛ばされて倒れている間も見せない (2027-01-01 本人「吹き飛んでる時は武器は出さなくていい」)。ぶら下がり・死んでいる・眠っている時も出さない (持ち方が無いとは知らせない。2027-01-02 本人「もう toast いらない」)
    hold: player.kind === 'gun' && weaponShown ? (HOLDS[holdStance] ?? null) : null,
    grenade: player.kind === 'throwable' && weaponShown && player.act !== 'throw',
  }
}

/**
 * 撃った時の銃の跳ね。**体は動かさず、銃だけを肩の方へ引いて銃口を上げ、すぐ戻す。**
 * 型は替えない — 撃つ型 (fire) は AK の持ち方で、流すと M4 の持ち方が崩れる (mgo も同じ判断)。
 * 胸を反らす揺れは一度入れて「きもい」と言われた (2026-12-28 本人)。mgo も体は跳ねさせていない
 */
export interface Shot {
  /** 銃を引く長さ (m、銃の向きで) */
  readonly back: number
  /** 銃口を上げる角度 (rad) */
  readonly lift: number
  /** 戻るまでの目安 (秒、e 分の 1 になるまで) */
  readonly recover: number
}

/** 撃つのは構えている時だけ (domain の needs-aim) なので、跳ねは構えた時の 1 つ */
export const SHOT: Shot = { back: 0.025, lift: 0.03, recover: 0.06 }
