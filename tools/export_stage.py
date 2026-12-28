# stage.blend から stage.glb を書き出す。
#
#   /Applications/Blender.app/Contents/MacOS/Blender -b tools/stage.blend --python tools/export_stage.py
#
# Blender の GUI から File → Export を辿るのと同じことを、コマンド 1 本でやる。
# 書き出しの設定 (選択物だけ / 材質も載せる) を毎回手で合わせずに済むので、
# 「書き出したつもりで設定が違っていた」という取り違えが起きない。
#
# ref_ で始まるオブジェクトは寸法の物差しなので除外する。
#
# 書き出す前に、当たり判定が扱えない形になっていないかを調べる。Blender の中では
# 何も問題なく見えるのに、ゲームに入れて初めて壊れているのが分かる、を減らす。

import bpy
import numpy as np
import bmesh
import sys
import os
import math
import json
from mathutils import Vector

# 物差しの接頭辞。ゲームには持ち込まない
REF_PREFIX = 'ref_'
# 部品の棚と、部品で組んだ見本の建物を置くコレクション。.blend の中の型紙なので出さない
# (2026-11-18 本人「同じ blend に作ろう…これを基準にしていく」)。ステージ側の物は形を共有して使う
PARTS_COLLECTION = 'parts'

# 名前に付けられる札。これ以外の接頭辞は打ち間違いの可能性が高い
# shield_ は**印だけ**。書き出しの上では普通の壁で、名前で役目が読めるようにしてある
# (梯子の脇に立てて、登っている人を撃たれないようにする板)
# 厚みがこれ未満 (m) の板は、判定の箱を下へ THIN_FILL (m) 埋める (板 1 枚の地面が抜けないように)
THIN_MIN = 0.05
THIN_FILL = 1.0

KNOWN_TAGS = ('col_', 'vis_', 'metal_', 'concrete_', 'brick_', 'wood_', 'glass_', 'sand_', 'ref_', 'ladder_', 'shield_')

# 面が何を止めるか。既定は全部止めて、名前で個別に外す。
# (apps/mgo/src/domain/stage/flags.ts と同じ規則。MGO2 が面ごとのビットで持っていたのを借りている)
FLAG_WORDS = ('nodraw', 'noplayer', 'nobullet', 'noeye', 'nocamera', 'notexture')


# 触れる物の名前に入る語。**これが入っていなければ飾り。**
#
# 筏を入れたときに要った。植え込みの葉が 1 枚ずつ判定を持っていて、草むらが
# 壁になっていた。名前を 2600 個付け直すより、**触れる物のほうを名指しする**
# ほうが少ない — 建物と地面は polySurface、それ以外は札で分かる。
#
# 札 (concrete_ / wood_ …) が付いていれば、この一覧に無くても触れる。
# rail は手すり。**細くて頂点が多い**ので、名前が無いと飾りの側に落ちる
# (縦の柵が弾も人も通していた)。手すりは寄りかかれる物なので触れる側に置く。
SOLID_WORDS = ('polysurface', 'stair', 'wall', 'base', 'floor', 'ground', 'rail')

def is_stair(name):
    return 'stair' in name.lower()


# 下に潜れる家具。**座面 (天板) と脚だけが人に当たる。** 名前に bench / table
def is_bench(name):
    lower = name.lower()
    return 'bench' in lower or 'table' in lower


# 土嚢。**人・弾・視線は積みの箱** (袋の三角は網に出さない)。見た目は積みごとに 1 つの形にまとめる。名前に sand_bag
def is_sandbag(name):
    return 'sand_bag' in name.lower()


# 階段を何本の帯に割って上端を拾うか (最低)。帯の幅は STAIR_BIN_MAX (m) 以下にする
STAIR_BINS = 12
STAIR_BIN_MAX = 0.15


def tread_points(obj, faces, main, steps=8):
    """踏み面の上に点を敷き詰める。**頂点の数に左右されずに段の高さを拾うため。**

    stair_plane は帯ごとの一番高い点を拾う。踏み面の頂点は段の縁にしか無いので、
    頂点だけで拾うと空の帯が出て、縁の頂点が入った帯だけで直線を引くことになり、
    傾きが頂点の付き方で変わった。焼き込みの割りすぎを直して頂点が減ったら、MM の
    階段の坂が 0.356 → 0.331 にずれ、真ん中で 7cm 沈んだ (2026-11-09)。
    踏み面の三角ごとに格子状に点を打てば、どの帯にも踏み面の高さが入る
    """
    mw = obj.matrix_world
    pts = []
    for _, n, poly in faces:
        if n.dot(main) < 0.996:
            continue
        vs = [mw @ obj.data.vertices[i].co for i in poly.vertices]
        for k in range(1, len(vs) - 1):
            a, b, c = vs[0], vs[k], vs[k + 1]
            for i in range(steps + 1):
                for j in range(steps + 1 - i):
                    u = i / steps
                    v = j / steps
                    pts.append(to_gltf(a * (1 - u - v) + b * u + c * v))
    return pts


def stair_plane(pts, lo, hi):
    """段を追う坂を作る。**平らさは見ない。**

    階段の天面は段ごとに水平で、高さが揃っていない。平面に乗るかを見ると必ず
    外れて、**高さ 2m の壁**になる (筏の階段が登れなかった)。飾りの多い
    モデルだと上向きの面が 2 万枚あって、そもそも「1 枚の天面」が無い。

    進む向きに帯を切って、帯ごとの一番高い所を拾い、そこへ直線を通す。
    段の角を結んだ線がそのまま歩く面になる。

    見た目は段のまま。**足だけが坂を登る** — 段差 0.25m 以下を勝手に上がる
    仕掛け (moving.ts の STEP_UP) と同じで、絵と足取りは元から一致していない。
    """
    def fit(axis):
        """その向きに帯を切って、帯ごとの上端へ直線を通す。(傾き, 帯の中心, 上端, 平均) か None"""
        span = hi[axis] - lo[axis]
        if span < 0.5:
            return None
        # **帯は段の奥行きより細かく。** 12 本で固定していた頃、長い階段 (UU の stair2、6.9m) では
        # 帯 1 本 (0.58m) に段が 2 つ入り、一番低い帯の上端が 2 段目になって「下の床」を 1 段高く
        # 見積もった。坂の板が地面から浮いて始まり、手前の端に足が掛かって上れなかった (2026-10-21)
        bins = max(STAIR_BINS, int(math.ceil(span / STAIR_BIN_MAX)))
        tops = {}
        for x, y, z in pts:
            i = min(bins - 1, int(((x if axis == 0 else z) - lo[axis]) / span * bins))
            tops[i] = max(tops.get(i, -1e9), y)
        if len(tops) < 3:
            return None
        n = len(tops)
        cs = [lo[axis] + (i + 0.5) / bins * span for i in tops]
        ys = list(tops.values())
        mean_c = sum(cs) / n
        mean_y = sum(ys) / n
        denom = sum((c - mean_c) ** 2 for c in cs)
        if denom < 1e-9:
            return None
        grad = sum((c - mean_c) * (y - mean_y) for c, y in zip(cs, ys)) / denom
        return grad, cs, ys, mean_c, mean_y

    # **進む向きは、高さが変わる向き。** 長い辺の向きと決め打ちしていて、長さより幅の広い
    # 階段 (UU の stair1、幅 6.5m・長さ 4m) を横向きと取り違え、坂が付かなかった (2026-10-21)
    fits = [(axis, fit(axis)) for axis in (0, 2)]
    fits = [(axis, f) for axis, f in fits if f is not None]
    if not fits:
        return None
    axis, (grad, cs, ys, mean_c, mean_y) = max(fits, key=lambda af: abs(af[1][0]))
    if abs(grad) < 0.05:
        return None

    h = mean_y + grad * (lo[axis] - mean_c)
    # 1 段の高さ。帯の上端を高さで並べ、隣との差の真ん中を取る (坂の板を下げる量に使う)
    levels = sorted(set(round(y, 2) for y in ys))
    diffs = sorted(b - a for a, b in zip(levels, levels[1:]) if b - a > 0.03)
    riser = diffs[len(diffs) // 2] if diffs else 0.0
    return {
        'h': round(h, 4),
        'dx': round(grad if axis == 0 else 0.0, 5),
        'dz': round(0.0 if axis == 0 else grad, 5),
        'riser': round(riser, 3),
        # 下の床 (1 段目の天面 − 1 段) と上の床 (最上段の天面 + 1 段)。坂の板の両端
        'foot': round(levels[0] - riser, 3),
        'head': round(levels[-1] + riser, 3),
    }


# 名前で飾りと分かる物。**細かさに関わらず素通り。**
#
# 筏の草木がこれ。pCube は元のモデルの作り手が植え込みに付けた名前で、
# 頂点の数は物によって違う (低い草は数百しか無い)。細かさだけで分けると
# 半分が壁に残る。
DECORATION_WORDS = ('pcube',)

# 飾りと見なす細かさ (頂点)。**箱は飾りにしない。**
#
# 名前だけで決めると、札を付けていない普通の壁まで素通りになる (モールの箱が
# 全部そうなった)。葉や植え込みは頂点が数千あるので、そこで分ける。
DECORATION_MIN_VERTS = 2_000


def is_decoration(obj):
    """飾りか。**触れる物の名前でも札でも無く、かつ細かい**物だけ"""
    lower = obj.name.lower()
    # **書いてある宣言が勝つ。** noplayer などを名前に書いた物を勝手に変えない
    # (モールの手すりが「弾は止める」と書いてあるのに素通りになった)
    if any(word in lower for word in FLAG_WORDS):
        return False
    if any(tag in lower for tag in KNOWN_TAGS):
        return False
    if any(word in lower for word in SOLID_WORDS):
        return False
    if any(word in lower for word in DECORATION_WORDS):
        return True
    return len(obj.data.vertices) >= DECORATION_MIN_VERTS


def flags_of(obj):
    name = obj.name
    flags = {'draw': True, 'player': True, 'bullet': True, 'eye': True, 'camera': True}
    # 飾り。**素通りできる** — vis_ を手で付けたのと同じ扱い
    if is_decoration(obj):
        flags['player'] = False
        flags['bullet'] = False
        flags['camera'] = False
        flags['eye'] = False
    # 旧: 判定だけ (見えない)。見えない物が視線を止めるのはおかしいので eye を外す
    if 'col_' in name:
        flags['draw'] = False
        flags['eye'] = False
    # 旧: 描画だけ。飾りなので人も弾もカメラも通す
    if 'vis_' in name:
        flags['player'] = False
        flags['bullet'] = False
        flags['camera'] = False
    for word in FLAG_WORDS:
        if word in name:
            flags[word[2:]] = False
    # 投げた物を止めるか。既定は弾と同じ。弾は通すが投げた物は止める金網は blockthrow
    # (apps/mgo/src/domain/stage/flags.ts と揃える)
    flags['thrown'] = flags['bullet'] or 'blockthrow' in name
    return flags


# 体の高さ (m)。apps/mgo/src/presentation/scene/actor/player.ts の PLAYER_HEIGHT と揃える。
# くぐれる隙間かどうかの判断に使う
PLAYER_HEIGHT = 1.8

# 足を乗せられる段差 (m)。apps/mgo/src/domain/player/moving.ts の STEP_UP
STEP_UP = 0.25


def check(objects):
    """
    当たり判定の前提を満たしているか調べる。

    判定は XZ 平面の AABB なので、回した箱は回す前の箱として扱われる。
    Blender の中では斜めの壁に見えていても、ゲームでは軸に沿った箱になる。
    この食い違いは実際に歩くまで気づけないので、書き出す前に言う。
    """
    problems = []
    for obj in objects:
        # 浮いているが、下をくぐれない高さ。
        #
        # **見た目と通れるかが食い違う。** 下が空いて見えるのに体が入らないので、
        # 「なぜかここだけ通れない」という形で出る。乗るための台なら段差
        # (STEP_UP) 以下に、くぐらせるなら体の高さ以上に離す。
        bottom = min((obj.matrix_world @ v.co).z for v in obj.data.vertices) if obj.data.vertices else 0
        if STEP_UP < bottom < PLAYER_HEIGHT:
            problems.append(
                f'{obj.name}: 下面が {bottom:.2f}m に浮いている '
                f'(隙間が体の高さ {PLAYER_HEIGHT}m に足りず、くぐれない)'
            )

        # 回転。90 度の倍数なら AABB として破綻しない
        for axis, angle in zip('XYZ', obj.rotation_euler):
            degrees = math.degrees(angle) % 90
            if min(degrees, 90 - degrees) > 0.5:
                problems.append(
                    f'{obj.name}: {axis} 軸に {math.degrees(angle):.1f}° 回っている '
                    f'(判定は回す前の箱になる)'
                )
                break

        # 潰れた箱。判定が消えるか、面が裏返る
        if min(obj.dimensions) < 0.01:
            problems.append(f'{obj.name}: 厚みが無い ({tuple(round(d, 3) for d in obj.dimensions)})')

        # 札の打ち間違い。metall_ のような名前は既定の材質になって静かにずれる
        head = obj.name.split('_')[0] + '_'
        if '_' in obj.name and head not in KNOWN_TAGS and not obj.name[0].isdigit():
            known = any(obj.name.startswith(tag) for tag in KNOWN_TAGS)
            if not known:
                problems.append(f'{obj.name}: 知らない札 "{head}" (材質は既定になる)')

    return problems

root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

# 書き出し先は**元データの名前から決める**。
#
# 長らく stage.glb 固定で、ステージが 1 枚しか無いうちは足りていた。
# 2 枚目 (stage_training) を作った時点で、書き出すたびに前のステージを
# 潰すことになる — しかも潰れたことに気づけるのは、そのステージの部屋に
# 入った時なので遠い。
#
#     tools/raw/stage_mall.blend  →  packages/assets/models/stage_mall.glb / .json
#
# 名前は札と同じ考え方で、**ファイル名がそのまま宣言**。どのステージが
# 乗っているかを、中身を開かずに知れる状態を保つ。
stage_name = os.path.splitext(os.path.basename(bpy.data.filepath))[0]
glb_path = os.path.join(root, 'packages', 'assets', 'models', stage_name + '.glb')

# **編集モードで保存された .blend を受ける。**
#
# Blender は最後のモードごと保存する。Edit Mode のまま Ctrl+S された .blend を
# 開くと、object の操作が全部 poll() で弾かれて書き出しがそこで止まる
# (RuntimeError: context is incorrect)。作っている本人にとっては
# 「保存しただけ」なので、原因が結び付かない。
#
# こちらで Object Mode へ戻してから始める。開いているのは別プロセスなので、
# 人が触っている Blender には影響しない。
if bpy.context.view_layer.objects.active is None:
    for candidate in bpy.context.scene.objects:
        if candidate.type == 'MESH':
            bpy.context.view_layer.objects.active = candidate
            break
if bpy.context.object is not None and bpy.context.object.mode != 'OBJECT':
    bpy.ops.object.mode_set(mode='OBJECT')

bpy.ops.object.select_all(action='DESELECT')

# --- 部品の棚と見本の建物は出さない -------------------------------------------
#
# `parts` コレクションは .blend の中の型紙。見た目 (glb) から外すだけでは足りず、
# 当たりの箱 (json) と当たりの三角 (mesh.bin) には入っていた (2026-11-18)。
# 書き出し用に読んだ写しなので、**最初に物ごと消す**。形はステージの物と共有して
# いるので、物を消しても形は残る。
_parts = bpy.data.collections.get(PARTS_COLLECTION)
if _parts:
    _gone = list(_parts.all_objects)
    for _obj in _gone:
        bpy.data.objects.remove(_obj)
    print(f'  部品の棚と見本: {len(_gone)} 個を出さない')
    if bpy.context.view_layer.objects.active is None:
        bpy.context.view_layer.objects.active = next((o for o in bpy.context.scene.objects if o.type == 'MESH'), None)

# --- 基地の工具箱 -------------------------------------------------------------
#
# **基地には工具箱を置く。** 筏の基地にある古い軍用の箱 (tools/props/crate.blend
# の wood_toolbox、0.86 × 1.08 × 0.30m) を、基地の印 (meta_*base*) の真下の床へ
# 置いてから書き出す。ステージを作る側は印を置くだけでよく、箱を毎回持ち込まない。
#
# 置くのは印の真ん中。湧く位置は印から半径 1.5m の輪の上 (Game.ts の SPAWN_SPREAD)
# なので、箱 (半径 0.7m 以内) の上には湧かない。
#
# 筏のように**自分の .blend に箱を持っているステージには置かない** (二重になる)。
# 名前に toolbox か old_military_crate を含む物があれば、それが箱。
# `boxcol` は人の層を外枠の箱にする札 (蓋の開いた箱の中へ足が落ちないように)
TOOLBOX_PREFIX = 'wood_toolbox'
TOOLBOX_SUFFIX = '_boxcol'
TOOLBOX_BLEND = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'props', 'crate.blend')


def is_base_marker(obj):
    lower = obj.name.lower()
    # CAP の設置ポイント (meta_cap_base_*) は基地ではない。湧く所でも補給できる所でもない
    return obj.type == 'EMPTY' and lower.startswith('meta_') and 'base' in lower and not lower.startswith(CAP_PREFIX)


# CAP の印 (下の「CAP」の節)。基地の印と名前が似ているので、ここで分ける
CAP_PREFIX = 'meta_cap'


