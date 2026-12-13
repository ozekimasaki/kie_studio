#!/usr/bin/env bash
set -Eeuo pipefail

usage() {
  printf '%s\n' "Usage: $0 --dmg <file> --archive <file> --update-json <file> --version <version> --channel <stable|canary> --arch <arm64|x64> --catalog <file>"
}

dmg=""
archive=""
update_json=""
version=""
channel=""
arch=""
catalog=""

while (($# > 0)); do
  case "$1" in
    --dmg)
      dmg="${2:-}"
      shift 2
      ;;
    --archive)
      archive="${2:-}"
      shift 2
      ;;
    --update-json)
      update_json="${2:-}"
      shift 2
      ;;
    --version)
      version="${2:-}"
      shift 2
      ;;
    --channel)
      channel="${2:-}"
      shift 2
      ;;
    --arch)
      arch="${2:-}"
      shift 2
      ;;
    --catalog)
      catalog="${2:-}"
      shift 2
      ;;
    -h | --help)
      usage
      exit 0
      ;;
    *)
      printf 'Unknown argument: %s\n' "$1" >&2
      usage >&2
      exit 2
      ;;
  esac
done

for required in dmg archive update_json version channel arch catalog; do
  if [[ -z "${!required}" ]]; then
    printf 'Missing --%s\n' "${required//_/-}" >&2
    usage >&2
    exit 2
  fi
done

if [[ "$channel" != "stable" && "$channel" != "canary" ]]; then
  printf 'Invalid channel: %s\n' "$channel" >&2
  exit 2
fi
if [[ "$arch" != "arm64" && "$arch" != "x64" ]]; then
  printf 'Invalid architecture: %s\n' "$arch" >&2
  exit 2
fi

host_arch="$(uname -m)"
if { [[ "$arch" == "arm64" ]] && [[ "$host_arch" != "arm64" ]]; } ||
  { [[ "$arch" == "x64" ]] && [[ "$host_arch" != "x86_64" ]]; }; then
  printf 'Expected native %s runner, got %s\n' "$arch" "$host_arch" >&2
  exit 1
fi

for tool in curl codesign ditto hdiutil jq lipo lsof otool plutil ps shasum spctl tar xattr zstd; do
  if ! command -v "$tool" >/dev/null 2>&1; then
    printf 'Required tool is missing: %s\n' "$tool" >&2
    exit 1
  fi
done

log_dir="${SMOKE_LOG_DIR:-${TMPDIR:-/tmp}/kie-macos-smoke}"
mkdir -p "$log_dir"
tmp_root="$(mktemp -d "$log_dir/run.XXXXXX")"
dmg_path="$(cd "$(dirname "$dmg")" && printf '%s/%s' "$PWD" "$(basename "$dmg")")"
archive_path="$(cd "$(dirname "$archive")" && printf '%s/%s' "$PWD" "$(basename "$archive")")"
update_path="$(cd "$(dirname "$update_json")" && printf '%s/%s' "$PWD" "$(basename "$update_json")")"
catalog_path="$(cd "$(dirname "$catalog")" && printf '%s/%s' "$PWD" "$(basename "$catalog")")"
app_log="$tmp_root/app.log"
health_log="$tmp_root/health.json"
models_log="$tmp_root/models.json"
diagnostics_log="$tmp_root/diagnostics.txt"
mounted=""
device=""
app_pid=""
copied_app=""
expected_app_arch="$arch"
[[ "$expected_app_arch" == "x64" ]] && expected_app_arch="x86_64"

collect_diagnostics() {
  if [[ -n "$copied_app" && -d "$copied_app" ]]; then
    {
      codesign -dv --verbose=4 "$copied_app" 2>&1 || true
      codesign --verify --strict --verbose=2 "$copied_app" 2>&1 || true
      find "$copied_app/Contents" -type f -path '*/Contents/MacOS/*' -print0 |
        while IFS= read -r -d '' binary; do
          printf '\nlipo -archs %s\n' "$binary"
          lipo -archs "$binary" 2>&1 || true
          printf '\notool -L %s\n' "$binary"
          otool -L "$binary" 2>&1 || true
        done
    } >"$diagnostics_log" 2>&1 || true
  fi
}

print_failure_context() {
  for file in "$app_log" "$health_log" "$models_log" "$diagnostics_log"; do
    if [[ -s "$file" ]]; then
      printf '\n--- %s ---\n' "$file" >&2
      tail -n 200 "$file" >&2 || true
    fi
  done
}

