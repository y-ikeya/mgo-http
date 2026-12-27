import { carrySpeedScale, weaponOf, type WeaponId } from '../../../domain/item/weapons'
import { INNER_PART, innerOpacity, setBodyOpacity } from './skin'
import { BlobShadow } from './blobShadow'
import { castMovingShadow, MOVING_SHADOW_LAYER } from '../world/liveShadow'
import { boxMoveScale, runnerScale, setupSpeedScale, stabSpeedScale, type Skills } from '../../../domain/player/skill'
import { isGun, isPlaceable, isThrowable, isTwoHanded, type HeldId } from '../../../domain/item/held'
import {
  LADDER_SPEED,
  type Ladder,
  ladderAt,
  ladderGrip,
} from '../../../domain/stage'
import { TRAPPED_CROUCH_SECONDS, TRAP_APPROACH_SECONDS, TRAP_REACH } from '../../../domain/item/doll'
import {
  BOX_BUMP_STUN,
  KNOCK_DISTANCE,
  KNOCK_TIME,
  ROLL_STAGGER_SECONDS,
  FLINCH_SECONDS,
  fallDamage,
  knockSpeed,
} from '../../../domain/rule/damage'
import { SkyLight } from '../world/skylight'
import { PRONE_SPEED_SCALE, leanOf, stanceOf, type Lean, type Stance, COLLISION_HEIGHT, BODY_BOX } from '../../../domain/player/stance'
import * as THREE from 'three'
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js'
import { CharacterAnimator, findBoneBySuffix, warnMissingClips } from './animation'
import {
  CROUCH_WALK_TOP_SPEED,
  WALK_STICK,
  WALK_TOP_SPEED,
  type Locomotion,
} from '../../../domain/player/locomotion'
import { loadSoldier } from '../assets'
import { isMesh } from '../util/guards'
import { damp, dampAngle } from '../util/math'
import { stepMovement, type MoveResult, type Mover } from '../../../sim/space/movement'
import { PLAYER_HEIGHT as BODY_HEIGHT, PLAYER_RADIUS as DOMAIN_RADIUS, STEP_UP } from '../../../domain/player/moving'
import { can, type BodyState } from '../../../domain/player/moves'
import { CQC_DOWN_SECONDS, CQC_LAND_SECONDS, CQC_MISS_RECOVERY, CQC_PAIR_DISTANCE } from '../../../domain/player/cqc'
import { WATER_DRAG } from '../../../sim/judge/ballistic'
import type { Surface, Water } from '../../../domain/stage'
import {
  climbSurge,
  crawlSurge,
  resolveLocomotion,
} from './motion'
import { BoxMotion, advanceBoxLift, boxLift, createCardboardBox, disposeBox, keepBoxOutOfWalls, placeBox } from './box'
import { Footsteps, type Step } from '../../../domain/rule/footsteps'
import { MAX_HEALTH } from '../../../domain/rule/damage'
import { HandPin, LeftArmFollow, RightArmShift, SpineAim, climbGripWeight } from './armIk'
import { DeathSlide } from './deathSlide'
import { Weapon, WEAPON_CONFIGS, WEAPON_STANCE_LAMBDA } from '../arms/weapon'
import type { PlayerSnapshot } from '../../../application/protocol/types'
import type { WeaponTarget } from '../arms/weapon'

/** カプセルの円柱部分の長さ (m)。全高 = LENGTH + RADIUS * 2 */
const CAPSULE_LENGTH = 1.1
const CAPSULE_RADIUS = DOMAIN_RADIUS
// 寸法とドメインの数字が食い違ったら、どちらかを直すこと
if (CAPSULE_LENGTH + CAPSULE_RADIUS * 2 !== BODY_HEIGHT) {
  console.warn('[Soldier] カプセルの寸法と PLAYER_HEIGHT が食い違っている')
}

/**
 * 立ち姿勢の全高 (m)。カメラの注視点高さの基準でもある。
 *
 * **数字はドメインに置いてある** (domain/player/moving.ts)。梁をくぐれるか
 * どうかが遊びに効くし、地形の側も同じ数字を要る。ここでは寸法が食い違って
 * いないかだけ確かめて、そのまま流す。
 */
export const PLAYER_HEIGHT = BODY_HEIGHT
/** 移動判定に使う半径 (m)。XZ 平面では円として扱う */
export const PLAYER_RADIUS = CAPSULE_RADIUS

/**
 * 移動速度 (m/s)。
 *
 * クリップ実測値 (run 3.11 / run_back 2.55 / strafe 2.78〜3.26) に対して
 * 再生速度を補正するので足は滑らないが、離れるほどモーションが速回しになる。
 * 補正が 1.4 倍を超えるあたりから動きが漫画的に見え始める。
 *
 * ここを変えれば全部に効く。しゃがみ・構え・ダンボール・銃の重さは
 * すべてこの値への倍率として掛かるので、姿勢や武器ごとに直して回る必要が無い。
 * 3.8 → 3.04 に落としてある (0.8 倍)。クリップの実測に近づいたぶん、
 * 速回しも収まる方向。
 *
 * 3.04 → 2.74 (0.9 倍、本人 2026-10-15「全体的に移動が速い」)。しゃがみ・構え・
 * ダンボール・伏せも倍率で掛かっているので、全部が同じ割合で遅くなる。
 * 走りの型の実測 (3.11) の 0.88 倍速で回る
 */
const MOVE_SPEED = 2.74

/** 無敵の間の濃さ。消さずに薄くする — 居ることは見えていてよい */
const GHOST_OPACITY = 0.35
/**
 * STEALTH で消え切るまで (秒)。**じわっと消える** (2026-10-17 本人「一気に透明になるんじゃなくて」)。
 * 自分の体も他の人と同じく消える — 当たって 5 秒出ていることが自分の目でも読める
 */
export const STEALTH_FADE_OUT = 0.7
/** 暴かれて現れ切るまで (秒)。現れる瞬間は読めないと困るので速く */
export const STEALTH_FADE_IN = 0.15

/**
 * 構えている間の移動速度の倍率。
 *
 * 狙える代わりに機動力を失う、という交換条件をカメラの画角と両輪で作る。
 * 下げすぎると走りクリップの再生が遅くなりすぎてスローモーションに見える
 * (実測 3.11 m/s の run_fwd を 0.5 倍速で回すことになる)。
 */
const AIM_SPEED_SCALE = 0.55
/** 構えの入り抜けで速度が寄る速さ。急に止まると引っかかったように見える */
const SPEED_LAMBDA = 10
/**
 * しゃがみ移動の速度。走りに対する倍率。
 *
 * 絶対値ではなく倍率で持つのは、走る速さを変えても姿勢どうしの関係が崩れないため。
 * 「しゃがみは走りの 7 割」という設計判断のほうが、2.66 m/s という数値より寿命が長い。
 *
 * クリップの実測は 2.02 m/s なので、3.8 × 0.7 = 2.66 は 1.32 倍速で回ることになる。
 * 足は滑らない (再生速度を合わせている) が、動きはやや速回しに見える。
 * 1.4 倍を超えると漫画的になり始めるので、その手前。
 *
 * 構えの倍率とは掛け合わせない。掛けるとクリップが 0.7 倍速まで落ちて
 * スローモーションに見える。しゃがみは常に一定、で交換条件としては足りる。
 */
const CROUCH_SPEED_SCALE = 0.7
/**
 * 注視点を頭からどれだけ上に置くか (m)。
 *
 * 立ち姿勢で頭 1.465m / 注視点 1.530m と、6.5cm 上にあるのがちょうど良かった。
 * 頭より下に来るとキャラの体が肩越しの視界を塞ぐ。
 */
const VIEW_CLEARANCE = 0.1

/**
 * 置き終わってから何秒までを「片膝立ちのまま」と見るか。
 *
 * その間に構え直せば振りかぶりを飛ばす (姿勢が同じなので)。それを過ぎると
 * しゃがみの姿勢へ戻っているので、しゃがみからの構え (1.0 秒目から) になる
 */
const KNEEL_CARRY_SECONDS = 0.35

/** モデル未読み込み時の注視点の高さ (m) */
const FALLBACK_VIEW_HEIGHT = PLAYER_HEIGHT * 0.85
/** しゃがみ時の散布の倍率。止まって狙う価値をここで作る */
export const CROUCH_SPREAD_SCALE = 0.45

/**
 * 刺突中の移動速度の倍率。0 = その場に釘付け。
 *
 * 踏み込んで突く全身動作で、クリップにはルートモーションが無い。
 * 動けるようにすると脚が踏み込みの型のまま滑るので、止めたほうが破綻しない。
 *
 * ゲームとしても、1.67 秒その場から動けないという危険を負う形になり、
 * 間合いに踏み込む判断そのものが賭けになる。向きは変えられるので狙いは付けられる。
 */
const STAB_SPEED_SCALE = 0

/**
 * ダンボールを被っている間の移動速度。走りに対する倍率。
 *
 * 止まっていれば風景に紛れるが、動けば「箱が動いた」こと自体が情報になる。
 * 落としてあるのは、その一瞬の動きを見た側が判断する余地を残すため。
 * 速いと単なる目立つ的になる。
 *
 * 中のキャラは見えないので、しゃがみと違って再生速度との一致は要らない。
 */
const BOX_SPEED_SCALE = 0.7

/**
 * 集中しているとみなす速度の上限 (m/s)。
 *
 * 完全な 0 にすると、壁に押し付けたときの微小な揺れや押しのけで途切れる。
 * 歩き出したかどうかが分かれば足りる。
 */
const CONCENTRATE_MAX_SPEED = 0.15

/**
 * 自分の身体を描く順番。
 *
 * 味方の壁越しの発光 (renderOrder 999) より後。深度を見ない発光が
 * 自分の身体を貫いて見えるのを防ぐ。
 */
const SELF_RENDER_ORDER = 1000

/**
 * 倒れてから起き上がれるようになるまで (秒)。
 *
 * 転んだら**自分で起きるまで転んだまま**。時間で勝手に立たない。
 *
 * 伏せたまま撃つか、這って逃げるか、起きて動くかを選ばせたい。自動で立つと、
 * その選択が時計に奪われる — 撃とうとした瞬間に立ち上がり始めて、無防備な
 * 時間だけが残る。
 *
 * ここで置いているのは吹き飛ばされる型が終わるまでの分だけ。倒れ切る前に
 * 動けてしまうと、爆風を受けた事実がほぼ無かったことになる。
 */
const DOWN_LOCK = 0.35

/** 照準方向へ向き直る速さ */
const TURN_LAMBDA = 14

/**
 * 這い出すための寝返りで、腰の向きを打ち消すのにかける時間 (秒)。
 *
 * 転ぶ型と這う型は**頭の向きが逆**なので、渡すときに腰の向きを 180 度回して
 * 打ち消している (crawlFromDown)。型のほうは重みの補間で入れ替わるので
 * (animation.ts の LOWER_BLEND_LAMBDA = 12)、**その速さに合わせないと噛み合わ
 * ない** — 一息に回すと逆向きに入れ替わって見える。12 で 95% までおよそ 0.25 秒。
 */
const PRONE_TURN_BLEND = 0.25

/** 銃口のオフセット (m)。構えた右手あたりを想定した固定値 */
const MUZZLE_HEIGHT = 1.35
const MUZZLE_FORWARD = 0.35
const MUZZLE_RIGHT = 0.22

/**
 * 停止と判定する速度 (m/s)。入る側と出る側で閾値を変えてある。
 * 同じ値だと壁際で速度が閾値付近を上下したときに idle と移動が毎フレーム入れ替わる。
 */

/** 重力加速度 (m/s²)。現実と同じ値 */
const GRAVITY = 9.8
/**
 * ローリングは移動速度を持たない。クリップのルートモーションをそのまま位置に使う。
 *
 * 平均速度で動かすと、クリップが減速して着地しているのに同じ速さで進み続けるので
 * 足が接いた後も前へ滑る。加減速まで含めてクリップに従わせれば、その食い違いが
 * 原理的に起きない。再生速度を上げれば移動も自動的に速くなる。
 */
/**
 * 下降中に重力へ掛ける倍率。
 *
 * 上昇と下降で重力を変えるのは現実には無いが、跳躍の体感はこれで大きく変わる。
 * 重力そのものを上げると跳び出しまで鋭くなって「弾かれた」感じになるのに対し、
 * 落下だけ重くすると、踏み切りの感触と到達する高さを保ったまま
 * 浮いている時間だけを削れる。
 */
const FALL_GRAVITY_SCALE = 1.8
/**
 * 落下ループの再生速度を出すときの基準の高さ (m)。
 * ジャンプが無くなったので、段差から降りるときの想定として置いてある。
 */
const FALL_REFERENCE_HEIGHT = 0.6


/**
 * 堪える着地の尺 (秒)。**クリップの長さ (2.03s) に合わせる。**
 *
 * 途中で移動の型に戻すと、膝を突いたまま滑り出す。削られた高さから落ちたことを
 * 見せる動きなので、最後まで流す。
 *
 * **その場から動かない。** 転がる型だった頃は 3m 進んでいて、焼かれた移動を
 * 辿る仕掛け (ROOT_MOTION_CLIPS) が要った。膝を突いて堪えるだけの型に
 * 差し替わったので、その仕掛けからは外してある。
 */
const HARD_LAND_TIME = 2.03
/**
 * 軽い着地 (jump_down、膝を曲げる) を出しておく時間 (秒)。
 *
 * 型は Landing の脚 (足が着く 12 コマ目から、膝を曲げて沈み、立ち姿に戻る 34 コマ目まで)。
 * 0.16 秒だった頃は短すぎて着地が見えなかった (2026-10-21 本人「着地のモーションが消えた？」)。
 * **この間は動けない** (本人 2026-10-21)。膝を曲げて受け止めている間に歩くと、脚を曲げたまま
 * 滑って見えた
 */
/**
 * 軽い着地の型を流す速さ。**2 倍** (2026-10-22 本人「もっと早くていい、今すごいゆっくりで隙がでかい」)。
 * 動けない時間 (LANDING_TIME) も同じだけ縮む。他人の画面も同じ速さで流す (remoteSoldier.ts)
 */
export const LANDING_RATE = 2
const LANDING_TIME = (34 - 12) / 30 / LANDING_RATE
/**
 * 軽い着地の型を出す落下速度の下限 (m/s)。**1m (5.9 m/s) から** (2026-10-21 本人。2m (8.4 m/s) だった)。
 *
 * 落ちる速さは落ちる時の重力 (9.8 × FALL_GRAVITY_SCALE 1.8 = 17.6 m/s²) で決まる:
 * 段 1 つ (0.25m) で 3.0、跳躍の高さ (0.6m) で 4.6、肩の高さ (1.4m) で 7.0。
 * 段と跳躍で膝を曲げると一段降りるたびに屈んで見えるので拾わない。肩の高さの箱から
 * 飛び降りた時と、ぶら下がりから手を離した時 (1m ほど) は拾う
 * 削られる高さ (FALL_SAFE_SPEED 12 = 4.1m) はこの上で、そちらは受け身 (hard_land)。
 *
 * **型は接地した瞬間 (moved.landed) にだけ始める。** 2026-10-06 の朝に「空中で膝が
 * 曲がる」ように見えたのは、絵の高さを物理より 0.1 秒遅らせて均していた間
 * (524261b〜4f07536) だけで、均しは外れている。いまは物理と絵が同じ高さなので、
 * 接地で始めれば足が着いてから曲がる。
 */
const LANDING_MIN_SPEED = 5.9

/*
 * 跳び越え (vault)。**転がりの代わりに出る。**
 *
 * 転がろうとした先に低い障害 (窓枠・塀・木箱) があれば、転がる代わりに跳び越える。
 * 札は要らず、高さで決まる: 上面が足元から VAULT_MIN〜VAULT_MAX の間で、その上に
 * 体が通る隙間 (VAULT_HEADROOM) があり、向こう側 (VAULT_LANDING 先) に立てる場所が
 * ある。それ以上高い物は今まで通り壁。
 *
 * 審判は跳び越えの間だけ線を高く引く (stance.ts の VAULT_PROBE_HEIGHT = 1.3)。
 * VAULT_MAX はそれより低くないと、跳べたのに「壁を抜けた」で戻される。
 */
// 段差 (0.25) との間の高さ (0.26〜0.44) は上がれず跳べもしない。ステージ側でそこを避ける
// 0.45 だった頃、土嚢 (0.33〜0.47m) が段差 (0.25) にも跳び越えにも掛からず、立ち止まるしか無かった。
// 跳び越えが別の指 (F / ○) になって「しゃがみたいのに跳ぶ」が無くなったので、段差のすぐ上から跳べる
const VAULT_MIN = 0.3
const VAULT_MAX = 1.2
/** 障害を探す距離 (m)。近い順。体を付けて立つ (0.4) から一歩手前 (1.0) まで */
const VAULT_REACHES = [0.4, 0.55, 0.7, 0.85, 1.0] as const
/**
 * 着地を探す距離 (m)。**枠から先**の長さ。近いほうは「枠のすぐ先の箱」(乗る)、
 * 遠いほうは「越えた先の床」(越える)。型は越えるときに 2.06m、乗るときに縁から VAULT_UP_ONTO だけ乗った所まで進む
 */
const VAULT_LANDING_NEAR = 0.8
/** 乗る型 (vault_up) に焼かれた前への移動 (m) */
const VAULT_UP_BAKED = 1.13
/**
 * 乗った後、**縁からどれだけ上に入るか** (m、体の中心)。焼かれた通り 1.13m 進むと、体を付けて
 * 乗った最初の一歩が大きすぎた (2026-10-23 本人「最初の一歩目デカすぎ、距離は 2/3 でいい」)。
 * 一律に 2/3 (0.75m) にすると、少し離れて押した時に縁に届かず落ちたので、進む量は
 * 縁までの距離 + これにする。体を付けて押せば 0.35 + 0.4 = 0.75m (2/3)
 */
const VAULT_UP_ONTO = 0.4
/** 縁までの距離を探す刻み (m) */
const VAULT_EDGE_STEP = 0.05
const VAULT_LANDING_FAR = 1.3
/**
 * 奥行きの浅い台に乗る時に見る、もっと手前の距離 (m、枠の上面を見つけた所から先)。**どちらも**
 * 枠と同じ高さなら乗れる。点で見るので、2 か所の間 (0.2m) より薄い窓枠・手すりでは揃わない
 */
const VAULT_LANDING_SHALLOW = [0.0, 0.2] as const
/** 障害の上に要る隙間 (m)。屈んで越えるので身長より低くてよい */
const VAULT_HEADROOM = 1.0
/** 枠の上に体を置いたとき、これ以上押し戻されたら塞がっている (m)。窓の鉄棒・格子 */
const VAULT_CLEAR_PUSH = 0.05
/** 枠の上から少し先も見る距離 (m)。棒が枠の奥側に立っていることがある */
const VAULT_CLEAR_STEP = 0.4
/**
 * 跳んでいる間の体の当たり。**枠のすぐ上に置く球 1 つ。**
 *
 * 足元を 1.0m 上げた普通の筒で見ていた頃、球の上端 (1.95m) が低い鴨居 (1.93m) に
 * 当たって、跳ぶ型は流れるのに窓の外で止められた (開口 1.18m の窓)。体は屈んで
 * 枠を越えるので、当たりは枠の上面から VAULT_BODY_ABOVE の帯だけでよい。
 * 足元の持ち上げは枠の高さから決める (stepOver = 枠の高さ - 段差 + VAULT_BODY_LIFT)。
 */
const VAULT_BODY_LIFT = 0.1
/** 跳んでいる間の体の高さ (m)。球 1 つ = 段差 + 半径 × 2 */
const VAULT_BODY_HEIGHT = 0.95
/** 跳び越えの途中で真下がこれより深く抜けていたら、型を切って落ちる (m) */
const VAULT_FALL_DROP = 0.5
/** 型のここまでは切らずに流す (尺に対する割合)。手を掛けて体を回すまで */
const VAULT_FALL_PHASE = 0.6
/**
 * 跳び越えた先へ落ちる時に持ち越す前への速さの上限 (m/s)。**枠から離れるぶんだけ。**
 *
 * 跳んでいる型の速さ (1.2 倍速で 3m/s 前後) をそのまま空中へ持ち越していたので、柵の先が
 * 落ちていると、落ちる間ずっとその速さで進んで遠くへ着いた (2026-11-03 本人「柵を越えた
 * その推進力のまま下に落ちるから結構前に進みながら落ちる」)。枠を背にして真下へ落ちるくらいに留める
 */
const VAULT_FALL_CARRY = 0.8
/** しゃがみから乗る時、乗る型をここで切ってしゃがみへ渡す (尺に対する割合)。腰の上がりが 9 割の所 */
const VAULT_UP_CROUCH_CUT = 0.72
/** 先の床が枠の上面とこれ以内の差なら「同じ高さ」= 一段上へ乗る (m) */
const VAULT_SAME_LEVEL = 0.35
/** 枠への向きを測る本数。周りで跳べる上面が見つかる向きの平均を取る */
const VAULT_NORMAL_SAMPLES = 16
/** 向いている方向と枠の向きがこれ以上離れていたら跳ばない (rad)。横を向いて押した */
const VAULT_MAX_ANGLE = Math.PI / 3

/*
 * 縁にぶら下がる (hang)。**歩いて縁から出たら、落ちずに手を掛ける。**
 *
 * 転がり・跳び越え・梯子・水の中では出ない。下がこれより浅ければただ落ちる。
 * ぶら下がっている間は当たりを取らない (梯子と同じ)。位置は縁の外側の下 —
 * 手が縁に掛かる高さに腰が来るように、足元は縁から HANG_FEET_BELOW 下げる。
 * 型の上下は抜いてあって (VERTICAL_STRIP_CLIPS)、位置を型の腰の曲線に沿って
 * 動かす (vault_up と同じ)。
 */
/*
 * ぶら下がる姿 (足元が縁の 1.88m 下) が下の床に埋まらない深さ。1.6 で始めていて、
 * 木箱 (床から 1.64m) の縁で掴んだ体が下の建物の中に置かれた。それより浅い所は
 * ただ落ちる (落下の傷は付かない高さ)
 */
const HANG_MIN_DROP = 2.3
/** 縁の周りを測るとき、足元からどれだけ上まで見るか (m)。隣の高い物を「落ちている」と読まないため */
const HANG_LOOK_UP = 20
/** 這っていて頭か足が縁の外に出たとき、これより深ければ落ちずに止まって起き上がる (m) */
const PRONE_EDGE_DROP = 0.6
/**
 * 転がりから伏せる時に前へ滑る距離 (m)。
 *
 * その場で腹這いになると、飛び込んだ勢いが絵から消える。前が空いていれば
 * 半歩先に伏せる。壁や縁があればその手前まで (無ければ滑らない)。
 */
const PRONE_DIVE = 0.5
/** 伏せの頭と足に置く筒の半径と高さ (m)。壁に頭を入れない・縁から頭を出さないための当たり */
const PRONE_END_RADIUS = 0.2
const PRONE_END_HEIGHT = 0.45
/** 縁から外へ体の中心をどれだけ出すか (m)。待つ姿で手は体の中心の 0.22m 前 (壁側、body.html?clip=hang&bones で実測)。5cm 縁に掛けて胸が壁に付く距離 */
const HANG_OUT = 0.27 // 実機で「壁から 10cm 離す」(2026-09-22)
/**
 * 足元を縁からどれだけ下げるか (m)。ぶら下がりの姿 (登る型の頭、BracedHangToCrouch、
 * 足を壁に掛けた構え) で手は足元の 1.80m 上 (body.html?clip=hang&bones で実測)。
 * 2cm だけ縁の上に掛ける。
 */
const HANG_FEET_BELOW = 1.88 // 実機で「あと 10cm 下」(2026-09-22)
/**
 * 落ちる型 (BracedHang) の頭で、出た向きから壁向きへ 180° 回す長さ (型の尺に対する割合)。
 *
 * 型は始めから終わりまで壁向きで焼かれていて、回転を持たない。歩いて出た瞬間は
 * 外を向いているので、落ち始め (腰が下がる 0.3 秒) の間に体を回して掴みに行く。
 */
const HANG_TURN_PHASE = 0.27
/** 登りで前へ出る量 (m)。ぶら下がりの位置から。**上がり切ってから**進む */
const HANG_CLIMB_FORWARD = 0.5
/** 登りの上下がここまで進んだら (0..1) 前へ出始める */
const HANG_CLIMB_RISE_DONE = 0.9
/**
 * 壁の法線を測る本数と距離 (m)。**縁の点のすぐ周り**で、地面が落ちている向きを集める。
 *
 * 距離を 0.4 で取っていた頃、薄い縁 (窓枠・塀の上 0.24m) では輪のほとんどが落ちて
 * 向きが偏り、斜めに出ると壁と直角にならなかった。縁の点を先に出た向きで正確に
 * 出してから、その周り 0.15m の輪で見る — 落ちる側と乗る側が半々になり、平均が法線。
 */
const HANG_NORMAL_SAMPLES = 24
const HANG_NORMAL_REACH = 0.15
/** 角か平らな壁かの見分け。2 つの面の外向きがこれより揃っていれば (25° 以内) 平らな壁 */
const HANG_FLAT_COS = Math.cos((25 * Math.PI) / 180)
/** 法線に沿って縁まで詰める刻みと上限 (m) */
const HANG_EDGE_STEP = 0.05
const HANG_EDGE_REACH = 0.6
/** ぶら下がったまま 1 回で横へ移る量 (m)。型 (BracedHangLeft / Right) の腰の移動 */
const HANG_SHIMMY_STEP = 0.58
/**
 * 横へ移る型の腰の動き。**真横に等速ではない** — 持ち上げて弧を描く (2026-10-21 本人「若干重心が上に
 * 移動するアーチ」)。元の型 (BracedHangRight) の腰を 3 コマごとに写した物で、型の進み (0..1) に対して
 * 横の進み (0..1) と上がる量 (m)。型からは腰の動きを抜いてあるので (merge_clip の --in-place、
 * VERTICAL_STRIP_CLIPS)、位置のほうをこの通りに動かす
 */
const HANG_SHIMMY_CURVE: readonly { at: number; side: number; up: number }[] = [
  { at: 0 / 35, side: 0, up: 0 },
  { at: 3 / 35, side: 0.147, up: 0.012 },
  { at: 6 / 35, side: 0.316, up: 0.067 },
  { at: 9 / 35, side: 0.448, up: 0.136 },
  { at: 12 / 35, side: 0.521, up: 0.179 },
  { at: 15 / 35, side: 0.54, up: 0.184 },
  { at: 18 / 35, side: 0.55, up: 0.186 },
  { at: 21 / 35, side: 0.595, up: 0.18 },
  { at: 24 / 35, side: 0.669, up: 0.155 },
  { at: 27 / 35, side: 0.75, up: 0.106 },
  { at: 30 / 35, side: 0.843, up: 0.059 },
  { at: 33 / 35, side: 0.941, up: 0.014 },
  { at: 35 / 35, side: 1, up: 0 },
]

/** 型の進み (0..1) での腰の横の進みと上がる量 (HANG_SHIMMY_CURVE の間を直線で埋める) */
function hangShimmyAt(phase: number): { side: number; up: number } {
  const curve = HANG_SHIMMY_CURVE
  if (phase <= 0) return curve[0]!
  for (let i = 1; i < curve.length; i++) {
    const b = curve[i]!
    if (phase > b.at) continue
    const a = curve[i - 1]!
    const t = (phase - a.at) / (b.at - a.at)
    return { side: a.side + (b.side - a.side) * t, up: a.up + (b.up - a.up) * t }
  }
  return curve[curve.length - 1]!
}
/**
 * ぶら下がった姿の手の開き (m、体の中心から片手まで)。**両手の下に縁が要る** — 中心だけで見ていて、
 * 塔の角で右手が角の外の宙を掴んだ (2026-10-21 本人「右腕分だけ空中に浮いてる」)
 */
const HANG_HAND_SPAN = 0.32
/** 掴む時に、両手が縁に乗る所までずらしてよい量 (m) と刻み */
const HANG_FIT_REACH = 0.4
const HANG_FIT_STEP = 0.04
/** 横へ移る時に、縁が続いているかを見る縁の内側の深さ (m) */
const HANG_SHIMMY_INSET = 0.15
/** 縁が続いていると見なす高さの差 (m)。これより高低があれば縁が切れている */
const HANG_SHIMMY_LEVEL = 0.15

/**
 * 空中で進行方向を変えられる度合い (0 = 変えられない)。
 *
 * 空中で加速できるのは物理的におかしいうえ、跳ぶ判断が軽くなる。
 * 踏み切った時点の勢いだけで飛ぶことで、跳ぶ前に助走を付ける必要が生まれ、
 * 階段を登るにも「どこから踏み切るか」という判断が要るようになる。
 *
 * 向きは空中でも変えられる (カメラに追従する) ので、狙いは付けられる。
 * 変わるのは進む方向だけ。
 */
const AIR_CONTROL = 0

/**
 * Soldier から見た世界。地形の形は Game 側が握り、Soldier は問い合わせるだけ。
 * これにより Soldier は障害物の表現 (今は AABB、将来は TriMesh) に依存しない。
 */
export interface PlayerWorld {
  /** 位置を障害物の外へ押し戻す */
  resolveHorizontal(position: THREE.Vector3, radius: number, feetY: number, height?: number): void
  /** その位置で足が着く高さ */
  groundHeight(position: THREE.Vector3, radius: number, feetY: number): number
  /** その位置で頭がぶつかる高さ。何も無ければ Infinity */
  ceilingHeight(position: THREE.Vector3, radius: number, feetY: number): number
  /** その位置で足が乗る面の材質 (点で見る)。無い世界 (試写) では跳び越えが材質を見ない */
  surfaceAt?(position: THREE.Vector3, feetY: number): Surface
}

