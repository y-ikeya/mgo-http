/**
 * 対戦サーバー。
 *
 *   bun run server
 *
 * 体力・生死・復帰・キル・残機・試合の段階を持ち、誰に何を配るかを決める。
 *
 * ダメージの計算は src/domain/rule/damage.ts を**そのまま読み込んでいる**。Bun は
 * TypeScript を直接動かせるので、クライアントと文字どおり同じコードが走る。
 * 移植しないので値がずれようがなく、片方だけ直して忘れる、が起きない。
 *
 * --- 守っている線 (2026-11-03 に実装へ合わせて書き直した) ---
 * - **配る**: 敵の位置は、カメラから見えている相手にだけ配る (relay.ts、sim/space/eyepoint.ts)。
 *   足音・銃声は届く距離だけ、方向と距離で。壁の向こうの相手の位置はブラウザに届かない
 * - **当たりの検算**: 「当てた」申告を、連射の間隔・距離・視線・部位の露出で、履歴を巻き戻して
 *   照合する (sim/judge/hitcheck.ts の verifyHit)。倒れていく・転がっている途中は型の体の位置で見る
 * - **移動の検算**: 1 通ごとの移動を、人が止まる三角で壁抜けしていないか見る (checkMoveOnMesh)
 * - **送り主を信じない**: 誰からの知らせかは接続で決め、名乗った id は使わない。認証は JWKS で署名を確かめる
 *
 * --- 守れていない線 ---
 * - **骨の姿勢までの当たり**: 開けた場所で胴を撃って「頭」と申告されると通る (骨を持っていない)
 * - **自動照準**: 見えている相手を機械が狙うのは、見えている以上は区別できない
 * - **移動の速さ**: 1 通ごとの跳びは弾くが、少しずつ速く動くのは見ていない
 */

import { dropWeapon, pickUp } from './arms/drops'
import { recordLag } from '../src/domain/match/lag'
import { AUTH_CLOSE_CODE, LAG_CLOSE_CODE } from '../src/application/protocol/types'
import { VOICE_COOLDOWN, voiceLine } from '../src/domain/player/voice'

import { type Claymore, blastPlaced, detonateClaymore, placeClaymore, relayClaymores, shotHitsClaymore } from './arms/claymore'
import { bumpDecoys, placeDecoy, relayDecoys, shotHitsDecoy, stabHitsDecoy } from './arms/decoy'
import { placeDoll, relayDolls, shotHitsDoll, stockPracticeDolls, updateDolls } from './arms/doll'
import { bumpCboxes } from './arms/cbox'
import { SENSE_SECONDS as DECOY_SENSE_SECONDS } from '../src/domain/item/decoy'
import { detonate, dropGrenade, throwGrenade } from './arms/grenade'
import { BLAST_RADIUS } from '../src/domain/item/grenade'
import {
  relayLocators,
  shotHitsLocator,
  stabHitsLocator,
  stepLocators,
  throwLocator,
} from './arms/locator'
import { MAX_FALL_SPEED, applyBlastDamage, applyCqc, applyDamage, applyRoll, reject } from './damage'
import { alertAims, alertShot } from './alert'
import { relayAwareness, revealTo } from './aware'
import { updateLinks } from './link'
import {
  fitToRoom,
  leaveRoom,
  matchState,
  recordSeat,
  rosterMessage,
  sendPing,
  sendSelf,
  spawn,
  updateMatch,
  updateTargets,
  retryCourse,
} from './match'
import { receiveSnapshot, relayShot, relayState, seesPlayer, sendHealth, sendStamina} from './relay'
import { newSession, sessionFor, sessionOf, sessions } from './session'
import { type Client, type RoomWorld, ROOM_CAPACITY, broadcast, hostileToOwner, privateRoomKey, roomOf, rooms, setLife } from './world'
import { RECOVER_CAP, RECOVER_DELAY, RECOVER_RATE } from '../src/domain/rule/damage'
import { verifyToken, type Identity } from './auth'
import { headHeightOf, lifeElapsed, newMatchPlayer, resupply, type MatchPlayer } from '../src/domain/player/player'
import {
  MODES,
  ROOMS,
  ROOM_NAMES,
  isHostile,
  isRoomName,
  isRoomOpen,
  modeOf,
  livesOf,
  primariesOf,
  secondariesOf,
  secondaryOf,
  supportsOf,
} from '../src/domain/match/room'
import { canRespawn, homeOf, isStealthed, sideOf } from '../src/domain/match/sides'
import { RECONNECT_GRACE_MS, assignTeam, connected, holdsChoosing, present, nextSlot } from '../src/domain/match/match'
import { stampLocomotion, stampProtected, stampStealthed } from '../src/infra/codec/snapshot'
import { fallDamage } from '../src/domain/rule/damage'
import { HELD } from '../src/domain/item/held'
import { sensedBy } from '../src/sim/judge/claymore'
import { SENSE_HEIGHT, SENSOR_HEIGHT, TRIGGER_COS, TRIGGER_RANGE } from '../src/domain/item/claymore'
import { flush } from './stats'
import { loadSkills, saveSkills } from './skills'
import { noteTickStart, noteWork, reportSlow, SLOW_MESSAGE_MS, SLOW_TICK_MS } from './slow'
import { dropTsneTarget } from './target'
import { costOf, patSeconds } from '../src/domain/player/skill'
import { FIXED_STEP, stepProjectile } from '../src/sim/judge/ballistic'
import { STAGES, inWater, waterOf } from '../src/domain/stage'
import { RESUPPLY_COOLDOWN_MS, atBase, soloSupplyBase } from '../src/domain/rule/resupply'
import { MAX_HEALTH } from '../src/domain/rule/damage'
import { MAX_STAMINA, PAT_RANGE, isAsleep, pat, recoverStamina, struggle } from '../src/domain/player/stamina'
import { advanceLife, canAct, canBeHurt, canChoose, CHOOSE_FLOOR, SPAWN_PROTECT, downSeconds, isAwaitingReturn, onBattlefield } from '../src/domain/player/lifecycle'
import type { ClientMessage, RoomSummary, ServerMessage } from '../src/application/protocol/types'
import { chooseLoadout, chooseSkills } from '../src/domain/player/equip'


/**
 * 待ち受けるポート。**環境変数で変えられる** (package.json の serve:alt)。
 *
 * 2 つ立てて繋ぎ合わせるときに要る。画面側は `?server=localhost:6001` で
 * 行き先を上書きできる (src/infra/link/index.ts)。
 *
 * **ブラウザが拒む番号がある。** Chrome は X11 の 6000 番や IRC の 6665-6669
 * などを ERR_UNSAFE_PORT で塞いでいて、**サーバーは起動するのに繋がらない**。
 * 起動して静かに繋がらないので、原因を探すのに時間が要る。
 */
const PORT = Number(process.env.PORT ?? 8787)
/** 手元だけの部屋 (domain/match/room.ts の local) を開くか。package.json の server だけが立てる */
const LOCAL_ROOMS = process.env.MGO2_LOCAL_ROOMS === '1'
/**
 * 支度の床 (ms)。**試験だけ 0 にする** (MGO2_CHOOSE_FLOOR_MS)。
 *
 * 床そのものは遊びの数字 (CHOOSE_FLOOR) で、既定はそちらから取る。試験が
 * 1 件ごとに 3 秒待つと開始手順だけで統合試験が膨らむので、ASSEMBLE_MS と
 * 同じ形で試験のときだけ外す。床が実際に効くことは、長さを戻した試験
 * (test/spawntiming) が見る
 */
const CHOOSE_FLOOR_MS = process.env.MGO2_CHOOSE_FLOOR_MS !== undefined ? Number(process.env.MGO2_CHOOSE_FLOOR_MS) : CHOOSE_FLOOR * 1000
/**
 * 湧き無敵の長さ (秒)。**試験だけ 0 にする** (MGO2_SPAWN_PROTECT_MS)。
 *
 * 既定は domain の SPAWN_PROTECT。advanceLife が回す側から受け取る形
 * (down と同じ) なので、ここで ms から秒へ直して渡す
 */
const SPAWN_PROTECT_SECONDS = process.env.MGO2_SPAWN_PROTECT_MS !== undefined ? Number(process.env.MGO2_SPAWN_PROTECT_MS) / 1000 : SPAWN_PROTECT

/**
 * サーバーの刻み (ms)。64Hz。
 *
 * 描画ループとは無関係に進む必要があるのでサーバーが持つ。クライアントの
 * タブが裏に回っても止まらない。
 *
 * いま刻んでいるのは復帰と回復の時計だけで、そこには 10Hz でも足りていた。
 * 先に上げてあるのは、これから載せるもの (投げ物の飛翔、弾道) が
 * 刻みの細かさをそのまま精度にするため。420 m/s の弾は 10Hz だと
 * 1 刻みで 42m 進む — ステージの端から端まで 2 刻みで着いてしまう。
 */
