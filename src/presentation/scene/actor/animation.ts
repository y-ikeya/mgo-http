import * as THREE from 'three'
import { CQC_LAND_SECONDS } from '../../../domain/player/cqc'
import { isBone } from '../util/guards'
import { damp } from '../util/math'
import { rootMotionStore, type RootMotionTrack } from '../assets'
import { ROLL_TIME_SCALE } from '../../../domain/player/poseCurve'
import { STEP_BACK_DISTANCE, STEP_BACK_SECONDS } from '../../../domain/player/step'
import { PRONE_SPEED_SCALE } from '../../../domain/player/stance'
// 状態そのものは共有の層が持つ。ここが持つのはクリップとの対応だけ
import {
  CROUCH_WALK_TOP_SPEED,
  MOVE_DIRECTIONS,
  WALK_TOP_SPEED,
  emptyHanded,
  type Locomotion,
  type MoveDirection,
} from '../../../domain/player/locomotion'


/**
 * 構えている間、腰の捻れをどれだけ打ち消すか。1 で完全に正面を向く。
 *
 * Hips は骨格のルートなので、その回転は上半身ごと持っていく。移動クリップの腰は
 * idle 基準で最大 40° ほど傾いており (run_fwd 37.6° / strafe_right 31.1°)、
 * 上半身レイヤーが構えを保っていても銃口が照準の方向を向かなくなる。
 * 弾はカメラの照準線に沿って飛ぶので、見た目と弾道が食い違って見える。
 *
 * クリップ自体を書き換えず実行時に戻しているのは、構えていないときの
 * 走りや跳躍の躍動感を残すため。効かせるのは構えている間だけでよい。
 */
const AIM_HIP_SQUARE = 0.85

/**
 * 上半身クリップの座標系ズレの打ち消し量 (0..1)。
 *
 * relaxed_idle / relaxed_run は他のクリップと 31° 違う向きで作られている
 * (腰の向きが idle -40.2° に対して -9.1° / -5.7°)。1 でその差を完全に取り除く。
 */
const UPPER_TWIST_FIX = 1

/**
 * しゃがみのときに上半身を右へ旋回させる角度 (rad)。
 *
 * この骨格の構えは体が正面を向いたままなので、支える左手が体の中心より 15.2cm 左に出る。
 * 銃を前に構えているというより、左前へ斜めに渡している形になる。
 *
 * 直し方は腕ではなく体。少し半身になれば左手は自然と体の前へ来る。
 */
const CROUCH_TORSO_YAW = (12 * Math.PI) / 180

/** 立ちとしゃがみの間で旋回を移す速さ。姿勢の変化より遅れないように */
const CROUCH_TORSO_LAMBDA = 10

/**
 * 頭の**首に対するねじれ (骨の縦軸) と上下**のうち、首へ移す割合。
 *
 * 型の多くは頭を振る動きを頭の骨だけで作っていて、首に対して 40〜55° ねじれる
 * (cqc_hook 54.6°・stab 52.9°・run_r 44.1°・throw_windup 41.2°)。名無しは首と顎の付け根の
 * 皮膚が付いて来られず、顎がキャラから見て右へ歪んで見えた (本人 2026-11-15)。
 * 半分を首に持たせ、頭は同じだけ戻す — 顔の向きは型のまま
 */
const NECK_SHARE = 0.5
/** 構えの入り抜けで腰の補正が寄る速さ */
const AIM_HIP_LAMBDA = 10

/**
 * 状態と glTF 上のクリップ名の対応。
 * 移動系はクリップ名を状態名と揃えてあるので機械的に作れる。
 */
const LOWER_CLIPS: Record<Locomotion, string> = {
  idle: 'idle',
  // 歩き (本人作、tools/walk.json)。構えていない間だけなので、脱力の表と同じ型
  walk: 'walk',
  // しゃがみ歩きは**しゃがみ走りをゆっくり流す** (本人 2026-10-08、専用の型は要らない)
  crouch_walk: 'crouch_f',
  // 落下の受け身。着地 (jump_down) とは別のクリップ
  hard_land: 'hard_land',
  // 階段を上る。**下半身だけ** — 上は構えたまま上れる
  up_stair: 'up_stair',
  // 階段を下りる。上りとは別のクリップ
  down_stair: 'down_stair',
  crouch_idle: 'crouch_idle',
  // 梯子。全身の型なので上半身も同じクリップから取る
  climb: 'climb',
  climb_top: 'climb_top',
  // 上から梯子へ降りて掴む。**画面の中では climb_top を逆に流す** (playClimbMount)。この行は表を欠かさないため
  climb_mount: 'climb_top',
  sneak: 'sneak',
  sit: 'sit',
  salute: 'salute',
  crouch_salute: 'salute_crouch',
  // 接続が切れた人の姿。全身 1 枚の静止ポーズ
  away: 'away',
  // クレイモア。かがむ全身の型なので、上半身も同じクリップから取る
  claymore_windup: 'claymore_windup',
  claymore_place: 'claymore_place',
  // 爆風で倒れる / 起き上がる。倒れた姿勢のまま留まるので伏せ撃ちができる。
  // 起き上がりは仰向け用 (STAND_CLIP) を引く — sweep が仰向けで終わるため
  sweep: 'sweep',
  stand: 'stand_front',
  // CQC (domain/player/cqc.ts)。投げる / 空振り / 投げられる。どれも全身の型で、
  // 焼かれた移動を辿る (ROOT_MOTION_CLIPS)。投げられる型は仰向けで終わる (sweep と同じ)
  cqc_throw: 'cqc_throw',
  cqc_miss: 'cqc_miss',
  cqc_thrown: 'cqc_thrown',
  hit2back: 'hit2back',
  // 散弾で飛ばされて倒れる。爆風の sweep を 1.6 倍に焼いた写し (tools/retime_clip.js --as)
  shotgun_sweep: 'sweep_shotgun',
  // 構えた所から一歩下がる。下半身だけ (上は銃を下ろした脱力)。焼かれた移動を辿る (ROOT_MOTION_CLIPS)
  step_back: 'step_back',
  // しゃがんだまま一歩下がる。後ろへ跳んで膝を突く
  crouch_step_back: 'crouch_step_back',
  // ダンボールで敵にぶつかった型。全身なので上半身も同じクリップから取る
  bump: 'bump',
  /*
   * 伏せ。**止まっている姿も這う型から取る。**
   *
   * 素材が這う 1 本しかないので、止まっている姿は再生を止めて作る
   * (FROZEN_CLIPS)。専用のクリップが手に入ったら差し替えるだけで済む。
   */
  prone_idle: 'crawl_f',
  crawl_f: 'crawl_f',
  // 伏せたまま後ろへ。**前と対で 2 本だけ** (横は無い)
  crawl_b: 'crawl_b',
  // 伏せたまま倒された。立ちの型で倒れると、一度立ち上がってから崩れる
  prone_death: 'prone_death',
  // しゃがんだまま正面から倒された
  crouch_death: 'crouch_death',
  // 伏せへの出入り。全身の型なので上半身も同じクリップから取る
  prone_down: 'prone_down',
  prone_rise: 'prone_rise',
  prone_roll_down: 'prone_roll_down',
  // 眠っている人を叩く。全身の型なので上半身も同じクリップから取る
  pat: 'pat',
  // 猫に釘付け / 解けて戻る。同じ型を順に流して止め、戻りは逆に流す (domain/item/doll.ts)
  trapped: 'trapped',
  trapped_hold: 'treat_cat',
  trapped_out: 'trapped',
  // 刺突は全身動作。上半身だけ切り出すと腰の向きが下半身と食い違う。
  stab: 'stab',
  // しゃがんだまま刺す。**下半身はしゃがみのまま** — 立ちの刺突を流すと立ち上がる
  crouch_stab: 'crouch_idle',
  // 伏せたまま刺す。全身の型
  prone_stab: 'prone_stab',
  // 覗きながら傾く。1 本の型の左 (5 コマ目) と右 (13 コマ目) で止める (LEAN_POSE_AT)
  lean_left: 'lean',
  lean_right: 'lean',
  lean_crouch_left: 'lean_crouch',
  lean_crouch_right: 'lean_crouch',
  roll: 'roll',
  // 窓枠を跳び越える
  vault: 'vault',
  vault_up: 'vault_up',
  hang_drop: 'hang_drop',
  hang_climb: 'hang_climb',
  // 縁に手を掛けて待つ。落ちる型 (BracedHang) の最後の 1 枚で止める (LEAN_POSE_AT / FROZEN_CLIPS)
  hang: 'hang_drop',
  hang_left: 'hang_left',
  hang_right: 'hang_right',
  death: 'death',
  // 倒れる向き。**背後から撃たれたら前へ、正面からなら後ろへ**
  death_front: 'death_front',
  death_back: 'death_back',
  // 麻酔で眠っている。倒れているのとは別の姿。**起きるので死体ではない**
  sleep: 'sleep',
  jump_up: 'jump_up',
  jump_loop: 'jump_loop',
  // 軽い着地は Landing の**脚だけ** (本人 2026-10-21「着地部分の leg だけ参考に」)。上半身は走りの腕のまま
  jump_down: 'landing',
  ...(Object.fromEntries(
    MOVE_DIRECTIONS.flatMap((d) => [
      [`run_${d}`, `run_${d}`],
      [`crouch_${d}`, `crouch_${d}`],
    ]),
  ) as Record<`run_${MoveDirection}` | `crouch_${MoveDirection}`, string>),
}

/**
 * 上半身レイヤーの状態。
 *
 * `stance` は「構えているかどうかで決まる待機姿勢」で、実際にどのクリップを使うかは
 * 構えの有無と現在の移動状態から毎フレーム引き直す。fire / reload はそれを上書きする。
 */
type UpperState =
  | 'stance'
  | 'fire'
  | 'throw'
  | 'reload'
  | 'stab'
  | 'crouch_stab'
  | 'prone_stab'
  | 'lean_left'
  | 'lean_right'
  | 'lean_crouch_left'
  | 'lean_crouch_right'
  | 'roll'
  | 'hard_land'
  | 'vault'
  | 'vault_up'
  | 'hang_drop'
  // ぶら下がったまま横へ移る
  | 'hang_left'
  | 'hang_right'
  | 'hang_climb'
  // 伏せへの出入り
  | 'prone_down'
  | 'prone_rise'
  // 仰向けからうつ伏せへ、横へ半回転する
  | 'prone_roll_down'
  // 眠っている人を叩く (全身の型)
  | 'pat'
  // 猫に釘付け / 撫で続ける / 解けて戻る (全身の型)
  | 'trapped'
  | 'trapped_hold'
  | 'trapped_out'
  // ダンボールで敵にぶつかって、箱が落ちた
  | 'bump'
  | 'death'
  // 麻酔で眠っている。**倒れるのと同じで、全身の型を頭から流す**
  | 'sleep'
  | 'hit'
  | 'salute'
  | 'bolt'
  | 'sweep'
  | 'stand'
  // CQC で投げている / 空振り。投げられる側は 'sweep' (倒れる型が違うだけ、fallKey)
  | 'cqc_throw'
  | 'cqc_miss'
  // 接続が切れた人の姿
  | 'away'

/**
 * 構えていないときの上半身。移動状態ごとに使うクリップを変える。
 * しゃがみは上半身も専用。立ち姿勢の上半身を乗せると腰の高さが噛み合わない。
 *
 * **しゃがみは 1 本のクリップ (kneeAim) の両端を使う。**
 *
 * 始まりが銃を下ろした形、終わりが構え。以前は `crouch_idle` を脱力に当てて
 * いたが、あれ自体が既に構えた型で、脱力と構えで手が 5cm しか動かなかった
 * (立ちは 29cm 動く) — しゃがむと構えを解いても銃を下ろさなかった。
 */
const RELAXED_CLIPS: Partial<Record<Locomotion, string>> = {
  idle: 'relaxed_idle',
  // 一歩下がる間は銃を下ろす。型の上半身は拳の構え (ボクシング) なので使わず、立ちの脱力を乗せる
  step_back: 'relaxed_idle',
  crouch_step_back: 'knee_relaxed',
  // 歩きは長物を提げた型。上下とも同じクリップ (RELAXED_LOWER_STATES)
  walk: 'walk',
  // しゃがみ歩きはしゃがみ走りと同じ上半身
  crouch_walk: 'knee_relaxed',
  // 梯子は全身で 1 つの型。**構えていても同じ** — 両手が塞がっている
  climb: 'climb',
  climb_top: 'climb_top',
  crouch_idle: 'knee_relaxed',
  // 上半身も同じクリップから取る。全身で 1 つの型なので分けると腰で食い違う
  sneak: 'sneak',
  sit: 'sit',
  bump: 'bump',
  // 伏せは上半身も同じクリップから。**構えれば上だけ差し替わる** —
  // 伏せ撃ちは爆風で倒れている間と同じ仕組みに乗る
  prone_idle: 'crawl_f',
  crawl_f: 'crawl_f',
  crawl_b: 'crawl_b',
  prone_death: 'prone_death',
  crouch_death: 'crouch_death',
  prone_down: 'prone_down',
  prone_rise: 'prone_rise',
  prone_roll_down: 'prone_roll_down',
  pat: 'pat',
  trapped: 'trapped',
  trapped_hold: 'treat_cat',
  trapped_out: 'trapped',
  // 傾きは上半身も同じ止め絵。構えていても差し替えない (resolveUpperKey)
  lean_left: 'lean',
  lean_right: 'lean',
  lean_crouch_left: 'lean_crouch',
  lean_crouch_right: 'lean_crouch',
  salute: 'salute',
  crouch_salute: 'salute_crouch',
  away: 'away',
  claymore_windup: 'claymore_windup',
  claymore_place: 'claymore_place',
  jump_up: 'relaxed_run',
  jump_loop: 'relaxed_run',
  // 着地は止まって膝を曲げる間 (soldier の landingTimer で動けない)。**腕は振らない** — 走りの型のままだと、
  // 走るボタンを押し続けた着地で足が止まっているのに手だけ振っていた (2026-10-22 本人)
  jump_down: 'relaxed_idle',
  /*
   * 階段。**上半身は走りと同じ。**
   *
   * 階段のクリップ自体は素手で上る動きで、腕が空で振れている (実測: 両手の間
   * 0.38m / 手の高さ 0.07m。銃を持つ relaxed_run は 0.32m / 0.21m)。
   *
   * **ここに無いと構えの型で代用される** (resolveUpperKey の最後)。抜けていた
   * ので、坂を上り切る継ぎ目の段差を踏むたびに勝手に銃を構えていた。
   */
  up_stair: 'relaxed_run',
  down_stair: 'relaxed_run',
  /*
   * 落下の受け身。**全身で 1 つの型**なので上半身も同じクリップから取る。
   *
   * ここに無いと構えの型 (aim) が出る。上半身の状態が hard_land の間は専用の
   * 型が流れるが、**状態が先に終わって姿勢だけ残る**と素通りして、坂を下りて
   * 着地した一瞬だけ銃を構えて見えた。
   */
  hard_land: 'hard_land',
  vault: 'vault',
  vault_up: 'vault_up',
  hang_drop: 'hang_drop',
  hang_climb: 'hang_climb',
  hang: 'hang_drop',
  hang_left: 'hang_left',
  hang_right: 'hang_right',
  ...(Object.fromEntries(
    MOVE_DIRECTIONS.flatMap((d) => [
      [`run_${d}`, 'relaxed_run'],
      [`crouch_${d}`, 'knee_relaxed'],
    ]),
  ) as Record<string, string>),
}

/**
 * 構え中の上半身も、しゃがみでは専用クリップを使う。
 * 立ちの構えは腰が高い前提で背骨が付いているので、しゃがんだ腰に乗せると破綻する。
 */
/**
 * 姿勢だけを取り出したクリップ。**流さず頭で止める。**
 *
 * kneeAim の両端を 3 標本ずつ切り出したもの。3 標本でも中身は動いていて
 * (首が 1 コマ 2°)、0.067 秒で回すと 15Hz の震えになる。実測で手が 1 コマ
 * 6.8mm 動いていた (立ちは 0.12mm)。
 */
// P90 のしゃがみも Blender の 1 姿勢から書き出した 2〜4 コマ。下半身にも流すので体ごと震えた (本人 2026-11-15)
const POSE_ONLY_CLIPS = new Set([
  'knee_relaxed', 'knee_ready',
  'smg_crouch_relaxed', 'smg_crouch_aim', 'smg_prone_relaxed', 'smg_prone_aim',
  'sniper_relaxed_idle', 'sniper_aim', 'sniper_crouch_relaxed', 'sniper_crouch_aim', 'sniper_prone_relaxed', 'sniper_prone_aim',
  'pistol_crouch_relaxed', 'handgun_crouch_aim', 'handgun_relaxed_idle', 'handgun_aim', 'handgun_prone_relaxed', 'handgun_prone_aim',
  'rifle_relaxed_idle', 'rifle_aim', 'rifle_crouch_relaxed', 'rifle_crouch_aim', 'rifle_prone_relaxed', 'rifle_prone_aim',
])

const CROUCH_LOCOMOTIONS = new Set<Locomotion>([
  'crouch_idle',
  'crouch_walk',
  'lean_crouch_left',
  'lean_crouch_right',
  ...MOVE_DIRECTIONS.map((d) => `crouch_${d}` as Locomotion),
])

/**
 * 伏せている間の状態。**上半身に立ち姿のクリップを載せない。**
 *
 * 腰が水平なので、立ち姿を前提に作られた上半身を載せると背骨の補正が
 * 効きすぎて暴れる。出入りの繋ぎ (prone_down / prone_rise) は全身の型として
 * 最後まで流れるので、ここには含めない。
 */
const PRONE_LOCOMOTIONS = new Set<Locomotion>(['prone_idle', 'crawl_f', 'crawl_b', 'prone_stab'])

/** 落下ループの再生速度の上限。これ以上速くすると脚が忙しなく見える */
const JUMP_LOOP_MAX_SPEED = 3

/**
 * ルートモーションをそのまま位置に使うクリップ。
 *
 * 通常の移動はコード側が権威で、クリップの移動は取り除いている (足が滑らないよう
 * 再生速度のほうを合わせる)。ローリングのように加減速がある動作は、平均速度で
 * 動かすと着地して止まっているのに前へ滑る。クリップの動きをそのまま使う。
 */
/**
 * クリップに焼かれた移動をそのまま辿る型。
 *
 * **着地は入れない。** 転がる型だった頃は 3m 進む必要があったが、いまの
 * 着地 (hard_land) は膝を突いて堪える動きで、その場から動かない。
 */
const ROOT_MOTION_CLIPS = new Set([
  // 梯子を登り切る。**位置は soldier が腰の曲線 (riseProgress / forwardProgress) で運ぶ**
  'climb_top',
  'roll',
  'prone_roll_down',
  'vault',
  'vault_up',
  'hang_drop',
  'hang_climb',
  // CQC。投げる側は 0.7m 踏み込み、投げられる側は 0.7m 後ろへ倒れる
  'cqc_throw',
  'cqc_miss',
  'cqc_thrown',
  // CQC の出だしのフック。踏み込んで戻る (投げに移るまでと、空振りの全部)
  'cqc_hook',
  // 構えた所から一歩下がる。距離は立ちもしゃがみも 0.7m に合わせる (playStepBack)
  'step_back',
  'crouch_step_back',
])
/**
 * 焼かれた移動を**この割合まで止めておく**型。止めた分は残りで取り返す (総距離は同じ)。
 *
 * 跳び越えの型は頭から前へ進む。枠の手前で押した瞬間から体が進むので、手を突く
 * 頃には枠を通り過ぎていて、**何も無い所に手を突いて**いた。手が枠に着くまで
 * (前半) は体を進めず、着いてから残りの距離を進む。
 */
const ROOT_MOTION_HOLD: Partial<Record<Locomotion, { until: number; keep: number }>> = {
  // until: 型のこの割合まで抑える / keep: その間も焼かれた移動のこれだけは進む。
  // 0 にすると支点の手が (体が進まないぶん) 後ろへ下がって見える。少し進ませて手を止める
  vault: { until: 0.45, keep: 0.3 },
}
/**
 * 腰の**上下**も潰す型。
 *
 * 一段上へ乗る型 (vault_up) は 0.9m の段に合わせて焼かれているが、乗る物の高さは
 * 0.45〜1.2m で物ごとに違う。型の上下をそのまま出すと、終わりで位置を段の高さへ
 * 合わせた瞬間に差のぶん跳ねる。上下は型から抜き、位置のほうを型の上がり方
 * (vaultRise) に沿ってコードで上げる。
 */
// ぶら下がって横へ移る型 (hang_left / right) も。腰の高さを型のまま持っていると、待つ型 (hang_drop、
// 上下を潰してある) との差のぶん体が上へずれた (2026-10-21 本人「左右移動する時に上がっちゃってる」)
const VERTICAL_STRIP_CLIPS = new Set(['vault_up', 'hang_drop', 'hang_climb', 'climb_top', 'hang_left', 'hang_right'])
/**
 * 上下を抜く型のうち、**位置を足の上がり方で上げ、膝の曲げ伸ばしは型に残す**型。
 *
 * 一段上へ乗る型は、足が前半 (尺の 45%) で段の上に着き、膝を曲げたまま乗ってから伸びる
 * (腰は足の 0.5m 上 → 0.84m 上)。腰の曲線で位置を上げていたので、足が段の上に着くのは
 * 型の終わりで、膝を伸ばす間に体ごと持ち上がって見えた (2026-10-23 本人「登った時は膝が
 * 曲がっていて、最後に伸ばす時に重心を上に上げるものでは」)。
 *
 * 読み込みの時に型を骨に流して足の高さを測り (measureFootRise)、位置は足の曲線
 * (footRise) で上げる。腰は「足からの高さ」を型のまま残し、終わりで立ちの高さに揃える
 */
const FOOT_RISE_CLIPS = new Set(['vault_up'])
/** 足の高さを測る骨。一番低い物を足の高さとする (踵が上がっても爪先が着いている) */
const FOOT_BONES = ['LeftFoot', 'LeftToeBase', 'RightFoot', 'RightToeBase'] as const
/**
 * 型ごとの測った結果。型は全員で共有しているので控えも共有 (rootMotionStore と同じ)。
 * 1 人目が腰を潰す前に測る — 潰した後では足の高さが狂う
 */
const footRiseStore = new WeakMap<THREE.AnimationClip, FootRise>()
interface FootRise {
  /** 腰のトラックと同じ時刻 */
  times: Float32Array
  /** 足の上がり (0 = 頭、1 = 終わり)。一度上がった足は下がらない (跳ぶ途中で上下しない) */
  rise: Float32Array
  /** 腰のトラックの上下 (Z) に足す量 (トラックの単位)。終わりで 0 = 立ちの高さ */
  hipZ: Float32Array
}
/**
 * 倒れる型の**前後の移動を絵として残す**型 (deathSlide)。
 *
 * 型は倒れながら下がる (後ろへ倒れる型で 1.0m、前へ倒れる型で 2.3m)。位置はコードが
 * 持つので他の型と同じく腰からは抜くが、抜いたままだと**足が前へ滑って**その場に
 * 崩れる (本人 2026-10-14)。抜いた分を模型ごとずらして戻す。位置 (判定の所) は
 * 動かさない — 倒れた後は判定に使わない。壁の手前で止めるのは体の側 (DeathSlide)
 */
export const DEATH_SLIDE_CLIPS = new Set(['death', 'death_front', 'death_back', 'crouch_death'])
/**
 * 下がりを型のこの倍だけ出す。**前へ倒れる型は大げさ** — 型のままだと背後から撃たれて
 * 2.3m 前へ飛んだ (本人 2026-10-14「前に飛びすぎ」)。後ろへ倒れる型 (1m) と同じくらいに抑える
 */
const DEATH_SLIDE_SCALE: Partial<Record<string, number>> = { death_front: 0.35, death: 0.5 }
/**
 * 上下を抜く型のうち、**終わりの腰の高さを別の型に合わせる物。**
 *
 * 登る型 (hang_climb) の終わりはしゃがみ。腰を立ちの高さ (0.97m) に固定したままだと
 * 登り切った所で腰が縁の 0.97m 上に来て、そこから しゃがみの型 (腰 0.46m) へ移る時に
 * 0.5m 沈んで見えた。先頭は立ちの高さ、終わりは指定の型の腰の高さになるよう、
 * 型の腰の上下を先頭からの差に倍率を掛けて残す (verticalResidual)。
 */
const VERTICAL_END_POSE: Record<string, string> = { hang_climb: LOWER_CLIPS.crouch_idle }
/**
 * 腰の**横**移動を残す型。
 *
 * 傾き (lean) は足を着けたまま腰を横へ出す動きで、その横移動が姿勢そのもの。
 * 他の型と同じに潰すと脚だけ曲がって腰が動かない。模型ごと横へずらして
 * 補っていたら、**足も一緒に滑って**見えた。前後は他と同じく潰す。
 */
const SIDEWAYS_CLIPS = new Set(['lean', 'lean_crouch'])

/**
 * 全身で転がる型が、クリップに焼かれた移動をどれだけ辿るか。
 *
 * 再生速度とは別に持つ必要がある。速く回せばそのぶん短い時間で終わるが、
 * クリップに焼かれた移動量は変わらないので距離は同じになる。
 * 「速くて短い」を作るには、移動そのものを削るしかない。
 *
 * --- 受け身にも要る ---
 * 長らく roll だけだった。**受け身はその場で回っていた** — 焼かれた移動を
 * 誰も読まないので、腰が 179 度振れるだけで 1 ミリも進まない。高い所から
 * 落ちた人がその場でくるりと回る、という絵になっていた。
 *
 * 受け身は 1.0 = **クリップに焼かれた通り**で 3.1m。倍率を掛けないので
 * 足が滑らない (回避ローリングは 0.8 なので 2 割ぶん滑っている)。
 * 落ちた勢いが前へ流れて消える、という絵がそのまま出る。
 *
 * --- 伏せたまま横へ転がるのも同じ ---
 * 半回転で**横へ 0.56m** 焼き込まれている。倍率を掛けないのは受け身と同じ
 * 理由で、寝た体が地面を擦って進む型なので、少しでも滑ると気づく。
 *
 * 一段上へ乗る型 (vault_up) は乗るたびに倍率が変わる (playVault の reach)
 */
const ROOT_DISTANCE_SCALE: Record<string, number> = { roll: 0.8 }
/**
 * ローリングの**操作ロック**を解く時点 (クリップ尺に対する割合)。
 *
 * ロック = 撃てず、向きも変えられない時間。ポインタロック (infra/input) とは
 * 別物で、こちらは動きが操作を受け付けない、という意味。
 *
 * 最後まで再生し切ってから移動へ戻すと、clampWhenFinished で最終ポーズに
 * 固まった状態からブレンドが始まるので、一拍止まって見える。
 * 立ち上がりに入った時点で移動側へ渡し、ローリングの尾を残したまま
 * クロスフェードさせると繋ぎが滑らかになる。
 */
/**
 * 胸の揺れ。**骨がある体にだけ効く** (Mixamo の 65 本には無い)。
 *
 * --- なぜ骨で持つか ---
 * 頂点を直に揺らすと、揺れる範囲を材質ごとに持つことになる。骨なら
 * **重みが範囲を持っている**ので、どこがどれだけ動くかは体を作った側が決める。
 *
 * --- 何で駆動するか ---
 * **付け根 (Spine2) の加速度**。速度ではなく加速度で見るのは、等速で走って
 * いる間は揺れず、**踏み出しと着地で揺れる**のが本当だから。上下に揺すられた
 * 分だけ遅れて付いてくる、というばねにする。
 */
const BUST_STIFF = 110
/**
 * 瞬き。**形は体の側 (シェイプキー `Blink`) にあり、ここは効き具合を動かすだけ。**
 *
 * 名無しの頭 (tools/raw/bald_woman.blend の head) に本人が閉じた目の形を作った
 * (2026-11-14 本人「瞬きさせたい」)。形を持たない体では何もしない。
 * 人の瞬きは 2〜6 秒に 1 回、閉じて開くまで 0.2 秒ほど。間隔は毎回ばらつかせる —
 * 揃えると、並んだ兵士が一斉に瞬いて作り物に見える
 */
/**
 * 仰向けに倒れている姿勢 (爆風・散弾・CQC で投げられた・体当たり)。型は仰向けで終わって留まる。
 *
 * **ここで眠らされたら・殺されたら、その姿のまま。** 眠り・死ぬ型は立ち姿から崩れるので、
 * 流すと倒れていた体が一度立ってから崩れる (2026-11-14 本人「仰向けのまま眠る… そのまま death」)
 */
export const SUPINE_LOCOMOTIONS: ReadonlySet<Locomotion> = new Set<Locomotion>(['sweep', 'shotgun_sweep', 'cqc_thrown', 'hit2back'])

const BLINK_MORPH = 'Blink'
const BLINK_GAP_MIN = 2
const BLINK_GAP_MAX = 6
/** 閉じる・閉じたまま・開く (秒)。閉じる方が速い */
const BLINK_CLOSE = 0.07
const BLINK_HOLD = 0.04
const BLINK_OPEN = 0.12
/**
 * 眠らされている間は目を閉じたまま (2026-11-14 本人「stunされた時は…」)。
 * 閉じるのはゆっくり — 眠りの型は立ったままふらついてから崩れるので、眠気で落ちていく速さ。
 * 起きたら瞬きと同じ速さで開ける
 */
const SLEEP_SHUT = 0.6
const SLEEP_WAKE = 0.15

/**
 * 減衰。大きいほど早く収まる。11 → 5.5 (2026-11-16 本人「揺れがおさまるのを長く」、大きくはしない)。
 * 名無しを走って止めて、0.01 rad を超えて揺れている間が 0.67 → 1.17 秒。下げた分だけ振れも大きく
 * なるので、BUST_GAIN を下げて走っている間の振れを前と同じ (0.09 rad) にそろえた
 */
const BUST_DAMP = 5.5
/** 加速度 (m/s^2) を角度 (rad) へ。**振れ幅はここで決まる** (2026-11-11 本人「揺れ幅1.7倍でいいよ」で 0.0055 から 1.7 倍、11-12 に左右の加速度の取り違えを直したら振れが 6 割に減ったので「揺れを大きくして」で 0.035、11-16 に減衰を半分にした分を戻して 0.024) */
const BUST_GAIN = 0.024
/** 振れ幅の上限 (rad)。これを超えると体を突き抜ける (1.7 倍にした時に 0.30 → 0.38、11-12 に「揺れを大きくして」で 0.5) */
const BUST_MAX = 0.5
/**
 * お尻の揺れ (Butt_L/R、親は Hips)。胸と同じばねで、付け根 (Hips) の加速度で揺らす (2026-11-19 本人
 * 「butt をたしてみて」)。振れは胸の 2/3 (本人「むねの 2/3 でいい」)
 */
const BUTT_STIFF = BUST_STIFF
const BUTT_DAMP = BUST_DAMP
const BUTT_GAIN = (BUST_GAIN * 2) / 3
const BUTT_MAX = (BUST_MAX * 2) / 3

/**
 * **撃った反動で胸・お尻を揺らす** (2026-11-21 本人「銃を打った時に bust や butt は揺れないの？」
 * 「反動みたいなのを入れて」)。1 発ごとに揺れのばねへ上下の速さ (rad/s) を足すだけで、骨は押さない —
 * 狙い・当たり判定・型には触らない。重い銃ほど強く、連射は 1 発ずつ小さく積み重なる。
 * 値は胸の速さ。お尻は振れ幅の上限の比 (BUTT_MAX / BUST_MAX) で小さくなる
 */
// 1 発の胸の振れの山: 狙撃銃 約 15°・AK 約 9°・P90 約 5° (名無し・Freya で測った)。
// 最初は 0.7 / 0.4 / 0.25 で、山が 2.5° / 1.4° / 0.9° しかなく見えなかった (本人「全然揺れてない」)
const RECOIL_SWAY: Readonly<Record<string, number>> = {
  sniper: 4.2,
  mosin: 4.2,
  shotgun: 4.2,
  rifle: 2.6,
  m4: 2.3,
  smg: 1.4,
  m9: 1.7,
  m1911: 2.0,
}

/**
 * 腰の紐 (名無しの Bow1〜8、背骨 Spine から垂れた 2 本の鎖)。**垂れた布なので胸とは振り方が違う。**
 * (2026-11-16 本人「bow については揺れるようにして」「キャラが回ると bow が後からついてくる」)
 *
 * 付け根の**速さ**の逆へなびく (風を受けて後ろへ流れる)。速さを測るのは骨ごとの付け根 —
 * 紐は体の中心から 11〜22cm 外に付いているので、**その場で回っても付け根は横へ動き**、
 * 回った後から紐がついてくる。加速度も少し足す (踏み出し・止まりで跳ねる)。
 * 子の骨は親の振れを受け継ぐので、先ほど大きく振れる
 */
const BOW_STIFF = 30
/** 減衰。胸 (5.5) より小さめ — 布は収まるまで長く揺れる */
const BOW_DAMP = 4
/** 付け根の速さ (m/s) を角度 (rad) へ。走って (4.5m/s) 0.4 rad */
const BOW_DRAG = 0.09
/**
 * 体が回った分の付け根の速さ (体の中心からの横の速さ、m/s) へ**さらに**掛ける。回った後から
 * ついてくるのを見せる (速さだけでは 6 rad/s で回って先が 5〜9cm しか遅れなかった)。0.25 では
 * 太ももへ強く振り込んで弾けたので 0.15
 */
const BOW_SPIN = 0.15
/**
 * これより速い付け根の動き (m/s)・体の回り (rad/s) は**瞬間移動**として捨てる。生き返り・位置の
 * 補正で体が飛んだ 1 コマに、紐が真横まで跳ねないように
 */
const BOW_TELEPORT_SPEED = 15
const BOW_TELEPORT_SPIN = 40
/**
 * 太もも。**紐が刺さらないように外へ押し出す** (2026-11-16 本人「太ももとかを貫通する」)。
 * 腿の付け根 (UpLeg) から膝 (Leg) への細っていく円柱。名無しの体で骨の線から表面までを測った
 * (付け根側の 6 割で 11〜13.5cm、膝の近くで 6cm)。服の前垂れ (16cm) までは避けない —
 * 紐が大きく外へ逃げて不自然になる
 */
const BOW_THIGH_RADIUS_HIP = 0.125
const BOW_THIGH_RADIUS_KNEE = 0.07
/** 紐の太さぶんの余白 (m) */
const BOW_THIGH_MARGIN = 0.01
/**
 * 太ももに触れている間の、ばねへの伝え方。押し出しは描く骨だけで、ばねの位置は書き換えない
 * (書き換えると震えた)。代わりに**前のコマで食い込んだ分だけ、ばねの狙いを外へずらし**、減衰を
 * 足す (布が擦れて勢いが落ちる)。ばねが太ももの奥まで入り込むと、押し出しが毎コマ大きく、
 * 向きも変わって**ピンボールのように弾けた** (2026-11-16 本人「そんな荒ぶらないで欲しい」)
 */
const BOW_CONTACT_PUSH = 1
const BOW_CONTACT_DAMP = 25
/** 付け根の加速度 (m/s^2) を角度 (rad) へ */
const BOW_GAIN = 0.01
/** 振れ幅の上限 (rad) */
const BOW_MAX = 0.6

/**
 * 髪の鎖 (Freya の Hair_FL1〜4 など、頭から垂れた 5 本の鎖、2026-11-19 本人「髪については rig いれて別で動かした方がいい」)。
 * 腰の紐と同じ振り方 (付け根の速さの逆へなびく) で、**紐より硬く小さく**振る — 髪は布より軽く戻りが早く、
 * 大きく振ると肩と胸を突き抜ける
 */
const HAIR_STIFF = 45
const HAIR_DAMP = 6
const HAIR_DRAG = 0.05
const HAIR_GAIN = 0.006
const HAIR_MAX = 0.3
/** 頭が回った分のうち、髪の根を胸に残す割合 (0 = 頭について回る、1 = 胸のまま) */
const HAIR_STAY = 0.75

const ROLL_EXIT_PHASE = 0.78

/**
 * 手が空のとき、転がりの型から腕を引き上げる位置 (尺に対する割合)。
 *
 * あの型は**折り返しで銃を構える形に入る** — 実測で 0.54 あたりから手が顔の
 * 横へ上がる。銃があれば戻ってくる銃と噛み合うが、投げ物を持っていると空の手で
 * 構える絵になる。構えに入る手前で腕だけ渡す。下半身は最後まで転がる。
 */
const ROLL_EMPTY_ARMS_PHASE = 0.5

/**
 * 転がりの終わり際、**操作が返る何秒前から銃を戻すか。**
 *
 * ロックが解けた瞬間に出すと、撃てるようになったのと同時に銃が現れる。
 * 手にする所が見えないので、**押した時にはもう構えている**という手応えに
 * ならない。先に戻して、構え直す動きを挟ませる。
 *
 * 銃が見えているのに撃てない間ができるが、そちらのほうが軽い —
 * 見えてから撃てるまでの遅れは、見えないまま撃つより読める。
 */
const ROLL_WEAPON_LEAD = 0.2

