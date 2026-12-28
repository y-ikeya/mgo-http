import * as THREE from "three";

import { asset } from "../assets";
import { weaponOf } from "../../../domain/item/weapons"
import { STEP_RANGE } from "../../../domain/rule/noise"

/**
 * 効果音。位置情報を持たせて鳴らす。
 *
 * ステルスゲームでは音が視覚と対になる索敵の手段になる。姿が見えない相手の位置は
 * 音でしか分からないので、最初から空間音響で鳴らす前提で組んでおく。
 * (視線が通っていなくても音は届く、というのが視覚情報との決定的な違い)
 *
 * <audio> ではなく Web Audio を使うのは、660 RPM = 90ms 間隔の発砲に
 * 再生の重なりと遅延で耐えられないため。three.js の Audio は Web Audio の薄い包み。
 *
 * --- 音源の名前 ---
 * packages/assets/audio/ に `<出どころ><番号>_<種類><番号>.mp3` で置く。
 *
 *   ak47_shot1.mp3      銃ごとに分ける。同じ AK でも撃つ音とリロード音は別
 *   man1_scream1.mp3    声は「誰の声か」で括る。man2 を足せば別人の声になる
 *   step_concrete1.mp3  足音は踏んだ材質で分ける
 *
 * 末尾の番号は**同じ音の別テイク**。ピッチを揺らすだけでは繰り返しが機械的に
 * 聞こえるので、いずれ複数持って選ぶことになる。その時に名前を変えずに済ませたい。
 *
 * 下の表が「どの音源をどの役に使っているか」の唯一の記録になる。ファイル名は
 * 出どころを表し、役 (rifle / scream / bounce …) はこの表が決める。
 * 差し替えは file を書き換えるだけで済み、鳴らす側は何も知らなくていい。
 */

/**
 * 効果音の種類と、それぞれの届く距離。
 *
 * 音ごとに変える必要がある。銃声は戦況を伝えるものなのでステージ全体に届いてよいが、
 * 足音は「近くに誰か居る」を伝えるものなので、遠くまで届くと常に鳴りっぱなしになり、
 * 情報として役に立たなくなる。
 *
 *   reference … この距離までは減衰しない
 *   max       … ここで完全に無音になる (linear モデル)
 */
