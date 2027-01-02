/**
 * ステージ。**固い物 (箱と坂) と梯子と湧く所** — 舞台の事実。three に依存しない。domain は持たない
 * (2027-01-01 本人「落下した結果の反応だけを domain は語る」)。application がここに問い合わせて位置を進め、
 * 要る事実 (落ちた高さ・縁の下までの高さ・梯子の上端) だけを domain に渡す。
 *
 * 形は Blender で作り、apps/alacarte/tools/stage/export_stage.py が json に書き出す (見た目の glb と一緒に)。
 * 座標は three と同じ (Y が上)。固い物は向きのそろった箱 (min・max)。坂 (slope) は、上の面が axis に沿って dir の向きへ
 * min.y から max.y まで直線で上がる楔。
 *
 * 値は mgo と同じ: 上がれる段差 0.25m (domain/player/moving.ts の STEP_UP)、体の半径 0.35m (PLAYER_RADIUS)、
 * 歩いて登れる坂は 60° まで (sim/space/meshworld.ts の WALKABLE_Y)
 */

export type Vec3 = readonly [number, number, number]

export interface Solid {
  readonly name: string
  readonly min: Vec3
  readonly max: Vec3
  readonly slope?: { readonly axis: 'x' | 'z'; readonly dir: 1 | -1 }
}

export interface StageLadder {
  readonly name: string
  readonly min: Vec3
  readonly max: Vec3
}

export interface Stage {
  readonly solids: readonly Solid[]
  readonly ladders: readonly StageLadder[]
  /** 湧く所と向き (rad、0 は +z) */
  readonly spawn: { readonly x: number; readonly y: number; readonly z: number; readonly facing: number }
}

/** 何も無い床 (高さ 0)。ステージを読む前・試験 */
export const FLAT_STAGE: Stage = { solids: [], ladders: [], spawn: { x: 0, y: 0, z: 0, facing: 0 } }

/** 足を乗せられる段差 (m)。これより高い縁は登れない (mgo の STEP_UP) */
export const STEP_UP = 0.25
/**
 * 歩いて降りられる段差 (m)。これより深い縁の先へ出ると、足元は宙に浮いたまま (airborne) — 落ちるのは control が
 * domain に「足場が無くなった」(walkOff) と伝えてから。着いた高さとの差を fell に渡す
 */
export const STEP_DOWN = 0.5
/** 体の半径 (m、mgo の PLAYER_RADIUS)。壁からこれだけ離れて止まる */
export const BODY_RADIUS = 0.35

/*
 * **はしご** (mgo の domain/stage/ladder.ts と同じ値・同じ決め方)。面の向きは持たず、どちら側からでも掴める。
 * 厚みの向きは形から取る (薄い方)。掴める所: 幅の中 (端は 0.25m 甘く)・面から LADDER_REACH 以内・縦の範囲の中
 */
export const LADDER_REACH = 0.85
/** 掴んだ時に面から離れて立つ距離 (m) */
export const LADDER_STANDOFF = 0.26
/**
 * 登り切った後、面の向こうへ立つ距離 (m)。体の半径 — 体の縁がはしごの面に触れる所。0.5m だと登り切る型の踏み直しの間に進む距離が
 * 長く、歩幅が大きすぎた (2027-01-03 本人「多分歩幅が大きすぎる」)
 */
export const LADDER_OVER = BODY_RADIUS

export interface LadderGrip {
  readonly ladder: StageLadder
  /** 掴んで立つ所と向き (はしごを向く) */
  readonly x: number
  readonly z: number
  readonly facing: number
  /** 登り切った後に立つ所 (面の向こう、上端の高さ) */
  readonly overX: number
  readonly overZ: number
}

