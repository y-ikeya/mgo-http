import { describe, expect, test } from 'bun:test'
import type { Locomotion } from '../../../domain/player/locomotion'
import * as THREE from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js'
import { CharacterAnimator } from './animation'

/**
 * 上半身と下半身は別々の面で流している。**その組み合わせを試験で押さえる。**
 *
 * 描画は要らない — three のアニメーションは GL 無しで動く。実際の soldier.glb を
 * 読んで、実際の CharacterAnimator を回して、どのクリップに重みが乗っているかを見る。
 *
 * ここが無かったので「上半身だけ銃を構えたまま脚が転がる」「死体が構え直す」を
 * 2 回続けて出した。どちらも**目で見れば一目**だが、目で見るには実機が要る。
 */
const gltf = await new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).parseAsync(
  await Bun.file('../../packages/assets/models/soldier.glb').arrayBuffer(),
  '',
)

function animator(): CharacterAnimator {
  return new CharacterAnimator(gltf.scene.clone(true), gltf.animations, 4.5)
}

/** 重みが乗っているクリップ (上半身 / 下半身) */
function playing(anim: CharacterAnimator, layer: 'upper' | 'lower'): string[] {
  const actions = (anim as unknown as Record<string, Map<string, THREE.AnimationAction>>)[layer]
  return [...actions]
    .filter(([, action]) => action.getEffectiveWeight() > 0.5)
    .map(([key]) => key)
}

function run(anim: CharacterAnimator, seconds: number, locomotion: string, aiming = false): void {
  for (let i = 0; i < Math.round(seconds * 60); i++) {
    anim.setLocomotion(locomotion as never)
    anim.setAiming(aiming)
    anim.update(1 / 60)
  }
}

describe('堪える着地', () => {
  /**
   * **前の型が残ったまま終わっても、いま流れている型は畳まれない。**
   *
   * 「終わった」の受け口が、終わったのが何かを見ずに畳んでいた。回避ローリング
   * (1.6 秒) の直後に着地すると、その 0.22 秒後に前の roll が終わり、その通知で
   * **着地の上半身だけが構えへ戻る**。下半身は locomotion で決まるので着地の
   * まま残り、腰から上だけが銃を構え直して見えた。
   *
   * 実機で骨を測って初めて掴めた (手元の模擬では前の型が残らないので出ない)。
   */
  test('**前のローリングが終わっても、着地は畳まれない**', () => {
    const anim = animator()
    // 回避ローリングの途中で着地して堪える型へ移る。**前の roll はまだ流れている**
    anim.playRoll()
    run(anim, 0.9, 'roll', true)
    anim.playHardLand()

    // 混ざり切るまで待つ
    run(anim, 0.3, 'hard_land', true)
    expect(playing(anim, 'upper')).toEqual(['hard_land'])

    // 着地の残りを通して、**前の roll が終わる瞬間を跨ぐ**。
    // どの時点でも上半身は着地のまま
    for (let i = 0; i < Math.round(1.2 * 60); i++) {
      run(anim, 1 / 60, 'hard_land', true)
      expect(playing(anim, 'upper')).toEqual(['hard_land'])
    }
    expect(playing(anim, 'lower')).toEqual(['hard_land'])
  })

  /**
   * **1 周して頭へ戻っても、進んだぶんを引き戻さない。**
   *
   * 下半身の着地がループしていて (一度きりの一覧から漏れていた)、尺とロックが
   * ほぼ同時なので競り合っていた。先にクリップが頭へ戻った回だけ、根元の位置も
   * 先頭へ跳んで **1 フレームで 3m 戻る**。毎回は出ないので絵では掴みにくい。
   */
  test('**一度きりで流す。** 頭へ戻って引き戻されない', () => {
    const anim = animator()
    anim.playHardLand()
    const step = new THREE.Vector3()
    let back = 0
    // 尺 (1.67 秒) より長く回して、1 周を跨がせる
    for (let i = 0; i < Math.round(3 * 60); i++) {
      anim.setLocomotion('hard_land' as never)
      anim.update(1 / 60)
      if (anim.consumeRootMotion(step)) back = Math.max(back, Math.hypot(step.x, step.z))
    }
    // 1 フレームで大きく跳ぶことが無い (3m を 100 フレームで進むので 1 歩は数 cm)
    expect(back).toBeLessThan(0.5)
  })

  /**
   * **その場で堪える。転がらない。**
   *
   * 転がる型だった頃は 3m 進む必要があって、焼かれた移動を辿る仕掛けに
   * 載せていた。膝を突いて堪えるだけの型に差し替えたので、その仕掛けからは
   * 外してある — 残したままだと、着地した所から前へ滑る。
   */
  test('移動しない。**着地した所で堪える**', () => {
    const anim = animator()
    anim.playHardLand()
    const step = new THREE.Vector3()
    let travelled = 0
    for (let i = 0; i < Math.round(2.1 * 60); i++) {
      anim.setLocomotion('hard_land' as never)
      anim.update(1 / 60)
      if (anim.consumeRootMotion(step)) travelled += Math.hypot(step.x, step.z)
    }
    expect(travelled).toBe(0)
  })

  test('**上半身も一緒に転がる。** 銃を構えたまま脚だけ動かない', () => {
    const anim = animator()
    run(anim, 0.5, 'jump_loop', true)
    expect(playing(anim, 'upper')).toEqual(['aim'])

    anim.playHardLand()
    run(anim, 0.2, 'hard_land', true)
    expect(playing(anim, 'upper')).toEqual(['hard_land'])
    expect(playing(anim, 'lower')).toEqual(['hard_land'])
  })

  test('**受け身の途中で死んでも、死体は構え直さない。**', () => {
    const anim = animator()
    anim.playHardLand()
    run(anim, 0.2, 'hard_land', true)

    // player.setHealth(0) と同じ順で倒す
    anim.setAiming(false)
    anim.setFiring(false)
    anim.playDeath()
    run(anim, 0.2, 'death')
    expect(playing(anim, 'upper')).toEqual(['death'])

    // **受け身 (1.67 秒) が終わる時刻を跨ぐ。** ここで構えに戻っていた
    run(anim, 2.0, 'death')
    expect(playing(anim, 'upper')).toEqual(['death'])
    expect(playing(anim, 'lower')).toEqual(['death'])
  })
})

describe('構えを解く', () => {
  /** 動いている型の重みの合計。**1 に届かない分は T ポーズが埋める** */
  function total(anim: CharacterAnimator, layer: 'upper' | 'lower'): number {
    const actions = (anim as unknown as Record<string, Map<string, THREE.AnimationAction>>)[layer]
    let sum = 0
    for (const [, action] of actions) {
      if (action.isRunning()) sum += action.getEffectiveWeight()
    }
    return sum
  }

  test('**振りかぶりを解いても T ポーズを挟まない**', () => {
    const anim = animator()
    run(anim, 0.5, 'idle', true)
    anim.playThrow()
    run(anim, 0.3, 'idle', true)
    expect(total(anim, 'upper')).toBeGreaterThan(0.99)

    // Shift を離してやめる。**ここで一瞬 T ポーズになっていた**
    anim.cancelThrow()
    for (let i = 0; i < 30; i++) {
      anim.setLocomotion('idle')
      anim.setAiming(true)
      anim.update(1 / 60)
      expect(total(anim, 'upper')).toBeGreaterThan(0.99)
    }
  })
})

describe('弾倉を替える', () => {
  /** その型の再生速度 */
  function scaleOf(anim: CharacterAnimator, key: string): number {
    const actions = (anim as unknown as Record<string, Map<string, THREE.AnimationAction>>).upper
    return actions.get(key)?.getEffectiveTimeScale() ?? 0
  }

  test('**銃ごとの時間に型を合わせる。** どの銃も同じ尺にしない', () => {
    const anim = animator()
    const clip = (anim as unknown as { reloadDuration: number }).reloadDuration
    expect(clip).toBeGreaterThan(0)

    // P90 は 3.0 秒 (domain/item/weapons.ts)
    anim.playReload(3)
    expect(scaleOf(anim, 'reload')).toBeCloseTo(clip / 3, 3)

    // AK47 は 2.5 秒。**同じ型が速く回る**
    anim.playReload(2.5)
    expect(scaleOf(anim, 'reload')).toBeCloseTo(clip / 2.5, 3)
  })
})

/**
 * 転がりの「ロック」と「絵」は別。
 *
 * ロック (rolling) は終盤 (ROLL_EXIT_PHASE = 0.78) で先に解ける — 最終ポーズに
 * 固まった所からブレンドすると一拍止まって見えるため。**クリップはまだ 2 割
 * 残っている。**
 *
 * 同じ getter で兼ねていたせいで、手榴弾の振りかぶりが**転がりの尻尾の中で
 * 始まって終わり**、画面には一度も映らないのに投げられる状態になっていた。
 */
describe('転がりのロックと絵', () => {
  /** 1 フレームずつ進めて、それぞれが偽になった時刻を測る */
  function transitions(): { rolling: number; showing: number } {
    const anim = animator()
    anim.playRoll()
    let t = 0
    let rolling = Infinity
    let showing = Infinity
    for (let i = 0; i < 240; i++) {
      anim.setLocomotion('roll' as never)
      anim.setAiming(false)
      anim.update(1 / 60)
      t += 1 / 60
      if (rolling === Infinity && !anim.rolling) rolling = t
      if (showing === Infinity && !anim.rollShowing) showing = t
    }
    return { rolling, showing }
  }

  test('始めた直後はどちらも真', () => {
    const anim = animator()
    anim.playRoll()
    expect(anim.rolling).toBe(true)
    expect(anim.rollShowing).toBe(true)
  })

  /**
   * **ここが要。** ロックが先に解けて、絵はしばらく残る。
   *
   * この隙間 (実測 0.25 秒) に二段の型を始めると、振りかぶりが転がりの尻尾の
   * 中で終わって画面に映らない。**定数ではなく関係を留める** — 尺も時間倍率も
   * ROLL_EXIT_PHASE も調整される値なので、数字で書くと調整のたびに落ちる。
   */
  test('**ロックのほうが先に解ける。** そこで絵はまだ流れている', () => {
    const { rolling, showing } = transitions()
    expect(rolling).toBeLessThan(showing)
    // 隙間が潰れたら、二段の型を始めてよい判断が rolling で足りることになる。
    // そのときはこの試験ごと消す (getter を 1 つに戻せる)
    expect(showing - rolling).toBeGreaterThan(0.05)
  })

  test('絵が終われば両方とも偽', () => {
    const { showing } = transitions()
    expect(showing).toBeLessThan(2)
  })

  test('転がっていなければ最初から偽', () => {
    const anim = animator()
    run(anim, 0.5, 'idle')
    expect(anim.rolling).toBe(false)
    expect(anim.rollShowing).toBe(false)
  })
})


