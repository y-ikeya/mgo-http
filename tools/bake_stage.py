# ステージに「空がどれだけ見えるか」を焼き込む。
#
#   $BLENDER -b tools/raw/stage_mall.blend --python tools/bake_stage.py -- [試行回数]
#
# ステージの元データは tools/stage_*.blend (make_stage.py に名前の決めごと)。
#
# --- なぜ要るか ---
# 実行時の環境光 (HemisphereLight) は**どこでも同じ明るさ**で当たる。だから
# 建物の奥も外の縁も同じ明るさになり、床一面が平らな灰色に見える。実際には
# 光は開口から入って奥ほど届かないので、**縁の近くだけ明るい**のが自然な見え方。
#
# 直射 (DirectionalLight) は実行時に影まで含めて計算しているので、ここで焼くのは
# **空からの光がどれだけ届くか**だけ。上半球へ光線を飛ばして、遮られなかった
# 割合を頂点色に入れる。実行時はそれを色に掛ける。
#
# --- なぜ Cycles を使わないか ---
# 形が軸に沿った箱ばかりなので、光線を自分で飛ばすほうが速くて読める。Cycles だと
# 材質と世界の設定を実行時と合わせる作業が要り、合っているかも確かめにくい。
# 跳ね返りは計算しない — **1 回で空に届くか**だけ見る。
#
# 頂点で持つので、面は細かく割ってから焼く。割らないと箱の 8 隅にしか値が無く、
# 床一面が 4 点の平均になる。

import bpy
import os
import bmesh
import math
import random
import sys
from mathutils import Vector
from mathutils.bvhtree import BVHTree

argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
# 書き出しから読み込まれたときは引数が書き出しの物 (--bake) なので、数字のときだけ採る
SAMPLES = int(argv[0]) if argv and argv[0].isdigit() else 24

# 面を割る間隔 (m)。細かいほど滑らかだが頂点が増える
CELL = 4.0
# ↑ 2.0 にしていた頃、40m の建物 1 棟が 12,000 枚 (glb の形が 8MB) になった。環境光は緩やかにしか変わらないので 4m で足りる
# 小さな物 (これより小さい) の刻み (m)。箱 1 つの面の中にも頂点が入る
PROP_SIZE = 6.0
PROP_CELL = 0.8
# 一番暗い所の明るさ。0 にすると奥が真っ黒になる — 実際は跳ね返りで少しは明るい。
# 0.3 では建物の中が明るく、足元の影だけが黒く浮いた (影に入って隠れる意味が薄れる。2026-10-17 本人
# 「建物の中を濃くして」)。0.12 でもまだ明るく、0.06 にして足元の影 (blobShadow.ts の 0.6) と揃えた。
# 人の明るさ (apps/mgo/src/presentation/scene/world/skylight.ts の SKY_FLOOR) と揃える
#
# **ステージごとに上げられる:** .blend のシーンに sky_floor があればそれを使う (ゲーム側は
# world/skylight.ts の STAGE_SKY_FLOOR と揃える)。BB は地下が空の見えない所ばかりで、0.06 では
# 真っ暗だった (2026-11-05 本人「影の中はもっと明るくていい」)
FLOOR = float(bpy.context.scene.get('sky_floor', 0.06))
# 光線を飛ばす距離 (m)。ステージの対角より長ければ十分
REACH = 120.0
# 面から浮かせて撃つ量 (m)。自分自身に当たるのを避ける
EPS = 0.02
# 頂点色の名前。glTF では COLOR_0 として出る
LAYER = 'sky'
# 色の持ち方。**1 成分 1 バイト**で足りる (明るさの階調が 256 段あれば十分)。
# FLOAT_COLOR だと 1 頂点 16 バイト、BYTE_COLOR なら 4 バイト
COLOR_TYPE = 'BYTE_COLOR'


def meshes():
    return [o for o in bpy.context.scene.objects
            if o.type == 'MESH' and not o.name.startswith('ref_')]


def shared(obj):
    """他と同じメッシュを使い回しているか。**焼く対象から外す。**

    車は 1 つのメッシュを 10 台で使い回している。共有したまま焼くと最後の 1 台の
    値が全部に出るし、台ごとに複製すると**頂点が 10 倍**になって glb がそのまま
    膨らむ (実測 5.4MB → 14.2MB、増えた分はほぼ車)。

    置き場所ごとの明るさが乗らないぶん、車だけは環境光そのままで浮く。それでも
    **地形の明暗が付く効果のほうが大きい**ので、ここは共有を優先する。
    """
    return obj.data.users > 1


