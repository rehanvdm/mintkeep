#!/bin/sh
# The parts of the sandbox that need Linux: the kernel, the security rule and the disk images. build.ts runs it as root in
# a debian:trixie container, with this folder on /src, the downloads on /dl and the output on /out.
set -eu
export DEBIAN_FRONTEND=noninteractive
KERNEL=$1
apt-get update -q >/dev/null
apt-get install -yq --no-install-recommends git ca-certificates squashfs-tools cryptsetup-bin apparmor xz-utils >/dev/null

# The kernel takes a few minutes, so it is made again only for a new version or a new config.
want="$KERNEL $(sha256sum </src/kernel/config)"
if [ "$(cat /out/kernel.from 2>/dev/null)" != "$want" ]; then
  apt-get install -yq --no-install-recommends gcc libc6-dev make flex bison bc perl python3 >/dev/null
  mkdir -p /k && tar -xJf "/dl/linux-$KERNEL.tar.xz" -C /k --strip-components=1 --exclude='*/tools/testing/selftests'
  cd /k
  export KBUILD_BUILD_TIMESTAMP=@0 KBUILD_BUILD_USER=mintkeep KBUILD_BUILD_HOST=mintkeep
  make -s allnoconfig
  ./scripts/kconfig/merge_config.sh -m .config /src/kernel/config >/dev/null 2>&1
  make -s olddefconfig
  while read -r l; do
    case $l in
      CONFIG_*=n) if grep -q "^${l%=n}=" .config; then echo "still on: $l"; exit 1; fi ;;
      CONFIG_*) if ! grep -qxF "$l" .config; then echo "missing: $l"; exit 1; fi ;;
    esac
  done </src/kernel/config
  make -s -j"$(nproc)" Image
  cp arch/arm64/boot/Image /out/kernel
  echo "$want" >/out/kernel.from
fi

apparmor_parser -SKQ -M /etc/apparmor.d/abi/4.0 /src/tool.aa >/out/tool.aabin

# One image per folder, with the hash tree of dm-verity behind the data. The .verity file has "blocks:root hash:salt".
image() {
  rm -f "/out/$1.sqfs"
  mksquashfs "$2" "/out/$1.sqfs" -quiet -no-progress -comp zstd -Xcompression-level 19 -b 128K -all-root -all-time 0 -mkfs-time 0 -no-xattrs >/dev/null
  size=$(stat -c %s "/out/$1.sqfs")
  blocks=$(((size + 4095) / 4096))
  truncate -s $((blocks * 4096)) "/out/$1.sqfs"
  salt=$(printf %s "$1" | sha256sum | cut -c1-64)
  hash=$(veritysetup format --no-superblock --salt="$salt" --data-blocks="$blocks" --hash-offset=$((blocks * 4096)) "/out/$1.sqfs" "/out/$1.sqfs" | sed -n 's/^Root hash:[[:space:]]*//p')
  printf '%s:%s:%s' "$blocks" "$hash" "$salt" >"/out/$1.verity"
}

# The base has only git's https helper, what it needs, and the folders that the guest mounts on. No shell.
R=/base
mkdir -p $R/usr/lib/git-core $R/usr/bin $R/usr/sbin $R/usr/local/bin $R/etc/ssl/certs $R/opt/tools $R/home $R/root $R/var/tmp
for d in dev proc sys tmp run mnt homes stubs mk Users Volumes private Applications Library nix; do mkdir -p "$R/$d"; done
for l in bin sbin lib; do ln -s "usr/$l" "$R/$l"; done
cp /usr/lib/git-core/git /usr/lib/git-core/git-remote-http $R/usr/lib/git-core/
ln -s git-remote-http $R/usr/lib/git-core/git-remote-https
for c in index-pack unpack-objects pack-objects rev-list send-pack fetch-pack; do ln -s git $R/usr/lib/git-core/git-$c; done
for f in $(ldd /usr/lib/git-core/git /usr/lib/git-core/git-remote-http | grep -o '/[^ :]*\.so[^ :]*' | sort -u); do
  mkdir -p "$R/usr$(dirname "${f#/usr}")"
  cp -L "$f" "$R/usr${f#/usr}"
done
cp /etc/ssl/certs/ca-certificates.crt $R/etc/ssl/certs/
printf 'hosts: files dns\n' >$R/etc/nsswitch.conf
printf 'root:x:0:0:root:/root:/none\n' >$R/etc/passwd
printf 'root:x:0:\n' >$R/etc/group
touch $R/etc/hosts $R/etc/resolv.conf
mkdir -p $R/licenses/git && cp /usr/share/doc/git/copyright $R/licenses/git/
image base $R

# Each CLI has its own image, so a new version is a small download.
for t in /dl/tools/*; do image "$(basename "$t")" "$t"; done
cp /etc/ssl/certs/ca-certificates.crt /out/ca-certificates.crt
ls -la /out
