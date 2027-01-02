/**
 * alacarte 用の「その場の型」の glb を書き出す。**共有の packages/assets は読むだけ** (2026-12-29 本人「shared のやつは手出したらあかん」)。
 *
 * 全部の型の腰 (Hips) の前後左右を、立って待つ型 (rifle_relaxed_idle) の 1 コマ目の腰にそろえる。上下は型のまま残す。
 * - 前へ進む型 (歩く・走る・転がる) は、その場で流れる
 * - 1 コマ目が原点から離れて焼かれた型 (vault 1.55m・vault_up 1.13m・death_front 1.12m など) も、体の位置で流れる
 *
 * mgo は同じ glb の前への移動を読んで体を運ぶ (ROOT_MOTION_CLIPS) ので、共有の glb は変えない。alacarte の試写は
 * 体の位置を持たないので、写しから移動を消してよい。体を動かすミニゲームを作る時は、移動を別に控える
 *
 * **alacarte だけの型** (tools/clips/<型の名前>.glb) があれば、そろえる前に同じ名前の型と差し替える (無ければ足す)。
 * Blender で直した型を、共有の glb に触らずに試写へ入れるため。中身は骨格と型 1 本だけ (体の形と絵は要らない)。
 * 差し替えは根元の tools/merge_clip.js を呼ぶ (書き換えない)。soldier の骨格で焼いた型なので、ほかの体へは
 * --rotation-only で入れる (共有の glb へ入れる時と同じ。tools/README.md)
 *
 * **alacarte だけの体** (tools/bodies/<体>.glb) があれば、共有の glb の代わりにその体を使い、soldier の型を全部移す
 * (根元の tools/merge_all_clips.js を呼ぶ)。X Bot は体つきを soldier の骨に合わせて作り直してある (2026-12-30 本人
 * 「soldier に合わせる」)。骨の長さが同じなので、soldier で直した型 (手を縁に留める) がそのまま合う
 *
 * 使い方: bun apps/alacarte/tools/in_place.ts [--write]
 *   --write を付けない時は数えるだけ (書き出さない)
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { ACT_MOTION } from '../src/domain/player/rules'

const ROOT = path.join(import.meta.dir, '..', '..', '..')
const SHARED = path.join(ROOT, 'packages', 'assets', 'models')
const OUT = path.join(import.meta.dir, '..', 'public', 'models')
/** 試写で選べる体 (preview.ts の SKINS と同じ) */
const SKINS = ['soldier', 'soldier_xbot']
const REST_CLIP = 'rifle_relaxed_idle'
/** alacarte だけの型 (Blender で直して書き出した物) */
const CLIPS = path.join(import.meta.dir, 'clips')
/** 型を焼いた骨格の体。ほかの体へは回転だけ移す */
const CLIP_SKELETON = 'soldier'
const MERGE_CLIP = path.join(ROOT, 'tools', 'merge_clip.js')
const MERGE_ALL_CLIPS = path.join(ROOT, 'tools', 'merge_all_clips.js')
/** alacarte だけの体 (soldier の骨格に付け直した物。型は持たない) */
const BODIES = path.join(import.meta.dir, 'bodies')
if (SKINS[0] !== CLIP_SKELETON) throw new Error(`${CLIP_SKELETON} を先に作る (ほかの体はその型を移す)`)
/** 型を全部持った soldier (alacarte の型を差し替えた後、腰をそろえる前) */
let skeletonClips = ''
/** 根元の tools/gltfpack_flags.js と同じ加工のフラグ (読むだけ。往復で型のキーが間引かれないように) */
const { GLTFPACK_FLAGS } = (await import(path.join(ROOT, 'tools', 'gltfpack_flags.js'))) as { GLTFPACK_FLAGS: string[] }
const GLTFPACK = path.join(ROOT, 'node_modules', '.bin', 'gltfpack')
if (!existsSync(GLTFPACK)) throw new Error('gltfpack が無い (bun install)')

const write = process.argv.includes('--write')
const work = mkdtempSync(path.join(tmpdir(), 'alacarte-inplace-'))

function gltfpack(input: string, output: string, compress: boolean): void {
  const proc = Bun.spawnSync([GLTFPACK, '-i', input, '-o', output, ...(compress ? ['-cc'] : []), ...GLTFPACK_FLAGS])
  if (proc.exitCode !== 0) throw new Error(`gltfpack 失敗: ${proc.stderr.toString().slice(0, 300)}`)
}

interface Glb {
  json: any
  bin: Uint8Array
}

function readGlb(file: string): Glb {
  const bytes = new Uint8Array(readFileSync(file))
  const view = new DataView(bytes.buffer, bytes.byteOffset)
  const jsonLength = view.getUint32(12, true)
  const json = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + jsonLength)))
  if (json.extensionsUsed?.includes('EXT_meshopt_compression')) throw new Error(`${file} は圧縮されたまま`)
  const binStart = 20 + jsonLength
  const binLength = view.getUint32(binStart, true)
  return { json, bin: bytes.subarray(binStart + 8, binStart + 8 + binLength) }
}

function writeGlb(file: string, { json, bin }: Glb): void {
  const pad = (n: number) => (4 - (n % 4)) % 4
  const jsonBytes = new TextEncoder().encode(JSON.stringify(json))
  const jsonPad = pad(jsonBytes.length)
  const binPad = pad(bin.length)
  const total = 12 + 8 + jsonBytes.length + jsonPad + 8 + bin.length + binPad
  const out = new Uint8Array(total)
  const view = new DataView(out.buffer)
  view.setUint32(0, 0x46546c67, true)
  view.setUint32(4, 2, true)
  view.setUint32(8, total, true)
  view.setUint32(12, jsonBytes.length + jsonPad, true)
  view.setUint32(16, 0x4e4f534a, true)
  out.set(jsonBytes, 20)
  out.fill(0x20, 20 + jsonBytes.length, 20 + jsonBytes.length + jsonPad)
  const binAt = 20 + jsonBytes.length + jsonPad
  view.setUint32(binAt, bin.length + binPad, true)
  view.setUint32(binAt + 4, 0x004e4942, true)
  out.set(bin, binAt + 8)
  writeFileSync(file, out)
}