fail() {
  printf 'FAIL: %s\n' "$1" >&2
  collect_diagnostics
  print_failure_context
  exit 1
}

kill_tree() {
  local root="$1"
  local child
  [[ -z "$root" ]] && return 0
  while IFS= read -r child; do
    [[ -z "$child" ]] && continue
    kill_tree "$child"
  done < <(ps -axo pid=,ppid= | awk -v parent="$root" '$2 == parent {print $1}')

  if kill -0 "$root" >/dev/null 2>&1; then
    kill -TERM "$root" 2>/dev/null || true
    for _ in {1..30}; do
      if ! kill -0 "$root" >/dev/null 2>&1; then
        return 0
      fi
      sleep 0.1
    done
    kill -KILL "$root" 2>/dev/null || true
  fi
}

detach_image() {
  if [[ -n "$mounted" ]]; then
    hdiutil detach "$mounted" -quiet >/dev/null 2>&1 ||
      hdiutil detach "$mounted" -force -quiet >/dev/null 2>&1 || {
      # Path-based detach can miss on the macOS 27 wrapper; resolve the
      # backing disk from the mount entry and eject that instead.
      dev="$(mount | awk -v mp="$mounted" '$3 == mp {sub(/s[0-9]+$/, "", $1); print $1; exit}')"
      [[ -n "$dev" ]] && hdiutil detach "$dev" -force -quiet >/dev/null 2>&1
    }
    mounted=""
  fi
}