def place_toolboxes():
    if any('toolbox' in o.name.lower() or 'old_military_crate' in o.name.lower() for o in bpy.data.objects):
        print('  工具箱: .blend に入っているので置かない')
        return
    markers = [o for o in bpy.context.scene.objects if is_base_marker(o)]
    if not markers:
        return
    with bpy.data.libraries.load(TOOLBOX_BLEND, link=False) as (src, dst):
        dst.objects = ['wood_toolbox']
    template = dst.objects[0]
    # **隠した物も床として見る。** scene.ray_cast は画面で隠した物 (目のアイコンを閉じた物) を
    # 素通りする。作業中に地面を隠したまま書き出すと、床が見つからず工具箱が印の高さ (宙) に
    # 置かれた (UU、2026-10-21)。ここは書き出し用に読んだ複製なので、出しても .blend は変わらない
    for obj in bpy.context.scene.objects:
        if obj.hide_get():
            obj.hide_set(False)
    depsgraph = bpy.context.evaluated_depsgraph_get()
    for marker in markers:
        at = marker.matrix_world.translation.copy()
        # 印は床から浮かせて (ときに床に埋めて) 置かれる。1m 上から真下へ線を引いて床の天面を取る
        hit, where, *_ = bpy.context.scene.ray_cast(depsgraph, at + Vector((0, 0, 1.0)), Vector((0, 0, -1.0)))
        box = template if marker is markers[0] else template.copy()
        box.name = (TOOLBOX_PREFIX + '_' + marker.name.lower().replace('meta_', '').replace('base', '').strip('_') or TOOLBOX_PREFIX) + TOOLBOX_SUFFIX
        box.location = Vector((at.x, at.y, where.z if hit else at.z))
        bpy.context.scene.collection.objects.link(box)
        print(f'  工具箱: {marker.name} の下 ({box.location.x:.1f}, {box.location.y:.1f}, {box.location.z:.2f}) に {box.name} を置いた' + ('' if hit else ' (床が見つからず印の高さ)'))


place_toolboxes()

# --- 親の札を子に配る -----------------------------------------------------------
#
# 持ち込みのモデル (Sketchfab) は空 (Empty) の根の下にメッシュがぶら下がっていて、
# 札を付けるのは根の名前 (`metal_rustCar1`)。メッシュは元の名前 (`Plane_Details_0`) の
# ままなので、札無し + 頂点が多い = 飾り、と読まれて**人も弾も素通り**した (錆びた車を
# すり抜けた)。札は名前で読む決まりなので、親の札を子の名前の頭に写しておく。
# 読み込んだ複製に対してやるので .blend は変わらない。
TAG_WORDS = KNOWN_TAGS + ('col_', 'vis_')


def has_tag(name):
    lower = name.lower()
    return any(tag in lower for tag in TAG_WORDS)


_inherited = 0
for obj in bpy.context.scene.objects:
    if obj.type != 'MESH' or has_tag(obj.name):
        continue
    parent = obj.parent
    while parent is not None and not has_tag(parent.name):
        parent = parent.parent
    if parent is None:
        continue
    obj.name = parent.name + '_' + obj.name
    _inherited += 1
if _inherited:
    print(f'  親の札を子に写した: {_inherited} 個')

# --- 絵の無い画像を材質から外す ---------------------------------------------
#
# 元のファイルが無い画像 (Downloads から持ち込んで消した、など) が材質に繋がって
# いると、glb には**中身の無い texture** が出る。読む側 (three の GLTFLoader) はそこで
# 読み込みごと失敗し、ステージはブロックアウト (豆腐と平らな地面) のまま — 「別の
# ステージが出た」「湧く位置がおかしい」になる。1 枚の絵のために全部を失わない。
# 繋ぎを外して材質の色だけで出し、どの物のどの絵かを出す (本人が繋ぎ直せるように)
_missing = []
_swapped = []
for obj in bpy.context.scene.objects:
    if obj.type != 'MESH' or obj.name.startswith(REF_PREFIX):
        continue
    for slot in obj.material_slots:
        mat = slot.material
        if not mat or not mat.use_nodes:
            continue
        for node in list(mat.node_tree.nodes):
            if node.type != 'TEX_IMAGE' or not node.image:
                continue
            image = node.image
            if image.size[0] > 0 and image.size[1] > 0:
                continue
            # 同じファイル名の読める絵が他にあれば、それに差し替える。持ち込みを 2 度
            # 取り込むと `.001` の複製ができ、片方だけ元の場所が消えることがある
            base = os.path.basename(image.filepath)
            twin = next((im for im in bpy.data.images if im is not image and im.size[0] > 0
                         and os.path.basename(im.filepath) == base), None) if base else None
            if twin is not None:
                node.image = twin
                _swapped.append((obj.name, mat.name, image.name, twin.name))
                continue
            for link in [l for l in mat.node_tree.links if l.from_node == node]:
                mat.node_tree.links.remove(link)
            _missing.append((obj.name, mat.name, image.name, image.filepath))
if _swapped:
    print('\n--- 絵が読めないので、同じファイル名の読める絵に差し替えた ---')
    for name, mat, img, twin in _swapped:
        print(f'  {name} / {mat}: {img} → {twin}')
if _missing:
    print('\n--- 絵が読めない (材質から外して出した。ファイルを置き直して繋ぎ直す) ---')
    for name, mat, img, path in _missing:
        print(f'  {name} / {mat}: {img}  ({path})')
    print('')

exported = []
skipped = []
for obj in bpy.context.scene.objects:
    if obj.type != 'MESH':
        continue
    if obj.name.startswith(REF_PREFIX):
        skipped.append(obj.name)
        continue
    obj.select_set(True)
    exported.append(obj.name)

if not exported:
    raise SystemExit('書き出すメッシュが無い')

# --- モディファイアを先に確定させる ------------------------------------------
#
# glb はモディファイアを確定させて出す (export_apply) のに、箱・坂・三角の網は
# obj.data (確定前の形) を読んでいた。Array で組んだ階段は**絵は 12 段、判定は
# 1 段**になって登れない。ここで全部の形を確定させ、以降は 1 つの形だけを見る。
#
# 読み込んだ複製に対してやるので (-b で保存しない)、.blend は変わらない。
# 形を共有している物 (Alt+D の複製) は、その物だけ新しい形に付け替える。
#
# **先に全部を評価してから、付け替える。** 1 個付け替えるたびに評価し直すと、
# 残りの物のモディファイアが毎回計算し直される (土嚢 97 個の Decimate で 97 × 97 回、
# 何十分も終わらなかった)。評価は 1 度で済ませ、付け替えはその後にまとめてやる。
#
# **同じ形に同じモディファイアなら、確定した形も共有する。** 土嚢 97 個は 14 種の形を
# 共有していて、そこに同じ Decimate が付く。1 個ずつ確定させると 97 個の別々の形に
# なり、glb が 97 倍膨らむし、空の焼き込みも (共有していない物として) 97 個ぶん焼く。
#
# **1cm 未満のベベルは外す。** 窓枠や腕金に付けた 3〜8mm のベベル (segments 2) は
# ゲームの距離では見えないのに三角を 5〜6 倍にする (桟 1 組で 2 万枚)。上限で
# 間引かれても頂点は残るので、glb が 1 つ 0.5MB ずつ膨らんだ。
BEVEL_MIN_WIDTH = 0.01
thin_bevels = 0
for obj in bpy.context.scene.objects:
    if obj.type != 'MESH' or not obj.select_get():
        continue
    for mod in list(obj.modifiers):
        if mod.type == 'BEVEL' and mod.width < BEVEL_MIN_WIDTH:
            obj.modifiers.remove(mod)
            thin_bevels += 1
if thin_bevels:
    print(f'  {BEVEL_MIN_WIDTH * 100:.0f}cm 未満のベベルを外した: {thin_bevels} 個')

# **「同じモディファイアか」は設定の値まで見る。** 種類と Decimate の比だけで見ていた頃は、
# 同じ形 (Cylinder) に付けた Array (ジオメトリノード) が数も向きも違うのに 1 つの結果を
# 使い回し、斜めに置いた鉄筋が縦に並んだ (2026-11-07 本人「blender だと横に array して
# いるのに描画は z の方向」)。ジオメトリノードと、別の物を参照するモディファイア
# (Array の物でずらす・Mirror の物など) は置き場所で結果が変わりうるので、使い回さない
_SKIP_PROPS = {'rna_type', 'name', 'persistent_uid', 'is_active', 'is_override_data', 'show_expanded',
               'show_in_editmode', 'show_on_cage', 'show_viewport', 'show_render', 'execution_time',
               'use_pin_to_last'}


def _hashable(value):
    if isinstance(value, (str, int, float, bool)) or value is None:
        return value
    if hasattr(value, 'name') and hasattr(value, 'bl_rna'):
        return ('ID', value.name)
    if isinstance(value, (set, frozenset)):
        return tuple(sorted(str(v) for v in value))
    try:
        return tuple(_hashable(v) for v in value)
    except TypeError:
        return repr(value)


def modifier_key(obj, mod):
    values = []
    refers_object = False
    for prop in mod.bl_rna.properties:
        if prop.identifier in _SKIP_PROPS:
            continue
        try:
            value = getattr(mod, prop.identifier)
        except AttributeError:
            continue
        if isinstance(value, bpy.types.Object):
            refers_object = True
        values.append((prop.identifier, _hashable(value)))
    if mod.type == 'NODES':
        # 入力の値は Blender の版で読み方が違う (5.2 は keys() が無い)。置き場所ごとに確定させるので要らない
        refers_object = True
    return (mod.type, tuple(values), obj.name if refers_object else None)


baked = []
baked_by_key = {}
depsgraph = bpy.context.evaluated_depsgraph_get()
for obj in bpy.context.scene.objects:
    if obj.type != 'MESH' or not obj.select_get() or not obj.modifiers:
        continue
    key = (obj.data.name, tuple(modifier_key(obj, m) for m in obj.modifiers))
    mesh = baked_by_key.get(key)
    if mesh is None:
        mesh = bpy.data.meshes.new_from_object(obj.evaluated_get(depsgraph))
        mesh.name = obj.data.name + '_baked'
        baked_by_key[key] = mesh
    baked.append((obj, mesh))
for obj, mesh in baked:
    obj.modifiers.clear()
    obj.data = mesh
if baked:
    print(f'  モディファイアを確定させた: {len(baked)} 個 (形 {len(baked_by_key)} 種類)')

# --- 汚れの板を材質ごとに 1 つにまとめる ---------------------------------------
#
# 汚れの板 (vis_decal_*) は建物ごとに別の物で作ってあり、そのまま出すと物の数だけ
# 描く回数が増える (city で 68 回)。three は勝手にまとめないので、ここで 1 つの物に
# 合わせる。glTF は材質ごとに 1 つの塊になるので、**描く回数は材質の数 (6) になる**
# (本人 2026-10-15)。.blend の側は建物ごとのまま (作り直しや消すのが楽)。
#
# 材質は**中身が同じなら 1 つに寄せる**。建物ごとに作った時に decal_streak.001 … と
# 写しができていて、同じ画像を指す材質が 6 つあった。写しのままでは塊も 6 つに割れる。
#
# 合わせた物の名前は decal を含む — 画面の側が名前で深さの寄せ方を決めている (stage.ts)。
def _material_key(mat):
    if not mat.use_nodes or not mat.node_tree:
        return ('plain', mat.name)
    nodes = []
    for node in mat.node_tree.nodes:
        values = []
        for socket in node.inputs:
            if socket.is_linked or not hasattr(socket, 'default_value'):
                continue
            v = socket.default_value
            try:
                v = tuple(round(x, 4) for x in v)
            except TypeError:
                v = round(v, 4) if isinstance(v, float) else v
            values.append((socket.name, v))
        image = node.image.filepath if node.type == 'TEX_IMAGE' and node.image else None
        nodes.append((node.type, image, tuple(values)))
    links = tuple(sorted((l.from_node.type, l.from_socket.name, l.to_node.type, l.to_socket.name) for l in mat.node_tree.links))
    return (getattr(mat, 'blend_method', None), tuple(sorted(nodes, key=str)), links)


decals = [o for o in bpy.context.scene.objects if o.type == 'MESH' and o.select_get() and 'vis_decal' in o.name]
if len(decals) > 1:
    canon = {}
    for obj in decals:
        for slot in obj.material_slots:
            if slot.material:
                slot.material = canon.setdefault(_material_key(slot.material), slot.material)
    with bpy.context.temp_override(active_object=decals[0], object=decals[0], selected_objects=decals, selected_editable_objects=decals):
        bpy.ops.object.join()
    merged = decals[0]
    merged.name = 'vis_decal_merged_nouv'
    # 同じ材質が別の枠に入ったまま残るので、1 つの枠に寄せてから空いた枠を消す
    mesh = merged.data
    first = {}
    remap = []
    for i, mat in enumerate(mesh.materials):
        remap.append(first.setdefault(mat.name if mat else None, i))
    for poly in mesh.polygons:
        poly.material_index = remap[poly.material_index]
    for i in reversed(range(len(mesh.materials))):
        if remap[i] != i:
            mesh.materials.pop(index=i)
            # 消した枠より後ろの番号を詰める
            for poly in mesh.polygons:
                if poly.material_index > i:
                    poly.material_index -= 1
    print(f'  汚れの板を合わせた: {len(decals)} 個 → 1 個 (材質 {len(mesh.materials)})')


# --- 置き物の三角を落とす ----------------------------------------------------
#
# 木箱のような持ち込みの形は 1 つ 1,600 枚ほどある。壁や床は 12 枚。**置き物 1 つに
# これ以上は要らない** — 人・視線・弾の判定は三角の網 (mesh.bin) を引くので、
# 細かいほど毎コマ重くなる。上の予算 (VERTEX_BUDGET) は全体の大きさの話で、
# 1 つ 1 つの細かさは見ていなかった (木箱 5 つで 2,120 枚 → 10,110 枚)。
#
# 形のデータ (mesh) ごとに 1 回だけ間引き、共有している物には同じ形を付け直す。
# ここで確定させるので、glb も mesh.bin も同じ形になる。
PROP_TRI_CAP = 400
# 平らと見なす角度 (度)。板の反りは残し、同一面の分割だけ溶かす
PROP_PLANAR_ANGLE = 8
# 溶かしてもこれを超える曲面の置き物は、辺を潰して PROP_COLLAPSE_TO まで落とす
PROP_COLLAPSE_ABOVE = 6000
PROP_COLLAPSE_TO = 4000
thinned = {}
for obj in list(bpy.context.scene.objects):
    if obj.type != 'MESH' or not obj.select_get():
        continue
    # **汚れの板は間引かない。** 合わせた板は 400 枚を超えるので置き物と同じに扱われ、
    # 平らな面を溶かされていた。入り口の踏み跡の道は地面に寝た板で、濃さを真ん中の線の
    # 頂点の UV (v = 1) に持たせている — 溶かすと縁の頂点 (v = 0) だけが残り、道全体が
    # 縁の薄さになって薄いシミに見えた (本人 2026-10-17「blender だと黒い模様が出てるのに
    # three だと出ない」)。delimit UV は UV の島の境目しか守らない
    if 'decal' in obj.name:
        continue
    # **シート (vis_sheet_*) も間引かない。** 皺は数度の起伏の積み重ねで、平らと見なす
    # 角度 (PROP_PLANAR_ANGLE) の内側に入る。溶かすと大きな三角に潰れて、皺の代わりに
    # 斑な影が出た (2026-11-04 足場のブルーシート)。網目は作る側 (tools/scaffold_sheet.py)
    # で粗さを決めてある
    if 'vis_sheet' in obj.name:
        continue
    mesh = obj.data
    if mesh.name in thinned:
        obj.data = thinned[mesh.name]
        continue
    mesh.calc_loop_triangles()
    tris = len(mesh.loop_triangles)
    if tris <= PROP_TRI_CAP:
        continue
    # **平らな面をまとめる (PLANAR)。** 辺を潰す (COLLAPSE) と UV の島をまたいで
    # 頂点が寄り、絵の外 (黒) を拾う所ができた (木箱の面に黒い抜け)。平らな面を
    # 溶かすだけなら UV の境目 (delimit UV) を守れる。板のような物は面の大半が
    # 平らなので、これで十分に減る。上限 (PROP_TRI_CAP) は目安で、届かなくてもよい
    mod = obj.modifiers.new(name='prop_cap', type='DECIMATE')
    mod.decimate_type = 'DISSOLVE'
    mod.angle_limit = math.radians(PROP_PLANAR_ANGLE)
    mod.delimit = {'UV', 'SHARP', 'MATERIAL'}
    mod.use_dissolve_boundaries = False
    depsgraph = bpy.context.evaluated_depsgraph_get()
    slim = bpy.data.meshes.new_from_object(obj.evaluated_get(depsgraph))
    slim.name = mesh.name + '_slim'
    obj.modifiers.remove(mod)
    # 曲面の置き物 (車) は平らな面が無いので、溶かしても 11,000 枚残る。**そこから先は
    # 辺を潰して (COLLAPSE) 落とす。** UV の島をまたいで潰れる (木箱の黒い抜け) ので
    # 平らな物には使わず、溶かしても PROP_COLLAPSE_ABOVE を超える物にだけ掛ける
    slim.calc_loop_triangles()
    if len(slim.loop_triangles) > PROP_COLLAPSE_ABOVE:
        obj.data = slim
        mod = obj.modifiers.new(name='prop_collapse', type='DECIMATE')
        mod.decimate_type = 'COLLAPSE'
        mod.ratio = PROP_COLLAPSE_TO / len(slim.loop_triangles)
        mod.use_collapse_triangulate = True
        depsgraph = bpy.context.evaluated_depsgraph_get()
        collapsed = bpy.data.meshes.new_from_object(obj.evaluated_get(depsgraph))
        collapsed.name = mesh.name + '_slim'
        obj.modifiers.remove(mod)
        slim = collapsed
    # **5 角以上の面はここで三角に割る。** 平らな面を溶かすと、窓の口を彫った壁が
    # 穴の周りで 37 頂点のような複雑な多角形になる。それを glTF の書き出しに割らせると
    # 一部の三角が裏返り (頂点法線が巻き順と逆)、影の浮かせ量が壁の中を向いて
    # 三角やブロックの形に割れた (建物 9 と区画 32 の 2F)。耳切りで割れば裏返らない
    ngons = [p for p in slim.polygons if len(p.vertices) > 4]
    if ngons:
        tri_bm = bmesh.new()
        tri_bm.from_mesh(slim)
        tri_bm.faces.ensure_lookup_table()
        bmesh.ops.triangulate(tri_bm, faces=[tri_bm.faces[p.index] for p in ngons], quad_method='BEAUTY', ngon_method='EAR_CLIP')
        tri_bm.to_mesh(slim)
        tri_bm.free()
    obj.data = slim
    thinned[mesh.name] = slim
    slim.calc_loop_triangles()
    print(f'  {obj.name}: 三角 {tris:,} → {len(slim.loop_triangles):,} に間引いた (上限 {PROP_TRI_CAP})')