/** 腰の位置の型のキー (float の VEC3 だけ扱う。量子化されていたら断る) */
function hipsValues(glb: Glb, accessorIndex: number): Float32Array {
  const accessor = glb.json.accessors[accessorIndex]
  if (accessor.type !== 'VEC3' || accessor.componentType !== 5126) throw new Error(`腰の位置が float の VEC3 でない (accessor ${accessorIndex})`)
  const bufferView = glb.json.bufferViews[accessor.bufferView]
  if (bufferView.byteStride && bufferView.byteStride !== 12) throw new Error('詰めていない並びは扱わない')
  const offset = glb.bin.byteOffset + (bufferView.byteOffset ?? 0) + (accessor.byteOffset ?? 0)
  return new Float32Array(glb.bin.buffer, offset, accessor.count * 3)
}

/** 時間の並び (float の SCALAR) */
function timesOf(glb: Glb, accessorIndex: number): Float32Array {
  const accessor = glb.json.accessors[accessorIndex]
  if (accessor.type !== 'SCALAR' || accessor.componentType !== 5126) throw new Error(`時間が float でない (accessor ${accessorIndex})`)
  const bufferView = glb.json.bufferViews[accessor.bufferView]
  const offset = glb.bin.byteOffset + (bufferView.byteOffset ?? 0) + (accessor.byteOffset ?? 0)
  return new Float32Array(glb.bin.buffer, offset, accessor.count)
}


/** 型のキーを数の並びで (float か、正規化した整数。gltfpack が回転を詰めることがある) */
function valuesOf(glb: Glb, accessorIndex: number): { values: Float32Array; size: number } {
  const accessor = glb.json.accessors[accessorIndex]
  const size = ({ SCALAR: 1, VEC3: 3, VEC4: 4 } as Record<string, number>)[accessor.type]!
  const bufferView = glb.json.bufferViews[accessor.bufferView]
  const offset = glb.bin.byteOffset + (bufferView.byteOffset ?? 0) + (accessor.byteOffset ?? 0)
  const n = accessor.count * size
  const kinds: Record<number, [new (b: ArrayBuffer, o: number, l: number) => ArrayLike<number>, number]> = {
    5126: [Float32Array, 1],
    5122: [Int16Array, 32767],
    5123: [Uint16Array, 65535],
    5120: [Int8Array, 127],
    5121: [Uint8Array, 255],
  }
  const [Kind, scale] = kinds[accessor.componentType]!
  const raw = new Kind(glb.bin.buffer as ArrayBuffer, offset, n)
  const values = new Float32Array(n)
  for (let i = 0; i < n; i++) values[i] = accessor.normalized ? Math.max(raw[i]! / scale, -1) : raw[i]!
  return { values, size }
}

type V3 = [number, number, number]
type Q = [number, number, number, number]
const qmul = (a: Q, b: Q): Q => [
  a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
  a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
  a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
  a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
]
const qrot = (q: Q, v: V3): V3 => {
  const p = qmul(qmul(q, [v[0], v[1], v[2], 0]), [-q[0], -q[1], -q[2], q[3]])
  return [p[0], p[1], p[2]]
}

/**
 * 型のある時刻で、骨 (名前) の位置 (体の空間、上は +Y・前は +Z。試写の体と同じ)。骨の鎖を根元から辿る
 */
function bonePositions(glb: Glb, animation: any, time: number, names: readonly string[]): V3[] {
  const nodes = glb.json.nodes as any[]
  const parent = new Map<number, number>()
  nodes.forEach((n, i) => (n.children ?? []).forEach((c: number) => parent.set(c, i)))
  const trs = (i: number, path: string): number[] | null => {
    const ch = animation.channels.find((c: any) => c.target.node === i && c.target.path === path)
    if (!ch) return null
    const sampler = animation.samplers[ch.sampler]
    const times = timesOf(glb, sampler.input)
    const { values, size } = valuesOf(glb, sampler.output)
    let k = 0
    while (k < times.length - 2 && times[k + 1]! <= time) k++
    const t = times.length < 2 ? 0 : Math.min(1, Math.max(0, (time - times[k]!) / (times[k + 1]! - times[k]! || 1)))
    const a = Array.from(values.subarray(k * size, k * size + size))
    const b = Array.from(values.subarray(Math.min(k + 1, times.length - 1) * size, Math.min(k + 1, times.length - 1) * size + size))
    if (path === 'rotation' && a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]! + a[3]! * b[3]! < 0) for (let j = 0; j < 4; j++) b[j] = -b[j]!
    const out = a.map((v, j) => v + (b[j]! - v) * t)
    if (path === 'rotation') {
      const len = Math.hypot(...out)
      return out.map((v) => v / len)
    }
    return out
  }
  const world = (i: number): { p: V3; q: Q; s: V3 } => {
    const n = nodes[i]
    const p = (trs(i, 'translation') ?? n.translation ?? [0, 0, 0]) as V3
    const q = (trs(i, 'rotation') ?? n.rotation ?? [0, 0, 0, 1]) as Q
    const s = (trs(i, 'scale') ?? n.scale ?? [1, 1, 1]) as V3
    const up = parent.get(i)
    if (up === undefined) return { p, q, s }
    const w = world(up)
    const sp: V3 = [p[0] * w.s[0], p[1] * w.s[1], p[2] * w.s[2]]
    const r = qrot(w.q, sp)
    return { p: [w.p[0] + r[0], w.p[1] + r[1], w.p[2] + r[2]], q: qmul(w.q, q), s: [w.s[0] * s[0], w.s[1] * s[1], w.s[2] * s[2]] }
  }
  return names.map((name) => {
    const i = nodes.findIndex((n) => n.name === name || (n.name ?? '').endsWith(`:${name}`))
    if (i < 0) throw new Error(`骨 ${name} が無い`)
    return world(i).p
  })
}