const SOUNDS = {
  rifle: { file: "ak47_shot1.mp3", reference: 6, max: weaponOf("rifle").noiseRange },
  /*
   * M4。**AK の音を軽く・乾かした物** (2026-10-10、本人「もっと乾いた音」)。
   * 3 半音上げ、400Hz より下を削り、250Hz の響きを -6dB、3.5kHz の破裂を +6dB、
   * 残響の尾を 0.38 秒で切る。実銃の素材が見つかるまでの代わり。5.56mm は
   * 7.62mm より軽く乾いた音なので、耳で AK と聞き分けられる。
   * 候補 a〜f は tools/raw/m4_shot/ (いまは e)
   */
  m4: { file: "m4_shot1.mp3", reference: 6, max: weaponOf("m4").noiseRange },
  /**
   * 狙撃銃。1 発が 1.57 秒あり、後半にボルト操作の音が入っている。
   *
   * **届く距離は武器の性能** (domain/item/weapons.ts の noiseRange)。ここで
   * 別に決めると、サーバーが「聞こえる」と判断した音が手元では無音になる。
   */
  snipe: { file: "xm2010_shot1.mp3", reference: 8, max: weaponOf("sniper").noiseRange },
  /**
   * モシンナガン (麻酔の狙撃銃)。**狙撃銃より小さい音。**
   *
   * 消音されているので、耳元での大きさ (reference) を XM2010 の半分にしてある。
   * 届く距離は武器の性能から引くので 20m で消える — 撃った本人にはしっかり
   * 聞こえて、離れた相手には届かない、という差がこの 2 つの数で出る。
   */
  mosin: { file: "mosin_shot1.mp3", reference: 4, max: weaponOf("mosin").noiseRange },
  /** ボルトを引く音。発砲音に入っていないので別に鳴らす */
  mosinCock: { file: "mosin_cock1.mp3", reference: 3, max: 24 },
  /** M9 (麻酔銃) の遊底。消音された銃なので近くまで (本人の素材 m9Cocking.mp3) */
  m9Cock: { file: "m9_cock1.mp3", reference: 2, max: 15 },
  /**
   * ナイフが刺さった音。**当たった時だけ鳴る。**
   *
   * 空振りでは鳴らさない。刺突は当てたかどうかで結果が全部決まる (背後なら
   * 即死) ので、当たったことが音でも分かるようにしておく。
   *
   * 届く距離は短い。刺す間合い (2m) に居る相手には確実に届くが、離れた人には
   * 何が起きたか分からない — **静かに始末できる**、が刃物の値打ちなので。
   */
  stab: { file: "knife_stab1.mp3", reference: 3, max: 18 },
  /** スタンナイフの放電 (本人の素材 elec.mp3 を -9dB、2026-10-08「うるさすぎ」)。眠らせる刺突を振った人の手元で鳴る */
  zap: { file: "stun_elec1.mp3", reference: 3, max: 20 },
  /**
   * CQC の拳の掛け声 (本人の素材 punch.mp3、2026-11-04。男の声)。**掛かっても空振りでも、殴りかかった所で鳴る** —
   * 掛ける側の手が出たことが周りにも分かる。刺突と同じく届くのは近くだけ
   */
  punch: { file: "punch1.mp3", reference: 3, max: 18 },
  /** 弾倉の入れ替え。自分にしか要らないが、近くの相手には隙が伝わる */
  reload: { file: "ak47_reload1.mp3", reference: 2, max: 24 },
  // M4 の装填 (本人、2026-10-10)。2.1 秒でリロード (2.5 秒) に収まる
  m4Reload: { file: "m4_reload1.mp3", reference: 2, max: 24 },
  // P90。突撃銃より軽い音で、間隔が詰まるぶん 1 発を短く聞かせたい
  smg: { file: "p90_shot1.mp3", reference: 5, max: weaponOf("smg").noiseRange },
  smgReload: { file: "p90_reload1.mp3", reference: 2, max: 24 },
  /**
   * 散弾銃。**1 発が重い音**。届く距離は武器の性能から引く。
   *
   * 遠くまで届かない銃なので、音も突撃銃より近くで消える (noiseRange 140)。
   * 「その音が聞こえたら、もう間合いに居る」という形にしたい。
   */
  shotgun: { file: "shotgun_shot1.mp3", reference: 7, max: weaponOf("shotgun").noiseRange },
  /**
   * ポンプを引く音。**撃った直後に必ず鳴る。**
   *
   * 狙撃銃はボルトの音が発砲音に入っているが、こちらは別の音源なので
   * 撃った少し後に鳴らす (Game の boltIn)。近くの相手には「次が来るまで
   * 間がある」が伝わる。
   */
  shotgunCock: { file: "shotgun_cock1.mp3", reference: 4, max: 30 },
  /**
   * 足音。**届く距離はドメインルールから引く** (domain/rule/noise.ts の STEP_RANGE)。
   *
   * 走り (音量 1.0) が 20m、しゃがみ (0.3) は実質 8m ほどで聞こえなくなる。
   * 姿勢ごとに max を変えなくても、音量の違いが届く距離の違いになる。
   */
  step: { file: "step_concrete1.mp3", reference: 2, max: STEP_RANGE },
  /**
   * 金属の上を歩いたとき。届く距離はコンクリートと同じにして、材質の差だけ出す。
   * **音源がコンクリートより 10dB ほど大きく録れている** (平均 -18.5dB と -28.9dB) ので 0.45 倍 (-7dB) で鳴らす。
   * 金属らしく少しだけ大きく残す (2026-11-20 本人「金属の上歩く音の volume がでかい」)。
   * 同じ音源の clink・metalBounce は別の音なので触らない
   */
  metalStep: { file: "step_metal1.mp3", reference: 2, max: STEP_RANGE, gain: 0.45 },
  /** 砂の上を歩いたとき。届く距離は他と同じ */
  sandStep: { file: "step_sand1.mp3", reference: 2, max: STEP_RANGE },
  /** 梯子を 1 段登った。届く距離は足音と同じ (domain/rule/footsteps.ts の CLIMB) */
  ladderStep: { file: "step_ladder1.mp3", reference: 2, max: STEP_RANGE },
  /**
   * 木の上を歩いたとき。
   *
   * 専用の音源がまだ無いので、コンクリートの足音を低く落として代用している。
   * wood_step.mp3 を用意したら file を差し替えるだけでよい。
   */
  woodStep: { file: "step_concrete1.mp3", reference: 2, max: STEP_RANGE, rate: 0.78 },
  /**
   * 転がり。体が地面に接する 1 回の音。
   *
   * 専用の音源がまだ無いので、足音を低く落として代用している。
   * roll.mp3 を用意したら file を差し替えるだけでよい。
   * 走るより遠くまで届く (26m) のは、体ごと投げ出す動作だから。
   */
  roll: { file: "step_concrete1.mp3", reference: 3, max: 26, rate: 0.55 },
  /**
   * 投げた物が落ちた音。
   *
   * 足音より遠くまで届く (30m)。聞かせるために投げるものなので、
   * 届かなければ道具として成立しない。金属の音を少し高めにして、
   * 足音と取り違えないようにしてある。
   */
  clink: { file: "step_metal1.mp3", reference: 3, max: 30, rate: 1.15 },
  /**
   * 水に落ちた音。人や手榴弾が水面を割ったとき。
   *
   * **姿は水の下へ消えるので、音が唯一の報せになる。** 誰かが縁から落ちた
   * ことも、投げた手榴弾が水に入った (もう爆風は届かない) ことも、これで分かる。
   *
   * 足音より遠くまで (32m)。落ちるのは大きな出来事なので。
   */
  splash: { file: "splash1.mp3", reference: 3, max: 32 },
  /**
   * 弾が金属に当たった音。
   *
   * **撃った側にも撃たれた側にも要る。** 外した弾がどこに当たったかは、
   * 撃った本人には狙いの手掛かりで、近くに居る側には「その辺を撃たれている」
   * という報せになる。
   *
   * 発砲音 (95m) より近くまでしか届かない。着弾は発砲より小さい音なので、
   * 銃声の届く範囲すべてで着弾まで聞こえると、どこから撃たれたのか読めなくなる。
   */
  hitMetal: { file: "hit_metal1.mp3", reference: 3, max: 34 },
  /** ガラスに当たった。窓 (glass_) を撃つと割れる音。届く距離は金属と同じ */
  hitGlass: { file: "glass_break1.mp3", reference: 3, max: 34 },
  /** 弾が当たった。**材質に専用の音が無い物** (壁・地面など)。本人の素材 hit.mp3 */
  hitDefault: { file: "hit_default1.mp3", reference: 3, max: 34 },
  /** 木に当たった (木箱・板・扉)。本人の素材 destroyWood.mp3 */
  hitWood: { file: "wood_break1.mp3", reference: 3, max: 34 },
  /** 布に当たった (ブルーシートの裏の板、cloth_)。本人の素材 cloth.mp3 */
  hitCloth: { file: "cloth_hit1.mp3", reference: 3, max: 34 },
  /** 切れかけの電線の火花 (fx/stageSparks.ts)。小さい音なので近くだけ (20m) */
  spark: { file: "spark1.mp3", reference: 2, max: 20 },
  /**
   * 武器を地面へ置く / 拾う。
   *
   * **足音より少し遠くまで届く (20m)。** 近くで誰かが銃を捨てた・拾ったことは
   * 手がかりになる — 弾が尽きたか、良い銃を手に入れたかが読める。
   */
  drop: { file: "weapon_drop1.mp3", reference: 4, max: 20 },
  pick: { file: "weapon_pick1.mp3", reference: 4, max: 20 },
  /**
   * 基地で弾薬を補給した。**拾う音と同じ族だが別の音** — 補給は基地でしか
   * 起きないので、聞こえたら「相手が基地へ戻った」と読める。
   */
  resupply: { file: "ammo_pick1.mp3", reference: 4, max: 20 },
  /**
   * 倒れたときの叫び。
   *
   * 銃声と同じくらい遠くまで届く。誰かが倒れたことは戦況そのもので、
   * 「今そこで撃ち合いが終わった」を全員が知ってよい。
   * 撃った側にとっては当てた手応えになり、周りにとっては近づく合図になる。
   */
  scream: { file: "man1_scream1.mp3", reference: 8, max: 110 },
  /**
   * 頭に当たったのに倒れなかったときのうめき。
   *
   * 叫びより届く範囲をずっと狭くしてある。倒れたことは戦況だが、
   * 耐えたことは当人の事情で、遠くの人に知らせる筋のものではない。
   * 近くの相手にだけ「仕留め損ねた」と伝わる。
   */
  pain: { file: "man1_pain1.mp3", reference: 3, max: 26 },
  /**
   * 眠らされた (スタン) 時のうめき (本人 2026-10-14)。
   *
   * 倒れた叫びほど遠くへは届けない。残機は減っていないので戦況ではないが、
   * 近くの人には「そこに寝ている相手が居る」が分かる — 拾いに行くか起こすかの判断になる
   */
  stunOof: { file: "stunOof.mp3", reference: 4, max: 40 },
  /**
   * 爆風で吹き飛ばされたときの叫び。
   *
   * 倒れたときの叫び (scream, 0.94 秒) とは別の音源で、3.34 秒と長い。
   * 死んだのではなく**まだ生きて転がっている**ことが伝わってほしいので、
   * 短く切れる音では役目が違う。
   *
   * 届く範囲は倒れたときの叫びと同じ。転んでいる相手が近くに居ることは、
   * 詰めるか退くかの判断に直に効く。
   */
  blastScream: { file: "man1_scream2.mp3", reference: 8, max: 110 },
  /*
   * 女の声 (名無しの体。skin.ts の voiceFor)。役も届く距離も男の声と同じで、音源だけ違う。
   * 本人が用意した 5 本 (2026-11-10)
   */
  screamWoman: { file: "woman1_scream1.mp3", reference: 8, max: 110 },
  painWoman: { file: "woman1_pain1.mp3", reference: 3, max: 26 },
  blastScreamWoman: { file: "woman1_scream2.mp3", reference: 8, max: 110 },
  // 眠らされた声は 2026-11-19 に本人の altu.mp3 へ差し替え (元の頭が切れて 0.5dB 越えていたので -1.5dB)
  stunOofWoman: { file: "woman1_stun1.mp3", reference: 4, max: 40 },
  ohhWoman: { file: "woman1_ohh1.mp3", reference: 2, max: 14 },
  /** CQC の掛け声 (本人の cqc_hun.mp3、2026-11-10) */
  punchWoman: { file: "woman1_punch1.mp3", reference: 3, max: 18 },
  /**
   * 爆発。
   *
   * 銃声より遠くまで届く (160m)。**壁で遮っても聞こえる**のがこの音の役目で、
   * 「どこかで爆ぜた」は隠しようがない。見えない相手の位置は伏せているが、
   * 爆発だけは全員へ配っている (server の detonate) のと同じ理由。
   */
  explosion: { file: "explosion1.mp3", reference: 12, max: 160 },
  /**
   * 水の中で爆ぜた音。**こもって、遠くまで届かない。**
   *
   * 高い成分が水と水面で失われるので、低い所だけが残る (lowpass)。音そのものも
   * 小さく、届く距離も半分以下にする — 水に落ちた手榴弾は**当たりどころが
   * 悪かった**という結果なので、地上と同じ存在感で鳴ると強く聞こえすぎる。
   */
  explosionWater: {
    file: "explosion1.mp3",
    reference: 10,
    max: 70,
    rate: 0.82,
    lowpass: 420,
  },
  /**
   * クレイモアの起爆。
   *
   * 手榴弾と別の音にする。**何が爆ぜたかが耳で分かる**ようにしたい —
   * 手榴弾なら投げた奴が近くに居るが、クレイモアなら置いた奴はもう居ないかも
   * しれない。次にどう動くかが変わるので、区別が付く価値がある。
   *
   * 届く距離は手榴弾と同じ。壁で遮っても聞こえる。
   */
  claymore: { file: "claymore1.mp3", reference: 12, max: 160 },
  /**
   * E LOCATOR が光る刻みの電子音。**光と同じ拍で鳴る。**
   *
   * 暴かれる側への手がかり。**暴く端 (15m) より少し内側まで**しか届かない —
   * 端で聞こえると、置いた物が見つかりすぎて置く意味が薄れる。近づけば
   * 音で場所を探せる、くらいに留める。
   */
  locatorBeep: { file: "locator_beep1.mp3", reference: 2, max: 12 },
  /**
   * E LOCATOR が寿命で弾けた音。**近くに居た人だけが気づく** (10m)。
   *
   * 暴く端 (15m) より内側までしか届かない。遠くまで届くと「どこに置いて
   * あったか」まで教えてしまう。
   */
  locatorPop: { file: "locator_pop1.mp3", reference: 2, max: 10 },
  /*
   * decoy が割れた音。**普通の位置音として鳴らす。**
   *
   * 特別扱いしないのが肝で、近ければ聞こえ遠ければ聞こえない。それだけで
   * 過不足のない情報が両側へ渡る:
   *
   *   撃った側が近い   聞こえる    晒されたと分かる。**動き直せる**
   *   撃った側が遠い   聞こえない  **晒されたまま座り続ける**
   *   置いた側が近い   聞こえる    音の輪が出る → そこを見れば光る相手を捉える
   *   置いた側が遠い   聞こえない  割れたことに気づけない
   *
   * **遠くから安全に撃った人ほど、自分が晒されたことに気づけない。**
   *
   * **届く距離は銃声と同じ 34m。** 揃えると規則が 1 つで済む —
   * 「その銃声が聞こえる所に居たなら、破裂音も聞こえる」。撃った側から見て
   * 「聞こえたなら晒された」の線が銃声の届く範囲と一致するので、
   * 覚えることが増えない。
   */
  balloon: { file: "balloon1.mp3", reference: 6, max: 34 },
  /*
   * 人形が膨らむ音。**破裂音より遥かに近くまでしか届かない。**
   *
   * 膨らんでいる 2 秒は罠が一番弱い所で、見られたら死ぬ。音まで遠くへ
   * 届くと「置いた」こと自体が漏れて、置く場所を選ぶ意味が薄くなる。
   * **すぐ近くを通った人だけが気づく**くらいで足りる。
   */
  balloonInflate: { file: "balloon_inflate1.mp3", reference: 2, max: 14 },
  /*
   * 猫 (DOLL) に誰かが掛かった時の鳴き声。猫の所で鳴る。**掛かった人だけでなく近くの人にも届く**
   * (本人 2026-10-20) — 誰かがそこで足止めされている、が近くに居れば分かる
   */
  catMeow: { file: "cat_meow.mp3", reference: 3, max: 22 },
  /*
   * 猫に掛かった人の声。しゃがみ終えて手を伸ばした所で、その人の所から鳴る (引っかかっている感じ)
   */
  ohh: { file: "ohh.mp3", reference: 2, max: 14 },
  /**
   * 手榴弾が跳ねた音。**踏んだ材質と同じ物で分ける。**
   *
   * 弾倉 (clink) より低く、少し遠くまで届く。足元へ転がってきたことに
   * 気付けないと、逃げるという手が最初から無い。
   *
   * 材質を見ずに金属で鳴らしていて、**木の甲板 (raft) でも金属の音が出て
   * いた**。跳ねる音は「どこに落ちたか」を伝える物なので、床の材質が
   * 食い違うと落ちた場所の読みがずれる (水の底から鳴らさないのと同じ理由)。
   */
  bounce: { file: "step_concrete1.mp3", reference: 4, max: 38, rate: 0.82 },
  /** 金属の上で跳ねた */
  metalBounce: { file: "step_metal1.mp3", reference: 4, max: 38, rate: 0.82 },
  /** 木の上で跳ねた。足音と同じで、専用の音源が無いので低く落として代用 */
  woodBounce: { file: "step_concrete1.mp3", reference: 4, max: 38, rate: 0.66 },
  /**
   * 拳銃の銃声。
   *
   * 突撃銃 (130m) より近くまでしか届かない (85m)。小さい弾なので実際に静かだし、
   * 「近くで撃っている」と伝わってほしい音でもある。副武器で撃つのは
   * 詰められたときか、主武器を撃ち切ったときなので、そこは近い戦いになる。
   */
  // 素材は tools/raw/m9_original.mp3 を -5dB (2026-10-08「もう少し下げて」)
  m9: { file: "m9.mp3", reference: 5, max: weaponOf("m9").noiseRange },
  /**
   * M1911 の発砲音。**M9 が麻酔になったので分けた。**
   *
   * 音そのものは元の拳銃の物 (pistol_shot1.mp3)。麻酔は消音されていて別の
   * 音を持っているので、**同じ「拳銃の音」で括れなくなった**。
   */
  m1911: { file: "pistol_shot1.mp3", reference: 5, max: weaponOf("m1911").noiseRange },
  /**
   * 拳銃のリロード。
   *
   * 弾倉を抜く / 差す / スライドを戻す の 3 つの山。元は 2.32 秒だが、
   * 山の間の無音 (合わせて 1.1 秒) を抜いて 1.18 秒に詰めてある。
   * 型 (2.19 秒) より短いので音が先に終わる。型を音へ合わせると速すぎて
     動きが破綻したので、そこは揃えていない。
   *
   * 届く距離は突撃銃のリロードと同じ。「いま撃てない」が近くの相手に
   * 伝わる程度に留める。
   */
  pistolReload: { file: "pistol_reload1.mp3", reference: 2, max: 24 },
  /** M1911 のリロード。M9 とは別の音を持っている */
  m1911Reload: { file: "m1911_reload.mp3", reference: 2, max: 24 },
  /**
   * 薬莢が落ちた音。
   *
   * ほぼ足元でしか聞こえない (6m)。撃った本人には手応えとして返るが、
   * 銃声より遠くへ届くと、撃った位置を二重に知らせることになる。
   *
   * 鳴らすのは**最初に地面へ当たった 1 回だけ**。跳ねるたびに鳴らすと、
   * 撃ち続けている間ずっと鳴りっぱなしになる。
   */
  casingDrop: { file: "casing_drop1.mp3", reference: 1, max: 6 },
  /**
   * 弾が無いのに引き金を引いた音。
   *
   * 撃鉄が落ちるだけの小さい音なので、ほぼ本人にしか聞こえない (3.5m)。
   * ナイフが届く間合いで、そこまで詰められているならもう音は要らない。
   *
   * 0 にはしない。この距離で聞こえるということは、隠れている相手のすぐ横で
   * 空撃ちしたら気付かれるということで、それは正しい。
   */
  empty: { file: "gun_empty1.mp3", reference: 1, max: 3.5 },

} as const;