/**
 * 床へ行く型は、**頭から流さないと床に着かない。**
 *
 * 姿勢を切り替えるだけ (setLocomotion) だと、上半身が構えのままで、しかも
 * 重みの補間で入るので型が頭から流れない。**立ったまま寝ている**という形で
 * 出た — 実測すると腰が 1.01m で、立ち姿 (0.97m) とほとんど変わらない。
 *
 * 倒れる型は元から専用の道 (playDeath) を通していて、そちらは着く。眠りも
 * 同じ道 (playSleep) にした。**目で見れば一目**だが、目で見るには実機が要る。
 */
describe('床へ行く型', () => {
  /** その型を流し切ったあとの、腰と頭の高さ (m) */
  function settle(play: (anim: CharacterAnimator) => void): { hips: number; head: number } {
    const root = gltf.scene.clone(true)
    const anim = new CharacterAnimator(root, gltf.animations, 4.5)
    play(anim)
    for (let i = 0; i < 240; i++) anim.update(1 / 60)
    root.updateMatrixWorld(true)
    let hips = NaN
    let head = NaN
    root.traverse((o) => {
      if (o.name.endsWith('Hips')) hips = o.getWorldPosition(new THREE.Vector3()).y
      if (o.name.endsWith('Head')) head = o.getWorldPosition(new THREE.Vector3()).y
    })
    return { hips, head }
  }

  test('**倒れたら床に着く。** 立ち姿の高さに残らない', () => {
    const down = settle((anim) => anim.playDeath(true))
    expect(down.head).toBeLessThan(0.5)
    expect(down.hips).toBeLessThan(0.4)
  })

  test('**麻酔で眠っても床に着く。** 倒れるのと同じ道を通す', () => {
    const asleep = settle((anim) => anim.playSleep())
    expect(asleep.head).toBeLessThan(0.5)
    expect(asleep.hips).toBeLessThan(0.4)
  })

  test('姿勢を切り替えるだけでは着かない。**この差が不具合だった**', () => {
    const only = settle((anim) => {
      for (let i = 0; i < 240; i++) {
        anim.setLocomotion('sleep')
        anim.update(1 / 60)
      }
    })
    // 立ったまま。playSleep との差がそのまま「立ちながら寝ている」の正体
    expect(only.head).toBeGreaterThan(1.2)
  })
})

describe('脱力の立ち姿', () => {
  /**
   * **素材どおりに立っているか。** 腰→首が前後どちらへ振れているかを測る。
   *
   * 正 = 前傾 / 負 = のけぞり。前方は腰のラインの法線から取るので、
   * モデルがどちらを向いていても同じ数字になる。
   */
  function neckTilt(root: THREE.Object3D): number {
    root.updateMatrixWorld(true)
    const at = (suffix: string): THREE.Vector3 => {
      const hits: THREE.Object3D[] = []
      root.traverse((o) => {
        if (o.name.endsWith(suffix) && !o.name.includes('End')) hits.push(o)
      })
      const found = hits[0]
      if (!found) throw new Error(suffix)
      return found.getWorldPosition(new THREE.Vector3())
    }
    const hips = at('Hips')
    const right = at('RightUpLeg').sub(at('LeftUpLeg')).setY(0).normalize()
    const forward = new THREE.Vector3(0, 1, 0).cross(right).normalize()
    const d = at('Neck').sub(hips)
    return (Math.atan2(d.dot(forward), d.y) * 180) / Math.PI
  }

  /** クリップを 1 本そのまま流したときの首の振れ */
  function clipTilt(name: string): number {
    const root = gltf.scene.clone(true)
    const mixer = new THREE.AnimationMixer(root)
    const clip = gltf.animations.find((a: THREE.AnimationClip) => a.name === name)
    if (!clip) throw new Error(name)
    mixer.clipAction(clip).play()
    mixer.update(clip.duration / 2)
    return neckTilt(root)
  }

  /**
   * **素材は relaxed_idle (Rifle Idle.fbx) のまま、コードが 15° 反らせていた。**
   *
   * 2 つ重なっていた。腰の載せ替えが「作られた向きの差」を丸ごと消していて、
   * その差には前後の傾きも混ざっていた (-6.8° → -15.5°)。その上に、前傾のはずの
   * relaxedLean が符号違いで後ろへ効いていた (-15.5° → -19.7°)。
   *
   * 目で見ると「ふんぞり返っている」としか言えず、2 つあることは測って分かった。
   */
  test('**脱力の立ち姿は素材から離れない**', () => {
    const root = gltf.scene.clone(true)
    const holder = new THREE.Group()
    holder.add(root)
    const anim = new CharacterAnimator(root, gltf.animations, 4.5)
    run(anim, 4, 'idle')

    const source = clipTilt('relaxed_idle')
    expect(Math.abs(neckTilt(root) - source)).toBeLessThan(6)
  })

  test('構えると素材の idle の姿勢へ寄る', () => {
    const root = gltf.scene.clone(true)
    const holder = new THREE.Group()
    holder.add(root)
    const anim = new CharacterAnimator(root, gltf.animations, 4.5)
    run(anim, 4, 'idle', true)

    expect(Math.abs(neckTilt(root) - clipTilt('idle'))).toBeLessThan(6)
  })
})

describe('姿勢が震えない', () => {
  /**
   * **1 コマあたり手がどれだけ動くか。** 立ち止まっている姿は動かないはず。
   *
   * 姿勢だけを切り出した短いクリップ (kneeAim の両端、0.067 秒) を普通に
   * 流すと、0.067 秒で頭へ戻る = 15Hz で震える。実測で手が 1 コマ 6.8mm
   * 動いていた (立ちは 0.12mm)。下半身にそれを引いてしまった回もある。
   *
   * 見た目には「なんか震えてる」としか分からず、原因が上か下かも分からない。
   * 数字にすれば一発で出る。
   */
  function jitter(locomotion: string, aiming: boolean): number {
    const root = gltf.scene.clone(true)
    const holder = new THREE.Group()
    holder.add(root)
    const anim = new CharacterAnimator(root, gltf.animations, 4.5)
    const at = (suffix: string): THREE.Vector3 => {
      const hits: THREE.Object3D[] = []
      root.traverse((o) => {
        if (o.name.endsWith(suffix) && !o.name.includes('End')) hits.push(o)
      })
      return hits[0]!.getWorldPosition(new THREE.Vector3())
    }
    let previous: THREE.Vector3 | null = null
    let worst = 0
    for (let i = 0; i < 180; i++) {
      anim.setLocomotion(locomotion as never)
      anim.setAiming(aiming)
      anim.update(1 / 60)
      // 混ざり切ってから測る。切り替えの補間そのものは震えではない
      if (i < 120) continue
      holder.updateWorldMatrix(true, true)
      const hand = at('RightHand').sub(at('Hips'))
      if (previous) worst = Math.max(worst, hand.distanceTo(previous))
      previous = hand
    }
    return worst * 1000
  }

  test('**しゃがんで止まっていれば手も止まる**', () => {
    expect(jitter('crouch_idle', false)).toBeLessThan(1)
    expect(jitter('crouch_idle', true)).toBeLessThan(1)
  })

  test('立ちも同じ', () => {
    expect(jitter('idle', false)).toBeLessThan(1)
    expect(jitter('idle', true)).toBeLessThan(1)
  })
})

describe('止めておく型', () => {
  /**
   * **作った直後から止まっていること。**
   *
   * 伏せて止まっている姿は、這う型 (crawl_f) の再生を止めて作っている。
   * その「止める」を下半身しか掛けていない時期があった — 速度を当てる処理を
   * 上半身を揃える前に呼んでいて、そのとき上半身の action がまだ無かった。
   *
   * **自機では出ない。** Soldier は速度が変わるたびに setMoveSpeed を呼び、
   * そこで掛け直されて止まる。呼ばない RemoteSoldier にだけ残るので、
   * 「自分の画面では止まっているのに、相手の画面では腕を掻き続ける」になる。
   * 自機だけ見ていても気づけないので、ここで押さえる。
   */
  function timeScales(anim: CharacterAnimator): { lower: number; upper: number } {
    const layer = anim as unknown as Record<string, Map<string, THREE.AnimationAction>>
    return {
      lower: layer.lower.get('prone_idle')?.getEffectiveTimeScale() ?? NaN,
      upper: layer.upper.get('relaxed:prone_idle')?.getEffectiveTimeScale() ?? NaN,
    }
  }

  test('**伏せて止まる型は上下とも止まっている。** 速度を当て直さなくても', () => {
    const fresh = timeScales(animator())
    expect(fresh.lower).toBe(0)
    expect(fresh.upper).toBe(0)
  })

  test('速度を当て直しても止まったまま', () => {
    const anim = animator()
    anim.setMoveSpeed(4.5)
    const after = timeScales(anim)
    expect(after.lower).toBe(0)
    expect(after.upper).toBe(0)
  })

  test('伏せて止まっていれば手も動かない', () => {
    const root = gltf.scene.clone(true)
    const holder = new THREE.Group()
    holder.add(root)
    const anim = new CharacterAnimator(root, gltf.animations, 4.5)
    const at = (suffix: string): THREE.Vector3 => {
      const hits: THREE.Object3D[] = []
      root.traverse((o) => {
        if (o.name.endsWith(suffix) && !o.name.includes('End')) hits.push(o)
      })
      return hits[0]!.getWorldPosition(new THREE.Vector3())
    }
    let previous: THREE.Vector3 | null = null
    let worst = 0
    for (let i = 0; i < 180; i++) {
      anim.setLocomotion('prone_idle' as never)
      anim.update(1 / 60)
      if (i < 120) continue
      holder.updateWorldMatrix(true, true)
      const hand = at('RightHand').sub(at('Hips'))
      if (previous) worst = Math.max(worst, hand.distanceTo(previous))
      previous = hand
    }
    // 1 コマ 1mm 未満。這っていれば桁が変わる
    expect(worst * 1000).toBeLessThan(1)
  })
})