/*
 * **這う時に体が前へ出る所** (application の crawlSurge が使う位相)。這う型 (crawl_f) は手と足で地面を掻いて進むので、
 * 床に着いている手足 (一番低い所から NEAR_GROUND 以内) が体 (腰) に対して後ろへ流れる速さを「蹴り」とし、
 * 1 周 CRAWL_PUSHES 回の山 (cos² の形) が一番よく重なる位相を探す。
 * 前は mgo の値 (0.19、足だけを測って前へ寄せた) を手で置いていて、手も入れた蹴りより 0.25 秒遅れていた
 * (2027-01-02 本人「足が地面を蹴るのと速度が増すのタイミング合ってる？」)
 */
const CRAWL_CLIP = 'crawl_f'
const CRAWL_PUSHES = 2
const CRAWL_LIMBS = ['mixamorig:LeftToeBase', 'mixamorig:RightToeBase', 'mixamorig:LeftHand', 'mixamorig:RightHand'] as const
const NEAR_GROUND = 0.03
const CRAWL_SAMPLES = 156
/*
 * **這う型で頭が一番高い所** (2027-01-03 本人「もう少し扁平でいいよ、そしたら prone しか通れない通路をもっと天井低くできる」)。
 * 当たり判定の伏せの体の高さに使う (application: 頭の骨 + 頭の上の余り)。撃たれる判定の頭の高さ (domain の HEAD_HEIGHT.prone 0.5) は
 * 起き上がりの途中も含めて高めに採った値なので、通路に入れるかには使わない
 */
function crawlHeadHeight(glb: Glb): number {
  const animation = glb.json.animations.find((a: any) => a.name === CRAWL_CLIP)
  if (!animation) throw new Error(`${CRAWL_CLIP} が無い`)
  const duration = Math.max(...animation.samplers.map((s: any) => glb.json.accessors[s.input].max[0] as number))
  const frames = Array.from({ length: CRAWL_SAMPLES + 1 }, (_, i) => bonePositions(glb, animation, (duration * i) / CRAWL_SAMPLES, ['mixamorig:Head', 'mixamorig:LeftToeBase']))
  const scale = Math.max(...frames.map((f) => Math.abs(f[0]![1]))) > 20 ? 0.01 : 1
  const floor = Math.min(...frames.map((f) => f[1]![1]))
  return Math.round(Math.max(...frames.map((f) => (f[0]![1] - floor) * scale)) * 100) / 100
}

/*
 * **はしごを登り切る型の上がり方** (2027-01-03 本人「ladder の終わりおかしくない？」「梯子登った後にガクンって体が落ちる」)。
 * 登り切る型 (ladder_top) は、体を 1.6m ほど引き上げて上端に立つ動きが腰に焼かれていた。終わると立って待つ型 (原点に立つ) へ替わり、
 * 体の位置はまだ引き上げる前なので、ガクンと落ちた。→ 腰の上がり (始めからの高さ、m) を採って腰から抜き (その場で上がらない型にする)、
 * 体の高さは application がこの形で上げる (上へ乗る型と同じ)。終わりの形は足が原点に来るので、立って待つ型とつながる
 */
const LADDER_TOP_CLIP = 'ladder_top'
function hipsRise(glb: Glb, animation: any, times: ArrayLike<number>): number[] {
  const ys = Array.from(times, (t) => bonePositions(glb, animation, t, ['mixamorig:Hips'])[0]![1])
  const scale = Math.max(...ys.map(Math.abs)) > 20 ? 0.01 : 1
  return ys.map((y) => (y - ys[0]!) * scale)
}
/** 型の時刻ごとに、一番低い足が始めからどれだけ上がったか (m、上がったり下がったりそのまま) */
function feetHeight(glb: Glb, animation: any, times: ArrayLike<number>): number[] {
  const lows = Array.from(times, (t) => Math.min(...bonePositions(glb, animation, t, ['mixamorig:LeftToeBase', 'mixamorig:RightToeBase']).map((p) => p[1])))
  const scale = Math.max(...lows.map(Math.abs)) > 20 ? 0.01 : 1
  return lows.map((y) => (y - lows[0]!) * scale)
}
/** 足が止まったと見る、1 キーあたりの動き (m) */
const FOOT_STILL = 0.02
/** 腰がこれだけ上がったら (最後の上がりに対する割合)、上端に体が来たと見る */
const LADDER_TOP_UP = 0.9
function ladderTopProfile(glb: Glb): { seconds: number; times: number[]; rise: number[]; feet: number[]; stepFrom: number; stepTo: number } {
  const animation = glb.json.animations.find((a: any) => a.name === LADDER_TOP_CLIP)
  if (!animation) throw new Error(`${LADDER_TOP_CLIP} が無い`)
  const channel = animation.channels.find((c: any) => c.target.path === 'translation' && glb.json.nodes[c.target.node].name?.endsWith('Hips'))
  const times = timesOf(glb, animation.samplers[channel.sampler].input)
  const seconds = times[times.length - 1]!
  const round = (v: number) => Math.round(v * 1000) / 1000
  const rise = hipsRise(glb, animation, times)
  // 面の向こうへ進む間: 腰がほぼ上がり切った所から、足が止まる所まで (上端に立ってから何歩か踏み直す。その間に進めば歩いて見える)
  const toes = Array.from(times, (t) => bonePositions(glb, animation, t, ['mixamorig:LeftToeBase', 'mixamorig:RightToeBase']))
  const scale = Math.max(...toes.flat().map((p) => Math.abs(p[1]))) > 20 ? 0.01 : 1
  let last = 0
  for (let i = 1; i < toes.length; i++) {
    const moved = Math.max(...[0, 1].map((k) => Math.hypot(...([0, 1, 2] as const).map((a) => toes[i]![k]![a] - toes[i - 1]![k]![a])) * scale))
    if (moved > FOOT_STILL) last = i
  }
  const end = rise[rise.length - 1]!
  const up = rise.findIndex((r) => r >= end * LADDER_TOP_UP)
  return {
    seconds: round(seconds),
    times: Array.from(times, (t) => round(t / seconds)),
    rise: rise.map(round),
    feet: feetHeight(glb, animation, times).map(round),
    stepFrom: round(times[up]! / seconds),
    stepTo: round(times[last]! / seconds),
  }
}

