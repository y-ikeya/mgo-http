import * as THREE from 'three'
import { damp } from '../util/math'
import type { Soldier } from '../actor/soldier'
import { PLAYER_HEIGHT } from '../actor/soldier'
import { AIM_CAMERA, HIP_CAMERA } from '../../../sim/space/eyepoint'

/**
 * 構えていないとき / 構えているときのカメラ。
 * 構えると寄って画角も狭くなるぶん狙いやすくなるが、周辺視野を失う。
 * 「構えれば狙えるが索敵しづらくなる」という交換条件をカメラで表現している。
 */
/**
 * 腰だめの構図。
 *
 * MGO2 の腰だめ (2026-09-21 に本人の切り抜きで測った): キャラは**真横は真ん中**、
 * 頭が画面の高さの 52%、足が 93%、身長が画面の 41%。カメラは頭より高い所から
 * 水平に見ていて、キャラは中心より下に居る。
 *
 * 引きと肩と lift の値は sim/space/eyepoint.ts の HIP_CAMERA が元。**審判が
 * 「その人の画面に映るか」を同じ位置から判定する**ので、こちらだけ変えると
 * 画面に映っているのに送られてこない (またはその逆) が起きる。URL の窓は
 * 手元で合わせるためだけで、決まったらあちらを直す。
 *
 * lift は注視点 (画面の中心に来る点) を目の高さからどれだけ上げるか (m)。
 * **上げるほどカメラも上がり、キャラは画面の下へ寄る。** 目の高さ 1.6m に
 * 0.25 足すと、頭 (1.75m) が中心の少し下、足が 88% あたりに来る。
 * 構えは照準の線が目から出るので 0。
 *
 * 手元で試すときは URL に付ける。組み合わせてよい:
 *
 *     ?camy=0.4    注視点の上下 (m)。正でキャラが下がる、負で上がる
 *     ?camd=3.5    引く距離 (m)。小さいほど寄る
 *     ?cams=0.6    肩越しのずらし (m)。0 で真後ろ
 *     ?camf=55     画角 (度)
 *
 * 構えは武器ごとの値 (domain/item/weapons.ts の aimDistance 等) で、同じ形の
 * ?aimd= ?aims= ?aimf= ?aimy= で上書きできる (setAimView)。
 */
/**
 * 腰だめで**どれだけ見下ろすか** (rad)。
 *
 * 腰だめのカメラは構えの線の上に在る (eyepoint.ts の HIP_CAMERA)。真っ直ぐ
 * 構えの向きを向くと、構えた時に照準が出る所が画面のど真ん中で、キャラの頭は
 * その真横 (左 0.40m = 7.6 度)。少し見下ろす向きにすると、その点が中央の少し上へ
 * 移り、**キャラの頭のやや右上**に照準が出る形になる。弾道 (aimDirection) は
 * 変えない — 向きだけで、線は構えのまま。
 *
 *     ?camp=3    度で試す
 *
 * **0 にした** (2026-11-05 本人「本家の構えてない時と構えた時の reticle の位置…ちょっと上向きすぎ」)。
 * 本家の腰だめの画面と並べると、3 度では地平線が画面の上から 39% (本家 約 45%)、照準が出る所が 42% で
 * 頭よりかなり上だった。0 度で地平線 44%・頭 53%・照準 47% (頭のすぐ右上) と本家に揃う (apps/mgo/preview/reticle.html)
 */
const HIP_PITCH_DOWN = (tunedSigned('camp', 0) * Math.PI) / 180

/**
 * 構えた瞬間に視線を上げる量 (rad)。解くと同じだけ戻す。**腰だめの画面は変えない。**
 *
 * 腰だめは斜め上から見下ろすので、構えた時に照準が相手の足元寄りに来て、頭へ
 * 目線を合わせ直すのが手間だった (2026-10-08 本人)。向きごと回すので照準 = 弾の向き。
 *
 *     ?aimp=3    度で試す (本人が試して 3 に決めた)
 *
 * **0 にした** (2026-11-05)。上の腰だめの見下ろし (HIP_PITCH_DOWN) を 0 にしたので、それを打ち消して
 * いた分も要らない。残すと構えた時だけ上を向く (本人「上向きすぎ」)
 */
const AIM_PITCH_UP = (tunedSigned('aimp', 0) * Math.PI) / 180

/** ?cams= で腰だめの肩を直に決めたいとき。無ければ構えの肩に追従する (update) */
const HIP_SHOULDER_TUNED = ((): number | null => {
  const raw = new URLSearchParams(globalThis.location?.search ?? '').get('cams')
  return raw !== null && Number.isFinite(Number(raw)) ? Number(raw) : null
})()

const HIP_VIEW = {
  distance: tunedSigned('camd', HIP_CAMERA.distance),
  shoulder: HIP_SHOULDER_TUNED ?? HIP_CAMERA.shoulder,
  fov: tunedSigned('camf', 60),
  lift: tunedSigned('camy', HIP_CAMERA.lift),
  pitchDown: HIP_PITCH_DOWN,
}
const AIM_VIEW = { ...AIM_CAMERA, fov: 38, pitchDown: 0 }

/** URL の数値。負も通す (world/stage.ts の tuned は明るさ用で負を弾く) */
function tunedSigned(name: string, fallback: number): number {
  const raw = new URLSearchParams(globalThis.location?.search ?? '').get(name)
  const value = Number(raw)
  return raw !== null && Number.isFinite(value) ? value : fallback
}
/** 構えの切り替わりの速さ */
const AIM_LAMBDA = 11
/** 構えている間のマウス感度の倍率。寄っている分だけ手元を落ち着かせる */
const AIM_SENSITIVITY_SCALE = 0.65

