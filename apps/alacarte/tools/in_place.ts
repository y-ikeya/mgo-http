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

/**
 * **焼かれた前への移動を数える型**。何秒で何m 進むかは domain の決まり (rules.ts の ACT_MOTION) で、型では運ばない
 * (2027-01-02 本人「どれだけ進むかは domain に持ちたい」)。ここでは消す前に数え、**進み方の形 (緩急) だけ**を書き出す
 * (application の actMotion.generated.ts)。形を型から採ると、体の位置が型の進みに付いて行き、足が滑らない。
 * 型ごとに、決まりの距離で運んだ時の型の進みとのずれを出す — 型を直して大きくずれたら気づけるように。転がる・跳び越える型
 */
const ROOT_MOTION = /^(rifle_roll|roll_grenade|roll_unarmed|vault|vault_up)(_crouch)?(_prone)?$/
/** 進み方の形をどの型から採るか (application の profileOf が選ぶ名前 → 型)。素手・手榴弾の転がりは体が M4 と同じ roll */
const PROFILE_FROM: Record<string, string> = {
  roll: 'rifle_roll',
  roll_crouch: 'rifle_roll_crouch',
  vault: 'vault',
  vault_crouch: 'vault_crouch',
  vaultUp: 'vault_up',
  vaultUp_crouch: 'vault_up_crouch',
}
/** 型の名前 → 形の名前 (ずれを出す時に、その型を流している間に使われる形) */
const profileFor = (clip: string): string => {
  const act = clip.startsWith('vault_up') ? 'vaultUp' : clip.startsWith('vault') ? 'vault' : 'roll'
  return clip.includes('_crouch') ? `${act}_crouch` : act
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
      profiles[key] = { times: [0, ...m.times.map((t) => round(t / duration))], share: [0, ...m.forward.map((f) => round(f / total))] }
    }
    const shareAt = (p: { times: number[]; share: number[] }, x: number) => {
      for (let i = 1; i < p.times.length; i++) if (x <= p.times[i]!) return p.share[i - 1]! + ((p.share[i]! - p.share[i - 1]!) * (x - p.times[i - 1]!)) / (p.times[i]! - p.times[i - 1]!)
      return 1
    }
    for (const [name, m] of Object.entries(motion)) {
      const key = profileFor(name)
      const rule = ACT_MOTION[key.replace('_crouch', '') as keyof typeof ACT_MOTION]!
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
    if (write) {
      writeFileSync(
        PROFILE_OUT,
        `// **書き出した物。手で直さない。** apps/alacarte/tools/in_place.ts が、型に焼かれた腰の進み方から採った形\n` +
          `/** 前へ進む動作の進み方 (緩急)。times は進み具合 0〜1、share は距離の割合 0〜1。何秒で何m かは domain の ACT_MOTION */\n` +
          `export const ACT_PROFILE: Record<string, { readonly times: readonly number[]; readonly share: readonly number[] }> = ${JSON.stringify(profiles)}\n`,
      )
    }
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
