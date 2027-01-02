import { describe, expect, test } from 'bun:test'
import { firstLoadout } from './loadout'
import { Player } from '../domain/player'
import { ROLL_HOLD, handle, start, type Command, type Control } from './control'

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

  test('転がりは domain の決まり (1.6 秒で 4.5m) で体の向きへ運ぶ。型では運ばない', () => {
    const ticks = Array.from({ length: 16 }, () => ({ type: 'tick', dt: 0.1, yaw: 0 }) as const)
    const c = run(still(), { type: 'roll', down: true }, ...ticks)
    expect(c.place.z).toBeCloseTo(4.5)
    expect(c.place.x).toBeCloseTo(0)
  })

  test('跳び越えは 1.14 秒で 2.06m。終わり方・持っている物で距離は変わらない', () => {
    const ticks = Array.from({ length: 12 }, () => ({ type: 'tick', dt: 0.1, yaw: 0 }) as const)
    const c = run(still(), { type: 'vault', up: false }, ...ticks)
    expect(c.place.z).toBeCloseTo(2.06)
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
    expect(c.place.z).toBeCloseTo(4.5)
  })
})
