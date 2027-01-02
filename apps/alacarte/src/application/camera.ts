/**
 * カメラ。**どこから見ているか** — 向き (yaw・pitch) と、寄り・肩越し・高さ。three に依存しない。
 *
 * --- なぜ application に置くか ---
 * 三人称では、画面に映るものを決めているのはカメラの位置。「画面に映ったら見つかった」のように、カメラの位置が
 * 遊びの答えに効く時、判定は描画 (scene) からではなくここから位置を読む (mgo の sim/space/eyepoint.ts と同じ役)。
 * 2027-01-02 本人「今分けておいたほうがいい気がする」。
 *
 * 描画 (scene) はここが出した位置を three のカメラに当てるだけ。遅れてついて行く動きと、自分の体の骨から離す処理は
 * 描画の側 (mgo の camera.ts と同じ分け方)。
 *
 * **値は mgo の試合のカメラと同じ** (apps/mgo の sim/space/eyepoint.ts の HIP_CAMERA・AIM_CAMERA、presentation/scene/sense/camera.ts)。
 */
import type { Player, Stance } from '../domain/player'

/** 見る点からの引き (m)・右肩へのずれ (m)・見る点の上下 (m)・画角 (度) */
export interface View {
  readonly distance: number
  readonly shoulder: number
  readonly lift: number
  readonly fov: number
}

export interface Point {
  readonly x: number
  readonly y: number
  readonly z: number
}

/** 腰だめ (2027-01-02 本人「ちゃんと試合の時くらいカメラが寄って欲しい」) */
export const HIP_VIEW: View = { distance: 3.0, shoulder: 0.4, lift: 0, fov: 60 }
/** 構え。寄って肩越しになり、画角も狭くなる (本人「かまえてる時はしっかり肩越しになって」) */
export const AIM_VIEW: View = { distance: 1.35, shoulder: 0.4, lift: -0.08, fov: 38 }
/**
 * 伏せて構えた時。**頭のすぐ後ろ・肩の上から。** 伏せた体は頭から足まで 1.4m あり、立ちと同じ 1.35m 引くとカメラが脚の真上に来て、
 * 画面の下が脚とブーツで埋まった (2027-01-02 本人「なおってないって」)。試写で合わせた値 (mgo の値ではない)
 */
export const PRONE_AIM_VIEW: View = { distance: 0.75, shoulder: 0.3, lift: 0.22, fov: 38 }
/** 構えた時の見る点の高さ (m、姿勢ごと)。mgo の domain/player/stance.ts の VIEW_HEIGHT (止まっている時の値) */
export const VIEW_HEIGHT: Record<Stance, number> = { stand: 1.52, crouch: 1.04, prone: 0.21, hang: 1.52, ladder: 1.52 }
/** 腰だめの見る点の、頭の骨より上の高さ (m、mgo の soldier.ts の VIEW_CLEARANCE) */
export const VIEW_CLEARANCE = 0.1
/** 構えの切り替わりの速さ・高さの移る速さ (mgo の AIM_LAMBDA・STANCE_LAMBDA) */
export const AIM_LAMBDA = 11
export const STANCE_LAMBDA = 8
/** 構えている間は回す量を ×0.65 (mgo の AIM_SENSITIVITY_SCALE) */
export const AIM_LOOK_SCALE = 0.65
/** 見上げ・見下ろしの限り (rad、mgo の MIN_PITCH・MAX_PITCH) */
export const MIN_PITCH = -1.1
export const MAX_PITCH = 0.81
/** カメラが床へ潜らない下限 (m、mgo の MIN_CAMERA_Y) */
export const MIN_CAMERA_Y = 0.4

export interface Camera {
  /** 向き (rad、床の上で。0 は +z、+x へ回ると増える)。スティックの前はこの向き */
  readonly yaw: number
  /** 見上げ (正)・見下ろし (負) (rad) */
  readonly pitch: number
  /** 今の寄り・肩越し (構えが変わった時は目標へ均して移る) */
  readonly view: View
  /** 見る点の、床からの高さ (m) */
  readonly height: number
  /** 構えの重み (0 = 腰だめ・1 = 構え)。見る点を体の原点から頭の骨へ、高さを頭の実測から姿勢ごとの値へ移す */
  readonly aimWeight: number
  /** 頭の骨の位置 (舞台の上、m)。描画が測って渡す。まだ無ければ null */
  readonly head: Point | null
}

/** 初め。体の後ろから前 (+z) を見る */
export const FIRST_CAMERA: Camera = { yaw: 0, pitch: 0, view: HIP_VIEW, height: VIEW_HEIGHT.stand, aimWeight: 0, head: null }

const damp = (from: number, to: number, lambda: number, dt: number) => to + (from - to) * Math.exp(-lambda * dt)

