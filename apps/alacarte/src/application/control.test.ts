import { describe, expect, test } from 'bun:test'
import { firstLoadout } from './loadout'
import { Player } from '../domain/player'
import { ROLL_HOLD, crawlSurge, handle, start, type Command, type Control } from './control'
import type { Stage } from './stage'
import { CRAWL_PUSH_PHASE, LADDER_TOP, RISE_PROFILE } from './actMotion.generated'
import practice from '../../public/stages/practice.json'

const run = (c: Control, ...cmds: Command[]) => cmds.reduce((acc, cmd) => handle(acc, cmd).control, c)
/** 立って走る速さ (m/s、domain の MOVE_SPEED。mgo と同じ) */
const RUN_SPEED = 2.74
const grenade = () => run(start(Player.spawn(firstLoadout())), { type: 'held', held: 'grenade' })

describe('操作の方針', () => {
  test('投げ終わり: 構えを押したままで残りがあれば、また振りかぶる', () => {
    const c = run(grenade(), { type: 'aim', held: true }, { type: 'actDone' }, { type: 'fire' }, { type: 'actDone' })
    expect(c.player.aiming).toBe(true)
    expect(c.player.act).toBe('windup')
    expect(c.player.left).toBe(2)
  })

  test('投げ終わり: 途中で構えを離していたら、構えは解ける', () => {
    const c = run(grenade(), { type: 'aim', held: true }, { type: 'actDone' }, { type: 'fire' }, { type: 'aim', held: false }, { type: 'actDone' })
    expect(c.player.aiming).toBe(false)
  })

  test('残りが 0 の投げる物は、押したままでも振りかぶらない', () => {
    let c = run(grenade(), { type: 'aim', held: true })
    for (let i = 0; i < 3; i++) c = run(c, { type: 'actDone' }, { type: 'fire' }, { type: 'actDone' })
    expect(c.player.left).toBe(0)
    expect(c.player.aiming).toBe(false)
    expect(run(c, { type: 'aim', held: true }).player.aiming).toBe(false)
  })

  test('銃は弾が 0 でも構えられる (狙うだけはできる)', () => {
    let c = run(start(Player.spawn(firstLoadout())), { type: 'aim', held: true })
    for (let i = 0; i < 30; i++) c = run(c, { type: 'fire' })
    c = run(c, { type: 'aim', held: false })
    expect(c.player.left).toBe(0)
    expect(run(c, { type: 'aim', held: true }).player.aiming).toBe(true)
  })

  test('ローリングは押すと 1 回転がる。転がり終わったら、押したままでも、また転がらない', () => {
    const c = run(start(Player.spawn(firstLoadout())), { type: 'roll', down: true })
    expect(c.player.act).toBe('roll')
    expect(run(c, { type: 'actDone' }).player.act).toBeNull()
  })

  test('ローリングを押したまま ROLL_HOLD 秒経つと、伏せて終わる (roll-hold-prone)。その前に離せば、始めた姿勢で終わる', () => {
    const ticks = (n: number): Command[] => Array.from({ length: n }, () => ({ type: 'tick', dt: 1 / 60 }) as const)
    for (const stance of ['stand', 'crouch'] as const) {
      const pressed = run(start(Player.spawn(firstLoadout()).change({ stance }).player), { type: 'roll', down: true })
      const held = run(pressed, ...ticks(Math.ceil(ROLL_HOLD * 60) + 1))
      expect(held.player.actEnds).toBe('prone')
      expect(run(held, { type: 'roll', down: false }, { type: 'actDone' }).player.stance).toBe('prone')
      const tapped = run(pressed, ...ticks(5), { type: 'roll', down: false }, ...ticks(60))
      expect(tapped.player.actEnds).toBe(stance)
      expect(run(tapped, { type: 'actDone' }).player.stance).toBe(stance)
    }
    // 越えた時の記録
    const before = run(start(Player.spawn(firstLoadout())), { type: 'roll', down: true }, ...ticks(Math.floor(ROLL_HOLD * 60) - 1))
    const crossing = ticks(3).reduce<{ c: Control; rules: string[] }>((acc, cmd) => {
      const r = handle(acc.c, cmd)
      return { c: r.control, rules: [...acc.rules, ...r.entry.reasons.map((x) => `${x.layer}:${x.rule}`)] }
    }, { c: before, rules: [] })
    expect(crossing.rules).toEqual(['application:roll-hold-prone'])
  })

  test('転がっている間に押した構えは、転がり終わってから効く', () => {
    const c = run(start(Player.spawn(firstLoadout())), { type: 'roll', down: true }, { type: 'motion', motion: 'still' }, { type: 'aim', held: true })
    expect(c.player.aiming).toBe(false)
    expect(run(c, { type: 'actDone' }).player.aiming).toBe(true)
  })
})

