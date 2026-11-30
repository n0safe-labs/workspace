#!/usr/bin/env bash
# Create the GitHub org's repositories from this checkout:
#   .github              org profile + reusable workflows
#   <package>            ONE repository per org package (packages/* and tooling/*), named after the package
#   <product>            one repository per product (products/*/*)
#   catalog              the product listing (products/<name>.json) that the workspace CLI reads
#   workspace            the dev superproject: org scripts/docs + every package repo as a git submodule
#
#   scripts/org-bootstrap.sh --org <org> [--ssh-host github.com-perso] [--execute]
#       [--only <repo,repo,...>]          limit to these repositories
#       [--keep-history <product>]        push that product with the FULL history of this checkout (see below)
#       [--replace <repo,repo,...>]       allow overwriting these EXISTING repositories (force-push); 'packages' = every package repo
#       [--author-name <n> --author-email <e>]   (default: this checkout's git identity)
#
# DEFAULT IS A DRY RUN: everything is staged in a temporary directory, scanned for secrets, and printed. Nothing leaves
# the machine unless you pass --execute.
#
# Safety:
#   * It only READS this checkout. It never commits, switches branches or changes remotes here, and never pushes to
#     `origin` (your existing repository stays exactly as it is). It refuses to run against the owner of `origin`.
#   * An EXISTING repository is skipped unless you list it in --replace.
#   * It never publishes packages and never sets secrets (docs/ORG-SETUP.md).
#
# --keep-history <product>: the new repository gets every branch and tag of this checkout (local branches, plus the
# origin branches that have no local twin; stashes are not included), and the restructured tree is ADDED as one commit on
# top of the current branch. `git log` in the new repo therefore shows the whole original history, then the split.
# Its default branch becomes the current branch.
set -euo pipefail

ORG=""; SSH_HOST="github.com"; WORKSPACE="workspace"; EXECUTE=0; AUTHOR_NAME=""; AUTHOR_EMAIL=""
ONLY=""; REPLACE=""; KEEP_HISTORY=""; CURRENT_KIND=""
while [ $# -gt 0 ]; do
  case "$1" in
    --org) ORG="${2:?}"; shift 2 ;;
    --ssh-host) SSH_HOST="${2:?}"; shift 2 ;;
    --workspace-repo) WORKSPACE="${2:?}"; shift 2 ;;
    --only) ONLY="${2:?}"; shift 2 ;;
    --replace) REPLACE="${2:?}"; shift 2 ;;
    --keep-history) KEEP_HISTORY="${2:?}"; shift 2 ;;
    --author-name) AUTHOR_NAME="${2:?}"; shift 2 ;;
    --author-email) AUTHOR_EMAIL="${2:?}"; shift 2 ;;
    --execute) EXECUTE=1; shift ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done
[ -n "$ORG" ] || { echo "usage: $0 --org <org> [--ssh-host <alias>] [--only a,b] [--keep-history <product>] [--replace a,b] [--execute]" >&2; exit 2; }

cd "$(git rev-parse --show-toplevel)"
TOP="$(pwd)"

ORIGIN_URL="$(git remote get-url origin 2>/dev/null || echo unknown)"
ORIGIN_OWNER="$(printf '%s' "$ORIGIN_URL" | sed -E 's#^.*[:/]([^/:]+)/[^/]+(\.git)?$#\1#')"
if [ "$(printf '%s' "$ORG" | tr 'A-Z' 'a-z')" = "$(printf '%s' "$ORIGIN_OWNER" | tr 'A-Z' 'a-z')" ]; then
  echo "refusing: '$ORG' owns the existing 'origin' ($ORIGIN_URL). Use a separate org." >&2; exit 1
fi
SRC_SHA="$(git rev-parse HEAD)"; SRC_BRANCH="$(git branch --show-current)"

[ -n "$AUTHOR_NAME" ] || AUTHOR_NAME="$(git config user.name || true)"
[ -n "$AUTHOR_EMAIL" ] || AUTHOR_EMAIL="$(git config user.email || true)"
if [ -z "$AUTHOR_NAME" ] || [ -z "$AUTHOR_EMAIL" ]; then
  echo "no git identity found: pass --author-name and --author-email" >&2; exit 1
fi
export GIT_AUTHOR_NAME="$AUTHOR_NAME" GIT_AUTHOR_EMAIL="$AUTHOR_EMAIL" GIT_COMMITTER_NAME="$AUTHOR_NAME" GIT_COMMITTER_EMAIL="$AUTHOR_EMAIL"
IMPORT_MSG="Import from ${ORIGIN_URL} @ ${SRC_SHA:0:12} (${SRC_BRANCH})"