export type SoundName = keyof typeof SOUNDS;

/** 体から出る声の役。**誰の声で鳴らすかは体が決める** (skin.ts の voiceFor) */
export type CryRole = "scream" | "pain" | "blastScream" | "stunOof" | "ohh" | "punch";

/** 声の主ごとの、役 → 音源。man1 は前からの声 */
const CRIES = {
  man1: { scream: "scream", pain: "pain", blastScream: "blastScream", stunOof: "stunOof", ohh: "ohh", punch: "punch" },
  woman1: {
    scream: "screamWoman",
    pain: "painWoman",
    blastScream: "blastScreamWoman",
    stunOof: "stunOofWoman",
    ohh: "ohhWoman",
    punch: "punchWoman",
  },
} as const satisfies Record<string, Record<CryRole, SoundName>>;

export type Voice = keyof typeof CRIES;

export function crySound(voice: Voice, role: CryRole): SoundName {
  return CRIES[voice][role];
}

/** 1 つの音の 1 つの録り。高さは録りごとに変えられる (代用の音を落とすため) */
interface Take {
  file: string;
  rate?: number;
}

/**
 * 音の録りを並べる。**1 つ (file) でも複数 (takes) でも同じ形で扱う。**
 *
 * 表は読みやすさを優先して、ほとんどの音を file 1 つで書いている。
 */
