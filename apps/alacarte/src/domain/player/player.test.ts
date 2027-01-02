import { describe, expect, test } from 'bun:test'
import { Player, type Loadout, type Outcome } from '.'
import { Weapon } from './weapon'

/** 試験の装備: M4 と手榴弾が満杯で、M4 を手に持つ (装備は application が決めるので、試験はここで作る) */
const loadout = (): Loadout => ({ weapons: ['m4', 'grenade'], held: 'm4' })
const spawn = () => Player.spawn(loadout())
/** M4 を構えた Player (撃てる) */
const aimed = () => Player.spawn(loadout()).change({ aiming: true }).player
/** 見たい所だけ取り出す */
const look = (b: Player) => ({ gait: b.gait, stance: b.stance, held: b.held, aiming: b.aiming, act: b.act, left: b.left })
/** できたはずの出来事の、後の Player */
const after = (o: Outcome): Player => {
  if (!o.ok) throw new Error(`断られた: ${o.rules.join(', ')}`)
  return o.player
}
const refused = (o: Outcome) => (o.ok ? null : o.rules)

describe('Player の状態と持ち物', () => {
  test('湧いた時は立って止まり、M4 を持ち、物は満杯', () => {
    expect(look(spawn())).toEqual({ gait: 'still', stance: 'stand', held: 'm4', aiming: false, act: null, left: 30 })
    expect(spawn().change({ held: 'grenade' }).player.left).toBe(3)
  })

  test('伏せたまま走れない — prone-no-run。走りながら伏せると、伏せる動作 (standProne) の間は止まり、伏せて止まる', () => {
    expect(spawn().change({ stance: 'prone' }).player.finish().options().gaits).toEqual(['still', 'walk'])
    const fell = spawn().change({ gait: 'run' }).player.change({ stance: 'prone' }).player
    expect(look(fell)).toMatchObject({ gait: 'still', stance: 'stand', act: 'standProne' })
    expect(look(fell.finish())).toMatchObject({ gait: 'still', stance: 'prone', act: null })
    expect(spawn().change({ stance: 'prone' }).player.finish().change({ gait: 'run' }).player.gait).toBe('walk')
  })

  test('持ち物を替えても動きと姿勢はそのまま', () => {
    expect(look(spawn().change({ gait: 'run', stance: 'crouch' }).player.change({ held: 'none' }).player)).toMatchObject({ gait: 'run', stance: 'crouch' })
  })

  test('構えたまま走れる (構えで動きは制限しない。mgo も速さが落ちるだけ)', () => {
    const aimed = spawn().change({ gait: 'run' }).player.change({ aiming: true })
    expect(look(aimed.player)).toMatchObject({ gait: 'run', aiming: true })
    expect(aimed.notes).toEqual([])
    expect(spawn().change({ aiming: true }).player.options().gaits).toEqual(['still', 'walk', 'run'])
  })

  test('素手では構えられない。物を置いたら構えも解ける。手榴弾は構えられる — unarmed-no-aim', () => {
    expect(spawn().change({ held: 'none' }).player.change({ aiming: true }).notes.map((n) => n.rule)).toEqual(['unarmed-no-aim'])
    expect(spawn().change({ held: 'none' }).player.options().aim).toBe(false)
    expect(spawn().change({ aiming: true }).player.change({ held: 'none' }).player.aiming).toBe(false)
    expect(spawn().change({ held: 'grenade', aiming: true }).player.aiming).toBe(true)
  })

  test('判定の頭の高さは姿勢だけで決まり、構えでは変わらない', () => {
    expect(spawn().headHeight).toBe(spawn().change({ aiming: true }).player.headHeight)
    expect(spawn().change({ stance: 'crouch' }).player.headHeight).toBe(0.94)
  })

  test('メソッドは新しい Player を返し、元の Player は変わらない', () => {
    const before = spawn()
    before.change({ stance: 'prone' }).player
    before.use()
    expect(look(before)).toEqual(look(spawn()))
  })
})

describe('撃つ', () => {
  test('構えないと撃てない — needs-aim', () => {
    expect(refused(spawn().use())).toEqual(['needs-aim'])
    expect(spawn().options().use).toEqual({ can: false, event: 'shot' })
  })

  test('構えて撃つと弾が 1 つ減る。動作は変わらない', () => {
    const shot = aimed().use()
    expect(shot.ok && shot.event).toBe('shot')
    expect(look(after(shot))).toMatchObject({ act: null, left: 29, aiming: true })
  })

  test('弾が無ければ撃てない (0 未満にならない) — empty。リロードで戻る', () => {
    let player = aimed()
    for (let i = 0; i < 30; i++) player = after(player.use())
    expect(player.left).toBe(0)
    expect(refused(player.use())).toEqual(['empty'])
    expect(player.options().use).toEqual({ can: false, event: 'shot' })
    expect(after(after(player.reload()).tick(2.5).player.use()).left).toBe(29)
  })

  test('残りは銃に残る。持ち替えて戻っても減ったまま (2026-12-30 本人「残りの弾数は銃に紐づく」)', () => {
    const shot = after(aimed().use())
    expect(shot.change({ held: 'grenade' }).player.left).toBe(3)
    expect(shot.change({ held: 'grenade' }).player.change({ held: 'm4' }).player.left).toBe(29)
    const thrown = after(spawn().change({ held: 'grenade', aiming: true }).player.finish().use())
    expect(thrown.change({ held: 'm4' }).player.change({ held: 'grenade' }).player.left).toBe(2)
  })

  test('素手では何も使えない — unarmed-no-use', () => {
    expect(refused(spawn().change({ held: 'none' }).player.use())).toEqual(['unarmed-no-use'])
    expect(spawn().change({ held: 'none' }).player.options().use).toBeNull()
  })

  test('駄目な理由は全部返る。ローリング中・構えていない・弾切れなら 3 つとも (2026-12-30 本人)', () => {
    let player = aimed()
    for (let i = 0; i < 30; i++) player = after(player.use())
    const rolling = after(player.change({ aiming: false }).player.roll('stand'))
    expect(refused(rolling.use())).toEqual(['busy-roll', 'needs-aim', 'empty'])
    // 素手なら残りの因子は適用しない (持っていない物の弾切れは出ない)
    expect(refused(after(spawn().change({ held: 'none' }).player.roll('stand')).use())).toEqual(['unarmed-no-use', 'busy-roll'])
  })
})