/**
 * 姿勢の変化で注視点が寄る速さ。
 *
 * 速すぎると歩行の上下動をそのまま拾って画面が揺れる。遅すぎると
 * しゃがみ・立ちの切り替えに追従できない。歩行の周期 (約 0.5 秒) を
 * ならしつつ、姿勢変更には 0.3 秒程度で追いつく妥協点。
 */
const STANCE_LAMBDA = 8

/** カメラ位置が目標位置に追従する速さ。向きは補間しない (エイムが鈍るため) */
const POSITION_LAMBDA = 16

/**
 * 段差で上がった足元に視点が追いつく速さ。
 *
 * 0.25m の段を 0.5 秒ほどで吸収する。速すぎると跳ねが残り、遅すぎると
 * 階段を上っている間ずっと視点が沈んで見える。
 *
 * 14 (0.2 秒) にしていたが、建物の基壇 (0.15m) や瓦礫を踏むたびに頭がガクンと
 * 上がって見えた。階段は坂の板 (段が無い) なので、遅くしても沈んで見える所は無い
 */
const STEP_LAMBDA = 6
/**
 * これ以上動いたら均さずに合わせる (m)。
 *
 * 落下・跳躍・湧き直しまで均すと、落ちている間ずっと視点が遅れて付いてくる。
 * 段差 (最大 0.25m) より大きく、跳躍 (0.6m) より小さい所に置く。
 */
const STEP_SNAP = 0.45
/** カメラが地面に潜らないための下限 (足元の床から、m) */
const MIN_CAMERA_Y = 0.4
/** 引く線がこの高さ (足元から、m) より下で当たったら、足元の床に当たったとみなす (resolveDistance) */
const FLOOR_HIT = 0.15

/**
 * 壁からどれだけ手前に置くか (m)。
 *
 * カメラは点ではなく錐台なので、遮蔽点にぴったり置くと near 平面の四隅が
 * まだ壁の中にあり、画面の端から壁の裏側が見える。near は 0.1 だが、
 * 画角と縦横比のぶん四隅はもっと外側にあるので余裕を多めに取る。
 */
const OCCLUSION_PADDING = 0.28

/**
 * 遮られたときに寄れる最短距離 (m)。
 *
 * これ以上詰めるとキャラの頭の中に入る。壁に張り付いたときは
 * 画面がキャラの背中で埋まるが、壁抜けよりは読める絵になる。
 */
const MIN_OCCLUDED_DISTANCE = 0.45
/**
 * 後ろの壁がそれより近いときに詰められる最短 (m)。**壁を越えないことのほうが先** — 0.45 では
 * 薄い壁の向こうへ出ることがあった。ほぼ頭の位置 (体は crowd で薄くなる)
 */
const CLOSEST_DISTANCE = 0.05

/**
 * 倒した相手を映すときの構え。
 *
 * 近い。誰に倒されたのかが読めないと映す意味が無いので、顔と装備が
 * 分かる距離まで寄せる。
 */
const WATCH_DISTANCE = 3.4
/** どれだけ壁に押されても、これより寄らない (m)。中に入ると何も映らない */
const WATCH_MIN_DISTANCE = 1.2
/** 相手の足元からのカメラの高さ (m)。少し見下ろす */
const WATCH_HEIGHT = 1.5
/** 注視点の高さ (m)。胸のあたり */
const WATCH_LOOK_HEIGHT = 1.2
/** 回り込む速さ (rad/s)。止まった絵にすると固まったように見える */
const WATCH_SPIN = 0.3
/**
 * 映す位置へ寄る速さ。
 *
 * 追従より遅い。倒れた場所から相手のところまで一瞬で飛ぶと、
 * どこを映しているのか分からなくなる。
 */
const WATCH_LAMBDA = 3.5

/**
 * 遮蔽が解けてカメラが戻る速さ。
 *
 * 寄るときは補間しない。壁に入る側を遅らせると、遅れている間そのまま
 * 壁を突き抜けて見える。逆に戻る側を即座にすると、柱の陰を通り過ぎるたびに
 * カメラが跳ねて画面が暴れる。
 */
const OCCLUSION_RELEASE_LAMBDA = 6

/**
 * 梯子を登っている間の寄り引きの速さ。**寄るときも均す。**
 *
 * --- なぜ分けるか ---
 * 普段は**寄るのは即座**でなければならない。遅らせると、遅れている間だけ壁を
 * 突き抜けて向こう側が見える。
 *
 * 梯子は事情が違う。落下防止の輪が体を囲んでいるので、**桟が次々と光線を
 * 横切る**。そのたびに即座に寄って、離れるとゆっくり戻る — 登っている間ずっと
 * 寄り引きを繰り返す、という形で出た。
 *
 * 囲まれているのは分かっている場所なので、ここだけは**寄るのも均す**。
 * 桟 1 本ぶんの遮りは、均されて動きにならない。輪の外の本物の壁 (塔の面) は
 * 当たり続けるので、均しても最後にはちゃんと寄る。
 */
const OCCLUSION_LADDER_LAMBDA = 8

/**
 * カメラから見た世界。地形の形は Game 側が握り、カメラは問い合わせるだけ。
 * PlayerWorld と同じ考え方で、カメラは障害物の表現を知らない。
 */
export interface CameraWorld {
  /**
   * origin から dir 方向へ maxDistance まで見て、最初に遮るものまでの距離を返す。
   * 何も無ければ maxDistance をそのまま返す。
   */
  distanceToObstruction(origin: THREE.Vector3, dir: THREE.Vector3, maxDistance: number): number
  /**
   * position を半径 radius の球として、触れている面から押し出す。
   *
   * 遮蔽の線は pivot とカメラを結ぶ 1 本だけなので、その脇にある壁 (角を曲がった
   * 直後、廊下の側壁) には気づかない。near 平面の四隅がその壁に入ると画面の端から
   * 壁の裏が見える。置いた後に球で押し出せば、どの向きの壁でも離れる。
   */
  pushOut(position: THREE.Vector3, radius: number): void
}

