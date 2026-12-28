import { setSkyFloor, skyFloor } from './skylight'
import { addMovingShadow, castStaticShadow, STATIC_SHADOW_LAYER } from './liveShadow'
import { instanceRepeats } from './instancing'
import { swayingGrassMaterial } from './grass'
import { applySkyGrid, loadSkyTable } from './skyGrid'
import type { SkyTable } from './skyTable'
import * as THREE from 'three'
import type { Team } from '../../../domain/player/player'
import { DEFAULT_SURFACE, surfaceOf, type Surface, type Spot, type Zone } from '../../../domain/stage'
import { decodeStageMesh, meshSubset, MESH_CAMERA, MESH_EYE, MESH_PLAYER, type StageMesh } from '../../../sim/space/stagemesh'
import { MeshMoveWorld } from '../../../sim/space/meshworld'
import { PLAYER_HEIGHT, STEP_UP } from '../../../domain/player/moving'
import { flagsOf } from '../../../domain/stage'
import { MeshBasicNodeMaterial, MeshStandardNodeMaterial, type Node } from 'three/webgpu'
import {
  clamp,
  color,
  dot,
  float,
  floor,
  fog,
  fract,
  materialColor,
  max,
  mix,
  normalize,
  positionLocal,
  positionView,
  positionWorld,
  cameraPosition,
  pow,
  reflector,
  screenCoordinate,
  sin,
  smoothstep,
  texture,
  time,
  uniform,
  vec2,
  vec3,
} from 'three/tsl'
import type { Obstacle } from '../../../sim/space/collision'
import { TriangleBvh } from '../../../sim/space/bvh'
import type { SolidWorld } from '../../../sim/space/vision'
import { isPathClear, SANE_HEIGHT, sightBlockers, solidBlockers } from '../../../sim/space/vision'
import { TOWARD_CAMERA } from '../util/depth'
import { loadSharedTexture } from '../util/texshare'
import type { Ladder } from '../../../domain/stage'
import type { StageBox } from '../../../sim/space/vision'
import { arenaHalfOf } from '../../../sim/judge/motioncheck'
import { asset, loadStage } from '../assets'
import { STAGES, waterOf, type StageName } from '../../../domain/stage'
import { isMesh } from '../util/guards'

/**
 * ステージ "AA" — BoxGeometry だけのブロックアウト。
 *
 * この段階の目的は見た目ではなく、遮蔽物の配置・見通し・索敵ルートが
 * ゲームとして成立するかの検証。面白さを確認してから Blender でアートパスに入る。
 *
 * 将来的にはこのモジュールが .glb を GLTFLoader で読み込む担当になる。
 * その際も「描画用メッシュ」と「コリジョン/視線判定用メッシュ」は分離する方針で、
 * buildStage が返す collidables がその後者にあたる。
 */
export const STAGE_CODE = 'AA'

/** 地面の一辺 (m) */
const GROUND_SIZE = 120

/** 地面を割る数。明暗を頂点で持つので、粗いと段になる */
const GROUND_CELLS = 40
/** 地面から浮かせて光線を撃つ高さ (m)。自分自身に当たらないように */
const GROUND_SKY_EPS = 0.05
/** 光線を飛ばす距離 (m) */
const GROUND_SKY_REACH = 60
/** 一番暗い所の明るさ。0 にすると建物の奥が真っ黒になる (tools/bake_stage.py と同じ) */
// 地面の一番暗い所。ステージごと (skylight.ts の STAGE_SKY_FLOOR)、buildStage が決める

/**
 * 天空光の強さ。日陰の明るさはこれで決まる。
 *
 * 直射 (SUN_INTENSITY) との比が、日向と日陰の差になる。比が大きいほど
 * コントラストが強く「らしく」見えるが、日陰の中の人影や遮蔽物の形が読めなくなる。
 * 索敵が成立する範囲でだけコントラストを付ける。
 *
 * **2.6 / 2.4 (比 1.08) から 1.2 / 3.6 (比 3.0) へ。** 日陰が日向とほぼ同じ
 * 明るさで、影が暗くなりようがなかった — 絵がぺたっと平らに見えていた。
 *
 * 濃くしたのは絵のためだけではない。**影が暗ければ、影に隠れることに値打ちが
 * 出る。** 接敵までは互いに透明でいようとする遊びなので、隠れる場所が増える
 * ほうが筋が通る。
 *
 * **1.2 から 0.7 へ (2026-10-14 本人「影のなかはもう少し光量を落とした方がいい、
 * まだ明るすぎる」)。** city の庇を人の頭の上まで下げて、その下の日陰が明るく
 * 浮いていた。日陰の明るさはほぼこれだけで決まる (0 にすると真っ黒) ので、ここを下げる。
 * 日向は直射が大半なので、ほとんど変わらない
 *
 * **0.7 から 0.9、さらに 1.2 へ (2026-10-17 本人「建物の影も自分のももうちょっと薄くていい」「もっと明るく」)。** 建物の中は
 * 空の見え方の焼き込み (bake_stage.py の FLOOR 0.06) で暗くしたので、外の日陰だけを少し戻す。
 * 足元の影の濃さ (actor/blobShadow.ts の SUN_OPACITY) は「日なたを日陰の明るさまで落とす」値なので、
 * ここを動かしたら合わせて見直す
 */
const AMBIENT_INTENSITY = 1.2
/** 直射日光の強さ */
const SUN_INTENSITY = 3.6
/** 影の濃さ (0..1)。1 で完全に直射を遮る。0.88 では直射の 1 割強が影に漏れていた */
const SHADOW_INTENSITY = 0.95

/**
 * URL から明るさを触る。**?ambient=1.4&sun=3.2&shadow=0.95**
 *
 * 日向と日陰の差は**遊びの判断**なので、実機で見ながら決めたい。天空光を
 * 下げるほど影が濃くなり、**影に隠れることに値打ちが出る**。下げすぎると
 * 日陰の中の人影が読めなくなって、索敵が成立しなくなる。
 */
function tuned(name: string, fallback: number): number {
  const raw = new URLSearchParams(globalThis.location?.search ?? '').get(name)
  const value = Number(raw)
  return raw !== null && Number.isFinite(value) && value >= 0 ? value : fallback
}

/**
 * 雲の量。しきい値なので、小さいほど広く覆う。
 *
 * 0.3 で曇り、0.55 でまばらに浮かぶ晴れ、0.6 を超えるとほぼ雲が無くなる。
 */
const CLOUD_COVERAGE = 0.55

/** 調整用に控えておく空のマテリアル */
let skyCoverage: ReturnType<typeof uniform> | null = null

/**
 * 場の見え方 (空・日・地面・霧)。**ステージで選ぶ。**
 *
 *   clear  晴れ。青い空、白い日。筏・モール
 *   dusty  埃っぽい曇り。黄土色に沈んだ空、弱い日、茶色い地面、近い霧。city
 *          (MGO2 の市街は全体が土で汚れた黄〜茶で、明るい色がほとんど無い)
 */
interface Look {
  /** 天頂の色。真上ほど濃くなる */
  zenith: number
  /** 地平線の色。大気の散乱で白っぽくなる。霧もこの色に合わせる */
  horizon: number
  /** 太陽と、そのまわりの滲み */
  sun: number
  /** 直射の色 */
  sunLight: number
  /** 地面からの照り返しの色 (半球光の下側) */
  ground: number
  fogNear: number
  fogFar: number
  /**
   * 夜。**光の色と強さを Blender の太陽から上書きする** (月明かり)。
   * 色は直射の色 (sunLight) を使い、強さは昼の何倍か。日陰の明るさ (半球光) も同じく倍率で
   */
  night?: { sunScale: number; ambientScale: number; ambientSky: number }
}
/** 夜の雲の明るさ (昼の何倍)。昼の白い雲のままだと夜空に浮いて見えた */
const NIGHT_CLOUD = 0.12
const LOOKS: Record<'clear' | 'dusty' | 'dustyWhite' | 'night', Look> = {
  clear: { zenith: 0x3f78c8, horizon: 0xbcd2e4, sun: 0xfff2d8, sunLight: 0xfff4e6, ground: 0x6b6055, fogNear: 55, fogFar: 135 },
  dusty: { zenith: 0x8f9a86, horizon: 0xd3c9a2, sun: 0xf0e0b4, sunLight: 0xf3e3c4, ground: 0x5c4c38, fogNear: 40, fogFar: 115 },
  /*
   * MM の空。dusty の天頂と地平を白へ 25% 寄せた (2026-11-13 本人「今までの空を少しだけしろく」
   * 「青い空はちょっと合わない」)。地平の色は霧と日陰の空の色も兼ねるので、遠くが少し白く霞み、
   * 日陰もわずかに明るくなる
   */
  dustyWhite: { zenith: 0xabb3a4, horizon: 0xded6b9, sun: 0xf0e0b4, sunLight: 0xf3e3c4, ground: 0x5c4c38, fogNear: 40, fogFar: 115 },
  /*
   * 夜 (2026-10-08 本人「雰囲気を変えるくらい、夜っぽく暗く」)。濃紺の空と青白い月明かり。
   * **埃が舞っていないので見通しは昼より良い** (霧が遠い)。暗さは画面の上だけで、
   * 見える判定 (サーバー) は変わらない — 真っ暗にはしない
   */
  night: {
    // sun (月の滲み) は暗く — 昼の明るさのままだと月の周りの空が灰白く広がった
    zenith: 0x0a1326, horizon: 0x2a3550, sun: 0x46506a, sunLight: 0xa9bde6, ground: 0x1d1b1c,
    fogNear: 75, fogFar: 175,
    // 日陰が黒く潰れない程度に半球光を残す。空の色が暗いぶん強さは昼のまま (0.4・0.55 では路地の壁が黒く潰れた)
    // 日陰の空の色は地平線 (濃紺) より明るい青 — 地平線の色のままでは路地の壁が黒く潰れた
    // ambientScale は昼の天空光 (AMBIENT_INTENSITY) に掛ける倍率。昼の日陰を 1.2 → 0.7 へ落とした時、
    // 夜の日陰は変えないよう 1.0 → 1.7 にした (0.7 × 1.7 ≒ 1.2)
    night: { sunScale: 0.22, ambientScale: 1.7, ambientSky: 0x56688f },
  },
}
const STAGE_LOOK: Partial<Record<StageName, keyof typeof LOOKS>> = { mm: 'dustyWhite', lab: 'dusty' }
/**
 * 日陰の明るさ (天空光 AMBIENT_INTENSITY) をステージごとに何倍にするか。無ければ 1。
 *
 * **UU は 3 倍 (2026-10-22 本人「このステージの影の部分はもっと明るくていい」、2 倍でも
 * 「建物の影に入った時の明度がもっと明るくていい」)。** 灰色のコンクリートの塊と壁だけで、
 * 日陰の面が黒く沈んで形が読めなかった。影の濃さ (SHADOW_INTENSITY) を下げても、
 * 日の当たらない向きの壁は明るくならない — 日陰の明るさはここで決まる
 */
// BB は 3.5 倍 (2026-11-05 本人「このステージの影の中はもっと明るくていい」、3 倍でも「もっと明るくていい」、5 倍で「もうちょっとだけ暗く」、1F の床を砂色にした後の 4.5 倍で「影のところもう少し暗く」)。地下が空の見えない所ばかりで、焼き込みの下限 (SKY_FLOOR) まで落ちる
const STAGE_AMBIENT: Partial<Record<StageName, number>> = { uu: 3, bb: 3.5 }
/** いまのステージの天空光の倍率。buildStage が決めて、buildLights が読む */
let ambientScale = 1
/** いまの場の見え方。buildStage が決めて、空・霧・光・映り込みがこれを読む */
let look: Look = LOOKS.clear
/** ?look=clear / dusty / dustyWhite / night で試せる。試写 (stagecam) は look が視点なので ?mood= で */
function lookFor(name: StageName): Look {
  const query = new URLSearchParams(location.search)
  const forced = (query.get('mood') ?? query.get('look')) as keyof typeof LOOKS | null
  return LOOKS[forced && forced in LOOKS ? forced : STAGE_LOOK[name] ?? 'clear']
}

/**
 * 空のドームの半径 (m)。
 *
 * カメラの far (500) より内側で、アリーナ (80m 四方) より十分に外側。
 * プレイヤーがドームの外へ出ることはないので、カメラに追従させる必要がない。
 */
const SKY_RADIUS = 400
/** 映り込みの環境の強さ。拡散の明るさは半球光が持っているので、映り込みぶんだけ */
const ENVIRONMENT_INTENSITY = 0.5

/**
 * 空 → 地平 → 地面の縦グラデーション (正距円筒、32 × 16)。
 *
 * 絵を落とすほどの物ではないので、その場で作る。上半分は空 (天頂 → 地平)、
 * 下半分は地面の色。窓に映るのは主に空の側
 */
function buildEnvironmentMap(): THREE.Texture {
  const w = 32
  const h = 16
  const data = new Uint8Array(w * h * 4)
  const zenith = new THREE.Color(look.zenith)
  const horizon = new THREE.Color(look.horizon)
  const ground = new THREE.Color(look.ground)
  const c = new THREE.Color()
  for (let y = 0; y < h; y++) {
    // DataTexture は下の行から。t = 0 が地面、1 が天頂
    const t = (y + 0.5) / h
    if (t < 0.5) c.copy(ground).lerp(horizon, Math.pow(t / 0.5, 3))
    else c.copy(horizon).lerp(zenith, (t - 0.5) / 0.5)
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4
      data[i] = Math.round(c.r * 255)
      data[i + 1] = Math.round(c.g * 255)
      data[i + 2] = Math.round(c.b * 255)
      data[i + 3] = 255
    }
  }
  const texture = new THREE.DataTexture(data, w, h, THREE.RGBAFormat)
  texture.mapping = THREE.EquirectangularReflectionMapping
  texture.colorSpace = THREE.SRGBColorSpace
  texture.magFilter = THREE.LinearFilter
  texture.minFilter = THREE.LinearFilter
  texture.needsUpdate = true
  return texture
}

