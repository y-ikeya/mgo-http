import { describe, expect, test } from 'bun:test'
import practice from '../../public/stages/practice.json'
import { CRAWL_HEAD_HEIGHT } from './actMotion.generated'
import { BODY_RADIUS, FLAT_STAGE, STEP_UP, moveOn, standAt, type Stage } from './stage'

const stage = practice as unknown as Stage
const STAND = 1.65
// 伏せの当たり判定の高さ: 這う型で測った頭の高さ + 頭の上の余り 0.15 (control.ts の bodyHeight)
const PRONE = CRAWL_HEAD_HEIGHT + 0.15
const G = 0.1
/** (x, z) から (toX, toZ) の向きへ、0.05m ずつ歩く (1 コマぶん。止まった所から次を出す)。止まったらそこまで */
function walk(fromX: number, fromZ: number, toX: number, toZ: number, height = STAND, y = G) {
  let at = { x: fromX, y, z: fromZ }
  const length = Math.hypot(toX - fromX, toZ - fromZ)
  const dx = ((toX - fromX) / length) * 0.05
  const dz = ((toZ - fromZ) / length) * 0.05
  for (let i = 0; i < Math.ceil(length / 0.05); i++) {
    const m = moveOn(stage, at.x, at.y, at.z, at.x + dx, at.z + dz, height)
    at = { x: m.x, y: m.y, z: m.z }
  }
  return at
}
/** 坂の x の中心 (three の座標。Blender の x を裏返す) */
const slopeX = (deg: number) => {
  const s = stage.solids.find((o) => o.name === `concrete_slope_${deg}`)!
  return (s.min[0] + s.max[0]) / 2
}

describe('ステージ (練習ステージの json)', () => {
  test('何も無い床は高さ 0 のまま歩ける', () => {
    expect(moveOn(FLAT_STAGE, 0, 0, 0, 1, 1, STAND)).toEqual({ x: 1, y: 0, z: 1, stoppedBy: null, airborne: false })
  })

  test('湧く所は地面の上 (0.1m)', () => {
    expect(stage.spawn.y).toBeCloseTo(G)
  })

  test('15°・30°・45° の坂は床 (3.0m) まで登れる。65° は登れない (壁と同じ)', () => {
    for (const deg of [15, 30, 45]) expect(walk(slopeX(deg), 0, slopeX(deg), 18).y).toBeCloseTo(G + 3, 1)
    const steep = walk(slopeX(65), 0, slopeX(65), 18)
    expect(steep.y).toBeCloseTo(G)
    expect(steep.z).toBeLessThan(13)
  })

  test('階段 (0.25m × 12 段) で床まで上がれる', () => {
    // 階段は床の西 (Blender の x < -12) = three の x > 12、奥行きは Blender の y 18..20
    expect(walk(18, 19, 11, 19).y).toBeCloseTo(G + 3, 1)
  })

  test('跳び越える壁 (0.5m) には歩いて当たって止まる。体の半径 (0.35m) だけ手前', () => {
    const wall = stage.solids.find((o) => o.name === 'concrete_vault_050')!
    const x = (wall.min[0] + wall.max[0]) / 2
    const stopped = walk(x, wall.min[2] - 2, x, wall.max[2] + 2)
    expect(stopped.z).toBeLessThanOrEqual(wall.min[2] - 0.35)
    expect(stopped.z).toBeGreaterThan(wall.min[2] - 0.35 - 0.06)
  })

  test('床 (3m) の縁から出ると、丸い底が角を滑って少し下がり、体の半径より外へ出たら宙に浮く (落とすのは control)', () => {
    const top = walk(slopeX(30), 0, slopeX(30), 18)
    // 縁 (z 22) から中心が 0.2m 出た所: 底が角に触れて、上面より少し低い (体はカプセル)
    const rolling = moveOn(stage, top.x, top.y, 21.95, top.x, 22.2, STAND)
    expect(rolling.airborne).toBe(false)
    expect(rolling.y).toBeLessThan(top.y - 0.03)
    expect(rolling.y).toBeGreaterThan(top.y - BODY_RADIUS)
    const m = moveOn(stage, top.x, rolling.y, 22.2, top.x, 22.4, STAND)
    expect(m.airborne).toBe(true)
    expect(m.y).toBeCloseTo(rolling.y)
  })

  test('段差 (0.25m) へ近づくと、丸い底が角に乗って少しずつ上がる', () => {
    const step = stage.solids.find((o) => Math.abs(o.max[1] - o.min[1] - STEP_UP) < 0.02 && o.min[1] < 0.2)
    if (!step) return
    const x = (step.min[0] + step.max[0]) / 2
    const heights = [0.3, 0.2, 0.1, 0.0].map((gap) => standAt(stage, x, step.min[2] - gap, step.min[1]))
    for (let i = 1; i < heights.length; i++) expect(heights[i]!).toBeGreaterThanOrEqual(heights[i - 1]!)
    expect(heights[1]!).toBeGreaterThan(step.min[1])
    expect(heights[1]!).toBeLessThan(step.max[1])
  })

  test('伏せてしか通れない通路: 立っては入れない、伏せれば通り抜ける', () => {
    const roof = stage.solids.find((o) => o.name === 'concrete_crawl_roof')!
    const x = (roof.min[0] + roof.max[0]) / 2
    const standing = walk(x, roof.min[2] - 2, x, roof.max[2] + 2)
    expect(standing.z).toBeLessThan(roof.min[2])
    const prone = walk(x, roof.min[2] - 2, x, roof.max[2] + 2, PRONE)
    expect(prone.z).toBeGreaterThan(roof.max[2] + 1.9)
  })
})

describe('ステージで詰まらない', () => {
  test('坂の横腹に沿って奥へ歩いて当たっても、離れる向きへは動ける', () => {
    const slope = stage.solids.find((o) => o.name === 'concrete_slope_30')!
    // 坂の横 (x の小さい側) に体半分かかった所で、坂が高くなった所
    const x = slope.min[0] - 0.01
    const z = (slope.min[2] + slope.max[2]) / 2
    const away = moveOn(stage, x, G, z, x - 0.05, z, STAND)
    expect(away.x).toBeCloseTo(x - 0.05)
    const into = moveOn(stage, x, G, z, x + 0.05, z, STAND)
    expect(into.x).toBeCloseTo(x)
  })
})