function crawlPushPhase(glb: Glb): number {
  const animation = glb.json.animations.find((a: any) => a.name === CRAWL_CLIP)
  if (!animation) throw new Error(`${CRAWL_CLIP} が無い`)
  const duration = Math.max(...animation.samplers.map((s: any) => glb.json.accessors[s.input].max[0] as number))
  const names = [...CRAWL_LIMBS, 'mixamorig:Hips']
  const frames = Array.from({ length: CRAWL_SAMPLES + 1 }, (_, i) => bonePositions(glb, animation, (duration * i) / CRAWL_SAMPLES, names))
  // 骨格の縮尺 (cm) を m に。高さは体の空間の Y
  const scale = 1 / Math.max(...frames.flatMap((f) => f.map((p) => Math.abs(p[1])))) < 0.2 ? 0.01 : 1
  const lowest = CRAWL_LIMBS.map((_, k) => Math.min(...frames.map((f) => f[k]![1] * scale)))
  const push = Array.from({ length: CRAWL_SAMPLES }, (_, i) =>
    CRAWL_LIMBS.reduce((sum, _, k) => {
      const [a, b] = [frames[i]!, frames[i + 1]!]
      if (a[k]![1] * scale > lowest[k]! + NEAR_GROUND) return sum
      const back = -((b[k]![2] - b[4]![2]) - (a[k]![2] - a[4]![2])) * scale
      return sum + Math.max(0, back)
    }, 0),
  )
  let best = { phase: 0, score: -1 }
  for (let o = 0; o < 1 / CRAWL_PUSHES; o += 0.0025) {
    const score = push.reduce((sum, v, i) => sum + v * (0.5 + 0.5 * Math.cos(2 * Math.PI * CRAWL_PUSHES * (i / CRAWL_SAMPLES - o))) ** 2, 0)
    if (score > best.score) best = { phase: o, score }
  }
  return Math.round(best.phase * 1000) / 1000
}

/*
 * **転がりで手が地面に着く所** (進み具合 0〜1)。転がって物に乗れる・越えられるのは、転がり始めてから手が着くまで (跳び込んでいる間)
 * (2027-01-02 本人「roll の前半部分で飛び乗ったり飛び越えたりする感じ」「roll 始めた手が地面につくまで」)。
 * 立って転がる型 (rifle_roll) で、どちらかの手が、型の中で一番低い高さから NEAR_GROUND 以内に初めて下りたコマ
 */
const ROLL_CLIP = 'rifle_roll'
function rollHandsDown(glb: Glb): number {
  const animation = glb.json.animations.find((a: any) => a.name === ROLL_CLIP)
  if (!animation) throw new Error(`${ROLL_CLIP} が無い`)
  const duration = Math.max(...animation.samplers.map((s: any) => glb.json.accessors[s.input].max[0] as number))
  const names = ['mixamorig:LeftHand', 'mixamorig:RightHand']
  const samples = 96
  const frames = Array.from({ length: samples + 1 }, (_, i) => bonePositions(glb, animation, (duration * i) / samples, names))
  const scale = 1 / Math.max(...frames.flatMap((f) => f.map((p) => Math.abs(p[1])))) < 0.2 ? 0.01 : 1
  const lowest = Math.min(...frames.flatMap((f) => f.map((p) => p[1] * scale)))
  const at = frames.findIndex((f) => f.some((p) => p[1] * scale <= lowest + NEAR_GROUND))
  return Math.round((at / samples) * 1000) / 1000
}

/*
 * **上へ乗る型の上がり方** (2027-01-02 本人「乗り上げた後にキャラがガクンって下に下がる」「もっと山なりに重心が動かないと」)。
 * 上へ乗る型 (vault_up) は高さ 1.0m の台へ上がる動きが腰に焼かれていて、試写は体を床の高さに置いたまま型を流していた。
 * 終わると台の上へ体を移すが、その前に立って待つ型へ替わって床まで沈み、次のコマで跳ね上がった。台の高さが 1.0m でなければ合わない。
 * → 足 (一番低い足の骨) が上がっていく形を採り、腰からその分を抜く (その場で上がらない型にする)。体の高さは application が
 *   この形に沿って本当の台の高さまで上げる (前への進み方と同じ)。形は 0〜1 (最後のコマで 1)。下がる所は無い物とする (上がったら戻らない)
 */
const VAULT_UP_CLIPS = /^vault_up(_crouch)?$/
const FEET = ['mixamorig:LeftToeBase', 'mixamorig:RightToeBase', 'mixamorig:LeftFoot', 'mixamorig:RightFoot'] as const
/** 型の腰のキーの時刻ごとに、足がどれだけ上がったか (m、体の空間) */
function feetRise(glb: Glb, animation: any, times: ArrayLike<number>): number[] {
  const lows = Array.from(times, (t) => Math.min(...bonePositions(glb, animation, t, FEET).map((p) => p[1])))
  const scale = Math.max(...lows.map(Math.abs)) > 20 ? 0.01 : 1
  let high = 0
  return lows.map((y) => (high = Math.max(high, (y - lows[0]!) * scale)))
}