describe('勝手に構えない', () => {
  /**
   * **非構えの型が無い姿勢は、構えの型で代用される。**
   *
   * `resolveUpperKey` の最後がそうなっていて、それ自体は正しい (どこにも
   * 当たらないより構えのほうがまし)。ただし**代用されていることに気づけない**
   * ので、抜けているとその姿勢の間ずっと銃を構える。
   *
   * 実際、階段 (up_stair / down_stair) が抜けていた。坂を上り切って板に乗る
   * 継ぎ目の段差を踏むたびに、押していないのに構える形で出た。
   *
   * 全身の型 (倒れる・眠る・転がる・刺す) は別の口を通るので、ここでは
   * **移動している姿勢だけ**を見る。
   */
  /**
   * **どの姿勢でも、構えていなければ構えの型は出ない。**
   *
   * 一部だけ並べると、次に姿勢を足したときにまた抜ける。**下半身が持っている
   * 姿勢を全部**回す。表に無いものは下半身と同じクリップで埋まるので、
   * ここは「埋め忘れが無い」ことの見張りになる。
   */
  function allLocomotions(anim: CharacterAnimator): string[] {
    const lower = (anim as unknown as Record<string, Map<string, unknown>>).lower
    /*
     * **@ を含む鍵は姿勢ではない。**
     *
     * 脱力中に流す別クリップの枝 (run_f@relaxed_run など)。姿勢として渡すと
     * 表に無い名前になって、上半身が構えの型で埋められる。
     */
    return [...lower.keys()].filter((key) => !key.includes('@'))
  }

  test('**どの姿勢でも、構えていなければ構えの型が出ない**', () => {
    const guilty: string[] = []
    for (const locomotion of allLocomotions(animator())) {
      const anim = animator()
      run(anim, 1.2, locomotion)
      if (playing(anim, 'upper').includes('aim')) guilty.push(locomotion)
    }
    expect(guilty).toEqual([])
  })

  /**
   * **走っている間、構えていなければ上下が同じクリップから来る。**
   *
   * 素材は 2 つの家系に分かれている。8 方向の走りは腰を振って作られていて
   * (run_f −39.3°、run_r −66.6°)、その振れを**自分の上半身が戻している。**
   * 脱力の型 (relaxed_run −6.9° / run_unarmed −0.0°) は正面向き。
   *
   * 混ぜると戻しだけが消えて、上半身が振れた角度そのまま捻れる。**走ると
   * 上半身が右へ 45° 向く**という形で出ていた。ライフルでも手榴弾でも同じ
   * だったのは、振れているのが脚側だから。
   */
  test('**脱力して走る間は、上下が同じクリップ**', () => {
    for (const pistol of [false, true]) {
      const anim = animator()
      anim.setPistol(pistol)
      run(anim, 1.2, 'run_f')
      const lower = playing(anim, 'lower')
      const clips = (anim as unknown as Record<string, Map<string, string>>).lowerClipNames
      const uppers = (anim as unknown as Record<string, Map<string, string>>).upperClipNames
      const upper = playing(anim, 'upper')
      expect(lower.length).toBe(1)
      expect(upper.length).toBe(1)
      expect(clips.get(lower[0]!)).toBe(uppers.get(upper[0]!)!)
    }
  })

  /**
   * **構えている間は 8 方向のまま。**
   *
   * 体が照準を向いたまま横へ動くので、方向ごとの型が要る。上下が別のクリップ
   * になるが、そちらは家系が揃っている (どちらも振れた側)。
   */
  /**
   * **立っている間も上下を揃える。**
   *
   * 腰の傾きが家系で違う (idle X −103.1 / pistol_relaxed X −94.5)。打ち消しは
   * 縦軸まわりの捻れだけを消して傾きは残すので、差の 8.6° がそのまま上体の
   * 傾きになる — **立っているだけで右へ傾いて**見えた。
   */
  test('**脱力して立つ間も、上下が同じクリップ**', () => {
    for (const pistol of [false, true]) {
      const anim = animator()
      anim.setPistol(pistol)
      run(anim, 1.2, 'idle')
      const lower = playing(anim, 'lower')
      const upper = playing(anim, 'upper')
      const clips = (anim as unknown as Record<string, Map<string, string>>).lowerClipNames
      const uppers = (anim as unknown as Record<string, Map<string, string>>).upperClipNames
      expect(clips.get(lower[0]!)).toBe(uppers.get(upper[0]!)!)
    }
  })

  test('構えて走る間は、方向ごとの型を使う', () => {
    const anim = animator()
    run(anim, 1.2, 'run_r', true)
    expect(playing(anim, 'lower')).toEqual(['run_r'])
  })

  /**
   * **伏せたまま倒されたら、伏せたまま崩れる。**
   *
   * 立ちの型で倒れると、伏せていた体が一度立ち上がってから崩れる。撃たれた
   * 瞬間に姿勢が飛ぶので、見ている側は何が起きたか読めない。
   */
  test('伏せたまま倒されたら、伏せたまま崩れる', () => {
    for (const from of ['prone_idle', 'crawl_f', 'crawl_b']) {
      const anim = animator()
      run(anim, 1.2, from)
      anim.playDeath(true)
      run(anim, 0.6, from)
      expect(playing(anim, 'lower')).toEqual(['prone_death'])
      expect(playing(anim, 'upper')).toEqual(['prone_death'])
    }
  })

  /**
   * **倒れたことが 2 通で届いても、伏せたまま。** 相手の体には生死の一通 (向き無し) と
   * 向きを持った姿勢 (death_front) の 2 通で届く。2 通目で立ちの型に上書きされて、
   * 伏せていた体が立ってから崩れていた (本人 2026-10-14)
   */
  test('倒れたことが 2 度届いても、伏せたまま崩れる', () => {
    for (const second of [true, false, undefined]) {
      const anim = animator()
      run(anim, 1.2, 'prone_idle')
      anim.playDeath()
      run(anim, 0.1, 'prone_idle')
      anim.playDeath(second)
      run(anim, 0.6, 'prone_idle')
      expect(playing(anim, 'lower')).toEqual(['prone_death'])
      // 上半身も。重みが流れていない型へ寄ると上半身だけ T ポーズになる
      expect(playing(anim, 'upper')).toEqual(['prone_death'])
    }
  })

  /**
   * **しゃがんだまま正面から倒されたら、しゃがみから後ろへ崩れる** (本人 2026-10-14)。
   * 背後からは型が無いので立ちの型。向きの分からない 1 通目でもしゃがみを選び、
   * 2 通目が「背後から」ならそこで立ちの型へ替える
   */
  test('しゃがんだまま正面から倒されたら、しゃがみの崩れ', () => {
    for (const from of ['crouch_idle', 'crouch_f', 'lean_crouch_left']) {
      for (const first of [false, undefined]) {
        const anim = animator()
        run(anim, 1.2, from)
        anim.playDeath(first)
        run(anim, 0.1, from)
        anim.playDeath(false)
        run(anim, 0.6, from)
        expect(playing(anim, 'lower')).toEqual(['crouch_death'])
        expect(playing(anim, 'upper')).toEqual(['crouch_death'])
      }
    }
  })

  test('しゃがんだまま背後から倒されたら、立ちの型で前へ', () => {
    for (const first of [true, undefined]) {
      const anim = animator()
      run(anim, 1.2, 'crouch_idle')
      anim.playDeath(first)
      run(anim, 0.1, 'crouch_idle')
      anim.playDeath(true)
      run(anim, 0.6, 'crouch_idle')
      expect(playing(anim, 'lower')).toEqual(['death_front'])
    }
  })

  /** 倒れたまま留まる。**流れ直すと 数秒ごとに倒れ直す** */
  test('伏せ・しゃがみの崩れは最後の姿勢で留まる', () => {
    for (const [from, clip] of [['prone_idle', 'prone_death'], ['crouch_idle', 'crouch_death']] as const) {
      const anim = animator()
      run(anim, 1.2, from)
      anim.playDeath(false)
      run(anim, 8, from)
      const action = (anim as unknown as Record<string, Map<string, THREE.AnimationAction>>).lower.get(clip)!
      expect(action.time).toBeCloseTo(action.getClip().duration, 2)
    }
  })

  /** **眠らされた (スタン) まま倒されたら、伏せと同じく床で崩れる。** 立ち上がらない */
  test('眠っている体を倒すと、伏せの崩れ', () => {
    for (const second of [true, false, undefined]) {
      const anim = animator()
      run(anim, 1.2, 'idle')
      anim.playSleep()
      run(anim, 4, 'sleep')
      anim.playDeath()
      run(anim, 0.1, 'sleep')
      anim.playDeath(second)
      run(anim, 0.6, 'sleep')
      expect(playing(anim, 'lower')).toEqual(['prone_death'])
      expect(playing(anim, 'upper')).toEqual(['prone_death'])
    }
  })

  test('立っていれば、いままでどおり向きで倒れる', () => {
    const anim = animator()
    run(anim, 1.2, 'idle')
    anim.playDeath(true)
    run(anim, 0.6, 'idle')
    expect(playing(anim, 'lower')).toEqual(['death_front'])
  })

  /**
   * **伏せたまま後ろへ下がれる。**
   *
   * 這う型が前しか無かった頃は、伏せたら前へ進むしかなかった。覗いた縁から
   * 下がれないので、**伏せること自体が引き返せない選択**になっていた。
   */
  test('伏せたまま後ろへ下がる型が出る', () => {
    const anim = animator()
    run(anim, 1.2, 'crawl_b')
    expect(playing(anim, 'lower')).toEqual(['crawl_b'])
  })

  test('構えれば構える', () => {
    const anim = animator()
    run(anim, 1.2, 'idle', true)
    expect(playing(anim, 'upper')).toEqual(['aim'])
  })

  /**
   * **伏せている間はボルトを引く型を出さない。**
   *
   * ボルトの型は立ち姿で、腹這いの腰に載せると銃口が下を向いて地面に埋まる。
   * 狙撃銃は 1 発ごとに必ずボルトを引くので、**伏せて撃つたびに**銃が地面へ
   * 潜った。伏せ用のボルトの型はまだ無いので、その間は伏せ撃ちの構えのまま。
   *
   * 撃てない時間 (Game の fireCooldown) は絵と別に数えているので、型を
   * 出さなくても連射にはならない。
   */
  test('伏せている間はボルトの型を出さない', () => {
    const anim = animator()
    run(anim, 1.2, 'prone_idle', true)
    anim.playBolt()
    run(anim, 0.3, 'prone_idle', true)
    expect(playing(anim, 'upper')).not.toContain('bolt')
  })

  /**
   * **伏せたまま投げる型を出す。**
   *
   * 立ちの投擲を腹這いの腰に載せると、腕だけが起き上がって振りかぶる。
   * 手榴弾は物陰から覗いて投げる道具なので、そこが崩れると使い所が半分になる。
   */
  test('伏せている間は、伏せの投擲の型を出す', () => {
    const anim = animator()
    run(anim, 1.2, 'prone_idle')
    anim.playThrow()
    run(anim, 0.3, 'prone_idle')
    expect(playing(anim, 'upper')).toEqual(['prone_throw_windup'])
    expect(anim.proneThrowing).toBe(true)
  })

  test('立っていれば立ちの投擲のまま', () => {
    const anim = animator()
    run(anim, 1.2, 'idle')
    anim.playThrow()
    run(anim, 0.3, 'idle')
    expect(playing(anim, 'upper')).toEqual(['throw_windup'])
    expect(anim.proneThrowing).toBe(false)
  })

  /**
   * **放す割合は後半の尺に対して測る。** 型ごとに尺が違うので、
   * 立ちの尺で伏せの投擲を測ると手を離れる所がずれる。
   */
  test('伏せと立ちで、投げ (後半) の尺が別に取れる', () => {
    const anim = animator()
    expect(anim.throwReleaseDuration).toBeGreaterThan(0)
    expect(anim.proneThrowReleaseDuration).toBeGreaterThan(0)
    expect(anim.proneThrowReleaseDuration).not.toBeCloseTo(anim.throwReleaseDuration, 2)
  })

  /**
   * **伏せたまま横へ転がると、実際に横へ動く。**
   *
   * 焼かれた移動を誰も読まないと、その場で 1 回転して同じ姿勢に戻るだけに
   * なる。**転がった意味が絵から抜ける** — 受け身が長らくそうなっていたのと
   * 同じ穴なので、こちらは試験で押さえる。
   */
  test('仰向けから転がると、焼かれた移動を辿る', () => {
    const anim = animator()
    run(anim, 2, 'prone_idle')
    anim.playProneRollDown()
    const step = new THREE.Vector3()
    const total = new THREE.Vector3()
    for (let i = 0; i < Math.round(0.8 * 60); i++) {
      anim.setLocomotion('prone_roll_down' as never)
      anim.update(1 / 60)
      if (anim.consumeRootMotion(step)) total.add(step)
    }
    // 横 (X) へ 0.5m ほど。前後 (Z) はほとんど動かない
    expect(total.length()).toBeGreaterThan(0.3)
    expect(Math.abs(total.z)).toBeLessThan(0.2)
  })

  /**
   * 跳び越えは**手が枠に着くまで進まない。** 頭から進むと、押した所から体が
   * 前へ出て、何も無い所に手を突く。止めた分は残りで取り返すので総距離は同じ。
   */
  test('跳び越えは前半 45% を抑え、残りで焼かれた距離を全部進む', () => {
    const anim = animator()
    run(anim, 1, 'idle')
    anim.playVault()
    const duration = gltf.animations.find((c) => c.name === 'vault')!.duration
    const step = new THREE.Vector3()
    let early = 0
    let forward = 0
    let peak = 0
    let biggest = 0
    const frames = Math.ceil(duration * 60)
    for (let i = 0; i < frames; i++) {
      anim.update(1 / 60)
      if (!anim.consumeRootMotion(step)) continue
      const d = Math.hypot(step.x, step.z)
      biggest = Math.max(biggest, d)
      forward += step.z
      peak = Math.max(peak, forward)
      if ((i + 1) / 60 < duration * 0.45) early += d
    }
    // 前半は少しだけ進む (keep 0.3)。0 だと支点の手が後ろへ下がって見える
    expect(early).toBeGreaterThan(0.1)
    expect(early).toBeLessThan(0.9)
    // 焼かれた距離 (2m 強)。前に 1 コマで飛ぶ穴、大きく出てから戻る穴を塞いだ試験でもある
    expect(forward).toBeGreaterThan(1.7)
    expect(forward).toBeLessThan(2.6)
    expect(peak - forward).toBeLessThan(0.3)
    expect(biggest).toBeLessThan(0.25)
  })

  test('立っていればボルトの型はそのまま出る', () => {
    const anim = animator()
    run(anim, 1.2, 'idle', true)
    anim.playBolt()
    run(anim, 0.3, 'idle', true)
    expect(playing(anim, 'upper')).toEqual(['bolt'])
  })
})