# A stale attachment of the same image blocks re-attach on the diskutil
# wrapper; eject anything left from earlier runs before mounting.
eject_stale_attachments() {
  local dev
  while IFS= read -r dev; do
    [[ -n "$dev" ]] && hdiutil detach "$dev" -force -quiet >/dev/null 2>&1
  done < <(hdiutil info 2>/dev/null |
    awk -v img="$dmg_path" '
      /^====/ { if (index(imgline, img) > 0 && dev != "") print dev; dev=""; imgline=""; next }
      /^\/dev\/disk[0-9]+/ { if (dev == "") dev = $1 }
      $1 == "image-path" { imgline = $0 }
      END { if (index(imgline, img) > 0 && dev != "") print dev }
    ')
}

cleanup() {
  kill_tree "$app_pid"
  detach_image
  rm -rf "$tmp_root"
}
trap cleanup EXIT

for file in "$dmg_path" "$archive_path" "$update_path" "$catalog_path"; do
  [[ -f "$file" ]] || fail "Missing input file: $file"
done

eject_stale_attachments
hdiutil verify "$dmg_path" >"$tmp_root/verify.log" 2>&1 || fail "hdiutil verify failed"
# macOS 27's diskutil-backed hdiutil wrapper cannot create the -mountrandom
# base directory itself; pre-create it so attach succeeds everywhere.
mkdir -p "$tmp_root/mounts"
hdiutil attach -readonly -noautoopen -nobrowse -mountrandom "$tmp_root/mounts" \
  -plist "$dmg_path" >"$tmp_root/attach.plist" 2>"$tmp_root/attach.log" ||
  fail "hdiutil attach failed"
if plutil -convert json -o "$tmp_root/attach.json" "$tmp_root/attach.plist" 2>/dev/null; then
  mount_entry="$(jq -c '."system-entries" // [] | map(select(."mount-point" != null))[0] // empty' "$tmp_root/attach.json")"
else
  mount_entry=""
fi
if [[ -n "$mount_entry" ]]; then
  device="$(jq -r '."bsd-name"' <<<"$mount_entry")"
  mounted="$(jq -r '."mount-point"' <<<"$mount_entry")"
else
  # The macOS 27 wrapper returns an empty system-entries plist; locate the
  # mounted volume under the mountrandom directory instead. detach accepts a
  # mount-point path as the target.
  mounted="$(find "$tmp_root/mounts" -mindepth 1 -maxdepth 1 -type d -print | head -n1)" || true
  device="$mounted"
fi
[[ -n "$mounted" && "$mounted" != "" ]] || fail "Could not find a mounted DMG filesystem"
[[ -d "$mounted" ]] || fail "DMG mount point missing: $mounted"

apps=()
while IFS= read -r candidate; do
  apps+=("$candidate")
done < <(find "$mounted" -maxdepth 1 -type d -name '*.app' -print)
((${#apps[@]} == 1)) || fail "Expected exactly one app in the DMG"

mount_app="${apps[0]}"
[[ -L "$mounted/Applications" && "$(readlink "$mounted/Applications")" == "/Applications" ]] ||
  fail "DMG is missing the /Applications shortcut"

mkdir -p "$tmp_root/Applications"
copied_app="$tmp_root/Applications/$(basename "$mount_app")"
ditto "$mount_app" "$copied_app"
detach_image

app_name="$(basename "$copied_app")"
if [[ "$channel" == "stable" && "$app_name" == *-canary.app ]]; then
  fail "Stable build unexpectedly has a canary bundle name"
fi
if [[ "$channel" == "canary" && "$app_name" != *-canary.app ]]; then
  fail "Canary build is missing the canary bundle name"
fi

zstd -dc "$archive_path" | tar -tf - >"$tmp_root/archive-entries.txt"
# BSD tar lists directory roots with a trailing slash ("KIE STUDIO.app/").
if ! grep -Fxq "$app_name" "$tmp_root/archive-entries.txt" &&
  ! grep -Fxq "$app_name/" "$tmp_root/archive-entries.txt"; then
  fail "Update archive does not contain the expected app bundle: $app_name"
fi

plutil -lint "$copied_app/Contents/Info.plist" >"$tmp_root/plist.log" 2>&1 ||
  fail "Info.plist is invalid"
bundle_id="$(plutil -extract CFBundleIdentifier raw "$copied_app/Contents/Info.plist")"
executable="$(plutil -extract CFBundleExecutable raw "$copied_app/Contents/Info.plist")"
[[ "$bundle_id" == "ai.kie.studio" ]] || fail "Unexpected bundle identifier: $bundle_id"
[[ -x "$copied_app/Contents/MacOS/$executable" ]] || fail "Executable is not runnable"
[[ ! -e "$copied_app/Contents/Resources/metadata.json" ]] || fail "Self-extractor metadata found"
! find "$copied_app/Contents/Resources" -maxdepth 1 -name '*.tar.zst' -print -quit |
  grep -q . || fail "Self-extraction archive found"

packaged_version_json="$copied_app/Contents/Resources/version.json"
[[ -f "$packaged_version_json" ]] || fail "Resources/version.json is missing"
jq -e --arg version "$version" --arg channel "$channel" \
  '.version == $version and .channel == $channel and (.hash | type == "string") and
   ((.baseUrl // "") == "")' "$packaged_version_json" >/dev/null ||
  fail "Packaged version.json does not match the release inputs"

jq -e --arg version "$version" --arg platform "macos" --arg arch "$arch" \
  '.version == $version and .platform == $platform and .arch == $arch' "$update_path" >/dev/null ||
  fail "update.json does not match the release target"

packaged_hash="$(jq -r '.hash' "$packaged_version_json")"
remote_hash="$(jq -r '.hash // empty' "$update_path")"
[[ -z "$remote_hash" || "$remote_hash" == "$packaged_hash" ]] ||
  fail "update.json hash differs from packaged version.json"

macho_files=()
while IFS= read -r binary; do
  macho_files+=("$binary")
done < <(find "$copied_app/Contents" -type f \( -path '*/Contents/MacOS/*' -o -name '*.node' -o -name '*.dylib' \) -print)
((${#macho_files[@]} > 0)) || fail "No native Mach-O files were found"

codesign --verify --strict --verbose=2 "$copied_app" || fail "App bundle signature is invalid"
for binary in "${macho_files[@]}"; do
  arch_output="$(lipo -archs "$binary" 2>/dev/null || true)"
  [[ "$arch_output" == "$expected_app_arch" ]] ||
    fail "Unexpected Mach-O architecture for $binary: $arch_output"
  codesign --verify --strict "$binary" || fail "Invalid signature: $binary"

  otool -L "$binary" >"$tmp_root/otool.log" 2>&1 || fail "Could not inspect $binary"
  # Skip otool's header line (the inspected file's own path, which lives under
  # a temp dir on every machine).
  if tail -n +2 "$tmp_root/otool.log" |
    grep -E '^[[:space:]]*/(Users|private/var|tmp)/' >/dev/null; then
    fail "Dependency path points at a build-machine location: $binary"
  fi
  while read -r dependency; do
    case "$dependency" in
      @executable_path/*)
        resolved="$copied_app/Contents/MacOS/${dependency#@executable_path/}"
        if [[ ! -e "$resolved" && "$resolved" != *"/Chromium Embedded Framework.framework/"* ]]; then
          fail "Unresolved @executable_path dependency in $binary: $dependency"
        fi
        ;;
      @loader_path/*)
        fail "Unresolved @loader_path dependency in $binary: $dependency"
        ;;
      @rpath/*)
        resolved="$copied_app/Contents/MacOS/${dependency#@rpath/}"
        [[ -e "$resolved" ]] || fail "Unresolved @rpath dependency in $binary: $dependency"
        ;;
    esac
  done < <(sed -n '2,$p' "$tmp_root/otool.log" |
    sed -e 's/^[[:space:]]*//' -e 's/ (compatibility version .*$//')
done

spctl_output="$tmp_root/spctl.log"
if spctl --assess --type execute --verbose "$copied_app" >"$spctl_output" 2>&1; then
  printf 'NOTE: Gatekeeper accepted the ad-hoc test copy; continuing.\n'
else
  printf 'NOTE: Gatekeeper rejected the unnotarized ad-hoc app as expected.\n'
fi
xattr -dr com.apple.quarantine "$copied_app"

if lsof -nP -iTCP:8787-8806 -sTCP:LISTEN >"$tmp_root/ports.log" 2>&1; then
  fail "An API port is already in use: $(cat "$tmp_root/ports.log")"
fi

home="$tmp_root/home"
userdata="$tmp_root/userdata"
apptmp="$tmp_root/apptmp"
mkdir -p "$home/Library/Application Support" "$userdata" "$apptmp"
touch "$app_log"

# The Electrobun x64 launcher (Zig) crashes in process.EnvMap.copy when
# launched with empty-value environment variables, so do not pass
# --env "KEY=" here. The clean runner/home environment leaves both
# KIE_API_KEY and RELEASE_BASE_URL unset (health asserts hasKey == false).
open -n -g -a "$copied_app" \
  --stdout "$app_log" --stderr "$app_log" \
  --env "HOME=$home" \
  --env "CFFIXED_USER_HOME=$home" \
  --env "TMPDIR=$apptmp" \
  --env "STUDIO_USER_DATA_PATH=$userdata" \
  --env "SYNC_MODELS_ON_START=0"

# ps shows fully resolved paths (/private/var, /private/tmp); normalize the
# expected executable path the same way before matching.
exe_dir="$(cd "$(dirname "$copied_app")" && pwd -P)"
exe_path="$exe_dir/$(basename "$copied_app")/Contents/MacOS/$executable"

wait_for_launcher_pid() {
  local attempts="$1" attempt=0
  for ((attempt = 0; attempt < attempts; attempt++)); do
    # The awk `exit` can SIGPIPE ps; with pipefail that would abort the script.
    # Some macOS versions show the launcher's re-exec with trailing arguments,
    # so accept an exact match or the executable path as a prefix. -ww disables
    # ps column truncation (the runner default cut long app paths at ~80 chars
    # on macos-26-intel, so the command line never matched).
    app_pid="$(ps -axww -o pid=,command= | awk -v path="$exe_path" '{candidate=$0; sub(/^[[:space:]]*[0-9]+[[:space:]]+/, "", candidate); if (candidate == path || substr(candidate, 1, length(path) + 1) == path " ") {print $1; exit}}')" || true
    [[ -n "$app_pid" ]] && return 0
    sleep 0.2
  done
  return 1
}

if ! wait_for_launcher_pid 100; then
  # Fallback: the Electrobun x64 launcher (Zig) has crashed in
  # process.EnvMap.copy on macos-26-intel while copying the large inherited
  # CI environment. Relaunch the executable directly with a minimal env to
  # both side-step that bug and still verify bundle contents end to end.
  printf 'NOTE: open launch not visible; retrying direct exec with minimal env\n'
  env -i \
    HOME="$home" CFFIXED_USER_HOME="$home" TMPDIR="$apptmp" \
    STUDIO_USER_DATA_PATH="$userdata" SYNC_MODELS_ON_START=0 \
    PATH=/usr/bin:/bin:/usr/sbin:/sbin \
    "$exe_path" >>"$app_log" 2>&1 &
  if ! wait_for_launcher_pid 150; then
    pgrep -fl 'KIE STUDIO.app/Contents/MacOS' >>"$app_log" 2>/dev/null || true
    ps -axww -o pid=,command= | grep -F 'KIE STUDIO.app/Contents/MacOS/' >>"$app_log" 2>/dev/null || true
    for rep in $(find "$HOME/Library/Logs/DiagnosticReports" -name '*.ips' -mmin -5 2>/dev/null | head -n 3); do
      printf '\n--- crash report %s ---\n' "$rep" >>"$app_log"
      sed -n '1,120p' "$rep" >>"$app_log" 2>/dev/null || true
    done
    log show --style compact --last 3m --predicate 'processImagePath CONTAINS "KIE STUDIO"' 2>/dev/null |
      tail -n 60 >>"$app_log" || true
    fail "The copied app did not launch under the expected executable path"
  fi
fi

# The API server runs in a child process (bun) of the launcher, so a port is
# bound by a descendant PID, not $app_pid itself.
is_in_app_tree() {
  local pid="$1" depth=0 parent
  while [[ -n "$pid" && "$pid" != "1" && depth -lt 16 ]]; do
    [[ "$pid" == "$app_pid" ]] && return 0
    parent="$(ps -o ppid= -p "$pid" 2>/dev/null | tr -d '[:space:]')"
    [[ -z "$parent" || "$parent" == "$pid" ]] && break
    pid="$parent"
    depth=$((depth + 1))
  done
  return 1
}

port=""
listener_pid=""
for _ in {1..300}; do
  kill -0 "$app_pid" >/dev/null 2>&1 || fail "The launched app exited before binding a port"
  while IFS= read -r candidate_pid; do
    [[ -z "$candidate_pid" ]] && continue
    if is_in_app_tree "$candidate_pid"; then
      listener_pid="$candidate_pid"
      port="$(lsof -nP -a -p "$candidate_pid" -iTCP:8787-8806 -sTCP:LISTEN -Fn 2>/dev/null |
        awk '/^n/ {value=substr($0, 2); if (match(value, /:[0-9]+$/)) {print substr(value, RSTART + 1, RLENGTH - 1); exit}}')" || true
      [[ -n "$port" ]] && break
    fi
  done < <(lsof -nP -iTCP:8787-8806 -sTCP:LISTEN -t 2>/dev/null | sort -u)
  [[ -n "$port" ]] && break
  sleep 0.2
done
[[ -n "$port" ]] || fail "The launched app did not bind an API port"

health_url="http://127.0.0.1:${port}/api/health"
expected_catalog_time="$(jq -r '.syncedAt' "$catalog_path")"
attempt=0
until curl --fail --silent --show-error "$health_url" >"$health_log" 2>"$tmp_root/health-error.log" &&
  jq -e --arg version "$version" --arg syncedAt "$expected_catalog_time" \
    '.ok == true and .isDesktop == true and .hasKey == false and
     (.catalogSyncedAt == $syncedAt)' "$health_log" >/dev/null; do
  kill -0 "$app_pid" >/dev/null 2>&1 || fail "The launched app exited during startup"
  listener_pid="$(lsof -nP -iTCP:"$port" -sTCP:LISTEN -t 2>/dev/null | head -n 1 || true)"
  is_in_app_tree "$listener_pid" || fail "Health endpoint is owned by PID $listener_pid, outside the launched app tree ($app_pid)"
  attempt=$((attempt + 1))
  ((attempt < 120)) || fail "Health did not become valid at $health_url"
  sleep 0.5
done

listener_pid="$(lsof -nP -iTCP:"$port" -sTCP:LISTEN -t 2>/dev/null | head -n 1 || true)"
is_in_app_tree "$listener_pid" || fail "Health endpoint is not owned by the launched app"

models_url="http://127.0.0.1:${port}/api/models"
curl --fail --silent --show-error "$models_url" >"$models_log" || fail "GET /api/models failed"
jq -e '.data.models | length > 0' "$models_log" >/dev/null || fail "/api/models returned no models"
jq -e '.data.models | map(.id) as $ids |
  ["suno/music", "veo/generate", "market/elevenlabs-tts"] |
  all(. as $id | $ids | index($id) != null)' "$models_log" >/dev/null ||
  fail "/api/models is missing a dedicated workflow"

seeded_catalog="$userdata/catalog.json"
[[ -f "$seeded_catalog" ]] || fail "The desktop process did not seed a userData catalog"
expected_catalog_sha="$(shasum -a 256 "$catalog_path" | cut -d' ' -f1)"
actual_catalog_sha="$(shasum -a 256 "$seeded_catalog" | cut -d' ' -f1)"
[[ "$actual_catalog_sha" == "$expected_catalog_sha" ]] ||
  fail "Seeded catalog SHA-256 does not match the release catalog"

kill -0 "$app_pid" >/dev/null 2>&1 || fail "The app stopped responding after the DMG was detached"
printf 'macOS DMG smoke test passed. Logs: %s\n' "$log_dir"