/**
 * モデルの正面は +Z (Mixamo/Blender 由来)。
 * Soldier は「ローカル -Z が前方」で組んであるので、読み込んだモデルを 180° 回して合わせる。
 */
const MODEL_YAW_OFFSET = Math.PI

/** 倒れている間に渡す移動入力。毎フレーム作らないよう使い回す */
/**
 * 登り切りの詰め物。
 *
 * **体の運びは型に任せる。** 素材 (ClimbingToTop、Ch35 で撮り直した物 2026-10-13) は
 * 腰の移動を持っていて、それを辿る (animation.ts の riseProgress / forwardProgress)。
 * 上下は腰の上下の曲線、前後は腰の前後の曲線のとおりに、掴んだ所から屋上へ渡す。
 *
 * 以前は素材が体の小さいキャラで撮られていて腰の移動が半分しか無く、移動を捨てて
 * 「〜1.0 秒で登る / よいしょで 0.35m / 55% から前へ」と**手で真似ていた**。
 * 素材と合っていないと掴んだ手が滑るので、試写のつまみで詰め続けることになっていた。
 *
 * 素材の動き (30fps、4.03 秒):
 *
 *   1〜15 コマ   梯子に掴まったまま
 *   15〜43       登る (腰 +0.7m)
 *   43〜57       よいしょと引き上げる
 *   57〜78       体を上げながら前へ踏み出す
 *   78〜         屋上で立ち直る
 */
export const CLIMB_TOP_TUNING = {
  /** 型を流す速さ。素材 4.03 秒は長いので詰める (尺 2.99 秒) */
  rate: 1.35,
  /**
   * 上端の何 m 手前で乗り越えに入るか。**素材で足が上がる量** (1.46m) に合わせる —
   * 型の上下をそのまま (引き伸ばさずに) 辿れる
   */
  lead: 1.46,
  /**
   * 前へ渡る量 (m)。素材の腰が前へ進む量は 1.35m だが、**その 2/3 の 0.9m** (2026-10-22 本人
   * 「登り終わったあと前に歩きすぎ」)。腰の前後の曲線 (forwardProgress) の形はそのまま、届く先だけ縮める
   */
  step: 0.9,
  /** 床があるかを踏んでみる距離 (m)。梯子の際では屋上か空かを読み違える */
  probe: 0.8,
}

const ZERO_MOVE = new THREE.Vector3()
/** 縁から出た時に、上端がこの距離 (m) の内にある梯子を上から掴む */
const LADDER_TOP_REACH = 0.6
/** 上から掴んだ時の足元 (上端から何 m 下)。登り切りの入り口 (lead) より下 */
const LADDER_TOP_MOUNT = CLIMB_TOP_TUNING.lead + 0.1
/**
 * 足元がこれより上 (上端から何 m 以内) なら**上端の上の床に立っている**。掴むと上から降り始める。
 * 床は上端の 0.33m 下 (梯子は床から 0.33m 上まで伸ばして置く)。登っている途中の体はここより下
 */
const LADDER_TOP_STAND = 0.8

/**
 * プレイヤーキャラクター。
 *
 * モデルが読み込まれるまではカプセルのプレースホルダーを出し、届いた時点で差し替える。
 * 外向きの API はプレースホルダーでもモデルでも同じで、Game 側はどちらの状態かを
 * 知らなくてよい (アニメーション関連の呼び出しはモデル未着なら黙って何もしない)。
 */
export class Soldier {
  /** シーンに add するルート */
  readonly object = new THREE.Group()
  private readonly deathSlide = new DeathSlide()
  /** 足元の丸い影。太陽の影マップには人を入れない (world/staticShadow.ts) */
  private readonly blob = new BlobShadow()
  /** 居る場所の空の見え方を材質に掛ける (屋内で暗くなる) */
  private readonly skyLight = new SkyLight()

  /** Y 軸回りの向き (rad)。0 = -Z 方向を向く */
  yaw = 0

  /** 体力。対戦では相手の弾で減る */
  health = MAX_HEALTH

  private placeholder: THREE.Group | null = null
  private animator: CharacterAnimator | null = null
  private weapon: Weapon | null = null
  /** ナイフ。刺突中だけ表示し、それ以外はライフルを出す */
  private knife: Weapon | null = null
  /** 調整用にナイフを出しっぱなしにするか */
  private knifePreview = false

  /** 現在の移動アニメの状態。切り替えのヒステリシス判定に使う */
  private locomotion: Locomotion = 'idle'
  /** 銃の持ち方が姿勢へ寄っている度合い (0 = 立ち, 1 = しゃがみ) */
  /**
   * 伏せの段取り。
   *
   *     none        伏せていない
   *     prone_down  伏せに入っている最中 (0.9 秒)
   *     prone       伏せている
   *     prone_rise  起き上がっている最中 (1.8 秒)
   *
   * **入り / 出を旗 1 つで表せない。** 入っている最中はまだ伏せていないし、
   * 出ている最中はもう伏せていない。旗 1 つにすると、繋ぎのモーションが
   * 流れている間の頭の高さも動けるかどうかも決められなくなる。
   */
  private proneStage: 'none' | 'prone_down' | 'prone' | 'prone_rise' | 'prone_roll_down' = 'none'
  /** 左手の骨。**伏せてボルトを引く間だけ銃を預ける先** */
  private leftHandBone: THREE.Bone | null = null
  /** 繋ぎのモーションの残り時間 (秒) */
  private proneShiftLeft = 0
  /** 伏せに入る間に前へ滑る速さ (m/s)。転がりからの飛び込みだけ > 0 */
  private proneDiveSpeed = 0
  /**
   * 寝返りの間に回す向き。**回している間だけ 0 より大きい。**
   *
   * 這い出すための転がり (crawlFromDown) で、**型が頭の向きを入れ替える分を
   * 打ち消す**ために回す。混ざる速さと同じ速さで 180 度回すので、世界から
   * 見た体は動かず、転がるだけになる。
   */
  private proneTurnFrom = 0
  private proneTurnOver = 0
  private proneTurnLeft = 0

  private weaponStance = 0
  /** 構えの補正の掛かり具合 (weapon.ts の aimTrim) */
  private aimTrimWeight = 0
  /** 構えの置き場所の掛かり具合 (伏せも含む、weapon.ts の setAimHoldWeight) */
  private aimHoldWeight = 0
  /** 提げている間の左手の掛かり具合 (weapon.ts の relaxedLeftHand) */
  private carryWeight = 0
  /** 補正で回った銃に左手を付いていかせる */
  private readonly leftArm = new LeftArmFollow()
  /** 梯子を登り切る間、手を掴んだ所に留める (armIk.ts の CLIMB_TOP_GRIPS) */
  private readonly gripRight = new HandPin('Right')
  private readonly gripLeft = new HandPin('Left')
  /** 構えている間、銃身の上下を照準へ合わせるよう背骨を曲げ直す (armIk.ts) */
  private readonly spineAim = new SpineAim()
  /** 構えている間、右手首をずらす (weapon.ts の rightShift) */
  private readonly rightArm = new RightArmShift()
  private readonly rightShiftNow = new THREE.Vector3()
  /** 照準の向き (世界)。拳銃の銃身を向ける先 */
  private readonly aimDir = new THREE.Vector3()
  /** 姿勢が変わっている速さ。散布に効かせる */
  private stanceRateValue = 0
  /** 読み込んだ体。銃を差し替えるときに手ボーンを引き直すのに要る */
  private model: THREE.Object3D | null = null
  /** いま持っている銃 */
  private weaponKind: WeaponId = 'rifle'

  /**
   * 選んでいるスキル。速さに効く 2 つ (FAST MOVE / CBOX MOVE) をここで読む。
   *
   * **決めるのはサーバー。** ここに入るのは skills の通で返ってきた値なので、
   * 予算を超えた選択が一瞬でも効くことはない (Game.setSkill)。
   */
  private skills: Skills = {}

  /** サーバーが認めたスキルを受け取る。試合中は変わらない */
  setSkills(skills: Skills): void {
    this.skills = skills
    // 置く型の速さだけは animator 側に持たせる (クリップの再生速度なので)
    this.animator?.setSetupSpeed(setupSpeedScale(skills))
    this.animator?.setStabSpeed(stabSpeedScale(skills))
  }

  /**
   * いま手にある物。
   *
   * **見た目の唯一の在り処。** どのモデルを出すか、銃を納めるかが全部ここから
   * 決まる。以前は boxed / stabbing / weaponKind から場合分けしていて、
   * 手に持てる物を増やすたびに条件が増えた (docs/design.md の 5)。
   */
  private held: HeldId = 'rifle'
  /**
   * 爆風で倒れているか。起き上がる操作をするまで続く。
   *
   * 倒れている間も撃てる (下半身だけ伏せた姿勢で留まり、上半身は構えに戻る)。
   * 立ち上がりに入ったら中断できない — そこが爆風を受けた代償になる。
   */
  private downed_ = false
  /** 倒れてからの時間 (秒)。DOWN_LOCK を過ぎるまで起き上がれない */
  private downElapsed = 0
  /**
   * 倒される前から構えていたか。
   *
   * 立っているとき構えていた人がそのまま伏せ撃ちに移れてしまうのを止める。
   * 一度指を離すまで下ろしたままにする。
   */
  private aimLatched = false
  /** 立ち上がりの最中か。ここに入ると入力を受け付けない */
  private standing = false
  private standTimer = 0

  /** 取り付けの基準。最初の 1 回で決めて、持ち替えでも使い回す */
  private attachRef: {
    matrix: THREE.Matrix4
    right: THREE.Vector3
    left: THREE.Vector3
  } | null = null
  /** 足音の勘定。実際に動いた距離で数える */
  private readonly footsteps = new Footsteps()
  /** 構えているか。向きの決め方と上半身の挙動が変わる */
  private aiming = false
  /** しゃがんでいるか。速度・視点の高さ・散布・モーションが変わる */
  private crouching = false
  /** 直近に受け取った照準の上下 (rad)。他プレイヤーへ送るのに控えておく */
  private aimPitch = 0
  /** 首の向き (体の正面からの差、rad)。構えていないときのカメラの向き */
  private lookYaw = 0
  /** 集中している時間 (秒)。姿勢を崩すか動いた瞬間に 0 へ戻る */
  private concentrateTime = 0
  /** 倒れているか。操作を一切受け付けなくなる */
  /**
   * そのステージの水面。**張っていなければ null。**
   *
   * 沈む速さを決めるのに要る。溺れたかどうかを決めるのはサーバー
   * (server/index.ts) で、こちらは落ち方だけを合わせる。
   */
  private water: Water | null = null

  setWater(water: Water | null): void {
    this.water = water
  }

  /** いま水の中に居るか。入った瞬間を 1 回だけ拾うのに使う */
  private inWater = false
  /** 水面を割った速さ (m/s)。しぶきの大きさになる。拾われたら 0 に戻る */
  private splashSpeed = 0

  /**
   * 水面を割ったなら、その速さ。**1 回の落水につき 1 度だけ。**
   *
   * しぶきを出すのは Game の仕事 (splashAt が水面の高さも範囲も知っている)。
   * ここは「割った」と「どれくらいの勢いで」だけを渡す。
   */
  consumeSplash(): number {
    const speed = this.splashSpeed
    this.splashSpeed = 0
    return speed
  }

  private down = false
  /** ダンボールを被っているか */
  private boxed = false
  private box: THREE.Object3D | null = null
  /** 箱の浮き上がり量 (m)。姿勢に遅れて追う */
  private boxLift = 0
  /** 箱の傾き。動いている向きへ倒す */
  private readonly boxMotion = new BoxMotion()
  /** 鉛直方向の速度 (m/s)。接地中は 0 */
  /**
   * 移動のドメインルールへ渡す体。位置は object のものをそのまま指す。
   *
   * 速度と接地はここが持ち主になる。Soldier 側の同名のフィールドは
   * このオブジェクトを覗くだけにして、真実の置き場を 1 つにする。
   */
  private readonly mover: Mover = {
    position: this.object.position,
    velocityY: 0,
    onGround: true,
    airX: 0,
    airZ: 0,
  }

  /** 接地。真実は mover が持つ */
  private get onGround(): boolean {
    return this.mover.onGround
  }
  private get velocityY(): number {
    return this.mover.velocityY
  }
  private set velocityY(value: number) {
    this.mover.velocityY = value
  }
  /**
   * いま落ちている速さ (m/s)。落ちていなければ 0。
   *
   * **着地する前に、これから食らう量が読める。** 悲鳴を上げるのに使う —
   * 落ち切ってから叫んだのでは間に合わない。
   */
  get fallingSpeed(): number {
    return this.onGround ? 0 : Math.max(0, -this.velocityY)
  }

  /** 着地モーションの残り時間 */
  /**
   * 空中に居る時間 (秒)。接地したら 0 に戻す。
   *
   * **短い浮きを空中扱いしない**ために測る (stance.ts の AIR_MOTION_DELAY)。
   */
  private airborneFor = 0
  /**
   * 階段を上っている残り時間 (秒)。
   *
   * 1 段上がるたびに足元が飛ぶので、その瞬間に立て直して**段の間も持たせる**。
   * 持たせないと、段の上を歩いている一瞬だけ走りの型に戻って点滅する。
   */
  private stairFor = 0
  /** 前のフレームの足元の高さ。段差を上がったかを見るのに使う */
  /** その階段は下りか。上りと下りで型が違う */
  private stairDown = false
  /** 地面を離れたときの高さ。**どれだけ落ちたか**を測るのに使う */
  /** 受け身の残り時間。ただの着地より長い */
  private hardLandTimer = 0
  /** 軽い着地 (膝を曲げる) の残り時間 */
  private landingTimer = 0
  /**
   * 跳躍の設定。高さを固定したまま重力を変えられるよう、初速は毎回 sqrt(2gh) で出す。
   * 重力だけ上げれば「同じ高さまで跳ぶが滞空が短い」になる。
   */
  private gravity = GRAVITY
  private fallGravityScale = FALL_GRAVITY_SCALE
  /**
   * このフレームで着地したときの落下速度 (m/s)。着地していなければ 0。
   *
   * 呼ぶ側 (Game) が拾ってサーバーへ送る。Soldier は体力を持たないので、
   * ここで削らない。
   */
  landedSpeed = 0

  /** 落下ループの再生速度を出すための想定落下高さ */
  private fallReferenceHeight = FALL_REFERENCE_HEIGHT
  /** ローリング中に進む向き。踏み切った時点で固定する */
  private rollYaw = 0
  /** 爆風で飛ぶ向きと、残り時間 (秒)。0 なら飛んでいない */
  private knockX = 0
  private knockZ = 0
  private knockLeft = 0
  /**
   * 受け身で流れる向き。**着いた瞬間に固定する。**
   *
   * 転がっている間に舵を切れると、落下が移動手段になる。落ちた勢いは
   * 落ちる前に決めた向きへ逃がす。
   */
  private hardLandYaw = 0
  /** CQC で流している型 (投げる / 空振り)。終わったのを見て空振りの隙へ移る */
  private cqcStarted: 'cqc_throw' | 'cqc_miss' | null = null
  /** 空振りの後の棒立ちの残り (秒)。この間は動けず、構えられない */
  private cqcRecoverLeft = 0
  /** 倒れたのが CQC で投げられたからか。倒れている間に引く型が違う (cqc_thrown) */
  private thrownFall = false
  /** 倒れたのがローリングの体当たりでか。倒れている間に引く型が違う (hit2back) */
  private rolledFall = false
  /** 投げられて倒れる向き。型に焼かれた移動をこの向きで辿る */
  private thrownYaw = 0
  /** 転がり始めたか。音を鳴らす側が 1 回だけ拾う */
  private rollStarted = false
  /** 跳び越えの下見に使う作業ベクトル */
  private readonly vaultProbe = new THREE.Vector3()
  /** 動かす前の足元。縁から出たときの縁の点になる */
  private readonly hangProbe = new THREE.Vector3()
  /** 飛び込み (diveReach) の探り用。hangProbe は縁へ戻す位置を持っているので流用しない */
  private readonly diveProbe = new THREE.Vector3()
  /** 右手の骨。投げ物の放物線と手榴弾の出る位置に使う。模型が届くまで null */
  private rightHandBone: THREE.Object3D | null = null
  /** 前のコマに転がっていたか。転がり終わりの 1 コマを捕まえる */
  private rolledLastFrame = false

  /** 右手の世界座標。骨が無ければ false (呼ぶ側が体の位置から出す) */
  rightHandAt(out: THREE.Vector3): boolean {
    if (!this.rightHandBone) return false
    this.rightHandBone.getWorldPosition(out)
    return true
  }
  /** 一段上へ乗る跳び越えの、始めた床と乗る先の高さ */
  private vaultFromY = 0
  private vaultToY = 0
  /** 跳び越える枠の上面の高さ (足元から)。跳んでいる間の当たりをそのすぐ上に置く */
  private vaultSillRise = 0
  /** ぶら下がりの段階。drop = 落ちて掴む途中、hang = 掴んで待つ、climb = 登る途中 */
  private hangStage: 'none' | 'drop' | 'hang' | 'climb' | 'shimmy' = 'none'
  /** 横へ移っている向き (-1 左 / 1 右)。hangStage が shimmy の間だけ意味を持つ */
  private hangShimmySide: -1 | 1 = 1
  /** 横へ移る先 (ぶら下がりの位置) */
  private readonly hangShimmyTo = new THREE.Vector3()
  /** 縁から出た瞬間の向き。落ちる型の頭でここから壁向きへ回す */
  private hangTurnFrom = 0
  /**
   * 位置を動かす進み (0..1) の、これまでの最大。**戻さない。**
   *
   * 落ちる型 (BracedHang) の腰は掴んだ所で一度沈んで跳ね返る (0.43 秒で最低、
   * その後 8cm 上がってまた下がる)。腰の曲線をそのまま位置に使うと、体ごと
   * 15cm 上下してバウンドして見えた。跳ね返りは型の絵に任せ、位置は一方向にだけ動かす
   */
  private hangProgressMax = 0
  /** 登りで前へ出始めた時点 (型の尺に対する割合)。-1 = まだ */
  private hangForwardFrom = -1
  /** 肩の並びから胸の向きを出すための骨。模型が届いたら引く */
  private leftArmBone: THREE.Object3D | null = null
  private rightArmBone: THREE.Object3D | null = null
  private readonly chestScratchL = new THREE.Vector3()
  private readonly chestScratchR = new THREE.Vector3()

  /**
   * 胸がワールドでどちらを向いているか (yaw、体の向きと同じ約束)。
   *
   * 型は腰や胸を勝手に回す (落ちる型の頭は 30° ほど斜め)。壁に正対させるのは
   * 根の向きではなく**胸**なので、肩の並び (左肩→右肩) と上向きの外積で胸の
   * 前を取り、その分だけ根を回して補う (hangMovement)。
   */
  private chestYaw(): number | null {
    if (!this.leftArmBone || !this.rightArmBone) return null
    const l = this.leftArmBone.getWorldPosition(this.chestScratchL)
    const r = this.rightArmBone.getWorldPosition(this.chestScratchR)
    const rx = r.x - l.x
    const rz = r.z - l.z
    if (rx * rx + rz * rz < 1e-6) return null
    // 前 = 上 × 右 = (0,1,0) × (rx,0,rz) = (rz, 0, -rx)
    return Math.atan2(-rz, rx)
  }
  /** 手を離した / 跳び降りた落下。着地までスティックを効かせない (舵は空中では切れない) */
  private steerlessFall = false
  private readonly hangFrom = new THREE.Vector3()
  private readonly hangTo = new THREE.Vector3()
  /** 縁の高さと、縁の外向き (単位ベクトル、XZ) */
  private hangTopY = 0
  private hangOutX = 0
  private hangOutZ = 0
  /** しゃがみから転がったか。転がり終わりでしゃがみへ戻す */
  private rollFromCrouch = false
  /** 前のコマで置く型 (claymore_place) が流れていたか。終わった瞬間を拾うため */
  private wasPlacing = false
  /** 当たりの形を透けて描く (?col=)。無ければ描かない */
  private colliderView: { capsule: THREE.Mesh; step: THREE.LineLoop; height: number } | null = null
  /** 置き終わってからの秒数。直後に構え直す時、片膝立ちの姿勢をそのまま使う */
  private sincePlaced = Number.POSITIVE_INFINITY

  /**
   * このステージの梯子。**Game が読み込んで渡す。**
   *
   * 無ければ登れないだけで、他は今までどおり動く。
   */
  private ladders: readonly Ladder[] = []
  /** いま掴んでいる梯子。null なら登っていない */
  private climbing: Ladder | null = null
  /** 登り切る型の残り (秒)。0 より大きい間は動かせない */
  private climbTopLeft = 0
  /** 梯子を向く角度。**掴んでいる間はカメラより優先する** */
  private climbYaw = 0
  /**
   * 梯子のどちら側に立っているか。**掴んだ時に決める。**
   *
   * 毎フレーム座標から決め直していたら、壁に押し戻された拍子に裏側へ
   * 回り込んで、そちらの壁で頭がつかえて途中で止まっていた。
   */
  private climbSide: 1 | -1 = 1
  /**
   * 押している前後の量 (-1..1)。**カメラを通さない生の値。**
   *
   * 梯子の上下はこれで決める。カメラ基準の向き (moveDir) を使うと、梯子を
   * 横から見ている間は「上」が体の前にならず、押しても登らない。
   */
  private stickForward = 0
  /**
   * 梯子を**上から**掴んだ直後、前 (登る) を効かせない。**一度離すまで。**
   * 縁へ歩いてきた前入力のままだと、掴んだそばから登り返して屋上へ戻る
   */
  private climbUpLatched = false
  /** 登り切る型の始めと終わりの足元。その間を渡す */
  private readonly climbFrom = new THREE.Vector3()
  private readonly climbTo = new THREE.Vector3()
  /** 登り切りで、型の腰の曲線がどこまで進んだか (上下 / 前後、0..1)。戻さない */
  private climbRise = 0
  private climbAhead = 0
  /**
   * 上から梯子へ**降りて掴んでいる**最中 (登り切りの型を逆に流している)。終われば
   * この梯子を side の側で掴む。順に登り切っている間は null
   */
  private climbMount: { ladder: Ladder; side: 1 | -1 } | null = null
  /** 掴む側を確かめるときの置き場。毎回作らない */
  private readonly climbProbe = new THREE.Vector3()
  private moveSpeed = MOVE_SPEED
  private aimSpeedScale = AIM_SPEED_SCALE
  /** 実際に使う速度。構えの入り抜けで目標へ寄せる */
  private currentSpeed = MOVE_SPEED
  /** アニメ側に反映済みの速度。変化したときだけ再生速度を引き直す */
  private appliedAnimationSpeed = MOVE_SPEED

  /** 実測の頭の高さ + 余裕。モデルが届くまではフォールバック */
  private currentViewHeight = FALLBACK_VIEW_HEIGHT

  private readonly scratchVelocity = new THREE.Vector3()
  /** コリジョン解決後の実移動量から求めた速度 (m/s) */
  private actualSpeed = 0

  private disposed = false

  constructor() {
    this.placeholder = buildPlaceholder()
    this.object.add(this.placeholder)
    this.box = createCardboardBox()
    this.object.add(this.box)
    this.object.add(this.blob.mesh)
  }

  /**
   * モデルを読み始める。**構築とは分けてある。**
   *
   * どのモデルを着るかは名前で決まるが (skin.ts)、名前を知っているのは
   * Game のほう。構築時に読み始めると、まだ名前が入っていない
   */
  start(skin: string): void {
    void this.load(skin)
  }

  get position(): THREE.Vector3 {
    return this.object.position
  }

  /** 現在の水平速度 (m/s)。壁に押し付けている間は 0 に落ちる */
  get speed(): number {
    return this.actualSpeed
  }

  /**
   * 姿勢が変わっている速さ (1/秒)。立ち上がり / しゃがみ込みの最中に大きくなる。
   *
   * 頭の高さが変わることは、このゲームでは移動と同じ重みを持つ。遮蔽を越えるか
   * 越えないかがそれで決まるので、**止まったまましゃがみ連打で頭だけ上下させる**のが
   * 一番安い覗き方になってしまう。動くのと同じだけ狙いが散るようにする。
   */
  get stanceRate(): number {
    return this.stanceRateValue
  }

  /**
   * このフレームで足を踏んだなら音量を返す。
   * 音を鳴らすのは Game の仕事なので、ここでは判定だけする。
   */
  /** 転がり始めたなら true。1 回の転がりにつき 1 回だけ */
  consumeRollStart(): boolean {
    const started = this.rollStarted
    this.rollStarted = false
    return started
  }

  consumeFootstep(): Step | null {
    if (this.down) return null
    const p = this.object.position
    return this.footsteps.update(p.x, p.y, p.z, this.locomotion, this.onGround)
  }

  /**
   * 他のプレイヤーへ送る状態を切り出す。
   *
   * 速度を送らないのは意図的。受け取った側は位置を補間するだけで、
   * 自前で動きを進めない。移動アニメも推定せず state をそのまま再生する。
   * 予測を持ち込むのはサーバー権威にしてからで、今はまず「ずれない」ほうを取る。
   */
  /** 最後に送った locomotion と、それになった時刻 (ms)。型の経過 (locomotionAge) に使う */
  private sentLocomotion: Locomotion | null = null
  private locomotionSince = 0

  snapshot(id: string, time: number): PlayerSnapshot {
    const locomotion = this.locomotion
    if (locomotion !== this.sentLocomotion) {
      this.sentLocomotion = locomotion
      this.locomotionSince = time
    }
    return {
      id,
      time,
      x: this.object.position.x,
      y: this.object.position.y,
      z: this.object.position.z,
      yaw: this.yaw,
      pitch: this.aimPitch,
      // 視点の向きとリロードは呼ぶ側が持っている。あちらで上書きする
      cameraYaw: this.yaw,
      reloading: false,
      // 無敵かどうかはサーバーが書き込む。名乗る値ではない
      protectedNow: false,
      // STEALTH を着ているかは呼ぶ側 (持ち物) が持っている。あちらで上書きする
      stealthed: false,
      locomotion,
      locomotionAge: (time - this.locomotionSince) / 1000,
      aiming: this.aiming,
      weapon: this.weaponKind,
      crouching: this.crouching,
      boxed: this.boxed,
      // いま手にある物。**ここが唯一の在り処になる。** いまは既存の状態から
      // 組み立てているが、持ち物 (Carried[]) を Soldier が持つようになったら
      // そちらを直接返す
      held: this.held,
      concentrating: this.isConcentrating,
      saluteHeld: this.saluteHeld,
      /*
       * **手榴弾を振りかぶっている間だけ。**
       *
       * 選んで手にしているだけでは立たない (抜いていないピンは戻せる)。
       * throwing はクレイモアを置くときにも立つので、手にある物も見る —
       * 見ないと、クレイモアを構えて撃たれた人の足元に**手榴弾が湧く**。
       */
      holdingGrenade: this.throwing && this.held === 'grenade',
    }
  }

  /** 倒れているか。この間は操作を受け付けない */
  get isDead(): boolean {
    return this.down
  }

  /** ダンボールを被っているか。この間は撃てない */
  get isBoxed(): boolean {
    return this.boxed
  }

  /**
   * ダンボールの出し入れ。
   *
   * 空中では切り替えない。落下中に被ると、着地までの間だけ箱が宙に浮く。
   */
  toggleBox(): void {
    this.setBoxed(!this.boxed)
  }

  /**
   * 箱を被る / 下ろす。
   *
   * **持ち替えから呼ばれる。** 箱は道具系の 1 つなので、手にした瞬間に被る。
   * 立てない場面 (転がり中・倒れている・敬礼中) では被れない。
   */
  setBoxed(on: boolean): void {
    if (on === this.boxed) return
    if (on && !this.canWearBox) return
    this.boxed = on
    this.animator?.setBoxed(this.boxed)
    // 被る = 屈む。箱の高さはしゃがみ姿勢に合わせてある。
    if (this.boxed) {
      this.crouching = true
      this.aiming = false
      // 刺している途中なら取り消す。当たりを出す前なら刺さらない (Game が Melee も止める)
      this.animator?.cancelStab()
    }
  }

  /**
   * いま箱を被れる体勢か。
   *
   * **持ち替えの側も同じ答えを見る** (domain/item/inventory.ts の canWearBox)。
   * ここだけで弾いていた頃は、転がり中に C を押すと**持ち物は箱に替わったのに
   * 体は被らない** — HUD だけが被っていると言う状態になっていた。
   */
  get canWearBox(): boolean {
    return can(this.body, 'box')
  }

  /** 首をどちらへ向けるか (カメラの向き − 体の向き、rad、左が正)。呼ぶ側が毎フレーム渡す */
  setLookYaw(delta: number): void {
    this.lookYaw = Math.atan2(Math.sin(delta), Math.cos(delta))
  }

  /** いま流している型の名前。検証の読み出し (?debug) 用 */
  get currentLocomotion(): Locomotion {
    return this.locomotion
  }

