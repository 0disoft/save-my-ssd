#!/usr/bin/env bash
set -euo pipefail
# Only the public repository has a remote in this scratch directory.
repo=0disoft/save-my-ssd-releases
tag=$(gh release view -R 0disoft/save-my-ssd --json tagName --jq .tagName)
[[ $tag =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]]
name="save-my-ssd-${tag#v}"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
if gh api "repos/$repo/git/ref/tags/$tag" --silent 2>/dev/null; then
  echo "Already exported $tag"
  exit 0
fi
files=$(gh release view "$tag" -R 0disoft/save-my-ssd --json assets --jq '.assets[].name')
if ! grep -Fxq "$name-firefox.xpi" <<<"$files"; then
  echo "Waiting for signed XPI"
  exit 0
fi
export RELEASE_TAG="$tag" VERIFY_ONLY=true
python3 .github/firefox/sign.py
git clone --depth 1 "https://github.com/$repo.git" "$work/public"
out="$work/public/dist"
rm -rf "$out"
mkdir "$out"
gh release download "$tag" -R 0disoft/save-my-ssd -D "$out" -p "$name-chrome.zip" -p "$name-firefox.xpi"
for file in "$name-chrome.zip" "$name-firefox.xpi"; do
  digest=$(gh release view "$tag" -R 0disoft/save-my-ssd --json assets --jq ".assets[]|select(.name==\"$file\")|.digest")
  echo "${digest#sha256:}  $out/$file" | sha256sum -c
  if unzip -Z1 "$out/$file" | grep -Ei '\.(map|tsx?|go|py|pem|key)$'; then exit 1; fi
done
plugin="0disoft-dsh-save-my-ssd-${tag#v}.tgz"
report="$name-dsh.json"
if grep -Fxq "$report" <<<"$files" || grep -Fxq "$plugin" <<<"$files"; then
  mkdir "$work/dsh"
  for file in "$plugin" "$report" "$name-firefox.zip"; do
    gh release download "$tag" -R 0disoft/save-my-ssd -D "$work/dsh" -p "$file"
    digest=$(gh release view "$tag" -R 0disoft/save-my-ssd --json assets --jq ".assets[]|select(.name==\"$file\")|.digest")
    echo "${digest#sha256:}  $work/dsh/$file" | sha256sum -c
  done
  env -i PATH="$PATH" HOME="$work" python3 -B .github/firefox/dsh.py "$tag" "$work/dsh" "$out"
fi
(
  cd tools/desktop
  export CGO_ENABLED=0 GOARCH=amd64
  go test ./...
  GOOS=windows go build -trimpath -buildvcs=false -ldflags="-s -w -X main.buildTag=$tag" -o "$out/SaveMySSD-Setup.exe" .
  GOOS=linux go build -trimpath -buildvcs=false -ldflags="-s -w -X main.buildTag=$tag" -o "$out/save-my-ssd-linux-amd64" .
  bash sign-checksums.sh "$tag" "$out"
)
cd "$out"
git add -A -- .
git -c user.name='Save My SSD' -c user.email='noreply@github.com' commit -m "Publish $tag"
git tag "$tag"
umask 077
printf '%s\n' "$DIST_DEPLOY_KEY" | tr -d '\r' > "$work/key"
gh api meta --jq '.ssh_keys[] | "github.com "+.' > "$work/hosts"
export GIT_SSH_COMMAND="ssh -i $work/key -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile=$work/hosts"
git push --atomic "git@github.com:$repo.git" HEAD:main "refs/tags/$tag"