STAGE="$(mktemp -d "${TMPDIR:-/tmp}/org-bootstrap.XXXXXX")"
trap 'echo "staged repositories are in: $STAGE (delete it when done)"' EXIT
echo "org: $ORG   origin (untouched): $ORIGIN_URL   mode: $([ "$EXECUTE" = 1 ] && echo EXECUTE || echo dry-run)"
echo "staging in $STAGE"

GH_OK=0
if command -v gh >/dev/null 2>&1 && gh auth status >/dev/null 2>&1; then GH_OK=1; fi
if [ "$EXECUTE" = 1 ] && [ "$GH_OK" != 1 ]; then
  echo "gh is not installed/logged in: run 'gh auth login' first (nothing was pushed)." >&2; exit 1
fi

in_list() { case ",$2," in *",$1,"*) return 0 ;; esac; return 1; }
repo_exists() { [ "$GH_OK" = 1 ] && gh repo view "$ORG/$1" >/dev/null 2>&1; }
selected() { [ -z "$ONLY" ] || in_list "$1" "$ONLY"; }

is_excluded() { # files that must never be copied into a repository
  case "$1" in
    */node_modules/*|node_modules/*|*/vendor/*|vendor/*|*/dist/*|dist/*|*/.turbo/*|*/.next/*|*/graphify-out/*|*/.tmp/*) return 0 ;;
    *.pem|*.key|.mcp.json|*/.mcp.json|*/.claude/*|.claude/*) return 0 ;;
    */.env|.env|*/.env.*|.env.*) case "$1" in *.example|*.template) return 1 ;; *) return 0 ;; esac ;;
  esac
  return 1
}

# stage <repo> <strip-prefix-or-.> <pathspec...>   (files into $STAGE/<repo>)
stage() {
  local repo="$1" strip="$2"; shift 2
  local dest="$STAGE/$repo"; mkdir -p "$dest"
  local list="$STAGE/$repo.files"; : > "$list"
  while IFS= read -r -d '' f; do
    is_excluded "$f" && continue
    printf '%s\0' "$f" >> "$list"
  done < <(git ls-files -z --cached --others --exclude-standard -- "$@")
  if [ "$strip" = "." ]; then tar --null -T "$list" -cf - | tar -xf - -C "$dest"
  else tar --null -T "$list" --transform "s#^${strip}/##" -cf - | tar -xf - -C "$dest"; fi
  rm -f "$list"
}

substitute() { # $1 dir, $2 package name (optional)
  find "$1" -type f \( -name '*.yml' -o -name '*.yaml' -o -name '*.md' -o -name '.npmrc' \) \
    -exec sed -i "s#__ORG__#${ORG}#g; s#__PKG__#${2:-}#g" {} +
}

# ---- plan -------------------------------------------------------------------------------------------------------
PLAN=()   # kind|repo|dir
PLAN+=("dotgithub|.github|")
PKG_REPOS=()   # repo:dir (for the workspace submodules)
for pj in packages/*/package.json tooling/*/package.json; do
  [ -f "$pj" ] || continue
  dir="$(dirname "$pj")"
  name="$(python3 -c "import json,sys; print(json.load(open(sys.argv[1]))['name'])" "$pj")"
  repo="${name#*/}"
  PLAN+=("package|$repo|$dir"); PKG_REPOS+=("$repo:$dir")
done
for dir in products/*/*/; do
  dir="${dir%/}"; [ -f "$dir/package.json" ] || continue
  PLAN+=("product|$(basename "$dir")|$dir")
done
[ -d catalog ] && PLAN+=("catalog|catalog|catalog")
PLAN+=("workspace|$WORKSPACE|")

# ---- stage ------------------------------------------------------------------------------------------------------
for entry in "${PLAN[@]}"; do
  IFS='|' read -r kind repo dir <<< "$entry"
  selected "$repo" || continue
  case "$kind" in
    dotgithub)
      mkdir -p "$STAGE/$repo"; cp -a templates/dot-github/. "$STAGE/$repo/"; substitute "$STAGE/$repo" ;;
    package)
      stage "$repo" "$dir" "$dir"
      cp -rn templates/package-repo/. "$STAGE/$repo/"   # never overwrite a file the package already has
      substitute "$STAGE/$repo" "@${ORG}/${repo}" ;;
    product)
      stage "$repo" "$dir" "$dir"; substitute "$STAGE/$repo" ;;
    catalog)
      stage "$repo" "$dir" "$dir"; substitute "$STAGE/$repo" ;;
    workspace)
      # the dev superproject: org-level scripts and docs only. Packages arrive as submodules, products are local clones.
      stage "$repo" . docs ARCHITECTURE.md org.config.json package.json bun.lock turbo.json bunfig.toml .gitignore \
        scripts/check-org-boundaries.ts scripts/product.ts scripts/link-workspace-self-references.ts scripts/set-org.ts \
        scripts/publish-packages.ts scripts/ws.ts scripts/ws-link.ts scripts/ws-impact.ts scripts/ws-tag.ts scripts/ws-cache.ts scripts/ws-remotes.ts scripts/ws-pr.ts scripts/lib products/README.md
      mkdir -p "$STAGE/$repo/products"
      printf '# local clones of products (git-ignored); the org never references them\n*/*/\n!.gitignore\n!README.md\n' > "$STAGE/$repo/products/.gitignore"
      substitute "$STAGE/$repo" ;;
  esac