function takesOf(profile: { file?: string; takes?: readonly Take[]; rate?: number }): Take[] {
  if (profile.takes) return [...profile.takes];
  return [{ file: profile.file!, rate: profile.rate }];
}

/** 同時に鳴らせる数。使い回しなので撃ち続けても増えない */
const POOL_SIZE = 12;

/**
 * 鳴らした音への札。**枠と通し番号の組。**
 *
 * 枠だけだと使い回された後に別の音を止めてしまう。番号を添えて、その枠が
 * まだその音である時だけ効かせる。
 */
export interface SoundToken {
  slot: number;
  generation: number;
}

/** 再生ごとのピッチのゆらぎ。同じ波形の繰り返しが機械的に聞こえるのを防ぐ */
const PITCH_JITTER = 0.06;

/**
 * 音は当たり判定に影響しないので、乱数を同期する必要がない。
 * ここだけは Math.random() でよい (弾道の散布や反動とは扱いが違う)。
 */
const jitter = () => 1 + (Math.random() * 2 - 1) * PITCH_JITTER;

/**
 * 街の音。**部屋に入ったら小さく流し続ける。**
 *
 * 位置を持たない (THREE.Audio)。どこに立っていても同じ大きさで、方向も無い —
 * **これは聞き分けるための音ではない**ので、定位させると足音や銃声と混ざって
 * 邪魔になる。
 *
 * 小さくするのは索敵のため。この遊びは音で相手を探すので、環境音が大きいと
 * 足音が埋もれる。
 */