describe('片手の物を持っている姿', () => {
  /**
   * **拳銃や道具を持っている間、小銃の型へ落ちない。**
   *
   * 上半身は「持っている物 × 移動状態」で引く。表に無い状態は
   * 両手 (小銃) の表へ落ちる作りなので、**抜けているとその状態の間だけ
   * 小銃を提げて見える。**
   *
   * 実際、階段と跳躍が抜けていた。クレイモアを持って坂を下りると一瞬
   * down_stair に入り、その間だけ小銃を両手で構える形で出た。
   *
   * 全身の型 (倒れる・転がる・刺す) は別の口を通るので、ここでは
   * **移動している姿勢だけ**を見る。
   */
  const MOVING = [
    'idle', 'crouch_idle', 'sneak',
    'up_stair', 'down_stair',
    'jump_up', 'jump_loop', 'jump_down',
    'run_f', 'run_b', 'crouch_f', 'crouch_b',
  ] as const

  function upperFor(locomotion: string, pistol: boolean): string {
    const anim = animator()
    anim.setPistol(pistol)
    run(anim, 1.5, locomotion)
    return (anim as unknown as { resolveUpperKey(): string }).resolveUpperKey()
  }

  test('**移動している間は、片手の表から引く**', () => {
    const guilty: string[] = []
    for (const locomotion of MOVING) {
      if (!upperFor(locomotion, true).startsWith('pistol_relaxed:')) guilty.push(locomotion)
    }
    expect(guilty).toEqual([])
  })

  test('両手のときは今までどおり', () => {
    for (const locomotion of MOVING) {
      expect(upperFor(locomotion, false)).toBe(`relaxed:${locomotion}`)
    }
  })
})

describe('転がりの後半', () => {
  /**
   * **絵が流れている間は、ずっと転がりの型。**
   *
   * ロックは終盤 0.78 で先に解ける — 立ち上がりに入った時点で操作を返さないと、
   * 最終ポーズに固まった所からブレンドが始まって一拍止まって見える。
   *
   * そこで上半身まで戻すと、下半身は立ち上がりの途中なのに**上半身だけ銃を
   * 提げた型**へ移る。持ち武器に関わらず、転がりの後半で銃を構えて見えていた。
   *
   * 姿勢の表 (relaxed:roll) で埋めるのでは駄目だった。あちらは常時繰り返し
   * 再生なので、下半身が終わりで止まっている間に頭へ戻り、**立ち上がりながら
   * 腕だけ転がり始めの形 (手を挙げた姿)** になる。playRoll が下半身と揃えて
   * 流し直した action をそのまま使う。
   */
  function traceRoll(pistol: boolean): string[] {
    const anim = animator()
    anim.setPistol(pistol)
    anim.playRoll()
    const seen: string[] = []
    for (let i = 0; i < 140; i++) {
      // Soldier と同じ判じ方 (姿勢はロックで決める)
      anim.setLocomotion((anim.rolling ? 'roll' : 'idle') as never)
      anim.setAiming(false)
      anim.update(1 / 60)
      const key = (anim as unknown as { resolveUpperKey(): string }).resolveUpperKey()
      if (seen[seen.length - 1] !== key) seen.push(key)
    }
    return seen
  }

  test('**転がりの間に別の型が挟まらない**', () => {
    // 転がり → 立ち姿。**間に何も入らない**
    expect(traceRoll(false)).toEqual(['roll', 'relaxed:idle'])
    expect(traceRoll(true)).toEqual(['roll', 'pistol_relaxed:idle'])
  })

  test('ロックが解けても、絵が流れている間は転がりの型', () => {
    const anim = animator()
    anim.playRoll()
    let afterUnlock = ''
    for (let i = 0; i < 140; i++) {
      anim.setLocomotion((anim.rolling ? 'roll' : 'idle') as never)
      anim.update(1 / 60)
      if (!anim.rolling && anim.rollShowing) {
        afterUnlock = (anim as unknown as { resolveUpperKey(): string }).resolveUpperKey()
      }
    }
    expect(afterUnlock).toBe('roll')
  })
})

