/**
 * 誰にどのモデルを着せるか。**試作**。
 *
 * 見た目の仕組み (players.appearance) が入るまでの繋ぎ。いまは表示名で引く。
 * 本番は id で引いて、DB が持つ appearance から組み立てることになる。
 *
 * --- 判定には触れない ---
 * 差し替えたのは頭だけで、頭の骨の位置も当たり球の半径も変えていない。
 * 体格が変わると遮蔽の判定 (stance.ts の HEAD_HEIGHT) と食い違って、
 * 「見えているのに撃てない」が出る。**見た目は幾何を変えない**という決めごとを
 * 試作の段階から守っておく。
 *
 * --- なぜ名前を作る側で持たないか ---
 * モデルの読み込みは Soldier / RemoteSoldier の構築時に始まる。名前は
 * 「作った直後に外から入れる」形なので、構築後に見に行くと**まだ空**。
 * ここで引いた結果を**構築の引数として渡す**ことで、その順序の問題を作らない。
 */

/**
 * 体の外側に出ない顔の部品 (名無しの eye_L / eye_R・lash_lower_L / R、kome の MocapGuy_Eyes /
 * Caruncula / Teeth / BrowsLashes)。**体が透けている間と、光る写しには出さない** — 頭が透けると
 * 中の目玉が浮いて見え、光は輪郭で描くので部品が丸く浮き出た (2026-11-14 本人)。
 * 体を足した時に部品の名前が違えばここに足す
 */
export const INNER_PART = /eye|carunc|teeth|lash|brow/i

/**
 * 体が透けている時の、顔の中の部品の濃さ。**体より早く透ける** (濃さの 3 乗。体 0.5 で 0.125)。
 * 同じ濃さだと透けた頭越しに目玉が浮いて見え、消すと目の無い顔になった (2026-11-14 本人
 * 「体の opacity より目の方が透明になるように」)
 */
export function innerOpacity(body: number): number {
  return body * body * body
}

/** 濃さを変える材質の、ここで触る所だけ (three を読まずに済ませる) */
interface FadingMaterial {
  opacity: number
  alphaTest: number
  userData: Record<string, unknown>
}

/**
 * 体の材質の濃さを替える。**くり抜きの材質 (髪・眉。glTF の MASK) は、くり抜きの境も同じ割合で下げる。**
 *
 * くり抜きは「絵の透け × 濃さ」を境と比べるので、濃さだけ下げると境を割った所から毛が丸ごと抜けた。
 * カメラが寄って体が少し薄くなっただけで坊主に見えた (2026-11-20 本人「freya が坊主に表示されるのが早い」)。
 * 境も下げれば、抜ける形は変わらずに全体が薄くなる
 */
export function setBodyOpacity(material: FadingMaterial, opacity: number): void {
  material.opacity = opacity
  if (typeof material.userData.baseAlphaTest !== 'number') {
    if (material.alphaTest <= 0) return
    material.userData.baseAlphaTest = material.alphaTest
  }
  const cutoff = material.userData.baseAlphaTest as number
  // 0 にすると、くり抜きの無い材質として組み直されるので、小さく残す
  material.alphaTest = Math.max(0.001, cutoff * opacity)
}

/** 既定のモデル。packages/assets/models/<名前>.glb */
export const DEFAULT_SKIN = 'soldier'

/**
 * 練習の的の見た目。**人と見分けが付くように、Mixamo の X Bot** (本人 2026-10-16)。
 * 体は Freya と同じ道で入れた (rebody → merge_all_clips → fit_height、頭の高さは宿主と同じ)
 */
export const TARGET_SKIN = 'soldier_xbot'