describe('投げる', () => {
  const grenade = () => spawn().change({ held: 'grenade' }).player
  // 構えると振りかぶる (動作)。振りかぶり切ってから投げられる
  const windup = () => grenade().change({ aiming: true }).player.finish()

  test('振りかぶっている時だけ投げられる (構える → 投擲) — needs-aim', () => {
    expect(refused(grenade().use())).toEqual(['needs-aim'])
    expect(look(after(windup().use()))).toMatchObject({ act: 'throw', left: 2, aiming: true })
  })

  test('投げている間は持ち物・姿勢を変えられず、もう 1 つは投げられない — busy-throw。構えのボタンは離せる', () => {
    const throwing = after(windup().use())
    const tried = throwing.change({ held: 'm4', stance: 'crouch' })
    expect(look(tried.player)).toMatchObject({ held: 'grenade', stance: 'stand' })
    expect(tried.notes).toEqual([
      { rule: 'busy-throw', effect: 'refused', key: 'held' },
      { rule: 'busy-throw', effect: 'refused', key: 'stance' },
    ])
    expect(throwing.options()).toMatchObject({ stances: [], helds: [], unaim: true })
    expect(refused(throwing.use())).toEqual(['busy-throw'])
    expect(throwing.change({ aiming: false }).player.aiming).toBe(false)
  })

  test('投げ終わりは構えたまま、次の 1 つを振りかぶる。構えを解いていれば何もしない (構え直すかは application の方針)', () => {
    expect(look(after(windup().use()).finish())).toMatchObject({ act: 'windup', aiming: true })
    expect(look(after(windup().use()).change({ aiming: false }).player.finish())).toMatchObject({ act: null, aiming: false })
  })
})

describe('振りかぶる', () => {
  const grenade = () => spawn().change({ held: 'grenade' }).player
  test('投げる物を構えると振りかぶる。振りかぶっている間は投げられない — busy-windup', () => {
    const winding = grenade().change({ aiming: true }).player
    expect(look(winding)).toMatchObject({ act: 'windup', aiming: true })
    expect(refused(winding.use())).toEqual(['busy-windup'])
    expect(look(winding.finish())).toMatchObject({ act: null, aiming: true })
  })

  test('振りかぶり切った後は、立ち ⇔ しゃがみを変えても振りかぶり直さない (2027-01-02 本人「毎回閉まっちゃってる」)', () => {
    const wound = grenade().change({ aiming: true }).player.finish()
    const crouched = wound.change({ stance: 'crouch' }).player
    expect(look(crouched)).toMatchObject({ stance: 'crouch', act: null, aiming: true })
    expect(look(crouched.change({ stance: 'stand' }).player)).toMatchObject({ stance: 'stand', act: null, aiming: true })
  })

  test('振りかぶっている間に構えを解く・持ち替えると、振りかぶるのは止まる。銃は構えても振りかぶらない', () => {
    const winding = grenade().change({ aiming: true }).player
    expect(look(winding.change({ aiming: false }).player)).toMatchObject({ act: null, aiming: false })
    expect(look(winding.change({ held: 'm4' }).player)).toMatchObject({ act: null, aiming: true })
    expect(spawn().change({ aiming: true }).player.act).toBeNull()
  })
})