/** 一度だけ流す下半身の状態。始めるときに reset して play する */
const ONE_SHOT_LOWER = new Set<Locomotion>([
  'stab',
  'prone_stab',
  'roll',
  'vault',
  'vault_up',
  'hang_drop',
  'hang_climb',
  // ぶら下がったまま横へ移る。1 回ずつ
  'hang_left',
  'hang_right',
  /*
   * 落下の受け身。**ここに無くて、下半身だけループしていた。**
   *
   * 尺 (1.67 秒) とロック (HARD_LAND_TIME) がほぼ同時なので、絵の上では
   * 気づけない。焼かれた移動を辿るようにした途端に出た — クリップが頭へ
   * 戻ると根元の位置も頭へ戻るので、**1 フレームで 3m 引き戻される**。
   * 「進んでから着地点へ滑って戻る」という形で、しかも競り合いなので毎回は出ない。
   */
  'hard_land',
  // ダンボールが落ちた反応。留めないと 1.47 秒ごとに驚き直す
  'bump',
  // 梯子を登り切る型。**一度きり** — 終わりで屋上に立ったまま留める
  'climb_top',
  // 伏せへの出入り。留めないと、伏せた瞬間にまた膝立ちから伏せ直す
  'prone_down',
  'prone_rise',
  'prone_roll_down',
  // 叩く型。流し直すと押していないのに叩き続ける
  'pat',
  // 猫に釘付け。手を伸ばした姿で止める (流し直すとしゃがみ込み直す)。戻りも 1 度きり
  'trapped',
  'trapped_out',
  // 倒れる / 起き上がる。留めておかないと、倒れた姿勢を保てず
  // 3 秒ごとに勝手に倒れ直す (伏せ撃ちの足場が消える)
  'sweep',
  'stand',
  'cqc_throw',
  'cqc_miss',
  // 一歩下がる。流し直すと下がり続ける
  'step_back',
  'crouch_step_back',
  // 投げられて倒れた姿のまま留める (sweep と同じ)
  'cqc_thrown',
  // ローリングで倒れた姿のまま留める (sweep と同じ)
  'hit2back',
  // 散弾で倒れた姿のまま留める (sweep と同じ)
  'shotgun_sweep',
  'jump_up',
  'jump_down',
  'death',
  'death_front',
  'death_back',
  // 伏せ / しゃがみのまま倒れる。**ここに無いと下半身だけ流れ直して倒れ直す**
  'prone_death',
  'crouch_death',
  // 眠り。**最後の姿勢で止める** — 流し直すと眠っている間ずっと倒れ直す
  'sleep',
  'salute',
  'crouch_salute',
  // クレイモアを置く型。**構えは最後のフレームで止める** —
  // 一度だけにしないと 1.77 秒で頭から流れ直して、かがむ動作を繰り返す
  'claymore_windup',
  'claymore_place',
  // 切れた人の姿。1 枚の静止ポーズなので、流したところで留める
  'away',
])

/** 上半身レイヤーの action を引くキー。移動状態ごとに別 action を持つため文字列にする */
const AIM_KEY = 'aim'
const CROUCH_AIM_KEY = 'crouch_aim'
const FIRE_KEY = 'fire'
/**
 * 拳銃の型。
 *
 * 銃ごとに構えが要る。ライフルの構えで拳銃を持つと両手で握ることになり、
 * 手の位置も銃の長さも合わない。狙撃銃はまだ専用の構えが無く、
 * ライフルのものを流用している (左手が合わない、として残っている問題)。
 */
const PISTOL_AIM_KEY = 'pistol_aim'
const PISTOL_CROUCH_AIM_KEY = 'pistol_crouch_aim'
const PISTOL_FIRE_KEY = 'pistol_fire'
/** 拳銃のリロード。弾倉を抜いて差し込む片手の型 */
const PISTOL_RELOAD_KEY = 'pistol_reload'

/**
 * 拳銃のリロードの再生速度。
 *
 * クリップは 3.73 秒。等速だと長物より遅くなって、副武器として持つ意味が薄れる。
 * 1.7 倍 = 約 2.2 秒。
 *
 * 音 (1.18 秒) より長い。音が先に終わるが、そこは合わせない —
 * 速めると動きが破綻するほうが目立つ。
 */
const PISTOL_RELOAD_RATE = 1.7
/**
 * 拳銃を構えていないときの姿勢。ホルスターに納めた手ぶらの型。
 *
 * 移動中も要る。止まっているときだけ差し替えると、走った瞬間に
 * 長物を提げた型に落ちて、**拳銃を選んだのに突撃銃を構えて見える**。
 */
const PISTOL_RELAXED: Partial<Record<Locomotion, string>> = {
  idle: 'pistol_relaxed',
  step_back: 'pistol_relaxed',
  crouch_step_back: 'pistol_relaxed',
  // 手ぶらの歩き (拳銃は納めている、ナイフ・投げ物も同じ表)
  walk: 'walk_unarmed',
  // しゃがみ歩きはしゃがみ走りと同じ手ぶらの型
  crouch_walk: 'crouch_unarmed',
  crouch_idle: 'pistol_relaxed',
  sneak: 'crouch_unarmed',
  /*
   * 階段と跳躍は走りと同じ手ぶら。
   *
   * **ここに無いと小銃の型へ落ちる。** 抜けていたので、クレイモアを持って坂を
   * 下りると一瞬 down_stair に入り、その間だけ**小銃を両手で提げた姿**になって
   * いた (relaxed_run はライフルを持つ型)。
   */
  up_stair: 'run_unarmed',
  down_stair: 'run_unarmed',
  jump_up: 'run_unarmed',
  jump_loop: 'run_unarmed',
  // 着地は止まっているので腕を振らない (RELAXED_CLIPS の jump_down と同じ)
  jump_down: 'pistol_relaxed',
  /*
   * 転がりの尻尾。**あの型は銃を構える形で終わる。**
   *
   * ここに無いと「移動状態と同じクリップ」で埋められた転がりの型へ落ちて、
   * 手に何も無いのに構える絵が残る。腕を下ろした姿勢へ渡す。
   * ロックが解けるまでは転がりの型のままで、ここへは来ない。
   */
  roll: 'pistol_relaxed',
  vault: 'pistol_relaxed',
  vault_up: 'pistol_relaxed',
  hang_drop: 'pistol_relaxed',
  hang_climb: 'pistol_relaxed',
  hang: 'hang_drop',
  ...(Object.fromEntries(
    MOVE_DIRECTIONS.flatMap((d) => [
      // 手ぶらの走り。拳銃は納めているので、腕を振って走るのが正しい
      // (pistol_run は拳銃を持ったまま走る型なので、納めている間は合わない)
      [`run_${d}`, 'run_unarmed'],
      // しゃがみ移動も手ぶら。拳銃を持ったまま歩く型 (pistol_walk) は
      // 納めている間は合わない
      [`crouch_${d}`, 'crouch_unarmed'],
    ]),
  ) as Record<string, string>),
}

const pistolKey = (state: Locomotion) => `pistol_relaxed:${state}`
/**
 * **銃ごとの、構えていない時の上半身の型。** 無い銃・無い姿勢は共通の型 (RELAXED_CLIPS) を流す。
 *
 * 長物を全部同じ型で提げていた。銃の形も重さも違うので持ち方が 1 つなのは無理がある
 * (2026-11-14 本人「本来は武器ごとにないといけない」)。P90 は胸の前に斜めに抱える
 * (本人が Blender で組んだ持ち方。腕と手の骨だけ固定し、背骨・頭は relaxed_idle の呼吸のまま)。
 * 銃は右手に付けたまま型で腕を動かす — 銃の位置は付け方 (weapon.ts) ではなく型が決める
 */
const WEAPON_RELAXED: Readonly<Record<string, Partial<Record<Locomotion, string>>>> = {
  // しゃがんで動く (深く倒した crouch_f) は P90 専用のしゃがみ走り。立って走る型から作った (本人 2026-11-16)
  smg: { ...ownRelaxed('smg_relaxed_idle', 'smg_crouch_relaxed', 'smg_prone_relaxed'), ...crouchRun('smg_crouch_run') },
  /*
   * 狙撃銃 (本人 2026-11-16)。しゃがみ走りは**体は P90 のしゃがみ走り**、腕は狙撃銃のしゃがみ止まりの形
   * (tools/compose_clip.js)。共通のしゃがみ走りのままで、P90 と動きが違った (2026-11-20 本人「snipe を
   * もったまま chrouch run する motion が p90 と違うよね？」)。拳銃 (pistol_crouch_run) と同じ作り
   */
  sniper: { ...ownRelaxed('sniper_relaxed_idle', 'sniper_crouch_relaxed', 'sniper_prone_relaxed'), ...crouchRun('sniper_crouch_run') },
  /*
   * AK (本人 2026-11-20)。weapon_poses.blend の Freya の見本 (preview_ak_*) から入れた。止まっている間 (立ち・しゃがみ・伏せ) と
   * 構え。しゃがみ走り (rifle_crouch_run) は狙撃銃と同じく、体は P90 のしゃがみ走り・腕は AK のしゃがみ止まり
   * (tools/compose_clip.js)。立って歩く・走る間は共通の型のまま
   */
  rifle: { idle: 'rifle_relaxed_idle', crouch_idle: 'rifle_crouch_relaxed', prone_idle: 'rifle_prone_relaxed', ...crouchRun('rifle_crouch_run') },
  // M4 も体は AK と同じ型 (本人 2026-11-20「ak も m4 も両方やってね」)。持ち方だけ M4 の見本 (preview_m4_*)
  m4: { idle: 'rifle_relaxed_idle', crouch_idle: 'rifle_crouch_relaxed', prone_idle: 'rifle_prone_relaxed', ...crouchRun('rifle_crouch_run') },
  /*
   * 拳銃のしゃがみ走り。**体は P90 のしゃがみ走りと同じ** (頭の高さを揃える。銃の持ち替えで頭の位置が
   * 変わると、持ち替えが頭の高さを変える手になる、本人 2026-11-16)。両手を前に、拳銃を右手・左手を添える
   */
  // しゃがみ止まりは P90 のしゃがみと同じ体で拳銃を持つ (本人 2026-11-16)
  // 立ち止まりも P90 の胴体に拳銃の腕 (本人 2026-11-16)
  /*
   * 拳銃の立ち走り (pistol_run)。**体は長物の走り (relaxed_run) そのもの**、腕は手ぶらの走り (run_unarmed) の
   * 振りを脚の拍に合わせて流し、指だけ立ち止まり (handgun_relaxed_idle) の握り (tools/compose_clip.js --swing、
   * 本人 2026-11-18「腕振って欲しかった」)。手ぶらの走り (run_unarmed) は
   * 上体が起きていて、頭が P90 より 9cm 高く 17cm 後ろだった (本人 2026-11-18「running の pistol と p90 で
   * head の位置が違う」、しゃがみ走りと同じ考え方)
   */
  m9: { idle: 'handgun_relaxed_idle', crouch_idle: 'pistol_crouch_relaxed', prone_idle: 'handgun_prone_relaxed', ...crouchRun('pistol_crouch_run'), ...standRun('pistol_run') },
  m1911: { idle: 'handgun_relaxed_idle', crouch_idle: 'pistol_crouch_relaxed', prone_idle: 'handgun_prone_relaxed', ...crouchRun('pistol_crouch_run'), ...standRun('pistol_run') },
}
/**
 * 銃ごとの構えていない型。**止まっている時だけ。**
 *
 * 歩く・走る間は共通の型 (腕を振る walk / relaxed_run) のまま。銃は右手に詰めた持ち方で付き、
 * 左手は詰めた姿の左手の所へ運ぶ (weapon.ts の relaxedLeftHand、carrying)。動いている間も腕を
 * 振らずに抱えさせたら不自然だった (本人 2026-11-16「前みたいに銃を振って移動しないと不自然」)
 */
function ownRelaxed(stand: string, crouch: string, prone: string): Partial<Record<Locomotion, string>> {
  /*
   * しゃがみ歩きは上半身も銃ごとの型。共通の型 (knee_relaxed) は腕を振らない止め絵なので、銃ごとのしゃがみの
   * 型を流しても振りは失われない。止まった所と歩き出した所で上半身の形が変わらない (本人 2026-11-16
   * 「chrouch の時の歩くのも同様に調整してくれた？」)。脚は歩きの型 (OWN_LOWER_STATES)
   */
  return { idle: stand, crouch_idle: crouch, crouch_walk: crouch, crouch_step_back: crouch, prone_idle: prone }
}
/**
 * しゃがみ走りの型を**8 方向全部**に。構えていない間は体が進む向きへ遅れて回るので、曲がった直後は
 * 横・斜めのしゃがみ移動 (crouch_r など) になる。前 (crouch_f) だけにしていた頃は、その一瞬だけ
 * 共通のしゃがみ移動 (頭が 22cm 高い) に戻って上体が起きた (本人 2026-11-16「方向転換する時に一瞬、上半身が上に起きちゃう」)
 */
function crouchRun(name: string): Partial<Record<Locomotion, string>> {
  return Object.fromEntries(MOVE_DIRECTIONS.map((d) => [`crouch_${d}`, name])) as Partial<Record<Locomotion, string>>
}
/** 立ちの走りの型を 8 方向全部に (crouchRun と同じ理由) */
function standRun(name: string): Partial<Record<Locomotion, string>> {
  return Object.fromEntries(MOVE_DIRECTIONS.map((d) => [`run_${d}`, name])) as Partial<Record<Locomotion, string>>
}
/** 構えずに銃を提げている姿勢。銃ごとの持ち方の左手をここで運ぶ (carrying) */
const CARRY_STATES = new Set<Locomotion>([
  'idle', 'walk', 'step_back', 'up_stair', 'down_stair', 'crouch_idle', 'crouch_walk', 'crouch_step_back',
  ...MOVE_DIRECTIONS.map((d) => `run_${d}` as Locomotion),
])
/** 銃ごとの構えていない型を**下半身にも**流す姿勢。止まっている時だけ (動いている間は脚を動きの型に任せる) */
const OWN_LOWER_STATES = new Set<Locomotion>(['idle', 'crouch_idle', ...MOVE_DIRECTIONS.map((d) => `crouch_${d}` as Locomotion)])
const weaponRelaxedKey = (weapon: string, state: Locomotion) => `relaxed:${weapon}:${state}`
/**
 * **銃ごとの、立って構えた時の上半身の型。** 無い銃は共通の構え (AIM_KEY = idle の上半身)。
 * P90 は AK と同じ持ち方だったのを本人が持ち直した (2026-11-15「前は P90 を AK みたいに持っていた」)。
 * 撃つ間もこの型のまま — 撃つ型 (FIRE_KEY) は AK の持ち方なので、替えると持ち方が戻る
 */
const WEAPON_AIM: Readonly<Record<string, string>> = {
  smg: 'smg_aim',
  sniper: 'sniper_aim',
  // 拳銃も P90 の構えの胴体に拳銃の腕 (本人 2026-11-16)。共通の拳銃の構え (pistol_aim) より先に引く
  m9: 'handgun_aim',
  m1911: 'handgun_aim',
  rifle: 'rifle_aim',
  m4: 'rifle_aim',
}
const weaponAimKey = (weapon: string) => `aim:${weapon}`
/** **銃ごとの、しゃがんで構えた時の上半身の型。** 無い銃は共通のしゃがみ構え (CROUCH_AIM_KEY = knee_ready) */
const WEAPON_CROUCH_AIM: Readonly<Record<string, string>> = {
  smg: 'smg_crouch_aim',
  sniper: 'sniper_crouch_aim',
  // 拳銃のしゃがみ構え。胸を真横近くまで回した共通の型 (pistol_crouch_aim) をやめ、P90 の構えくらいの半身に (本人 2026-11-16)
  m9: 'handgun_crouch_aim',
  m1911: 'handgun_crouch_aim',
  rifle: 'rifle_crouch_aim',
  m4: 'rifle_crouch_aim',
}
const weaponCrouchAimKey = (weapon: string) => `crouch_aim:${weapon}`
/**
 * **止まって構えている間は、銃ごとの構えの型を下半身にも流す。** 本人が Blender で全身を詰めた 1 枚なので。
 * 上半身だけだった頃は、脚が共通のしゃがみ (crouch_idle) のままで、腰の違いを打ち消す分だけ上体が
 * 付け直され、詰めた持ち方から手が 4〜5cm (背骨の向け直しの後は 6〜7cm) 外れ、右膝は 22cm 違った
 * (2026-11-16 本人「weapon_poses で作った crouch aim P90 と…手が違う」)。動いている間は脚を動きの型に任せる
 */
const OWN_AIM_LOWER: Partial<Record<Locomotion, Readonly<Record<string, string>>>> = {
  idle: WEAPON_AIM,
  crouch_idle: WEAPON_CROUCH_AIM,
}
const ownAimLowerName = (state: Locomotion, name: string) =>
  Object.values(OWN_AIM_LOWER[state] ?? {}).includes(name)
/**
 * **銃ごとの、伏せて構えた時の上半身の型。** 無い銃は伏せ撃ちの頭の 1 枚 (PRONE_AIM_KEY)。
 * 伏せは脱力・構えとも**上半身だけ** — 脚と腰は這う型 (crawl_f) の頭の 1 枚のまま (Blender でもそれに載せて詰めた)
 */
const WEAPON_PRONE_AIM: Readonly<Record<string, string>> = {
  smg: 'smg_prone_aim',
  sniper: 'sniper_prone_aim',
  // 拳銃は伏せの脱力 (handgun_prone_relaxed) を元に本人が詰めた (2026-11-16)
  m9: 'handgun_prone_aim',
  m1911: 'handgun_prone_aim',
  // AK は狙撃銃の伏せ構えを元に本人が Freya の見本で詰めた (2026-11-20)
  rifle: 'rifle_prone_aim',
  m4: 'rifle_prone_aim',
}
const weaponProneAimKey = (weapon: string) => `prone_aim:${weapon}`
/**
 * 銃ごとの型の名前。**本人が Blender で銃を持たせて全身を詰めた物**なので、旧来の型を
 * 補う上体の旋回 (CROUCH_TORSO_YAW) を重ねない — 重ねると持ち方が崩れた (P90、2026-11-15)
 */
/**
 * 銃ごとの表に入っているが、**体は共通の型そのもの**の物。前傾 (lean)・腰の向け (hipSquare) は共通の型と
 * 同じに掛ける — 外すと頭が 2cm 低く 3cm 前へずれた (pistol_run、体は relaxed_run)
 */
const COMMON_BODY_CLIPS = new Set<string>(['pistol_run'])
const WEAPON_OWN_CLIPS = new Set<string>([
  ...Object.values(WEAPON_RELAXED).flatMap((table) => (Object.values(table) as string[]).filter((name) => !COMMON_BODY_CLIPS.has(name))),
  ...Object.values(WEAPON_AIM),
  ...Object.values(WEAPON_CROUCH_AIM),
  ...Object.values(WEAPON_PRONE_AIM),
])
/**
 * ナイフを構えた型。**構えたときだけ。**
 *
 * 構えていない間は前のまま (片手扱いで手ぶらの表)。構えると以前は拳銃の
 * 構えに落ちていて、ナイフを拳銃のように突き出す形になっていた。
 */
const KNIFE_KEY = 'knife_idle'
const RELOAD_KEY = 'reload'
/**
 * 長物の装填の型 (30fps) を切るコマ。**Blender の 74 コマ目まで残す。** 型のキーは Blender のコマ N が
 * 時刻 N/30 に付いていて、subclip は終わりのコマを含まないので 75 (残る長さは 73/30 = 2.43 秒)
 */
const RELOAD_END_FRAME = 75
const RELOAD_FPS = 30
const STAB_KEY = 'stab'
/** 伏せたまま刺す。全身の型 (tools/prone_knife.json) */
const PRONE_STAB_KEY = 'prone_stab'
/** 伏せてナイフを構えた姿。**prone_stab の頭の 1 枚** を止めて使う */
const PRONE_KNIFE_KEY = 'prone_knife'
/** ボルト操作。1 発ごとに薬室へ送る動作で、その間は撃てない */
const BOLT_KEY = 'bolt'
/** 爆風で吹き飛ばされる。倒れた姿勢で終わる */
const SWEEP_KEY = 'sweep'
/**
 * CQC で投げられて倒れる (domain/player/cqc.ts)。**倒れた後は sweep と同じ扱い**
 * — 上半身の状態も 'sweep' のまま、引く型だけが違う (fallKey)
 */
const THROWN_KEY = 'cqc_thrown'
/**
 * ローリングの体当たりで後ろへ倒れる (tools/hit2back.json、Hit2Back.fbx)。**倒れた後は sweep と同じ扱い**。
 * 腰の横の移動は取り込む時に捨ててある (merge_clip の --in-place)。滑るのはサーバーの距離 (0.5m)
 */
const ROLL_FALL_KEY = 'hit2back'
/**
 * 散弾で飛ばされて倒れる。**爆風の sweep を 1.6 倍に焼いた写し** (sweep_shotgun、tools/retime_clip.js の --as)。
 * 倒れた後は sweep と同じ扱い。滑る時間 (SHOTGUN_KNOCK_TIME) も同じだけ短い
 */
const SWEEP_SHOTGUN_KEY = 'sweep_shotgun'
/** 背中が着くまで (秒)。焼いた倍率 1.6 で爆風の着地を割った値 */
const SWEEP_SHOTGUN_LAND = 0.92 / 1.6
/** 流す速さ。等倍 (1.93 秒) では遅かった (本人 2026-10-20「もう少し早く」) */
const ROLL_FALL_RATE = 1.5
/** 背中が着くまで (秒)。型の半ばで仰向けになる */
const ROLL_FALL_LAND = 1.0 / ROLL_FALL_RATE
/** CQC で投げる / 空振りする。全身の型 */
const CQC_THROW_KEY = 'cqc_throw'
/**
 * CQC の型 (投げる / 空振り / 投げられる) の再生速度。Blender で組んだ 2.9 秒は
 * ゆっくりすぎた (本人 2026-10-12: 1.2 倍くらい速く)。投げる側と投げられる側は
 * **同じ速さで流す** — ずらすと喉に掛けた腕と首が離れる
 */
const CQC_RATE = 1.2
const CQC_MISS_KEY = 'cqc_miss'
/**
 * CQC の出だし。**投げも空振りも左のフックから入る** (tools/cqc_hook.json、Hook.fbx)。
 * 掛かったら振り抜く前に投げへ移り (CQC_HOOK_CUT)、掛からなければ振り抜いて構えへ戻るまで
 * 流す — 振り抜いた後が隙になる (2026-10-30 本人「CQCがすかったらmotionをつづける(隙になる)」)
 */
const CQC_HOOK_KEY = 'cqc_hook'
/**
 * フックから投げへ移る、型の時刻 (秒、型の時間)。**投げの型も同じ時刻から流す**ので、
 * 投げの時の流れ (投げられる側と合わせた時刻、背中が着く CQC_LAND_SECONDS) は前と変わらない。
 *
 * フックの 12 コマ目 (24fps) — 拳が顔の前を横切る直前。投げの型の同じ時刻は左の拳が
 * 当たった直後なので、繋ぐと拳が当たって投げに入る形になる
 */
const CQC_HOOK_CUT = 11 / 24
/** しゃがんで下がる型 (crouch_step_back) の、膝を突き終わるまで (秒、型の時間)。後ろは止まった姿 */
const CROUCH_STEP_BACK_SECONDS = 1.1
/**
 * 吹き飛ばされる型の再生速度。
 *
 * クリップは 3.07 秒だが、**飛ばされて落ちるのは最初の 0.92 秒**で、
 * 残りは寝たまま体を整える尺 (実測)。等速で流すと落ちるまでが 0.92 秒になる。
 */
const SWEEP_RATE = 1

/**
 * 吹き飛ばされてから背中が地面に着くまで (秒、クリップ内の時刻)。実測値。
 *
 * クリップ全体の長さとは別に持つ。着地したかどうかで構えを解禁しているので、
 * 全体の尺を使うと、寝たまま整えている 2 秒のあいだ撃てなくなる。
 */
const SWEEP_LAND = 0.92
/** 伏せた所から立ち上がる */
const STAND_KEY = 'stand'
/**
 * 起き上がりに使うクリップ。
 *
 * 吹き飛ばされる型 (sweep) は**仰向け**で終わる (実測: 胸の向き y=+0.33)。
 * うつ伏せから起きる `stand` を繋ぐと、地面にめり込んで一回転する。
 *
 * `stand` も glb に残してある。うつ伏せで終わる倒れ方を足すときに要る。
 */
const STAND_CLIP = 'stand_front'
/**
 * 起き上がる型の再生速度。
 *
 * 仰向けから起きる型 (stand_front) は 2.40 秒。中断できない時間なので、
 * 等速だと撃たれるのを待つだけの間が長すぎる。速めて 1.5 秒ほどにする。
 */
const STAND_RATE = 1.2
/**
 * 手榴弾を投げる。上半身だけで済むので走りながらでも投げられる。
 *
 * **2 本に割ってある** (tools/split_clip.js)。以前は 1 本のクリップを
 * 「1.5 秒の所で再生速度を 0 にして止める」形で扱っていたが、その 1.5 秒は
 * 2.33 秒のクリップを実測した値なので、**尺の違うモデルでは別の場所を指す**。
 * 移植したモデルが 25% 速かったとき、振り切ったあとを指して
 * 「押しっぱなしなのに手を振り下ろす」になった。
 *
 * 割れば止める位置は「前半クリップの終わり」になる。数字がコードから消えて
 * 資産に移り、clampWhenFinished がそのまま保持になる。
 *
 * ピンを抜いて振りかぶるまでを押している間に済ませ、離すと振り切って投げる。
 * 押している間は信管が進まない — 現実には抜いた時点で燃え始めるが、
 * 溜められると「持ったまま間合いを計る」が最善手になって読み合いが消える。
 */
const THROW_WINDUP_KEY = 'throw_windup'
/**
 * 立ちの振りかぶりを**どこから流すか** (秒)。型は 0〜0.8 秒で胸から取り出し、0.9〜1.2 秒で
 * ピンを抜き、1.2〜1.5 秒で腕を引く。取り出す所は飛ばして、**ピンを抜く所から始める**
 * (本人 2026-10-16「すぐにピンを抜いて構えるくらいでいい」)。構えるまで 1.5 → 0.6 秒
 */
const THROW_WINDUP_START = 0.9
const THROW_RELEASE_KEY = 'throw_release'

/**
 * 伏せたまま投げる型。**同じ 2 段を、寝た体でやる。**
 *
 * 立ちの投擲を腹這いの腰に載せると、腕だけが立ち上がって振りかぶる
 * (伏せ撃ちや伏せ装填と同じ話)。手榴弾は物陰から覗いて投げる道具なので、
 * **伏せたまま投げられないと使い所が半分になる。**
 *
 * 尺は 0.97 + 1.73 秒。立ち (1.50 + 0.83) と比べて振りかぶりが短く、
 * 振り切りが長い — 寝たまま腕を回すので、投げ終わって腕を戻すまでが長い。
 */
const PRONE_THROW_WINDUP_KEY = 'prone_throw_windup'
const PRONE_THROW_RELEASE_KEY = 'prone_throw_release'

/**
 * クレイモアを置く型。投擲と**同じ 2 段**で、押している間は構えたまま止まる。
 *
 * 尺は 1.27 秒 + 0.90 秒 (2026-10-05 に本人が作った型。Mixamo の 1.77 + 3.60 秒は長かった)。
 * 投擲 (1.50 + 0.83) と同じくらい — 置いて離れる道具は
 * 「その場に留まる時間」そのものが代償になっている。
 */
const SETUP_WINDUP_KEY = 'claymore_windup'
const SETUP_RELEASE_KEY = 'claymore_place'

/**
 * 置き切る型の再生速度。
 *
 * Mixamo の 3.60 秒の型 (かがんで置いて立ち上がるまで) を使っていた頃は 2.2 倍で
 * 流していた。後半はほぼ立ち上がるだけで、置き終わってからも足が止まっているのは
 * 代償ではなくただ操作が返ってこない時間だったため。
 *
 * **2026-10-05 に本人が作った 0.90 秒の型に替えた。** しゃがんだまま置いて
 * しゃがみで終わる (立ち上がりを含まない) ので、速める理由が無い。等倍。
 * TRAP MASTERY の分は setSetupSpeed が上に掛ける。
 */
const SETUP_RELEASE_RATE = 1
/** しゃがみから構える時、振りかぶりの何秒目から流すか (腰が 0.63m まで下りた所) */
const SETUP_CROUCH_START = 1.0
const ROLL_KEY = 'roll'
/**
 * 落下の受け身。**上半身にも同じクリップを流す。**
 *
 * 下だけに流したら、銃を構えたまま脚だけが転がった。全身の型は上下ともに
 * 差し替えないと、腰から上が構えの姿勢のまま残る。
 */
const HARD_LAND_KEY = 'hard_land'
/** 窓枠を跳び越える。転がりと同じ全身の型で、腰の移動を辿る */
const VAULT_KEY = 'vault'
/** 一段上へ乗る。上下は型から抜いてコードで上げる (高さが物ごとに違う) */
const VAULT_UP_KEY = 'vault_up'
/** 縁から落ちてぶら下がる。**終わっても戻さない** (掴んだまま待つ) */
const HANG_DROP_KEY = 'hang_drop'
/** ぶら下がりから登る。終わればしゃがみへ */
const HANG_CLIMB_KEY = 'hang_climb'
/** ぶら下がったまま横へ移る (BracedHangLeft / Right、1.2 秒で 0.58m。腰の横の移動は捨ててある) */
const HANG_LEFT_KEY = 'hang_left'
/**
 * 横へ移る型を流す速さ。等倍 (1.2 秒) では遅く、1.5 倍では速すぎた (2026-10-21 本人「1.1 倍くらい」)。
 * FAST MOVE の倍率はこれに掛ける (playHangShimmy の scale)
 */
const HANG_SHIMMY_RATE = 1.1
const HANG_RIGHT_KEY = 'hang_right'
const DEATH_KEY = 'death'
/** 倒れる向き。撃たれた側から見て前か後ろか */
const DEATH_FRONT_KEY = 'death_front'
/** 伏せたまま倒された型。**向きは無い** — 既にその向きで寝ている */
const PRONE_DEATH_KEY = 'prone_death'
const CROUCH_DEATH_KEY = 'crouch_death'
const DEATH_BACK_KEY = 'death_back'
/**
 * 麻酔で眠っている型。**上半身も要る。**
 *
 * 下半身だけ差し替えていた頃、**寝た脚の上に銃を構えた上半身**が乗っていた。
 * 全身の型は下半身の一覧 (ONE_SHOT_LOWER) に足すだけでは足りず、上半身の側にも
 * 登録して、選び分けにも書かないと繋がらない (倒れる型と同じ扱い)。
 */
const SLEEP_KEY = 'sleep'

/**
 * 接続が切れた人の姿。
 *
 * 1 枚の静止ポーズなので、流したところで留める (死体と同じ扱い)。
 */
const AWAY_KEY = 'away'
const HIT_KEY = 'hit'
/** ダンボールで敵にぶつかった反応。全身の型なので上下そろえて流す */
const BUMP_KEY = 'bump'
/**
 * 梯子。**登り続ける輪** と **登り切る一度きりの型**。
 *
 * どちらも全身。両手が塞がっているので、構えていても上半身は差し替わらない。
 */
const CLIMB_KEY = 'climb'
const CLIMB_TOP_KEY = 'climb_top'
/** 伏せへの出入り。全身の型 */
const PRONE_DOWN_KEY = 'prone_down'
const PRONE_RISE_KEY = 'prone_rise'
/**
 * 仰向けからうつ伏せへ、横へ半回転する型 (0.50 秒、横へ 0.56m)。
 *
 * 転ぶ型 (sweep) は**仰向けで終わる**ので、そのまま這う型へ渡すと 1 フレーム
 * で裏返る。這い出すのに転がる間を挟むのは、伏せに入るのに prone_down を
 * 挟むのと同じ話。
 *
 * 素材は 1 回転 (うつ伏せ → 仰向け → うつ伏せ) の型で、その後半だけを使う。
 * 前半 (うつ伏せ → 仰向け) は取り込んでいない — 仰向けで止まれる姿勢を
 * 足すなら、そこから割り直す (tools/README.md)。
 */
const PRONE_ROLL_DOWN_KEY = 'prone_roll_down'
const PAT_KEY = 'pat'
/** 猫に釘付け (順に流して最後の姿で止める) と、解けて戻る (同じ型を逆に流す) */
const TRAPPED_KEY = 'trapped'
/** 釘付けのまま猫を撫で続ける (TreatCat、繰り返し)。しゃがみ込む型の後 */
const TRAPPED_HOLD_KEY = 'trapped_hold'
const TRAPPED_OUT_KEY = 'trapped_out'
/**
 * 叩く型を流す速さ。型 (1.6 秒、叩く 1 回が 0.2 秒) のまま。型が 0.8 秒だった頃は 0.6 倍にしていたが、
 * 叩く 1 回が 2 コマしかなく速く見えたので、型の方を作り直した (tools/cqc/pat.py)
 */
const PAT_RATE = 1
/**
 * 伏せ撃ち。**構えと発砲を同じクリップから作る。**
 *
 * 素材は発砲の 1 本 (0.87 秒)。頭で止めれば構えた 1 枚の姿勢になるので、
 * 待機用に止めた action と、撃つ間だけ流す action の 2 つに分ける
 * (立ちの AIM_KEY / FIRE_KEY と同じ形)。
 */
const PRONE_AIM_KEY = 'prone_aim'
const PRONE_FIRE_KEY = 'prone_fire'
/** 伏せたままの装填。立ちの型を腹這いに載せると上体だけ起き上がる */
const PRONE_RELOAD_KEY = 'prone_reload'
/**
 * 伏せたままのボルト操作。**立ちの型を腹這いに載せると銃口が地面に埋まる。**
 *
 * この型が無かった間は、伏せている間だけボルトの絵を出さずに通していた
 * (撃てない時間は絵と別に数えているので、遊びとしては変わらない)。
 */
const PRONE_BOLT_KEY = 'prone_bolt'
const SALUTE_KEY = 'salute'
/**
 * 敬礼を止めておく位置 (クリップ尺に対する割合)。
 *
 * 実測で手は 33% で最高点に達し、50% あたりまで保たれて 60% から下り始める。
 * その保たれている区間の真ん中で止めると、手を挙げたまま静止した形になる。
 * 早すぎるとまだ上げている途中、遅いと下ろし始めた姿勢で固まる。
 */
const SALUTE_HOLD_PHASE = 0.45
/**
 * しゃがんだ敬礼 (salute_crouch、MilitarySignalingCrouch)。**5 秒の型のうち使うのは手を挙げてから下ろすまで。**
 * 実測 (右手の高さ): 0.75 秒まで構えて待ち、1.05 秒で挙がり切り、上げ下げして 2.05 秒から下ろし、
 * 2.4 秒で下り切る。後ろは止まった姿。
 *
 * **押している間は上げ下げを続ける** (本人 2026-10-30「手を上げたり下げたいしてるところを敬礼ボタン
 * 長押しで機能させる」) — 上げ下げの山 2 つ (1.47 秒と 1.88 秒、ほぼ同じ姿) の間を回す。
 * 離したら続きを流して下ろす。短く押せば挙げて 1 往復して下ろす。
 *
 * **流すのは上半身だけ** — 脚はしゃがみの型のまま (resolveLowerKey)
 */
const SALUTE_CROUCH_KEY = 'salute_crouch'
const SALUTE_CROUCH_START = 0.75
const SALUTE_CROUCH_LOOP: readonly [number, number] = [1.47, 1.88]
const SALUTE_CROUCH_END = 2.55
const relaxedKey = (state: Locomotion) => `relaxed:${state}`
/** 一度だけ流す上半身。起動時から回さず、始める側で play する */
const UPPER_ONE_SHOT: ReadonlySet<string> = new Set([
  RELOAD_KEY,
  PISTOL_RELOAD_KEY,
  PRONE_RELOAD_KEY,
  STAB_KEY,
  BOLT_KEY,
  PRONE_BOLT_KEY,
  SWEEP_KEY,
  THROWN_KEY,
  ROLL_FALL_KEY,
  SWEEP_SHOTGUN_KEY,
  CQC_THROW_KEY,
  CQC_MISS_KEY,
  CQC_HOOK_KEY,
  STAND_KEY,
  THROW_WINDUP_KEY,
  THROW_RELEASE_KEY,
  PRONE_THROW_WINDUP_KEY,
  PRONE_THROW_RELEASE_KEY,
  SETUP_WINDUP_KEY,
  SETUP_RELEASE_KEY,
  ROLL_KEY,
  HARD_LAND_KEY,
  VAULT_KEY,
  VAULT_UP_KEY,
  HANG_DROP_KEY,
  HANG_CLIMB_KEY,
  HANG_LEFT_KEY,
  HANG_RIGHT_KEY,
  BUMP_KEY,
  CLIMB_TOP_KEY,
  DEATH_FRONT_KEY,
  DEATH_BACK_KEY,
  PRONE_DEATH_KEY,
  CROUCH_DEATH_KEY,
  PRONE_DOWN_KEY,
  PRONE_RISE_KEY,
  PRONE_ROLL_DOWN_KEY,
  PAT_KEY,
  TRAPPED_KEY,
  TRAPPED_OUT_KEY,
  DEATH_KEY,
  HIT_KEY,
  SALUTE_KEY,
])

/**
 * 下半身に割り当てるボーン。これ以外は全て上半身として扱う。
 *
 * Hips は骨格のルートで全身の位置と向きを運ぶので下半身側に置く。
 * (上半身レイヤーが Hips を持つと、移動中に腰から下が置いていかれる)
 */
const LOWER_BODY_BONE = /Hips|UpLeg|Leg|Foot|Toe/

/**
 * クリップ本来の移動速度 (m/s)。Blender でルートモーションを実測した値。
 *
 * 再生速度をこれで割って実際の移動速度に合わせることで、足が滑るのを原理的に消す。
 * ProRiflePack は 8 方向すべて同じ速度・同じ尺で作られているので、方向を変えても
 * 補正倍率が変わらず、足の接地位相も揃ったままになる。
 * (Shooter Pack の 4 方向は 2.55〜3.26 m/s とばらついており、方向ごとに倍率が違った)
 * 別のクリップに差し替えるときは必ず測り直すこと。
 */
const RUN_CLIP_SPEED = 4.76
const CROUCH_CLIP_SPEED = 2.02
/**
 * sneak クリップ本来の速度 (m/s)。
 *
 * その場歩きで書き出されているので移動量から測れず、歩幅と周期から出す
 * (tools/measure/stride.js)。同じ方法で crouch_f を測ると実測との誤差は 5% だった
 * (歩行は両足が離れる瞬間が無いので歩幅が実移動とほぼ一致する)。
 *
 * 腕を畳んだ型 (SneakingForward.fbx の 2 本目) に替えた: 歩幅 0.79m、周期 1.70s。
 * 前の型は 0.81m / 1.30s で 1.3 だった。
 */
const SNEAK_CLIP_SPEED = 0.93