const TICK_MS = 1000 / 64

/**
 * 切れた人の体を配り直す間隔 (ms)。
 *
 * 動かないので細かく送る意味が無い。受け取る側が「途切れた」と判断しない
 * 程度で足りる (相手ごとの猶予は届く間隔の 3 倍、下限 0.35 秒)。
 */
const LIMBO_MS = 100

/**
 * 時計を進める。
 *
 * **例外でサーバーごと落とさない。** 的 (接続を持たない人) に向かって
 * 送ろうとした所で例外が出て、**プロセスが落ちて全部屋が消えた**ことがある。
 * 1 回の刻みを捨てるだけなら、次の刻みで何事もなく続く。
 *
 * 握り潰さずに大きく出す。落ちなくなったぶん、気づけるのはログだけになる。
 */
/**
 * 刻みの重さ。**追いつけているかを /health で読むため。**
 *
 * 平均だけでは足りない。**詰まるのは一瞬**で、平均に埋もれる — 64Hz なので
 * 1 回 15.6ms を超えたら、その刻みは次を押している。最悪も一緒に持つ。
 *
 * 窓を切り直すのは 1 秒ごと。ずっと持つと、起動直後の重い 1 回が最悪として
 * 居座って、いま詰まっているかが読めなくなる。
 */
const tickCost = { total: 0, count: 0, worst: 0, windowFrom: 0, average: 0, lastWorst: 0 }
/** 前の刻みが始まった時刻。刻みの外で止まっていたかを読む (slow.ts) */
let previousTickAt = 0
const heapMb = () => Math.round(process.memoryUsage().heapUsed / 1024 / 1024)

setInterval(() => {
  const startedAt = performance.now()
  noteTickStart(startedAt, previousTickAt, TICK_MS, heapMb)
  previousTickAt = startedAt
  // 部屋ごとの重さ。刻みが重かった時だけ内訳として出す
  const roomCosts: string[] = []
  try {
    const now = Date.now()
    for (const room of rooms.values()) {
      const roomStartedAt = performance.now()
      // 自分の本当の値を 1 人ずつ配る。**予測を直すため**で、普段は一致している
      sendSelf(room, now)
      // 往復の時間を測る。**遅れすぎている人には席を空けてもらう** (pong の枝)
      sendPing(room, now)
      // 切れた人の体をその場に残す。
      //
      // 位置は「届いたときに配る」形なので、送ってこなくなれば自然に止まり、
      // 相手の画面から消える。消えると**ブラウザを閉じるのが逃げ道**になる
      // (閉じれば消え、戻れば続きから)。最後のパケットを配り直して、
      // 撃てるし倒せる的として残す。
      //
      // 姿勢だけ away に差し替える。そのまま配ると、走っていた人がその場で
      // 走り続ける絵になる
      if (now - room.lastLimbo >= LIMBO_MS) {
        room.lastLimbo = now
        for (const player of room.players.values()) {
          // 的は切れない (接続を持たない)。ここは人の話
          if (player.bot || !isAwaitingReturn(player.life)) continue
          const last = sessionOf(player).lastPayload
          if (!last) continue
          const view = new DataView(last.buffer, last.byteOffset, last.byteLength)
          stampLocomotion(view, 'away')
          stampProtected(view, false)
          // 切れている間も体は残る。ステルスは今の状態で消し直す (切れる前に効いていた分を残さない)
          stampStealthed(view, isStealthed(room, player, now))
          relayState(room, player, last)
        }
      }

      // 待ち切った席を畳む。部屋が空になったらここで初めて部屋も消える
      for (const player of room.players.values()) {
        if (isAwaitingReturn(player.life) && lifeElapsed(player, now) >= RECONNECT_GRACE_MS) {
          // 待ち切っても戻らなかった。走っている試合を置いて消えたのと同じ
          if (room.phase === 'playing') recordSeat(room, player, true)
          room.players.delete(player.id)
          sessions.delete(player.id)
          // ここで初めて消してもらう。切れた時点では配らない —
          // 配ると受け取った側が実体を捨ててしまい、そのあと届く体を
          // 新品として作り直して状態を見失う
          broadcast(room, { type: 'leave', id: player.id })
        }
      }
      if (room.players.size === 0) {
        // **部屋ごと畳む。** 中に在った物 (手榴弾・クレイモア・落ちている武器) も
        // 一緒に消える。持ち主が部屋なので、掃除を書き忘れようがない
        rooms.delete(room.key)
        continue
      }

      updateMatch(room, now)
      // 手を挙げている味方どうしを結ぶ (server/link.ts)
      updateLinks(room, now)
      if (room.mode.selfTeam) {
        updateTargets(room, now)
        // 練習とタイムアタックの猫。自分で掛かって確かめる / 罠として置く。消えたら置き直す
        stockPracticeDolls(room, now)
      }
      // その部屋の水面。溺れの判定と手榴弾の沈みで同じ物を見る
      const water = waterOf(room.stage.name)
      relayClaymores(room)
      relayDecoys(room)
      // 置かれた猫。敵にも見せる。円に入った敵を釘付けにし、時間が来たら消す
      relayDolls(room)
      updateDolls(room, now)
      // 置かれた E LOCATOR。**飛ぶところを見ていない人にも見せる** (壊せるように)
      relayLocators(room)
      // 近くの敵の置き物・投げ物の気配 (AWARENESS)。**位置だけ、持つ人だけ**
      relayAwareness(room, now)
      // 誰かが decoy に触れたら揺らす。**申告は受けない** (嘘の合図が作れる)
      bumpDecoys(room, now)
      // 空のダンボールも同じ。触れたら一度揺れる (申告は受けない)
      bumpCboxes(room)
      // 構えて狙われている人が居れば、狙っている側を光らせる (TARGET ALERT Lv3)
      alertAims(room, now)
      for (const player of connected(room)) {
        /*
         * --- 時間で進む遷移 ---
         *
         * **決めるのはドメイン** (advanceLife)。尺も遷移先も遊びの数字なので、
         * ここは返ってきたことをやるだけ — 配るのも装備を配り直すのも権威の仕事。
         */
        // 復活の回数を使い切った人は倒れたまま (TSNE の lives)
        // 倒れたままの時間は、倒されるたびに延びる部屋がある (CAP。lifecycle.ts の downSeconds)
        const effect = advanceLife(player.life, lifeElapsed(player, now), canRespawn(player, livesOf(room.name)), downSeconds(player.deaths, room.mode.downGrows), SPAWN_PROTECT_SECONDS)
        if (effect?.kind === 'life') setLife(room, player, effect.to, now)
        else if (effect?.kind === 'spawn' && !holdsChoosing(room.phase)) spawn(room, player, now)

        /*
         * ここから下は**戦場に立っている人だけ** (眠り・スタミナ・溺れ)。
         *
         * canAct = spawning | alive。支度中・倒れている・位置がまだ届いて
         * いない人は、そもそも水に落ちようがないし手も動かない。
         */
        if (!canAct(player.life)) continue

        /*
         * --- 眠りから醒める ---
         *
         * 眠りが明けたらスタミナは満タンで起きる。**しばらく寝たのだから**、
         * 残ったまま起こすと起きた瞬間にもう一度眠らされる。
         */
        if (player.sleepUntil > 0 && now >= player.sleepUntil) {
          player.sleepUntil = 0
          player.stamina = MAX_STAMINA
          sendStamina(player)
        }

        /*
         * --- 屈んで待った分だけスタミナが戻る ---
         *
         * 体力の回復と同じ条件 (concentratingSince) を読む。**しゃがんで
         * 動いていない**間だけ進み、立っても歩いても 0 からやり直し。
         *
         * 減ったスタミナは手ブレと視界に効くので、戻せないと麻酔を 1 発
         * もらった時点でその命の間ずっと不利になる。戻す代償は時間と場所で、
         * 屈んでいる間は撃ち合いに出られない。
         *
         * **配るのは表示が変わるときだけ。** 体力と同じで、変わらない値を
         * 64Hz で流す意味が無い。
         */
        if (
          player.stamina < MAX_STAMINA &&
          player.sleepUntil === 0 &&
          player.concentratingSince > 0
        ) {
          const healed = recoverStamina(
            player.stamina,
            (now - player.concentratingSince) / 1000,
            TICK_MS / 1000,
          )
          if (healed !== player.stamina) {
            player.stamina = healed
            const shown = Math.ceil(healed)
            if (shown !== sessionOf(player).staminaShown) {
              sessionOf(player).staminaShown = shown
              sendStamina(player)
            }
          }
        }

        /*
         * --- 溺れる ---
         *
         * **水の上は歩けない。** 筏は水がアリーナ全体を覆っていて、歩ける
         * のは水に浮いている板の上だけ。落ちたら助からない。
         *
         * 縁で見えない壁に止めるより、落ちられて死ぬほうが「板の上だけが
         * 世界だ」と早く伝わる。**柵で落ちないようにするのが主で、これは
         * その外側の受け皿。**
         *
         * 位置はクライアントが持っているが、**溺れたかどうかはここで決める** —
         * 落ちたのに生きている、を申告できてしまうと柵の意味が無くなる。
         */
        if (
          room.phase === 'playing' &&
          canBeHurt(player.life) &&
          inWater(player.x, player.y, player.z, water)
        ) {
          applyBlastDamage(
            room, player, MAX_HEALTH,
            player.x, player.z, player.id, 'drown', false,
          )
          continue
        }

        // --- 回復 ---
        // 集中し続けた時間で買う。全快はせず、瀕死を脱するところまで。
        // 撃ち合いに負けた傷は残り、次の撃ち合いは不利なまま始まる。
        if (player.health <= 0 || player.health >= RECOVER_CAP) continue
        if (player.concentratingSince === 0) continue
        if (now - player.concentratingSince < RECOVER_DELAY * 1000) continue

        const healed = Math.min(RECOVER_CAP, player.health + (RECOVER_RATE * TICK_MS) / 1000)
        if (healed === player.health) continue
        player.health = healed

        // 回復そのものは毎刻み進めるが、配るのは表示が変わるときだけ。
        // 刻みを 64Hz に上げたぶんをそのまま流すと、回復中だけ通信が跳ね上がる。
        // 受け取る側は整数に丸めて出しているので、変わらない値を送る意味が無い。
        const shown = Math.ceil(player.health)
        if (shown === sessionOf(player).healthShown && player.health < RECOVER_CAP) continue
        sessionOf(player).healthShown = shown
        sendHealth(room, player, 0, false)
      }

      // --- 手榴弾 ---
      // 固定の刻みで解く。クライアントも同じ刻みで解くので軌道が一致する
      for (let i = room.grenades.length - 1; i >= 0; i--) {
        const nade = room.grenades[i]
        const steps = Math.max(1, Math.round(TICK_MS / 1000 / FIXED_STEP))
        // 水に落ちた手榴弾は沈む。**水面を跳ねて渡らない**
        for (let k = 0; k < steps; k++)
          stepProjectile(nade.body, room.stage.thrown, undefined, water)
        nade.fuse -= TICK_MS / 1000
        if (nade.fuse <= 0) {
          detonate(room, nade)
          // 置き物を壊す。クレイモアは誘爆し、DECOY は破れる (grenade.ts から引くと輪になるのでここで)
          if (room.phase === 'playing') blastPlaced(room, nade.body.x, nade.body.y, nade.body.z, BLAST_RADIUS)
          room.grenades.splice(i, 1)
        }
      }

      /*
       * --- E LOCATOR ---
       * 手榴弾と同じ刻みで飛ばす (クライアントも同じ刻みで解く)。止まったら
       * そこに居座って、1 秒ごとに周りの敵を暴く。爆ぜないので信管は無い。
       */
      stepLocators(
        room,
        now,
        (body) => stepProjectile(body, room.stage.thrown, undefined, water),
        Math.max(1, Math.round(TICK_MS / 1000 / FIXED_STEP)),
      )

      // クレイモア。前を敵が通ったら起爆する
      if (room.phase === 'playing') {
        // 起爆させるのも同じ顔ぶれ。**置いた本人が前を通れば起爆する。**
        // 壁の向こう・角の裏・別の階は反応しない (sensedBy)
        const tripped = (claymore: Claymore): boolean =>
          present(room).some(
            (p) =>
              canBeHurt(p.life) &&
              (p.id === claymore.owner || p.team !== claymore.team) &&
              sensedBy(claymore, p, TRIGGER_RANGE, TRIGGER_COS, headHeightOf(p), SENSE_HEIGHT, SENSOR_HEIGHT, room.stage.sight),
          )
        // **一覧から外してから起爆する。** 爆風が近くの物を誘爆させて一覧を
        // 書き換えるので、添字で回さずに毎回頭から探し直す
        for (;;) {
          const i = room.claymores.findIndex(tripped)
          if (i < 0) break
          const [claymore] = room.claymores.splice(i, 1)
          detonateClaymore(room, claymore!)
        }
      }
      const roomCost = performance.now() - roomStartedAt
      if (roomCost >= 1) roomCosts.push(`${room.key}(${room.stage.name} ${room.players.size}人) ${roomCost.toFixed(1)}ms`)
    }
  } catch (error) {
    console.error('[刻み] 例外。この刻みは捨てる', error)
  }
  /*
   * 重さを控える。**例外で抜けた刻みも数える** — 落ちた刻みだけ軽く見えると、
   * 詰まっているのに平均が下がる。
   */
  const cost = performance.now() - startedAt
  // 刻みそのものも内訳に入れる。CPU の使用量との差が「測っていない所」になる (slow.ts)
  noteWork('刻み', cost)
  if (cost >= SLOW_TICK_MS) {
    reportSlow('tick', () => `[刻み重い] ${cost.toFixed(1)}ms 内訳 ${roomCosts.join(' / ') || '-'} heap ${heapMb()}MB`)
  }
  tickCost.total += cost
  tickCost.count += 1
  if (cost > tickCost.worst) tickCost.worst = cost
  const at = Date.now()
  if (tickCost.windowFrom === 0) tickCost.windowFrom = at
  else if (at - tickCost.windowFrom >= 1000) {
    tickCost.average = tickCost.total / tickCost.count
    tickCost.lastWorst = tickCost.worst
    tickCost.total = 0
    tickCost.count = 0
    tickCost.worst = 0
    tickCost.windowFrom = at
  }
}, TICK_MS)