describe('転がる', () => {
  test('立ち・しゃがみから転がれる。伏せたまま (roll-stance)・構えたまま (no-roll-aiming) は転がれない', () => {
    expect(spawn().roll('stand').ok).toBe(true)
    expect(spawn().change({ stance: 'crouch' }).player.roll('crouch').ok).toBe(true)
    expect(refused(spawn().change({ stance: 'prone' }).player.finish().roll('stand'))).toEqual(['roll-stance'])
    expect(refused(spawn().change({ aiming: true }).player.roll('stand'))).toEqual(['no-roll-aiming'])
    expect(spawn().change({ stance: 'prone' }).player.finish().options().roll).toBe(false)
  })

  test('頼んだ姿勢で終わる。始めた姿勢のままか、伏せ (しゃがんで転がると、しゃがんで終わる) — roll-end', () => {
    const crouched = spawn().change({ stance: 'crouch' }).player
    const rolling = after(crouched.roll('crouch'))
    expect(rolling.actEnds).toBe('crouch')
    expect(look(rolling.finish())).toMatchObject({ act: null, stance: 'crouch' })
    expect(look(after(spawn().roll('stand')).finish())).toMatchObject({ act: null, stance: 'stand' })
    expect(refused(crouched.roll('stand'))).toEqual(['roll-end'])
    expect(refused(spawn().roll('crouch'))).toEqual(['roll-end'])
    expect(look(after(spawn().roll('prone')).finish())).toMatchObject({ act: null, stance: 'prone' })
    // 終わった後は、頼んだ姿勢も消える
    expect(rolling.finish().actEnds).toBeNull()
  })

  test('転がっている間に終わり方を変えられる (伏せで終える)。終われない姿勢は断る。転がっていなければ変えられない — no-end-to-change', () => {
    const rolling = after(spawn().roll('stand'))
    const prone = rolling.endAs('prone')
    expect(prone.ok && prone.player.actEnds).toBe('prone')
    expect(prone.ok && look(prone.player.finish()).stance).toBe('prone')
    const no = rolling.endAs('crouch')
    expect(!no.ok && no.rules).toEqual(['roll-end'])
    const idle = spawn().endAs('prone')
    expect(!idle.ok && idle.rules).toEqual(['no-end-to-change'])
  })

  test('伏せて構えたまま転がろうとすると、要ることの不足が両方返る — roll-stance / no-roll-aiming', () => {
    expect(refused(spawn().change({ stance: 'prone', aiming: true }).player.finish().roll('stand'))).toEqual(['roll-stance', 'no-roll-aiming'])
  })

  test('転がっている間は姿勢・持ち物・構えを変えられない (busy-roll)。動きは変えられる。撃てない', () => {
    const rolling = after(spawn().roll('stand'))
    const tried = rolling.change({ stance: 'prone', held: 'none', aiming: true, gait: 'run' })
    expect(look(tried.player)).toMatchObject({ stance: 'stand', held: 'm4', aiming: false, gait: 'run' })
    expect(tried.notes.map((n) => `${n.rule}:${n.key}`)).toEqual(['busy-roll:stance', 'busy-roll:held', 'busy-roll:aiming'])
    expect(rolling.options()).toMatchObject({ stances: [], helds: [], aim: false, roll: false, use: { can: false } })
    expect(refused(rolling.use())).toEqual(['busy-roll', 'needs-aim'])
    expect(refused(rolling.roll('stand'))).toEqual(['busy-roll'])
    expect(rolling.finish().act).toBeNull()
  })
})

describe('リロード', () => {
  /** 5 発撃った体 (弾倉 25・予備 90) */
  const shot5 = () => {
    let b = aimed()
    for (let i = 0; i < 5; i++) b = after(b.use())
    return b
  }

  test('銃だけ・弾倉が満杯でない・予備がある時にできる — reload-not-gun / magazine-full / no-reserve', () => {
    expect(refused(spawn().reload())).toEqual(['magazine-full'])
    expect(refused(spawn().change({ held: 'grenade' }).player.reload())).toEqual(['reload-not-gun'])
    expect(after(shot5().reload()).act).toBe('reload')
  })

  test('ローリング中に満杯の銃をリロードしようとすると、状況と物の両方が返る — busy-roll / magazine-full', () => {
    expect(refused(after(spawn().roll('stand')).reload())).toEqual(['busy-roll', 'magazine-full'])
    expect(refused(after(spawn().change({ held: 'grenade' }).player.roll('stand')).reload())).toEqual(['reload-not-gun', 'busy-roll'])
  })

  test('長さ (2.5 秒) まで進めると、空いた分だけ予備から移る。弾倉は装弾数を超えない', () => {
    const t = after(shot5().reload()).tick(2.5)
    expect(t.events).toEqual(['loaded', 'reloaded'])
    expect(look(t.player)).toMatchObject({ act: null, left: 30 })
    expect(t.player.reserve).toBe(85)
  })

  test('予備が空いた分より少なければ、予備の分だけ移る (予備は 0 未満にならない)', () => {
    const empty = (b: Player) => {
      while ((b.left ?? 0) > 0) b = after(b.use())
      return b
    }
    // 予備 90 → 5 発撃って満たすと 85 → 空にして満たすを 2 回で 25
    let b = after(shot5().reload()).tick(2.5).player
    for (let i = 0; i < 2; i++) b = after(empty(b).reload()).tick(2.5).player
    expect(b.reserve).toBe(25)
    const last = after(empty(b).reload()).tick(2.5).player
    expect(last.left).toBe(25)
    expect(last.reserve).toBe(0)
    expect(refused(after(last.use()).reload())).toEqual(['no-reserve'])
  })

  test('弾が移る位置の前に転がると、リロードは止まり、弾は移らない — reload-cancelled', () => {
    // 構えたままは転がれないので、構えを解いてから
    const reloading = after(shot5().reload()).tick(2.0).player.change({ aiming: false }).player
    const rolled = reloading.roll('stand')
    expect(rolled.ok && rolled.notes).toEqual([{ rule: 'reload-cancelled', effect: 'adjusted' }])
    const player = after(rolled)
    expect(look(player)).toMatchObject({ act: 'roll', left: 25 })
    expect(player.reserve).toBe(90)
  })

  test('弾が移る位置の前に持ち替えると、リロードは止まり、弾は移らない', () => {
    const switched = after(shot5().reload()).tick(1.0).player.change({ held: 'grenade' })
    expect(switched.notes).toEqual([{ rule: 'reload-cancelled', effect: 'adjusted' }])
    const back = switched.player.change({ held: 'm4' }).player
    expect(look(back)).toMatchObject({ act: null, left: 25 })
  })

  test('リロードの間は撃てない (busy-reload)。姿勢・構えは変えられる', () => {
    const reloading = after(shot5().reload())
    expect(refused(reloading.use())).toEqual(['busy-reload'])
    expect(look(reloading.change({ stance: 'crouch', aiming: false }).player)).toMatchObject({ stance: 'crouch', aiming: false, act: 'reload' })
  })
})

