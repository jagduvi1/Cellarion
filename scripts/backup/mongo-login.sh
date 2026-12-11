# shellcheck shell=bash
#
# Sourced by backup.sh and restore.sh. Lets the three Mongo tools they run in
# the database container log in when MONGO_USER is set in backup.env; with it
# blank every call is the plain one a database without access control needs.
#
# The password never appears on a command line (a process list shows those):
# it enters the container as an environment variable, and from there
#   - mongodump / mongorestore read it from their --config file, a pipe;
#   - mongosh, which has no such file, logs in inside its --eval script.

MONGO_USER="${MONGO_USER:-}"
MONGO_PASSWORD="${MONGO_PASSWORD:-}"
MONGO_AUTH_DB="${MONGO_AUTH_DB:-admin}"
if [ -n "$MONGO_USER" ] && [ -z "$MONGO_PASSWORD" ]; then
  echo "MONGO_USER is set but MONGO_PASSWORD is empty — set both in backup.env, or neither." >&2
  exit 1
fi
# `docker exec -e NAME` copies NAME from this script's environment.
export MONGO_USER MONGO_PASSWORD MONGO_AUTH_DB
MONGO_LOGIN_ENV=(-e MONGO_USER -e MONGO_PASSWORD -e MONGO_AUTH_DB)

# First statement of a mongosh --eval script (see MONGO_LOGIN_ENV).
# shellcheck disable=SC2034  # read by the scripts that source this file
MONGO_SHELL_LOGIN_JS='if (process.env.MONGO_USER) { db.getSiblingDB(process.env.MONGO_AUTH_DB).auth(process.env.MONGO_USER, process.env.MONGO_PASSWORD); }'

# mongo_tool <mongodump|mongorestore> [args…]
# Runs the tool in $MONGO_CONTAINER; stdin and stdout pass through, so an
# archive can be piped in or out exactly as without a login.
mongo_tool() {
  local tool="$1"; shift
  if [ -z "$MONGO_USER" ]; then
    docker exec -i "$MONGO_CONTAINER" "$tool" "$@"
    return
  fi
  # The tools' config file is YAML; a single-quoted scalar takes any password
  # once each ' in it is doubled. The here-document hands the file over on
  # descriptor 3 without the value being expanded a second time.
  MONGO_TOOLS_CONFIG="password: '${MONGO_PASSWORD//\'/\'\'}'" \
  docker exec -i -e MONGO_TOOLS_CONFIG "$MONGO_CONTAINER" sh -c '
    tool="$1"; shift
    exec "$tool" --config /dev/fd/3 "$@" 3<<EOF
$MONGO_TOOLS_CONFIG
EOF
  ' sh "$tool" --username "$MONGO_USER" --authenticationDatabase "$MONGO_AUTH_DB" "$@"
}