/*
 * どの音を流すかは**ステージが決める** (domain/stage の ambience)。ここは
 * 与えられた物を流すだけ — 屋内なら街の音、水に囲まれていれば波。
 *
 * 音源は 96kbps に落としてある (街は 256kbps から 5.1MB → 1.8MB、
 * 波は 9 分 17MB → 2 分 1.4MB。前後は 2 秒かけて出入りさせて繋ぎ目を
 * 目立たなくしてある)。
 *
 * **小さく流し続ける音**なので、音質の差は聞き取れない。読み込みの重さのほうが
 * 効く — 部屋に入った直後に落ちてくるものなので。
 */
const AMBIENCE_VOLUME = 0.12;

/**
 * 画面の音。**戦場では鳴っていない。**
 *
 * 上の表 (SOUNDS) は世界のどこかで起きた出来事で、**どこで鳴ったかに意味が
 * ある** — 距離で減り、遮蔽で曇り、レーダーにも映る。こちらは自分が押した
 * ことへの返事なので、鳴っている場所が無い。**何 m 離れているかを問うこと
 * 自体が意味を持たない。**
 *
 * 位置を持たせると、肩越し (4.2m) と覗いている間 (1.35m) で大きさが変わる。
 * 押した手応えが**カメラの寄り引きで変わる**のはおかしい。届く距離を 3.5m に
 * していた頃は、肩越しでは減衰が 0 になって**完全に無音**だった。
 *
 * 環境音と同じ THREE.Audio (位置を持たない) で鳴らす。
 */
const UI_SOUNDS = {
  /**
   * 定型文のボイス (domain/player/voice.ts)。**無線なので位置を持たない** — 方向も
   * 減衰も掛けず、どこに居ても同じに聞こえる。位置付きで鳴らすと耳元でも
   * パンとフィルタが掛かって曇った。声は効果音より小さめに
   */
  voiceGoodLuck: { file: "voice_goodluck1.mp3", volume: 0.45 },
  /** 女の声の版 (名無しの体。domain/player/voice.ts の woman1)。大きさは男の版の LUFS にそろえてある */
  voiceGoodLuckWoman: { file: "voice_goodluck_woman1.mp3", volume: 0.45 },
  voiceMatane: { file: "voice_matane1.mp3", volume: 0.45 },
  voiceMataneWoman: { file: "voice_matane_woman1.mp3", volume: 0.45 },
  voiceSesshou: { file: "voice_sesshou1.mp3", volume: 0.45 },
  voiceShinukato: { file: "voice_shinukato1.mp3", volume: 0.45 },
  voiceYolo: { file: "voice_yolo1.mp3", volume: 0.45 },
  voiceYoloWoman: { file: "voice_yolo_woman1.mp3", volume: 0.45 },
  voiceGrenade: { file: "voice_grenade1.mp3", volume: 0.45 },
  voiceStomach: { file: "voice_stomach1.mp3", volume: 0.45 },
  voiceSumimasen: { file: "voice_sumimasen1.mp3", volume: 0.45 },
  /** 女の版は「ごめんなさい」 */
  voiceSumimasenWoman: { file: "voice_sumimasen_woman1.mp3", volume: 0.45 },
  // 素材のピークが他の声より 5dB 低い (-5.5dB / 他は -0.3dB)。ファイルは本人のまま、ここで揃える
  voiceNn: { file: "voice_nn1.mp3", volume: 0.8 },
  /** 持ち物の一覧が出た。**押さえ続けて出るので、出た瞬間が要る** */
  browse: { file: "clang1.mp3", volume: 0.55 },
  /** 一覧の上下で選び目が動いた。1 段ごとに 1 回 */
  switch: { file: "list_switch1.mp3", volume: 0.55 },
  /** 自分の弾が頭に入って倒した / 眠らせた。位置は持たない (自分への応え) */
  // 2026-10-17: 本人の HS.mp3 (tools/raw のまま) に替えた (「これが HS にふさわしい」)。
  // 前の headshot2 (tin.mp3 を +21 半音に上げて圧縮した物、tools/README.md) は 0.2 で決まっていた。
  // HS.mp3 は平均で 6.6dB 小さいので、同じ大きさに聞こえるよう 0.2 × 2.1 ≒ 0.43
  headshot: { file: "headshot3.mp3", volume: 0.43 },
  /**
   * TSNE でターゲットを自陣まで運び込んだ (2026-10-25 本人の goal.mp3)。全員に鳴らす。
   * 素材のピークが -14dB と小さいので、ここで上げる
   */
  goal: { file: "goal1.mp3", volume: 2.0 },
  /** 試合の残り 10 秒から 1 秒ごとに 10 回 (2026-10-25 本人の clockTick.mp3、どのルールでも) */
  clockTick: { file: "clock_tick1.mp3", volume: 0.6 },
  /**
   * 試合が始まる暗転の前 (2026-11-03 本人の engine.mp3、tools/raw のまま)。2.9 秒。**鳴り終わりが試合の始まり**
   * になるよう、締め切りの 2.9 秒前から鳴らす (Game の updateEngine)。素材のピークが -1dB と大きいので下げる
   */
  engine: { file: "engine1.mp3", volume: 0.45 },
  /**
   * 結果の画面の曲 (2026-10-17 本人、tools/raw/result.mp3 のまま)。11.45 秒。**結果の画面は
   * 曲が鳴り終わるまで開いている** (server/match.ts の INTERMISSION_MS)。畳んだら止める
   */
  result: { file: "result1.mp3", volume: 0.5 },
  /**
   * 攻める側の STEALTH が暴かれた (CAUTION が始まった)。**部屋の全員に同じく鳴る** — CAUTION が
   * 全員の画面に出るのと同じ (2026-10-17 本人、tools/raw/detectAlert.mp3 のまま)
   */
  detectAlert: { file: "detect_alert1.mp3", volume: 0.6 },
  /**
   * STEALTH が効き始めた。**自分にだけ聞こえる** — 自分で着た時と、CAUTION が明けて自分の
   * STEALTH が戻った時 (2026-10-17 本人、tools/raw/stealthSet.mp3 のまま)
   */
  // 音源が暴かれた音より 7dB 小さいので 1.0 にしたが「ちょっとでかすぎ」(2026-10-17 本人)。0.6、さらに「もう少し小さく」で 0.4
  stealthSet: { file: "stealth_set1.mp3", volume: 0.4 },
} as const;