done

# ---- secret scan over everything staged -------------------------------------------------------------------------
python3 - "$STAGE" <<'PY' || exit 1
import os, re, sys
root = sys.argv[1]
TOKENS = re.compile(r'(ghp_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16}|xox[abp]-[A-Za-z0-9-]{10,})')
PEM = re.compile(r'-----BEGIN [A-Z ]*PRIVATE KEY-----')
FAKE = re.compile(r'(?i)(example|fake|dummy|test|sample|xxxx|0000|1234|abcd|redact)')
fatal, warn = [], []
for d, dirs, files in os.walk(root):
    dirs[:] = [x for x in dirs if x not in ('.git', 'node_modules')]
    for n in files:
        p = os.path.join(d, n)
        try:
            t = open(p, encoding='utf8').read()
        except Exception:
            continue
        rel = os.path.relpath(p, root)
        for m in TOKENS.finditer(t):
            tok = m.group(0)
            body = tok.split('_', 1)[-1]
            fake = len(set(body)) <= 8 or FAKE.search(tok) or re.search(r'(.)\1{7,}', tok)
            (warn if fake else fatal).append(f'{rel}: token-like value')
        for m in PEM.finditer(t):
            lines = t[m.end():m.end() + 4000].split('\n')[1:6]
            body = [l.strip() for l in lines if re.fullmatch(r'[A-Za-z0-9+/=]{60,}', l.strip())]
            if len(body) >= 3 and len(set(''.join(body))) >= 25:
                fatal.append(f'{rel}: PEM private key with a real body')
            else:
                warn.append(f'{rel}: PEM header without a key body (placeholder/fixture)')
for w in sorted(set(warn)):
    print('  warning:', w)
if fatal:
    for f in sorted(set(fatal)):
        print('  SECRET:', f)
    print('refusing: possible secrets in the staged files. Remove them and re-run.', file=sys.stderr)
    sys.exit(1)
PY
echo "secret scan: clean (warnings above are fixtures/placeholders)"

# ---- publish helpers --------------------------------------------------------------------------------------------
url_of() { echo "git@${SSH_HOST}:${ORG}/$1.git"; }

# Create the repository if it does not exist. Returns 1 when it exists and must be left alone.
ensure_repo() {
  local repo="$1"
  if repo_exists "$repo"; then
    if in_list "$repo" "$REPLACE" || { [ "$CURRENT_KIND" = package ] && in_list packages "$REPLACE"; }; then echo "   exists: will OVERWRITE (--replace)"; return 0; fi
    echo "   exists: skipped (pass --replace $repo to overwrite it)"; return 1
  fi
  if [ "$EXECUTE" = 1 ]; then gh repo create "$ORG/$repo" --private --description "$repo" >/dev/null; echo "   created $ORG/$repo"
  else echo "   would run: gh repo create $ORG/$repo --private"; fi
  return 0
}

push_fresh() { # $1 repo, $2 staged dir: one import commit, then push main
  local repo="$1" dir="$2"
  (cd "$dir" && git init -q -b main && git add -A && git commit -q -m "$IMPORT_MSG")
  ensure_repo "$repo" || return 0
  if [ "$EXECUTE" = 1 ]; then
    (cd "$dir" && git remote add origin "$(url_of "$repo")" && git push -q --force -u origin main) && echo "   pushed"
  else echo "   would run: git push -u $(url_of "$repo") main"; fi
}