def subdivide(obj):
    """辺が CELL より長い面を割る。頂点で光を持つので、粗いと階段になる。

    半分に割るのを繰り返す。**一度に必要な数だけ割ろうとすると壊れる** —
    bmesh は 1 回の呼び出しで 1 つの本数しか取れず、割った時点で他の辺の参照が
    無効になるので、まとめて渡した分が静かに落ちる (実際、床が 1 枚も割れて
    いなかった)。

    半分ずつなので CELL ちょうどにはならない。48m の辺なら 24 → 12 → 6 → 3 で
    止まる (CELL 4.0 のとき)。**粗いぶんには構わない** — 環境光は緩やかにしか
    変わらないので、3m 間隔でも段には見えない。
    """
    mesh = obj.data
    # **世界での長さで測る。** obj.scale は自分の分だけで、親の縮尺が乗らない。持ち込みの
    # 置き物 (Sketchfab) は「親 0.01 × 自分 100」の入れ子で来るので、自分の 100 だけを見ると
    # 1cm の辺が 1m に見えて、土嚢 1 個を 6 回割った (97 個で 110 万頂点、glb 28MB)
    # **絶対値で取る。** 鏡像に置いた箱 (拡縮が負) は to_scale が負を返す。負のままだと辺が
    # 「長くない」ことになって割られず (72 棟の箱がそうだった)、格子刻みでは刻み幅が負に
    # なって while が終わらなかった (書き出しが 10 分たっても終わらない)
    #
    # **縦横で倍率が違う物も、辺ごとに世界での長さで測る。** 前は一番大きい倍率を全部の辺に
    # 掛けていた。MM の地面は x 53.7 倍・y 95.8 倍・高さ 1.26 倍で、高さ 2.6m の側面が 200m と
    # 見積もられて 64 に割られ、190 三角が 83,304 三角になっていた (2026-11-09)。縦横で 2 倍以上
    # 違う物は MM に 280 個 (建物の箱の多く)。形を世界の座標へ移してから割って刻み、元へ戻す
    mw = obj.matrix_world
    # 小さな物 (置き物・ブロック) は細かく割る。2m の箱を 4m 刻みだと面の 4 隅だけに値が入り、
    # 四角を 2 つの三角に割った境で明るさの変わり方が折れて、斜めの線に見えた (基地の近くのブロック)
    cell = CELL if max(obj.dimensions) >= PROP_SIZE else PROP_CELL
    bm = bmesh.new()
    bm.from_mesh(mesh)
    bm.transform(mw)
    for _ in range(6):
        long_edges = [e for e in bm.edges
                      if (e.verts[0].co - e.verts[1].co).length > cell]
        if not long_edges:
            break
        bmesh.ops.subdivide_edges(bm, edges=long_edges, cuts=1, use_grid_fill=True)
    grid_cut(bm, 1.0, cell)
    bm.transform(mw.inverted())
    bm.to_mesh(mesh)
    bm.free()


# 格子に刻むメッシュの大きさの上限 (面の数)
GRID_MAX_FACES = 20000


def tangents(n):
    """面に沿った 2 方向。壁なら (水平, 鉛直)、床なら (x, y)"""
    up = Vector((0.0, 0.0, 1.0))
    t1 = up.cross(n)
    if t1.length < 1e-3:
        t1 = Vector((1.0, 0.0, 0.0))
    t1.normalize()
    return t1, n.cross(t1).normalized()