/**
 * 認証の発行元。設定が無ければ起動しない。
 *
 * 「設定が無ければ素通し」にすると、設定を書き忘れた本番が黙って
 * 誰でも入れる状態で立ち上がる。落ちるほうが安全。
 */
const AUTH_URL = process.env.SUPABASE_URL ?? ''
/**
 * 署名を確かめずに ID を名乗れる入口。**明示的に立てたときだけ**開く。
 *
 * 試験用。アカウントを人数分作らずに、遮蔽や当たり判定を確かめられるようにする。
 */
const TEST_AUTH = process.env.MGO2_TEST_AUTH === '1'
if (TEST_AUTH) {
  console.warn('⚠ MGO2_TEST_AUTH=1 — 署名を確かめずに ID を名乗れる。試験用')
}
// 署名を確かめるのに要る。**試験用の入口を開けているときは要らない** —
// そちらは token を見ないので、公開鍵を取りに行く先も要らない。
//
// ここで落ちると、.env の無い環境 (CI) では起動すらできない。手元では bun が
// cwd の .env を勝手に読むので気づけず、CI でだけ「サーバーが起きない」になった。
if (!AUTH_URL && !TEST_AUTH) {
  console.error('SUPABASE_URL が無い。.env を読ませて起動する:\n  bun run serve')
  process.exit(1)
}

async function resolveIdentity(url: URL): Promise<Identity | null> {
  const token = url.searchParams.get('token')
  if (token) {
    const identity = await verifyToken(token, AUTH_URL)
    if (!identity) console.warn('[認証] token を確かめられない')
    return identity
  }

  if (TEST_AUTH) {
    const id = url.searchParams.get('id')
    return id ? { subject: id } : null
  }
  return null
}

/** 一覧を取りに来るのは別のポートで動いている画面。読み取りだけなので開けてよい */
const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'content-type',
}


/**
 * 前回の選択を席へ載せ直す。**待たせない。**
 *
 * スキルは試合が始まる前にしか選べないので、走っている試合へ入ってきた人は
 * 選ぶ窓の外に居る。本人に申告させると劣勢の側を見てから組み替えられるので、
 * 前回の選択をサーバーが持ってくる (server/skills.ts)。
 *
 * 入室は先に済ませて、届いたときに載せる。DB が遅くても落ちても、**空のまま
 * 遊べる**状態は壊さない。
 *
 * **既に選んでいたら上書きしない。** 支度の間に選び直した人の選択が、遅れて
 * 届いた読み出しで巻き戻る — 支度は数秒あるので、実際に起こり得る順番。
 */
function restoreSkills(player: MatchPlayer): void {
  void loadSkills(player.id).then((skills) => {
    if (costOf(player.skills) > 0) return
    player.skills = skills
    sendSkills(player)
  })
}