/** (x, z)・足元 y・高さ height の体が掴めるはしご。無ければ null */
export function ladderAt(stage: Stage, x: number, y: number, z: number, height: number): LadderGrip | null {
  for (const ladder of stage.ladders) {
    if (y + height < ladder.min[1] || y > ladder.max[1]) continue
    // 厚みが x 向き (面が x を向く) なら、幅は z
    const thinX = ladder.max[0] - ladder.min[0] < ladder.max[2] - ladder.min[2]
    const along = thinX ? z : x
    const across = thinX ? x : z
    const alongMin = thinX ? ladder.min[2] : ladder.min[0]
    const alongMax = thinX ? ladder.max[2] : ladder.max[0]
    if (along < alongMin - 0.25 || along > alongMax + 0.25) continue
    const middle = thinX ? (ladder.min[0] + ladder.max[0]) / 2 : (ladder.min[2] + ladder.max[2]) / 2
    if (Math.abs(across - middle) > LADDER_REACH) continue
    const side = across >= middle ? 1 : -1
    const mid = (alongMin + alongMax) / 2
    const stand = middle + side * LADDER_STANDOFF
    const over = middle - side * LADDER_OVER
    // 向き: facing θ で前は (sinθ, cosθ)。はしごへ向かう = 居る側の逆
    const facing = thinX ? Math.atan2(-side, 0) : Math.atan2(0, -side)
    return thinX
      ? { ladder, x: stand, z: mid, facing, overX: over, overZ: mid }
      : { ladder, x: mid, z: stand, facing, overX: mid, overZ: over }
  }
  return null
}

/** 歩いて登れる坂の角度 (rad)。これより急な坂は壁と同じ (mgo の WALKABLE_Y = 0.5 は 60°) */
export const WALKABLE_SLOPE = (60 * Math.PI) / 180

const AXIS = { x: 0, z: 2 } as const

/** 坂が急すぎて登れないか */
function steep(solid: Solid): boolean {
  if (!solid.slope) return false
  const k = AXIS[solid.slope.axis]
  const run = solid.max[k] - solid.min[k]
  return Math.atan2(solid.max[1] - solid.min[1], run) > WALKABLE_SLOPE
}

/** (x, z) での上の面の高さ。足跡の外なら、一番近い足跡の中の点で測る。急な坂は一番高い所 (壁と同じ) */
export function surfaceAt(solid: Solid, x: number, z: number): number {
  if (!solid.slope || steep(solid)) return solid.max[1]
  const k = AXIS[solid.slope.axis]
  const at = Math.min(solid.max[k], Math.max(solid.min[k], k === 0 ? x : z))
  const t = (at - solid.min[k]) / (solid.max[k] - solid.min[k])
  const rise = solid.slope.dir === 1 ? t : 1 - t
  return solid.min[1] + (solid.max[1] - solid.min[1]) * rise
}

/** 足跡 (上から見た箱) を margin だけ広げて、その中か */
function over(solid: Solid, x: number, z: number, margin: number): boolean {
  return x >= solid.min[0] - margin && x <= solid.max[0] + margin && z >= solid.min[2] - margin && z <= solid.max[2] + margin
}

/** (x, z) で、高さ y から乗れる (段差 STEP_UP まで) 一番高い面。何も無ければ床 (0) */
export function groundAt(stage: Stage, x: number, z: number, y: number): number {
  let ground = 0
  for (const solid of stage.solids) {
    if (!over(solid, x, z, 0)) continue
    const top = surfaceAt(solid, x, z)
    if (top <= y + STEP_UP + 1e-6 && top > ground) ground = top
  }
  return ground
}

/*
 * **体はカプセル** (2027-01-03 本人「カプセルにしてみよう」)。横は半径 BODY_RADIUS の円柱 (blockedAt) で、底は同じ半径の半球。
 * 足元の高さは、体の中心の真下の面 (groundAt) ではなく、丸い底が物の面の縁に触れる高さで決める。縁から出る時は底が角を滑って
 * 少しずつ下がり (半径ぶん = 0.35m まで)、段差へ近づく時は少しずつ上がる。中心の真下だけで決めていた時は、薄い塀の上から
 * 1 コマで床まで下りて、体が塀にめり込んで引っかかった (本人「突っかかってる」「collider をつくってなめらかに転がれるようにするもの？」)
 */

