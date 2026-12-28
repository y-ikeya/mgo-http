# 配置と運用の手順。
#
# 手で打つと、鍵の場所や再起動の順番を毎回思い出すことになる。
# ここに書いておけば、次に触るのが 3 ヶ月後でも同じことができる。
#
#   make            使える操作の一覧
#   make deploy     クライアントとサーバーを両方入れ替える

# --- 置き場 ---------------------------------------------------------------
# monorepo。対戦は apps/mgo、素材 (モデル・舞台・音) は packages/assets、Blender と書き出しの道具は tools。
# アプリの手順 (vite・サーバー・試験) は apps/mgo の中で回す — 試験は素材を apps/mgo からの道で読む
APP := apps/mgo
# ミニゲーム。mgo とは別に確かめる (試験を混ぜない)
ALACARTE := apps/alacarte

# --- 配置先 ---------------------------------------------------------------
# クライアントは Cloudflare Pages、サーバーは Lightsail (東京)。
# 分けているのは、静的配信は通信量が無料で、対戦は常駐が要るため。
SERVER_HOST := 43.206.62.163
SERVER_USER := ubuntu
SERVER_KEY  := ~/.ssh/mgoh-key.pem
SERVER_DIR  := /home/ubuntu/mgohttp
PAGES_PROJECT := mgohttp

SSH := ssh -i $(SERVER_KEY) $(SERVER_USER)@$(SERVER_HOST)

.PHONY: help dev dev-alacarte check-alacarte serve serve-alt build test check docs deploy deploy-web deploy-server setup-server push-env logs status health ssh restart

help:
	@echo '手元で動かす'
	@echo '  make check          型と試験と組み立てと武器の表。CI もこれを呼ぶ'
	@echo '  make check-alacarte alacarte (ミニゲーム) だけの型と試験と組み立て。mgo は回さない'
	@echo '  make dev-alacarte   alacarte の画面 (5175/alacarte/)'
	@echo '  make docs           武器の表を書き出し直す (docs/weapons.md)'
	@echo '  make test           試験だけ (50 秒ほどかかる)'
	@echo '  make dev            画面 (vite)。サーバーは同じホストの 8787 を見る'
	@echo '  make up             画面とサーバーを一緒に。Ctrl+C で両方止まる'
	@echo '  make serve          対戦サーバー (8787)。保存すると勝手に読み直す'
	@echo '  make serve-alt      もう 1 台 (6001)。画面は ?server=localhost:6001'
	@echo ''
	@echo '配置する'
	@echo '  make deploy         クライアントとサーバーを両方'
	@echo '  make deploy-web     クライアントだけ (Cloudflare Pages)'
	@echo '  make deploy-server  サーバーだけ (Lightsail)'
	@echo ''
	@echo '箱を仕立てる (作り直したときだけ)'
	@echo '  make push-env       手元の .env を箱へ送る'
	@echo '  make setup-server   systemd と Caddy の設定を配って有効化'
	@echo ''
	@echo '様子を見る'
	@echo '  make status         本番が生きているか'
	@echo '  make health         本番の部屋の詳しい様子 (箱の上で直に聞く。外の /health は数だけ)'
	@echo '  make logs           サーバーのログ (末尾 50 行)'
	@echo '  make ssh            サーバーに入る'
	@echo '  make restart        サーバーを再起動'

# --- 手元 -----------------------------------------------------------------

dev:
	cd $(APP) && bun run dev

# 画面とサーバーを一緒に。**Ctrl+C で両方止まる** — 同じ殻の中で立てて、
# 抜けるときに殻ごと落とす (trap で kill 0)。片方だけ残すと次に port が塞がる
up:
	@cd $(APP) && trap 'kill 0' INT TERM EXIT; bun run server & bun run dev

# --watch 付き。apps/mgo/server/index.ts を保存すると読み直す
serve:
	cd $(APP) && bun run server

# 2 台目。**繋ぎ合わせを試すとき**に、1 台目を止めずに立てる。
#
# 画面の行き先は `?server=localhost:6001` で上書きする。
#
# **6000 番は使わない。** Chrome が X11 のポートとして ERR_UNSAFE_PORT で
# 塞いでいて、**サーバーは起動するのに繋がらない**。6665-6669 (IRC) も同じ。
# 番号を変えたいときは PORT=6500 make serve-alt
serve-alt:
	cd $(APP) && bun run server:alt

build:
	cd $(APP) && bun run build

# 型と組み立てが通るか。配置の前に必ず通す。
#
# **画面とサーバーを両方見る。** サーバーは長らく検査の外に居て、
# Player の宣言から 11 個のフィールドが抜けたまま動いていた
# (bun は型を剥がすだけなので気づけない)。厳しさは tsconfig.base.json に
# 1 つ置いて、両方がそれを継いでいる。
check: docs
	bunx tsc --noEmit -p $(APP)/tsconfig.app.json
	bunx tsc --noEmit -p $(APP)/tsconfig.server.json
	bunx tsc --noEmit -p $(APP)/tsconfig.test.json
	cd $(APP) && bun test
	cd $(APP) && bun run build

# alacarte だけ。**mgo の試験は回さない** — 触っていない側の 5 分を待たない
check-alacarte:
	cd $(ALACARTE) && bunx tsc --noEmit -p tsconfig.json
	cd $(ALACARTE) && bun test
	cd $(ALACARTE) && bunx vite build

dev-alacarte:
	cd $(ALACARTE) && bun run dev