describe('記録 (どの層の、どの決まりで決まったか)', () => {
  const entryOf = (c: Control, cmd: Command) => handle(c, cmd).entry
  const why = (c: Control, cmd: Command) => entryOf(c, cmd).reasons.map((r) => `${r.layer}:${r.rule}`)

  test('伏せている時のローリングは domain が断る', () => {
    const prone = run(start(Player.spawn(firstLoadout())), { type: 'stance', stance: 'prone' }, { type: 'actDone' })
    expect(entryOf(prone, { type: 'roll', down: true }).outcome).toBe('refused')
    expect(why(prone, { type: 'roll', down: true })).toEqual(['domain:roll-stance'])
  })

  test('ローリング中・構えていない・弾切れで撃つと、記録に理由が全部出る', () => {
    let c = run(start(Player.spawn(firstLoadout())), { type: 'aim', held: true })
    for (let i = 0; i < 30; i++) c = run(c, { type: 'fire' })
    c = run(c, { type: 'aim', held: false }, { type: 'roll', down: true })
    expect(entryOf(c, { type: 'fire' }).outcome).toBe('refused')
    expect(why(c, { type: 'fire' })).toEqual(['domain:busy-roll', 'domain:needs-aim', 'domain:empty'])
  })

  test('伏せて走るを選ぶと、domain が這う (伏せの歩き) に変える', () => {
    const prone = run(start(Player.spawn(firstLoadout())), { type: 'stance', stance: 'prone' }, { type: 'actDone' })
    expect(entryOf(prone, { type: 'motion', motion: 'run' }).outcome).toBe('changed')
    expect(why(prone, { type: 'motion', motion: 'run' })).toEqual(['domain:prone-no-run'])
  })

  test('残り 0 の手榴弾で構えると、application が断る', () => {
    let c = run(grenade(), { type: 'aim', held: true })
    for (let i = 0; i < 3; i++) c = run(c, { type: 'actDone' }, { type: 'fire' }, { type: 'actDone' })
    c = run(c, { type: 'aim', held: false })
    expect(entryOf(c, { type: 'aim', held: true }).outcome).toBe('refused')
    expect(why(c, { type: 'aim', held: true })).toEqual(['application:empty-no-windup'])
  })

  test('投げ終わりの構え直しは application の方針として出る', () => {
    const c = run(grenade(), { type: 'aim', held: true }, { type: 'actDone' }, { type: 'fire' })
    expect(why(c, { type: 'actDone' })).toEqual(['application:reaim-after-throw'])
  })

  test('転がっている間の構えは、domain が断り、application が後で効かせる', () => {
    const c = run(start(Player.spawn(firstLoadout())), { type: 'roll', down: true })
    expect(why(c, { type: 'aim', held: true })).toEqual(['domain:busy-roll', 'application:aim-after-act'])
  })

  test('撃つと残りが減る (した)。同じ姿勢を選び直しても何も変わらない', () => {
    const c = start(Player.spawn(firstLoadout()))
    expect(entryOf(c, { type: 'fire' })).toMatchObject({ outcome: 'refused', reasons: [{ layer: 'domain', rule: 'needs-aim' }] })
    const aimed = run(c, { type: 'aim', held: true })
    expect(entryOf(aimed, { type: 'fire' })).toMatchObject({ outcome: 'done', events: ['shot'], reasons: [] })
    expect(entryOf(c, { type: 'stance', stance: 'stand' }).outcome).toBe('same')
  })
})

test('同じ理由は 1 つにまとめる (構えたまま素手に持ち替え)', () => {
  const aimed = run(start(Player.spawn(firstLoadout())), { type: 'aim', held: true })
  expect(handle(aimed, { type: 'held', held: 'none' }).entry.reasons).toEqual([{ layer: 'domain', rule: 'unarmed-no-aim', effect: 'adjusted' }])
})

describe('リロード', () => {
  test('リロード → 時間が進むと弾が移る。途中で転がると移らない (記録に理由が出る)', () => {
    let c = run(start(Player.spawn(firstLoadout())), { type: 'aim', held: true })
    for (let i = 0; i < 5; i++) c = run(c, { type: 'fire' })
    c = run(c, { type: 'aim', held: false })
    const reloading = run(c, { type: 'reload' })
    const done = handle(reloading, { type: 'tick', dt: 2.5 })
    expect(done.events).toEqual(['loaded', 'reloaded'])
    expect(done.control.player.left).toBe(30)
    const rolled = handle(run(reloading, { type: 'tick', dt: 1 }), { type: 'roll', down: true })
    expect(rolled.entry.reasons.map((r) => `${r.layer}:${r.rule}`)).toEqual(['domain:reload-cancelled'])
    expect(rolled.control.player.left).toBe(25)
  })

  test('毎コマの小さな tick でもリロードは進んで終わる (伏せて止まっていて、ほかに何も変わらない時も)', () => {
    let c = run(start(Player.spawn(firstLoadout())), { type: 'stance', stance: 'prone' }, { type: 'actDone' })
    c = run(c, { type: 'aim', held: true }, { type: 'fire' }, { type: 'aim', held: false }, { type: 'reload' })
    const events: string[] = []
    for (let i = 0; i < 160; i++) {
      const r = handle(c, { type: 'tick', dt: 1 / 60 })
      events.push(...r.events)
      c = r.control
    }
    expect(events).toEqual(['loaded', 'reloaded'])
    expect(c.player).toMatchObject({ act: null, left: 30 })
  })

  test('型の終わり (actDone) ではリロードは終わらない (domain が時間で決める)', () => {
    let c = start(Player.spawn(firstLoadout()))
    c = run(c, { type: 'aim', held: true }, { type: 'fire' }, { type: 'reload' }, { type: 'actDone' })
    expect(c.player.act).toBe('reload')
  })
})