/**
 * 地面テクスチャ 1 枚が覆う実寸 (m)。
 *
 * 小さくすると細かく見える代わりに、遠景で繰り返しの模様が目立つ。
 * 大きくすると足元がぼやける。人の身長 1.8m に対して 2 人分くらいが目安。
 */
const GROUND_TILE_SIZE = 4

/**
 * 異方性フィルタの段数。
 *
 * 地面は視線が浅い角度で当たるので、これが無いと遠くが灰色の帯に潰れる。
 * 実際の上限は GPU 次第で、three が対応値まで切り下げる。
 */
const GROUND_ANISOTROPY = 8
/**
 * 切り分けの切り替え (URL)。壁のチラつきが何から来ているかを、1 つずつ消して見るための物。
 *   ?nmap=0   法線の絵を貼らない
 *   ?decal=0  汚れの板を隠す
 *   ?shadow=0 影を切る (Game.ts)
 */
const DIAG = (() => {
  const q = typeof location !== 'undefined' ? new URLSearchParams(location.search) : new URLSearchParams()
  const col = q.get('col')
  return {
    nmap: q.get('nmap') !== '0',
    decal: q.get('decal') !== '0',
    /*
     * **当たりを透けて描く** (切り分け用)。
     *
     *     ?col=1     人が止まる面 (MESH_PLAYER の三角 = 実際にぶつかっている物) を水色で
     *     ?col=box   審判の箱 (stage.json の solid。置ける場所・足音・気配の判定が読む物) を橙で
     *     ?col=all   両方
     *
     * 「物に引っかかる」「ここに置けない」の原因が、描いている物ではなく当たりの形に
     * あることが多い。描画と当たりは別の集合なので、重ねて見ないと分からない
     */
    colMesh: col === '1' || col === 'all',
    colBox: col === 'box' || col === 'all',
  }
})()

/**
 * 高所へ上がる階段を段の配列にする。
 *
 * 一段を「歩いて越えられる段差」(domain/player/moving.ts の STEP_UP = 0.25m) ちょうどにしてある。
 * ジャンプが無くなったので、跳ばないと登れない寸法だと高所へ到達できない。
 * 段数が増えるぶん登坂に時間がかかるので、「登る間は無防備」という設計意図はむしろ強まる。
 *
 * @param zTop 高所側の端。dir の向きへ降りていく
 * @param dir 段が下る向き (+1 / -1)
 */
function buildStairs(x: number, zTop: number, dir: 1 | -1): [number, number, number, number, number][] {
  const STEPS = 10
  const RISE = 0.25
  const DEPTH = 0.75
  const WIDTH = 4

  return Array.from({ length: STEPS }, (_, i) => [
    x,
    zTop + dir * i * DEPTH,
    WIDTH,
    (STEPS - i) * RISE,
    DEPTH,
  ])
}

/** ブロックアウトの箱。[中心x, 中心z, 幅x, 高さy, 奥行きz] */
const BLOCKS: readonly [number, number, number, number, number][] = [
  // 中央の建物。中心を通す視線を切り、ステージを東西に二分する
  [0, 0, 10, 5, 8],
  // 中央建物に取り付く前の中継ぎになる腰高カバー
  [-9, 6, 3, 1.2, 3],
  [9, -6, 3, 1.2, 3],
  [-6, -10, 2.5, 1.2, 2.5],
  [6, 10, 2.5, 1.2, 2.5],
  // 東西の長い遮蔽壁。迂回ルートと正面ルートを分岐させる
  [-16, -2, 1.2, 3.5, 14],
  [16, 2, 1.2, 3.5, 14],
  // 高所。中央を見下ろせるが、そこへ登る間は無防備という交換条件を作る
  [-20, 14, 8, 2.6, 8],
  [20, -14, 8, 2.6, 8],
  ...buildStairs(-20, 9.625, -1),
  ...buildStairs(20, -9.625, 1),
  // 外周のコンテナ群。ステージ端に沿った潜行ルート
  [-24, -16, 6, 2.4, 2.4],
  [24, 16, 6, 2.4, 2.4],
  [2, 20, 2.4, 2.4, 6],
  [-2, -20, 2.4, 2.4, 6],
]

/** 地面の一辺の半分 (m)。プレイヤーを閉じ込める外周にあたる */
export const ARENA_HALF_SIZE = GROUND_SIZE / 2


/**
 * 基地の枠の大きさ (m)。中心から端まで。**4m 角。**
 *
 * 湧く位置は基地の中心から半径 SPAWN_SPREAD (Game.ts) の円周上に散るので、
 * **ここを縮めたら向こうも縮める**。外に立つと枠が「自分の場所」に見えない。
 */
const BASE_HALF = 2

/**
 * 枠線の太さ (m)。
 *
 * **線ではなく板で描く。** THREE.Line の linewidth は WebGL / WebGPU では
 * 効かない (常に 1px) ので、太さが欲しければ面を張るしかない。1px の線は
 * 離れると消えるし、真上から見ないと読めなかった。
 */
const BASE_LINE = 0.2

/** 枠を描く高さ (m)。地面と z 争いしない程度に浮かせる */
const BASE_Y = 0.03

/**
 * 陣営の色。HUD の得点と揃える — 同じ物を指す色は同じにする。
 *
 * **外にも配る。** 陣営を色で示す物は基地の枠だけではない (E LOCATOR の波)。
 * 写すと、片方だけ直したときに**同じ陣営が場所によって違う色**になる。
 */
export const TEAM_COLOR = { blue: 0x7ea6ff, red: 0xff8a72 } as const

/** タイムアタックのゴールの色 (2026-12-28 本人「黄色い光で zone 囲う」) */
const GOAL_COLOR = 0xffd23a
/** ゴールの光の壁の高さ (m)。頭 (1.8m) より少し上まで */
const GOAL_WALL_HEIGHT = 2.4

/**
 * **タイムアタックのゴール。** 黄色い光の筒で、入れば止まる範囲 (半径 radius) を囲う。
 *
 * 半径は止まる判定 (domain/match/timeAttack.ts の atBase、補給と同じ円) と同じ値を受ける。
 * 見た目と判定がずれると、光の中に立っているのに止まらない。
 * 壁は下ほど濃く上へ消える (縦の濃淡を絵にして透明度に使う)。足元には細い輪
 */
export function buildGoalZone(base: Spot, radius: number): THREE.Object3D {
  const group = new THREE.Group()
  const y = base.y ?? 0
  // 縦の濃淡。下 (v=0) が濃く、上 (v=1) で消える
  const canvas = document.createElement('canvas')
  canvas.width = 4
  canvas.height = 64
  const g = canvas.getContext('2d')!
  const fade = g.createLinearGradient(0, 64, 0, 0)
  fade.addColorStop(0, 'rgba(255,255,255,1)')
  fade.addColorStop(0.3, 'rgba(255,255,255,0.3)')
  fade.addColorStop(1, 'rgba(255,255,255,0)')
  g.fillStyle = fade
  g.fillRect(0, 0, 4, 64)
  const alpha = new THREE.CanvasTexture(canvas)
  const wall = new THREE.Mesh(
    new THREE.CylinderGeometry(radius, radius, GOAL_WALL_HEIGHT, 64, 1, true),
    new THREE.MeshBasicMaterial({
      color: GOAL_COLOR,
      alphaMap: alpha,
      transparent: true,
      // 足すだけ (加算) なので、明るい床の上では値以上に眩しい。0.7 では強すぎた (2026-12-28 本人)
      opacity: 0.22,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
      side: THREE.DoubleSide,
    }),
  )
  wall.position.set(base.x, y + GOAL_WALL_HEIGHT / 2, base.z)
  wall.frustumCulled = false
  group.add(wall)
  const ring = new THREE.Mesh(
    new THREE.RingGeometry(radius - 0.12, radius, 64),
    new THREE.MeshBasicMaterial({ color: GOAL_COLOR, transparent: true, opacity: 0.45, toneMapped: false, depthWrite: false, side: THREE.DoubleSide }),
  )
  ring.rotation.x = -Math.PI / 2
  ring.position.set(base.x, y + BASE_Y + 0.01, base.z)
  ring.frustumCulled = false
  group.add(ring)
  return group
}

/**
 * 陣営の基地を示す枠。
 *
 * **ここが自分の湧く場所だと、地面を見て分かるようにする。** 湧いた直後に
 * 「どちらへ進めばよいか」を向きだけで判断させると、倒された回数が増えるほど
 * 方向感覚が失われる。地面に描いてあれば、振り向いた先で常に分かる。
 *
 * 塗り潰さず枠線にするのは、床の材質 (足音が変わる) を隠さないため。
 */
export function buildBases(stage: StageName): THREE.Object3D {
  const group = new THREE.Group()
  for (const [team, base] of Object.entries(STAGES[stage].bases)) {
    const frame = new THREE.Mesh(
      frameGeometry(BASE_HALF, BASE_LINE),
      // 露出に左右されない。位置を示すための印なので、明るさが変わっても読めてほしい
      new THREE.MeshBasicMaterial({
        color: TEAM_COLOR[team as keyof typeof TEAM_COLOR],
        transparent: true,
        opacity: 0.55,
        toneMapped: false,
        side: THREE.DoubleSide,
      }),
    )
    // 高台の上に基地があるなら、枠もその床に敷く
    frame.position.set(base.x, (base.y ?? 0) + BASE_Y, base.z)
    frame.frustumCulled = false
    // どの色の基地か。後半に塗り替える (recolorHomes)
    frame.userData.home = team
    group.add(frame)
  }
  return group
}

/**
 * 陣地の印 (基地の枠・CAP の設置ポイント) を、**いまその陣地を使っている色**で塗り直す。
 * 前後半の部屋の後半は陣地が入れ替わるので、赤の基地の所に青の枠が出る
 * (domain/match/sides.ts の homeOf、2026-11-09 本人「陣地を変えた前後半戦」)
 */
export function recolorHomes(root: THREE.Object3D, swapped: boolean): void {
  root.traverse((obj) => {
    const home = obj.userData.home as Team | undefined
    const material = (obj as THREE.Mesh).material as THREE.MeshBasicMaterial | undefined
    if (!home || !material?.color) return
    const user: Team = swapped ? (home === 'blue' ? 'red' : 'blue') : home
    material.color.set(TEAM_COLOR[user])
  })
}

/** 個人戦の基地の色。誰の陣地でもない補給の場所 (2026-11-19 本人「base の color は gray にして」) */
const NEUTRAL_BASE_COLOR = 0xb0b0b0

/** 基地の枠を灰色にする (個人戦)。陣営のある部屋に戻ったら recolorHomes で塗り直す */
export function grayHomes(root: THREE.Object3D): void {
  root.traverse((obj) => {
    const material = (obj as THREE.Mesh).material as THREE.MeshBasicMaterial | undefined
    if (obj.userData.home && material?.color) material.color.set(NEUTRAL_BASE_COLOR)
  })
}

/**
 * 地面に寝かせる「額縁」。中を空けた四角。
 *
 * 4 枚の板を重ねて置くと、角が二重になって半透明のそこだけ濃くなる。
 * 外周と内周の 8 点から帯を張れば、重なりが出ない。
 */
function frameGeometry(half: number, width: number): THREE.BufferGeometry {
  const inner = Math.max(0.01, half - width)
  const ring = (h: number) => [
    [-h, -h],
    [h, -h],
    [h, h],
    [-h, h],
  ]
  const outer = ring(half)
  const hole = ring(inner)
  const points: number[] = []
  const push = (p: number[]) => points.push(p[0], 0, p[1])
  for (let k = 0; k < 4; k++) {
    const n = (k + 1) % 4
    push(outer[k]); push(outer[n]); push(hole[n])
    push(outer[k]); push(hole[n]); push(hole[k])
  }
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(points, 3))
  geometry.computeVertexNormals()
  return geometry
}

/** 差し替えで中身が入れ替わる部分。配列そのものは作り直さない */
type StageParts = Pick<Stage, 'collidables' | 'cameraBlockers' | 'obstacles'>

/**
 * 描いているメッシュから、三角の網をそのまま取り出す。
 *
 * **クライアントは形を落とさなくていい。** サーバーは three を積んでいないので
 * 書き出しの時に三角を別ファイルへ出しているが (packages/assets/models/*.mesh.bin)、
 * こちらは glb を既に読んでいる。同じ形が手元にあるのに落とし直すのは無駄。
 *
 * 世界の位置に置いた形で取る (matrixWorld を掛ける)。
 */
/**
 * いま描いている形をそのまま当たり判定にする世界。
 *
 * **形は途中で入れ替わる。** 最初はコード側のブロックアウトで、glb が届いたら
 * そちらへ差し替わる。木を組み直すのはそのときだけなので、外から見える顔は
 * ずっと同じ物にしておく (呼ぶ側が持ち直さなくていい)。
 */
class MeshWorld implements SolidWorld {
  private bvh: TriangleBvh | null = null

  /** 形が入れ替わった。**木を組み直す** */
  rebuild(objects: THREE.Object3D[]): void {
    this.bvh = new TriangleBvh({ positions: meshTriangles(objects) })
  }

  hit(ax: number, ay: number, az: number, bx: number, by: number, bz: number) {
    return this.bvh?.hit(ax, ay, az, bx, by, bz) ?? null
  }
}

export function meshTriangles(objects: THREE.Object3D[]): Float32Array {
  const out: number[] = []
  const corner = new THREE.Vector3()
  for (const object of objects) {
    object.updateWorldMatrix(true, false)
    object.traverse((node) => {
      if (!isMesh(node)) return
      const position = node.geometry.getAttribute('position')
      if (!position) return
      const index = node.geometry.getIndex()
      const count = index ? index.count : position.count
      for (let i = 0; i < count; i++) {
        const at = index ? index.getX(i) : i
        corner.fromBufferAttribute(position, at).applyMatrix4(node.matrixWorld)
        out.push(corner.x, corner.y, corner.z)
      }
    })
  }
  return new Float32Array(out)
}