/**
 * カプセルの体 (足元 y から段差 STEP_UP まで届く面) が (x, z) で乗る高さ。中心の真下の面 (groundAt) と、体の半径の内にある物の縁
 * (丸い底が触れる高さ = 上面 − 底の高さ × (1 − √(1 − (縁までの距離 / 半径)²))) の高い方。
 * 底の高さは半径と同じ (半球) だが、体が低くて収まらない時 (伏せ) は体の高さの半分の、上下に潰れた形
 * (2027-01-03 本人「prone の時の球はもっと扁平じゃない？上下が短い扁平」)
 */
/** カプセルの底 (丸い所) の高さ。半径と同じだが、体の高さの半分を超えない (伏せは上下に潰れる) */
export function bottomOf(height: number): number {
  return Math.min(BODY_RADIUS, height / 2)
}

export function standAt(stage: Stage, x: number, z: number, y: number, height = Infinity): number {
  const bottom = bottomOf(height)
  let ground = groundAt(stage, x, z, y)
  for (const solid of stage.solids) {
    const d = footprintDistance(solid, x, z)
    if (d === 0 || d >= BODY_RADIUS) continue
    const top = surfaceAt(solid, Math.min(solid.max[0], Math.max(solid.min[0], x)), Math.min(solid.max[2], Math.max(solid.min[2], z)))
    if (top > y + STEP_UP + 1e-6) continue
    const touch = top - bottom * (1 - Math.sqrt(1 - (d / BODY_RADIUS) ** 2))
    if (touch > ground) ground = touch
  }
  return ground
}

/**
 * 体 (足元 y、高さ height) を (x, z) に置くと、どれかの固い物に当たるか。体は半径 BODY_RADIUS の円柱。
 * 段差 STEP_UP までの面には乗れるので当たらない。頭の上の物 (下の面が体より高い) にも当たらない
 */
export function blockedAt(stage: Stage, x: number, z: number, y: number, height: number, from?: { readonly x: number; readonly z: number }): Solid | null {
  for (const solid of stage.solids) {
    // 既に重なっている物 (坂の横腹に沿って歩き、坂が高くなった所など) からは、離れる向きなら動ける。
    // 見ないと、どの向きへも「当たる」になって詰まった (2027-01-02 本人「いま stack してない？」)
    if (from && footprintDistance(solid, x, z) >= footprintDistance(solid, from.x, from.z) && blockedBy(stage, solid, from.x, from.z, y, height)) continue
    if (blockedBy(stage, solid, x, z, y, height)) return solid
  }
  return null
}

/** その 1 つの物に当たるか */
function blockedBy(stage: Stage, solid: Solid, x: number, z: number, y: number, height: number): boolean {
  if (!over(solid, x, z, BODY_RADIUS)) return false
  if (solid.min[1] >= y + height) return false
  // 体の縁が触れる点 (足跡の中で一番近い点) で測る。そこの足元 (ほかの物の面) から段差 STEP_UP までなら乗れる —
  // 坂を登り切る所では、体の中心はまだ坂の途中 (低い) でも、触れる点は坂の高い端で、床の縁と同じ高さ
  const cx = Math.min(solid.max[0], Math.max(solid.min[0], x))
  const cz = Math.min(solid.max[2], Math.max(solid.min[2], z))
  const top = surfaceAt(solid, cx, cz)
  return top > footAt(stage, solid, cx, cz, y) + STEP_UP + 1e-6
}

/** 上から見て、足跡 (箱) までの距離 (中なら 0) */
function footprintDistance(solid: Solid, x: number, z: number): number {
  const dx = Math.max(solid.min[0] - x, 0, x - solid.max[0])
  const dz = Math.max(solid.min[2] - z, 0, z - solid.max[2])
  return Math.hypot(dx, dz)
}

/** 触れる点 (cx, cz) の足元の高さ。その物のほかで、体の高さ y から届く面 (体の半径ぶんの坂の上がりまで) の一番高い所。無ければ y */
function footAt(stage: Stage, except: Solid, cx: number, cz: number, y: number): number {
  let foot = y
  const reach = y + STEP_UP + BODY_RADIUS * Math.tan(WALKABLE_SLOPE)
  for (const other of stage.solids) {
    if (other === except || !over(other, cx, cz, 0)) continue
    const top = surfaceAt(other, cx, cz)
    if (top <= reach && top > foot) foot = top
  }
  return foot
}