const SKINS: Record<string, string> = {
  /*
   * pepa1404。Freya (Rigify の女性の体、2026-11-19) を Mixamo で骨を入れ直し、服を着せ替えたもの。
   * 前は Raiden だったが、権利の都合で外した (本人 2026-11-19)。
   *
   * 骨は貼り替えず、**クリップだけを移した** (tools/rebody.py + tools/merge_all_clips.js)。
   * メッシュを別の骨に貼り直すとレストポーズの差がそのまま歪みになるが、回転は体つきに
   * 依存しないので同じ角度で曲がる。
   *
   * 素の姿勢 (T ポーズ) の元は tools/raw/freya.blend (元の体は ~/Downloads/Blend/FreyaOri.blend)。
   * 作り直し: rebody --nohead → merge_all_clips (soldier.glb から) → fit_height --hips --sink 0.016 (裸足で足裏が浮くぶん) →
   * strip_bone_moves → prune --keep-solid-textures → dedup → pack。**骨格は宿主と同じ単位 (Armature の scale 0.01・骨は cm)
   * にしてから rebody へ渡す** — scale 1・骨が m のままだと体が 100 分の 1 に縮み、型の腰の移動が
   * 100 倍になって体が画面いっぱいに飛んだ。
   * 目の表面のガラス (Glass) は、読み込んだ所で照り返しだけを足す膜に差し替える (actor/skinShading.ts)。
   * rebody が材質を不透明にするので、そのままでは黒目を白く覆った (前は書き出しで外していた)。
   * 肌 (Body) も同じ所で、影の境目へ赤く回り込む材質に替える (Blender の肌の下で散る光の代わり)。
   * **眉はくり抜きの境を 0.2 にしてある** (glb の Eyebrows の alphaCutoff。書き出しは 0.5)。眉は薄く透けた
   * 毛の絵で、0.5 では毛のほとんどが抜けて眉が薄く見えた (2026-11-19 本人)。作り直したら glb を直す。
   * 銃ごとのしゃがみ止まり (smg / sniper / pistol_crouch_relaxed) は、weapon_poses.blend で脚を伸ばして名無しの
   * 足が床に届くようにした構え (2026-11-20 本人「idle の時に足が接地してない」)。体つきの差で、Freya は 2.2cm 浮く
   * (頭 0.93m)。書き出しは tools/skins/freya/build.sh。
   *
   * 背丈は Armature の scale を宿主と揃えて合わせてある (tools/fit_height.js)。
   * **見た目の理由だけではない** — HEAD_HEIGHT = 1.47 は 1 体を実測した値なので、
   * 頭がずれた体を入れると、その人だけ見た目と判定が食い違う (見えている頭を
   * 撃つと胴に当たり、頭の上の空を撃つと頭に当たる)。
   */
  pepa1404: 'soldier_freya',
  /*
   * nanashi。Mixamo の Kachujin の体に、Tripo の頭を付け替えたもの (2026-11-10、
   * 元は tools/raw/bald_woman.blend、書き出しに使った写しは nanashi_kachujin.blend)。
   * Freya と同じ道 (rebody --nohead --bust --legs 0.916 → merge_all_clips (soldier.glb から) → fit_height --hips → dedup → pack)。
   * --legs で脚の付け根を寄せて、腰の幅を kome と同じ 0.19m に (肩幅は細身のまま 0.30m)。
   * 素の姿勢 (T ポーズ) の元は tools/raw/bald_woman.blend。作り直しはここから
   *
   * 頭と首の重みは Blender で塗ってあるので rebody は --nohead で通す。
   * 体が宿主より大きく (頭 1.572m)、fit_height で 0.85 倍に縮めた。**持ち上げずに型の腰の上下を
   * 1.15 倍にする (--hips)** — 持ち上げは型によらず一定なので、伏せると 12cm 浮いた
   *
   * 目は 2026-11-14 に作り直した: Tripo の頭の目をくり抜き、球の目玉 (tools/raw/eyeball.blend、
   * eye_L / eye_R、Head の骨に重み 1) を入れ、右の目頭の肉を左から写して頭に結合した。頭の色の絵は
   * 下まつ毛のギザギザを塗り直した写し (tools/raw/bald_woman_tex/)。瞬きは頭のシェイプキー Blink
   * (本人が作った。動かすのは animation.ts の updateBlink)
   *
   * **目玉の絵は縮めた絵 (mipmap) を使わず、端を繰り返さない** (glb の sampler: minFilter LINEAR・wrap CLAMP)。
   * 絵は上から瞳・黒目・白目の帯で、黒目は高さの 17% しかない。離れると縮めた絵で白目と混ざって黒目が
   * 灰白色に飛び、繰り返しでは瞳の真ん中に下の端の桃色がにじんだ (2026-11-18 本人「白内障っぽく見える」)。
   * Blender の書き出しは minFilter を mipmap に戻すので、**書き出し直したら glb の sampler を直す**
   * (wrap は Blender の材質で EXTEND にしてある)。粗さは 0.05 — 0.35 では照り返しが黒目に広がった
   */
  nanashi: 'soldier_nanashi',
  /*
   * kome27。Mixamo の MocapGuy。素の姿勢 (T ポーズ) の元は tools/raw/mocapMan.blend (本人が MocapGuy.fbx から
   * 作って手を入れる)。作り直しはここから。Freya と同じ道 (rebody --nohead → merge_all_clips (soldier.glb から)
   * → fit_height --hips → dedup → pack、頭 1.4609m)。
   * **rebody は --nohead で通す** — T ポーズの腕が「顎から上」に入って頭の骨へ寄せられ、腕が翼のように伸びた
   * 瞬きは体とまつ毛 (MocapGuy_BrowsLashes) のシェイプキー Blink (2026-11-14)。まつ毛にも同じ名前で無いと、
   * まぶただけ閉じてまつ毛が浮いて残る
   */
  kome27: 'soldier_kome',
}