def grid_cut(bm, scale, cell=CELL):
    """広い面を CELL の格子に刻む。辺を割るだけでは足りない面のため。

    窓の口を彫った壁は、口を避けた 1 枚の大きな多角形になる。辺を割っても頂点は縁に
    増えるだけで、面の中には入らない。それを書き出しで三角に割ると壁の端から端へ伸びる
    細長い三角になり、頂点色 (空の見え方) がその上で線形に混ざって、壁を斜めに走る
    明暗の帯に見えた (建物 17 の壁が「下から照らした」ように見えた)。
    面を法線の向きでまとめ、面に沿った 2 方向の平面で CELL ごとに切る。
    """
    # **大きなメッシュには掛けない。** bisect_plane は渡した面が少なくても、印を付け直すのに
    # メッシュ全体を毎回なめる (1 回が要素数に比例)。地面 (十数万面) に何百回も掛けたら
    # 書き出しが 10 分を超えて終わらなかった。大きな物は面も細かく、この帯は出ない
    if len(bm.faces) > GRID_MAX_FACES:
        return
    up = Vector((0.0, 0.0, 1.0))
    groups = {}
    for f in bm.faces:
        # 広さでは選ばない。間引き (export_stage の slim) で n 角形を三角に割った壁は、幅 0.5m ×
        # 長さ 15m の細長い三角になっていて、広さで選ぶと素通りした。広がり (extent) だけで見る
        n = f.normal
        if n.length < 1e-6:
            continue
        # **辺を割って CELL に収まった面は刻まない。** 地面や床は辺を割るだけで格子になる。
        # それまで刻むと 3m の升を 4m 刻みで切って細切れが倍になり、焼く頂点が倍、
        # 書き出しが 10 分を超えた。刻むのは、まだ CELL より広がっている面 (窓を彫った壁) だけ
        t1, t2 = tangents(n)
        cos = [v.co for v in f.verts]
        if all(max(c.dot(t) for c in cos) - min(c.dot(t) for c in cos) < cell * 1.25 / scale for t in (t1, t2)):
            continue
        key = (round(n.x, 2), round(n.y, 2), round(n.z, 2))
        groups.setdefault(key, []).append(f)
    for key, faces in groups.items():
        t1, t2 = tangents(Vector(key).normalized())
        verts = set(v for f in faces for v in f.verts)
        edges = set(e for f in faces for e in f.edges)
        geom = list(verts) + list(edges) + list(faces)
        for t in (t1, t2):
            ts = [v.co.dot(t) for v in verts]
            lo, hi = min(ts), max(ts)
            step = cell / scale
            if step <= 0:
                return
            x = lo + step
            while x < hi - step * 0.25:
                r = bmesh.ops.bisect_plane(bm, geom=geom, plane_co=t * x, plane_no=t, dist=1e-5)
                # 戻りの 2 つは重なる (切り口の辺は両方に入る)。同じ物を 2 度渡すと bisect が拒む
                geom = list(set(r['geom']) | set(r['geom_cut']))
                x += step
    # 切った後に残る 5 角以上の面は耳切りで三角にする。書き出しに割らせると裏返る三角が出た
    ngons = [f for f in bm.faces if len(f.verts) > 4]
    if ngons:
        bmesh.ops.triangulate(bm, faces=ngons, quad_method='BEAUTY', ngon_method='EAR_CLIP')


def blocks_nothing(obj):
    """空の光を遮らない物。BVH に入れない。

    壁の汚れ (vis_decal_) は壁から 2cm 浮かせた板で、壁の頂点から飛ばす光線 (EPS = 2cm で
    浮かせて撃つ) がちょうどその板に当たって全部遮られ、壁の真ん中だけ真っ暗になった
    (建物 31 の壁を斜めに走る帯)。ガラス (glass_) は光を通す (実行時も影を落とさない)。
    """
    name = obj.name
    return name.startswith('vis_decal') or name.startswith('glass_') or '_glass' in name


# BVH の三角 → 持ち主の名前 (切り分け用)
tree_owner = []


def build_tree():
    """全メッシュを 1 つの BVH にまとめる。遮蔽はステージ全体で決まる"""
    verts = []
    faces = []
    tree_owner.clear()
    for obj in meshes():
        if blocks_nothing(obj):
            continue
        matrix = obj.matrix_world
        base = len(verts)
        mesh = obj.data
        verts.extend([matrix @ v.co for v in mesh.vertices])
        for poly in mesh.polygons:
            idx = [base + i for i in poly.vertices]
            # 三角に割る。BVHTree は多角形も受けるが、四角より三角のほうが速い
            for k in range(1, len(idx) - 1):
                faces.append((idx[0], idx[k], idx[k + 1]))
                tree_owner.append(obj.name)
    return BVHTree.FromPolygons(verts, faces, all_triangles=True, epsilon=0.0)


