#!/usr/bin/env bash
# sync-org-logos.sh — Pull logos from all org repos into logos/
#
# Usage:  ./scripts/sync-org-logos.sh [--org NAME] [--dry-run]
#
# For each repo in the org (checked with bounded concurrency):
#   1. Check if it has a logo file (readme.png, readme.jpg, logo.png, logo.jpg)
#      using a single HTTP GET per candidate (HEAD in --dry-run) — never
#      downloading a matching logo twice.
#   2. Resolve its canonical slug directory case-insensitively so case-only
#      repo renames on GitHub never create colliding sibling directories on
#      case-sensitive Linux runners (e.g. logos/ScalarScope vs logos/scalarscope)
#   3. Add new logos, update sync-bot-managed logos, and preserve
#      brand-canonical / maintainer-authored logos without clobbering them
#   4. Report new/updated/unchanged/protected/no-logo/rejected/network-errors
#
# Portability: prefers GNU `sha256sum` (Linux runners) and falls back to
# `shasum -a 256` (macOS). At least one must be on PATH.
#
# Environment overrides (optional):
#   SYNC_CONCURRENCY   Max parallel repo checks (default: 8)
#   SYNC_RAW_BASE_URL  Override raw.githubusercontent.com base URL (for tests)
#
# Requires: gh CLI authenticated with repo scope, curl, file.

set -euo pipefail

ORG="mcp-tool-shop-org"
DRY_RUN=false
LOGOS_DIR="logos"
CANONICAL_ALLOWLIST=".github/sync-brand-canonical.txt"
RAW_BASE_URL="${SYNC_RAW_BASE_URL:-https://raw.githubusercontent.com}"
SYNC_CONCURRENCY="${SYNC_CONCURRENCY:-8}"
CHANGED=0
ADDED=0
UNCHANGED=0
PROTECTED=0
SKIPPED=0
REJECTED=0
NETWORK_ERRORS=0
SUSPICIOUS=0
SUSPICIOUS_LIST=()

# Download caps — non-image rejection + size/time bounds
CURL_MAX_TIME=30
CURL_MAX_FILESIZE=10485760  # 10 MB

# gh repo list pagination — well above current ~187 logos with headroom
GH_REPO_LIMIT=1000

while [[ $# -gt 0 ]]; do
  case "$1" in
    --org)      ORG="$2"; shift 2 ;;
    --dry-run)  DRY_RUN=true; shift ;;
    *)          echo "Unknown option: $1"; exit 2 ;;
  esac
done

if ! [[ "$SYNC_CONCURRENCY" =~ ^[1-9][0-9]*$ ]]; then
  echo "ERROR: SYNC_CONCURRENCY must be a positive integer (got '$SYNC_CONCURRENCY')" >&2
  exit 2
fi

# Strip trailing slash from RAW_BASE_URL so URL joining is always clean
RAW_BASE_URL="${RAW_BASE_URL%/}"

# Preflight: ensure gh CLI is authenticated
gh auth status >/dev/null 2>&1 || { echo "ERROR: gh CLI not authenticated — run 'gh auth login' or set GH_TOKEN" >&2; exit 1; }

# Portability shim: pick a sha256 binary. macOS contributors running the
# script locally hit `sha256sum: command not found` without this fallback.
hash_file() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | cut -d' ' -f1
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$1" | cut -d' ' -f1
  else
    echo "ERROR: neither sha256sum nor shasum found on PATH" >&2
    exit 2
  fi
}

# Resolve $repo against existing directories under $LOGOS_DIR case-insensitively.
# On a case-sensitive Linux runner, a GitHub repo renamed from `ScalarScope` to
# `scalarscope` would otherwise create `logos/scalarscope/` alongside
# `logos/ScalarScope/` — a case-only git tree collision that dirties every
# Windows/macOS checkout and breaks `brand verify` on case-insensitive disks.
resolve_slug_name() {
  local requested="$1"
  if [[ -d "$LOGOS_DIR/$requested" ]]; then
    printf '%s\n' "$requested"
    return 0
  fi
  if [[ -d "$LOGOS_DIR" ]]; then
    local existing
    existing=$(find "$LOGOS_DIR" -mindepth 1 -maxdepth 1 -type d -iname "$requested" 2>/dev/null | head -n 1 || true)
    if [[ -n "$existing" ]]; then
      basename "$existing"
      return 0
    fi
  fi
  printf '%s\n' "$requested"
}