export interface Stage {
  /** 弾が当たる物。撃った先を決めるのに使う */
  readonly collidables: THREE.Object3D[]
  /**
   * 投げた物がぶつかる形。**三角の網。**
   *
   * 箱で見ていた頃は、メッシュを包む直方体で跳ねていた — **手すりの無い側の
   * 空中で跳ね返る。** 弾が当たる物と同じ集合を使う (手すりを弾がすり抜ける
   * なら、投げた物もすり抜けるほうが揃う)。
   *
   * サーバーも同じ集合で回している (書き出しの BULLET_BIT)。
   */
  readonly thrownWorld: SolidWorld
  /** カメラが寄る物。壁抜けを防ぐ */
  readonly cameraBlockers: THREE.Object3D[]
  /** 移動判定用の XZ 平面 AABB。**三角が届いていないステージで使う** */
  readonly obstacles: Obstacle[]
  /**
   * 人が止まる面。**三角の網。** 届いていなければ null (箱で歩く)。
   *
   * 箱は軸に沿った物しか表せないので、斜めの壁は回す前の箱になり、坂は
   * 0.25m 刻みの段だった。面で持てばその縛りが消える。
   */
  readonly moveWorld: MeshMoveWorld | null
  /**
   * 視線を止める面。**審判と同じ三角** (書き出しの EYE_BIT)。届いていなければ null。
   *
   * 撃つ前に「審判が通す線か」を確かめるのに使う。客の弾は照準 (カメラ) から
   * 飛ぶが、審判は目から線を引く。縁の裏にしゃがんだまま覗いて撃つと、画面には
   * 当たるのに審判は通さない — その弾は手元でも遮蔽で止める。
   */
  readonly sightWorld: TriangleBvh | null
  /**
   * 空の見え方の升の表 (world/skyTable.ts)。表のあるステージだけ。届いていなければ null。
   * 人の明るさもここから引く (無ければ視線の網に光線を飛ばして測る)
   */
  readonly skyTable: SkyTable | null
  /** カメラを止める面の三角 (CAMERA_BIT)。カメラを壁から押し出すのに使う。届いていなければ null */
  readonly cameraWorld: TriangleBvh | null
  /**
   * 水面。敷いていなければ null。
   *
   * **撃った先が水かどうかを撃つ側が知る**ために出す (弾痕ではなく水柱を出す)。
   * 当たり判定には入らない — 歩く床は地面のまま。
   */
  readonly water: { half: number; y: number } | null
  /**
   * 遊べる範囲の半分 (m)。**審判と同じ式でステージの箱から出す。**
   *
   * ここは長らくコード側の地面 (120m 四方) に合わせた ±60 の直書きだった。
   * city は z が -99〜86 まであり、赤の基地へ向かう途中 z=-60 で**見えない壁**に
   * 当たった。審判は箱の外接から出しているので通すのに、手元だけが止めていた。
   *
   * glb が届くまではブロックアウトの ±60。届いたら箱の外接 + 余白に置き換わる。
   */
  readonly arenaHalf: number
  /**
   * 地形 (glb) が届いて、当たり判定が入れ替わったか。
   *
   * **届くまでは足場が無い。** buildStage はブロックアウトの箱だけ持って
   * すぐ返り、本物は後から差し替わる。筏は足場が水の 10m 上にあるので、
   * 届く前に湧くと**そのまま落ちて溺れる** (ブロックアウトの箱は y=0 に
   * 立っていて、10m の高さには何も無い)。
   *
   * 呼ぶ側はこれを待ってから人を置く。
   */
  readonly ready: Promise<void>
}

/**
 * ブロックアウト用のマテリアル。
 *
 * metalness をほぼ 0 にしているのが要点。glTF がマテリアルを持たないメッシュに
 * 与える既定値は metalness = 1 (完全な金属) で、金属は拡散反射を持たないため
 * 環境マップが無いと直射の当たらない面が真っ黒になる。
 * 「テクスチャが無いから暗い」のではなく「金属として扱われているから暗い」。
 *
 * テクスチャが届いたら applyStructureTexture が上書きする。
 */
function createBlockoutMaterial(): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({
    color: 0x6b7684,
    roughness: 0.85,
    metalness: 0.05,
    /*
     * **焼いた「空の見え方」を掛ける。**
     *
     * 環境光 (HemisphereLight) はどこでも同じ明るさで当たるので、そのままだと
     * 建物の奥も外の縁も同じ灰色になる。実際の光は開口から入って奥ほど届かない。
     *
     * 頂点色に「その点から空がどれだけ見えるか」が入っている
     * (tools/bake_stage.py)。屋上 0.97 / 1 階の奥 0.39 くらい。
     */
    vertexColors: true,
  })
}

/**
 * 地面に「空がどれだけ見えるか」を塗る。
 *
 * 建物の中の床は**この地面そのもの** (1 階の床は敷いていない) なので、ここを
 * 塗らないと歩いている足元だけ平らな明るさのまま残る。
 *
 * 焼き方は tools/bake_stage.py と同じ考え方 — 上半球へ光線を飛ばして、遮られ
 * なかった割合を色にする。あちらは書き出しのときに 1 度、こちらは地面が
 * コードで作られているので読み込みのたびに。1600 点 × 9 本なので一瞬で終わる。
 */
async function bakeGroundSky(stage: StageName, geometry: THREE.BufferGeometry): Promise<void> {
  const boxes = sightBlockers(await loadStageBoxes(stage))
  if (boxes.length === 0) return

  const position = geometry.getAttribute('position')
  const colors = new Float32Array(position.count * 3)
  // 上半球へ。真上と、斜め 45 度を 8 方向
  const rays: [number, number, number][] = [[0, 1, 0]]
  for (let i = 0; i < 8; i++) {
    const angle = (i / 8) * Math.PI * 2
    rays.push([Math.cos(angle) * 0.7, 0.7, Math.sin(angle) * 0.7])
  }

  for (let i = 0; i < position.count; i++) {
    // PlaneGeometry は XY 平面で作られていて、あとで寝かせている。
    // ここではまだ回っていないので x, y がワールドの x, z にあたる
    const x = position.getX(i)
    const z = -position.getY(i)
    let open = 0
    for (const [dx, dy, dz] of rays) {
      const clear = isPathClear(
        x, GROUND_SKY_EPS, z,
        x + dx * GROUND_SKY_REACH, dy * GROUND_SKY_REACH, z + dz * GROUND_SKY_REACH,
        boxes,
      )
      // 真上を厚く見る。空は上に広い
      if (clear) open += dy
    }
    const weight = rays.reduce((sum, r) => sum + r[1], 0)
    const sky = skyFloor() + (1 - skyFloor()) * (open / weight)
    colors[i * 3] = sky
    colors[i * 3 + 1] = sky
    colors[i * 3 + 2] = sky
  }
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3))
}

/**
 * 構造物 (地面以外) にテクスチャを貼る。
 *
 * 地面と別に持つのは、素材が違うだけでなく貼り方が違うから。地面は 1 枚の平面なので
 * repeat で足りるが、箱は 1 つずつ大きさが違う。書き出された UV は面ごとに 0..1 なので、
 * そのまま貼ると小さい箱では拡大され、大きい箱では潰れて、同じ素材に見えなくなる。
 * UV を作り直して密度を揃える必要がある (projectWorldUv)。
 */
async function applyStructureTexture(
  material: THREE.MeshStandardMaterial,
  surface: Surface,
): Promise<void> {
  const prefix = SURFACE_TEXTURES[surface]
  if (!prefix) return
  // 地面と同じ絵 (ground_*) を使う材質がある。1 回だけ読んで同じ物を貼る (util/texshare.ts)
  const load = (file: string, srgb: boolean) => loadSharedTexture(asset.texture(file), srgb, GROUND_ANISOTROPY)

  try {
    const [diffuse, normal, roughness] = await Promise.all([
      load(`${prefix}_diff.jpg`, true),
      load(`${prefix}_nor.jpg`, false),
      load(`${prefix}_rough.jpg`, false),
    ])
    material.map = diffuse
    // 切り分け用: ?nmap=0 で法線の絵を貼らない (壁のギラつきが法線の絵か見る)
    if (DIAG.nmap) material.normalMap = normal
    material.roughnessMap = roughness
    // マップ側の値を使うので、係数は 1 にして素通しにする
    material.color.setHex(0xffffff)
    material.roughness = 1
    // 金属だけ metalness のマップを持つ。コンクリートは非金属
    if (surface === 'metal') {
      material.metalnessMap = await load(`${prefix}_metal.jpg`, false)
      material.metalness = 1
    } else {
      material.metalness = 0
    }
    material.needsUpdate = true
  } catch (error) {
    console.error('[Stage] 構造物テクスチャの読み込みに失敗', error)
  }
}

/**
 * 頂点のワールド座標から UV を作り直す。
 *
 * 面の法線が最も向いている軸を落として、残る 2 軸をそのまま UV にする。
 * 軸に沿った箱なら投影の歪みが出ず、大きさの違う箱でも 1m が常に同じ大きさに写る。
 * (三平面投影を、動かない形状に対して読み込み時に 1 回だけやる形)
 *
 * @param tile テクスチャ 1 枚が覆う実寸 (m)
 */
/** UV を書き込んだ形。**共有している形は、2 つ目からは自分の複製に書く** */
const PROJECTED_GEOMETRIES = new WeakSet<THREE.BufferGeometry>()

function projectWorldUv(mesh: THREE.Mesh, tile: number): void {
  /*
   * ワールド座標で貼るので、UV は物ごとに違う。Blender で Alt+D した豆腐 133 棟は
   * 1 つの形を共有していて、共有のまま書くと**最後に処理した 1 棟の UV が全部に
   * 乗る** — 大きさの違う棟では絵が引き伸ばされて縞になった。2 つ目からは複製に書く
   * (箱は 8 頂点なので増えても軽い)
   */
  let geometry = mesh.geometry
  if (PROJECTED_GEOMETRIES.has(geometry)) {
    geometry = geometry.clone()
    mesh.geometry = geometry
  }
  PROJECTED_GEOMETRIES.add(geometry)
  const position = geometry.getAttribute('position')
  const normal = geometry.getAttribute('normal')
  if (!position || !normal) return

  const uv = new Float32Array(position.count * 2)
  const point = new THREE.Vector3()

  for (let i = 0; i < position.count; i++) {
    point.fromBufferAttribute(position, i).applyMatrix4(mesh.matrixWorld)
    const nx = Math.abs(normal.getX(i))
    const ny = Math.abs(normal.getY(i))
    const nz = Math.abs(normal.getZ(i))

    let u: number
    let v: number
    if (ny >= nx && ny >= nz) {
      // 上下の面。真上から見た平面として貼る
      u = point.x
      v = point.z
    } else if (nx >= nz) {
      u = point.z
      v = point.y
    } else {
      u = point.x
      v = point.y
    }
    uv[i * 2] = u / tile
    uv[i * 2 + 1] = v / tile
  }

  geometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2))
}

/**
 * 空。天頂から地平線へのグラデーションと太陽を描く。
 *
 * scene.background に色を入れるとクリアカラーになって階調が作れず、
 * テクスチャを入れるとトーンマッピングを通って露出 3.0 で白く飛ぶ。
 * ドームのメッシュにして toneMapped を切ると、露出と無関係に指定した色がそのまま出る。
 * 空は「光源」ではなく「背景」なので、露出に振り回されないほうが扱いやすい。
 *
 * 太陽の向きは skySun (書き出しに太陽があればその向き、無ければ SUN_DIRECTION)
 */
/**
 * その向きの空の色。**空そのものと、水面の映り込みが同じ式を読む。**
 *
 * ドームに貼るときは頂点の向き、水に映すときは反射した視線を渡す。別々に
 * 書くと、雲を動かしたのに水面の雲が動かない、が起きる。
 */
