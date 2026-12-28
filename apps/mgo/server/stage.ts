/**
 * ステージの形。**サーバーも同じ箱を読む。**
 *
 * 遮蔽の判定も、物がぶつかる面も、これが無いと決められない。glb は解析せず、
 * 書き出しのときに一緒に書かれる json を読む — 片方だけ古い形を見る、が
 * 起きない。
 *
 * --- 1 枚ではなくなった ---
 * 長らく stage.json 1 枚を起動時に読んで、module の定数として全員が見ていた。
 * ステージが増えた時点でそれは通らない — **部屋ごとに違う地形**を見るし、
 * 行き先では試合ごとに切り替わる (domain/stage の Rotation)。
 *
 * ここは名前で引ける表にして、**どれを見るかは部屋が持つ** (server/world.ts)。
 * 読むのは起動時に 1 回だけで、切り替わっても読み直さない。
 */

import { STAGES, type Spot, type StageName, type Zone } from '../src/domain/stage'
import type { Team } from '../src/domain/player/player'
import { arenaHalfOf } from '../src/sim/judge/motioncheck'
import { boxSolid } from '../src/sim/judge/ballistic'
import {
  OPEN_SIGHT,
  boxSight,
  cameraBlockers,
  sightBlockers,
  solidBlockers,
  type SightBlocker,
  type SolidWorld,
  type StageBox,
} from '../src/sim/space/vision'
import { decodeStageMesh, meshSubset, MESH_EYE, MESH_BULLET, MESH_PLAYER, MESH_CAMERA, MESH_THROWN } from '../src/sim/space/stagemesh'
import type { CameraBlocker } from '../src/sim/space/eyepoint'
import { TriangleBvh } from '../src/sim/space/bvh'

/**
 * 1 枚ぶんの地形。**用途で 2 つに分ける。**
 *
 * 遮蔽 (sight) と、物がぶつかる面 (solid) は別の集合になる。当たり判定専用の
 * ブロックは視線を止めないので遮蔽から外れるが、手榴弾はそこで跳ねる。
 * 逆に見えない壁は視線を止めるだけで物は通る。
 */
export interface Terrain {
  name: StageName
  /**
   * 視線を止める形。**三角の網。**
   *
   * 箱で持っていた頃は、メッシュを包む直方体を判定に使っていたので**見えて
   * いる形と当たる形が違った** — 手すりの上を撃っているのに止められる、が
   * 起きる。三角なら見た目と一致する (sim/space/bvh.ts)。
   *
   * 読めなければ素通しの世界 (OPEN_SIGHT)。**遮蔽なしで動く** (位置は全員へ
   * 配られる)。
   */
  sight: SightBlocker
  /**
   * 人が止まる箱。**足音の材質と、三角が無いステージの移動の検査に。**
   *
   * 押し戻し (円柱を動かす) は客の仕事で、こちらは申告の検算だけ。
   */
  solid: StageBox[]
  /**
   * 人が止まる三角。**移動の検査 (壁を抜けたか) はこれで見る。**
   *
   * 客の押し戻しと同じ集合 (書き出しの PLAYER_BIT)。箱で見ていた頃は、
   * 円柱の塔の外接の角に伏せた人が「塔を抜けた」で弾かれ続けた
   * (sim/judge/motioncheck.ts の checkMoveOnMesh)。無ければ null で、箱に戻る。
   */
  body: SolidWorld | null
  /**
   * 投げた物がぶつかる形。**三角の網。**
   *
   * 箱で跳ねていた頃は、メッシュを包む直方体で跳ね返っていた — **手すりの
   * 無い側の空中で跳ね返る。** 弾が当たる面と同じ集合を使う (書き出しの
   * BULLET_BIT)。手すりを弾がすり抜けるなら、投げた物もすり抜けるほうが揃う。
   */
  thrown: SolidWorld
  /**
   * カメラが入れない面。**網があれば網 (CAMERA の印)、無ければ箱。**
   *
   * 画面のカメラは網で寄せている。箱は建物を外接で包むので、凹んだ所では
   * 画面と審判でカメラの位置が食い違う (sim/space/eyepoint.ts の CameraBlocker)
   */
  camera: CameraBlocker
  /** 遊べる範囲の半分 (m)。**箱の外接から出す** — 広げた分が場外にならないように */
  arenaHalf: number
  /** 基地。書き出しが blend の meta_*base* から写した物。無ければ表 (STAGES) へ落ちる */
  bases: Partial<Record<Team, Spot>>
  /** TSNE のターゲットの置き場所。書き出しが blend の空 target* から写した物。無ければ表 (STAGES) へ落ちる */
  tsneTargets: Spot[]
  /** CAP の target の置き場所 (blend の meta_cap_target*)。無いステージでは CAP の決まりは働かない */
  capTargets: Spot[]
  /** CAP の設置ポイント。**その陣営が運び込む所** (blend の meta_cap_base_blue / _red) */
  capGoals: Partial<Record<Team, Zone>>
  /** 空のダンボール (stage.json の fx の cbox)。触れたら揺らす (arms/cbox.ts) */
  cboxes: CboxProp[]
}

/** 空のダンボール 1 つ。位置は床の上 (箱の底)、向きは three の Y 回り */
export interface CboxProp {
  x: number
  y: number
  z: number
  yaw: number
  size: number
}