# --- 空の見え方を焼く (任意) ---------------------------------------------------
#
#   $BLENDER -b tools/raw/stage_mm.blend --python tools/export_stage.py -- --bake [試行回数]
#
# bake_stage.py を**読み込んだ複製に対して**掛ける。あちらは .blend に保存する作りだが、
# 開いている .blend を書き換えない (本人が編集中) し、面を割った形を元に残さない。
# 毎回焼くと 1 分ほど掛かるので、豆腐を動かしている間は付けず、形が落ち着いたら付ける。
#
# **間引いた後に焼く。** 焼くのは頂点ごとの光線なので、置き物を間引く前に掛けると
# 土嚢 74 個 (1 つ 8,900 面) で終わらなくなった (10 分で打ち切り)。間引きは形を作り直す
# (new_from_object) ので、先に焼いても置き物の分は捨てられていた。
# **箱は共有を解いてから焼く。** bake_stage は形を共有している物を焼かない (車 10 台で
# 1 つの形を使い回す物に、最後の 1 台の明るさを乗せないため)。豆腐の建物は Alt+D の
# 複製で 1 つの形を 130 個で使い回しているので、そのままだと全部が「空が全部見える」
# (1.0) のまま — 床 (sand_ground) だけ暗くなって壁は明るい、部屋の中が明るすぎる正体。
# 面の少ない箱だけ自分の形にする。置き物 (土嚢・車) は共有のまま (数が多く、形も細かい)
BAKE_UNSHARE_MAX_FACES = 60
# **焼く前の形。判定 (mesh.bin) はこちらから取る。** 焼きは頂点に明るさを持たせる
# ために面を 2m 刻みに割る。割った形をそのまま判定に出すと、当たる形は同じなのに
# 三角が 4 倍 (7 万 → 30 万枚、mesh.bin 2.7MB → 11MB) になる。割る前の形を控える
PRE_BAKE = {}
_argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
if '--bake' in _argv:
    _unshared = 0
    for obj in bpy.context.scene.objects:
        if obj.type != 'MESH' or not obj.select_get() or obj.data.users <= 1:
            continue
        if len(obj.data.polygons) > BAKE_UNSHARE_MAX_FACES:
            continue
        obj.data = obj.data.copy()
        _unshared += 1
    if _unshared:
        print(f'  焼くために形の共有を解いた: {_unshared} 個')
    for obj in bpy.context.scene.objects:
        if obj.type == 'MESH' and obj.select_get():
            PRE_BAKE[obj.name] = obj.data.copy()
    import importlib.util
    _spec = importlib.util.spec_from_file_location('bake_stage', os.path.join(os.path.dirname(os.path.abspath(__file__)), 'bake_stage.py'))
    _bake = importlib.util.module_from_spec(_spec)
    _spec.loader.exec_module(_bake)
    _at = _argv.index('--bake')
    _samples = int(_argv[_at + 1]) if len(_argv) > _at + 1 and _argv[_at + 1].isdigit() else 24
    _bake.run(_samples, save=False)

problems = check([o for o in bpy.context.scene.objects if o.select_get()])
if problems:
    print('\n--- 直したほうがよい点 ---')
    for problem in problems:
        print(f'  {problem}')
    print('')

# サーバーにも同じ形を渡す。
#
# サーバーは「見えている相手だけ配る」ために遮蔽を判定する必要があるが、
# glb を読むには glTF の解析が要る。判定に使うのは箱の位置と寸法だけなので、
# それだけを JSON に落とす。glb と同時に書くので、片方だけ古いことが起きない。
#
# Blender は Z が上、glTF は Y が上。ここで揃えておく。
import mathutils


def to_gltf(v):
    """Blender (Z が上) の座標を glTF (Y が上) へ。"""
    return (v.x, v.z, -v.y)


def gltf_bounds(obj):
    pts = [to_gltf(obj.matrix_world @ mathutils.Vector(c)) for c in obj.bound_box]
    lo = [min(p[i] for p in pts) for i in range(3)]
    hi = [max(p[i] for p in pts) for i in range(3)]
    return lo, hi


def top_plane(obj, lo, hi):
    """
    上面の傾きを測る。

    判定は「XZ の四角 + 上面の高さ」しか持てないので、平らな上面しか表せなかった。
    高さを 1 つの数ではなく**平面**にすれば、同じ形のまま坂が置ける。
    箱は傾き 0 の平面なので、これまでの形はそのまま通る。

    上を向いた面の頂点に平面を当てはめる。当てはまらない形 (球や凸凹) は
    平らな蓋として扱う — 表せないものを無理に近似すると、見た目と判定が食い違う。
    """
    mw = obj.matrix_world
    nm = mw.to_3x3().inverted().transposed()

    flat = {'h': round(hi[1], 4), 'dx': 0.0, 'dz': 0.0}

    # 上を向いた面を全部混ぜてはいけない。傾いた板は、広い面も細い側面も
    # 上を向くので、両方の頂点をまとめると 1 枚の平面に乗らなくなる。
    # 「歩く面」= 上から見た面積が最大の面を選び、それと同じ向きの面だけを使う。
    faces = []
    for poly in obj.data.polygons:
        n = (nm @ poly.normal).normalized()
        if n.z < 0.3:            # 上を向いていない面は上面ではない
            continue
        faces.append((poly.area * n.z, n, poly))
    if not faces:
        return flat

    _, main, _ = max(faces, key=lambda f: f[0])

    pts = []
    for _, n, poly in faces:
        if n.dot(main) < 0.996:   # 5 度以上ずれた面は別の面
            continue
        for i in poly.vertices:
            pts.append(to_gltf(mw @ obj.data.vertices[i].co))

    if len(pts) < 3:
        return flat

    # 最小二乗で y = A + B*x + C*z を解く (3x3 の正規方程式)
    n = len(pts)
    sx = sum(p[0] for p in pts)
    sz = sum(p[2] for p in pts)
    sy = sum(p[1] for p in pts)
    sxx = sum(p[0] * p[0] for p in pts)
    szz = sum(p[2] * p[2] for p in pts)
    sxz = sum(p[0] * p[2] for p in pts)
    sxy = sum(p[0] * p[1] for p in pts)
    szy = sum(p[2] * p[1] for p in pts)

    m = [[n, sx, sz], [sx, sxx, sxz], [sz, sxz, szz]]
    rhs = [sy, sxy, szy]

    # ガウスの消去法。退化していたら平らとして返す
    for col in range(3):
        pivot = max(range(col, 3), key=lambda r: abs(m[r][col]))
        if abs(m[pivot][col]) < 1e-9:
            return flat
        m[col], m[pivot] = m[pivot], m[col]
        rhs[col], rhs[pivot] = rhs[pivot], rhs[col]
        for r in range(3):
            if r == col:
                continue
            f = m[r][col] / m[col][col]
            for c in range(col, 3):
                m[r][c] -= f * m[col][c]
            rhs[r] -= f * rhs[col]
    a, b, c = (rhs[i] / m[i][i] for i in range(3))

    # 選んだ面が本当に平らか。
    #
    # **階段だけは段のままで受ける。** 段の天面は水平で、高さが段ごとに違う。
    # 平らさを見ると必ず外れるので、坂が付かず**高さ 2m の壁**になっていた
    # (筏の階段が登れなかった)。段の真ん中を通る平面がそのまま歩く面になる
    # ので、許す幅を段 1 つぶんまで広げる。
    #
    # 見た目は段のまま。**足だけが坂を登る** — 段差 0.25m 以下を勝手に上がる
    # 仕掛け (moving.ts の STEP_UP) と同じで、絵と足取りは元から一致していない。
    # 階段は平らさを見ない。**段を追う坂**を別に作る
    if is_stair(obj.name):
        return stair_plane(tread_points(obj, faces, main) or pts, lo, hi) or flat

    worst = max(abs(p[1] - (a + b * p[0] + c * p[2])) for p in pts)
    if worst > 0.05:
        return flat

    # その面より上に飛び出している所が無いか。あれば「歩く面」ではない
    for v in obj.data.vertices:
        g = to_gltf(mw @ v.co)
        if g[1] - (a + b * g[0] + c * g[2]) > 0.05:
            return flat

    if abs(b) < 0.01 and abs(c) < 0.01:
        return flat

    # --- 板の厚み ---
    #
    # **坂の下は空いている。** 上面より下がどこまで詰まっているかを測る。
    #
    # 箱は上下を平らな面で切っているので、傾いた板を入れると**下が三角形に
    # 埋まる**。坂の脇にしゃがんだ相手が誰からも見えなくなっていた
    # (sim/space/vision.ts が上は切っているが、下は切っていなかった)。
    #
    # 上面から一番深い頂点までの距離をそのまま厚みにする。楔のように下まで
    # 詰まっている形なら厚み = 高さになって、今までどおり全部が塞がる。
    # **表せない形を無理に薄くしない。**
    thick = 0.0
    for v in obj.data.vertices:
        g = to_gltf(mw @ v.co)
        thick = max(thick, (a + b * g[0] + c * g[2]) - g[1])

    return {
        'h': round(a + b * lo[0] + c * lo[2], 4),   # min の角における高さ
        'dx': round(b, 5),
        'dz': round(c, 5),
        'thick': round(thick, 4),
    }


boxes = []
slopes = 0
for obj in bpy.context.scene.objects:
    if obj.type != 'MESH' or obj.name.startswith(REF_PREFIX):
        continue
    lo, hi = gltf_bounds(obj)
    # 厚みの無い板は下へ埋める (box_triangles_of と同じ)。上下が同じ高さの箱は判定が消える
    if hi[1] - lo[1] < THIN_MIN:
        lo = [lo[0], hi[1] - THIN_FILL, lo[2]]
    top = top_plane(obj, lo, hi)
    if top['dx'] or top['dz']:
        slopes += 1
    boxes.append({
        'name': obj.name,
        'min': [round(v, 3) for v in lo],
        'max': [round(v, 3) for v in hi],
        'top': top,
        'flags': flags_of(obj),
    })


# --- 三角の網 -----------------------------------------------------------------
#
# **箱では見えている形と当たる形が違う。** メッシュを包む直方体を判定に使って
# いるので、斜めの手すりを包む箱は手すりの無い側の空間まで含む。手すりの上を
# 撃っているのに止められる、が起きる。
#
# 三角をそのまま吐く。読む側は木 (BVH) を組んで引く (apps/mgo/src/sim/space/bvh.ts)。
#
# **視線を止める面だけ。** 移動の当たり判定はまだ箱なので (あちらは XZ の四角と
# 上面の高さという別の形)、ここで出すのは遮蔽と射線に使う分だけにする。
#
# 平らな配列で持つ。三角 1 枚につき 9 個 (x,y,z を 3 つ)。オブジェクトの配列に
# すると、読む側で数千個の入れ物ができる。


def mesh_triangles(mesh, matrix):
    mesh.calc_loop_triangles()
    out = []
    for tri in mesh.loop_triangles:
        # **面積の無い三角 (3 点が一直線) は出さない。** 間引きの副産物で 235 枚あり、
        # 法線が出せないので当たりの計算が NaN になって位置が壊れた (画面が真っ暗)
        if tri.area < 1e-8:
            continue
        for i in tri.vertices:
            v = to_gltf(matrix @ mesh.vertices[i].co)
            out.extend((round(v[0], 3), round(v[1], 3), round(v[2], 3)))
    return out


def triangles_of(obj):
    """そのメッシュの三角を、glTF の座標で返す。**世界の位置に置いた形。**

    空の見え方を焼いた物は、焼く前 (面を割る前) の形から取る (PRE_BAKE)。
    """
    source = PRE_BAKE.get(obj.name)
    if source is not None:
        return mesh_triangles(source, obj.matrix_world)
    mesh = obj.to_mesh()
    try:
        return mesh_triangles(mesh, obj.matrix_world)
    finally:
        obj.to_mesh_clear()


def box_triangles_of(obj):
    """**その物を包む向き付きの箱**を三角 12 枚で返す。glTF の座標。

    軸に沿った箱ではなく、物の回転を掛けた箱。斜めに置いた物が斜めのまま
    止まる — 三角へ移した目的そのものなので、代用する側でも崩さない。
    """
    lo = [min(c[i] for c in obj.bound_box) for i in range(3)]
    hi = [max(c[i] for c in obj.bound_box) for i in range(3)]
    # **厚みの無い板は下へ THIN_FILL ぶん埋める。** 板 1 枚の地面 (S Z 0 で潰した物) を
    # そのまま箱にすると、上下の面が重なって人の層から抜け落ちた (地面の下に湧く)。
    # 局所座標なので、物の縮尺で割って 1m にする
    for axis in range(3):
        if hi[axis] - lo[axis] < THIN_MIN:
            scale = abs(obj.matrix_world.to_scale()[axis]) or 1.0
            lo[axis] -= THIN_FILL / scale
    corners = [
        to_gltf(obj.matrix_world @ Vector((x, y, z)))
        for x in (lo[0], hi[0]) for y in (lo[1], hi[1]) for z in (lo[2], hi[2])
    ]
    # bound_box の並びに合わせた 6 面 (各 2 枚)。添字は x*4 + y*2 + z
    faces = (
        (0, 1, 3, 2), (4, 6, 7, 5),   # -X, +X
        (0, 4, 5, 1), (2, 3, 7, 6),   # -Y, +Y
        (0, 2, 6, 4), (1, 5, 7, 3),   # -Z, +Z
    )
    out = []
    for a, b, c, d in faces:
        for tri in ((a, b, c), (a, c, d)):
            for i in tri:
                v = corners[i]
                out.extend((round(v[0], 3), round(v[1], 3), round(v[2], 3)))
    return out


# 面ごとに何を止めるか。**用途ごとに別の木を組む**ので、印を持たせる。
#
# 物 (投擲) のほうは弾と同じ集合を使う。**手すりは「人は止めるが弾は通す」**
# 設定になっていて、あれを弾の側に入れると三角が 8 倍になる。手すりを弾が
# すり抜けるなら、投げた物もすり抜けるほうが揃う。
#
# 別々のファイルに出すと、両方を止める面 (ほとんどの壁) の頂点が 2 度書かれる。
# 1 枚に印を添えて、読む側が振り分ける。
#
# --- 人とカメラと材質も 1 バイトに入れる ---
#
# 人が止まるのを箱で持っていた頃は、**軸に沿った箱しか置けなかった** —
# 斜めの壁は回す前の箱になり、アーチはくぐれず、坂は 0.25m 刻みの段だった。
# 面を三角で持てばその縛りが消える。移動の口 (sim/space/movement.ts の
# MoveWorld) は最初から三角に差し替えられる形になっている。
#
# 材質は足音と着弾に要る。箱では Obstacle.surface が持っていたので、
# 三角へ移すときに一緒に連れて行かないと**木の床から石の音**が鳴る。
#
#   bit0 視線  bit1 弾/投擲  bit2 人  bit3 カメラ  bit4-5 材質  bit6 投擲だけ
#
# bit6 は**弾は通すが投げた物は止める**面 (金網のフェンス、名前に blockthrow)。投げた物の
# 世界は bit1 | bit6 で拾う (apps/mgo/src/sim/space/stagemesh.ts の MESH_THROWN)
EYE_BIT = 1
BULLET_BIT = 2
PLAYER_BIT = 4
CAMERA_BIT = 8
SURFACE_SHIFT = 4
THROWN_BIT = 64
# 階段の坂の板。急でも登れる面 (apps/mgo/src/sim/space/stagemesh.ts の MESH_STAIR、meshworld.ts の STAIR_Y)
STAIR_BIT = 128
#
# --- 人が当たる形は、細かい物では代用する ---
#
# **見た目の細かさと、ぶつかる形の細かさは別。** 手すり 1 本は絵として 2,670 枚
# あるが、ぶつかる形としては板 1 枚で足りる。そのまま人の層へ入れると手すり
# だけで 72 万枚、ファイルが 30MB になってクライアントへ配れない。
#
# ここを超える物は、人とカメラの層でだけ**向き付きの箱 12 枚**に置き換える。
# 視線と弾は本物の三角のまま — あちらは隙間を抜けるかどうかが遊びに効く。
#
# 400 枚は「柱・塔・板・坂は本物のまま、格子の飾りは箱」で切れる線。
#
# 64 枚にしていた頃、筏の丸い塔 (348 枚) が四角い塊に化けていた。梯子はその
# 塔の面に付いているので、**角が張り出して梯子に近づけない** — 1.09m 手前で
# 止まり、掴める距離 (0.85m) に入れなかった。丸い物の外枠は嘘をつく。
#
# 手すり 1 本は 2,670 枚あるので、上げてもあちらは箱のまま。
PLAYER_TRI_LIMIT = 400
#
# 箱で代用してよいのは、**薄い物か、詰まっている物だけ。**
#
# 筏の縄 (BézierCurve, 1,152 枚) がこれで壊れた。梯子の脇を 12m 這う縄なので、
# 外枠を取ると 3.8 x 12.4 x 4.6m の塊になる。**梯子の周り一帯が見えない壁**に
# なって、登っているのに横の何も無い所でぶつかっていた。
#
# 分ける物差しは 2 つ:
#
#   - 薄いか (一番短い辺が SLAB_MAX 以下)。手すりや柵や板はこれ。**格子でも
#     構わない** — 箱にしても、その板があった面が塞がるだけ。**ただし輪は別**
#     (下記)
#   - 詰まっているか (三角の面積が外枠の表面積に近い)。木箱やドラム缶はこれ
#
# どちらでも無い物 — 縄・蔓・骨組みのように、太い外枠の中を細い形が通る物 —
# は三角のまま置く。箱にすると**その一帯が丸ごと壁**になる。
#
# --- 薄くても輪は板にしない ---
# 梯子の落下防止の輪 (BézierCircle、管の網 576 枚、高さ 1cm) は「薄い」に
# 当てはまって 1.26m 四方の板になっていた。**輪の中は空なのに床ができる** —
# 梯子の途中で眠らされた体が、落ちずにその板の上で寝た。薄い物でも、三角の
# 面積が外枠に対して SLAB_FILL_MIN に満たなければ (輪・輪郭だけの枠) 三角のまま
# 置く。柵や格子は棒が詰まっているのでこれより多く、今までどおり板になる。
SLAB_MAX = 0.5
SLAB_FILL_MIN = 0.15
BOX_FILL_MIN = 0.25
#
# **apps/mgo/src/domain/stage/surface.ts と揃えること。** あちらが名前から材質を引く
# 唯一の場所で、こちらはその結果を番号にして持ち出すだけ。既定は金属。
SURFACE_IDS = {'concrete': 0, 'metal': 1, 'wood': 2, 'glass': 3}
# sand_ は網の番号としてはコンクリート (2 ビットに 5 つ目は入らない)。足音と絵は箱の名前から砂として引く
# 煉瓦 (brick_) は音も当たりもコンクリートと同じ。絵は自前 (材質に絵が繋がっている前提)
SURFACE_TAGS = (('metal_', 'metal'), ('concrete_', 'concrete'), ('brick_', 'concrete'),
                ('wood_', 'wood'), ('glass_', 'glass'), ('sand_', 'concrete'),
                # 布 (ブルーシートの裏の板)。網ではコンクリート、着弾の音は名前から布として引く (domain/stage/surface.ts)
                ('cloth_', 'concrete'))