/**
 * ダンボールで動くときの足の速さ (倍率)。
 *
 * 進む速さは変えず、**足の運びだけ遅くする**。歩幅に合わせて再生すると
 * 足は滑らないが、箱の中で細かく足踏みしているように見えた。
 *
 * 箱は「そこに置いてある物」に見えていてほしいので、動きは鈍いほうがいい。
 * そのぶん足は少し滑るが、箱に隠れてほとんど見えない — この姿勢に限っては
 * 足の同期より見え方を取る。
 *
 * 腕を畳んだ型 (周期 1.67s) に替えたら、0.65 では足が空転して見えた
 * (箱の速さ 3.15 m/s ÷ 型の 0.93 m/s × 0.65 で、1 周が 0.76 秒)。0.5 で 1 秒。
 */
const SNEAK_RATE = 0.5
/**
 * 這うクリップ本来の速度 (m/s)。**tools/measure/stride.js の実測。**
 *
 * 歩幅 0.64m を 3.90 秒で送るので 0.33 m/s。その場這いで書き出されているので
 * 移動量からは測れず、sneak と同じ方法で出している。
 */
const CRAWL_CLIP_SPEED = 0.33

/**
 * 再生を止めて 1 枚の姿勢として使う型。
 *
 * **速さ任せにできない。** 渡ってくる速さ (setMoveSpeed) はその姿勢で出せる
 * 上限であって、いま動いているかではない — 止まって伏せていても 0.85 m/s の
 * まま来る。そのまま流すと、進んでいないのに腕だけ掻き続ける。
 *
 * 止まって伏せている姿は這う型と同じクリップなので、頭で止めれば腹這いの
 * 姿勢になる。専用のクリップが手に入ったらここから外す。
 */
const FROZEN_CLIPS: readonly Locomotion[] = ['prone_idle', 'lean_left', 'lean_right', 'lean_crouch_left', 'lean_crouch_right', 'hang']

/**
 * 傾きを止める時刻 (秒)。素材 (lean、30fps) は 左へ → 戻る → 右へ → 戻る の 1 本で、
 * 左が最も出るのが 5 コマ目、右が 13 コマ目。
 */
const LEAN_POSE_AT: Partial<Record<Locomotion, number>> = {
  lean_left: 4 / 30,
  lean_right: 12 / 30,
  // しゃがみ (lean_crouch、13 コマ) は左が 4 コマ目、右が 10 コマ目
  lean_crouch_left: 3 / 30,
  lean_crouch_right: 9 / 30,
  // 縁に手を掛けて待つ姿 = 落ちる型の最後 (尺より大きければ最後で止まる)
  hang: Number.POSITIVE_INFINITY,
}
/** 傾いている姿勢。上下とも止め絵で、構えの型に差し替えない */
const LEAN_STATES = new Set<Locomotion>(['lean_left', 'lean_right', 'lean_crouch_left', 'lean_crouch_right', 'hang'])

/**
 * 這う型の再生倍率。**1 より小さい = 進む速さより手足の運びを遅くする。**
 *
 * 速さぴったりに合わせると (倍率 1)、腕の掻きが忙しなくて這っているように
 * 見えない。箱 (SNEAK_RATE) と同じ判断で、**足が少し滑るのを承知で見え方を
 * 取る** — 腹這いは体が地面に沈んでいるので、滑りが目に付きにくい。
 *
 * 進む速さは変えない (domain/player/stance.ts の PRONE_SPEED_SCALE)。
 */
const CRAWL_RATE = 0.75

/** 這う速さ (m/s)。人の走り (soldier.ts の MOVE_SPEED 2.74) × 伏せの倍率。練習の的も同じ (server/match.ts) */
const CRAWL_TOP_SPEED = 2.74 * PRONE_SPEED_SCALE

/**
 * 起き上がる型の再生倍率。**1 より大きい = 速く流す。**
 *
 * 素の尺は 1.83 秒。伏せから戻るのにそれだけ動けないと、伏せることが
 * 「一度入ったら抜けられない」姿勢になる。動けない時間もこの倍率で縮む
 * (proneRiseDuration が割った後の値を返す)。
 */
const PRONE_RISE_RATE = 1.5

/**
 * 走りの足の回転の底上げ (倍率)。**1 で滑りゼロ、大きいほど速く回る。**
 *
 * 再生速度は「実速度 ÷ クリップ本来の速度」で決めていて、そのままなら足は
 * 地面と同じ速さで後ろへ流れる — 滑りが原理的に出ない。ただしクリップは
 * 4.76 m/s で作られていて、この遊びの走りは 3.04 m/s しかない。**素のままだと
 * 本来の 64% でしか足が回らず、間延びして見える。**
 *
 * 上げたぶんは滑りとして出る。1.31 で足が地面より 31% 速く送られる — 走りの
 * 型は接地時間が短いので、この程度なら目で追えない。
 *
 * 素の 0.64 が 0.90 になる。**目で見て決めた値** (0.80 / 0.82 / 0.84 では
 * 足りなかった)。1.31 から 1.41 へ、さらに 1.08 倍。
 *
 * FAST MOVE (runner) は実速度のほうを上げるので、こことは別に効く
 * (Lv3 で 1.16 倍)。**あれは速く動くから速く回る**で、こちらは**同じ速さでも
 * 足を速く送る**。
 *
 * ?cadence=1.4 のように URL から触れる (Game.ts)。
 */
const RUN_CADENCE = 1.41

/*
 * 立ち歩きの型の本来の速さ (m/s)。**その場歩きなので、接地している足が後ろへ
 * 滑る速さ**から測った (Blender で 1 コマずつ、中央値)。長物と手ぶらで違う —
 * 手ぶらはゆっくり大股 (1 秒に 1.2 歩)、長物は普通の歩き (1.8 歩)。
 */
const WALK_CLIP_SPEED = 1.27
/** 状態ではなく**クリップ**で速さが違う物。手ぶらの表 (PISTOL_RELAXED) が引く */
const CLIP_NATIVE_SPEED: Record<string, number> = {
  walk_unarmed: 0.78,
  /*
   * P90 のしゃがみ走り。立って走る型 (relaxed_run) の腰を下ろし、歩幅を 1.7m に詰めて焼いた (立ちの
   * 2.78m のままだと大股でゆっくり運んで滑って見えた、本人 2026-11-16)。名無しで床に着いた足が流れる
   * 速さを測った値。試合のしゃがみ移動 (2.74 × 0.7 = 1.92 m/s) で 1 歩 0.97 秒
   */
  smg_crouch_run: 2.06,
  // 体は P90 のしゃがみ走りと同じ
  pistol_crouch_run: 2.06,
  sniper_crouch_run: 2.06,
  // 体は P90 のしゃがみ走り (smg_crouch_run) そのもの
  rifle_crouch_run: 2.06,
}
/**
 * 歩きの再生の上限 (m/s)。**他人の型には速さが届かない** (moveSpeed は走りの値の
 * まま) ので、上限で切らないと他人の歩きが倍速で回る。自分は実際の速さが来る
 */
const WALK_TOPS: Partial<Record<Locomotion, number>> = {
  walk: WALK_TOP_SPEED,
  crouch_walk: CROUCH_WALK_TOP_SPEED,
  /*
   * 這う。他人は走りの値 (remoteSoldier.ts の REMOTE_MOVE_SPEED 3.8) のまま来るので、切らないと
   * 自分の 5 倍ほどの速さで手足が回った (2026-11-20 本人「他人が prone をしてるのを見るとめっちゃ素早く
   * ガチャガチャ動いてる」)
   */
  crawl_f: CRAWL_TOP_SPEED,
  crawl_b: CRAWL_TOP_SPEED,
}

const CLIP_SPEED: Partial<Record<Locomotion, number>> = {
  walk: WALK_CLIP_SPEED,
  // しゃがみ走りの型をそのまま遅く流す
  crouch_walk: CROUCH_CLIP_SPEED,
  sneak: SNEAK_CLIP_SPEED,
  crawl_f: CRAWL_CLIP_SPEED,
  // 後退も同じ速さで作られている
  crawl_b: CRAWL_CLIP_SPEED,
  ...(Object.fromEntries(
    MOVE_DIRECTIONS.flatMap((d) => [
      [`run_${d}`, RUN_CLIP_SPEED],
      // 後退だけ僅かに遅い
      [`crouch_${d}`, d === 'b' ? 1.95 : CROUCH_CLIP_SPEED],
    ]),
  ) as Partial<Record<Locomotion, number>>),
}

/** レイヤー内で状態が切り替わるときの重みの寄り速さ。大きいほど速い */
const LOWER_BLEND_LAMBDA = 12
/**
 * ジャンプの局面が切り替わるときの寄り速さ。
 *
 * 通常のブレンド (lambda 12) は収束まで約 0.25 秒かかる。一方で上昇は 0.35 秒、
 * 下降は 0.26 秒しかないので、どのポーズも出来上がる前に次へ移ってしまい、
 * 混ざった中間姿勢が続く。「上昇でも下降でもない滞空」に見えるのはこれが原因。
 * 局面の長さより十分速く切り替える必要がある。
 */
const JUMP_BLEND_LAMBDA = 30

/** ジャンプの 3 局面。ブレンドを速める判定に使う */
const JUMP_STATES = new Set<Locomotion>(['jump_up', 'jump_loop', 'jump_down'])
/** 軽い着地の型 (Landing、30fps) で足が着くコマ (12 コマ目) の時刻 (秒) */
const LANDING_TOUCHDOWN = 11 / 30
const UPPER_BLEND_LAMBDA = 16
/** 釘付けの姿の間を繋ぐ速さ。普段 (12 / 16) の半分以下 — 0.6 秒ほどかけて寄せる */
const TRAP_BLEND_LAMBDA = 5
const TRAP_BLEND_STATES = new Set<Locomotion>(['trapped_hold', 'trapped_out'])
/** これ以下の重みは 0 と見なす。使っていないクリップが微量に混ざり続けるのを防ぐ */
const WEIGHT_EPSILON = 1e-3

/**
 * 照準の上下を背骨の連鎖に配分する比率。合計 1.0。
 *
 * 1 本のボーンで全部曲げると首だけ折れたような絵になるので、腰から頭まで分散させる。
 * (本来は上向き/下向きの専用クリップを加算合成するのが正攻法だが、
 *  そのクリップが手元に無いため手続き的に回している)
 */
/**
 * 照準角に対する上半身の曲がり具合。実機で合わせた値。
 * カメラの pitch をそのまま流すと体の反応が足りず、2 倍でようやく見た目が合う。
 */
const AIM_PITCH_GAIN = 2

/**
 * 曲げ角の上限 (rad)。
 *
 * カメラは -1.1 rad (-63°) まで見下ろせるので、GAIN 2 倍をそのまま適用すると
 * -126° になり体が折り畳まれる。弾道はカメラの照準線で決まっていて
 * この曲げは見た目にしか効かないため、破綻する手前で止めてよい。
 */
const MAX_AIM_BEND = 1.0


/** 照準角が目標へ寄る速さ。構えの入り抜けの滑らかさを決める */
const AIM_PITCH_LAMBDA = 12

/*
 * 首の向き (見ている方向)。**構えていないとき、TPS のカメラが向いている方へ首を回す。**
 *
 * 相手のカメラがどこを見ているかは、これまで体の向きからしか読めなかった (体は
 * 進行方向を向く)。首が回れば「あいつは右の路地を見ている」が絵で分かる —
 * 情報が核の遊びなので、これは相手に**渡す**情報。範囲は体の正面から左右 60°。
 * それ以上は体ごと回るので、首だけが後ろを向く絵にはならない。首と頭で分ける。
 *
 * **75° から 60° に絞った** (2026-11-19 本人「max60 くらいにするか」)。首を大きく回すと、頭について回る顎と
 * 体に残る首の間の皮がねじれて細り、見上げると顎だけ浮いて首が分かれて見えた (Freya)
 */
const LOOK_YAW_MAX = (60 * Math.PI) / 180
const LOOK_YAW_LAMBDA = 10
const LOOK_CHAIN: Record<string, number> = { Neck: 0.4, Head: 0.6 }

/**
 * 構えていないときに上体を前へ倒す角度 (rad)。
 *
 * 銃を下ろした姿勢は直立に近く、そのままだと的のように棒立ちに見える。
 * 少し前のめりにすると重心が前に乗って、警戒しながら移動している兵士らしくなる。
 *
 * **17° から 12° へ落とした。** 前へ倒したぶんは釣り合いで尻が後ろへ出る。
 * 骨盤の細い体だとそこが際立って、走りが前のめりすぎて見えた。
 *
 * ?lean=17 のように URL から触れる (Game.ts)。
 */
const RELAXED_LEAN = THREE.MathUtils.degToRad(12)

/**
 * 構えている間、上体を起こして**銃身を水平に戻す**量 (rad)。姿勢ごと。
 *
 * 構えの型はどれも銃口が少し下を向いている (立ち 3.4° / しゃがみ 6.6° 実測)。
 * 弾はカメラの照準線で決まるので当たりには効かないが、**狙った所より下を
 * 指した絵**になる。しゃがみの型を作り直したときに 2° から 6.6° へ増えて、
 * 「余計に下を向いた」と分かるところまで来た。
 *
 * 銃を手の中で回して直してはいけない。**持ち方は型に合わせてある**ので、
 * そこを触ると握りが崩れる。体ごと起こせば、手も銃も一緒に上がる。
 *
 * 値は目で決めた。**試写の数字を見ながら回す** — weapon.html が枠ごとに
 * 銃口の角度を出すので、構えの 2 枚が 0 度付近に来る所を探す。
 * ?aimlevel=1,10 のように URL からも触れる (Game.ts / weapon.html)。
 *
 * 前傾 (RELAXED_LEAN) と同じ経路を通るので、構えの入り抜けで跳ねない。
 */
const AIM_LEVEL = {
  stand: THREE.MathUtils.degToRad(1),
  crouch: THREE.MathUtils.degToRad(10),
}

/**
 * ダンボールを被って移動する間の追加の前傾 (前へ倒す角度)。
 *
 * 腕を畳んだ sneak (SneakingForward.fbx の 2 本目) は頭頂が 1.27m (肉込み) で、
 * 箱の天井 (1.0m + 浮き 0.3m) にぎりぎり。少し丸めて余裕を作る。
 * 前の型は頭が 1.41m あって 34° 要ったが、それは下の符号が逆で**頭を上げて
 * いた**ので、実際には効いていなかった。
 *
 * **軸の正は後ろ。** lean はキャラの右手側の軸まわりに足していて、正の回転は
 * 頭を後ろ (のけぞり) へ倒す。試写を本番と同じ入れ子 (根 → 模型 180°) に
 * して描いたら、+34° で頭が上がり、-34° で下がった。tools/measure/tilt.ts と
 * 以前の試写は模型を直に置いていて軸が左右逆だったので、そこで測った
 * 「前傾」は本番では後ろだった。ここでは引いて前へ倒す。
 *
 * 掛けるのは移動中だけ。座り姿勢は頭が 0.59m しかなく、そもそも箱に収まっている。
 */
const BOX_LEAN = THREE.MathUtils.degToRad(15)

/**
 * その glb に無い型を並べる。**代用に落ちても黙っているのを見張る。**
 *
 * 型が欠けていると、その状態のときだけ別の型が流れる。**警告が出ないので、
 * 見た目で気づくまで分からない** — 雷電に knee_relaxed / knee_ready が無く、
 * しゃがむと古い crouch_idle が流れて、そこに合わせていない握りで銃口が
 * 上を向いた。試写は別のモデルを読んでいたので、突き合わせるまで出なかった。
 *
 * 見るのは**表に書いてある名前**だけ。表を直せばここも一緒に動くので、
 * 別に一覧を持たない (持つと必ず片方が古くなる)。
 */
export function missingClips(animations: THREE.AnimationClip[]): string[] {
  const have = new Set(animations.map((clip) => clip.name))
  const want = new Set<string>([
    ...Object.values(LOWER_CLIPS),
    ...Object.values(RELAXED_CLIPS),
    ...Object.values(PISTOL_RELAXED),
  ])
  return [...want].filter((name) => !have.has(name)).sort()
}

/** もう警告した体 (warnMissingClips)。体ごとに 1 度だけ言う */
const warnedSkins = new Set<string>()

/**
 * **無い型をここで言う。** 読んだ時点で分かるのに、黙って代用に落ちていた。
 *
 * 欠けていると、その状態のときだけ別の型が流れる。握りはその型に合わせて
 * 詰めてあるので銃がずれるが、**警告が無いので見た目で気づくしかない** —
 * 雷電の knee_relaxed / knee_ready がそれで、試写が別のモデルを読んでいた
 * ぶん、突き合わせるまで出なかった。
 *
 * 全部のモデルは CI でも見ている (skin.test.ts)。ここは**手元で差し替えた glb が
 * 試験を通る前に**ずれているのを、実体を作る所 (Soldier / RemoteSoldier) で言う。
 * assets.ts の読み込みの所に置いていたが、読み込み (assets) が型の表 (ここ) を読む
 * 向きになり、層が両向きになっていたので移した (2026-11-04)
 */
export function warnMissingClips(skin: string, animations: THREE.AnimationClip[]): void {
  if (warnedSkins.has(skin)) return
  warnedSkins.add(skin)
  const missing = missingClips(animations)
  if (missing.length > 0) {
    console.warn(
      `[モデル] ${skin}.glb に無い型 (${missing.length}): ${missing.join(', ')}\n` +
        '代わりの型で出るので、その姿勢だけ見た目と握りがずれる',
    )
  }
}

/** 走りの 8 方向 */
const RUN_STATES = new Set<Locomotion>(MOVE_DIRECTIONS.map((d) => `run_${d}` as Locomotion))

/**
 * 構えていない間、**上下を同じクリップに揃える姿勢。**
 *
 * 素材が 2 つの家系に分かれていて、腰の向きも傾きも違う。混ぜると差がそのまま
 * 上半身に出る (登録の所に測った値がある)。
 *
 *                 X       Y      Z
 *   idle       -103.1    1.4   39.9   ← 手榴弾のときの下半身
 *   pistol_relaxed -94.5 0.1   43.1   ← そのときの上半身
 *
 * 打ち消し (alignSpineToUpperClip) は**縦軸まわりの捻れだけ**を消して、傾きは
 * 本来の姿勢として残す。なので X の差 8.6° が上体の傾きとして残り、**立って
 * いるだけで右へ 15° ほど傾いて**見えた。上下を同じクリップにすれば差が無くなる。
 */
/**
 * 走りながらの装填・コッキングで、上体を装填の型の腰へ起こし戻す割合 (0 = 捻れだけ揃える、1 = 丸ごと)。
 * 0 では胸が 57° 前へ倒れすぎ (型の胸がもとから立った腰の上で前へ曲がっている)、1 では 22° に起きて
 * 腰と胸の間で折れた。普通に走る時の胸 (41°) に合う所 (alignSpineToUpperClip)
 */
const RUN_HANDLING_UPRIGHT = 0.45
/**
 * しゃがみ移動しながらの装填・コッキング。**負 = 腰の差分をさらに逆へ足して、上体を前へ倒し足す。**
 * しゃがみ走りの型は胸が 76° 前へ倒れているが、装填の型は立って作った物なので、上半身をそちらへ
 * 替えると頭が 5〜10cm 起き上がった (2026-11-19 本人「chrouch run してる時に reload やコッキングすると
 * 上半身が起き上がってる」)。頭の高さで合わせた: しゃがみ走り 0.93m に対して -0.3 で装填 0.92〜0.94m・
 * コッキング 0.99m (前は 0.98〜0.99m / 1.04m)。しゃがみ止まり (crouch_idle) は前へ倒れすぎるので
 * 掛けない (CROUCH_MOVE_STATES)
 */
const CROUCH_HANDLING_UPRIGHT = -0.3
/**
 * しゃがみ止まりで装填・コッキングしている間、上体を前へ倒し足す角度 (lean に足す)。立って作った装填の型へ
 * 上半身を替えると、しゃがみの前傾が抜けて上体が後ろへ反った (2026-11-19 本人「chrouch で run
 * してない時も reload とかするとちょっと上半身そってる」)。背骨の合わせ直し (CROUCH_HANDLING_UPRIGHT) は
 * 長物で効かなかったので、こちらで倒す。
 *
 * **負で前へ倒れる。** しゃがみ止まりの装填では背骨の合わせ直しの後なので、lean の正が後ろへ効く
 * (脱力の relaxedLean とは向きが逆)。最初 +30° を入れて逆に反らせていた (2026-11-20 本人「sniper の
 * cocking / reload 時に上半身が上向いちゃってる」。胸 +10.5°・頭が腰より 13〜16cm 後ろ)。-30° で胸 -29°
 * (しゃがみ止まりは -20〜-33°)、頭は腰より 3〜6cm 前 (名無し、狙撃銃・小銃とも)
 */
const CROUCH_IDLE_HANDLING_LEAN = THREE.MathUtils.degToRad(-30)
const CROUCH_MOVE_STATES = new Set<Locomotion>(MOVE_DIRECTIONS.map((d) => `crouch_${d}` as Locomotion))
const RELAXED_LOWER_STATES = new Set<Locomotion>([...RUN_STATES, 'idle', 'walk'])

/** 脱力中の下半身を引く鍵。**元の状態と、流すクリップの組** */
function relaxedLowerKey(state: Locomotion, clip: string): string {
  return `${state}@${clip}`
}

/**
 * **型そのものが斜めに作られている物**を、腰ごと正面へ回す角度 (rad、左回りが正)。
 *
 * 拳銃・ナイフ・投げ物を持って構えていない時の型 (pistol_relaxed) は、腰が正面から
 * 43° 右へ回っていた (長物の relaxed_idle は 12°)。体ごと斜めに立って見えた
 * (2026-10-10 本人)。胸は腰より 26° 正面寄りなので、腰と胸の真ん中が正面に来る 30°
 */
const CLIP_FACING: Record<string, number> = {
  pistol_relaxed: THREE.MathUtils.degToRad(30),
  // ナイフを立って構えた全身の型。腰が 50° 回った半身 (本人: ナイフを持つと斜め)
  knife_idle: THREE.MathUtils.degToRad(35),
}

/**
 * **上半身の型が斜めの物**を、背骨で正面へ回す角度 (rad、左回りが正)。首と頭は
 * 同じだけ戻して顔を正面に残す。拳銃の構えは上体が右へ回った半身だった
 * (2026-10-10 本人)。銃身は Soldier が照準へ向け直す (weapon.ts の alignBarrel)
 */
const UPPER_FACING: Record<string, number> = {
  // **しゃがみだけ。** 立ちの構えはもとから正面寄りで、同じだけ回すと左へ 45° 回りすぎた
  // (本人 2026-10-10)。撃つ型 (pistol_fire) は立ちでも使うので入れない
  pistol_crouch_aim: THREE.MathUtils.degToRad(25),
}

const AIM_PITCH_CHAIN: { suffix: string; weight: number; yaw: number }[] = [
  // yaw は、しゃがみのときに半身へ構えるための左右の配分。
  // 首から上を負にしてあるのは、子が親の回転を継ぐため。背骨を 0.7 回した
  // ぶんをそのまま戻すので、体は半身でも目線は狙っている方向に残る。
  { suffix: 'Spine', weight: 0.2, yaw: 0.2 },
  { suffix: 'Spine1', weight: 0.25, yaw: 0.25 },
  { suffix: 'Spine2', weight: 0.25, yaw: 0.25 },
  { suffix: 'Neck', weight: 0.15, yaw: -0.35 },
  { suffix: 'Head', weight: 0.15, yaw: -0.35 },
]

/**
 * キャラクターのアニメーション。上半身と下半身を独立したレイヤーとして扱う。
 *
 * 1 つの mixer で複数の action を同時再生すると、同じボーンに対しては重みで
 * 混ざってしまい「上書き」にならない。そこでクリップ自体をボーン単位で分割し、
 * 下半身レイヤーと上半身レイヤーが触るボーンを重複させないことで解決している。
 *
 * これにより「走りながら撃つ」「走りながらリロードする」が両立する。
 */
export class CharacterAnimator {
  /** リロードクリップの尺 (秒)。0 ならクリップが無い */
  readonly reloadDuration: number
  /** 拳銃のリロードの尺 (秒)。0 ならクリップが無い */
  pistolReloadDuration = 0
  /** 刺突クリップの尺 (秒)。0 ならクリップが無い */
  readonly stabDuration: number
  /** 伏せた刺突の尺 (秒)。無ければ 0 */
  readonly proneStabDuration: number
  /** ボルト操作の尺 (秒)。モデル未着なら 0 */
  boltDuration = 0
  /** 登り切る型の尺 (秒)。呼ぶ側が動きの長さに合わせるのに使う */
  climbTopDuration = 0
  /** 吹き飛ばされる尺 (秒)。再生速度を掛けたあとの実際の長さ */
  sweepDuration = 0
  /** 起き上がる尺 (秒)。再生速度を掛けたあとの実際の長さ */
  standDuration = 0
  /** 投擲の尺 (秒)。振りかぶり + 投げ */
  throwDuration = 0
  /** 投げ (後半) の尺 (秒)。手を離れる瞬間をこれに対する割合で測る */
  throwReleaseDuration = 0
  /** 伏せて投げる (後半) の尺 (秒)。型が違うので、放す割合も別に持つ */
  proneThrowReleaseDuration = 0
  /** 振りかぶりで止めているか */
  /**
   * いま流している 2 段の型。振りかぶって止まり、放すと振り切る物。
   *
   * 手榴弾とクレイモアが同じ仕組みを通る。**別々に書くと片方だけ直してずれる** —
   * 実際、刺さる姿勢のドメインルールをサーバーにだけ入れて同じ形の穴を開けた。
   */
  private pair: { windup: string; release: string; held: boolean; whole: boolean } | null = null
  /** 置く型の後半の尺 (秒) */
  setupReleaseDuration = 0
  /** 置く型の速さの倍率 (TRAP MASTERY)。クリップを読む前に決まっていても効くよう持っておく */
  private setupSpeed = 1

  /**
   * 置く型の速さを決める。**振りかぶりも置き切るのも同じ倍率**で速める。
   *
   * 置き切る方は素から SETUP_RELEASE_RATE で流しているので、その上に掛ける。
   * 上下を同じ速さで流す — 片方だけ速めると腰から上と下が離れる。
   */
  /** 刺す型の再生速度 (KNIFE MASTERY)。尺 (stabDuration) はこれで割る */
  stabSpeed = 1

  setStabSpeed(scale: number): void {
    this.stabSpeed = scale
  }

  setSetupSpeed(scale: number): void {
    this.setupSpeed = scale
    for (const [key, base] of [[SETUP_WINDUP_KEY, 1], [SETUP_RELEASE_KEY, SETUP_RELEASE_RATE]] as const) {
      const rate = base * scale
      this.upper.get(key)?.setEffectiveTimeScale(rate)
      this.lower.get(key as Locomotion)?.setEffectiveTimeScale(rate)
    }
    // **実際に流れる秒数**を持つ。クリップの尺をそのまま出すと、速めたぶん
    // 手を離れる時刻が後ろにずれて、置き終わってから物が出る
    const clip = this.upper.get(SETUP_RELEASE_KEY)?.getClip()
    this.setupReleaseDuration = (clip?.duration ?? 0) / (SETUP_RELEASE_RATE * scale)
  }

  /** 吹き飛ばされる型の再生速度 (調整用)。着地の時刻もこれで割る */
  sweepRate = SWEEP_RATE
  /** 起き上がる型の再生速度 (調整用) */
  standRate = STAND_RATE
  /** 起き上がる型の素の長さ (秒)。速度を変えたときに尺を出し直すのに使う */
  private standClipDuration = 0

  /** ローリングの尺 (秒)。0 ならクリップが無い */
  readonly rollDuration: number
  /** 跳び越えの尺 (秒)。型が無ければ 0 */
  readonly vaultDuration: number
  /** 倒れるモーションの尺 (秒)。0 ならクリップが無い */
  readonly deathDuration: number
  /** 怯みモーションの尺 (秒)。0 ならクリップが無い */
  readonly hitDuration: number
  /** ダンボールで敵にぶつかった反応の尺 (秒)。0 ならクリップが無い */
  readonly bumpDuration: number
  /** 伏せへの出入りの尺 (秒)。0 ならクリップが無い */
  readonly proneDownDuration: number = 0
  readonly proneRiseDuration: number = 0
  /** 仰向けからうつ伏せへ転がる尺 (秒)。0 ならクリップが無い */
  readonly proneRollDownDuration: number = 0
  /** 眠っている人を叩く型の尺 (秒)。0 ならクリップが無い */
  readonly patDuration: number = 0
  /** 猫に釘付けになる型の尺 (秒)。解けて戻るのも同じ尺。0 ならクリップが無い */
  readonly trappedDuration: number = 0
  /** 敬礼の尺 (秒)。0 ならクリップが無い */
  readonly saluteDuration: number

  /** 照準角の効き具合。0 で無効、負で反転 */
  aimPitchGain = AIM_PITCH_GAIN

  /**
   * 上半身クリップの座標系ズレをどれだけ打ち消すか (0..1)。
   *
   * 0 = クリップの向きをそのまま使う (relaxed 系は 37° 捻れる)
   * 1 = ズレを完全に除去し、上半身を腰に合わせる
   */
  upperTwistFix = UPPER_TWIST_FIX

  /** しゃがみのときに上半身を右へ旋回させる角度 (rad、調整用) */
  crouchTorsoYaw = CROUCH_TORSO_YAW

  private readonly torsoYawScratch = new THREE.Quaternion()
  /** しゃがみ具合 (0..1)。姿勢の切り替えでいきなり体が振れないよう均す */
  private crouchBlend = 0

  private readonly root: THREE.Object3D
  private readonly mixer: THREE.AnimationMixer
  private readonly lower = new Map<string, THREE.AnimationAction>()
  private readonly upper = new Map<string, THREE.AnimationAction>()

  private locomotion: Locomotion = 'idle'
  /** 前フレームの状態。抜ける側もジャンプならブレンドを速いままにする */
  private previousLocomotion: Locomotion = 'idle'
  private upperState: UpperState = 'stance'
  /** 上昇クリップの尺 (秒)。実際の上昇時間に合わせて再生速度を出すのに使う */
  private jumpUpDuration = 0
  /** 落下ループの尺 (秒)。落下時間に合わせて再生速度を出すのに使う */
  private jumpLoopDuration = 0
  /** 現在の移動速度 (m/s)。クリップの再生速度補正の分母になる */
  private moveSpeed: number
  /** 各レイヤーの現在の重み。合計が必ず 1 になるよう正規化してから action に流す */
  private readonly lowerWeights = new Map<string, number>()
  /** 下半身に実際に流しているクリップの名前。上下が同じかを見るのに使う */
  private readonly lowerClipNames = new Map<string, string>()
  private readonly upperWeights = new Map<string, number>()

  /** 照準の上下 (rad)。構えを解いた瞬間に体が跳ねないよう、目標へ補間して追う */
  private aimPitchTarget = 0
  private aimPitch = 0
  /** 首の向き (体の正面からの差、rad)。目標と均した値 */
  private lookYawTarget = 0
  private lookYaw = 0
  /**
   * 背骨の各ボーンにおける「キャラの右方向」を、そのボーンのローカル座標で表したもの。
   * 曲げる軸そのもの。ボーンの向きは骨格ごとに違うので、決め打ちせず構えのポーズから求める。
   */
  private aimAxes: AimAxis[] | null = null

  /** 腰のボーンと、構えの基準になる向き。移動クリップの捻れをここへ戻す */
  private hipsBone: THREE.Bone | null = null
  private readonly uprightHips = new THREE.Quaternion()
  private readonly hipsBase = new THREE.Quaternion()
  /** いま掛けている向きの補正 (rad、CLIP_FACING)。型が変わる時は寄せて切り替える */
  private facingFix = 0
  /** いま掛けている上半身の向きの補正 (rad、UPPER_FACING) */
  private upperFacing = 0
  private hipsCaptured = false
  /**
   * 上半身クリップごとの腰の回転トラック。
   *
   * 上半身と下半身を別のクリップから取ると、背骨は自分のクリップの腰を前提に
   * 角度が付いているのに、実際には別のクリップの腰の上に乗る。その差を打ち消す。
   *
   * 先頭フレームの値ではなく**トラックそのもの**を持つ。刺突はクリップ内で腰が
   * 65° 振れるので、1 点を基準にすると振れた分がそのまま背骨の捻れとして出る。
   * (静止系は腰がほぼ動かないので、以前は問題として現れなかった)
   */
  private readonly upperHipsTracks = new Map<string, THREE.QuaternionKeyframeTrack>()
  /**
   * 上半身クリップごとの、そのクリップ自身の腰の基準 (先頭フレーム)。
   *
   * クリップは同じ骨格でも、作られた向きが揃っているとは限らない。実測では
   * relaxed_idle / relaxed_run の腰が他のクリップより 31° 回っていた
   * (idle -40.2° に対して -9.1° / -5.7°)。この差はポーズではなく
   * 「そのクリップの座標系」なので、上半身へ持ち込んではいけない。
   */
  private readonly upperHipsNeutrals = new Map<string, THREE.Quaternion>()
  /**
   * 上半身レイヤーのキーごとの、元になったクリップ名。
   *
   * 下半身と同じクリップから取っている場合 (刺突・ローリング・座り・sneak など
   * 全身で 1 つの型を持つもの) は、上下の間に食い違いが存在しないので
   * 腰の補正を掛けてはいけない。掛けると、そのクリップ固有の腰の向きを
   * リグの基準へ引き戻す動きが、そのまま上半身の捻れになる。
   */
  private readonly upperClipNames = new Map<string, string>()
  /** idle から腰の基準が取れたか。取れていなければ載せ替えはしない */
  private uprightHipsKnown = false
  private readonly neutralScratch = new THREE.Quaternion()
  private readonly rebaseScratch = new THREE.Quaternion()
  private hipsUp: THREE.Vector3 | null = null
  /** 取り除く前のルートモーション。位置に使うクリップだけ控えておく */
  private readonly rootMotion = new Map<string, RootMotionTrack>()
  /** 前フレームに読んだルートモーションの値。差分を出すのに使う */
  private readonly lastRootSample = new THREE.Vector3()
  private rootSampleValid = false
  /** 足の高さを測った型 (FOOT_RISE_CLIPS)。型の名前から */
  private readonly footRises = new Map<string, FootRise>()
  /** 乗る型 (vault_up) の焼かれた移動に掛ける倍率。playVault で決まる */
  private vaultUpReach = 1
  /** 前回どこまで再生していたか。頭へ戻ったのを見つけるのに使う */
  private lastRootTime = 0
  /** 骨格のスケール (Armature の 0.01)。トラックの単位をメートルに直すのに使う */
  private skeletonScale = 0
  private readonly referenceHips = new THREE.Quaternion()
  private readonly sampleScratch = new THREE.Quaternion()
  private spineBone: THREE.Bone | null = null
  /** 頭ボーン。カメラの注視点をアニメーションの姿勢から決めるのに使う */
  private headBone: THREE.Bone | null = null
  /** 首へねじれを分ける骨と、頭の元の向き (NECK_SHARE) */
  private neckShare: { neck: THREE.Bone; head: THREE.Bone; headRest: THREE.Quaternion } | null = null
  private readonly neckDelta = new THREE.Quaternion()
  private readonly neckHalf = new THREE.Quaternion()
  private readonly neckMove = new THREE.Quaternion()
  private readonly neckEuler = new THREE.Euler()
  private headResolved = false
  /** 構えているか (目標) と、実際に効いている補正量 (0..1) */
  private aiming = false
  private hipSquare = 0
  /** 非構え時の前傾。切り替わりで跳ねないよう補間して追う */
  relaxedLean = RELAXED_LEAN
  /** 構えたときに上体を起こす量 (rad)。姿勢ごと。?aimlevel= で触れる */
  aimLevel = { ...AIM_LEVEL }
  /**
   * 手にある銃の**上体の起こし** (rad、weapon.ts の aimLift)。aimLevel に足す。
   * しゃがんで構えた型は銃によって 30° 以上下を向くので、大半は上体を起こして
   * 取り返す — 両手ごと上がるので左手が銃から離れない。残りは銃を回す (aimTrim)
   */
  gunLift = { stand: 0, crouch: 0 }
  /**
   * いま掛けている起こし。**背骨 3 本だけを起こし、首と頭は同じだけ戻す** —
   * 照準の曲げ (首と頭にも配る) に乗せていた頃は、しゃがみで頭まで上を向いて
   * 上目遣いになった (2026-10-10 本人)。腕は背骨に乗るので、起こしは全部銃に届く
   */
  private gunLiftNow = 0
  private lean = 0
  /** ダンボールを被っているか。前傾を深くして頭を下げる */
  private boxed = false
  /** 敬礼を保っているか。手を挙げた位置で再生を止める */
  private saluteHeld = false

  private readonly scratchVector = new THREE.Vector3()
  /** 根元の位置を 2 点同時に読むときの 2 つ目 (consumeRootMotion の早回し) */
  private readonly scratchVector2 = new THREE.Vector3()
  private readonly scratchQuat = new THREE.Quaternion()
  private readonly scratchRotation = new THREE.Quaternion()

