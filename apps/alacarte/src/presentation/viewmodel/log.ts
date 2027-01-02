/**
 * 試写の記録 (console)。**押した操作が、どの層の、どの決まりで、した・変えた・断ったか** を 1 行にする。
 * domain と application の決まりが守られているかを、目で確かめるため (2026-12-29 本人)。
 *
 * 決まりの名前 → 文の対応はここ。Record にしているので、決まりを足して文を書き忘れると型で止まる
 */
import type { Entry, PolicyId, Reason } from '../../application/control'
import type { Act, Player, RuleId } from '../../domain/player'
import { DOWN_LABEL, GAIT_LABEL, HELD_LABEL, HIT_LABEL, MOVE_LABEL, STANCE_LABEL } from './preview'

const RULE_TEXT: Record<RuleId, string> = {
  'prone-no-run': '伏せたまま走れない → 這う',
  'unarmed-no-aim': '素手では構えない',
  'busy-roll': '転がっている間は変えられない',
  'busy-throw': '投げている間は変えられない',
  'unarmed-no-use': '素手では何も使えない',
  'needs-aim': '構えてから (構える → 撃つ・投擲)',
  empty: '残りが無い',
  'not-carried': '持っていない物には持ち替えられない',
  'roll-stance': '転がるのは立ち・しゃがみから',
  'no-roll-aiming': '構えたままは転がれない',
  'busy-reload': 'リロードの間はできない',
  'reload-not-gun': 'リロードは銃だけ',
  'magazine-full': '弾倉が満杯',
  'no-reserve': '予備が無い',
  'reload-cancelled': 'リロードが止まった (弾が移る前なら移らない)',
  'hang-no-run': 'ぶら下がったまま走れない → 横へ動く',
  'vault-stance': '跳び越えるのは立ち・しゃがみから',
  'hang-needs-grab': 'ぶら下がるのは縁に手を掛けてから (物の段の「ぶら下がる」)',
  'no-vault-aiming': '構えたままは跳び越えられない',
  'roll-end': 'その姿勢からは、その姿勢で転がり終われない',
  'vault-end': 'その姿勢からは、その姿勢で跳び越え終われない',
  'no-end-to-change': '終わり方を変えられる動作 (転がる) の最中ではない',
  'hang-stance': 'ぶら下がるのは立ち・しゃがみから',
  'ladder-needs-grab': 'はしごに掴まるのは、はしごを掴んでから (物の段の「はしごを掴む」)',
  'ladder-stance': 'はしごを掴むのは立ち・しゃがみから',
  'ladder-no-run': 'はしごの上では走れない → 登る',
  'busy-ladder': 'はしごを掴んでいる・登り切っている間はできない',
  'on-ladder': 'はしごの上では登る・止まるだけ (両手が塞がる)',
  'not-hanging': 'ぶら下がっていない',
  'not-falling': '落ちていない (落下の反応は手を離した直後・足場が無くなった時だけ)',
  'not-on-ground': '足が着いていない',
  'not-on-ladder': 'はしごに掴まって止まっていない',
  'not-downed': '倒れていない',
  'busy-vault': '跳び越えている間はできない',
  'busy-grab': '手を掛けている間はできない (体が落ちきるまで)',
  'busy-climb': '登る・手を離す間はできない',
  'busy-fall': '落ちている間はできない',
  'busy-stand-up': '起き上がる間はできない (途中で止められない)',
  'busy-stance': '姿勢を変えている間はできない',
  'busy-windup': '振りかぶっている間はできない',
  hanging: 'ぶら下がっている間はできない',
  downed: '倒れている間はできない',
  asleep: '眠っている間は何もできない',
  'grip-out': 'ぶら下がっていられる時間 (スタミナで決まる) を過ぎて、手が離れた',
  fall: '下まで高いので強着地し、体力が減った (4.1m を超えると減る)',
  dead: '死んでいる',
  interrupted: '吹き飛ばされて、していたことが途中で終わった',
}

const POLICY_TEXT: Record<PolicyId, string> = {
  'empty-no-windup': '残りが 0 の投げる物は振りかぶらない',
  'reaim-after-throw': '構えを押したままなので構え直した',
  'aim-after-act': '動作が終わってから構える',
  'roll-hold-prone': 'ローリングを長押ししたので、伏せて終わる',
  'low-ceiling': '天井が低くて、頭がつかえる',
  'nothing-to-vault': '前に跳び越える物が無い',
  'no-ladder': '手の届く所にはしごが無い',
  'prone-edge': '縁まで這ったので、しゃがみに起き上がる',
  'aim-repress-after-down': '倒れたら構えのボタンは押し直す',
}

const OUTCOME_TEXT: Record<Entry['outcome'], string> = { done: 'succ', changed: 'change', refused: 'fail', same: '変わらない' }

export interface LogLine {
  /** 押した操作 */
  readonly command: string
  readonly outcome: Entry['outcome']
  readonly outcomeText: string
  /** 理由 (どの層の、どの決まりか) */
  readonly reasons: readonly { readonly layer: Reason['layer']; readonly text: string }[]
  /** 体の変わった所 (例「残り 3 → 2」「構え: なし → あり」) */
  readonly changes: readonly string[]
}

