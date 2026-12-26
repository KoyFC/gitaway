#!/usr/bin/env bash
# Downloads libts3ds (Tailscale for the 3DS), applies the changes in gitaway.patch
# and builds it in deps/libts3ds. It needs Mbed TLS in deps/3ds.
set -euo pipefail

# Git checks that the content is the one of these commits
COMMIT=017d45b9efba36ec494b4e048e9c319fdf1a373f
LWIP_COMMIT=6ca936f6b588cee702c638eee75c2436e6cf75de

here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/.." && pwd)"
target="$root/deps/libts3ds"

download() {
	git init --quiet "$1"
	git -C "$1" fetch --quiet --depth 1 "$2" "$3"
	git -C "$1" -c advice.detachedHead=false checkout --quiet "$3"
}

rm -rf "$target"
mkdir -p "$target"
download "$target/source" https://github.com/cadl/libts3ds.git "$COMMIT"
rmdir "$target/source/third_party/lwip"
download "$target/source/third_party/lwip" https://github.com/lwip-tcpip/lwip.git "$LWIP_COMMIT"
git -C "$target/source" apply --whitespace=nowarn "$here/gitaway.patch"

mbedtls="-isystem $root/deps/3ds/include"
mbedtls+=" -DMBEDTLS_CONFIG_FILE='\"$root/mbedtls/mbedtls_config.h\"'"
mbedtls+=" -DTF_PSA_CRYPTO_CONFIG_FILE='\"$root/mbedtls/crypto_config.h\"'"
make -C "$target/source" -f Makefile.3ds --jobs="$(nproc)" MBEDTLS_FLAGS="$mbedtls" >"$target/build.log"

mkdir "$target/include" "$target/lib"
cp "$target/source/include/ts3ds.h" "$target/include/"
cp "$target/source/build/3ds/libts3ds.a" "$target/lib/"
echo "$COMMIT" >"$target/version"