  private readonly onFinished = (event: { action: THREE.AnimationAction }) => {
    // ワンショット (リロード) が終わったら構えに戻す
    const finished = event.action
    /*
     * **倒れていたら戻さない。**
     *
     * 死ぬ直前に流していた型 (受け身・転がり・刺突…) は、死んだあとも尺の
     * 分だけ動き続けて終わる。その「終わった」で構えへ戻すと、**死体の
     * 上半身だけが銃を構え直す**。落下の受け身 (1.67 秒) は死んでから終わる
     * ことが多いので、そこで必ず出ていた。
     */
    if (this.upperState === 'death') return
    // 跳び越えの姿のまま落ちている。型が終わっても最後の姿で留める (releaseVaultFall まで)
    if (this.vaultFallHeld && finished === this.upper.get(this.vaultFallHeld === 'vault' ? VAULT_KEY : VAULT_UP_KEY)) return

    /*
     * **いま上半身を動かしている物が終わったときだけ畳む。**
     *
     * 終わったのが何かを見ずに、下の一覧に載っていれば畳んでいた。**前の型が
     * 残ったまま終わると、後から始めた型まで一緒に畳まれる。**
     *
     * 高い所から落ちると下半身だけ回る、という形で出た。着地の 0.22 秒後に
     * **前の回避ローリング**が終わり、その通知で受け身の上半身が構えへ戻る。
     * 下半身は locomotion で決まるので受け身のまま残り、腰から上だけが
     * 銃を構え直して見える。
     *
     * 一覧を足し引きしても直らない — 載っている型はどれも同じ踏み方をする。
     * **持ち主かどうか**を見るのが筋で、それは今どの鍵が選ばれているかで分かる。
     */
    if (finished !== this.upper.get(this.resolveUpperKey())) return

    // 倒れたときだけは戻さない。最終ポーズのまま留める。
    if (
      finished === this.upper.get(RELOAD_KEY) ||
      finished === this.upper.get(PISTOL_RELOAD_KEY) ||
      finished === this.upper.get(PRONE_RELOAD_KEY) ||
      finished === this.upper.get(STAB_KEY) ||
      finished === this.upper.get(PRONE_STAB_KEY) ||
      finished === this.upper.get(ROLL_KEY) ||
      finished === this.upper.get(HARD_LAND_KEY) ||
      finished === this.upper.get(VAULT_KEY) ||
      finished === this.upper.get(VAULT_UP_KEY) ||
      // hang_drop はここに無い。終わっても掴んだまま (endHang で戻す)
      finished === this.upper.get(HANG_CLIMB_KEY) ||
      finished === this.upper.get(BUMP_KEY) ||
      finished === this.upper.get(PRONE_DOWN_KEY) ||
      finished === this.upper.get(PRONE_RISE_KEY) ||
      finished === this.upper.get(PRONE_ROLL_DOWN_KEY) ||
      finished === this.upper.get(PAT_KEY) ||
      // 戻り切った。釘付け (TRAPPED_KEY) はここに入れない — 終わっても手を伸ばしたまま止まる
      finished === this.upper.get(TRAPPED_OUT_KEY) ||
      finished === this.upper.get(HIT_KEY) ||
      finished === this.upper.get(SALUTE_KEY) ||
      finished === this.upper.get(BOLT_KEY) ||
      finished === this.upper.get(PRONE_BOLT_KEY) ||
      finished === this.upper.get(SWEEP_KEY) ||
      finished === this.upper.get(THROWN_KEY) ||
      finished === this.upper.get(ROLL_FALL_KEY) ||
      finished === this.upper.get(SWEEP_SHOTGUN_KEY) ||
      finished === this.upper.get(CQC_THROW_KEY) ||
      finished === this.upper.get(CQC_MISS_KEY) ||
      // 空振りのフックを振り抜いた (投げならその前に投げの型へ移っている)
      finished === this.upper.get(CQC_HOOK_KEY) ||
      finished === this.upper.get(STAND_KEY) ||
      finished === this.upper.get(THROW_RELEASE_KEY) ||
      // 伏せの振り切りも。戻さないと投げの状態のまま残り、構えを押したままの次の
      // ピンが抜けなかった (throwFollowingThrough が立ったまま)
      finished === this.upper.get(PRONE_THROW_RELEASE_KEY) ||
      finished === this.upper.get(SETUP_RELEASE_KEY)
    ) {
      this.upperState = 'stance'
    }
  }

  constructor(root: THREE.Object3D, clips: THREE.AnimationClip[], moveSpeed: number) {
    this.root = root
    this.moveSpeed = moveSpeed
    this.mixer = new THREE.AnimationMixer(root)
    // 頭の元の向きは型を流す前に控える (NECK_SHARE)
    const neck = findBoneBySuffix(root, 'Neck')
    const head = findBoneBySuffix(root, 'Head')
    if (neck && head && head.parent === neck) this.neckShare = { neck, head, headRest: head.quaternion.clone() }

    const rootBone = findRootBone(root)
    if (!rootBone) {
      console.warn('[Animator] ルートボーンが見つからない。ルートモーションを除去できない')
    }

    // 腰の水平位置をどこに揃えるか。
    //
    // クリップごとに腰の原点が違う (実測: idle は 3.11、寝ている sweep は -0.18、
    // 起き上がる stand_front は -60.51)。それぞれの 0 フレーム目で潰すと、
    // クリップが切り替わった瞬間に体がその差だけ動く。実際に起きた:
    // 起き上がりで 60cm 後ろへ跳び、立ち終わって idle へ戻るときに前へ滑った。
    //
    // 全部を idle の原点へ揃える。位置はコード側が権威なので、
    // クリップが腰をどこに置いていたかは持ち込ませない。
    const restBase = rootBone ? hipsRestOf(clips, LOWER_CLIPS.idle, rootBone.name) : null

    const byName = new Map<string, THREE.AnimationClip>()
    for (const clip of clips) {
      // 取り除く前に控える。後からでは値が潰れている。
      // クリップは全員で共有しているので、控えも共有の置き場に持つ。
      // ここで自分の Map にだけ控えると、2 人目は潰れたあとを控えてしまう。
      if (rootBone && (ROOT_MOTION_CLIPS.has(clip.name) || DEATH_SLIDE_CLIPS.has(clip.name))) {
        let stored = rootMotionStore.get(clip)
        if (!stored) {
          const track = clip.tracks.find(
            (t) => t.name.endsWith('.position') && sameNode(t.name, rootBone.name),
          )
          if (track) {
            stored = {
              times: Float32Array.from(track.times),
              values: Float32Array.from(track.values),
            }
            rootMotionStore.set(clip, stored)
          }
        }
        if (stored) this.rootMotion.set(clip.name, stored)
      }
      if (rootBone && FOOT_RISE_CLIPS.has(clip.name) && !footRiseStore.has(clip)) {
        const measured = measureFootRise(root, clip, rootBone)
        if (measured) footRiseStore.set(clip, measured)
      }
      if (rootBone) {
        stripRootMotion(
          clip,
          rootBone.name,
          restBase,
          SIDEWAYS_CLIPS.has(clip.name),
          VERTICAL_STRIP_CLIPS.has(clip.name)
            ? verticalResidual(clip, rootBone.name, restBase, VERTICAL_END_POSE[clip.name], clips)
            : undefined,
        )
        const foot = footRiseStore.get(clip)
        if (foot && restBase) {
          keepKneeBend(clip, rootBone.name, restBase.z, foot)
          // 流すのは上下に分けた写し (splitClip) なので、型からは引けない。名前で持つ
          this.footRises.set(clip.name, foot)
        }
      }
      byName.set(clip.name, clip)
    }

    // 構え中に腰を戻す先として、idle の腰の向きを控えておく
    const uprightClip = byName.get(LOWER_CLIPS.idle)
    const uprightTrack = uprightClip?.tracks.find(
      (t) => t.name.endsWith('.quaternion') && rootBone && sameNode(t.name, rootBone.name),
    )
    if (rootBone && uprightTrack) {
      const v = uprightTrack.values
      this.hipsBone = rootBone
      this.uprightHips.set(v[0], v[1], v[2], v[3])
      this.uprightHipsKnown = true
    } else {
      console.warn('[Animator] 腰の基準姿勢が取れない。構え中の腰の補正は効かない')
    }

    // --- 下半身レイヤー ---
    for (const state of Object.keys(LOWER_CLIPS) as Locomotion[]) {
      const clip = byName.get(LOWER_CLIPS[state])
      if (!clip) {
        console.warn(`[Animator] クリップが無い: ${LOWER_CLIPS[state]}`)
        continue
      }
      const action = this.mixer.clipAction(splitClip(clip, 'lower'))
      if (ONE_SHOT_LOWER.has(state)) {
        action.setLoop(THREE.LoopOnce, 1)
        action.clampWhenFinished = true
      }
      // 上昇時間に合わせて速度を変えるので尺を控えておく
      if (state === 'jump_up') this.jumpUpDuration = clip.duration
      if (state === 'jump_loop') this.jumpLoopDuration = clip.duration
      this.lower.set(state, action)
      this.lowerClipNames.set(state, clip.name)
    }
    // CQC の出だしのフック。体の状態 (locomotion) ではなく cqc_throw / cqc_miss の頭に流す型なので表の外
    const hook = byName.get(CQC_HOOK_KEY)
    if (hook) {
      const action = this.mixer.clipAction(splitClip(hook, 'lower'))
      action.setLoop(THREE.LoopOnce, 1)
      action.clampWhenFinished = true
      this.lower.set(CQC_HOOK_KEY, action)
      this.lowerClipNames.set(CQC_HOOK_KEY, hook.name)
    }

    /*
     * **構えていない間の下半身。上半身と同じクリップから取る。**
     *
     * 素材は 2 つの家系に分かれている。8 方向の走り (run_f …) と idle は腰を
     * 振って作られていて (run_f −39.3°、run_r −66.6°、idle −48.2°)、その振れを
     * **自分の上半身が戻している。** 脱力の型 (relaxed_run −6.9° / run_unarmed
     * −0.0°) は正面向きで作られている。
     *
     * 混ぜると戻しだけが消えて、上半身が振れた角度そのまま捻れる — 走ると
     * 上半身が右へ 45° 向く、という形で出ていた。
     *
     * **構えている間は 8 方向が要る** (体は照準を向いたまま横へ動く) が、
     * 脱力中は体が進行方向を向くので前走りしか使わない。だから脱力の間だけ
     * 上下を同じクリップにする。上下が同じなら向きの補正も要らなくなる。
     */
    for (const [state, name] of [
      ...Object.entries(RELAXED_CLIPS).map(([k, v]) => [k, v] as const),
      ...Object.entries(PISTOL_RELAXED).map(([k, v]) => [k, v] as const),
      // 銃ごとの脱力の型も上下そろえる。上だけ差し替えると背骨の打ち消しが上体を回し、
      // Blender で詰めた持ち方から右手が 10cm 外れた (P90、2026-11-15)
      ...Object.values(WEAPON_RELAXED).flatMap((table) => Object.entries(table).map(([k, v]) => [k, v as string] as const)),
      // 銃ごとの構えの型も、止まっている間は下半身まで (OWN_AIM_LOWER の注)
      ...Object.values(WEAPON_AIM).map((v) => ['idle', v] as const),
      ...Object.values(WEAPON_CROUCH_AIM).map((v) => ['crouch_idle', v] as const),
    ]) {
      // 銃ごとの型はしゃがみ (crouch_idle) もそろえる。持ち方ごと全身で詰めた 1 枚なので
      // 下半身にも流すのは止まっている時だけ (OWN_LOWER_STATES)。伏せは上半身だけ (WEAPON_PRONE_AIM の注)
      const own = (OWN_LOWER_STATES.has(state as Locomotion)
        && Object.values(WEAPON_RELAXED).some((table) => (table as Record<string, string>)[state] === name))
        || ownAimLowerName(state as Locomotion, name)
      if (!own && !RELAXED_LOWER_STATES.has(state as Locomotion)) continue
      const clip = byName.get(name)
      const key = relaxedLowerKey(state as Locomotion, name)
      if (!clip || this.lower.has(key)) continue
      const action = this.mixer.clipAction(splitClip(clip, 'lower', key))
      action.play()
      if (POSE_ONLY_CLIPS.has(clip.name)) action.setEffectiveTimeScale(0)
      this.lower.set(key, action)
      this.lowerClipNames.set(key, clip.name)
    }
    /*
     * **ナイフの構えは上半身だけ。** 立ち止まっても動いても、上半身は knife_idle、脚は立ち・走りの型
     * (2026-10-30 本人「knife かかえて動いてる時の格好と静止してる時でなんか違う」→ 動いている時の形に揃える)。
     * 前は立ち止まった間だけ全身をこの型にしていて、半身の構え (腰が 90° 横) と、動いた時の正面向きの
     * 構えで格好が変わっていた
     */

    // --- 上半身レイヤー ---
    // 構えは idle の上半身。移動中も銃を構えた姿勢を保つ。
    const registerUpper = (key: string, clip: THREE.AnimationClip): THREE.AnimationAction => {
      const action = this.mixer.clipAction(splitClip(clip, 'upper', key))
      // 姿勢だけのクリップは頭で止める。回すと震える (POSE_ONLY_CLIPS の注)
      if (POSE_ONLY_CLIPS.has(clip.name)) action.setEffectiveTimeScale(0)
      this.upper.set(key, action)
      // この上半身が本来乗るはずの腰の動き。下半身が別クリップでもズレを消せる
      this.upperClipNames.set(key, clip.name)
      const hips = rootBone && hipsTrackOf(clip, rootBone.name)
      if (hips) {
        this.upperHipsTracks.set(key, hips)
        const v = hips.values
        this.upperHipsNeutrals.set(key, new THREE.Quaternion(v[0], v[1], v[2], v[3]))
      }
      return action
    }

    const aim = byName.get('idle')
    if (aim) registerUpper(AIM_KEY, aim)
    const knife = byName.get('knife_idle')
    if (knife) registerUpper(KNIFE_KEY, knife)

    // しゃがみの構え。**脱力と同じ 1 本の両端から取る** (RELAXED_CLIPS の注)
    const crouchAim = byName.get('knee_ready') ?? byName.get('crouch_aim')
    if (crouchAim) registerUpper(CROUCH_AIM_KEY, crouchAim)

    // 拳銃の構えと発砲。無ければライフルの型で代用される
    for (const [key, name] of [
      [PISTOL_AIM_KEY, 'pistol_aim'],
      [PISTOL_CROUCH_AIM_KEY, 'pistol_crouch_aim'],
      [PISTOL_FIRE_KEY, 'pistol_fire'],
    ] as const) {
      const clip = byName.get(name)
      if (clip) registerUpper(key, clip)
    }

    // 拳銃のリロード。1 回きりで、終わったら構えに戻る
    const pistolReload = byName.get('pistol_reload')
    if (pistolReload) {
      const action = registerUpper(PISTOL_RELOAD_KEY, pistolReload)
      action.setLoop(THREE.LoopOnce, 1)
      action.clampWhenFinished = true
      action.setEffectiveTimeScale(PISTOL_RELOAD_RATE)
    }
    this.pistolReloadDuration = (pistolReload?.duration ?? 0) / PISTOL_RELOAD_RATE

    // 拳銃を提げているときの姿勢。移動状態ごとに引き分ける
    for (const [state, clipName] of Object.entries(PISTOL_RELAXED) as [Locomotion, string][]) {
      const clip = byName.get(clipName)
      if (clip) registerUpper(pistolKey(state), clip)
    }

    for (const [weapon, clipName] of Object.entries(WEAPON_CROUCH_AIM)) {
      const clip = byName.get(clipName)
      if (clip) registerUpper(weaponCrouchAimKey(weapon), clip)
    }
    for (const [weapon, clipName] of Object.entries(WEAPON_PRONE_AIM)) {
      const clip = byName.get(clipName)
      if (clip) registerUpper(weaponProneAimKey(weapon), clip)
    }
    // 銃ごとの構えの型 (WEAPON_AIM)。体に無ければ共通の構え
    for (const [weapon, clipName] of Object.entries(WEAPON_AIM)) {
      const clip = byName.get(clipName)
      if (clip) registerUpper(weaponAimKey(weapon), clip)
    }
    // 銃ごとの構えていない型 (WEAPON_RELAXED)。体に無ければ共通の型へ落ちる
    for (const [weapon, table] of Object.entries(WEAPON_RELAXED)) {
      for (const [state, clipName] of Object.entries(table) as [Locomotion, string][]) {
        const clip = byName.get(clipName)
        if (clip) registerUpper(weaponRelaxedKey(weapon, state), clip)
      }
    }

    // 構えていないときは銃を下ろした姿勢。移動状態ごとに別のクリップを使う。
    for (const [state, clipName] of Object.entries(RELAXED_CLIPS) as [Locomotion, string][]) {
      const clip = byName.get(clipName)
      if (clip) registerUpper(relaxedKey(state), clip)
    }

    // 傾きは途中で止めた 1 枚。止めておく型 (FROZEN_CLIPS) なので、ここで置いた時刻から動かない
    for (const [state, at] of Object.entries(LEAN_POSE_AT) as [Locomotion, number][]) {
      for (const action of [this.lower.get(state), this.upper.get(relaxedKey(state))]) {
        if (!action) continue
        action.time = Math.min(at, action.getClip().duration)
        action.setEffectiveTimeScale(0)
      }
    }

    /*
     * 表に無い姿勢は、**下半身と同じクリップ**で埋める。
     *
     * 埋めないと構えの型 (AIM_KEY) が出る。上半身に専用の口を持つ姿勢
     * (倒れる・転がる・受け身) でも、**状態が先に終わって姿勢だけ残る**間は
     * ここへ落ちるので、構えていないのに銃を構えて見えた。
     *
     * 表に書くのは「下半身と違うクリップを使いたいとき」だけでよくなる。
     * **姿勢を足すたびに 2 つの表へ書き足す**という段取りが要らない。
     */
    for (const state of Object.keys(LOWER_CLIPS) as Locomotion[]) {
      const key = relaxedKey(state)
      if (this.upper.has(key)) continue
      const clip = byName.get(LOWER_CLIPS[state])
      if (!clip) continue
      const action = registerUpper(key, clip)
      /*
       * 一度きりの姿勢は繰り返さない。
       *
       * 埋めた action は常時流れている (全 action を再生しておく作り) ので、
       * 繰り返すと**下半身が終わりで止まっている間に上半身だけ頭へ戻る**。
       */
      if (ONE_SHOT_LOWER.has(state)) {
        action.setLoop(THREE.LoopOnce, 1)
        action.clampWhenFinished = true
      }
    }

    const fire = byName.get('fire')
    if (fire) registerUpper(FIRE_KEY, fire)

    /*
     * 長物の装填は **Blender の 74 コマ目で切る。** その先は手を AK のような長物の
     * 構えへ揃え直す動きで、今の P90 などの持ち方と合わない (本人 2026-11-18「74 コマ目くらいで切って
     * いい…それ以降は AK のような長もの武器の構えに手を揃えるから」)。切った後は構えの型へ混ぜて戻る
     */
    const reloadFull = byName.get('reload')
    const reload = reloadFull ? THREE.AnimationUtils.subclip(reloadFull, 'reload', 0, RELOAD_END_FRAME, RELOAD_FPS) : undefined
    if (reload) {
      const action = registerUpper(RELOAD_KEY, reload)
      action.setLoop(THREE.LoopOnce, 1)
      action.clampWhenFinished = true
    }
    this.reloadDuration = reload?.duration ?? 0

    for (const [key, name] of [
      [SWEEP_KEY, 'sweep'],
      [THROWN_KEY, 'cqc_thrown'],
      [ROLL_FALL_KEY, 'hit2back'],
      [SWEEP_SHOTGUN_KEY, 'sweep_shotgun'],
      [STAND_KEY, STAND_CLIP],
    ] as const) {
      const clip = byName.get(name)
      if (!clip) continue
      const action = registerUpper(key, clip)
      action.setLoop(THREE.LoopOnce, 1)
      // 倒れた姿勢 / 立った姿勢のまま留める。次の動作が引き取る
      action.clampWhenFinished = true
    }
    // 着地までの時間。全体の尺ではない (寝てから整える尺が後ろに付いている)
    this.standClipDuration = byName.get(STAND_CLIP)?.duration ?? 0
    this.refreshKnockdownRates()

    // 振りかぶりは**終わった所で止まる**。それが保持の姿勢になる
    const windup = byName.get(THROW_WINDUP_KEY)
    if (windup) {
      const action = registerUpper(THROW_WINDUP_KEY, windup)
      action.setLoop(THREE.LoopOnce, 1)
      action.clampWhenFinished = true
    }
    const release = byName.get(THROW_RELEASE_KEY)
    if (release) {
      const action = registerUpper(THROW_RELEASE_KEY, release)
      action.setLoop(THREE.LoopOnce, 1)
      action.clampWhenFinished = true
    }
    this.throwDuration = (windup?.duration ?? 0) + (release?.duration ?? 0)
    this.throwReleaseDuration = release?.duration ?? 0

    // 伏せたまま投げる型。**立ちと同じ 2 段**なので同じ扱いで登録する。
    // 無ければ立ちの型へ落ちる (playThrow が持っているかを見る)
    for (const key of [PRONE_THROW_WINDUP_KEY, PRONE_THROW_RELEASE_KEY]) {
      const clip = byName.get(key)
      if (!clip) continue
      const action = registerUpper(key, clip)
      action.setLoop(THREE.LoopOnce, 1)
      action.clampWhenFinished = true
    }
    this.proneThrowReleaseDuration = byName.get(PRONE_THROW_RELEASE_KEY)?.duration ?? 0

    // クレイモアも同じ 2 段。**同じ仕組みを通す** — 別々に書くと、
    // 片方だけ直したときに静かにずれる
    for (const key of [SETUP_WINDUP_KEY, SETUP_RELEASE_KEY]) {
      const clip = byName.get(key)
      if (!clip) continue
      const action = registerUpper(key, clip)
      action.setLoop(THREE.LoopOnce, 1)
      action.clampWhenFinished = true
      // 上下を同じ速さで流す。片方だけ速めると腰から上と下が離れる
      if (key === SETUP_RELEASE_KEY) {
        action.setEffectiveTimeScale(SETUP_RELEASE_RATE)
        this.lower.get(key as Locomotion)?.setEffectiveTimeScale(SETUP_RELEASE_RATE)
      }
    }
    this.setSetupSpeed(this.setupSpeed)

    const bolt = byName.get('bolt')
    if (bolt) {
      const action = registerUpper(BOLT_KEY, bolt)
      action.setLoop(THREE.LoopOnce, 1)
      action.clampWhenFinished = true
    }
    this.boltDuration = bolt?.duration ?? 0

    const stab = byName.get('stab')
    if (stab) {
      const action = registerUpper(STAB_KEY, stab)
      action.setLoop(THREE.LoopOnce, 1)
      action.clampWhenFinished = true
    }
    this.stabDuration = stab?.duration ?? 0

    /*
     * 伏せた刺突。**1 本の型を 2 通りに使う。**
     * 刺すときは頭から流し、伏せてナイフを構えている間は頭の 1 枚で止める
     * (prone_fire を構えと発砲に分けているのと同じ形)。構えは下半身も同じ
     * 1 枚から取って全身にする (resolveLowerKey)。
     */
    const proneStab = byName.get('prone_stab')
    if (proneStab) {
      const action = registerUpper(PRONE_STAB_KEY, proneStab)
      action.setLoop(THREE.LoopOnce, 1)
      action.clampWhenFinished = true
      registerUpper(PRONE_KNIFE_KEY, proneStab).setEffectiveTimeScale(0)
      const key = relaxedLowerKey('prone_idle', PRONE_KNIFE_KEY)
      const lower = this.mixer.clipAction(splitClip(proneStab, 'lower', key))
      lower.setEffectiveTimeScale(0)
      lower.play()
      this.lower.set(key, lower)
      this.lowerClipNames.set(key, proneStab.name)
    }
    this.proneStabDuration = proneStab?.duration ?? 0

    const roll = byName.get('roll')
    if (roll) {
      const action = registerUpper(ROLL_KEY, roll)
      action.setLoop(THREE.LoopOnce, 1)
      action.clampWhenFinished = true
    }
    this.rollDuration = roll?.duration ?? 0

    const hardLand = byName.get('hard_land')
    if (hardLand) {
      const action = registerUpper(HARD_LAND_KEY, hardLand)
      action.setLoop(THREE.LoopOnce, 1)
      action.clampWhenFinished = true
    }

    const vault = byName.get('vault')
    if (vault) {
      const action = registerUpper(VAULT_KEY, vault)
      action.setLoop(THREE.LoopOnce, 1)
      action.clampWhenFinished = true
    }
    this.vaultDuration = vault?.duration ?? 0

    const vaultUp = byName.get('vault_up')
    if (vaultUp) {
      const action = registerUpper(VAULT_UP_KEY, vaultUp)
      action.setLoop(THREE.LoopOnce, 1)
      action.clampWhenFinished = true
    }

    for (const [key, name] of [
      [HANG_DROP_KEY, 'hang_drop'],
      [HANG_CLIMB_KEY, 'hang_climb'],
      [HANG_LEFT_KEY, 'hang_left'],
      [HANG_RIGHT_KEY, 'hang_right'],
      [CQC_THROW_KEY, 'cqc_throw'],
      [CQC_MISS_KEY, 'cqc_miss'],
      [CQC_HOOK_KEY, 'cqc_hook'],
    ] as const) {
      const clip = byName.get(name)
      if (!clip) continue
      const action = registerUpper(key, clip)
      action.setLoop(THREE.LoopOnce, 1)
      action.clampWhenFinished = true
    }

    const proneReload = byName.get('prone_reload')
    if (proneReload) {
      const action = registerUpper(PRONE_RELOAD_KEY, proneReload)
      action.setLoop(THREE.LoopOnce, 1)
      action.clampWhenFinished = true
    }

    const proneFire = byName.get('prone_fire')
    if (proneFire) {
      // 構えは頭で止めた 1 枚。撃つほうは流す
      registerUpper(PRONE_AIM_KEY, proneFire).setEffectiveTimeScale(0)
      registerUpper(PRONE_FIRE_KEY, proneFire)
    }

    const proneBolt = byName.get('prone_bolt')
    if (proneBolt) {
      const action = registerUpper(PRONE_BOLT_KEY, proneBolt)
      /*
       * **一度きり。** 付け忘れると回り続ける (永遠にコッキングする)。
       *
       * UPPER_ONE_SHOT は「起動時に play するか」を決めているだけで、
       * ループの設定はここで個別に書く決まりになっている。
       */
      action.setLoop(THREE.LoopOnce, 1)
      action.clampWhenFinished = true
    }

    for (const [key, name] of [
      [PRONE_DOWN_KEY, 'prone_down'],
      [PRONE_RISE_KEY, 'prone_rise'],
      [PRONE_ROLL_DOWN_KEY, 'prone_roll_down'],
      [PAT_KEY, 'pat'],
    ] as const) {
      const clip = byName.get(name)
      if (!clip) continue
      const action = registerUpper(key, clip)
      action.setLoop(THREE.LoopOnce, 1)
      action.clampWhenFinished = true
      // **流す速さで割った尺**を持つ。動けない時間を絵と一致させるため
      if (key === PRONE_DOWN_KEY) this.proneDownDuration = clip.duration
      else if (key === PRONE_ROLL_DOWN_KEY) this.proneRollDownDuration = clip.duration
      else if (key === PAT_KEY) this.patDuration = clip.duration
      else this.proneRiseDuration = clip.duration / PRONE_RISE_RATE
    }

    // 猫に釘付け。同じ型から 2 つ (順に流して止める・逆に流して戻る)
    const trapped = byName.get('trapped')
    if (trapped) {
      for (const key of [TRAPPED_KEY, TRAPPED_OUT_KEY]) {
        const action = registerUpper(key, trapped)
        action.setLoop(THREE.LoopOnce, 1)
        action.clampWhenFinished = true
      }
      this.trappedDuration = trapped.duration
    }
    // 撫で続ける型は繰り返す (止まっている 6 秒の間ずっと)
    const treat = byName.get('treat_cat')
    if (treat) registerUpper(TRAPPED_HOLD_KEY, treat)

    const bump = byName.get('bump')
    if (bump) {
      const action = registerUpper(BUMP_KEY, bump)
      action.setLoop(THREE.LoopOnce, 1)
      action.clampWhenFinished = true
    }
    this.bumpDuration = bump?.duration ?? 0

    // 梯子。登りは輪、登り切るのは一度きり
    const climb = byName.get('climb')
    if (climb) registerUpper(CLIMB_KEY, climb)
    const climbTop = byName.get('climb_top')
    if (climbTop) {
      const action = registerUpper(CLIMB_TOP_KEY, climbTop)
      action.setLoop(THREE.LoopOnce, 1)
      action.clampWhenFinished = true
    }
    this.climbTopDuration = climbTop?.duration ?? 0

    for (const [key, name] of [
      [DEATH_FRONT_KEY, 'death_front'],
      [DEATH_BACK_KEY, 'death_back'],
      // 伏せたまま倒された。**向きは無い** — 既にその向きで寝ている
      [PRONE_DEATH_KEY, 'prone_death'],
      // しゃがんだまま正面から倒された。後ろへ崩れる
      [CROUCH_DEATH_KEY, 'crouch_death'],
      // 眠り。倒れる型と同じで、最後の姿勢のまま留める
      [SLEEP_KEY, 'sleep'],
    ] as const) {
      const clip = byName.get(name)
      if (!clip) continue
      const action = registerUpper(key, clip)
      action.setLoop(THREE.LoopOnce, 1)
      // 倒れた姿勢のまま留める。ここを緩めると死体が立ち上がる
      action.clampWhenFinished = true
    }

    const death = byName.get('death')
    if (death) {
      const action = registerUpper(DEATH_KEY, death)
      action.setLoop(THREE.LoopOnce, 1)
      // 倒れた姿勢のまま留める。ここを緩めると死体が立ち上がる。
      action.clampWhenFinished = true
    }

    const away = byName.get('away')
    if (away) {
      const action = registerUpper(AWAY_KEY, away)
      action.setLoop(THREE.LoopOnce, 1)
      action.clampWhenFinished = true
    }
    this.deathDuration = death?.duration ?? 0

    const salute = byName.get('salute')
    if (salute) {
      const action = registerUpper(SALUTE_KEY, salute)
      action.setLoop(THREE.LoopOnce, 1)
      action.clampWhenFinished = true
    }
    const saluteCrouch = byName.get('salute_crouch')
    if (saluteCrouch) {
      const action = registerUpper(SALUTE_CROUCH_KEY, saluteCrouch)
      action.setLoop(THREE.LoopOnce, 1)
      action.clampWhenFinished = true
    }
    this.saluteDuration = salute?.duration ?? 0

    // 怯みは上半身だけ。走りながら上体だけが跳ねる形になり、被弾で足が止まらない。
    const hit = byName.get('hit')
    if (hit) {
      const action = registerUpper(HIT_KEY, hit)
      action.setLoop(THREE.LoopOnce, 1)
      action.clampWhenFinished = true
    }
    this.hitDuration = hit?.duration ?? 0

    /*
     * 再生速度を当てるのは**上半身を揃え終えてから**。
     *
     * 以前は下半身を揃えた直後に呼んでいて、そのとき上半身の action はまだ
     * 1 本も無かった。**止めておくはずの型 (FROZEN_CLIPS) が下半身しか
     * 止まらず**、伏せて止まっている人の腕だけが掻き続けた。
     *
     * 自機では出ない — Soldier が速度の変化で setMoveSpeed を呼び、そこで
     * 呼び直されて止まる。**呼ばない側 (RemoteSoldier) にだけ出る。**
     */
    this.applyLocomotionTimeScales()

    // 全 action を常時再生しておき、見せ方は重みだけで決める。
    // 必要になってから play() すると、その瞬間だけ重みの合計が 1 を割る。
    // (reload はワンショットなので playReload() の中で始める)
    for (const [state, action] of this.lower) {
      // ワンショットは再生を始める側で play する
      if (!ONE_SHOT_LOWER.has(state as Locomotion)) action.play()
      this.lowerWeights.set(state, state === 'idle' ? 1 : 0)
    }
    for (const [key, action] of this.upper) {
      // ワンショットは再生を始める側で play する
      if (!UPPER_ONE_SHOT.has(key)) action.play()
      this.upperWeights.set(key, key === AIM_KEY ? 1 : 0)
    }

    this.mixer.addEventListener('finished', this.onFinished)
  }

  update(dt: number): void {
    this.releaseRollIfSettling()
    this.updateSalute()
    this.updateThrow()
    this.updateCqcHook()

    // 前フレームの上乗せを取り消してから mixer を回す。
    // three が書き込みを省略した回でも、ボーンが素のアニメ値から始まることを保証する。
    if (this.aimAxes) {
      for (const entry of this.aimAxes) {
        if (entry.captured) entry.bone.quaternion.copy(entry.base)
      }
    }
    if (this.hipsCaptured && this.hipsBone) this.hipsBone.quaternion.copy(this.hipsBase)

    // ジャンプの局面は短いので、出入りのブレンドを速くする
    const lowerLambda =
      JUMP_STATES.has(this.locomotion) || JUMP_STATES.has(this.previousLocomotion)
        ? JUMP_BLEND_LAMBDA
        : LOWER_BLEND_LAMBDA
    // 釘付けの間 (しゃがみ込む → 撫でる → 立ち上がる) はゆっくり繋ぐ。姿の差が大きく、
    // 普段の速さでは切れ目が目立った (2026-10-21 本人「しゃがんだ後の切れ目が雑」)
    const trapBlend = TRAP_BLEND_STATES.has(this.locomotion)
    this.blend(this.lower, this.lowerWeights, this.resolveLowerKey(), trapBlend ? TRAP_BLEND_LAMBDA : lowerLambda, dt)
    this.previousLocomotion = this.locomotion
    this.blend(
      this.upper,
      this.upperWeights,
      this.resolveUpperKey(),
      trapBlend ? TRAP_BLEND_LAMBDA : UPPER_BLEND_LAMBDA,
      dt,
    )
    /*
     * 全身の型が決まっている動作では、照準由来の補正を掛けると崩れる。
     *
     * **しゃがんだ刺突だけは別。** あれは上半身だけの型で、下半身はしゃがみのまま
     * なので、背骨を曲げても壊れない。むしろ曲がらないと**下を向いて刺せない** —
     * 倒れている相手に刃が通るのは見下ろしたときだけ (hitcheck の
     * STAB_DOWN_PITCH) なのに、見た目が真っ直ぐ前を刺したままになる。
     *
     * 腕は Spine2 の子なので、背骨が下を向けば刃も下を向く。
     */
    /*
     * 伏せも同じ扱い。**姿勢が決まっているので、照準由来の補正を掛けない。**
     *
     * とくに squareHips が効く — あれは腰を「構えの基準姿勢」へ寄せるので、
     * 腹這いの腰を立った向きへ引き起こす。構えた瞬間に体が起き上がって見えた
     * のはこれ。出入りの繋ぎ (prone_down / prone_rise) も途中で腰を起こされる
     * と型が崩れるので同じく外す。
     */
    const prone =
      PRONE_LOCOMOTIONS.has(this.locomotion) ||
      this.upperState === 'prone_down' ||
      this.upperState === 'prone_roll_down' ||
      this.upperState === 'prone_rise'
    /*
     * 麻酔で眠っている。**倒れているのと同じ扱い。**
     *
     * ここに入れ忘れていて、眠った下半身の上に**照準の曲げ・背骨の揃え・
     * 上体の傾き**が乗り続けていた。倒れた型を流しているのに体が起き上がる、
     * という形で出る (伏せを入れたときと同じ罠)。
     */
    // 仰向けのまま眠っている (sleepingDown) も。姿勢の名前は倒れたまま (cqc_thrown など) なので、
    // 名前だけ見ていると照準の曲げが乗って上半身が起き上がった (2026-11-14 本人「上半身が起きちゃってる」)
    const asleep = this.locomotion === 'sleep' || this.upperState === 'sleep' || this.sleepingDown
    const committed =
      (this.upperState === 'stab' && this.locomotion !== 'crouch_stab') ||
      this.upperState === 'salute' ||
      this.upperState === 'roll' ||
      this.upperState === 'hard_land' ||
      this.upperState === 'death' ||
      this.upperState === 'hit' ||
      asleep ||
      prone
    this.aimPitch = damp(this.aimPitch, committed ? 0 : this.aimPitchTarget, AIM_PITCH_LAMBDA, dt)
    // 眠っている・死んでいる体は首を振らない。カメラを回すと首だけ付いてきた (2026-11-14 本人「stunや多分deathしてる時も…首が動いちゃう」)
    const headStill = asleep || this.upperState === 'death'
    this.lookYaw = damp(this.lookYaw, headStill ? 0 : this.lookYawTarget, LOOK_YAW_LAMBDA, dt)
    /*
     * **銃ごとの型 (本人が Blender で詰めた姿) には、上体の前傾・起こし (lean) と構えの腰の向け (hipSquare) を
     * 重ねない。** 型にもう入っている — 重ねると二重になり、狙撃銃のしゃがみで銃口が 9cm・6° ずれた
     * (2026-11-16)。照準へ向ける上下 (aimPitch)・首の向き・背骨の向け直し (armIk の SpineAim) は掛ける
     */
    const ownPose = WEAPON_OWN_CLIPS.has(this.upperClipNames.get(this.resolveUpperKey()) ?? '')
    // ナイフの構えも同じ (立ち止まっても上半身だけ knife_idle、脚は立ちの型。下の resolveLowerKey の注)
    this.hipSquare = damp(
      this.hipSquare,
      this.aiming && !committed && !ownPose ? AIM_HIP_SQUARE : 0,
      AIM_HIP_LAMBDA,
      dt,
    )
    // 箱の中を移動する間だけ深く丸める。構えの解除と同じ経路で補間するので、
    // 座りとの行き来でも跳ねない。
    const leanTarget = this.boxed
      ? this.relaxedLean - (this.locomotion === 'sneak' ? BOX_LEAN : 0)
      : committed || ownPose
        ? 0
        : this.aiming
          ? // 構えている間は逆に起こす。型が下を向いているぶんを返す (+ 銃ごとの起こし)
            CROUCH_LOCOMOTIONS.has(this.locomotion)
            ? this.aimLevel.crouch
            : this.aimLevel.stand
          : this.relaxedLean
    // しゃがみ止まりで装填・コッキング中は前へ倒し足す (CROUCH_IDLE_HANDLING_LEAN)
    const handlingLean = this.handlingGun && this.locomotion === 'crouch_idle' && !this.boxed ? CROUCH_IDLE_HANDLING_LEAN : 0
    this.lean = damp(this.lean, leanTarget + handlingLean, AIM_PITCH_LAMBDA, dt)
    // 型ごとの向きの補正。**いま下半身に流している型**で引く
    const lowerName = this.lowerClipNames.get(this.resolveLowerKey())
    this.facingFix = damp(this.facingFix, (lowerName && CLIP_FACING[lowerName]) || 0, AIM_HIP_LAMBDA, dt)
    // 銃ごとの上体の起こし (gunLift)。構えている間だけ
    const liftTarget =
      this.aiming && !committed && !this.boxed
        ? CROUCH_LOCOMOTIONS.has(this.locomotion)
          ? this.gunLift.crouch
          : this.gunLift.stand
        : 0
    this.gunLiftNow = damp(this.gunLiftNow, liftTarget, AIM_PITCH_LAMBDA, dt)
    this.mixer.update(dt)

    // mixer がボーンの回転を書き換えた「後」に上乗せする。順序を逆にすると毎フレーム消える。
    this.squareHips()
    this.captureUpperBases()
    // 控え (captureUpperBases) の後。先に掛けると控えに入り、three が書き戻さない回に積み重なって首が回り続けた
    this.shareNeckTwist()
    this.alignSpineToUpperClip(dt)
    this.applyAimPitch()
    this.turnTorso(dt)
    this.updateSways(dt)
    this.updateBlink(dt)
  }