/**
 * カメラを壁から離す球の半径 (m)。
 *
 * near は 0.1 で、画角 60° / 16:9 のとき near 平面の四隅は中心から約 0.12m。
 * それより大きく取っておく。大きすぎると狭い所でカメラが人の頭に入る。
 */
const CAMERA_RADIUS = 0.2
/** 寄りの線を太くする 4 本 (球の縁、右・左・上・下) */
const RAY_RING: readonly [number, number][] = [[1, 0], [-1, 0], [0, 1], [0, -1]]
const UP = new THREE.Vector3(0, 1, 0)
/** 押し出しの均し (1/秒)。12 で 0.08 秒ほど。速すぎると暴れが残り、遅いと壁の裏が見える */
const PUSH_LAMBDA = 12
/**
 * **頭の上が低い所では主観に寄せる** (2026-10-27 本人「prone で duct に入ったり貯水槽や bench の
 * 下に入った時は主観ばりに camera が player に近づいていい。そうしないと自分の姿で醜くなる」)。
 *
 * 姿勢では分けない (姿勢ごとのカメラは崩れる)。**足元から真上に、この高さまでに天井があるか**で
 * 決める — 伏せでしか入れない所 (ダクト・貯水槽の下 0.6m・ベンチの下) は全部これに掛かる
 */
const LOW_CEILING = 1.2
/** 低い天井の下でのカメラの距離 (m)。頭のすぐ後ろ。体は寄りで薄くなる (crowding) */
const TIGHT_DISTANCE = 0.15
/** 主観へ寄る・戻る速さ (1/秒)。構えの出入りと同じ */
const TIGHT_LAMBDA = AIM_LAMBDA

/**
 * カメラがこれより体に寄ったら、体を薄くし始める距離 (m)。1.4 では早すぎた
 * (2026-11-20 本人「もう少し全表示する距離を長くして」)
 */
const CROWD_NEAR = 1.1
/** 薄さの追従の速さ (1/s)。壁際で明滅させない */
const CROWD_LAMBDA = 10

/** マウス感度 (rad / px) */
const SENSITIVITY = 0.0022

/**
 * 覗いている間、見る速さを画角に合わせて落とす倍率。
 *
 * --- なぜ要るか ---
 * 感度は長らく「構えているか」だけで決まる一定値だった。狙撃銃の 16 倍は
 * 画角 4 度で、肩越し (38 度) の 1/15 しか画面に映らない。**同じマウスの
 * 動きで狙いが 15 倍飛ぶ**ので、倍率を上げるほど狙いが置けなくなる。
 * 遠くを見るために覗いているのに、覗くほど当てられない、が起きていた。
 *
 * 画面上で動く距離が同じになる比は、角度そのものではなく **tan の比**。
 * 画角の端は tan(画角/2) の位置に映るので、そこを揃える。
 *
 * 肩越しを 1 とする。肩越しの画角は武器ごとに 38〜44 度と幅があるが、
 * **1 を超えないよう頭を打たせて**あるので、覗いていない間の手触りは
 * 今までと変わらない。変わるのは段を上げた後だけ。
 */
const LOOK_REFERENCE_FOV = AIM_VIEW.fov

export function zoomLookScale(fov: number): number {
  const half = (deg: number) => Math.tan((deg * Math.PI) / 360)
  return Math.min(1, half(fov) / half(LOOK_REFERENCE_FOV))
}
/**
 * 見下ろし / 見上げの限界 (rad)。見上げ側はカメラが地面に潜るので浅め。
 * 見上げは 0.55 (31.5°) → 0.81 (46.5°)。BB の 2F や塔の上の相手を下から狙えなかった
 * (2026-11-05 本人「もう少し銃口を上向けられるように、+15 度くらい」)
 */
const MIN_PITCH = -1.1
const MAX_PITCH = 0.81

/**
 * 反動が戻り始めるまでの猶予 (秒)。
 *
 * これが無いと連射中も戻り続けてしまい、跳ね上がりが一定値で頭打ちになる。
 * 撃っている間は溜まり、止めてから戻る、という形にすることで
 * 「短く撃って戻す」というバースト射撃の判断が生まれる。
 */
const RECOIL_RECOVERY_DELAY = 0.1
/** 反動が戻る速さ */
const RECOIL_RECOVERY_LAMBDA = 9

/**
 * キャラの右肩越しに構える三人称カメラ。
 *
 * 向きはマウス入力が唯一の駆動源で、キャラの向きには追従しない。
 * (逆にキャラ側がこのカメラの yaw へ向き直る = エイム基準の TPS)
 *
 * 位置だけは damp で遅れて追いかけるが、回転は毎フレーム厳密に yaw/pitch を反映する。
 * 照準は「位置」ではなく「向き」で決まるので、位置が遅れても弾道はズレない。
 */
export class FollowCamera {
  readonly camera: THREE.PerspectiveCamera

  /**
   * カメラが下がれる下限 (m)。
   *
   * **水面のあるステージでは水面に上げる。** 水は上からしか描いていないので、
   * 潜ると裏側から見ることになって、水面が消えて海底が丸見えになる。
   * 溺れた体は沈んで見えなくなるが、見ている側は水の上に残る。
   *
   * 既定は地面に潜らないための値。筏のように**板ごと 10m 持ち上げた**
   * ステージでは、固定値のままだと海底 (y=0) まで付いていってしまう。
   */
  minY = MIN_CAMERA_Y