def directions(normal, count):
    """法線の半球にばらまく向き。**上を厚めに見る** (空は上にあるので)"""
    out = []
    golden = math.pi * (3.0 - math.sqrt(5.0))
    for i in range(count):
        # フィボナッチ球の上半分。偏りが少なく、少ない本数でも均される
        z = 1.0 - (i + 0.5) / count
        r = math.sqrt(max(0.0, 1.0 - z * z))
        theta = golden * i
        d = Vector((math.cos(theta) * r, math.sin(theta) * r, z))
        # 法線側へ倒す。裏へ向いた分は法線で反射させて使う
        if d.dot(normal) < 0:
            d = d - 2 * d.dot(normal) * normal
        out.append(d.normalized())
    return out


def flat(mesh, value=1.0):
    """焼かないメッシュにも色の欄を作る。**全部の面が同じ形で無いと困る**

    片方だけ色を持っていると、実行時に材質を分けることになる。中身は
    そのまま (1.0 = 環境光をそのまま受ける)。
    """
    if LAYER in mesh.color_attributes:
        return
    layer = mesh.color_attributes.new(name=LAYER, type=COLOR_TYPE, domain='POINT')
    for entry in layer.data:
        entry.color = (value, value, value, 1.0)


# これより近くで当たった物は「頂点に食い込んでいる物」として無視する (m)
NEAR_SKIP = 0.3
# 裏から当たった面を「その物の中にいる」と見なす距離 (m)。建物の底は地面より 0.6m 下
BACKFACE_SKIP = 1.0
# 食い込み・裏面を飛ばす回数の上限
SKIP_MAX = 6


def sky_reached(tree, origin, d):
    """光線が空に届くか。**頂点のすぐそばの当たりは飛ばす。**

    窓の口の縁の頂点は木の窓枠の中に埋まっていて、光線が 2cm 先で枠に当たり、24 本とも
    遮られて真っ暗になった。その頂点から壁の升目へ暗さが混ざり、建物 31 の壁に斜めの帯が
    走った (窓の角ごとに暗い楔)。壁に貼った汚れの板や、土嚢のように重なった置き物も同じ。
    近すぎる当たりは食い込みと見て、その先から撃ち直す
    """
    # 近い表面 (目の前の壁) を飛ばしたか。飛ばした後にその物の裏面に当たったら、壁を突き抜けた
    skipped_front = False
    for _ in range(SKIP_MAX):
        loc, face_normal, _, dist = tree.ray_cast(origin, d, REACH)
        if loc is None:
            return True
        front = face_normal.dot(d) <= 0
        # **飛ばした表面の物を、裏から抜けたら遮る。** 壁際の床の頂点は壁にぴったり接していて、
        # 斜めの光線が 30cm 以内で壁の表に当たる。近いので飛ばし、続けて壁の裏も「近い裏面」として
        # 飛ばして建物の外へ抜け、空に届いていた — 部屋の隅ほど明るくなった (建物 3 の一番奥の床が
        # 0.45、真ん中は 0.06。2026-10-17 本人「なんでここ明るい、部屋の一番奥だぞ」)。
        # 窓枠に埋まった頂点は最初に裏面に当たるので、ここには来ない
        if skipped_front and not front:
            return False
        # **裏から当たった面は遮らない。** 面の向きと光線が同じ向きなら、その物の中 (地面の下・
        # 窓枠の中) から撃っている。建物の底の頂点は地面より 0.6m 下にあり、上へ飛ばした光線が
        # 地面の裏に当たって全部遮られ、真っ暗な底の頂点が壁の升目へ混ざって足元に楔が出た
        # 遠くの裏面は遮る。片面の板 (屋根) を下から見ると裏面なので、無条件に通すと
        # 部屋の床が屋根を素通りして空を見てしまった (abandonedRoom1 の床だけ真昼の明るさ)
        if dist > NEAR_SKIP and (front or dist > BACKFACE_SKIP):
            return False
        if front:
            skipped_front = True
        origin = loc + d * 0.01
    return False


def sky_from(tree, origin, rays, up):
    """その点から空がどれだけ見えるか (0〜1)。上を向いた光線ほど重い"""
    open_rays = 0.0
    weight = 0.0
    for d in rays:
        w = max(0.0, d.dot(up)) + 0.35
        weight += w
        if sky_reached(tree, origin, d):
            open_rays += w
    return open_rays / weight if weight > 0 else 1.0