describe('置く動作の待ち', () => {
  /**
   * **振りかぶりの残りは実時間で返す。**
   *
   * 呼ぶ側は待ち時間として足すので (Game の setupRelease)、クリップの秒のまま
   * だと**速めたぶんだけ長く待つ**。クレイモアの振りかぶりは 1.8 倍で流して
   * いるので、1.77 秒のクリップの残りをそのまま返すと 1.8 倍の待ちになる。
   */
  test('**振りかぶりの残りは、流す速さで割った実時間**', () => {
    const anim = animator()
    anim.playSetup()
    run(anim, 1 / 30, 'claymore_windup')

    const upper = (anim as unknown as Record<string, Map<string, THREE.AnimationAction>>).upper
    const windup = upper.get('claymore_windup')!
    const clip = windup.getClip()
    const rate = windup.getEffectiveTimeScale()

    // クリップの残りではなく、それを速さで割った値。
    // **速さを変えても壊れない形**にしておく (いまの振りかぶりは等速)
    expect(rate).toBeGreaterThan(0)
    expect(anim.throwWindupLeft).toBeCloseTo((clip.duration - windup.time) / rate, 2)
  })

  /** 置く型も同じ。**尺ではなく流れる秒数**を持つ */
  test('置く型の長さも流す速さで割った実時間', () => {
    const anim = animator()
    const upper = (anim as unknown as Record<string, Map<string, THREE.AnimationAction>>).upper
    const place = upper.get('claymore_place')!
    expect(anim.setupReleaseDuration).toBeCloseTo(
      place.getClip().duration / place.getEffectiveTimeScale(),
      2,
    )
  })
})

describe('置く動作へ移る継ぎ目', () => {
  /** 腰の高さ。**立ち上がったかどうかがそのまま出る** */
  function hipsHeight(anim: CharacterAnimator): number {
    const root = (anim as unknown as { root: THREE.Object3D }).root
    root.updateMatrixWorld(true)
    let y = 0
    root.traverse((o) => {
      if (o.name.endsWith('Hips')) y = o.getWorldPosition(new THREE.Vector3()).y
    })
    return y
  }

  /**
   * **かがんだまま置く。立ち上がって座り直さない。**
   *
   * 振りかぶりを `stop()` で即座に消していた。置く型は重み 0 から上げるので、
   * その間**どの型にも重みが乗らず素の姿勢が透ける** — 実測で腰が 0.41m から
   * 0.90m へ跳ねていた。2 つのクリップは繋がっている (継ぎ目で腰も頭も差 0.00m)
   * ので、重ねたまま入れ替えれば穴が開かない。
   */
  test('**かがみから置きへ移る間、腰が上がらない**', () => {
    const anim = animator()
    anim.playSetup()
    // 振りかぶりは 1.77 秒。**かがみ切るまで待つ** — 途中だと腰がまだ高い
    run(anim, 2, 'claymore_windup')
    const crouched = hipsHeight(anim)
    expect(crouched).toBeLessThan(0.5)

    anim.releaseSetup()
    let highest = 0
    for (let i = 0; i < 40; i++) {
      anim.setLocomotion((anim.setupLocomotion ?? 'idle') as never)
      anim.update(1 / 60)
      highest = Math.max(highest, hipsHeight(anim))
    }
    // かがんだ高さから 10cm 以上跳ねない (直す前は 0.41 → 0.90 だった)
    expect(highest).toBeLessThan(crouched + 0.1)
  })

  /**
   * **かがみ切る前に引き金を引いても、立ち上がらない。**
   *
   * 下りている途中でクリックすると、**しゃがむのが取り消されて立ったまま
   * 置こうとする**形になっていた。
   *
   * 上下で見ている条件が食い違っていたのが元。上半身は「振りかぶりが残って
   * いる間は前半のまま」を守っていたのに、下半身へ渡す姿勢 (setupLocomotion)
   * だけが**引き金を引いた瞬間に後半へ切り替わる**。後半のクリップはまだ
   * 流れていない (updateThrow が振りかぶりの終わりを待っている) ので、重みの
   * 行き先が止まったアクションになり、合計が 1 を下回って**バインドポーズ
   * (立ち姿) が透ける**。blend の注に書いてある罠そのもの。
   */
  test('**かがみ切る前に引いても、立ち上がらない**', () => {
    const anim = animator()
    anim.playSetup()

    // 下りている途中で引く。**振りかぶりは 1.77 秒**、その 4 分の 3 あたり
    run(anim, 1.3, 'claymore_windup')
    const midway = hipsHeight(anim)
    anim.releaseSetup()

    /*
     * 継ぎ目を跨ぐまで。**腰は下がり続けるだけ。**
     *
     * 置き切った後は立ち上がるのが正しいので、そこまでは見ない。見たいのは
     * **引いた瞬間から後半のクリップが流れ始めるまで**の間。
     */
    let highest = 0
    for (let i = 0; i < Math.round(0.7 * 60); i++) {
      anim.setLocomotion((anim.setupLocomotion ?? 'idle') as never)
      anim.update(1 / 60)
      highest = Math.max(highest, hipsHeight(anim))
    }
    expect(highest).toBeLessThan(midway + 0.05)
  })
})

const nanashi = await new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).parseAsync(
  await Bun.file('../../packages/assets/models/soldier_nanashi.glb').arrayBuffer(),
  '',
)

/**
 * 胸の揺れ。**骨を持っている体だけ。**
 *
 * 向きと手応えは目で見るしかないので、ここで押さえるのは
 * **暴れないこと**と**無い体で何も起きないこと**の 2 つ。
 */
/** animation.ts の BUST_MAX (0.5) を 2 軸ぶん見込んだ上限 */
const BUST_MAX_TEST = 0.75