function commandText(entry: Entry): string {
  const cmd = entry.command
  switch (cmd.type) {
    case 'aim':
      return cmd.held ? '構える' : '構えない'
    case 'fire':
      return entry.before.kind === 'throwable' ? '投擲' : '撃つ'
    case 'motion':
      return GAIT_LABEL[cmd.motion]
    case 'move':
      return `動かす (${GAIT_LABEL[entry.after.gait]})`
    case 'roll':
      return cmd.down ? 'ローリング (押す)' : 'ローリング (離す)'
    case 'stance':
      return STANCE_LABEL[cmd.stance]
    case 'held':
      return HELD_LABEL[cmd.held]
    case 'reload':
      return 'リロード'
    case 'stage':
      return `ステージ (固い物 ${cmd.stage.solids.length}・梯子 ${cmd.stage.ladders.length})`
    case 'vault':
      return MOVE_LABEL[cmd.up || entry.after.act === 'vaultUp' ? 'vaultUp' : 'vault']
    case 'grabLadder':
      return `${MOVE_LABEL.ladder} (G)`
    case 'hang':
      return `${MOVE_LABEL.hang} (下まで ${cmd.below}m)`
    case 'ladder':
      return cmd.from === 'top' ? `${MOVE_LABEL.ladderFromTop} (上まで ${cmd.above}m)` : `${MOVE_LABEL.ladder} (上まで ${cmd.above}m)`
    case 'climb':
    case 'drop':
      return MOVE_LABEL[cmd.type]
    case 'blast':
    case 'die':
    case 'standUp':
    case 'sedate':
      return HIT_LABEL[cmd.type]
    case 'tick':
      return entry.events.includes('loaded')
        ? '(弾が移った)'
        : entry.events.includes('reloaded')
          ? '(リロード終わり)'
          : entry.events.includes('woke')
            ? '(起きた)'
            : entry.events.includes('drop')
              ? '(手が離れた)'
              : entry.events.includes('ladderTop')
                ? '(はしごの上端に着いた)'
                : '(時間)'
    case 'actDone':
      return entry.before.act === null ? '(型の終わり)' : `(${ACT_TEXT[entry.before.act]}の終わり)`
  }
}

const ACT_TEXT: Record<Act, string> = {
  fall: '落ちる',
  land: '着地',
  landHard: '受け身 (強着地)',
  roll: '転がる',
  throw: '投げる',
  reload: 'リロード',
  vault: '跳び越える',
  vaultUp: '乗り越える',
  grab: '手を掛ける',
  climb: '登る',
  drop: '手を離す',
  dropHard: '手を離す (強着地)',
  dropFatal: '手を離す (強着地で死ぬ)',
  proneRise: '伏せからしゃがむ',
  proneStand: '伏せから立つ',
  crouchStand: 'しゃがみから立つ',
  standProne: '立ちから伏せる',
  windup: '振りかぶる',
  proneDown: 'しゃがみから伏せる',
  standUp: '起き上がる',
  ladderMount: 'はしごを掴む',
  ladderMountDown: '上からはしごを掴む',
  ladderTop: 'はしごを登り切る',
}

/** 体の見える所を、名前と文の組にする */
function facts(b: Player, above: number | null): Record<string, string> {
  return {
    姿勢: STANCE_LABEL[b.stance],
    動き: GAIT_LABEL[b.gait],
    持ち物: HELD_LABEL[b.held],
    構え: b.aiming ? 'あり' : 'なし',
    残り: b.left === null ? '-' : String(b.left),
    予備: b.reserve === null ? '-' : String(b.reserve),
    最中: b.act === null ? 'なし' : ACT_TEXT[b.act],
    倒れ: DOWN_LABEL[b.down],
    体力: String(b.life),
    スタミナ: String(Math.floor(b.stamina)),
    // ぶら下がっている・眠っている時だけ出す (残り秒)
    ...(b.gripLeft !== null && { グリップ: `残り ${b.gripLeft.toFixed(1)} 秒` }),
    ...(above !== null && { 上端まで: `${above.toFixed(1)}m` }),
    ...(b.sleepLeft !== null && { 眠り: `残り ${Math.ceil(b.sleepLeft)} 秒` }),
  }
}

export function logLineOf(entry: Entry): LogLine {
  const before = facts(entry.before, entry.aboveBefore)
  const after = facts(entry.after, entry.aboveAfter)
  return {
    command: commandText(entry),
    outcome: entry.outcome,
    outcomeText: OUTCOME_TEXT[entry.outcome],
    reasons: entry.reasons.map((r) => ({
      layer: r.layer,
      text: r.layer === 'domain' ? RULE_TEXT[r.rule] : POLICY_TEXT[r.rule],
    })),
    // ぶら下がり・眠りの残りのように、片方にしか無い所もある
    changes: [...new Set([...Object.keys(before), ...Object.keys(after)])]
      .filter((k) => before[k] !== after[k])
      .map((k) => `${k}: ${before[k] ?? '-'} → ${after[k] ?? '-'}`),
  }
}

/**
 * 記録に出すか。**時間が進んだ・型が流れ終わっただけで、出来事も理由も無いものは出さない** (毎コマ・型ごとに来るので)。
 * 時間でスタミナが戻る・グリップの残りが減るだけの時も出さない (状態の行で見える)。
 * 画面は型の終わりと時間を全部そのまま渡すので、ここで省く
 */
export function logged(entry: Entry): boolean {
  // 動かす向きは毎コマ変わる。止まる・歩く・走るが変わった時と、断られた時だけ出す
  if (entry.command.type === 'move') return entry.before.gait !== entry.after.gait || entry.reasons.length > 0
  const passive = entry.command.type === 'tick' || entry.command.type === 'actDone'
  if (!passive) return true
  // 型の終わりは、動作が終わった (最中が変わった) なら出す
  const ended = entry.command.type === 'actDone' && entry.before.act !== entry.after.act
  return ended || entry.events.length > 0 || entry.reasons.length > 0
}

/** 今の体を 1 行で (記録の欄のいちばん下) */
export function stateLineOf(player: Player, above: number | null): string {
  return Object.entries(facts(player, above))
    .map(([k, v]) => `${k} ${v}`)
    .join(' · ')
}