  /**
   * 体の状態を 1 つに。**できるかは domain の表 (player/moves.ts) で決める。**
   *
   * 動作の入口ごとに条件を手書きしない。ここで旗を集めて、入口は can() を引くだけ。
   * rolling は転がりそのもの (跳び越え・ぶら下がりを混ぜた `rolling` getter ではない)
   */
  get body(): BodyState {
    return {
      onGround: this.onGround,
      dead: this.down,
      downed: this.downed,
      standingUp: this.standing,
      sleeping: this.sleepLeft > 0,
      boxed: this.boxed,
      bumping: this.bumping,
      saluting: this.saluting,
      stabbing: this.stabbing,
      rolling: this.animator?.rolling ?? false,
      // 跳び越えの姿のまま落ちている間も、構える・撃つ・転がるは跳び越えと同じく塞ぐ
      vaulting: this.vaulting || this.animator?.vaultFallHeld != null,
      hanging: this.hanging,
      onLadder: this.onLadder,
      prone: this.proneStage !== 'none',
      landing: this.landing,
      inWater: this.inWater,
      aiming: this.aiming,
      crouching: this.crouching,
      cqc: this.cqcBusy,
      stepping: this.stepLeft > 0,
      flinching: this.flinchLeft > 0,
      crawling: this.crawling,
      proneShifting: this.proneShifting !== null,
      trapped: this.trappedStage !== 'none',
    }
  }

  /** 箱を脱ぐ。構える・撃つ・転がるなど、隠れるのをやめる操作から呼ぶ */
  private dropBox(): void {
    if (!this.boxed) return
    this.boxed = false
    this.animator?.setBoxed(false)
  }

  /**
   * 麻酔で眠っている残り時間 (秒)。0 なら起きている。
   *
   * 秒数を決めるのはサーバー (domain/player/stamina.ts の SLEEP_SECONDS)。
   * こちらは知らせを受けて数えるだけ — **自分で起きられると麻酔が効かない**。
   */
  private sleepLeft = 0
  /** 眠らされたときの長さ (秒)。残りを割合で出すのに要る */
  private sleepSpan = 0

  /** いま眠っているか。呼ぶ側が操作を止めるのに使う */
  get sleeping(): boolean {
    return this.sleepLeft > 0
  }

  /**
   * 眠りの深さ。**1 が眠った瞬間、0 が起きた瞬間。**
   *
   * 画面の暗さがこれに従う。残り秒数を数字で出すより、**暗がりが引いていく**
   * ほうが「もうすぐ起きる」が体で分かる — 数えている間は操作できないので、
   * 読む物を増やしても仕方がない。
   */
  get sleepDepth(): number {
    if (this.sleepSpan <= 0) return 0
    return Math.max(0, Math.min(1, this.sleepLeft / this.sleepSpan))
  }

  /**
   * 麻酔で眠らされた。**その場に倒れて動けない。**
   *
   * 箱も構えも解く。眠った体が箱を被ったままなのも、銃を構えたままなのも
   * おかしい。倒れるのと違って**起きる**ので、持ち物は失わない。
   */
  sleep(seconds: number, settled = false): void {
    if (this.down) return
    /*
     * **倒れている (仰向け) 所で眠らされたら、そのまま眠る。** 以前はここで黙って戻っていて、
     * サーバーは眠らせたのに本人は起き上がって歩き回れた (撃っても当たらない) — 2026-11-14 本人。
     * 起き上がり・這い出し・構えは表 (moves.ts の眠り) が止める。型は animator が倒れた姿のまま留める
     */
    if (this.downed) {
      this.sleepLeft = seconds
      this.sleepSpan = seconds
      this.aiming = false
      this.animator?.playSleep(settled)
      return
    }
    /*
     * **梯子からは手が離れる。** 眠った人が梯子に貼り付いたままなのはおかしい。
     *
     * 落ちたぶんの damage は普通の落下と同じ道を通る (releaseLadder の註)。
     * 高さ次第で死ぬこともあるが、**必ず死ぬわけではない** — 麻酔が当たった
     * 場所の高さが、そのまま代償になる。梯子を渡っている間が危ない、という
     * 梯子の値打ちがここで効く。
     */
    this.releaseLadder()
    // 釘付けのまま眠ったら、眠りが勝つ (倒れる型を流す)
    this.trappedStage = 'none'
    this.trappedOutLeft = 0
    this.sleepLeft = seconds
    this.sleepSpan = seconds
    this.dropBox()
    this.crouching = false
    this.aiming = false
    // **姿勢の切り替えでは床に着かない。** 倒れる型と同じ道で流す。
    // 読み直しの続き (settled) なら倒れる所は飛ばして、寝ている姿から
    this.animator?.playSleep(settled)
  }

  /**
   * 眠りの残りを縮める (もがいて早まった。サーバーが決めた値)。**倒れる動きはやり直さない。**
   * 眠りの深さ (画面の暗さ) は縮んだ残りに合わせて浅くなる — 起きるのが近いと見える
   */
  shortenSleep(seconds: number): void {
    if (this.sleepLeft <= 0) return
    this.sleepLeft = Math.min(this.sleepLeft, seconds)
  }

  /**
   * 眠りが明けた。**サーバーが決める。**
   *
   * **伏せた姿で起きる。** 眠っていた体は床にあるので、立った姿へ戻すと
   * その場で跳ね起きて見える。伏せへ渡して、立ち上がるのは本人の操作に任せる
   * — 起き抜けは狙われている場面でもあるので、**立つかどうかを選べる**
   * ほうが遊びとして厚い。
   *
   * 出入りの型 (prone_down) は流さない。もう床に居るので、伏せる動きを
   * 挟むと一度起き上がってから伏せ直すことになる。
   */
  wake(): void {
    /*
     * **眠っていた時だけ。** スタミナの知らせは定期便で届き、眠っていなくても
     * ここを通る (麻酔を 1 発受けただけの時など)。見ずに伏せさせると、撃たれる
     * たびに床へ倒れることになる。
     */
    const wasAsleep = this.sleepLeft > 0
    this.sleepLeft = 0
    this.sleepSpan = 0
    this.animator?.wakeFromSleep()
    if (!wasAsleep) return
    if (this.down || this.downed || this.boxed || !this.onGround) return
    this.proneStage = 'prone'
    this.proneShiftLeft = 0
    // 伏せは屈みの延長。頭の高さも音の届き方もそちら側で扱う (setProne と同じ)
    this.crouching = true
    this.aiming = false
  }

  /** 箱が落ちて棒立ちになっている残り時間 (秒)。0 なら動ける */
  private bumpLeft = 0

  /**
   * 猫に釘付けになっている段 (domain/item/doll.ts)。in = 手を伸ばして止まっている、
   * out = 解けて型を逆に流している (戻り切るまで動けない)。**掛かるも解けるもサーバーが決める**
   */
  private trappedStage: 'none' | 'approach' | 'in' | 'hold' | 'out' = 'none'
  /** 寄っていく猫の足元。approach の間だけ使う */
  private readonly trapCat = new THREE.Vector3()
  /** 寄る残り (秒)。尽きたら寄り切らなくてもしゃがみ込む (TRAP_APPROACH_SECONDS) */
  private trapApproachLeft = 0
  /** 寄る時に渡す入力 (猫の向き × 歩きの倒し具合) */
  private readonly trapApproachMove = new THREE.Vector3()
  /** しゃがみ込み始めてからの経過 (秒)。型の尺を過ぎたら撫で続ける段 (hold) へ */
  private trappedElapsed = 0
  /** 解けて戻り切るまでの残り (秒) */
  private trappedOutLeft = 0

  /** 猫に釘付けか (戻る途中も)。呼ぶ側が操作を止めるのに使う */
  get trapped(): boolean {
    return this.trappedStage !== 'none'
  }

  /**
   * 猫に釘付けになった。**猫のほうへ 2 歩ほど歩いて寄り、しゃがみ込んで撫で続ける。**
   * 伏せていても同じ型 (伏せの型は無い)。構えも梯子も解く。yaw は猫のほうの向き、cat は猫の足元
   * (無ければその場でしゃがみ込む)。settled は読み直しの続き (撫でている所から)
   */
  trap(yaw?: number, settled = false, cat?: THREE.Vector3): void {
    if (this.down || this.downed || this.sleepLeft > 0) return
    if (this.trappedStage === 'approach' || this.trappedStage === 'in' || this.trappedStage === 'hold') return
    // 猫のほうへ向き直る (手を伸ばす先が猫になる)
    if (yaw !== undefined) this.yaw = yaw
    this.releaseLadder()
    this.aiming = false
    this.crouching = false
    this.proneStage = 'none'
    this.proneShiftLeft = 0
    this.trappedOutLeft = 0
    // 読み直しの続きなら、しゃがみ込む動きを飛ばして撫でている所から
    if (settled) {
      this.trappedStage = 'hold'
      this.animator?.playTrappedHold()
      return
    }
    // まず猫のほうへ寄る (手の届く所まで)。もう届く所に居ればすぐしゃがみ込む
    if (cat && Math.hypot(cat.x - this.position.x, cat.z - this.position.z) > TRAP_REACH) {
      this.trappedStage = 'approach'
      this.trapCat.copy(cat)
      this.trapApproachLeft = TRAP_APPROACH_SECONDS
      return
    }
    this.beginTrapCrouch()
  }

  /** 寄り終えた (または寄れなかった)。猫のほうを向いてしゃがみ込み始める */
  private beginTrapCrouch(): void {
    if (this.trappedStage === 'approach') {
      this.yaw = Math.atan2(this.position.x - this.trapCat.x, this.position.z - this.trapCat.z)
    }
    this.trappedStage = 'in'
    this.trappedElapsed = 0
    this.animator?.playTrapped()
  }

  /** 解けた (猫が消えた・撃たれた)。**同じ型を逆に流して立ち上がり**、戻り切ったら動ける */
  untrap(): void {
    // 寄っている途中ならまだしゃがんでいない。立ち上がる型は要らない
    if (this.trappedStage === 'approach') {
      this.trappedStage = 'none'
      return
    }
    if (this.trappedStage !== 'in' && this.trappedStage !== 'hold') return
    this.trappedStage = 'out'
    // しゃがみ込み終えた所から逆に流す (手を伸ばす所は通らない)
    this.trappedOutLeft = TRAPPED_CROUCH_SECONDS
    this.animator?.playTrappedOut(TRAPPED_CROUCH_SECONDS)
  }

  /** いま箱を落とされて固まっている最中か。呼ぶ側が操作を止めるのに使う */
  get bumping(): boolean {
    /*
     * **眠っている間も同じ扱い。** 撃つ・刺す・転がる・敬礼は全部止まる。
     *
     * 別の名前で同じ条件を並べると、片方に足し忘れる (箱を落とされた直後の
     * 条件は 4 か所ある)。**止まる理由が違っても、止まることは同じ**なので
     * ここで 1 本にする。
     */
    /*
     * **梯子も同じ扱い。** 両手が塞がっているので撃てないし持ち替えもしない。
     * そこを渡るかどうかが賭けになるのが梯子の役目で、登りながら撃てると
     * 渡る危険が消える。
     */
    // 猫に釘付けの間も同じ (戻り切るまで)
    return this.bumpLeft > 0 || this.sleepLeft > 0 || this.onLadder || this.trappedStage !== 'none'
  }

  /**
   * ダンボールで走っていて敵にぶつかった。**箱が落ちて棒立ちになる。**
   *
   * 被っていなければ何も起きない。走っているかどうかは呼ぶ側 (Game) が
   * 見ている — 止まって触れただけで弾かれると、狭い所を通れなくなる。
   *
   * 倒しはしない (domain/rule/damage.ts の BOX_BUMP_STUN)。動けないだけで、
   * 見つけた側がその間に撃てる。
   */
  bump(): void {
    if (!this.boxed || this.down || this.downed) return
    this.dropBox()
    // 屈んだ姿勢は箱と一緒に解く。**棒立ち**にならないと型と食い違う
    this.crouching = false
    this.bumpLeft = BOX_BUMP_STUN
    this.animator?.playBump()
  }



  /** 倒れるモーションの尺 (秒)。復帰までの待ち時間の下限に使える */
  get deathDuration(): number {
    return this.animator?.deathDuration ?? 0
  }

  /**
   * サーバーが確定させた体力を反映する。
   *
   * 自分で減らさないのが要点。撃たれた瞬間に手元で減らすと、サーバーの計算と
   * ずれて「死んだはずが生きている」が起きる。表示が一拍遅れる代わりに、
   * 全員が同じ数字を見る。
   *
   * @param flinch 怯ませるか。連射のたびに出すと棒立ちになるので、
   *   サーバーが「頭に当たったが倒れなかった」場面に絞って立てる
   * @returns このフレームで倒れたら true
   */
  setHealth(health: number, flinch = false, fromBehind?: boolean): boolean {
    const wasAlive = !this.down
    this.health = health

    if (health > 0) {
      if (flinch) {
        this.animator?.playHit()
        // 仰け反っている間は足も手も止まる (FLINCH_SECONDS、動作の表の flinching)
        this.flinchLeft = FLINCH_SECONDS
        this.currentSpeed = 0
      }
      return false
    }
    if (!wasAlive) return false

    this.down = true
    // 移動状態もここで倒す。update() は描画ループから呼ばれるので、
    // 裏に回ったタブでは走らない。ここで倒さないと、相手へは生きた姿勢を
    // 送り続けることになる (相手側はサーバーの体力で倒すので破綻はしないが、
    // 送っている中身が嘘になる)。
    // 倒れる向きも姿勢に出す。**他人の画面はこれを見て型を選ぶ**
    this.locomotion =
      fromBehind === undefined ? 'death' : fromBehind ? 'death_front' : 'death_back'
    // 構えも発砲も解いてから倒す。解かないと倒れた姿勢に構えの補正が乗る。
    // **梯子からも手が離れる。** 死体が梯子に貼り付いて宙に留まらない
    this.releaseLadder()
    this.dropBox()
    this.aiming = false
    this.crouching = false
    this.animator?.setAiming(false)
    this.animator?.setFiring(false)
    this.animator?.playDeath(fromBehind)
    return true
  }

  /**
   * 瞬間移動した。**跳ぶ前の高さの控えを、跳んだ先で取り直す。**
   *
   * 位置を直に書き換える側 (湧き地点への配置・繋ぎ直し) が呼ぶ。
   *
   * --- 足音 ---
   * 呼ばないと、跳んだ距離が歩いた距離として積まれて、着いた先で何歩ぶんも
   * 連続して鳴る。
   *
   * --- 高さ ---
   * 流れかけていた型 (階段・空中) も畳む。跳ぶ前の段差や落下は、跳んだ先には無い
   */
  warpTo(x: number, y: number, z: number): void {
    this.footsteps.warp(x, y, z)
    // 流れかけていた型も畳む。跳ぶ前の段差や落下は、跳んだ先には無い
    this.stairFor = 0
    this.stairDown = false
    this.airborneFor = 0
    this.hardLandTimer = 0
    this.landingTimer = 0
  }

  /**
   * 無敵の間は半透明にする。
   *
   * 撃てない相手だと見て分かる必要がある。撃ち込んでから「効かない」と
   * 気付くのでは、撃った側の弾と時間が無駄になる。
   *
   * 自分の体は既に transparent で描いている (味方の発光より後に描くため) ので、
   * 濃さを触るだけで済む。
   */
  setGhost(on: boolean): void {
    if (this.ghost === on || !this.model) return
    this.ghost = on
    this.applyOpacity()
  }

  private ghost = false
  /** カメラに押されて体が画面を塞ぐときの薄さ (1 = 不透明)。無敵の薄さ (ghost) が優先 */
  private fade = 1

  /**
   * 体を薄くする。**カメラが壁で体に寄せられて、照準のあたりを体が隠すとき。**
   *
   * 三人称の弱点で、右に壁があると肩越しが縮んで体が画面の真ん中に来る。
   * MGO2 も同じ場面で体を半透明にしていた。呼ぶのは毎コマ (camera.ts の crowding)
   */
  setFade(opacity: number): void {
    const next = Math.max(0.2, Math.min(1, opacity))
    if (Math.abs(next - this.fade) < 0.005) return
    this.fade = next
    if (!this.ghost) this.applyOpacity()
  }

  /**
   * ステルス (TSNE の攻める側)。**自分の体も消す** (他の人の画面と同じ見え方)。
   *
   * 当たって解けた 5 秒は体が出るので、出ている間が自分でも分かる。
   * 手の武器は他の人からも見えているので消さない
   */
  setStealthed(on: boolean): void {
    this.stealthed = on
  }

  private stealthed = false
  /** 消え具合 (0 = 見える、1 = 消えた)。他の人の画面と同じ速さで追いかける (remoteSoldier.ts) */
  private stealthFade = 0

  private stepStealthFade(dt: number): void {
    const target = this.stealthed ? 1 : 0
    if (this.stealthFade === target) return
    const step = dt / (this.stealthed ? STEALTH_FADE_OUT : STEALTH_FADE_IN)
    this.stealthFade = target > this.stealthFade
      ? Math.min(target, this.stealthFade + step)
      : Math.max(target, this.stealthFade - step)
    this.applyOpacity()
  }

  private applyOpacity(): void {
    if (!this.model) return
    const opacity = this.ghost ? GHOST_OPACITY : this.fade
    /*
     * **消え切ったら画面には描かない** (他の人の画面の体と同じ、remoteSoldier.ts の applyBodyOpacity)。
     * 体の材質は奥行きを書く (drawLast) ので、濃さ 0 でも描くと、後ろの窓ガラス (透明の物は後から描く)
     * が体の形に抜けて、ガラスに影のように映った (2026-11-09 本人「カメラと UU の窓のガラスの間に
     * ステルスのキャラがいるとガラスにそのキャラの影が映る」)。画面のカメラが見る層 0 からだけ外し、
     * 影の地図の層には残す (影は落とし続ける)
     */
    const shown = this.stealthFade < 0.999
    this.model.traverse((obj) => {
      if (!isMesh(obj)) return
      // 体 (骨で動く形) だけがステルスで薄くなる。手の武器は別の形
      const body = (obj as THREE.SkinnedMesh).isSkinnedMesh === true
      /*
       * 顔の中の部品 (目玉・まつ毛…) は**体より早く透ける** (skin.ts の innerOpacity)。透けた頭越しに
       * 目玉が浮いて見えた (2026-11-14 本人)。kome の歯・目頭は体と同じ材質なので、先に自分の写しへ分ける
       */
      const inner = body && INNER_PART.test(obj.name)
      if (inner && !obj.userData.ownInnerMaterial) {
        obj.material = Array.isArray(obj.material) ? obj.material.map((m) => m.clone()) : obj.material.clone()
        obj.userData.ownInnerMaterial = true
      }
      const base = body ? opacity * (1 - this.stealthFade) : opacity
      const value = inner ? innerOpacity(base) : base
      const materials = Array.isArray(obj.material) ? obj.material : [obj.material]
      for (const material of materials) setBodyOpacity(material, value)
      if (!body) return
      if (shown) obj.layers.enable(0)
      else obj.layers.disable(0)
    })
  }

  /**
   * 繋ぎ直しで**その命の続き**へ戻す。
   *
   * respawn と違って体力を満タンにしない。切れる前の続きなので、削られていた
   * ぶんは削られたまま。位置もサーバーが持っていた場所へ置く
   * (湧き地点ではない)。
   */
  resumeAt(x: number, y: number, z: number, health: number): void {
    this.object.position.set(x, y, z)
    this.health = health
    this.down = false
    this.boxed = false
    // 箱を落とされた直後に倒された場合。戻さないと湧いてから固まったまま
    this.bumpLeft = 0
    /*
     * 眠っている最中に倒された場合。**戻さないと湧いてからも眠ったまま。**
     *
     * 眠りの残り時間は自分で数えていて、サーバーは眠りが明けた (もがいて早まった) ときにしか
     * 知らせてこない。倒されて湧き直しても数え続けるので、画面が暗いまま
     * 動ける、という形で出た。
     */
    this.sleepLeft = 0
    this.sleepSpan = 0
    this.animator?.wakeFromSleep()
    this.trappedStage = 'none'
    this.trappedOutLeft = 0
    this.proneStage = 'none'
    this.proneShiftLeft = 0
    this.proneTurnOver = 0
    this.proneTurnLeft = 0
    this.velocityY = 0
    this.downed_ = false
    this.downElapsed = 0
    this.standing = false
    this.standTimer = 0
    // 跳んだ距離を足音に積ませない。高さの控えも取り直す (段差と読まれるため)
    this.warpTo(x, y, z)
  }

  /** 復帰。位置は呼び出し側が決める */
  respawn(): void {
    // 掴んだままにしない。**湧き地点で梯子を登っている**ことになる
    this.releaseLadder()
    this.health = MAX_HEALTH
    this.down = false
    this.boxed = false
    // 箱を落とされた直後に倒された場合。戻さないと湧いてから固まったまま
    this.bumpLeft = 0
    /*
     * 眠っている最中に倒された場合。**戻さないと湧いてからも眠ったまま。**
     *
     * 眠りの残り時間は自分で数えていて、サーバーは眠りが明けた (もがいて早まった) ときにしか
     * 知らせてこない。倒されて湧き直しても数え続けるので、画面が暗いまま
     * 動ける、という形で出た。
     */
    this.sleepLeft = 0
    this.sleepSpan = 0
    this.animator?.wakeFromSleep()
    this.trappedStage = 'none'
    this.trappedOutLeft = 0
    this.proneStage = 'none'
    this.proneShiftLeft = 0
    this.proneTurnOver = 0
    this.proneTurnLeft = 0
    this.velocityY = 0
    // 爆風で転んだまま倒された場合、ここで戻さないと復帰しても転んだまま。
    // 姿勢は毎フレーム downed から引き直しているので、他の人の画面では
    // 湧いた直後にもう一度吹き飛ぶ形になる
    this.downed_ = false
    this.downElapsed = 0
    this.standing = false
    this.standTimer = 0
    this.aimLatched = false
    // 振りかぶったまま倒された場合も解く。手榴弾はサーバーが足元へ落としている
    this.throwing = false
    this.animator?.cancelThrow()
    // 移動状態もここで戻す。update() は描画ループから呼ばれるので、
    // 裏に回ったタブでは走らない。ここで戻さないと復帰したのに
    // 他プレイヤーへは死亡状態を送り続けることになる。
    this.locomotion = 'idle'
    this.animator?.revive()
  }

  /**
   * 押しのけられる。ローリングの体当たりを受けた側が呼ぶ。
   *
   * 位置に直接足す。壁にめり込んでも次の update の resolveHorizontal が押し戻す。
   */
  knockBack(x: number, z: number): void {
    this.object.position.x += x
    this.object.position.z += z
    // 軽くよろける (撃たれた時の型)。しゃがんでいれば倒れる方 (knockdown) が来るのでここには来ない
    this.animator?.playHit()
    // 怯んで一瞬足が止まる。走っていても止まる
    this.staggerLeft = ROLL_STAGGER_SECONDS
    this.currentSpeed = 0
  }
  /** 体当たりで怯んで足が止まっている残り (秒) */
  private staggerLeft = 0
  /** 撃たれて仰け反っている残り (秒)。足も手も止まる */
  private flinchLeft = 0

  /**
   * 爆風で吹き飛ばす。**向きだけ受けて、こちらが滑らせる。**
   *
   * 位置を直に足すと**ワープに見える**うえ、押し戻しも接地も素通りする
   * (壁を抜ける)。転がりと同じで、速度に直して移動の道へ通す。
   *
   * @param dirX 爆心から見た向き (単位ベクトル、水平)
   * @param distance 滑る距離 (m)。爆風なら省く。ローリングで倒れた時は短い
   */
  knockPush(dirX: number, dirZ: number, distance = KNOCK_DISTANCE, time = KNOCK_TIME): void {
    const reach = Math.hypot(dirX, dirZ)
    if (reach < 1e-4) return
    // 向きに距離の比を掛ける。滑らせる速さの式は爆風と同じ (的もサーバーで同じ形)
    const scale = distance / KNOCK_DISTANCE
    this.knockX = (dirX / reach) * scale
    this.knockZ = (dirZ / reach) * scale
    this.knockTime = time
    this.knockLeft = time
  }
  /** 滑り切るまでの時間 (秒)。散弾は爆風より短い */
  private knockTime = KNOCK_TIME

  /** リロードモーションの尺 (秒)。モデル未着なら 0 */
  /**
   * いま持っている銃のリロードの尺 (秒)。
   *
   * 銃ごとに型が違うので長さも違う。突撃銃の尺で拳銃を待たせると、
   * 型が終わったのに撃てない時間が残る。
   */
  /**
   * 弾倉を替える型の素の長さ (秒)。**時間そのものではない。**
   *
   * 掛かる時間を決めるのは武器の表 (domain/item/weapons.ts) で、型はそこへ
   * 合わせて伸び縮みする (playReload)。ここは調整の目安として残してある。
   */
  get reloadDuration(): number {
    if (!this.animator) return 0
    if (this.weaponKind === 'm9' && this.animator.pistolReloadDuration > 0) {
      return this.animator.pistolReloadDuration
    }
    return this.animator.reloadDuration
  }

  /** ボルトを操作する。上半身だけなので足は動かせる */
  /**
   * 手榴弾を構えている / 投げている最中か。
   *
   * この間は照準の方を向く。構えていないと体は進行方向を向くので、
   * そのままだと横を向いたまま手榴弾だけ画面奥へ飛んでいく。
   */
  private throwing = false

  setThrowing(throwing: boolean): void {
    this.throwing = throwing
  }

  /** 吹き飛ばされる / 起き上がる型の再生速度 (調整用) */
  setKnockdownRates(sweep: number, stand: number): void {
    if (!this.animator) return
    this.animator.sweepRate = sweep
    this.animator.standRate = stand
    this.animator.refreshKnockdownRates()
  }

  /**
   * 手榴弾を構え始める。振りかぶった所で止まる。
   *
   * 上半身だけなので走りながらでも出る。退きながら足元へ落とすのが
   * 使い方の一つなので、投げるために止まらせない。
   */
  /**
   * 手にある物を差し替える。
   *
   * モデルの読み込みは持たない — 銃は equip()、ナイフと箱は最初から付いている。
   * ここがやるのは**どれを見せるか**の切り替えだけ。
   */
  setHeld(id: HeldId): void {
    this.held = id
    /*
     * **走り方は手にある物で決まる。**
     *
     * 両手の物 (突撃銃・狙撃銃・P90) は抱えて走り、片手の物 (拳銃・手榴弾・
     * ナイフ…) は身軽に走る。以前は「拳銃を持っているか」だけで見ていたので、
     * 手榴弾に持ち替えても突撃銃の走り方のままだった。軽い物に持ち替えて速く
     * 動くのがこの遊びの手なのに、それが見た目に出ていなかった。
     */
    this.animator?.setPistol(!isTwoHanded(id))
    this.animator?.setKnife(id === 'knife')
    // 構えていない時の持ち方を銃ごとに (animation.ts の WEAPON_RELAXED)
    this.animator?.setHeldWeapon(id)
    // 投げ物と設置物は手に何も出ない。転がりの尻尾 (銃を構える形) を出さない
    this.animator?.setHandsEmpty(isThrowable(id) || isPlaceable(id))
  }

  /**
   * 模型と型が届いたか。**届くまでは見せない。**
   *
   * 模型は後から読み込むので、それまでは仮の形 (placeholder) が立っている。
   * 型 (animator) も模型と一緒に来るため、模型だけ在って型が無い間は**素の
   * 姿勢 (T ポーズ)** になる。どちらも「読み込み中」ではなく壊れて見えるので、
   * 揃うまで覆いを出す側が見る (GameStats の ready)。
   */
  get dressed(): boolean {
    return this.model !== null && this.animator !== null
  }

  get heldItem(): HeldId {
    return this.held
  }

  playSetup(): void {
    // 置き終わった直後なら片膝立ちのまま (振りかぶり無し)。しゃがんでいれば腰が
    // 屈んだ所から。どちらも立ち上がって屈み直さないため
    const kneeling = this.sincePlaced < KNEEL_CARRY_SECONDS
    this.animator?.playSetup(kneeling ? 'kneel' : this.crouching ? 'crouch' : 'stand')
  }

  /**
   * クレイモアを構えている / 置いている最中か。
   *
   * **押している間だけでは足りない。** 手を離しても置く型が流れきるまでは
   * かがんだままで、そこで走らせると足が動かないまま滑る。
   */
  get placing(): boolean {
    return this.animator?.setupLocomotion != null
  }

  get setupReleaseDuration(): number {
    return this.animator?.setupReleaseDuration ?? 0
  }

  playThrow(): void {
    this.animator?.playThrow()
  }

  /** 振り切って投げる */
  releaseSetup(): void {
    this.animator?.releaseSetup()
  }

  releaseThrow(): void {
    this.animator?.releaseThrow()
  }

  /** 投げるのをやめる (倒された・箱に入った・死んだ) */
  cancelThrow(): void {
    this.animator?.cancelThrow()
  }

  /** 振りかぶりが終わるまであと何秒か。軽く叩いただけなら残っている */
  /** 投げた後の振り切りを流している最中か (animation.ts の throwFollowingThrough) */
  get throwFollowingThrough(): boolean {
    return this.animator?.throwFollowingThrough ?? false
  }

  get throwWindupLeft(): number {
    return this.animator?.throwWindupLeft ?? 0
  }

  /**
   * 投げ (後半) の尺 (秒)。手を離れる瞬間をこれに対する割合で測る。
   *
   * **いま流している型のもの。** 伏せの投擲は立ちと尺が違う (1.73 / 0.83) ので、
   * 立ちの尺で測ると伏せて投げたときだけ手を離れる所がずれる。
   */
  get throwReleaseDuration(): number {
    if (!this.animator) return 0
    return this.animator.proneThrowing
      ? this.animator.proneThrowReleaseDuration
      : this.animator.throwReleaseDuration
  }

  /** いま流しているのが伏せの投擲か。放す割合を選び分けるのに要る */
  get proneThrowing(): boolean {
    return this.animator?.proneThrowing ?? false
  }