describe('胸の揺れ', () => {
  function shake(
    anim: CharacterAnimator,
    root: THREE.Object3D,
    seconds: number,
    amp: number,
    locomotion = 'run_f',
  ) {
    const step = 1 / 60
    for (let i = 0; i < Math.round(seconds / step); i++) {
      // 走っているときの上下動を真似る。**位置で揺する** — 中は加速度で見る
      root.position.y = Math.sin(i * step * 2 * Math.PI * 2.2) * amp
      root.updateMatrixWorld(true)
      anim.setLocomotion(locomotion as never)
      anim.setAiming(true)
      anim.update(step)
    }
  }

  function bustBone(root: THREE.Object3D): THREE.Bone | null {
    let bone: THREE.Object3D | null = null
    root.traverse((o) => {
      if (o.name.endsWith('Bust_L')) bone = o
    })
    return bone as THREE.Bone | null
  }

  /**
   * 素の姿勢からの**振れ幅**。
   *
   * 骨そのものの回転を読むと、元の向き (1.69 rad) が混ざる。上乗せした分だけを
   * 見たいので、控えておいた素の姿勢で割る。
   */
  function sway(root: THREE.Object3D, rest: THREE.Quaternion): number {
    const bone = bustBone(root)
    if (!bone) return NaN
    return rest.angleTo(bone.quaternion)
  }

  /** **骨の無い体では何も起きない。** soldier と raiden には胸の骨が無い */
  test('骨の無い体では何も起きない', () => {
    const anim = animator()
    const root = (anim as unknown as { root: THREE.Object3D }).root
    expect(() => shake(anim, root, 1, 0.05)).not.toThrow()
    expect(bustBone(root)).toBeNull()
  })

  /**
   * **揺すれば振れて、止めれば収まる。**
   *
   * 収まらないと、立ち止まっているのに胸だけ動き続ける。ばねの減衰が
   * 効いているかをここで見る。
   */
  test('揺すれば振れて、止めれば収まる', () => {
    const anim = new CharacterAnimator(nanashi.scene.clone(true), nanashi.animations, 4.5)
    const root = (anim as unknown as { root: THREE.Object3D }).root

    const rest = bustBone(root)!.quaternion.clone()
    shake(anim, root, 1.5, 0.06)
    const moving = sway(root, rest)
    expect(moving).toBeGreaterThan(0.01)

    /*
     * 止まる。**型も止める。**
     *
     * 位置を止めても走りの型が回っていれば胸は揺れ続ける — それは正しい
     * (走っていれば揺れる) ので、収まりを見るときは立ち止まらせる。
     */
    shake(anim, root, 2, 0, 'idle')
    expect(sway(root, rest)).toBeLessThan(moving * 0.25)
  })

  /**
   * **撃った反動で揺れて、収まる** (2026-11-21 本人「銃を打った時に bust や butt は揺れないの？」)。
   * 体を動かさずに 1 発撃つだけで振れ、狙撃銃は P90 より大きく振れる
   */
  test('撃った反動で揺れて、収まる', () => {
    const kickOf = (weapon: string) => {
      const anim = new CharacterAnimator(nanashi.scene.clone(true), nanashi.animations, 4.5)
      const root = (anim as unknown as { root: THREE.Object3D }).root
      anim.setHeldWeapon(weapon)
      shake(anim, root, 1.5, 0, 'idle')
      const rest = bustBone(root)!.quaternion.clone()
      anim.recoilSway()
      let peak = 0
      for (let i = 0; i < 20; i++) {
        shake(anim, root, 1 / 60, 0, 'idle')
        peak = Math.max(peak, sway(root, rest))
      }
      shake(anim, root, 2, 0, 'idle')
      return { peak, after: sway(root, rest) }
    }
    const sniper = kickOf('sniper')
    const smg = kickOf('smg')
    expect(sniper.peak).toBeGreaterThan(0.01)
    expect(sniper.peak).toBeGreaterThan(smg.peak)
    expect(sniper.after).toBeLessThan(sniper.peak * 0.25)
  })

  /**
   * **腰の紐 (名無しの Bow) は、回ると後からついてきて、止まれば落ち着く。**
   * 走っても回っても、瞬間移動しても真横まで跳ねない (2026-11-16 本人「キャラが回ると bow が後からついてくる」)
   */
  test('腰の紐は回ると遅れてついてきて、止まれば落ち着く', () => {
    /*
     * 立ち止まりの型も紐の付け根を動かす (先が数 cm 動く)。**同じだけ型を流した、回さない体と比べる**
     */
    const body = () => {
      const outer = new THREE.Group()
      const model = nanashi.scene.clone(true)
      outer.add(model)
      const anim = new CharacterAnimator(model, nanashi.animations, 4.5)
      let found: THREE.Object3D | null = null
      model.traverse((o) => {
        if (!found && (o as THREE.Bone).isBone && o.name.endsWith('Bow4')) found = o
      })
      const tip = new THREE.Object3D()
      tip.position.set(0, 13, 0)
      ;(found as unknown as THREE.Bone).add(tip)
      // 体の空間で見た先端 (回った分・動いた分は除く)
      const where = () => {
        outer.updateMatrixWorld(true)
        return outer.worldToLocal(tip.getWorldPosition(new THREE.Vector3()))
      }
      return { outer, anim, where }
    }
    const moved = body()
    const still = body()
    const step = 1 / 60
    const tick = (seconds: number, move: () => void) => {
      for (let i = 0; i < Math.round(seconds / step); i++) {
        move()
        for (const b of [moved, still]) {
          b.outer.updateMatrixWorld(true)
          b.anim.setLocomotion('idle')
          b.anim.update(step)
        }
      }
    }
    const gap = () => moved.where().distanceTo(still.where())
    tick(1, () => {})
    expect(gap()).toBeLessThan(0.005)

    // その場で左回り (6 rad/s)。先が遅れる (太ももに止められるので 5cm 前後)
    tick(0.5, () => (moved.outer.rotation.y += 6 * step))
    expect(gap()).toBeGreaterThan(0.04)

    // 止まれば戻る
    tick(3, () => {})
    expect(gap()).toBeLessThan(0.02)

    // 50m 飛んでも跳ねない
    tick(step, () => (moved.outer.position.x += 50))
    tick(0.3, () => {})
    expect(gap()).toBeLessThan(0.02)
  })

  /**
   * **紐は太ももに刺さらず、押し付けられても震えない。** 回り続けると紐が太ももへ押し付けられる。
   * 押し出しをばねへ書き戻していた頃は、先の向きが 3 秒で 67 回反転した (2026-11-16)
   */
  test('腰の紐は太ももに刺さらず、押し付けられても震えない', () => {
    const outer = new THREE.Group()
    const model = nanashi.scene.clone(true)
    outer.add(model)
    const anim = new CharacterAnimator(model, nanashi.animations, 4.5)
    const find = (suffix: string) => {
      let hit: THREE.Object3D | null = null
      model.traverse((o) => {
        if (!hit && (o as THREE.Bone).isBone && o.name.endsWith(suffix)) hit = o
      })
      return hit as unknown as THREE.Object3D
    }
    // 紐の骨ごとに途中と先 (骨の空間で 13 = 13cm、縮尺 0.01)
    const points = [1, 2, 3, 4, 5, 6, 7, 8].flatMap((i) =>
      [6.5, 13].map((y) => {
        const o = new THREE.Object3D()
        o.position.set(0, y, 0)
        find(`Bow${i}`).add(o)
        return o
      }),
    )
    const legs = ['Left', 'Right'].map((side) => [find(`${side}UpLeg`), find(`${side}Leg`)])
    const tip = points[7]
    const step = 1 / 60
    let deepest = 0
    let flips = 0
    const trail: THREE.Vector3[] = []
    for (let i = 0; i < 180; i++) {
      outer.rotation.y += 6 * step
      outer.updateMatrixWorld(true)
      anim.setLocomotion('idle')
      anim.update(step)
      outer.updateMatrixWorld(true)
      for (const point of points) {
        const at = point.getWorldPosition(new THREE.Vector3())
        for (const [up, knee] of legs) {
          const line = new THREE.Line3(up.getWorldPosition(new THREE.Vector3()), knee.getWorldPosition(new THREE.Vector3()))
          const t = line.closestPointToPointParameter(at, true)
          // 太ももの太さ (付け根 12.5cm → 膝 7cm)
          const radius = 0.125 + (0.07 - 0.125) * t
          deepest = Math.max(deepest, radius - at.distanceTo(line.at(t, new THREE.Vector3())))
        }
      }
      trail.push(outer.worldToLocal(tip.getWorldPosition(new THREE.Vector3())))
      const n = trail.length
      if (i >= 60 && n >= 3) {
        const a = trail[n - 1].clone().sub(trail[n - 2])
        const b = trail[n - 2].clone().sub(trail[n - 3])
        if (a.dot(b) < 0 && a.length() > 0.003) flips++
      }
    }
    // 骨の途中と先を順に押し出すので、後の点を回した時に先の点がわずかに戻る (2mm ほど)
    expect(deepest).toBeLessThan(0.005)
    expect(flips).toBeLessThan(10)
  })

  /**
   * **太ももに当たっても弾けない。** 左右に振り向きを繰り返すと紐が太ももへ振り込まれる。
   * ばねを太ももの奥まで入らせたまま描く骨だけ押し出していた頃は、押し出す向きが入れ替わって
   * 紐の先が 1 コマで 16cm 跳ねた (2026-11-16 本人「ピンボールみたいに弾けてる」)
   */
  test('腰の紐は太ももに当たっても弾けない', () => {
    const outer = new THREE.Group()
    const model = nanashi.scene.clone(true)
    outer.add(model)
    const anim = new CharacterAnimator(model, nanashi.animations, 4.5)
    const tips = [4, 8].map((i) => {
      let bone: THREE.Object3D | null = null
      model.traverse((o) => {
        if (!bone && (o as THREE.Bone).isBone && o.name.endsWith(`Bow${i}`)) bone = o
      })
      const tip = new THREE.Object3D()
      tip.position.set(0, 13, 0)
      ;(bone as unknown as THREE.Object3D).add(tip)
      return tip
    })
    const step = 1 / 60
    const trails = tips.map(() => [] as THREE.Vector3[])
    for (let i = 0; i < 240; i++) {
      // 0.8 秒ごとに向きを返して、その場で 6 rad/s で振り向く
      outer.rotation.y += Math.sign(Math.sin(i * step * 4)) * 6 * step
      outer.updateMatrixWorld(true)
      anim.setLocomotion('idle')
      anim.update(step)
      outer.updateMatrixWorld(true)
      tips.forEach((tip, k) => trails[k].push(outer.worldToLocal(tip.getWorldPosition(new THREE.Vector3()))))
    }
    // コマごとの速さの変わり (体の空間)。体ごと向きを返したコマの分 (3cm ほど) はある
    let worst = 0
    for (const trail of trails) {
      for (let i = 32; i < trail.length; i++) {
        const a = trail[i].clone().sub(trail[i - 1])
        const b = trail[i - 1].clone().sub(trail[i - 2])
        worst = Math.max(worst, a.sub(b).length())
      }
    }
    expect(worst).toBeLessThan(0.06)
  })

  /**
   * **構えていない時の持ち方は銃ごと。** P90 は専用の型 (smg_relaxed_idle)、型の無い銃は共通の型、
   * 構えれば銃に関わらず構えの型
   */
  test('構えていない時の上半身は銃ごとの型', () => {
    const upperOf = (weapon: string | null, aiming: boolean, locomotion: Locomotion = 'idle') => {
      const anim = new CharacterAnimator(nanashi.scene.clone(true), nanashi.animations, 4.5)
      anim.setHeldWeapon(weapon)
      anim.setAiming(aiming)
      anim.setLocomotion(locomotion)
      for (let i = 0; i < 90; i++) anim.update(1 / 60)
      return anim.playingKeys.split(' / ')[1]
    }
    expect(upperOf('smg', false)).toContain('smg_relaxed_idle')
    // 銃ごとの型が無い銃 (ショットガン) は共通の型。AK は 2026-11-20 から自分の型 (rifle_*) を持つ
    expect(upperOf('shotgun', false)).not.toContain('smg_relaxed_idle')
    expect(upperOf('rifle', false)).toContain('rifle_relaxed_idle')
    expect(upperOf('smg', true)).toBe('smg_aim')
    expect(upperOf('shotgun', true)).toBe('idle')
    expect(upperOf('rifle', true)).toBe('rifle_aim')
    expect(upperOf('smg', true, 'crouch_idle')).toBe('smg_crouch_aim')
    expect(upperOf('shotgun', true, 'crouch_idle')).toBe('knee_ready')
    expect(upperOf('rifle', true, 'crouch_idle')).toBe('rifle_crouch_aim')
    expect(upperOf('smg', false, 'crouch_idle')).toBe('smg_crouch_relaxed')
    expect(upperOf('shotgun', false, 'crouch_idle')).toBe('knee_relaxed')
    expect(upperOf('rifle', false, 'crouch_idle')).toBe('rifle_crouch_relaxed')
    expect(upperOf('smg', true, 'prone_idle')).toBe('smg_prone_aim')
    expect(upperOf('shotgun', true, 'prone_idle')).toBe('prone_fire')
    expect(upperOf('rifle', true, 'prone_idle')).toBe('rifle_prone_aim')
    expect(upperOf('smg', false, 'prone_idle')).toBe('smg_prone_relaxed')
    // 狙撃銃も全部の姿勢で専用 (本人 2026-11-16)
    expect(upperOf('sniper', false, 'crouch_idle')).toBe('sniper_crouch_relaxed')
    expect(upperOf('sniper', true, 'crouch_idle')).toBe('sniper_crouch_aim')
    expect(upperOf('sniper', false, 'prone_idle')).toBe('sniper_prone_relaxed')
    expect(upperOf('sniper', true, 'prone_idle')).toBe('sniper_prone_aim')
    expect(upperOf('sniper', true)).toBe('sniper_aim')
    expect(upperOf('sniper', false)).toBe('sniper_relaxed_idle')
    // 動いている間は腕を振る共通の型 (左手は weapon.ts の relaxedLeftHand で銃へ運ぶ)
    expect(upperOf('smg', false, 'walk')).not.toContain('smg_')
    // P90 を持ってしゃがんで動く (深く倒す) 間は、P90 専用のしゃがみ走り
    expect(upperOf('smg', false, 'crouch_f')).toBe('smg_crouch_run')
    expect(upperOf('shotgun', false, 'crouch_f')).not.toContain('smg_')
    // 拳銃も P90 と同じ体のしゃがみ走り (頭の高さを揃える)
    expect(upperOf('m9', false, 'crouch_f')).toBe('pistol_crouch_run')
    expect(upperOf('m1911', false, 'crouch_f')).toBe('pistol_crouch_run')
    // 立ちの走りも長物と同じ体 (pistol_run は体が relaxed_run)
    expect(upperOf('m9', false, 'run_f')).toBe('pistol_run')
    expect(upperOf('m1911', false, 'run_f')).toBe('pistol_run')
    // 曲がった直後の横・斜め・後ろも同じしゃがみ走り (一瞬だけ共通の型に戻って上体が起きた)
    for (const d of ['crouch_r', 'crouch_fl', 'crouch_b'] as Locomotion[]) {
      expect(upperOf('smg', false, d)).toBe('smg_crouch_run')
      expect(upperOf('m9', false, d)).toBe('pistol_crouch_run')
    }
    // 拳銃のしゃがみ止まり・しゃがみ構えも専用 (P90 のしゃがみと同じ体)
    expect(upperOf('m9', false, 'crouch_idle')).toBe('pistol_crouch_relaxed')
    expect(upperOf('m9', false, 'idle')).toBe('handgun_relaxed_idle')
    expect(upperOf('m9', true, 'crouch_idle')).toBe('handgun_crouch_aim')
    expect(upperOf('m9', true)).toBe('handgun_aim')
    expect(upperOf('m9', false, 'prone_idle')).toBe('handgun_prone_relaxed')
    expect(upperOf('m1911', true, 'prone_idle')).toBe('handgun_prone_aim')
    expect(upperOf('m1911', true, 'walk')).toBe('handgun_aim')
    // しゃがみ歩きは上半身も銃ごとのしゃがみの型 (共通の型も腕を振らない止め絵)
    expect(upperOf('sniper', false, 'crouch_walk')).toBe('sniper_crouch_relaxed')
    // モシンは狙撃銃の型を使わない
    expect(upperOf('mosin', true, 'crouch_idle')).toBe('knee_ready')
  })

  /**
   * **提げている間 (carrying) は、銃ごとの持ち方の左手を運ぶ。** 構えている間・銃ごとの持ち方が無い銃では運ばない
   * (本人 2026-11-16「いまの両手の関係とかを既存の走る型に反映できないの？」)
   */
  test('銃ごとの持ち方がある銃を提げて動く間は carrying', () => {
    const carrying = (weapon: string, locomotion: Locomotion, aiming = false) => {
      const anim = new CharacterAnimator(nanashi.scene.clone(true), nanashi.animations, 4.5)
      anim.setHeldWeapon(weapon)
      anim.setAiming(aiming)
      anim.setLocomotion(locomotion)
      for (let i = 0; i < 30; i++) anim.update(1 / 60)
      return anim.carrying
    }
    expect(carrying('smg', 'run_f')).toBe(true)
    expect(carrying('sniper', 'crouch_walk')).toBe(true)
    expect(carrying('smg', 'run_f', true)).toBe(false)
    // 銃ごとの型が無い銃は運ばない (AK は 2026-11-20 から型を持つので運ぶ側)
    expect(carrying('shotgun', 'run_f')).toBe(false)
    expect(carrying('smg', 'crawl_f')).toBe(false)
  })

  /** **伏せは上半身だけ銃ごとの型。** 脚と腰は這う型のまま (P90 の伏せも crawl_f に載せて詰めた) */
  test('伏せの下半身は這う型のまま', () => {
    const anim = new CharacterAnimator(nanashi.scene.clone(true), nanashi.animations, 4.5)
    anim.setHeldWeapon('smg')
    anim.setLocomotion('prone_idle')
    for (let i = 0; i < 90; i++) anim.update(1 / 60)
    expect(anim.playingKeys.split(' / ')[0]).toBe('crawl_f')
  })

  /** **名無しは瞬きする。** 形 (シェイプキー Blink) は体の側、効き具合は CharacterAnimator が動かす */
  test('名無しは瞬きする', () => {
    const anim = new CharacterAnimator(nanashi.scene.clone(true), nanashi.animations, 4.5)
    const root = (anim as unknown as { root: THREE.Object3D }).root
    let head: THREE.Mesh | null = null
    root.traverse((o) => {
      if (!head && (o as THREE.Mesh).morphTargetDictionary?.Blink !== undefined) head = o as THREE.Mesh
    })
    expect(head).not.toBeNull()
    const mesh = head as unknown as THREE.Mesh
    const index = mesh.morphTargetDictionary!.Blink
    // 間隔は 2〜6 秒。7 秒回せば少なくとも 1 度は閉じ切る
    let peak = 0
    for (let i = 0; i < 7 * 60; i++) {
      anim.update(1 / 60)
      peak = Math.max(peak, mesh.morphTargetInfluences![index])
    }
    expect(peak).toBeGreaterThan(0.9)
  })

  /**
   * **pepa (Freya の体) も瞬きする。** Blink は本人の Freya.blend のシェイプキー (2026-11-19)。体が 1 つの形を
   * 材質ごとに 6 つに分けて読まれるので、まつ毛・まぶたの**全部**が閉じること
   */
  test('pepa は瞬きする', async () => {
    const freya = await new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).parseAsync(
      await Bun.file('../../packages/assets/models/soldier_freya.glb').arrayBuffer(),
      '',
    )
    const anim = new CharacterAnimator(freya.scene.clone(true), freya.animations, 4.5)
    const root = (anim as unknown as { root: THREE.Object3D }).root
    const meshes: THREE.Mesh[] = []
    root.traverse((o) => {
      if ((o as THREE.Mesh).morphTargetDictionary?.Blink !== undefined) meshes.push(o as THREE.Mesh)
    })
    expect(meshes.length).toBeGreaterThan(1)
    const peaks = meshes.map(() => 0)
    for (let i = 0; i < 7 * 60; i++) {
      anim.update(1 / 60)
      meshes.forEach((m, k) => (peaks[k] = Math.max(peaks[k], m.morphTargetInfluences![m.morphTargetDictionary!.Blink])))
    }
    for (const peak of peaks) expect(peak).toBeGreaterThan(0.9)
  })

  /** **眠らされている間は目を閉じたまま。** 起きれば開く */
  test('眠っている間は目を閉じたまま', () => {
    const anim = new CharacterAnimator(nanashi.scene.clone(true), nanashi.animations, 4.5)
    const root = (anim as unknown as { root: THREE.Object3D }).root
    let head: THREE.Mesh | null = null
    root.traverse((o) => {
      if (!head && (o as THREE.Mesh).morphTargetDictionary?.Blink !== undefined) head = o as THREE.Mesh
    })
    const mesh = head as unknown as THREE.Mesh
    const index = mesh.morphTargetDictionary!.Blink
    anim.playSleep()
    let low = 1
    for (let i = 0; i < 60; i++) anim.update(1 / 60)
    for (let i = 0; i < 5 * 60; i++) {
      anim.update(1 / 60)
      low = Math.min(low, mesh.morphTargetInfluences![index])
    }
    expect(low).toBeGreaterThan(0.99)
  })

  /** 仰向けに倒れた体の腰の高さ。眠らせても殺しても、立ち上がらずにここに留まる */
  function supineAfter(act: (anim: CharacterAnimator) => void): { before: number; after: number; blink: number; dead: boolean } {
    const anim = new CharacterAnimator(nanashi.scene.clone(true), nanashi.animations, 4.5)
    const root = (anim as unknown as { root: THREE.Object3D }).root
    let hips: THREE.Object3D | null = null
    let head: THREE.Mesh | null = null
    root.traverse((o) => {
      if (!hips && o.name.endsWith('Hips')) hips = o
      if (!head && (o as THREE.Mesh).morphTargetDictionary?.Blink !== undefined) head = o as THREE.Mesh
    })
    const y = () => (hips as unknown as THREE.Object3D).getWorldPosition(new THREE.Vector3()).y
    anim.playSweep()
    for (let i = 0; i < 3 * 60; i++) anim.update(1 / 60)
    root.updateMatrixWorld(true)
    const before = y()
    act(anim)
    for (let i = 0; i < 3 * 60; i++) anim.update(1 / 60)
    root.updateMatrixWorld(true)
    const mesh = head as unknown as THREE.Mesh
    return { before, after: y(), blink: mesh.morphTargetInfluences![mesh.morphTargetDictionary!.Blink], dead: anim.dead }
  }

  /** **仰向けに倒れた所で眠らされたら、仰向けのまま眠る** (立ち上がってから崩れない) */
  test('仰向けのまま眠る', () => {
    const r = supineAfter((anim) => {
      anim.playSleep()
      anim.setLocomotion('sleep')
    })
    expect(Math.abs(r.after - r.before)).toBeLessThan(0.05)
    expect(r.blink).toBeGreaterThan(0.99)
  })

  /**
   * **CQC で投げられて仰向けのまま眠っている間、カメラを上下に振っても上半身は起きない。**
   * 照準の曲げが「眠っている」を姿勢の名前だけで見ていて、cqc_thrown のまま眠る体に乗っていた
   */
  test('投げられて眠っている間は上半身が起きない', () => {
    const headY = (pitch: number) => {
      const anim = new CharacterAnimator(nanashi.scene.clone(true), nanashi.animations, 4.5)
      const root = (anim as unknown as { root: THREE.Object3D }).root
      let head: THREE.Object3D | null = null
      root.traverse((o) => {
        if (!head && o.name.endsWith('Head')) head = o
      })
      anim.playThrown()
      for (let i = 0; i < 90; i++) {
        anim.setLocomotion('cqc_thrown')
        anim.update(1 / 60)
      }
      anim.playSleep()
      for (let i = 0; i < 120; i++) {
        anim.setLocomotion('sleep')
        anim.setAimPitch(pitch)
        anim.update(1 / 60)
      }
      root.updateMatrixWorld(true)
      return (head as unknown as THREE.Object3D).getWorldPosition(new THREE.Vector3()).y
    }
    expect(Math.abs(headY(1.2) - headY(0))).toBeLessThan(0.02)
  })

  /** **眠っている・死んでいる体は、カメラを回しても首を振らない** */
  test('眠り・死の間は首を振らない', () => {
    const headTurn = (enter: (anim: CharacterAnimator) => void, yaw: number) => {
      const anim = new CharacterAnimator(nanashi.scene.clone(true), nanashi.animations, 4.5)
      const root = (anim as unknown as { root: THREE.Object3D }).root
      let head: THREE.Object3D | null = null
      root.traverse((o) => {
        if (!head && o.name.endsWith('Head')) head = o
      })
      for (let i = 0; i < 30; i++) anim.update(1 / 60)
      enter(anim)
      for (let i = 0; i < 120; i++) {
        anim.setLookYaw(yaw)
        anim.update(1 / 60)
      }
      root.updateMatrixWorld(true)
      return (head as unknown as THREE.Object3D).getWorldQuaternion(new THREE.Quaternion())
    }
    for (const enter of [(a: CharacterAnimator) => a.playSleep(), (a: CharacterAnimator) => a.playDeath()]) {
      expect(headTurn(enter, 1.2).angleTo(headTurn(enter, 0))).toBeLessThan(0.02)
    }
  })

  /**
   * **頭のねじれの半分を首が受け持つ。積み重ならない。**
   * 構えていない立ち止まり (relaxed_idle) は頭が首に対して 43° までねじれ、名無しの顎が歪んだ。
   * 首へ移す回しを控えの前に掛けていた時は、three が書き戻さない回に積み重なって首が回り続けた
   */
  test('頭のねじれを首と分け、首は回り続けない', () => {
    const anim = new CharacterAnimator(nanashi.scene.clone(true), nanashi.animations, 4.5)
    const root = (anim as unknown as { root: THREE.Object3D }).root
    let neck: THREE.Object3D | null = null
    let head: THREE.Object3D | null = null
    root.traverse((o) => {
      if (!neck && o.name.endsWith('Neck')) neck = o
      if (!head && o.name.endsWith('Head')) head = o
    })
    const n = neck as unknown as THREE.Object3D
    const h = head as unknown as THREE.Object3D
    const neckRest = n.quaternion.clone()
    const headRest = h.quaternion.clone()
    let headTwist = 0
    let neckTurn = 0
    for (let i = 0; i < 60 * 30; i++) {
      anim.setLocomotion('idle')
      anim.update(1 / 60)
      const e = new THREE.Euler().setFromQuaternion(headRest.clone().invert().multiply(h.quaternion), 'XYZ')
      headTwist = Math.max(headTwist, Math.abs(THREE.MathUtils.radToDeg(e.y)))
      neckTurn = Math.max(neckTurn, THREE.MathUtils.radToDeg(neckRest.angleTo(n.quaternion)))
    }
    expect(headTwist).toBeLessThan(25)
    expect(neckTurn).toBeLessThan(45)
  })

  /** **仰向けに倒れた所で殺されたら、仰向けのまま死ぬ** (2 通目の向き付きも同じ) */
  test('仰向けのまま死ぬ', () => {
    const r = supineAfter((anim) => {
      anim.playDeath()
      anim.playDeath(true)
    })
    expect(r.dead).toBe(true)
    expect(Math.abs(r.after - r.before)).toBeLessThan(0.05)
  })

  /** **上限を超えない。** 超えると体を突き抜ける */
  test('どれだけ揺すっても上限を超えない', () => {
    const anim = new CharacterAnimator(nanashi.scene.clone(true), nanashi.animations, 4.5)
    const root = (anim as unknown as { root: THREE.Object3D }).root
    const rest = bustBone(root)!.quaternion.clone()
    shake(anim, root, 2, 0.6)
    const a = sway(root, rest)
    expect(Number.isFinite(a)).toBe(true)
    // 2 軸の合成なので上限の 1.5 倍まで見る
    expect(a).toBeLessThanOrEqual(BUST_MAX_TEST)
  })
})