function skyColorAt(
  dir: Node<'vec3'>,
  coverage: Node<'float'>,
): Node<'vec3'> {
  const zenith = uniform(new THREE.Color(look.zenith))
  const horizon = uniform(new THREE.Color(look.horizon))
  const sunColor = uniform(new THREE.Color(look.sun))
  const sunDir = skySun

  // --- 雲のための雑音 ---
  // テクスチャを持たずに済ませる。空は毎フレーム全画面を覆うので、
  // 読み込みを増やさないほうが起動が軽い。
  const hash = (input: Node<'vec2'>) => {
    const p = fract(input.mul(vec2(123.34, 456.21)))
    const q = p.add(dot(p, p.add(45.32)))
    return fract(q.x.mul(q.y))
  }

  const valueNoise = (input: Node<'vec2'>) => {
    const cell = floor(input)
    const f = fract(input)
    // 補間を滑らかにする。線形だと格子が見える
    const w = f.mul(f).mul(float(3).sub(f.mul(2)))
    const a = hash(cell)
    const b = hash(cell.add(vec2(1, 0)))
    const c = hash(cell.add(vec2(0, 1)))
    const d = hash(cell.add(vec2(1, 1)))
    return mix(mix(a, b, w.x), mix(c, d, w.x), w.y)
  }

  // 大小の雑音を重ねる。1 つだけだと粒が揃いすぎて雲に見えない。
  // 回数が決まっているので、シェーダーの中で回さず組み立てる側で展開する。
  const fbm = (input: Node<'vec2'>) => {
    let total: Node<'float'> = float(0)
    let p: Node<'vec2'> = input
    let amplitude = 0.5
    for (let i = 0; i < 5; i++) {
      total = total.add(valueNoise(p).mul(amplitude))
      p = p.mul(2.03)
      amplitude *= 0.5
    }
    return total
  }

  // 地平線付近を厚く見せる。線形に混ぜると空の上半分が一様な青になって奥行きが出ない
  const height = pow(clamp(dir.y, 0, 1), 0.42)
  const toSun = max(dot(dir, sunDir), 0)

  let color = mix(horizon, zenith, height)

  // 前方散乱。太陽のある側は空全体が白む。
  // これが無いと、どの方角も同じ色の空に太陽だけが貼り付いて見える。
  // 空気の層が厚い低空ほど強く出るので、高いほど弱める。
  const scatter = pow(toSun, 2.5).mul(0.55).mul(float(1).sub(height.mul(0.65)))
  color = mix(color, horizon.mul(1.15), clamp(scatter, 0, 1))

  // 太陽の周りの滲み。広いものと狭いものを重ねる。
  // 1 つだけだと、広ければぼやけ、狭ければ点になる。
  color = color.add(sunColor.mul(pow(toSun, 14)).mul(0.16))
  color = color.add(sunColor.mul(pow(toSun, 220)).mul(0.45))
  // 太陽そのもの。cos で 1.4 度ほどの円になる
  color = color.add(sunColor.mul(smoothstep(0.99938, 0.99972, toSun)).mul(1.1))

  // --- 雲 ---
  // 視線を雲の高さの平面へ投影する。真上は素直に、地平線へ向かうほど
  // 圧縮されて密になる。この圧縮が遠近そのものになるので、
  // 平面に貼っただけでも空を見上げている感じが出る。
  //
  // 割る値に下限を置いているのは、地平線の真上で 0 除算になるため。
  // その帯は下の smoothstep で消えるので、値そのものは何でもよい。
  const plane = dir.xz
    .div(max(dir.y, 0.015))
    .mul(0.5)
    .add(vec2(time.mul(0.004), time.mul(0.0015)))
  // しきい値で切って雲の塊にする。切りっぱなしだと縁が硬いので幅を持たせる。
  // 地平線際は大気に溶けて見えなくなる。ここを消さないと、
  // 投影が無限に伸びて縞模様になる
  const cloud = smoothstep(coverage, coverage.add(0.26), fbm(plane)).mul(
    smoothstep(0.015, 0.2, dir.y),
  )
  // 太陽の側は白く、反対側は灰色に。厚みの手掛かりになる
  const lit = mix(
    vec3(0.6, 0.64, 0.7),
    vec3(1.0, 0.98, 0.93),
    pow(toSun, 3).mul(0.7).add(0.3),
  ).mul(float(look.night ? NIGHT_CLOUD : 1))
  color = mix(color, lit, cloud.mul(0.88))

  /*
   * 地平線より下は裾の色のまま。
   *
   * 水面は空の球まで敷いてあり、霧の果ては裾の色 (look.horizon) に沈む。
   * ここを暗くすると、水の板の縁が空との継ぎ目として 1 本の線に出る。
   * 同じ色にしておけば、水がどこで終わっているか分からない。
   */
  color = mix(color, horizon, float(1).sub(smoothstep(-0.12, 0, dir.y)))

  return color
}

/**
 * 空。**背景として描く。**
 *
 * scene.background に色を入れるとクリアカラーになって階調が作れず、
 * テクスチャを入れるとトーンマッピングを通って露出 3.0 で白く飛ぶ。
 */
function buildSky(): THREE.Mesh {
  const coverage = uniform(CLOUD_COVERAGE)
  let color = skyColorAt(normalize(positionLocal), coverage)

  // 階調の段差を散らす。空はなだらかな面が広いので、
  // 8 bit で出すと縞が見える。1/255 未満の雑音を足すと目立たなくなる。
  const dither = fract(sin(dot(screenCoordinate, vec2(12.9898, 78.233))).mul(43758.5453))
  color = color.add(dither.sub(0.5).div(255))

  const material = new MeshBasicNodeMaterial()
  material.colorNode = color
  material.side = THREE.BackSide
  material.depthWrite = false
  // 露出に左右されず、指定した色をそのまま出す
  material.toneMapped = false
  material.fog = false

  const sky = new THREE.Mesh(new THREE.SphereGeometry(SKY_RADIUS, 32, 16), material)
  // 空はフォグも影も受けない。カリングも要らない (常に視界を覆う)
  sky.frustumCulled = false
  sky.renderOrder = -1
  skyCoverage = coverage
  return sky
}

/**
 * 水面を敷くステージと、その広さ。
 *
 * **見た目だけ。** 当たり判定にも足音にも触らない — 歩く床は今まで通り地面で、
 * その上に水を張っているように見せる。深さのある水にすると、泳ぐ・沈む・
 * 足音が変わる、が全部要る。
 */
/** 水の色。浅い所と深い所。**濁りではなく深さで青くする** */
const WATER_SHALLOW = 0x1a5a9c
const WATER_DEEP = 0x061c3a
/**
 * 映り込みの強さ (0..1)。
 *
 * 1 にすると鏡になって水に見えない。**濁った水**にしたいので、浅い角度でも
 * 水の色が残るところで止める。
 */
const WATER_MIRROR = 0.72

/**
 * 映り込みを描く大きさ (画面に対する比)。
 *
 * 場面をもう一度描くので、ここがそのまま負担になる。**水面は歪んで映るし、
 * 混ぜる相手も水の色なので、粗くても分からない。** 半分で足りる。
 */
const WATER_MIRROR_SCALE = 0.5

/**
 * 映り込みの縁のならし。
 *
 * 半分の大きさで描くと、**水際の輪郭が階段状に見える** — 塀の裾のように
 * 水平に近い線が最も出る。大きさを戻すより、ここを 4 にするほうが安い。
 */
const WATER_MIRROR_SAMPLES = 4

/** 太陽の向き。空と水面で同じ物を見る (buildSky の既定と揃える) */
const SUN_DIRECTION = new THREE.Vector3(18, 30, 12)
/**
 * 空に描く太陽の向き (正規化済み)。**書き出しに太陽があればそちらへ替わる** (applyStageSun)。
 * 替えないと、Blender で日を動かしても空の明るい所だけが元の向きに残り、影とずれる
 */
const skySun = uniform(SUN_DIRECTION.clone().normalize())

/**
 * 水面。**堀の中に 1 枚敷くだけ。**
 *
 * --- 本当に映す ---
 * 水面を挟んで反対側にカメラをもう 1 台置き、**場面をもう一度描く**
 * (three/tsl の reflector)。灯篭も塀も人も映る。
 *
 * 長らく空だけを映していた。空は向きから色を作っている (skyColorAt) ので、
 * 反射した視線をそこへ渡すだけで済み、描画が増えなかった。ただし**空しか
 * 知らない**ので、水の上に立っている物が 1 つも映らない。止まった水面ほど
 * 鏡に見えるので、そこに何も映らないのは余計に目に付く。
 *
 * 代償は場面を 2 度描くこと。この筏は箱が 30 個しかなく、映り込みは半分の
 * 大きさで描くので (WATER_MIRROR_SCALE) 釣り合う。
 *
 * 空と太陽も**同じ絵に入っている** — 空は背景の球として実際に立っているので、
 * もう一度描けばそこに映る。別に足す必要はない。
 *
 * --- 混ぜ方 ---
 * 浅い角度ほど映り込み、見下ろすほど水の色 (フレネル)。真上から覗き込むと
 * 底の色が見え、遠くの水面は鏡になる。
 *
 * --- 止まっている ---
 * 波は流さない。動くのは**何かが落ちた時の輪だけ** (fx/shots.ts の splash)。
 * 動きがそこにしか無いから、水しぶきが情報になる。面が平らなので法線は
 * 真上のままで、傾きの計算も要らない。
 */
function buildWater(half: number): THREE.Mesh {
  const shallow = uniform(new THREE.Color(WATER_SHALLOW))
  const deep = uniform(new THREE.Color(WATER_DEEP))

  /*
   * bounces: false — 映り込みの中で映り込みを描かない。水面は 1 枚しかないので
   * 拾える物が無く、描き直しだけが増える。
   */
  const mirror = reflector({
    resolutionScale: WATER_MIRROR_SCALE,
    bounces: false,
    samples: WATER_MIRROR_SAMPLES,
  })

  const normal = vec3(0, 1, 0)
  const view = normalize(positionWorld.sub(cameraPosition))

  // 浅い角度ほど映り込み、見下ろすほど水の色
  const facing = clamp(dot(view.negate(), normal), 0, 1)
  const sheen = clamp(pow(float(1).sub(facing), float(4)).add(0.03), 0, 1)
  let color = mix(deep, shallow, sheen.mul(0.35).add(0.1))
  color = mix(color, mirror.rgb, sheen.mul(WATER_MIRROR))

  /*
   * **透かさない。** 深さは色で出す。透明度で出すものではない。
   *
   * 一度、岸ぎわだけ透かして境を濁す形を試して戻した。岸までの距離を焼いて
   * 泡と透けを足したが、**縁がぼやけた帯になっただけで余計に作り物に見えた**。
   * 硬い線のほうがまだ静かだった。
   */
  const material = new MeshBasicNodeMaterial()
  material.colorNode = color

  const water = new THREE.Mesh(new THREE.PlaneGeometry(half * 2, half * 2, 1, 1), material)
  water.rotation.x = -Math.PI / 2
  water.receiveShadow = false
  /*
   * 映す面の向きは**この的の姿勢から読む** (的の +Z が面の法線)。水面の子に
   * すれば、水面を回した分がそのまま伝わって真上を向く。
   */
  water.add(mirror.target)
  return water
}

/** 雲の量の調整用。確定したら CLOUD_COVERAGE へ焼き込む */
export function setCloudCoverage(coverage: number): void {
  if (skyCoverage) skyCoverage.value = coverage
}

/**
 * stage.json の箱。
 *
 * サーバーが読んでいるものと同じファイル。**同じ数字を両側が読む**ことが要る用途に使う —
 * 坂の傾きと、手榴弾が跳ねる面がこれにあたる。描画用のメッシュから測り直すと、
 * 見えている場所と爆ぜる場所がずれる。
 */
const stageBoxes = new Map<StageName, Promise<StageBox[]>>()

/**
 * 三角の網。**人が止まる面を、箱ではなく面で持つ。**
 *
 * サーバーは前から読んでいた (視線と弾)。人の当たり判定を面へ移すので、
 * **クライアントも同じ物を読む** — 動かしているのはこちらで、サーバーは
 * 速さを検算するだけなので、形が食い違うと押し戻される場所がずれる。
 *
 * 人の層は書き出しの側で薄くしてある (手すりのように絵が細かい物は
 * 向き付きの箱 12 枚に置き換わる)。筏で 6,768 枚。
 */
const stageMeshes = new Map<StageName, Promise<StageMesh | null>>()

/** 三角の網 (mesh.bin)。**1 度だけ落として**、用途ごとに木を組む */
function loadStageMesh(name: StageName): Promise<StageMesh | null> {
  const cached = stageMeshes.get(name)
  if (cached) return cached
  const url = asset.model(`stage_${name}.mesh.bin`)
  const pending = fetch(url)
    .then((res) => {
      if (!res.ok) throw new Error(String(res.status))
      return res.arrayBuffer()
    })
    .then((buffer) => decodeStageMesh(buffer))
    .catch(() => {
      // 三角がまだ無いステージ。**箱のまま遊べる**
      return null
    })
  stageMeshes.set(name, pending)
  return pending
}

const stageMoveWorlds = new Map<StageName, Promise<MeshMoveWorld | null>>()

export function loadStageMoveWorld(name: StageName): Promise<MeshMoveWorld | null> {
  const cached = stageMoveWorlds.get(name)
  if (cached) return cached
  const pending = loadStageMesh(name).then((mesh) => {
    if (!mesh) return null
    const solid = new TriangleBvh(meshSubset(mesh, MESH_PLAYER))
    if (solid.size === 0) return null
    return new MeshMoveWorld(solid, { height: PLAYER_HEIGHT, stepUp: STEP_UP })
  })
  stageMoveWorlds.set(name, pending)
  return pending
}

const stageSightWorlds = new Map<StageName, Promise<TriangleBvh | null>>()
const stageCameraWorlds = new Map<StageName, Promise<TriangleBvh | null>>()

/**
 * カメラを止める三角 (書き出しの CAMERA_BIT)。**近づきすぎた壁から押し出すのに使う。**
 *
 * 遮蔽 (pivot からの線) だけでは、線の脇にある壁の中へ near 平面の四隅が入って、
 * 画面の端から壁の裏が見える。カメラを球として扱い、触れている面から押し出す。
 */
export function loadStageCameraWorld(name: StageName): Promise<TriangleBvh | null> {
  const cached = stageCameraWorlds.get(name)
  if (cached) return cached
  const pending = loadStageMesh(name).then((mesh) => {
    if (!mesh) return null
    const solid = new TriangleBvh(meshSubset(mesh, MESH_CAMERA))
    return solid.size > 0 ? solid : null
  })
  stageCameraWorlds.set(name, pending)
  return pending
}

/**
 * 視線を止める三角。**審判と同じ集合** (server/stage.ts が MESH_EYE から組む物)。
 *
 * 撃つ前の確かめに使う。無ければ null で、確かめずに撃つ (今までどおり)。
 */
export function loadStageSightWorld(name: StageName): Promise<TriangleBvh | null> {
  const cached = stageSightWorlds.get(name)
  if (cached) return cached
  const pending = loadStageMesh(name).then((mesh) => {
    if (!mesh) return null
    const sight = new TriangleBvh(meshSubset(mesh, MESH_EYE))
    return sight.size > 0 ? sight : null
  })
  stageSightWorlds.set(name, pending)
  return pending
}

/**
 * 梯子。**箱と同じ json から読む。**
 *
 * 落ちても遊べる (登れないだけ) ので、読めなければ空で返す。
 */
const stageLadders = new Map<StageName, Promise<Ladder[]>>()