/**
 * いま効いているスキルを本人へ返す。
 *
 * **選んでいない人にも要る。** 途中参加した人は窓の外に居るので、前回の選択を
 * サーバーが持ってくる — 何が効いているかを画面に出すには、こちらから知らせる
 * しかない。
 */
function sendSkills(player: MatchPlayer): void {
  sessionFor(player)?.socket.send(
    JSON.stringify({ type: 'skills', skills: player.skills } satisfies ServerMessage),
  )
}

/**
 * 届いた 1 通を捌く。
 *
 * **本体を関数に出してある。** 呼ぶ側 (websocket.message) が try で包むため —
 * 1 通の例外でプロセスが落ちると、その部屋どころか**全部屋の全員が切れる**。
 */
function handleMessage(
  socket: Bun.ServerWebSocket<Client>,
  raw: string | Buffer | Uint8Array | ArrayBuffer,
): void {
  const room = rooms.get(socket.data.roomKey)
  const player = room?.players.get(socket.data.id)
  if (!room || !player) return
  /*
   * **今の接続から来たものだけ受ける。** 同じ id で繋ぎ直しても、古い接続は
   * 閉じられるまで送ってくる (別のタブを開いたまま、など)。受けていた頃は、
   * 古いタブの止まった位置が席を握り、今の画面の位置は全部「跳んだ」で
   * 弾かれて、敵の画面にはずっと映らなかった (2026-11-05 本人「同じ試合に
   * 居るはずなのに敵が見当たらない」。/health で却下 2 万回・通が 2 倍)
   */
  if (sessions.get(player.id)?.socket !== socket) return

  // 位置だけ 2 進。数が桁違いに多いので、ここだけ詰めてある
  if (raw instanceof ArrayBuffer || ArrayBuffer.isView(raw)) {
    receiveSnapshot(room, player, raw)
    return
  }

  let message: ClientMessage
  try {
    message = JSON.parse(String(raw))
  } catch {
    // 壊れた 1 通で対戦が止まる理由はない
    return
  }

  switch (message.type) {
    case 'join':
      player.name = message.name
      // 所属と席番号を足してから配る。本人が名乗った内容をそのまま流さない
      broadcast(
        room,
        { ...message, team: player.team, slot: player.slot },
        player.id,
      )
      break

    case 'damage':
      // 送り主を信じない。名乗った ID ではなく接続の ID を使う。
      {
        const hurt = applyDamage(room, player, { ...message, id: player.id })
        // **仰け反れば手が緩む。** 落とすのは武器の側の仕事
        const victim = room.players.get(message.target)
        if (hurt.letGo && victim) dropGrenade(room, victim)
      }
      break

    case 'state':
      // 位置は 2 進でしか受け取らない。
      //
      // JSON で来たものをここで捨てないと、下の default に落ちて
      // **遮蔽の判定を通さずに全員へ配られる**。見えない相手の位置を
      // 配らない、という仕掛けが丸ごと迂回できてしまう。
      return

    case 'grenade':
      throwGrenade(room, player, message)
      break

    /*
     * E LOCATOR を投げた。**手榴弾と同じ扱い** — 向きだけ受け取って、
     * 位置も初速もこちらで作る (捏造した初速で地図の反対側へ置けないように)。
     */
    case 'locator':
      throwLocator(room, player, message)
      break

    case 'loadout':
      // **選んだ物をそのまま書き込まない。** 表に無い名前を名乗られたら弾く
      // (弾いた先で weaponOf が undefined を返し、判定ごと壊れる)
      if (
        !chooseLoadout(
          player,
          message.primary,
          message.support,
          canChoose(player.life),
          // その部屋 (と側) に持ち込める物だけ。**申告は信じない**
          primariesOf(room.name, sideOf(room, player.team)),
          message.secondary,
          secondaryOf(room.name, sideOf(room, player.team)),
          supportsOf(room.name, sideOf(room, player.team)),
          secondariesOf(room.name, sideOf(room, player.team)),
        )
      ) {
        reject(
          player,
          `選べない装備 (${message.primary} / ${message.secondary ?? '-'} / ${message.support})`,
        )
      }
      break

    /*
     * スキルを選び直した。**窓が閉じていたら黙って弾く。**
     *
     * 通っても弾いても、**いま効いている物を返す**。弾いたときに何も返さないと、
     * 送った側の画面だけが選び直したつもりで残る (途中参加した人には窓が
     * 最初から閉じているので、これは普通に起きる)。
     */
    case 'skills': {
      const before = JSON.stringify(player.skills)
      if (!chooseSkills(player, message.skills, room.phase, room.mode, room.round)) {
        reject(player, `選べないスキル (${JSON.stringify(message.skills)})`)
      }
      /*
       * **通った選択はその場で残す。**
       *
       * 長らく試合が始まった瞬間に 1 回だけ書いていた。選べる窓が閉じる瞬間
       * なので 1 か所で足りる、という理屈だったが、**練習の部屋は試合が
       * 終わらない** (room.ts の tickets: false)。始まりが一度しか来ないので、
       * そこで選び直した分は永久に書かれず、繋ぎ直すたびに未選択に戻っていた。
       *
       * 変わっていないなら書かない。段を触るたびに送られてくるので、
       * 同じ物を書き直す往復だけが増える。
       */
      if (JSON.stringify(player.skills) !== before) saveSkills(player.id, player.skills)
      sendSkills(player)
      break
    }

    // 支度ができた。ここで初めて戦場へ出す。
    //
    // 湧く時刻を本人に握らせる。自動で湧かせていた頃は、選んでいる途中で
    // 湧いて装備画面が消えていた。ただし早く選んだぶん早く戻れる、には
    // しない (CHOOSE_FLOOR)。選ぶのが速いことは腕前ではない
    case 'spawn':
      if (canChoose(player.life) && lifeElapsed(player, Date.now()) >= CHOOSE_FLOOR_MS) {
        spawn(room, player)
      }
      break

    // タイムアタックの再挑戦。的を全部起こして赤のトーチカで湧き直す (タイムアタックの部屋だけ)
    case 'retry':
      retryCourse(room, player)
      break

    // 自分から部屋を出た。**戻りを待たない。**
    //
    // 席を空けて待つのは「うっかり切れた人が戻ってこられるように」で、
    // 出ると決めた人には要らない。待つと、残った側は居ない相手を相手に
    // 最大 30 秒立たされる (試合は続いているのに誰も来ない)。
    case 'claymore':
      placeClaymore(room, player)
      break

    case 'decoy':
      placeDecoy(room, player, Date.now())
      break

    case 'doll':
      placeDoll(room, player)
      break

    /*
     * ナイフを振った。**風船なので刃でも割れる。**
     *
     * 送られてくるのは「振った」だけ。**どこで振ったかはこちらが持っている**
     * ので、位置も向きも聞かない (server/arms/decoy.ts の stabHitsDecoy)。
     *
     * 撃って割ったときと同じに晒す。**歩いて確かめに行っても代償は同じ** —
     * 近づいた分だけ確実に見分けられるので、そこは腕前として残す。
     */
    // CQC を掛けた。掛かるかはこちらが決める (server/damage.ts)
    case 'cqc':
      applyCqc(room, player, message.target)
      break

    case 'stab':
      // 刃でも壊せる。**歩いて壊しに行けることが、この道具の裏側**
      stabHitsLocator(room, player)
      for (const decoy of stabHitsDecoy(room, player, Date.now())) {
        const owner = room.players.get(decoy.owner)
        if (!owner || owner.id === player.id) continue
        if (!hostileToOwner(room, decoy.team, player)) continue
        // 輪郭ではなく気配。罠に掛けただけで撃つ準備まで済ませない
        revealTo(room, player, owner, DECOY_SENSE_SECONDS)
      }
      break

    /*
     * 落ちた。**量はこちらで決める** — 速さだけ受け取って共有の式に通す。
     * 量を送らせると好きな値を申告できる。
     *
     * 手柄は誰にも付かない。自分でやったことなので自死に数える
     * (爆風で自分の手榴弾に巻き込まれたときと同じ扱い)。
     */
    /*
     * 武器を地面へ置く。
     *
     * **持ち物を持っているのはクライアント側**なので、何を置いたかは
     * 申告してもらう。こちらは「その銃のレプリカを捨てる」だけ — 繋ぎ直した
     * ときに、置いたはずの銃が戻ってきては困る。
     */
    case 'drop':
      dropWeapon(room, player, message)
      break

    /**
     * 拾う。**どれを拾うかはこちらが決める** (一番近い物)。
     *
     * 位置を持っているのはサーバーなので、離れた所の物を指して
     * 「拾った」と言われても通らない。
     */
    case 'pickup':
      pickUp(room, player)
      break

    case 'fall': {
      if (room.phase !== 'playing') break
      if (!canBeHurt(player.life)) break
      // 速さそのものも信じ切らない。落ちきる前に着地を申告しても
      // 上限を超えた分は効かない
      const amount = fallDamage(Math.min(message.speed, MAX_FALL_SPEED))
      if (amount <= 0) break
      const hurt = applyBlastDamage(
        room, player, amount,
        player.x, player.z, player.id, 'fall', false,
      )
      // 落ちて倒れたら、握っていた物は足元へ
      if (hurt.letGo) dropGrenade(room, player)
      break
    }
    case 'leave':
      leaveRoom(room, player)
      return

    case 'shot': {
      /*
       * **撃てない物を持っている間の射撃は弾く。**
       *
       * 手榴弾やナイフに持ち替えている間は引き金が効かない、というのが
       * 持ち替えの代償 (docs/design.md の 5)。手元でそう作っても、申告は
       * 別に送れるので、こちらでも見る。
       *
       * 空の弾倉と違って**通信のずれで正当な 1 発が消える心配が無い**。
       * 持ち替えは位置と同じ流れで届くので、撃った瞬間の状態と揃っている。
       */
      if (!HELD[player.held]?.shoots) break
      /*
       * 弾を 1 発減らす。**数を持っているのはこちら** (MatchPlayer.inventory)。
       *
       * **空でも拒否はしない。** 空撃ちの音は押した瞬間に要るので、
       * 鳴らす判断はクライアントに置いてある。ここで拒むと、通信のずれで
       * 正当な 1 発が消える。
       *
       * 数が権威になったので、拒む形にはいつでも移せる (damage の側で
       * 残弾を見る)。移すなら、ずれたときに**サーバーの数を配り直す**道が
       * 先に要る — いまは繋ぎ直したときにしか返していない。
       */
      player.inventory.spendGun(player.weapon)
      // 弾道の上にクレイモアがあれば起爆する
      shotHitsClaymore(room, message.from, message.to)
      /*
       * 弾道の上に E LOCATOR があれば壊れる。**晒しはしない。**
       *
       * decoy と違って、壊した側に代償は無い。あちらは「撃たせる」のが仕事
       * なので撃った人が晒されるが、こちらは**壊されるのが仕事の裏側**で、
       * 壊しに行くこと自体が既に位置を晒す動き (近づく・音を出す) になる。
       */
      shotHitsLocator(room, message.from, message.to)
      // 弾道の上に猫があれば壊れる。釘付けの人も解ける
      shotHitsDoll(room, message.from, message.to)
      // 弾道のそばに TARGET ALERT (Lv2 以上) の人が居れば、撃った側が光る
      alertShot(room, player, message.from, message.to, Date.now())
      /*
       * 弾道の上に decoy があれば割れる。**割った本人の位置が漏れる。**
       *
       * 晒す先は置いた人 (の陣営)。置いた人が抜けていても、置いた物は
       * 残っている — その場合は晒す相手が居ないので何も起きない。
       *
       * **自分の物と味方の物では晒さない。** 味方を晒す道具にはしない。
       */
      for (const decoy of shotHitsDecoy(room, message.from, message.to, Date.now())) {
        const owner = room.players.get(decoy.owner)
        if (!owner || owner.id === player.id) continue
        if (!hostileToOwner(room, decoy.team, player)) continue
        // 輪郭ではなく気配。罠に掛けただけで撃つ準備まで済ませない
        revealTo(room, player, owner, DECOY_SENSE_SECONDS)
      }
      // 銃声だけは扱いが違う。
      //
      // 曳光を描くには銃口の座標が要るが、それは「どこに居るか」そのもの。
      // 姿が見えている相手にだけ座標を渡し、見えない相手には音として配る。
      // 銃声は遠くまで届く設計なので位置がおおよそ漏れるのは想定内だが、
      // 座標は耳より精度が高い。
      relayShot(room, player, message)
      break
    }

    /*
     * 名簿をくれ、と言われた。**その人にだけ返す。**
     *
     * 取りこぼしに気づいたクライアントが頼んでくる。来なければまた頼んで
     * くるので、こちらは受けたら返すだけでよい — 届いたかを覚えない。
     */
    case 'refetchRoster':
      sessionOf(player).socket.send(JSON.stringify(rosterMessage(room)))
      break

    // 装填が**終わった**。尺はクライアントが持っているので、
    // こちらは移すだけでよい
    case 'reload':
      player.inventory.reloadGun(message.weapon)
      break

    /*
     * 支度が済んだ / まだ。**準備の段階でしか意味を持たない。**
     *
     * 走っている試合の最中に押されても無視する。押した本人の画面が閉じる
     * わけでもないので、黙って捨ててよい。
     *
     * 名簿を配り直すのは、**誰を待っているかが全員に見える**必要があるから。
     */
    /*
     * 補給。**自分の陣営の基地の上で、生きている間だけ。** 個人戦はどの基地でもよいが、
     * 同じ基地では続けて補給できない (soloSupplyBase)。
     *
     * 位置は届いている物 (検算済み) を見る。通ったら self をすぐ返す (次の定期便を待たせない)。
     */
    case 'resupply': {
      if (!canAct(player.life)) break
      const now = Date.now()
      if (now - sessionOf(player).resuppliedAt < RESUPPLY_COOLDOWN_MS) break
      // 基地は書き出した json を優先。無ければ表の値
      const bases = { ...STAGES[room.stage.name].bases, ...room.stage.bases }
      if (room.mode.teams) {
        // 後半は陣地が入れ替わる (前後半の部屋)。補給できるのはいま使っている基地
        if (!atBase(player.x, player.y, player.z, bases[homeOf(room, player.team)])) break
      } else {
        // 個人戦はどの基地でも。ただし前に補給した基地は続けて使えない
        const at = soloSupplyBase(player.x, player.y, player.z, bases, sessionOf(player).lastSupplyBase)
        if (!at) break
        sessionOf(player).lastSupplyBase = at
      }
      sessionOf(player).resuppliedAt = now
      resupply(player)
      // support を持たない部屋は補給でも増やさない
      if (supportsOf(room.name).length === 0) player.grenades = 0
      const ammo = player.inventory.ammoTable()
      const session = sessionOf(player)
      session.socket.send(
        JSON.stringify({
          type: 'self',
          health: player.health,
          magazine: ammo.magazine,
          reserve: ammo.reserve,
          grenades: player.grenades,
        } satisfies ServerMessage),
      )
      session.socket.send(JSON.stringify({ type: 'resupplied' } satisfies ServerMessage))
      break
    }

    case 'ready':
      if (room.phase !== 'ready') break
      if (player.ready === message.ready) break
      player.ready = message.ready
      broadcast(room, rosterMessage(room))
      break

    /*
     * ping の打ち返し。**中継しない。**
     *
     * 測るのはこの接続の遅れだけで、他の人には関係が無い。既定の枝へ落ちると
     * 全員へ流れる (型がそれを教えてくれた)。
     */
    case 'pong': {
      const session = sessionOf(player)
      // 投げていない ping への返事は捨てる。時刻を差し替えて短く見せられる
      if (session.pingAt === 0 || message.at !== session.pingAt) break
      session.pingAt = 0
      if (recordLag(session.lag, Date.now() - message.at)) {
        /*
         * **続けて遅れている人には席を空けてもらう。**
         *
         * その人の回線が悪いという話では済まない — 遅れている人が居ると、
         * 撃ち合いが読み合いとして成立しなくなる (domain/match/lag.ts)。
         *
         * 理由を添えて閉じる。黙って切ると、繋ぎ直しては切られるを
         * 繰り返すことになる。
         */
        console.warn(`[遅延] ${player.name} を切る rtt=${Math.round(session.lag.rtt)}ms`)
        session.socket.close(LAG_CLOSE_CODE, '通信の遅れが大きすぎます')
      }
      break
    }

    // 画面が詰まった。**ログに書くだけ** (遅延で切る前に何が起きていたかを後で読む)
    case 'slowFrame': {
      const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : -1)
      // 画面から来た文字なので、種類の名前の形 (英字) だけを数を絞って書く
      const recent = Array.isArray(message.recent)
        ? message.recent.filter((t): t is string => typeof t === 'string' && /^[A-Za-z]{1,32}$/.test(t)).slice(0, 16)
        : []
      console.warn(
        `[重い] ${player.name} ${n(message.ms)}ms 位置 (${n(message.x)}, ${n(message.z)}) 向き ${n(((message.yaw as number) * 180) / Math.PI)}° ` +
          `描画 ${n(message.draws)} 回 / ${n(message.triangles)} 三角 heap ${n(message.heap)}MB ステージ ${room.stage.name}` +
          (recent.length > 0 ? ` 直前 ${recent.join(',')}` : ''),
      )
      break
    }

    /*
     * 眠っている間にもがいた (domain/player/stamina.ts の struggle)。**削る量も上限もここで決める。**
     * 画面が送るのはもがいた量だけ。起きる時刻が変わったら本人に知らせる (起きるのは本人の画面)
     */
    case 'struggle': {
      if (room.phase !== 'playing') break
      const now = Date.now()
      if (!isAsleep(player.sleepUntil, now)) break
      const next = struggle(player, Number(message.units), player.wakeFloor, now)
      if (next.sleepUntil === player.sleepUntil) break
      player.sleepUntil = next.sleepUntil
      player.struggleAt = next.struggleAt
      sendStamina(player)
      break
    }

    /*
     * 眠っている人を叩いた (domain/player/stamina.ts の pat)。**眠っているか・手が届くかは
     * ここで見る** (画面の言い分は信じない)。1 回で 20 秒縮める — 明けたら、次の刻みで
     * スタミナを満たして本人に知らせる (眠りから醒める所と同じ道)
     */
    case 'pat': {
      if (room.phase !== 'playing') break
      const now = Date.now()
      const target = typeof message.target === 'string' ? room.players.get(message.target) : undefined
      if (!target || target === player || !canAct(player.life) || isAsleep(player.sleepUntil, now)) break
      // **敵でも起こせる** (本人 2026-10-19「味方も敵も両方起こせるべき」)。起こすかどうかは叩く側が選ぶ
      if (!isAsleep(target.sleepUntil, now)) break
      // 位置は送られてきた姿の控え。届くまでの遅れぶん少し甘く見る
      if (Math.hypot(target.x - player.x, target.z - player.z) > PAT_RANGE + 0.75) break
      const next = pat(target, now, patSeconds(player.skills))
      if (next.patAt === target.patAt) break
      target.sleepUntil = next.sleepUntil
      target.patAt = next.patAt
      // 起きる時刻が早まった。本人の画面の数え直しのため知らせる (起きるのは次の刻みで同じ道)
      sendStamina(target)
      break
    }

    // 遅れの兆し。**ログに書くだけ。** 切る前の 10 秒に画面がどうだったかを、切られて読み直す前に聞いておく
    case 'lagReport': {
      const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : -1)
      console.warn(
        `[遅れ] ${player.name} rtt=${n(message.rtt)}ms 直近 10 秒: ${n(message.frames)} コマ 中央 ${n(message.p50)}ms 9 割 ${n(message.p90)}ms ` +
          `最長 ${n(message.max)}ms (100ms 超 ${n(message.over100)} 回) heap ${n(message.heapMin)}〜${n(message.heapMax)}MB ` +
          `描画 ${n(message.draws)} 回 / ${n(message.triangles)} 三角 位置 (${n(message.x)}, ${n(message.z)}) ` +
          `向き ${n(((message.yaw as number) * 180) / Math.PI)}°${message.hidden === true ? ' 裏のタブあり' : ''} ステージ ${room.stage.name}`,
      )
      break
    }

    // スタンナイフの放電。見た目と音だけ。**名乗りは信じず**送り主の id を付けて流す
    case 'zap':
      if (!canAct(player.life)) break
      broadcast(room, { type: 'zap', id: player.id }, player.id)
      break

    case 'voice': {
      // 定型文のボイス。表に無い物と連打は捨て、名前と所属を足して全員へ (本人にも)
      if (!voiceLine(message.line)) break
      const now = Date.now()
      if (now - (lastVoiceAt.get(player.id) ?? 0) < VOICE_COOLDOWN * 1000) break
      lastVoiceAt.set(player.id, now)
      broadcast(room, { type: 'voice', id: player.id, line: message.line, name: player.name, team: player.team })
      break
    }

    // ターゲット (TSNE) を落とした。運んでいる本人だけが落とせる (server/target.ts)
    case 'dropTarget':
      if (dropTsneTarget(room, player, Date.now())) broadcast(room, matchState(room))
      break

    /*
     * ローリングの体当たり。**スタミナと転倒はこちらで決める** (damage.ts の applyRoll)。
     * 押しのけ (立っている相手) だけは今まで通り流す — 位置を動かすのは押された本人
     */
    case 'knock': {
      const victim = room.players.get(message.hit)
      if (victim && applyRoll(room, player, victim)) broadcast(room, message, player.id)
      break
    }

    default:
      // 見た目のものは中身を見ずに流す
      broadcast(room, message, player.id)
  }
}