/** 構えと姿勢で決まる寄り・肩越し */
export function viewOf(player: Player): View {
  if (!player.aiming) return HIP_VIEW
  return player.stance === 'prone' ? PRONE_AIM_VIEW : AIM_VIEW
}

/** 回す (rad)。左へ回すと yaw が増える。構えている間は AIM_LOOK_SCALE 倍。見上げ・見下ろしは限りまで */
export function turn(camera: Camera, yaw: number, pitch: number, aiming: boolean): Camera {
  if (yaw === 0 && pitch === 0) return camera
  const scale = aiming ? AIM_LOOK_SCALE : 1
  const next = Math.min(MAX_PITCH, Math.max(MIN_PITCH, camera.pitch + pitch * scale))
  return { ...camera, yaw: camera.yaw + yaw * scale, pitch: next }
}

/** 向きを決め直す (斜め・横から見る時など、向きを描画の側が決めている時) */
export function facing(camera: Camera, yaw: number): Camera {
  return yaw === camera.yaw ? camera : { ...camera, yaw }
}

/**
 * 時間が進んだ (秒)。寄り・肩越し・高さを目標へ均す。head は今の頭の骨の位置 (測れなければ null)、floor は足元の高さ。
 *
 * **腰だめは mgo の camera.ts と同じ**: 見る点の高さは頭の実測 + 0.1m (VIEW_CLEARANCE)。
 * 構えた時は姿勢ごとの値 (伏せて構えた時に、頭の揺れで照準が上下しないように)
 */
export function follow(camera: Camera, player: Player, head: Point | null, floor: number, dt: number): Camera {
  const want = viewOf(player)
  const first = camera.head === null
  const ease = (from: number, to: number, lambda: number) => (first ? to : damp(from, to, lambda, dt))
  const view = {
    distance: ease(camera.view.distance, want.distance, AIM_LAMBDA),
    shoulder: ease(camera.view.shoulder, want.shoulder, AIM_LAMBDA),
    lift: ease(camera.view.lift, want.lift, AIM_LAMBDA),
    fov: ease(camera.view.fov, want.fov, AIM_LAMBDA),
  }
  const aimWeight = ease(camera.aimWeight, player.aiming ? 1 : 0, AIM_LAMBDA)
  const still = VIEW_HEIGHT[player.stance]
  const measured = head ? head.y - floor + VIEW_CLEARANCE : still
  const height = ease(camera.height, measured + (still - measured) * aimWeight, STANCE_LAMBDA)
  return { ...camera, view, aimWeight, height, head: head ?? camera.head }
}

/** 視線の向き (単位ベクトル)。yaw 0・pitch 0 は +z */
export function viewDirection(yaw: number, pitch: number): Point {
  const c = Math.cos(pitch)
  return { x: Math.sin(yaw) * c, y: Math.sin(pitch), z: Math.cos(yaw) * c }
}

export interface Eyepoint {
  /** 見る点 (右肩へずらした後) */
  readonly pivot: Point
  /** カメラの位置 */
  readonly eye: Point
  /** 視線の向き */
  readonly direction: Point
  /** 画角 (度) */
  readonly fov: number
}

/**
 * カメラがどこから見ているか。body は体の原点 (舞台の上、床の高さ)。
 *
 * 見る点の前後左右は、腰だめは**体の原点** (mgo と同じ。頭の骨を追うと走る型の頭の揺れで画面が揺れた —
 * 2027-01-02 本人「かまえてない時のカメラの位置がちょっと気持ち悪い」)、構えた時は**頭の骨** (伏せた時に頭より 0.5m 後ろから見ないため)。
 * そこから右肩へずらし、視線の逆へ引く。床から MIN_CAMERA_Y より下には行かない
 */
export function eyepointOf(camera: Camera, body: Point): Eyepoint {
  const { view, aimWeight, head } = camera
  const direction = viewDirection(camera.yaw, camera.pitch)
  // 右は視線の右 (床の上で)。肩へのずれは水平だけ (見上げ・見下ろしで肩越しの左右がぶれないように)
  const rightX = -Math.cos(camera.yaw)
  const rightZ = Math.sin(camera.yaw)
  const atX = head ? body.x + (head.x - body.x) * aimWeight : body.x
  const atZ = head ? body.z + (head.z - body.z) * aimWeight : body.z
  const pivot = { x: atX + rightX * view.shoulder, y: body.y + camera.height + view.lift, z: atZ + rightZ * view.shoulder }
  const eye = {
    x: pivot.x - direction.x * view.distance,
    y: Math.max(body.y + MIN_CAMERA_Y, pivot.y - direction.y * view.distance),
    z: pivot.z - direction.z * view.distance,
  }
  return { pivot, eye, direction, fov: view.fov }
}