/**
 * 基地。**箱と同じ json から読む。**
 *
 * blend の `meta_*base*` の空を書き出しが写している。無ければ空で返し、
 * 呼ぶ側が domain/stage の表 (bases) へ落ちる。
 */
const stageBases = new Map<StageName, Promise<Partial<Record<Team, Spot>>>>()

export function loadStageBases(name: StageName): Promise<Partial<Record<Team, Spot>>> {
  const cached = stageBases.get(name)
  if (cached) return cached
  const pending = fetch(asset.model(`stage_${name}.json`))
    .then((res) => res.json() as Promise<{ bases?: Partial<Record<Team, Spot>> }>)
    .then((data) => data.bases ?? {})
    .catch((error) => {
      console.warn(`[Stage] stage_${name}.json が読めない (基地)`, error)
      return {}
    })
  stageBases.set(name, pending)
  return pending
}

/**
 * CAP の設置ポイント。**箱と同じ json から読む** (blend の meta_cap_base_blue / _red)。無いステージは空
 */
const stageCapGoals = new Map<StageName, Promise<Partial<Record<Team, Zone>>>>()

export function loadStageCapGoals(name: StageName): Promise<Partial<Record<Team, Zone>>> {
  const cached = stageCapGoals.get(name)
  if (cached) return cached
  const pending = fetch(asset.model(`stage_${name}.json`))
    .then((res) => res.json() as Promise<{ capGoals?: Partial<Record<Team, Zone>> }>)
    .then((data) => data.capGoals ?? {})
    .catch((error) => {
      console.warn(`[Stage] stage_${name}.json が読めない (設置ポイント)`, error)
      return {}
    })
  stageCapGoals.set(name, pending)
  return pending
}

/** 設置ポイントに立てる光の柱の高さ (m)。2F の床からでも、隣の建物の屋上からでも見える */
const CAP_PILLAR_HEIGHT = 6
const CAP_PILLAR_OPACITY = 0.05

/**
 * 柱の透け方。**下が濃く、上へ行くほど消える** (2026-10-27 本人「柱の上の方はグラデーションで消して」)。
 * alphaMap は緑の値を見る。v = 0 (足元) が白、v = 1 (てっぺん) が黒
 */
let capPillarFade: THREE.Texture | null = null
function pillarFade(): THREE.Texture {
  if (capPillarFade) return capPillarFade
  const canvas = document.createElement('canvas')
  canvas.width = 1
  canvas.height = 64
  const context = canvas.getContext('2d')!
  const gradient = context.createLinearGradient(0, 0, 0, 64)
  gradient.addColorStop(0, '#000')
  gradient.addColorStop(1, '#fff')
  context.fillStyle = gradient
  context.fillRect(0, 0, 1, 64)
  capPillarFade = new THREE.CanvasTexture(canvas)
  return capPillarFade
}
const CAP_FILL_OPACITY = 0.18

/**
 * CAP の設置ポイント。**見やすく** (2026-10-26 本人「設置ポイントは見やすくて敵の陣地からも近いところに」)。
 *
 * 基地の枠と同じ 4m 四方なので、枠だけだと見分けが付かない。枠に加えて床を薄く塗り、
 * 陣営の色の光の柱を立てる。柱は深さを書かない (中に立った人も透けて見える)
 */
export function buildCapGoals(goals: Partial<Record<Team, Zone>>): THREE.Object3D {
  const group = new THREE.Group()
  for (const [team, goal] of Object.entries(goals) as [Team, Zone][]) {
    const color = TEAM_COLOR[team]
    const flat = (opacity: number) =>
      new THREE.MeshBasicMaterial({ color, transparent: true, opacity, toneMapped: false, side: THREE.DoubleSide, depthWrite: false })
    const frame = new THREE.Mesh(frameGeometry(goal.halfX, BASE_LINE * 1.5), flat(0.8))
    frame.scale.z = goal.halfZ / goal.halfX
    frame.position.set(goal.x, goal.y + BASE_Y, goal.z)
    const fill = new THREE.Mesh(new THREE.PlaneGeometry(goal.halfX * 2, goal.halfZ * 2), flat(CAP_FILL_OPACITY))
    fill.rotation.x = -Math.PI / 2
    fill.position.set(goal.x, goal.y + BASE_Y * 0.5, goal.z)
    // **柱は外の面だけ。** 両面を描くと、中に立った人の画面が柱の内側で塗り潰される。
    // 蓋の無い 4 面の筒 (上下の面があるとグラデーションが蓋に乗る)。45° 回すと四角になる
    const pillarMaterial = flat(CAP_PILLAR_OPACITY)
    pillarMaterial.side = THREE.FrontSide
    pillarMaterial.alphaMap = pillarFade()
    const radius = Math.SQRT2
    const tube = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, CAP_PILLAR_HEIGHT, 4, 1, true), pillarMaterial)
    tube.rotation.y = Math.PI / 4
    tube.frustumCulled = false
    // 縦横の違う設置ポイントでも四角のまま伸ばす (回した物を直に伸ばすと菱形になる)
    const pillar = new THREE.Group()
    pillar.add(tube)
    pillar.scale.set(goal.halfX, 1, goal.halfZ)
    pillar.position.set(goal.x, goal.y + CAP_PILLAR_HEIGHT / 2, goal.z)
    for (const mesh of [frame, fill]) mesh.frustumCulled = false
    // どの色の設置ポイントか。後半に塗り替える (recolorHomes)
    for (const mesh of [frame, fill, tube]) mesh.userData.home = team
    group.add(frame, fill, pillar)
  }
  return group
}

/** stage.json の太陽 (Blender の Sun ランプから。tools/export_stage.py) */
export interface StageSun {
  /** 地面から光源へ向く単位ベクトル */
  dir: [number, number, number]
  /** linear の RGB */
  color: [number, number, number]
  /** Blender の Sun の強さ。BLENDER_SUN_REFERENCE でゲームの SUN_INTENSITY */
  strength: number
}

export function loadStageSun(name: StageName): Promise<StageSun | null> {
  return fetch(asset.model(`stage_${name}.json`))
    .then((res) => res.json() as Promise<{ sun?: StageSun }>)
    .then((data) => data.sun ?? null)
    .catch((error) => {
      console.warn(`[Stage] stage_${name}.json が読めない (太陽)`, error)
      return null
    })
}

/** stage.json の見た目の仕掛け (Blender の fx_ の Empty。tools/export_stage.py) */
export interface StageFx {
  /** 種類。'smoke' など (名前の 2 つ目の語) */
  kind: string
  name: string
  x: number
  y: number
  z: number
  /** Empty の拡大率。煙なら湧く範囲と玉の大きさ */
  size: number
  /** 向き (rad、Blender の Z 回り = three の Y 回り)。古い json には無い */
  yaw?: number
}

export function loadStageFx(name: StageName): Promise<StageFx[]> {
  return fetch(asset.model(`stage_${name}.json`))
    .then((res) => res.json() as Promise<{ fx?: StageFx[] }>)
    .then((data) => data.fx ?? [])
    .catch((error) => {
      console.warn(`[Stage] stage_${name}.json が読めない (仕掛け)`, error)
      return []
    })
}

/** 光源を引いておく距離 (m)。平行光なので向きだけが効き、遠いほど影の枠の near で切られない */
const SUN_DISTANCE = 150
/** Blender の Sun の強さがこの値のとき、ゲームは SUN_INTENSITY で照らす */
const BLENDER_SUN_REFERENCE = 3.0

/**
 * **光は Blender で決める。** stage.json の太陽を平行光に写す。向き・色・強さ。
 * 影の枠は向きに依るので、このあと fitShadowToStage を呼び直す
 */
export function applyStageSun(sun: THREE.DirectionalLight, data: StageSun): void {
  const dir = new THREE.Vector3(data.dir[0], data.dir[1], data.dir[2])
  if (dir.lengthSq() < 1e-6) return
  dir.normalize()
  sun.position.copy(sun.target.position).addScaledVector(dir, SUN_DISTANCE)
  skySun.value.copy(dir)
  sun.color.setRGB(data.color[0], data.color[1], data.color[2], THREE.LinearSRGBColorSpace)
  sun.intensity = tuned('sun', SUN_INTENSITY) * (data.strength / BLENDER_SUN_REFERENCE)
  // 夜は月明かり。色は見た目の表、強さは昼の何分の 1 か
  if (look.night) {
    sun.color.set(look.sunLight)
    sun.intensity *= look.night.sunScale
  }
  sun.shadow.needsUpdate = true
}

/**
 * 足元に日が当たっているかを答える物。**足元から太陽の向きへ線を引き、視線を止める面に当たれば日陰。**
 *
 * 人の足元の丸い影 (actor/blobShadow.ts) が、日の当たらない所で足さないのに使う。影の地図
 * (staticShadow) は描く側 (GPU) にしか無いので線で測る。視線の面 (EYE_BIT) はガラスを通すので、
 * 影を落とさないガラスと揃う。向きは**いま置いてある光から**取る (書き出しに太陽が無いステージがある)
 */
export function sunProbeOf(stage: Stage, sun: THREE.DirectionalLight): (x: number, y: number, z: number) => boolean {
  const dir = new THREE.Vector3()
  return (x, y, z) => {
    const sight = stage.sightWorld
    if (!sight) return true
    dir.copy(sun.position).sub(sun.target.position).normalize()
    return !sight.hit(x, y, z, x + dir.x * SUN_PROBE_REACH, y + dir.y * SUN_PROBE_REACH, z + dir.z * SUN_PROBE_REACH)
  }
}

/** 日なたかを測る線の長さ (m)。街の一番高い建物の影が届く分 */
const SUN_PROBE_REACH = 120

/**
 * **体の影が落ちる所。** 体から日の当たる向きの反対へ線を引いて、最初に当たった面
 * (壁でも地面でも) の点と向きを返す。無ければ null。
 *
 * 梯子・ぶら下がりの間は足元に床が無いので、足元の丸い影をここへ映す (actor/blobShadow.ts)。
 * 映さずに消していたら、TSNE で梯子の途中の人を影で見つける手がかりが無くなった (2026-10-22 本人)
 */
export function sunCastOf(stage: Stage, sun: THREE.DirectionalLight): (x: number, y: number, z: number) => ShadowLanding | null {
  const dir = new THREE.Vector3()
  const landing: ShadowLanding = { x: 0, y: 0, z: 0, nx: 0, ny: 1, nz: 0 }
  return (x, y, z) => {
    const sight = stage.sightWorld
    if (!sight) return null
    // 日が来る向きの反対 = 影が伸びる向き
    dir.copy(sun.target.position).sub(sun.position).normalize()
    const hit = sight.hit(x, y, z, x + dir.x * SHADOW_CAST_REACH, y + dir.y * SHADOW_CAST_REACH, z + dir.z * SHADOW_CAST_REACH)
    if (!hit) return null
    landing.x = x + dir.x * SHADOW_CAST_REACH * hit.t
    landing.y = y + dir.y * SHADOW_CAST_REACH * hit.t
    landing.z = z + dir.z * SHADOW_CAST_REACH * hit.t
    landing.nx = hit.nx
    landing.ny = hit.ny
    landing.nz = hit.nz
    return landing
  }
}

/** 影が落ちた所と、その面の向き (体の側を向く) */
export interface ShadowLanding {
  x: number
  y: number
  z: number
  nx: number
  ny: number
  nz: number
}

/** 体の影を探す線の長さ (m)。一番高い梯子 (屋上 20m) から地面へ斜めに落ちる分 */
const SHADOW_CAST_REACH = 40

export function loadStageLadders(name: StageName): Promise<Ladder[]> {
  const cached = stageLadders.get(name)
  if (cached) return cached
  const url = asset.model(`stage_${name}.json`)
  const pending = fetch(url)
    .then((res) => res.json() as Promise<{ ladders?: Ladder[] }>)
    .then((data) => data.ladders ?? [])
    .catch((error) => {
      console.warn(`[Stage] stage_${name}.json が読めない (梯子)`, error)
      return []
    })
  stageLadders.set(name, pending)
  return pending
}

export function loadStageBoxes(name: StageName): Promise<StageBox[]> {
  const cached = stageBoxes.get(name)
  if (cached) return cached
  const url = asset.model(`stage_${name}.json`)
  const pending = fetch(url)
    .then((res) => res.json() as Promise<{ boxes: StageBox[] }>)
    .then((data) => data.boxes)
    .catch((error) => {
      // 読めなくても遊べる。坂が壁に戻り、手榴弾は地面だけで跳ねる
      console.warn(`[Stage] stage_${name}.json が読めない`, error)
      return []
    })
  stageBoxes.set(name, pending)
  return pending
}

/**
 * 上面の傾きを書き出しの結果から重ねる。
 *
 * glb から測れるのは箱の外形だけで、上面がどちらへ傾いているかは頂点を
 * 見ないと分からない。Blender 側は頂点を持っているので、そちらで測って
 * stage.json に書いてある。ここでは名前で突き合わせるだけ。
 *
 * 読めなくても平らな箱として成立する。坂が壁に戻るだけで、遊べなくはならない。
 */
async function applySlopes(name: StageName, obstacles: Obstacle[]): Promise<void> {
  const boxes = await loadStageBoxes(name)
  if (boxes.length === 0) return

  /*
   * **名前を three の流儀へ揃えてから引く。**
   *
   * GLTFLoader は節点の名前から `. : / [ ]` を取り除く (PropertyBinding の
   * sanitizeNodeName)。書き出した json は Blender の名前をそのまま持っている
   * ので、`Stair_0.001` と `Stair_0001` で照合が外れる。
   *
   * **坂が付かないと 2m の壁になる。** 筏の階段が登れなかったのはこれで、
   * 枝番の付いた物 (Blender が複製に付ける .001 …) が全部外れていた。
   * 同じ関数を通せば、three が流儀を変えても一緒に動く。
   */
  const byName = new Map(boxes.map((b) => [THREE.PropertyBinding.sanitizeNodeName(b.name), b]))
  let slopes = 0
  for (const obstacle of obstacles) {
    if (!obstacle.name) continue
    const top = byName.get(obstacle.name)?.top
    if (!top || (top.dx === 0 && top.dz === 0)) continue
    obstacle.slopeX = top.dx
    obstacle.slopeZ = top.dz
    obstacle.baseTop = top.h
    slopes++
  }
  if (slopes > 0) console.warn(`[Stage] 坂 ${slopes} 個を反映した`)
}