/**
 * 刻みの重さと持ち物。**追いついているかはここでしか見えない。**
 *
 * 1 回 15.6ms を超えたら次を押している。人数を増やしたときに、どこで
 * 詰まり始めるかを読むために出す。heap は履歴の作り直しが効くところ。
 * 名前も位置も入らないので、外にも返してよい (tools/measure/load.ts が 1 行目を読む)
 */
function tickLine(): string {
  const heap = Math.round(process.memoryUsage().heapUsed / 1024 / 1024)
  return (
    `刻み 平均 ${tickCost.average.toFixed(2)}ms / 最悪 ${tickCost.lastWorst.toFixed(2)}ms ` +
    `(上限 ${TICK_MS.toFixed(1)}ms)  heap ${heap}MB\n`
  )
}

/** 部屋に席を持っている人の数 (的は数えない) */
function connectedCount(room: RoomWorld): number {
  let count = 0
  for (const player of room.players.values()) if (!player.bot) count++
  return count
}

/** /health の詳しい行を返してよいか。Caddy を通っていない (X-Forwarded-For が無い) 手元からの問い合わせだけ */
function healthDetailAllowed(request: Request, server: { requestIP(request: Request): { address: string } | null }): boolean {
  if (request.headers.has('x-forwarded-for') || request.headers.has('forwarded')) return false
  const address = server.requestIP(request)?.address ?? ''
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1'
}