describe('跳び越える・ぶら下がる・吹き飛ぶ', () => {
  const why2 = (c: Control, cmd: Command) => handle(c, cmd).entry.reasons.map((r) => `${r.layer}:${r.rule}`)

  test('しゃがんで跳び越える・転がると、しゃがんで終わる (始めた姿勢のまま終えるよう頼む)。立ちなら立って終わる', () => {
    const crouched = run(start(Player.spawn(firstLoadout())), { type: 'stance', stance: 'crouch' })
    for (const cmd of [{ type: 'vault', up: false }, { type: 'vault', up: true }, { type: 'roll', down: true }] as const) {
      const going = run(crouched, cmd)
      expect(going.player.actEnds).toBe('crouch')
      expect(run(going, { type: 'actDone' }).player.stance).toBe('crouch')
      expect(run(start(Player.spawn(firstLoadout())), cmd, { type: 'actDone' }).player.stance).toBe('stand')
    }
  })

  test('跳び越えている間に押した構えは、跳び越え終わってから効く (aim-after-act)', () => {
    let c = run(start(Player.spawn(firstLoadout())), { type: 'vault', up: false })
    expect(why2(c, { type: 'aim', held: true })).toEqual(['domain:busy-vault', 'application:aim-after-act'])
    c = run(c, { type: 'aim', held: true })
    expect(c.player.aiming).toBe(false)
    c = run(c, { type: 'actDone' })
    expect(c.player.act).toBeNull()
    expect(c.player.aiming).toBe(true)
  })

  test('転がりの途中でも吹き飛ぶ (interrupted)', () => {
    const rolling = run(start(Player.spawn(firstLoadout())), { type: 'roll', down: true })
    expect(why2(rolling, { type: 'blast' })).toEqual(['domain:interrupted'])
    const c = run(rolling, { type: 'blast' })
    expect(c.player.down).toBe('downed')
    expect(run(c, { type: 'actDone' }).player.act).toBeNull()
  })

  test('ぶら下がる → 手を掛け終わる → 登る → 型の終わりでしゃがむ。ぶら下がっている間は撃てない', () => {
    let c = run(start(Player.spawn(firstLoadout())), { type: 'hang', below: 1 })
    expect(handle(c, { type: 'climb' }).entry).toMatchObject({ outcome: 'refused', reasons: [{ rule: 'busy-grab' }] })
    c = run(c, { type: 'actDone' })
    expect(handle(c, { type: 'fire' }).entry).toMatchObject({ outcome: 'refused', reasons: [{ rule: 'hanging' }, { rule: 'needs-aim' }] })
    c = run(c, { type: 'climb' }, { type: 'actDone' })
    expect(c.player.stance).toBe('crouch')
  })

  test('倒れる → 起き上がる (型の終わりで立つ)。死んだら何もできない', () => {
    let c = run(start(Player.spawn(firstLoadout())), { type: 'blast' }, { type: 'standUp' }, { type: 'actDone' })
    expect([c.player.stance, c.player.down]).toEqual(['stand', 'none'])
    c = run(c, { type: 'die' })
    expect(handle(c, { type: 'standUp' }).entry).toMatchObject({ outcome: 'refused', reasons: [{ rule: 'dead' }, { rule: 'not-downed' }] })
  })
})

describe('倒れた時の構え', () => {
  test('構えのボタンを押したまま倒れたら、押し直すまで構えない (aim-repress-after-down)', () => {
    let c = run(start(Player.spawn(firstLoadout())), { type: 'aim', held: true })
    expect(handle(c, { type: 'blast' }).entry.reasons.map((r) => `${r.layer}:${r.rule}`)).toEqual(['application:aim-repress-after-down'])
    c = run(c, { type: 'blast' }, { type: 'standUp' }, { type: 'actDone' })
    expect(c.player.aiming).toBe(false)
    expect(run(c, { type: 'aim', held: true }).player.aiming).toBe(true)
  })

  test('手を掛けている間に押した構えは、後で効くとは言わない (ぶら下がったままは構えられない)', () => {
    const c = run(start(Player.spawn(firstLoadout())), { type: 'hang', below: 1 })
    expect(handle(c, { type: 'aim', held: true }).entry.reasons.map((r) => r.rule)).toEqual(['hanging', 'busy-grab'])
  })
})

describe('何も変わらない時', () => {
  test('時間・型の終わりで何も変わらなければ、受け取った状態をそのまま返す (画面が毎コマ描き直さないように)', () => {
    const c = start(Player.spawn(firstLoadout()))
    expect(handle(c, { type: 'tick', dt: 0.016 }).control).toBe(c)
    expect(handle(c, { type: 'actDone' }).control).toBe(c)
    expect(handle(c, { type: 'stance', stance: 'crouch' }).control).not.toBe(c)
  })
})

describe('舞台の事実 (高さは application が持つ)', () => {
  test('下まで 10m の縁から手を離すと、強着地で体力が減る。記録に fall が出る', () => {
    const hanging = run(start(Player.spawn(firstLoadout())), { type: 'hang', below: 10 }, { type: 'actDone' })
    const result = handle(hanging, { type: 'drop' })
    expect(result.control.player.act).toBe('dropHard')
    expect(result.control.player.life).toBe(25)
    expect(result.entry.reasons.map((r) => r.rule)).toContain('fall')
    expect(result.control.below).toBeNull()
  })

  test('グリップが尽きて手が離れた時も、持っている高さで反応が返る', () => {
    const hanging = run(start(Player.spawn(firstLoadout())), { type: 'hang', below: 10 }, { type: 'actDone' })
    const result = handle(hanging, { type: 'tick', dt: 10.1 })
    expect(result.events).toEqual(['drop'])
    expect(result.control.player.act).toBe('dropHard')
    expect(result.control.player.life).toBe(25)
    expect(result.entry.reasons.map((r) => r.rule)).toEqual(['grip-out', 'fall'])
  })

  test('はしごは登る進みをここで数え、上端に届いたら domain に知らせる。止まっていれば進まない', () => {
    const on = run(start(Player.spawn(firstLoadout())), { type: 'ladder', above: 3, from: 'bottom' }, { type: 'actDone' })
    expect(handle(on, { type: 'tick', dt: 1 }).entry.aboveAfter).toBe(3)
    const climbing = run(on, { type: 'motion', motion: 'walk' })
    const halfway = handle(climbing, { type: 'tick', dt: 1 })
    expect(halfway.entry.aboveAfter).toBeCloseTo(2)
    expect(halfway.control.player.act).toBeNull()
    const top = handle(halfway.control, { type: 'tick', dt: 2 })
    expect(top.events).toContain('ladderTop')
    expect(top.control.player.act).toBe('ladderTop')
    expect(run(top.control, { type: 'actDone' }).player.stance).toBe('stand')
    expect(run(top.control, { type: 'actDone' }).above).toBeNull()
  })

  test('上からはしごを掴むと、振り返って降り始める (ladderMountDown)。もう上端にいるので残りは 0。登る方へ動かすとすぐ登り切る', () => {
    const mounting = handle(start(Player.spawn(firstLoadout())), { type: 'ladder', above: 6, from: 'top' })
    expect(mounting.control.player.act).toBe('ladderMountDown')
    expect(mounting.entry.aboveAfter).toBe(0)
    const on = run(mounting.control, { type: 'actDone' })
    expect(on.player.stance).toBe('ladder')
    const top = handle(run(on, { type: 'motion', motion: 'walk' }), { type: 'tick', dt: 0.1 })
    expect(top.control.player.act).toBe('ladderTop')
  })
})

