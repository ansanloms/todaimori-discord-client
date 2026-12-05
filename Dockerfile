# syntax=docker/dockerfile:1

# Node の版。正本は .node-version で、既定値は置かない (渡し忘れると build が失敗する)。
# CI は docker.yml が .node-version を読んで build-arg で渡す。
# 手元で build するときは `docker build --build-arg NODE_VERSION="$(cat .node-version)" .` とする。
ARG NODE_VERSION
FROM docker.io/node:${NODE_VERSION}-trixie-slim

# tzdata: 実行時に渡す TZ (環境変数) を解決するため。
# tini: PID 1 として孤児 process を回収するため (ENTRYPOINT)。
# apt のパッケージの版は固定しない (hadolint DL3008)。Debian のミラーは古い版を消すので、版を固定すると
# build が壊れる。base image の trixie の範囲で上がることを許す。
# hadolint ignore=DL3008
RUN <<EOF
	set -e
	apt-get update
	apt-get install -y --no-install-recommends tzdata tini
	apt-get clean
	rm -rf /var/lib/apt/lists/*
EOF

# ベースイメージの node ユーザを todaimori に改名する。アプリと関係のない node という名前を、
# コンテナの中 (/etc/passwd とホームディレクトリ) に出さないため。
# uid・gid は 1000 のまま保つ。設定ディレクトリ /config は server も書き換えるので、uid を server のコンテナと揃える。
RUN <<EOF
	set -e
	groupmod --new-name todaimori node
	usermod --login todaimori --home /home/todaimori --move-home node
EOF

WORKDIR /app

# 依存の層を cache に乗せるため、manifest を先に置いて npm ci を実行し、src は後で置く。
# /app 配下は root の所有のままにし、実行する uid 1000 からは書き換えられないようにする。
COPY package.json package-lock.json .npmrc ./

# 実行時依存は dependencies にある。server の型 (git+ssh) は dev 依存なので取得しない。
# npm の cache は層に残さない。
RUN <<EOF
	set -e
	npm ci --omit=dev
	npm cache clean --force
EOF

COPY src ./src

# 設定ディレクトリ /config は実行時に mount する。
# TODAIMORI_SERVER_URL の既定は 127.0.0.1 で、コンテナ内では自分自身を指す。
# server を指す URL を実行時に渡す。
ENV NODE_ENV=production TODAIMORI_CONFIG_DIR=/config

# todaimori ユーザ (uid・gid 1000)。hadolint DL3066 のため数値で指定する。
USER 1000:1000

ENTRYPOINT ["tini", "--"]
CMD ["node", "src/main.ts"]