/**
 * 地面にテクスチャを貼る。
 *
 * 1 枚を敷き詰めるのではなく GROUND_TILE_SIZE ごとに繰り返す。120m を 1 枚で
 * 覆うと 1 ピクセルが 6cm になり、足元がただの灰色になる。
 *
 * 読み込みに失敗しても単色のまま成立するので、握り潰してよい。
 */
async function applyGroundTexture(material: THREE.MeshStandardMaterial, geometry: THREE.BufferGeometry): Promise<void> {
  const repeat = GROUND_SIZE / GROUND_TILE_SIZE
  // 繰り返しは UV に持たせる。テクスチャの repeat に置くと、同じ絵を貼るコンクリートの箱と
  // 共有できず、GPU に 2 枚ずつ載る (util/texshare.ts の loadSharedTexture)
  const uv = geometry.getAttribute('uv')
  for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * repeat, uv.getY(i) * repeat)
  uv.needsUpdate = true
  const load = (file: string, srgb: boolean) => loadSharedTexture(asset.texture(file), srgb, GROUND_ANISOTROPY)

  try {
    const [diffuse, normal, roughness] = await Promise.all([
      load('ground_diff.jpg', true),
      load('ground_nor.jpg', false),
      load('ground_rough.jpg', false),
    ])
    material.map = diffuse
    material.normalMap = normal
    material.roughnessMap = roughness
    // テクスチャの色をそのまま出す。掛け算の相手が濃いと全体が沈む。
    material.color.setHex(0xffffff)
    material.needsUpdate = true
  } catch (error) {
    console.error('[Stage] 地面テクスチャの読み込みに失敗', error)
  }
}

/**
 * オブジェクト名の規約。
 *
 * 何を止めるかは名前に書く (src/domain/stage/flags.ts)。描画と判定を別のメッシュに
 * 分けるのも、金網のように「人は止めるが弾は通す」物を作るのも、同じ仕組みで表せる。
 */

/**
 * 名前の先頭に付ける材質のタグ。
 *
 * 見た目と足音の両方をここから決める。1 か所で宣言することで、
 * 「金属に見えるのにコンクリートの足音」が構造的に起きない。
 *
 * タグは組み合わせられる (col_metal_wall など)。Blender は複製すると名前の
 * 末尾に .001 を足すので、先頭に置くほうが壊れにくい。
 */
/** 材質ごとのテクスチャ。ファイル名の頭だけが違う */
const SURFACE_TEXTURES: Record<Surface, string> = {
  metal: 'rust',
  concrete: 'ground',
  wood: 'wood',
  // 砂は Blender で貼る (本人が glb に絵を持ち込む)。コードからは貼らない。
  // 絵を持たない sand_ が来たらブロックアウトの色のまま出る
  sand: '',
  // ガラスは絵を貼らない。**透けることそのものが見た目**なので、模様を乗せると
  // 向こうが読めなくなる。materialFor が手前で分岐して、ここには来ない
  glass: '',
  // 布はシートの裏の見えない板にだけ付ける (描かない)。シートの絵は Blender の物
  cloth: '',
}

/**
 * 材質ごとのテクスチャ 1 枚が覆う実寸 (m)。
 *
 * 木は板の幅が見えるので、細かく繰り返さないと巨大な一枚板に見える。
 * コンクリートや錆びた金属は模様に決まった大きさが無いので粗くてよい。
 */
const SURFACE_TILE: Record<Surface, number> = {
  metal: 2.5,
  concrete: 2.5,
  wood: 1.2,
  sand: 2.5,
  // 貼らないので効かないが、Record を埋めるために置く
  glass: 2.5,
  cloth: 2.5,
}

/**
 * ガラス。**透けて、日の光を通す。**
 *
 * --- 影を落とさない ---
 * castShadow を切ることで、太陽 (DirectionalLight) の影の描画から外れる。
 * ガラス屋根の下が屋外と同じ明るさになる — 透明に描くだけだと**姿は透けるのに
 * 足元は真っ暗**という、一番おかしな見え方になる。
 *
 * --- 両面を描く ---
 * 天井は下から見上げる。片面だけだと、中に居る人には何も見えない。
 *
 * --- 深度を書かない ---
 * ドームは手前の面と奥の面が重なる。書き込むと手前が奥を消して、
 * 継ぎ目が黒い線として出る。
 */
/**
 * **汚れの掛け算の絵を、色へ掛ける材質** (名前が `_dirtmul` の材質)。
 *
 * 焼いた絵 1 枚を建物に引き伸ばすと、絵の大きさの上限で縮めた時に荒くなった (building15、2026-11-21 本人
 * 「結構画質荒いな」)。細かい模様は繰り返しの絵 (map、1 本目の UV) のまま出し、汚れ・雨だれ・弾痕・煤は
 * 「素の色の何倍か」の絵 (焼いた展開図の UV) にして上から掛ける。glTF に 2 枚目の色の絵の欄が無いので、
 * 書き出し (tools/export_stage.py の route_dirt_multiply) が発光の絵の欄で運んでいる。値は 0〜2 倍を 0〜1 に
 * 入れてあるので 2 倍に戻す。発光としては使わない (黒にする)
 */
const dirtMaterials = new Map<string, MeshStandardNodeMaterial>()
/**
 * 繰り返しの漆喰の 1 枚の大きさ (m)。ほかの建物の漆喰 (plaster_alley) と同じ (書き出しの立方投影の texel 4.0)。
 *
 * **繰り返しの UV は glb に入れない。** UV を 2 本入れると、gltfpack が UV を詰めた時の戻し方を材質に 1 組しか書かず、
 * 焼いた展開図の絵が繰り返しの大きさで壁に何十回も並んだ (2026-11-21)。glb には焼いた展開図の UV だけを入れ、
 * 漆喰はここで壁の位置から貼る (projectWorldUv と同じ貼り方、2 本目の UV へ)。
 *
 * 材質には**貼り直しの印 (texel) を付けない。** 漆喰の材質を写して作ると印まで写り、書き出しが焼いた展開図の UV を
 * 立方投影で貼り直して、汚れの絵が壁に何十回も並んだ (2026-11-21)
 */
const DIRT_TILE = 4.0
/**
 * 材質の名前に `_tile<m>` があればその大きさ (例 `concrete_b24_tile8_dirtmul` = 8m)。無ければ DIRT_TILE。
 * 建物ごとに元の絵の模様の大きさが違うので、名前で持たせる (building24 の漆喰は 1 枚 4〜28m に引き伸ばされていた)
 */
function dirtTileOf(name: string): number {
  const m = /_tile(\d+(?:\.\d+)?)/.exec(name)
  return m ? Number(m[1]) : DIRT_TILE
}
function tiled(texture: THREE.Texture | null): THREE.Texture | null {
  if (!texture) return null
  const copy = texture.clone()
  copy.channel = 1
  copy.offset.set(0, 0)
  copy.repeat.set(1, 1)
  copy.rotation = 0
  copy.wrapS = copy.wrapT = THREE.RepeatWrapping
  copy.needsUpdate = true
  return copy
}
function projectDirtTileUv(mesh: THREE.Mesh, tile: number): void {
  let geometry = mesh.geometry
  if (PROJECTED_GEOMETRIES.has(geometry)) {
    geometry = geometry.clone()
    mesh.geometry = geometry
  }
  PROJECTED_GEOMETRIES.add(geometry)
  const position = geometry.getAttribute('position')
  const normal = geometry.getAttribute('normal')
  if (!position || !normal) return
  mesh.updateWorldMatrix(true, false)
  const uv = new Float32Array(position.count * 2)
  const point = new THREE.Vector3()
  for (let i = 0; i < position.count; i++) {
    point.fromBufferAttribute(position, i).applyMatrix4(mesh.matrixWorld)
    const nx = Math.abs(normal.getX(i))
    const ny = Math.abs(normal.getY(i))
    const nz = Math.abs(normal.getZ(i))
    const [u, v] = ny >= nx && ny >= nz ? [point.x, point.z] : nx >= nz ? [point.z, point.y] : [point.x, point.y]
    uv[i * 2] = u / tile
    uv[i * 2 + 1] = v / tile
  }
  geometry.setAttribute('uv1', new THREE.BufferAttribute(uv, 2))
}
function dirtMultiplied(original: THREE.MeshStandardMaterial): MeshStandardNodeMaterial {
  const cached = dirtMaterials.get(original.uuid)
  if (cached) return cached
  const material = new MeshStandardNodeMaterial()
  material.name = original.name
  // 漆喰の絵と凹凸は、壁の位置から貼った 2 本目の UV (projectDirtTileUv) で引く
  material.map = tiled(original.map)
  material.color.copy(original.color)
  material.vertexColors = original.vertexColors
  material.roughness = original.roughness
  material.metalness = original.metalness
  material.normalMap = tiled(original.normalMap)
  material.normalScale.copy(original.normalScale)
  // 粗さ・金属の絵も漆喰と同じ繰り返しで引く (building24 の漆喰は粗さの絵を持つ)
  material.roughnessMap = tiled(original.roughnessMap)
  material.metalnessMap = original.metalnessMap === original.roughnessMap ? material.roughnessMap : tiled(original.metalnessMap)
  material.side = original.side
  // 掛け算の絵は自分の UV (channel) で引く
  material.colorNode = materialColor.mul(texture(original.emissiveMap!).rgb.mul(2))
  material.emissive.setRGB(0, 0, 0)
  dirtMaterials.set(original.uuid, material)
  return material
}

function createGlassMaterial(): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({
    color: 0xc8dce6,
    transparent: true,
    /*
     * **少し曇らせる。**
     *
     * 透明度を上げ切ると、そこに面が在ることが分からなくなって「屋根が無い」
     * のと見分けが付かない。ガラスらしさは**向こうが見えること**ではなく
     * **見えるのに隔てられていること**なので、薄く白を乗せて面を残す。
     */
    opacity: 0.28,
    /*
     * 粗さで曇りを出す。0 に近いと鏡のように空を映して、**金属と区別が
     * 付かなくなる**。すりガラスほど散らすと向こうが読めないので、その間。
     */
    roughness: 0.35,
    metalness: 0,
    side: THREE.DoubleSide,
    depthWrite: false,
  })
}

/**
 * ステージを組む。
 *
 * `stage.glb` があればそれを使い、無ければコード側のブロックアウトで動く。
 * glb の読み込みは非同期なので、先にブロックアウトを出しておいて、
 * 届いた時点で差し替える。Game 側は Stage の配列を都度読むので入れ替えが効く。
 */
// 霧の始まりと終わり (m) は場の見え方 (LOOKS) が持つ。
// 近すぎると中距離の遮蔽物まで白んで、索敵の判断材料が減る