  /** 振りかぶり切ったか。投げられる状態になったかの判定に使う */
  get throwWoundUp(): boolean {
    return this.animator?.throwWoundUp ?? false
  }

  playBolt(rate = 1): void {
    this.animator?.playBolt(rate)
  }

  /** ボルト操作の尺 (秒)。モデル未着なら 0 */
  get boltDuration(): number {
    return this.animator?.boltDuration ?? 0
  }

  /** 刺突モーションの尺 (秒)。伏せていれば伏せた刺突の尺。モデル未着なら 0 */
  get stabDuration(): number {
    if (!this.animator) return 0
    // KNIFE MASTERY で速く流すぶん短い。判定の位置は尺に対する割合なので一緒に早まる
    const clip = this.isProne && this.animator.proneStabDuration > 0
      ? this.animator.proneStabDuration
      : this.animator.stabDuration
    return clip / this.animator.stabSpeed
  }

  /** 刺突中か。この間は発砲できない */
  get stabbing(): boolean {
    return this.animator?.stabbing ?? false
  }

  /**
   * 敬礼する。
   *
   * ダメージも防御も無い。ただ立ち止まって型を取るだけで、その間は無防備になる。
   * 撃てる相手に撃たずに敬礼する、という選択がありうるゲームなので、
   * 妨げるものは何も置かない。動けば途中で解ける。
   */
  salute(): void {
    if (!can(this.body, 'salute')) return
    // しゃがんでいればしゃがんだまま右手で合図する (salute_crouch)
    this.animator?.playSalute(this.crouching)
  }

  /**
   * 眠っている人を叩く (しゃがんで左手でぽんぽん)。叩けたら true。
   * **起こすのはサーバー** (1 回で 20 秒縮む)。ここは型を流すだけ。叩いている最中は重ねない
   */
  /** 眠っている人を叩く型を流している最中か */
  get patting(): boolean {
    return this.animator?.patting ?? false
  }

  pat(): boolean {
    if (!can(this.body, 'pat') || this.animator?.patting) return false
    this.animator?.playPat()
    return true
  }

  /**
   * 敬礼を保つかどうか。押している間 true を渡す。
   * 短く押せば止まる位置に届く前に離れるので、そのまま一度だけ流れる。
   */
  /**
   * 敬礼の最中か。挙げ始めてから下ろし切るまで。
   *
   * この間は移動も回避も構えもできない。動いた瞬間に解ける作りだと、
   * 手を挙げたことに責任が発生しない。銃を下ろして棒立ちになる時間が
   * あるからこそ、味方と繋がる手続きに意味が出る。
   */
  get saluting(): boolean {
    return this.animator?.saluting ?? false
  }

  /** いま手を挙げているか。味方とのリンクの成立を見るのに使う */
  get isSaluting(): boolean {
    return this.saluteHeld && (this.locomotion === 'salute' || this.locomotion === 'crouch_salute')
  }

  setSaluteHeld(held: boolean): void {
    this.saluteHeld = held
    this.animator?.setSaluteHeld(held)
  }

  /** 敬礼を保っているか。相手へ送る */
  private saluteHeld = false

  /** ナイフで刺す。モーションが終わるまで持ち替えたまま */
  stab(): void {
    if (!can(this.body, 'stab')) return
    this.animator?.playStab()
  }

  /** 刃先のワールド座標。判定の起点に使う */
  knifeTip(out: THREE.Vector3): THREE.Vector3 | null {
    return this.knife ? this.knife.muzzleWorld(out) : null
  }

  /** 右手のワールド座標。刃が無い時 (模型が届く前) の放電の出所 */
  handWorld(out: THREE.Vector3): THREE.Vector3 | null {
    if (!this.model) return null
    const hand = findBoneBySuffix(this.model, 'RightHand')
    return hand ? out.setFromMatrixPosition(hand.matrixWorld) : null
  }

  /** 発砲モーションの再生・停止。上半身レイヤーにだけ効く */
  /** 撃った反動で胸・お尻を揺らす (animation.ts の RECOIL_SWAY)。1 発ごとに Game が呼ぶ */
  recoilSway(): void {
    this.animator?.recoilSway()
  }

  setFiring(firing: boolean): void {
    this.animator?.setFiring(this.down ? false : firing)
  }

  /** 構えの切り替え。構えている間だけ照準方向を向き、上半身が照準の上下に追従する */
  /** 覗きながら傾く向き。Game が主観のときだけ渡す */
  private lean: Lean = 0

  setLean(lean: Lean): void {
    this.lean = lean
  }

  /** いま実際に傾いているか (姿勢から)。カメラと判定はこちらを見る */
  get leaning(): Lean {
    return leanOf(this.locomotion)
  }

  setAiming(aiming: boolean): void {
    // 敬礼が終わるまでは構えられない。礼と戦闘は両立しないので、
    // 途中で打ち切るのではなく最後まで下ろさせる
    if (this.saluting) return
    /*
     * 箱を落とされた直後も構えられない。**撃てなくなるのはここ。**
     *
     * 撃つかどうかは持ち物が決めていて (domain/item/inventory.ts の canShoot)、
     * その第一条件が「構えているか」。棒立ちの間を撃てなくするのに、
     * 撃つ側の条件を増やさずに済む。
     */
    if (this.bumping) {
      this.aiming = false
      return
    }
    // CQC の型と、空振りの後の棒立ちの間も構えられない。**空振りの隙はここ**
    if (this.cqcBusy) {
      this.aiming = false
      return
    }
    // 構えられない体なら下ろす (動作の表の aim。箱・梯子・ぶら下がり・転がり・怯み・眠り…)。
    // 下の個別の縛り (倒れて背中が着くまで等) は表の外の時間の話
    if (!can(this.body, 'aim')) {
      this.aiming = false
      return
    }
    // 一歩下がっている間は銃を下ろす (本人 2026-10-30「構えを下ろしていい」)。下がりながら撃つ逃げ方にはしない
    if (this.stepLeft > 0) {
      this.aiming = false
      return
    }
    // 撃たれて仰け反っている間は銃を下ろす (FLINCH_SECONDS)。押したままなら明けた所で構え直す
    if (this.flinchLeft > 0) {
      this.aiming = false
      return
    }
    // 箱の中では構えられない。入力そのものを捨てるので、押しても脱げない。
    //
    // 「構えたら自動で脱ぐ」にしていたが、それだと隠れることの代償が無くなる。
    // 脱ぐには B か C を押す必要がある、という一手間があって初めて
    // 「今は隠れる / 今は戦う」を選んだことになる。
    // 倒れている間は構えられる (伏せ撃ち)。立ち上がりの最中だけ塞ぐ。
    //
    // ただし**飛ばされている最中は構えられない**。地面に着く前に銃を構え直す
    // のは形として無理があるし、吹き飛ばされたこと自体が短くなる。
    //
    // 押しっぱなしも受け付けない。倒される前から構えていた場合、
    // 着地した瞬間に何もしていないのに構え直してしまう。一度離してから
    // 押し直させることで、伏せて撃つのが**選んだ結果**になる。
    if (!aiming) this.aimLatched = false
    if (this.downed) {
      // 投げられた時は動けるようになるまで (CQC_DOWN_SECONDS)。転ぶ型の尺とは別
      const landed = this.downElapsed >= (this.thrownFall ? CQC_DOWN_SECONDS : (this.animator?.sweepDuration ?? 1.5))
      this.aiming = landed && aiming && !this.aimLatched
      return
    }
    /*
     * 押しっぱなしの掛け金は**倒れ終わった後まで持ち越す。**
     *
     * 倒れたまま這い出すと downed が下りて伏せに移る (crawlFromDown) ので、
     * ここで掛け金を見ないと、**這い始めた瞬間に構え直す**。構え直すこと自体は
     * よいが、それは押し直した結果であってほしい。
     */
    this.aiming =
      this.down || this.boxed || this.standing || this.aimLatched ? false : aiming
  }

  /**
   * 実際に構えているか。
   *
   * 入力ではなく**受け付けた結果**。箱の中や敬礼中は押しても構えないので、
   * 入力をそのまま見ると「構えていないのに構えている」状態が生まれる。
   */
  get isAiming(): boolean {
    return this.aiming
  }

  /** 接地しているか。空中では散布が大きくなる */
  get grounded(): boolean {
    return this.onGround
  }

  /** しゃがんでいるか。散布と視点の高さに効く */
  /**
   * いまの構え。**モーションから引く。**
   *
   * 屈みの旗とは別。伏せも爆風で転んでいる間も旗の上では屈みなので、
   * そちらを読むと区別が付かない (頭の高さも当たり判定も構えで決まる)。
   */
  get stance(): Stance {
    return stanceOf(this.locomotion)
  }

  get isCrouching(): boolean {
    return this.crouching
  }

  /**
   * 注視点の高さ (m)。姿勢ごとの定数ではなく、実際の頭の位置から決める。
   * しゃがみ歩きは静止より頭が 18cm 高いといった差を、自動で吸収できる。
   */
  get viewHeight(): number {
    return this.currentViewHeight
  }

  /**
   * 集中している時間 (秒)。
   *
   * 集中 = しゃがんでいる (ダンボールを含む) かつ動いていない。
   * 立った瞬間も動いた瞬間も 0 に戻るので、そのつど待ち直しになる。
   *
   * 姿勢を変えるだけでは足りず、そこに留まる必要がある、という形にしている。
   * 「屈んで、止まって、待つ」の 3 つが揃って初めて周りが聞こえる。
   */
  get concentration(): number {
    return this.concentrateTime
  }

  /** 今まさに集中の条件を満たしているか */
  get isConcentrating(): boolean {
    return this.crouching && !this.down && this.actualSpeed < CONCENTRATE_MAX_SPEED
  }

  /**
   * 腰のあたりの高さ (m)。音の輪を置く高さに使う。
   *
   * 注視点の高さから割り出している。姿勢ごとの定数を別に持つと、
   * しゃがみやダンボールを足すたびに両方を直すことになる。
   */
  get waistHeight(): number {
    return this.currentViewHeight * 0.62
  }

  /** しゃがみの切り替え。空中では姿勢を変えない */
  toggleCrouch(): void {
    // 同じ指 (Space の短押し) でも、倒れ・箱・伏せの時は別の動作 (立ち直る・脱ぐ・起き上がる)。表の列も別
    /*
     * 吹き飛ばされて倒れている間。**Space が起き上がる合図。**
     *
     * 動くと這い出すようにしたので (crawlFromDown)、起きる操作がここへ移った。
     * 伏せから起きるのと同じ指なので、**倒された後も覚えることが増えない** —
     * 這うか起きるかの選び方が、自分で伏せたときと同じになる。
     */
    if (this.downed) {
      if (can(this.body, 'standUp')) this.standUp()
      return
    }
    // 箱を被ったまま立ち上がることはできない。脱いでから立つ。
    if (this.boxed) {
      if (can(this.body, 'unbox')) this.dropBox()
      return
    }
    // 出入りの最中は受け付けない。**繋ぎを途中で切らない**
    if (this.proneShifting) return
    /*
     * **頭上に余裕が無ければ起き上がらない。** 伏せでしか通れない隙間で Space を
     * 押すと、しゃがみの高さ (1.25m) の筒が天井に埋まったまま起き上がり、そこから
     * 天井を抜けた。「できるか」は表 (moves.ts) だが、「そこに余裕があるか」は地形に聞く
     */
    if (this.proneStage === 'prone') {
      if (!can(this.body, 'rise')) return
      if (this.headroom() < COLLISION_HEIGHT.crouch) return
      // 伏せているなら、まず起き上がる。**戻る先はしゃがみ** (型がそこで終わる)
      this.riseFromProne()
      return
    }
    if (!can(this.body, 'crouch')) return
    // しゃがみから立つのも同じ。低い天井の下では立てない
    if (this.crouching && this.headroom() < COLLISION_HEIGHT.stand) return
    this.crouching = !this.crouching
  }

  /**
   * 自分の当たり (カプセル) を透けて描く。**切り分け用** (Game の ?col=、stage.ts の DIAG)。
   *
   * 体は AABB ではなく**カプセル**で止まる (sim/space/meshworld.ts)。半径 0.35m、
   * 下の球の中心は足元 + 段差 (0.25m) + 半径、上の球の中心は足元 + 姿勢の高さ − 半径。
   * 段差より下は球が無い (そこは床と見なして押されない) ので、カプセルは足元から
   * 浮いて見える。足元の輪はその段差の高さ — **これより低い物は乗り越え、高い物に止まる**
   */
  showCollider(on: boolean): void {
    if (!on) {
      if (this.colliderView) {
        this.object.remove(this.colliderView.capsule, this.colliderView.step)
        this.colliderView = null
      }
      return
    }
    if (this.colliderView) return
    const material = new THREE.MeshBasicMaterial({ color: 0xff60d0, wireframe: true, transparent: true, opacity: 0.6, depthTest: false, toneMapped: false })
    const capsule = new THREE.Mesh(new THREE.CapsuleGeometry(PLAYER_RADIUS, 1, 4, 12), material)
    capsule.renderOrder = 30
    const ring = new THREE.BufferGeometry().setFromPoints(
      Array.from({ length: 24 }, (_, i) => new THREE.Vector3(Math.cos((i / 24) * Math.PI * 2) * PLAYER_RADIUS, 0, Math.sin((i / 24) * Math.PI * 2) * PLAYER_RADIUS)),
    )
    const step = new THREE.LineLoop(ring, new THREE.LineBasicMaterial({ color: 0xffe060, transparent: true, opacity: 0.9, depthTest: false, toneMapped: false }))
    step.renderOrder = 31
    this.object.add(capsule, step)
    this.colliderView = { capsule, step, height: -1 }
  }

  private updateColliderView(): void {
    const view = this.colliderView
    if (!view) return
    const height = this.rolling ? COLLISION_HEIGHT.crouch : COLLISION_HEIGHT[this.stance]
    const bottom = Math.min(STEP_UP + PLAYER_RADIUS, height - PLAYER_RADIUS)
    const top = height - PLAYER_RADIUS
    if (view.height !== height) {
      view.capsule.geometry.dispose()
      view.capsule.geometry = new THREE.CapsuleGeometry(PLAYER_RADIUS, Math.max(0, top - bottom), 4, 12)
      view.height = height
    }
    view.capsule.position.y = (bottom + top) / 2
    view.step.position.y = STEP_UP
  }

  /** 足元から頭がぶつかる所までの高さ (m)。地形が無ければ Infinity */
  private headroom(): number {
    const world = this.lastWorld
    if (!world) return Infinity
    return world.ceilingHeight(this.position, PLAYER_RADIUS, this.position.y) - this.position.y
  }

  /** 押している前後の量。**カメラを通さない** (梯子の上下に使う) */
  setStickForward(value: number): void {
    this.stickForward = value
  }

  /** 押している左右の量 (右が正)。**カメラを通さない** (ぶら下がりの横移動に使う) */
  setStickSide(value: number): void {
    this.stickSide = value
  }
  private stickSide = 0

  /**
   * 最後に受け取った地形。**掴む側を選ぶのに使う。**
   *
   * 梯子を掴むのは update の外 (押した瞬間) なので、そこで地形を見るには
   * 持っておくしかない。
   */
  private lastWorld: PlayerWorld | null = null

  /** そのステージの梯子を渡す。**読み込みが済んでから** */
  setLadders(ladders: readonly Ladder[]): void {
    this.ladders = ladders
  }

  /**
   * 梯子を掴んでいるか。**登り切る型の最中も含む。**
   *
   * 呼ぶ側はこれを見て、撃つ・投げる・持ち替えるを止める (両手が塞がる)。
   */
  get onLadder(): boolean {
    return this.climbing !== null || this.climbTopLeft > 0
  }

  /** 目の前に掴める梯子があるか。案内を出すのに使う */
  get ladderInReach(): boolean {
    if (this.onLadder || !this.onGround || this.down || this.boxed) return false
    // 眠っている・驚いている間は掴めない (grabLadder と同じ)。案内も出さない
    if (this.sleepLeft > 0 || this.bumpLeft > 0) return false
    // 受け身の最中は掴めない (grabLadder と同じ条件)。**案内も出さない** —
    // 出すと、押しても何も起きない案内になる
    if (this.landing) return false
    const p = this.position
    return ladderAt(this.ladders, p.x, p.y, p.z, PLAYER_HEIGHT) !== null
  }

  /**
   * 梯子を掴む。**掴めなければ何もしない。**
   *
   * 掴むと体は梯子を向き、重力と横移動が止まる。
   */
  grabLadder(): boolean {
    // 眠り・箱を落とされた直後・受け身の最中も表で弾く (掴む口だけが眠りを見ていなかった事故があった)
    if (!can(this.body, 'ladder')) return false
    /*
     * **受け身の最中は掴めない。**
     *
     * 削られる高さから落ちると、堪える型が流れて動けなくなる (moveDir を
     * 捨てている)。ところが梯子だけはそこを見ていなかったので、落ちた先に
     * 梯子があると**怯みを踏み倒して登り始められた** — 落下の代償が消える。
     *
     * 止めるのは受け身だけで、ただの着地 (landingTimer) は通す。あちらは
     * 0.2 秒ほどの短い型で、軽く降りただけで操作が効かないほうが理不尽になる。
     */
    if (this.landing) return false
    const p = this.position
    const ladder = ladderAt(this.ladders, p.x, p.y, p.z, PLAYER_HEIGHT)
    if (!ladder) return false
    /*
     * **上端の上 (登り切った先の床) に立って掴んだら、外側へ回って上から降り始める。**
     *
     * 登り切った先の床は梯子の裏 (壁の側) にある。居る側のまま掴むと、裏から床の高さで
     * 掴んですぐ登り切りの型に入っていた (2026-10-22 本人「梯子の裏から G を押すと裏なのに
     * 登ろうとしてる、特に登り切った後の場所で」)。縁から歩いて出た時と同じ掴み方にする
     */
    if (p.y > ladder.max[1] - LADDER_TOP_STAND) {
      const middle = ladder.axis === 'x' ? (ladder.min[0] + ladder.max[0]) / 2 : (ladder.min[2] + ladder.max[2]) / 2
      const across = (ladder.axis === 'x' ? p.x : p.z) - middle
      return this.mountFromTop(ladder, across > 0 ? -1 : 1, p.x, p.z)
    }
    /*
     * **居る側から登る。** 回り込ませない。
     *
     * 地形を見て空いている側を選ぼうとしたことがあるが、梯子そのものが壁
     * なので体の筒は必ず当たり、左右の差が読めなかった。登っている間は当たり
     * を通さないので (climbMovement)、どちら側でも登り切れる。
     */
    const grip = ladderGrip(ladder, p.x, p.z)
    this.climbSide = ladder.axis === 'x'
      ? (grip.x >= (ladder.min[0] + ladder.max[0]) / 2 ? 1 : -1)
      : (grip.z >= (ladder.min[2] + ladder.max[2]) / 2 ? 1 : -1)
    this.climbing = ladder
    this.position.x = grip.x
    this.position.z = grip.z
    this.yaw = grip.yaw
    this.climbYaw = grip.yaw
    this.velocityY = 0
    /*
     * **走ってきた勢いを捨てる。** 空中の横移動は踏み切った時点の速さで
     * 進み続けるので (sim/space/movement.ts の airX)、そのままだと掴んだ
     * そばから梯子の横へ流れていく。
     */
    this.mover.airX = 0
    this.mover.airZ = 0
    this.crouching = false
    this.aiming = false
    // 掴んだ瞬間は止まっている。押してから動き出す
    this.animator?.setClimbRate(0)
    return true
  }

  /**
   * 縁から歩いて出た所に梯子の上端がある。**上から掴んで降り始める。**
   *
   * ぶら下がり (hang) は掴む物の無い縁の話で、梯子があるのに縁に手を掛けるのは
   * おかしい (本人 2026-10-13)。屋上と反対側 (梯子の外側) に立って梯子を向き、
   * 上端から LADDER_TOP_MOUNT 下を掴む — 登り切りの入り口より下なので、そのまま
   * 登り返しには入らない。掴んだ時の前入力は一度離すまで効かせない (climbUpLatched)
   *
   * 降り始める型は無い。掴む高さへそのまま移る
   *
   * @param edge 縁から出る直前の足元
   * @param heading 歩いていた向き。**こちらの側に立つ** — 縁を出る前に梯子の上端の板を
   *   踏んで越えていることがあり、出た位置では屋上側か外側かを見間違える
   */
  private grabLadderFromTop(edge: THREE.Vector3, heading: THREE.Vector3): boolean {
    if (!can(this.body, 'ladder')) return false
    const ladder = this.ladders.find((l) => {
      if (Math.abs(edge.y - l.max[1]) > LADDER_TOP_REACH) return false
      const dx = Math.max(l.min[0] - edge.x, 0, edge.x - l.max[0])
      const dz = Math.max(l.min[2] - edge.z, 0, edge.z - l.max[2])
      return Math.hypot(dx, dz) <= LADDER_TOP_REACH
    })
    if (!ladder) return false
    // 歩いて出た先の側 (屋上の反対) に立つ
    const out = ladder.axis === 'x' ? heading.x : heading.z
    if (Math.abs(out) < 0.2) return false
    return this.mountFromTop(ladder, out > 0 ? 1 : -1, edge.x, edge.z)
  }

  /**
   * 梯子の上端を**上から掴む**。side の側 (屋上の反対 = 梯子の外側) に立って梯子を向き、
   * 上端から LADDER_TOP_MOUNT 下を掴む。縁から歩いて出た時 (grabLadderFromTop) と、
   * 上端の上の床で掴んだ時 (grabLadder) の両方がここを通る
   */
  private mountFromTop(ladder: Ladder, side: 1 | -1, x: number, z: number): boolean {
    const grip = ladderGrip(ladder, x, z, side)
    /*
     * **登り切りの型を逆に流して降りる** (2026-10-22 本人「上から G で滑らかに梯子に掴まれないか」)。
     *
     * 登り切りは「掴んだ所 (climbFrom) → 床 (climbTo)」を腰の曲線に沿って渡る。逆は同じ 2 点を
     * 進み具合 1 → 0 で戻る — 今立っている床から、登り切りが始まる高さの掴む所へ。終われば
     * 梯子を掴む (advanceClimbTop)。型が読めていなければ今まで通り掴む所へ直に移る
     */
    const span = this.animator?.climbTopDuration ?? 0
    const mountY = ladder.max[1] - CLIMB_TOP_TUNING.lead
    if (span > 0 && mountY > ladder.min[1]) {
      this.climbFrom.set(grip.x, mountY, grip.z)
      this.climbTo.copy(this.position)
      this.climbMount = { ladder, side }
      this.climbTopLeft = span / CLIMB_TOP_TUNING.rate
      this.climbRise = 1
      this.climbAhead = 1
      this.climbing = null
      this.yaw = grip.yaw
      this.climbYaw = grip.yaw
      this.velocityY = 0
      this.mover.airX = 0
      this.mover.airZ = 0
      this.crouching = false
      this.aiming = false
      this.animator?.playClimbMount(CLIMB_TOP_TUNING.rate)
      return true
    }
    this.climbSide = side
    this.climbing = ladder
    this.position.set(grip.x, Math.max(ladder.min[1], ladder.max[1] - LADDER_TOP_MOUNT), grip.z)
    this.yaw = grip.yaw
    this.climbYaw = grip.yaw
    this.velocityY = 0
    this.mover.airX = 0
    this.mover.airZ = 0
    this.crouching = false
    this.aiming = false
    this.climbUpLatched = true
    this.animator?.setClimbRate(0)
    return true
  }

  /**
   * 手を離す。**そのまま落ちる** (Space / 下端で下がる / 眠り・転倒・死)。
   *
   * **登り切る型の最中も畳む。** 掴んでいる状態 (climbing) だけ消しても、
   * 上端を乗り越える型が流れている間は `onLadder` が立ったままで、
   * 眠らされた体が上端へ滑り上がり続ける。
   *
   * 畳んだ位置がそのまま落ち始める場所になる。乗り越えの途中なら宙に居るので、
   * そこから落ちる — 重力も落下ダメージも、普通に足を踏み外したときと同じ道
   * (stepMovement → landedSpeed → reportFall) を通る。
   */
  releaseLadder(): void {
    if (!this.climbing && this.climbTopLeft <= 0) return
    this.climbing = null
    this.climbTopLeft = 0
    this.climbMount = null
    this.velocityY = 0
  }


  /**
   * 梯子を登っている間の上下。**横へは動かない。**
   *
   * 入力の前後 (体の向きに対する前) をそのまま上下に使う。梯子を向いている
   * ので、「前に押す = 登る」になる。
   *
   * 足元は毎フレーム掴んだ位置へ置き直す。押し続けると板へめり込もうとする
   * ので、そこを直さないと当たり判定に押し返されて揺れる。
   *
   * @returns 移動の仕組みへ渡す向き。**横は殺す**
   */
  private steerClimb(dt: number): THREE.Vector3 {
    const ladder = this.climbing
    if (!ladder) {
      // 登り切る型の最中。決めた道を渡り切るまで動かさない
      this.advanceClimbTop(dt)
      return ZERO_MOVE
    }

    const grip = ladderGrip(ladder, this.position.x, this.position.z, this.climbSide)
    this.position.x = grip.x
    this.position.z = grip.z
    this.climbYaw = grip.yaw

    /*
     * 上下は**押した量そのまま**。カメラ基準の向きを使うと、梯子を横から
     * 見ている間は「上」が体の前にならず、押しても登らない。
     */
    if (this.stickForward <= 0.1) this.climbUpLatched = false
    const forward = this.climbUpLatched ? Math.min(0, this.stickForward) : this.stickForward
    /*
     * **押すたびにぐいと上がる。** 均した速さは LADDER_SPEED のまま。
     *
     * 等速で滑り上がると、手足が動いているのに体は一定、という気持ち悪さが
     * 出る。型の位相から波を作って、押し上げる瞬間だけ速くする (這うのと
     * 同じ仕掛け)。
     */
    /*
     * **FAST MOVE が効く。** 走る速さを上げる札は梯子にも効く。
     *
     * 重さは掛けない — 腕で登るので、背負った銃の重さで登る速さは変わらない。
     */
    this.velocityY =
      forward * LADDER_SPEED * runnerScale(this.skills) * climbSurge(this.animator?.climbPhase ?? 0)
    /*
     * **押している分だけ絵が進む。** 手を止めれば絵も止まる。
     *
     * 掴んだまま待つ (上から来る相手を見る / 撃たれない所で息を整える) のは
     * 梯子の普通の使い方なので、流しっぱなしだとその場で登り続けて見える。
     */
    this.animator?.setClimbRate(Math.max(-1, Math.min(1, forward)))

    const feet = this.position.y
    // 上端まで来たら乗り越えに入る。**押していなければ待つ**
    if (forward > 0.1 && feet >= ladder.max[1] - CLIMB_TOP_TUNING.lead) {
      this.startClimbTop(ladder)
      return ZERO_MOVE
    }
    // 下端。**足が着いたら手を離す** (そのまま歩ける)
    if (forward < -0.1 && feet <= ladder.min[1] + 0.05) {
      this.releaseLadder()
      return ZERO_MOVE
    }
    return ZERO_MOVE
  }

  /**
   * 梯子の上の 1 フレーム。**地形の当たりを通さない。**
   *
   * 梯子は「ここを登れ」と作られた道なので、登っている間の上下は地形に
   * 相談しない。相談させたら登れなかった: 梯子の脇には手すりも弾除けの板も
   * あり、体の筒がそれを噛むと天井扱いで頭を押さえられる (足元 10.3m で
   * 止まり、22.1m の上端まで行けなかった)。
   *
   * 横は掴んだ線に固定済み (steerClimb)、縦はここで積む。降りて手を離せば
   * 普通の当たりへ戻る。
   */
  private climbMovement(dt: number): MoveResult {
    const ladder = this.climbing
    if (ladder) {
      const y = this.position.y + this.velocityY * dt
      // 梯子からはみ出さない。上端は乗り越えの型が引き取る
      this.position.y = Math.max(ladder.min[1], Math.min(ladder.max[1], y))
    }
    // 掴んでいる間は立っていない。離した瞬間から落ちる
    this.mover.onGround = false
    this.mover.airX = 0
    this.mover.airZ = 0
    return { landed: false, impactSpeed: 0, actualSpeed: 0 }
  }

  /**
   * 登り切る型に入る。**掴んだ手は離す。**
   *
   * 型の間は足元を上端から屋上へ渡す。型そのものは足を掛けて体を起こす
   * 動きなので、位置を動かさないと梯子の上で足踏みして見える。
   */
  private startClimbTop(ladder: Ladder): void {
    const span = this.animator?.climbTopDuration ?? 0
    if (span <= 0) {
      // 型が読めていない。**上端へ置いて終わり** — 掴んだまま固まらせない
      this.position.y = ladder.max[1]
      this.releaseLadder()
      return
    }
    this.climbFrom.copy(this.position)
    const grip = ladderGrip(ladder, this.position.x, this.position.z, this.climbSide)
    /*
     * 降り立つ側。**床のあるほうへ渡す。**
     *
     * 「梯子を越えて向こう側へ」で決め打ちしていたら、床が手前にある梯子で
     * 宙へ踏み出して 12m 落ちた (筏の ladder_a)。上端の左右を踏んでみて、
     * 足が乗る側を選ぶ。両方あるなら向こう側 — 梯子を塞がずに済む。
     */
    const step = this.pickTopSide(ladder)
    const overX = ladder.axis === 'z' ? grip.x : grip.x + step.across
    const overZ = ladder.axis === 'z' ? grip.z + step.across : grip.z
    this.climbTo.set(overX, step.floor, overZ)
    this.climbTopLeft = span / CLIMB_TOP_TUNING.rate
    this.climbRise = 0
    this.climbAhead = 0
    this.climbing = null
    this.velocityY = 0
    this.animator?.playClimbTop(CLIMB_TOP_TUNING.rate)
  }

