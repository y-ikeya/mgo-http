import { TRAPPED_CROUCH_SECONDS } from '../../../domain/item/doll';
import { HandPin, LeftArmFollow, RightArmShift, SpineAim, climbGripWeight } from "./armIk";
import { SkyLight } from '../world/skylight';
import { castMovingShadow, MOVING_SHADOW_LAYER } from '../world/liveShadow';
import { BlobShadow, blobOnFloor } from './blobShadow';
import * as THREE from "three";
import { MeshBasicNodeMaterial } from "three/webgpu";
import {
  abs,
  dot,
  float,
  normalize,
  oneMinus,
  positionViewDirection,
  pow,
  saturate,
  transformedNormalView,
} from "three/tsl";
import { clone as cloneSkinned } from "three/examples/jsm/utils/SkeletonUtils.js";
import { CharacterAnimator, findBoneBySuffix, SUPINE_LOCOMOTIONS, warnMissingClips } from "./animation";
import type { Locomotion } from "../../../domain/player/locomotion";
import { canBeStabbed } from "../../../domain/rule/damage";
import { CQC_FACING_COS, CQC_REACH, canBeThrown } from "../../../domain/player/cqc";
import { loadSoldier } from "../assets";
import { DEFAULT_SKIN, INNER_PART, innerOpacity, setBodyOpacity, skinFor } from "./skin";
import { leanOf, stanceAt, stanceOf, type Lean, type Stance } from "../../../domain/player/stance";
import { isDeath, isWholeBody, type WholeBodyLocomotion } from "./motion";
import { CLIMB_TOP_TUNING, LANDING_RATE, STEALTH_FADE_IN, STEALTH_FADE_OUT } from "./soldier";
import { weaponOf, type WeaponId } from "../../../domain/item/weapons";
import { isGun } from "../../../domain/item/held";
import { DeathSlide } from "./deathSlide";
import {
  advanceBoxLift,
  BoxMotion,
  boxLift,
  createCardboardBox,
  disposeBox,
  placeBox,
} from "./box";
import { isMesh } from "../util/guards";
import {
  BACKSTAB_DOT,
  MELEE_CONE_COS,
  MELEE_RANGE,
  ROLL_HIT_RANGE,
  ROLL_KNOCKBACK,
  type HitZone,
} from "../../../domain/rule/damage";
import { Footsteps, type Step } from "../../../domain/rule/footsteps";
import type { Life } from "../../../domain/player/lifecycle";
import { BUFFER_SIZE, Presence } from "../../../sim/space/presence";
import { Hitbox } from "./hitbox";
import { damp, dampAngle } from "../util/math";
import { LADDER_SPEED } from "../../../domain/stage";
import { Weapon, WEAPON_CONFIGS, WEAPON_STANCE_LAMBDA, weaponStanceOf } from "../arms/weapon";
import { isDowned, onBattlefield } from "../../../domain/player/lifecycle";
import type { Player } from "../../../domain/player/player";
import {
  INTERPOLATION_DELAY,
  type PlayerSnapshot,
  type Team,
} from "../../../application/protocol/types";

/*
 * --- 所属の色をテクスチャに掛けるのをやめた (翻意) ---
 *
 * 以前はここに TEAM_TINT があって、迷彩の上から青/赤を乗せていた。理由は
 * 「見つけた後に撃つかどうかを即断できるほうが大事」。
 *
 * やめたのは、**着せ替えを入れる以上、着せた物がその色に染まってしまう**から。
 * 何を着ても青か赤に転ぶなら、見た目を選ぶ意味が薄い。
 *
 * 所属は 2 つで受け持つ。**見えている味方には頭上に陣営色の名前** (allyNames.ts、
 * 繋いでいなくても出す)、**壁の裏の味方は link の光** (ALLY_GLOW_TINT、敬礼で
 * 繋いだ相手だけ)。以前は名札が無く「繋いでいない味方は敵と同じに見える」だったが、
 * 誤射が起きるので畳んだ (2026-11-17 本人)。敬礼の役目は壁越しに位置が見えること。
 */

/**
 * 味方を壁越しに光らせる。
 *
 * 味方の位置はサーバーが無条件で配っている。隠すべきなのは敵に対してだけで、
 * 味方が見えないと連携のしようがない。ただ配られていても、壁の向こうに
 * 居れば深度で消える。だから描画のほうで前に出す。
 *
 * はっきり出すと「壁の中に人が立っている」に見えてしまう。出したいのは
 * 姿ではなく**気配**なので、輪郭だけを強く、中は薄く抜く。
 * 面がこちらを向くほど薄くなるので、輪郭に近いほど光が溜まる。
 */
/** 中の濃さ。形が分かる手前で止める */
const ALLY_GLOW_CORE = 0.06;
/** 輪郭の濃さ。ここが気配の本体 */
const ALLY_GLOW_RIM = 0.7;
/** 輪郭へ寄る速さ。大きいほど縁だけになる */
const ALLY_GLOW_FALLOFF = 2.4;

/** 味方の輪郭を出す色。所属の色より明るく振って、実物の陰と区別できるようにする */
const ALLY_GLOW_TINT: Record<Team, number> = {
  blue: 0x5c8cff,
  red: 0xff6a4a,
};

/**
 * 位置が漏れている人の色 (個人戦の 1 位)。
 *
 * **陣営の色を使わない。** 味方の光と同じ色だと「味方が居る」に読める。
 * 追う目印なので、地形にも制服にも無い色にしてある。
 */
const LEAK_GLOW_TINT = 0xffd45c;
/** 向きが追いつく速さ。角度は補間より追従のほうが素直に見える */
const YAW_LAMBDA = 16;
/** モデルの正面 (+Z) を Soldier の基準 (-Z) に合わせる回転 */
const MODEL_YAW_OFFSET = Math.PI;

/**
 * 頭から流し直す必要がある全身モーションと、その流し方。
 *
 * **分岐ではなく表にしてある。** 以前は if の連なりで、最後が
 * `else animator.playLanding()` だった。当てはまらない型が黙って着地モーションに
 * 落ちて、上半身がどこにも割り当たらず**素の姿勢 (T ポーズ) が出る**。
 * クレイモアを足したときに実際にそうなった (置いている人が他人の画面で棒立ち)。
 *
 * `Record<WholeBodyLocomotion, ...>` なので、WHOLE_BODY に足してここに足さないと
 * **組み立てが通らない**。落とし穴をコメントで警告する代わりに、型で塞ぐ。
 */
const PLAY_WHOLE_BODY: Record<
  WholeBodyLocomotion,
  (animator: CharacterAnimator) => void
> = {
  roll: (a) => a.playRoll(),
  // 窓枠を跳び越える。転がりと同じ全身の型
  vault: (a) => a.playVault(),
  vault_up: (a) => a.playVault(true),
  // 縁にぶら下がる / 登る。ぶら下がりは型の最後で止まったまま (上半身も戻さない)
  hang_drop: (a) => a.playHang(),
  hang_climb: (a) => a.playHangClimb(),
  // 梯子を登り切る。自分の側 (soldier.ts) と同じ速さで頭から流す。**流し始める者が
  // 居ないと重み 1 のまま止まった action に重みが集まって T ポーズ**になる
  climb_top: (a) => a.playClimbTop(CLIMB_TOP_TUNING.rate),
  // 上から梯子へ降りて掴む。登り切りを終わりから逆に流す (soldier.ts の mountFromTop)
  climb_mount: (a) => a.playClimbMount(CLIMB_TOP_TUNING.rate),
  // 落下の受け身。削られる高さから落ちた着地
  hard_land: (a) => a.playHardLand(),
  stab: (a) => a.playStab(),
  // 伏せたまま刺す。playStab が伏せているのを見て伏せの型を選ぶ
  prone_stab: (a) => a.playStab(),
  death: (a) => a.playDeath(),
  // 倒れる向き。**倒れた側が決める** — 位置と向きを持っているのがそこ
  death_front: (a) => a.playDeath(true),
  death_back: (a) => a.playDeath(false),
  salute: (a) => a.playSalute(),
  crouch_salute: (a) => a.playSalute(true),
  // 爆風で倒れる / 起き上がる
  sweep: (a) => a.playSweep(),
  stand: (a) => a.playStand(),
  // CQC。投げる / 空振り / 投げられる (倒れた後は sweep と同じ姿で留まる)
  cqc_throw: (a) => a.playCqc('cqc_throw'),
  cqc_miss: (a) => a.playCqc('cqc_miss'),
  cqc_thrown: (a) => a.playThrown(),
  hit2back: (a) => a.playRollFall(),
  shotgun_sweep: (a) => a.playSweep(true),
  // 接続が切れた人。1 枚の静止ポーズ
  away: (a) => a.playAway(),
  // ダンボールで敵にぶつかって、箱が落ちた
  bump: (a) => a.playBump(),
  // 伏せへの出入り
  prone_down: (a) => a.playProneDown(),
  prone_rise: (a) => a.playProneRise(),
  // 吹き飛ばされた所から這い出す寝返り。**他人の画面でも転がる**
  prone_roll_down: (a) => a.playProneRollDown(),
  // 着地。ここだけは「全身だが専用の入口がある」ではなく元からこれ
  jump_down: (a) => a.playLanding(LANDING_RATE),
  // クレイモア。構え始めと、置き切る所。**置く型から見え始めることがある**ので、
  // releaseSetup は振りかぶりを飛ばして始められるようになっている
  claymore_windup: (a) => a.playSetup(),
  claymore_place: (a) => a.releaseSetup(),
  // 眠っている人を叩く
  pat: (a) => a.playPat(),
  // 猫に釘付け / 解けて戻る (逆に流す)
  trapped: (a) => a.playTrapped(),
  trapped_hold: (a) => a.playTrappedHold(),
  // ぶら下がったまま横へ移る
  hang_left: (a) => a.playHangShimmy(-1),
  hang_right: (a) => a.playHangShimmy(1),
  // しゃがみ込み終えた所から逆に流す (手を前へ伸ばす所は通らない)
  trapped_out: (a) => a.playTrappedOut(TRAPPED_CROUCH_SECONDS),
};