  /** Y 軸回りの向き (rad)。移動入力をワールド空間へ変換する基準にもなる */
  yaw = 0
  /** 上下の向き (rad)。+ が見上げ */
  pitch = -0.08

  /**
   * 反動による照準のずれ (rad)。マウス由来の yaw/pitch とは別に持つ。
   *
   * 分けているのは、プレイヤーが手で押さえ戻した分をこちらが打ち消さないため。
   * 押さえ戻しても this.pitch が下がるだけで、反動分は独立に 0 へ戻る。
   */
  private recoilPitch = 0
  private recoilYaw = 0

  /**
   * 手ブレによる照準のずれ (rad)。反動と同じく、マウス由来とは別に持つ。
   *
   * --- 画面が揺れる。カーソルは動かない ---
   * 最初はクロスヘアだけを動かしていた。**銃口はずれているのに視界は微動だに
   * しない**という、どこにも無い見え方になる。実際は銃を保持している腕が
   * 揺れるので、構えている**画面ごと揺れて**、照準は中央のまま。
   *
   * ここへ足すと弾道も一緒に動く (aimDirection がこの向きから出る) ので、
   * **見えている中心と当たる場所が必ず一致する**。別々に持つ必要が無くなる。
   */
  private swayPitch = 0
  private swayYaw = 0
  /** 最後に反動が加わってからの経過 (秒) */
  private recoilAge = 0
  /**
   * 反動が戻る速さの倍率。**その銃の MASTERY で決まる** (domain/player/skill.ts)。
   *
   * 猶予 (RECOIL_RECOVERY_DELAY) のほうは動かさない。あちらを縮めると
   * 連射中にも戻り始めて、跳ね上がりが頭打ちになる — 押しっぱなしが強くなる
   * 方向で、このスキルで出したい効き目と逆を向く。
   */
  private recoilRecovery = 1

  private aiming = false
  private distance = HIP_VIEW.distance
  /** 肩越しのずれ (m)。**左肩なら負** (shoulderSide)。均しながら左右を行き来する */
  private shoulder = HIP_VIEW.shoulder
  /**
   * どちらの肩越しか。1 = 右、-1 = 左。
   *
   * MGO2 は構え中の R3 で左肩へ寄った (2026-11-10 本人)。**持ち手は変わらない** — 体も
   * 銃もそのままで、カメラの横のずれだけ反対へ出す。構えを解いても戻さない (本家どおり)
   */
  private shoulderSide: 1 | -1 = 1
  /** 注視点の上下のずらし (m)。腰だめと構えで違うので均しながら動く */
  private lift = HIP_VIEW.lift
  /** 見下ろしの足し分 (rad)。腰だめだけ。構えると 0 へ均す */
  private pitchDown = HIP_VIEW.pitchDown
  /** 覗きながら傾いた分の横ずれ (m、右が正)。肩のずれと同じ向きに足す */
  private leanOffset = 0
  private leanTarget = 0
  private fov = HIP_VIEW.fov
  /** 構え時の目標値。実機で詰められるよう定数ではなくインスタンスに持つ */
  private readonly aimView = { ...AIM_VIEW }
  /** 注視点の高さ (m)。Soldier が実測した頭の位置から決める */
  private viewHeight = PLAYER_HEIGHT * 0.85
  /** 均した足元の高さ。段差で視点が跳ねないようにするためのもの */
  private footY = 0
  private currentViewHeight = PLAYER_HEIGHT * 0.85

  private readonly euler = new THREE.Euler(0, 0, 0, 'YXZ')
  /** カメラ本体の向き。腰だめでは弾道の向き (euler) より pitchDown だけ下を向く */
  private readonly lookEuler = new THREE.Euler(0, 0, 0, 'YXZ')
  /** 注視点 = 弾道の始点。カメラの視線軸上にあるのでクロスヘアと一致する */
  private readonly pivot = new THREE.Vector3()
  private readonly viewDir = new THREE.Vector3()
  private readonly desired = new THREE.Vector3()
  /** 視線の逆方向 (カメラが引く向き)。遮蔽の判定に使う */
  private readonly back = new THREE.Vector3()
  /** 肩オフセットを乗せない注視点。壁に肩を付けたときの判定に使う */
  private readonly centerPivot = new THREE.Vector3()
  /** 肩の向き (水平)。壁までの距離を測るのに使い回す */
  private readonly sideDir = new THREE.Vector3()
  /** 寄りの線を太くするための横の向き (back に直交する 2 本) */
  private readonly rayRight = new THREE.Vector3()
  private readonly rayUp = new THREE.Vector3()
  private readonly rayFrom = new THREE.Vector3()
  /** 壁から押し出された量 (均した値)。毎コマ別の面に押されて暴れるのを止める */
  private readonly pushOffset = new THREE.Vector3()
  private readonly pushed = new THREE.Vector3()
  /** 肩越しが壁で潰された割合 (0〜1)。computeDesired が毎コマ書く */
  private sideCollapse = 0
  /** 体が画面を塞いでいる度合い (0〜1)。均してある */
  private crowd = 0
  /** 低い天井の下に居る度合い (0〜1)。1 で主観寄り (TIGHT_DISTANCE、肩のずれなし) */
  private tight = 0
  private readonly tightFrom = new THREE.Vector3()

  /**
   * 体が画面を塞いでいる度合い (0〜1)。**体を薄くする量。**
   *
   * 2 つの理由で塞がる。構えて肩越しが壁で潰された (sideCollapse)、壁に背中を
   * 付けてカメラが体に寄った (寄った距離が CROWD_NEAR を切る)。大きい方を取る
   */
  get crowding(): number {
    return this.crowd
  }
  /** 遮蔽を考慮した実際の距離。目標の distance 以下になる */
  private occludedDistance = HIP_VIEW.distance
  /** 倒した相手を映すときの回り込み角 (rad) */
  private watchAngle = 0