  /**
   * 型の頭のねじれと上下を、半分 (NECK_SHARE) だけ首へ移す。**頭は世界で同じ向きのまま。**
   * 首を頭の元の向きの空間で回し (元 × 半分 × 元の逆)、頭はその逆を掛けて戻す
   */
  private shareNeckTwist(): void {
    const share = this.neckShare
    if (!share) return
    const { neck, head, headRest } = share
    const delta = this.neckDelta.copy(headRest).invert().multiply(head.quaternion)
    const e = this.neckEuler.setFromQuaternion(delta, 'XYZ')
    // Blender で P90 の型を直した時と同じ順 (縦軸の回り × 横軸の回り)
    const half = this.neckHalf.setFromEuler(e.set(e.x * NECK_SHARE, e.y * NECK_SHARE, 0, 'YXZ'))
    const move = this.neckMove.copy(headRest).multiply(half).multiply(this.neckDelta.copy(headRest).invert())
    neck.quaternion.multiply(move)
    head.quaternion.premultiply(move.invert())
  }

  /** 瞬きの形を持つメッシュ。**1 度だけ探す** (null = まだ探していない) */
  private blinkTargets: { influences: number[]; index: number }[] | null = null
  /** 次の瞬きまでの残り (秒) */
  private blinkWait = BLINK_GAP_MIN + Math.random() * (BLINK_GAP_MAX - BLINK_GAP_MIN)
  /** 瞬きを始めてからの秒数。負なら瞬いていない */
  private blinkT = -1
  /** 眠りで閉じている度合い (0〜1) */
  private sleepShut = 0
  /** 仰向けに倒れたまま眠っている (playSleep / setLocomotion('sleep') が倒れた姿のまま留めた) */
  private sleepingDown = false

  private updateBlink(dt: number): void {
    if (!this.blinkTargets) {
      const found: { influences: number[]; index: number }[] = []
      this.root.traverse((o) => {
        const mesh = o as THREE.Mesh
        const index = mesh.morphTargetDictionary?.[BLINK_MORPH]
        if (index !== undefined && mesh.morphTargetInfluences) found.push({ influences: mesh.morphTargetInfluences, index })
      })
      this.blinkTargets = found
    }
    if (!this.blinkTargets.length || dt <= 0) return
    const asleep = this.locomotion === 'sleep' || this.upperState === 'sleep' || this.sleepingDown
    this.sleepShut = asleep
      ? Math.min(1, this.sleepShut + dt / SLEEP_SHUT)
      : Math.max(0, this.sleepShut - dt / SLEEP_WAKE)
    if (this.sleepShut > 0) {
      // 眠っている間 (と開ききるまで) は瞬きを数えない。起きた直後に重ねて瞬かない
      this.blinkT = -1
      for (const target of this.blinkTargets) target.influences[target.index] = this.sleepShut
      return
    }
    if (this.blinkT < 0) {
      this.blinkWait -= dt
      if (this.blinkWait <= 0) this.blinkT = 0
    }
    let closed = 0
    if (this.blinkT >= 0) {
      this.blinkT += dt
      const t = this.blinkT
      closed =
        t < BLINK_CLOSE ? t / BLINK_CLOSE
        : t < BLINK_CLOSE + BLINK_HOLD ? 1
        : Math.max(0, 1 - (t - BLINK_CLOSE - BLINK_HOLD) / BLINK_OPEN)
      if (t >= BLINK_CLOSE + BLINK_HOLD + BLINK_OPEN) {
        this.blinkT = -1
        this.blinkWait = BLINK_GAP_MIN + Math.random() * (BLINK_GAP_MAX - BLINK_GAP_MIN)
      }
    }
    for (const target of this.blinkTargets) target.influences[target.index] = closed
  }

  /**
   * 遅れて揺れる骨を探す。**1 度だけ。** 胸 (Bust_L/R)・お尻 (Butt_L/R)・腰の紐 (Bow1, Bow2…)・髪の鎖 (Hair_FL1…) を名前で拾う
   */
  private findSways(): void {
    const add = (
      bone: THREE.Bone | null,
      stiff: number,
      damp: number,
      gain: number,
      max: number,
      drag = 0,
    ) => {
      if (!bone || !bone.parent) return
      this.sways.push({
        bone,
        anchor: bone.parent,
        rest: bone.quaternion.clone(),
        angle: new THREE.Vector2(),
        speed: new THREE.Vector2(),
        // 骨の向き (親の空間)。素の姿勢で骨の先が向く方
        fwd: new THREE.Vector3(0, 1, 0).applyQuaternion(bone.quaternion).normalize(),
        stiff,
        damp,
        gain,
        max,
        drag,
        length: (bone.children.find(isBone) ?? bone).position.length(),
        contact: new THREE.Vector2(),
      })
    }

    for (const suffix of ['Bust_L', 'Bust_R']) {
      add(findBoneBySuffix(this.root, suffix), BUST_STIFF, BUST_DAMP, BUST_GAIN, BUST_MAX)
    }
    for (const suffix of ['Butt_L', 'Butt_R']) {
      add(findBoneBySuffix(this.root, suffix), BUTT_STIFF, BUTT_DAMP, BUTT_GAIN, BUTT_MAX)
    }
    // 腰の紐。**鎖の根から順に** (子は親を回した後の位置で測る)
    const bows: THREE.Bone[] = []
    this.root.traverse((o) => {
      if (isBone(o) && /Bow\d+$/.test(o.name)) bows.push(o)
    })
    const depth = (b: THREE.Object3D) => {
      let n = 0
      for (let p = b.parent; p && isBone(p) && /Bow\d+$/.test(p.name); p = p.parent) n++
      return n
    }
    bows.sort((a, b) => depth(a) - depth(b))
    for (const bone of bows) add(bone, BOW_STIFF, BOW_DAMP, BOW_GAIN, BOW_MAX, BOW_DRAG)
    // 髪の鎖。腰の紐と同じく根から順に (Hair_FL1 → FL2 …)
    const hairs: THREE.Bone[] = []
    this.root.traverse((o) => {
      if (isBone(o) && /Hair_[A-Z]+\d+$/.test(o.name)) hairs.push(o)
    })
    const hairDepth = (b: THREE.Object3D) => Number(/(\d+)$/.exec(b.name)?.[1] ?? 0)
    hairs.sort((a, b) => hairDepth(a) - hairDepth(b))
    for (const bone of hairs) add(bone, HAIR_STIFF, HAIR_DAMP, HAIR_GAIN, HAIR_MAX, HAIR_DRAG)
    /*
     * **髪の根は頭に付いているが、頭について丸ごと回すと肩に垂れた髪が胸・首を突き抜ける**
     * (2026-11-19 本人「これやばくない？」、首を 60° 回すと右肩の髪が胸を横切った)。素の姿勢 (束ね方の
     * 逆行列) から胸に対する根の向きを控え、毎コマ頭について回る向きと胸に残る向きの間へ寄せる
     */
    const spine2 = findBoneBySuffix(this.root, 'Spine2')
    let skeleton: THREE.Skeleton | null = null
    this.root.traverse((o) => {
      if (!skeleton && (o as THREE.SkinnedMesh).isSkinnedMesh) skeleton = (o as THREE.SkinnedMesh).skeleton
    })
    const sk = skeleton as THREE.Skeleton | null
    if (spine2 && sk && hairs.length) {
      const bindQ = (b: THREE.Bone) => {
        const i = sk.bones.indexOf(b)
        if (i < 0) return null
        const m = sk.boneInverses[i]!.clone().invert()
        const q = new THREE.Quaternion()
        m.decompose(new THREE.Vector3(), q, new THREE.Vector3())
        return q
      }
      const qs = bindQ(spine2)
      for (const entry of this.sways) {
        if (!/Hair_[A-Z]+1$/.test(entry.bone.name)) continue
        const qh = bindQ(entry.bone)
        if (qs && qh) entry.follow = qs.clone().invert().multiply(qh)
      }
      this.hairBody = spine2
    }
    if (bows.length) {
      for (const side of ['Left', 'Right']) {
        const up = findBoneBySuffix(this.root, `${side}UpLeg`)
        const knee = findBoneBySuffix(this.root, `${side}Leg`)
        if (up && knee) this.hangLegs.push([up, knee])
      }
    }
  }

  /**
   * 遅れて揺れる骨を回す。**骨を持っている体だけ。**
   *
   * 付け根の加速度を親の空間で見て、その逆へ振れるばねを回す。世界の向きで
   * 見ると、**その場で振り向いただけで揺れる** — 体は動いていないのに。
   */
  private updateSways(dt: number): void {
    if (!this.swayResolved) {
      this.swayResolved = true
      this.findSways()
    }
    if (!this.sways.length || dt <= 0) return

    /*
     * **付け根の加速度は 1 フレームに 1 回だけ測る。** 左右の胸は同じ付け根 (Spine2) を見ている。
     * 骨ごとに前の位置と速度を書き換えていた頃は、左を計算した所で控えが進み、右には
     * 「速度 0 から止まった」逆向きの加速度が入って、左右が正反対に揺れた (2026-11-12)
     */
    this.swayFrame.clear()
    if (this.sways.some((entry) => entry.drag > 0)) {
      // 体の回る速さ。紐の付け根の横への速さを足すのに使う (BOW_SPIN)
      this.root.getWorldQuaternion(this.hangQuat)
      const yaw = this.hangEuler.setFromQuaternion(this.hangQuat, 'YXZ').y
      this.hangSpin = this.hangWasYaw === null ? 0 : Math.atan2(Math.sin(yaw - this.hangWasYaw), Math.cos(yaw - this.hangWasYaw)) / dt
      if (Math.abs(this.hangSpin) > BOW_TELEPORT_SPIN) this.hangSpin = 0
      this.hangWasYaw = yaw
      this.root.getWorldPosition(this.hangCentre)
    }
    for (const entry of this.sways) {
      if (entry.drag > 0) {
        this.updateHang(entry, dt)
        continue
      }
      const anchor = entry.anchor
      let acc = this.swayFrame.get(anchor)
      if (acc === undefined) {
        anchor.getWorldPosition(this.swayAt)
        const was = this.swayWas.get(anchor)
        if (!was) {
          this.swayWas.set(anchor, { at: this.swayAt.clone(), vel: new THREE.Vector3() })
          acc = null
        } else {
          // 速度 → 加速度。**前の速度との差**で見る
          this.swayNow.subVectors(this.swayAt, was.at).divideScalar(dt)
          was.at.copy(this.swayAt)
          acc = this.swayNow.clone().sub(was.vel).divideScalar(dt)
          was.vel.copy(this.swayNow)
        }
        this.swayFrame.set(anchor, acc)
      }
      if (acc === null) continue
      this.swayAcc.copy(acc)
      // 親の空間へ
      anchor.getWorldQuaternion(this.swaySpin)
      this.swaySpin.invert()
      this.swayAcc.applyQuaternion(this.swaySpin)

      const hold = (v: number) => Math.max(-entry.max, Math.min(entry.max, v))
      /*
       * **軸は測って決める。** 付け根の骨の軸が上・横を向いているとは限らない (名無しの Spine2 は
       * 横の軸が前後を向いていた)。上は世界の上を付け根の空間へ戻した物、横は骨の向き (素の姿勢の
       * 先) と上の外積。左右の胸で骨の向きはほぼ同じなので、横の軸も同じになる
       */
      this.swayUp.set(0, 1, 0).applyQuaternion(this.swaySpin)
      this.swaySide.copy(entry.fwd).cross(this.swayUp).normalize()
      const accUp = this.swayAcc.dot(this.swayUp)
      const accSide = this.swayAcc.dot(this.swaySide)
      // **加速度の逆へ遅れる。** 上へ持ち上げられたら下がる (横の軸で + に回すと先が上がる)
      const wantX = hold(-accUp * entry.gain)
      const wantZ = hold(-accSide * entry.gain)

      entry.speed.x += ((wantX - entry.angle.x) * entry.stiff - entry.speed.x * entry.damp) * dt
      entry.speed.y += ((wantZ - entry.angle.y) * entry.stiff - entry.speed.y * entry.damp) * dt
      entry.angle.x = hold(entry.angle.x + entry.speed.x * dt)
      entry.angle.y = hold(entry.angle.y + entry.speed.y * dt)
      /*
       * **付け根 (親) の向きで回す。** 骨の向きで回すと、左右の胸は鏡写しの向きで付いているので、
       * 同じ「前へ傾ける」が左右で逆に効いて片方が上がり片方が下がった (上下の相関 -1、
       * 2026-11-12 本人「左右の胸がべつべつにうごいてる」)。親の横の軸 (X) で上下、
       * 縦の軸 (Y) で左右に振る — 左右とも同じ向きへ揺れる
       */
      this.swayPitch.setFromAxisAngle(this.swaySide, entry.angle.x)
      this.swayYaw.setFromAxisAngle(this.swayUp, entry.angle.y)
      entry.bone.quaternion.copy(this.swayYaw).multiply(this.swayPitch).multiply(entry.rest)
      /*
       * **鎖は親から順に確かめる。** 子の付け根の位置は親の回転で動くので、
       * ここで世界行列を更新しておかないと、次の骨が 1 フレーム古い位置を見る。
       */
      entry.bone.updateMatrixWorld(true)
    }
  }

  /**
   * 垂れた紐を 1 本回す。**付け根の速さと加速度の逆へ、骨の先を倒す。**
   *
   * 胸のばね (上下・左右の 2 軸) は骨が前を向いている前提で、垂れた骨では横の軸が潰れる。
   * こちらは世界の水平面で「先をどちらへどれだけ倒すか」を持ち、倒す軸は骨の向きとその向きの外積
   */
  private updateHang(entry: (typeof this.sways)[number], dt: number): void {
    const bone = entry.bone
    bone.getWorldPosition(this.swayAt)
    const was = this.hangWas.get(bone)
    if (!was) {
      this.hangWas.set(bone, { at: this.swayAt.clone(), vel: new THREE.Vector3() })
      return
    }
    this.swayNow.subVectors(this.swayAt, was.at).divideScalar(dt)
    was.at.copy(this.swayAt)
    if (this.swayNow.length() > BOW_TELEPORT_SPEED) {
      // 飛んだ。速さは前のまま、加速度は無し
      this.swayNow.copy(was.vel)
    }
    this.swayAcc.subVectors(this.swayNow, was.vel).divideScalar(dt)
    was.vel.copy(this.swayNow)

    const hold = (v: number) => Math.max(-entry.max, Math.min(entry.max, v))
    // 体が回って付け根が横へ動く速さ (ω × 中心からの位置)。上の軸まわりなので x = ω z、z = -ω x
    const spinX = this.hangSpin * (this.swayAt.z - this.hangCentre.z)
    const spinZ = -this.hangSpin * (this.swayAt.x - this.hangCentre.x)
    // 倒したい向き (世界の水平)。速さと加速度の逆。**親がもう倒れている分は引く**
    const parent = this.hangTotal.get(entry.anchor)
    const pushX = this.swayNow.x * entry.drag + spinX * BOW_SPIN + this.swayAcc.x * entry.gain
    const pushZ = this.swayNow.z * entry.drag + spinZ * BOW_SPIN + this.swayAcc.z * entry.gain
    // 太ももに触れていれば、食い込んだ分だけ狙いを外へ・減衰を足す (BOW_CONTACT_PUSH)
    const wantX = hold(-pushX) - (parent?.x ?? 0) + entry.contact.x * BOW_CONTACT_PUSH
    const wantZ = hold(-pushZ) - (parent?.y ?? 0) + entry.contact.y * BOW_CONTACT_PUSH
    const damping = entry.damp + (entry.contact.lengthSq() > 0 ? BOW_CONTACT_DAMP : 0)
    entry.speed.x += ((wantX - entry.angle.x) * entry.stiff - entry.speed.x * damping) * dt
    entry.speed.y += ((wantZ - entry.angle.y) * entry.stiff - entry.speed.y * damping) * dt
    entry.angle.x = hold(entry.angle.x + entry.speed.x * dt)
    entry.angle.y = hold(entry.angle.y + entry.speed.y * dt)
    const total = this.hangTotal.get(bone) ?? this.hangTotal.set(bone, new THREE.Vector2()).get(bone)!
    total.set((parent?.x ?? 0) + entry.angle.x, (parent?.y ?? 0) + entry.angle.y)

    // 髪の根: 頭について回る向きと胸に残る向きの間へ (HAIR_STAY)
    let rest = entry.rest
    if (entry.follow && this.hairBody) {
      entry.anchor.getWorldQuaternion(this.hairQa)
      this.hairQb.copy(this.hairQa).multiply(entry.rest)
      this.hairBody.getWorldQuaternion(this.hairRest).multiply(entry.follow)
      this.hairQb.slerp(this.hairRest, this.hairStay)
      rest = this.hairRest.copy(this.hairQa.invert()).multiply(this.hairQb)
    }
    const angle = Math.hypot(entry.angle.x, entry.angle.y)
    if (angle < 1e-5) {
      bone.quaternion.copy(rest)
    } else {
      // 倒す向きを親の空間へ。軸は「骨の向き × 倒す向き」— 回すと骨の先がその向きへ動く
      entry.anchor.getWorldQuaternion(this.swaySpin).invert()
      this.hangWant.set(entry.angle.x / angle, 0, entry.angle.y / angle).applyQuaternion(this.swaySpin)
      this.hangAxis.crossVectors(entry.fwd, this.hangWant)
      if (this.hangAxis.lengthSq() < 1e-8) {
        bone.quaternion.copy(rest)
      } else {
        this.swayPitch.setFromAxisAngle(this.hangAxis.normalize(), angle)
        bone.quaternion.copy(this.swayPitch).multiply(rest)
      }
    }
    bone.updateMatrixWorld(true)
    /*
     * 太ももから押し出す。**見た目だけで、ばねへは返さない。** 押し出した倒れ具合をばねへ書き戻すと
     * (速さも消して)、ばねがまた太ももへ倒し、押し出し…を繰り返して震えた (回り続けて紐が太ももに
     * 押し付けられた間、先の向きが 3 秒で 67 回反転)。ばねは太ももの中に居てよく、描く骨だけ外に出す
     */
    this.pushOutOfThighs(entry)
  }

  /**
   * 紐の骨の途中と先が太ももに入っていたら、**付け根を支点に外へ回す。** 回したら true。
   * 子の骨はこの回した後の位置から測る (押し出された親に付いて外へ出る)
   * 見るのは骨の線の上だけ (布の幅の端は見ない)
   */
  private pushOutOfThighs(entry: (typeof this.sways)[number]): boolean {
    if (!this.hangLegs.length) return false
    const bone = entry.bone
    let pushed = false
    entry.contact.set(0, 0)
    for (const along of [0.5, 1]) {
      bone.getWorldPosition(this.hangHead)
      this.hangPoint.set(0, entry.length * along, 0)
      bone.localToWorld(this.hangPoint)
      for (const [up, knee] of this.hangLegs) {
        up.getWorldPosition(this.hangSeg.start)
        knee.getWorldPosition(this.hangSeg.end)
        const t = this.hangSeg.closestPointToPointParameter(this.hangPoint, true)
        this.hangSeg.at(t, this.hangClosest)
        const radius = BOW_THIGH_RADIUS_HIP + (BOW_THIGH_RADIUS_KNEE - BOW_THIGH_RADIUS_HIP) * t + BOW_THIGH_MARGIN
        const gap = this.hangPoint.distanceTo(this.hangClosest)
        if (gap >= radius) continue
        /*
         * 表面の外の点へ。太ももの中心の線から離れる向き (真上・真下に重なったら横へ)。
         * 紐の付け根の側へ出す形も試したが、反対側へ入り込んだ紐を太ももの周りで大きく回すことに
         * なって、1 コマで 50cm 飛んだ (2026-11-16)。入り込ませないのはばねの側 (BOW_CONTACT_PUSH)
         */
        this.hangOut.subVectors(this.hangPoint, this.hangClosest)
        if (this.hangOut.lengthSq() < 1e-10) this.hangOut.set(1, 0, 0)
        this.hangOut.normalize().multiplyScalar(radius).add(this.hangClosest)
        // 先の点の食い込みを、ばねへ伝える量として残す (骨の長さで割って角度へ)
        if (along === 1) {
          const reach = Math.max(1e-3, this.hangPoint.distanceTo(this.hangHead))
          entry.contact.x += (this.hangOut.x - this.hangPoint.x) / reach
          entry.contact.y += (this.hangOut.z - this.hangPoint.z) / reach
        }
        // 付け根から見た向きを回す (世界) → 親の空間へ
        this.hangFrom.subVectors(this.hangPoint, this.hangHead).normalize()
        this.hangTo.subVectors(this.hangOut, this.hangHead).normalize()
        this.hangTurn.setFromUnitVectors(this.hangFrom, this.hangTo)
        entry.anchor.getWorldQuaternion(this.swaySpin)
        this.hangQuat.copy(this.swaySpin).invert().multiply(this.hangTurn).multiply(this.swaySpin)
        bone.quaternion.premultiply(this.hangQuat)
        bone.updateMatrixWorld(true)
        bone.getWorldPosition(this.hangHead)
        this.hangPoint.set(0, entry.length * along, 0)
        bone.localToWorld(this.hangPoint)
        pushed = true
      }
    }
    return pushed
  }

  /**
   * しゃがみのときだけ上半身を右へ旋回させる。
   *
   * この骨格の構えは体を正面へ向けたまま銃を持つので、支える左手が体の中心より
   * 15cm も左に出て、銃を左前へ渡した形に見える。
   *
   * 腕だけを動かして直そうとすると、肩・肘・手首の辻褄が合わなくなって不自然になる。
   * 実際の射撃姿勢と同じで、体ごと少し半身になれば左手は自然と体の前へ来る。
   */
  private turnTorso(dt: number): void {
    const axes = this.aimAxes ?? this.resolveAimAxes()
    if (!axes.length) return

    // 銃ごとの型 (P90 など) は本人が持ち方ごと半身を詰めてあるので回さない
    const upperName = this.upperClipNames.get(this.resolveUpperKey())
    const own = !!upperName && WEAPON_OWN_CLIPS.has(upperName)
    const target = CROUCH_LOCOMOTIONS.has(this.locomotion) && !own ? 1 : 0
    this.crouchBlend = damp(this.crouchBlend, target, CROUCH_TORSO_LAMBDA, dt)

    // 上向きの軸に対して正が左回りなので、右へ回すには符号を反転する
    // 上半身の型ごとの向きの補正 (UPPER_FACING)
    this.upperFacing = damp(this.upperFacing, (upperName && UPPER_FACING[upperName]) || 0, CROUCH_TORSO_LAMBDA, dt)
    const total = -this.crouchTorsoYaw * this.crouchBlend + this.upperFacing
    if (Math.abs(total) < 0.001) return

    for (const entry of axes) {
      this.torsoYawScratch.setFromAxisAngle(entry.yawAxis, total * entry.yawWeight)
      entry.bone.quaternion.multiply(this.torsoYawScratch)
    }
  }