describe('跳び越える', () => {
  test('立ち・しゃがみから、構えていない時だけ — vault-stance / no-vault-aiming', () => {
    expect(after(spawn().change({ stance: 'crouch' }).player.vault(false, 'crouch')).act).toBe('vault')
    expect(refused(spawn().change({ stance: 'prone' }).player.finish().vault(false, 'stand'))).toEqual(['vault-stance'])
    expect(refused(aimed().vault(true, 'stand'))).toEqual(['no-vault-aiming'])
  })

  test('頼んだ姿勢で終わる。今は始めた姿勢のままだけ (しゃがんで跳び越えると、しゃがんで終わる) — vault-end', () => {
    const crouched = spawn().change({ stance: 'crouch' }).player
    for (const up of [false, true]) {
      const going = after(crouched.vault(up, 'crouch'))
      expect(going.actEnds).toBe('crouch')
      expect(look(going.finish())).toMatchObject({ act: null, stance: 'crouch' })
      expect(look(after(spawn().vault(up, 'stand')).finish())).toMatchObject({ act: null, stance: 'stand' })
      expect(refused(crouched.vault(up, 'stand'))).toEqual(['vault-end'])
      expect(refused(spawn().vault(up, 'prone'))).toEqual(['vault-end'])
    }
  })

  test('跳び越えている間は撃てない・転がれない — busy-vault', () => {
    const vaulting = after(spawn().vault(false, 'stand'))
    expect(refused(vaulting.roll('stand'))).toEqual(['busy-vault'])
    expect(refused(vaulting.use())).toEqual(['busy-vault', 'needs-aim'])
    expect(vaulting.change({ aiming: true }).notes.map((n) => n.rule)).toEqual(['busy-vault'])
  })
})

describe('ぶら下がる', () => {
  // 手を掛け終わって、ぶら下がって待つ
  const hanging = () => after(spawn().hang()).finish()

  test('立ち・しゃがみからぶら下がる。伏せからはできない — hang-stance。構えは解ける', () => {
    expect(look(hanging())).toMatchObject({ stance: 'hang', gait: 'still', act: null })
    expect(refused(spawn().change({ stance: 'prone' }).player.finish().hang())).toEqual(['hang-stance'])
    const fromAim = aimed().hang()
    expect(fromAim.ok && look(fromAim.player).aiming).toBe(false)
  })

  test('姿勢を変えるだけではぶら下がれない — hang-needs-grab。選べる姿勢にも出ない', () => {
    expect(spawn().change({ stance: 'hang' }).notes.map((n) => `${n.rule}:${n.effect}`)).toEqual(['hang-needs-grab:refused'])
    expect(spawn().change({ stance: 'hang' }).player.stance).toBe('stand')
    expect(spawn().options().stances).toEqual(['stand', 'crouch', 'prone'])
  })

  test('歩いていてもぶら下がると止まる。構えも解ける (記録に出す) — hanging', () => {
    const o = aimed().change({ gait: 'walk' }).player.hang()
    expect(o.ok && o.notes.map((n) => `${n.rule}:${n.key}`)).toEqual(['hanging:aiming', 'hanging:gait'])
  })

  test('ぶら下がっている間は横へ動く (歩く) だけ。走れない・構えられない・撃てない・姿勢を変えられない — hanging', () => {
    expect(hanging().options().gaits).toEqual(['still', 'walk'])
    expect(hanging().change({ gait: 'run' }).notes.map((n) => n.rule)).toEqual(['hang-no-run'])
    expect(hanging().change({ aiming: true, stance: 'stand' }).notes.map((n) => n.rule)).toEqual(['hanging', 'hanging'])
    expect(refused(hanging().reload())).toEqual(['hanging', 'magazine-full'])
    expect(refused(hanging().roll('stand'))).toEqual(['hanging', 'roll-stance'])
  })

  test('まず手を掛ける (grab、重心が落ちる)。落ちきるまで登れない・手を離せない — busy-grab', () => {
    const grabbing = after(spawn().hang())
    expect(look(grabbing)).toMatchObject({ stance: 'hang', act: 'grab' })
    expect(refused(grabbing.climb())).toEqual(['busy-grab'])
    expect(refused(grabbing.drop())).toEqual(['busy-grab'])
    expect(after(grabbing.blast()).down).toBe('downed')
  })

  test('登る・手を離すはぶら下がっている時だけ — not-hanging。登るとしゃがみ、手を離すと立つ', () => {
    expect(refused(spawn().climb())).toEqual(['not-hanging'])
    expect(look(after(hanging().climb()).finish())).toMatchObject({ stance: 'crouch', act: null })
    expect(look(after(hanging().drop()).finish())).toMatchObject({ stance: 'stand', act: null })
  })
})