  /**
   * 上端で降り立つ先。**足が乗る所を探す。**
   *
   * @returns across = 掴んだ線からの横のずれ、floor = 立つ高さ
   */
  private pickTopSide(ladder: Ladder): { across: number; floor: number } {
    const top = ladder.max[1]
    const midX = (ladder.min[0] + ladder.max[0]) / 2
    const midZ = (ladder.min[2] + ladder.max[2]) / 2
    // 掴んでいる側から見て、向こう側が先。**梯子の口を塞がない**
    const order: (1 | -1)[] = this.climbSide === 1 ? [-1, 1] : [1, -1]
    const world = this.lastWorld
    if (world) {
      for (const side of order) {
        this.climbProbe.set(
          ladder.axis === 'x' ? midX + side * CLIMB_TOP_TUNING.probe : midX,
          top + 0.5,
          ladder.axis === 'x' ? midZ : midZ + side * CLIMB_TOP_TUNING.probe,
        )
        const floor = world.groundHeight(this.climbProbe, PLAYER_RADIUS, top + 0.5)
        // 上端の高さ辺りに床があるか。低すぎれば崖、無ければ海
        if (floor > top - 1.0 && floor < top + 0.6) {
          // 掴んでいた所からのずれ。**渡るなら梯子を跨いだ先、同じ側なら離れる**
          return { across: side * CLIMB_TOP_TUNING.step, floor }
        }
      }
    }
    // 地形が読めない (試写など)。今まで通り向こう側へ、上端の高さで
    return { across: -this.climbSide * CLIMB_TOP_TUNING.step, floor: top }
  }

  /**
   * 登り切る型の最中。**型の腰の曲線のとおりに渡る。**
   *
   * 上下は腰の上下の曲線 (riseProgress)、前後は腰の前後の曲線 (forwardProgress) を
   * 0..1 にして、掴んだ所 (climbFrom) から降り立つ所 (climbTo) へ当てる。素材は
   * 立ち直る所で腰が少し沈むので、**戻さない** (一番進んだ所を保つ)
   */
  private advanceClimbTop(dt: number): void {
    if (this.climbTopLeft <= 0) return
    this.climbTopLeft = Math.max(0, this.climbTopLeft - dt)
    const animator = this.animator
    const done = this.climbTopLeft <= 0
    if (this.climbMount) {
      // 逆に流している (上から降りて掴む)。進み具合は 1 → 0、**進めた分は戻さない** (一番戻った所を保つ)
      this.climbRise = done ? 0 : Math.min(this.climbRise, animator?.riseProgress('climb_top') ?? 0)
      this.climbAhead = done ? 0 : Math.min(this.climbAhead, animator?.forwardProgress('climb_top') ?? 0)
    } else {
      this.climbRise = done ? 1 : Math.max(this.climbRise, animator?.riseProgress('climb_top') ?? 1)
      this.climbAhead = done ? 1 : Math.max(this.climbAhead, animator?.forwardProgress('climb_top') ?? 1)
    }
    this.position.y = this.climbFrom.y + (this.climbTo.y - this.climbFrom.y) * this.climbRise
    this.position.x = this.climbFrom.x + (this.climbTo.x - this.climbFrom.x) * this.climbAhead
    this.position.z = this.climbFrom.z + (this.climbTo.z - this.climbFrom.z) * this.climbAhead
    this.velocityY = 0
    if (done && this.climbMount) {
      // 降り切った。**梯子を掴む** — 前を押したままでも一度離すまで登り返さない
      const { ladder, side } = this.climbMount
      this.climbMount = null
      this.climbing = ladder
      this.climbSide = side
      this.climbUpLatched = true
      this.animator?.setClimbRate(0)
    }
  }

  /** 伏せ切っているか。入り / 出 / 転がりの最中は false */
  get isProne(): boolean {
    return this.proneStage === 'prone'
  }

  /**
   * いま進む速さの倍率。**這っている間だけ蹴りに合わせて脈打つ。**
   *
   * 這う動きは腕で進むので、足が地面を掻いた瞬間だけ体が前へ出る。等速で
   * 滑らせると、手足を動かしているのに一定の速さで運ばれる形になる。
   */
  private crawlSurge(): number {
    if (!this.crawling || !this.animator) return 1
    return crawlSurge(this.animator.crawlPhase)
  }

  /** 堪える着地の最中か。**この間は撃てない** (domain/item/inventory.ts) */
  get landing(): boolean {
    return this.hardLandTimer > 0
  }

  /**
   * 伏せて這っている最中か。**這いながらは撃てない** (domain/item/inventory.ts)。
   *
   * 速さではなくモーションから見る。**画面に出ている型と撃てるかどうかを
   * 一致させる**ため — 速さで別に線を引くと、這う型に見えているのに撃てたり、
   * 止まって見えるのに撃てなかったりする (境目でのちらつきも別々に出る)。
   */
  get crawling(): boolean {
    return this.locomotion === 'crawl_f'
  }

  /** 伏せへ出入りしている最中か。**この間は動けない** */
  get proneShifting(): 'prone_down' | 'prone_rise' | 'prone_roll_down' | null {
    return this.proneStage === 'prone_down' ||
      this.proneStage === 'prone_rise' ||
      this.proneStage === 'prone_roll_down'
      ? this.proneStage
      : null
  }

  /**
   * 伏せる。**飛び込んだ勢いのまま腹這いになる。**
   *
   * 入口はローリングの終わりだけ (Game の updateStanceInput)。押しっぱなしで
   * 転がり切ると立たずに伏せる、という形にしてある — 単独の姿勢切り替えを
   * 置くより、**転がって身を隠す**という一続きの動作になる。
   *
   * すぐには伏せない。膝を突いてから腹這いになる型を挟む — **間を見せることが
   * 代償**で、倒れる (sweep) / 起き上がる (stand) と同じ形。
   *
   * 起き上がるのは Space のタップ (toggleCrouch)。
   */
  setProne(on: boolean, dive = false): void {
    if (!on) {
      this.proneStage = 'none'
      this.proneShiftLeft = 0
      this.proneDiveSpeed = 0
      return
    }
    // 刺している間は伏せない (刺突は全身の型)。条件は表 (moves.ts) にある
    if (!can(this.body, 'prone')) return
    /*
     * **型が読めるまで伏せない。**
     *
     * 尺が 0 のまま prone_down に入ると、繋ぎの秒読み (update) が `> 0` を
     * 見ているので一度も進まず、**そこで固まる**。対戦ではモデルが届く前に
     * Space を押せないので出なかったが、姿勢を直に立てる所 (調整の画面) で出た。
     */
    const span = this.animator?.proneDownDuration ?? 0
    if (span <= 0) return
    this.proneStage = 'prone_down'
    this.proneShiftLeft = span
    this.proneDiveSpeed = dive ? this.diveReach() / span : 0
    // 伏せは屈みの延長。頭の高さも音の届き方もそちら側で扱う
    this.crouching = true
    this.animator?.playProneDown()
  }

  /**
   * 転がりから伏せる時に前へ滑れる距離 (0〜PRONE_DIVE)。
   *
   * 伏せた体の高さで前を押してみて、壁があればその手前まで。滑った先の頭の位置
   * (前 0.65m) の下が縁 (PRONE_EDGE_DROP 以上の落差) なら滑らない — 縁で伏せると
   * 頭が空中に出て、起き上がる仕掛けがすぐ働く。
   */
  private diveReach(): number {
    const world = this.lastWorld
    if (!world) return 0
    const fx = -Math.sin(this.yaw)
    const fz = -Math.cos(this.yaw)
    const end = this.diveProbe
    end.set(this.position.x + fx * PRONE_DIVE, this.position.y, this.position.z + fz * PRONE_DIVE)
    world.resolveHorizontal(end, PLAYER_RADIUS, this.position.y, COLLISION_HEIGHT.prone)
    // 押し戻されたぶんだけ短く。前向きの成分だけを取る
    const reach = Math.max(0, Math.min(PRONE_DIVE, (end.x - this.position.x) * fx + (end.z - this.position.z) * fz))
    if (reach < 0.05) return 0
    const head = end
    head.set(
      this.position.x + fx * (reach + BODY_BOX.prone.front),
      this.position.y,
      this.position.z + fz * (reach + BODY_BOX.prone.front),
    )
    if (this.position.y - world.groundHeight(head, PRONE_END_RADIUS, this.position.y) >= PRONE_EDGE_DROP) return 0
    return reach
  }

  /**
   * 伏せから起き上がる。**戻る先はしゃがみ。**
   *
   * 型がしゃがみで終わるので、立ちへ戻すと型の終わりと姿勢が食い違う。
   * 立ちたければもう一度押す。
   */
  private riseFromProne(): void {
    if (this.proneStage !== 'prone') return
    this.proneStage = 'prone_rise'
    this.proneShiftLeft = this.animator?.proneRiseDuration ?? 0
    this.animator?.playProneRise()
  }

  /**
   * 転がりを始める。**型を流すのは呼ぶ側。**
   *
   * @param span 動けない時間 (秒)。型の尺
   * @param over 腰の向きを 180 度回すのに何秒かけるか (0 = 回さない)
   */
  private beginProneRoll(span: number, over: number): void {
    this.proneStage = 'prone_roll_down'
    this.proneShiftLeft = span
    this.proneTurnFrom = this.yaw
    this.proneTurnOver = over
    this.proneTurnLeft = over
  }

  /** ローリングの尺 (秒)。モデル未着なら 0 */
  get rollDuration(): number {
    return this.animator?.rollDuration ?? 0
  }

  /**
   * **転がりそのもの**の最中か (跳び越え・ぶら下がり・CQC を混ぜない)。体当たりで相手を倒すのはこれだけ —
   * 混ぜた rolling で見ていたので、CQC の空振りのフックで踏み込んだ先のしゃがんだ相手が倒れた (本人 2026-11-03)
   */
  get rollingOnly(): boolean {
    return this.animator?.rolling ?? false
  }

  /** ローリング中か。この間は撃てず、方向も変えられない */
  get rolling(): boolean {
    // 跳び越えも転がりと同じ縛り (撃てず、向きも変えられず、重ねて始められない)
    // CQC の型も同じ (空振りの後の棒立ちは含めない — 型が無いので転がりの姿に落ちる)
    return (this.animator?.rolling ?? false) || this.vaulting || this.hanging || (this.animator?.cqcBusy ?? false)
  }

  /** CQC の型の最中か、空振りの後の棒立ちの最中か。この間は動けず、構えられない */
  get cqcBusy(): boolean {
    return (this.animator?.cqcBusy ?? false) || this.cqcRecoverLeft > 0
  }

  /**
   * CQC を掛ける (throw) / 空振りする (miss)。**向きは相手へ向け直してから** (yaw)。
   * 掛かるかどうかは Game が相手を見て決めている。型の移動は向きを固定して辿る
   * (転がりと同じ道、rollYaw)
   */
  cqc(kind: 'cqc_throw' | 'cqc_miss', yaw: number): boolean {
    if (!can(this.body, 'cqc') || !this.animator) return false
    this.yaw = yaw
    this.rollYaw = yaw
    this.cqcStarted = kind
    this.animator.playCqc(kind)
    return true
  }

  /**
   * CQC で投げられた。**投げた側の正面へ寄って、そちらを向いて倒れる** — 型が 2 人の
   * 間合いと向き合いを前提に組んであるので。倒れた後は爆風で倒れた時と同じ
   * (伏せ撃ち・這い出す・起きる、knockDown)。
   *
   * @param x 投げた側の位置 (世界)
   * @param yaw 投げた側の向き
   */
  /**
   * CQC で投げられている途中で放された (投げた側が倒れた)。**背中が着く前だけ** —
   * 着いた後に届いた知らせ (遅れ) では起こさない。倒れたままなら、起きるのは本人の操作
   */
  releaseThrown(): void {
    if (!this.downed_ || !this.thrownFall || this.down) return
    if (this.downElapsed >= CQC_LAND_SECONDS + 0.3) return
    this.downed_ = false
    this.thrownFall = false
    this.animator?.releaseThrown()
  }

  thrown(x: number, z: number, yaw: number): void {
    if (this.down || this.downed) return
    this.knockDown()
    this.thrownFall = true
    this.yaw = yaw + Math.PI
    this.thrownYaw = this.yaw
    this.position.x = x - Math.sin(yaw) * CQC_PAIR_DISTANCE
    this.position.z = z - Math.cos(yaw) * CQC_PAIR_DISTANCE
    this.object.position.copy(this.position)
    this.object.rotation.y = this.yaw
    this.animator?.playThrown()
  }

  /** 窓枠を跳び越えている最中か (越える / 乗る のどちらも) */
  get vaulting(): boolean {
    return this.animator?.vaulting ?? false
  }

  /** 一段上へ乗る跳び越えの最中か */
  get vaultingUp(): boolean {
    return this.animator?.vaultingUp ?? false
  }

  /** 縁にぶら下がっている (落ちる途中・登る途中も含む) */
  get hanging(): boolean {
    return this.hangStage !== 'none'
  }

  /**
   * 読み直しの続きで、縁にぶら下がっていた。**次の update で縁を探して掴み直す** (地形はそこで届く)。
   * yaw は体の向き (壁向き)
   */
  resumeHang(yaw: number): void {
    this.pendingHangYaw = yaw
  }
  private pendingHangYaw: number | null = null

  /**
   * ぶら下がりの位置と向きから縁を割り出して掴み直す。掴む処理 (beginHang) で縁の点と壁の向きを
   * 測り直し、落ちて掴む型は飛ばして待つ姿にする。縁が見つからなければ何もしない (落ちる)
   */
  private regrabHang(yaw: number): void {
    // 壁向きの体の外向き = 正面の逆。yaw θ で正面は (-sinθ, -cosθ)
    const outX = Math.sin(yaw)
    const outZ = Math.cos(yaw)
    const top = this.position.y + HANG_FEET_BELOW
    const edge = this.vaultProbe.set(this.position.x - outX * HANG_OUT, top, this.position.z - outZ * HANG_OUT)
    this.beginHang(edge.clone(), new THREE.Vector3(outX, 0, outZ))
    if (this.hangStage !== 'drop') return
    this.hangStage = 'hang'
    this.position.copy(this.hangTo)
    this.rollYaw = yaw
    this.yaw = yaw
    this.animator?.endHang()
  }

  /** ぶら下がりから手を離す。そのまま落ちる (落下の処理は普段のまま) */
  releaseHang(): void {
    if (this.hangStage === 'none' || this.hangStage === 'climb') return
    this.hangStage = 'none'
    this.animator?.endHang()
    this.mover.onGround = false
    this.velocityY = 0
    // **真下に落ちる。** 縁から出たときの勢いが残っていると外へ流れる。
    // 着地までスティックも効かせない (steerlessFall)
    this.mover.airX = 0
    this.mover.airZ = 0
    this.steerlessFall = true
  }

  /**
   * 縁から出た。落ちずに手を掛ける。
   *
   * **壁に正対させる。** 出た向きをそのまま使うと、斜めに歩いて出た人は斜めに
   * ぶら下がる。縁の点の周りで地面が落ちている向きを集めて壁の法線 (外向き) を
   * 出し、その法線に沿って縁まで詰めて、そこから外へ HANG_OUT だけ出た所に置く。
   *
   * 落ちる型は BracedHang (胸も手も型の正面 = 壁、回転無し)。出た向き (外向き) から
   * 壁向きへ、型の頭で 180° 回す (HANG_TURN_PHASE)。終わりの姿は待つ姿 (登る型の頭)
   * と同じなので、そのまま `hang` へ渡る。
   *
   * @param edge 縁の点 (出る直前の足元)
   * @param dir 出た向き (XZ、長さは問わない)。法線が取れないときの代わり
   */
  private beginHang(edge: THREE.Vector3, dir: THREE.Vector3): void {
    const world = this.lastWorld
    if (!world) return
    const top = edge.y
    const probe = this.vaultProbe
    const dropped = (x: number, z: number) => {
      probe.set(x, top, z)
      /*
       * 半径 0 = 点で見る。体の輪で見ると、輪が全部外れる所まで縁が外へずれる。
       *
       * **上も見る。** 足元の高さから下だけ探すと、隣に高い物 (一段高い箱・壁) が
       * あるとき線がその中から始まり、中の低い面を拾って「落ちている」と読む。
       * 法線がその物の側を向き、体を壁の中に置いた (木箱から一段上の建物へ)。
       * 高い所から探せば、高い物はその上面が返って「上がっている」になる
       */
      const h = world.groundHeight(probe, 0, top + HANG_LOOK_UP)
      return top - h >= HANG_MIN_DROP / 2
    }
    /*
     * まず出た向きに沿って縁の点を正確に出す (内側から外へ点で測り、落ちる手前)。
     * 「地面を離れた」と判定した時点の体の中心は輪のぶん縁の外に居るので、
     * そこを縁にすると法線も位置もずれる。
     */
    const dirLen = Math.hypot(dir.x, dir.z)
    if (dirLen < 1e-6) return
    const dx0 = dir.x / dirLen
    const dz0 = dir.z / dirLen
    let ex = edge.x
    let ez = edge.z
    {
      let found = false
      for (let step = -HANG_EDGE_REACH; step <= HANG_EDGE_REACH; step += HANG_EDGE_STEP) {
        const x = edge.x + dx0 * step
        const z = edge.z + dz0 * step
        if (dropped(x, z)) {
          if (found) break
          continue
        }
        found = true
        ex = x
        ez = z
      }
    }
    // 縁の点のすぐ周りで、地面が落ちている向きの平均 = 壁の外向き
    let sumX = 0
    let sumZ = 0
    for (let i = 0; i < HANG_NORMAL_SAMPLES; i++) {
      const angle = (i / HANG_NORMAL_SAMPLES) * Math.PI * 2
      const dx = Math.cos(angle)
      const dz = Math.sin(angle)
      if (dropped(ex + dx * HANG_NORMAL_REACH, ez + dz * HANG_NORMAL_REACH)) {
        sumX += dx
        sumZ += dz
      }
    }
    let len = Math.hypot(sumX, sumZ)
    if (len < 1e-3) {
      sumX = dir.x
      sumZ = dir.z
      len = Math.hypot(sumX, sumZ)
      if (len < 1e-6) return
    }
    let nx = sumX / len
    let nz = sumZ / len
    /*
     * **角では面を 1 つ選ぶ。** 出っ張った角では 2 つの面の両方が落ちて見え、平均は斜め (角の二等分)
     * を向く。斜めにぶら下がって片手が角の外に出た (2026-10-21 本人「右腕分だけ空中に浮いてる」)。
     * 床が残っている向きの範囲 (円弧) の両端が 2 つの面の縁の線なので、それぞれの面の外向きを出し、
     * 出た向きに近いほうを採る。平らな壁では両端が一直線で、どちらも平均と同じ向きになる
     */
    {
      const step = (Math.PI * 2) / HANG_NORMAL_SAMPLES
      const solid: boolean[] = []
      for (let i = 0; i < HANG_NORMAL_SAMPLES; i++) {
        const angle = i * step
        solid.push(!dropped(ex + Math.cos(angle) * HANG_NORMAL_REACH, ez + Math.sin(angle) * HANG_NORMAL_REACH))
      }
      // 床が残っている範囲の始まり (前が落ちていて、ここが残っている)
      const first = solid.findIndex((s, i) => s && !solid[(i + HANG_NORMAL_SAMPLES - 1) % HANG_NORMAL_SAMPLES])
      if (first >= 0) {
        let count = 0
        while (count < HANG_NORMAL_SAMPLES && solid[(first + count) % HANG_NORMAL_SAMPLES]) count++
        // 両端は刻みの間を二分して詰める (刻み 15° のままだと面の向きが 7.5° ずれ、横へ移る時に
        // 縁の内側を見る点が縁の外へ出て移れなかった)
        const isSolid = (angle: number) =>
          !dropped(ex + Math.cos(angle) * HANG_NORMAL_REACH, ez + Math.sin(angle) * HANG_NORMAL_REACH)
        const boundary = (out: number, inside: number) => {
          let lo = out
          let hi = inside
          for (let k = 0; k < 8; k++) {
            const mid = (lo + hi) / 2
            if (isSolid(mid)) hi = mid
            else lo = mid
          }
          return (lo + hi) / 2
        }
        const a1 = boundary((first - 1) * step, first * step)
        const a2 = boundary((first + count) * step, (first + count - 1) * step)
        // 範囲の始まりの縁の線の外向きは −90°、終わりの線の外向きは +90° (残っている側の反対)
        const candidates = [a1 - Math.PI / 2, a2 + Math.PI / 2].map((a) => ({ x: Math.cos(a), z: Math.sin(a) }))
        const [c1, c2] = candidates as [{ x: number; z: number }, { x: number; z: number }]
        // ほぼ同じ向きなら平らな壁。刻み (15°) のぶんずれるので、平均のほうが正確
        if (c1.x * c2.x + c1.z * c2.z < HANG_FLAT_COS) {
          const best = c1.x * dx0 + c1.z * dz0 >= c2.x * dx0 + c2.z * dz0 ? c1 : c2
          nx = best.x
          nz = best.z
        }
      }
    }
    // 法線に沿って縁を詰め直す (斜めに出たぶん、出た向きで出した縁は法線方向に少し内側)
    {
      let found = false
      let bx = ex
      let bz = ez
      for (let step = -HANG_EDGE_REACH; step <= HANG_EDGE_REACH; step += HANG_EDGE_STEP) {
        const x = ex + nx * step
        const z = ez + nz * step
        if (dropped(x, z)) {
          if (found) break
          continue
        }
        found = true
        bx = x
        bz = z
      }
      ex = bx
      ez = bz
    }
    /*
     * **両手が縁に乗るか。** 角の近くで掴むと片手が角の外に出る。両手の下に縁がある所まで縁に沿って
     * ずらす (HANG_FIT_REACH まで)。ずらしても乗らない短い縁なら掴まない
     */
    {
      const tx = nz
      const tz = -nx
      const onLedge = (x: number, z: number) => {
        probe.set(x - nx * HANG_SHIMMY_INSET, top, z - nz * HANG_SHIMMY_INSET)
        return Math.abs(world.groundHeight(probe, 0, top + HANG_LOOK_UP) - top) <= HANG_SHIMMY_LEVEL
      }
      const fits = (shift: number) =>
        onLedge(ex + tx * (shift - HANG_HAND_SPAN), ez + tz * (shift - HANG_HAND_SPAN)) &&
        onLedge(ex + tx * (shift + HANG_HAND_SPAN), ez + tz * (shift + HANG_HAND_SPAN))
      let shift: number | null = null
      for (let s = 0; s <= HANG_FIT_REACH + 1e-6 && shift === null; s += HANG_FIT_STEP) {
        if (fits(s)) shift = s
        else if (s > 0 && fits(-s)) shift = -s
      }
      if (shift === null) return
      ex += tx * shift
      ez += tz * shift
    }
    /*
     * **体を置く場所が空いているか。** ぶら下がりの位置 (縁の外、1.88m 下) に床や
     * 別の物が来ていれば掴まない (その中に体が入る)。上から見て一番高い面が
     * 足元より上なら塞がっている
     */
    const hangX = ex + nx * HANG_OUT
    const hangZ = ez + nz * HANG_OUT
    const hangY = top - HANG_FEET_BELOW
    probe.set(hangX, top, hangZ)
    if (world.groundHeight(probe, PLAYER_RADIUS, top + HANG_LOOK_UP) > hangY - 0.05) return
    this.hangStage = 'drop'
    this.hangTopY = top
    this.hangOutX = nx
    this.hangOutZ = nz
    this.hangFrom.copy(this.position)
    this.hangTo.set(hangX, hangY, hangZ)
    this.hangProgressMax = 0
    // 出た向きから始めて、落ちる型の頭で壁向きへ回す (hangMovement)
    this.hangTurnFrom = this.yaw
    this.rollYaw = this.yaw
    this.crouching = false
    this.mover.onGround = true
    this.velocityY = 0
    this.animator?.playHang()
  }

  /**
   * 胸が wallYaw を向くように根の向き (rollYaw) を補う。
   *
   * 胸の向きは前の描画の骨から読むので 1 コマ遅れるが、差をそのまま足すので
   * 次のコマで揃う。骨が無ければ根をそのまま wallYaw へ。
   */
  private faceChestTo(wallYaw: number): void {
    const chest = this.chestYaw()
    if (chest === null) {
      this.rollYaw = wallYaw
      return
    }
    let delta = wallYaw - chest
    delta = Math.atan2(Math.sin(delta), Math.cos(delta))
    this.rollYaw = this.yaw + delta
  }

  /**
   * ぶら下がったまま横へ移る。左右 (A / D) を押したとき。**縁が切れていれば移らない**
   * (本人 2026-10-21「hang している辺が切れたらそれ以上は進めない」)。
   *
   * 移る途中 (半分) と移った先で、縁の内側に同じ高さの床があるか (縁が続いているか)、
   * 体を置く所が空いているか (掴む時と同じ見方、beginHang) を見る
   */
  private beginHangShimmy(side: -1 | 1): void {
    const world = this.lastWorld
    if (!world) return
    const top = this.hangTopY
    const ox = this.hangOutX
    const oz = this.hangOutZ
    // 壁に向いた体の右 = (外向きの z, -外向きの x)。yaw θ で右は (cosθ, -sinθ)、θ = atan2(ox, oz)
    const dx = oz * side * HANG_SHIMMY_STEP
    const dz = -ox * side * HANG_SHIMMY_STEP
    // 縁の点 = ぶら下がりの位置から壁へ HANG_OUT 戻った所
    const edgeX = this.hangTo.x - ox * HANG_OUT
    const edgeZ = this.hangTo.z - oz * HANG_OUT
    const probe = this.vaultProbe
    // 進む側の手の先 (体の中心から手の開きぶん)
    const handX = oz * side * HANG_HAND_SPAN
    const handZ = -ox * side * HANG_HAND_SPAN
    for (const t of [0.5, 1]) {
      // 縁の内側に、縁と同じ高さの床がある (縁が続いている)。**体の中心と進む側の手の両方で**
      for (const hand of [0, 1]) {
        probe.set(
          edgeX + dx * t + handX * hand - ox * HANG_SHIMMY_INSET,
          top,
          edgeZ + dz * t + handZ * hand - oz * HANG_SHIMMY_INSET,
        )
        const ground = world.groundHeight(probe, 0, top + HANG_LOOK_UP)
        if (Math.abs(ground - top) > HANG_SHIMMY_LEVEL) return
      }
      // 体を置く所が空いている (曲がり角・張り出しに体が入らない)
      probe.set(this.hangTo.x + dx * t, top, this.hangTo.z + dz * t)
      if (world.groundHeight(probe, PLAYER_RADIUS, top + HANG_LOOK_UP) > this.hangTo.y - 0.05) return
    }
    this.hangStage = 'shimmy'
    this.hangShimmySide = side
    this.hangShimmyTo.set(this.hangTo.x + dx, this.hangTo.y, this.hangTo.z + dz)
    // FAST MOVE が効く (走る速さと同じ倍率)
    this.animator?.playHangShimmy(side, runnerScale(this.skills))
  }

  /** ぶら下がりから登り始める。前 (W) を押したとき */
  private beginHangClimb(): void {
    this.hangStage = 'climb'
    this.hangProgressMax = 0
    // 向きはぶら下がりのまま (型の正面 = 壁)。登る型も同じ向きに焼かれている
    this.hangFrom.copy(this.hangTo)
    this.hangTo.set(
      this.hangTo.x - this.hangOutX * HANG_CLIMB_FORWARD,
      this.hangTopY,
      this.hangTo.z - this.hangOutZ * HANG_CLIMB_FORWARD,
    )
    this.hangForwardFrom = -1
    this.animator?.playHangClimb()
  }