/**
 * 他のプレイヤー。受信した状態だけで動く。
 *
 * Soldier と違って入力も物理も持たない。移動アニメを速度から推定することもせず、
 * 送られてきた locomotion をそのまま再生する。推定は外れるうえ、送るほうが安い。
 *
 * 位置は「少し過去の状態」を 2 点間で補間して描く。届いた位置をそのまま入れると、
 * 受信した瞬間だけ飛んで、次が来るまで止まる。
 */
export class RemoteSoldier {
  readonly id: string;
  readonly object = new THREE.Group();
  private readonly deathSlide = new DeathSlide();
  /** 足元の丸い影。太陽の影マップには人を入れない (world/staticShadow.ts) */
  private readonly blob = new BlobShadow();
  /** ボーンに追従する当たり判定。メッシュではなくこれを撃つ */
  readonly hitbox = new Hitbox();

  /** 画面に出す名前。スナップショットで届く */
  name = "";
  /**
   * 「いま、どこに、見えているか」の判断。**three を持たない側に置いてある**
   * (src/sim/space/presence.ts)。ここはその答えを絵にするだけ。
   */
  private readonly presence = new Presence(INTERPOLATION_DELAY);
  /** サーバーが決めた状態。倒れている姿勢を出すかの判断に使う */
  private life: Life = "joining";
  /** 所属。サーバーが決める。届くまでは赤として描く */
  private team: Team = "red";
  /** 色を掛ける対象。所属が変わっても掛け直せるよう控えておく */
  private readonly tinted: THREE.MeshStandardMaterial[] = [];
  /** 顔の中の部品の材質。体より早く透ける (skin.ts の innerOpacity) */
  private readonly innerMaterials = new Set<THREE.Material>();
  /** 居る場所の空の見え方を材質に掛ける (屋内で暗くなる) */
  private readonly skyLight = new SkyLight();

  /** 居る場所の空の見え方 (SKY_FLOOR〜1) を体の明るさに。dt は秒 */
  setSkyLight(target: number, dt: number): void {
    this.skyLight.follow(target, dt);
  }
  /** 壁越しに見せる身体。敬礼を交わした味方にだけ出す */
  private readonly glow: THREE.SkinnedMesh[] = [];
  /** 体の形 (着ている物)。**ステルスで隠すのはこれだけ** — 武器・影・箱は別の物 */
  private readonly bodies: THREE.SkinnedMesh[] = [];
  private ally = false;
  /** 敬礼を交わしたか。位置は届いていても、繋がるまでは映さない */
  private linked = false;
  /** 読み込んだ体。銃を差し替えるときに手ボーンを引き直すのに要る */
  private model: THREE.Object3D | null = null;
  /** 構えの補正の掛かり具合 (weapon.ts の aimTrim) */
  private aimTrimWeight = 0;
  /** 構えの置き場所の掛かり具合 (伏せも含む) と、提げている間の左手の掛かり具合。自機と同じ */
  private aimHoldWeight = 0;
  private carryWeight = 0;
  /** 補正で回った銃に左手を付いていかせる (armIk.ts) */
  private readonly leftArm = new LeftArmFollow();
  /** 梯子を登り切る間、手を掴んだ所に留める。自機と同じ (soldier.ts) */
  private readonly gripRight = new HandPin("Right");
  private readonly gripLeft = new HandPin("Left");
  /** 構えている間、銃身の上下を照準へ合わせるよう背骨を曲げ直す。自機と同じ */
  private readonly spineAim = new SpineAim();
  /** 構えている間、右手首をずらす (weapon.ts の rightShift) */
  private readonly rightArm = new RightArmShift();
  private readonly rightShiftNow = new THREE.Vector3();
  /** 照準の向き (世界)。拳銃の銃身を向ける先 */
  private readonly aimDir = new THREE.Vector3();
  /** いま持っている銃 */
  private weaponKind: WeaponId = 'rifle';
  /** 取り付けの基準。最初の 1 回で決めて、持ち替えでも使い回す */
  private attachRef: {
    matrix: THREE.Matrix4;
    right: THREE.Vector3;
    left: THREE.Vector3;
  } | null = null;
  /** いま敬礼で手を挙げているか。リンクの成立を見るのに使う */
  saluting = false;

  private animator: CharacterAnimator | null = null;
  private weapon: Weapon | null = null;
  /** 銃の持ち方の段階。0 = 立ち / 1 = しゃがみ / 2 = 伏せ */
  private weaponStance = 0;
  /** そのステージの水面 (m)。張っていなければ null */
  private waterY: number | null = null;
  /** 水面を割った速さ (m/s)。拾われたら 0 に戻る */
  private splashSpeed = 0;

  setWaterY(y: number | null): void {
    this.waterY = y;
  }

  /** 水面を割ったなら、その速さ。**1 回の落水につき 1 度だけ** */
  consumeSplash(): number {
    const speed = this.splashSpeed;
    this.splashSpeed = 0;
    return speed;
  }
  private readonly box: THREE.Object3D;
  private boxed = false;
  /** 箱の傾き。動いている向きへ倒す (位置の差分から。速度は受信していない) */
  private readonly boxMotion = new BoxMotion();
  /**
   * サーバーが「倒れている」と言っているか。
   *
   * 相手が送ってくる locomotion を待たない。倒された側のタブが裏に回っていると
   * 描画ループが止まり、死亡の姿勢を送り返してこない。権威が体力を持っているなら、
   * 倒れる見た目もそれに従わせるのが筋。
   */
  private serverDead = false;
  /** このフレームに吹き飛ばされたか。叫びを 1 回だけ鳴らすのに使う */
  sweptThisFrame = false;
  /** 箱の浮き上がり量 (m)。自機と同じ計算を同じアニメーションに対して行う */
  private lift = 0;
  private readonly buffer: PlayerSnapshot[] = [];
  /** 梯子の絵を進める率 (-1..1)。位置の上下から出して均す */
  private climbRate = 0;
  private locomotion: Locomotion = "idle";

  /** CQC を掛けられる姿勢か (立っているか)。domain/player/cqc.ts */
  /** 伏せているか (送られてきた姿が伏せ・這い)。ローリングが当たらない */
  get prone(): boolean {
    return /^(prone|crawl)/.test(this.locomotion);
  }

  /** 眠っているか (送られてきた姿が sleep)。味方なら叩いて起こせる */
  get asleep(): boolean {
    return this.locomotion === "sleep";
  }

  /**
   * 倒れているか。**体力の値は他人には届かない** (本人にだけ届く) ので、
   * 撃てる/刺せる相手から外す判断は状態でやる。体力が 0 と倒れているは
   * サーバーの中では同じ瞬間に起きる (domain/rule/damage.ts)。
   */
  get downed(): boolean {
    return isDowned(this.life);
  }

  get throwable(): boolean {
    return canBeThrown(this.locomotion);
  }

  /**
   * いま刃が通る構えか。
   *
   * locomotion をそのまま公開せず、**問いの形で出す**。外から構えを見て
   * 各所で判定を組み立てると、サーバー側のドメインルールとだんだんずれる。
   */
  stabbableFrom(aimPitch: number, attacker: Stance): boolean {
    // 眠って倒れていく途中はまだ高い。サーバーと同じ式 (stanceAt)
    return canBeStabbed(stanceAt(this.locomotion, this.locomotionAge()), aimPitch, attacker);
  }
  /**
   * 弾の当たりを見る姿に、向きと型の途中の時間を書く (審判の姿の記録と同じ項目)。
   * 倒れていく・転がっている体の部位は、型の時間で引く (poseCurve.ts)
   */
  motionInto(pose: { yaw: number; locomotion?: string; age?: number }): void {
    pose.yaw = this.yaw;
    pose.locomotion = this.locomotion;
    pose.age = this.locomotionAge();
  }
  /** いまの locomotion に入ってからの秒数 (最後の知らせの値に、届いてからの時間を足す) */
  private locomotionAge(): number {
    return this.ageAtState + (performance.now() - this.stateAt) / 1000;
  }
  private ageAtState = 0;
  private stateAt = 0;
  /** 足音の勘定。自機と同じ式を、補間された位置に対して回す */
  private readonly footsteps = new Footsteps();
  /** 直前のリロード状態。始まった瞬間だけ型を流すのに使う */
  private reloading = false;
  /** このフレームにリロードを始めたか。音を鳴らすのは呼び出し側の仕事 */
  reloadStarted = false;
  /** 無敵の間は半透明にする。撃っても効かない相手だと見て分かるように */
  private ghost = false;
  private setGhost(on: boolean): void {
    if (this.ghost === on) return;
    this.ghost = on;
    this.applyBodyOpacity(true);
  }

  /**
   * 体の濃さを掛け直す。**無敵の半透明 × STEALTH の消え具合。**
   *
   * @param force 透け方 (transparent) まで切り替える。毎コマの濃さだけなら要らない
   */
  private applyBodyOpacity(force = false): void {
    const fading = this.stealthFade > 0
    const opacity = (this.ghost ? 0.35 : 1) * (1 - this.stealthFade)
    for (const material of this.tinted) {
      const transparent = this.ghost || fading || material.userData.wasTransparent === true
      if (force || material.transparent !== transparent) {
        material.transparent = transparent
        material.needsUpdate = true
      }
      setBodyOpacity(material, this.innerMaterials.has(material) ? innerOpacity(opacity) : opacity)
    }
    /*
     * 消え切ったら画面には描かない (透明でも描くと重なりの順で縁が残る)。**影は落とし続ける** —
     * 隠すと影ごと消え、守る側に STEALTH 中の相手の影が見えなかった (2026-10-25 本人)。
     * 足元の影は見えたままにする作り (setStealthed)。画面のカメラが見る層 0 からだけ外し、
     * 人の影の地図の層 (MOVING_SHADOW_LAYER) には残す
     */
    const shown = this.stealthFade < 0.999
    for (const body of this.bodies) {
      body.visible = true
      if (shown) body.layers.enable(0)
      else body.layers.disable(0)
    }
  }