  constructor(aspect: number) {
    this.camera = new THREE.PerspectiveCamera(HIP_VIEW.fov, aspect, 0.1, 500)
  }

  /** マウス移動量 (px) を向きに反映する */
  addLook(dx: number, dy: number): void {
    const sensitivity =
      SENSITIVITY * (this.aiming ? AIM_SENSITIVITY_SCALE * zoomLookScale(this.fov) : 1)
    this.yaw -= dx * sensitivity
    this.pitch = Math.min(MAX_PITCH, Math.max(MIN_PITCH, this.pitch - dy * sensitivity))
  }

  setAiming(aiming: boolean): void {
    /*
     * **構えた瞬間に視線を少し上げ、解いたら戻す** (AIM_PITCH_UP)。向きそのもの
     * (弾の向き) を回すので、照準は画面の中心のまま。一度に跳ばさず update で寄せる
     */
    if (aiming !== this.aiming) this.pendingPitch += aiming ? AIM_PITCH_UP : -AIM_PITCH_UP
    this.aiming = aiming
  }

  /** 構えの出入りで、まだ回していない上下の量 (rad) */
  private pendingPitch = 0

  /**
   * 狙っている所までの距離 (m)。0 なら何もしない。
   *
   * **肩越しと主観を切り替えても、狙っている所を変えない** (本人 2026-10-14
   * 「M4 で頭に合わせてから主観にすると、頭の左にずれる」)。弾の線は注視点
   * (pivot) から出るので、主観で肩のずれ (shoulder) と高さ (lift) が 0 へ寄ると
   * 線がそのぶん横・上下へ平行に動く。動いた量だけ向きを回して、この距離の
   * 所を指したままにする。寄り終わったら止める
   */
  private holdDistance = 0
  private heldShoulder = 0
  private heldLift = 0

  /** 切り替えの間、いま狙っている所 (distance m 先) を指したままにする */
  holdAimAt(distance: number): void {
    this.holdDistance = distance
    this.heldShoulder = this.shoulder
    this.heldLift = this.lift
  }

  /** 寄っているか (構え / 投げ物の振りかぶり)。審判に渡す「どこから見ているか」と揃える */
  get isAiming(): boolean {
    return this.aiming
  }

  /** 注視点の高さ (m)。姿勢とアニメーションの上下動を含んだ実測値を受ける */
  setViewHeight(height: number): void {
    this.viewHeight = height
  }

  /**
   * 反動が戻る速さの倍率を差し込む。持ち替えとスキルの変更で変わる。
   *
   * 速さの決め方は**その銃を極めているか**なので domain。ここはその答えを
   * 受け取って掛けるだけ。
   */
  setRecoilRecovery(scale: number): void {
    this.recoilRecovery = scale
  }

  /** 1 発分の反動を加える (rad)。弾道はこの向きで決まるので見た目だけではない */
  addRecoil(pitch: number, yaw: number): void {
    this.recoilPitch += pitch
    this.recoilYaw += yaw
    this.recoilAge = 0
  }

  /**
   * 手ブレを差し込む (rad)。毎フレーム上書きする。
   *
   * 反動と違って**積まない**。あちらは撃つたびに加わって減衰していく量だが、
   * こちらは「いまどれだけ泳いでいるか」そのもの。
   */
  setSway(pitch: number, yaw: number): void {
    this.swayPitch = pitch
    this.swayYaw = yaw
  }

  /** 反動と手ブレを含んだ最終的な照準の向き。弾道もキャラの向きもこれに従う */
  get aimYaw(): number {
    return this.yaw + this.recoilYaw + this.swayYaw
  }

  get aimPitch(): number {
    return Math.min(
      MAX_PITCH,
      Math.max(MIN_PITCH, this.pitch + this.recoilPitch + this.swayPitch),
    )
  }

  /** 傾いた分だけ目を横へ寄せる (m、右が正)。姿勢から引いた実際の傾き */
  setLean(metres: number): void {
    this.leanTarget = metres
  }

  /**
   * 構え時のカメラの寄り具合。武器ごとの値 (domain/item/weapons.ts) を受ける。
   *
   * URL の ?aimd= ?aims= ?aimf= ?aimy= が付いていればそれで上書きする
   * (腰だめの ?camd 等と同じ、手元で合わせるための窓)。覗き (スコープ) は
   * 引きも肩も 0 で決まっているので触らない。
   */
  setAimView(view: { distance: number; shoulder: number; fov: number; lift?: number }): void {
    const scoped = view.distance === 0 && view.shoulder === 0
    // 覗きは注視点そのものに寄るので上下のずらしは持たない (0)
    const lift = view.lift ?? (scoped ? 0 : AIM_CAMERA.lift)
    Object.assign(this.aimView, view, {
      lift,
      ...(scoped
        ? {}
        : {
            distance: tunedSigned('aimd', view.distance),
            shoulder: tunedSigned('aims', view.shoulder),
            fov: tunedSigned('aimf', view.fov),
            lift: tunedSigned('aimy', lift),
          }),
    })
  }

  /** 肩越しの左右を持ち替える。1 = 右、-1 = 左。横のずれは均しながら移る */
  setShoulderSide(side: 1 | -1): void {
    this.shoulderSide = side
  }

  /** カメラ基準の前方向 (XZ 平面、正規化済み) */
  forward(out: THREE.Vector3): THREE.Vector3 {
    return out.set(-Math.sin(this.aimYaw), 0, -Math.cos(this.aimYaw))
  }

  /** カメラ基準の右方向 (XZ 平面、正規化済み) */
  right(out: THREE.Vector3): THREE.Vector3 {
    return out.set(Math.cos(this.aimYaw), 0, -Math.sin(this.aimYaw))
  }