describe('動かす (舞台の上の位置)', () => {
  const still = () => start(Player.spawn(firstLoadout()))
  test('倒し切ると走り、浅い・歩きのボタンなら歩く。離すと止まる', () => {
    expect(run(still(), { type: 'move', x: 0, z: 1, walk: false }).player.gait).toBe('run')
    expect(run(still(), { type: 'move', x: 0, z: 0.4, walk: false }).player.gait).toBe('walk')
    expect(run(still(), { type: 'move', x: 0, z: 1, walk: true }).player.gait).toBe('walk')
    expect(run(still(), { type: 'move', x: 0, z: 1, walk: false }, { type: 'move', x: 0, z: 0, walk: false }).player.gait).toBe('still')
  })

  test('走ると、カメラの前へ走る速さで進み、進む向きを向く', () => {
    const c = run(still(), { type: 'move', x: 0, z: 1, walk: false }, { type: 'tick', dt: 1, yaw: 0 })
    expect(c.place.z).toBeCloseTo(RUN_SPEED)
    expect(c.place.x).toBeCloseTo(0)
    const right = run(still(), { type: 'move', x: 1, z: 0, walk: false }, { type: 'tick', dt: 1, yaw: 0 })
    expect(right.place.x).toBeCloseTo(-RUN_SPEED)
    expect(right.place.facing).toBeCloseTo(-Math.PI / 2)
  })

  test('動作の間に押したままの向きは、動作が終わった後に動きとして当て直す', () => {
    const rising = run(still(), { type: 'stance', stance: 'crouch' }, { type: 'stance', stance: 'stand' })
    expect(rising.player.act).toBe('crouchStand')
    const rolled = run(still(), { type: 'roll', down: true }, { type: 'move', x: 0, z: 1, walk: false }, { type: 'actDone' })
    expect(rolled.player).toMatchObject({ act: null, gait: 'run' })
  })

  test('転がりは domain の決まり (1.6 秒で 4.3m) で体の向きへ運ぶ。型では運ばない', () => {
    const ticks = Array.from({ length: 16 }, () => ({ type: 'tick', dt: 0.1, yaw: 0 }) as const)
    const c = run(still(), { type: 'roll', down: true }, ...ticks)
    expect(c.place.z).toBeCloseTo(4.3)
    expect(c.place.x).toBeCloseTo(0)
  })

  test('跳び越えは 1.14 秒で 2.06m。終わり方・持っている物で距離は変わらない', () => {
    const ticks = Array.from({ length: 12 }, () => ({ type: 'tick', dt: 0.1, yaw: 0 }) as const)
    const c = run(still(), { type: 'vault', up: false }, ...ticks)
    expect(c.place.z).toBeCloseTo(2.06)
  })

  test('長押しで伏せて終わっても、同じ 4.3m 進む (途中で形が替わっても跳ばない)', () => {
    const ticks = Array.from({ length: 32 }, () => ({ type: 'tick', dt: 0.05, yaw: 0 }) as const)
    const c = run(still(), { type: 'roll', down: true }, ...ticks)
    expect(c.player.actEnds).toBe('prone')
    expect(c.place.z).toBeCloseTo(4.3, 1)
  })

  test('進み方は型の形に付いて行く (足が滑らない): 転がり始めは屈む間ゆっくり、跳び越えは真ん中で半分ほど', () => {
    const rolled = run(still(), { type: 'roll', down: true }, { type: 'tick', dt: 0.2, yaw: 0 })
    // 型 (rifle_roll) は 0.2 秒で 0.51m。1 本の形を使い回していた時は 0.95m 進んで、体が先に滑り出した
    expect(rolled.place.z).toBeGreaterThan(0.4)
    expect(rolled.place.z).toBeLessThan(0.6)
    const vaulted = run(still(), { type: 'vault', up: false }, { type: 'tick', dt: 0.56, yaw: 0 })
    // 型 (vault) は 0.56 秒で 1.08m
    expect(vaulted.place.z).toBeGreaterThan(0.95)
    expect(vaulted.place.z).toBeLessThan(1.2)
  })

  test('動作の最中 (転がる) は、速さでは進まない (決まりの距離だけ)', () => {
    const c = run(still(), { type: 'move', x: 0, z: 1, walk: false }, { type: 'roll', down: true }, { type: 'tick', dt: 1.6, yaw: 0 })
    expect(c.place.z).toBeCloseTo(4.3)
  })
})