  /**
   * 腰の捻れを構えの基準姿勢へ寄せる。
   * 上げ下げは squareHips より先。ここで戻した腰の上に照準の曲げが乗る。
   */
  private squareHips(): void {
    const bone = this.hipsBone
    if (!bone) return

    // 上乗せ前の値を控える。次フレームの書き戻しに使う (three は差分でしか書かない)
    this.hipsBase.copy(bone.quaternion)
    this.hipsCaptured = true

    if (this.hipSquare >= 1e-3) bone.quaternion.slerp(this.uprightHips, this.hipSquare)

    // 型ごとの向きの補正 (CLIP_FACING)。腰ごと世界の上を軸に回すので、脚も上体も一緒に回る
    if (Math.abs(this.facingFix) > 1e-4) {
      const parent = bone.parent
      const parentWorld = parent ? parent.getWorldQuaternion(this.scratchQuat) : new THREE.Quaternion()
      const turn = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), this.facingFix)
      // 親の空間で回す: 親の逆 × 回し × 親
      const local = parentWorld.clone().invert().multiply(turn).multiply(parentWorld)
      bone.quaternion.premultiply(local)
    }
  }

  /**
   * レイヤー内の重みを現在の状態へ寄せ、合計が 1 になるよう正規化して action に反映する。
   *
   * 正規化が肝心。three.js は同じボーンに効く重みの合計が 1 を下回ると、
   * 不足分をバインドポーズ (T ポーズ) で埋める仕様のため
   * (PropertyMixer.apply の `if (weight < 1)`)、
   * クロスフェード中にさらに状態が変わると一瞬だけ姿勢が初期化されて見える。
   */
  private blend<K extends string>(
    actions: Map<K, THREE.AnimationAction>,
    weights: Map<K, number>,
    active: K,
    lambda: number,
    dt: number,
  ): void {
    let sum = 0
    for (const key of actions.keys()) {
      const target = key === active ? 1 : 0
      let next = dt > 0 ? damp(weights.get(key) ?? target, target, lambda, dt) : target
      if (target === 0 && next < WEIGHT_EPSILON) next = 0
      weights.set(key, next)
      sum += next
    }

    if (sum < WEIGHT_EPSILON) {
      // 想定外だが、ここで抜けるとバインドポーズが出るので現在の状態に全振りする
      for (const [key, action] of actions) action.setEffectiveWeight(key === active ? 1 : 0)
      weights.set(active, 1)
      return
    }

    for (const [key, action] of actions) {
      action.setEffectiveWeight((weights.get(key) ?? 0) / sum)
    }
  }

  /**
   * 足元から頭までの高さ (m)。姿勢もアニメーションの上下動も含んだ実測値。
   *
   * カメラの注視点をこれ基準にすると、しゃがみ・立ち・伏せ・クリップ差を
   * 姿勢ごとの定数無しで吸収できる。ワールド行列が更新された後に読むこと。
   */
  headHeight(): number | null {
    if (!this.headResolved) {
      this.headResolved = true
      this.headBone = findBoneBySuffix(this.root, 'Head')
      if (!this.headBone) console.warn('[Animator] 頭ボーンが無い。注視点を姿勢から決められない')
    }
    if (!this.headBone) return null
    return this.headBone.matrixWorld.elements[13] - this.root.matrixWorld.elements[13]
  }

  /** 照準の上下 (rad)。カメラの pitch を渡す。構えていないときは 0 */
  /**
   * 首をどちらへ向けるか (体の正面からの差、rad、左が正)。**構えていないときの
   * カメラの向き。** 範囲外は端で止める。呼ぶ側は構え中や全身の型の間は 0 を渡す
   */
  setLookYaw(delta: number): void {
    this.lookYawTarget = THREE.MathUtils.clamp(delta, -LOOK_YAW_MAX, LOOK_YAW_MAX)
  }

  setAimPitch(pitch: number): void {
    this.aimPitchTarget = pitch
  }

  /** 構えている間だけ腰の捻れを打ち消し、銃口を照準の方向へ揃える */
  setAiming(aiming: boolean): void {
    this.aiming = aiming
  }


  /** 上乗せする前の値を控える。次フレームの書き戻しに使う */
  private captureUpperBases(): void {
    const axes = this.aimAxes ?? this.resolveAimAxes()
    for (const entry of axes) {
      entry.base.copy(entry.bone.quaternion)
      entry.captured = true
    }
  }

  /**
   * 背骨の付け根を、上半身クリップが前提としている腰の向きへ合わせる。
   *
   * 背骨の角度は「自分のクリップの腰」の上に乗る前提で付いている。下半身が
   * 別のクリップだと、その差の分だけ上体が反ったり折れたりする。
   * 親 (腰) の空間で前から掛けることで、背骨のワールド姿勢を本来の向きに戻す。
   */
  private alignSpineToUpperClip(dt: number): void {
    const spine = this.spineBone
    const hips = this.hipsBone
    if (!spine || !hips) return

    const key = this.resolveUpperKey()

    // 上下が同じクリップなら食い違いようがない。補正は掛けない。
    // **実際に流している下半身**と見比べる。脱力中は別のクリップを流している
    if (this.upperClipNames.get(key) === this.lowerClipNames.get(this.resolveLowerKey())) return this.easeSpineFix(spine, null, dt)
    /*
     * 伏せている間も掛けない。
     *
     * この補正が戻す先は**立った腰**を基準にした向き (uprightHips)。腹這いでは
     * その基準そのものが当てはまらないので、寄せるほど体が起きる。伏せの型は
     * 上下ともほぼ同じ腰の向きで作られているので、補正しなくても食い違わない。
     */
    if (PRONE_LOCOMOTIONS.has(this.locomotion)) return this.easeSpineFix(spine, null, dt)

    const track = this.upperHipsTracks.get(key)
    const action = this.upper.get(key)
    if (!track || !action) return this.easeSpineFix(spine, null, dt)

    // 「今このフレームで本来あるべき腰の向き」を、再生位置に合わせて取り出す
    sampleQuaternionTrack(track, action.time, this.referenceHips, this.sampleScratch)

    // クリップ固有の座標系を取り除き、リグの基準 (idle の腰) へ載せ替える。
    //
    // 欲しいのは「そのクリップの中で腰がどれだけ振れたか」であって、
    // そのクリップがどの向きで作られたかではない。絶対値のまま使うと、
    // 作られた向きの差がそのまま上半身の捻れになる (実測 37.4°)。
    //
    // ただし「作られた向きの差」と「本来のポーズ」は自動では切り分けられない。
    // 両端はどちらも測って意味のある姿勢なので、その間を補間できるようにして
    // 効き具合は目で決める (upperTwistFix)。
    //
    // idle を上半身に使う構えの姿勢では neutral = uprightHips なので、
    // どちらの端でも恒等変換になり、構え中の挙動は変わらない。
    //
    // ただし取り除くのは**縦軸まわりの捻れだけ**。差には前後の傾きも混ざって
    // いて、そちらは「作られた向き」ではなく本来のポーズなので、一緒に消すと
    // 上体がのけぞる (実測: 立ちの脱力で首が -6.8° → -15.5°。素材は -5.0°)。
    /*
     * **ナイフの構えでは腰の向きを「座標系」として消さない。**
     *
     * 半身の構えなので腰は 90° 横を向いていて、上体はそこから前へ捻って
     * 照準の方を向いている。この 90° を relaxed 系と同じ「作られた向きの差」
     * として取り除くと、上体の捻りだけが残って**走ると上体が右を向く**
     * (実際そうなった)。腰の差をそのまま背骨で打ち消せば、上体は素材と
     * 同じく前を向く。
     */
    const neutral = key === KNIFE_KEY ? undefined : this.upperHipsNeutrals.get(key)
    if (neutral && this.uprightHipsKnown && this.upperTwistFix > 0) {
      this.rebaseScratch
        .copy(this.uprightHips)
        .multiply(this.neutralScratch.copy(neutral).invert())
      keepTwist(this.rebaseScratch, this.hipsUp ?? this.resolveHipsUp())
      this.neutralScratch.copy(this.rebaseScratch).multiply(this.referenceHips)
      this.referenceHips.slerp(this.neutralScratch, this.upperTwistFix)
    }

    // 現在の腰の逆 × 本来の腰 = 打ち消すべき差分
    this.scratchRotation.copy(hips.quaternion).invert().multiply(this.referenceHips)
    /*
     * **走りながらの装填・コッキングは捻れだけ揃える。** 前への倒れは脚の型 (走り) のまま上体へ渡す。
     * 装填の型は立って作った物で腰が起きているので、差分を丸ごと掛けると走りで前へ倒れた腰を打ち消して
     * 上体だけ真っ直ぐに戻り、腰と胸の間で折れた (2026-11-19 本人「reload をしながら run してると…
     * お腹らへんが変なふうに曲がってる」。胸の前傾 41° → 22°、腰は 16.6° のまま)
     */
    if (this.handlingGun && (RUN_STATES.has(this.locomotion) || CROUCH_MOVE_STATES.has(this.locomotion))) {
      const up = this.twistAxisScratch.copy(this.hipsUp ?? this.resolveHipsUp()).applyQuaternion(this.neutralScratch.copy(hips.quaternion).invert())
      this.neutralScratch.copy(this.scratchRotation)
      keepTwist(this.scratchRotation, up)
      this.scratchRotation.slerp(this.neutralScratch, RUN_STATES.has(this.locomotion) ? RUN_HANDLING_UPRIGHT : CROUCH_HANDLING_UPRIGHT)
    }
    this.easeSpineFix(spine, this.scratchRotation, dt)
  }

  /**
   * 背骨を揃える差分を**時間で寄せてから**掛ける。
   *
   * 揃えるかどうかは上半身の型で決まり、型は一瞬で切り替わる (重みは混ぜて
   * 寄せている)。差分をそのまま掛けると、構えを解いた 1 コマで補正が丸ごと
   * 消えて、**頭が 10cm 後ろへ跳んでから戻った** (拳銃・ライフルとも、どの体でも)。
   * 型の重みと同じ速さ (UPPER_BLEND_LAMBDA) で**効き具合を**寄せる。
   *
   * 寄せるのは差分そのものではなく効き具合。差分は腰の揺れに合わせて毎コマ
   * 変わる (走りながら構える) ので、差分を遅らせると上体が揺れに遅れる。
   * 揃えない側へ移ったら、最後に測った差分を薄めていく。
   *
   * @param target 掛けたい差分 (腰の空間)。揃えない時は null
   */
  private easeSpineFix(spine: THREE.Object3D, target: THREE.Quaternion | null, dt: number): void {
    if (target) this.spineFixLast.copy(target)
    this.spineFixWeight = damp(this.spineFixWeight, target ? 1 : 0, UPPER_BLEND_LAMBDA, dt)
    if (this.spineFixWeight < 1e-3) return
    spine.quaternion.premultiply(this.spineFixNow.identity().slerp(this.spineFixLast, this.spineFixWeight))
  }
  private readonly twistAxisScratch = new THREE.Vector3()
  /** 背骨を揃える効き具合 (easeSpineFix)。0..1 */
  private spineFixWeight = 0
  /** 最後に測った差分 */
  private readonly spineFixLast = new THREE.Quaternion()
  private readonly spineFixNow = new THREE.Quaternion()

  /**
   * 腰のクォータニオンが乗っている空間での「上」。
   *
   * 腰の親 (Armature) は +90° 傾いていて、その中では上が -Z になる。素直に
   * (0,1,0) を使うと縦軸を取り違えて、捻れの補正が丸ごと効かなくなる。
   */
  private resolveHipsUp(): THREE.Vector3 {
    const axis = new THREE.Vector3(0, 1, 0)
    const parent = this.hipsBone?.parent
    if (parent) {
      parent.updateWorldMatrix(true, false)
      axis.applyQuaternion(parent.getWorldQuaternion(this.scratchQuat).invert()).normalize()
    }
    this.hipsUp = axis
    return axis
  }

  private applyAimPitch(): void {
    const axes = this.aimAxes ?? this.resolveAimAxes()
    if (!axes.length) return

    // 構えていないときは前傾を上乗せする。
    //
    // 符号は照準の曲げと同じ向きに足す。**引くと前ではなく後ろへ反る** —
    // 実測で立ちの脱力が首 -8.0° (素材どおり) から -12.2° まで倒れていた。
    const total =
      THREE.MathUtils.clamp(this.aimPitch * this.aimPitchGain, -MAX_AIM_BEND, MAX_AIM_BEND) +
      this.lean
    if (total !== 0) {
      for (const entry of axes) {
        this.scratchRotation.setFromAxisAngle(entry.axis, total * entry.weight)
        entry.bone.quaternion.multiply(this.scratchRotation)
      }
    }
    // 銃ごとの起こし。背骨 3 本で全量 (配分の比で割る)、首と頭で同じだけ戻す
    if (Math.abs(this.gunLiftNow) > 1e-4) {
      const spineShare = axes.reduce((sum, e) => sum + (e.suffix.startsWith('Spine') ? e.weight : 0), 0) || 1
      const headCount = axes.filter((e) => !e.suffix.startsWith('Spine')).length || 1
      for (const entry of axes) {
        const amount = entry.suffix.startsWith('Spine')
          ? (this.gunLiftNow * entry.weight) / spineShare
          : -this.gunLiftNow / headCount
        this.scratchRotation.setFromAxisAngle(entry.axis, amount)
        entry.bone.quaternion.multiply(this.scratchRotation)
      }
    }
    // 首の向き。上下の曲げの後に、首と頭だけを上向きの軸で回す (LOOK_CHAIN)。
    // 型の向きの補正 (facingFix) で体ごと回した分は、首と頭で戻して顔を正面に残す
    const headYaw = this.lookYaw - this.facingFix
    if (Math.abs(headYaw) > 1e-4) {
      for (const entry of axes) {
        const share = LOOK_CHAIN[entry.suffix]
        if (!share) continue
        this.scratchRotation.setFromAxisAngle(entry.yawAxis, headYaw * share)
        entry.bone.quaternion.multiply(this.scratchRotation)
      }
    }
  }

  private resolveAimAxes(): AimAxis[] {
    // キャラの右方向 = 親 (Player のルート) のローカル +X をワールドへレプリカたもの
    const right = new THREE.Vector3(1, 0, 0)
    const parent = this.root.parent
    if (parent) {
      parent.updateWorldMatrix(true, false)
      right.applyQuaternion(parent.getWorldQuaternion(this.scratchQuat))
    }

    const resolved: AimAxis[] = []
    for (const { suffix, weight, yaw } of AIM_PITCH_CHAIN) {
      const bone = findBoneBySuffix(this.root, suffix)
      if (!bone) continue
      bone.updateWorldMatrix(true, false)
      // ワールドの右方向をボーンのローカルへ引き戻す
      const inverse = bone.getWorldQuaternion(this.scratchQuat).invert()
      const axis = right.clone().applyQuaternion(inverse).normalize()
      // ワールドの上方向も同じように引き戻す。旋回はこちらを軸にする
      const yawAxis = new THREE.Vector3(0, 1, 0).applyQuaternion(inverse).normalize()
      if (suffix === 'Spine') this.spineBone = bone
      resolved.push({
        bone,
        suffix,
        weight,
        axis,
        yawAxis,
        yawWeight: yaw,
        base: new THREE.Quaternion(),
        captured: false,
      })
    }
    this.aimAxes = resolved
    return resolved
  }

  /**
   * 這う型の再生位置 (0..1)。**蹴る瞬間を体の進みに合わせるのに使う。**
   *
   * 進む速さのほうを型に合わせる (motion.ts の crawlSurge)。逆に型を速さへ
   * 合わせると、速い時ほど足が速く回るだけで、蹴った瞬間に出るという形にならない。
   */
  get crawlPhase(): number {
    const action = this.lower.get('crawl_f')
    if (!action) return 0
    const duration = action.getClip().duration
    if (duration <= 0) return 0
    return (action.time % duration) / duration
  }

  /** 梯子を登る型の再生位置 (0..1)。波を作るのに使う */
  get climbPhase(): number {
    const action = this.lower.get('climb')
    if (!action) return 0
    const duration = action.getClip().duration
    if (duration <= 0) return 0
    return (action.time % duration) / duration
  }

  /** 移動速度が変わったら、足が滑らないよう再生速度を引き直す */
  setMoveSpeed(speed: number): void {
    this.moveSpeed = speed
    this.applyLocomotionTimeScales()
  }

  /** クリップ本来の速度で割って、歩幅と実際の移動速度を一致させる */
  private applyLocomotionTimeScales(): void {
    for (const [state, clipSpeed] of Object.entries(CLIP_SPEED)) {
      if (!clipSpeed) continue
      /*
       * 箱と匍匐は意図して遅くしてある。走りは底上げする (RUN_CADENCE)。
       *
       * しゃがみ移動は上げない。**あれは音を立てずに寄る動き**で、足が速く
       * 回ると忍んで見えない。
       */
      const rate =
        state === 'sneak'
          ? SNEAK_RATE
          : state === 'crawl_f' || state === 'crawl_b'
            ? CRAWL_RATE
            : RUN_STATES.has(state as Locomotion)
              ? this.runCadence
              : 1
      const locomotion = state as Locomotion
      const top = WALK_TOPS[locomotion]
      const speed = top === undefined ? this.moveSpeed : Math.min(this.moveSpeed, top)
      const scale = (speed / clipSpeed) * rate
      // クリップごとに本来の速さが違う物 (手ぶらの歩き) はそちらで割る
      const scaleOf = (name: string | undefined) => {
        const native = name === undefined ? undefined : CLIP_NATIVE_SPEED[name]
        return native === undefined ? scale : (speed / native) * rate
      }
      this.lower.get(locomotion)?.setEffectiveTimeScale(scale)
      /*
       * 脱力中の下半身にも同じ速さを掛ける。**掛け忘れると足だけ滑る** —
       * クリップ本来の速さで割って歩幅と移動速度を合わせているので、
       * 別のクリップを流す枝にも同じ計算が要る。
       */
      for (const table of [RELAXED_CLIPS, PISTOL_RELAXED]) {
        const name = table[locomotion]
        if (name) this.lower.get(relaxedLowerKey(locomotion, name))?.setEffectiveTimeScale(scaleOf(name))
      }
      // 銃ごとの型を動きの中で流す物 (P90 のしゃがみ走り)。上下とも同じ速さで
      for (const [weapon, table] of Object.entries(WEAPON_RELAXED)) {
        const name = table[locomotion]
        if (!name || POSE_ONLY_CLIPS.has(name)) continue
        this.lower.get(relaxedLowerKey(locomotion, name))?.setEffectiveTimeScale(scaleOf(name))
        this.upper.get(weaponRelaxedKey(weapon, locomotion))?.setEffectiveTimeScale(scaleOf(name))
      }
      /*
       * **上下が同じクリップなら、速さも同じにする。**
       *
       * 上半身は別の action として持っているので、下だけ速さを当てると
       * 腰から上と下が別々の速度で同じ型を流すことになる。伏せで出た —
       * 止まっているのに腕だけ掻き続け、這っている間も腕が半分の速さで動いた。
       * (這う動きは腕で進むので、そこがずれると進んで見えない)
       */
      if (RELAXED_CLIPS[locomotion] === LOWER_CLIPS[locomotion]) {
        this.upper.get(relaxedKey(locomotion))?.setEffectiveTimeScale(scale)
      }
      /*
       * **脱力の走りも同じ。** 下半身は `run_f@relaxed_run` に差し替わっている
       * (resolveLowerKey) ので、上の比較 (run_f と relaxed_run) では同じと出ない。
       * 下だけ 1.33 倍で回り、上は素の速さのままだった — 腰の揺れと、それを
       * 打ち消す背骨・首が別の拍で回るので、**頭の振れが素材の 3 倍** (yaw 9° →
       * 27°) に膨らんでいた。拳銃の走り (run_f@pistol_run) も同じ。
       */
      if (RELAXED_LOWER_STATES.has(locomotion)) {
        this.upper.get(relaxedKey(locomotion))?.setEffectiveTimeScale(scaleOf(RELAXED_CLIPS[locomotion]))
        this.upper.get(pistolKey(locomotion))?.setEffectiveTimeScale(scaleOf(PISTOL_RELAXED[locomotion]))
      }
    }

    // 止めておく型。**上下そろえて止める** — 下だけ止めると腕が動き続ける
    for (const state of FROZEN_CLIPS) {
      this.lower.get(state)?.setEffectiveTimeScale(0)
      this.upper.get(relaxedKey(state))?.setEffectiveTimeScale(0)
    }
  }

  /**
   * いま流す下半身。**構えていない走りだけ、上半身と同じクリップを使う。**
   *
   * 8 方向の走りは腰を振って作られていて、その振れを自分の上半身が戻している
   * (登録の所に測った値がある)。脱力の型は正面向きで作られているので、混ぜると
   * 戻しだけが消えて上半身が捻れる。
   *
   * **構えている間は 8 方向のまま。** 体が照準を向いたまま横へ動くので、方向
   * ごとの型が要る。脱力中は体が進行方向を向くので前走りしか使わない。
   */
  private resolveLowerKey(): string {
    // 跳び越えの姿のまま落ちている (holdVaultFall)。脚も型の最後の姿で留める
    if (this.vaultFallHeld && this.lower.has(this.vaultFallHeld)) return this.vaultFallHeld
    if (this.hooking) return CQC_HOOK_KEY
    // しゃがんだ合図は**上半身だけ**。型の脚は膝を突き直して動きすぎた (本人 2026-10-31「足が動きすぎ」)
    if (this.locomotion === 'crouch_salute' && this.lower.has('crouch_idle')) return 'crouch_idle'
    // 伏せてナイフを構えている。prone_stab の頭の 1 枚で全身
    if (this.knife && this.aiming && this.locomotion === 'prone_idle') {
      const key = relaxedLowerKey('prone_idle', PRONE_KNIFE_KEY)
      if (this.lower.has(key)) return key
    }
    if (this.aiming) {
      // 止まって構えていて、銃ごとの構えの型があれば脚もその型 (OWN_AIM_LOWER)
      const aim = this.heldWeapon ? OWN_AIM_LOWER[this.locomotion]?.[this.heldWeapon] : undefined
      if (aim && this.lower.has(relaxedLowerKey(this.locomotion, aim))) return relaxedLowerKey(this.locomotion, aim)
      return this.locomotion
    }
    // 立ちの走りも銃ごとの型があれば脚まで (拳銃の pistol_run。体ごと長物の走りと同じにするため)
    const own = this.heldWeapon && (OWN_LOWER_STATES.has(this.locomotion) || RUN_STATES.has(this.locomotion)) ? WEAPON_RELAXED[this.heldWeapon]?.[this.locomotion] : undefined
    if (own && this.lower.has(relaxedLowerKey(this.locomotion, own))) return relaxedLowerKey(this.locomotion, own)
    if (!RELAXED_LOWER_STATES.has(this.locomotion)) return this.locomotion
    const name = this.pistol ? PISTOL_RELAXED[this.locomotion] : RELAXED_CLIPS[this.locomotion]
    if (!name) return this.locomotion
    const key = relaxedLowerKey(this.locomotion, name)
    return this.lower.has(key) ? key : this.locomotion
  }

  /**
   * いま流している型。**画面に出して確かめるため** (?stats=on の POSE)。
   *
   * 試写と本番で見え方が違うときに、**どこが違うのかを目で読めない。**
   * 上下それぞれ何を流しているかが出れば、その場で突き合わせられる。
   */
  get playingKeys(): string {
    const top = (map: Map<string, THREE.AnimationAction>) => {
      let best = ''
      let weight = 0
      for (const [key, action] of map) {
        const w = action.getEffectiveWeight()
        if (w > weight) {
          weight = w
          best = key
        }
      }
      return best
    }
    /*
     * **鍵ではなくクリップの名前で出す。**
     *
     * 鍵は状態の名前 (relaxed:crouch_idle) で、流れているクリップ
     * (knee_relaxed) とは別物。鍵を出していたら「crouch のままでは？」と
     * 読み違えさせた。**見たいのはどのクリップが流れているか。**
     */
    const lowerKey = top(this.lower)
    const upperKey = top(this.upper)
    const lower = this.lowerClipNames.get(lowerKey) ?? lowerKey
    const upper = this.upperClipNames.get(upperKey) ?? upperKey
    return `${lower} / ${upper}`
  }

  setLocomotion(next: Locomotion): void {
    // 倒れたら他の状態を一切受け付けない。死体が走り出さないため。
    if (this.dead) return
    // 仰向けのまま眠る。眠りの型へは移らず、倒れた姿で留める (SUPINE_LOCOMOTIONS)
    if (next === 'sleep' && SUPINE_LOCOMOTIONS.has(this.locomotion)) {
      this.sleepingDown = true
      return
    }
    if (next !== 'sleep') this.sleepingDown = false
    /*
     * 実際の切り替えは重みの補間に任せる。ここは目標を記録するだけ。
     *
     * **表に在る姿勢だけを受ける。** 下半身には脱力用の枝も入っている
     * (run_f@relaxed_run など) が、あれは姿勢ではなく「その姿勢のときに流す
     * 別のクリップ」なので、姿勢として渡されては困る。
     */
    if (LOWER_CLIPS[next] !== undefined) this.locomotion = next
  }

  /**
   * 拳銃を持っているか。構えと発砲の型を引き分けるのに使う。
   *
   * 銃の種類そのものではなく「片手で構える銃か」を持たせている。
   * 麻酔銃を足すときも同じ型を使うはずなので、そこで分けたくない。
   */
  /** 走りの足の回転の底上げ。**URL から触れる** (RUN_CADENCE の注) */
  runCadence = RUN_CADENCE

  private pistol = false
  /**
   * 手に何も出ていないか (投げ物・設置物を持っている間)。
   *
   * 転がりの型は**銃を構える形で終わる**ので、出す物が無いと空の手で構えた
   * 絵になる。手榴弾を持って転がったときにそれが見えた。
   */
  private handsEmpty = false

  /**
   * 遅れて揺れる骨 (胸 Bust_L/R・腰の紐 Bow)。**無い体では空のまま** (soldier / raiden には無い)。
   * 「付け根の加速度の逆へ振れて、ばねで戻る」
   */
  private readonly sways: {
    bone: THREE.Bone
    /** 付け根。加速度をここで測る */
    anchor: THREE.Object3D
    rest: THREE.Quaternion
    /** 骨の向き (親の空間)。横の軸を出すのに使う */
    fwd: THREE.Vector3
    /**
     * 胸: x 上下 (付け根の横の軸まわり) / y 左右 (付け根の上の軸まわり)。
     * 垂れた紐 (drag > 0): 骨の先を倒す向きと量 (世界の x / z、rad)
     */
    angle: THREE.Vector2
    speed: THREE.Vector2
    stiff: number
    damp: number
    gain: number
    max: number
    /** 0 より大きければ垂れた紐。付け根の速さの逆へなびく (BOW_DRAG) */
    drag: number
    /** 骨の長さ (骨の空間)。紐の当たりを見る点を置く。先の骨は子が無いので親と同じ長さ */
    length: number
    /** 前のコマで太ももに食い込んだ分 (先を外へ倒すべき量、世界の x / z、rad)。触れていなければ 0 */
    contact: THREE.Vector2
    /**
     * 髪の鎖の根の骨だけ: 胸 (Spine2) から見た素の姿勢の向き。頭が回っても**髪は肩に残す**ため、
     * 頭について回る向きとこれの間へ寄せる (HAIR_STAY)
     */
    follow?: THREE.Quaternion
  }[] = []
  /** 髪の根を胸に残す割合 (HAIR_STAY)。試写の ?hairstay= で触れる */
  hairStay = HAIR_STAY
  /** 髪の根を寄せる先 (胸の骨)。髪の鎖が無い体では null */
  private hairBody: THREE.Object3D | null = null
  private readonly hairQa = new THREE.Quaternion()
  private readonly hairQb = new THREE.Quaternion()
  private readonly hairRest = new THREE.Quaternion()
  /** 紐を押し出す太もも (付け根の骨・膝の骨)。紐が無い体では空 */
  private readonly hangLegs: [THREE.Object3D, THREE.Object3D][] = []
  /** 垂れた紐の骨ごとの、前フレームの付け根の位置と速度 (世界) */
  private readonly hangWas = new Map<THREE.Bone, { at: THREE.Vector3; vel: THREE.Vector3 }>()
  /**
   * 紐の骨ごとの、世界で見た倒れ具合 (親の分を足した物、x / z)。子は**親が倒れた残りだけ**倒す —
   * 骨ごとに同じだけ倒すと鎖で積み重なり、走ると先が真横まで跳ね上がった (4 本で 4 倍)
   */
  private readonly hangTotal = new Map<THREE.Object3D, THREE.Vector2>()
  private readonly hangWant = new THREE.Vector3()
  /** 体 (root) の前フレームの向き。回る速さ (世界の上の軸まわり、rad/s) を出す */
  private hangWasYaw: number | null = null
  private hangSpin = 0
  private readonly hangCentre = new THREE.Vector3()
  private readonly hangQuat = new THREE.Quaternion()
  private readonly hangEuler = new THREE.Euler()
  private readonly hangHead = new THREE.Vector3()
  private readonly hangPoint = new THREE.Vector3()
  private readonly hangClosest = new THREE.Vector3()
  private readonly hangOut = new THREE.Vector3()
  private readonly hangFrom = new THREE.Vector3()
  private readonly hangTo = new THREE.Vector3()
  private readonly hangTurn = new THREE.Quaternion()
  private readonly hangSeg = new THREE.Line3()
  private readonly hangAxis = new THREE.Vector3()
  private swayResolved = false
  /** 付け根ごとの前フレームの位置と速度 */
  private readonly swayWas = new Map<THREE.Object3D, { at: THREE.Vector3; vel: THREE.Vector3 }>()
  private readonly swayAt = new THREE.Vector3()
  private readonly swayNow = new THREE.Vector3()
  private readonly swayAcc = new THREE.Vector3()
  private readonly swaySpin = new THREE.Quaternion()
  /** このフレームで測った付け根ごとの加速度 (世界)。null はまだ前のフレームが無い */
  private readonly swayFrame = new Map<THREE.Object3D, THREE.Vector3 | null>()
  private readonly swayUp = new THREE.Vector3()
  private readonly swaySide = new THREE.Vector3()
  private readonly swayPitch = new THREE.Quaternion()
  private readonly swayYaw = new THREE.Quaternion()

  /**
   * 片手で持っているか。**走り方と構えの型が変わる。**
   *
   * 名前は拳銃から来ているが、決めているのは「片手か両手か」。手榴弾や
   * ナイフを持っているときも片手で、身軽に走る (domain の twoHanded)。
   */
  /**
   * 梯子を登る型の速さ。**手を止めたら絵も止まる。**
   *
   * 押していないのに流れ続けると、その場で登り続ける絵になる (掴んだまま
   * 待つのは梯子の普通の使い方なので、必ず出る)。下りは**逆再生**で、
   * 手を下ろす動きになる。
   */
  setClimbRate(rate: number): void {
    this.upper.get(CLIMB_KEY)?.setEffectiveTimeScale(rate)
    this.lower.get('climb')?.setEffectiveTimeScale(rate)
  }

  /**
   * 登り切る型を頭から流す。**素材は 4 秒あるので詰めて流す。**
   *
   * 位置を渡す側 (soldier.ts) と同じ倍率を使わないと、体が屋上に着く前に
   * 型が終わる / 型が終わっても宙に居る、のどちらかになる。
   *
   * **速さを渡すだけでは足りない。** 一度きりの型は起動時に play しない
   * (ONE_SHOT_LOWER) ので、流し始める者が居ないと重み 1 のまま止まった
   * action に重みが集まり、**バインドポーズ = T ポーズ**が出る。登り切る所で
   * 手を広げて棒立ちになっていたのはこれ。
   */
  playClimbTop(rate: number): void {
    this.playWholeBody(CLIMB_TOP_KEY, 'climb_top', rate)
  }

  /**
   * 上端の上の床から梯子へ**降りて掴む**。登り切りの型を終わりから逆に流す。
   * 状態は climb_top のまま (腰の曲線 riseProgress / forwardProgress も climb_top で引く)。
   * 外へ伝える型だけ climb_mount (soldier / remoteSoldier)
   */
  playClimbMount(rate: number): void {
    this.playWholeBody(CLIMB_TOP_KEY, 'climb_top', -rate)
  }

  /** 手に何も出ていない持ち物か (投げ物・設置物) */
  setHandsEmpty(empty: boolean): void {
    this.handsEmpty = empty
  }

  /** 持っている銃 (WeaponId)。構えていない時の型を銃ごとに引く (WEAPON_RELAXED)。手ぶら・ナイフは null */
  /**
   * **構えずに、銃ごとの持ち方がある銃を提げて立つ・歩く・走る・しゃがんでいる。** 左手を銃の決まった所へ
   * 運ぶ間 (weapon.ts の relaxedLeftHand)。リロード・投げ・敬礼など、型が左手を使う間は false
   */
  /** 撃った反動を胸・お尻の揺れへ足す (RECOIL_SWAY)。1 発ごとに呼ぶ。揺れる骨の無い体では何もしない */
  recoilSway(): void {
    const kick = this.heldWeapon ? RECOIL_SWAY[this.heldWeapon] ?? 0 : 0
    if (kick <= 0) return
    for (const entry of this.sways) {
      if (entry.drag > 0) continue
      entry.speed.x += kick * (entry.max / BUST_MAX)
    }
  }

  get carrying(): boolean {
    return (
      !this.aiming &&
      this.upperState === 'stance' &&
      CARRY_STATES.has(this.locomotion) &&
      !!this.heldWeapon &&
      !!WEAPON_RELAXED[this.heldWeapon]
    )
  }

  setHeldWeapon(weapon: string | null): void {
    this.heldWeapon = weapon
  }

  private heldWeapon: string | null = null

  setPistol(oneHanded: boolean): void {
    this.pistol = oneHanded
  }

  /** ナイフを持っているか。構えると専用の型 (KNIFE_KEY) */
  private knife = false

  setKnife(knife: boolean): void {
    this.knife = knife
  }


  /** ダンボールを被っているか。深く丸めて頭を下げる */
  setBoxed(boxed: boolean): void {
    this.boxed = boxed
  }

  /** 倒れているか。死亡モーションに入ったら二度と戻らない */
  get dead(): boolean {
    return this.upperState === 'death'
  }

  /** 敬礼中か */
  get saluting(): boolean {
    return this.upperState === 'salute'
  }

  /**
   * 敬礼を保つかどうか。
   *
   * true の間は手を挙げた位置で止まり、false になると残りを流して下ろす。
   * 押した瞬間に離せば止まる前に通り過ぎるので、そのまま一度だけ流れる。
   * 「長押しで保つ / 短押しで一礼」が同じ 1 本のクリップで成り立つ。
   */
  setSaluteHeld(held: boolean): void {
    this.saluteHeld = held
  }

  /**
   * 敬礼する。全身の型なので上下を同時に流す。
   *
   * クリップが無ければ何も起きない。Mixamo の Salute を取り込むまでは
   * 押しても反応しないが、仕組みだけ先に通してある。
   */
  playSalute(crouching = false): void {
    if (this.dead) return
    // しゃがんでいればしゃがんだ合図の型。型が無い皮は立った敬礼
    this.saluteCrouch = crouching && this.upper.has(SALUTE_CROUCH_KEY) && this.lower.has('crouch_salute')
    const upper = this.upper.get(this.saluteCrouch ? SALUTE_CROUCH_KEY : SALUTE_KEY)
    const lower = this.lower.get(this.saluteCrouch ? 'crouch_salute' : 'salute')
    if (!upper || !lower) return
    upper.setEffectiveTimeScale(1)
    lower.setEffectiveTimeScale(1)
    upper.reset().play()
    lower.reset().play()
    // 構えて待っている頭は飛ばして、手を挙げる所から
    if (this.saluteCrouch) {
      upper.time = SALUTE_CROUCH_START
      lower.time = SALUTE_CROUCH_START
    }
    this.upperState = 'salute'
    this.locomotion = this.saluteCrouch ? 'crouch_salute' : 'salute'
  }

  /** いま流している敬礼がしゃがんだ合図か */
  private saluteCrouch = false

  /** 敬礼をやめる。動いたら途中でも解ける */
  cancelSalute(): void {
    if (this.upperState !== 'salute') return
    this.upperState = 'stance'
    this.saluteHeld = false
    this.upper.get(SALUTE_KEY)?.setEffectiveTimeScale(1)
    this.lower.get('salute')?.setEffectiveTimeScale(1)
  }

  /**
   * 敬礼の再生位置を見て、保つ位置に来たら止める。
   *
   * 再生速度を 0 にして固める。クリップを切り分けたり別の姿勢を作ったりせず、
   * 1 本のクリップの途中で止めるだけで「挙げ続ける」が作れる。
   */
  private updateSalute(): void {
    if (this.upperState !== 'salute') return
    if (this.saluteCrouch) {
      this.updateSaluteCrouch()
      return
    }
    const upper = this.upper.get(SALUTE_KEY)
    const lower = this.lower.get('salute')
    if (!upper || !lower) return

    const hold = this.saluteHeld && upper.time >= this.saluteDuration * SALUTE_HOLD_PHASE
    const scale = hold ? 0 : 1
    upper.setEffectiveTimeScale(scale)
    lower.setEffectiveTimeScale(scale)
  }

  /**
   * しゃがんだ合図。押している間は上げ下げの山から山へ戻して回し、離したら続きを流して
   * 下ろし切った所 (SALUTE_CROUCH_END) で普段の姿へ戻す (型の後ろの止まった姿は流さない)
   */
  private updateSaluteCrouch(): void {
    const upper = this.upper.get(SALUTE_CROUCH_KEY)
    const lower = this.lower.get('crouch_salute')
    if (!upper || !lower) return
    const [loopFrom, loopTo] = SALUTE_CROUCH_LOOP
    if (this.saluteHeld && upper.time >= loopTo) {
      const back = upper.time - (loopTo - loopFrom)
      upper.time = back
      lower.time = back
    }
    if (!this.saluteHeld && upper.time >= SALUTE_CROUCH_END) this.upperState = 'stance'
  }

  /** リロード中か。銃を抜いたままにするのに使う */
  get reloading(): boolean {
    return this.upperState === 'reload'
  }
  /** 遊底を操作している最中か。**その間は銃を納めない** (見えない銃を操作して見える) */
  get bolting(): boolean {
    return this.upperState === 'bolt'
  }
  /**
   * 弾を込めている・遊底を引いている最中か。**その間は銃口を照準へ向ける補正を止める。**
   *
   * 構えたまま装填やコッキングをすると、型が銃を傾けている (弾倉を差す・遊底を引く) のに
   * 背骨の向け直し (armIk の SpineAim) がその傾きを照準へ戻そうとして、上半身が大きく
   * 前へ倒れた (2026-11-18 本人「aim しながら Reload すると上半身がめちゃ前傾」「pistol の
   * コッキングもそう」)。手で銃を扱う間は型の姿のまま
   */
  get handlingGun(): boolean {
    return this.upperState === 'reload' || this.upperState === 'bolt'
  }


  /** 怯み中か。被弾リアクションの再生中 */
  get flinching(): boolean {
    return this.upperState === 'hit'
  }

  /**
   * 倒れる。全身動作なので上下を同時に流し、最終ポーズで固める。
   * clampWhenFinished を外すと死体が立ち上がる。
   */
  /**
   * 倒れる。**撃たれた向きで型を変える。**
   *
   * 背後から撃たれたら前へ、正面からなら後ろへ倒れる。倒れた人を見た側が
   * 「どこから撃たれたか」を読めるので、**倒れ方そのものが情報**になる。
   *
   * 向きが分からない場合 (落下や爆風、古い型しか無い皮) は元の 1 本を流す。
   *
   * @param fromBehind 背後から撃たれたか。分からなければ省く
   */
  /** しゃがみの崩れを、向きが分からないまま選んだか (playDeath) */
  private crouchDeathGuessed = false

  playDeath(fromBehind?: boolean): void {
    /*
     * **仰向けに倒れたまま殺されたら、その姿のまま。** 倒れる型は仰向けの最終姿勢で
     * 留まっているので、上半身も同じ型 (fallKey) のまま死んだことにする。
     * 2 通目 (向きを持った death_front / death_back) もここで返る — 姿勢は倒れたままなので
     */
    if (SUPINE_LOCOMOTIONS.has(this.locomotion)) {
      this.sleepingDown = false
      this.aiming = false
      this.upperState = 'death'
      return
    }
    /*
     * **伏せたまま倒されたら、伏せたまま崩れる。**
     *
     * 立ちの型で倒れると、伏せていた体が一度立ち上がってから崩れる。撃たれた
     * 瞬間に姿勢が飛ぶので、見ている側は何が起きたか読めない。
     *
     * 向きは見ない。**うつ伏せから前も後ろも無い** — 既にその向きで寝ている。
     *
     * **2 度目は流し直さない。** 相手の体には倒れたことが 2 通で届く — 生死の一通
     * (setLife → 向き無し) と、向きを持った姿勢 (death_front / death_back)。1 通目で
     * prone_death に移った後、2 通目は「伏せていない」ので立ちの型で上書きして、
     * 伏せていた体が立ち上がってから崩れていた (本人 2026-10-14)
     */
    if (this.locomotion === 'prone_death') return
    // しゃがみの崩れは、向きが分からないまま選んでいて (下の crouchDeathGuessed)、
    // 後から「背後から」と届いた時だけ立ちの型 (前へ倒れる) へ替える
    if (this.locomotion === 'crouch_death' && !(fromBehind === true && this.crouchDeathGuessed)) return
    // 伏せに入る途中・仰向けから這い出す途中も、体はもう床にある。
    // **眠っている (スタン) 体もうつ伏せで床にある** (眠りの型の終わりは伏せの崩れの
    // 始まりと同じ向き)。立ちの型だと、寝ていた体が立ってから崩れた (本人 2026-10-14)
    const lying =
      PRONE_LOCOMOTIONS.has(this.locomotion) ||
      this.locomotion === 'prone_down' ||
      this.locomotion === 'prone_roll_down' ||
      this.locomotion === 'sleep'
    if (lying && this.upper.has(PRONE_DEATH_KEY)) {
      const upper = this.upper.get(PRONE_DEATH_KEY)
      const lower = this.lower.get('prone_death')
      if (upper && lower) {
        upper.reset().play()
        lower.reset().play()
        this.upperState = 'death'
        this.locomotion = 'prone_death'
        return
      }
    }

    /*
     * **しゃがんだまま正面から倒されたら、しゃがみから後ろへ崩れる** (本人 2026-10-14)。
     * 背後からは型が無いので立ちの型 (前へ倒れる)。
     *
     * 向きが分からない 1 通目 (生死の一通) でも、しゃがんでいればこちらを選ぶ。
     * 立ちの型で待つと、しゃがんでいた体が 2 通目までの間に立ち上がる。2 通目が
     * 「背後から」なら上で立ちの型へ替える
     */
    if (fromBehind !== true && this.upperState !== 'death' && CROUCH_LOCOMOTIONS.has(this.locomotion) && this.upper.has(CROUCH_DEATH_KEY)) {
      const upper = this.upper.get(CROUCH_DEATH_KEY)
      const lower = this.lower.get('crouch_death')
      if (upper && lower) {
        upper.reset().play()
        lower.reset().play()
        this.upperState = 'death'
        this.locomotion = 'crouch_death'
        this.crouchDeathGuessed = fromBehind === undefined
        return
      }
    }

    const state: Locomotion =
      fromBehind === undefined ? 'death' : fromBehind ? 'death_front' : 'death_back'
    const key =
      state === 'death_front' ? DEATH_FRONT_KEY : state === 'death_back' ? DEATH_BACK_KEY : DEATH_KEY
    // 型が無い皮でも倒れる。**倒れないほうが困る**
    const fallback = this.upper.has(key) && this.lower.has(state)
    const upper = this.upper.get(fallback ? key : DEATH_KEY)
    const lower = this.lower.get(fallback ? state : 'death')
    if (!upper || !lower) return
    upper.reset().play()
    lower.reset().play()
    this.upperState = 'death'
    this.locomotion = fallback ? state : 'death'
  }

  /**
   * 麻酔で眠らされた。**倒れるのと同じ道で流す。**
   *
   * --- 姿勢を切り替えるだけでは床に着かない ---
   * setLocomotion('sleep') で下半身を差し替えても、**立ったまま寝ている**絵に
   * なる。上半身が構えのままで、しかも重みの補間で入るので型が頭から流れない。
   * 実測すると腰 1.01m / 頭 1.51m — 立ち姿とほとんど同じだった。
   *
   * 倒れる型 (playDeath) はここを通していて、腰 0.17m / 頭 0.20m まで下りる。
   * **全身で床へ行く型は、両面を頭から流さないと着かない。**
   *
   * 眠りは倒れるのと違って**醒める**ので、起きるときに元へ戻す (wake)。
   */
  /**
   * 眠る。倒れる所から流す。
   *
   * @param settled もう床に居る (読み直しの続き)。倒れる所を飛ばして
   *   型の終わり (寝ている姿) に置く。一度きりの型で終わりで留まるので、
   *   時刻を末尾へ置けばそのまま寝た姿になる
   */
  playSleep(settled = false): void {
    // 仰向けに倒れている所で眠らされた。**倒れた姿のまま眠る** (型は流さない)
    if (SUPINE_LOCOMOTIONS.has(this.locomotion)) {
      this.sleepingDown = true
      return
    }
    const upper = this.upper.get(SLEEP_KEY)
    const lower = this.lower.get('sleep')
    if (!upper || !lower) return
    upper.reset().play()
    lower.reset().play()
    if (settled) {
      upper.time = upper.getClip().duration
      lower.time = lower.getClip().duration
    }
    this.upperState = 'sleep'
    this.locomotion = 'sleep'
  }

  /**
   * 仰向けに倒れた型で留まっているか (SUPINE_LOCOMOTIONS)。仰向けのまま眠っていた体が起きて、
   * 同じ倒れた姿へ戻る時に、倒れる型を頭から流し直さないために見る (remoteSoldier)
   */
  get lyingOnBack(): boolean {
    return SUPINE_LOCOMOTIONS.has(this.locomotion)
  }

  /** 眠りが明けた。**構えへ戻す** — 倒れる型と違って、ここから先がある */
  wakeFromSleep(): void {
    this.sleepingDown = false
    if (this.upperState !== 'sleep') return
    this.upperState = 'stance'
  }

  /**
   * 接続が切れた人の姿。
   *
   * 体はその場に残って撃たれるので、**倒れる型とは別**にしてある。
   * 死んでいるわけではないことが見て分かる必要がある。
   */
  playAway(): void {
    const upper = this.upper.get(AWAY_KEY)
    const lower = this.lower.get('away')
    if (!upper || !lower) return
    upper.reset().play()
    lower.reset().play()
    this.upperState = 'away'
    this.locomotion = 'away'
  }

  /**
   * 怯む。倒れない被弾で流す。
   *
   * 撃たれるたびに出すと連射の間ずっと怯み続けて棒立ちになるので、
   * どの被弾で呼ぶかは呼び出し側が絞る。
   */
  playHit(): void {
    if (this.dead) return
    const upper = this.upper.get(HIT_KEY)
    if (!upper) return
    upper.reset().play()
    this.upperState = 'hit'
  }

  /**
   * 復帰する。倒れた姿勢から待機へ戻す。
   *
   * 重みの補間はそのままなので、その場で起き上がる形になる。
   * 復帰地点へ跳ばすなら Player 側で位置も動かすこと。
   */
  revive(): void {
    this.upper.get(DEATH_KEY)?.stop()
    this.lower.get('death')?.stop()
    this.upperState = 'stance'
    this.locomotion = 'idle'
  }

  /** 発砲中は撃つモーション、やめたら待機姿勢に戻る。リロード中は無視する */
  setFiring(firing: boolean): void {
    if (this.upperState !== 'stance' && this.upperState !== 'fire') return
    this.upperState = firing ? 'fire' : 'stance'
  }

  /**
   * 実際に再生する上半身の action キー。
   * 待機姿勢は「構えているか」と「今どう動いているか」の両方で決まる。
   */
  private resolveUpperKey(): string {
    // 発砲の型。**拳銃では使わない。**
    //
    // 拳銃は単発なので、速く叩くと 1.20 秒のクリップが頭から流れ直し、
    // 構えとの間を何度も行き来する。上半身がくねって見えた。
    // 突撃銃は押しっぱなしで状態が続くので、この問題が出ない。
    //
    // 撃ったことは銃口炎・音・カメラの反動・照準の散らばりで既に伝わっている。
    // 型が無くても分からなくはならない。
    if (this.upperState === 'fire' && !this.pistol) {
      // 伏せ撃ちは専用の型。立ちの発砲を腹這いに載せると上体だけ起き上がる。
      // 銃ごとの伏せの構えがあれば撃つ間もそれ (WEAPON_AIM の注と同じ)
      const ownProne = this.heldWeapon ? weaponProneAimKey(this.heldWeapon) : ''
      if (this.locomotion === 'prone_idle' && this.upper.has(ownProne)) return ownProne
      if (PRONE_LOCOMOTIONS.has(this.locomotion) && this.upper.has(PRONE_FIRE_KEY)) {
        return PRONE_FIRE_KEY
      }
      /*
       * **しゃがみでは撃つ型に替えない。** 撃つ型は立ちの形しか無く、しゃがみの構え
       * (knee_ready) から替えると上体が起きて後ろへ反り、撃つたびに行き来して
       * ガクガクした (2026-10-10 本人)。しゃがみの握りと銃口の補正も knee_ready に
       * 合わせて詰めてある。下の構えの枝がしゃがみの構えを返す
       */
      const crouching = CROUCH_LOCOMOTIONS.has(this.locomotion)
      // 銃ごとの構えがあれば撃つ間もそれ (WEAPON_AIM の注)
      const own = this.heldWeapon ? weaponAimKey(this.heldWeapon) : ''
      if (!crouching && this.upper.has(own)) return own
      if (!crouching && this.upper.has(FIRE_KEY)) return FIRE_KEY
    }
    if (this.upperState === 'reload') {
      // 銃ごとに型を引き分ける。片手の拳銃を両手の型でリロードすると形が崩れる
      const key = this.reloadKey()
      if (this.upper.has(key)) return key
    }
    /*
     * 眠っている間。**倒れているのと同じ強さで留める。**
     *
     * 下半身が眠りの型に移っても上半身は構えたままなので、ここで揃えないと
     * 「寝た脚の上に銃を構えた上半身」になる。撃つ・リロードより後に置いて
     * あるのは、眠っている間はそもそもその状態に入らないから。
     */
    if (this.locomotion === 'sleep' && this.upper.has(SLEEP_KEY)) return SLEEP_KEY
    // 倒れている間は他の何よりも優先する
    if (this.upperState === 'death') {
      // 仰向けに倒れたまま死んだ (playDeath)。倒れる型の最終姿勢で留める
      if (SUPINE_LOCOMOTIONS.has(this.locomotion) && this.upper.has(this.fallKey)) return this.fallKey
      // 伏せたまま崩れている。**ここで返さないと上半身の重みが流れていない立ちの型へ
      // 寄って、上半身だけ T ポーズ**になった (2026-10-14)
      if (this.locomotion === 'prone_death' && this.upper.has(PRONE_DEATH_KEY)) return PRONE_DEATH_KEY
      if (this.locomotion === 'crouch_death' && this.upper.has(CROUCH_DEATH_KEY)) return CROUCH_DEATH_KEY
      // 倒れる向きの型があればそちら。無ければ元の 1 本
      if (this.locomotion === 'death_front' && this.upper.has(DEATH_FRONT_KEY)) {
        return DEATH_FRONT_KEY
      }
      if (this.locomotion === 'death_back' && this.upper.has(DEATH_BACK_KEY)) {
        return DEATH_BACK_KEY
      }
      if (this.upper.has(DEATH_KEY)) return DEATH_KEY
    }
    if (this.upperState === 'hit' && this.upper.has(HIT_KEY)) return HIT_KEY
    if (this.upperState === 'salute' && this.saluteCrouch && this.upper.has(SALUTE_CROUCH_KEY)) return SALUTE_CROUCH_KEY
    if (this.upperState === 'salute' && this.upper.has(SALUTE_KEY)) return SALUTE_KEY
    if (this.upperState === 'stab') {
      if (this.locomotion === 'prone_stab' && this.upper.has(PRONE_STAB_KEY)) return PRONE_STAB_KEY
      if (this.upper.has(STAB_KEY)) return STAB_KEY
    }
    /*
     * ボルト操作は構えを解いても最後まで流す。1 発ごとに必ず起きる動作なので、
     * 途中で切れると「撃ったのに動作していない」が頻繁に見える。
     *
     * **伏せには伏せの型を使う。** 立ちの型を腹這いの腰に載せると銃口が下を
     * 向いて地面に埋まる (伏せ撃ちの直後に必ず起きる)。
     *
     * 伏せ用が入っていないモデルでは**何も出さない** — 立ちの型へ落とすと
     * 埋まるので、伏せ撃ちの構えのまま通す。撃てない時間は変わらない
     * (fireCooldown は絵と別で数えている)。
     */
    if (this.upperState === 'bolt') {
      const prone = PRONE_LOCOMOTIONS.has(this.locomotion)
      if (prone && this.upper.has(PRONE_BOLT_KEY)) return PRONE_BOLT_KEY
      if (!prone && this.upper.has(BOLT_KEY)) return BOLT_KEY
    }
    if (this.upperState === 'sweep' && this.upper.has(this.fallKey)) return this.fallKey
    if (this.upperState === 'throw' && this.pair) {
      // **振りかぶりが残っている間は前半のまま。** 放した瞬間に後半へ渡すと、
      // 後半はまだ流れていない (updateThrow が振りかぶりの終わりを待つ) ので
      // 重みの行き先が止まったアクションになり、合計が 1 を下回って
      // バインドポーズ = T ポーズが埋まる (blend のコメント)。
      //
      // 軽く叩いたときだけ出る。押し続けて投げるぶんには振りかぶりが
      // 終わっているので、放した時点で後半がすぐ流れる。
      const key = this.waitingForWindup ? this.pair.windup : this.pair.release
      if (this.upper.has(key)) return key
    }
    // 起き上がりは中断できない。撃つ操作より優先する
    if (this.upperState === 'stand' && this.upper.has(STAND_KEY)) return STAND_KEY
    // 手が空なら、構えに入る手前で腕だけ降りる。**ロックは続く** —
    // 操作を返す時期 (ROLL_EXIT_PHASE) とは別の話
    if (this.upperState === 'roll' && this.rollArmsShowing && this.upper.has(ROLL_KEY)) {
      return ROLL_KEY
    }
    // 落下の受け身も中断させない。**上半身だけ構えに戻ると、脚だけ転がる**
    if (this.upperState === 'hard_land' && this.upper.has(HARD_LAND_KEY)) return HARD_LAND_KEY
    // 跳び越えも同じ。上だけ構えに戻ると、銃を構えたまま脚だけ跳ぶ
    if (this.upperState === 'vault' && this.upper.has(VAULT_KEY)) return VAULT_KEY
    if (this.upperState === 'vault_up' && this.upper.has(VAULT_UP_KEY)) return VAULT_UP_KEY
    // CQC も同じ。上だけ構えに戻ると、銃を構えたまま足を払う
    if (this.hooking) return CQC_HOOK_KEY
    if (this.upperState === 'cqc_throw' && this.upper.has(CQC_THROW_KEY)) return CQC_THROW_KEY
    if (this.upperState === 'cqc_miss' && this.upper.has(CQC_MISS_KEY)) return CQC_MISS_KEY
    if (this.upperState === 'hang_drop' && this.upper.has(HANG_DROP_KEY)) return HANG_DROP_KEY
    if (this.upperState === 'hang_climb' && this.upper.has(HANG_CLIMB_KEY)) return HANG_CLIMB_KEY
    if (this.upperState === 'hang_left' && this.upper.has(HANG_LEFT_KEY)) return HANG_LEFT_KEY
    if (this.upperState === 'hang_right' && this.upper.has(HANG_RIGHT_KEY)) return HANG_RIGHT_KEY
    // 箱が落ちた反応も中断させない。**上だけ構えに戻ると、銃を構えたまま驚く**
    if (this.upperState === 'bump' && this.upper.has(BUMP_KEY)) return BUMP_KEY
    // 梯子。**構えていても差し替えない** — 両手が塞がっている
    if (this.locomotion === 'climb_top' && this.upper.has(CLIMB_TOP_KEY)) return CLIMB_TOP_KEY
    if (this.locomotion === 'climb' && this.upper.has(CLIMB_KEY)) return CLIMB_KEY
    // 伏せへの出入りも同じ。上だけ構えに戻ると、寝ながら銃を構える形になる
    if (this.upperState === 'prone_down' && this.upper.has(PRONE_DOWN_KEY)) return PRONE_DOWN_KEY
    if (this.upperState === 'prone_rise' && this.upper.has(PRONE_RISE_KEY)) return PRONE_RISE_KEY
    if (this.upperState === 'prone_roll_down' && this.upper.has(PRONE_ROLL_DOWN_KEY)) {
      return PRONE_ROLL_DOWN_KEY
    }
    if (this.upperState === 'pat' && this.upper.has(PAT_KEY)) return PAT_KEY
    if (this.upperState === 'trapped' && this.upper.has(TRAPPED_KEY)) return TRAPPED_KEY
    if (this.upperState === 'trapped_hold' && this.upper.has(TRAPPED_HOLD_KEY)) return TRAPPED_HOLD_KEY
    if (this.upperState === 'trapped_out' && this.upper.has(TRAPPED_OUT_KEY)) return TRAPPED_OUT_KEY

    // 伏せている間、構えていなければ倒れた姿勢のまま。
    //
    // 非構えのクリップがこの姿勢に無いので、既定の代用に任せると
    // **構えの上半身**が出る。倒れた直後に何もしていないのに銃を構え直して見えた。
    // 吹き飛ばされる型は最終姿勢で留まっているので、それをそのまま使う。
    if (
      !this.aiming &&
      (this.locomotion === 'sweep' ||
        this.locomotion === 'shotgun_sweep' ||
        this.locomotion === 'cqc_thrown' ||
        this.locomotion === 'hit2back') &&
      this.upper.has(this.fallKey)
    ) {
      return this.fallKey
    }

    /*
     * 匍匐は**構えていても這う型のまま**。
     *
     * 立ち姿の照準クリップを腹這いの腰に載せると、背骨の補正
     * (alignSpineToUpperClip) が「立っている腰」との差を毎フレーム埋めようとして
     * 上半身が暴れる。腰が水平なので差が大きく、しかも再生位置で揺れる。
     *
     * 伏せ撃ち用のクリップが手に入るまでは、上下とも這う型で通す。撃てなくは
     * ならない (撃てるかどうかは持ち物が決めていて、絵とは別)。
     */
    if (PRONE_LOCOMOTIONS.has(this.locomotion)) {
      /*
       * 伏せ撃ちの型は**止まっているときだけ**。
       *
       * 這いながらは撃てない (domain/item/inventory.ts の canShoot)。撃てない
       * のに構えた型を出すと、狙えているように見えて弾が出ない。
       */
      // ナイフなら伏せた刺突の頭の 1 枚。銃の構えより先に見る
      if (this.aiming && this.locomotion === 'prone_idle' && this.knife && this.upper.has(PRONE_KNIFE_KEY)) {
        return PRONE_KNIFE_KEY
      }
      if (this.aiming && this.locomotion === 'prone_idle' && this.heldWeapon) {
        const own = weaponProneAimKey(this.heldWeapon)
        if (this.upper.has(own)) return own
      }
      if (this.aiming && this.locomotion === 'prone_idle' && this.upper.has(PRONE_AIM_KEY)) {
        return PRONE_AIM_KEY
      }
      // 銃ごとの伏せの脱力 (WEAPON_RELAXED の prone_idle)
      if (!this.aiming && this.heldWeapon) {
        const own = weaponRelaxedKey(this.heldWeapon, this.locomotion)
        if (this.upper.has(own)) return own
      }
      const key = relaxedKey(this.locomotion)
      if (this.upper.has(key)) return key
    }

    /*
     * 転がりの尻尾。**絵が流れている間は転がりの型のまま。**
     *
     * ロック (upperState) は終盤 0.78 で先に解ける — 立ち上がりに入った時点で
     * 操作を返さないと一拍止まって見えるため。そこで上半身まで戻すと、
     * 下半身は立ち上がりの途中なのに**上半身だけ銃を提げた型**になる。
     *
     * **他の型に譲る位置に置く。** 転がりの直後に着地や吹き飛びが始まることが
     * あり、上に置くと**尻尾がそれを潰す** (着地の型が出なくなった)。
     *
     * 返すのは playRoll が下半身と揃えて流し直した action。姿勢の表から引くと
     * 噛み合わない — あちらは常時繰り返し再生で、下半身が終わりで止まっている
     * 間に頭へ戻り、立ち上がりながら腕だけ転がり始めの形 (手を挙げた姿) になる。
     */
    /*
     * 手に何も無いなら、**尻尾は出さない。**
     *
     * 型の終わりは銃を構える形なので、出す物が無いと空の手で構える絵になる
     * (手榴弾を持って転がったとき)。ロックが解けた時点で提げた姿勢へ渡す。
     * 銃があるときは 0.2 秒前に戻ってくる (ROLL_WEAPON_LEAD) ので、
     * 構え直す動きとして噛み合う。
     */
    if (this.rollShowing && this.rollArmsShowing && this.upper.has(ROLL_KEY)) return ROLL_KEY

    // 覗きながら傾いている。上も同じ止め絵 — 構えの型に差し替えると上体が起きる
    if (LEAN_STATES.has(this.locomotion)) {
      const key = relaxedKey(this.locomotion)
      if (this.upper.has(key)) return key
    }

    if (this.aiming) {
      const crouching = CROUCH_LOCOMOTIONS.has(this.locomotion)
      /*
       * ナイフを構えた。立ち止まっていれば全身、動いていれば上半身だけを
       * この型から取る。**しゃがみも上半身はこの型** — 拳銃のしゃがみ構えで
       * 代用すると、しゃがんだ途端に銃を構える手になる。
       * 上半身だけのときの腰の扱いは alignSpineToUpperClip に注がある
       */
      // 伏せは上の PRONE_LOCOMOTIONS の枝が先に受ける (prone_knife)
      if (this.knife && this.upper.has(KNIFE_KEY)) return KNIFE_KEY
      // 拳銃も構えた型が銃ごとにあればそれ (handgun_aim / handgun_crouch_aim、本人 2026-11-16)
      if (this.pistol && this.heldWeapon) {
        const own = crouching ? weaponCrouchAimKey(this.heldWeapon) : weaponAimKey(this.heldWeapon)
        if (this.upper.has(own)) return own
      }
      if (this.pistol) {
        const key = crouching ? PISTOL_CROUCH_AIM_KEY : PISTOL_AIM_KEY
        if (this.upper.has(key)) return key
      }
      // しゃがんで構えた。銃ごとの型があればそれ (WEAPON_CROUCH_AIM)
      if (crouching && this.heldWeapon) {
        const key = weaponCrouchAimKey(this.heldWeapon)
        if (this.upper.has(key)) return key
      }
      if (crouching && this.upper.has(CROUCH_AIM_KEY)) return CROUCH_AIM_KEY
      // 立って構えた。銃ごとの構えがあればそれ (WEAPON_AIM)
      if (this.heldWeapon) {
        const key = weaponAimKey(this.heldWeapon)
        if (this.upper.has(key)) return key
      }
      return AIM_KEY
    }
    // 持っている銃に専用の型があればそれ (WEAPON_RELAXED)
    if (this.heldWeapon) {
      const key = weaponRelaxedKey(this.heldWeapon, this.locomotion)
      if (this.upper.has(key)) return key
    }
    // 拳銃は納めているので手ぶら。移動状態ごとに専用の型がある
    if (this.pistol) {
      const key = pistolKey(this.locomotion)
      if (this.upper.has(key)) return key
    }

    // 該当する非構えクリップが無ければ構えの姿勢で代用する
    const key = relaxedKey(this.locomotion)
    return this.upper.has(key) ? key : AIM_KEY
  }

  /**
   * 踏み切りのモーション。
   *
   * @param riseTime 上昇にかかる時間 (秒)。踏み切りの型がその間に収まるよう速度を合わせる。
   *   滞空全体ではなく上昇だけに合わせるのは、下降は jump_loop が受け持つため。
   */
  playJumpUp(riseTime: number): void {
    const action = this.lower.get('jump_up')
    if (!action) return
    if (riseTime > 0 && this.jumpUpDuration > 0) {
      action.setEffectiveTimeScale(this.jumpUpDuration / riseTime)
    }
    action.reset().play()
    this.locomotion = 'jump_up'
  }

  /**
   * 落下の受け身。**削られる高さから落ちたときだけ。**
   *
   * ただの着地 (playLanding) と分ける。体力が減ったことが体の動きにも出る
   * ようにしたいので、転がる型を最後まで流す。
   */
  playHardLand(): void {
    if (this.dead) return
    const upper = this.upper.get(HARD_LAND_KEY)
    const lower = this.lower.get('hard_land')
    if (!upper || !lower) return
    // **上下そろえて流す。** 下だけだと銃を構えたまま脚が転がる
    upper.reset().play()
    lower.reset().play()
    this.upperState = 'hard_land'
    this.locomotion = 'hard_land'
    this.rootSampleValid = false
  }

  /**
   * 窓枠を跳び越える。転がりの代わりに出る全身の型。
   *
   * 焼き込まれた移動 (2.06m) を辿る (ROOT_MOTION_CLIPS)。腰の上下は型に残して
   * あるので、跳ぶ絵は型が持っている — 位置のほうは床の高さのまま動く。
   *
   * @param reach 乗る型 (up) の焼かれた移動に掛ける倍率。乗る物の縁までの距離で soldier が決める
   */
  playVault(up = false, reach = 1): void {
    if (this.dead) return
    const name = up ? 'vault_up' : 'vault'
    const upper = this.upper.get(up ? VAULT_UP_KEY : VAULT_KEY)
    const lower = this.lower.get(name)
    if (!upper || !lower) return
    // 跳び越える型 (vault) は**ファイルの側で 1.2 倍速にしてある** (tools/retime_clip.js、本人 2026-10-30)
    upper.reset().play()
    lower.reset().play()
    this.upperState = name
    this.locomotion = name
    this.vaultUpReach = up ? reach : 1
    this.rootSampleValid = false
  }

  /**
   * 跳び越えを途中で切る。**先に床が無かった。**
   *
   * 型の残りは流さず普段の上半身へ戻す。下半身の型は一度きりなので、次の
   * 姿勢 (落下) へ渡るときに勝手に混ざって消える。
   */
  endVault(): void {
    if (this.upperState === 'vault' || this.upperState === 'vault_up') this.upperState = 'stance'
  }

  /**
   * 跳び越えた先へ落ちる間、**跳び越えの型を最後まで流してその姿のまま落ちる** (2026-11-03 本人
   * 「飛び越えた時の最後の pose のまま落ちればいい」)。型を切って普段の姿に戻すと棒立ちで落ち、
   * 滞空の型 (jump_loop) は脚が気持ち悪かった。
   *
   * 姿は跳び越えのままだが、**動きの縛り (vaulting) は解く** — 上下を止める・型の移動を辿るのは
   * 跳んでいる間だけで、落ちる間は重力で落ちる。着地 (releaseVaultFall) で普段へ戻す
   */
  holdVaultFall(): void {
    if (this.upperState === 'vault' || this.upperState === 'vault_up') this.vaultFallHold = this.upperState
  }

  /** 落ち切った。跳び越えの姿を畳む */
  releaseVaultFall(): void {
    if (!this.vaultFallHold) return
    if (this.upperState === this.vaultFallHold) this.upperState = 'stance'
    this.vaultFallHold = null
  }

  /** 跳び越えの姿のまま落ちている最中か (どちらの型か)。落ちていなければ null */
  get vaultFallHeld(): 'vault' | 'vault_up' | null {
    return this.vaultFallHold && this.upperState === this.vaultFallHold ? this.vaultFallHold : null
  }
  private vaultFallHold: 'vault' | 'vault_up' | null = null

  /** 上半身が普段の状態か (一度きりの全身の型・刺突・投げなどを流していない) */
  get upperFree(): boolean {
    return this.upperState === 'stance'
  }

  /** 跳び越え (越える / 乗る) の最中か。型が終わるまで操作は効かない */
  get vaulting(): boolean {
    return (this.upperState === 'vault' || this.upperState === 'vault_up') && this.vaultFallHeld === null
  }

  /** 一段上へ乗る跳び越えの最中か */
  get vaultingUp(): boolean {
    return this.upperState === 'vault_up'
  }

  /**
   * 一段上へ乗る型が、腰をどこまで上げたか (0 = 踏み切り前、1 = 乗り切った)。
   *
   * 型に焼かれた腰の高さの曲線をそのまま使う (上下は絵からは抜いてある)。
   * 位置をこれに沿って上げれば、足の運びと体の上がり方が合う。
   */
  vaultRise(): number {
    // 足の上がり方で上げる (FOOT_RISE_CLIPS)。測れなかった時は腰の曲線
    const foot = this.footRise('vault_up')
    return foot ?? this.riseProgress('vault_up')
  }

  /**
   * 縁から落ちてぶら下がる。**型が終わっても上半身を戻さない** — 最後のコマが
   * ぶら下がりの姿で、そのまま待つ。抜けるときは endHang / playHangClimb。
   */
  playHang(): void {
    this.playOneShotWhole(HANG_DROP_KEY, 'hang_drop')
  }

  /**
   * ぶら下がったまま横へ移る。終わったら endHang で待つ姿へ戻す。scale は FAST MOVE の倍率
   * (相手の画面では分からないので 1)
   */
  playHangShimmy(side: -1 | 1, scale = 1): void {
    const key = side < 0 ? HANG_LEFT_KEY : HANG_RIGHT_KEY
    const name = side < 0 ? 'hang_left' : 'hang_right'
    this.playOneShotWhole(key, name)
    // 速めて流す。位置は型の進み (oneShotPhase) に合わせて動くので、移る速さも同じだけ上がる
    this.upper.get(key)?.setEffectiveTimeScale(HANG_SHIMMY_RATE * scale)
    this.lower.get(name)?.setEffectiveTimeScale(HANG_SHIMMY_RATE * scale)
  }

  /** ぶら下がりから縁の上へ登る。終わればしゃがみの型へ渡る */
  playHangClimb(): void {
    this.playOneShotWhole(HANG_CLIMB_KEY, 'hang_climb')
  }

  /** ぶら下がりを抜ける (手を離した / 登り切った後の念のため)。上半身を普段へ */
  endHang(): void {
    if (
      this.upperState === 'hang_drop' ||
      this.upperState === 'hang_climb' ||
      this.upperState === 'hang_left' ||
      this.upperState === 'hang_right'
    )
      this.upperState = 'stance'
  }

  /** ぶら下がっている (落ちる途中・登る途中も含む) */
  get hanging(): boolean {
    return this.upperState === 'hang_drop' || this.upperState === 'hang_climb'
  }

  /** 一度きりの全身の型を頭から流す (上下そろえて) */
  private playOneShotWhole(key: string, name: Locomotion): void {
    if (this.dead) return
    const upper = this.upper.get(key)
    const lower = this.lower.get(name)
    if (!upper || !lower) return
    upper.reset().play()
    lower.reset().play()
    this.upperState = name as UpperState
    this.locomotion = name
    this.rootSampleValid = false
  }

  /** その一度きりの型がどこまで流れたか (0 = 頭、1 = 終わり) */
  oneShotPhase(name: Locomotion): number {
    const action = this.lower.get(name)
    if (!action) return 1
    const duration = action.getClip().duration
    return duration > 0 ? Math.min(1, action.time / duration) : 1
  }

  /** その一度きりの型が最後まで流れたか */
  oneShotDone(name: Locomotion): boolean {
    const action = this.lower.get(name)
    if (!action) return true
    return action.time >= action.getClip().duration - 1e-3
  }

  /**
   * 上下を抜いた型が、腰をどこまで上げた (下げた) か (0 = 頭、1 = 終わり)。
   *
   * 型に焼かれた腰の高さの曲線をそのまま使う (VERTICAL_STRIP_CLIPS で絵からは
   * 抜いてある)。位置をこれに沿って動かせば、足の運びと体の上下が合う。
   * 下がる型 (hang_drop) でも 0→1 で返る (終わりの高さを 1 にする)。
   */
  riseProgress(name: Locomotion): number {
    return this.trackProgress(name, 2)
  }

  /**
   * 同じ型の**前後**の進み (0 = 頭、1 = 終わり)。腰の前後の曲線から。
   *
   * 登る型は先に体が上がってから前へ出る (前後の曲線は後半に寄っている)。
   * 位置の前後をこれに、上下を riseProgress に沿わせると、壁に足が入らない。
   */
  forwardProgress(name: Locomotion): number {
    return this.trackProgress(name, 1)
  }

  /**
   * 倒れる型が**頭から今までに**動いた量 (模型の空間、m、正面 +Z)。倒れていない・
   * 移動を残す型でなければ null。返すのは流れている型の名前 (替わったら測り直す合図)
   *
   * @param end true なら今ではなく型の終わりまでの量
   */
  deathSlide(out: THREE.Vector3, end = false): string | null {
    if (this.upperState !== 'death') return null
    const name = this.locomotion
    if (!DEATH_SLIDE_CLIPS.has(name)) return null
    const stored = this.rootMotion.get(name)
    const action = this.lower.get(name)
    const scale = this.skeletonScaleOf()
    if (!stored || !action || scale === 0) return null
    const x0 = stored.values[0]
    const y0 = stored.values[1]
    sampleVectorTrack(stored.times, stored.values, end ? action.getClip().duration : action.time, this.scratchVector)
    // トラック空間は X/Y が水平 (consumeRootMotion と同じ)。+Y が模型の前 (+Z)
    const k = scale * (DEATH_SLIDE_SCALE[name] ?? 1)
    out.set((this.scratchVector.x - x0) * k, 0, (this.scratchVector.y - y0) * k)
    return name
  }

  /** 骨組みの縮尺 (トラックの cm → m)。模型が届く前は 0 */
  private skeletonScaleOf(): number {
    if (this.skeletonScale === 0) {
      const armature = this.hipsBone?.parent
      if (!armature) return 0
      this.skeletonScale = armature.getWorldScale(this.scratchVector).x
    }
    return this.skeletonScale
  }

  /** 腰の軌道の 1 成分 (0 = 横、1 = 前後、2 = 上下) を頭〜終わりで 0..1 に */
  /** 足の上がり (0〜1)。足を測った型 (FOOT_RISE_CLIPS) でなければ null */
  private footRise(name: Locomotion): number | null {
    const action = this.lower.get(name)
    const foot = this.footRises.get(LOWER_CLIPS[name])
    if (!action || !foot) return null
    return sampleScalar(foot.times, foot.rise, action.time)
  }

  private trackProgress(name: Locomotion, component: 0 | 1 | 2): number {
    const stored = this.rootMotion.get(name)
    const action = this.lower.get(name)
    if (!stored || !action) return 1
    const first = stored.values[component]
    const last = stored.values[stored.values.length - 3 + component]
    const span = last - first
    if (Math.abs(span) < 1e-6) return 1
    sampleVectorTrack(stored.times, stored.values, action.time, this.scratchVector)
    const now = component === 0 ? this.scratchVector.x : component === 1 ? this.scratchVector.y : this.scratchVector.z
    const t = (now - first) / span
    return Math.min(1, Math.max(0, t))
  }

  /**
   * ダンボールで敵にぶつかった。**箱が落ちて棒立ちになる。**
   *
   * 受け身と同じで上下そろえて流す。下だけだと銃を構えたまま脚が跳ねる。
   * 焼き込まれた移動は無い (実測 0.00m) ので、その場で反応して終わる。
   */
  playBump(): void {
    if (this.dead) return
    const upper = this.upper.get(BUMP_KEY)
    const lower = this.lower.get('bump')
    if (!upper || !lower) return
    upper.reset().play()
    lower.reset().play()
    this.upperState = 'bump'
    this.locomotion = 'bump'
  }

  /**
   * 伏せに入る / 伏せから起き上がる。**上下そろえて流す。**
   *
   * 姿勢が繋がっていないと、立った姿から 1 フレームで腹這いになる。
   * 起き上がりの型はしゃがみで終わるので、終わった先もしゃがみ。
   */
  playProneDown(): void {
    this.playWholeBody(PRONE_DOWN_KEY, 'prone_down')
  }

  playProneRise(): void {
    this.playWholeBody(PRONE_RISE_KEY, 'prone_rise', PRONE_RISE_RATE)
  }

  /**
   * 仰向けからうつ伏せへ、横へ半回転する。
   *
   * 吹き飛ばされた所から這い出す繋ぎ。転ぶ型 (sweep) は仰向けで終わるので、
   * そのまま這う型へ渡すと 1 フレームで裏返る。
   */
  playProneRollDown(): void {
    this.playWholeBody(PRONE_ROLL_DOWN_KEY, 'prone_roll_down')
  }

  /**
   * 眠っている人を叩く (左手でぽんぽん、しゃがんだまま)。**上下そろえて頭から流す。**
   * 型はしゃがみの姿で始まって終わるので、終わった先もしゃがみ
   */
  playPat(): void {
    this.playWholeBody(PAT_KEY, 'pat', PAT_RATE)
  }

  /** 叩く型を流している最中か */
  get patting(): boolean {
    return this.upperState === 'pat'
  }

  /**
   * 猫に釘付けになる。しゃがみ込んで猫へ手を伸ばし、**伸ばし切った姿で止まる**
   * (その後は撫で続ける playTrappedHold。domain/item/doll.ts)
   */
  playTrapped(): void {
    this.playWholeBody(TRAPPED_KEY, 'trapped')
  }

  /**
   * しゃがみ込み終えて、手を伸ばした先の猫を撫で続ける (TreatCat、繰り返し)。型の重みが寄って
   * 繋がるので、しゃがみ込む型の終わりから滑らかに移る
   */
  playTrappedHold(): void {
    this.playWholeBody(TRAPPED_HOLD_KEY, 'trapped_hold')
  }

  /** 解けた。**同じ型を逆に流して**立ち上がる。from (秒) の所から頭へ */
  playTrappedOut(from?: number): void {
    this.playWholeBody(TRAPPED_OUT_KEY, 'trapped_out', -1)
    if (from === undefined) return
    const upper = this.upper.get(TRAPPED_OUT_KEY)
    const lower = this.lower.get('trapped_out')
    if (upper) upper.time = Math.min(from, upper.getClip().duration)
    if (lower) lower.time = Math.min(from, lower.getClip().duration)
  }

  /**
   * 流している型を seconds ぶん進める。**途中から見た相手の型を合わせる。**
   *
   * 相手の姿には「その型になってからの秒数」が載っている (locomotionAge)。頭から
   * 流した直後にこれだけ進めれば、壁の裏から出てきた相手の登り切りが、体の位置と
   * 同じ所から始まる。mixer を回すので、混ぜの途中 (fade) も同じだけ進む。
   */
  skipAhead(seconds: number): void {
    if (seconds > 0) this.mixer.update(seconds)
  }

  private playWholeBody(key: string, state: Locomotion, rate = 1): void {
    if (this.dead) return
    const upper = this.upper.get(key)
    const lower = this.lower.get(state)
    if (!upper || !lower) return
    upper.reset().setEffectiveTimeScale(rate).play()
    lower.reset().setEffectiveTimeScale(rate).play()
    // 逆に流すなら終わりから。頭 (0) から逆へ流すと、流す間もなく終わる
    if (rate < 0) {
      upper.time = upper.getClip().duration
      lower.time = lower.getClip().duration
    }
    this.upperState = state as UpperState
    this.locomotion = state
  }

  /**
   * 着地のモーション。**足が着いた所 (LANDING_TOUCHDOWN) から流す** — Landing の頭 12 コマは空中で
   * 落ちてくる所なので使わない。膝を曲げて沈み、立ち姿に戻るまで
   */
  playLanding(rate = 1): void {
    const action = this.lower.get('jump_down')
    if (!action) return
    action.reset().setEffectiveTimeScale(rate).play()
    action.time = Math.min(LANDING_TOUCHDOWN, action.getClip().duration)
    this.locomotion = 'jump_down'
  }

  /**
   * 滞空中のループ。上昇の型が終わったらここへ移る。
   *
   * 入るたびに頭から流し直す。ループ用の action は起動時からずっと回っている
   * (重みが 0 なだけ) ので、そのままだと「たまたまその瞬間の位相」のポーズが出る。
   * 下降の入りは必ずクリップの先頭であってほしい。
   *
   * @param fallTime 想定される落下時間 (秒)。クリップ 1 周をこれに収める。
   *   落下ループは「膝を抱える → 着地へ向けて脚を伸ばす」という流れで作られており、
   *   0.93 秒のクリップを 0.26 秒の落下で流すと先頭 28% しか見えない。
   *   膝を抱えたまま固まって見えるのはそのため。
   */
  enterJumpLoop(fallTime: number): void {
    const action = this.lower.get('jump_loop')
    if (!action) return
    if (this.locomotion !== 'jump_loop') {
      if (fallTime > 0 && this.jumpLoopDuration > 0) {
        // 速くしすぎると脚が忙しなく回るので上限を設ける。
        // 長い落下 (段差から飛び降りるなど) では等速のままループさせる。
        const scale = THREE.MathUtils.clamp(this.jumpLoopDuration / fallTime, 1, JUMP_LOOP_MAX_SPEED)
        action.setEffectiveTimeScale(scale)
      }
      action.reset().play()
    }
    this.locomotion = 'jump_loop'
  }

  /** 刺突モーションを頭から再生する。終わると自動で待機姿勢に戻る */
  /**
   * ボルトを操作する。上半身だけ流す。
   *
   * 全身動作にしないのは、撃った後も足は動かせるため。狙撃銃を撃った直後に
   * その場から動けないと、撃った位置に釘付けになる。
   */
  /**
   * 投げる。
   *
   * 上半身だけなので、走りながらでも投げられる。手榴弾は退きながら足元へ
   * 落とすのが使い方の一つなので、投げるために止まらせない。
   */
  /**
   * 2 段の型を始める。振りかぶりを流し、**その終わりで勝手に止まる**
   * (clampWhenFinished)。以前のように再生速度を 0 にして押さえ込む必要がない。
   *
   * @param whole 全身の型か。**かがむ動作は上半身だけ切り出せない** —
   *   腰の向きが下半身と食い違って、腕だけがバインドポーズ (T ポーズ) に
   *   見えることがある。クレイモアの設置がそれだった。刺突と同じ扱いにする
   */
  private playPair(windup: string, release: string, whole = false): void {
    if (this.dead) return
    const first = this.upper.get(windup)
    if (!first) return
    // 前の型の下半身を畳む。全身の型 (クレイモア) は clampWhenFinished で
    // 最後の姿勢に留まるので、止めずに次へ移ると足だけかがんだまま残る
    if (this.pair?.whole) {
      this.lower.get(this.pair.windup as Locomotion)?.stop()
      this.lower.get(this.pair.release as Locomotion)?.stop()
    }
    first.reset().play()
    this.upper.get(release)?.stop()
    if (whole) {
      // 上下を同時に頭から流す。同じクリップなので腰の向きが食い違わない
      this.lower.get(windup as Locomotion)?.reset().play()
      this.lower.get(release as Locomotion)?.stop()
    }
    this.upperState = 'throw'
    this.pair = { windup, release, held: true, whole }
  }

  /**
   * 投げ始める。**伏せていれば伏せの型。**
   *
   * 立ちの型を腹這いに載せると腕だけが起き上がって振りかぶる (伏せ撃ちや
   * ボルトと同じ)。型を持っていなければ立ちへ落ちるので、伏せ用が入って
   * いないモデルでも投げられなくはならない。
   */
  playThrow(): void {
    if (PRONE_LOCOMOTIONS.has(this.locomotion) && this.upper.has(PRONE_THROW_WINDUP_KEY)) {
      this.playPair(PRONE_THROW_WINDUP_KEY, PRONE_THROW_RELEASE_KEY)
      return
    }
    this.playPair(THROW_WINDUP_KEY, THROW_RELEASE_KEY)
    const windup = this.upper.get(THROW_WINDUP_KEY)
    if (windup) windup.time = Math.min(THROW_WINDUP_START, windup.getClip().duration)
  }

  /**
   * いま流しているのが伏せの投擲か。
   *
   * **手を離れる割合が型ごとに違う** ので、呼ぶ側 (Game) がどちらの尺で
   * 測るかを選ぶのに要る。立ちは振り切る所が 30%、伏せは 36%。
   */
  get proneThrowing(): boolean {
    return this.pair?.windup === PRONE_THROW_WINDUP_KEY
  }

  /** クレイモアを構え始める。**かがむので全身** */
  /**
   * @param from どの姿勢から構えるか。**振りかぶりをその姿勢に合う所から始める。**
   *   構えの型は立ちから片膝立ちへ下りる 1.27 秒。頭から流すとしゃがんでいた人が
   *   一度立ち上がってから屈み直す (2026-10-05 に置いた直後の Shift 押しっぱなしで出た)。
   *   - 'stand'  … 頭から
   *   - 'crouch' … 腰が 0.63m まで下りる 1.0 秒目から
   *   - 'kneel'  … 置き終わった直後 (片膝立ちのまま)。**最後のコマから** = 振りかぶり無し。
   *     1.0 秒目から流すと腰が 0.45 → 0.63 → 0.45 と一度持ち上がって「ピクッ」と見える
   */
  playSetup(from: 'stand' | 'crouch' | 'kneel' = 'stand'): void {
    this.playPair(SETUP_WINDUP_KEY, SETUP_RELEASE_KEY, true)
    if (from === 'stand') return
    for (const action of [this.upper.get(SETUP_WINDUP_KEY), this.lower.get(SETUP_WINDUP_KEY as Locomotion)]) {
      if (!action) continue
      const duration = action.getClip().duration
      action.time = from === 'kneel' ? duration : Math.min(SETUP_CROUCH_START, duration)
    }
  }

  /**
   * 振り切る / 置き切る。
   *
   * **振りかぶりが終わるのを待ってから**後半へ移る (updatePair)。軽く叩いた
   * だけのときに途中で切り替えると、腕を引いている最中から次の型へ飛んで
   * 見た目が繋がらない。
   */
  releaseThrow(): void {
    if (this.pair) this.pair.held = false
  }

  /**
   * 置くのを解く。
   *
   * **構えていないのに置く型が来ることがある。** 途中から見えるようになった人が
   * それで、こちらには振りかぶりが流れていない。振りかぶりから流し直すと、
   * 実際にはもう置いている相手が構え直して見える。振りかぶりを終わった所から
   * 始める。
   */
  releaseSetup(): void {
    if (!this.pair) {
      this.playPair(SETUP_WINDUP_KEY, SETUP_RELEASE_KEY, true)
      // 振りかぶりを終わらせておく。updateThrow は残っている間は後半へ移らない
      const windup = this.upper.get(SETUP_WINDUP_KEY)
      if (windup) windup.time = windup.getClip().duration
      const lower = this.lower.get(SETUP_WINDUP_KEY as Locomotion)
      if (lower) lower.time = lower.getClip().duration
    }
    this.releaseThrow()
  }

  /** やめる。腕を下ろして構えに戻す (倒された・箱に入った) */
  cancelThrow(): void {
    if (this.upperState !== 'throw' || !this.pair) return
    /*
     * **止めない。重みを構えへ移すだけ。**
     *
     * stop() すると、その型はもう再生されていないのに重みの行き先としては
     * 残る。合計が 1 に届かず、足りない分に**バインドポーズ (T ポーズ)** が
     * 混ざる — 構えを解いた瞬間に一瞬だけ棒立ちになっていたのはこれ。
     *
     * 一度きりの型なので、放っておいても終わりで止まる。重みは blend が
     * 0 まで落とすので、それまでの数フレームは腕を下ろす動きとして見える。
     */
    this.pair = null
    this.upperState = 'stance'
  }

  /**
   * 刺突を途中でやめる。**箱を被って取り消す** (2026-11-08 本人「ダンボールをかぶることで
   * キャンセルするっていう技」)。止めずに重みを構えへ移すだけ (cancelReload と同じ)。
   * 下半身は箱の型が刺突より先に選ばれる (motion.ts の resolveLocomotion)
   */
  cancelStab(): void {
    if (this.upperState !== 'stab') return
    this.upperState = 'stance'
  }

  /**
   * 装填を途中でやめる。**止めずに重みを構えへ移すだけ** (cancelThrow と同じ)。
   *
   * stop() すると、再生されていない型が重みの行き先として残り、足りない分に
   * バインドポーズ (T ポーズ) が混ざる。
   */
  cancelReload(): void {
    if (this.upperState !== 'reload') return
    this.upperState = 'stance'
  }

  /**
   * 放した後の振り切り (後半の型) を流している最中か。流れ終わると構えへ戻る (finished)。
   * 構えを押したままでも、この間は次の振りかぶりを始めない (Game の updateGrenade)
   */
  get throwFollowingThrough(): boolean {
    return this.upperState === 'throw' && this.pair !== null && !this.pair.held
  }

  /** 振りかぶりが終わるまであと何秒か。軽く叩いただけなら残っている */
  get throwWindupLeft(): number {
    if (!this.pair || this.upperState !== 'throw') return 0
    const windup = this.upper.get(this.pair.windup)
    if (!windup) return 0
    /*
     * **実時間で返す。** 呼ぶ側は待ち時間として足すので (Game の setupRelease)、
     * クリップの秒のままだと**速めたぶんだけ長く待つ**ことになる。
     * クレイモアの振りかぶりは TRAP MASTERY で速まる (setSetupSpeed)。
     */
    const rate = windup.getEffectiveTimeScale() || 1
    return Math.max(0, (windup.getClip().duration - windup.time) / rate)
  }

  /** いま振りかぶった所で止まっているか */
  get throwWoundUp(): boolean {
    return !!this.pair?.held && this.throwWindupLeft <= 0
  }

  /**
   * 振りかぶりが終わっていたら後半へ移す。
   *
   * 保持そのものは clampWhenFinished がやる。ここがやるのは繋ぎだけ。
   */
  private updateThrow(): void {
    if (this.upperState !== 'throw' || !this.pair || this.pair.held) return
    const release = this.upper.get(this.pair.release)
    if (!release || release.isRunning() || release.time > 0) return
    if (this.throwWindupLeft > 0) return
    release.reset().play()
    if (this.pair.whole) {
      /*
       * 振りかぶりは**止めずに、重みで抜けさせる。**
       *
       * `stop()` は重みも再生位置も即座に 0 にする。置く型のほうは 0 から
       * 上げていくので、その間**どの型にも重みが乗らない**。実測で合計 0.18 まで
       * 落ちて素の姿勢が透け、**腰が 0.41m から 0.90m へ跳ねて立ち上がり、
       * また座り直す**ように見えていた。
       *
       * 2 つのクリップは繋がっている (振りかぶりの終わりと置く型の頭は腰も頭も
       * 差 0.00m) ので、重ねたまま入れ替えれば継ぎ目が出ない。振りかぶりは
       * 最後の姿勢で留まる (clampWhenFinished) ので、抜けるまで同じ形を保つ。
       */
      this.lower.get(this.pair.release as Locomotion)?.reset().play()
    }
  }

  /**
   * ボルト / ポンプを操作する。
   *
   * @param rate 再生速度。**撃てない時間と必ず一致させる** — 呼ぶ側は
   *   同じ倍率で尺を割って待つ (Game の fireCooldown)
   */
  playBolt(rate = 1): void {
    if (this.dead) return
    /*
     * **姿勢が先、銃が後。** 伏せているなら伏せの型を流す。腹這いに立ちの型を
     * 載せると銃口が下を向いて地面に埋まる (装填やボルトと同じ理由)。
     */
    const prone = PRONE_LOCOMOTIONS.has(this.locomotion) && this.upper.has(PRONE_BOLT_KEY)
    const upper = this.upper.get(prone ? PRONE_BOLT_KEY : BOLT_KEY)
    if (!upper) return
    upper.reset().setEffectiveTimeScale(rate).play()
    this.upperState = 'bolt'
  }

  /**
   * 爆風で吹き飛ばす。全身で流して、倒れた姿勢のまま留める。
   *
   * 上半身は終わったら 'stance' へ戻る (finished の扱いは他の一発物と同じ)。
   * **下半身は倒れたまま留まる**ので、伏せた体の上で構えて撃てる。
   * 上下を分けてあるのがそのまま伏せ撃ちになる。
   */
  /** 再生速度から尺を出し直す。呼ぶ側が速度と尺の食い違いを気にせずに済む */
  refreshKnockdownRates(): void {
    this.sweepDuration = SWEEP_LAND / this.sweepRate
    this.standDuration = this.standClipDuration / this.standRate
  }

  /** @param shotgun 散弾で飛ばされた。速く焼いた写し (shotgun_sweep) を流す。型が無い皮は爆風の型 */
  playSweep(shotgun = false): void {
    if (this.dead) return
    const fast = shotgun && this.upper.has(SWEEP_SHOTGUN_KEY) && this.lower.has('shotgun_sweep')
    const upper = this.upper.get(fast ? SWEEP_SHOTGUN_KEY : SWEEP_KEY)
    const lower = this.lower.get(fast ? 'shotgun_sweep' : 'sweep')
    if (!upper || !lower) return
    upper.reset().setEffectiveTimeScale(this.sweepRate).play()
    lower.reset().setEffectiveTimeScale(this.sweepRate).play()
    this.upperState = 'sweep'
    this.locomotion = fast ? 'shotgun_sweep' : 'sweep'
    this.fallKey = fast ? SWEEP_SHOTGUN_KEY : SWEEP_KEY
    this.sweepDuration = (fast ? SWEEP_SHOTGUN_LAND : SWEEP_LAND) / this.sweepRate
  }

  /**
   * 倒れている間に引く型。吹き飛ばされたなら sweep、CQC で投げられたなら
   * cqc_thrown。**倒れた後の扱いは同じ** (伏せ撃ち・這い出す・起きる) なので、
   * 状態は分けずに型だけ差し替える
   */
  private fallKey: string = SWEEP_KEY

  /**
   * CQC で投げられる。**倒れた後は爆風で倒れた時と同じ** (playSweep)。
   * 型は焼かれた移動を辿って、0.7m 後ろへ仰向けに倒れる
   */
  playThrown(): void {
    if (this.dead) return
    const upper = this.upper.get(THROWN_KEY)
    const lower = this.lower.get('cqc_thrown')
    if (!upper || !lower) return this.playSweep()
    upper.reset().setEffectiveTimeScale(CQC_RATE).play()
    lower.reset().setEffectiveTimeScale(CQC_RATE).play()
    this.upperState = 'sweep'
    this.locomotion = 'cqc_thrown'
    this.fallKey = THROWN_KEY
    // 背中が着くまで。サーバーがスタミナを減らすのも同じ時刻 (domain/player/cqc.ts)
    this.sweepDuration = CQC_LAND_SECONDS
    this.rootSampleValid = false
  }

  /**
   * ローリングの体当たりで後ろへ倒れる (しゃがんでいた所から、型 Hit2Back)。**倒れた後は爆風で
   * 倒れた時と同じ** (playSweep)。型が無ければ爆風の倒れ方で代わりにする
   */
  playRollFall(): void {
    if (this.dead) return
    const upper = this.upper.get(ROLL_FALL_KEY)
    const lower = this.lower.get('hit2back')
    if (!upper || !lower) return this.playSweep()
    upper.reset().setEffectiveTimeScale(ROLL_FALL_RATE).play()
    lower.reset().setEffectiveTimeScale(ROLL_FALL_RATE).play()
    this.upperState = 'sweep'
    this.locomotion = 'hit2back'
    this.fallKey = ROLL_FALL_KEY
    this.sweepDuration = ROLL_FALL_LAND
  }

  /**
   * CQC を掛ける (throw) / 空振りする (miss)。全身の型で、焼かれた移動を辿る。
   * 跳び越えと同じく、終わるまで操作は効かない (cqcBusy)
   */
  playCqc(kind: 'cqc_throw' | 'cqc_miss'): void {
    if (this.dead) return
    // どちらもフックから入る。フックの型が無い皮は前の型 (投げ / 空振り) を頭から
    const hookUpper = this.upper.get(CQC_HOOK_KEY)
    const hookLower = this.lower.get(CQC_HOOK_KEY)
    this.cqcHookOn = !!hookUpper && !!hookLower
    const upper = this.cqcHookOn ? hookUpper : this.upper.get(kind === 'cqc_throw' ? CQC_THROW_KEY : CQC_MISS_KEY)
    const lower = this.cqcHookOn ? hookLower : this.lower.get(kind)
    if (!upper || !lower) return
    upper.reset().setEffectiveTimeScale(CQC_RATE).play()
    lower.reset().setEffectiveTimeScale(CQC_RATE).play()
    this.upperState = kind
    this.locomotion = kind
    this.rootSampleValid = false
  }

  /** フックを流している最中か (投げに移る前、または空振り) */
  private cqcHookOn = false
  private get hooking(): boolean {
    return this.cqcHookOn && (this.upperState === 'cqc_throw' || this.upperState === 'cqc_miss')
  }

  /**
   * 掛かった CQC が、フックを振り抜く前の時刻 (CQC_HOOK_CUT) に来たら投げの型へ移る。
   * **投げの型はフックと同じ時刻から流す** — 投げの時の流れは前と同じ。型の重みの補間で繋がる
   */
  private updateCqcHook(): void {
    if (!this.hooking || this.upperState !== 'cqc_throw') return
    const hook = this.lower.get(CQC_HOOK_KEY)
    const upper = this.upper.get(CQC_THROW_KEY)
    const lower = this.lower.get('cqc_throw')
    if (!hook || hook.time < CQC_HOOK_CUT || !upper || !lower) return
    const at = hook.time
    upper.reset().setEffectiveTimeScale(CQC_RATE).play()
    lower.reset().setEffectiveTimeScale(CQC_RATE).play()
    upper.time = at
    lower.time = at
    this.cqcHookOn = false
    /*
     * 踏み込みはフックで進んだぶんを引いて、投げの型の残りを辿る。投げの型はこの時刻までに
     * フックより少し多く進んでいる (0.25m と 0.18m) ので、差を次のコマで足す —
     * 投げ切った時の 2 人の間合いが前と同じになる
     */
    const stored = this.rootMotion.get('cqc_throw')
    const hookStored = this.rootMotion.get(CQC_HOOK_KEY)
    if (stored && hookStored && this.rootSampleValid) {
      sampleVectorTrack(stored.times, stored.values, at, this.scratchVector)
      sampleVectorTrack(stored.times, stored.values, 0, this.scratchVector2)
      const throwX = this.scratchVector.x - this.scratchVector2.x
      const throwY = this.scratchVector.y - this.scratchVector2.y
      sampleVectorTrack(hookStored.times, hookStored.values, this.lastRootTime, this.scratchVector2)
      const hookX = this.scratchVector2.x
      const hookY = this.scratchVector2.y
      sampleVectorTrack(hookStored.times, hookStored.values, 0, this.scratchVector2)
      // 次のコマの差 = 投げの今 - (投げの今 - (投げの進み - フックの進み))
      this.lastRootSample.set(
        this.scratchVector.x - (throwX - (hookX - this.scratchVector2.x)),
        this.scratchVector.y - (throwY - (hookY - this.scratchVector2.y)),
        0,
      )
      this.lastRootTime = at
    } else {
      this.rootSampleValid = false
    }
  }

  /**
   * CQC で投げられている途中で**放された** (投げた側が倒れた)。倒れる型をやめて
   * 普段の姿へ戻す。倒れかけの姿から立ち姿へは、型の重みの補間で繋がる
   */
  releaseThrown(): void {
    if (this.fallKey !== THROWN_KEY) return
    if (this.upperState === 'sweep') this.upperState = 'stance'
    this.fallKey = SWEEP_KEY
  }

  /** CQC の型 (投げる / 空振り) が流れているか */
  get cqcBusy(): boolean {
    return this.cqcKind !== null
  }

  /** 流れている CQC の型。流れていなければ null */
  get cqcKind(): 'cqc_throw' | 'cqc_miss' | null {
    return this.upperState === 'cqc_throw' || this.upperState === 'cqc_miss' ? this.upperState : null
  }

  /** 伏せた所から立ち上がる。途中で止められない */
  playStand(): void {
    if (this.dead) return
    const upper = this.upper.get(STAND_KEY)
    const lower = this.lower.get('stand')
    if (!upper || !lower) return
    upper.reset().setEffectiveTimeScale(this.standRate).play()
    lower.reset().setEffectiveTimeScale(this.standRate).play()
    this.upperState = 'stand'
    this.locomotion = 'stand'
  }

  playStab(): void {
    if (this.dead) return
    // 伏せていれば伏せた刺突。型が無ければ立ちの刺突へ落ちる
    const prone =
      PRONE_LOCOMOTIONS.has(this.locomotion) &&
      this.upper.has(PRONE_STAB_KEY) &&
      this.lower.has('prone_stab')
    const upper = this.upper.get(prone ? PRONE_STAB_KEY : STAB_KEY)
    const lower = this.lower.get(prone ? 'prone_stab' : 'stab')
    if (!upper || !lower) return
    // 上下を同時に頭から流す。同じクリップなので腰の向きが食い違わない。
    // 速さは KNIFE MASTERY (stabSpeed)。上下に同じだけ掛ける
    upper.setEffectiveTimeScale(this.stabSpeed)
    lower.setEffectiveTimeScale(this.stabSpeed)
    upper.reset().play()
    lower.reset().play()
    this.upperState = 'stab'
    this.locomotion = prone ? 'prone_stab' : 'stab'
  }

  /**
   * 構えた所から一歩下がる。**下半身だけ** — 下がっている間は銃を下ろすので、上半身は
   * 脱力の型 (RELAXED_CLIPS の step_back)。焼かれた移動を辿り、0.7m・1 秒に合わせる (step.ts)
   *
   * @returns 型の尺 (秒)。型が無い皮では 0
   */
  playStepBack(crouching = false): number {
    if (this.dead) return 0
    const state = crouching ? 'crouch_step_back' : 'step_back'
    const lower = this.lower.get(state)
    if (!lower) return 0
    // 立ちもしゃがみも同じ時間 (STEP_BACK_SECONDS) で流し切る。しゃがみの型は膝を突き終わった後、
    // 同じ姿で 0.5 秒止まっているので、そこまで (CROUCH_STEP_BACK_SECONDS) を流す
    lower.reset().setEffectiveTimeScale(this.stepBackEnd(state, lower) / STEP_BACK_SECONDS).play()
    this.locomotion = state
    this.rootSampleValid = false
    return STEP_BACK_SECONDS
  }

  /** 下がる型を流し切る、型の時刻 (秒) */
  private stepBackEnd(state: string, action: THREE.AnimationAction): number {
    const duration = action.getClip().duration
    return state === 'crouch_step_back' ? Math.min(duration, CROUCH_STEP_BACK_SECONDS) : duration
  }

  /**
   * 下がる型の移動の倍率。**型に焼かれた距離を STEP_BACK_DISTANCE へ合わせる** —
   * 流し切るまでの腰の水平の移動を測って割る (型を差し替えても距離は変わらない)
   */
  private stepBackScale(state: string, stored: RootMotionTrack, action: THREE.AnimationAction): number {
    const cached = this.stepBackScales.get(state)
    if (cached !== undefined) return cached
    sampleVectorTrack(stored.times, stored.values, 0, this.scratchVector2)
    const x0 = this.scratchVector2.x
    const y0 = this.scratchVector2.y
    sampleVectorTrack(stored.times, stored.values, this.stepBackEnd(state, action), this.scratchVector2)
    const travel = Math.hypot(this.scratchVector2.x - x0, this.scratchVector2.y - y0) * this.skeletonScale
    const scale = travel > 1e-3 ? STEP_BACK_DISTANCE / travel : 1
    this.stepBackScales.set(state, scale)
    return scale
  }
  private readonly stepBackScales = new Map<string, number>()

  /** ローリングを頭から再生する。全身動作なので上下を同時に流す */
  playRoll(): void {
    if (this.dead) return
    const upper = this.upper.get(ROLL_KEY)
    const lower = this.lower.get('roll')
    if (!upper || !lower) return
    upper.setEffectiveTimeScale(ROLL_TIME_SCALE)
    lower.setEffectiveTimeScale(ROLL_TIME_SCALE)
    upper.reset().play()
    lower.reset().play()
    this.upperState = 'roll'
    this.locomotion = 'roll'
    this.rootSampleValid = false
  }

  /**
   * ローリングのルートモーションを、前回呼んだときからの差分で返す。
   *
   * 返すのはモデル空間の水平移動 (メートル)。上下はコード側の重力と接地判定に
   * 任せるので捨てる。再生速度を変えれば差分も自動的に変わるので、
   * 「速く転がる = 速く進む」が勝手に噛み合う。
   *
   * @returns 差分が取れたら true
   */
  consumeRootMotion(out: THREE.Vector3): boolean {
    // **いま流れている全身の型から引く。** roll だけを見ていたので、
    // 受け身は焼かれた移動を持っているのに誰も読まなかった
    const name = this.hooking ? CQC_HOOK_KEY : this.locomotion
    if (!ROOT_MOTION_CLIPS.has(name)) return false
    const stored = this.rootMotion.get(name)
    const action = this.lower.get(name)
    if (!stored || !action) return false

    if (this.skeletonScale === 0) {
      const armature = this.hipsBone?.parent
      if (!armature) return false
      this.skeletonScale = armature.getWorldScale(this.scratchVector).x
    }

    sampleVectorTrack(stored.times, stored.values, action.time, this.scratchVector)

    /*
     * **頭へ戻ったら、その差は移動ではない。**
     *
     * クリップが 1 周して time が 0 に戻ると、根元の位置も先頭へ跳ぶ。差を
     * そのまま渡すと**進んだぶんを 1 フレームで引き戻す**。一度きりにして
     * あれば起きないが、一覧から漏れた型がまた出たときにここで止まる。
     */
    if (this.rootSampleValid && action.time < this.lastRootTime) {
      this.lastRootSample.copy(this.scratchVector)
      this.lastRootTime = action.time
      return false
    }
    // 前のコマの時刻。止めていた境目を跨いだかを見るのに要る (下の hold)
    const prevTime = this.lastRootTime
    this.lastRootTime = action.time

    if (!this.rootSampleValid) {
      this.lastRootSample.copy(this.scratchVector)
      this.rootSampleValid = true
      return false
    }

    // トラック空間は X/Y が水平、Z が上下 (Armature の +90°X 回転のため)。
    // モデル空間では armature ローカルの +Y が前方 (+Z) に対応する。
    const scale =
      this.skeletonScale *
      (ROOT_DISTANCE_SCALE[name] ?? 1) *
      (name === 'vault_up' ? this.vaultUpReach : 1) *
      (name === 'step_back' || name === 'crouch_step_back' ? this.stepBackScale(name, stored, action) : 1)
    const hold = name === CQC_HOOK_KEY ? undefined : ROOT_MOTION_HOLD[name]
    if (hold) {
      /*
       * **前半は焼かれた移動の keep 倍だけ進み、残りは境目から早回しで辿る。**
       *
       * 境目から先は曲線全体を残り時間に圧縮して読む (形はそのまま、時間だけ
       * 縮める)。「残りの区間を引き伸ばす」と、型の終わりにある戻りの動きまで
       * 何倍にもなって、大きく前へ出てから戻った。前半で進んだ分は後半の倍率を
       * 下げて差し引くので、総距離は焼かれた通り。
       */
      const duration = action.getClip().duration
      const gate = duration * hold.until
      const f = (t: number, into: THREE.Vector3) => {
        // 始点を引いた「進んだ量」。前半は keep 倍、後半は前半の分 + 圧縮した全曲線 × 残りの倍率
        sampleVectorTrack(stored.times, stored.values, 0, into)
        const x0 = into.x
        const y0 = into.y
        if (t <= gate) {
          sampleVectorTrack(stored.times, stored.values, t, into)
          into.set((into.x - x0) * hold.keep, (into.y - y0) * hold.keep, 0)
          return
        }
        sampleVectorTrack(stored.times, stored.values, gate, into)
        const gx = (into.x - x0) * hold.keep
        const gy = (into.y - y0) * hold.keep
        sampleVectorTrack(stored.times, stored.values, duration, into)
        const total = Math.hypot(into.x - x0, into.y - y0)
        const rest = total > 1e-4 ? 1 - Math.hypot(gx, gy) / total : 1
        sampleVectorTrack(stored.times, stored.values, ((t - gate) / (duration - gate)) * duration, into)
        into.set(gx + (into.x - x0) * rest, gy + (into.y - y0) * rest, 0)
      }
      f(action.time, this.scratchVector)
      f(prevTime, this.scratchVector2)
      out.set(
        (this.scratchVector.x - this.scratchVector2.x) * scale,
        0,
        (this.scratchVector.y - this.scratchVector2.y) * scale,
      )
      return true
    }
    out.set(
      (this.scratchVector.x - this.lastRootSample.x) * scale,
      0,
      (this.scratchVector.y - this.lastRootSample.y) * scale,
    )
    this.lastRootSample.copy(this.scratchVector)
    return true
  }


  /**
   * 転がりの**ロック**が続いているか。この間は撃てず、向きも変えられない。
   *
   * 終盤で先に解ける (releaseRollIfSettling)。立ち上がりに入った時点で操作を
   * 返さないと、最終ポーズに固まった所からブレンドが始まって一拍止まって見える。
   */
  get rolling(): boolean {
    return this.upperState === 'roll'
  }

  /**
   * 転がりの**絵**がまだ流れているか。
   *
   * --- rolling と何が違うか ---
   * あちらは「もう動かしてよいか」。こちらは「もう転がって見えていないか」。
   * ロックは ROLL_EXIT_PHASE (0.78) で先に解けるので、**クリップはまだ 2 割
   * 残っている**。同じ getter で兼ねていたせいで、二段の型 (手榴弾の振りかぶり
   * など) が転がりの尻尾の中で始まって終わり、**一度も画面に映らなかった**。
   *
   * 一度だけ流す型 (ONE_SHOT_LOWER) なので、終われば time が尺で止まる。
   */
  /**
   * 転がりの型で腕をまだ使うか。**手が空なら構えに入る手前で降りる。**
   *
   * 型の折り返しで手が顔の横へ上がる (銃を構える形)。銃があれば戻ってくる
   * 銃と噛み合うが、投げ物では空の手で構える絵になる。
   */
  private get rollArmsShowing(): boolean {
    // ナイフも同じ。刃を持った手で銃を構える形になるので、手前で降りる
    if (!this.handsEmpty && !this.knife) return true
    const action = this.lower.get('roll')
    const duration = action?.getClip().duration ?? 0
    if (!action || duration === 0) return true
    return action.time < duration * ROLL_EMPTY_ARMS_PHASE
  }

  get rollShowing(): boolean {
    if (this.upperState === 'roll') return true
    const action = this.lower.get('roll')
    if (!action || !action.isRunning()) return false
    const duration = action.getClip().duration
    return duration > 0 && action.time < duration
  }

  /**
   * 転がりのロックが解けるまであと何秒か。転がっていなければ 0。
   *
   * **銃を先に戻す**のに使う (ROLL_WEAPON_LEAD)。
   */
  private get rollLockLeft(): number {
    if (this.upperState !== 'roll') return 0
    const action = this.lower.get('roll')
    if (!action) return 0
    const until = action.getClip().duration * ROLL_EXIT_PHASE
    const rate = action.getEffectiveTimeScale() || 1
    return Math.max(0, (until - action.time) / rate)
  }

  /**
   * 手が空いている型を流しているか。**武器を出さない間。**
   *
   * 規則そのものは domain (emptyHanded)。ここが足すのは転がりの終わり際
   * だけ — **操作が返る 0.2 秒前から銃を戻す**ので、構え直す動きが挟まる。
   *
   * 自機と他人で同じ物を読む。別々に書くと、自分では納めているのに相手の
   * 画面には出たまま、が起きる。
   */
  get barehanded(): boolean {
    if (this.upperState === 'roll') return this.rollLockLeft > ROLL_WEAPON_LEAD
    return emptyHanded(this.locomotion)
  }

  /** 終盤に入ったらロックを解く。クリップ自体は流れ続け、重みで抜けていく */
  private releaseRollIfSettling(): void {
    if (this.upperState !== 'roll') return
    const action = this.lower.get('roll')
    if (!action) return
    const duration = action.getClip().duration
    if (duration > 0 && action.time >= duration * ROLL_EXIT_PHASE) {
      this.upperState = 'stance'
    }
  }

  /** ナイフを振っている間か。武器の持ち替えに使う */
  get stabbing(): boolean {
    return this.upperState === 'stab'
  }

  /**
   * クレイモアを置いている最中の姿勢。置いていなければ null。
   *
   * **全身の型なので、位置に載せる姿勢もこれになる。** 他人の画面でも
   * かがんで見えないと、置いていることが誰にも分からない
   */
  get setupLocomotion(): 'claymore_windup' | 'claymore_place' | null {
    if (this.upperState !== 'throw' || !this.pair?.whole) return null
    /*
     * **上半身と同じ条件で見る** (resolveUpperKey)。
     *
     * 引き金を引いた瞬間に後半へ切り替えていた。かがみ切る前に引くと、
     * 後半のクリップはまだ流れていない (updateThrow が振りかぶりの終わりを
     * 待っている) ので、**重みの行き先が止まったアクションになる**。合計が
     * 1 を下回って**バインドポーズ = 立ち姿が透ける** (blend の注)。
     *
     * 画面では「しゃがむのが取り消されて、立ったまま置こうとする」に見えた。
     */
    return this.waitingForWindup ? 'claymore_windup' : 'claymore_place'
  }

  /**
   * まだ振りかぶりを流している最中か。**上下で同じ物を見る。**
   *
   * 押し続けている間 (held) はもちろん、軽く叩いて放した後も**振りかぶりが
   * 終わるまでは前半**。放した瞬間に後半へ渡すと、後半はまだ流れていない
   * ので重みが行き場を失う。
   */
  private get waitingForWindup(): boolean {
    return !this.pair || this.pair.held || this.throwWindupLeft > 0
  }

  /** リロードモーションを頭から再生する。終わると自動で構えに戻る */
  /**
   * 弾倉を替える。
   *
   * @param seconds 掛ける時間。**銃ごとに違う** (domain/item/weapons.ts) ので、
   *   クリップの尺をそこへ合わせて伸び縮みさせる。
   *
   * --- なぜ尺を合わせるか ---
   * 型は 1 本しかない (拳銃だけ別)。**時間をクリップ任せにすると、どの銃も
   * 同じ 3.33 秒になる。** 表には P90 3.0 / AK47 2.5 / XM2010 3.2 と書いてあるのに
   * 全部同じ手応えで、「P90 を選んでいるのに AK が入っている」ように感じていた。
   */
  playReload(seconds = 0): void {
    if (this.dead) return
    const action = this.upper.get(this.reloadKey())
    if (!action) return
    const clip = action.getClip().duration
    action.setEffectiveTimeScale(seconds > 0 && clip > 0 ? clip / seconds : 1)
    action.reset().play()
    this.upperState = 'reload'
  }

  /**
   * どの装填の型を流すか。**姿勢が先、銃が後。**
   *
   * 腹這いに立ちの型を載せると上体だけ起き上がる (伏せ撃ちと同じ理由)。
   * 拳銃で伏せている場合も伏せの型を採る — 片手か両手かの違いより、
   * 立っているか寝ているかの違いのほうが大きく崩れる。
   */
  private reloadKey(): string {
    if (PRONE_LOCOMOTIONS.has(this.locomotion) && this.upper.has(PRONE_RELOAD_KEY)) {
      return PRONE_RELOAD_KEY
    }
    if (this.pistol && this.upper.has(PISTOL_RELOAD_KEY)) return PISTOL_RELOAD_KEY
    return RELOAD_KEY
  }

  dispose(): void {
    this.mixer.removeEventListener('finished', this.onFinished)
    this.mixer.stopAllAction()
  }

}