  /** 位置が届いている回数 (通/秒)。診断の表示に使う */
  get packetRate(): number {
    return this.presence.rate;
  }

  /** サーバーから「もう見えない」と届いた。次の位置が来るまで隠す */
  hide(now: number): void {
    this.presence.hide(now);
  }

  /** この相手を何秒過去で描くか (ms) */
  get renderDelay(): number {
    return this.presence.renderDelay;
  }

  /** 最後に届いた時刻 (こちらの Date.now)。診断に使う */
  get lastSeen(): number {
    return this.presence.lastSeen;
  }

  /** 湧き直しで跳んだことを足音に伝える。積算を捨てないと着いた先で連打になる */
  warp(x: number, y: number, z: number): void {
    this.footsteps.warp(x, y, z);
  }
  /** このフレームで踏んだ足音。Game が拾って鳴らす */
  step: Step | null = null;
  /** このフレームで転がり始めたか。同じく Game が拾う */
  rollStarted = false;
  /** CQC で殴りかかった (掛かったか空振りかは問わない)。この刻みだけ立つ */
  cqcStarted = false;
  private yaw = 0;
  private yawInitialized = false;
  private disposed = false;

  /** どのモデルを着るか (見た目の試作。skin.ts)。声もこれで決まる */
  readonly skin: string;

  constructor(id: string, scene: THREE.Scene, skin: string = DEFAULT_SKIN) {
    this.id = id;
    this.skin = skin;
    this.box = createCardboardBox();
    this.object.add(this.box);
    this.object.add(this.blob.mesh);
    scene.add(this.object);
    void this.load();
  }

  /**
   * 受信した状態を溜める。順序が入れ替わって届いても時刻順に保つ。
   *
   * --- 時刻はこちらの時計に直してから入れる ---
   * snapshot.time は**送り主の Date.now()**、つまり別の機械の時計であって、
   * こちらの Date.now() と直に引き算してよいものではない。
   *
   * 直に引いていたときに何が起きたか: 相手の時計が 0.35 秒以上遅れていると、
   * 届いた瞬間から「途切れて久しい」判定になり、その人だけ**一度も画面に
   * 出てこない**。銃声は届く (音は別の道を通る) ので、姿の無い敵になる。
   * 逆に相手の時計が進んでいると、遮蔽に入って位置が止まっても消えない。
   * 同じ機械で 2 つ開いて試している限り時計は同一なので、絶対に出ない。
   *
   * 差は「いちばん速く届いた 1 通」がいちばん真値に近いので、観測した
   * 最小値を採る。時計は少しずつずれていくので、上へはゆっくり戻す。
   *
   * @param arrivedAt 届いた時刻 (こちらの Date.now)
   */
  push(snapshot: PlayerSnapshot, arrivedAt: number): void {
    // 時刻の直しも、間隔の推定も、隠すかどうかも Presence が持つ。
    // ここでやるのは、直った時刻で並べ替えて溜めることだけ
    const time = this.presence.push(snapshot.time, arrivedAt);
    const stamped = { ...snapshot, time };

    let index = this.buffer.length;
    while (index > 0 && this.buffer[index - 1].time > stamped.time) index--;
    this.buffer.splice(index, 0, stamped);
    while (this.buffer.length > BUFFER_SIZE) this.buffer.shift();
  }