def bake(samples=SAMPLES):
    tree = build_tree()
    up = Vector((0.0, 0.0, 1.0))
    total = 0
    for obj in meshes():
        mesh = obj.data
        # **シート (vis_sheet_*) は一様にする。** 皺の細かい面ごとに空の見え方を測ると、面の向きの
        # わずかな違いがそのまま明暗になり、皺ではなくモザイクに見えた (2026-11-04 足場のブルーシート)
        if shared(obj) or 'vis_sheet' in obj.name:
            flat(mesh)
            continue
        if LAYER in mesh.color_attributes:
            mesh.color_attributes.remove(mesh.color_attributes[LAYER])
        # **面の角ごとに焼く** (CORNER)。同じ頂点でも、壁の面の角と窓の口の内側の面の角は別の値を持つ。
        # 頂点ごと (POINT) だった頃は、窓の角の頂点に口の内側の暗さが乗って、そこから壁の細長い
        # 三角に沿って斜めの暗がりが伸びた (2026-10-20 本人「同じ面なのに光り方が違う」、建物 5)
        layer = mesh.color_attributes.new(name=LAYER, type=COLOR_TYPE, domain='CORNER')
        matrix = obj.matrix_world
        normal_matrix = matrix.inverted_safe().transposed().to_3x3()
        # **1 点で測らず、頂点が受け持つ広がりで測って平均する。** 頂点の値は隣の三角の上で線形に
        # 混ざるので、値は「その頂点のまわりの平均」でなければならない。点で測ると、窓の角のように
        # その点だけ暗い所の値が細長い三角に沿って伸び、平らな壁に斜めの楔が出た (建物 5・31 ほか
        # どの建物のどの面にも。2026-10-20 本人「抜本解決しないと部分的になる」)。
        # 光線 1 本ごとに撃つ所を変える: 頂点を含む三角 (同じ向きの面) の中に散らし、頂点からの
        # 近さ (重心座標) で重みを付ける。面の上の点なので壁の外へは出ない (部屋の隅が外の空を見ない)
        def facing(poly):
            n = (normal_matrix @ poly.normal).normalized()
            return n if n.length > 1e-6 else up
        mesh.calc_loop_triangles()
        poly_normal = [facing(poly) for poly in mesh.polygons]
        world_co = [matrix @ v.co for v in mesh.vertices]
        groups = {}
        for tri in mesh.loop_triangles:
            n = poly_normal[tri.polygon_index]
            key_n = (round(n.x, 2), round(n.y, 2), round(n.z, 2))
            a, b, c = (world_co[i] for i in tri.vertices)
            area = (b - a).cross(c - a).length * 0.5
            for k, vi in enumerate(tri.vertices):
                entry = groups.setdefault((vi, key_n), {'n': n, 'tris': []})
                if area > 1e-8:
                    # 頂点を先頭に並べる (重心座標の 1 つ目がその頂点の重み)
                    corners = (a, b, c)[k:] + (a, b, c)[:k]
                    entry['tris'].append((area, corners))
        values = {}
        for (vi, key_n), entry in groups.items():
            world = world_co[vi]
            normal = entry['n']
            # 撃つ所も散らすので、1 点で測っていた頃の倍の本数で均す
            rays = directions(normal, samples * 2)
            tris = entry['tris']
            if not tris:
                sky = sky_from(tree, world + normal * EPS, rays, up)
            else:
                rng = random.Random(vi * 2654435761 + hash(key_n))
                total_area = sum(t[0] for t in tris)
                open_rays = 0.0
                weight = 0.0
                for d in rays:
                    # 面積で三角を選び、その中に一様に点を置く
                    pick = rng.random() * total_area
                    for area, (p0, p1, p2) in tris:
                        pick -= area
                        if pick <= 0:
                            break
                    u, v = rng.random(), rng.random()
                    if u + v > 1.0:
                        u, v = 1.0 - u, 1.0 - v
                    own = 1.0 - u - v
                    point = p0 * own + p1 * u + p2 * v
                    w = (max(0.0, d.dot(up)) + 0.35) * own
                    weight += w
                    if sky_reached(tree, point + normal * EPS, d):
                        open_rays += w
                sky = open_rays / weight if weight > 0 else 1.0
            values[(vi, key_n)] = FLOOR + (1.0 - FLOOR) * sky
            total += 1
        colors = [0.0] * (len(mesh.loops) * 4)
        for poly in mesh.polygons:
            n = poly_normal[poly.index]
            key_n = (round(n.x, 2), round(n.y, 2), round(n.z, 2))
            for li in poly.loop_indices:
                value = values[(mesh.loops[li].vertex_index, key_n)]
                colors[li * 4:li * 4 + 4] = (value, value, value, 1.0)
        # まとめて 1 度で書く
        layer.data.foreach_set('color', colors)
        # 切り分け用: BAKE_PROBE=物の名前 で、その物の真っ暗な頂点が何に遮られているかを出す
        if os.environ.get('BAKE_PROBE') == obj.name:
            dark = sorted({mesh.loops[li].vertex_index for li in range(len(mesh.loops)) if colors[li * 4] <= FLOOR + 0.01})
            print(f'[bake] {obj.name}: 頂点 {len(mesh.vertices)} のうち真っ暗 {len(dark)}', flush=True)
            depsgraph = bpy.context.evaluated_depsgraph_get()
            probe_bm = bmesh.new()
            probe_bm.from_mesh(mesh)
            probe_bm.normal_update()
            probe_bm.verts.ensure_lookup_table()
            print(f'[bake]   面 {len(probe_bm.faces)} 辺 {len(probe_bm.edges)} 頂点 {len(probe_bm.verts)}', flush=True)
            for i in dark[:4]:
                v = probe_bm.verts[i]
                print(f'[bake]   頂点 {i} {tuple(round(c, 2) for c in v.co)} 隣の面 {len(v.link_faces)}: ' + ' '.join(f'{tuple(round(c, 2) for c in f.normal)}x{len(f.verts)}' for f in v.link_faces[:6]), flush=True)
            probe_bm.free()
            # 外壁の頂点 (法線が南向き) を優先して、24 本の光線が何に当たるかを数える
            axis = Vector(tuple(float(x) for x in os.environ.get('BAKE_PROBE_NORMAL', '0,-1,0').split(',')))
            normals = [v.normal.copy() for v in mesh.vertices]
            outer = [i for i in dark if (normal_matrix @ normals[i]).normalized().dot(axis) > 0.9]
            print(f'[bake]   うち法線 {tuple(axis)} 向き {len(outer)}', flush=True)
            for i in (outer or dark)[:6]:
                world = matrix @ mesh.vertices[i].co
                normal = (normal_matrix @ normals[i]).normalized()
                counts = {}
                for d in directions(normal, samples):
                    loc, _, idx, _ = tree.ray_cast(world + normal * EPS, d, REACH)
                    key = '空' if loc is None else f'{tree_owner[idx]}@{round((loc - world).length, 2)}m'
                    counts[key] = counts.get(key, 0) + 1
                print(f'[bake]   {tuple(round(v, 2) for v in world)} n={tuple(round(v, 2) for v in normal)} → {sorted(counts.items(), key=lambda kv: -kv[1])[:5]}', flush=True)
    return total


def run(samples=SAMPLES, save=True):
    """割って焼く。save=False なら .blend に書かない (書き出しの中で使う: export_stage.py -- --bake)"""
    import time
    for obj in meshes():
        if shared(obj):
            continue
        t0 = time.time()
        if os.environ.get('BAKE_TRACE'):
            print(f'[bake] 割る: {obj.name} ({len(obj.data.polygons)} 面)', flush=True)
        subdivide(obj)
        if time.time() - t0 > 2.0:
            print(f'[bake] {obj.name}: 割るのに {time.time() - t0:.0f} 秒 ({len(obj.data.polygons)} 面)', flush=True)
    print(f'[bake] 割った。頂点 {sum(len(o.data.vertices) for o in meshes())} 個')
    count = bake(samples)
    print(f'[bake] 焼いた。{count} 頂点 / 試行 {samples} 本')
    if save:
        bpy.ops.wm.save_mainfile()
        print('[bake] 保存した。次: export_stage.py で書き出す')


if __name__ == '__main__':
    run(SAMPLES, save=True)