describe('転がりの終わり際', () => {
  /**
   * **銃は操作が返る 0.2 秒前に戻る。**
   *
   * ロックが解けた瞬間に出すと、撃てるようになったのと同時に銃が現れる。
   * 手にする所が見えないので、押した時にはもう構えている、という手応えに
   * ならない。先に戻して構え直す動きを挟ませる。
   *
   * 逆はやらない — **銃が見えないまま撃てる**状態のほうが重い。
   */
  test('**銃は操作より先に戻る**', () => {
    const anim = animator()
    anim.playRoll()
    let gunBack = -1
    let unlocked = -1
    for (let i = 0; i < 200; i++) {
      anim.setLocomotion(anim.rolling ? 'roll' : 'idle')
      anim.setAiming(true)
      anim.update(1 / 60)
      const at = (i + 1) / 60
      if (gunBack < 0 && !anim.barehanded) gunBack = at
      if (unlocked < 0 && !anim.rolling) unlocked = at
      if (gunBack > 0 && unlocked > 0) break
    }
    expect(gunBack).toBeGreaterThan(0)
    expect(unlocked).toBeGreaterThan(gunBack)
    // 0.2 秒。刻みの分だけずれる
    expect(unlocked - gunBack).toBeGreaterThan(0.18)
    expect(unlocked - gunBack).toBeLessThan(0.25)
  })

  /** 転がっている間は隠す。**素材が手を広げた型** */
  test('転がっている最中は隠す', () => {
    const anim = animator()
    anim.playRoll()
    run(anim, 0.3, 'roll', true)
    expect(anim.barehanded).toBe(true)
  })
})

