#!/usr/bin/env bash
# Refuses to publish a release whose commit is not on main or whose CI run on main did not succeed
# (Milestone 12e; .github/workflows/images.yml). Needs a full clone, GITHUB_REPOSITORY and a token
# for `gh` with `actions: read`.
#
#   scripts/check-release-commit.sh <commit>
set -Eeuo pipefail

commit=${1:?Usage: scripts/check-release-commit.sh <commit>}

git merge-base --is-ancestor "$commit" origin/main ||
  { echo "The tagged commit is not on main. Tag the merge commit instead." >&2; exit 1; }

# The newest CI run of exactly this commit on main (`push`, not a pull request's run).
result=$(gh api "repos/$GITHUB_REPOSITORY/actions/workflows/ci.yml/runs?head_sha=$commit&branch=main&event=push&per_page=1" \
  --jq '.workflow_runs[0] | "\(.status) \(.conclusion)"')
[[ $result == "completed success" ]] || {
  echo "CI has not succeeded for this commit on main (status: $result)." >&2
  echo "When it is green, run this workflow again (Re-run all jobs)." >&2
  exit 1
}
echo "The commit is on main and its CI run succeeded."