describe('吹き飛ぶ (倒れる・死ぬ)', () => {
  test('何をしていても、途中でも倒れる — 転がる・跳び越える・ぶら下がる・リロードの途中 (interrupted)', () => {
    const busy = [after(spawn().roll('stand')), after(spawn().vault(false, 'stand')), after(spawn().hang()), after(after(aimed().use()).reload())]
    for (const b of busy) {
      const o = b.blast()
      expect(o.ok && o.notes.map((n) => n.rule)).toEqual(['interrupted'])
      expect(look(after(o))).toMatchObject({ act: null, stance: 'prone', aiming: false })
      expect(after(o).down).toBe('downed')
    }
  })

  test('倒れている間は構える・撃つ・持ち替えるはできる。動く・姿勢・転がる・リロードはできない — downed', () => {
    const downed = after(after(aimed().use()).blast())
    expect(downed.headHeight).toBe(0.3)
    const aimedDown = downed.change({ aiming: true }).player
    expect(aimedDown.aiming).toBe(true)
    expect(aimedDown.use().ok).toBe(true)
    expect(downed.change({ held: 'grenade' }).player.held).toBe('grenade')
    expect(downed.change({ gait: 'run', stance: 'stand' }).notes.map((n) => n.rule)).toEqual(['downed', 'downed'])
    expect(refused(downed.roll('stand'))).toEqual(['downed', 'roll-stance'])
    expect(refused(downed.reload())).toEqual(['downed'])
  })

  test('起き上がるのは倒れている時だけ — not-downed。途中では止められない (busy-stand-up)。終わると立つ', () => {
    expect(refused(spawn().standUp())).toEqual(['not-downed'])
    const rising = after(after(spawn().blast()).standUp())
    expect(rising.change({ aiming: true }).notes.map((n) => n.rule)).toEqual(['busy-stand-up'])
    const up = rising.finish()
    expect(look(up)).toMatchObject({ stance: 'stand', act: null })
    expect(up.down).toBe('none')
  })

  test('倒れている間・起き上がる途中は、もう吹き飛ばない — downed (mgo と同じ)', () => {
    const downed = after(spawn().blast())
    expect(refused(downed.blast())).toEqual(['downed'])
    expect(refused(after(downed.standUp()).blast())).toEqual(['downed'])
    expect(downed.options().blast).toBe(false)
  })

  test('ぶら下がったまま死ぬと、落ちて伏せ', () => {
    const dead = after(after(spawn().hang()).finish().die())
    expect([dead.stance, dead.down]).toEqual(['prone', 'dead'])
  })

  test('死ぬと何もできない — dead。死んだ時の姿勢はそのまま', () => {
    const dead = after(spawn().change({ stance: 'crouch' }).player.die())
    expect(dead.down).toBe('dead')
    expect(dead.stance).toBe('crouch')
    expect(refused(dead.blast())).toEqual(['dead'])
    expect(refused(dead.standUp())).toEqual(['dead', 'not-downed'])
    expect(dead.change({ aiming: true }).notes.map((n) => n.rule)).toEqual(['dead'])
    expect(dead.options()).toMatchObject({ gaits: [], stances: [], helds: [], aim: false, blast: false })
  })
})

describe('型の終わり (finish)', () => {
  test('リロードは型の終わりでは終わらない (弾が移らないまま終わらせない)', () => {
    let player = aimed()
    for (let i = 0; i < 5; i++) player = after(player.use())
    const reloading = after(player.reload())
    expect(reloading.finish().act).toBe('reload')
  })
})

describe('装備', () => {
  test('渡された装備で湧く。手に持つ物の種類で体が決まる (何を持って湧くかは application が決める)', () => {
    const thrower = Player.spawn({ weapons: ['m4', 'grenade'], held: 'grenade' })
    expect(look(thrower)).toMatchObject({ held: 'grenade', left: 3 })
    expect(thrower.kind).toBe('throwable')
    expect(Player.spawn({ weapons: ['m4', 'grenade'], held: 'none' }).kind).toBeNull()
  })

  test('何も持たずに湧ける。持ち替えの候補は持っている物と素手だけ', () => {
    const bare = Player.spawn({ weapons: [], held: 'none' })
    expect(look(bare)).toMatchObject({ held: 'none', left: null })
    expect(bare.options().helds).toEqual(['none'])
    expect(Player.spawn({ weapons: ['grenade'], held: 'grenade' }).options().helds).toEqual(['grenade', 'none'])
  })

  test('持っていない物には持ち替えられない — not-carried。状況で断る理由も一緒に返す', () => {
    const gunOnly = Player.spawn({ weapons: ['m4'], held: 'm4' })
    const tried = gunOnly.change({ held: 'grenade' })
    expect(tried.player.held).toBe('m4')
    expect(tried.notes.map((n) => `${n.rule}:${n.key}`)).toEqual(['not-carried:held'])
    const rolling = after(gunOnly.roll('stand')).change({ held: 'grenade' })
    expect(rolling.notes.map((n) => n.rule)).toEqual(['busy-roll', 'not-carried'])
  })

  test('持っていない物を手に持って湧く装備は止める (作る側の誤り)', () => {
    expect(() => Player.spawn({ weapons: [], held: 'm4' })).toThrow()
  })
})

describe('作り方', () => {
  test('Player・武器はディレクトリの外で作れない (# の欄を持ち、constructor は内側だけ)', () => {
    const player = spawn()
    // @ts-expect-error — ただのオブジェクトは Player にならない
    const fakePlayer: Player = { ...player }
    expect(fakePlayer instanceof Player).toBe(false)
    const item = Weapon.spawn('m4')
    // @ts-expect-error — ただのオブジェクトは Weapon にならない
    const fakeItem: Weapon = { ...item }
    expect(fakeItem instanceof Weapon).toBe(false)
    // @ts-expect-error — constructor は内側だけ (呼ばない。型で止まることだけを見る)
    const makePlayer = () => new Player()
    // @ts-expect-error — 同上
    const makeItem = () => new Weapon()
    expect([typeof makePlayer, typeof makeItem]).toEqual(['function', 'function'])
  })
})