push_with_history() { # $1 repo, $2 staged dir
  local repo="$1" staged="$2" bare="$STAGE/$repo-history.git" work="$STAGE/$repo-work"
  git init -q --bare "$bare"
  while IFS= read -r b; do git -C "$bare" fetch -q "$TOP" "refs/heads/$b:refs/heads/$b"; done \
    < <(git for-each-ref --format='%(refname:strip=2)' refs/heads)
  while IFS= read -r r; do
    r="${r#origin/}"; [ "$r" = HEAD ] && continue
    git -C "$bare" show-ref --verify --quiet "refs/heads/$r" && continue
    git -C "$bare" fetch -q "$TOP" "refs/remotes/origin/$r:refs/heads/$r" || true
  done < <(git for-each-ref --format='%(refname:strip=2)' refs/remotes/origin)
  git -C "$bare" fetch -q "$TOP" '+refs/tags/*:refs/tags/*' || true

  git clone -q "$bare" "$work" --branch "$SRC_BRANCH"
  (
    cd "$work"
    git rm -rq --ignore-unmatch . >/dev/null
    cp -a "$staged"/. .
    git add -A
    git commit -q -m "Split into a self-contained product that needs the org" \
      -m "The org-wide packages moved to their own repositories (@${ORG}/*) and are consumed as published packages. Everything before this commit is the unchanged history of ${ORIGIN_URL} up to ${SRC_SHA:0:12} (${SRC_BRANCH})."
    git push -q origin "$SRC_BRANCH"
  )
  local branches tags commits
  branches="$(git -C "$bare" for-each-ref refs/heads | wc -l | tr -d ' ')"
  tags="$(git -C "$bare" for-each-ref refs/tags | wc -l | tr -d ' ')"
  commits="$(git -C "$bare" rev-list --count "$SRC_BRANCH")"
  echo "   history: $commits commits on $SRC_BRANCH (including the split commit), $branches branches, $tags tags"
  ensure_repo "$repo" || return 0
  if [ "$EXECUTE" = 1 ]; then
    local url; url="$(url_of "$repo")"
    git -C "$bare" push -q --force "$url" --all
    git -C "$bare" push -q --force "$url" --tags
    gh repo edit "$ORG/$repo" --default-branch "$SRC_BRANCH" >/dev/null
    # drop the throwaway single-commit 'main' from an earlier import, unless the original history has a main
    if [ -z "$(git -C "$bare" for-each-ref refs/heads/main)" ] && git -C "$bare" fetch -q "$url" main:refs/old-main 2>/dev/null; then
      case "$(git -C "$bare" log -1 --format=%s refs/old-main)" in
        "Import from "*) git -C "$bare" push -q "$url" :refs/heads/main && echo "   removed the earlier import-only 'main' branch" ;;
      esac
    fi
    echo "   pushed all branches and tags; default branch: $SRC_BRANCH"
  else
    echo "   would run: git push --force $(url_of "$repo") --all   (+ --tags), then set default branch $SRC_BRANCH"
  fi
}

push_workspace() { # $1 repo, $2 staged dir: base commit, then one submodule per package repo
  local repo="$1" dir="$2"
  (cd "$dir" && git init -q -b main && git add -A && git commit -q -m "$IMPORT_MSG")
  ensure_repo "$repo" || return 0
  if [ "$EXECUTE" = 1 ]; then
    (
      cd "$dir"
      for pair in "${PKG_REPOS[@]}"; do
        prepo="${pair%%:*}"; pdir="${pair#*:}"
        # clone through the SSH alias, but record the canonical https URL in .gitmodules
        git -c "url.git@${SSH_HOST}:${ORG}/.insteadOf=https://github.com/${ORG}/" \
          -c protocol.file.allow=always submodule add -q "https://github.com/${ORG}/${prepo}.git" "$pdir"
      done
      git add -A && git commit -q -m "Add the org packages as submodules"
      git remote add origin "$(url_of "$repo")" && git push -q --force -u origin main
    ) && echo "   pushed with ${#PKG_REPOS[@]} submodules"
  else
    echo "   would add ${#PKG_REPOS[@]} submodules (https://github.com/${ORG}/<package>.git -> packages/*, tooling/*), then push"
  fi
}

# ---- create + push -----------------------------------------------------------------------------------------------
# Order: package repos first (so the workspace can reference them), the workspace last.
for kind in dotgithub package catalog product workspace; do
  for entry in "${PLAN[@]}"; do
    IFS='|' read -r k repo dir <<< "$entry"
    [ "$k" = "$kind" ] || continue
    selected "$repo" || continue
    CURRENT_KIND="$kind"
    n="$(find "$STAGE/$repo" -type f -not -path '*/.git/*' | wc -l | tr -d ' ')"
    echo
    echo "== $ORG/$repo  ($n files)  [$kind]"
    case "$kind" in
      workspace) push_workspace "$repo" "$STAGE/$repo" ;;
      product) if [ "$repo" = "$KEEP_HISTORY" ]; then push_with_history "$repo" "$STAGE/$repo"; else push_fresh "$repo" "$STAGE/$repo"; fi ;;
      *) push_fresh "$repo" "$STAGE/$repo" ;;
    esac
  done
done

echo
echo "done. Next: docs/ORG-SETUP.md (reusable-workflow access, first publish, package access)."