/** 地形が読めなかったときの姿。**対戦は成立する** (全員が全員を見られる) */
function bare(name: StageName): Terrain {
  return {
    name,
    sight: OPEN_SIGHT,
    solid: [],
    body: null,
    thrown: boxSolid([]),
    camera: [],
    arenaHalf: Number.POSITIVE_INFINITY,
    bases: {},
    tsneTargets: STAGES[name].tsneTargets ?? [],
    capTargets: [],
    capGoals: {},
    cboxes: [],
  }
}

async function load(name: StageName): Promise<Terrain> {
  // **地形なしで立てる。** ドメインルールの試験にステージを噛ませない、というだけの環境変数。
  //
  // 試験は長らく「建物の外の開けた場所」に人を置いて、遮蔽を避けながら
  // 点数や残機を見ていた。避け方はステージの形に依存するので、**地図を
  // 描き替えるたびに、地形と関係ない試験が 15 本まとめて落ちる**。
  if (process.env.MGO2_NO_STAGE === '1') return bare(name)

  const path = new URL(`../../../packages/assets/models/stage_${name}.json`, import.meta.url)
  try {
    const data = (await Bun.file(path).json()) as {
      boxes: StageBox[]
      bases?: Partial<Record<Team, Spot>>
      tsneTargets?: Spot[]
      capTargets?: Spot[]
      capGoals?: Partial<Record<Team, Zone>>
      fx?: { kind: string; x: number; y: number; z: number; size: number; yaw?: number }[]
    }
    const solid = solidBlockers(data.boxes)
    const half = arenaHalfOf(solid)
    const mesh = await loadMesh(name)
    const sight = mesh ? mesh.sight : boxedSight(name, data.boxes)
    const thrown = mesh ? mesh.thrown : boxSolid(solid)
    const body = mesh ? mesh.body : null
    console.info(
      `ステージ ${name}: 三角 視線 ${sizeOf(sight)} 枚 / 物 ${sizeOf(thrown)} 枚 / ` +
        `人が止まる箱 ${solid.length} 個 / 範囲 ±${half.toFixed(1)}m`,
    )
    return {
      name,
      sight,
      thrown,
      body,
      solid,
      camera: mesh && mesh.camera.size > 0 ? mesh.camera : cameraBlockers(data.boxes),
      arenaHalf: half,
      bases: data.bases ?? {},
      tsneTargets: data.tsneTargets?.map(({ x, y, z }) => ({ x, y, z })) ?? STAGES[name].tsneTargets ?? [],
      capTargets: data.capTargets ?? [],
      capGoals: data.capGoals ?? {},
      cboxes: (data.fx ?? [])
        .filter((f) => f.kind === 'cbox')
        .map((f) => ({ x: f.x, y: f.y, z: f.z, yaw: f.yaw ?? 0, size: f.size })),
    }
  } catch {
    console.warn(`stage_${name}.json が読めない。遮蔽の判定なしで動かす (位置は全員へ配られる)`)
    return bare(name)
  }
}

/** 木の大きさ。箱の包みなら 0 */
function sizeOf(world: SightBlocker | SolidWorld): number {
  return world instanceof TriangleBvh ? world.size : 0
}

/** 三角が無いステージは箱で遮る。**素通しにするよりずっとまし** */
function boxedSight(name: StageName, boxes: StageBox[]): SightBlocker {
  const boxed = sightBlockers(boxes)
  console.info(`ステージ ${name}: 三角がまだ無いので箱で遮る (${boxed.length} 個)`)
  return boxed.length > 0 ? boxSight(boxed) : OPEN_SIGHT
}

/**
 * 三角の網を読んで、**用途ごとに木を組む。** 起動時に 1 回だけ。
 *
 *     [uint32 枚数][float32 頂点 × 枚数×9][uint8 印 × 枚数]
 *
 * 印は「何を止めるか」。視線用と物用で別々の木を組む — 1 本の木に混ぜて
 * 引くたびに印を見ると、**枝を捨てられなくなる** (捨てた枝に別用途の面が
 * 混ざっているかもしれない)。
 *
 * json とは別の口から読む。**クライアントは json を落とす**ので、混ぜると
 * 遊ぶ人全員が 4MB を毎回落とすことになる。生の数値なので解析は要らない。
 *
 * 三角が無ければ null。呼ぶ側が箱へ戻る。
 */
async function loadMesh(
  name: StageName,
): Promise<{ sight: SightBlocker; camera: TriangleBvh; thrown: SolidWorld; body: SolidWorld } | null> {
  const path = new URL(`../../../packages/assets/models/stage_${name}.mesh.bin`, import.meta.url)
  try {
    const mesh = decodeStageMesh(await Bun.file(path).arrayBuffer())
    return {
      sight: new TriangleBvh(meshSubset(mesh, MESH_EYE)),
      camera: new TriangleBvh(meshSubset(mesh, MESH_CAMERA)),
      thrown: new TriangleBvh(meshSubset(mesh, MESH_BULLET | MESH_THROWN)),
      body: new TriangleBvh(meshSubset(mesh, MESH_PLAYER)),
    }
  } catch {
    return null
  }
}

/**
 * 全部のステージ。起動時に 1 回だけ読む。
 * 数が増えても、部屋が使うのはそのうち 1 枚。
 */
const TERRAINS: Record<StageName, Terrain> = Object.fromEntries(
  await Promise.all(
    (Object.keys(STAGES) as StageName[]).map(async (name) => [name, await load(name)] as const),
  ),
) as Record<StageName, Terrain>

export function terrainOf(name: StageName): Terrain {
  return TERRAINS[name] ?? bare(name)
}