/*
 * **上へ乗る型で、床に着いた足が体より前にある長さ** (2027-01-03 本人「いったん A でやってみる？」)。
 * 乗る型は始めに左足を体の 0.65m 前へ踏み出していて、縁の 0.7m 手前から乗る前提。縁に近い所で押すと、始めから足が台にめり込んだ。
 * → 進み具合ごとに、床に着いている一番前のつま先が体 (腰) の何m 前にあるかを採る。application は縁までの距離に収まる所から型を流す
 * (近ければ踏み出しを飛ばす)。足が台へ上がり始めた所 (上がり方が 0 でなくなる所) まで
 */
const TOES = ['mixamorig:LeftToe_End', 'mixamorig:RightToe_End'] as const
const ON_FLOOR = 0.05
function toesAhead(glb: Glb, animation: any, times: ArrayLike<number>, rise: readonly number[]): number[] {
  const at = Array.from(times, (t) => bonePositions(glb, animation, t, [...TOES, 'mixamorig:Hips']))
  const scale = Math.abs(at[0]![2]![1]) > 20 ? 0.01 : 1
  const floor = Math.min(...TOES.map((_, k) => at[0]![k]![1]))
  let off = false
  return at.map((bones, i) => {
    if (off || rise[i]! > 0) return 0
    const onFloor = TOES.map((_, k) => k).filter((k) => bones[k]![1] - floor <= ON_FLOOR / scale)
    // 両足が床を離れたら、そこから後は 0 (跳び越える型は体が上がらないので、足が浮いた所で切る)
    if (onFloor.length === 0) return ((off = true), 0)
    return Math.max(0, ...onFloor.map((k) => (bones[k]![2] - bones[2]![2]) * scale))
  })
}

/*
 * **上へ乗る型の、足の前後と高さ** (2027-01-03 本人「もう少し早くに重心を上げないといけないんじゃないかな」)。
 * 上がり方 (RISE_PROFILE の rise) は一番低い足で採るので、床に残った左足が上がるまで体が上がらない。縁が近いと、台に掛ける右足が
 * 低いまま縁を越えて台にめり込んだ。→ 進み具合ごとに、左右の足の、体 (腰) からの前への長さと、腰から上がりを抜いた後の高さを採る。
 * application は、縁を越えた足が台の上面より下にならない所まで体を上げる
 */
const FEET_SIDES = [
  ['mixamorig:LeftToe_End', 'mixamorig:LeftFoot'],
  ['mixamorig:RightToe_End', 'mixamorig:RightFoot'],
] as const
function feetTrack(glb: Glb, animation: any, times: ArrayLike<number>, rise: readonly number[]): { forward: number[][]; height: number[][] } {
  const names = [...FEET_SIDES.flat(), 'mixamorig:Hips']
  const at = Array.from(times, (t) => bonePositions(glb, animation, t, names))
  const scale = Math.abs(at[0]![4]![1]) > 20 ? 0.01 : 1
  const floor = Math.min(...[0, 1, 2, 3].map((k) => at[0]![k]![1])) * scale
  const round = (v: number) => Math.round(v * 1000) / 1000
  const forward = at.map((b) => FEET_SIDES.map((_, side) => round((Math.max(b[side * 2]![2], b[side * 2 + 1]![2]) - b[4]![2]) * scale)))
  const height = at.map((b, i) => FEET_SIDES.map((_, side) => round(Math.min(b[side * 2]![1], b[side * 2 + 1]![1]) * scale - floor - rise[i]!)))
  return { forward, height }
}

/*
 * **跳び越える型の、腰の山なり** (2027-01-03 本人「B で行ってみるか」= 1.2m まで跳べるまま、体を持ち上げる)。
 * 跳び越える型 (vault) は高さ約 1.0m の塀用で、足は床から 0.98m までしか上がらない。1.2m の塀では脚が塀の中を通った。
 * → 型の腰の上がり (始めからの高さ、最大で 1) を採る。application は、塀の上を通る足が上面より下にならない分だけ、
 *   この形で体を持ち上げる (低い塀なら持ち上げない)。腰からは抜かない (型の山なりはそのまま)
 */
const VAULT_CLIPS = /^vault(_crouch)?$/
function hipsArc(glb: Glb, animation: any, times: ArrayLike<number>): number[] {
  const ys = Array.from(times, (t) => bonePositions(glb, animation, t, ['mixamorig:Hips'])[0]![1])
  const rises = ys.map((y) => Math.max(0, y - ys[0]!))
  const high = Math.max(...rises) || 1
  return rises.map((r) => Math.round((r / high) * 1000) / 1000)
}

/**
 * **焼かれた前への移動を数える型**。何秒で何m 進むかは domain の決まり (rules.ts の ACT_MOTION) で、型では運ばない
 * (2027-01-02 本人「どれだけ進むかは domain に持ちたい」)。ここでは消す前に数え、**進み方の形 (緩急) だけ**を書き出す
 * (application の actMotion.generated.ts)。形を型から採ると、体の位置が型の進みに付いて行き、足が滑らない。
 * 型ごとに、決まりの距離で運んだ時の型の進みとのずれを出す — 型を直して大きくずれたら気づけるように。転がる・跳び越える型
 */
const ROOT_MOTION = /^(rifle_roll|roll_grenade|roll_unarmed|vault|vault_up)(_crouch)?(_prone)?$/
/**
 * 進み方の形をどの型から採るか (application の profileOf が選ぶ名前 → 型)。素手・手榴弾の転がりは体が M4 と同じ roll。
 * 伏せて終わる転がりは別の形 (_prone)。長押しで終わり方が途中で替わるので、**分かれる所 (ROLL_SPLIT) までは同じ形**にする
 */