describe('縁から落ちる (ステージ、mgo と同じ)', () => {
  /** 高さ h の台 (x・z は -5..5) の上、真ん中に立つ。台の外は床 (0) */
  const onBox = (h: number, extra: Stage['solids'] = []) =>
    start(Player.spawn(firstLoadout()), { solids: [{ name: 'box', min: [-5, 0, -5], max: [5, h, 5] }, ...extra], ladders: [], spawn: { x: 0, y: h, z: 0, facing: 0 } })
  /** 前へ走り続けて、縁から出て着地するまで (最大 6 秒)。着いたら止まる */
  const runOff = (c: Control) => {
    c = run(c, { type: 'move', x: 0, z: 1, walk: false })
    let fell = false
    for (let i = 0; i < 120; i++) {
      c = handle(c, { type: 'tick', dt: 0.05, yaw: 0 }).control
      if (c.fall !== null) fell = true
      if (fell && c.fall === null) break
    }
    return { c: run(c, { type: 'move', x: 0, z: 0, walk: false }), fell }
  }

  test('走って縁から出ると、横の勢いのまま落ちる (空中でスティックは効かない)', () => {
    const { c, fell } = runOff(onBox(3))
    expect(fell).toBe(true)
    expect(c.place.y).toBe(0)
    // 3m を落ちる 0.58 秒に、走る速さ (2.74 m/s) で 1.6m ほど進む
    expect(c.place.z).toBeGreaterThan(6)
  })

  test('1.5m 以上なら膝を曲げて着地 (land、動けない)。4.1m までは体力は減らない', () => {
    const { c } = runOff(onBox(3))
    expect(c.player.act).toBe('land')
    expect(c.player.life).toBe(100)
    expect(c.player.actLength).toBeCloseTo(0.367, 2)
  })

  test('1.5m 未満なら何も流さない', () => {
    const { c, fell } = runOff(onBox(1.4))
    expect(fell).toBe(true)
    expect(c.player.act).toBeNull()
  })

  test('6m なら受け身 (landHard) で体力が減る', () => {
    const { c } = runOff(onBox(6))
    expect(c.player.act).toBe('landHard')
    expect(c.player.life).toBeLessThan(100)
  })

  test('0.5m までの段は落ちずに降りる', () => {
    const { fell, c } = runOff(onBox(0.5))
    expect(fell).toBe(false)
    expect(c.place.y).toBe(0)
  })

  test('転がって縁から出たら、転がったまま落ち、離れた台に飛び乗って転がり続ける', () => {
    // 台 (3m) の縁 z=5 から 1m 先に、高さ 2m の台
    let c = onBox(3, [{ name: 'far', min: [-5, 0, 6], max: [5, 2, 12] }])
    c = { ...c, place: { ...c.place, z: 4 } }
    c = run(c, { type: 'roll', down: true }, { type: 'roll', down: false })
    let wasAir = false
    for (let i = 0; i < 20; i++) {
      c = handle(c, { type: 'tick', dt: 0.05, yaw: 0 }).control
      if (c.fall !== null) {
        wasAir = true
        expect(c.player.act).toBe('roll')
      }
      if (wasAir && c.fall === null) break
    }
    expect(wasAir).toBe(true)
    expect(c.place.y).toBe(2)
    expect(c.player.act).toBe('roll')
  })
})

describe('天井の低い所 (伏せてしか通れない通路)', () => {
  // 床から 0.7m の所に天井 (x・z は -5..5)。伏せて中にいる
  const inside = () => {
    const c = start(Player.spawn(firstLoadout()), { solids: [{ name: 'roof', min: [-5, 0.7, -5], max: [5, 2.5, 5] }], ladders: [], spawn: { x: 0, y: 0, z: 0, facing: 0 } })
    return run({ ...c, stage: { ...c.stage, solids: [] } }, { type: 'stance', stance: 'prone' }, { type: 'actDone' }, { type: 'actDone' })
  }
  const roofed = (c: Control): Control => ({ ...c, stage: { solids: [{ name: 'roof', min: [-5, 0.7, -5], max: [5, 2.5, 5] }], ladders: [], spawn: c.stage.spawn } })

  test('伏せたまま、しゃがむ・立つに変えられない (頭がつかえる)', () => {
    const c = roofed(inside())
    expect(c.player.stance).toBe('prone')
    for (const stance of ['crouch', 'stand'] as const) {
      const r = handle(c, { type: 'stance', stance })
      expect(r.control.player.stance).toBe('prone')
      expect(r.control.player.act).toBeNull()
      expect(r.entry.reasons.map((x) => x.rule)).toContain('low-ceiling')
    }
  })

  test('通路の外なら変えられる', () => {
    const c = inside()
    expect(run(c, { type: 'stance', stance: 'crouch' }, { type: 'actDone' }).player.stance).toBe('crouch')
  })
})

describe('跳び越える (練習ステージ、前の物で決まる)', () => {
  /** 物の手前 0.5m に、+z を向いて立つ */
  const before = (name: string) => {
    const s = practice as unknown as Stage
    const o = s.solids.find((x) => x.name === name)!
    const c = start(Player.spawn(firstLoadout()), s)
    return { ...c, place: { x: (o.min[0] + o.max[0]) / 2, y: 0.1, z: o.min[2] - 0.5, facing: 0 } }
  }
  const vaulted = (c: Control) => handle(c, { type: 'vault' })

  test('0.5m・0.9m・1.2m の壁は跳び越える', () => {
    for (const name of ['concrete_vault_050', 'concrete_vault_090', 'concrete_vault_120']) expect(vaulted(before(name)).control.player.act).toBe('vault')
  })

  test('1.0m の台 (奥行き 3m) には上へ乗る', () => {
    expect(vaulted(before('concrete_vaultup_100')).control.player.act).toBe('vaultUp')
  })

  test('前に何も無ければ跳ばない', () => {
    const c = { ...before('concrete_vault_050'), place: { x: 0, y: 0.1, z: 0, facing: 0 } }
    const r = vaulted(c)
    expect(r.control.player.act).toBeNull()
    expect(r.entry.reasons.map((x) => x.rule)).toContain('nothing-to-vault')
  })

  test('2.5m の壁は高すぎて跳ばない。向こうを向いていても跳ばない', () => {
    expect(vaulted(before('concrete_wall_250')).control.player.act).toBeNull()
    const away = before('concrete_vault_050')
    expect(vaulted({ ...away, place: { ...away.place, facing: Math.PI } }).control.player.act).toBeNull()
  })
})