# 武器の表を書き出し直す。
#
# **古いことに気づけないのが怖い。** 表を見ても、それが古いかどうかは分からない。
# だから check で毎回書き直して、差が出たら止める。数字を変えたら表も一緒に
# コミットする、という形になる。
#
# 見るのは git の状態ではなく**中身が変わったかどうか**。git で見ると、まだ
# コミットしていないだけの表でも止まる — 「いじる → check → コミット」の順で
# 作業できなくなる。
docs:
	@prev=$$(mktemp); cp docs/weapons.md $$prev 2>/dev/null || true; \
	bun tools/weapon_table.ts; \
	if cmp -s $$prev docs/weapons.md; then rm -f $$prev; else \
		rm -f $$prev; \
		echo ''; \
		echo '武器の表が古かったので書き直した。docs/weapons.md も一緒にコミットする'; \
		echo ''; \
		exit 1; \
	fi

# 試験だけ。check の一部でもあるので、普段は check を叩けばよい。
#
# 単体 (apps/mgo/src の *.test.ts) は一瞬。統合 (apps/mgo/test/) は 1 本ごとにサーバーを
# 立てて実時間を待つので 50 秒ほどかかる。
test:
	cd $(APP) && bun test

# --- 配置 -----------------------------------------------------------------

deploy: deploy-server deploy-web

# 接続先 (wss://mgohttp.pepaga.me) は .env.production からビルド時に焼かれる。
# 手元の開発には効かないので、開発中に本番へ繋がる事故は起きない。
#
# **試験は回さない。** 配るのは origin/main で、そこは CI が通している。ここでもう一度
# 回すと同じ試験を手元で待つだけ (数分)。手元で確かめたければ make check
deploy-web: build
	bunx wrangler pages deploy $(APP)/dist --project-name $(PAGES_PROJECT) --branch main --commit-dirty=true

# **origin から取り直す。** 手元の作業中のものを送らない —
# 送ると、動いているサーバーの中身がどのコミットか分からなくなる。
#
# .env は送らない。秘密なのでリポジトリに無く、最初の 1 回だけ手で置いてある (箱では根元の .env)。
deploy-server:
	$(SSH) 'cd $(SERVER_DIR) && git fetch -q origin && git reset -q --hard origin/main && ~/.bun/bin/bun install --frozen-lockfile'
	$(SSH) 'sudo systemctl restart mgohttp'
	@sleep 2
	@$(MAKE) --no-print-directory status

# --- 箱を仕立てる ---------------------------------------------------------
# 普段は使わない。インスタンスを作り直したときだけ。
#
# **ここに無いものは箱の上にしか無い。** 手で置いたまま記録が無いと、
# 作り直すときに思い出しながら書くことになる (実際そうなっていた)。
# 手順の詳細は deploy/README.md。

# 鍵を送る。**repo には入れない** (.gitignore)。何が要るかは .env.example。
#
# 送る前に中身を見せる。取り違えた .env を本番へ送るのがいちばん怖い。
# 手元では apps/mgo/.env、箱では根元の .env (service が根元で立てる)
push-env:
	@test -f $(APP)/.env || { echo '$(APP)/.env が無い。$(APP)/.env.example を写して埋める'; exit 1; }
	@echo '--- 送る中身 (値は伏せる) ---'
	@sed -E 's/=.*/=<値>/' $(APP)/.env
	@printf '送るか [y/N] '; read yes; test "$$yes" = y
	scp -i $(SERVER_KEY) $(APP)/.env $(SERVER_USER)@$(SERVER_HOST):$(SERVER_DIR)/.env
	$(SSH) 'chmod 600 $(SERVER_DIR)/.env'

# systemd と Caddy の設定を配る。中身は deploy/ にある (秘密は入っていない)
setup-server:
	scp -i $(SERVER_KEY) deploy/mgohttp.service $(SERVER_USER)@$(SERVER_HOST):/tmp/
	scp -i $(SERVER_KEY) deploy/Caddyfile $(SERVER_USER)@$(SERVER_HOST):/tmp/
	$(SSH) 'sudo install -m 644 /tmp/mgohttp.service /etc/systemd/system/mgohttp.service'
	$(SSH) 'sudo install -m 644 /tmp/Caddyfile /etc/caddy/Caddyfile'
	$(SSH) 'sudo systemctl daemon-reload && sudo systemctl enable --now mgohttp'
	$(SSH) 'sudo systemctl reload caddy || sudo systemctl restart caddy'
	@sleep 2
	@$(MAKE) --no-print-directory status

# --- 様子を見る -----------------------------------------------------------

status:
	@printf 'サーバー   '; curl -s -m 10 -o /dev/null -w '%{http_code}\n' https://mgohttp-server.pepaga.me/v1/health
	@printf 'クライアント '; curl -s -m 10 -o /dev/null -w '%{http_code}\n' https://mgohttp.pepaga.me/
	@printf '常駐       '; $(SSH) 'systemctl is-active mgohttp'
	@printf 'コミット   '; $(SSH) 'cd $(SERVER_DIR) && git log --oneline -1'

# 部屋の中の詳しい様子 (名前・位置・誰が誰を見ているか)。**外の /health は数だけ** —
# 詳しい行は Caddy を通らない手元からだけ返すので、箱の上で直に聞く (apps/mgo/server/index.ts の healthDetailAllowed)
health:
	$(SSH) 'curl -s -m 10 http://localhost:8787/health'

logs:
	$(SSH) 'sudo journalctl -u mgohttp -n 50 --no-pager'

ssh:
	$(SSH)

restart:
	$(SSH) 'sudo systemctl restart mgohttp'
	@sleep 2
	@$(MAKE) --no-print-directory status

# 銃の持ち方を weapon_poses.blend から書き出す (Blender が要るので check には入れない)。
# holds-check は書かずに、書き出した値が .blend と食い違っていれば止める
holds:
	bash tools/holds/export_holds.sh
holds-check:
	bash tools/holds/export_holds.sh --check