  /**
   * ぶら下がっている間の移動。**地形の当たりは取らない** (梯子と同じ)。
   *
   * 位置は型の腰の曲線 (riseProgress) に沿って、始点から終点まで動かす。
   * 落ちる型は縁の上から掴む位置まで、登る型は掴む位置から縁の上まで。
   */
  private hangMovement(): MoveResult {
    const animator = this.animator
    if (animator) {
      if (this.hangStage === 'drop') {
        // 位置は型の腰の曲線に沿って縁の下へ (戻さない)。向きは型の頭で外向きから壁向きへ 180°
        this.hangProgressMax = Math.max(this.hangProgressMax, animator.riseProgress('hang_drop'))
        this.position.lerpVectors(this.hangFrom, this.hangTo, this.hangProgressMax)
        const wallYaw = Math.atan2(this.hangOutX, this.hangOutZ)
        const turn = Math.min(1, animator.oneShotPhase('hang_drop') / HANG_TURN_PHASE)
        if (turn < 1) {
          // 出た向きと壁向きの差 (-π..π) を、同じ側へ回して詰める
          let delta = wallYaw - this.hangTurnFrom
          delta = Math.atan2(Math.sin(delta), Math.cos(delta))
          this.rollYaw = this.hangTurnFrom + delta * turn
        } else {
          this.faceChestTo(wallYaw)
        }
        this.yaw = this.rollYaw
        if (animator.oneShotDone('hang_drop')) {
          // 落ち切った。終わりの姿は待つ姿と同じなので、そのまま渡す
          this.hangStage = 'hang'
          this.position.copy(this.hangTo)
          animator.endHang()
        }
      } else if (this.hangStage === 'hang') {
        // 待つ姿でも胸を壁に正対させ続ける (止め絵だが、腰の向きは型のもの)
        this.faceChestTo(Math.atan2(this.hangOutX, this.hangOutZ))
        this.yaw = this.rollYaw
        if (this.stickForward > 0.5) this.beginHangClimb()
        else if (Math.abs(this.stickSide) > 0.5) this.beginHangShimmy(this.stickSide > 0 ? 1 : -1)
      } else if (this.hangStage === 'shimmy') {
        // 縁に沿って横へ。**元の型の腰の通りに**、持ち上げて弧を描いて動かす (HANG_SHIMMY_CURVE)
        const phase = animator.oneShotPhase(this.hangShimmySide < 0 ? 'hang_left' : 'hang_right')
        const arc = hangShimmyAt(phase)
        this.position.lerpVectors(this.hangTo, this.hangShimmyTo, arc.side)
        this.position.y += arc.up
        this.faceChestTo(Math.atan2(this.hangOutX, this.hangOutZ))
        this.yaw = this.rollYaw
        if (animator.oneShotDone(this.hangShimmySide < 0 ? 'hang_left' : 'hang_right')) {
          this.hangStage = 'hang'
          this.hangTo.copy(this.hangShimmyTo)
          this.position.copy(this.hangTo)
          animator.endHang()
        }
      } else if (this.hangStage === 'climb') {
        /*
         * **先に上がって、それから前へ。** 上下は腰の上下の曲線 (戻さない)。前後は
         * 上下が HANG_CLIMB_RISE_DONE まで来てから、型の残りの時間で 0→1。
         * 同時に動かすと上がり切る前に前へ出て、足が壁に入る
         */
        this.hangProgressMax = Math.max(this.hangProgressMax, animator.riseProgress('hang_climb'))
        const rise = this.hangProgressMax
        const phase = animator.oneShotPhase('hang_climb')
        if (this.hangForwardFrom < 0 && rise >= HANG_CLIMB_RISE_DONE) this.hangForwardFrom = phase
        const forward =
          this.hangForwardFrom < 0
            ? 0
            : Math.min(1, Math.max(0, (phase - this.hangForwardFrom) / Math.max(1e-3, 1 - this.hangForwardFrom)))
        this.position.set(
          this.hangFrom.x + (this.hangTo.x - this.hangFrom.x) * forward,
          this.hangFrom.y + (this.hangTo.y - this.hangFrom.y) * rise,
          this.hangFrom.z + (this.hangTo.z - this.hangFrom.z) * forward,
        )
        if (animator.oneShotDone('hang_climb')) {
          this.hangStage = 'none'
          this.position.copy(this.hangTo)
          // しゃがみで復帰する。型の終わりの姿がしゃがみ
          this.crouching = true
        }
      }
    }
    this.mover.onGround = true
    this.velocityY = 0
    return { landed: false, impactSpeed: 0, actualSpeed: 0 }
  }

  /**
   * 窓枠や塀を跳び越える。**目の前に跳べる物があるときだけ。**
   *
   * Space を押した瞬間に呼ばれる (Game の updateStanceInput)。跳べなければ
   * false を返し、押した指はいつも通りしゃがみ / 転がりへ流れる。
   * 転がりと同じ条件で始められる (接地・空いた手・伏せていない)。
   *
   * @returns 跳び始めたら true
   */
  vault(): boolean {
    if (!can(this.body, 'vault')) return false
    const ahead = this.vaultAhead()
    if (!ahead) return false
    // 転がりと同じく、しゃがみは解いて向きは固定する。**向きは枠に垂直** (均さずに置く)
    this.rollFromCrouch = this.crouching
    this.crouching = false
    this.rollYaw = ahead.yaw
    this.yaw = ahead.yaw
    this.vaultSillRise = ahead.top - this.position.y
    if (ahead.kind === 'up') {
      // 型の上下は抜いてあるので、位置をここから乗る先まで型の上がり方に沿って上げる
      this.vaultFromY = this.position.y
      this.vaultToY = ahead.landing
    }
    // 乗る型は縁から VAULT_UP_ONTO 入った所まで進む
    this.animator?.playVault(ahead.kind === 'up', (ahead.edge + VAULT_UP_ONTO) / VAULT_UP_BAKED)
    return true
  }

  /**
   * 目の前に跳び越えられる物があるか。**高さで決める。札は見ない。**
   *
   * 足元から VAULT_AHEAD 先の地面の高さを、跳べる上限まで許して測る。枠が
   * あればその上面が返り、無ければ床が返る (差 0)。壁なら線が壁の中から
   * 始まって床か 0 を返すので、跳べる高さには入らない。
   */
  private vaultAhead(): { kind: 'over' | 'up'; landing: number; yaw: number; top: number; edge: number } | null {
    const world = this.lastWorld
    if (!world) return null
    const feetY = this.position.y
    const probe = this.vaultProbe
    const allow = feetY + VAULT_MAX - STEP_UP
    const okRise = (h: number) => h - feetY >= VAULT_MIN && h - feetY <= VAULT_MAX
    /*
     * **枠に正対する。** 向いている方向をそのまま使うと斜めに跳ぶ。周りで
     * 「跳べる高さの上面」が見つかる向きを集めて、その平均を枠への向きにする
     * (長い枠なら半円ぶんの向きが集まり、平均は枠に垂直になる)。
     */
    let sumX = 0
    let sumZ = 0
    // **距離は何段か試す。** 薄い枠 (0.24m) に体を付けて立つと、1 つの距離では
    // 探す点が枠の向こうの床へ落ちる。近い所から遠い所まで見て、当たった向きを集める
    for (const reach of VAULT_REACHES) {
      for (let i = 0; i < VAULT_NORMAL_SAMPLES; i++) {
        const angle = (i / VAULT_NORMAL_SAMPLES) * Math.PI * 2
        const dx = Math.cos(angle)
        const dz = Math.sin(angle)
        probe.set(this.position.x + dx * reach, feetY, this.position.z + dz * reach)
        if (okRise(world.groundHeight(probe, PLAYER_RADIUS, allow))) {
          sumX += dx
          sumZ += dz
        }
      }
    }
    const len = Math.hypot(sumX, sumZ)
    if (len < 1e-3) return null
    const fx = sumX / len
    const fz = sumZ / len
    // 向いている方向と枠の向きが離れすぎていれば跳ばない (横を向いて押した)
    const faceX = -Math.sin(this.yaw)
    const faceZ = -Math.cos(this.yaw)
    if (faceX * fx + faceZ * fz < Math.cos(VAULT_MAX_ANGLE)) return null
    /*
     * **向きを集めた平均で跳べなければ、向いている方向でもう一度見る。** 壁の向こうにも跳べる
     * 高さの床があると、その向きまで数えて平均が斜めに倒れ、斜めに探した体が壁に当たって
     * 跳べなかった (壁と手すりの間の 0.73m の上がり口、2026-10-25 本人「box の段から 2F へ」)
     */
    return this.vaultAlong(fx, fz) ?? this.vaultAlong(faceX, faceZ)
  }

  /** 決めた向き (fx, fz) に沿って、跳べる枠と着地を探す (vaultAhead) */
  private vaultAlong(fx: number, fz: number): { kind: 'over' | 'up'; landing: number; yaw: number; top: number; edge: number } | null {
    const world = this.lastWorld
    if (!world) return null
    const feetY = this.position.y
    const probe = this.vaultProbe
    const allow = feetY + VAULT_MAX - STEP_UP
    const okRise = (h: number) => h - feetY >= VAULT_MIN && h - feetY <= VAULT_MAX

    // 枠の向きに沿って、一番近い所で枠の上面を取る
    let top = Number.NaN
    let reachAt = 0
    for (const reach of VAULT_REACHES) {
      probe.set(this.position.x + fx * reach, feetY, this.position.z + fz * reach)
      const h = world.groundHeight(probe, PLAYER_RADIUS, allow)
      if (okRise(h)) {
        top = h
        reachAt = reach
        break
      }
    }
    if (Number.isNaN(top)) return null
    // 縁までの距離 (体の中心から)。上の探し方は体の輪で見るので、点で手前から刻んで取り直す
    let edge = reachAt
    for (let d = 0; d < reachAt + PLAYER_RADIUS; d += VAULT_EDGE_STEP) {
      probe.set(this.position.x + fx * d, feetY, this.position.z + fz * d)
      if (okRise(world.groundHeight(probe, 0, allow))) {
        edge = d
        break
      }
    }
    // 枠の上に体が通る隙間
    if (world.ceilingHeight(probe, PLAYER_RADIUS, top) < top + VAULT_HEADROOM) return null
    /*
     * **枠の上に体が置けるか。** 上下の隙間だけ見ていると、枠の中に立つ物
     * (窓の鉄棒・ガラス・格子) を素通りして跳んだ。枠の上とその少し先に体を
     * 置いてみて、押し戻されるなら塞がっている
     */
    const clearAt = (dist: number): boolean => {
      probe.set(this.position.x + fx * dist, top, this.position.z + fz * dist)
      const bx = probe.x
      const bz = probe.z
      world.resolveHorizontal(probe, PLAYER_RADIUS, top, VAULT_BODY_HEIGHT)
      return Math.hypot(probe.x - bx, probe.z - bz) < VAULT_CLEAR_PUSH
    }
    if (!clearAt(reachAt)) return null
    const yaw = Math.atan2(-fx, -fz)
    /*
     * **奥行きの浅い台に乗る。** 上の 2 か所 (縁から 0.8m・1.3m 先) は奥行きの浅い台を飛び越して
     * 見る。積んだ木箱 (1 段目の空いた所の奥行き 0.76m、その奥に 2 段目) では 0.8m 先がもう 2 段目の
     * 下で、乗れる床が無いと見て何も起きなかった。2 段目 (奥行き 0.79m) は奥が 2F の縁の外で、
     * 越えて地面へ跳び出すと読んで、当たりに押し戻された (2026-10-23 本人「wood の box に登れない」)。
     * 前へ進む量 (縁から VAULT_UP_ONTO) が余っても、奥の箱の面で当たりに止められる
     */
    const shallow = (): number => {
      let landing = Number.NaN
      for (const extra of VAULT_LANDING_SHALLOW) {
        const at = reachAt + extra
        probe.set(this.position.x + fx * at, feetY, this.position.z + fz * at)
        const h = world.groundHeight(probe, 0, allow)
        if (Math.abs(h - top) > VAULT_SAME_LEVEL) return Number.NaN
        if (world.ceilingHeight(probe, 0, h) < h + PLAYER_HEIGHT) return Number.NaN
        landing = Number.isNaN(landing) ? h : Math.max(landing, h)
      }
      return landing
    }
    /*
     * **木の箱には乗る。** 箱の奥行き (0.79m) は越えた先 (縁から 0.8m) より短く、先の床が低いので
     * 越える型になっていた (2026-10-26 本人「wood box に対しても飛び越えるモーション出ちゃってる」)。
     * 奥行きで分けると土嚢 (0.6〜1.1m) も乗るほうに入るので、材質で分ける。乗れる奥行き
     * (VAULT_LANDING_SHALLOW の 2 か所) が無い木の柵・手すりは今まで通り越える
     */
    probe.set(this.position.x + fx * (edge + VAULT_EDGE_STEP), feetY, this.position.z + fz * (edge + VAULT_EDGE_STEP))
    if (world.surfaceAt?.(probe, top) === 'wood') {
      const up = shallow()
      if (!Number.isNaN(up)) return { kind: 'up', landing: up, yaw, top, edge }
    }
    /*
     * 少し先 (VAULT_CLEAR_STEP) が塞がっていたら、**手前の浅い台に乗る**のだけ見る。積んだ木箱の段
     * (1 段目の上が奥行き 0.76m、その奥に 2 段目) では、0.4m 先の体が 2 段目に 5cm 押された。元の木箱は
     * 縁が不揃いで内側にあり通っていたが、外形どおりの箱に置き換えて登れなくなった (2026-10-23)
     */
    if (!clearAt(reachAt + VAULT_CLEAR_STEP)) {
      const up = shallow()
      return Number.isNaN(up) ? null : { kind: 'up', landing: up, yaw, top, edge }
    }
    /*
     * 向こう側。**先の床の高さで越えるか乗るかが決まる。**
     *
     *   いまの床と同じか低い  → 越える (vault)。外へ跳び出すのも同じ
     *   枠の上面と同じ高さ    → 一段上へ乗る (vault_up)。箱の上や続いている床
     *   その間・それより高い  → 跳ばない (着地する所が無い)
     */
    /*
     * 天井は**点で**見る。体の輪で見ると、着地点が箱の縁に掛かったときに輪が
     * 箱の中から箱の上面を「天井」として拾い、越えられる窓が越えられなくなった
     * (窓の外に木箱を置いた 3 階)。
     */
    // 枠のすぐ先に同じ高さの物 (箱・続く床) があれば乗る
    const nearAt = reachAt + VAULT_LANDING_NEAR
    probe.set(this.position.x + fx * nearAt, feetY, this.position.z + fz * nearAt)
    const near = world.groundHeight(probe, PLAYER_RADIUS, allow)
    // 頭の上が塞がっていても**そこで諦めない** — 積んだ箱の 2 段目の下だった。他の候補 (下の奥行きの浅い台) を見る
    if (Math.abs(near - top) <= VAULT_SAME_LEVEL && world.ceilingHeight(probe, 0, near) >= near + PLAYER_HEIGHT) {
      return { kind: 'up', landing: near, yaw, top, edge }
    }
    // 無ければ越えた先の床。**低いのは構わない** (外へ跳び出すのも跳び越え)
    const farAt = reachAt + VAULT_LANDING_FAR
    probe.set(this.position.x + fx * farAt, feetY, this.position.z + fz * farAt)
    const far = world.groundHeight(probe, PLAYER_RADIUS, allow)
    if (far <= feetY + STEP_UP) {
      // 越えた先が高い所から落ちる (縁の外) なら、乗れる台に乗るほうを先に採る。窓から外へ跳ぶのは
      // 窓枠が薄く台と読まないので今まで通り
      if (far < feetY - VAULT_MAX) {
        const up = shallow()
        if (!Number.isNaN(up)) return { kind: 'up', landing: up, yaw, top, edge }
        probe.set(this.position.x + fx * farAt, feetY, this.position.z + fz * farAt)
      }
      if (world.ceilingHeight(probe, 0, feetY) < feetY + PLAYER_HEIGHT) return null
      return { kind: 'over', landing: far, yaw, top, edge }
    }
    if (Math.abs(far - top) <= VAULT_SAME_LEVEL && world.ceilingHeight(probe, 0, far) >= far + PLAYER_HEIGHT) {
      return { kind: 'up', landing: far, yaw, top, edge }
    }
    // 上の 2 か所で乗れる床が無ければ、手前の浅い台
    const up = shallow()
    if (!Number.isNaN(up)) return { kind: 'up', landing: up, yaw, top, edge }
    return null
  }

  /**
   * 転がりの絵がまだ流れているか。**ロック (rolling) より少し長い。**
   *
   * 二段の型 (振りかぶり → 放す) を始めてよいかの判断に使う。ロックが解けた
   * 瞬間に始めると、まだ転がっている絵の中で振りかぶりが終わってしまい、
   * **画面には一度も映らないのに投げられる**状態になる。
   */
  get rollShowing(): boolean {
    return this.animator?.rollShowing ?? false
  }

  /** 一歩下がり終えるまでの秒。0 なら下がっていない */
  private stepLeft = 0
  /** 下がる向き (踏み出した時の体の向き)。下がっている間に照準を回しても真っ直ぐ下がる */
  private stepYaw = 0

  /** 構えたまま一歩下がっている最中か */
  get stepping(): boolean {
    return this.stepLeft > 0
  }

  /**
   * 構えた所から一歩下がる (step_back、下半身だけ)。**下がっている間は銃を下ろす** (setAiming)。
   * 型に焼かれた移動を辿る (0.7m・1 秒、domain/player/step.ts)。できるかは表 (moves.ts の step)
   *
   * @returns 下がり始めた
   */
  stepBack(): boolean {
    if (!can(this.body, 'step') || !this.animator) return false
    // しゃがんでいればしゃがみの型 (後ろへ跳んで膝を突く)。しゃがみは解かない
    const duration = this.animator.playStepBack(this.crouching)
    if (duration <= 0) return false
    this.stepLeft = duration
    this.stepYaw = this.yaw
    return true
  }

  /**
   * 前方へ転がる。接地しているときだけ。
   *
   * しゃがみは解除する。転がった先で立っている姿勢になるため。
   */
  roll(): void {
    // 倒れ・箱・伏せ・全身の型の最中は転がれない。条件は表 (moves.ts) にある
    if (!can(this.body, 'roll')) return
    /*
     * **しゃがみは解くが、覚えておく。**
     *
     * 転がりの型は立った姿勢で終わるので、踏み切りでしゃがみを解く。
     * 解きっぱなしだと、しゃがんで撃っていた人が転がるたびに立ち上がる。
     * 転がり終わりでしゃがみへ戻す (update)。
     */
    this.rollFromCrouch = this.crouching
    this.crouching = false
    // 向きは踏み切った時点で固定する。転がっている間は舵が効かない。
    this.rollYaw = this.yaw
    this.rollStarted = true
    this.animator?.playRoll()
  }

  /** 跳躍の調整用。高さを保ったまま重力と落下の重さを変えられる */
  setJumpTuning(gravity: number, height: number, fallScale: number): void {
    this.gravity = gravity
    this.fallReferenceHeight = height
    this.fallGravityScale = fallScale
  }

  /** 移動速度の調整用。アニメの再生速度補正は update の中で追従する */
  setMoveSpeed(speed: number, aimScale: number): void {
    this.moveSpeed = speed
    this.aimSpeedScale = aimScale
  }

  /** リロードモーションを頭から再生する */
  playReload(seconds = 0): void {
    if (this.down) return
    this.animator?.playReload(seconds)
  }

  /** 装填を途中でやめる。姿勢が変わったときに呼ぶ */
  cancelReload(): void {
    this.animator?.cancelReload()
  }

  /**
   * 装填の最中か。**伏せている間だけ体を縛る。**
   *
   * 立ちとしゃがみは動きながら替えられるので、見るのは伏せの分岐だけ。
   * 縛るのは**這うことだけ**で、起き上がるのは通す — あちらは中断になる
   * (Game の updateWeapon)。動きたいなら姿勢を変えろ、という形。
   */
  private reloadHold = false

  setReloadHold(on: boolean): void {
    this.reloadHold = on
  }

  /** 武器の握り位置と角度を作り直す (調整用。確定したら weapon.ts の定数へ焼き込む) */
  calibrateWeapon(target: WeaponTarget, grip: THREE.Vector3, rotation: THREE.Euler): void {
    if (target === 'knife') {
      this.knife?.setStanceValues('stand', grip, rotation)
      return
    }
    /*
     * どの銃への調整か。**名前から機械的に出す。**
     *
     * 前方一致を並べて、どれにも当たらなければライフル、という書き方をして
     * いた。銃を 1 挺増やしたときに一覧へ足し忘れると、**その銃をいじった値が
     * 黙ってライフルへ流れる** — パネルは動くのに手元の銃は変わらない、という
     * 形で出た。名前は「銃の id + Crouch」で作られているので、後ろを落とせば
     * それが答えになる。
     */
    const kind = target.replace(/(Crouch|Prone)$/, '') as WeaponId
    // 持っていない銃への調整は捨てる。パネル側が持ち替えに追従するので、
    // 通常はここで落ちない
    if (kind !== this.weaponKind) return
    const stance = target.endsWith('Prone')
      ? 'prone'
      : target.endsWith('Crouch')
        ? 'crouch'
        : 'stand'
    this.weapon?.setStanceValues(stance, grip, rotation)
  }

  /**
   * ナイフを常時表示する (調整用)。
   * 普段は刺突中しか出ないので、そのままでは位置を合わせられない。
   */
  setKnifePreview(visible: boolean): void {
    this.knifePreview = visible
  }

  /** 照準の上下を上半身に反映させる強度 (調整用) */
  setAimPitchGain(gain: number): void {
    if (this.animator) this.animator.aimPitchGain = gain
  }

  /** 爆風で倒れているか。起き上がる操作をするまで続く */
  get downed(): boolean {
    return this.downed_
  }

  /** もう起き上がれるか。表示に使う */
  get canStandUp(): boolean {
    return this.downed_ && !this.downLocked
  }

  /** 立ち上がりの最中か。この間は何も受け付けない */
  get standingUp(): boolean {
    return this.standing
  }

  /**
   * 爆風で吹き飛ばす。
   *
   * 倒れる → (伏せたまま撃てる) → 立ち上がる、の 3 段。立ち上がりに入ったら
   * 中断できないので、そこが無防備な時間になる。
   */
  /** 倒れたのが散弾でか。倒れている間に引く型が違う (shotgun_sweep、速く焼いた写し) */
  private shotgunFall = false

  /** @param shotgun 散弾で飛ばされた (転ぶ型が速い shotgun_sweep) */
  knockDown(rolled = false, shotgun = false): void {
    if (this.down) return
    /*
     * 倒れている間は飛ばされない。**ただし CQC で投げられて背中が着く前は別** —
     * 爆風・散弾のほうが強いので、投げられる型を捨てて吹き飛ぶ (サーバーも CQC を
     * 取り消している、world.ts の cancelCqc)
     */
    const midThrow = this.thrownFall && this.downElapsed < CQC_LAND_SECONDS
    if (this.downed && !midThrow) return
    // 吹き飛ばされたら手も離れる。爆風で梯子に貼り付いたままにはならない
    this.releaseLadder()
    this.crouching = false
    this.boxed = false
    this.animator?.setBoxed(false)
    this.aiming = false
    this.standing = false
    this.downed_ = true
    this.downElapsed = 0
    // 押しっぱなしを引き継がせない。離して押し直すまで構えない
    this.aimLatched = true
    this.thrownFall = false
    // ローリングの体当たり (しゃがんでいた所から) なら、爆風ほど飛ばない倒れ方
    this.rolledFall = rolled
    this.shotgunFall = !rolled && shotgun
    if (rolled) this.animator?.playRollFall()
    else this.animator?.playSweep(this.shotgunFall)
  }

  /**
   * 倒れたまま這い出す。**仰向けから腹這いへ寝返る。**
   *
   * 吹き飛ばされて着いた姿勢 (sweep) と、伏せている姿勢は**着いた後は同じ扱い**。
   * ここで伏せの側へ渡してしまえば、這う・伏せ撃ち・伏せ装填が全部そのまま
   * 効く。倒れている側にもう一組同じものを書かずに済む。
   *
   * **寝返る間を挟む。** 転ぶ型 (sweep) は仰向けで終わるので、そのまま這う型へ
   * 渡すと 1 フレームで裏返る。伏せに入るのに prone_down を挟むのと同じ形
   * (prone_turn)。型が無ければ間を置かずに伏せへ渡す — 裏返って見えるが、
   * **這えなくなるよりはよい。**
   *
   * 倒れた直後 (DOWN_LOCK) は受け付けない。飛ばされている最中に這い出せると、
   * 吹き飛ばされたこと自体が無くなる。
   */
  /**
   * 倒れた直後で、まだ何もできない間か。
   *
   * 爆風で転んだ時は DOWN_LOCK (0.35 秒) だが、**CQC で投げられた時は背中が着いた後も少し**
   * (CQC_DOWN_SECONDS)。0.35 秒で解けていたので、投げられている最中にスティックを倒すと
   * 宙で寝返り (prone_roll_down) が始まり、投げの型を捨ててその場でうねっていた (本人 2026-10-15)
   */
  private get downLocked(): boolean {
    return this.downElapsed < (this.thrownFall ? CQC_DOWN_SECONDS : DOWN_LOCK)
  }

  private crawlFromDown(): void {
    if (!this.downed_ || this.standing || this.downLocked) return
    // 倒れた所から抜ける動き。起き上がりと同じ列で引く (眠っている間は這い出せない)
    if (!can(this.body, 'standUp')) return
    this.downed_ = false
    const span = this.animator?.proneRollDownDuration ?? 0
    if (span <= 0) {
      this.proneStage = 'prone'
      this.proneShiftLeft = 0
      return
    }
    /*
     * **型が頭と足を入れ替える分を、腰の向きで打ち消す。**
     *
     * 転ぶ型 (sweep) は足から飛ばされて背中で着くので、終わりの姿勢は
     * **頭が後ろ側**。這う型は頭が前なので、そのまま渡すと頭と足が入れ替わる
     * — 寝返りではなく、体がその場でくるりと入れ替わって見える。
     *
     * 打ち消しは**混ざるのと同じ速さ**で回す。型は重みの補間で入れ替わる
     * (LOWER_BLEND_LAMBDA) ので、こちらだけ一息に回すと逆向きに入れ替わる。
     * 揃えれば世界から見た体は動かず、寝返るだけになる。
     *
     */
    this.beginProneRoll(span, PRONE_TURN_BLEND)
    this.animator?.playProneRollDown()
  }

  /**
   * 起き上がる。
   *
   * Space で呼ばれる (toggleCrouch)。**倒れたまま構えている間は呼ばれない** —
   * 撃つか、這うか、起きるかを選ぶのが倒れている間の中身なので、
   * 撃とうとしただけで勝手に起き上がってはいけない。
   */
  standUp(): void {
    if (!this.downed_ || this.standing || this.downLocked) return
    this.downed_ = false
    this.aiming = false
    this.standing = true
    this.animator?.playStand()
    this.standTimer = this.animator?.standDuration ?? 3
  }

  /** いま持っている銃 */
  get equipped(): WeaponId {
    return this.weaponKind
  }

  /**
   * 自分の姿を描くか。
   *
   * スコープを覗いている間は消す。視点が銃の位置に来るので、体があると
   * 内側から自分の頭を見ることになる。他の人の画面からは見えたままなので、
   * 覗いている側だけが自分を見失う (それでよい)。
   */
  setSelfVisible(visible: boolean): void {
    if (this.model) this.model.visible = visible
    if (this.weapon) this.weapon.visible = visible
  }

  /** しゃがみ時に上半身を右へ旋回させる角度 (度、調整用) */
  setCrouchTorsoYaw(degrees: number): void {
    if (this.animator) this.animator.crouchTorsoYaw = (degrees * Math.PI) / 180
  }

  /**
   * 銃が手に付いたか。**姿勢を変えてよいかの合図。**
   *
   * 銃は最初に付いた瞬間の手の向きを基準にして、以後ずっとそれを使う
   * (attachRef)。読み込みは非同期なので、**付く前に姿勢を変えると、その姿勢を
   * 基準にした握りになる。** 本番は立って湧くので必ず立ち姿が基準になるが、
   * 試写のように姿勢を直に立てる側は待たないとずれる。
   */
  get weaponAttached(): boolean {
    return this.weapon !== null
  }

  /**
   * いま流している型と、銃の持ち方の段。**?stats=on に出す。**
   *
   * 0 = 立ち / 1 = しゃがみ / 2 = 伏せ。試写と本番で銃の位置が違ったときに、
   * **どちらの型を使っているか**をその場で突き合わせられる。
   */
  get poseDebug(): string {
    return `${this.animator?.playingKeys ?? '—'} @${this.weaponStance.toFixed(2)}`
  }

  /** 走りの足の回転の底上げ (倍率)。調整用 */
  setRunCadence(rate: number): void {
    if (this.animator) {
      this.animator.runCadence = rate
      this.animator.setMoveSpeed(this.currentSpeed)
    }
  }

  /** 非構え時の上半身の向き補正 (0..1)。調整用 */
  setUpperTwistFix(amount: number): void {
    if (this.animator) this.animator.upperTwistFix = amount
  }

  /** 構えていないときの前傾 (rad、調整用) */
  setRelaxedLean(lean: number): void {
    if (this.animator) this.animator.relaxedLean = lean
  }

  /** 構えたときに上体を起こす量 (rad、調整用)。銃身の上下がこれで動く */
  setAimLevel(stand: number, crouch: number): void {
    if (this.animator) this.animator.aimLevel = { stand, crouch }
  }

  /**
   * 銃口位置 = トレーサーの始点。弾道の判定そのものはカメラ側の照準線で行うので、
   * これは純粋に見た目用。武器モデルを持たせたら右手ボーンのワールド座標に置き換える。
   */
  /** 排莢口のワールド座標。銃が付いていなければ銃口で代用する */
  ejectPort(out: THREE.Vector3): THREE.Vector3 {
    if (this.weapon) return this.weapon.ejectWorld(out)
    return this.muzzle(out)
  }

  muzzle(out: THREE.Vector3): THREE.Vector3 {
    // 武器がある間はその銃口を使う。以下は武器が付く前のフォールバック。
    if (this.weapon) return this.weapon.muzzleWorld(out)

    // yaw = θ のとき、ローカル -Z (前方) は (-sinθ, 0, -cosθ)、+X (右) は (cosθ, 0, -sinθ)
    const sin = Math.sin(this.yaw)
    const cos = Math.cos(this.yaw)
    const base = this.object.position
    return out.set(
      base.x - sin * MUZZLE_FORWARD + cos * MUZZLE_RIGHT,
      base.y + MUZZLE_HEIGHT,
      base.z - cos * MUZZLE_FORWARD - sin * MUZZLE_RIGHT,
    )
  }

