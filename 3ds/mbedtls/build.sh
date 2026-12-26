#!/usr/bin/env bash
# Downloads and builds Mbed TLS in deps/, for the 3DS ("3ds") or for the tests ("pc").
# The package of devkitPro is 2.28, which no longer gets security fixes.
set -euo pipefail

VERSION=4.1.2
SHA256=392215e5e4846df04e2f4c4516079303bd73edde837d8f3e68fb4d4d7ddf0126
URL="https://github.com/Mbed-TLS/mbedtls/releases/download/mbedtls-$VERSION/mbedtls-$VERSION.tar.bz2"

target="${1:-}"
case "$target" in
3ds) toolchain=(-DCMAKE_TOOLCHAIN_FILE="$DEVKITPRO/cmake/3DS.cmake") ;;
pc)
	toolchain=()
	# The rules of devkitPro export the ones for the console
	unset CC CXX AR AS
	;;
*)
	echo "Usage: $0 3ds|pc" >&2
	exit 1
	;;
esac

here="$(cd "$(dirname "$0")" && pwd)"
deps="$here/../deps"
mkdir -p "$deps"
deps="$(cd "$deps" && pwd)"
archive="$deps/mbedtls-$VERSION.tar.bz2"
source="$deps/mbedtls-$VERSION"

# Only one at a time, because both targets share the source
exec 9>"$deps/lock"
flock 9

if ! echo "$SHA256  $archive" | sha256sum --check --status 2>/dev/null; then
	curl --fail --location --silent --show-error --output "$archive" "$URL"
	echo "$SHA256  $archive" | sha256sum --check --quiet
	rm -rf "$source"
fi
if [ ! -d "$source" ]; then
	rm -rf "$source.tmp"
	mkdir "$source.tmp"
	tar --extract --file "$archive" --directory "$source.tmp" --strip-components 1
	mv "$source.tmp" "$source"
fi

rm -rf "$deps/$target"
cmake -S "$source" -B "$deps/$target/build" "${toolchain[@]}" \
	-DCMAKE_BUILD_TYPE=Release -Wno-deprecated \
	-DCMAKE_INSTALL_PREFIX="$deps/$target" \
	-DCMAKE_INSTALL_LIBDIR=lib \
	-DMBEDTLS_CONFIG_FILE="$here/mbedtls_config.h" \
	-DTF_PSA_CRYPTO_CONFIG_FILE="$here/crypto_config.h" \
	-DENABLE_PROGRAMS=OFF -DENABLE_TESTING=OFF >"$deps/$target.log"
cmake --build "$deps/$target/build" --parallel "$(nproc)" >>"$deps/$target.log"
cmake --install "$deps/$target/build" >>"$deps/$target.log"
echo "$VERSION" >"$deps/$target/version"