describe('スタミナ (麻酔・眠り)', () => {
  const sedated = (p: Player, times: number) => {
    for (let i = 0; i < times; i++) p = after(p.sedate(25))
    return p
  }

  test('麻酔でスタミナが減り、0 で眠る (伏せて止まり、構えは解ける)。眠っている間は何もできない — asleep', () => {
    const tired = sedated(aimed(), 3)
    expect(tired.stamina).toBe(25)
    expect(tired.down).toBe('none')
    const asleep = after(tired.sedate(25))
    expect(look(asleep)).toMatchObject({ stance: 'prone', gait: 'still', aiming: false })
    expect(asleep.down).toBe('asleep')
    expect(refused(asleep.roll('stand'))).toEqual(['asleep', 'roll-stance'])
    expect(refused(asleep.sedate(25))).toEqual(['asleep'])
    expect(asleep.options()).toMatchObject({ gaits: [], stances: [], helds: [], aim: false, sedate: false, die: true })
  })

  test('60 秒で起きる。起きるとスタミナは満タン', () => {
    const asleep = sedated(spawn(), 4)
    expect(asleep.sleepLeft).toBe(60)
    const almost = asleep.tick(59.5)
    expect(almost.player.down).toBe('asleep')
    const woke = almost.player.tick(1)
    expect(woke.events).toEqual(['woke'])
    expect(woke.player.down).toBe('none')
    expect(woke.player.stamina).toBe(100)
  })

  test('しゃがんで止まって 1.5 秒経つと、1 秒に 5 ずつ戻る。立つと待ちからやり直し', () => {
    const tired = sedated(spawn(), 2).change({ stance: 'crouch' }).player
    expect(tired.tick(1).player.stamina).toBe(50)
    expect(tired.tick(1).player.tick(1).player.stamina).toBe(52.5)
    expect(sedated(spawn(), 2).tick(5).player.stamina).toBe(50)
  })
})

describe('グリップ', () => {
  const hanging = (p: Player = spawn()) => after(p.hang()).finish()

  test('ぶら下がっていられる時間はスタミナで決まる (満タンで 10 秒)。過ぎたら手が離れる — grip-out', () => {
    const h = hanging()
    expect(h.gripLeft).toBe(10)
    const before = h.tick(9.9)
    expect(before.player.act).toBeNull()
    const out = before.player.tick(0.2)
    expect(out.events).toEqual(['drop'])
    expect(out.notes.map((n) => n.rule)).toEqual(['grip-out'])
    expect(out.player.act).toBe('drop')
  })

  test('麻酔でスタミナが少ないと、ぶら下がれる時間も短い。ぶら下がっている間に受けても縮む', () => {
    expect(hanging(after(spawn().sedate(75))).gripLeft).toBe(2.5)
    const h = hanging().tick(5).player
    const hit = after(h.sedate(75))
    expect(hit.gripLeft).toBe(0)
    expect(hit.tick(0.01).player.act).toBe('drop')
  })

  test('グリップでスタミナは減らず、眠らない。地面に足が着いたら数え直す', () => {
    const fell = hanging().tick(10.1).player
    expect(fell.stamina).toBe(100)
    expect(fell.down).toBe('none')
    const landed = fell.finish()
    expect(landed.gripLeft).toBeNull()
    expect(hanging(landed).gripLeft).toBe(10)
  })
})

describe('落ちる (手を離した時の着地)', () => {
  // domain は下までの高さを持たない。手を離す (drop) と落ち始め、何m落ちたかを与えられて fell が反応を答える
  const hanging = (p: Player = spawn()) => after(p.hang()).finish()
  const fellFrom = (height: number, p: Player = spawn()) => {
    const dropped = after(hanging(p).drop())
    const landed = dropped.fell(height)
    if (!landed.ok) throw new Error('落ちていない')
    return landed
  }

  test('手を離しただけでは着地の反応は無い。4.1m までは軽い着地 (drop) で体力は減らない', () => {
    const dropped = after(hanging().drop())
    expect(dropped.act).toBe('drop')
    expect(dropped.life).toBe(100)
    for (const height of [1, 4]) {
      const landed = fellFrom(height)
      expect(landed.player.act).toBe('drop')
      expect(landed.player.life).toBe(100)
      expect(landed.notes).toEqual([])
    }
  })

  test('それより高いと強着地 (dropHard) で、体力が減る (5m で 14・10m で 75) — fall。終わると立つ', () => {
    const five = fellFrom(5)
    expect(five.player.act).toBe('dropHard')
    expect(five.player.life).toBe(86)
    expect(five.notes).toEqual([{ rule: 'fall', effect: 'adjusted' }])
    expect(five.player.finish().stance).toBe('stand')
    expect(fellFrom(10).player.life).toBe(25)
  })

  test('体力が 0 になる高さでも、まず着地する (dropFatal)。死ぬのは着地が終わった時で、しゃがんだまま死んでいる。減った分は残る', () => {
    const landed = fellFrom(15)
    expect(landed.player.act).toBe('dropFatal')
    expect(landed.player.down).toBe('none')
    expect(landed.player.life).toBe(0)
    expect(landed.player.options().gaits).toEqual([])
    const dead = landed.player.finish()
    expect(look(dead)).toMatchObject({ stance: 'crouch', act: null, gait: 'still' })
    expect(dead.down).toBe('dead')
    const twice = fellFrom(10, fellFrom(10).player.finish())
    expect(twice.player.act).toBe('dropFatal')
  })

  test('落ちていない時に fell は断る。反応は 1 回だけ (not-falling)', () => {
    expect(refused(spawn().fell(10))).toEqual(['not-falling'])
    expect(refused(hanging().fell(10))).toEqual(['not-falling'])
    expect(refused(fellFrom(5).player.fell(5))).toEqual(['not-falling'])
    expect(refused(fellFrom(1).player.fell(15))).toEqual(['not-falling'])
  })

  test('グリップが尽きて手が離れた時も、落ち始めるだけ。反応は高さを与えられてから', () => {
    const out = hanging().tick(10.1)
    expect(out.events).toEqual(['drop'])
    expect(out.notes.map((n) => n.rule)).toEqual(['grip-out'])
    expect(out.player.act).toBe('drop')
    expect(out.player.life).toBe(100)
    const landed = out.player.fell(10)
    expect(landed.ok && landed.player.act).toBe('dropHard')
    expect(landed.ok && landed.player.life).toBe(25)
    expect(landed.ok && landed.notes.map((n) => n.rule)).toEqual(['fall'])
  })

test('着地の型の間に死ぬと、落ちて伏せ', () => {
    const landed = fellFrom(5).player
    expect(landed.act).toBe('dropHard')
    expect(after(landed.die()).stance).toBe('prone')
  })

  test('登るなら高さは関係ない', () => {
    expect(after(hanging().climb()).life).toBe(100)
  })
})