/** (x, z) に立つ体 (足元 y) の頭の上の空き (m)。体の上にある一番低い物の下の面まで。何も無ければ Infinity */
export function headroomAt(stage: Stage, x: number, z: number, y: number): number {
  let room = Infinity
  for (const solid of stage.solids) {
    if (!over(solid, x, z, BODY_RADIUS) || solid.min[1] < y + STEP_UP) continue
    room = Math.min(room, solid.min[1] - y)
  }
  return room
}

/*
 * 跳び越え (mgo の soldier.ts vaultAhead と同じ線・同じ数)。**札は要らず、前にある物の高さで決まる**:
 * 前 (VAULT_REACHES) に上面が足元から VAULT_MIN〜VAULT_MAX の物があり、その上に体が通る隙間 (VAULT_HEADROOM) がある。
 *   枠のすぐ先 (VAULT_LANDING_NEAR) が同じ高さで立てる → 上へ乗る (up)
 *   越えた先 (VAULT_LANDING_FAR) が今の床と同じか低い → 跳び越える (over)。外へ跳び出すのも同じ
 *   どちらでもない → 跳ばない (着地する所が無い)
 * 前に何も無ければ跳ばない (2027-01-02 本人「いかなる時でも F 押して飛び越えられるのもおかしい」)
 */
export const VAULT_MIN = 0.3
export const VAULT_MAX = 1.2
const VAULT_REACHES = [0.4, 0.55, 0.7, 0.85, 1.0] as const
const VAULT_LANDING_NEAR = 0.8
const VAULT_LANDING_FAR = 1.3
const VAULT_HEADROOM = 1.0
/** 乗った先に要る高さ (m、mgo の PLAYER_HEIGHT) */
const STAND_ROOM = 1.8
/** 同じ高さとみなす差 (m) */
const SAME_LEVEL = 0.1

/** (x, z) の点で、高さ allow までの一番高い面。何も無ければ床 (0) */
function topAt(stage: Stage, x: number, z: number, allow: number): number {
  let top = 0
  for (const solid of stage.solids) {
    if (!over(solid, x, z, 0)) continue
    const h = surfaceAt(solid, x, z)
    if (h <= allow + 1e-6 && h > top) top = h
  }
  return top
}

/** 点 (x, z) の、高さ y から上の空き (体の幅でなく点で見る。mgo と同じ) */
function roomAt(stage: Stage, x: number, z: number, y: number): number {
  let room = Infinity
  for (const solid of stage.solids) {
    if (!over(solid, x, z, 0) || solid.min[1] < y + 1e-6) continue
    room = Math.min(room, solid.min[1] - y)
  }
  return room
}

/** 向き facing (rad、0 は +z) の前に跳べる物があるか。あれば越えるか乗るか (up) と、上面の高さ */
export function vaultAhead(stage: Stage, x: number, y: number, z: number, facing: number): { readonly up: boolean; readonly top: number; readonly edge: number; readonly far: number } | null {
  const fx = Math.sin(facing)
  const fz = Math.cos(facing)
  const allow = y + VAULT_MAX
  const okRise = (h: number) => h - y >= VAULT_MIN && h - y <= VAULT_MAX
  let top = Number.NaN
  let reach = 0
  for (const r of VAULT_REACHES) {
    const h = topAt(stage, x + fx * r, z + fz * r, allow)
    if (okRise(h)) {
      top = h
      reach = r
      break
    }
  }
  if (Number.isNaN(top)) return null
  if (roomAt(stage, x + fx * reach, z + fz * reach, top) < VAULT_HEADROOM) return null
  // 縁までの距離 (体の中心から)。点で手前から刻んで取り直す (mgo の VAULT_EDGE_STEP)
  let edge = reach
  for (let d = 0; d < reach; d += 0.05) {
    if (okRise(topAt(stage, x + fx * d, z + fz * d, allow))) {
      edge = d
      break
    }
  }
  // 向こう側の縁 (体の中心から)。跳び越える時、足が塀の上を通る間を application が見る
  let far = reach
  while (far < reach + VAULT_LANDING_FAR && okRise(topAt(stage, x + fx * (far + 0.05), z + fz * (far + 0.05), allow))) far += 0.05
  far += 0.05
  const nx = x + fx * (reach + VAULT_LANDING_NEAR), nz = z + fz * (reach + VAULT_LANDING_NEAR)
  const near = topAt(stage, nx, nz, allow)
  if (Math.abs(near - top) <= SAME_LEVEL && roomAt(stage, nx, nz, near) >= STAND_ROOM) return { up: true, top, edge, far }
  const fxp = x + fx * (reach + VAULT_LANDING_FAR), fzp = z + fz * (reach + VAULT_LANDING_FAR)
  const landing = topAt(stage, fxp, fzp, allow)
  if (landing <= y + STEP_UP && roomAt(stage, fxp, fzp, landing) >= STAND_ROOM) return { up: false, top, edge, far }
  return null
}