describe('置き切るまで構え直さない', () => {
  /**
   * **振りかぶりを流し直すと、立ち姿から始まる。**
   *
   * 振りかぶりのクリップは腰 1.00m (立ち) から 0.41m (かがみ) へ下りる。
   * 置く型の途中で流し直すと、**立ち上がってしゃがみ直す**ように見える。
   *
   * 手榴弾には同じ罠への関門が既にあった (Game の grenadeRelease > 0)。
   * クレイモアだけ抜けていて、引き金を引いた次のフレームに「構え始め」と
   * 読まれて流し直していた。
   *
   * ここでは**クリップがそういう形であること**を押さえる。関門そのものは
   * Game 側にあるが、この形が変われば関門の要否も変わる。
   */
  test('**振りかぶりは立ち姿から始まる。** 途中で流し直せない', () => {
    const anim = animator()
    const lower = (anim as unknown as Record<string, Map<string, THREE.AnimationAction>>).lower
    const clip = lower.get('claymore_windup')!.getClip()

    const root = (anim as unknown as { root: THREE.Object3D }).root
    const hipsAt = (phase: number): number => {
      const mixer = new THREE.AnimationMixer(root)
      const action = mixer.clipAction(clip)
      action.play()
      action.time = clip.duration * phase
      mixer.update(0)
      root.updateMatrixWorld(true)
      let y = 0
      root.traverse((o) => {
        if (o.name.endsWith('Hips')) y = o.getWorldPosition(new THREE.Vector3()).y
      })
      mixer.stopAllAction()
      return y
    }

    // 頭は立ち、終わりはかがみ。**この差が「流し直すと立ち上がる」の正体**
    expect(hipsAt(0)).toBeGreaterThan(0.8)
    expect(hipsAt(1)).toBeLessThan(0.5)
  })
})

/**
 * 倒れる型の下がり。**型どおりに下がり、壁があれば手前で止まる** (本人 2026-10-14)。
 * 腰からは抜いてある (位置はコードが持つ) ので、模型をずらして出す (deathSlide.ts)。
 */
describe('倒れながら下がる', () => {
  const fall = (from: string, fromBehind: boolean) => {
    const anim = animator()
    run(anim, 1.2, from)
    anim.playDeath(fromBehind)
    return anim
  }

  test('しゃがんで正面から倒されると、後ろへ約 1m', () => {
    const anim = fall('crouch_idle', false)
    run(anim, 4, 'crouch_idle')
    const out = new THREE.Vector3()
    expect(anim.deathSlide(out)).toBe('crouch_death')
    // 模型の正面は +Z。後ろへ
    expect(out.z).toBeLessThan(-0.8)
    expect(out.z).toBeGreaterThan(-1.2)
  })

  test('模型をずらして出す。壁が 0.6m 後ろなら、体の厚み (0.3m) を残して止まる', () => {
    const { DeathSlide, setSlideBlocker } = require('./deathSlide') as typeof import('./deathSlide')
    for (const [wall, expected] of [[null, 1.0], [0.6, 0.3]] as const) {
      setSlideBlocker(wall === null ? null : (_o, _d, max) => Math.min(max, wall))
      const anim = fall('crouch_idle', false)
      const object = new THREE.Group()
      const model = new THREE.Group()
      model.rotation.y = Math.PI
      object.add(model)
      const slide = new DeathSlide()
      for (let i = 0; i < 240; i++) {
        anim.setLocomotion('crouch_idle' as never)
        anim.update(1 / 60)
        slide.update(anim, object, model)
      }
      expect(model.position.length()).toBeCloseTo(expected, 1)
    }
    setSlideBlocker(null)
  })

  test('生き返ったら模型は元の所へ戻る', () => {
    const { DeathSlide } = require('./deathSlide') as typeof import('./deathSlide')
    const anim = fall('idle', false)
    const object = new THREE.Group()
    const model = new THREE.Group()
    object.add(model)
    const slide = new DeathSlide()
    for (let i = 0; i < 120; i++) {
      anim.update(1 / 60)
      slide.update(anim, object, model)
    }
    expect(model.position.length()).toBeGreaterThan(0.3)
    anim.revive()
    anim.update(1 / 60)
    slide.update(anim, object, model)
    expect(model.position.length()).toBe(0)
  })
})