export function buildStage(scene: THREE.Scene, name: StageName): Stage {
  // 場の見え方を先に決める。空・霧・光 (buildLights は後から呼ばれる) がこれを読む
  look = lookFor(name)
  ambientScale = STAGE_AMBIENT[name] ?? 1
  setSkyFloor(name)
  scene.add(buildSky())
  // フォグは空の地平線側と同じ色にする。違うと遠景が地平線で不自然に切れる。
  // 開始距離を遠くしてあるのは、近すぎると中距離の遮蔽物まで白んで索敵の判断材料が減るため。
  scene.fog = new THREE.Fog(new THREE.Color(look.horizon), look.fogNear, look.fogFar)
  /*
   * 濃さを**カメラからの本当の距離**で測り直す。
   *
   * three の既定は視線方向の深さ (positionView.z) で数える。画面の端に映る
   * 物は斜めに遠いので、**同じ深さでも本当の距離は長い** — なのに霧が薄い。
   *
   * 索敵に直に効いた。**画面の端に相手の陣地が映るように向くと、霧が晴れて
   * 遠くの様子が読める。** 正面に捉えると白む。向きを変えるだけで見える物が
   * 変わるので、覗き方の技になってしまっていた。
   *
   * 長さ (positionView.length) で数えれば、画面のどこに映っていても
   * 同じ距離なら同じ濃さになる。
   */
  scene.fogNode = fog(
    color(look.horizon),
    smoothstep(float(look.fogNear), float(look.fogFar), positionView.length()),
  )

  const collidables: THREE.Object3D[] = []
  const cameraBlockers: THREE.Object3D[] = []
  const obstacles: Obstacle[] = []

  const groundMaterial = new THREE.MeshStandardMaterial({
    color: 0x424b57,
    roughness: 0.95,
    metalness: 0,
    // 地面にも空の見え方を掛ける (下の bakeGroundSky)。建物の中は暗くなる
    vertexColors: true,
  })
  const ground = new THREE.Mesh(
    // **細かく割る。** 明暗は頂点で持つので、1 枚の四角では中が塗れない
    new THREE.PlaneGeometry(GROUND_SIZE, GROUND_SIZE, GROUND_CELLS, GROUND_CELLS),
    groundMaterial,
  )
  ground.rotation.x = -Math.PI / 2
  ground.receiveShadow = true
  scene.add(ground)
  collidables.push(ground)
  // テクスチャは非同期。届くまでは単色のまま出しておく。
  void applyGroundTexture(groundMaterial, ground.geometry)
  // 明暗は箱が届いてから。**歩く床がここ**なので、ここが平らだと効果が出ない
  void bakeGroundSky(name, ground.geometry)

  /*
   * 水面。**敷くステージだけ** (domain/stage の water)。
   *
   * どこに水があるかはサーバーも知っている — 投げた物が沈むので、片方だけが
   * 知っていると落ち先が食い違う。ここは同じ宣言を読んで**描くだけ**。
   */
  const water = waterOf(name)
  if (water) {
    /*
     * 描く広さは water.half ではなく空の球まで。**水平線が四角く切れない。**
     *
     * 溺れる範囲 (domain の water.half) はそのまま。ここは見た目だけで、
     * 霧の向こう (look.fogFar) は空の裾と同じ色に沈むので、板を伸ばしても
     * 描く物は増えない。板は 1 枚、映り込みは大きさに依らず 1 回。
     */
    const surface = buildWater(SKY_RADIUS)
    surface.position.y = water.y
    scene.add(surface)
  }

  // stage.glb が届いたら丸ごと外せるよう 1 つにまとめておく
  const blockout = new THREE.Group()
  scene.add(blockout)

  const blockMaterial = createBlockoutMaterial()

  for (const [x, z, w, h, d] of BLOCKS) {
    const block = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), blockMaterial)
    block.position.set(x, h / 2, z)
    castStaticShadow(block)
    block.receiveShadow = true
    blockout.add(block)
    collidables.push(block)

    obstacles.push({
      minX: x - w / 2,
      maxX: x + w / 2,
      minZ: z - d / 2,
      maxZ: z + d / 2,
      top: h,
      slopeX: 0,
      slopeZ: 0,
      baseTop: h,
      // コード側のブロックアウトは地面に置く箱しかない
      bottom: 0,
      surface: DEFAULT_SURFACE,
    })
  }

  /*
   * 差し替えは**この 3 つの中身を入れ替える**だけ (配列はそのまま使い回す)。
   * 待てるように、その約束をそのまま ready として返す。
   */
  const parts = { collidables, cameraBlockers, obstacles }
  /*
   * 投げた物がぶつかる形。**いま描いている物から組む。**
   *
   * ブロックアウトの間はその形、glb が届いたらそちらで組み直す。差し替えは
   * replaceWithModel の中。
   */
  const thrownWorld = new MeshWorld()
  thrownWorld.rebuild(collidables)

  /*
   * 人が止まる面。**届くまでは箱で歩く。**
   *
   * glb と同じで後から差し替わる。届かないステージ (三角をまだ出していない)
   * はずっと null で、箱のまま遊べる。
   */
  const moving: { world: MeshMoveWorld | null; sight: TriangleBvh | null; camera: TriangleBvh | null; sky: SkyTable | null } = {
    world: null,
    sight: null,
    camera: null,
    sky: null,
  }
  const meshReady = Promise.all([
    loadStageMoveWorld(name).then((world) => {
      moving.world = world
    }),
    loadStageSightWorld(name).then((sight) => {
      moving.sight = sight
    }),
    loadStageCameraWorld(name).then((camera) => {
      moving.camera = camera
    }),
    loadSkyTable(name).then((table) => {
      moving.sky = table
    }),
  ])

  const arena = { half: ARENA_HALF_SIZE }

  return {
    ...parts,
    thrownWorld,
    water,
    get moveWorld() {
      return moving.world
    },
    get sightWorld() {
      return moving.sight
    },
    get skyTable() {
      return moving.sky
    },
    get cameraWorld() {
      return moving.camera
    },
    get arenaHalf() {
      return arena.half
    },
    ready: Promise.all([
      replaceWithModel(scene, name, parts, blockout, thrownWorld).then((replaced) => {
        if (replaced) arena.half = arenaHalfOf(parts.obstacles.map(boxOf))
      }),
      meshReady,
    ]).then(() => undefined),
  }
}

/**
 * 当たりの形を透けて描く (?col=)。DIAG の注を見よ。
 *
 * 面は**三角をそのまま**張る (人が止まる BVH と同じ positions)。箱は stage.json の
 * solid をそのまま。どちらも深さは書かず、描いている物の上に重ねる。
 */
/** ?col= が何かしら付いているか (自分のカプセルも描く) */
export function colliderOverlayOn(): boolean {
  return DIAG.colMesh || DIAG.colBox
}

export function addColliderOverlay(scene: THREE.Scene, name: StageName): void {
  if (DIAG.colMesh) {
    void loadStageMesh(name).then((mesh) => {
      if (!mesh) return
      const { positions } = meshSubset(mesh, MESH_PLAYER)
      const geometry = new THREE.BufferGeometry()
      geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3))
      geometry.computeVertexNormals()
      const fill = new THREE.Mesh(
        geometry,
        new THREE.MeshBasicMaterial({ color: 0x40c8ff, transparent: true, opacity: 0.12, depthWrite: false, side: THREE.DoubleSide, toneMapped: false }),
      )
      const edge = new THREE.Mesh(
        geometry,
        new THREE.MeshBasicMaterial({ color: 0x9fe6ff, wireframe: true, transparent: true, opacity: 0.25, depthWrite: false, toneMapped: false }),
      )
      fill.renderOrder = 20
      edge.renderOrder = 21
      fill.frustumCulled = false
      edge.frustumCulled = false
      scene.add(fill, edge)
      console.warn(`[Stage] 当たりの面を重ねた: 三角 ${positions.length / 9} 枚 (?col)`)
    })
  }
  if (DIAG.colBox) {
    void loadStageBoxes(name).then((boxes) => {
      const solid = solidBlockers(boxes)
      const material = new THREE.MeshBasicMaterial({ color: 0xffa040, transparent: true, opacity: 0.07, depthWrite: false, side: THREE.DoubleSide, toneMapped: false })
      const line = new THREE.LineBasicMaterial({ color: 0xffc080, transparent: true, opacity: 0.6, toneMapped: false })
      const group = new THREE.Group()
      for (const box of solid) {
        const w = box.max[0] - box.min[0]
        const h = box.max[1] - box.min[1]
        const d = box.max[2] - box.min[2]
        if (w > 150 || d > 150) continue // 地面の箱は全部を覆うだけなので描かない
        const geometry = new THREE.BoxGeometry(w, h, d)
        const mesh = new THREE.Mesh(geometry, material)
        mesh.position.set((box.min[0] + box.max[0]) / 2, (box.min[1] + box.max[1]) / 2, (box.min[2] + box.max[2]) / 2)
        mesh.renderOrder = 22
        const edges = new THREE.LineSegments(new THREE.EdgesGeometry(geometry), line)
        edges.position.copy(mesh.position)
        edges.renderOrder = 23
        group.add(mesh, edges)
      }
      scene.add(group)
      console.warn(`[Stage] 審判の箱を重ねた: ${group.children.length / 2} 個 (?col=box)`)
    })
  }
}

/**
 * glb のメッシュから当たり判定を起こしてステージを差し替える。
 *
 * 箱を軸に平行に置いている限り、各メッシュのワールド AABB がそのまま
 * Obstacle になる。Y 軸回りに回すと AABB が外接箱になって実際より大きくなるので、
 * ブロックアウトの間は回転させない運用にする。
 */
async function replaceWithModel(
  scene: THREE.Scene,
  /** どのステージを読むか。**メッシュの name と紛れるので別名にしてある** */
  stageName: StageName,
  stage: StageParts,
  blockout: THREE.Group,
  /** 投げた物の世界。**形が入れ替わったら組み直す** */
  thrownWorld: MeshWorld,
): Promise<boolean> {
  let gltf
  try {
    gltf = await loadStage(stageName)
  } catch {
    // stage.glb が無いのは異常ではない。コード側のブロックアウトで動く。
    return false
  }

  const model = gltf.scene
  model.updateMatrixWorld(true)

  const collidables: THREE.Object3D[] = []
  const cameraBlockers: THREE.Object3D[] = []
  // 弾は通すが投げた物は止める物 (金網、名前に blockthrow)。投げた物の世界にだけ足す
  const throwStoppers: THREE.Object3D[] = []
  const obstacles: Obstacle[] = []
  const bounds = new THREE.Box3()
  // 材質ごとに 1 つずつ共有する。同じ材質の箱がいくつあっても増えない
  // (UV を頂点側で作り直すので、大きさが違っても 1 つで足りる)
  const materials = new Map<Surface, THREE.MeshStandardMaterial>()
  // 絵を貼り終わるのを待つため (空の見え方の表で描く時は、材質を写す前に絵が要る)
  const textured: Promise<void>[] = []
  const materialFor = (surface: Surface) => {
    let material = materials.get(surface)
    if (!material) {
      // ガラスだけは絵を読まない。透けることが見た目なので貼る物が無い
      material = surface === 'glass' ? createGlassMaterial() : createBlockoutMaterial()
      if (surface !== 'glass') textured.push(applyStructureTexture(material, surface).catch(() => {}))
      materials.set(surface, material)
    }
    return material
  }

  model.traverse((obj) => {
    if (!isMesh(obj)) return
    /*
     * **札は親の名前からも読む。**
     *
     * 材質が 2 つある物 (浮き輪の赤白) は glTF で 2 つの primitive になり、
     * three は「物の名前の Group」の下に「形の名前の Mesh」を 2 つ作る。
     * Mesh の名前は Blender の**形** (Torus) で、札を付けた**物**の名前
     * (Torus_notexture.001) は親にしか無い。Mesh だけ見ると札が消える —
     * notexture を付けたのに錆びたままだったのはこれ。
     */
    let name = obj.name
    for (let up = obj.parent; up && up !== model; up = up.parent) name = `${up.name}/${name}`

    // テクスチャを持たないメッシュはブロックアウトとみなしてマテリアルを差し替える。
    // glTF の既定マテリアル (metalness = 1) のままだと陰の面が真っ黒になる。
    // アートが入ったメッシュはテクスチャを持つので、そちらはそのまま残る。
    //
    // **`notexture` を付けた物は色をそのまま出す。** 絵を貼らずに Blender で
    // 色だけ塗った物 (浮き輪の赤白) は、この規則だと錆に塗り潰される。
    // 塗った色を残したい物は名前で断る (domain/stage/flags.ts の札の表)。
    const current = Array.isArray(obj.material) ? obj.material[0] : obj.material
    if (!(current as THREE.MeshStandardMaterial)?.map && !name.includes('notexture')) {
      const replaced = Array.isArray(obj.material) ? obj.material : [obj.material]
      const surface = surfaceOf(name)
      obj.material = materialFor(surface)
      for (const material of new Set(replaced)) material.dispose()
      // ガラスは絵を貼らないので UV を作り直す意味が無い
      if (surface !== 'glass') projectWorldUv(obj, SURFACE_TILE[surface])
    }

    // 汚れの掛け算の絵を持つ材質 (名前が _dirtmul) は、発光の絵を色への掛け算に読み替える (dirtMultiplied)
    if ((current as THREE.Material | undefined)?.name?.endsWith('_dirtmul') && (current as THREE.MeshStandardMaterial).emissiveMap) {
      obj.material = dirtMultiplied(current as THREE.MeshStandardMaterial)
      projectDirtTileUv(obj, dirtTileOf((current as THREE.Material).name))
    }

    // 草むら (名前に grass_) は近くを人が通ると揺れる材質に替える (world/grass.ts)
    if (name.includes('grass_') && (current as THREE.MeshStandardMaterial)?.map) {
      obj.material = swayingGrassMaterial(current as THREE.MeshStandardMaterial)
    }

    const flags = flagsOf(name)

    if (flags.draw) {
      /*
       * **ガラスは日の光を通す。**
       *
       * castShadow を切ると影の描画から外れるので、ガラス屋根の下が屋外と
       * 同じ明るさになる。透明に描くだけだと**姿は透けるのに足元は真っ暗**、
       * という一番おかしな見え方になる。
       *
       * 受ける側も切る。透ける面に他の物の影が落ちると、宙に影だけが浮く。
       */
      const glass = surfaceOf(name) === 'glass'
      /*
       * **透けて描く物 (壁の汚れのデカール) は影を落とさない。**
       *
       * 影の描画は絵の透明を見ないので、壁から 2cm 浮かせた汚れの板が板ごと
       * 影の地図に書かれる。板は自分の深さと比べて自分に影を落とし (自己遮蔽)、
       * その縞が体の揺れでカメラがわずかに動くたびにチカチカ走った。
       * 落とさなければ影の地図には壁しか無く、板は壁の影を受けるだけになる。
       */
      const material = Array.isArray(obj.material) ? obj.material[0] : obj.material
      const blended = (material as THREE.Material | undefined)?.transparent === true
      obj.castShadow = !glass && !blended
      // 街の影の地図に焼く (world/liveShadow.ts の層)
      if (obj.castShadow) obj.layers.enable(STATIC_SHADOW_LAYER)
      obj.receiveShadow = !glass
      /*
       * 壁に貼った板の深さは素のまま比べる。polygonOffset で手前へ寄せていたが、
       * WebGPU (深さを逆向きに持つ) では寄せる向きが裏返って板が壁と食い合い、
       * 遠くから見ると建物 9 の雨だれがモザイクのように割れた。板は壁から 2cm
       * 浮かせてあり、位置は float のまま (gltfpack -vpf) なので、それで足りる
       */
    } else {
      obj.visible = false
    }
    // 切り分け用: ?decal=0 で壁の汚れの板を隠す
    if (!DIAG.decal && name.includes('decal')) obj.visible = false
    /*
     * **汚れの板は深さの比べ合いで壁に勝たせる。** 板は壁から 3mm〜1.5cm しか浮いて
     * いないので、角度と距離によっては壁と深さが並んでブロック状に食い合った
     * (2026-10-06 建物 3 の入り口の柱。深さを逆向きにしても残った)。位置はそのままで、
     * 比べる時だけ手前へ寄せる。向きは深さの持ち方で裏返る (util/depth.ts)
     */
    if (name.includes('decal')) {
      for (const material of Array.isArray(obj.material) ? obj.material : [obj.material]) {
        material.polygonOffset = true
        material.polygonOffsetFactor = 4 * TOWARD_CAMERA
        material.polygonOffsetUnits = 4 * TOWARD_CAMERA
      }
    }

    /*
     * **壊れた形は止める側に入れない。**
     *
     * 梯子の落下防止の輪が、真上へ 3km 伸びた形で書き出されていた。見た目は
     * 細い突起なので気づきにくいが、**梯子を登っている間ずっとカメラを遮り**、
     * 弾も視線もそこで消える。直すのは元の形だが、黙って取り込むと次に同じ
     * ことが起きても気づけない (sim/space/vision.ts の sane と同じ判断)。
     */
    bounds.setFromObject(obj)
    if (bounds.max.y - bounds.min.y > SANE_HEIGHT) {
      console.warn(
        `[地形] ${name} は高さ ${(bounds.max.y - bounds.min.y).toFixed(0)}m。` +
          '書き出しの事故として判定から外す',
      )
      return
    }

    // 止める対象ごとに別の一覧へ。1 つのタグで全部を決めない
    if (flags.bullet) collidables.push(obj)
    else if (flags.thrown) throwStoppers.push(obj)
    if (flags.camera) cameraBlockers.push(obj)
    if (!flags.player) return
    bounds.setFromObject(obj)
    // 上面の傾きは頂点を見ないと分からないので、書き出しが測った値を後から重ねる。
    // ここでは平らな箱として置いておく
    obstacles.push({
      minX: bounds.min.x,
      maxX: bounds.max.x,
      minZ: bounds.min.z,
      maxZ: bounds.max.z,
      top: bounds.max.y,
      slopeX: 0,
      slopeZ: 0,
      baseTop: bounds.max.y,
      // **浮いている物はここで初めて浮く。** 以前は下面を捨てて地面からの柱に
      // していたので、橋を架けても下が塞がっていた
      bottom: bounds.min.y,
      surface: surfaceOf(name),
      name,
    })
  })

  await applySlopes(stageName, obstacles)

  /*
   * 投げた物の世界を組み直す。**ここでしか形は入れ替わらない。**
   *
   * 57000 枚で 100ms 前後。地形が差し替わる瞬間なので、そこに乗せてよい。
   */
  thrownWorld.rebuild([...collidables, ...throwStoppers])

  let meshCount = 0
  model.traverse((obj) => {
    if (isMesh(obj)) meshCount++
  })
  if (meshCount === 0) {
    console.warn('[Stage] stage.glb にメッシュが無い。ブロックアウトのまま続行する')
    return false
  }

  // 空の見え方の表があるステージは、面ごとに表を引く材質に替える (world/skyGrid.ts)。まとめて描く前に
  // 写した材質には後から貼る絵が届かないので、貼り終わってから写す
  const sky = await loadSkyTable(stageName)
  if (sky) {
    await Promise.all(textured)
    applySkyGrid(model, sky)
  }

  // 土嚢・木箱は同じ形をまとめて 1 回で描く。元の物は判定のために見えないまま残す
  instanceRepeats(model, (mesh) => {
    let name = mesh.name
    for (let up = mesh.parent; up && up !== model; up = up.parent) name = `${up.name}/${name}`
    return name
  })

  // 描画だけのモデル (vis_ ばかりの環境など) でも表示はする。
  // 判定が 0 個でも「読めていない」わけではない。
  scene.add(model)

  // 地面は残したまま、コード側の箱を差し替える
  const groundCollidables = stage.collidables.filter((obj) => !isBlockoutChild(obj, blockout))
  stage.collidables.length = 0
  stage.collidables.push(...groundCollidables, ...collidables)
  const groundCamera = stage.cameraBlockers.filter((obj) => !isBlockoutChild(obj, blockout))
  stage.cameraBlockers.length = 0
  stage.cameraBlockers.push(...groundCamera, ...cameraBlockers)
  stage.obstacles.length = 0
  stage.obstacles.push(...obstacles)
  disposeGroup(blockout)

  console.warn(
    `[Stage] stage.glb を読み込み: メッシュ ${meshCount} 個 / 判定 ${collidables.length} 個` +
      (collidables.length === 0 ? ' (描画のみ。col_ の箱を置くまで素通りする)' : ''),
  )
  return true
}