  /**
   * @param now 現在時刻 (Date.now)。描くのはここから INTERPOLATION_DELAY だけ前
   */
  update(dt: number, now: number): void {
    this.setVisible(this.presence.visibleAt(now));

    const state = this.sampleAt(now - this.renderDelay);
    if (!state) return;

    this.setBoxed(state.boxed);
    /*
     * 水面を割ったか。**位置の変わり方から出す。**
     *
     * 落ちる動きは相手の画面が計算していて、こちらへは位置しか届かない。
     * 送るものを増やさずに済むよう、**跨いだかどうか**をここで見る。
     * しぶきの大きさは 1 刻みぶんの落ち方から出す (dt で割って m/s)。
     */
    const wasY = this.object.position.y;
    if (this.waterY !== null && dt > 0) {
      if (wasY > this.waterY && state.y <= this.waterY) {
        this.splashSpeed = Math.max(0, (wasY - state.y) / dt);
      }
    }
    this.object.position.set(state.x, state.y, state.z);
    if (!this.yawInitialized) {
      this.yaw = state.yaw;
      this.yawInitialized = true;
    }
    this.yaw = dampAngle(this.yaw, state.yaw, YAW_LAMBDA, dt);
    this.object.rotation.y = this.yaw;

    const animator = this.animator;
    if (!animator) return;

    /*
     * 倒れているかはサーバーが決める。送られてきた姿勢より優先する。
     *
     * **ただし倒れる向きは姿勢が運んでいる** (death_front / death_back)。
     * 一律 death へ潰していた頃は、前後の別が消えて元の 1 本しか出なかった。
     *
     * 逆向きも塞ぐ。**湧いた後に倒れる姿勢が届いても流さない** — 倒れた時の
     * 一通が遅れて着くと、生き返った体がその場で崩れて伏せたまま固まる
     * (的で実際に出た。湧いてから床に臥せたままになる)。
     */
    const locomotion = this.serverDead
      ? isDeath(state.locomotion)
        ? state.locomotion
        : "death"
      : isDeath(state.locomotion)
        ? "idle"
        : state.locomotion;

    // その動きに入ってからの秒数。眠って倒れていく途中の高さを見る (stabbableFrom)
    this.ageAtState = state.locomotionAge;
    this.stateAt = performance.now();
    // 全身モーションは重みの補間では出せない。状態が切り替わった瞬間に頭から流す。
    this.rollStarted = false;
    this.cqcStarted = false;
    this.sweptThisFrame = false;
    this.reloadStarted = false;
    // ぶら下がりの上半身は型が終わっても戻さない (掴んだまま)。抜けたときにここで戻す
    if (
      locomotion !== this.locomotion &&
      locomotion !== 'hang_drop' &&
      locomotion !== 'hang_climb' &&
      locomotion !== 'hang_left' &&
      locomotion !== 'hang_right'
    ) {
      // 'hang' (待つ姿) もここを通る。落ちる型の上半身を止め絵へ渡すため
      animator.endHang();
    }
    // CQC で投げられている途中で放された (倒れる型から普段の姿へ)。上半身を戻す。
    // **眠った (sleep) のは放されたのではない** — 仰向けのまま眠る (animation.ts の SUPINE_LOCOMOTIONS)。
    // 戻すと上半身の倒れる型が流していない爆風の型へ替わり、上半身だけ T ポーズで起き上がった (2026-11-14 本人)
    if (this.locomotion === "cqc_thrown" && locomotion !== "cqc_thrown" && locomotion !== "sleep" && !isWholeBody(locomotion)) {
      animator.releaseThrown();
    }
    // 仰向けのまま眠っていた体が起きて、倒れた姿 (cqc_thrown / sweep …) へ戻った。**倒れる型を流し直さない** —
    // 流すと起きた瞬間にもう一度投げ飛ばされる。体はずっと倒れた型で留まっている
    const wokeLying = this.locomotion === "sleep" && animator.lyingOnBack && SUPINE_LOCOMOTIONS.has(locomotion);
    if (locomotion !== this.locomotion && isWholeBody(locomotion) && !wokeLying) {
      PLAY_WHOLE_BODY[locomotion](animator);
      // 型の途中から見えた相手は、その分だけ進めてから流す (届くまでの遅れの分も含む)
      animator.skipAhead(state.locomotionAge);
      // 叫んだこと・回り始めたことを呼ぶ側へ伝える。音を鳴らすのは Game の仕事
      this.rollStarted = locomotion === "roll";
      this.cqcStarted = locomotion === "cqc_throw" || locomotion === "cqc_miss";
      this.sweptThisFrame = locomotion === "sweep" || locomotion === "shotgun_sweep";
    }
    /*
     * しゃがんだまま刺す。
     *
     * **全身の型ではない**ので上の表には載らない — 下半身はしゃがみのままで、
     * 上半身だけが刺す型になる。切り替わった瞬間に上半身を頭から流す。
     */
    if (locomotion === "crouch_stab" && this.locomotion !== "crouch_stab") {
      animator.playStab();
    }
    // 構えたまま一歩下がる。下半身だけの一度きりの型なので、入った瞬間に頭から流す
    if (locomotion === "step_back" && this.locomotion !== "step_back") {
      animator.playStepBack();
    }
    if (locomotion === "crouch_step_back" && this.locomotion !== "crouch_step_back") {
      animator.playStepBack(true);
    }
    // 敬礼から抜けたら畳む。playSalute で入った状態は自分では戻らない
    const wasSaluting = this.locomotion === "salute" || this.locomotion === "crouch_salute";
    if (wasSaluting && locomotion !== "salute" && locomotion !== "crouch_salute") {
      animator.cancelSalute();
    }
    /*
     * 眠りに入った / 醒めた。**倒れる型と同じで、頭から流さないと床に着かない。**
     *
     * setLocomotion に任せると重みの補間で入るので、立ったまま寝ている絵に
     * なる (実測で腰 1.01m。playSleep なら 0.06m)。
     */
    if (locomotion === 'sleep' && this.locomotion !== 'sleep') {
      animator.playSleep();
      /*
       * **途中から見えた相手は、その分だけ進めてから。** 全身の型と同じ (locomotionAge)。
       * 進めないと、眠っている相手の傍で画面を読み直すと倒れる所から流れた (2026-10-20 本人)
       */
      animator.skipAhead(state.locomotionAge);
    }
    if (locomotion !== 'sleep' && this.locomotion === 'sleep') animator.wakeFromSleep();
    this.locomotion = locomotion;

    // 足音は送られてこない。補間された位置と姿勢から、撃つ側と同じ式で出す。
    this.step = this.serverDead
      ? null
      : this.footsteps.update(state.x, state.y, state.z, locomotion, true);

    // 降りて掴む型は、画面の中では登り切りの逆 (状態は climb_top のまま)
    animator.setLocomotion(locomotion === 'climb_mount' ? 'climb_top' : locomotion);
    /*
     * 梯子。**登っている分だけ絵を進める。** 手を止めれば絵も止まる。
     *
     * 押している量は送られてこないので、**位置の上下から出す**。自分の側は
     * 入力から同じ率を出している (soldier.ts の setClimbRate)。均さないと
     * 補間の刻みで率が震えるので、少し追従させる。
     */
    if (locomotion === "climb") {
      const vy = dt > 0 ? (state.y - wasY) / dt : 0;
      const target = Math.max(-1, Math.min(1, vy / LADDER_SPEED));
      this.climbRate = damp(this.climbRate, Math.abs(target) < 0.05 ? 0 : target, 14, dt);
      animator.setClimbRate(this.climbRate);
    } else {
      this.climbRate = 0;
    }
    // 敬礼を保っているかは送られてくる。再生位置は送らず、同じドメインルールで止める
    animator.setSaluteHeld(state.saluteHeld)
    this.saluting = (locomotion === 'salute' || locomotion === 'crouch_salute') && state.saluteHeld
    animator.setAiming(state.aiming && !this.serverDead);
    // 伏せている間は上体を傾けない。腹這いでは背骨の回転面が横倒しなので、
    // 同じ角度を当てると体が起き上がって見える (player.ts に理由)
    const prone = state.locomotion === "prone_idle" || state.locomotion === "crawl_f";
    this.blob.set(
      prone || state.locomotion.startsWith("prone") || state.locomotion === "crawl_b"
        ? "prone"
        : state.locomotion.startsWith("crouch") || state.locomotion.startsWith("lean_crouch")
          ? "crouch"
          : "stand",
    );
    this.blob.lifted = !blobOnFloor(state.locomotion);
    this.blob.update(dt);
    animator.setAimPitch(state.aiming && !this.serverDead && !prone ? state.pitch : 0);
    // 首はカメラの向きへ。**相手がどこを見ているかを渡す**。構え中は体が向いている
    {
      const delta = state.cameraYaw - this.yaw;
      animator.setLookYaw(!state.aiming && !this.serverDead && !prone && animator.upperFree ? Math.atan2(Math.sin(delta), Math.cos(delta)) : 0);
    }
    // 手にある銃の上体の起こし (weapon.ts の aimLift)。自機と同じ
    const lift = WEAPON_CONFIGS[state.weapon as keyof typeof WEAPON_CONFIGS]?.aimLift;
    animator.gunLift.stand = THREE.MathUtils.degToRad(lift?.stand ?? 0);
    animator.gunLift.crouch = THREE.MathUtils.degToRad(lift?.crouch ?? 0);
    // 前のコマで曲げた左腕を戻してから型を当てる (armIk.ts の restore)
    this.leftArm.restore();
    this.rightArm.restore();
    this.gripRight.restore();
    this.gripLeft.restore();
    this.spineAim.restore();
    animator.update(dt);
    // 倒れる型の下がりを模型で出す (壁の手前まで)
    if (this.model) this.deathSlide.update(animator, this.object, this.model);
    if (this.model) {
      this.object.updateMatrixWorld(true);
      const frame = locomotion === "climb_top" || locomotion === "climb_mount" ? animator.oneShotPhase("climb_top") * 120 + 1 : 0;
      this.gripRight.apply(this.model, climbGripWeight("Right", frame));
      this.gripLeft.apply(this.model, climbGripWeight("Left", frame));
    }

    /*
     * 銃の持ち方も姿勢に合わせる。**自機と同じ式で当てる。**
     *
     * 相手の側だけこれが無くて、しゃがんでも伏せても立ちの握りのままだった。
     * 伏せの向きは立ちから 100° 以上ずれるので、腹這いの相手の銃だけが
     * あらぬ方を向く。姿勢は locomotion で届いているので、送る量は増えない。
     */
    this.weaponStance = damp(
      this.weaponStance,
      weaponStanceOf(stanceOf(locomotion)),
      WEAPON_STANCE_LAMBDA,
      dt,
    )
    this.weapon?.applyStance(this.weaponStance)
    // 構えている間は銃口を照準へ揃え、左手を付いていかせる (自機と同じ。soldier.ts)
    // 弾を込める・遊底を引く間は止める (自機と同じ。CharacterAnimator.handlingGun)
    const handling = this.animator?.handlingGun ?? false
    this.aimTrimWeight = damp(this.aimTrimWeight, state.aiming && !handling && !this.serverDead && !prone ? 1 : 0, WEAPON_STANCE_LAMBDA, dt)
    this.weapon?.setAimWeight(this.aimTrimWeight)
    this.aimHoldWeight = damp(this.aimHoldWeight, state.aiming && !this.serverDead ? 1 : 0, WEAPON_STANCE_LAMBDA, dt)
    this.weapon?.setAimHoldWeight(this.aimHoldWeight)
    this.carryWeight = damp(this.carryWeight, this.animator?.carrying && !prone && !this.serverDead ? 1 : 0, WEAPON_STANCE_LAMBDA, dt)
    this.weapon?.setCarryWeight(this.carryWeight)
    if (this.model && this.weapon) {
      // 銃身の上下を照準へ。背骨で曲げる。自機と同じ
      // 解いた後は測り直さずに薄める (armIk.ts の fade)。自機と同じ
      if (!prone && state.aiming && !handling && !this.serverDead) {
        this.spineAim.apply(this.model, this.weapon.object, this.yaw, state.pitch, this.aimTrimWeight);
      } else if (!prone) {
        this.spineAim.fade(this.aimTrimWeight);
      }
      // 右手を先にずらす (rightShift)。自機と同じ
      const shift = WEAPON_CONFIGS[state.weapon as keyof typeof WEAPON_CONFIGS]?.rightShift;
      this.rightArm.moved.set(0, 0, 0);
      if (shift) {
        const crouch = Math.min(1, this.weaponStance);
        this.rightShiftNow.lerpVectors(shift.stand, shift.crouch, crouch).multiplyScalar(this.aimTrimWeight);
        this.rightArm.apply(this.model, this.object, this.rightShiftNow);
      }
      this.weapon.object.updateWorldMatrix(true, false)
      // 拳銃は銃身を照準へ直に向ける (alignBarrel)。自機と同じ
      {
        const pitch = prone ? 0 : state.pitch;
        this.aimDir.set(-Math.sin(this.yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(this.yaw) * Math.cos(pitch));
        this.weapon.alignTo(this.aimDir, this.aimTrimWeight);
      }
      this.leftArm.apply(this.model, this.weapon, this.rightArm.moved)
    }

    // 持ち替えに追従する。何を持っているかは位置と一緒に届いている
    void this.equip(state.weapon)
    // ナイフを出している相手は専用の型。持ち物 (held) も位置と一緒に届く
    animator.setKnife(state.held === 'knife')

    // リロードは始まった瞬間だけ型を流す。状態として届くので、
    // 途中から見え始めた相手にも「いま撃てない」が伝わる
    if (state.reloading && !this.reloading) {
      animator.playReload();
      this.reloadStarted = true;
    }
    this.reloading = state.reloading;

    // 無敵の間は半透明。撃てない相手だと見て分かる必要がある
    this.setGhost(state.protectedNow)
    // STEALTH (TSNE)。効いているかはサーバーが確かめて位置に乗せてくる
    this.setStealthed(state.stealthed)
    this.stepStealthFade(dt)

    // 銃を隠す場面は自機と同じドメインルールで当てる。片方だけだと、自分では納めているのに
    // 相手の画面には出たままになる。
    //   ダンボール         … 手が塞がっている
    //   手が空いている型   … 敬礼・転がり・受け身など (domain の emptyHanded)
    //   ナイフを出している      … 銃は背中 (ナイフの型に銃を持たせない)
    const holstered =
      this.boxed ||
      animator.barehanded ||
      /*
       * **手にあるのが銃でなければ隠す** (ナイフ・手榴弾・デコイ・クレイモア・E.LOCATOR)。
       * 自分の画面 (soldier.ts の !gun) と同じ決まり。ナイフだけを名指ししていた頃は、デコイを
       * 持っている相手が**最後に持っていた銃 (MOSIN) を持っているように見え**、STEALTH で
       * 体が消えていても浮いた銃で位置が割れた (2026-10-17 本人と友達の TSNE)
       */
      !isGun(state.held) ||
      // ぶら下がっている間は両手が縁に掛かっている
      state.locomotion === 'hang_drop' ||
      state.locomotion === 'hang' ||
      state.locomotion === 'hang_climb' ||
      state.locomotion === 'hang_left' ||
      state.locomotion === 'hang_right' ||
      // 猫に釘付けの間 (撫でている間・戻る途中も)。両手を猫へ伸ばしている
      state.locomotion === 'trapped' ||
      state.locomotion === 'trapped_hold' ||
      state.locomotion === 'trapped_out'
    // 拳銃も構えていない間ずっと手に持つ (soldier.ts と同じ)。STEALTH で体が消えても武器は見える
    if (this.weapon) this.weapon.visible = !holstered

    this.object.updateMatrixWorld(true);

    // 箱の浮きは受信せず、同じアニメーションから同じ式で出す。
    // 姿勢は locomotion で共有しているので結果は一致し、送る量も増えない。
    const head = animator.headHeight();
    if (head !== null) {
      this.lift = advanceBoxLift(this.lift, this.boxed ? boxLift(head) : 0, dt);
      this.boxMotion.advance(this.object.position, this.yaw, dt, this.boxed);
      placeBox(this.box, this.lift, this.boxMotion);
    }
  }

  /**
   * 箱の出し入れ。見た目だけを切り替える。
   *
   * 箱は当たり判定を持たない。中のキャラはしゃがんだまま存在していて、
   * その頭も胴も普段どおり撃てる。段ボールは身を隠す道具であって、
   * 弾を止める盾ではない。
   *
   * キャラのモデルも消さない。箱が上から被さって見えなくなるだけなので
   * 消す必要がなく、消さないほうが姿勢と判定の食い違いも起きない。
   */
  private setBoxed(boxed: boolean): void {
    if (boxed === this.boxed) return;
    this.boxed = boxed;
    this.box.visible = boxed;
    this.animator?.setBoxed(boxed);
    // 箱の中では武器を出さない
    if (this.weapon) this.weapon.visible = !boxed;
  }

  /**
   * 姿を出す / 隠す。
   *
   * サーバーが見えている相手にしか位置を配らないので、遮蔽に入った相手は
   * 位置が止まる。止まった場所に立たせたままにすると、そこに居ない相手が
   * 見えていることになる。
   */
  setVisible(visible: boolean): void {
    this.object.visible = visible
  }

  /** 同じ陣営か。撃つ前ではなく、当ててしまった後の表示に使う */
  /** 所属。**個人戦では色が同じでも敵**なので、判断は呼ぶ側がルールで行う */
  /** いまの構え。**審判が照合に使うのと同じ導き方** (stanceOf) */
  /** 傾いているか (姿勢から)。当たりの判定で体を横へずらすのに使う */
  get leaning(): Lean {
    return leanOf(this.locomotion)
  }

  get stance(): Stance {
    return stanceOf(this.locomotion);
  }

  get side(): Team {
    return this.team
  }

  isAlly(team: Team): boolean {
    return this.team === team;
  }

  /**
   * 味方として扱うか。壁越しの発光を出し入れする。
   *
   * 誰が味方かは自分の所属が分かって初めて決まるので、外から知らせてもらう。
   */
  setAlly(ally: boolean): void {
    this.ally = ally;
    this.applyGlow();
    this.applyGlowTint();
  }

  /** 敬礼を交わした。以後この相手は壁越しに見える */
  setLinked(linked: boolean): void {
    this.linked = linked;
    this.applyGlow();
  }

  /**
   * 位置が漏れている (個人戦の 1 位)。**壁越しに光る。**
   *
   * 味方の光とは別の色。同じ色だと「味方が居る」に読めてしまう。
   */
  setLeaking(leaking: boolean): void {
    if (this.leaking === leaking) return;
    this.leaking = leaking;
    this.applyGlow();
    this.applyGlowTint();
  }

  private leaking = false;

  get isLinked(): boolean {
    return this.linked;
  }

  /**
   * 名札を出す頭の位置。**味方で、戦場に立っていて、体が見えている時だけ** (allyNames.ts)。
   * 出さない時は false。壁越しに見えているかは呼ぶ側が線で決める。
   */
  nameAnchor(out: THREE.Vector3): boolean {
    if (!this.ally || !this.name) return false;
    if (this.life !== "alive" && this.life !== "downed") return false;
    if (this.stealthed || !this.object.visible) return false;
    const head = this.animator?.headHeight() ?? null;
    out.copy(this.object.position);
    out.y += head ?? 1.6;
    return true;
  }

  /** ステルスで体が見えなくなっているか (TSNE の攻める側) */
  private stealthed = false;


  /**
   * ステルス。**体だけを隠す** (2026-10-17 本人)。
   *
   * 手に持った武器 (手の骨に付いている別の形)・足元の影・ダンボール・置いた物は
   * 見えたまま。**光 (EE で抜かれた・味方のリンク) も出す** — 自分が当てた・繋いだ結果なので
   * (2026-10-17 本人)。TARGET ALERT の霧はサーバーが出さない (server/alert.ts)
   */
  setStealthed(on: boolean): void {
    this.stealthed = on;
    /*
     * **初めて知らせを受けた時は、じわっと消さずにその場で決める。** 体は見える状態で
     * 作られるので、STEALTH 中の相手でも消え切るまで (0.7 秒) 見えていた — 守る側が画面を
     * 読み直すと、攻める側の姿が一瞬見えた (2026-10-20 本人)。じわっと消えるのは
     * 目の前で着た時だけの演出
     */
    if (!this.stealthKnown) {
      this.stealthKnown = true;
      this.stealthFade = on ? 1 : 0;
      this.applyBodyOpacity();
    }
  }

  /** STEALTH の知らせを一度でも受けたか */
  private stealthKnown = false;

  /**
   * STEALTH の消え具合 (0 = 見える、1 = 消えた)。**じわっと消え、すぐ現れる** (2026-10-17 本人
   * 「一気に透明になるんじゃなくてじわっと消えて」)。現れる側は暴かれた瞬間が読めないと困るので速く
   */
  private stealthFade = 0;

  private stepStealthFade(dt: number): void {
    const target = this.stealthed ? 1 : 0
    if (this.stealthFade === target) return
    const step = dt / (this.stealthed ? STEALTH_FADE_OUT : STEALTH_FADE_IN)
    this.stealthFade = target > this.stealthFade
      ? Math.min(target, this.stealthFade + step)
      : Math.max(target, this.stealthFade - step)
    this.applyBodyOpacity()
  }

  private applyGlow(): void {
    // 漏れている人は敵でも光る。味方は敬礼で繋いだときだけ
    const on = this.leaking || (this.ally && this.linked);
    for (const mesh of this.glow) mesh.visible = on;
  }

  private applyGlowTint(): void {
    const color = new THREE.Color(this.leaking ? LEAK_GLOW_TINT : ALLY_GLOW_TINT[this.team]);
    for (const mesh of this.glow) {
      (mesh.material as MeshBasicNodeMaterial).color.copy(color);
    }
  }

  /**
   * 壁越しに見える身体を重ねる。
   *
   * 元のメッシュと骨格を共有するので、動きは勝手に付いてくる。深度を見ない
   * 材質にして最後に描くことで、間に何があっても前に出る。
   */
  private buildGlow(model: THREE.Object3D): void {
    const sources: THREE.SkinnedMesh[] = [];
    model.traverse((obj) => {
      if ((obj as THREE.SkinnedMesh).isSkinnedMesh) sources.push(obj as THREE.SkinnedMesh);
    });

    this.bodies.push(...sources);
    this.applyBodyOpacity(true);
    for (const source of sources) {
      // **顔の中の小さな部品は光らせない。** 光は面の向きで輪郭を描くので、目玉 (球) のような別の形が
      // 顔の上に丸く浮き出た (2026-11-14 本人「輪郭だけ光って欲しいのに目とかそれぞれの parts が光る」)。
      // ステルスで消す方 (bodies) には入れたまま — 消える時は目玉も一緒に消えないと浮いて残る
      if (INNER_PART.test(source.name)) continue
      const material = new MeshBasicNodeMaterial({
        color: ALLY_GLOW_TINT[this.team],
        transparent: true,
        // 深度を見ない = 壁の向こうでも前に出る
        depthTest: false,
        depthWrite: false,
        toneMapped: false,
        // 足し算で重ねる。奥の面と手前の面が重なった所ほど濃くなり、
        // 体の厚みがそのまま滲みになる
        blending: THREE.AdditiveBlending,
      });

      // 面がこちらを正面に向けているほど薄い。輪郭へ向かって濃くなる
      const facing = abs(dot(normalize(transformedNormalView), positionViewDirection));
      material.opacityNode = float(ALLY_GLOW_CORE).add(
        pow(oneMinus(saturate(facing)), ALLY_GLOW_FALLOFF).mul(ALLY_GLOW_RIM),
      );
      const glow = new THREE.SkinnedMesh(source.geometry, material);
      glow.bind(source.skeleton, source.bindMatrix);
      glow.frustumCulled = false;
      glow.castShadow = false;
      glow.receiveShadow = false;
      // 何より後に描く。手前に出すのが目的なので順番が要る
      glow.renderOrder = 999;
      glow.visible = this.ally && this.linked;
      source.parent?.add(glow);
      this.glow.push(glow);
    }
  }

  /** 所属を反映する。光の色を掛け直す (体そのものには色を掛けない) */
  setTeam(team: Team): void {
    this.team = team
    this.applyGlowTint()
  }

  /** 撃った。ボルト操作のある銃なら動作を流す */
  playShot(): void {
    if (weaponOf(this.weaponKind).bolt) this.animator?.playBolt();
    // 撃った反動で胸・お尻を揺らす (animation.ts の RECOIL_SWAY)
    this.animator?.recoilSway();
  }

  /** 排莢口のワールド座標。銃がまだ付いていなければ null */
  ejectPort(out: THREE.Vector3): THREE.Vector3 | null {
    return this.weapon ? this.weapon.ejectWorld(out) : null;
  }

  /** 持っている銃 */
  get equipped(): WeaponId {
    return this.weaponKind;
  }

  /** 怯ませる。上半身だけ跳ねるので走っている脚は止まらない */
  flinch(): void {
    this.animator?.playHit();
  }

  /**
   * サーバーが状態を移した。
   *
   * 倒れる姿勢も、戦場に居るかどうかも全部ここから出す。
   * @returns 倒れた瞬間なら true (叫びを鳴らすのは呼び出し側の仕事)
   */
  setLife(state: Life): boolean {
    if (this.life === state) return false;
    const wasOnField = onBattlefield(this.life);
    const wasDead = this.serverDead;
    this.life = state;
    /*
     * **戦場を出入りした・倒れた所から戻った時は、溜めた位置を捨てて、次の位置が届くまで出さない。**
     *
     * 他人の体は少し過去を補間して描くので、倒れた場所の古い位置が残っていると、湧いた直後に
     * 倒れた場所から湧き地点 (基地) まで線を引くように描かれた (2026-11-20 本人「death して数秒後に
     * respawn する間に base に瞬間移動する絵がある」)。的は戦場を出ずに倒れた所から並び直すので、
     * 生き返った時も同じにする
     */
    const revived = wasDead && state !== "downed";
    if (wasOnField !== onBattlefield(state) || revived) {
      this.buffer.length = 0;
      this.presence.waitForNext();
    }

    const dead = state === "downed";
    if (dead !== this.serverDead) {
      this.serverDead = dead;
      /*
       * **倒れたことは先に出す。向きは姿勢が追いかけて上書きする。**
       *
       * 生死の一通のほうが姿勢より先に着くことがあるので、ここで流さないと
       * 倒れたのに立っている瞬間ができる。向きを持った姿勢が届いたら
       * (death_front / death_back)、頭から流し直される。
       */
      if (dead) this.animator?.playDeath();
      else {
        this.animator?.revive();
        // 湧いた側の姿勢を先に戻す。**倒れた姿勢のまま比べると、次の一通で
        // 倒れ直す** (湧いてから床に臥せたままになっていた)
        this.locomotion = "idle";
      }
    }
    // 出す / 出さないの判断は Presence が持つ
    // 「戦場に居るか」を決めるのはドメインルール (domain)。presence には答えだけ渡す
    this.presence.setOnField(onBattlefield(state));
    return dead;
  }

  /** 右手の骨。スタンナイフの放電の出所 (他人の画面ではナイフの模型を持たせていない) */
  private rightHand: THREE.Object3D | null = null

  /** 右手のワールド座標。模型が届く前・姿が無い時は null */
  handWorld(out: THREE.Vector3): THREE.Vector3 | null {
    if (!this.model || !this.object.visible) return null
    this.rightHand ??= findBoneBySuffix(this.model, "RightHand") ?? null
    if (!this.rightHand) return null
    return out.setFromMatrixPosition(this.rightHand.matrixWorld)
  }

  dispose(): void {
    this.disposed = true;
    this.animator?.dispose();
    this.animator = null;
    this.weapon?.dispose();
    this.weapon = null;
    disposeBox(this.box);
    this.object.removeFromParent();
  }

  /**
   * 指定時刻の状態を作る。前後 2 つの状態を線形補間する。
   * 溜まっていなければ最も近いものをそのまま返す。
   */
  private sampleAt(time: number): PlayerSnapshot | null {
    const buffer = this.buffer;
    if (buffer.length === 0) return null;
    if (buffer.length === 1) return buffer[0];

    for (let i = buffer.length - 1; i > 0; i--) {
      const after = buffer[i];
      const before = buffer[i - 1];
      if (before.time <= time && time <= after.time) {
        const span = after.time - before.time;
        const alpha = span > 0 ? (time - before.time) / span : 0;
        return {
          ...after,
          x: before.x + (after.x - before.x) * alpha,
          y: before.y + (after.y - before.y) * alpha,
          z: before.z + (after.z - before.z) * alpha,
          pitch: before.pitch + (after.pitch - before.pitch) * alpha,
          // yaw は補間しない。dampAngle 側で追従させる (境界をまたぐ角度の補間は回りすぎる)
          yaw: after.yaw,
          // 状態は補間できない。手前のものを使う (先の状態を先取りしない)
          locomotion: before.locomotion,
          aiming: before.aiming,
          crouching: before.crouching,
          boxed: before.boxed,
          saluteHeld: before.saluteHeld,
        };
      }
    }

    // 目標時刻が範囲外。まだ届いていないなら最新、古すぎるなら最古。
    return time > buffer[buffer.length - 1].time
      ? buffer[buffer.length - 1]
      : buffer[0];
  }

  private async load(): Promise<void> {
    let gltf;
    try {
      gltf = await loadSoldier(this.skin);
    } catch (error) {
      console.error("[RemoteSoldier] 兵士モデルの読み込みに失敗", error);
      return;
    }
    warnMissingClips(this.skin, gltf.animations);
    if (this.disposed) return;

    const model = cloneSkinned(gltf.scene);
    model.rotation.y = MODEL_YAW_OFFSET;

    // 元のマテリアルは自機と共有しているので複製する。
    // 複製が要るのは色のためではなく、無敵の半透明を人ごとに掛けるため
    const cloned = new Map<THREE.Material, THREE.Material>();
    const innerCloned = new Map<THREE.Material, THREE.Material>();
    model.traverse((obj) => {
      if (!isMesh(obj)) return;
      // 人も影を落とす (人の影の地図に毎フレーム描く、world/liveShadow.ts)
      obj.castShadow = true;
      obj.layers.enable(MOVING_SHADOW_LAYER);
      // 建物の影に入ったら日は当たらない。受けないと屋内でも日向の明るさになる
      obj.receiveShadow = true;
      // スキニング後の姿勢はバウンディングボックスに出ないので視錐台カリングを切る
      obj.frustumCulled = false;
      // 顔の中の部品は体と材質を分ける (kome の歯・目頭は体と同じ材質)。体より早く透かすため (applyBodyOpacity)
      const inner = INNER_PART.test(obj.name);
      obj.material = cloneMaterial(obj.material, inner ? innerCloned : cloned, this.tinted);
      if (inner) for (const m of Array.isArray(obj.material) ? obj.material : [obj.material]) this.innerMaterials.add(m);
    });
    for (const material of this.tinted) this.skyLight.add(material);
    this.buildGlow(model);

    this.object.add(model);
    this.hitbox.bind(model);
    // 移動速度は再生速度の補正に使うだけ。送る側と同じ値にしておく。
    this.animator = new CharacterAnimator(
      model,
      gltf.animations,
      REMOTE_MOVE_SPEED,
    );
    // モデルが届く前に状態が変わっていた場合を拾う
    this.animator.setBoxed(this.boxed);
    // 持ち替えが先に届いていた (equip は animator が無いと素通りする)
    if (this.weaponKind) {
      this.animator.setPistol(this.weaponKind === 'm9');
      this.animator.setHeldWeapon(this.weaponKind);
    }
    if (this.serverDead) this.animator.playDeath();

    this.model = model;
    this.rightHand = null;
    await this.attachWeapon(model);
  }

  /**
   * 相手が持ち替えたら、こちらのモデルも差し替える。
   *
   * 何を持っているかは位置と一緒に届いている。見た目が古いままだと、
   * 狙撃銃を構えている相手が突撃銃に見えて、間合いの判断を誤る。
   *
   * 読み込みは共有のキャッシュに乗るので、2 回目以降は待ち時間が出ない。
   */
  private async equip(kind: WeaponId): Promise<void> {
    if (kind === this.weaponKind) return;
    this.weaponKind = kind
    this.animator?.setPistol(kind === 'm9');
    this.animator?.setHeldWeapon(kind);
    const model = this.model;
    if (!model) return;
    /*
     * 持ち替え中に次の持ち替えが来ても**捨てない。** 以前は読み込み中の間は無視していて、
     * 最後の持ち替えが落ちると古い銃のまま残った。後から届いた古い読み込みは attachWeapon が捨てる
     */
    const old = this.weapon;
    this.weapon = null;
    old?.dispose();
    await this.attachWeapon(model, kind);
  }

  private async attachWeapon(
    model: THREE.Object3D,
    kind: WeaponId = this.weaponKind,
  ): Promise<void> {
    let weapon: Weapon;
    try {
      weapon = await Weapon.load(kind);
    } catch (error) {
      console.error("[RemoteSoldier] 武器の読み込みに失敗", error);
      return;
    }
    if (this.disposed) {
      weapon.dispose();
      return;
    }
    // 読み込みの間に持ち替えていたら捨てる (遅く届いた古い銃が手に残らないように。soldier.ts と同じ)
    if (kind !== this.weaponKind) {
      weapon.dispose();
      return;
    }
    if (this.weapon) {
      this.weapon.dispose();
      this.weapon = null;
    }

    // バインドポーズのままだと基準がずれるので、構えを 1 フレーム分適用する
    this.animator?.update(0);
    this.object.updateMatrixWorld(true);

    const rightHand = findBoneBySuffix(model, "RightHand");
    const leftHand = findBoneBySuffix(model, "LeftHand");
    if (!rightHand || !leftHand) {
      weapon.dispose();
      return;
    }

    // 基準は最初の 1 回だけ決める。持ち替えのたびに取り直すと、
    // そのときの姿勢 (しゃがみ・構え) が基準になって銃の向きがずれる
    if (!this.attachRef) {
      this.attachRef = {
        matrix: rightHand.matrixWorld.clone(),
        right: new THREE.Vector3().setFromMatrixPosition(rightHand.matrixWorld),
        left: new THREE.Vector3().setFromMatrixPosition(leftHand.matrixWorld),
      };
    }
    const ref = this.attachRef;
    weapon.attachTo(rightHand, ref.right, ref.left, ref.matrix);
    // 手に持っている間は人と同じく影を落とす (落ちている銃は落とさない、weapon.ts)
    castMovingShadow(weapon.object);
    this.weapon = weapon;
  }
}

/** アニメの再生速度補正に使う基準速度 (m/s)。Soldier の MOVE_SPEED と揃えてある */
const REMOTE_MOVE_SPEED = 3.8;

/**
 * 他プレイヤーの集合。参加・退出とタイムアウトを面倒みる。
 *
 * 射線の判定・近接・体当たりをまとめて受け持つ。相手の位置と骨格を持っているのが
 * ここだけなので、判定もここに置く。
 */
/** 名簿で先に届いたが、まだ実体の無い相手の情報 */
interface Pending {
  name?: string;
  team?: Team;
  life?: Life;
}

export class RemoteSoldiers {
  private readonly scene: THREE.Scene;
  private readonly players = new Map<string, RemoteSoldier>();
  /**
   * 位置が届く前に知らされたこと。
   *
   * 名簿は入室した瞬間に届くが、相手の実体は最初の位置が届いて初めて作られる。
   * その間に来た所属や名前を捨てると、既定値のまま残る。
   */
  private readonly pending = new Map<string, Pending>();
  /**
   * 自分の所属。誰が味方かはこれが分かって初めて決まる。
   *
   * 名簿が届くまでは分からないので、それまでは誰も味方として光らせない。
   * 敵を味方として光らせるほうが、味方が光らないより害が大きい。
   */
  private selfTeam: Team | null = null;
  private readonly scratch = new THREE.Vector3();
  private readonly victimForward = new THREE.Vector3();