  /**
   * 弾道の始点。カメラ本体ではなくキャラ頭部付近から撃つことで、
   * 「カメラとキャラの間に壁がある」ときに手前の壁へ当たる問題を避ける。
   */
  aimOrigin(out: THREE.Vector3): THREE.Vector3 {
    return out.copy(this.pivot)
  }

  /** 弾道の方向 = 画面中央のクロスヘアが指す方向 */
  aimDirection(out: THREE.Vector3): THREE.Vector3 {
    return out.copy(this.viewDir)
  }

  /** 初期配置。追従の補間を挟まず目標位置へ即座に置く */
  /**
   * 誰かを映す。倒された側の画面が、倒した相手を映すのに使う。
   *
   * 追従とは別の口にしてある。追従は「自分の後ろ」を保つ仕掛けで、
   * 向きも距離も自分の入力から出る。ここは自分がどこを向いていようと
   * 関係なく相手を中心に置くので、同じ計算では出せない。
   *
   * ゆっくり回り込む。止まった絵にすると、映しているのか固まったのかが
   * 分からない。
   *
   * @param target 映す相手の足元
   */
  watch(dt: number, target: THREE.Vector3, world?: CameraWorld): void {
    this.watchAngle += dt * WATCH_SPIN

    // 見るのは胸のあたり。足元を見ると地面ばかりが映る
    this.pivot.set(target.x, target.y + WATCH_LOOK_HEIGHT, target.z)

    this.back
      .set(Math.sin(this.watchAngle), 0, Math.cos(this.watchAngle))
      .normalize()

    // 壁の向こうから見ない。回り込んだ先が壁の中だと、相手が消える
    let distance = WATCH_DISTANCE
    if (world) {
      const blocked = world.distanceToObstruction(this.pivot, this.back, WATCH_DISTANCE)
      distance = Math.max(WATCH_MIN_DISTANCE, blocked - OCCLUSION_PADDING)
    }

    this.desired
      .copy(this.pivot)
      .addScaledVector(this.back, distance)
    this.desired.y = Math.max(MIN_CAMERA_Y, this.pivot.y + WATCH_HEIGHT)

    const p = this.camera.position
    p.set(
      damp(p.x, this.desired.x, WATCH_LAMBDA, dt),
      damp(p.y, this.desired.y, WATCH_LAMBDA, dt),
      damp(p.z, this.desired.z, WATCH_LAMBDA, dt),
    )
    this.camera.lookAt(this.pivot)
  }

  snapTo(player: Soldier, world?: CameraWorld): void {
    // 映すのをやめたら回り込みも最初から。次に倒されたときに続きから
    // 回り始めると、角度が毎回変わって落ち着かない
    this.watchAngle = 0
    this.occludedDistance = this.distance
    this.computeDesired(player, world, 0)
    this.camera.position.copy(this.desired)
    this.camera.rotation.copy(this.lookEuler)
  }

  update(dt: number, player: Soldier, world?: CameraWorld): void {
    // 撃っている間は溜まり、止めてから戻る
    this.recoilAge += dt
    if (this.recoilAge >= RECOIL_RECOVERY_DELAY) {
      const lambda = RECOIL_RECOVERY_LAMBDA * this.recoilRecovery
      this.recoilPitch = damp(this.recoilPitch, 0, lambda, dt)
      this.recoilYaw = damp(this.recoilYaw, 0, lambda, dt)
    }

    this.currentViewHeight = damp(this.currentViewHeight, this.viewHeight, STANCE_LAMBDA, dt)

    // 構えの出入りの上下を、構えの寄りと同じ速さで寄せる
    if (this.pendingPitch !== 0) {
      const step = Math.abs(this.pendingPitch) < 1e-4 ? this.pendingPitch : this.pendingPitch * (1 - Math.exp(-AIM_LAMBDA * dt))
      this.pitch = Math.min(MAX_PITCH, Math.max(MIN_PITCH, this.pitch + step))
      this.pendingPitch -= step
    }

    const target = this.aiming ? this.aimView : HIP_VIEW
    // 頭の上が低い所 (伏せでしか入れない所) に居るか。足元の少し上から真上へ線を引く
    let low = false
    if (world) {
      this.tightFrom.set(player.position.x, player.position.y + 0.1, player.position.z)
      low = world.distanceToObstruction(this.tightFrom, UP, LOW_CEILING) < LOW_CEILING - 0.1
    }
    this.tight = damp(this.tight, low ? 1 : 0, TIGHT_LAMBDA, dt)
    // 覗く銃 (距離 0) はそのまま。それ以外は低い天井の下で頭のすぐ後ろへ
    const wantDistance = target.distance > 0 ? target.distance + (Math.min(target.distance, TIGHT_DISTANCE) - target.distance) * this.tight : target.distance
    this.distance = damp(this.distance, wantDistance, AIM_LAMBDA, dt)
    /*
     * 腰だめの肩のずれは**いま持っている銃の構えと同じ**にする。カメラを構えの
     * 線の上に置くのが目的なので、銃ごとに違う肩のずれ (weapons.ts の aimShoulder)
     * に追従させる。覗く銃 (shoulder 0) なら真後ろ。URL で ?cams= が来ていればそれ
     */
    // 低い天井の下では肩越しをやめて頭の真後ろ (主観寄り)
    const shoulder = (this.aiming || HIP_SHOULDER_TUNED !== null ? target.shoulder : this.aimView.shoulder) * (1 - this.tight) * this.shoulderSide
    this.shoulder = damp(this.shoulder, shoulder, AIM_LAMBDA, dt)
    this.lift = damp(this.lift, target.lift * (1 - this.tight), AIM_LAMBDA, dt)
    this.pitchDown = damp(this.pitchDown, target.pitchDown, AIM_LAMBDA, dt)
    this.leanOffset = damp(this.leanOffset, this.leanTarget, AIM_LAMBDA, dt)
    if (this.holdDistance > 0) {
      // 線が右へ動けば左を向く (yaw が増えると左)、上へ動けば下を向く
      this.yaw += Math.atan((this.shoulder - this.heldShoulder) / this.holdDistance)
      this.pitch = Math.min(MAX_PITCH, Math.max(MIN_PITCH, this.pitch - Math.atan((this.lift - this.heldLift) / this.holdDistance)))
      this.heldShoulder = this.shoulder
      this.heldLift = this.lift
      if (Math.abs(this.shoulder - shoulder) < 1e-4 && Math.abs(this.lift - target.lift) < 1e-4) this.holdDistance = 0
    }

    const fov = damp(this.fov, target.fov, AIM_LAMBDA, dt)
    if (Math.abs(fov - this.fov) > 1e-4) {
      this.fov = fov
      this.camera.fov = fov
      this.camera.updateProjectionMatrix()
    }

    this.computeDesired(player, world, dt)

    const p = this.camera.position
    p.set(
      damp(p.x, this.desired.x, POSITION_LAMBDA, dt),
      damp(p.y, this.desired.y, POSITION_LAMBDA, dt),
      damp(p.z, this.desired.z, POSITION_LAMBDA, dt),
    )
    this.camera.rotation.copy(this.lookEuler)
  }