describe('這う (伏せて動く)', () => {
  test('等速でなく、足が掻いた所で前へ出る。均すと速さは変わらない (mgo の crawlSurge)', () => {
    const samples = Array.from({ length: 200 }, (_, i) => crawlSurge(i / 200))
    expect(Math.max(...samples)).toBeGreaterThan(2)
    expect(Math.min(...samples)).toBeLessThan(0.5)
    expect(samples.reduce((a, b) => a + b, 0) / samples.length).toBeCloseTo(1, 2)
  })

  test('再生位置で進む距離が変わる', () => {
    const prone = run(start(Player.spawn(firstLoadout())), { type: 'stance', stance: 'prone' }, { type: 'actDone' }, { type: 'actDone' }, { type: 'move', x: 0, z: 1, walk: false })
    const at = (phase: number) => handle(prone, { type: 'tick', dt: 0.05, yaw: 0, phase }).control.place.z - prone.place.z
    expect(at(CRAWL_PUSH_PHASE)).toBeGreaterThan(at(CRAWL_PUSH_PHASE + 0.25) * 4)
  })
})

describe('伏せて縁まで這う', () => {
  const proneOnBox = (h: number) => {
    const c = start(Player.spawn(firstLoadout()), { solids: [{ name: 'box', min: [-5, 0, -5], max: [5, h, 5] }], ladders: [], spawn: { x: 0, y: h, z: 0, facing: 0 } })
    return run(c, { type: 'stance', stance: 'prone' }, { type: 'actDone' }, { type: 'actDone' }, { type: 'move', x: 0, z: 1, walk: false })
  }
  const crawl = (c: Control) => {
    for (let i = 0; i < 400 && c.player.stance === 'prone'; i++) c = handle(c, { type: 'tick', dt: 0.05, yaw: 0 }).control
    return c
  }

  test('3m の台の縁で、落ちずにしゃがみに起き上がる (頭が縁から出る手前)', () => {
    const c = crawl(proneOnBox(3))
    expect(c.player.stance === 'crouch' || c.player.act === 'proneRise').toBe(true)
    expect(c.place.y).toBe(3)
    expect(c.fall).toBeNull()
    expect(c.place.z).toBeLessThanOrEqual(5 - 0.65 + 0.01)
  })

  test('0.5m の段はそのまま這い降りる', () => {
    let c = proneOnBox(0.5)
    for (let i = 0; i < 300; i++) c = handle(c, { type: 'tick', dt: 0.05, yaw: 0 }).control
    expect(c.player.stance).toBe('prone')
    expect(c.place.y).toBe(0)
  })
})

describe('転がって物の上へ乗る (mgo に無い)', () => {
  /** z = near から奥行き 3m、高さ h の物。手前 z = 0 から +z へ転がる */
  const rollInto = (h: number, near = 1) => {
    let c = start(Player.spawn(firstLoadout()), { solids: [{ name: 'box', min: [-3, 0, near], max: [3, h, near + 3] }], ladders: [], spawn: { x: 0, y: 0, z: 0, facing: 0 } })
    c = run(c, { type: 'roll', down: true }, { type: 'roll', down: false })
    for (let i = 0; i < 40 && c.player.act === 'roll'; i++) c = handle(c, { type: 'tick', dt: 0.05, yaw: 0 }).control
    return c
  }

  test('腰の高さ (0.9m) の物には、転がって上に乗る', () => {
    const c = rollInto(0.9)
    expect(c.place.y).toBeCloseTo(0.9)
    expect(c.place.z).toBeGreaterThan(1)
    expect(c.fall).toBeNull()
  })

  test('腰より高い物 (1.3m) には乗れず、手前で止まる', () => {
    const c = rollInto(1.3)
    expect(c.place.y).toBe(0)
    expect(c.place.z).toBeLessThan(1)
  })

  test('手が地面に着いた後 (転がりの後半) に当たったら、乗らずに止まる', () => {
    // 4.3m の転がりで手が着くのは 2m ほど進んだ所。3.5m 先の物には、もう転がっている最中に当たる
    const c = rollInto(0.9, 3.5)
    expect(c.place.y).toBe(0)
    expect(c.place.z).toBeLessThan(3.5)
  })
})

describe('転がって薄い塀を越える (練習ステージの 0.9m の塀)', () => {
  test('塀の手前 0.5〜2m から転がると、上に乗って向こう側へ越える (どちら向きからでも)', () => {
    const s = practice as unknown as Stage
    const wall = s.solids.find((o) => o.name === 'concrete_vault_090')!
    for (const d of [0.5, 1, 2]) {
      for (const dir of [1, -1] as const) {
        const edge = dir === 1 ? wall.min[2] : wall.max[2]
        let c: Control = start(Player.spawn(firstLoadout()), s)
        c = { ...c, place: { x: 20.5, y: 0.1, z: edge - dir * (0.35 + d), facing: dir === 1 ? 0 : Math.PI } }
        c = run(c, { type: 'roll', down: true }, { type: 'roll', down: false })
        for (let i = 0; i < 40; i++) c = handle(c, { type: 'tick', dt: 0.05, yaw: 0 }).control
        const beyond = dir === 1 ? c.place.z > wall.max[2] : c.place.z < wall.min[2]
        expect(beyond).toBe(true)
        expect(c.place.y).toBeCloseTo(0.1)
      }
    }
  })
})

