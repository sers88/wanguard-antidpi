#!/bin/sh
# scripts/arch-guard.sh - per-arch package guard (issue #143). HOST-side
# (CI ubuntu runner; locally in any Linux container with coreutils od).
#
# Usage: arch-guard.sh <apk.static> <version>
#
# For every arch of apk/arch.map, checks the built core package
#   out/wanguard-antidpi-<ver>.apk                 (x86_64)
#   out/multiarch/<arch>/wanguard-antidpi-<ver>.apk (every other arch)
# and fails loudly when the package would lie about its content:
#   1. the info arch tag equals the arch name;
#   2. the sha256 of usr/bin/nfqws2 recorded IN the package (adbdump file
#      hash) equals the pin of the arch's upstream binaries/ directory
#      (scripts/upstream-nfqws2.sha256);
#   3. the ELF family of the pinned binary (EI_CLASS, EI_DATA, e_machine)
#      matches the arch prefix - catches a wrong arch.map row.
# Plus the LuCI package: exactly one, arch noarch.
set -eu
cd "$(dirname "$0")/.."

APK="${1:?usage: arch-guard.sh <apk.static> <version>}"
VER="${2:?missing version}"
PINS=scripts/upstream-nfqws2.sha256
fail=0
bad() { echo "ARCH-GUARD-FAIL: $*" >&2; fail=1; }

# expected "<class> <data> <machine>" per arch prefix (ELF: class 1=32 2=64,
# data 1=LSB 2=MSB, e_machine in the file's own byte order)
elf_want() {
	case "$1" in
		x86_64) echo "2 1 62" ;;
		aarch64_*) echo "2 1 183" ;;
		arm_*) echo "1 1 40" ;;
		i386_*) echo "1 1 3" ;;
		mipsel_*) echo "1 1 8" ;;
		mips64_*) echo "2 2 8" ;;
		mips_*) echo "1 2 8" ;;
		powerpc_*) echo "1 2 20" ;;
		riscv64_*) echo "2 1 243" ;;
		*) echo "" ;;
	esac
}

elf_have() { # elf_have <file> -> "<class> <data> <machine>"
	set -- $(od -An -tu1 -j4 -N2 "$1") $(od -An -tu1 -j18 -N2 "$1")
	cls=$1; dat=$2
	if [ "$dat" = 1 ]; then m=$(( $3 + 256 * $4 )); else m=$(( $3 * 256 + $4 )); fi
	echo "$cls $dat $m"
}

magic_ok() { [ "$(od -An -c -N4 "$1" | tr -d ' ')" = '177ELF' ]; }

n=0
grep -v '^[[:space:]]*#' apk/arch.map | awk 'NF == 2 { print $1, $2 }' > "${TMPDIR:-/tmp}/arch-guard.map"
while read -r arch dir; do
	n=$((n + 1))
	if [ "$arch" = x86_64 ]; then p="out/wanguard-antidpi-$VER.apk"; else p="out/multiarch/$arch/wanguard-antidpi-$VER.apk"; fi
	[ -f "$p" ] || { bad "$arch: package missing ($p)"; continue; }
	dump=$("$APK" adbdump "$p")
	tag=$(printf '%s\n' "$dump" | awk '/^info:/ { i = 1 } i && /^  arch:/ { print $2; exit }')
	[ "$tag" = "$arch" ] || bad "$arch: info arch tag is '$tag'"
	have=$(printf '%s\n' "$dump" | awk '/- name: nfqws2$/ { f = 1 } f && /hash:/ { print $2; exit }')
	pin=$(awk -v p="binaries/$dir/nfqws2" '$2 == p { print $1 }' "$PINS")
	[ -n "$pin" ] || { bad "$arch: no pin for binaries/$dir/nfqws2"; continue; }
	[ "$have" = "$pin" ] || bad "$arch: packaged nfqws2 sha256 $have != pin $pin ($dir)"
	src="out/upstream/bin/$dir/nfqws2"
	[ -f "$src" ] || { bad "$arch: $src missing (run scripts/fetch-upstream.sh)"; continue; }
	[ "$(sha256sum "$src" | cut -d' ' -f1)" = "$pin" ] || bad "$arch: $src does not match its pin"
	if magic_ok "$src"; then
		want=$(elf_want "$arch"); got=$(elf_have "$src")
		[ -n "$want" ] || bad "$arch: no ELF expectation for this arch prefix"
		[ "$want" = "$got" ] || bad "$arch: ELF family '$got' (class data machine) != expected '$want' ($dir)"
	else
		bad "$arch: $src is not an ELF file"
	fi
	echo "arch-guard: $arch <- $dir ok"
done < "${TMPDIR:-/tmp}/arch-guard.map"
rm -f "${TMPDIR:-/tmp}/arch-guard.map"

luci=$(find out -name "luci-app-wanguard-antidpi-$VER.apk" | wc -l)
[ "$luci" -eq 1 ] || bad "expected exactly one LuCI package, found $luci"
lt=$("$APK" adbdump "out/luci-app-wanguard-antidpi-$VER.apk" | awk '/^info:/ { i = 1 } i && /^  arch:/ { print $2; exit }')
[ "$lt" = noarch ] || bad "LuCI package arch is '$lt', expected noarch"

[ "$fail" -eq 0 ] || { echo "ARCH-GUARD: FAILED" >&2; exit 1; }
echo "ARCH-GUARD-OK ($n arch packages + noarch LuCI)"