const PROFILE_FROM: Record<string, string> = {
  roll: 'rifle_roll',
  roll_crouch: 'rifle_roll_crouch',
  roll_prone: 'rifle_roll_prone',
  roll_crouch_prone: 'rifle_roll_crouch_prone',
  vault: 'vault',
  vault_crouch: 'vault_crouch',
  vaultUp: 'vault_up',
  vaultUp_crouch: 'vault_up_crouch',
}
/**
 * 転がりの型が、伏せて終わる型と分かれる時間 (秒)。tools/compose の ROLL_PRONE が 28 コマ目 (30fps) からつなぐ。
 * ここまでは決まりの距離で割った同じ形 (型の進みそのまま)。ここからは型ごとに、残りを決まりの距離の残りへ縮める
 * — 決まりの距離 (4.3m) と焼かれた距離が違う型 (立ち・しゃがみで終わる 4.51m) は、起き上がる終わりの間だけ足が滑る
 */
const ROLL_SPLIT = 28 / 30
/** 型の名前 → 形の名前 (ずれを出す時に、その型を流している間に使われる形) */
const profileFor = (clip: string): string => {
  const act = clip.startsWith('vault_up') ? 'vaultUp' : clip.startsWith('vault') ? 'vault' : 'roll'
  return `${act}${clip.includes('_crouch') ? '_crouch' : ''}${act === 'roll' && clip.endsWith('_prone') ? '_prone' : ''}`
}
const PROFILE_OUT = path.join(import.meta.dir, '..', 'src', 'application', 'actMotion.generated.ts')
/** これより足が滑る型は知らせる (m) */
const SLIDE_WARN = 0.1
/** 前の向き (腰の平らな成分のどれか・符号)。立って転がる型の、最後のコマの移動の向き */
const FORWARD_FROM = 'rifle_roll'