export type UiSoundName = keyof typeof UI_SOUNDS;

/** 画面の音の枠。重ねて鳴ることは無いが、連続で開くので 2 つ持つ */
const UI_POOL_SIZE = 2;

/** 眠りの深さがこれを下回ると聞こえ始める (起きる前の 1/4) */
const DROWSE_HEARS_FROM = 0.25;
/** 聞こえ始めの籠もり (Hz)。これより高い音は抜ける */
const DROWSE_MUFFLED_HZ = 300;
/** 起きている時。人の耳の上限なので何も削らない */
const DROWSE_OPEN_HZ = 20000;

export class GameAudio {
  readonly listener = new THREE.AudioListener();
  /** 環境音。読み込めたら鳴り続ける */
  private ambience: THREE.Audio | null = null;
  /** どの音を流すか。ステージが決める (domain/stage の ambience) */
  private ambienceFile = 'city_loop1.mp3';

  /** 音ごとの録り。表と同じ並びで、読めなかった所は空く */
  private readonly buffers = new Map<SoundName, ({ buffer: AudioBuffer; rate: number } | undefined)[]>();
  /** 前回どの録りを鳴らしたか。**表の並びで巡る**ため */
  private readonly lastTake = new Map<SoundName, number>();
  /** 画面の音。世界の音とは別の棚に置く — 同じ名前が両方に居てよい */
  private readonly uiBuffers = new Map<UiSoundName, AudioBuffer>();
  private readonly uiPool: THREE.Audio[] = [];
  /** ボイス専用の 1 枠。**新しい声が来たら前の声を途中で止める** (重ねない) */
  private voiceSound: THREE.Audio | null = null;
  private uiNext = 0;
  private readonly pool: THREE.PositionalAudio[] = [];
  private readonly anchors: THREE.Object3D[] = [];
  private next = 0;
  /**
   * 枠ごとの通し番号。**止めてよい音かを見分けるのに使う。**
   *
   * 枠は使い回すので、「さっき鳴らした音を止めて」と言われた時には別の音が
   * 入っていることがある。素朴に止めると無関係な音を切る。鳴らすたびに番号を
   * 進めておいて、札の番号と合っている時だけ止める。
   */
  private readonly generation: number[] = [];
  /** 最後に鳴らした音の札。止めたい呼び手だけが控える */
  private token: SoundToken = { slot: -1, generation: -1 };
  private readonly listenerPosition = new THREE.Vector3();
  private disposed = false;

  constructor(camera: THREE.Camera, scene: THREE.Scene, ambience?: string) {
    if (ambience) this.ambienceFile = ambience;
    // 聴取点はカメラ。三人称なので厳密にはキャラの耳ではないが、
    // プレイヤーが見ている場所と音の定位が一致するほうが分かりやすい。
    camera.add(this.listener);

    for (let i = 0; i < POOL_SIZE; i++) {
      const anchor = new THREE.Object3D();
      const sound = new THREE.PositionalAudio(this.listener);
      // linear は max で完全に無音になる。どこまで聞こえるかを距離で言い切れるので、
      // 索敵の設計として扱いやすい。距離そのものは鳴らすときに音ごとへ差し替える。
      sound.setDistanceModel("linear");
      anchor.add(sound);
      scene.add(anchor);
      this.pool.push(sound);
      this.anchors.push(anchor);
    }

    // 画面の音。**位置を持たないので anchor も scene も要らない**
    for (let i = 0; i < UI_POOL_SIZE; i++) {
      this.uiPool.push(new THREE.Audio(this.listener));
    }

    void this.load();
  }

