#!/usr/bin/env bash
# 把可执行文件打成 Linux 安装包：deb / rpm / apk / archlinux
#
# 用法：
#   tools/package-linux.sh                      # 用 native/target/release/yumi
#   tools/package-linux.sh path/to/yumi         # 指定可执行文件
#   NFPM=/usr/local/bin/nfpm tools/package-linux.sh
#
# 依赖：nfpm（https://nfpm.goreleaser.com）
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
VERSION="$(tr -d '[:space:]' < "${ROOT}/VERSION")"
BIN="${1:-${ROOT}/native/target/release/yumi}"
NFPM="${NFPM:-nfpm}"

if [ ! -f "${BIN}" ]; then
  echo "找不到可执行文件：${BIN}" >&2
  echo "先运行 npm run native，或把已构建好的 yumi 路径作为第一个参数传入。" >&2
  exit 1
fi

WORK="${ROOT}/native/target/packaging"
OUT="${ROOT}/native/target/packages"
mkdir -p "${WORK}" "${OUT}"
cp "${BIN}" "${WORK}/yumi"
chmod 0755 "${WORK}/yumi"

cd "${ROOT}"
for fmt in deb rpm apk archlinux; do
  VERSION="${VERSION}" "${NFPM}" package \
    -f "${ROOT}/native/packaging/nfpm.yaml" \
    -p "${fmt}" \
    -t "${OUT}"
done

echo
echo "已生成（版本 ${VERSION}）："
ls -lh "${OUT}" | tail -n +2 | awk '{print "  " $9 "  " $5}'