describe('伏せ ⇔ しゃがみ (時間がかかる)', () => {
  test('伏せからしゃがむと、まず動作 (proneRise) になり、姿勢は伏せのまま。止まって構えを解く。終わるとしゃがむ', () => {
    const prone = spawn().change({ stance: 'prone' }).player.finish().change({ aiming: true, gait: 'walk' }).player
    const rising = prone.change({ stance: 'crouch' }).player
    expect(look(rising)).toMatchObject({ stance: 'prone', act: 'proneRise', gait: 'still', aiming: false })
    expect(look(rising.finish())).toMatchObject({ stance: 'crouch', act: null })
  })

  test('しゃがみから伏せるのも動作 (proneDown)。終わると伏せる', () => {
    const lying = spawn().change({ stance: 'crouch' }).player.change({ stance: 'prone' }).player
    expect(look(lying)).toMatchObject({ stance: 'crouch', act: 'proneDown' })
    expect(lying.finish().stance).toBe('prone')
  })

  test('変えている間は、歩く・構える・撃つ・転がるもできない — busy-stance', () => {
    const rising = spawn().change({ stance: 'prone' }).player.finish().change({ stance: 'crouch' }).player
    const changed = rising.change({ gait: 'walk', aiming: true })
    expect(look(changed.player)).toMatchObject({ gait: 'still', aiming: false, act: 'proneRise' })
    expect(changed.notes.map((n) => n.rule)).toContain('busy-stance')
    expect(refused(rising.roll('stand'))).toContain('busy-stance')
    expect(rising.options().gaits).toEqual([])
  })

  test('伏せから立つのも動作 (proneStand)。姿勢は伏せのまま、終わると立つ', () => {
    const standing = spawn().change({ stance: 'prone' }).player.finish().change({ stance: 'stand' }).player
    expect(look(standing)).toMatchObject({ stance: 'prone', act: 'proneStand' })
    expect(refused(standing.roll('stand'))).toContain('busy-stance')
    expect(standing.finish().stance).toBe('stand')
  })

  test('立ち ⇔ しゃがみは構えたまま。伏せへ行く・伏せから離れる時は構えを解く', () => {
    const aimedCrouch = spawn().change({ stance: 'crouch', aiming: true }).player
    expect(look(aimedCrouch)).toMatchObject({ stance: 'crouch', aiming: true, act: null })
    // 構えたままなら動作にせず、すぐ立つ (立ちからしゃがむ時と同じ)
    expect(look(aimedCrouch.change({ stance: 'stand' }).player)).toMatchObject({ stance: 'stand', act: null, aiming: true })
    expect(aimed().change({ stance: 'prone' }).player.aiming).toBe(false)
    expect(aimedCrouch.change({ stance: 'prone' }).player.aiming).toBe(false)
  })

  test('しゃがみ歩きのまま立つ時は動作にせず、すぐ立って動き続ける。立ち上がる途中で動き始めたら打ち切って動く', () => {
    const walking = spawn().change({ stance: 'crouch' }).player.change({ gait: 'walk' }).player
    expect(look(walking.change({ stance: 'stand' }).player)).toMatchObject({ stance: 'stand', gait: 'walk', act: null })
    const rising = spawn().change({ stance: 'crouch' }).player.change({ stance: 'stand' }).player
    expect(look(rising)).toMatchObject({ act: 'crouchStand', stance: 'crouch' })
    expect(look(rising.change({ gait: 'run' }).player)).toMatchObject({ stance: 'stand', gait: 'run', act: null })
  })

  test('立ち上がる途中でも構えられる。打ち切ってすぐ立って構える (手榴弾なら振りかぶる)', () => {
    const rising = spawn().change({ stance: 'crouch' }).player.change({ stance: 'stand' }).player
    expect(look(rising.change({ aiming: true }).player)).toMatchObject({ stance: 'stand', aiming: true, act: null })
    const grenadeRising = spawn().change({ held: 'grenade', stance: 'crouch' }).player.change({ stance: 'stand' }).player
    expect(look(grenadeRising.change({ aiming: true }).player)).toMatchObject({ stance: 'stand', aiming: true, act: 'windup' })
  })

  test('しゃがみから立つのも動作 (crouchStand)。終わると立つ', () => {
    const standing = spawn().change({ stance: 'crouch' }).player.change({ stance: 'stand' }).player
    expect(look(standing)).toMatchObject({ stance: 'crouch', act: 'crouchStand' })
    expect(standing.finish().stance).toBe('stand')
  })

  test('立ちから伏せるのも動作 (standProne)。終わるまで姿勢は立ちのまま、その間は何もできない (busy-stance)。終わると伏せる', () => {
    const lying = spawn().change({ stance: 'prone' }).player
    expect(look(lying)).toMatchObject({ stance: 'stand', act: 'standProne' })
    expect(refused(lying.roll('stand'))).toContain('busy-stance')
    expect(lying.finish().stance).toBe('prone')
  })

  test('立ちからしゃがむのは今のまま、すぐ変わる', () => {
    expect(spawn().change({ stance: 'crouch' }).player.act).toBeNull()
  })
})