describe('上へ乗る (F、練習ステージの 1.0m の台)', () => {
  /** 台の縁の手前 d に立って F、型が終わるまで (終わりは scene の知らせ = actDone) */
  const vaultUpFrom = (d: number) => {
    const s = practice as unknown as Stage
    const box = s.solids.find((o) => o.name === 'concrete_vaultup_100')!
    let c: Control = start(Player.spawn(firstLoadout()), s)
    c = { ...c, place: { x: 20.5, y: 0.1, z: box.min[2] - d, facing: 0 } }
    c = handle(c, { type: 'vault' }).control
    const ys = [c.place.y]
    for (let i = 0; i < 20; i++) {
      c = handle(c, { type: 'tick', dt: 0.05, yaw: 0 }).control
      ys.push(c.place.y)
    }
    c = handle(c, { type: 'actDone' }).control
    c = handle(c, { type: 'tick', dt: 0.05, yaw: 0 }).control
    ys.push(c.place.y)
    return { c, ys, box }
  }

  test('型の上がり方に沿って台の高さまで上がり、終わった後に高さが跳ばない', () => {
    const { c, ys, box } = vaultUpFrom(0.5)
    expect(c.player.act).toBeNull()
    expect(c.place.y).toBeCloseTo(box.max[1])
    // 上がる途中は型の速さ (0.24 秒で 1m) より大きく動かない。終わった後は跳ばない (前はここで床まで沈んでから台へ跳ね上がった)
    for (let i = 1; i < ys.length; i++) expect(Math.abs(ys[i]! - ys[i - 1]!)).toBeLessThan(0.3)
    expect(Math.abs(ys[ys.length - 1]! - ys[ys.length - 2]!)).toBeLessThan(0.01)
  })

  test('縁までの距離 + 0.4m 進んで、台の上に乗る (縁から離れて押しても)', () => {
    for (const d of [0.45, 0.8]) {
      const { c, box } = vaultUpFrom(d)
      expect(c.place.z).toBeGreaterThan(box.min[2] + 0.3)
      expect(c.place.z).toBeLessThan(box.min[2] + 0.5)
    }
  })
})

describe('縁が近い時の上へ乗る (踏み出しを飛ばす)', () => {
  const s = practice as unknown as Stage
  const box = s.solids.find((o) => o.name === 'concrete_vaultup_100')!
  const at = (d: number) => {
    const c: Control = start(Player.spawn(firstLoadout()), s)
    return handle({ ...c, place: { x: 20.5, y: 0.1, z: box.min[2] - d, facing: 0 } }, { type: 'vault' }).control
  }

  test('縁が 0.7m 先なら型の始めから、近いほど途中から流す', () => {
    expect(at(0.75).vault?.start).toBe(0)
    const near = at(0.35).vault!.start
    const nearer = at(0.2).vault!.start
    expect(near).toBeGreaterThan(0.1)
    expect(nearer).toBeGreaterThan(near)
    // 途中から流しても、進み具合 (actElapsed) はそこから数える
    expect(at(0.35).actElapsed).toBeCloseTo(near * 1.0)
  })

  test('途中から流しても、台の上 (縁 + 0.4m) に乗って終わる', () => {
    let c = at(0.3)
    for (let i = 0; i < 20 && c.player.act === 'vaultUp'; i++) c = handle(c, { type: 'tick', dt: 0.05, yaw: 0 }).control
    c = handle(handle(c, { type: 'actDone' }).control, { type: 'tick', dt: 0.05, yaw: 0 }).control
    expect(c.place.y).toBeCloseTo(box.max[1])
    expect(c.place.z).toBeGreaterThan(box.min[2] + 0.3)
    expect(c.place.z).toBeLessThan(box.min[2] + 0.5)
  })
})

describe('上へ乗る時、縁を越えた足を台にめり込ませない', () => {
  test('縁が近くても、縁を越えた足は台の上面より下にならない (型の足の前後と高さで測る)', () => {
    const s = practice as unknown as Stage
    const box = s.solids.find((o) => o.name === 'concrete_vaultup_100')!
    const shape = RISE_PROFILE.vault_up!
    for (const d of [0.2, 0.35, 0.5]) {
      let c: Control = start(Player.spawn(firstLoadout()), s)
      c = handle({ ...c, place: { x: 20.5, y: 0.1, z: box.min[2] - d, facing: 0 } }, { type: 'vault' }).control
      for (let i = 0; i < 20 && c.player.act === 'vaultUp'; i++) {
        c = handle(c, { type: 'tick', dt: 0.05, yaw: 0 }).control
        const p = c.actElapsed! / 1.0
        const k = shape.times.findIndex((t) => t >= p)
        if (k < 0) break
        for (const side of [0, 1]) {
          const footZ = c.place.z + shape.feetForward[k]![side]!
          const footY = c.place.y + shape.feetHeight[k]![side]!
          if (footZ > box.min[2] + 0.05) expect(footY).toBeGreaterThan(box.max[1] - 0.08)
        }
      }
    }
  })
})

describe('跳び越える (F、練習ステージの塀。型は約 1.0m の塀用)', () => {
  const s = practice as unknown as Stage
  const wallOf = (name: string) => s.solids.find((o) => o.name === name)!
  /** 塀の手前 d に立って F。型が終わるまでの足の高さ (塀の上にある時だけ) と、終わった所 */
  const over = (name: string, d: number) => {
    const wall = wallOf(name)
    const shape = RISE_PROFILE.vault!
    let c: Control = start(Player.spawn(firstLoadout()), s)
    c = handle({ ...c, place: { x: 20.5, y: 0.1, z: wall.min[2] - d, facing: 0 } }, { type: 'vault' }).control
    const first = c
    const feet: number[] = []
    for (let i = 0; i < 30 && c.player.act === 'vault'; i++) {
      c = handle(c, { type: 'tick', dt: 0.04, yaw: 0 }).control
      const k = shape.times.findIndex((t) => t >= c.actElapsed! / c.player.actMotion!.seconds)
      if (k < 0) break
      for (const side of [0, 1]) {
        const z = c.place.z + shape.feetForward[k]![side]!
        if (z > wall.min[2] + 0.05 && z < wall.max[2] - 0.05) feet.push(c.place.y + shape.feetHeight[k]![side]!)
      }
    }
    c = handle(handle(c, { type: 'actDone' }).control, { type: 'tick', dt: 0.04, yaw: 0 }).control
    return { first, feet, c, wall }
  }

  test('1.2m の塀は体を持ち上げて、塀の上を通る足が上面より下にならない', () => {
    for (const d of [0.45, 0.7, 0.95]) {
      const { first, feet, wall } = over('concrete_vault_120', d)
      expect(first.vault!.lift.height).toBeGreaterThan(0.1)
      for (const y of feet) expect(y).toBeGreaterThan(wall.max[1] - 0.02)
    }
  })

  test('低い塀 (0.5m) は持ち上げない', () => {
    expect(over('concrete_vault_050', 0.7).first.vault!.lift.height).toBe(0)
  })

  test('縁が近いほど型を途中から流す。跳び越えた後は床の高さで向こう側に立つ', () => {
    // 型は縁が約 1.1m 先の前提。近いほど始めを多く切る
    const starts = [0.4, 0.6, 0.8].map((d) => over('concrete_vault_120', d).first.vault!.start)
    expect(starts[0]!).toBeGreaterThan(starts[1]!)
    expect(starts[1]!).toBeGreaterThan(starts[2]!)
    const { c, wall } = over('concrete_vault_120', 0.6)
    expect(c.player.act).toBeNull()
    expect(c.place.y).toBeCloseTo(0.1)
    expect(c.place.z).toBeGreaterThan(wall.max[2] + 0.2)
  })
})