/** ボイスを最後に言った時刻 (id → ms)。間隔で連打を弾く */
const lastVoiceAt = new Map<string, number>()

const server = Bun.serve<Client>({
  port: PORT,

  fetch(request, server) {
    // 同期で走った分だけ測る (待っている間は CPU を使わない)。刻みが遅れた時の内訳 (slow.ts の noteWork)
    const workAt = performance.now()
    const out = (async () => {
    const url = new URL(request.url)

    // ブラウザは別のポート (Vite) から一覧を取りに来る
    if (request.method === 'OPTIONS') return new Response(null, { headers: CORS })

    if (url.pathname === '/health') {
      /*
       * **外からは数だけ。** 詳しい行は名前・位置・誰が誰を見ているかまで出すので、外に開けると
       * そのまま壁越しの透視になる (2026-11-03 のレビュー)。Caddy を通った知らせには必ず
       * X-Forwarded-For が付くので、それが無く、かつ手元 (loopback) から来たものだけに詳しく返す —
       * 箱の上で SSH から curl localhost:8787/health と、試験のサーバー
       */
      if (!healthDetailAllowed(request, server)) {
        const summary = [...rooms]
          .map(([name, room]) => `${name}: [${room.phase}] 青 ${room.blue} - 赤 ${room.red}  ${connectedCount(room)} 人`)
          .join('\n')
        return new Response(`ok\n${tickLine()}${summary}\n`, {
          headers: { 'content-type': 'text/plain; charset=utf-8' },
        })
      }
      const lines = [...rooms].map(
        ([name, room]) =>
          `${name}: [${room.phase}] 青 ${room.blue} - 赤 ${room.red}  残り ${Math.max(0, Math.round((room.endsAt - Date.now()) / 1000))}s\n` +
          [...room.players.values()]
            .map(
              (p) =>
                `  ${p.team === 'blue' ? '青' : '赤'} ${p.name} (${Math.ceil(p.health)})` +
                // 通信の様子。姿が出ない相手が居るときはここを先に見る。
                // 64 通/秒 から落ちていれば途切れがち (1 通/秒 まで落ちて
                // いれば、その人のタブが裏に回っている)。時計差が大きければ
                // 時計の合っていない機械が混ざっている
                ((sessionFor(p)?.packetGap ?? 0) > 0
                  ? ` ${(1000 / (sessionFor(p)?.packetGap ?? 1)).toFixed(1)}通/秒 時計差 ${((sessionFor(p)?.clockSkew ?? 0) / 1000).toFixed(2)}s`
                  : '') +
                // 記録に残る分。数えられているかをここで見られる
                ` ${p.kills}/${p.deaths}` +
                (p.headshots > 0 ? ` HS${p.headshots}` : '') +
                (p.headDeaths > 0 ? ` 被HS${p.headDeaths}` : '') +
                (p.suicides > 0 ? ` 自爆${p.suicides}` : '') +
                (Object.keys(p.killsByWeapon).length > 0
                  ? ` [${Object.entries(p.killsByWeapon)
                      .map(([id, n]) => `${id}:${n}`)
                      .join(' ')}]`
                  : '') +
                ((sessionFor(p)?.rejected ?? 0) > 0
                  ? ` 却下 ${sessionFor(p)?.rejected} (${sessionFor(p)?.lastReject})`
                  : '') +
                ` [${p.life}]` +
                /*
                 * 位置と姿勢。**「見えない」を突き合わせるのに要る。**
                 *
                 * 画面に映らない相手が居るとき、サーバーがその人をどこに
                 * 居ると思っているかが分からないと、判定を疑うしかない。
                 */
                ` @(${p.x.toFixed(1)}, ${p.y.toFixed(1)}, ${p.z.toFixed(1)}) ${p.locomotion}` +
                // 視点の向き (度)。狙っている線を手元で引き直すのに要る
                ` 向き ${((p.cameraYaw * 180) / Math.PI).toFixed(0)}°/${((p.pitch * 180) / Math.PI).toFixed(0)}°` +
                (p.aiming ? ' 構え' : '') +
                /*
                 * 誰が見えているか (サーバーの判定)。敵だけ。
                 *
                 * 光っている (exposed / glowing) 分は含めない — ここは
                 * **遮蔽の判定そのもの**を読むための行。
                 */
                (onBattlefield(p.life)
                  ? [...room.players.values()]
                      .filter((q) => q.id !== p.id && isHostile(room.mode, p, q) && onBattlefield(q.life))
                      .map((q) => ` 見${seesPlayer(room, p, q, Date.now()) ? '○' : '×'}${q.name}`)
                      .join('')
                  : ''),
            )
            .join('\n'),
      )
      /*
       * 刻みの重さと持ち物。**追いついているかはここでしか見えない。**
       *
       * 1 回 15.6ms を超えたら次を押している。人数を増やしたときに、どこで
       * 詰まり始めるかを読むために出す。heap は履歴の作り直しが効くところ。
       */
      return new Response(`ok\n${tickLine()}${lines.join('\n')}\n`, {
        headers: { 'content-type': 'text/plain; charset=utf-8' },
      })
    }

    // --- 練習で入る部屋 ---
    // 手元のサーバーなら検証場 (foxtrot)、公開のサーバーは更地の練習場 (golf)。画面の /training が訊く
    if (url.pathname === '/training') {
      const room = isRoomOpen('foxtrot', LOCAL_ROOMS) ? 'foxtrot' : 'golf'
      return Response.json({ room }, { headers: CORS })
    }

    // --- 部屋の一覧 ---
    if (url.pathname === '/rooms') {
      // 返す形は src/application/protocol/types.ts の RoomSummary。画面側も同じ宣言を読む。
      // satisfies なので、増やしても減らしてもここで落ちる
      const summaries = ROOM_NAMES.filter((name) => isRoomOpen(name, LOCAL_ROOMS) && !ROOMS[name].unlisted).map((name) => {
        const room = rooms.get(name)
        const here = room ? connected(room) : []
        return {
          name,
          // **どのルールの部屋かを一覧で見せる。** 入ってから分かるのでは遅い
          mode: ROOMS[name].mode,
          label: MODES[ROOMS[name].mode].label,
          active: MODES[ROOMS[name].mode].active,
          // 部屋の覚え書き。**ルールの名前だけでは伝わらないこと**
          note: ROOMS[name].note,
          players: here.length,
          capacity: ROOM_CAPACITY,
          phase: room?.phase ?? 'waiting',
          // 誰が居るか。入る前に見せる
          roster: here.map((p) => ({ id: p.id, name: p.name, team: p.team })),
          // CAP は残機ではなくカウント (残り秒)
          blue: room?.capture ? Math.ceil(room.capture.count.blue / 1000) : (room?.blue ?? 0),
          red: room?.capture ? Math.ceil(room.capture.count.red / 1000) : (room?.red ?? 0),
          // 残り時間はこちらで秒に直す。時計を合わせる話を持ち込まない
          remaining: room?.endsAt ? Math.max(0, Math.round((room.endsAt - Date.now()) / 1000)) : 0,
          // どこで遊ぶか、回すのか固定か。部屋がまだ無ければ回し順の先頭 (最初の試合)
          stage: room?.stage.name ?? ROOMS[name].stages.stages[0]!,
          stages: ROOMS[name].stages.stages,
          order: ROOMS[name].stages.order,
        } satisfies RoomSummary
      })
      return Response.json(summaries, { headers: CORS })
    }

    // 誰なのかを決める。
    //
    // token があれば署名を検証して、そこから ID を導く。名乗った ID は使わない。
    // 認証を設定していない環境 (LAN で遊ぶだけ) では今までどおり名乗らせる。
    // 遊ぶのに外部サービスが要る状態にはしない。
    const identity = await resolveIdentity(url)

    // 部屋は決まったものだけ。知らない名前で新しく作らせない
    const name = url.searchParams.get('room') ?? ROOM_NAMES[0]
    if (!isRoomName(name) || !isRoomOpen(name, LOCAL_ROOMS)) return new Response('そんな部屋は無い', { status: 404 })

    /*
     * token を出してきたのに確かめられない (切れている)。**一度受けて、符号を
     * 付けて閉じる。** 401 で断ると WebSocket には理由が乗らず、画面は「落ちた」
     * と同じ扱いで繋ぎ直し続ける — 部屋に居るつもりで、サーバーには居ない。
     * 符号 (AUTH_CLOSE_CODE) を受けた画面は部屋の一覧へ戻る。
     */
    if (!identity && url.searchParams.get('token')) {
      const upgraded = server.upgrade(request, {
        data: { id: '', room: name, roomKey: name, reject: 'auth' } satisfies Client,
      })
      return upgraded ? undefined : new Response('誰なのか分からない', { status: 401 })
    }
    if (!identity) return new Response('誰なのか分からない', { status: 401 })

    // まだ開けていないルール。**一覧には出すが繋がせない** —
    // 何を作れば開くかが見える形にしておきたい (TSNE は非殺傷武器が要る)
    if (!modeOf(name).active) {
      return new Response('この部屋はまだ開いていない', { status: 503 })
    }

    /*
     * 自分だけの練習部屋 (?private=1)。**1 人で的と遊ぶ部屋 (練習・タイムアタック) に限る** — 対戦の部屋を人ごとに
     * 割ったら対戦にならない。鍵を人ごとに分けるだけで、ルールと地形は同じ部屋の物
     */
    const roomKey =
      url.searchParams.get('private') === '1' && modeOf(name).selfTeam !== undefined
        ? privateRoomKey(name, identity.subject)
        : name

    // 満員。ただし席を持っている本人 (繋ぎ直し) は通す
    const existing = rooms.get(roomKey)
    const seated = existing?.players.has(identity.subject) ?? false
    if (!seated && existing && connected(existing).length >= ROOM_CAPACITY) {
      return new Response('満員', { status: 503 })
    }

    const upgraded = server.upgrade(request, {
      data: {
        id: identity.subject,
        name: identity.name,
        room: name,
        roomKey,
      },
    })
    return upgraded ? undefined : new Response('WebSocket でつないでほしい', { status: 426 })
    })()
    noteWork(`HTTP ${new URL(request.url).pathname}`, performance.now() - workAt)
    return out
  },

  websocket: {
    open(socket) {
      const workAt = performance.now()
      ;(() => {
      // 認証の切れた接続。席は作らず、符号を付けて閉じる (fetch の註釈)
      if (socket.data.reject === 'auth') {
        socket.close(AUTH_CLOSE_CODE, '認証の期限切れ')
        return
      }
      /*
       * 別の部屋に席が残っていたら畳む。**1 人が持てる接続は 1 本。**
       *
       * 接続の帳簿は**人の id で引く** (sessions)。別の部屋に席が残っていると、
       * そちらの席から引いた接続が**いま遊んでいる部屋の接続**になる — つまり
       * 前の部屋の試合状況が、いまの画面へ配られる。
       *
       * 実際に出た形: 商店街を抜けて筏へ入った人の画面で、STANDBY (前の部屋は
       * まだ人待ち) と試合中が交互に出た。位置も点数も正しいのに、試合の段階
       * だけが 2 つの部屋から届いていた。
       *
       * 猶予 (30 秒) は「うっかり切れた人が戻ってこられるように」であって、
       * **別の部屋へ移った人の席を取っておくためではない。**
       */
      for (const [name, other] of rooms) {
        if (name === socket.data.roomKey) continue
        const stale = other.players.get(socket.data.id)
        if (!stale) continue
        console.info(`[入室] ${stale.name} の席を ${name} から畳む (${socket.data.room} へ移った)`)
        leaveRoom(other, stale)
      }

      const room = roomOf(socket.data.room, socket.data.roomKey)
      const seat = room.players.get(socket.data.id)
      /** 続きへ戻す人。名簿を送ったあとに渡す */
      let resumed: MatchPlayer | null = null

      /*
       * **古い接続が閉じる前に入り直した。** リロードや戻る→すぐ入るで起きる。
       * 古い方の閉じた知らせは後から届く (close は送り主を確かめて捨てる)。
       *
       * 新しく来た人として扱っていた頃は、自分の古い席を数えた上で少ない側へ
       * 割り振られ、**陣営が入れ替わった**。負けている側から入り直すだけで勝って
       * いる側へ移れた (2026-10-06 本人)。閉じたのと同じ扱いにして、席の続きへ戻す
       */
      if (seat && !isAwaitingReturn(seat.life)) {
        seat.wasAlive = canAct(seat.life)
        setLife(room, seat, 'dropped')
      }

      if (seat && isAwaitingReturn(seat.life)) {
        // 席が残っていた。**その命の続きから始める。**
        //
        // 猶予を 30 秒空けているのは「うっかり切れた人が戻ってこられるように」で
        // あって、湧き直させるためではない。支度からやり直させていた頃は、
        // **瀕死でリロードすれば全快して、装備も選び直せて、弾も満タン**になった。
        // 撃ち合いで不利になったらリロードするのが最適解になる。
        //
        // 所属と名前も引き継ぐ。少ない側へ割り振り直すと、リロードしただけで
        // 敵味方が入れ替わる。
        // 帳簿は作り直す (newSession の註釈にある通り、引き継ぐと壊れる)
        sessions.set(seat.id, newSession(seat, socket))
        // 倒れている最中に切れた人だけは支度から。どのみち次は湧く。
        //
        // 戻す先は **alive**。spawning にすると 3 秒の無敵がタダで手に入り、
        // 「不利になったらリロードして無敵を貰う」ができてしまう。
        // クライアント側でも spawning は respawnSelf を呼ぶので、弾が満タンに戻る
        const resuming = seat.wasAlive
        setLife(room, seat, resuming ? 'alive' : 'choosing')
        // 続きを返すのは名簿のあと (下)。**順番が要る** — 名簿を受けた
        // クライアントは placeAtSpawn で湧き地点へ自分を置くので、先に
        // 続きを渡すと上書きされて**湧き地点へワープする**
        resumed = resuming ? seat : null
        seat.concentratingSince = 0
        seat.holdingGrenade = false
        /*
         * **スキルも返す。** 席と一緒にサーバーが持ったままなのに、読み直した
         * クライアントは空から始まる — 画面では全部外れて見え、効きは残って
         * いる、という食い違いになっていた。新しく入る人は restoreSkills が
         * 返すが、席が残っていた人はここでしか返せない。
         */
        sendSkills(seat)
      } else {
        // 名前は発行元が持っていればそれ、無ければ join で名乗るまで仮のもの
        const joined = newMatchPlayer({
          id: socket.data.id,
          name: socket.data.name ?? socket.data.id.slice(0, 4).toUpperCase(),
          // この試合で座ったことがあれば同じ側 (席を畳んでから入り直した人)
          team: assignTeam(room, socket.data.id),
          slot: nextSlot(room),
          now: Date.now(),
        })
        room.players.set(joined.id, joined)
        sessions.set(joined.id, newSession(joined, socket))
        // その部屋に持ち込めない銃なら差し替える。**別の部屋から持って来られる**
        fitToRoom(room, joined)
        // スキルを使わない部屋 (タイムアタック) は前回の選択を持ってこない。空のまま遊ぶ
        if (room.mode.skills !== false) restoreSkills(joined)
      }

      // 今いる全員と試合の状態を渡す。
      // 参加の通知を 1 通取りこぼしても、名簿で回復できる。
      //
      // 同じ物を試合の頭でも配る (resetPlayers) — **陣営を切り直すので、
      // 配らないと前の試合の色のまま描く**
      socket.send(JSON.stringify(rosterMessage(room)))
      socket.send(JSON.stringify(matchState(room)))

      // **名簿のあとに渡す。** 名簿を受けたクライアントは placeAtSpawn で
      // 自分を湧き地点へ置くので、先に渡すと上書きされてワープになる
      if (resumed) {
        socket.send(
          JSON.stringify({
            type: 'resume',
            x: resumed.x,
            y: resumed.y,
            z: resumed.z,
            health: resumed.health,
            ...(() => {
              const ammo = resumed.inventory.ammoTable()
              return { magazine: ammo.magazine, reserve: ammo.reserve }
            })(),
            grenades: resumed.grenades,
            support: resumed.support,
            primary: resumed.primary,
            secondary: resumed.secondary,
            carried: resumed.inventory.guns(),
            sleepUntil: resumed.sleepUntil,
            trapped: resumed.trappedBy !== 0,
            hanging: resumed.locomotion.startsWith('hang'),
            yaw: resumed.yaw,
            stunReadyAt: resumed.stunReadyAt,
          } satisfies ServerMessage),
        )
      }
      })()
      noteWork('接続 open', performance.now() - workAt)
    },

    message(socket, raw) {
      const startedAt = performance.now()
      try {
        handleMessage(socket, raw)
        const cost = performance.now() - startedAt
        // 種類ごとに足しておく (刻みが遅れた時の内訳、slow.ts の noteWork)。JSON は頭の type だけ拾う
        // 誰から来たかも付ける (1 人が大量に送ってきたのかを見分ける)
        noteWork(`${typeof raw === 'string' ? `通信 ${/"type":"(\w+)"/.exec(raw.slice(0, 40))?.[1] ?? '?'}` : '通信 位置'} ${socket.data.name}`, cost)
        if (cost >= SLOW_MESSAGE_MS) {
          reportSlow('message', () => {
            const room = rooms.get(socket.data.roomKey)
            const kind = typeof raw === 'string' ? String(JSON.parse(raw).type) : '位置'
            return `[通信重い] ${cost.toFixed(1)}ms ${kind} ${socket.data.id} ${room ? `${room.key}(${room.stage.name})` : ''}`
          })
        }
      } catch (error) {
        // **1 通の躓きでサーバーを落とさない。** 落ちると全部屋の全員が切れる
        console.error(`[通] ${socket.data.id} の 1 通で例外`, error)
      }
    },

    close(socket) {
      const workAt = performance.now()
      ;(() => {
      const room = rooms.get(socket.data.roomKey)
      const player = room?.players.get(socket.data.id)
      if (!room || !player) return
      // 同じ ID で繋ぎ直したあとに、古い接続の後始末が届くことがある。
      // それで新しいほうを離脱扱いにしないよう、送り主を確かめる。
      if (sessions.get(player.id)?.socket !== socket) return

      // 席は残す。畳むのは待ち切ってから (tick)
      // 続きへ戻せる状態だったかを控える。倒れている最中なら、どのみち次は湧く
      player.wasAlive = canAct(player.life)
      setLife(room, player, 'dropped')

      // **leave は配らない。**
      //
      // 以前はここで配っていた (「閉じた側が立ち尽くしたまま残る」のを防ぐため)
      // が、いまはその立ち尽くしこそが欲しい挙動になった — 閉じても体は残って
      // 撃たれる。leave を配ると受け取った側は実体ごと捨てるので、そのあと
      // 体のパケットが届いても**新品として作り直され、状態が既定の joining に
      // 戻る**。戦場に居ない扱いになって、一度も描かれない。
      //
      // 配るのは席を畳むとき (猶予切れ / 自分から出たとき) だけ。
      })()
      noteWork('接続 close', performance.now() - workAt)
    },
  },
})

console.info(`対戦サーバー: ws://localhost:${server.port}  (確認: http://localhost:${server.port}/health)`)

/**
 * 止める合図。**配置のたびにここを通る。**
 *
 * 部屋はメモリにしか無いので、そのまま落ちると走っていた試合の戦績が丸ごと
 * 消える。ここで書き出せば、決着は付かない (ended_at は null のまま) が
 * 数字は残る。
 *
 * **離脱にはしない。** 抜けさせたのはこちらの都合であって、本人ではない。
 * 配置のたびに全員へ離脱が付くようだと、その数字は誰も信用しなくなる。
 */
function shutdown(signal: string): void {
  console.info(`[終了] ${signal}。走っている試合を書き出す`)
  for (const room of rooms.values()) {
    if (room.phase !== 'playing') continue
    for (const player of room.players.values()) recordSeat(room, player, false)
  }
  // 送り終わるのを待ってから落ちる。待たないと書いた意味が無い
  void flush().then(() => process.exit(0))
}

process.on('SIGTERM', () => shutdown('SIGTERM'))
process.on('SIGINT', () => shutdown('SIGINT'))