  constructor(scene: THREE.Scene) {
    this.scene = scene;
  }

  get count(): number {
    return this.players.size;
  }

  /** 走査用。足音のように毎フレーム全員を見るものが使う */
  /** そのステージの水面。**後から来た人にも配る**ので控えておく */
  private waterY: number | null = null;

  setWaterY(y: number | null): void {
    this.waterY = y;
    for (const player of this.players.values()) player.setWaterY(y);
  }

  get all(): Iterable<RemoteSoldier> {
    return this.players.values();
  }

  /**
   * 状態を受け取る。知らない ID なら参加とみなして作る。
   *
   * @param arrivedAt 届いた時刻 (こちらの Date.now)。既定は今
   */
  receive(snapshot: PlayerSnapshot, arrivedAt = Date.now()): void {
    let player = this.players.get(snapshot.id);
    if (!player) {
      // **控えを先に引く。** どのモデルを着るかは名前で決まり、モデルの
      // 読み込みは構築と同時に始まる。作ってから名前を入れたのでは間に合わない
      const known = this.pending.get(snapshot.id);
      player = new RemoteSoldier(snapshot.id, this.scene, skinFor(known?.name, snapshot.id));
      // 水面は部屋ごとに決まっている。作った所で配る
      player.setWaterY(this.waterY);
      this.players.set(snapshot.id, player);

      // 名簿で先に届いていた情報を反映する。
      // 入室直後に届く名簿の時点では、まだ相手の実体が無い (位置が届いて
      // 初めて作られる) ので、そのまま捨てると所属も名前も既定のままになる。
      // 所属が既定のままだと、敵を撃っても味方判定になる。
      if (known) {
        if (known.name !== undefined) player.name = known.name;
        if (known.team !== undefined) player.setTeam(known.team);
        if (known.life !== undefined) player.setLife(known.life);
        this.pending.delete(snapshot.id);
      }
      this.refreshAlly(player);
    }
    player.push(snapshot, arrivedAt);
  }

