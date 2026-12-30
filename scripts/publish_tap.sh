#!/usr/bin/env bash
# Both manifests must refer to the same verified, public release.
set -euo pipefail
tag=${1:?Supply a stable tag}
python3 scripts/verify_release.py dist "$tag"
tap=darkprince558/homebrew-tap
head=$(gh api "repos/$tap/commits/main" --jq .sha)
curl -fsSL --proto '=https' --proto-redir '=https' "https://github.com/darkprince558/JEND/releases/download/$tag/checksums.txt" | cmp - dist/checksums.txt
# A single compare-and-swap commit avoids a half-updated tap or a forced push.
jq -n --arg head "$head" --arg tag "$tag" --arg repo "$tap" \
  --rawfile brew dist/homebrew/jend.rb --rawfile scoop dist/scoop/jend.json \
  '{query:"mutation($input:CreateCommitOnBranchInput!){createCommitOnBranch(input:$input){commit{url}}}",
    variables:{input:{branch:{repositoryNameWithOwner:$repo,branchName:"main"},expectedHeadOid:$head,
      message:{headline:("Publish JEND " + $tag + " for Homebrew and Scoop")},
      fileChanges:{additions:[{path:"jend.rb",contents:($brew|@base64)},{path:"jend.json",contents:($scoop|@base64)}]}}}}' |
  gh api graphql --input - --jq .data.createCommitOnBranch.commit.url