  /**
   * 眠っている間の聞こえ方。**深いうちは何も聞こえず、起きる前の 1/4 でぼんやり戻る**
   * (本人 2026-10-19「眠ったばかりは聞こえなくて、最後起きる 1/4 くらいで音がぼんやり聞こえる」)。
   *
   * depth は眠りの深さ (1 が眠った瞬間、0 が起きた瞬間。soldier.ts の sleepDepth)。起きていれば 0。
   * 全部の音 (足音・銃声・画面の音・街の音) が通る聞き手の出口で、音量と高い音を絞る。
   * ぼんやり = 高い音が抜けて低い音だけ残る (水に潜った時と同じ考え方)。
   */
  setDrowse(depth: number): void {
    const hearing = depth <= 0 ? 1 : Math.max(0, Math.min(1, 1 - depth / DROWSE_HEARS_FROM));
    if (hearing === this.hearing) return;
    this.hearing = hearing;
    const context = this.listener.context;
    if (!this.drowseFilter) {
      this.drowseFilter = context.createBiquadFilter();
      this.drowseFilter.type = "lowpass";
      this.drowseFilter.frequency.value = DROWSE_OPEN_HZ;
      this.listener.setFilter(this.drowseFilter);
    }
    // 戻り始めは籠もった低い音、起きる瞬間に元の音。音量は 2 乗で — 戻り始めは本当にかすか
    const hz = DROWSE_MUFFLED_HZ * (DROWSE_OPEN_HZ / DROWSE_MUFFLED_HZ) ** hearing;
    this.drowseFilter.frequency.setTargetAtTime(hz, context.currentTime, 0.1);
    this.listener.gain.gain.setTargetAtTime(hearing * hearing, context.currentTime, 0.1);
  }

  /** 今どれだけ聞こえているか (0〜1)。1 なら起きている */
  private hearing = 1;
  private drowseFilter: BiquadFilterNode | null = null;

  /**
   * ブラウザはユーザー操作があるまで音を出せない。
   * ポインタロックを取るクリックのタイミングで呼ぶ。
   */
  resume(): void {
    const context = this.listener.context;
    if (context.state === "suspended") void context.resume();
    // 止まっている間に読み込みが終わっていることがある。**ここで鳴らし始める** —
    // ブラウザは操作があるまで音を出せないので、読み込み直後には始められない
    this.startAmbience();
  }

  /** 街の音を流し始める。既に鳴っていれば何もしない */
  private startAmbience(): void {
    const sound = this.ambience;
    if (!sound || sound.isPlaying || this.disposed) return;
    if (this.listener.context.state === "suspended") return;
    sound.play();
  }

  /**
   * 画面の音を 1 回鳴らす。**位置を持たない。**
   *
   * どこに立っていても、どこを向いていても同じ大きさ。返す物も無い —
   * レーダーに映る音ではないので、聞こえた強さを問う相手が居ない。
   */
  /**
   * 定型文のボイスを鳴らす。画面の音と同じく位置を持たないが、**枠は 1 つだけ**。
   * 続けて来たら前の声を途中で止めて新しい声に替える。重ねると聞き取れない
   */
  playVoice(name: UiSoundName): void {
    const buffer = this.uiBuffers.get(name);
    if (!buffer) return;
    if (!this.voiceSound) this.voiceSound = new THREE.Audio(this.listener);
    const sound = this.voiceSound;
    if (sound.isPlaying) sound.stop();
    sound.setBuffer(buffer);
    sound.setVolume(UI_SOUNDS[name].volume);
    sound.play();
  }

  /**
   * 曲を鳴らす。**枠は 1 つ、止められる** (結果の画面の曲)。続けて来たら前を止めて替える
   */
  playJingle(name: UiSoundName): void {
    const buffer = this.uiBuffers.get(name);
    if (!buffer || this.disposed) return;
    if (!this.jingle) this.jingle = new THREE.Audio(this.listener);
    const sound = this.jingle;
    if (sound.isPlaying) sound.stop();
    sound.setBuffer(buffer);
    sound.setVolume(UI_SOUNDS[name].volume);
    sound.play();
  }

  /** 曲を止める。鳴っていなければ何もしない */
  stopJingle(): void {
    if (this.jingle?.isPlaying) this.jingle.stop();
  }

  private jingle: THREE.Audio | null = null;

  playUi(name: UiSoundName): void {
    const buffer = this.uiBuffers.get(name);
    if (!buffer) return;
    const sound = this.uiPool[this.uiNext];
    this.uiNext = (this.uiNext + 1) % UI_POOL_SIZE;
    if (!sound) return;
    if (sound.isPlaying) sound.stop();
    sound.setBuffer(buffer);
    sound.setVolume(UI_SOUNDS[name].volume);
    sound.play();
  }

  /**
   * 指定位置で 1 回鳴らす。プールを使い回すので鳴らしっぱなしでも増えない。
   * @param volume 0..1。近くで聞いたときの大きさ
   * @param range 届く距離の倍率。しゃがみのように「近くなら聞こえるが遠くへは届かない」
   *   を作るのはこちら。音量だけ下げても減衰の形が同じなので、届く距離はほぼ変わらない
   * @returns 聴取点で実際に聞こえた強さ (0..1)。0 なら届いていない。
   *   レーダーはこれをそのまま使う。「聞こえたものだけ映る」を別々の計算で
   *   判断すると、耳とレーダーが食い違う。
   */
  play(name: SoundName, position: THREE.Vector3, volume = 1, range = 1): number {
    const takes = this.buffers.get(name);
    if (!takes || takes.length === 0) return 0;
    /*
     * 録りが複数あれば、**表の並びで巡る。** 同じ物を 2 つ並べれば
     * その分だけ多く鳴る (木の足音は 古・古・新)。読めなかった録りは飛ばす。
     */
    let pick = ((this.lastTake.get(name) ?? -1) + 1) % takes.length;
    for (let tried = 0; tried < takes.length && !takes[pick]; tried++) {
      pick = (pick + 1) % takes.length;
    }
    const take = takes[pick];
    if (!take) return 0;
    this.lastTake.set(name, pick);

    const sound = this.pool[this.next];
    const anchor = this.anchors[this.next];
    this.next = (this.next + 1) % POOL_SIZE;

    if (sound.isPlaying) sound.stop();
    const slot = this.next === 0 ? POOL_SIZE - 1 : this.next - 1;
    this.generation[slot] = (this.generation[slot] ?? 0) + 1;
    this.token = { slot, generation: this.generation[slot] };
    anchor.position.copy(position);
    const profile = SOUNDS[name];
    sound.setRefDistance(profile.reference * range);
    sound.setMaxDistance(profile.max * range);
    sound.setBuffer(take.buffer);
    // 音源ごとの録りの大きさの差を均す (gain)。聞こえる距離の計算 (返り値) には入れない — 材質で届き方は変えない
    sound.setVolume(volume * ("gain" in profile ? profile.gain : 1));
    // 録りごとの基準の高さに、毎回のゆらぎを掛ける
    sound.setPlaybackRate(take.rate * jitter());
    /*
     * こもらせる音だけ低い所を残す。
     *
     * **枠は使い回すので、要らないときは必ず外す。** 付けっぱなしにすると、
     * 次にその枠へ来た銃声までこもる。
     */
    if ("lowpass" in profile) {
      sound.setFilter(this.lowpassFor(slot, profile.lowpass));
    } else if (sound.getFilters().length > 0) {
      sound.setFilters([]);
    }
    sound.play();

    return this.audibility(position, profile.reference * range, profile.max * range) * volume;
  }