describe('はしご (登る。降りるはまだ)', () => {
  const onLadder = () => after(spawn().change({ aiming: true }).player.ladder()).finish()

  test('掴むと、まず掴む動作 (ladderMount)。構えは解け、止まる。終わるとはしごに掴まって止まる', () => {
    const mounting = after(spawn().change({ aiming: true, gait: 'walk' }).player.ladder())
    expect(look(mounting)).toMatchObject({ stance: 'ladder', act: 'ladderMount', aiming: false, gait: 'still' })
    expect(look(mounting.finish())).toMatchObject({ stance: 'ladder', act: null })
  })

  test('姿勢を変えるだけでは掴まれない。伏せからは掴めない', () => {
    expect(spawn().change({ stance: 'ladder' }).notes.map((n) => n.rule)).toContain('ladder-needs-grab')
    expect(refused(spawn().change({ stance: 'prone' }).player.finish().ladder())).toEqual(['ladder-stance'])
  })

  test('はしごの上では登る・止まるだけ。構える・撃つ・持ち替える・転がる・姿勢を変えるはできない (on-ladder)', () => {
    const p = onLadder()
    const changed = p.change({ aiming: true, held: 'grenade', stance: 'stand' })
    expect(changed.notes.map((n) => n.rule)).toEqual(['on-ladder', 'on-ladder', 'on-ladder'])
    expect(refused(p.roll('stand'))).toContain('on-ladder')
    expect(p.change({ gait: 'run' }).player.gait).toBe('walk')
  })

  test('上端までの高さと登る進みは domain に無い。時間だけでは登り切らない。上端に着いたことを与えられると登り切り (ladderTop)、終わると縁の上に立つ', () => {
    const p = onLadder()
    const climbing = p.change({ gait: 'walk' }).player
    expect(climbing.tick(60).events).not.toContain('ladderTop')
    expect(climbing.tick(60).player.stance).toBe('ladder')
    const top = climbing.ladderTop()
    expect(top.ok && top.event).toBe('ladderTop')
    expect(look(after(top))).toMatchObject({ stance: 'ladder', act: 'ladderTop', gait: 'still' })
    expect(look(after(top).finish())).toMatchObject({ stance: 'stand', act: null })
  })

  test('はしごに掴まっていない時に ladderTop は断る (not-on-ladder)。掴む・登り切る最中は busy-ladder', () => {
    expect(refused(spawn().ladderTop())).toEqual(['not-on-ladder'])
    const mounting = after(spawn().ladder())
    expect(refused(mounting.ladderTop())).toEqual(['busy-ladder'])
    expect(refused(after(onLadder().ladderTop()).ladderTop())).toEqual(['busy-ladder'])
  })


  test('はしごにはどれだけ掴まっていても手は離れない (グリップゲージは減らない)', () => {
    const p = onLadder()
    expect(p.gripLeft).toBeNull()
    const long = p.tick(60)
    expect(long.notes.map((n) => n.rule)).not.toContain('grip-out')
    expect(long.player.stance).toBe('ladder')
    expect(long.player.gripLeft).toBeNull()
  })

  test('上から掴むと、振り返って降り始める (ladderMountDown)。構えは解け、止まる。終わるとはしごに掴まって止まる。最中は busy-ladder', () => {
    const mounting = after(spawn().change({ aiming: true, gait: 'walk' }).player.ladder('top'))
    expect(look(mounting)).toMatchObject({ stance: 'ladder', act: 'ladderMountDown', aiming: false, gait: 'still' })
    expect(refused(mounting.ladderTop())).toEqual(['busy-ladder'])
    expect(look(mounting.finish())).toMatchObject({ stance: 'ladder', act: null })
    expect(refused(spawn().change({ stance: 'prone' }).player.finish().ladder('top'))).toEqual(['ladder-stance'])
  })

  test('はしごで死ぬと落ちて伏せ', () => {
    expect(after(onLadder().die()).stance).toBe('prone')
  })
})

describe('速さ・進む距離 (体の性能。Body が答える)', () => {
  test('床の上の速さは姿勢 × 歩き方 (mgo と同じ値)。構えると 0.55 倍', () => {
    expect(spawn().speed).toBe(0)
    expect(spawn().change({ gait: 'run' }).player.speed).toBeCloseTo(2.74)
    expect(spawn().change({ gait: 'walk' }).player.speed).toBeCloseTo(1.3)
    expect(spawn().change({ gait: 'walk', stance: 'crouch' }).player.speed).toBeCloseTo(0.9)
    expect(spawn().change({ gait: 'walk', aiming: true }).player.speed).toBeCloseTo(1.3 * 0.55)
  })

  test('動作の最中は速さでは進まない (転がるは決まりの距離で進む: 1.6 秒で 4.5m)', () => {
    const rolling = after(spawn().change({ gait: 'run' }).player.roll('stand'))
    expect(rolling.speed).toBe(0)
    expect(rolling.actMotion).toEqual({ seconds: 1.6, meters: 4.5 })
    expect(spawn().actMotion).toBeNull()
  })

  test('はしごを登る速さは 1 m/s (歩くより遅い)。床の上の速さは 0', () => {
    const climbing = after(spawn().ladder()).finish().change({ gait: 'walk' }).player
    expect(climbing.climbSpeed).toBe(1)
    expect(climbing.speed).toBe(0)
    expect(spawn().change({ gait: 'walk' }).player.climbSpeed).toBe(0)
  })
})