  /**
   * @param moveDir XZ 平面のワールド空間移動方向 (長さ 0..1)
   * @param facingYaw 向くべき方向 (rad)。カメラ = 照準の yaw を渡す
   * @param aimPitch 照準の上下 (rad)。上半身を曲げるのに使う
   * @param world 地形への問い合わせ先
   */
  update(
    dt: number,
    moveDir: THREE.Vector3,
    facingYaw: number,
    aimPitch: number,
    world: PlayerWorld,
  ): void {
    this.aimPitch = aimPitch
    this.lastWorld = world
    // 読み直しの続きでぶら下がっていた。地形が届いた所で掴み直す
    if (this.pendingHangYaw !== null) {
      this.regrabHang(this.pendingHangYaw)
      this.pendingHangYaw = null
    }
    this.blob.set(this.isProne ? 'prone' : this.isCrouching ? 'crouch' : 'stand')
    this.blob.lifted = this.onLadder || this.hanging
    this.blob.update(dt)
    this.stepStealthFade(dt)

    // 倒れている間は入力を捨てる。重力と接地だけは回して、体が宙に浮かないようにする。
    if (this.down) moveDir = ZERO_MOVE

    /*
     * 倒れている間と立ち上がりの最中は動けない。
     * 撃つことはできる (上半身は構えに戻っている)。
     *
     * **動こうとしたら這い出す。** 吹き飛ばされて着いた先は伏せているのと
     * 同じ姿勢なので、そこから動けるのは匍匐だけ。起き上がるのは Space で、
     * 伏せから起きるのと同じ指になる (toggleCrouch)。
     *
     * 以前は動いた時点で立ち上がっていた。**倒された代償が、立つまでの
     * 1.5 秒だけ**になっていて、伏せたまま体勢を変える (物陰へ這って逃げる /
     * 這って撃ち返す) という選択がそもそも取れなかった。
     */
    if (this.downed || this.standing) {
      if (this.downed && moveDir.lengthSq() > 1e-6) this.crawlFromDown()
      moveDir = ZERO_MOVE
    }

    // 敬礼が終わるまで動けない。
    //
    // 動いた瞬間に解ける作りだと、手を挙げたことに責任が発生しない。
    // 銃を下ろして棒立ちになる時間があるからこそ、味方と繋がる手続きに
    // 意味が出る。挙げると決めたら、下ろし切るまでは無防備でいる。
    if (this.saluting) moveDir = ZERO_MOVE
    // 眠っている人を叩いている間も動かない (1.6 秒)。叩きながら滑っていくと手が空を切る
    if (this.animator?.patting) moveDir = ZERO_MOVE

    // 箱を落とされた直後も同じ。**驚いている間は入力そのものを捨てる** —
    // 速さを 0 にするだけだと、体は動かないのに向きだけ入力どおりに変わる
    if (this.bumpLeft > 0) moveDir = ZERO_MOVE
    if (this.sleepLeft > 0) moveDir = ZERO_MOVE
    // 猫に釘付けの間も (戻り切るまで)。**寄っている間だけは猫のほうへ歩く** (入力の代わり)
    if (this.trappedStage === 'approach') {
      const dx = this.trapCat.x - this.position.x
      const dz = this.trapCat.z - this.position.z
      const distance = Math.hypot(dx, dz)
      if (distance <= TRAP_REACH || this.trapApproachLeft <= 0) {
        this.beginTrapCrouch()
        moveDir = ZERO_MOVE
      } else {
        // 歩きの倒し具合 (WALK_STICK の少し手前) で渡す。普段の歩きの型・速さ・当たりがそのまま効く
        moveDir = this.trapApproachMove.set((dx / distance) * WALK_STICK * 0.95, 0, (dz / distance) * WALK_STICK * 0.95)
      }
    } else if (this.trappedStage !== 'none') {
      moveDir = ZERO_MOVE
    }
    // 体当たりで怯んでいる間も、撃たれて仰け反っている間も
    if (this.staggerLeft > 0 || this.flinchLeft > 0) moveDir = ZERO_MOVE

    /*
     * 伏せている間は**前へしか這えない。**
     *
     * 這う型が前進の 1 本しかない。横や後ろへ滑る体が前へ進む型をしていると
     * 確実に崩れるので、行けない向きは行けないままにする。向きはマウスで
     * 変えられるので、進む先を選べないわけではない。
     *
     * 前を向いている成分だけを残す。斜め入力でも前へ進むぶんだけ効く。
     */
    // 出入りの最中は入力ごと捨てる。向きだけ変わるのを防ぐ
    if (this.proneShifting) moveDir = ZERO_MOVE
    // 伏せて装填している間は這えない。**替えるか進むかのどちらか**
    if (this.reloadHold && this.proneStage === 'prone') moveDir = ZERO_MOVE
    /*
     * 堪える着地の間も動けない。
     *
     * 転がる型だった頃は焼かれた移動を辿る仕掛けが入力ごと押さえていた
     * (tumbling)。堪える型に差し替えてそこから外したときに、**押さえる側も
     * 一緒に外れて**いた — 膝を突いたまま走り出せる形になっていた。
     */
    if (this.hardLandTimer > 0) moveDir = ZERO_MOVE
    // 膝を曲げる軽い着地の間も (本人 2026-10-21「このモーション中は移動できないように」)
    if (this.landingTimer > 0) moveDir = ZERO_MOVE
    // 手を離した / 跳び降りた落下は舵を切れない。着地したら普段へ
    if (this.steerlessFall) {
      if (this.mover.onGround || this.onLadder || this.inWater) {
        this.steerlessFall = false
        // 跳び越えの姿のまま落ちていたら、着いた所で普段へ
        this.animator?.releaseVaultFall()
      } else moveDir = ZERO_MOVE
    }
    // 傾いている間は動けない。傾きながらの移動は作らない
    if (this.lean !== 0) moveDir = ZERO_MOVE


    // 銃の重さはどの姿勢でも効く。担いでいる物が軽くなるわけではないので。
    //
    // 構えている間だけは重さを見ない。あちらは狙いを保つために遅くしている
    // (aimSpeedScale) ので、重さと二重に掛けると狙撃銃が止まってしまう。
    //
    // **FAST MOVE は重さと同じ場所に掛ける。** 足すのではなく掛けるので、
    // 重い銃の不利は割合として残る — 狙撃銃を提げた Lv3 が、拳銃の素の人に
    // 追いつくことはない (domain/player/skill.ts)。構えている間に効かないのも
    // 重さと同じ理由で、そこは狙いを保つための遅さだから。
    const carrying = carrySpeedScale(weaponOf(this.weaponKind)) * runnerScale(this.skills)
    let targetSpeed = this.crouching
      ? this.moveSpeed * CROUCH_SPEED_SCALE * carrying
      : this.moveSpeed * (this.aiming ? this.aimSpeedScale : carrying)
    // ダンボールを被っている間は **CBOX MOVE だけで決まる。** 持っていた銃の重さも
    // FAST MOVE も効かない — 被れば誰でも同じ速さで、速くするのは箱のスキルだけ
    // (2026-10-09 本人)
    if (this.boxed) {
      targetSpeed = this.moveSpeed * BOX_SPEED_SCALE * boxMoveScale(this.skills)
    }
    // 伏せは一番遅い。**担いでいる物は効かない** — 腕で這うので、
    // 背中の銃の重さが進みに出る形になっていない
    if (this.proneStage === 'prone') targetSpeed = this.moveSpeed * PRONE_SPEED_SCALE
    /*
     * **歩き。** スティックが浅い間は、倒し具合に比例して歩きの速さまで。
     *
     * 進む速さは「向き (長さ = 倒し具合) × この速さ」なので、ここを
     * 歩きの上限 ÷ WALK_STICK にすると、WALK_STICK まで倒して上限、浅いほど遅い。
     * 走りの速さのままだと、半分倒しで 1.5 m/s の早足になって歩きに見えない
     */
    if (this.walking(moveDir)) {
      const top = this.crouching ? CROUCH_WALK_TOP_SPEED : WALK_TOP_SPEED
      targetSpeed = Math.min(targetSpeed, top / WALK_STICK)
    }
    // 出入りの最中は動けない。倒れる / 起き上がるのと同じ
    if (this.proneShifting) targetSpeed = 0
    /*
     * **刺している間はどの姿勢でも動けない。**
     *
     * 立ち・しゃがみの速さに掛けていたが、伏せと箱はその後で速さを置き直す
     * ので、**伏せて刺しながら這えた**。姿勢ごとの速さを決め切った後に止める
     */
    if (this.stabbing) targetSpeed *= STAB_SPEED_SCALE
    if (this.down) targetSpeed = 0
    // 箱を落とされた直後は動けない。**慣性も残さない** — 滑りながら驚くと、
    // 見つかったことが代償に見えない
    if (this.bumpLeft > 0) {
      targetSpeed = 0
      this.currentSpeed = 0
    }
    // 眠っている間・猫に釘付けの間は動かない。**慣性も残さない**
    if (this.sleepLeft > 0 || (this.trappedStage !== 'none' && this.trappedStage !== 'approach')) {
      targetSpeed = 0
      this.currentSpeed = 0
    }
    this.currentSpeed = damp(this.currentSpeed, targetSpeed, SPEED_LAMBDA, dt)

    /*
     * 全身で転がっている間はクリップに焼かれた移動をそのまま辿る。入力は
     * 受け付けない。速度に直して渡すのは、移動のドメインルールを 1 本に通すため。
     * 位置へ直接足すと押し戻しも接地も素通りする。
     *
     * **受け身も同じ道を通す。** 以前は回避ローリングだけで、受け身は焼かれた
     * 移動を誰も読まないまま腰だけ 179 度振れていた — その場でくるりと回る絵。
     * 落ちた勢いは前へ流れて消える、というのが受け身の意味なので、
     * 動かないと「なぜ転がったのか」が絵から抜ける。
     */
    let overrideX: number | undefined
    let overrideZ: number | undefined

    /*
     * 爆風で飛んでいる間。**転がりより先に見る。**
     *
     * 吹き飛ばされたら転がりも受け身も始まらない (倒れているので)。ぶつかれば
     * 止まる — 速度として渡しているので、押し戻しも接地も効く。
     */
    if (this.knockLeft > 0) {
      this.knockLeft = Math.max(0, this.knockLeft - dt)
      // 速さの式はドメインルール。**的も同じ式で滑る** (server/match.ts) ので、
      // ここで別に持つと同じ爆風で飛ぶ距離が変わる
      const speed = knockSpeed(this.knockLeft, this.knockTime)
      overrideX = this.knockX * speed
      overrideZ = this.knockZ * speed
    }

    /*
     * 転がっている間だけ、焼かれた移動を辿る。**着地は動かない**
     *
     * 伏せたまま横へ転がる型も同じ道を通す。**辿らないとその場で回って
     * 終わる** — 転がった意味が絵から抜ける。
     */
    const proneRolling = this.proneStage === 'prone_roll_down'
    // 転がりからの飛び込み。伏せに入る型の間、前へ滑る (setProne の diveReach)
    if (overrideX === undefined && this.proneStage === 'prone_down' && this.proneDiveSpeed > 0) {
      overrideX = -Math.sin(this.yaw) * this.proneDiveSpeed
      overrideZ = -Math.cos(this.yaw) * this.proneDiveSpeed
    }
    // CQC で投げられて倒れている間も、型に焼かれた移動 (後ろへ 0.7m) を辿る
    const thrownSliding = this.downed_ && this.thrownFall
    const stepping = this.stepLeft > 0
    const tumbling = overrideX === undefined && (this.rolling || proneRolling || thrownSliding || stepping)
    // 空振りの後の棒立ち。動けない
    if (overrideX === undefined && this.cqcRecoverLeft > 0) {
      overrideX = 0
      overrideZ = 0
    }
    if (tumbling) {
      overrideX = 0
      overrideZ = 0
      if (dt > 0 && this.animator?.consumeRootMotion(this.scratchVelocity)) {
        // モデル空間 (正面 +Z) の移動をワールドへ写す。
        // モデルは 180° 回してあるので yaw + π の回転になる。
        const yaw = thrownSliding
          ? this.thrownYaw
          : stepping
            ? this.stepYaw
          : proneRolling
            ? this.yaw
            : this.rolling
              ? this.rollYaw
              : this.hardLandYaw
        const sin = Math.sin(yaw)
        const cos = Math.cos(yaw)
        const dx = this.scratchVelocity.x
        const dz = this.scratchVelocity.z
        overrideX = (-dx * cos - dz * sin) / dt
        overrideZ = (dx * sin - dz * cos) / dt
      }
    }

    /*
     * --- 水に入った ---
     *
     * **沈む速さは落とさない。** 一気に沈めば海底に着くのは 1 秒ほどで、
     * カメラは水面で止まるので (Game の follow.minY) その間だけ見えなくなる。
     * ゆっくり沈めた版は、**水の中を 9 秒かけて横へ 41m 滑って**いった。
     *
     * 横向きの勢いだけは殺す。空中では踏み切った時点の速さで進み続けるので
     * (sim/space/movement.ts の airX)、そのままだと水に入って真横へ飛ぶ。
     * 手榴弾と同じ倍率を使う (WATER_DRAG)。
     */
    if (this.water && this.position.y < this.water.y) {
      if (!this.inWater) {
        this.inWater = true
        // 落ちた速さがそのまましぶきの大きさになる。呼ぶ側が 1 回だけ拾う
        this.splashSpeed = Math.max(0, -this.velocityY)
      }
      this.mover.airX *= WATER_DRAG
      this.mover.airZ *= WATER_DRAG
    } else if (this.water && this.position.y > this.water.y) {
      this.inWater = false
    }

    /*
     * 梯子。**掴んでいる間は地形の当たりから外れる。**
     *
     * 押している量から上下の速さを決めて (steerClimb)、その通りに動かす
     * (climbMovement)。梯子は登れるように作られた道なので、脇の手すりや
     * 弾除けの板と体の筒が噛むかどうかを毎フレーム相談させると登れない。
     */
    if (this.onLadder) moveDir = this.steerClimb(dt)

    // 縁から出たかを見るために、動かす前の足元を控える
    const groundedBefore = this.mover.onGround
    this.hangProbe.copy(this.position)

    const moved = this.onLadder
      ? this.climbMovement(dt)
      : this.hanging
        ? this.hangMovement()
        : stepMovement(
          this.mover,
          {
            dirX: moveDir.x,
            dirZ: moveDir.z,
            // **蹴った瞬間だけ前へ出る。** 均せば今までと同じ速さ (crawlSurge)。
            // currentSpeed のほうは動かさない — あれは型の再生速度も決めているので、
            // 揺らすと足の運びまで速くなったり遅くなったりする
            speed: this.currentSpeed * this.crawlSurge(),
            overrideX,
            overrideZ,
            // 跳び越えの間は足元を枠のすぐ上に置いて当たる (上下は動かさない)
            stepOver: this.vaulting ? Math.max(STEP_UP, this.vaultSillRise - STEP_UP + VAULT_BODY_LIFT) : 0,
          },
          world,
          {
            radius: PLAYER_RADIUS,
            // 姿勢で変わる。しゃがめば低い開口をくぐれる (窓の鴨居)。跳んでいる間は球 1 つ。
            // 転がっている間は頭が下がるので、しゃがみと同じ高さ (しゃがまないと通れない所を転がって抜ける)
            height: this.vaulting
              ? Math.max(STEP_UP, this.vaultSillRise - STEP_UP + VAULT_BODY_LIFT) + VAULT_BODY_HEIGHT
              : this.rolling
                ? COLLISION_HEIGHT.crouch
                : COLLISION_HEIGHT[this.stance],
            gravity: this.gravity,
            fallGravityScale: this.fallGravityScale,
            airControl: AIR_CONTROL,
          },
          dt,
        )
    // 被った箱を壁にめり込ませない (体の円より箱が大きい。box.ts の keepBoxOutOfWalls)
    if (this.boxed && !this.onLadder && !this.hanging) keepBoxOutOfWalls(this.position, this.yaw, world)

    /*
     * 一段上へ乗る跳び越え。**位置を型の上がり方に沿って持ち上げる。**
     *
     * 跳んでいる間は上下を止めてある (stepOver) ので、ここで床から乗る先まで
     * 型の足の上がり方 (vaultRise) の通りに上げる。型が終わった時点で乗る先の
     * 高さに居るので、普段の接地に戻っても跳ねない。
     */
    if (this.vaultingUp && this.animator) {
      this.position.y = this.vaultFromY + (this.vaultToY - this.vaultFromY) * this.animator.vaultRise()
      /*
       * **しゃがみから乗ったら、型の終わり (立ち上がる所) は流さない。**
       *
       * 乗る型 (RunningJumpUp) は最後の 3 割で膝を伸ばして立ち上がる。しゃがみから
       * 跳んだ場合は型が終わった瞬間にしゃがみへ戻すので、立ち上がり切ってから
       * しゃがみへ瞬間移動して見えた。体が乗り切った所 (腰の上がりが 9 割) で型を
       * 切り、膝を曲げた姿のまましゃがみの型へ混ぜる。残りの上がりはここで足す
       */
      if (this.rollFromCrouch && this.animator.oneShotPhase('vault_up') >= VAULT_UP_CROUCH_CUT) {
        this.position.y = this.vaultToY
        this.animator.endVault()
      }
    }

    /*
     * **跳び越えた先に床が無ければ、そこで落ちる。**
     *
     * 跳んでいる間は上下を止めてある (stepOver) ので、そのままだと型が終わるまで
     * 空中を歩いてから落ちる — 見えない足場を踏んで見えた。枠を過ぎて真下が
     * 抜けたら型を切り、跳んだ勢いのまま落下へ渡す。
     */
    let fellFromVault = false
    // 型の前半は切らない。枠に手を掛けて体を回す所まで流してから落ちる
    if (this.vaulting && !this.vaultingUp && (this.animator?.oneShotPhase('vault') ?? 0) >= VAULT_FALL_PHASE) {
      const below = world.groundHeight(this.position, PLAYER_RADIUS, this.position.y)
      if (this.position.y - below > VAULT_FALL_DROP) {
        fellFromVault = true
        // 跳び降りも舵は切れない。着地までスティックを効かせない
        this.steerlessFall = true
        // 型は切らずに最後まで流し、その姿のまま落ちる (着地で畳む)
        this.animator?.holdVaultFall()
        this.mover.onGround = false
        this.velocityY = 0
        // 跳んだ向きの勢いは枠から離れるぶんだけ持ち越す (VAULT_FALL_CARRY)。遠くへ飛んでいかない
        const carry = Math.min(moved.actualSpeed, VAULT_FALL_CARRY)
        this.mover.airX = -Math.sin(this.rollYaw) * carry
        this.mover.airZ = -Math.cos(this.rollYaw) * carry
      }
    }

    /*
     * **伏せている体は頭と足のぶんだけ長い。** 当たりは中心の筒 1 本なので、
     * そのままだと頭が壁や縁の外へ出る (縁で伏せると頭が空中に出て、審判の頭は
     * 板の上に残る — 撃たれもしないし撃てもしない、見た目と判定の食い違い)。
     *
     * 頭 (前 0.65m) と足 (後ろ 0.95m、視線を遮る箱と同じ寸法) にも小さい筒を
     * 置いて壁から押し戻し、どちらかが縁の外に出たら縁で止まって起き上がる
     * (戻る先はしゃがみ)。段差 (PRONE_EDGE_DROP 未満) はそのまま這い降りる。
     */
    if (this.proneStage === 'prone' && !this.onLadder && !this.inWater && !this.down && !this.hanging) {
      const fx = -Math.sin(this.yaw)
      const fz = -Math.cos(this.yaw)
      const end = this.vaultProbe
      let overEdge = false
      for (const reach of [BODY_BOX.prone.front, -BODY_BOX.prone.back]) {
        end.set(this.position.x + fx * reach, this.position.y, this.position.z + fz * reach)
        const bx = end.x
        const bz = end.z
        world.resolveHorizontal(end, PRONE_END_RADIUS, this.position.y, PRONE_END_HEIGHT)
        this.position.x += end.x - bx
        this.position.z += end.z - bz
        if (this.position.y - world.groundHeight(end, PRONE_END_RADIUS, this.position.y) >= PRONE_EDGE_DROP) overEdge = true
      }
      if (overEdge && groundedBefore) {
        // 出る前の足元へ戻して、起き上がる
        this.position.copy(this.hangProbe)
        this.mover.onGround = true
        this.velocityY = 0
        this.riseFromProne()
      }
    }

    /*
     * **歩いて縁から出た。** 下が深ければ落ちずに手を掛ける。
     *
     * 転がり・跳び越え・梯子・水・伏せ・倒れは対象外。段を下りるのは深さで
     * 弾かれる (HANG_MIN_DROP)。縁の点は出る直前の足元 (hangProbe)。
     */
    if (
      groundedBefore &&
      !this.mover.onGround &&
      // 足が縁を離れる直前の姿勢で聞く (表の縁に掴まるは 立ち / しゃがみ。離れた後の体はもう「空中」)
      can({ ...this.body, onGround: true }, 'hang') &&
      // 窓から跳び降りたのは跳び降り。縁に掴まらない
      !fellFromVault &&
      moveDir.lengthSq() > 1e-6
    ) {
      const below = world.groundHeight(this.position, PLAYER_RADIUS, this.position.y)
      // 縁に梯子の上端があれば、ぶら下がらずに梯子を上から掴む
      if (this.position.y - below >= HANG_MIN_DROP && !this.grabLadderFromTop(this.hangProbe, moveDir)) {
        this.beginHang(this.hangProbe, moveDir)
      }
    }

    /*
     * **段を上り下りしているか。落下の型より先に決める。**
     *
     * 走って階段を下りると 1 段飛ばしになり、着地の速さは 4.1 m/s に届く。
     * 速さだけで見ると 1 段ごとに「落ちてきた」と読まれて着地の型が挟まり、
     * 階段が下りられない床のように見えていた。**先にここで段だと分かれば**、
     * 下の落下の型は出さなくていい。
     */
    this.airborneFor = this.grounded ? 0 : this.airborneFor + dt
    if (this.stairFor > 0) this.stairFor -= dt

    /*
     * 着地の型は**接地した瞬間** (moved.landed) にだけ始める。空中では始めない。
     * 削られる速さ (FALL_SAFE_SPEED) なら受け身 (hard_land)、2m 以上 (LANDING_MIN_SPEED)
     * なら膝を曲げる軽い着地 (jump_down)、それ未満 (段・箱・肩の高さ) は何も流さない。
     * 階段は坂の板なので着地にならず、段や箱からは足元の位置が動くだけ
     */
    if (moved.landed && moved.impactSpeed >= LANDING_MIN_SPEED) {
      if (fallDamage(moved.impactSpeed) > 0) {
        this.hardLandTimer = HARD_LAND_TIME
        // 流れる向きは着いた瞬間に固定する。転がりながら舵は切れない
        this.hardLandYaw = this.yaw
        this.animator?.playHardLand()
      } else {
        this.landingTimer = LANDING_TIME
        // 走ってきた勢いで滑らない。受け止めている間は止まる
        this.currentSpeed = 0
        this.animator?.playLanding(LANDING_RATE)
      }
    }
    // 落ちた速さを外へ渡す。**量はここで決めない** — 体力を持っているのは
    // サーバーなので、速さを申告して同じ式 (damage.ts) を向こうで通してもらう
    this.landedSpeed = moved.landed ? moved.impactSpeed : 0
    if (this.hardLandTimer > 0) this.hardLandTimer -= dt
    if (this.landingTimer > 0) this.landingTimer -= dt
    if (this.bumpLeft > 0) this.bumpLeft -= dt
    if (this.sleepLeft > 0) this.sleepLeft -= dt
    if (this.staggerLeft > 0) this.staggerLeft -= dt
    // しゃがみ込み終えたら、猫を撫で続ける (TreatCat)
    if (this.trappedStage === 'approach') this.trapApproachLeft -= dt
    if (this.trappedStage === 'in') {
      this.trappedElapsed += dt
      // 型の終わり (手を前へ伸ばす) までは流さず、しゃがみ込み終えた所で移る
      if (this.trappedElapsed >= TRAPPED_CROUCH_SECONDS) {
        this.trappedStage = 'hold'
        this.animator?.playTrappedHold()
      }
    }
    if (this.trappedStage === 'out') {
      this.trappedOutLeft -= dt
      if (this.trappedOutLeft <= 0) this.trappedStage = 'none'
    }
    /*
     * 繋ぎが終わったら次の段へ。
     *
     *   prone_down       伏せに入る      → うつ伏せ
     *   prone_roll_down  仰向けから転がる → うつ伏せ
     *   prone_rise       伏せから起きる  → しゃがみ
     */
    if (this.proneShiftLeft > 0) {
      this.proneShiftLeft -= dt
      if (this.proneShiftLeft <= 0) {
        const toProne =
          this.proneStage === 'prone_down' || this.proneStage === 'prone_roll_down'
        this.proneStage = toProne ? 'prone' : 'none'
        this.proneDiveSpeed = 0
        if (this.proneStage === 'none') this.crouching = true
      }
    }
    // 回している最中。**回り切ったら手を離す** (以後は普通の向きの決め方へ戻る)
    if (this.proneTurnOver > 0) {
      this.proneTurnLeft -= dt
      if (this.proneTurnLeft <= 0) {
        this.proneTurnLeft = 0
        this.yaw = this.proneTurnFrom + Math.PI
        this.proneTurnOver = 0
      }
    }
    /*
     * 最後に地面へ触れていた高さ。**判定を通したあとで控える。**
     *
     * 坂を下りる間はほぼ毎フレーム宙に浮いているので、「浮いた瞬間」を捕まえ
     * ようとすると更新の機会が来ない (最初に離れた高さのまま固まり、坂を下りた
     * 総量が落差として出る)。着地したフレームも含めて、触れていたら控える。
     */
    this.actualSpeed = moved.actualSpeed

    // 倒れている間の時計。起き上がるのは操作されたときだけ (standUp)
    if (this.downed_) this.downElapsed += dt
    // CQC の型が終わった。**空振りなら棒立ちの隙へ** (CQC_MISS_RECOVERY)
    if (this.cqcRecoverLeft > 0) this.cqcRecoverLeft = Math.max(0, this.cqcRecoverLeft - dt)
    if (this.stepLeft > 0) this.stepLeft = Math.max(0, this.stepLeft - dt)
    if (this.flinchLeft > 0) this.flinchLeft = Math.max(0, this.flinchLeft - dt)
    if (this.cqcStarted && !(this.animator?.cqcBusy ?? false)) {
      if (this.cqcStarted === 'cqc_miss') this.cqcRecoverLeft = CQC_MISS_RECOVERY
      this.cqcStarted = null
    }
    if (this.standing) {
      this.standTimer -= dt
      if (this.standTimer <= 0) this.standing = false
    }

    // 集中の時計。条件を外れた瞬間に 0 へ戻す
    this.concentrateTime = this.isConcentrating ? this.concentrateTime + dt : 0

    // 構えている間は照準方向を向く (撃つ向きと見た目を一致させる)。
    // 構えていなければ進行方向を向く。横歩き・後退のモーションは構え時にだけ出る。
    let targetYaw = facingYaw
    if (this.down) {
      // 倒れた向きのまま。カメラを回しても死体は回らない。
      targetYaw = this.yaw
    } else if (this.onLadder) {
      /*
       * 梯子を向いたまま。**カメラを回しても体は回らない。**
       *
       * ここを通していなかったので、掴んだ瞬間に付けた向きが次のフレームで
       * カメラの向きへ引き戻され、横を向いたまま登っていた。
       */
      targetYaw = this.climbYaw
    } else if (this.rolling) {
      targetYaw = this.rollYaw
    } else if (this.cqcRecoverLeft > 0) {
      // 空振りの後の棒立ち。向きも変えられない
      targetYaw = this.yaw
    } else if (this.stepLeft > 0) {
      /*
       * 一歩下がっている間は**前を向いたまま。** 銃を下ろすので構えの向きは追わないが、
       * 進行方向 (後ろ) へ向き直ると振り返って歩く形になる (本人 2026-10-30「体の向きはまえむきながらstepしてよ」)
       */
      targetYaw = this.stepYaw
    } else if (!this.aiming && !this.throwing) {
      // yaw = θ のときローカル -Z が (-sinθ, 0, -cosθ) を向くので、その逆算
      targetYaw =
        moveDir.lengthSq() > 1e-6 ? Math.atan2(-moveDir.x, -moveDir.z) : this.yaw
    }
    /*
     * 寝返っている間は**追わずに置く。**
     *
     * 追従 (dampAngle) に任せると、短い打ち消し (PRONE_TURN_BLEND) では
     * 回り切らずに残る。型と噛み合わせる回転なので、遅れがそのままずれになる。
     */
    if (this.proneTurnOver > 0) {
      const done = 1 - this.proneTurnLeft / this.proneTurnOver
      this.yaw = this.proneTurnFrom + Math.PI * done
    } else {
      this.yaw = dampAngle(this.yaw, targetYaw, TURN_LAMBDA, dt)
    }
    /*
     * **位置が数でなくなったら、直前の位置へ戻す。**
     *
     * どこかの計算 (跳び越え・ぶら下がり・伏せの当たり・段差の押し戻し) で NaN が
     * 出ると、カメラも NaN になって画面が真っ暗になり、サーバーは「数でない座標」で
     * 却下し続ける。戻すと同時に、そのときの状態をコンソールへ出して原因を追える
     * ようにする。
     */
    if (!Number.isFinite(this.position.x) || !Number.isFinite(this.position.y) || !Number.isFinite(this.position.z)) {
      console.error('[Soldier] 位置が数でない。直前へ戻す', {
        vaulting: this.vaulting,
        vaultingUp: this.vaultingUp,
        hangStage: this.hangStage,
        proneStage: this.proneStage,
        onLadder: this.onLadder,
        rolling: this.rolling,
        yaw: this.yaw,
        rollYaw: this.rollYaw,
        moveDir: [moveDir.x, moveDir.z],
        from: [this.hangProbe.x, this.hangProbe.y, this.hangProbe.z],
      })
      this.position.copy(this.hangProbe)
      this.velocityY = 0
      this.mover.airX = 0
      this.mover.airZ = 0
      if (this.hangStage !== 'none') {
        this.hangStage = 'none'
        this.animator?.endHang()
      }
      if (this.vaulting) this.animator?.endVault()
      if (!Number.isFinite(this.yaw)) this.yaw = 0
      if (!Number.isFinite(this.rollYaw)) this.rollYaw = this.yaw
    }
    this.object.rotation.y = this.yaw
    this.updateColliderView()

    if (this.animator) {
      // 足が滑らないよう、その瞬間の速度に再生速度を合わせ続ける。
      // **実際の速さは 速さ × スティックの倒し具合。** 浅く倒すと遅く進むのに
      // 足だけ全力の拍で回っていた (止まっている間は前の値のまま)
      const stick = Math.min(1, Math.hypot(moveDir.x, moveDir.z))
      const animationSpeed = stick > 1e-3 ? this.currentSpeed * stick : this.appliedAnimationSpeed
      if (Math.abs(animationSpeed - this.appliedAnimationSpeed) > 0.01) {
        this.animator.setMoveSpeed(animationSpeed)
        this.appliedAnimationSpeed = animationSpeed
      }
      // 降りて掴む型は、画面の中では登り切りの逆 (状態は climb_top のまま)。外へは climb_mount と伝える
      const resolved = this.resolveLocomotion(moveDir)
      this.animator.setLocomotion(resolved === 'climb_mount' ? 'climb_top' : resolved)
      // 構えていないときに体が照準の上下へ傾くと、ただ歩いているのに前後に折れて見える
      /*
       * 上体を照準の上下へ傾けるのは**立っている体の話**。
       *
       * 腹這いだと背骨の回転面が横倒しなので、同じ角度を当てると体を起こす
       * 向きに効く。伏せている間は 0 のままにする (伏せ撃ちの型が入るまでは
       * 上半身も這う型なので、傾ける先の姿勢がそもそも無い)。
       */
      const upright = this.aiming && this.proneStage === 'none'
      this.animator.setAimPitch(upright ? aimPitch : 0)
      // 首はカメラの向きへ。構え中・全身の型の間・伏せ・倒れは 0 (体が向く、または向けない)
      this.animator.setLookYaw(!this.aiming && this.animator.upperFree && this.proneStage === 'none' && !this.down ? this.lookYaw : 0)
      this.animator.setAiming(this.aiming)
      // 手にある銃の上体の起こし (weapon.ts の aimLift)
      const lift = isGun(this.held) ? WEAPON_CONFIGS[this.held].aimLift : undefined
      this.animator.gunLift.stand = THREE.MathUtils.degToRad(lift?.stand ?? 0)
      this.animator.gunLift.crouch = THREE.MathUtils.degToRad(lift?.crouch ?? 0)
      // 前のコマで曲げた左腕を戻してから型を当てる (armIk.ts の restore)
      this.leftArm.restore()
      this.rightArm.restore()
      this.gripRight.restore()
      this.gripLeft.restore()
      this.spineAim.restore()
      this.animator.update(dt)
      // 倒れる型の下がりを模型で出す (壁の手前まで)
      if (this.model) this.deathSlide.update(this.animator, this.object, this.model)

      this.object.updateMatrixWorld(true)
      // 梯子を登り切る間は手を掴んだ所に留める (型の手は手すりの上を滑る)
      if (this.model) {
        const frame = this.climbTopLeft > 0 ? this.animator.oneShotPhase('climb_top') * 120 + 1 : 0
        this.gripRight.apply(this.model, climbGripWeight('Right', frame))
        this.gripLeft.apply(this.model, climbGripWeight('Left', frame))
      }

      /*
       * **置き終わったらしゃがみで復帰する。** 置く型 (2026-10-05 の本人作) は
       * しゃがんだ姿勢で終わる。立っていた人をそのまま立ちの姿勢へ戻すと、
       * 型が終わった瞬間に立ち上がる動きが足される — 置いた直後に頭が出るのは
       * 置く側の意図と逆 (縁のぶら下がりから登り切った時と同じ扱い)。
       * 立ちたければ Space。構えをやめただけ (置かずに戻った) 時は変えない
       */
      const setting = this.animator.setupLocomotion
      // 置く型が終わった (null) か、そのまま次の構えへ入った (windup) か、どちらでもしゃがみに
      if (this.wasPlacing && setting !== 'claymore_place' && this.proneStage === 'none' && !this.down) {
        this.crouching = true
        this.sincePlaced = 0
      }
      this.wasPlacing = setting === 'claymore_place'
      this.sincePlaced += dt

      const head = this.animator.headHeight()
      if (head !== null) {
        this.currentViewHeight = head + VIEW_CLEARANCE
        // 中の人が伸びたぶんだけ箱が浮く。歩けば隙間から足が見える。
        this.boxLift = advanceBoxLift(this.boxLift, this.boxed ? boxLift(head) : 0, dt)
        this.boxMotion.advance(this.object.position, this.yaw, dt, this.boxed)
        if (this.box) placeBox(this.box, this.boxLift, this.boxMotion)
      }

      /*
       * しゃがみから転がったら、しゃがみへ戻す。**転がっている間だけ立つ。**
       *
       * ロックが解けた時点で戻すので、立ち上がる動きがそのまま「しゃがみへ
       * 収まる」動きになる。転がっている間はしゃがみを押せない (toggleCrouch)
       * ので、本人の操作と競合しない。
       */
      if (this.rollFromCrouch && !this.rolling && !this.down) {
        this.rollFromCrouch = false
        this.crouching = true
      }
      // 転がり終わった所に立てる高さが無ければ、しゃがんだまま (低い開口を転がって抜けた時)
      if (this.rolledLastFrame && !this.rolling && !this.crouching && this.headroom() < COLLISION_HEIGHT.stand) {
        this.crouching = true
      }
      this.rolledLastFrame = this.rolling

      // 銃の持ち方を姿勢に合わせる。切り替わりで跳ねないよう補間して追う
      const before = this.weaponStance
      /*
       * 銃の持ち方を姿勢に合わせる。**0 = 立ち / 1 = しゃがみ / 2 = 伏せ。**
       *
       * 伏せは長らくしゃがみの値をそのまま使っていた。腹這いでは肘の付き方も
       * 上半身の向きも違うので、しゃがみの握りだと銃が体に埋まる。
       */
      const target = this.proneStage === 'none' ? (this.crouching ? 1 : 0) : 2
      this.weaponStance = damp(this.weaponStance, target, WEAPON_STANCE_LAMBDA, dt)
      this.weapon?.applyStance(this.weaponStance)
      /*
       * 伏せてボルトを引く間は、銃を**左手へ預ける**。
       *
       * 銃は右手に付いている (attachTo) が、伏せのボルトの型は**右手でボルトを
       * 引く**。付けたままだと引く動きがそのまま銃の動きになって、銃ごと
       * 後ろへ滑る。実際に支えているのは左手なので、そちらへ渡す。
       *
       * 握りの数字は取り直さない。預けた瞬間の持ち方がそのまま移る。
       */
      const lend = this.proneStage === 'prone' && this.animator.bolting
      this.weapon?.holdWith(lend ? this.leftHandBone : null)
      /*
       * 構えている間だけ、銃を握りを支点に回して銃口を照準へ揃える (weapon.ts の
       * aimTrim)。回した分、左手を付いていかせる (armIk.ts)
       */
      // 弾を込める・遊底を引く間は止める (CharacterAnimator.handlingGun)
      const handling = this.animator?.handlingGun ?? false
      this.aimTrimWeight = damp(this.aimTrimWeight, this.aiming && !handling && this.proneStage === 'none' ? 1 : 0, WEAPON_STANCE_LAMBDA, dt)
      this.weapon?.setAimWeight(this.aimTrimWeight)
      // 構えの置き場所は伏せでも寄せる。提げている間は左手を銃ごとの持ち方の所へ (CharacterAnimator.carrying)
      this.aimHoldWeight = damp(this.aimHoldWeight, this.aiming ? 1 : 0, WEAPON_STANCE_LAMBDA, dt)
      this.weapon?.setAimHoldWeight(this.aimHoldWeight)
      this.carryWeight = damp(this.carryWeight, this.animator?.carrying && this.proneStage === 'none' ? 1 : 0, WEAPON_STANCE_LAMBDA, dt)
      this.weapon?.setCarryWeight(this.carryWeight)
      if (this.model && this.weapon) {
        // 銃身の上下を照準へ。**背骨で曲げる** (腕や銃を動かす補正より先)
        // 解いた後は測り直さずに薄める (armIk.ts の fade)
        if (this.proneStage === 'none' && isGun(this.held)) {
          if (this.aiming && !handling) this.spineAim.apply(this.model, this.weapon.object, this.yaw, this.aimPitch, this.aimTrimWeight)
          else this.spineAim.fade(this.aimTrimWeight)
        }
        // 右手を先にずらす (rightShift)。銃が一緒に動くので、左手はその後で運ぶ
        const shift = isGun(this.held) ? WEAPON_CONFIGS[this.held].rightShift : undefined
        this.rightArm.moved.set(0, 0, 0)
        if (shift) {
          const crouch = Math.min(1, this.weaponStance)
          this.rightShiftNow.lerpVectors(shift.stand, shift.crouch, crouch).multiplyScalar(this.aimTrimWeight)
          this.rightArm.apply(this.model, this.object, this.rightShiftNow)
        }
        this.weapon.object.updateWorldMatrix(true, false)
        // 拳銃は銃身を照準へ直に向ける (alignBarrel)。体の正面と照準の上下
        const pitch = this.proneStage === 'none' ? this.aimPitch : 0
        this.aimDir.set(-Math.sin(this.yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(this.yaw) * Math.cos(pitch))
        this.weapon.alignTo(this.aimDir, this.aimTrimWeight)
        // 左手を銃へ付いていかせるのは**銃を持っている時だけ** (両手で支える物)。ナイフでも働いていて、
        // ナイフを照準へ回した分だけ左手が引っ張られていた (2026-10-30 本人「knife 構えてる時に左手って
        // IK してる？してない方がいい」)。ナイフの左手は型のまま
        if (isGun(this.held)) this.leftArm.apply(this.model, this.weapon, this.rightArm.moved)
      }
      // 姿勢がどれだけ速く変わっているか。散布に効かせる
      this.stanceRateValue = dt > 0 ? Math.abs(this.weaponStance - before) / dt : 0

      // 箱は被せるだけで、キャラは消さない。しゃがんだ体の上に箱が乗っている、
      // という見たままの状態にしておく。判定もその姿勢のボーンで取られるので、
      // 見えているものと当たるものが食い違わない。
      if (this.box) this.box.visible = this.boxed

      // 手に何を出すかは held が決める。
      //
      // 銃を隠す場面:
      //   銃以外を手にしている … 持ち替えたので背中・腰に納まっている
      //   手が空いている型     … 敬礼・転がり・受け身など。**指定が無ければ
      //                          隠す** (domain の emptyHanded)。素材の多くは
      //                          何も持っていない人の動きなので、銃を出すと
      //                          握っていない手の傍に浮く
      //   拳銃を構えていない   … ホルスターに納まっている扱い。副武器なので
      //                          持っていること自体を見せなくてよく、相手からも
      //                          「今どちらを持っているか」が読みにくくなる。
      //                          ただしリロード中は抜いている (納めたまま弾倉は
      //                          替えられないし、見えない銃をリロードして見える)
      // **姿勢に聞く。** 敬礼だけを名指ししていたので、転がりも受け身も
      // 銃が浮いていた。型が増えるたびにここへ足すことにもなる
      const barehanded = this.animator.barehanded
      // **表に聞く。** id を並べると、銃が増えたときにここだけ古くなる
      const gun = isGun(this.held)
      /*
       * **片手の銃も手に持ったまま見せる** (2026-10-17 本人)。以前は腰に納めて、構えるか手を
       * 掛けている間だけ抜いていたが、STEALTH で体が消えると拳銃を選んでいる間は何も見えなく
       * なった (武器は見える、が成り立たない)。以下は納めていた頃の註釈:
       *
       * 片手の銃は腰に納めておく。**構えるか、手を掛けている間だけ抜く。**
       *
       * 銃ごとの id で書いていた頃 ('m9' 決め打ち)、拳銃が 2 挺になった時点で
       * **M1911 だけ抜きっぱなし**になった。片手かどうかは持ち物の表が
       * 知っている (domain/item/held.ts) ので、そちらに聞く。
       *
       * 遊底を操作している間も抜く。**麻酔銃に遊底を足した途端**、納めたまま
       * 見えない銃を操作する絵になった — リロードと同じ理屈で、手が銃に
       * 掛かっている間は見えていないとおかしい。
       */
      const holstered =
        !gun ||
        barehanded ||
        // ダンボールの中では出さない。**自分の画面だけ出ていて**、箱から銃がはみ出して
        // 見えた (本人 2026-10-16)。相手の画面 (remoteSoldier.ts) は元から箱で納めている
        this.boxed ||
        // ぶら下がっている間は両手が縁に掛かっている
        this.hanging ||
        // 猫に釘付けの間 (戻る途中も)。両手を猫へ伸ばしている (本人 2026-10-20「武器の表示はいらない」)
        this.trappedStage !== 'none'
      // ナイフは持ち替えて出す。刺突中の一瞬だけではなくなった
      const knifeOut =
        (this.held === 'knife' || this.knifePreview) && !barehanded && !this.boxed && this.trappedStage === 'none'
      if (this.knife) this.knife.visible = knifeOut
      if (this.weapon) this.weapon.visible = !holstered
    }
  }

  dispose(): void {
    this.disposed = true
    this.animator?.dispose()
    this.animator = null
    this.weapon?.dispose()
    this.weapon = null
    this.knife?.dispose()
    this.knife = null
    disposeTree(this.placeholder)
    this.placeholder = null
    if (this.box) disposeBox(this.box)
    this.box = null
  }

  private async load(skin: string): Promise<void> {
    let gltf
    try {
      gltf = await loadSoldier(skin)
    } catch (error) {
      // 読み込みに失敗してもプレースホルダーのまま操作は続けられる
      console.error('[Soldier] 兵士モデルの読み込みに失敗', error)
      return
    }
    warnMissingClips(skin, gltf.animations)
    if (this.disposed) return

    // 読み込んだ実体は敵側とも共有しているので、直接いじらず複製して使う
    const model = cloneSkinned(gltf.scene)
    model.rotation.y = MODEL_YAW_OFFSET
    model.traverse((obj) => {
      if (isMesh(obj)) {
        // 人も影を落とす (人の影の地図に毎フレーム描く、world/liveShadow.ts)
        obj.castShadow = true
        obj.layers.enable(MOVING_SHADOW_LAYER)
        // 建物の影に入ったら日は当たらない。受けないと屋内でも日向の明るさになる
        obj.receiveShadow = true
        // スキニング後の実際の姿勢はバウンディングボックスに反映されないため、
        // 画面端でモデルが消えるのを避けて視錐台カリングを切る
        obj.frustumCulled = false
      }
    })
    this.drawLast(model)

    // 読み込み前に速度を変えられている場合があるので、定数ではなく現在値を渡す
    this.animator = new CharacterAnimator(model, gltf.animations, this.moveSpeed)
    // モデルは非同期で読むので、ここより前に受けた設定を流し込み直す。
    // 呼ばれた時点では animator がまだ無く、素通りしている
    // 読み込み前に持ち替えている場合があるので、いま手にある物から決める
    this.animator.setPistol(!isTwoHanded(this.held))
    this.animator.setKnife(this.held === 'knife')
    this.animator.setHeldWeapon(this.held)
    this.animator.setSetupSpeed(setupSpeedScale(this.skills))
    this.animator.setStabSpeed(stabSpeedScale(this.skills))
    this.animator.setHandsEmpty(isThrowable(this.held) || isPlaceable(this.held))
    // 模型が届く前に眠らされていた (読み直しの続き)。寝ている姿から始める
    if (this.sleepLeft > 0) this.animator.playSleep(true)
    // 同じく、釘付けの途中で読み直した。手を伸ばした姿から
    else if (this.trappedStage === 'in') this.animator.playTrapped()
    else if (this.trappedStage === 'hold') this.animator.playTrappedHold()

    disposeTree(this.placeholder)
    this.placeholder = null
    this.object.add(model)
    this.model = model
    // 読み込み前に受けた濃さ (無敵の半透明・STEALTH) を掛け直す。受けた時は体がまだ無く、素通りしている
    // (リロードすると STEALTH を着て湧くのに体が見えていた。2026-10-17 本人)
    this.applyOpacity()
    this.leftArmBone = findBoneBySuffix(model, 'LeftArm')
    this.rightArmBone = findBoneBySuffix(model, 'RightArm')

    await this.attachWeapon(model)
  }

  /**
   * 自分の身体を、味方の発光より後に描く。
   *
   * 発光は壁を突き抜けて見えるように深度を見ないので、そのままだと
   * 自分の身体の上にも重なる。壁の向こうの味方が、自分より手前に居るように見える。
   *
   * three は不透明を先に、半透明を後にまとめて描く。順番を跨いで並べ替えられないので、
   * こちらも半透明の列に入れてから、発光より後ろの順番を与える。不透明度は 1 のままなので
   * 見た目は変わらない。
   *
   * マテリアルは複製してから触る。glTF の実体は他プレイヤーの複製元でもあるので、
   * ここで書き換えると相手の見た目まで変わる。
   *
   * --- 深度の書き方は元のまま残す ---
   *
   * 以前はここで全部に `depthWrite = true` を焼いていた。**髪で破綻する。**
   *
   * 髪は重なった板の集まりで、glTF の alphaMode BLEND (three では
   * `depthWrite: false`) で描くことを前提に作られている。深度を書かせると、
   * 板の**透明な所まで深度を書く**。半透明の列の並べ替えは物体の中心までの距離で
   * 決まり、頭も髪も中心がほぼ同じなので順番が回によって入れ替わる。髪が先に出た
   * 回は、その裏の頭とうなじが深度で落ちて**背景の壁が抜けて見える**。
   *
   * 元が半透明だった物には書かせない。そのうえで実体より後ろの順番に回して、
   * 並べ替えの当たり外れに任せない。
   */
  private drawLast(root: THREE.Object3D): void {
    const cloned = new Map<THREE.Material, THREE.Material>()
    root.traverse((obj) => {
      if (!isMesh(obj)) return
      const materials = Array.isArray(obj.material) ? obj.material : [obj.material]
      /*
       * **実体の上に重なるだけの物を、実体を全部描いたあとに回す。** 髪のような重なった板が
       * 実体より先に出ると、髪の濃い所が深度を書いて裏の後頭部と背中が落ち、薄く混ぜた髪越しに
       * 背景が見える (2026-11-19 本人「髪が透けてその向こう側の背景が見えちゃってる」)。
       *
       * 判定は「材質の**全部**が半透明かくり抜き (glTF の MASK、alphaTest)」。「1 つでもあれば後」
       * だと Freya では効かなかった — 体が 1 つのメッシュに実体と一緒にまつ毛・眉・帽子のロゴ
       * (どれもくり抜き) を同居させていて、体まで髪と同格になり、順番が距離の並べ替え任せに
       * 戻っていた (2026-11-21 本人、自分のキャラを後ろから見て透ける)。まつ毛や眉は顔に
       * 貼り付いた物なので、体と一緒の順で問題ない。
       */
      const overlay = materials.every((material) => material.transparent || material.alphaTest > 0)
      obj.renderOrder = SELF_RENDER_ORDER + (overlay ? 1 : 0)
      const replaced = materials.map((material) => {
        let copy = cloned.get(material)
        if (!copy) {
          copy = material.clone()
          copy.depthWrite = material.transparent ? material.depthWrite : true
          copy.transparent = true
          cloned.set(material, copy)
          this.skyLight.add(copy)
        }
        return copy
      })
      obj.material = Array.isArray(obj.material) ? replaced : replaced[0]
    })
  }

  /** 居る場所の空の見え方 (SKY_FLOOR〜1) を体の明るさに。dt は秒 */
  setSkyLight(target: number, dt: number): void {
    this.skyLight.follow(target, dt)
  }

  /** 構えのポーズを反映させてから、その両手の位置を基準に武器を取り付ける */
  /**
   * 銃を持ち替える。
   *
   * 取り付けの基準は「構えのポーズにおける両手の位置」なので、差し替えるたびに
   * 計算し直す必要がある。モデルの読み込みは共有のキャッシュに乗るので、
   * 2 回目以降は待ち時間が出ない。
   */
  async equip(kind: WeaponId): Promise<void> {
    if (kind === this.weaponKind) return
    this.weaponKind = kind
    // 走り方は「いま手にある物」で決まる (setHeld)。ここでは触らない
    const model = this.model
    if (!model) return

    const old = this.weapon
    this.weapon = null
    old?.dispose()
    await this.attachWeapon(model, kind)
  }

  private async attachWeapon(
    model: THREE.Object3D,
    kind: WeaponId = this.weaponKind,
  ): Promise<void> {
    let weapon: Weapon
    try {
      weapon = await Weapon.load(kind)
    } catch (error) {
      // 武器が無くてもキャラは動く。銃口はフォールバックの固定オフセットになる。
      console.error('[Soldier] 武器の読み込みに失敗', error)
      return
    }
    if (this.disposed) return
    /*
     * **読み込みの間に持ち替えていたら捨てる。** 読み込みは非同期なので、湧いた直後の主武器
     * (MOSIN) と持ち替えた拳銃 (M9) の 2 つが同時に読まれ、遅く届いたほうが手に付いて
     * もう片方は消されずに残った — M9 を選んでいるのに MOSIN を持っていた (2026-10-17 本人)
     */
    if (kind !== this.weaponKind) {
      weapon.dispose()
      return
    }
    // 先に付いている物があれば外す (同じ物を 2 回読んだ時)
    if (this.weapon) {
      this.weapon.dispose()
      this.weapon = null
    }

    // バインドポーズ (T ポーズ) のままだと基準がずれるので、構えを 1 フレーム分適用する
    this.animator?.update(0)
    this.object.updateMatrixWorld(true)

    const rightHand = findBoneBySuffix(model, 'RightHand')
    const leftHand = findBoneBySuffix(model, 'LeftHand')
    // 伏せてボルトを引く間だけ銃を預ける先。**あの型は右手でボルトを引く**
    this.leftHandBone = leftHand
    // 投げ物の放物線の始点 (rightHandAt)
    this.rightHandBone = rightHand
    if (!rightHand || !leftHand) {
      console.warn('[Soldier] 手ボーンが見つからない。武器を取り付けられない')
      weapon.dispose()
      return
    }

    // 取り付けの基準は**最初の 1 回**に決めて、以後それを使い回す。
    //
    // 持ち替えのたびにその場の姿勢から取り直すと、しゃがんで構えている最中に
    // 持ち替えたときの手の向きが基準になって、銃が下を向く。
    // 基準は姿勢によらず 1 つでなければならない。
    if (!this.attachRef) {
      this.attachRef = {
        matrix: rightHand.matrixWorld.clone(),
        right: new THREE.Vector3().setFromMatrixPosition(rightHand.matrixWorld),
        left: new THREE.Vector3().setFromMatrixPosition(leftHand.matrixWorld),
      }
    }
    const ref = this.attachRef
    weapon.attachTo(rightHand, ref.right, ref.left, ref.matrix)
    this.drawLast(weapon.object)
    // 手に持っている間は人と同じく影を落とす (落ちている銃は落とさない、weapon.ts)
    castMovingShadow(weapon.object)
    this.weapon = weapon
    // 持ち替えたときは、いまの姿勢に合わせ直す (立ち / しゃがみで握りが違う)
    weapon.applyStance(this.weaponStance)

    // ナイフを付けるのは最初の 1 回だけ。銃を差し替えても手はそのまま
    if (this.knife) return

    // ナイフは右手。構え (knife_idle) も刺突 (stab) も右手で握る型に
    // 差し替えた (以前の刺突は左手が突き出す型だったので左手に付けていた)。
    // 向きは肘から手首への線を刃の方向とする。
    const foreArm = findBoneBySuffix(model, 'RightForeArm')
    if (!foreArm) {
      console.warn('[Soldier] 右前腕のボーンが無い。ナイフを付けられない')
      return
    }
    try {
      const knife = await Weapon.load('knife')
      if (this.disposed) {
        knife.dispose()
        return
      }
      this.drawLast(knife.object)
      // ナイフは最初の 1 回しか付けないので、その場の姿勢を基準にしてよい
      knife.attachTo(
        rightHand,
        new THREE.Vector3().setFromMatrixPosition(foreArm.matrixWorld),
        new THREE.Vector3().setFromMatrixPosition(rightHand.matrixWorld),
      )
      knife.visible = false
      this.knife = knife
    } catch (error) {
      console.error('[Soldier] ナイフの読み込みに失敗', error)
    }
  }

  /**
   * 再生すべきクリップを選ぶ。
   *
   * ドメインルールそのものは presentation/scene/actor/motion.ts にある。ここでやるのは、そのドメインルールが要る値を
   * 集めることと、決まった結果に応じて**こちら側の状態を畳む**ことだけ。
   * (敬礼をやめる、落下ループの尺を渡す、といった副作用は共有側に置けない)
   */
  /**
   * いま歩きか (速さの上限を掛けるか)。**型の選び方 (motion.ts) と揃える** —
   * 構えていない、箱でも伏せでもない、スティックが浅い。前のコマが歩きなら
   * 出る側のしきい値 (WALK_STICK_EXIT) までは歩きのまま
   */
  private walking(moveDir: THREE.Vector3): boolean {
    if (this.aiming || this.boxed || this.proneStage !== 'none') return false
    const stick = Math.hypot(moveDir.x, moveDir.z)
    if (stick < 1e-3) return false
    if (this.locomotion === 'walk' || this.locomotion === 'crouch_walk') return true
    return stick < WALK_STICK
  }

  private resolveLocomotion(moveDir: THREE.Vector3): Locomotion {
    const saluting = this.saluting
    const next = resolveLocomotion({
      previous: this.locomotion,
      down: this.down,
      boxed: this.boxed,
      crouching: this.crouching,
      aiming: this.aiming,
      saluting,
      downed: this.downed,
      thrown: this.thrownFall,
      rolled: this.rolledFall,
      shotgunFall: this.shotgunFall,
      cqc: this.animator?.cqcKind ?? null,
      stepping: this.stepLeft > 0,
      standingUp: this.standing,
      bumped: this.bumpLeft,
      asleep: this.sleepLeft > 0,
      // 梯子。掴んでいる間と、登り切る型の最中
      climbing: this.climbing ? 'climb' : this.climbTopLeft > 0 ? (this.climbMount ? 'climb_mount' : 'climb_top') : null,
      prone: this.proneStage === 'prone',
      proneShift: this.proneShifting,
      stabbing: this.stabbing,
      lean: this.lean,
      setting: this.animator?.setupLocomotion ?? null,
      patting: this.animator?.patting ?? false,
      // 寄っている間は普段の歩き (型も歩き)
      trapped: this.trappedStage === 'none' || this.trappedStage === 'approach' ? null : this.trappedStage,
      rolling: this.rolling,
      // 跳び越えの姿のまま落ちている間も、見せる姿は跳び越え (他の人の画面も同じ型のまま)
      vaulting: this.vaulting || this.animator?.vaultFallHeld != null,
      vaultingUp: this.vaultingUp || this.animator?.vaultFallHeld === 'vault_up',
      hanging: this.hanging,
      hangClimbing: this.hangStage === 'climb',
      hangHolding: this.hangStage === 'hang' || this.hangStage === 'drop',
      hangShimmy: this.hangStage === 'shimmy' ? this.hangShimmySide : 0,
      onGround: this.onGround,
      hardLand: this.hardLandTimer,
      landing: this.landingTimer,
      airborneFor: this.airborneFor,
      stairFor: this.stairFor,
      stairDown: this.stairDown,
      velocityY: this.velocityY,
      dirX: moveDir.x,
      dirZ: moveDir.z,
      actualSpeed: this.actualSpeed,
      yaw: this.yaw,
    })

    // 落下ループは尺を渡さないと再生速度が決まらない。
    // 跳躍の高さから落下時間を見積もる (段差から降りた場合はループが回って埋める)
    if (next === 'jump_loop') {
      this.animator?.enterJumpLoop(
        Math.sqrt((2 * this.fallReferenceHeight) / (this.gravity * this.fallGravityScale)),
      )
    }

    this.locomotion = next
    return next
  }
}

/**
 * モデルが届くまでの仮の体。
 *
 * 寸法だけ合わせておく。読み込みに失敗してもこのまま操作は続けられるので、
 * 「何も出ない」より「四角い何かが動く」ほうが原因を切り分けやすい。
 */
function buildPlaceholder(): THREE.Group {
  const group = new THREE.Group()
  const mesh = new THREE.Mesh(
    new THREE.CapsuleGeometry(CAPSULE_RADIUS, CAPSULE_LENGTH, 4, 12),
    new THREE.MeshStandardMaterial({ color: 0x6f7a63, roughness: 0.9 }),
  )
  mesh.position.y = PLAYER_HEIGHT / 2
  mesh.castShadow = false
  group.add(mesh)
  return group
}

/** 枝ごと捨てる。形状と材質は自分で解放しないと GPU 側に残る */
function disposeTree(root: THREE.Object3D | null): void {
  if (!root) return
  root.traverse((obj) => {
    if (!isMesh(obj)) return
    obj.geometry.dispose()
    const materials = Array.isArray(obj.material) ? obj.material : [obj.material]
    for (const material of materials) material.dispose()
  })
  root.removeFromParent()
}