  setAspect(aspect: number): void {
    this.camera.aspect = aspect
    this.camera.updateProjectionMatrix()
  }

  /** euler / viewDir / pivot / desired を現在の yaw・pitch とキャラ位置から更新する */
  private computeDesired(player: Soldier, world: CameraWorld | undefined, dt: number): void {
    const yaw = this.aimYaw
    this.euler.set(this.aimPitch, yaw, 0)
    this.viewDir.set(0, 0, -1).applyEuler(this.euler)
    this.lookEuler.set(this.aimPitch - this.pitchDown, yaw, 0)

    // 肩オフセットは水平方向のみ (pitch で肩越しの左右がブレないように)
    const rightX = Math.cos(yaw)
    const rightZ = -Math.sin(yaw)
    const base = player.position
    /*
     * 足元の高さは**均してから使う**。
     *
     * 階段を上がると足元が 1 段ぶん (0.25m) 一気に飛ぶ。そのまま視点にすると、
     * 段のたびに画面が跳ねて狙えない。**大きく動いたときは追いつかせる** —
     * 落下や湧き直しまで均すと、落ちている間ずっと視点が遅れる。
     */
    if (Math.abs(base.y - this.footY) > STEP_SNAP) this.footY = base.y
    else this.footY = damp(this.footY, base.y, STEP_LAMBDA, dt)
    const footY = this.footY
    const pivotY = footY + this.currentViewHeight + this.lift
    this.centerPivot.set(base.x, pivotY, base.z)
    /*
     * **肩の側が壁なら、肩越しを縮める。** 肩オフセットは体の中心から右へ 0.40m
     * (構え) なので、右に壁があると注視点そのものが壁の中に入り、そこから引いた
     * カメラも壁の中 — 壁の裏が映る。中心から肩の向きへ線を引いて、壁までの
     * 距離 (カメラの球ぶんを引く) までしか肩を出さない
     */
    // 左肩 (負) でも同じく測る。向き (sign) と量 (reach) に分けて、出す向きの壁で縮める
    const wantedSide = this.shoulder + this.leanOffset
    const sign = wantedSide < 0 ? -1 : 1
    const wantedReach = Math.abs(wantedSide)
    let reach = wantedReach
    if (world && reach > 0) {
      this.sideDir.set(rightX * sign, 0, rightZ * sign)
      const free = world.distanceToObstruction(this.centerPivot, this.sideDir, reach + CAMERA_RADIUS)
      reach = Math.max(0, Math.min(reach, free - CAMERA_RADIUS))
    }
    // 肩越しがどれだけ潰されたか (0 = そのまま / 1 = 体の真後ろ)。体を薄くする量に使う
    this.sideCollapse = wantedReach > 0.05 ? 1 - reach / wantedReach : 0
    const side = reach * sign
    this.pivot.set(base.x + rightX * side, pivotY, base.z + rightZ * side)

    // 視線の逆方向へ distance だけ引いた位置がカメラの定位置。
    // 途中に壁があればそこまでしか引かない。
    this.back.copy(this.viewDir).negate()
    // 梯子の上では寄りも均す。輪の桟で寄り引きを繰り返さないため
    this.occludedDistance = this.resolveDistance(world, dt, player.onLadder, footY)
    const pulled = Math.max(0, Math.min(1, (CROWD_NEAR - this.occludedDistance) / (CROWD_NEAR - MIN_OCCLUDED_DISTANCE)))
    const crowdTarget = Math.max(this.sideCollapse, pulled)
    this.crowd = dt > 0 ? damp(this.crowd, crowdTarget, CROWD_LAMBDA, dt) : crowdTarget
    this.desired.copy(this.pivot).addScaledVector(this.back, this.occludedDistance)
    // 床の上に置く。足元の床 (上の階でも) から MIN_CAMERA_Y。足元の床に当たった線は寄せない (resolveDistance) ので、
    // 見上げた時はここで持ち上がる
    const floorY = Math.max(this.minY, footY + MIN_CAMERA_Y)
    if (this.desired.y < floorY) this.desired.y = floorY
    /*
     * 線の脇の壁から離す。near 平面の四隅が壁に入ると画面の端から裏が見える。
     *
     * **押し出しは均す。** 車と壁の間のような狭い所では、押し出しが毎コマ別の面
     * (車の車輪・壁・車体) に当たって答えが跳び、カメラが暴れた (2026-10-06
     * 建物 31 と車の間で構えると)。押された量を覚えて均しながら足す。均した位置が
     * まだ面の中なら、その分だけは即座に押す (壁の裏は 1 コマも見せない)
     */
    if (world) {
      this.pushed.copy(this.desired)
      world.pushOut(this.pushed, CAMERA_RADIUS)
      this.pushed.sub(this.desired)
      if (dt > 0) {
        this.pushOffset.set(
          damp(this.pushOffset.x, this.pushed.x, PUSH_LAMBDA, dt),
          damp(this.pushOffset.y, this.pushed.y, PUSH_LAMBDA, dt),
          damp(this.pushOffset.z, this.pushed.z, PUSH_LAMBDA, dt),
        )
      } else {
        this.pushOffset.copy(this.pushed)
      }
      this.desired.add(this.pushOffset)
      world.pushOut(this.desired, CAMERA_RADIUS)
    }
  }

