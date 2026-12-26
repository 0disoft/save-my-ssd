#!/usr/bin/env bash
set -euo pipefail
tag=$1
[[ $tag =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]]
name="save-my-ssd-${tag#v}"
umask 077
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
printf '%s' "${DESKTOP_ED25519_KEY:?}" | base64 -d > "$work/key.der"
unset DESKTOP_ED25519_KEY
pub=$(openssl pkey -inform DER -in "$work/key.der" -pubout -outform DER | tail -c 32 | base64 -w0)
grep -Fqx "const updateKey = \"$pub\"" selfupdate.go || { echo "Unexpected desktop signing key" >&2; exit 1; }
cd "$2"
{
  echo "# Save My SSD $tag"
  sha256sum SaveMySSD-Setup.exe save-my-ssd-linux-amd64 "$name-chrome.zip" "$name-firefox.xpi"
} > SHA256SUMS
sig=$(openssl pkeyutl -sign -rawin -keyform DER -inkey "$work/key.der" -in SHA256SUMS | base64 -w0)
printf '# Ed25519 %s\n' "$sig" >> SHA256SUMS
sha256sum --check SHA256SUMS
if [[ -f "$name-compatibility.json" ]]; then
  {
    echo "# Save My SSD DSH $tag"
    sha256sum "0disoft-dsh-save-my-ssd-${tag#v}.tgz" "$name-compatibility.json"
  } > DSH-SHA256SUMS
  sig=$(openssl pkeyutl -sign -rawin -keyform DER -inkey "$work/key.der" -in DSH-SHA256SUMS | base64 -w0)
  printf '# Ed25519 %s\n' "$sig" >> DSH-SHA256SUMS
  sha256sum --check DSH-SHA256SUMS
fi