/** 場外の式 (arenaHalfOf) は審判の箱を取る。手元の箱を同じ形に写す */
function boxOf(obstacle: Obstacle): StageBox {
  return {
    name: obstacle.name ?? '',
    min: [obstacle.minX, obstacle.bottom, obstacle.minZ],
    max: [obstacle.maxX, obstacle.top, obstacle.maxZ],
  }
}

function isBlockoutChild(obj: THREE.Object3D, blockout: THREE.Group): boolean {
  for (let node: THREE.Object3D | null = obj; node; node = node.parent) {
    if (node === blockout) return true
  }
  return false
}

function disposeGroup(group: THREE.Group): void {
  group.traverse((obj) => {
    if (!isMesh(obj)) return
    obj.geometry.dispose()
    const material = obj.material
    if (Array.isArray(material)) material.forEach((m) => m.dispose())
    else material.dispose()
  })
  group.removeFromParent()
}

/**
 * 影を落とす範囲の半径 (m)。**光から見た平面での半径。**
 *
 * --- 45 では足りていなかった ---
 * 「壁が ±40m だから ±45 で全域が入る」と書いてあったが、**それは世界の座標
 * での話**。影は光から見た平面へ焼くので、斜めから見たぶん広がる。実測すると
 * 横に 56.6m、縦に 64.7m 要る (壁が 32m あるので、その影が長く伸びる)。
 *
 * 訓練場で「端の影が途中で切れる」として出た。モールも同じだったが、
 * 建物で埋まっているぶん目立たなかった。
 *
 * 実測は tools ではなく、書き出した stage_*.json の箱を光の座標へ移して測る。
 * ステージを描き替えたら測り直す。
 */
const SHADOW_RADIUS = 65

/** 調整用に控えておく天空光。日陰の明るさを実機で決めるため */
let ambient: THREE.HemisphereLight | null = null

/** 日陰の明るさを変える (調整用)。確定したら AMBIENT_INTENSITY へ焼き込む */
export function setAmbientIntensity(intensity: number): void {
  if (ambient) ambient.intensity = intensity
}

export function buildLights(scene: THREE.Scene): THREE.DirectionalLight {
  // 全方向から一様に当たる AmbientLight ではなく、空と地面で色を分けた HemisphereLight。
  // 上面と下面に差が出るので、同じ明るさでも立体が潰れず遮蔽物の形が読める。
  //
  // これが日陰の明るさそのものになる。日陰は「光が無い場所」ではなく
  // 「直射が無く、空全体からの光だけが届く場所」なので、暗くはあっても黒くはならない。
  // 空の色と揃えてあるのは、青空の下の日陰が青みを帯びるのと同じ理屈。
  const sky = new THREE.HemisphereLight(look.night?.ambientSky ?? look.horizon, look.ground, tuned('ambient', AMBIENT_INTENSITY * ambientScale) * (look.night?.ambientScale ?? 1))
  scene.add(sky)
  /*
   * **映り込みの環境。** 空の色の縦グラデーションを 1 枚、環境マップとして置く。
   *
   * 無いと、粗さの低い材質 (窓ガラス・黒い鉄・車の塗装) が何も映さず、ただの
   * 暗い板になる。空の球 (buildSky) は描くための物で、材質はそれを映さない。
   * 強さは低め — 拡散の側は上の半球光が担っていて、ここは映り込みのため
   */
  scene.environment = buildEnvironmentMap()
  scene.environmentIntensity = ENVIRONMENT_INTENSITY
  ambient = sky

  const sun = new THREE.DirectionalLight(look.sunLight, tuned('sun', SUN_INTENSITY))
  // 闘技場の真ん中に固定する。動かさない。
  //
  // 追従させると、**エリア中の影が一斉にプレイヤーへ付いてくる**。
  // 影マップは光から見た固定の格子に地形を焼き付けたもので、範囲を動かすと
  // 焼き付けの位置がずれる。升目に丸めても完全には止まらなかった。
  //
  // 影の範囲が全域を覆っているので、動かす理由が無い。ステージがこれより
  // 広くなったら、追従ではなく影マップを分ける (カスケード) 方を考える。
  //
  // --- 光源を引いてある ---
  // (18, 30, 12) に置いていた。**壁が 32m あるので光より高く**、光の後ろへ
  // 回った部分が near で切られて影を落としていなかった。同じ向きのまま
  // 4 倍の距離へ引くと、全部が光の前に来る (実測で奥行き 88.8〜181.1)。
  //
  // 平行光なので、引いても光の向きも明るさも変わらない。
  sun.position.set(72, 120, 48)
  sun.target.position.set(0, 0, 0)
  sun.castShadow = true
  /*
   * **街の影の地図は 1 度だけ焼く。** 太陽も枠も動かないので描き直す理由が無い。置いた物が
   * 増減した時だけ world/staticShadow.ts 経由で needsUpdate を立てる。人の影は別の小さな地図に
   * 毎フレーム描く (world/liveShadow.ts の addMovingShadow、下で足す)
   */
  sun.shadow.autoUpdate = false
  sun.shadow.needsUpdate = true
  /*
   * 影マップの画素数。**2048** (2026-10-22 本人「影の細かさを 2048 に、なんなら 1024 でもいい」)。
   *
   * 4096 だった (範囲を 45 → 65m に広げた時に上げた)。焼くのは 1 度なので毎フレームの重さは
   * 変わらないが、GPU の上で 64MB → 16MB に減る。1 画素は UU で 7cm、city で 11cm と粗くなる。
   * 縁のぼかし (PCF) の拾う点の数は細かさに依らないので、画面の重さも変わらない
   */
  sun.shadow.mapSize.set(2048, 2048)
  /*
   * 影の自己遮蔽 (アクネ) を避ける。**設定していなかった。**
   *
   * 影マップの 1 画素が地面の数 cm を覆うので、面がその画素の深さと自分を
   * 比べると、光の向きに沿った縞 (斜めの線) が出る。筏 (±65m、1 画素 3.2cm) では
   * 薄かったが、city (±107m、5.2cm) で「絵に斜めの線がめっちゃ入る」と出た。
   * 法線方向に画素 1.5 個ぶん浮かせて比べる (normalBias)。枠の大きさで画素の
   * 大きさが変わるので、枠を合わせる所 (fitShadowToStage) でも掛け直す
   */
  applyShadowBias(sun, SHADOW_RADIUS)
  // 影の濃さ。1 で完全に直射を遮る。
  // わずかに緩めてあるのは、現実の影も周囲からの反射で少し起きているため。
  sun.shadow.intensity = tuned('shadow', SHADOW_INTENSITY)

  // 影のカバー範囲。広すぎると解像度が落ちるので地面全体ではなくプレイエリア相当に絞る。
  const cam = sun.shadow.camera
  cam.left = -SHADOW_RADIUS
  cam.right = SHADOW_RADIUS
  cam.top = SHADOW_RADIUS
  cam.bottom = -SHADOW_RADIUS
  cam.near = 1
  // 光を引いたぶん遠くなる (実測で 181 まで)
  cam.far = 240
  cam.updateProjectionMatrix()
  // 人の影は別の小さな地図に毎フレーム描き、床は 2 枚の暗いほうを採る (world/liveShadow.ts)
  addMovingShadow(sun)

  scene.add(sun)
  scene.add(sun.target)
  return sun
}

/**
 * 影の範囲をステージに合わせる。**glb が届いてから 1 回。**
 *
 * 影の枠は ±65m で原点中心に固定していた (筏はそれで全域が入る)。city は
 * 100 × 185m で中心も原点からずれているので、枠の外に出た地面が半分ある。
 * 枠の縁は光の向きに沿った直線で、地面の上では**斜めの線**として見えた
 * (縁の内側は影マップの丸めで僅かに暗く、外側は影が無い)。
 *
 * 枠を広げると 1m あたりの画素は落ちる (2048 / 幅)。city で 9 画素前後。
 * これ以上広いステージになったら分割 (カスケード) を考える。
 */
export function fitShadowToStage(sun: THREE.DirectionalLight, stage: Stage): void {
  if (stage.obstacles.length === 0) return
  let minX = Infinity
  let maxX = -Infinity
  let minZ = Infinity
  let maxZ = -Infinity
  let top = -Infinity
  for (const box of stage.obstacles) {
    minX = Math.min(minX, box.minX)
    maxX = Math.max(maxX, box.maxX)
    minZ = Math.min(minZ, box.minZ)
    maxZ = Math.max(maxZ, box.maxZ)
    top = Math.max(top, box.top)
  }
  const centreX = (minX + maxX) / 2
  const centreZ = (minZ + maxZ) / 2
  // 光の向きに対して枠は回るので、半径は角までの距離で取る (対角の半分)
  const radius = Math.max(SHADOW_RADIUS, Math.hypot(maxX - minX, maxZ - minZ) / 2 + 2)

  // 光の向きはそのまま、ステージの真ん中へ平行移動する
  const offset = sun.position.clone().sub(sun.target.position)
  sun.target.position.set(centreX, 0, centreZ)
  sun.position.copy(sun.target.position).add(offset)

  const cam = sun.shadow.camera
  cam.left = -radius
  cam.right = radius
  cam.top = radius
  cam.bottom = -radius
  // 光から見て一番奥の角まで。光の距離 + 半径 + 高さ分の余裕
  cam.far = offset.length() + radius + Math.max(0, top) + 10
  cam.updateProjectionMatrix()
  applyShadowBias(sun, radius)
  sun.shadow.needsUpdate = true
}

/** 影の枠の半径から、自己遮蔽を避ける浮かせ量を決める。画素 1.5 個ぶん */
function applyShadowBias(sun: THREE.DirectionalLight, radius: number): void {
  const texel = (radius * 2) / sun.shadow.mapSize.width
  sun.shadow.normalBias = texel * 1.5
  sun.shadow.bias = -0.0001
}