/**
 * クリップをボーン単位で上下に分割する。
 * 両レイヤーが触るボーンが重ならないので、重みで混ざらず上書きとして働く。
 */
function splitClip(
  clip: THREE.AnimationClip,
  part: 'lower' | 'upper',
  name = `${clip.name}_${part}`,
): THREE.AnimationClip {
  const tracks = clip.tracks.filter((track) => {
    const isLower = LOWER_BODY_BONE.test(nodeNameOf(track.name))
    return part === 'lower' ? isLower : !isLower
  })
  return new THREE.AnimationClip(name, clip.duration, tracks)
}

/** `mixamorigHips.position` -> `mixamorigHips` */
function nodeNameOf(trackName: string): string {
  return trackName.slice(0, trackName.lastIndexOf('.'))
}

interface AimAxis {
  bone: THREE.Bone
  /** 骨の名前の末尾 (Spine / Neck / Head …)。首の向きの配分を引くのに使う */
  suffix: string
  weight: number
  /** ボーンのローカル座標で表した回転軸 (上下の曲げ用 = キャラの右方向) */
  axis: THREE.Vector3
  /** 同じくローカル座標での上方向。左右の旋回に使う */
  yawAxis: THREE.Vector3
  /** 旋回の配分。首から上は負で、背骨が回したぶんを打ち消す */
  yawWeight: number
  /**
   * 上乗せする前、mixer が書き込んだ状態のローカル回転。
   *
   * three.js は前フレームと同じ値になったボーンへの書き込みを省略するため
   * (PropertyMixer.apply の末尾にある差分チェック)、こちらの上乗せが残ったまま
   * 次のフレームでもう一度上乗せされる回がある。それを防ぐために保存して書き戻す。
   */
  base: THREE.Quaternion
  captured: boolean
}