# True (exit 0) if $slug is listed in .github/sync-brand-canonical.txt
# (matched case-insensitively, ignoring `#` comments and blank lines).
is_brand_canonical() {
  local slug="$1"
  [[ ! -f "$CANONICAL_ALLOWLIST" ]] && return 1
  local line cleaned slug_lc
  slug_lc=$(printf '%s' "$slug" | tr '[:upper:]' '[:lower:]')
  while IFS= read -r line || [[ -n "$line" ]]; do
    cleaned="${line%%#*}"
    cleaned=$(printf '%s' "$cleaned" | tr -d '[:space:]')
    [[ -z "$cleaned" ]] && continue
    if [[ "$(printf '%s' "$cleaned" | tr '[:upper:]' '[:lower:]')" == "$slug_lc" ]]; then
      return 0
    fi
  done < "$CANONICAL_ALLOWLIST"
  return 1
}

# --- Tripwire support -------------------------------------------------------
#
# Context: the SHA-256 manifest (manifest.json) proves internal consistency
# -- that logos/ matches what manifest.json says it should hash to. It does
# NOT prove provenance: a contributor or a compromised CI run with write
# access to THIS repo can swap a logo and simply run `brand manifest`
# themselves, and `brand verify` then passes cleanly. See
# .github/SECURITY-CONTROLS.md for the full writeup.
#
# This sync script is already, incidentally, an independent witness: it
# downloads every upstream org repo's actual logo to compare against this
# registry's copy. That comparison is exactly the signal a same-repo tamper
# cannot silence (silencing it requires compromising the upstream repos
# too, not just this one). `last_commit_info_for_path` below is the
# supporting half of that check: when a registry copy differs from the
# freshly-downloaded upstream file, it answers "was the most recent commit
# to touch this path on the default branch the sync automation's own
# commit, or something else?"
#
# Crucially, when the last commit on `brand` was NOT the sync bot (either a
# legitimate maintainer brand update or an unauthorized direct edit), this
# script PRESERVES the registry file rather than auto-overwriting it with
# what may be an un-cleaned legacy root logo.png upstream (which previously
# clobbered 4 maintainer-authored logos in PR #75). Acknowledged brand-owned
# slugs live in `.github/sync-brand-canonical.txt`; unacknowledged ones still
# fire/update the `logo-divergence-suspicious` tripwire issue for review.
#
# Honesty limits (do not oversell this in any summary or doc):
#   - Requires `gh` + `jq` + running inside GitHub Actions (GITHUB_REPOSITORY
#     set). Outside that (e.g. a contributor's local machine), the function
#     returns nothing and the caller treats that as "cannot determine" --
#     NOT as suspicious.
#   - It reads commit AUTHOR NAME and MESSAGE via the GitHub API. Neither is
#     cryptographically verified today -- this repo does not require signed
#     commits (see .github/SECURITY-CONTROLS.md) -- so a determined attacker
#     with write access could set `git config user.name`/message to imitate
#     the bot and defeat this specific check.
#
# Prints "author|subject" (subject truncated to its first line) on success;
# prints nothing on any failure or when the check cannot be performed.
last_commit_info_for_path() {
  local path="$1"
  if ! command -v gh >/dev/null 2>&1 || ! command -v jq >/dev/null 2>&1 || [[ -z "${GITHUB_REPOSITORY:-}" ]]; then
    return 0
  fi
  local commit_json
  commit_json=$(gh api "repos/${GITHUB_REPOSITORY}/commits?path=${path}&per_page=1" 2>/dev/null) || return 0
  local author subject
  author=$(printf '%s' "$commit_json" | jq -r '.[0].commit.author.name // empty' 2>/dev/null) || return 0
  subject=$(printf '%s' "$commit_json" | jq -r '(.[0].commit.message // "") | split("\n")[0]' 2>/dev/null) || return 0
  [[ -z "$author" ]] && return 0
  printf '%s|%s\n' "$author" "$subject"
}