for (const skin of SKINS) {
  const shared = path.join(SHARED, `${skin}.glb`)
  const unpacked = path.join(work, `${skin}.unpacked.glb`)
  const body = path.join(BODIES, `${skin}.glb`)
  if (existsSync(body)) {
    const proc = Bun.spawnSync(['bun', MERGE_ALL_CLIPS, skeletonClips, body, unpacked])
    if (proc.exitCode !== 0) throw new Error(`${skin}: 型を移せない: ${proc.stderr.toString().slice(0, 300)}`)
    console.log(`${skin}: alacarte の体 (soldier の骨格) へ ${CLIP_SKELETON} の型を全部移した — ${proc.stdout.toString().trim().split('\n').pop()}`)
  } else gltfpack(shared, unpacked, false)
  const own = existsSync(CLIPS) && !existsSync(body) ? readdirSync(CLIPS).filter((f) => f.endsWith('.glb')) : []
  for (const file of own) {
    const name = path.basename(file, '.glb')
    const proc = Bun.spawnSync(['bun', MERGE_CLIP, unpacked, path.join(CLIPS, file), name, unpacked, ...(skin === CLIP_SKELETON ? [] : ['--rotation-only'])])
    if (proc.exitCode !== 0) throw new Error(`${skin}: ${name} を差し替えられない: ${proc.stderr.toString().slice(0, 300)}`)
    console.log(`${skin}: alacarte の型 ${name} → ${proc.stdout.toString().trim().split('\n').pop()}`)
  }
  if (skin === CLIP_SKELETON) {
    skeletonClips = path.join(work, `${skin}.clips.glb`)
    writeFileSync(skeletonClips, readFileSync(unpacked))
  }
  const glb = readGlb(unpacked)
  const hipsNodes = new Set<number>(glb.json.nodes.flatMap((n: any, i: number) => (/Hips$/.test(n.name ?? '') ? [i] : [])))
  if (hipsNodes.size !== 1) throw new Error(`${skin}: 腰の骨が ${hipsNodes.size} 本`)
  const hipsOf = (animation: any): number | null => {
    const channel = animation.channels.find((c: any) => hipsNodes.has(c.target.node) && c.target.path === 'translation')
    return channel ? animation.samplers[channel.sampler].output : null
  }
  const rest = glb.json.animations.find((a: any) => a.name === REST_CLIP)
  const restAccessor = rest && hipsOf(rest)
  if (restAccessor == null) throw new Error(`${skin}: ${REST_CLIP} の腰が無い`)
  const base = Array.from(hipsValues(glb, restAccessor).slice(0, 3))
  // 上の向きは、立って待つ腰の一番大きい成分 (骨格は Blender の向きのまま。merge_clip.js --in-place と同じ見分け方)
  const up = base.map(Math.abs).indexOf(Math.max(...base.map(Math.abs)))
  const flat = [0, 1, 2].filter((k) => k !== up)

  // 前への移動を控える (型を焼いた骨格の体で 1 度だけ。ほかの体は同じ型を移した物)
  if (skin === CLIP_SKELETON) {
    const probe = glb.json.animations.find((a: any) => a.name === FORWARD_FROM)
    const pv = probe && hipsOf(probe) !== null ? hipsValues(glb, hipsOf(probe)!) : null
    if (!pv) throw new Error(`${FORWARD_FROM} の腰が無い`)
    const last = pv.length - 3
    const axis = flat.reduce((a, k) => (Math.abs(pv[last + k]! - pv[k]!) > Math.abs(pv[last + a]! - pv[a]!) ? k : a))
    const sign = Math.sign(pv[last + axis]! - pv[axis]!)
    const motion: Record<string, { times: number[]; forward: number[] }> = {}
    for (const animation of glb.json.animations) {
      if (!ROOT_MOTION.test(animation.name)) continue
      const channel = animation.channels.find((c: any) => hipsNodes.has(c.target.node) && c.target.path === 'translation')
      if (!channel) continue
      const sampler = animation.samplers[channel.sampler]
      const values = hipsValues(glb, sampler.output)
      const times = Array.from(timesOf(glb, sampler.input), (t) => Math.round(t * 1000) / 1000)
      // 腰の値は cm (骨格の縮尺 0.01)。m にして、1 コマ目からの前への移動
      const forward = times.map((_, i) => Math.round(((values[i * 3 + axis]! - values[axis]!) * sign) / 100 * 1000) / 1000)
      motion[animation.name] = { times, forward }
    }
    // 進み方の形: 時間も距離も 0〜1 に割る (1 コマ目の前に 0 秒・0m を足す)
    const profiles: Record<string, { times: number[]; share: number[] }> = {}
    for (const [key, clip] of Object.entries(PROFILE_FROM)) {
      const m = motion[clip]
      if (!m) throw new Error(`進み方の形を採る型 ${clip} が無い`)
      const duration = m.times[m.times.length - 1]!
      const total = m.forward[m.forward.length - 1]!
      const round = (v: number) => Math.round(v * 1000) / 1000
      let share = m.forward.map((f) => f / total)
      if (key.startsWith('roll')) {
        // 分かれる所までは決まりの距離で割る (どの転がりも同じ形)。残りは型の進みを決まりの距離の残りへ縮める
        const meters = ACT_MOTION.roll!.meters
        const split = m.times.findIndex((t) => t >= ROLL_SPLIT - 1e-3)
        const at = m.forward[split]!
        share = m.forward.map((f, i) => (i <= split ? f / meters : at / meters + ((f - at) / (total - at)) * (1 - at / meters)))
      }
      profiles[key] = { times: [0, ...m.times.map((t) => round(t / duration))], share: [0, ...share.map(round)] }
    }
    const shareAt = (p: { times: number[]; share: number[] }, x: number) => {
      for (let i = 1; i < p.times.length; i++) if (x <= p.times[i]!) return p.share[i - 1]! + ((p.share[i]! - p.share[i - 1]!) * (x - p.times[i - 1]!)) / (p.times[i]! - p.times[i - 1]!)
      return 1
    }
    for (const [name, m] of Object.entries(motion)) {
      const key = profileFor(name)
      const rule = ACT_MOTION[key.replace('_crouch', '').replace('_prone', '') as keyof typeof ACT_MOTION]!
      const duration = m.times[m.times.length - 1]!
      // 決まりの距離を形の通りに運んだ体と、型に焼かれた進みのずれ (= 足の滑り)
      let slide = 0
      m.times.forEach((t, i) => {
        const gap = rule.meters * shareAt(profiles[key]!, t / duration) - m.forward[i]!
        if (Math.abs(gap) > Math.abs(slide)) slide = gap
      })
      const warn = Math.abs(slide) > SLIDE_WARN ? ' ← 足が滑る' : ''
      console.log(`  前への移動 ${name}: ${m.forward[m.forward.length - 1]!.toFixed(2)}m (${duration.toFixed(2)} 秒)・決まり ${rule.meters}m で運ぶとずれ最大 ${(slide * 100).toFixed(0)}cm${warn}`)
    }
    const rises: Record<string, { times: number[]; rise: number[]; ahead: number[]; feetForward: number[][]; feetHeight: number[][] }> = {}
    for (const animation of glb.json.animations) {
      const over = VAULT_CLIPS.test(animation.name)
      if (!VAULT_UP_CLIPS.test(animation.name) && !over) continue
      const channel = animation.channels.find((c: any) => hipsNodes.has(c.target.node) && c.target.path === 'translation')
      const times = timesOf(glb, animation.samplers[channel.sampler].input)
      const duration = times[times.length - 1]!
      if (over) {
        const zeros = Array.from(times, () => 0)
        const ahead = toesAhead(glb, animation, times, zeros)
        const feet = feetTrack(glb, animation, times, zeros)
        const arc = hipsArc(glb, animation, times)
        rises[animation.name] = {
          feetForward: [feet.forward[0]!, ...feet.forward],
          feetHeight: [feet.height[0]!, ...feet.height],
          times: [0, ...Array.from(times, (t) => Math.round((t / duration) * 1000) / 1000)],
          rise: [arc[0]!, ...arc],
          ahead: [Math.round(ahead[0]! * 1000) / 1000, ...ahead.map((a) => Math.round(a * 1000) / 1000)],
        }
        const top = Math.max(...feet.height.map((h) => Math.min(...h)))
        console.log(`  跳び越える型 ${animation.name}: 始めに床の足が体の ${ahead[0]!.toFixed(2)}m 前・両足が一番高い所で床から ${top.toFixed(2)}m`)
        continue
      }
      const rise = feetRise(glb, animation, times)
      const total = rise[rise.length - 1]!
      const ahead = toesAhead(glb, animation, times, rise)
      const feet = feetTrack(glb, animation, times, rise)
      rises[animation.name] = {
        feetForward: [feet.forward[0]!, ...feet.forward],
        feetHeight: [feet.height[0]!, ...feet.height],
        times: [0, ...Array.from(times, (t) => Math.round((t / duration) * 1000) / 1000)],
        rise: [0, ...rise.map((r) => Math.round((r / total) * 1000) / 1000)],
        ahead: [Math.round(ahead[0]! * 1000) / 1000, ...ahead.map((a) => Math.round(a * 1000) / 1000)],
      }
      console.log(`  上へ乗る型 ${animation.name}: 始めに床の足が体の ${ahead[0]!.toFixed(2)}m 前`)
      console.log(`  上へ乗る型 ${animation.name}: 足が ${total.toFixed(2)}m 上がる。腰から抜いて、上がり方を書き出す`)
    }
    const crawlPhase = crawlPushPhase(glb)
    console.log(`  這う型 ${CRAWL_CLIP} の蹴りの位相: ${crawlPhase} (1 周 ${CRAWL_PUSHES} 回)`)
    const crawlHead = crawlHeadHeight(glb)
    console.log(`  這う型 ${CRAWL_CLIP} で頭が一番高い所: ${crawlHead}m`)
    const ladderTop = ladderTopProfile(glb)
    console.log(`  はしごを登り切る型 ${LADDER_TOP_CLIP}: ${ladderTop.seconds} 秒で腰が ${ladderTop.rise[ladderTop.rise.length - 1]}m 上がる。腰から抜いて、上がり方を書き出す`)
    const handsDown = rollHandsDown(glb)
    console.log(`  転がる型 ${ROLL_CLIP} で手が着く所: ${handsDown}`)
    if (write) {
      writeFileSync(
        PROFILE_OUT,
        `// **書き出した物。手で直さない。** apps/alacarte/tools/in_place.ts が、型に焼かれた腰の進み方・手足の動きから採った形\n` +
          `/** 前へ進む動作の進み方 (緩急)。times は進み具合 0〜1、share は距離の割合 0〜1。何秒で何m かは domain の ACT_MOTION */\n` +
          `export const ACT_PROFILE: Record<string, { readonly times: readonly number[]; readonly share: readonly number[] }> = ${JSON.stringify(profiles)}\n` +
          `/** 這う型 (${CRAWL_CLIP}) で、床に着いた手足が地面を掻く山の位相 (0〜1、1 周 ${CRAWL_PUSHES} 回の 1 回目)。application の crawlSurge が使う */\n` +
          `export const CRAWL_PUSH_PHASE = ${crawlPhase}\n` +
          `/** 這う型 (${CRAWL_CLIP}) で頭の骨が一番高い所 (m、床から)。当たり判定の伏せの体の高さに使う (application の bodyHeight) */\n` +
          `export const CRAWL_HEAD_HEIGHT = ${crawlHead}\n` +
          `/** はしごを登り切る型 (${LADDER_TOP_CLIP}) の上がり方。seconds は型の長さ、times は進み具合 0〜1、rise は体が上がる高さ (m)、feet は一番低い足が上がった高さ (m)、stepFrom〜stepTo は面の向こうへ進む間 (腰がほぼ上がり切ってから足が止まるまで)。型の腰からは抜いてある。最後の rise だけ上端より下で始める (application) */\n` +
          `export const LADDER_TOP = ${JSON.stringify(ladderTop)}\n` +
          `/** 転がる型 (${ROLL_CLIP}) で手が地面に着く所 (進み具合 0〜1)。転がって物に乗れるのはここまで (application の carry) */\n` +
          `export const ROLL_HANDS_DOWN = ${handsDown}\n` +
          `/** 上へ乗る・跳び越える型の上がり方。times は進み具合 0〜1、rise は上へ乗る型では上がる高さの割合 0〜1 (足が台へ上がっていく形。型の腰からは抜いてある)、跳び越える型では腰の山なり (最大 1。持ち上げる形)、ahead は床に着いた一番前のつま先が体の何m 前か (足が上がり始めたら 0)、feetForward・feetHeight は左右の足の体からの前への長さと、腰から上がりを抜いた後の高さ (m) */\n` +
          `export const RISE_PROFILE: Record<string, { readonly times: readonly number[]; readonly rise: readonly number[]; readonly ahead: readonly number[]; readonly feetForward: readonly (readonly number[])[]; readonly feetHeight: readonly (readonly number[])[] }> = ${JSON.stringify(rises)}\n`,
      )
    }
  }

  // 上へ乗る型の腰から、足の上がりを抜く (上の RISE_PROFILE の形。体の高さは application が上げる)。腰の値は cm (骨格の縮尺 0.01)
  for (const animation of glb.json.animations) {
    if (!VAULT_UP_CLIPS.test(animation.name)) continue
    const channel = animation.channels.find((c: any) => hipsNodes.has(c.target.node) && c.target.path === 'translation')
    const sampler = animation.samplers[channel.sampler]
    const rise = feetRise(glb, animation, timesOf(glb, sampler.input))
    const values = hipsValues(glb, sampler.output)
    rise.forEach((r, i) => (values[i * 3 + up] = values[i * 3 + up]! - Math.sign(base[up]!) * r * 100))
  }

  // はしごを登り切る型の腰から、上がりを抜く (上の LADDER_TOP の形。体の高さは application が上げる)
  for (const animation of glb.json.animations) {
    if (animation.name !== LADDER_TOP_CLIP) continue
    const channel = animation.channels.find((c: any) => hipsNodes.has(c.target.node) && c.target.path === 'translation')
    const sampler = animation.samplers[channel.sampler]
    const rise = hipsRise(glb, animation, timesOf(glb, sampler.input))
    const values = hipsValues(glb, sampler.output)
    rise.forEach((r, i) => (values[i * 3 + up] = values[i * 3 + up]! - Math.sign(base[up]!) * r * 100))
  }

  const seen = new Set<number>()
  let moved = 0
  let worst = { name: '', distance: 0 }
  for (const animation of glb.json.animations) {
    const accessor = hipsOf(animation)
    if (accessor === null || seen.has(accessor)) continue
    seen.add(accessor)
    const values = hipsValues(glb, accessor)
    let far = 0
    for (let i = 0; i < values.length; i += 3) far = Math.max(far, Math.hypot(...flat.map((k) => values[i + k]! - base[k]!)))
    if (far > 1) moved++
    if (far > worst.distance) worst = { name: animation.name, distance: far }
    for (let i = 0; i < values.length; i += 3) for (const k of flat) values[i + k] = base[k]!
  }
  const total = glb.json.animations.length
  console.log(
    `${skin}: 型 ${total} 本・腰の位置を持つ型 ${seen.size} 本・1cm 以上動いていた型 ${moved} 本 (一番遠いのは ${worst.name} の ${(worst.distance / 100).toFixed(2)}m)。上は成分 ${up}`,
  )
  if (!write) continue
  const edited = path.join(work, `${skin}.inplace.glb`)
  writeGlb(edited, glb)
  mkdirSync(OUT, { recursive: true })
  const output = path.join(OUT, `${skin}.glb`)
  gltfpack(edited, output, true)
  console.log(`  書き出した: ${output} (${(statSync(output).size / 1e6).toFixed(1)}MB、元 ${(statSync(shared).size / 1e6).toFixed(1)}MB)`)
}
rmSync(work, { recursive: true, force: true })