/*
 * 転がって物の上へ乗る (mgo には無い。2027-01-02 本人「腰くらいの object だったら roll で飛び乗れるようにして欲しい」)。
 * 転がって当たった物の上面が、足元から段差 (STEP_UP) を超えて ROLL_ONTO (腰の高さ) までで、上に転がる体が収まるなら乗れる。
 * **乗れるのは転がりの前半、跳び込んで手が地面に着くまで** (本人「roll 始めた手が地面につくまで」。control が型から測った時刻で見る)
 */
export const ROLL_ONTO = 1.0

/** (x, z) から (toX, toZ) へ転がって当たった物に乗れるなら、その上面の高さ。乗れなければ null */
export function rollOnto(stage: Stage, x: number, y: number, z: number, toX: number, toZ: number, height: number): number | null {
  const solid = blockedAt(stage, toX, toZ, y, height, { x, z })
  if (!solid) return null
  const cx = Math.min(solid.max[0], Math.max(solid.min[0], toX))
  const cz = Math.min(solid.max[2], Math.max(solid.min[2], toZ))
  const top = surfaceAt(solid, cx, cz)
  if (top - y <= STEP_UP || top - y > ROLL_ONTO + 1e-6) return null
  // 上に乗った体が、ほかの物 (天井・もっと高い物) に当たらないか
  if (blockedAt(stage, toX, toZ, top, height)) return null
  return top
}

export interface Moved {
  readonly x: number
  readonly y: number
  readonly z: number
  /** 壁に止められた (当たらない向きへ滑った時も)。進めた時は null */
  readonly stoppedBy: 'wall' | null
  /** 足元が STEP_DOWN より深い (縁から出た)。y は元の高さのまま */
  readonly airborne: boolean
}

/**
 * (x, y, z) から (toX, toZ) へ進む。**壁に当たったら、当たらない向きの分だけ滑って進む** (x だけ・z だけを試す)。
 * 足元は乗れる一番高い面に合わせる (坂・段)。STEP_DOWN より深い所へ出たら、高さはそのまま airborne を返す
 */
export function moveOn(stage: Stage, x: number, y: number, z: number, toX: number, toZ: number, height: number): Moved {
  let stoppedBy: Moved['stoppedBy'] = null
  const tryAt = (px: number, pz: number): { x: number; y: number; z: number; airborne: boolean } | null => {
    if (blockedAt(stage, px, pz, y, height, { x, z })) {
      stoppedBy = 'wall'
      return null
    }
    const ground = standAt(stage, px, pz, y, height)
    const airborne = ground < y - STEP_DOWN
    return { x: px, y: airborne ? y : ground, z: pz, airborne }
  }
  const at = tryAt(toX, toZ) ?? tryAt(toX, z) ?? tryAt(x, toZ)
  return at ? { ...at, stoppedBy: at.x === toX && at.z === toZ ? null : stoppedBy } : { x, y, z, stoppedBy, airborne: false }
}