def surface_of(name):
    lower = name.lower()
    for tag, surface in SURFACE_TAGS:
        if tag in lower:
            return surface
    return 'metal'


positions = []
marks = []
mesh_objects = 0
# 人の層で箱に置き換えた数。**黙って代用しない** — 数を出す
boxed_bodies = 0
# 細かいが箱に写せないので三角のまま置いた物。こちらも数を出す
kept_bodies = []


# 坂の板を敷いた階段。**黙って置き換えない** — 名前を出す
ramped_stairs = []
# 座面と脚の箱に置き換えた家具。同じく名前を出す
benched = []
# 脚を探す格子の目 (m) と、地面に着いていると見なす高さ (m)
BENCH_CELL = 0.1
BENCH_FOOT = 0.05


def bench_boxes(obj):
    """ベンチ・机の人の層。**座面 (天板) + 背もたれの箱 1 つと、脚の柱**を返す。

    置き物として 1 つの箱にすると座面の下が詰まって、伏せて潜れない。座面の下面の
    高さで上下に分け、上は 1 つの箱 (背もたれ込み)、下は地面に着いている塊 (脚) だけを
    柱にする。地面に着いていない物 (脚をつなぐ貫) は絵だけ — 伏せた体が引っ掛かる。
    箱は軸に沿う (回して置いた家具は少し大きめに当たる)。
    """
    mesh = obj.data
    mw = obj.matrix_world
    nm = mw.to_3x3().inverted().transposed()
    verts = [to_gltf(mw @ v.co) for v in mesh.vertices]
    if not verts:
        return None
    floor_y = min(v[1] for v in verts)
    # 座面 = 一番広い上向きの面の帯。その下にある下向きの面の帯が座面の下面
    ups = {}
    downs = {}
    for poly in mesh.polygons:
        n = (nm @ poly.normal).normalized()
        y = round(to_gltf(mw @ poly.center)[1], 2)
        area = poly.area * abs(n.z)   # Blender の z = 上
        if n.z > 0.7:
            ups[y] = ups.get(y, 0.0) + area
        elif n.z < -0.7:
            downs[y] = downs.get(y, 0.0) + area
    if not ups:
        return None
    seat_top = max(ups, key=ups.get)
    under = [y for y in downs if seat_top - 0.2 <= y < seat_top]
    seat_bottom = max(under, key=lambda y: downs[y]) if under else seat_top - 0.05
    if seat_bottom - floor_y < 0.3:
        return None   # 潜る隙間が無い。普通の置き物として扱う

    def box(lo, hi):
        corners = [(x, y, z) for x in (lo[0], hi[0]) for y in (lo[1], hi[1]) for z in (lo[2], hi[2])]
        faces = ((0, 1, 3, 2), (4, 6, 7, 5), (0, 4, 5, 1), (2, 3, 7, 6), (0, 2, 6, 4), (1, 5, 7, 3))
        out = []
        for a, b, c, d in faces:
            for tri in ((a, b, c), (a, c, d)):
                for i in tri:
                    v = corners[i]
                    out.extend((round(v[0], 3), round(v[1], 3), round(v[2], 3)))
        return out

    out = []
    upper = [v for v in verts if v[1] >= seat_bottom - 0.01]
    out.extend(box(
        (min(v[0] for v in upper), seat_bottom, min(v[2] for v in upper)),
        (max(v[0] for v in upper), max(v[1] for v in upper), max(v[2] for v in upper)),
    ))
    # 脚: 座面より下の頂点を格子に落として、隣り合う目をつなぐ
    cells = {}
    for x, y, z in verts:
        if y >= seat_bottom - 0.01:
            continue
        key = (int(x // BENCH_CELL), int(z // BENCH_CELL))
        cells.setdefault(key, []).append((x, y, z))
    seen = set()
    legs = 0
    for start in cells:
        if start in seen:
            continue
        stack = [start]
        seen.add(start)
        group = []
        while stack:
            cur = stack.pop()
            group.extend(cells[cur])
            for dx in (-1, 0, 1):
                for dz in (-1, 0, 1):
                    nxt = (cur[0] + dx, cur[1] + dz)
                    if nxt in cells and nxt not in seen:
                        seen.add(nxt)
                        stack.append(nxt)
        if min(v[1] for v in group) > floor_y + BENCH_FOOT:
            continue   # 地面に着いていない = 貫。絵だけ
        out.extend(box(
            (min(v[0] for v in group) - 0.02, floor_y, min(v[2] for v in group) - 0.02),
            (max(v[0] for v in group) + 0.02, seat_bottom, max(v[2] for v in group) + 0.02),
        ))
        legs += 1
    return out, seat_bottom - floor_y, legs
# 坂の板の厚み (m)。薄すぎると斜めから抜ける
RAMP_THICK = 0.3


def ramp_triangles_of(box):
    """階段の人の層。**下の床から上の床へ一直線に張った板**。傾きが無ければ None

    段の角 (天面の前縁) を結んだ線は、床から 1 段上で始まって上の床の 1 段上で
    終わる。その線に板を張ると、乗る瞬間に 1 段ぶん跳ねる (「1 段目で頭が上がる」)。
    床と上の床を直接結べば両端に段差は出ない。その線は段の角より 1 段低いので、
    踏面の奥では足が段の高さに合い、角では 1 段沈む。真ん中では半段上げて沈みを
    半分にし、両端の 1 段ぶんは床へ滑らかに戻す (板を何枚かに割って曲げる)。
    """
    top = box['top']
    if not isinstance(top, dict) or not (top['dx'] or top['dz']) or 'foot' not in top:
        return None
    lo, hi = box['min'], box['max']
    axis = 0 if top['dx'] else 2
    grad = top['dx'] if axis == 0 else top['dz']
    span = hi[axis] - lo[axis]
    rise = top['head'] - top['foot']
    riser = top['riser']
    # 両端の 1 段ぶん (進む向きの割合) で半段の持ち上げを 0 に戻す
    taper = min(0.5, riser / rise) if rise > 0 else 0.5

    def height(t):
        if grad < 0:
            t = 1 - t
        lift = riser / 2 * min(1.0, t / taper, (1 - t) / taper) if taper > 0 else 0.0
        return max(lo[1], top['foot'] + rise * t + lift)

    # 0.5m ごとの駅に割って、駅ごとの高さで板を折る
    stations = max(3, int(round(span / 0.5)))
    other = 2 if axis == 0 else 0
    rows = []
    for i in range(stations + 1):
        t = i / stations
        along = lo[axis] + span * t
        y = height(t)
        row = []
        for side in (lo[other], hi[other]):
            p = [0.0, 0.0, 0.0]
            p[axis] = along
            p[other] = side
            row.append((p[0], y - RAMP_THICK, p[2]))   # 下
            row.append((p[0], y, p[2]))                # 上
        rows.append(row)   # [左下, 左上, 右下, 右上]

    out = []

    def quad(a, b, c, d):
        for tri in ((a, b, c), (a, c, d)):
            for v in tri:
                out.extend((round(v[0], 3), round(v[1], 3), round(v[2], 3)))

    for r0, r1 in zip(rows, rows[1:]):
        quad(r0[1], r1[1], r1[3], r0[3])   # 上面
        quad(r0[0], r0[2], r1[2], r1[0])   # 下面
        quad(r0[0], r1[0], r1[1], r0[1])   # 片側
        quad(r0[2], r0[3], r1[3], r1[2])   # 反対側
    # 端は**高い側だけ**塞ぐ。低い側の端は下の床の高さまで立つ縦の縁で、足元が当たって登り口で止まった
    # (2026-11-05 BB、段の板を 5cm にして坂の足元が床と揃った時。人が下の床から乗るので要らない)
    if rows[0][1][1] > rows[-1][1][1]:
        quad(*rows[0])
    else:
        quad(*rows[-1])
    return out


# 軸に沿っていない面がこれより多ければ箱ではない (面積の割合)。斜めに切った角や
# L 字の折れは外枠に写らないので、三角のまま出す
BOX_SKEW_MAX = 0.10   # 木箱の板の面取りが 4% 弱あるので、それより上に


def skewed_area_ratio(obj):
    """物の座標系で、軸に沿っていない面の面積の割合。回して置いた箱は 0 のまま"""
    total = 0.0
    skew = 0.0
    for poly in obj.data.polygons:
        n = poly.normal
        total += poly.area
        if max(abs(n.x), abs(n.y), abs(n.z)) < 0.95:
            skew += poly.area
    return skew / total if total > 1e-9 else 0.0


# 斜めの面 1 枚の面積がこれを越えたら箱にしない (m²、世界の大きさで)。木箱の面取りは数 cm²
BOX_SKEW_FACE_MAX = 0.25


def largest_skewed_face(obj):
    """世界の大きさで、軸に沿っていない面のうち一番大きい物の面積"""
    scale = max(abs(v) for v in obj.matrix_world.to_scale())
    best = 0.0
    for poly in obj.data.polygons:
        n = poly.normal
        if max(abs(n.x), abs(n.y), abs(n.z)) < 0.95:
            best = max(best, poly.area * scale * scale)
    return best


# 体積が外枠のこれより小さければ箱ではない。L 字 (商店街 15) を箱にすると、
# 折れの内側 (店の前の通り) まで塞がる
BOX_VOLUME_MIN = 0.85


def volume_ratio(obj):
    """物の体積 / 外枠の体積 (物の座標系)。閉じた殻の符号付き体積の和"""
    mesh = obj.data
    verts = mesh.vertices
    volume = 0.0
    for poly in mesh.polygons:
        idx = poly.vertices
        a = verts[idx[0]].co
        for i in range(1, len(idx) - 1):
            b = verts[idx[i]].co
            c = verts[idx[i + 1]].co
            volume += a.dot(b.cross(c)) / 6.0
    lo = [min(v.co[i] for v in verts) for i in range(3)]
    hi = [max(v.co[i] for v in verts) for i in range(3)]
    box = (hi[0] - lo[0]) * (hi[1] - lo[1]) * (hi[2] - lo[2])
    return abs(volume) / box if box > 1e-9 else 1.0


# 高さの帯ごとの足跡がこれ以上 (m) 違えば箱ではない。基壇や段、張り出しのある建物 22 を
# 箱にすると、段の外縁に壁が立って乗れなかった
BOX_BAND_TOLERANCE = 0.15


def band_extent_spread(obj):
    """物の座標系で、下・中・上の帯にある頂点の XY の広がりを比べ、最大の差 (m) を返す"""
    if len(obj.data.vertices) < 8:
        return 0.0
    # 物の座標系だが、大きさは世界の m で測る (持ち込みの木箱は cm 単位の形を 0.01 倍で置いてある)
    scale = obj.matrix_world.to_scale()
    verts = [mathutils.Vector((v.co.x * scale.x, v.co.y * scale.y, v.co.z * scale.z)) for v in obj.data.vertices]
    lo = [min(v[i] for v in verts) for i in range(3)]
    hi = [max(v[i] for v in verts) for i in range(3)]
    height = hi[2] - lo[2]
    # 見るのは建物の背丈の物だけ。木箱のような置き物は板の出っ張りで差が出るが、箱で十分
    if height < 2.5:
        return 0.0
    band = min(0.6, height / 4)
    mid = (lo[2] + hi[2]) / 2
    # 足元 (基壇や段)、その少し上 (1 階の素の壁)、中ほど (張り出し)、上 (パラペット)。
    # 基壇と張り出しが同じ幅だと足元と中ほどだけでは差が出ないので、1 階の壁の帯を挟む
    ranges = ((lo[2], lo[2] + 0.35), (lo[2] + 0.5, lo[2] + 1.2), (mid - band, mid + band), (hi[2] - band, hi[2]))
    extents = []
    for z0, z1 in ranges:
        xs = [v.x for v in verts if z0 <= v.z <= z1]
        ys = [v.y for v in verts if z0 <= v.z <= z1]
        if not xs:
            continue
        extents.append((max(xs) - min(xs), max(ys) - min(ys)))
    if len(extents) < 2:
        return 0.0
    return max(max(e[0] for e in extents) - min(e[0] for e in extents),
               max(e[1] for e in extents) - min(e[1] for e in extents))


def box_is_fair(obj, tris):
    """外枠がその物の形を写しているか。**箱で代用してよいかの物差し**"""
    # 斜めの面 (切った角、折れた外形) を持つ物は外枠に写らない。建物 9 の斜めの角を
    # 箱にすると、切り落とした所へ入れなかった
    if skewed_area_ratio(obj) > BOX_SKEW_MAX:
        return False
    # **大きな斜めの面が 1 枚でもあれば箱にしない。** 割合で見ると、大きな物の角を
    # 1 つ切り落とした所 (snipePoint1 の 1.7m²、全体の 2%) が通ってしまい、切り落とした
    # 分が人にだけ見えない壁として残った (2026-10-06)
    if largest_skewed_face(obj) > BOX_SKEW_FACE_MAX:
        return False
    # 外枠の中がすかすかな物 (L 字・コの字・張り出し) も写らない
    if len(obj.data.polygons) <= 400 and volume_ratio(obj) < BOX_VOLUME_MIN:
        return False
    # 段や基壇、張り出しのある物も写らない (高さによって足跡の広さが違う)
    if band_extent_spread(obj) > BOX_BAND_TOLERANCE:
        return False
    lo, hi = gltf_bounds(obj)
    dx, dy, dz = (hi[i] - lo[i] for i in range(3))
    area = 0.0
    for i in range(0, len(tris), 9):
        a = mathutils.Vector(tris[i:i + 3])
        b = mathutils.Vector(tris[i + 3:i + 6])
        c = mathutils.Vector(tris[i + 6:i + 9])
        area += (b - a).cross(c - a).length / 2
    surface = 2 * (dx * dy + dy * dz + dz * dx)
    if surface <= 1e-6:
        return True
    # 薄い物。箱にしても、その板があった面が塞がるだけ — **輪郭だけの輪は除く**
    if min(dx, dy, dz) <= SLAB_MAX:
        return area / surface >= SLAB_FILL_MIN
    # 詰まっている物。木箱やドラム缶は外枠の面に三角が乗っている
    return area / surface >= BOX_FILL_MIN
# --- 土嚢は積みごとに 1 つの箱で受ける ---------------------------------------
#
# 跳び越えは札ではなく高さで決まる (上面が足元から 0.3〜1.2m。soldier.ts の
# VAULT_MIN / VAULT_MAX)。袋の形をそのまま人の層にすると、上面は袋の丸みで
# でこぼこ、積みの高さは置き方しだいで、**同じ列で跳べる所と跳べない所が混ざる**。
# ベンチ・階段と同じく、人の層だけ書き出しが箱に置き換える — XY が重なる袋を
# 1 つの積みにまとめ、その外接の箱 (天面は平ら) を人に当てる。弾と視線も同じ箱 (2026-11-07 から)。
# 見た目は自由に積み直してよく、跳べるかは箱の天面 1 つで決まる。
#
# 箱の天面は実寸のまま (1.2m に丸めない)。丸めると絵より低い所を跳んで体が袋に
# 沈む。上限を越えた積みは壁で、下に「跳べない積み」として名前を出す。
#
# **箱は積み 1 つに 1 個ではなく、袋 1 つに 1 個。** 積み全体の外接だと、折れた列や
# 二重の列が 5.5 × 2.0m の板になり、跳び越えは「向こう側に立てる場所」を見つけられず
# **上に乗る** (up) になった。袋ごとの箱 (足元は袋の外接、天面はその袋の真上に積まれた
# 袋の一番高い所) なら足元の形は袋の並びどおりで、天面だけが列に沿って平らになる。
SANDBAG_JOIN = 0.1        # この距離 (m) まで近い袋は同じ積み
# 袋ごとの箱を、**まっすぐ並んだ分だけ 1 つにまとめる** (本人 2026-10-08「まとめて一つの壁でいい」)。
# まとめた箱の足元が、元の箱の足元を足したものよりこれ以上広がるならまとめない —
# 折れた列や斜めの列を 1 枚の板にすると跳び越えの着地が無くなる (上の註釈)
SANDBAG_MERGE_SLACK = 0.12   # m² (足元の面積の増え)
SANDBAG_MERGE_HEIGHT = 0.06  # m (天面・底の高さの差)
VAULT_MAX_HEIGHT = 1.2    # soldier.ts の VAULT_MAX と揃える
VAULT_MIN_HEIGHT = 0.3    # soldier.ts の VAULT_MIN。段差 (0.25) との間は上がれず跳べもしない
STEP_UP_HEIGHT = 0.25


def box_triangles(lo, hi):
    corners = [(x, y, z) for x in (lo[0], hi[0]) for y in (lo[1], hi[1]) for z in (lo[2], hi[2])]
    faces = ((0, 1, 3, 2), (4, 6, 7, 5), (0, 4, 5, 1), (2, 3, 7, 6), (0, 2, 6, 4), (1, 5, 7, 3))
    out = []
    for a, b, c, d in faces:
        for tri in ((a, b, c), (a, c, d)):
            for i in tri:
                v = corners[i]
                out.extend((round(v[0], 3), round(v[1], 3), round(v[2], 3)))
    return out


sandbag_stacks = []          # [{'lo', 'hi', 'names'}]
sandbag_stack_of = {}        # obj.name → stack
sandbag_bounds = {}          # obj.name → (lo, hi) glTF
for obj in bpy.context.scene.objects:
    if obj.type != 'MESH' or not is_sandbag(obj.name) or 'col_' in obj.name.lower():
        continue
    if not flags_of(obj)['player']:
        continue
    lo, hi = gltf_bounds(obj)
    lo, hi = list(lo), list(hi)
    sandbag_bounds[obj.name] = (lo, hi)
    joined = None
    for stack in sandbag_stacks:
        # glTF は y が上。XZ で重なる (か触れる) 袋を同じ積みにする
        if (lo[0] < stack['hi'][0] + SANDBAG_JOIN and hi[0] > stack['lo'][0] - SANDBAG_JOIN
                and lo[2] < stack['hi'][2] + SANDBAG_JOIN and hi[2] > stack['lo'][2] - SANDBAG_JOIN):
            if joined is None:
                stack['lo'] = [min(a, b) for a, b in zip(stack['lo'], lo)]
                stack['hi'] = [max(a, b) for a, b in zip(stack['hi'], hi)]
                stack['names'].append(obj.name)
                joined = stack
            else:
                # 2 つの積みを橋渡しする袋。後の積みを先の積みへ吸収する
                joined['lo'] = [min(a, b) for a, b in zip(joined['lo'], stack['lo'])]
                joined['hi'] = [max(a, b) for a, b in zip(joined['hi'], stack['hi'])]
                joined['names'].extend(stack['names'])
                stack['names'] = []
    if joined is None:
        joined = {'lo': lo, 'hi': hi, 'names': [obj.name]}
        sandbag_stacks.append(joined)
sandbag_stacks = [s for s in sandbag_stacks if s['names']]
for stack in sandbag_stacks:
    for name in stack['names']:
        sandbag_stack_of[name] = stack

for obj in bpy.context.scene.objects:
    if obj.type != 'MESH' or obj.name.startswith(REF_PREFIX):
        continue
    flags = flags_of(obj)
    mark = (
        (EYE_BIT if flags['eye'] else 0)
        | (BULLET_BIT if flags['bullet'] else 0)
        | (PLAYER_BIT if flags['player'] else 0)
        | (CAMERA_BIT if flags['camera'] else 0)
        | (THROWN_BIT if flags['thrown'] and not flags['bullet'] else 0)
        | (SURFACE_IDS[surface_of(obj.name)] << SURFACE_SHIFT)
    )
    surface_mark = mark & ~(EYE_BIT | BULLET_BIT | PLAYER_BIT | CAMERA_BIT | THROWN_BIT | STAIR_BIT)

    # --- 階段は人の層だけ坂で受ける ---
    #
    # 段そのものを人の層に入れると、人は 1 段ごとに 0.25m ずつ「乗る」ので、
    # 頭 (カメラ) が段ごとにガクガク上がる。見た目の段はそのまま (弾・視線・
    # カメラは段に当たる) で、人が歩く面だけ**段の角を結んだ坂の板**にする。
    # 坂は json の箱に付けた物 (stair_plane) と同じ平面。
    #
    # Blender で col_ を別に作らなくてよい — 名前に stair が入っていれば書き出しが
    # 敷く。**vis_ を付けた階段にも敷く** (見た目だけにしておいて、歩く面はこちら)。
    # 自分で col_ を置いた物には敷かない (二重になる)。
    # --- 土嚢は積みの箱が人にも弾にも視線にも当たる ---
    #
    # **袋の三角は網に出さない。** 弾と視線を袋の形で受けていた頃は、街の 267 袋だけで
    # 網の三角の 3 分の 1 (10 万枚) を占め、mesh.bin が 11MB あった (2026-11-07 本人
    # 「軽量化できるところ」)。袋の隙間を弾が抜けなくなるだけで、遮蔽としては同じ
    stack = sandbag_stack_of.get(obj.name)
    if stack is not None and (mark & PLAYER_BIT):
        stack['bits'] = stack.get('bits', 0) | (mark & (EYE_BIT | BULLET_BIT | CAMERA_BIT | THROWN_BIT))
        mark &= ~(PLAYER_BIT | EYE_BIT | BULLET_BIT | CAMERA_BIT | THROWN_BIT)
        lo, hi = sandbag_bounds[obj.name]
        # 天面: この袋の真上 (XZ が重なる) に積まれた袋の一番高い所
        top = hi[1]
        for other in stack['names']:
            olo, ohi = sandbag_bounds[other]
            if olo[0] < hi[0] and ohi[0] > lo[0] and olo[2] < hi[2] and ohi[2] > lo[2]:
                top = max(top, ohi[1])
        # 箱は後でまとめてから書く (merge_sandbag_boxes)。**底は積みの底まで下ろす** —
        # 上の段の袋の箱が宙に浮いたままだと、真下の袋の箱と底が揃わずまとまらない
        stack.setdefault('boxes', []).append([[lo[0], stack['lo'][1], lo[2]], [hi[0], top, hi[2]], surface_mark])

    # --- ベンチ・机は座面と脚だけ ---
    if is_bench(obj.name) and (mark & PLAYER_BIT) and 'col_' not in obj.name.lower():
        made = bench_boxes(obj)
        if made:
            parts, gap, legs = made
            positions.extend(parts)
            marks.extend([PLAYER_BIT | surface_mark] * (len(parts) // 9))
            mark &= ~PLAYER_BIT
            benched.append((obj.name, gap, legs))

    if is_stair(obj.name) and 'col_' not in obj.name.lower():
        box = next((b for b in boxes if b['name'] == obj.name), None)
        ramp = ramp_triangles_of(box) if box else None
        if ramp:
            positions.extend(ramp)
            marks.extend([PLAYER_BIT | STAIR_BIT | surface_mark] * (len(ramp) // 9))
            mark &= ~PLAYER_BIT
            # 箱の側 (サーバー・三角が届く前の客) も歩ける物にしておく
            box['flags']['player'] = True
            ramped_stairs.append(obj.name)

    # 何も止めないなら出さない。飾りはここで落ちる
    if mark & (EYE_BIT | BULLET_BIT | PLAYER_BIT | CAMERA_BIT | THROWN_BIT) == 0:
        continue
    # **boxhit の札は、どの層も向き付きの外接の箱で受ける。** 持ち込みの細かい置き物
    # (給水塔・車) は 1 台で 1 万〜5 万枚あり、遮蔽としては箱で足りる (2026-11-07 本人
    # 「軽量化できるところ」)。親に付ければ子に写る (親の札を子に配る)
    tris = box_triangles_of(obj) if 'boxhit' in obj.name.lower() else triangles_of(obj)
    if not tris:
        continue
    hit_mark = mark & (EYE_BIT | BULLET_BIT | THROWN_BIT)
    body_mark = mark & (PLAYER_BIT | CAMERA_BIT)
    count = len(tris) // 9

    # 細かくない物は 1 組で足りる。**印を分けると同じ頂点が 2 度書かれる**
    if count <= PLAYER_TRI_LIMIT or not body_mark:
        positions.extend(tris)
        marks.extend([mark] * count)
        mesh_objects += 1
        continue

    # **外枠が形を写していない物は代用しない。** 縄を塊にすると壁になる。
    #
    # `nobox` の札があれば、形が箱に収まっていても代用しない。
    #
    # --- なぜ札が要るか ---
    # 筏の塔 (円柱) は箱の当てはまりが良いので代用に回るが、**梯子の窪みが
    # 埋まらず、箱の内側に人が入れる**。押し出しは食い込みの深さで働くので、
    # 大きな箱の中に深く入った体は押し返せない — 高台の中に立てる、という
    # 形で出た。当たりの三角は増えるが、遊びが壊れるよりよい。
    #
    # **別に当たり用の物を足させない。** 同じ形を 2 つ置くと、片方だけ動かした
    # ときに見た目と当たりがずれる。1 つの物に札を付けて済ませる。
    #
    # 逆に `boxcol` の札は**必ず箱にする**。基地の軍用ケース (蓋が開いた箱、3,036 枚) は
    # 中が空なので「外枠が形を写していない」と判じられて三角のまま残り、人が上に乗ると
    # 真ん中の線が開いた蓋から中の底を拾って、縁と底の間で沈んだり跳ねたりした
    # (2026-10-05「ケースに乗るとビョンと浮く、降りると屈伸」)。人にとっては箱でよい物
    force_box = 'boxcol' in obj.name.lower()
    if not force_box and ('nobox' in obj.name or not box_is_fair(obj, tris)):
        positions.extend(tris)
        marks.extend([mark] * count)
        kept_bodies.append((obj.name, count))
        mesh_objects += 1
        continue

    if hit_mark:
        positions.extend(tris)
        marks.extend([hit_mark | surface_mark] * count)
    box = box_triangles_of(obj)
    positions.extend(box)
    marks.extend([body_mark | surface_mark] * (len(box) // 9))
    boxed_bodies += 1
    mesh_objects += 1

# --- 梯子 -------------------------------------------------------------------
#
# **札で宣言する** (`ladder_`)。形からは分からない — 板は壁にも床にもあるので、
# 「細長い板は梯子」と決めると手すりまで登れてしまう。
#
# 積んであるものは 1 本に繋ぐ。作る側は継ぎ目で分けて置く (raft は 3 枚で
# 12m) が、遊ぶ側にとっては 1 本の梯子で、繋ぎ目で掴み直すのはおかしい。
#
# **掴む面は決めない。** 薄いほうの軸 (厚み 0.07m) だけ出しておいて、どちら
# 側から掴むかは遊ぶ側に任せる。裏から登れないと、追われて回り込んだときに
# 登れない梯子ができる。
def ladder_span(box):
    lo, hi = box['min'], box['max']
    return (round(hi[0] - lo[0], 3), round(hi[2] - lo[2], 3))


ladders = []
# 他の札 (col_ / vis_) と同じく**名前のどこにあってもよい** (`metal_ladder_1` も梯子)。
# 先頭だけ見ていた頃、材質を前に付けた梯子が壁になって登れなかった
for box in [b for b in boxes if 'ladder_' in b['name']]:
    lo, hi = list(box['min']), list(box['max'])
    joined = None
    for other in ladders:
        # 同じ場所に立っていて、縦に続いているか (継ぎ目の隙間は 0.6m まで)
        near = all(abs(lo[i] - other['min'][i]) < 0.5 for i in (0, 2))
        stacked = lo[1] <= other['max'][1] + 0.6 and hi[1] >= other['min'][1] - 0.6
        if near and stacked:
            joined = other
            break
    if joined:
        joined['min'] = [min(a, b) for a, b in zip(joined['min'], lo)]
        joined['max'] = [max(a, b) for a, b in zip(joined['max'], hi)]
        joined['parts'] += 1
        continue
    wide_x, wide_z = ladder_span(box)
    ladders.append({
        'name': box['name'],
        'min': lo,
        'max': hi,
        # 厚みのある向き。**掴んで登る面の法線** (どちら側からでも掴める)
        'axis': 'x' if wide_x < wide_z else 'z',
        'parts': 1,
    })

# --- 基地 -------------------------------------------------------------------
#
# **`meta_` で始まり `base` を含む空 (Empty) が基地。** 名前に blue / red で陣営。
# 位置は空の所で、高さは**その真下の床の天面**に落とす (空は床から浮かせて
# 置かれるので、そのまま使うと湧いた瞬間に落ちる)。
#
# 書いた基地は domain/stage/index.ts の bases より優先される (無ければそちら)。
def floor_under(x, y, z):
    """真下の床の天面。坂 (top が平面) は平らな高さ h で見る (基地は平らな所に置く前提)"""
    best = None
    for box in boxes:
        # 工具箱は印の真ん中に置いてあるので、床として拾うと箱の上に湧く
        if box['name'].startswith(TOOLBOX_PREFIX):
            continue
        lo, hi = box['min'], box['max']
        top = box['top']['h'] if isinstance(box['top'], dict) else box['top']
        if lo[0] <= x <= hi[0] and lo[2] <= z <= hi[2]:
            # 空より下の天面か、**空がその箱の上面のすぐ下に埋まっている** (1m 以内) なら、
            # その上面に乗せる (地面の厚みを変えたときに基地の空が中に残って、砂の中に湧いた)。
            # 深く埋まっている物 (建物の中) には乗せない — 屋上に湧かせる意図ではない
            inside = lo[1] <= y <= hi[1] and top - y <= 1.0
            if top <= y + 0.5 or inside:
                if best is None or top > best:
                    best = top
    return best


bases = {}
for obj in bpy.context.scene.objects:
    if not is_base_marker(obj):
        continue
    lower = obj.name.lower()
    team = 'blue' if 'blue' in lower else 'red' if 'red' in lower else None
    if team is None:
        print(f'  {obj.name}: 陣営が読めない (blue / red を名前に入れる)')
        continue
    x, y, z = to_gltf(obj.matrix_world.translation)
    floor = floor_under(x, y, z)
    if floor is None:
        print(f'  {obj.name}: 真下に床が無い。空の高さのまま')
    bases[team] = {'x': round(x, 2), 'y': round(floor if floor is not None else y, 2), 'z': round(z, 2)}

# --- ターゲット (TSNE) ---------------------------------------------------------
#
# **名前が target で始まる空 (target1 / target2) がターゲットの置き場所。** 守る側の基地に近い
# ほうが使われる (domain/match/target.ts)。高さは基地と同じく真下の床の天面に落とす。
# 基地の印 (meta_base*) と同じく **meta_ を前に付けた名前 (meta_target1) も受ける** (UU はこちらで置いた)
tsne_targets = []
for obj in sorted(bpy.context.scene.objects, key=lambda o: o.name):
    lower = obj.name.lower()
    if obj.type != 'EMPTY' or not (lower.startswith('target') or lower.startswith('meta_target')):
        continue
    x, y, z = to_gltf(obj.matrix_world.translation)
    # **床は本物の形へ真下に線を引いて取る** (工具箱と同じ)。箱の天面 (floor_under) では、屋上が 2 段の
    # 建物 (UU の building5) を坂と読み違えた天面で見て、その上の別の箱 (2F の壁の外枠) の高さに置いた
    for other in bpy.context.scene.objects:
        if other.hide_get():
            other.hide_set(False)
    at = obj.matrix_world.translation
    hit, where, *_ = bpy.context.scene.ray_cast(bpy.context.evaluated_depsgraph_get(), at + Vector((0, 0, 1.0)), Vector((0, 0, -1.0)))
    floor = where.z if hit else floor_under(x, y, z)
    tsne_targets.append({'name': obj.name, 'x': round(x, 2), 'y': round(floor if floor is not None else y, 2), 'z': round(z, 2)})
    print(f'  ターゲット {obj.name}: ({x:.1f}, {tsne_targets[-1]["y"]:.1f}, {z:.1f})')

# --- CAP ----------------------------------------------------------------------
#
# **target の初期位置と、陣営ごとの設置ポイント。** domain/match/capture.ts が読む。
#
#   meta_cap_target*       target を置く所。高さは TSNE のターゲットと同じく真下の床に落とす
#   meta_cap_base_blue     青が target を運び込む所 (red も同じ)。**Empty の立方体の大きさが広さ**
#                          (display size × scale、回転は見ない)。高さは真下の床
#
# 設置ポイントは**相手の陣地の近く**に置く (2026-10-26 本人「見やすくて敵の陣地からも近い
# ところに置いた方が面白い。敵は respawn したらすぐに base に向かえるし、自分は油断できない」)
cap_targets = []
cap_goals = {}
for obj in sorted(bpy.context.scene.objects, key=lambda o: o.name):
    lower = obj.name.lower()
    if obj.type != 'EMPTY' or not lower.startswith(CAP_PREFIX):
        continue
    for other in bpy.context.scene.objects:
        if other.hide_get():
            other.hide_set(False)
    at = obj.matrix_world.translation
    hit, where, *_ = bpy.context.scene.ray_cast(bpy.context.evaluated_depsgraph_get(), at + Vector((0, 0, 1.0)), Vector((0, 0, -1.0)))
    x, y, z = to_gltf(at)
    floor = round(where.z if hit else y, 2)
    if lower.startswith(CAP_PREFIX + '_target'):
        cap_targets.append({'x': round(x, 2), 'y': floor, 'z': round(z, 2)})
        print(f'  CAP の target {obj.name}: ({x:.1f}, {floor:.1f}, {z:.1f})')
    elif lower.startswith(CAP_PREFIX + '_base'):
        team = 'blue' if 'blue' in lower else 'red' if 'red' in lower else None
        if team is None:
            print(f'  {obj.name}: 陣営が読めない (blue / red を名前に入れる)')
            continue
        scale = obj.matrix_world.to_scale()
        size = obj.empty_display_size
        # Blender の x / y が glTF の x / z
        cap_goals[team] = {'x': round(x, 2), 'y': floor, 'z': round(z, 2), 'halfX': round(abs(scale.x) * size, 2), 'halfZ': round(abs(scale.y) * size, 2)}
        print(f'  CAP の設置ポイント {team}: ({x:.1f}, {floor:.1f}, {z:.1f}) {2 * cap_goals[team]["halfX"]:.1f} × {2 * cap_goals[team]["halfZ"]:.1f}m')

# --- 太陽 ----------------------------------------------------------------------
#
# **光は Blender で決める。** Sun ランプ (名前が sun で始まる) の向き・色・強さを
# json に書き、ゲームはそれで平行光を作る (stage.ts の applyStageSun)。Blender の
# 画面 (Material Preview で scene lights / world を使う) とゲームの影の向きが揃う。
# 無ければゲームは今までどおりコード側の既定の太陽を使う。
sun = None
for obj in bpy.context.scene.objects:
    if obj.type != 'LIGHT' or obj.data.type != 'SUN' or not obj.name.lower().startswith('sun'):
        continue
    travel = obj.matrix_world.to_quaternion() @ mathutils.Vector((0, 0, -1))   # 光の進む向き (Blender の Sun は −Z へ照らす)
    toward = to_gltf(-travel)                                                   # 地面から光源へ向く単位ベクトル (glTF 座標)
    sun = {
        'dir': [round(v, 4) for v in toward],
        'color': [round(c, 4) for c in obj.data.color],   # linear
        'strength': round(obj.data.energy, 3),
    }
    print(f'  太陽 {obj.name}: 向き {sun["dir"]} 強さ {sun["strength"]}')
    break

# --- 見た目の仕掛け (煙など) ------------------------------------------------------
#
# `fx_<種類>_◯◯` の Empty をそのまま json に落とす。ゲーム側が種類ごとに描く
# (煙は fx/stageSmoke.ts)。大きさは Empty の拡大率。当たりも音も持たない
# 空のダンボールの寸法 (m)。被る箱 (apps/mgo/src/presentation/scene/actor/box.ts の tuning) と同じ
CBOX_W, CBOX_H, CBOX_D = 0.9, 1.0, 1.2
fx = []
for obj in bpy.context.scene.objects:
    if obj.type != 'EMPTY' or not obj.name.lower().startswith('fx_'):
        continue
    parts = obj.name.split('_')
    kind = parts[1].lower() if len(parts) > 1 else ''
    x, y, z = to_gltf(obj.matrix_world.translation)
    # 向き (Blender の Z 回り)。glTF の Y 回りにそのまま写る (x, y, z) → (x, z, -y)。
    # 空の箱 (fx_cbox_) のように向きのある物が読む
    yaw = obj.matrix_world.to_euler().z
    size = round(max(obj.matrix_world.to_scale()), 2)
    # 床に置く物 (空の箱) は真下の床の天面に。Empty は床から浮いて (埋めて) 置かれがち
    if kind == 'cbox':
        floor = floor_under(x, y, z)
        if floor is not None:
            y = floor
        # **人は止まる、弾は通る、視線は遮る。** 被る箱と同じ寸法 (actor/box.ts の tuning) を
        # 向きに合わせて回した箱を、人の層の三角と json の箱の両方に入れる。触れた時に
        # 揺らすのは審判 (apps/mgo/server/arms/cbox.ts) で、これと同じ寸法で見る
        hw, hh, hd = CBOX_W / 2 * size, CBOX_H * size, CBOX_D / 2 * size
        c, s_ = math.cos(yaw), math.sin(yaw)
        corners = []
        for lx, lz in ((-hw, -hd), (hw, -hd), (hw, hd), (-hw, hd)):
            # three の Y 回り: x' = x cos + z sin, z' = -x sin + z cos
            corners.append((x + lx * c + lz * s_, z - lx * s_ + lz * c))
        tris = []
        ring = [(cx, y, cz) for cx, cz in corners] + [(cx, y + hh, cz) for cx, cz in corners]
        for a, b, c2, d in ((0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7), (4, 5, 6, 7), (3, 2, 1, 0)):
            for tri in ((a, b, c2), (a, c2, d)):
                for k in tri:
                    tris.extend(ring[k])
        positions.extend(tris)
        marks.extend([PLAYER_BIT | EYE_BIT | CAMERA_BIT | (SURFACE_IDS['wood'] << SURFACE_SHIFT)] * (len(tris) // 9))
        xs = [cx for cx, _ in corners]
        zs = [cz for _, cz in corners]
        boxes.append({
            'name': 'cbox_' + obj.name,
            'min': [round(min(xs), 3), round(y, 3), round(min(zs), 3)],
            'max': [round(max(xs), 3), round(y + hh, 3), round(max(zs), 3)],
            'top': {'h': round(y + hh, 3), 'dx': 0.0, 'dz': 0.0},
            'flags': {'draw': False, 'player': True, 'bullet': False, 'eye': True, 'camera': True},
        })
    fx.append({'kind': kind, 'name': obj.name, 'x': round(x, 2), 'y': round(y, 2), 'z': round(z, 2), 'size': size, 'yaw': round(yaw, 3)})
    print(f'  仕掛け {obj.name}: {kind} ({x:.1f}, {y:.1f}, {z:.1f}) 大きさ {fx[-1]["size"]}')

json_path = os.path.join(root, 'packages', 'assets', 'models', stage_name + '.json')
with open(json_path, 'w') as f:
    out = {'boxes': boxes, 'ladders': ladders, 'bases': bases}
    if tsne_targets:
        out['tsneTargets'] = tsne_targets
    if cap_targets:
        out['capTargets'] = cap_targets
    if cap_goals:
        out['capGoals'] = cap_goals
    if sun:
        out['sun'] = sun
    if fx:
        out['fx'] = fx
    json.dump(out, f, ensure_ascii=False, indent=0)

# 三角は別の口へ、しかも生の数値で。
#
# **クライアントはこの json を落とす** (坂の傾きを引くため)。三角を混ぜると
# 4MB になって、遊ぶ人全員が毎回落とすことになる。
#
# 読むのはサーバーだけ。クライアントは glb のメッシュを既に持っているので、
# 木は手元の形から組める。
#
# json ではなく生の数値で書く。57000 枚で 4.3MB が 2.1MB になり、読む側は
# 解析せずに Float32Array へ載せるだけで済む。
#
#   [uint32 枚数][float32 頂点 × 枚数×9][uint8 印 × 枚数]
#
# 印は「何を止めるか」と「何でできているか」。読む側が用途ごとに振り分けて、
# 別々の木を組む。1 バイトに詰めてあるので、印を増やしても大きさは変わらない。
import struct

def merge_sandbag_boxes(items):
    """積みの中の袋の箱を、まっすぐ並んだ分だけまとめる。足元が広がる組はまとめない"""
    def area(lo, hi):
        return max(0.0, hi[0] - lo[0]) * max(0.0, hi[2] - lo[2])
    def overlap(a, b):
        return max(0.0, min(a[1][0], b[1][0]) - max(a[0][0], b[0][0])) * max(0.0, min(a[1][2], b[1][2]) - max(a[0][2], b[0][2]))
    boxes = [list(b) for b in items]
    merged = True
    while merged:
        merged = False
        for i in range(len(boxes)):
            for j in range(i + 1, len(boxes)):
                a, b = boxes[i], boxes[j]
                if abs(a[1][1] - b[1][1]) > SANDBAG_MERGE_HEIGHT or abs(a[0][1] - b[0][1]) > SANDBAG_MERGE_HEIGHT:
                    continue
                lo = [min(a[0][k], b[0][k]) for k in range(3)]
                hi = [max(a[1][k], b[1][k]) for k in range(3)]
                if area(lo, hi) > area(*a[:2]) + area(*b[:2]) - overlap(a, b) + SANDBAG_MERGE_SLACK:
                    continue
                boxes[i] = [lo, hi, a[2]]
                del boxes[j]
                merged = True
                break
            if merged:
                break
    return boxes


sandbag_box_count = 0
for stack in sandbag_stacks:
    for lo, hi, surface_mark in merge_sandbag_boxes(stack.get('boxes', [])):
        parts = box_triangles(lo, hi)
        positions.extend(parts)
        marks.extend([PLAYER_BIT | stack.get('bits', 0) | surface_mark] * (len(parts) // 9))
        sandbag_box_count += 1

bin_path = os.path.join(root, 'packages', 'assets', 'models', stage_name + '.mesh.bin')
with open(bin_path, 'wb') as f:
    f.write(struct.pack('<I', len(marks)))
    f.write(struct.pack('<%df' % len(positions), *positions))
    f.write(struct.pack('<%dB' % len(marks), *marks))


# --- テクスチャを伸ばさない ---------------------------------------------------
#
# **UV は scale を知らない。** 立方体を X に 10 倍伸ばしても UV は 0..1 のままなので、
# 同じ絵が 10 倍に引き伸ばされる。壁を 1 枚作って寸法だけ変える、という一番自然な
# 作り方をすると必ずこれを踏む (concrete_wall_n が scale 10 になっている)。
#
# Blender 側で「scale を適用してから展開し直す」でも直るが、**寸法を変えるたびに
# 手でやり直すことになる**。人の手順から外したいので、書き出す前に毎回やる。
#
# やっているのは**ワールド座標の立方投影**。面の向きが一番強い軸を選んで、残り
# 2 軸のメートルをそのまま UV にする。scale がいくつでも、1 タイルは必ず TEXEL
# メートルになる。
#
# --- 何に掛けるか ---
# **札を持つ物だけ** (metal_ / concrete_ / wood_)。停めてある車のような、絵を
# 持ち込んだ物は自前の UV が正しいので触らない。名前で宣言する、という他の
# 決めごとと同じ形にしてある。
import bmesh
import zlib

# 1 タイルが何メートルか。小さいほど模様が細かく繰り返す
TEXEL = 2.0

# 立方投影で使う軸。添字が「一番強い法線の軸」で、中身が UV に使う 2 軸
PROJECT_AXES = ((1, 2), (0, 2), (0, 1))

# ガラスは絵を貼らないので UV を作り直す意味が無い (透けることが見た目)
SURFACE_TAGS = ('metal_', 'concrete_', 'wood_')

# 砂は絵を Blender で貼る (本人の UV をそのまま使う)。UV は触らず、法線だけ揃える
NORMAL_TAGS = SURFACE_TAGS + ('sand_',)

# **焼き込んだ絵を持っている物の札。** UV を触らない。
#
# 立方投影で貼り直せるのは**繰り返しの絵**だけ (板・金属・コンクリート)。
# 持ち込んだモデルは 1 枚の絵に焼き込んであることが多く、作り直すと崩れる。
#
# 材質の札とは別の軸なので、後置きで組み合わせる (noeye / nobullet と同じ形)。
# `wood_box_nouv` = 木の音と足音を持つが、絵は自前。
KEEP_UV = 'nouv'
# これより面が多い物は「細かい形」。絵を持っていれば UV を触らない (木箱は 1,500 面、箱は 6〜30)
SIMPLE_MAX_FACES = 60


def has_image(obj):
    """材質のどれかに絵 (画像テクスチャ) が繋がっているか"""
    for slot in obj.material_slots:
        mat = slot.material
        if not mat or not mat.use_nodes:
            continue
        for node in mat.node_tree.nodes:
            if node.type == 'TEX_IMAGE' and node.image:
                return True
    return False


# 段ごとの縦のずらし (絵の枚数)。材質の custom property `row_vshift` で変えられる。row_shift (横 0.37) と違う半端な量
ROW_VSHIFT = 0.43


def texel_of(obj):
    """1 タイルの実寸 (m)。**絵の実寸に合わせたい材質は custom property `texel` に書く**
    (面ごとにも見る: 材質の違う面が混ざる物は、面の材質の texel が勝つ)。
    custom property `jitter` を真にした材質は、壁の平面ごとに模様を横縦にずらす

    無ければ TEXEL。Poly Haven の絵は 1 枚の実寸が絵ごとに違う (しっくい 3.2m、
    レンガ 2m)。2m に揃えると模様の大きさが絵ごとにずれる
    """
    for slot in obj.material_slots:
        if slot.material and 'texel' in slot.material:
            return float(slot.material['texel'])
    return TEXEL


def reproject(obj, uv=True, tiling_only=False):
    """ワールド座標の立方投影で UV を張り直す。**scale がいくつでも伸びない**

    ついでに法線を外向きに揃える。Plane を E で押し出した箱は面が全部内を向き、
    上面が裏 (描かれない) になって底の絵が透けて見える。札を持つ物は中身の無い
    箱なので、外向きが唯一の正解。直した面の数を返す。
    """
    # ワールド座標で貼るので UV は物ごとに違う。**絵を持つ箱が形を共有していたら
    # 自分の複製に書く** (共有のままだと最後の 1 つの UV が全部に乗る)。絵を持たない
    # 箱 (concrete_ の豆腐) はゲーム側が貼り直すので、ここの UV は使われない — 共有のまま
    if uv and obj.data.users > 1 and has_image(obj):
        obj.data = obj.data.copy()
    mesh = obj.data
    bm = bmesh.new()
    bm.from_mesh(mesh)
    before = [f.normal.copy() for f in bm.faces]
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    flipped = sum(1 for f, n in zip(bm.faces, before) if f.normal.dot(n) < 0)
    layer = bm.loops.layers.uv.verify()
    mw = obj.matrix_world
    texel = texel_of(obj)
    slots = obj.material_slots

    def face_mat(face):
        return slots[face.material_index].material if face.material_index < len(slots) else None

    def plane_of(face):
        """面の向き (一番強い軸と表裏) と、その軸での位置。同じ平面の面は同じ値になる"""
        n = mw.to_3x3() @ face.normal
        axis = max(range(3), key=lambda i: abs(n[i]))
        center = mw @ face.calc_center_median()
        return axis, n[axis] > 0, round(center[axis], 1), center

    # **窓を縮めた周りの埋めは、建物の壁と同じだけずらす。** 量は名前から決まるので、
    # 埋め (vis_concrete_bN_window_infill) と建物が別の物だと、窓の周りだけ模様の目が
    # 合わない継ぎ当てに見えた (2026-11-17)。物の custom property `uv_group` に建物の名前を
    # 書くと、その建物の同じ向き・ほぼ同じ位置 (0.15m 以内) の平面と同じ量を使う
    group = obj.get('uv_group')
    owner = bpy.data.objects.get(group) if group else None
    owner_planes = []
    if owner is not None and owner.type == 'MESH':
        omw = owner.matrix_world
        found = set()
        for p in owner.data.polygons:
            n = omw.to_3x3() @ p.normal
            ax = max(range(3), key=lambda i: abs(n[i]))
            found.add((ax, n[ax] > 0, round((omw @ p.center)[ax], 1)))
        owner_planes = list(found)

    def plane_jitter(mat, plane):
        # **壁の平面ごとに模様をずらす。** ワールド座標で貼るので、何もしないと隣の建物まで
        # 模様の位置がそろい、同じ剥がれが並んで単調になる (2026-11-13 本人「パターンを
        # 単調にしないで、よこやたてにずらして」)。同じ平面 (向きと位置が同じ) の面は同じだけ
        # ずらすので、1 枚の壁の中に継ぎ目は出ない。量は名前と平面から決まり、毎回同じ
        if not (mat and mat.get('jitter')):
            return 0.0, 0.0
        name, key = obj.name, plane[:3]
        if owner_planes:
            at = plane[3][plane[0]]
            near = [p for p in owner_planes
                    if p[0] == plane[0] and p[1] == plane[1] and abs(p[2] - at) <= 0.15]
            if near:
                name, key = owner.name, min(near, key=lambda p: abs(p[2] - at))
        h = zlib.crc32(f'{name}|{key[0]}|{key[1]}|{key[2]}'.encode())
        return (h & 0xFFFF) / 0x10000, (h >> 16) / 0x10000

    def texel_for(mat):
        return float(mat['texel']) if mat and 'texel' in mat else texel

    if uv:
        # **段ごとに横へずらす** (custom property `row_shift` を持つ材質の壁だけ)。1 段上がるごとに
        # row_shift 枚ぶん右へ (2026-11-13 本人「一段上の漆喰は 0.5 枚分だけ右にずらす…」→ 0.37)。
        # 0.5 だと 2 段で元に戻って交互になるだけなので、半端な量にして何段上がっても揃わないように。
        # 1 枚の面が何段にもまたがると段ごとに UV を変えられないので、先に段の境目で面を横に切る
        world_up = mw.to_3x3().transposed() @ mathutils.Vector((0, 0, 1))
        world_up.normalize()
        groups = {}
        for face in bm.faces:
            mat = face_mat(face)
            if not (mat and mat.get('row_shift')):
                continue
            plane = plane_of(face)
            if plane[0] == 2:
                continue
            groups.setdefault(plane[:3], (mat, plane))
        inv = mw.inverted()
        for key, (mat, plane) in groups.items():
            t = texel_for(mat)
            dv = plane_jitter(mat, plane)[1]
            members = lambda: [f for f in bm.faces if face_mat(f) is mat and plane_of(f)[:3] == key]
            faces = members()
            zs = [(mw @ v.co).z for f in faces for v in f.verts]
            if not zs:
                continue
            for k in range(math.floor(min(zs) / t + dv) + 1, math.ceil(max(zs) / t + dv)):
                z = (k - dv) * t
                faces = members()
                edges = list({e for f in faces for e in f.edges})
                verts = list({v for f in faces for v in f.verts})
                bmesh.ops.bisect_plane(bm, geom=faces + edges + verts, dist=1e-4,
                                       plane_co=inv @ mathutils.Vector((0, 0, z)), plane_no=world_up)

    for face in bm.faces if uv else ():
        mat = face_mat(face)
        # 自前の UV を持つ物は、繰り返しの絵 (texel を書いた材質) の面だけ貼り直す
        if tiling_only and not (mat and 'texel' in mat):
            continue
        plane = plane_of(face)
        axis = plane[0]
        u_axis, v_axis = PROJECT_AXES[axis]
        t = texel_for(mat)
        du, dv = plane_jitter(mat, plane)
        if mat and mat.get('row_shift') and axis != 2:
            row = math.floor(plane[3].z / t + dv)
            du += row * float(mat['row_shift'])
            # **縦にも段ごとにずらす** (2026-11-16 本人「1回と二回で同じような模様になってない？」)。
            # 横だけだと、絵 1 枚の高さ (texel 4m) と階の高さがほぼ同じ建物で、どの階にも絵の同じ
            # 高さの帯が来て同じ剥がれが上下に並んだ。横 (row_shift) と違う半端な量にして、何段
            # 上がっても縦横とも揃わないように。段の境目で面は切ってあるので、1 段の中に継ぎ目は出ない
            dv += row * float(mat.get('row_vshift', ROW_VSHIFT))
        for loop in face.loops:
            world = mw @ loop.vert.co
            loop[layer].uv = (world[u_axis] / t + du, world[v_axis] / t + dv)
    bm.to_mesh(mesh)
    bm.free()
    return flipped


reprojected = 0
flipped_faces = 0
for obj in bpy.context.scene.objects:
    if obj.type != 'MESH' or not obj.select_get():
        continue
    # **繰り返しの絵 (texel を書いた材質) の面は、札・面の数に関係なく貼り直す。** 漆喰や石積みの
    # 建物は窓の穴で面が SIMPLE_MAX_FACES を越え、自前の UV のまま出ていた — texel / jitter /
    # row_shift が効かなかった (2026-11-13、building12・18・9・31 など)。その物のほかの材質の面は触らない
    tiling = KEEP_UV not in obj.name and any(
        slot.material and 'texel' in slot.material for slot in obj.material_slots)
    if not any(tag in obj.name for tag in NORMAL_TAGS):
        if tiling:
            reproject(obj, True, tiling_only=True)
            reprojected += 1
        continue
    # **絵を持ち込んだ細かい物の UV は触らない。** 焼き込んだ絵 (1 枚の地図) は立方投影で
    # 貼り直すと崩れ、絵の外 (黒) を拾う (木箱の面に黒い抜け)。一方、箱に繰り返しの絵
    # (煉瓦・外壁) を貼った物は貼り直さないと 1 枚が面いっぱいに伸びる。細かさで分ける:
    # 箱 (面が少ない) は貼り直す、細かい形は自前の UV。迷う物は _nouv で断る
    uv = (
        any(tag in obj.name for tag in SURFACE_TAGS)
        and KEEP_UV not in obj.name
        and not (has_image(obj) and len(obj.data.polygons) > SIMPLE_MAX_FACES)
    )
    flipped = reproject(obj, uv or tiling, tiling_only=tiling and not uv)
    reprojected += uv or tiling
    if flipped:
        flipped_faces += flipped
        print(f'  {obj.name}: 内向きの面 {flipped} 枚を外向きに直した (Blender では Shift+N)')
print(f'  UV を張り直した: {reprojected} 個 (1 タイル = {TEXEL}m)')

# --- 形を間引く -----------------------------------------------------------
#
# **配れる大きさに収める。** 頂点 1 つがおよそ 32 バイトなので、そのまま出すと
# 筏は 688 万頂点 = 235MB になった (モールは 15 万頂点 = 9.3MB)。読み込みで
# 数分待たされるし、Pages にも載らない。
#
# 予算を決めて、**越えた分だけ**縮める。箱しか無いステージは予算に届かないので
# 素通りする — 訓練場もモールもこれまでと同じ物が出る。
#
# 細かい物だけを対象にする。板 (8 頂点) を間引くと角が落ちて、壁が壁でなくなる。
VERTEX_BUDGET = 400_000
DECIMATE_MIN_VERTS = 2_000

# **数えるのは形のデータ。置いてある数ではない。**
#
# 同じ形を 160 本置いていても、書き出しに乗る形は 1 つ。物ごとに数えていた頃は
# 共有していても「160 本ぶん重い」と読んで間引きを掛けていた。
#
# **間引きは共有を壊す。** 修飾子は物ごとに付くので、同じ形を指していても
# 書き出しの評価結果は物ごとに別になり、まとめられなくなる。共有できている物に
# 間引きを掛けると、軽くするつもりで**逆に重くなる**。
dense_data = {
    obj.data.name: obj.data
    for obj in bpy.context.scene.objects
    if obj.type == 'MESH' and obj.select_get() and len(obj.data.vertices) >= DECIMATE_MIN_VERTS
}
dense_verts = sum(len(mesh.vertices) for mesh in dense_data.values())
placed = sum(
    1 for obj in bpy.context.scene.objects
    if obj.type == 'MESH' and obj.select_get() and obj.data.name in dense_data
)
if dense_verts > VERTEX_BUDGET:
    ratio = VERTEX_BUDGET / dense_verts
    dense = [
        obj for obj in bpy.context.scene.objects
        if obj.type == 'MESH' and obj.select_get() and obj.data.name in dense_data
    ]
    for obj in dense:
        mod = obj.modifiers.new(name='budget', type='DECIMATE')
        mod.decimate_type = 'COLLAPSE'
        mod.ratio = ratio
    print(f'  形を間引いた: 形 {len(dense_data)} 種類 / {dense_verts:,} 頂点 '
          f'→ 約 {VERTEX_BUDGET:,} (比 {ratio:.3f})')
else:
    print(f'  形はそのまま: 細かい形 {len(dense_data)} 種類 / {dense_verts:,} 頂点 '
          f'({placed} 個が使っている)')

# --- 絵の大きさの上限 ---
#
# **1 枚が全体を決めてしまう。** 4K の絵を 1 枚足しただけで glb が 10MB から
# 21MB へ倍になった。形の側は共有すれば 0.4MB まで落ちるので、**容量のほとんどは
# 絵**で決まる。
#
# 2048 に揃える。壁や床のように大きく映る面でも、遊ぶ距離では 2K と 4K を
# 見分けられない (人は動いているし、視界の大半は遠景)。読み込みの待ちのほうが
# 遊びに効く。
#
# 縮めるのは**書き出す時だけ**。blend の中の絵はそのままなので、原寸で作り続けて
# よいし、上限を上げれば元の細かさで出し直せる。
#
# 2026-10-08 に 1024 へ (本人)。2048 の 25 枚で 8MB あり、glb 19.4MB の 4 割を占めていた
MAX_TEXTURE = 1024
# 置き物 (壁や床でない、三角の多い形) **だけ**が使う絵はさらに小さく。木箱は 1m 角で、2K を
# 貼っても遊ぶ距離では見分けられない。2026-11-07 に 1024 → 512 (街の絵 100 枚 9.9MB、本人「軽量化」)。
# 壁や床と同じ絵を使う置き物があれば、大きい方 (MAX_TEXTURE) に合わせる
PROP_MAX_TEXTURE = 512
# 法線の絵はさらに小さく。glb の 21MB のうち絵が 18MB で、一番大きいのは地面・壁・煉瓦の法線
# (2K で 1 枚 0.9〜2.1MB)。法線の細かさは近づかないと見分けられないので 1K で足りる
NORMAL_MAX_TEXTURE = 1024

def is_normal_map(node):
    """法線の絵か。Normal Map ノードに繋がっているか、名前で判る (nor_gl / normal)"""
    for output in node.outputs:
        for link in output.links:
            if link.to_node.type == 'NORMAL_MAP':
                return True
    name = node.image.name.lower()
    return '_nor' in name or 'normal' in name

def shrink_textures():
    seen = set()
    shrunk = []
    # 絵ごとに、置き物でない物にも使われているか。**使われていれば置き物の上限は掛けない**
    # (先に見た物で上限が決まると、物の並び順で絵の大きさが変わる)
    used_by_non_prop = set()
    for obj in bpy.context.scene.objects:
        if obj.type != 'MESH' or not obj.select_get() or obj.data.name.endswith('_slim'):
            continue
        for slot in obj.material_slots:
            mat = slot.material
            if mat and mat.use_nodes:
                used_by_non_prop.update(n.image.name for n in mat.node_tree.nodes if n.type == 'TEX_IMAGE' and n.image)
    for obj in bpy.context.scene.objects:
        if obj.type != 'MESH' or not obj.select_get():
            continue
        # 置き物か (間引きの対象になった形)。壁・床・地面の絵は 2K のまま
        is_prop = obj.data.name.endswith('_slim')
        for slot in obj.material_slots:
            mat = slot.material
            if not mat or not mat.use_nodes:
                continue
            for node in mat.node_tree.nodes:
                if node.type != 'TEX_IMAGE' or not node.image:
                    continue
                image = node.image
                if image.name in seen:
                    continue
                seen.add(image.name)
                w, h = image.size
                cap = PROP_MAX_TEXTURE if is_prop and image.name not in used_by_non_prop else MAX_TEXTURE
                if is_normal_map(node):
                    cap = min(cap, NORMAL_MAX_TEXTURE)
                if max(w, h) <= cap:
                    continue
                scale = cap / max(w, h)
                image.scale(max(1, int(w * scale)), max(1, int(h * scale)))
                shrunk.append((image.name, w, h, image.size[0], image.size[1]))
    if shrunk:
        print(f'  絵を縮めた: {len(shrunk)} 枚 (上限 {MAX_TEXTURE}、置き物は {PROP_MAX_TEXTURE}、法線は {NORMAL_MAX_TEXTURE})')
        for name, w, h, nw, nh in shrunk:
            print(f'    {name[:38]:40} {w}x{h} → {nw}x{nh}')
    else:
        print(f'  絵はそのまま: 上限 {MAX_TEXTURE} を超える物は無い')

shrink_textures()


# --- 色相・彩度・明度のノードを絵に焼き込む ---------------------------------------
#
# glTF は材質の中のノードを運べない。「絵 → 色相・彩度・明度 → 基本色」と繋いだ材質は、
# 書き出すと**ノードが黙って落ちて素の絵の色**になる。city の土の床は明度 0.2 で暗くして
# あったのに、ゲームでは素の明るさで出て、Blender のほうが黒く見えた (本人 2026-10-16)。
# 絵の写しにノードと同じ計算を掛け、絵を直接基本色へ繋ぎ直す (.blend は変わらない)。
#
# 計算は Blender のノードと同じく**線形の色で** HSV を回す。絵は sRGB で持っているので
# 線形へ戻してから掛け、sRGB へ戻して書く。
def _srgb_to_linear(c):
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)


def _linear_to_srgb(c):
    return np.where(c <= 0.0031308, c * 12.92, 1.055 * np.power(np.maximum(c, 0), 1 / 2.4) - 0.055)


def _apply_hsv(rgb, hue, sat, val):
    r, g, b = rgb[..., 0], rgb[..., 1], rgb[..., 2]
    mx = np.max(rgb, axis=-1); mn = np.min(rgb, axis=-1); d = mx - mn
    h = np.zeros_like(mx)
    nz = d > 1e-8
    rc = np.where(nz, (mx - r) / np.where(nz, d, 1), 0)
    gc = np.where(nz, (mx - g) / np.where(nz, d, 1), 0)
    bc = np.where(nz, (mx - b) / np.where(nz, d, 1), 0)
    h = np.where(r == mx, bc - gc, np.where(g == mx, 2 + rc - bc, 4 + gc - rc))
    h = np.where(nz, (h / 6) % 1, 0)
    s_ = np.where(mx > 1e-8, d / np.where(mx > 1e-8, mx, 1), 0)
    v = mx
    h = (h + hue - 0.5) % 1
    s_ = np.clip(s_ * sat, 0, 1)
    v = v * val
    i = np.floor(h * 6).astype(np.int32) % 6
    f = h * 6 - np.floor(h * 6)
    p_ = v * (1 - s_); q = v * (1 - s_ * f); t = v * (1 - s_ * (1 - f))
    out = np.stack([
        np.choose(i, [v, q, p_, p_, t, v]),
        np.choose(i, [t, v, v, q, p_, p_]),
        np.choose(i, [p_, p_, t, v, v, q]),
    ], axis=-1)
    return out


def bake_hsv_nodes():
    baked = []
    done = set()
    for obj in bpy.context.scene.objects:
        if obj.type != 'MESH' or not obj.select_get():
            continue
        for slot in obj.material_slots:
            mat = slot.material
            if not mat or not mat.use_nodes or mat.name in done:
                continue
            done.add(mat.name)
            tree = mat.node_tree
            for node in list(tree.nodes):
                if node.type != 'HUE_SAT':
                    continue
                src = node.inputs['Color'].links
                dst = [l for l in node.outputs['Color'].links if l.to_socket.name == 'Base Color']
                # 間に「一定の色を掛ける」(Mix の乗算) が 1 つあってもよい。白っぽい絵に色を乗せる時に
                # 使う — 色相を回しても灰色には色が乗らないので、彩度を抜いてから土色を掛ける
                # (MM の煉瓦、2026-11-13 本人「レンガの色を土色に近づけて」)
                tint = None
                if not dst:
                    for l in node.outputs['Color'].links:
                        mix = l.to_node
                        if (mix.type == 'MIX' and mix.data_type == 'RGBA' and mix.blend_type == 'MULTIPLY'
                                and l.to_socket == mix.inputs[6] and not mix.inputs[7].is_linked
                                and not mix.inputs['Factor'].is_linked):
                            out_links = [m for m in mix.outputs[2].links if m.to_socket.name == 'Base Color']
                            if out_links:
                                dst = out_links
                                tint = (np.array(mix.inputs[7].default_value[:3], dtype=np.float32),
                                        mix.inputs['Factor'].default_value)
                                break
                if not src or not dst or src[0].from_node.type != 'TEX_IMAGE' or node.inputs['Factor'].is_linked:
                    continue
                tex = src[0].from_node
                image = tex.image
                if image is None:
                    continue
                hue = node.inputs['Hue'].default_value
                sat = node.inputs['Saturation'].default_value
                val = node.inputs['Value'].default_value
                fac = node.inputs['Factor'].default_value
                w, h = image.size
                px = np.empty(w * h * 4, dtype=np.float32)
                image.pixels.foreach_get(px)
                px = px.reshape(-1, 4)
                lin = _srgb_to_linear(px[:, :3])
                out = _apply_hsv(lin, hue, sat, val)
                out = lin + (out - lin) * fac
                if tint is not None:
                    color, tfac = tint
                    out = out + (out * color - out) * tfac
                px[:, :3] = np.clip(_linear_to_srgb(out), 0, 1)
                # 写しは新しく作る (image.copy() は縮める前の大きさで読み直してしまう)
                copy = bpy.data.images.new(image.name + '_hsv', w, h, alpha=True)
                copy.colorspace_settings.name = image.colorspace_settings.name
                copy.pixels.foreach_set(px.ravel())
                copy.file_format = 'JPEG'
                copy.pack()
                tex.image = copy
                tree.links.new(tex.outputs['Color'], dst[0].to_socket)
                baked.append((mat.name, image.name, round(hue, 3), round(sat, 3), round(val, 3),
                              None if tint is None else [round(float(c), 3) for c in tint[0]]))
    for row in baked:
        extra = f' × {row[5]} (線形)' if row[5] else ''
        print(f'  色相・彩度・明度を絵に焼き込んだ: {row[0]} ({row[1]}) H {row[2]} S {row[3]} V {row[4]}{extra}')



# --- 汚れの掛け算の絵を、発光の絵の欄で運ぶ ---------------------------------------
#
# 焼いた絵 1 枚を建物に引き伸ばすと、書き出しの上限 (MAX_TEXTURE) で縮めた時に荒くなった
# (building15、2026-11-21 本人「結構画質荒いな」)。細かい模様は今まで通り繰り返しの絵 (1 本目の UV) で出し、
# 汚れ・雨だれ・弾痕・煤は「素の色の何倍か」の絵 (焼いた展開図の UV) にして上から掛ける。
#
# glTF には 2 枚目の色の絵の欄が無い。材質の名前が **`_dirtmul` で終わる物は、掛け算の節 (dirtmul_mix) を
# 外して元の並び (絵 → 色相 → 色を掛ける → 基本色) に戻し、掛け算の絵を発光の絵 (emissiveTexture) に
# 繋いで運ぶ。** ゲームは名前を見て読み替える (world/stage.ts の dirtMultiplied)。絵の値は 0〜2 倍を 0〜1 に
# 入れてある (.blend の dirtmul_scale が 2 倍に戻している)
def route_dirt_multiply():
    routed = []
    for mat in bpy.data.materials:
        if not mat.name.endswith('_dirtmul') or not mat.use_nodes:
            continue
        tree = mat.node_tree
        mix = tree.nodes.get('dirtmul_mix')
        image = tree.nodes.get('dirtmul_image')
        bsdf = next((n for n in tree.nodes if n.type == 'BSDF_PRINCIPLED'), None)
        if not mix or not image or not bsdf or not mix.inputs[6].is_linked:
            print(f'  {mat.name}: 掛け算の節が揃っていない (dirtmul_mix / dirtmul_image)。そのまま出す')
            continue
        tree.links.new(mix.inputs[6].links[0].from_socket, bsdf.inputs['Base Color'])
        tree.links.new(image.outputs['Color'], bsdf.inputs['Emission Color'])
        bsdf.inputs['Emission Strength'].default_value = 1.0
        for name in ('dirtmul_mix', 'dirtmul_scale'):
            node = tree.nodes.get(name)
            if node:
                tree.nodes.remove(node)
        # **UV は焼いた展開図 (bake) の 1 本だけで出す。** gltfpack は UV を詰める時の戻し方 (KHR_texture_transform)
        # を材質に 1 組しか書かず、2 本目 (繰り返しの UV) の範囲で書いた。焼いた展開図の絵がそれで引き伸ばされ、
        # 壁に何十回も並んだ (2026-11-21)。繰り返しの漆喰はゲームが壁の位置から貼り直す (world/stage.ts の dirtMultiplied)
        for node in list(tree.nodes):
            if node.type == 'UVMAP' and node.uv_map != 'bake':
                tree.nodes.remove(node)
        for obj in bpy.context.scene.objects:
            if obj.type == 'MESH' and any(slot.material == mat for slot in obj.material_slots):
                layers = obj.data.uv_layers
                gone = [l.name for l in layers if l.name != 'bake']
                for name in gone:
                    layers.remove(layers[name])
                print(f'  {obj.name}: UV を bake だけに (外した {gone}、残り {[l.name for l in layers]})')
        routed.append(mat.name)
    if routed:
        print(f'  汚れの掛け算の絵を発光の欄で運ぶ: {", ".join(routed)}')

route_dirt_multiply()
bake_hsv_nodes()


def patch_gltf_vertex_color():
    """Blender の glTF 書き出しの不具合を避ける。**材質が 2 つ以上あるメッシュの頂点色。**

    export_vertex_color='ACTIVE' で、材質の節が頂点色を使っていない時、
    2 つ目以降の材質には「どの COLOR_n を使うか」の代わりに頂点色の名前
    ('skysky') が控えられる (Blender 5.2 の primitive_extract.py の manage_material_info)。
    書く段 (__manage_color_attributes) は COLOR_n と比べるので一致せず、
    **その材質の面は頂点色を 1.0 (白) で塗り潰される。**

    焼いた「空の見え方」が 1 つ目の材質にしか乗らず、建物 3 の内装 (床のタイル・
    壁紙) が屋内なのに外と同じ明るさで出ていた (2026-10-06)。控えを COLOR_n に
    直してから先へ進める。
    """
    from io_scene_gltf2.blender.exp import primitive_extract as pe
    # 色を書く段 (名前が隠されたメソッド)。manage_material_info の最後で呼ばれるので、
    # 控えはその直前に直す
    original = pe.PrimitiveCreator._PrimitiveCreator__manage_color_attributes
    if getattr(original, '_mgo2_patched', False):
        return

    def manage_color_attributes(self):
        names = {}
        for vc in self.vc_infos:
            if vc.get('forced'):
                continue
            key = (vc['color'] or '') + (vc['alpha'] or '')
            names.setdefault(key, vc['gltf_name'])
        for idx, value in list(self.material_idxs_using_vc.items()):
            if value in names:
                self.material_idxs_using_vc[idx] = names[value]
        return original(self)

    manage_color_attributes._mgo2_patched = True
    pe.PrimitiveCreator._PrimitiveCreator__manage_color_attributes = manage_color_attributes


patch_gltf_vertex_color()

# --- 土嚢の見た目を積みごとに 1 つにまとめる -------------------------------------
#
# **描く回数は物の数で決まる。** 街の土嚢 267 袋はそれぞれ別の物で、描画の呼び出しの
# 4 割 (影を入れると 2 倍) を占めていた (2026-11-07 本人「軽量化」)。判定はもう書いた
# (上の積みの箱) ので、glb に出す前に積みごとに結合する。名前に sand_bag を残すので、
# 後の地面の高さを測る所 (袋を飛ばして光線を落とす) もそのまま動く
_joined = 0
for _i, _stack in enumerate(sandbag_stacks):
    _objs = [bpy.data.objects.get(n) for n in _stack['names']]
    _objs = [o for o in _objs if o is not None and o.type == 'MESH']
    if len(_objs) < 2:
        continue
    for o in _objs:
        o.data = o.data.copy()   # 共有を解いてから結合する (他の積みの袋の形を巻き込まない)
    with bpy.context.temp_override(active_object=_objs[0], selected_editable_objects=_objs, object=_objs[0]):
        bpy.ops.object.join()
    _objs[0].name = f'sand_bag_stack_{_i}'
    _objs[0].select_set(True)
    _joined += len(_objs)
if _joined:
    print(f'  土嚢の見た目を積みごとにまとめた: {_joined} 袋 → {len(sandbag_stacks)} 個')

# 材質は載せる。
#
# 以前は 'NONE' にして「見た目はゲーム側で付ける」ことにしていた。箱しか無かった
# 頃はそれでよかった — 名前 (metal_ / concrete_) から材質を引けば済む。
#
# **アートの入った物を置くと落ちる。** 停めてある車はテクスチャを持っていて、
# それを落とすと灰色の塊になる。クライアントは「テクスチャを持たないメッシュだけ
# 差し替える」形になっている (stage.ts) ので、載せておけば箱は今までどおり
# 名前から塗られ、車は自分の絵のまま出る。
# **絵は KTX2 (GPU が圧縮のまま持てる形) にする。** WebP / JPEG は GPU に載る時に
# 1 画素 4 バイトへ展開され、city で 422MB になった。KTX2 なら 4〜8 分の 1。
# 変換はネイティブ版の gltfpack (-tc) がやる。npm 版は BasisU を持たず断る ("built
# without BasisU support") ので、PATH にある node_modules の外の gltfpack を探す
# (本人の機械は ~/.local/bin/gltfpack、zeux/meshoptimizer の Releases の macOS 版)。
# gltfpack の -tc は PNG / JPEG しか読めない (WebP は素通しになる) ので、KTX2 にする
# 時は Blender から元の形式 (AUTO) で出す。無ければ今までどおり WebP。
import shutil
# Blender を Dock から開くと PATH に ~/.local/bin が入らないので、そこも直に見る
gltfpack_native = shutil.which('gltfpack') or shutil.which('gltfpack', path=os.path.expanduser('~/.local/bin'))
if gltfpack_native and 'node_modules' in os.path.realpath(gltfpack_native):
    gltfpack_native = None
bpy.ops.export_scene.gltf(
    filepath=glb_path,
    export_format='GLB',
    use_selection=True,
    export_apply=True,      # モディファイアを確定させてから出す
    export_materials='EXPORT',
    # **KTX2 にしない時は WebP で出す。** AUTO だと持ち込みの PNG がそのまま乗り、木箱 1 種類
    # (2048 の PNG 3 枚) で 16MB になった。JPEG は小さいが透明を捨てる — 木箱の
    # 板の隙間 (透明) が黒く塗り潰された。WebP は透明を持ったまま JPEG 並みに小さい。
    # three の GLTFLoader は EXT_texture_webp を読む (Chrome / Safari 16+)
    export_image_format='AUTO' if gltfpack_native else 'WEBP',
    export_image_quality=85,
    # **頂点色も出す。** bake_stage.py が焼いた「空の見え方」がここに乗る。
    # 既定 (MATERIAL) だと材質が使っていない色は落とされるので、明示する
    export_vertex_color='ACTIVE',
    export_all_vertex_colors=False,
)

# --- 頂点を詰める --------------------------------------------------------------
#
# Blender は頂点を素のまま (位置・法線・UV が float32、1 頂点 40 バイト) 書く。
# 街が育つと形だけで 18MB になり、Pages の 25MiB を超えた。gltfpack で量子化
# (KHR_mesh_quantization) と meshopt 圧縮 (EXT_meshopt_compression) を掛けると
# 形は 3〜5 分の 1 になる。読む側は GLTFLoader に MeshoptDecoder を渡している
# (apps/mgo/src/presentation/scene/assets.ts)。当たり判定は mesh.bin なので影響しない。
#
# -kn は名前付きの節点を残す (ゲームは節点の名前から札を読む)。gltfpack は
# 名前付き節点の下に量子化の平行移動・拡縮を持つ子節点を作り、そこに形を
# 付ける。ゲーム側は親の名前も繋いで見る (stage.ts) ので札はそのまま読める。
# -vpf: 位置は float のまま (量子化しない)。-vp 16 だと街全体で 6mm 刻みになり、
# 壁から 3〜4mm 浮かせた汚れのデカールが壁と同じ深さに丸まって、カメラの揺れで
# チカチカした (建物 6 の雨だれ)。位置ぶんの容量は増えるが meshopt の圧縮は掛かる。
# -vt 16: UV は 16 ビット (壁の絵は 60 回繰り返す UV を持つので、既定の 12 ビットだと粗い)。
# -tc: 絵を KTX2 (ETC1S) に。法線の絵も ETC1S — UASTC (-tu normal) は崩れが少ないが
# city で落とす量が 12MB → 22MB になった。試写で煉瓦の目地は見分けが付かなかった。
import subprocess
gltfpack = gltfpack_native or os.path.join(root, 'node_modules', '.bin', 'gltfpack')
if os.path.exists(gltfpack):
    raw_size = os.path.getsize(glb_path)
    packed_path = glb_path[:-len('.glb')] + '.packed.glb'   # gltfpack は出力も .glb でないと断る
    texture_flags = ['-tc', '-tj', '8'] if gltfpack_native else []
    result = subprocess.run(
        [gltfpack, '-i', glb_path, '-o', packed_path, '-cc', '-kn', '-km', '-ke', '-vpf', '-vt', '16', *texture_flags],
        capture_output=True, text=True,
    )
    if gltfpack_native:
        print(f'  絵は KTX2 ({gltfpack_native})')
    else:
        print('  ネイティブ版の gltfpack が PATH に無いので、絵は WebP のまま (GPU では展開される)')
    if result.returncode == 0 and os.path.exists(packed_path):
        os.replace(packed_path, glb_path)
        print(f'  gltfpack で詰めた: {raw_size / 1e6:.1f}MB → {os.path.getsize(glb_path) / 1e6:.1f}MB')
    else:
        print(f'  gltfpack に失敗したので素のまま出す: {result.stderr.strip()[:200]}')
else:
    print('  gltfpack が無い (bun install) ので素のまま出す')

# 材質の内訳も出す。札の付け忘れは数を見ると気づける
counts = {}
for name in exported:
    tag = next((t for t in ('metal_', 'concrete_', 'wood_', 'glass_', 'sand_') if t in name), '(既定=金属)')
    counts[tag] = counts.get(tag, 0) + 1

print(f'\n書き出し: {glb_path}')
print(f'          {json_path} (箱 {len(boxes)} 個 / うち坂 {slopes} 個 / 梯子 {len(ladders)} 本)')
for name in ramped_stairs:
    print(f'          階段 {name}: 人の層は段の角を結んだ坂の板 (見た目・弾・視線は段のまま)')
for name, gap, legs in benched:
    print(f'          家具 {name}: 人の層は座面の箱 + 脚 {legs} 本 (下に {gap:.2f}m の隙間。貫は絵だけ)')
if sandbag_stacks:
    # 高さは**地面から天面まで**。一番下の袋は地面に 0.3m ほど沈めて置いてあるので、
    # 箱の底から測ると 0.3m 高く出て「跳べない」と嘘を言う。積みの真ん中から下へ
    # 光線を落とし、袋以外に当たった所を地面とする
    _dg = bpy.context.evaluated_depsgraph_get()

    def ground_under_stack(st):
        # 地面の板に穴があると裏面 (2.5m 下) を拾うので、5 点落として一番高い所を採る
        cx = (st['lo'][0] + st['hi'][0]) / 2
        cy = -(st['lo'][2] + st['hi'][2]) / 2      # glTF の z → Blender の y
        top = st['hi'][1]
        down = mathutils.Vector((0, 0, -1))
        best = None
        for dx, dy in ((0, 0), (0.4, 0), (-0.4, 0), (0, 0.4), (0, -0.4)):
            origin = mathutils.Vector((cx + dx, cy + dy, top + 0.5))
            for _ in range(12):
                hit, loc, _n, _i, hit_obj, _m = bpy.context.scene.ray_cast(_dg, origin, down, distance=50)
                if not hit:
                    break
                if is_sandbag(hit_obj.name) or hit_obj.name.startswith(('vis_', 'ref_')):
                    origin = loc + down * 0.02
                    continue
                if best is None or loc.z > best:
                    best = loc.z
                break
        return best if best is not None else st['lo'][1]

    for st in sandbag_stacks:
        st['height'] = st['hi'][1] - ground_under_stack(st)
    heights = [st['height'] for st in sandbag_stacks]
    print(f'          土嚢 {len(sandbag_stack_of)} 袋 → まっすぐな列ごとにまとめた箱 {sandbag_box_count} 個 (天面は列に沿って平ら) が人に当たる。積み {len(sandbag_stacks)} 個'
          f' (地面から天面まで {min(heights):.2f}〜{max(heights):.2f}m。弾と視線も箱)')
    for st in sandbag_stacks:
        h = st['height']
        at = f'({(st["lo"][0] + st["hi"][0]) / 2:.1f}, {-(st["lo"][2] + st["hi"][2]) / 2:.1f})'
        if h > VAULT_MAX_HEIGHT:
            print(f'  跳べない積み {at}: 高さ {h:.2f}m > {VAULT_MAX_HEIGHT} (壁になる。{len(st["names"])} 袋)')
        elif STEP_UP_HEIGHT < h < VAULT_MIN_HEIGHT:
            print(f'  上がれず跳べもしない積み {at}: 高さ {h:.2f}m ({STEP_UP_HEIGHT}〜{VAULT_MIN_HEIGHT} の隙間。{len(st["names"])} 袋)')
for team, base in bases.items():
    print(f'          基地 {team:5s} ({base["x"]}, {base["y"]}, {base["z"]})')
for ladder in ladders:
    height = ladder['max'][1] - ladder['min'][1]
    print(f'          梯子 {ladder["name"]:16s} 高さ {height:.2f}m ({ladder["parts"]} 枚) 厚みの向き {ladder["axis"]}')
eyes = sum(1 for m in marks if m & EYE_BIT)
bullets = sum(1 for m in marks if m & BULLET_BIT)
print(f'          {bin_path} (三角 {len(marks)} 枚 / {mesh_objects} メッシュ)')
bodies = sum(1 for m in marks if m & PLAYER_BIT)
print(f'          視線 {eyes} 枚 / 弾 {bullets} 枚 / 人 {bodies} 枚'
      + (f' (うち {boxed_bodies} 個は箱で代用)' if boxed_bodies else ''))
for name, count in kept_bodies:
    print(f'  箱に写せないので三角のまま: {name} ({count} 枚)')
print(f'メッシュ {len(exported)} 個' + (f' / 物差し {len(skipped)} 個は除外' if skipped else ''))
print('材質: ' + ' / '.join(f'{k} {v}' for k, v in sorted(counts.items())))

# 属性の内訳。既定から外れている面だけ挙げる (全部止める面は数えるだけ)
special = [b for b in boxes if not all(b['flags'].values())]
print(f'属性: 全部止める {len(boxes) - len(special)} 個' +
      (f' / 個別指定 {len(special)} 個' if special else ''))
for b in special:
    off = [k for k, v in b['flags'].items() if not v]
    print(f"  {b['name']}: {' '.join(off)} を通す")

# **空の見え方の升の表 (--sky)。焼き込み (--bake) の代わり** (tools/sky_grid.py、2026-11-09)。
# 頂点に暗さを焼くと、暗さを細かくしたい所は平らな面でも頂点を割るしかなく、MM で glb を 1.6MB
# 食っていた。表は面の近くだけ持って 1MB 弱。画面は表のあるステージだけ表で描く (world/skyGrid.ts)
#
#   $BLENDER -b tools/raw/stage_mm.blend --python tools/export_stage.py -- --sky
if '--sky' in _argv:
    if '--bake' in _argv:
        print('  --sky と --bake を両方付けた。頂点の暗さは表で上書きされる (表のあるステージは表で描く)')
    _sky = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'sky_grid.py')
    sys.argv = [sys.argv[0], '--', stage_name[len('stage_'):] if stage_name.startswith('stage_') else stage_name]
    exec(compile(open(_sky).read(), _sky, 'exec'), {'__name__': 'sky_grid', '__file__': _sky})