  /** まだ実体の無い相手の情報を控える。位置が届いて作られたときに反映する */
  private remember(id: string, info: Partial<Pending>): void {
    this.pending.set(id, { ...this.pending.get(id), ...info });
  }

  /**
   * 名簿のレプリカに姿を合わせる。**真実はレプリカの側** (src/application/replica/roster.ts)。
   *
   * 名前も所属も状態も、決めているのはサーバー。ここは受け取った通りに
   * 体を直すだけで、覚えておく必要は無い — 体がまだ無ければ、位置が届いて
   * 作られるときに同じものを当てる。
   *
   */
  sync(id: string, entry: Player): void {
    const player = this.players.get(id);
    if (!player) {
      this.remember(id, { ...entry });
      return;
    }
    player.name = entry.name;
    player.setTeam(entry.team);
    this.refreshAlly(player);
    player.setLife(entry.life);
  }

  remove(id: string): void {
    this.pending.delete(id);
    const player = this.players.get(id);
    if (!player) return;
    player.dispose();
    this.players.delete(id);
  }

  /**
   * 隠れた相手も**消さずに残す**。
   *
   * 消すと所属も名前も失われ、出てきた瞬間に陣営の色が分からない別人として
   * 現れる。かといって止まった場所に立たせたままにもしない。そこに居ない相手が
   * 見えていることになる。最後に見えた位置は、こちらの頭の中にだけ残ればよい。
   *
   * 出す / 出さないの判断は RemoteSoldier が持つ (refreshVisibility)。
   */
  update(dt: number, now: number): void {
    // 光るフラグの期限を落とす。**切れたことは通で来ない** — 来させると、
    // 消える瞬間に接続が詰まっていた相手が光ったままになる
    for (const [id, until] of this.exposed) {
      if (now >= until) this.exposed.delete(id);
    }
    // 毎フレーム配り直す。**遅れて現れた相手にも乗る** — 抜いた直後は
    // まだ体が無い (壁の裏なので一度も届いていない) ことが普通にあり、
    // 通が来た時だけ配ると、その相手だけ光らないまま数秒が終わる
    this.applyLeaking();
    for (const player of this.players.values()) player.update(dt, now);
  }