/**
 * 名前の末尾でボーンを探す。GLTFLoader がノード名を正規化するため
 * (`mixamorig:Spine1` -> `mixamorigSpine1`) 完全一致では引けない。
 * 末尾一致なので `Spine` は `Spine1` に、`Head` は `HeadTop_End` に誤ヒットしない。
 */
export function findBoneBySuffix(root: THREE.Object3D, suffix: string): THREE.Bone | null {
  let found: THREE.Bone | null = null
  root.traverse((obj) => {
    if (found) return
    if (isBone(obj) && obj.name.endsWith(suffix)) found = obj
  })
  return found
}

/** 親が Bone でない最初の Bone = 骨格のルート (mixamorig:Hips) */
function findRootBone(root: THREE.Object3D): THREE.Bone | null {
  let found: THREE.Bone | null = null
  root.traverse((obj) => {
    if (found) return
    if (isBone(obj) && !(obj.parent && isBone(obj.parent))) found = obj
  })
  return found
}

/**
 * ルートボーンの水平移動をクリップから取り除く。
 *
 * 位置はコード側が権威なので、クリップに焼き込まれた移動をそのまま再生すると
 * 二重に動いてキャラが足元から離れていく。上下方向は歩行の揺れなので残す。
 *
 * 軸の対応はこのモデル実測: トラック空間で X/Y が水平、Z が上下。
 * (Armature ノードが +90°X 回転を持つため、glTF ワールドの Y 上方向とは一致しない)
 */
function stripRootMotion(
  clip: THREE.AnimationClip,
  rootBoneName: string,
  rest: { x: number; y: number; z: number } | null,
  /** 横 (X) だけは残す (SIDEWAYS_CLIPS)。腰を横へ出す姿勢そのものなので */
  keepSideways = false,
  /**
   * 上下 (Z) の残し方 (VERTICAL_STRIP_CLIPS)。undefined なら触らない、0 なら潰す
   * (位置のほうで上げる型)、それ以外は先頭からの差にこの倍率を掛けて残す
   * (位置で動かす量と型の上下が違う型。verticalResidual)
   */
  verticalKeep?: number,
): void {
  const track = clip.tracks.find(
    (t) => t.name.endsWith('.position') && sameNode(t.name, rootBoneName),
  )
  if (!track) return

  const values = track.values
  // 揃える先が取れなければ、そのクリップ自身の先頭で潰す (元の挙動)
  const restX = rest ? rest.x : values[0]
  const restY = rest ? rest.y : values[1]
  const restZ = rest ? rest.z : values[2]
  const firstZ = values[2]
  for (let i = 0; i < values.length; i += 3) {
    if (!keepSideways) values[i] = restX
    values[i + 1] = restY
    if (verticalKeep !== undefined) values[i + 2] = restZ + (values[i + 2] - firstZ) * verticalKeep
  }
}

/**
 * 上下を抜く型で、腰の上下をどれだけ残すか (先頭からの差に掛ける倍率)。
 *
 * 終わりを合わせる型 (VERTICAL_END_POSE) が無ければ 0 = 全部抜く。あれば、
 * 先頭が立ちの高さ (rest)、終わりがその型の腰の高さになる倍率。腰の軌道は
 * Armature の単位のまま比べるので縮尺は要らない。
 */
function verticalResidual(
  clip: THREE.AnimationClip,
  rootBoneName: string,
  rest: { x: number; y: number; z: number } | null,
  endPose: string | undefined,
  clips: THREE.AnimationClip[],
): number {
  if (endPose === undefined || !rest) return 0
  const track = clip.tracks.find(
    (t) => t.name.endsWith('.position') && sameNode(t.name, rootBoneName),
  )
  const end = hipsRestOf(clips, endPose, rootBoneName)
  if (!track || !end) return 0
  const clipSpan = track.values[track.values.length - 1] - track.values[2]
  if (Math.abs(clipSpan) < 1e-3) return 0
  return (end.z - rest.z) / clipSpan
}

/**
 * 型を骨に流して、腰のトラックの時刻ごとに**足の高さ**を測る (FOOT_RISE_CLIPS)。
 *
 * 一時の mixer で模型を動かすので、本物の mixer が型を流す前 (Animator の頭) に 1 度だけ呼ぶ。
 * 高さは模型の空間 (m) で測り、腰のトラックの単位へは腰の上下の比で直す (縮尺を持ち込まない)
 */
function measureFootRise(root: THREE.Object3D, clip: THREE.AnimationClip, rootBone: THREE.Bone): FootRise | null {
  const track = clip.tracks.find((t) => t.name.endsWith('.position') && sameNode(t.name, rootBone.name))
  const feet = FOOT_BONES.map((name) => findBoneBySuffix(root, name))
  if (!track || feet.some((b) => !b)) return null
  const n = track.times.length
  const footY = new Float32Array(n)
  const hipY = new Float32Array(n)
  const mixer = new THREE.AnimationMixer(root)
  const action = mixer.clipAction(clip)
  action.play()
  const at = new THREE.Vector3()
  for (let i = 0; i < n; i++) {
    action.time = track.times[i]
    mixer.update(0)
    root.updateMatrixWorld(true)
    let low = Infinity
    for (const bone of feet) low = Math.min(low, root.worldToLocal(bone!.getWorldPosition(at)).y)
    // 一度上がった足は下がらない。跳ぶ途中で両足が浮いて下がって見えるのを位置に持ち込まない
    footY[i] = i > 0 ? Math.max(footY[i - 1], low) : low
    hipY[i] = root.worldToLocal(rootBone.getWorldPosition(at)).y
  }
  action.stop()
  mixer.uncacheRoot(root)
  const footSpan = footY[n - 1] - footY[0]
  const hipSpan = hipY[n - 1] - hipY[0]
  const trackSpan = track.values[track.values.length - 1] - track.values[2]
  if (footSpan < 1e-3 || Math.abs(hipSpan) < 1e-3) return null
  const toTrack = trackSpan / hipSpan
  const rise = new Float32Array(n)
  const hipZ = new Float32Array(n)
  const endAboveFeet = hipY[n - 1] - footY[n - 1]
  for (let i = 0; i < n; i++) {
    rise[i] = Math.min(1, Math.max(0, (footY[i] - footY[0]) / footSpan))
    hipZ[i] = (hipY[i] - footY[i] - endAboveFeet) * toTrack
  }
  return { times: Float32Array.from(track.times), rise, hipZ }
}

/** 腰の上下を「足からの高さ」で残す (FOOT_RISE_CLIPS)。潰した後に上書きするので何度呼んでも同じ */
function keepKneeBend(clip: THREE.AnimationClip, rootBoneName: string, restZ: number, foot: FootRise): void {
  const track = clip.tracks.find((t) => t.name.endsWith('.position') && sameNode(t.name, rootBoneName))
  if (!track || track.times.length !== foot.times.length) return
  for (let i = 0; i < foot.hipZ.length; i++) track.values[i * 3 + 2] = restZ + foot.hipZ[i]
}

/** 時刻の並びに沿った値を線形に読む */
function sampleScalar(times: Float32Array, values: Float32Array, t: number): number {
  const n = times.length
  if (t <= times[0]) return values[0]
  if (t >= times[n - 1]) return values[n - 1]
  let i = 1
  while (times[i] < t) i++
  const k = (t - times[i - 1]) / (times[i] - times[i - 1])
  return values[i - 1] + (values[i] - values[i - 1]) * k
}

/** そのクリップの腰の水平位置 (先頭フレーム)。全クリップを揃える基準に使う */
function hipsRestOf(
  clips: THREE.AnimationClip[],
  clipName: string,
  rootBoneName: string,
): { x: number; y: number; z: number } | null {
  const clip = clips.find((c) => c.name === clipName)
  const track = clip?.tracks.find(
    (t) => t.name.endsWith('.position') && sameNode(t.name, rootBoneName),
  )
  if (!track) {
    console.warn(`[Animator] ${clipName} の腰の位置が取れない。姿勢の切り替えで体がずれる`)
    return null
  }
  return { x: track.values[0], y: track.values[1], z: track.values[2] }
}

/** 腰の回転トラック。上半身が前提とする腰の動きとして使う */
function hipsTrackOf(
  clip: THREE.AnimationClip,
  rootBoneName: string,
): THREE.QuaternionKeyframeTrack | null {
  const track = clip.tracks.find(
    (t) => t.name.endsWith('.quaternion') && sameNode(t.name, rootBoneName),
  )
  return (track as THREE.QuaternionKeyframeTrack) ?? null
}

/** 位置トラックを任意の時刻で線形補間して取り出す */
function sampleVectorTrack(
  times: Float32Array,
  values: Float32Array,
  time: number,
  out: THREE.Vector3,
): void {
  const count = times.length
  if (count === 0) return
  if (time <= times[0]) {
    out.fromArray(values, 0)
    return
  }
  const last = count - 1
  if (time >= times[last]) {
    out.fromArray(values, last * 3)
    return
  }
  let k = 0
  while (k < last && times[k + 1] < time) k++
  const span = times[k + 1] - times[k]
  const alpha = span > 0 ? (time - times[k]) / span : 0
  out.set(
    values[k * 3] + (values[(k + 1) * 3] - values[k * 3]) * alpha,
    values[k * 3 + 1] + (values[(k + 1) * 3 + 1] - values[k * 3 + 1]) * alpha,
    values[k * 3 + 2] + (values[(k + 1) * 3 + 2] - values[k * 3 + 2]) * alpha,
  )
}

/**
 * 与えた軸のまわりの成分だけ残す (swing-twist 分解の twist 側)。
 *
 * 「素材が作られた向き」を打ち消すのに使う。向きの違いは縦軸まわりの回転なので、
 * 前後の傾きまで一緒に消してしまわないように切り分ける。
 */
function keepTwist(q: THREE.Quaternion, axis: THREE.Vector3): void {
  const dot = q.x * axis.x + q.y * axis.y + q.z * axis.z
  const x = axis.x * dot
  const y = axis.y * dot
  const z = axis.z * dot
  const length = Math.sqrt(x * x + y * y + z * z + q.w * q.w)
  if (length < 1e-6) {
    q.identity()
    return
  }
  q.set(x / length, y / length, z / length, q.w / length)
}

/**
 * クォータニオントラックを任意の時刻で取り出す。
 * three の Interpolant を使わないのは、action の再生位置に対して
 * 都度 1 点だけ引きたいだけで、内部状態を持つ必要がないため。
 */
function sampleQuaternionTrack(
  track: THREE.QuaternionKeyframeTrack,
  time: number,
  out: THREE.Quaternion,
  scratch: THREE.Quaternion,
): void {
  const times = track.times
  const values = track.values
  const count = times.length
  if (count === 0) return

  if (time <= times[0]) {
    out.fromArray(values, 0)
    return
  }
  const last = count - 1
  if (time >= times[last]) {
    out.fromArray(values, last * 4)
    return
  }

  let k = 0
  while (k < last && times[k + 1] < time) k++
  const span = times[k + 1] - times[k]
  const alpha = span > 0 ? (time - times[k]) / span : 0
  out.fromArray(values, k * 4)
  scratch.fromArray(values, (k + 1) * 4)
  out.slerp(scratch, alpha)
}

/**
 * トラック名の対象ノードがこのボーンか。
 *
 * GLTFLoader はノード名にもトラック名にも PropertyBinding.sanitizeNodeName を通すので
 * (`mixamorig:Hips` -> `mixamorigHips`) 通常は単純比較で一致する。
 * 別経路で読み込んだモデルでもズレないよう、同じドメインルールで正規化してから比べる。
 */
function sameNode(trackName: string, boneName: string): boolean {
  // three.js の sanitizeNodeName と同じやり方: 空白は _、[ ] . : / は除去
  const normalize = (value: string) => value.replace(/\s/g, '_').replace(/[[\].:/]/g, '')
  return normalize(nodeNameOf(trackName)) === normalize(boneName)
}