describe('薄い塀 (0.5m・厚さ 0.3m) を転がって越える', () => {
  test('乗った後、体の縁が塀から出るまで上に居て、向こう側へ抜ける (塀に引っかからない)', () => {
    const s = practice as unknown as Stage
    const wall = s.solids.find((o) => o.name === 'concrete_vault_050')!
    for (const d of [0.8, 1.5]) {
      let c: Control = start(Player.spawn(firstLoadout()), s)
      c = handle({ ...c, place: { x: 20.5, y: 0.1, z: wall.max[2] + d, facing: Math.PI } }, { type: 'roll', down: true }).control
      for (let i = 0; i < 40; i++) c = handle(c, { type: 'tick', dt: 0.04, yaw: Math.PI }).control
      expect(c.place.z).toBeLessThan(wall.min[2] - 0.5)
      expect(c.place.y).toBeCloseTo(0.1)
    }
  })
})

describe('はしご (G で掴む、練習ステージのデッキ 3m)', () => {
  const s = practice as unknown as Stage
  const ladder = s.ladders.find((l) => l.name === 'ladder_deck')!
  const mid = (ladder.min[2] + ladder.max[2]) / 2
  const below = () => {
    const c: Control = start(Player.spawn(firstLoadout()), s)
    return { ...c, place: { x: ladder.min[0] - 0.6, y: ladder.min[1], z: mid, facing: 0 } }
  }

  test('手の届く所で G を押すと、はしごを向いて掴む。遠ければ断る', () => {
    const c = handle(below(), { type: 'grabLadder' }).control
    expect(c.player.act === 'ladderMount' || c.player.stance === 'ladder').toBe(true)
    expect(c.place.x).toBeCloseTo((ladder.min[0] + ladder.max[0]) / 2 - 0.26)
    // はしご (+x) を向く
    expect(Math.sin(c.place.facing)).toBeCloseTo(1)
    const far = { ...below(), place: { x: ladder.min[0] - 2, y: ladder.min[1], z: mid, facing: 0 } }
    const r = handle(far, { type: 'grabLadder' })
    expect(r.control.player.stance).toBe('stand')
    expect(r.entry.reasons.some((x) => x.rule === 'no-ladder')).toBe(true)
  })

  test('登ると体が上がり、登り切るとデッキの上 (はしごの向こう、3.1m) に立つ', () => {
    let c = handle(below(), { type: 'grabLadder' }).control
    c = handle(c, { type: 'actDone' }).control
    c = handle(c, { type: 'move', x: 0, z: 0.4, walk: true }).control
    const ys: number[] = []
    for (let i = 0; i < 80 && c.player.act !== 'ladderTop'; i++) {
      c = handle(c, { type: 'tick', dt: 0.05, yaw: c.place.facing }).control
      ys.push(c.place.y)
    }
    expect(c.player.act).toBe('ladderTop')
    // 登り切る型は体を 1.64m 引き上げる。足がその分だけ上端より下の所で始まる (上端まで登ってから流すと宙に浮いた)
    const rise = LADDER_TOP.rise[LADDER_TOP.rise.length - 1]!
    expect(ys[ys.length - 1]!).toBeCloseTo(ladder.max[1] - rise, 1)
    // 型の間、体は型の上がり方で上がり、終わる所で上端・面の向こうに居る (終わった後に跳ばない)
    const heights: number[] = []
    const xs: number[] = []
    for (let t = 0; t < LADDER_TOP.seconds + 0.01; t += 0.05) {
      c = handle(c, { type: 'tick', dt: 0.05, yaw: c.place.facing }).control
      heights.push(c.place.y)
      xs.push(c.place.x)
    }
    // 足が止まった後 (型から測った stepTo の後) は前へ進まない (滑らない)
    const planted = xs.slice(Math.ceil(xs.length * LADDER_TOP.stepTo) + 1)
    expect(Math.max(...planted) - Math.min(...planted)).toBeLessThan(0.01)
    expect(c.player.act).toBe('ladderTop')
    expect(c.place.y).toBeCloseTo(ladder.max[1], 1)
    for (let i = 1; i < heights.length; i++) expect(Math.abs(heights[i]! - heights[i - 1]!)).toBeLessThan(0.15)
    const before = { ...c.place }
    c = handle(c, { type: 'actDone' }).control
    expect(Math.hypot(c.place.x - before.x, c.place.z - before.z)).toBeLessThan(0.05)
    expect(Math.abs(c.place.y - before.y)).toBeLessThan(0.05)
    expect(c.player.stance).toBe('stand')
    expect(c.place.y).toBeCloseTo(ladder.max[1])
    expect(c.place.x).toBeGreaterThan(ladder.max[0] + 0.2)
  })
})