  /**
   * 相手ごとに、位置が届いている回数 (通/秒)。診断の表示に使う。
   *
   * ここが 64 を大きく下回っている相手は、**その人の機械が送れていない**。
   * こちらの画面ではその人がカクつくが、直せるのは相手側だけ。
   */
  /** 名札を出す味方 (allyNames.ts)。頭の位置は out の器を使い回す */
  *allyNames(): Generator<{ id: string; name: string; team: Team; head: THREE.Vector3 }> {
    for (const [id, player] of this.players) {
      if (!player.nameAnchor(this.nameHead)) continue;
      yield { id, name: player.name, team: player.side, head: this.nameHead };
    }
  }

  private readonly nameHead = new THREE.Vector3();

  rates(): { name: string; rate: number }[] {
    const out: { name: string; rate: number }[] = [];
    for (const player of this.players.values()) {
      if (player.packetRate <= 0) continue;
      out.push({ name: player.name, rate: player.packetRate });
    }
    return out.sort((a, b) => a.rate - b.rate);
  }

  /**
   * サーバーが「もう見えない」と言ってきた。
   *
   * **消えるのは、描いている時刻がその瞬間に追いついてから** (presence.ts の
   * hide)。今すぐ消すと、物陰に入る前に居なくなったように見える。
   */
  hide(id: string, now: number): void {
    this.players.get(id)?.hide(now);
  }

  /** 退出。サーバーが配る leave で消える */
  leave(id: string): void {
    this.remove(id);
  }

  /**
   * 湧き直した。跳んだ距離を足音に積ませない。
   *
   * 積むと、湧いた相手の足音が着いた先で連打される。update 側でも
   * 距離で弾いているが、知らせを受けられる場面では受けたほうが確実。
   */
  warp(id: string): void {
    const player = this.players.get(id);
    if (player) player.warp(player.object.position.x, player.object.position.y, player.object.position.z);
  }

  /**
   * 射線に当たる相手を探す。最も手前の 1 人だけを返す。
   *
   * @param maxDistance 地形に遮られるまでの距離。壁の向こうの相手に当てないため
   */
  raycast(
    origin: THREE.Vector3,
    dir: THREE.Vector3,
    maxDistance: number,
  ): { player: RemoteSoldier; zone: HitZone; distance: number } | null {
    let best: { player: RemoteSoldier; zone: HitZone; distance: number } | null =
      null;
    for (const player of this.players.values()) {
      if (player.downed) continue;
      // 見えていない相手は撃てない。位置が古いので、当てても居ない場所を撃っている
      if (!player.object.visible) continue;
      const hit = player.hitbox.raycast(
        origin,
        dir,
        best ? best.distance : maxDistance,
      );
      if (hit && (!best || hit.distance < best.distance)) {
        best = { player, zone: hit.zone, distance: hit.distance };
      }
    }
    return best;
  }

  /**
   * ナイフの判定。射線ではなく「前方の扇形に入っているか」で決める。
   *
   * 弾のような raycast にしないのは、近接は当たり判定の精度より
   * 「間合いを取れているか」がゲームとして重要な部分だから。
   *
   * @param origin 攻撃者の位置
   * @param forward 攻撃者の向き (正規化済み)
   */
  hitMelee(
    origin: THREE.Vector3,
    forward: THREE.Vector3,
    /**
     * 刺す側が見ている上下 (rad)。**下が負。**
     *
     * 倒れている相手は、見下ろしているときだけ刃が通る。サーバーと同じ式を
     * 読むので、手元で外しておかないと空振りに「当たった」表示だけが出る。
     */
    aimPitch: number,
    /** 刺す側の構え。倒れた相手には屈んでいないと届かない */
    attacker: Stance,
  ): { id: string; fromBehind: boolean; distance: number; side: Team } | null {
    let closest: { player: RemoteSoldier; distance: number } | null = null;

    for (const player of this.players.values()) {
      if (player.downed) continue;
      // 倒れている相手には刺さらない。**サーバーと同じ式を読む** —
      // 手元で外しておかないと、サーバーが弾いた空振りに対して
      // 「当たった」表示だけが出る
      if (!player.stabbableFrom(aimPitch, attacker)) continue;
      this.scratch.subVectors(player.object.position, origin);
      this.scratch.y = 0;
      const distance = this.scratch.length();
      if (distance > MELEE_RANGE || distance < 1e-4) continue;
      this.scratch.divideScalar(distance);
      if (this.scratch.dot(forward) < MELEE_CONE_COS) continue;
      if (!closest || distance < closest.distance)
        closest = { player, distance };
    }
    if (!closest) return null;

    // 被害者の正面。object は Soldier と同じ規約で「ローカル -Z が前」。
    // モデルの正面が +Z である分の 180° は子のモデル側で吸っているので、
    // ここで +Z を使うと背中の向きが取れて背後判定が丸ごと裏返る。
    this.victimForward
      .set(0, 0, -1)
      .applyQuaternion(closest.player.object.quaternion);
    this.victimForward.y = 0;
    this.victimForward.normalize();

    // ダメージは入れない。体力を持っているのはサーバーなので、
    // ここは「誰にどう当たったか」を返すだけ。
    return {
      id: closest.player.id,
      fromBehind: this.victimForward.dot(forward) > BACKSTAB_DOT,
      distance: closest.distance,
      // **敵かどうかはここでは決めない。** 個人戦では同じ色でも敵なので、
      // ルールを知っている側 (Game) が判断する
      side: closest.player.side,
    };
  }

  /**
   * CQC を掛ける相手。**正面の扇の中で一番近い相手** (CQC_REACH / CQC_FACING_COS)。
   *
   * 掛かるか (立っているか) は返すだけで、ここでは外さない — しゃがんだ相手に
   * 押せば空振りになる、を呼ぶ側が決める。味方は呼ぶ側が外す (hostile)
   *
   * @param forward 掛ける側の向き (水平、正規化済み)
   */
  cqcTarget(
    origin: THREE.Vector3,
    forward: THREE.Vector3,
    hostile: (id: string, side: Team) => boolean,
  ): { id: string; throwable: boolean; position: THREE.Vector3 } | null {
    let closest: { player: RemoteSoldier; distance: number } | null = null;
    for (const player of this.players.values()) {
      if (player.downed || !player.object.visible) continue;
      if (!hostile(player.id, player.side)) continue;
      this.scratch.subVectors(player.object.position, origin);
      this.scratch.y = 0;
      const distance = this.scratch.length();
      if (distance > CQC_REACH || distance < 1e-4) continue;
      if (Math.abs(player.object.position.y - origin.y) > 0.8) continue;
      this.scratch.divideScalar(distance);
      if (this.scratch.dot(forward) < CQC_FACING_COS) continue;
      if (!closest || distance < closest.distance) closest = { player, distance };
    }
    if (!closest) return null;
    return {
      id: closest.player.id,
      throwable: closest.player.throwable,
      position: closest.player.object.position,
    };
  }

