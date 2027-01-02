import { describe, expect, test } from 'bun:test'
import { firstLoadout } from './loadout'
import { Player } from '../domain/player'
import { handle, start, type Command, type Control } from './control'
import { AIM_LOOK_SCALE, AIM_VIEW, FIRST_CAMERA, HIP_VIEW, MAX_PITCH, MIN_CAMERA_Y, PRONE_AIM_VIEW, VIEW_CLEARANCE, VIEW_HEIGHT, eyepointOf, follow, turn, viewOf } from './camera'

const run = (c: Control, ...cmds: Command[]) => cmds.reduce((at, cmd) => handle(at, cmd).control, c)
const standing = () => start(Player.spawn(firstLoadout())).player
const aimed = () => run(start(Player.spawn(firstLoadout())), { type: 'aim', held: true }).player
const proneAimed = () => run(start(Player.spawn(firstLoadout())), { type: 'stance', stance: 'prone' }, { type: 'actDone' }, { type: 'aim', held: true }).player
const body = { x: 2, y: 0, z: 5 }
const head = { x: 2.1, y: 1.5, z: 5.2 }
/** 十分に時間を進めて、目標に落ち着かせる */
const settle = (player: Player, h = head) => Array.from({ length: 200 }).reduce<typeof FIRST_CAMERA>((c) => follow(c, player, h, 0, 0.05), follow(FIRST_CAMERA, player, h, 0, 0))

describe('カメラ', () => {
  test('構えと姿勢で寄り・肩越しが決まる (mgo の値)', () => {
    expect(viewOf(standing())).toBe(HIP_VIEW)
    expect(viewOf(aimed())).toBe(AIM_VIEW)
    expect(viewOf(proneAimed())).toBe(PRONE_AIM_VIEW)
  })

  test('回す: 構えている間は小さく回る。見上げは限りまで', () => {
    expect(turn(FIRST_CAMERA, 0.1, 0, false).yaw).toBeCloseTo(0.1)
    expect(turn(FIRST_CAMERA, 0.1, 0, true).yaw).toBeCloseTo(0.1 * AIM_LOOK_SCALE)
    expect(turn(FIRST_CAMERA, 0, 5, false).pitch).toBe(MAX_PITCH)
    expect(turn(FIRST_CAMERA, 0, 0, false)).toBe(FIRST_CAMERA)
  })

  test('腰だめ: 体の原点の上、頭の実測 + 0.1m を見て、右肩 0.4m から 3m 後ろ', () => {
    const c = settle(standing())
    const e = eyepointOf(c, body)
    expect(e.pivot.y).toBeCloseTo(head.y + VIEW_CLEARANCE)
    // yaw 0 は +z を見る。右は -x
    expect(e.pivot.x).toBeCloseTo(body.x - HIP_VIEW.shoulder)
    expect(e.pivot.z).toBeCloseTo(body.z)
    expect(e.eye.z).toBeCloseTo(body.z - HIP_VIEW.distance)
    expect(e.fov).toBeCloseTo(HIP_VIEW.fov)
  })

  test('腰だめは頭の揺れを追わない (走る型で画面が揺れない)', () => {
    const c = settle(standing())
    const swayed = follow(c, standing(), { ...head, x: head.x + 0.2 }, 0, 0.05)
    expect(eyepointOf(swayed, body).eye.x).toBeCloseTo(eyepointOf(c, body).eye.x)
  })

  test('構え: 頭の骨の前後左右、姿勢ごとの高さ、1.35m 後ろ', () => {
    const c = settle(aimed())
    const e = eyepointOf(c, body)
    expect(e.pivot.y).toBeCloseTo(VIEW_HEIGHT.stand + AIM_VIEW.lift)
    expect(e.pivot.z).toBeCloseTo(head.z)
    expect(e.eye.z).toBeCloseTo(head.z - AIM_VIEW.distance)
    expect(e.fov).toBeCloseTo(AIM_VIEW.fov)
  })

  test('見上げても床から 0.4m より下に潜らない', () => {
    const c = turn(settle(standing()), 0, 1, false)
    expect(eyepointOf(c, body).eye.y).toBe(body.y + MIN_CAMERA_Y)
  })
})