/**
 * 使っているモデルの一覧。**型が揃っているかを見張るのに要る** (skin.test.ts)。
 *
 * 表から出す。**別に並べると必ず片方が古くなる** — モデルを足したのに
 * 見張りに載せ忘れる、が起きる。
 */
export const SKIN_FILES: readonly string[] = [
  ...new Set([DEFAULT_SKIN, TARGET_SKIN, ...Object.values(SKINS)]),
]

/**
 * 体ごとの声 (倒れた叫び・うめきなど。sense/audio.ts の CRIES)。**載っていない体は男の声。**
 * 見た目と同じく名前から決まるので、誰の画面でも同じ声になる
 */
const VOICES: Readonly<Record<string, BodyVoice>> = {
  soldier_nanashi: 'woman1',
  soldier_freya: 'woman1',
}

/** 声の主。sense/audio.ts の CRIES の鍵と同じ (この棚は他を読めないので文字で持つ) */
export type BodyVoice = 'man1' | 'woman1'

export function voiceFor(skin: string): BodyVoice {
  return VOICES[skin] ?? 'man1'
}

/** 的の id の頭 (server/world.ts の placeTargets が付ける) */
const TARGET_ID_PREFIX = 'target-'

/**
 * その人に着せるモデル。**的は id で見分ける** — 名前 (TARGET 1 …) は名簿が届くまで
 * 分からないが、id は姿の最初の 1 通から分かる
 */
export function skinFor(name: string | undefined, id?: string): string {
  if (id?.startsWith(TARGET_ID_PREFIX)) return TARGET_SKIN
  return (name && SKINS[name]) || DEFAULT_SKIN
}

/**
 * `?skin=soldier_freya` で自分の見た目を上書きする。試作を見るためだけの物。
 *
 * **自分にしか効かない。** 他人の見た目はその人の名前から決まるので、
 * ここで何を指定しても相手の画面には出ない。見せかけて有利になる類の物でもない
 * (見た目は幾何を変えないと決めてある)。
 *
 * 名前の一致に頼らずに実物を見られるようにするために置いている。
 * appearance が入ったら消す。
 */
export function selfSkin(name: string | undefined): string {
  const asked = new URLSearchParams(location.search).get('skin')
  // 知らない名前を渡されて 404 を読みに行かないよう、表にある物だけ通す
  if (asked && SKIN_FILES.includes(asked)) {
    return asked
  }
  return skinFor(name)
}