  /**
   * ローリングの体当たり。ダメージは入れず、押しのける向きと量を返す。
   *
   * ここで相手を動かさないのは、位置の権利が相手側にあるから。
   * 呼んだ側が結果を送り、押される側が自分で適用する。
   *
   * @param origin 転がっている側の位置
   * @param exclude 既に当てた相手。1 回のローリングで同じ相手を何度も弾かない
   */
  rollInto(
    origin: THREE.Vector3,
    exclude: Set<string>,
  ): { id: string; x: number; z: number }[] {
    const knocks: { id: string; x: number; z: number }[] = [];

    for (const player of this.players.values()) {
      if (player.downed || exclude.has(player.id)) continue;
      // 伏せている相手には当たらない (下を転がり抜ける。本人 2026-10-20)
      if (player.prone) continue;

      this.scratch.subVectors(player.object.position, origin);
      this.scratch.y = 0;
      const distance = this.scratch.length();
      if (distance > ROLL_HIT_RANGE || distance < 1e-4) continue;

      exclude.add(player.id);
      // ぶつかった方向へ押しのける
      this.scratch.divideScalar(distance);
      knocks.push({
        id: player.id,
        x: this.scratch.x * ROLL_KNOCKBACK,
        z: this.scratch.z * ROLL_KNOCKBACK,
      });
    }

    return knocks;
  }

  /**
   * その間合いに居る相手を返す。**ダンボールでぶつかったかを見るのに使う。**
   *
   * 敵かどうかはここでは決めない。個人戦では同じ色でも敵なので、ルールを
   * 知っている側 (Game) が判断する — 体当たり (rollInto) と同じ形。
   *
   * @param origin 被っている側の位置
   */
  touching(origin: THREE.Vector3, range: number): { id: string; side: Team }[] {
    const found: { id: string; side: Team }[] = [];
    for (const player of this.players.values()) {
      if (player.downed) continue;
      this.scratch.subVectors(player.object.position, origin);
      this.scratch.y = 0;
      if (this.scratch.length() > range) continue;
      found.push({ id: player.id, side: player.side });
    }
    return found;
  }

  /**
   * 手の届く所で眠っている人。**近い順。** 味方かどうかはルールを知っている側 (Game) が決める
   * (touching と同じ形)
   */
  sleepingNear(origin: THREE.Vector3, range: number): { id: string; side: Team }[] {
    const found: { id: string; side: Team; distance: number }[] = [];
    for (const player of this.players.values()) {
      if (player.downed || !player.asleep) continue;
      this.scratch.subVectors(player.object.position, origin);
      this.scratch.y = 0;
      const distance = this.scratch.length();
      if (distance > range) continue;
      found.push({ id: player.id, side: player.side, distance });
    }
    return found.sort((a, b) => a.distance - b.distance).map(({ id, side }) => ({ id, side }));
  }

  /** 指定の相手を怯ませる。誰の画面でも同じように見えるよう、撃った本人以外も呼ぶ */
  flinch(id: string): void {
    this.players.get(id)?.flinch();
  }


  /** 撃った相手にボルト操作を流す。撃った音もその銃のものにする */
  shot(id: string): WeaponId {
    const player = this.players.get(id);
    player?.playShot();
    return player?.equipped ?? 'rifle';
  }

  /**
   * 排莢口の位置と体の向き。撃った合図を受けて薬莢を出すのに使う。
   *
   * まだ銃が付いていない (読み込み中) なら null。
   */
  ejectFrom(id: string, out: THREE.Vector3): number | null {
    const player = this.players.get(id);
    if (!player || !player.ejectPort(out)) return null;
    return player.object.rotation.y;
  }

  /** 今いる場所。倒れていなくても音を鳴らす先が要るとき用 */
  positionOf(id: string): THREE.Vector3 | null {
    return this.players.get(id)?.object.position ?? null;
  }

  /** その人の体 (skin.ts)。まだ姿が届いていなければ null */
  skinOf(id: string): string | null {
    return this.players.get(id)?.skin ?? null;
  }

  /**
   * **位置が届いている間だけ**今いる場所。隠している (位置が途切れた) 人は null。
   *
   * positionOf は見えなくなった人の**最後に見えた場所**を返す。運ばれている物 (TSNE の
   * ターゲット) をそこへ付けると、運ぶ人が見えない間ずっとその場に止まって見えた
   * (2026-10-25 本人「相手の画面だと target が動かない」)。null なら呼ぶ側が別便の位置を使う
   */
  livePositionOf(id: string): THREE.Vector3 | null {
    const player = this.players.get(id);
    return player && player.object.visible ? player.object.position : null;
  }

  /** 位置が届いている人の足元を out に足す (草を押す人。world/grass.ts) */
  addLivePositions(out: Map<string, THREE.Vector3>): void {
    for (const [id, player] of this.players) if (player.object.visible) out.set(id, player.object.position);
  }

  /** その人の右手のワールド座標 (スタンナイフの放電の出所)。見えていなければ null */
  handOf(id: string, out: THREE.Vector3): THREE.Vector3 | null {
    return this.players.get(id)?.handWorld(out) ?? null;
  }

  /**
   * 位置が漏れている人を 1 人だけ立てる (個人戦の 1 位)。
   *
   * **毎回全員に配り直す。** 誰かが 1 位を奪ったときに、前の 1 位を消す通が
   * 要らない — 1 秒ごとに来る match がそのまま最新の答えになる。
   */
  setLeaking(id: string | null): void {
    this.leader = id;
    this.applyLeaking();
  }


  /**
   * ENEMY EXPOSURE で抜いた相手。**何秒光るかだけ届く。**
   *
   * 終わりの時刻ではなく残り秒で受けるのは、サーバーとの時計のずれが
   * そのまま光る長さのずれになるため (実測で ±数百 ms ある)。
   * ここから先はこちらの時計で数える。
   *
   * **1 位の光と重なってよい。** どちらも「位置が公になっている」という
   * 同じ意味なので、色も同じ (LEAK_GLOW_TINT) で構わない。
   */
  expose(id: string, seconds: number): void {
    this.exposed.set(id, Date.now() + seconds * 1000);
    this.applyLeaking();
  }

  /** 個人戦の 1 位。match が来るたび入れ替わる */
  private leader: string | null = null;
  /** EE で光っている人と、消える時刻 (Date.now)。update と同じ時計 */
  private readonly exposed = new Map<string, number>();

  /**
   * 光るフラグを体へ配り直す。**2 つの出どころを 1 か所で合流させる。**
   *
   * 別々に setLeaking すると、片方が false を配った瞬間にもう片方の光が消える
   * (最後に呼んだほうが勝つ)。合流させておけば、EE が切れても 1 位ならまだ光る。
   */
  private applyLeaking(): void {
    for (const [key, player] of this.players) {
      player.setLeaking(key === this.leader || this.exposed.has(key));
    }
  }

  /**
   * 自分の所属を知らせる。味方を壁越しに光らせるのに要る。
   *
   * 味方の位置はサーバーが無条件で配っているが、配られているだけでは
   * 壁の向こうで深度に消える。前に出すのは描画側の仕事。
   */
  setSelfTeam(team: Team): void {
    this.selfTeam = team;
    for (const player of this.players.values()) this.refreshAlly(player);
  }

  private refreshAlly(player: RemoteSoldier): void {
    player.setAlly(this.selfTeam !== null && player.isAlly(this.selfTeam));
  }

  /**
   * 敬礼で繋がっている味方を、**サーバーが送ってきた一覧に合わせる** (server/link.ts)。
   *
   * 結ぶのも切るのもサーバー。画面が自分で結んでいた頃は、暴いた情報を誰に配るかを
   * サーバーが決められなかった (2026-11-09)。
   *
   * @returns 新しく繋がった相手の名前
   */
  setLinks(ids: readonly string[]): string[] {
    const formed: string[] = [];
    for (const [id, player] of this.players) {
      const linked = ids.includes(id);
      if (linked && !player.isLinked) formed.push(player.name);
      if (linked !== player.isLinked) player.setLinked(linked);
    }
    return formed;
  }

  /**
   * その人との繋がりを断つ。**相手が倒れたら結び直し** (2026-11-09 本人「仲間が死んだ後も光り続けてる
   * (次の命でも発光を引き継いでる) のは bad」)。自分が倒れた時の clearLinks と同じ決まりを、相手の側にも
   */
  unlink(id: string): void {
    this.players.get(id)?.setLinked(false);
  }

  /** 繋がりを断つ。倒れたら結び直し */
  clearLinks(): void {
    for (const player of this.players.values()) player.setLinked(false);
  }

  dispose(): void {
    for (const player of this.players.values()) player.dispose();
    this.players.clear();
  }
}

/**
 * 元のマテリアルを壊さないよう複製する。
 *
 * 実体は全員で 1 つを共有しているので、直接いじると他人にも効く。
 * 人ごとに変えたいのは**無敵の間の半透明** (setGhost) だけ。
 */
function cloneMaterial(
  material: THREE.Material | THREE.Material[],
  cache: Map<THREE.Material, THREE.Material>,
  out: THREE.MeshStandardMaterial[],
): THREE.Material | THREE.Material[] {
  if (Array.isArray(material)) {
    return material.map((m) => cloneMaterial(m, cache, out) as THREE.Material);
  }

  const existing = cache.get(material);
  if (existing) return existing;

  const copy = material.clone() as THREE.MeshStandardMaterial;
  if (copy.color instanceof THREE.Color) {
    out.push(copy);
  }
  cache.set(material, copy);
  return copy;
}