  /**
   * 自分の体から出る音 (足音・転がり)。**聴取点そのものから鳴らす。**
   *
   * 足元の位置で鳴らすと、聴取点 (カメラ) は体の後ろ上で、構えれば右肩の外に
   * あるので、自分の足音が左右どちらかに寄って聞こえる (「右のイヤホンだけ強い」)。
   * 自分の音に定位は要らない — どこで鳴ったかは分かっている。
   */
  playSelf(name: SoundName, volume = 1, range = 1): number {
    return this.play(name, this.listener.getWorldPosition(this.listenerPosition), volume, range);
  }

  /** 枠ごとの低域通過。作り直すと繋ぎ直しで音が途切れるので控えておく */
  private readonly lowpass: (BiquadFilterNode | undefined)[] = [];

  private lowpassFor(slot: number, hz: number): BiquadFilterNode {
    let filter = this.lowpass[slot];
    if (!filter) {
      filter = this.listener.context.createBiquadFilter();
      filter.type = "lowpass";
      this.lowpass[slot] = filter;
    }
    filter.frequency.value = hz;
    return filter;
  }

  /**
   * 直前に鳴らした音の札。**止めたい呼び手だけが控える。**
   *
   * play() の戻り値は聞こえた強さ (レーダーが使う) なので、そちらは変えない。
   * 止めるつもりが無い呼び手に札を持たせても使い道が無い。
   */
  get lastToken(): SoundToken {
    return this.token;
  }

  /**
   * 鳴っている途中の音を止める。**その枠がまだその音なら。**
   *
   * 動作を途中でやめたのに音だけ続くと、起きなかったことの音を聞かせること
   * になる (伏せたまま弾倉に手を掛けて、途中で起き上がった場合など)。
   */
  stop(token: SoundToken): void {
    if (token.slot < 0 || this.generation[token.slot] !== token.generation) return;
    const sound = this.pool[token.slot];
    if (sound?.isPlaying) sound.stop();
  }

  /**
   * 聴取点でどれだけの強さで聞こえるか (0..1)。
   *
   * linear モデルと同じ式を使う。Web Audio の内部値は取り出せないので、
   * ここで同じ計算をする。距離の設定を変えたら両方が同時に変わるよう、
   * 引数は鳴らすときと同じものを渡している。
   */
  private audibility(position: THREE.Vector3, reference: number, max: number): number {
    const distance = this.listener.getWorldPosition(this.listenerPosition).distanceTo(position);
    if (distance <= reference) return 1;
    if (distance >= max) return 0;
    return 1 - (distance - reference) / (max - reference);
  }

  dispose(): void {
    this.disposed = true;
    if (this.ambience?.isPlaying) this.ambience.stop();
    this.ambience?.removeFromParent();
    for (const sound of this.pool) {
      if (sound.isPlaying) sound.stop();
    const slot = this.next === 0 ? POOL_SIZE - 1 : this.next - 1;
    this.generation[slot] = (this.generation[slot] ?? 0) + 1;
    this.token = { slot, generation: this.generation[slot] };
      sound.removeFromParent();
    }
    for (const anchor of this.anchors) anchor.removeFromParent();
    this.listener.removeFromParent();
  }

  /**
   * 環境音を用意する。**失敗しても遊べる。**
   *
   * 1〜2 分の大きな音源なので、他の音とは別に読む。届く前に部屋へ入っても
   * 困らないよう、届いた時点で鳴らし始める。
   */
  private async loadAmbience(): Promise<void> {
    const loader = new THREE.AudioLoader();
    try {
      const buffer = await loader.loadAsync(asset.audio(this.ambienceFile));
      if (this.disposed) return;
      const sound = new THREE.Audio(this.listener);
      sound.setBuffer(buffer);
      sound.setLoop(true);
      sound.setVolume(AMBIENCE_VOLUME);
      this.ambience = sound;
      this.startAmbience();
    } catch (error) {
      console.error(`[Audio] 環境音を読めなかった: ${this.ambienceFile}`, error);
    }
  }

  private async load(): Promise<void> {
    void this.loadAmbience();
    const loader = new THREE.AudioLoader();
    void Promise.all(
      (Object.entries(UI_SOUNDS) as [UiSoundName, (typeof UI_SOUNDS)[UiSoundName]][]).map(
        async ([name, profile]) => {
          try {
            const buffer = await loader.loadAsync(asset.audio(profile.file));
            if (!this.disposed) this.uiBuffers.set(name, buffer);
          } catch (error) {
            console.error(`[Audio] 読み込みに失敗: ${profile.file}`, error);
          }
        },
      ),
    );
    await Promise.all(
      (Object.entries(SOUNDS) as [SoundName, (typeof SOUNDS)[SoundName]][]).flatMap(
        ([name, profile]) =>
          takesOf(profile).map(async (take, index) => {
            try {
              const buffer = await loader.loadAsync(asset.audio(take.file));
              if (this.disposed) return;
              // **表の並びの位置に置く。** 読めた順に積むと巡る順が変わる
              const takes = this.buffers.get(name) ?? [];
              takes[index] = { buffer, rate: take.rate ?? 1 };
              this.buffers.set(name, takes);
            } catch (error) {
              // 音が無くてもゲームは成立する
              console.error(`[Audio] 読み込みに失敗: ${take.file}`, error);
            }
          }),
      ),
    );
  }
}