# Process a single repository and write structured counters to $status_file
# (plus an optional suspicious-divergence entry to $suspicious_file) so
# parallel workers never race on counters or interleave output lines.
process_repo() {
  local repo="$1"
  local slug="$2"
  local status_file="$3"
  local suspicious_file="$4"

  local added=0
  local changed=0
  local unchanged=0
  local protected=0
  local skipped=0
  local rejected=0
  local network_errors=0
  local suspicious=0

  local logo_found=false
  local network_error=false
  local candidate url http_code curl_rc ext target_name target_dir target_path tmp mime
  local old_hash new_hash commit_info is_suspicious last_author last_subject

  for candidate in "readme.png" "readme.jpg" "logo.png" "logo.jpg"; do
    url="${RAW_BASE_URL}/${ORG}/${repo}/main/${candidate}"

    if $DRY_RUN; then
      # Dry-run checks existence via HTTP HEAD so no image body is transferred.
      set +e
      http_code=$(curl -sIL --max-time "$CURL_MAX_TIME" -o /dev/null -w "%{http_code}" "$url")
      curl_rc=$?
      set -e

      if [[ "$curl_rc" -ne 0 ]]; then
        echo "  ! $repo/$candidate (network error — curl exit $curl_rc, http=$http_code)" >&2
        network_error=true
        continue
      fi

      if [[ "$http_code" == "200" ]]; then
        ext="${candidate##*.}"
        target_name="readme.$ext"
        target_path="$LOGOS_DIR/$slug/$target_name"
        if [[ -f "$target_path" ]]; then
          if is_brand_canonical "$slug"; then
            echo "  = $slug/$target_name (brand-canonical — would preserve)"
          else
            echo "  ~ $slug/$target_name (would check for changes)"
          fi
        else
          echo "  + $slug/$target_name (would download)"
        fi
        logo_found=true
        break
      fi
      continue
    fi

    # Single GET directly to a temp file — reuse the downloaded bytes for
    # mime verification, SHA-256 comparison, and placement instead of probing
    # with one GET and downloading the same image a second time.
    tmp=$(mktemp)
    set +e
    http_code=$(curl -sL --max-time "$CURL_MAX_TIME" --max-filesize "$CURL_MAX_FILESIZE" -o "$tmp" -w "%{http_code}" "$url")
    curl_rc=$?
    set -e

    # curl exit 63 = CURLE_FILESIZE_EXCEEDED
    if [[ "$curl_rc" -eq 63 ]]; then
      echo "  ! $repo/$candidate (download failed or exceeded size cap)" >&2
      rm -f "$tmp"
      rejected=1
      logo_found=true
      break
    fi

    if [[ "$curl_rc" -ne 0 ]]; then
      # Transient: DNS / TLS / timeout. Do not count this as "no logo".
      echo "  ! $repo/$candidate (network error — curl exit $curl_rc, http=$http_code)" >&2
      rm -f "$tmp"
      network_error=true
      continue
    fi

    if [[ "$http_code" == "200" ]]; then
      ext="${candidate##*.}"
      target_name="readme.$ext"
      target_dir="$LOGOS_DIR/$slug"
      target_path="$target_dir/$target_name"

      # Reject non-images: verify magic-byte / mime-type starts with image/
      if command -v file >/dev/null 2>&1; then
        mime=$(file --mime-type -b "$tmp" 2>/dev/null || echo "unknown")
        if [[ "$mime" != image/* ]]; then
          echo "  ! $repo/$candidate (rejected — not an image, mime=$mime)" >&2
          rm -f "$tmp"
          rejected=1
          logo_found=true
          break
        fi
      fi

      mkdir -p "$target_dir"
      if [[ -f "$target_path" ]]; then
        old_hash=$(hash_file "$target_path")
        new_hash=$(hash_file "$tmp")
        if [[ "$old_hash" == "$new_hash" ]]; then
          rm -f "$tmp"
          unchanged=1
        elif is_brand_canonical "$slug"; then
          rm -f "$tmp"
          echo "  = $slug/$target_name (preserved — listed in $CANONICAL_ALLOWLIST)"
          protected=1
        else
          # Divergence: the registry's copy differs from the fresh upstream
          # download, and the slug is not listed in sync-brand-canonical.txt.
          # Check whether the last commit touching this path in brand was the
          # sync bot itself. If NOT, preserve the registry copy rather than
          # clobbering a direct commit in brand, and record the divergence for
          # human review via the `logo-divergence-suspicious` tripwire issue.
          commit_info=$(last_commit_info_for_path "$target_path")
          is_suspicious=false
          last_author=""
          last_subject=""
          if [[ -n "$commit_info" ]]; then
            last_author="${commit_info%%|*}"
            last_subject="${commit_info#*|}"
            if [[ "$last_author" != "github-actions[bot]" || "$last_subject" != "chore: sync org logos"* ]]; then
              is_suspicious=true
            fi
          fi

          if $is_suspicious; then
            rm -f "$tmp"
            echo "  ! $slug/$target_name (preserved) [SUSPICIOUS: registry differs from upstream and last registry change was not the sync bot -- author='$last_author' message='$last_subject']"
            printf '%s\n' "$slug/$target_name -- last changed by \"$last_author\": \"$last_subject\"" > "$suspicious_file"
            suspicious=1
            protected=1
          else
            mv "$tmp" "$target_path"
            echo "  ~ $slug/$target_name (updated)"
            changed=1
          fi
        fi
      else
        mv "$tmp" "$target_path"
        echo "  + $slug/$target_name (new)"
        added=1
      fi

      logo_found=true
      break
    fi

    # http_code is a non-200, non-network value (404, 403, etc.) — discard temp file and try next candidate.
    rm -f "$tmp"
  done

  if $network_error && ! $logo_found; then
    network_errors=1
  elif ! $logo_found; then
    skipped=1
  fi

  printf '%d %d %d %d %d %d %d %d\n' \
    "$added" "$changed" "$unchanged" "$protected" "$skipped" "$rejected" "$network_errors" "$suspicious" \
    > "$status_file"
}

echo "Syncing logos from org: $ORG"
echo ""

# List all non-archived, non-fork repos in the org. We pass --limit
# GH_REPO_LIMIT (currently 1000) — well above the present ~187 repos but
# guarded with an explicit overflow check below.
repos=$(gh repo list "$ORG" --no-archived --source --json name --jq '.[].name' --limit "$GH_REPO_LIMIT")

if [[ -z "$repos" ]]; then
  echo "ERROR: no repos returned for org '$ORG' — check auth scope / org name" >&2
  exit 1
fi

# Overflow warning: if we hit the cap exactly, we may be truncating. Log
# loudly to stderr so a weekly sync run page makes the warning visible.
repo_count=$(echo "$repos" | grep -c '^' || true)
if [[ "$repo_count" -ge "$GH_REPO_LIMIT" ]]; then
  echo "WARNING: gh repo list returned $repo_count repos — equal to --limit $GH_REPO_LIMIT cap." >&2
  echo "WARNING: some repos may have been silently truncated. Raise GH_REPO_LIMIT or switch to --paginate." >&2
fi

WORK_DIR=$(mktemp -d)
trap 'rm -rf "$WORK_DIR"' EXIT

# Dispatch repo checks with bounded concurrency (portable across bash 3.2+,
# Linux, macOS, and Windows Git Bash — does not depend on `wait -n`).
pids=()
job_count=0
while IFS= read -r repo; do
  [[ -z "$repo" ]] && continue
  slug=$(resolve_slug_name "$repo")
  idx="$job_count"
  job_count=$((job_count + 1))

  process_repo "$repo" "$slug" "$WORK_DIR/${idx}.status" "$WORK_DIR/${idx}.suspicious" \
    > "$WORK_DIR/${idx}.out" 2> "$WORK_DIR/${idx}.err" &
  pids+=($!)

  if [[ ${#pids[@]} -ge "$SYNC_CONCURRENCY" ]]; then
    wait "${pids[0]}" || true
    pids=("${pids[@]:1}")
  fi
done <<< "$repos"

# Wait for remaining in-flight workers
for pid in "${pids[@]}"; do
  wait "$pid" || true
done

# Aggregate stdout, stderr, counters, and suspicious entries in deterministic order
i=0
while [[ "$i" -lt "$job_count" ]]; do
  if [[ -s "$WORK_DIR/${i}.out" ]]; then
    cat "$WORK_DIR/${i}.out"
  fi
  if [[ -s "$WORK_DIR/${i}.err" ]]; then
    cat "$WORK_DIR/${i}.err" >&2
  fi
  if [[ -f "$WORK_DIR/${i}.status" ]]; then
    read -r r_add r_chg r_unc r_pro r_skp r_rej r_net r_sus < "$WORK_DIR/${i}.status"
    ADDED=$((ADDED + r_add))
    CHANGED=$((CHANGED + r_chg))
    UNCHANGED=$((UNCHANGED + r_unc))
    PROTECTED=$((PROTECTED + r_pro))
    SKIPPED=$((SKIPPED + r_skp))
    REJECTED=$((REJECTED + r_rej))
    NETWORK_ERRORS=$((NETWORK_ERRORS + r_net))
    SUSPICIOUS=$((SUSPICIOUS + r_sus))
  fi
  if [[ -s "$WORK_DIR/${i}.suspicious" ]]; then
    SUSPICIOUS_LIST+=("$(cat "$WORK_DIR/${i}.suspicious")")
  fi
  i=$((i + 1))
done

echo ""
echo "Sync complete:"
echo "  New:            $ADDED"
echo "  Updated:        $CHANGED"
echo "  Unchanged:      $UNCHANGED"
echo "  Preserved:      $PROTECTED"
echo "  No logo:        $SKIPPED"
echo "  Rejected:       $REJECTED"
echo "  Network errors: $NETWORK_ERRORS"
echo "  Suspicious:     $SUSPICIOUS"

# Emit counts to GITHUB_OUTPUT when running inside a GitHub Action so the
# wrapping workflow can surface them in the run summary. Safe no-op when
# GITHUB_OUTPUT is unset (local run).
if [[ -n "${GITHUB_OUTPUT:-}" ]]; then
  # Random-ish delimiter (pid + $RANDOM + nanosecond timestamp) for the
  # multi-line suspicious_details heredoc below. suspicious_details is built
  # from git commit author/message text, which -- per this tripwire's own
  # documented honesty limits -- may be attacker-influenced; a predictable
  # fixed delimiter (e.g. plain "EOF") could in principle be collided with
  # deliberately to inject extra GITHUB_OUTPUT keys. This does not make the
  # value safe to interpolate directly into a workflow `run:` step via
  # `${{ }}` template substitution -- the workflow must still read it via
  # `env:` (see .github/workflows/sync.yml).
  delim="SUSPICIOUS_DETAILS_$$_${RANDOM}_$(date +%s%N 2>/dev/null || date +%s)"
  {
    echo "added=$ADDED"
    echo "changed_count=$CHANGED"
    echo "unchanged=$UNCHANGED"
    echo "protected=$PROTECTED"
    echo "skipped=$SKIPPED"
    echo "rejected=$REJECTED"
    echo "network_errors=$NETWORK_ERRORS"
    echo "suspicious_count=$SUSPICIOUS"
    echo "suspicious_details<<$delim"
    if [[ ${#SUSPICIOUS_LIST[@]} -gt 0 ]]; then
      printf '%s\n' "${SUSPICIOUS_LIST[@]}"
    fi
    echo "$delim"
  } >> "$GITHUB_OUTPUT"
fi

# If more than 10% of repos returned a network error, the run is misleading
# — most "no logo" results may actually be "we couldn't check". Fail loud.
if [[ "$repo_count" -gt 0 && "$NETWORK_ERRORS" -gt 0 ]]; then
  threshold=$(( repo_count / 10 ))
  [[ "$threshold" -lt 1 ]] && threshold=1
  if [[ "$NETWORK_ERRORS" -ge "$threshold" ]]; then
    echo "ERROR: $NETWORK_ERRORS / $repo_count repos failed with network errors (>=10% threshold)." >&2
    echo "ERROR: refusing to open a sync PR — coverage may be incomplete." >&2
    exit 3
  fi
fi

# Exit 0 if nothing changed, 10 if there are changes (for CI to detect)
if [[ $((ADDED + CHANGED)) -gt 0 ]]; then
  exit 10
fi
exit 0