  /**
   * 遮蔽を考慮したカメラまでの距離。
   *
   * 2 本引く。1 本目は pivot (肩越しの注視点) から。ここは弾道の始点でもあるので、
   * 「カメラから見えているのに撃つと手前の壁に当たる」が起きない。
   *
   * 2 本目は肩オフセットを乗せない体の中心から。壁に右肩を付けると pivot 自体が
   * 壁の内側へ入り、面の裏からは当たらないので 1 本目がすり抜ける。
   * 中心から引けばその状況でも壁を捉えられる。
   */
  private resolveDistance(
    world: CameraWorld | undefined,
    dt: number,
    /** 梯子を登っている最中か。**囲まれているので寄りも均す** */
    onLadder: boolean,
    /** 足元の高さ (均した値)。足元の床に当たった線を寄りに数えないため */
    footY: number,
  ): number {
    if (!world) return this.distance

    /*
     * **線を太くする。** 中心 1 本だと、線は通るのに球 (半径 0.2) が脇の物に
     * 掠って押し出しに回り、押し出しは毎コマ別の面に当たって暴れる。球の縁に
     * 当たる 4 本を足して、脇の物にも寄り (こちらは均してある) で止まる
     */
    this.rayRight.crossVectors(this.back, UP)
    if (this.rayRight.lengthSq() < 1e-6) this.rayRight.set(1, 0, 0)
    this.rayRight.normalize().multiplyScalar(CAMERA_RADIUS * 0.8)
    this.rayUp.crossVectors(this.rayRight, this.back).normalize().multiplyScalar(CAMERA_RADIUS * 0.8)
    let blocked = Math.min(
      world.distanceToObstruction(this.pivot, this.back, this.distance),
      world.distanceToObstruction(this.centerPivot, this.back, this.distance),
    )
    for (const [sx, sy] of RAY_RING) {
      this.rayFrom.copy(this.pivot).addScaledVector(this.rayRight, sx).addScaledVector(this.rayUp, sy)
      blocked = Math.min(blocked, world.distanceToObstruction(this.rayFrom, this.back, this.distance))
    }
    /*
     * **壁より向こうへは置かない。** 寄れる最短 (MIN_OCCLUDED_DISTANCE) で止めていた頃は、後ろの壁が
     * それより近いとカメラが壁の中・向こうへ出た。厚い壁は押し出し (pushOut) が戻すが、**薄い壁
     * (面を押し出しただけの壁) は表と裏の両方に触れて押す向きが打ち消し合い、中に残った**
     * (2026-11-03 本人「UU にてカメラが壁の中に入る時が多々ある」)。壁が近いときは壁の手前
     * (球の半径ぶん) まで詰める — 頭の中に入る近さでも、体は寄りで薄くなる (crowd)
     */
    /*
     * **足元の床に当たった線は寄せない。** しゃがんで見上げると、後ろへ引く線が足元の床へ刺さって
     * カメラが体へ寄り、体が薄くなった (crowd) — 構えているだけで後頭部が透けた (2026-11-20 本人
     * 「chrouch してるときの aim でも体透けるの？それは雑魚すぎる」)。床より下へは置かず、
     * computeDesired が床の上 (footY + MIN_CAMERA_Y) へ持ち上げる。床の高さ (足元 + FLOOR_HIT) を
     * 越えて当たった物 (壁・箱) だけを寄りに数える
     */
    if (this.back.y < -0.05 && blocked < this.distance) {
      const hitY = this.pivot.y + this.back.y * blocked
      if (hitY <= footY + FLOOR_HIT) blocked = this.distance
    }
    const safe = blocked - OCCLUSION_PADDING
    const target =
      blocked >= this.distance
        ? this.distance
        : safe >= MIN_OCCLUDED_DISTANCE
          ? safe
          : Math.max(CLOSEST_DISTANCE, Math.min(MIN_OCCLUDED_DISTANCE, blocked - CAMERA_RADIUS))

    if (dt <= 0) return target

    /*
     * 梯子の上は**どちら向きにも均す。**
     *
     * 落下防止の輪の桟が次々と光線を横切るので、寄りを即座にすると
     * 登っている間ずっと寄り引きを繰り返す。均せば桟 1 本ぶんの遮りは
     * 動きにならず、塔の面のように当たり続ける物にはちゃんと寄る。
     */
    if (onLadder) return damp(this.occludedDistance, target, OCCLUSION_LADDER_LAMBDA, dt)

    // 寄るときは即座。遅らせると、遅れている間そのまま壁を突き抜けて見える。
    if (target <= this.occludedDistance) return target
    return damp(this.occludedDistance, target, OCCLUSION_RELEASE_LAMBDA, dt)
  }
}
