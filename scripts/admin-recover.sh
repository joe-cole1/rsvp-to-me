#!/bin/sh
# Prints a one-time administrator recovery code. Works from any folder and from
# a root shell such as a container manager's terminal. The image links it as
# /usr/local/bin/admin-recover; source installs run scripts/admin-recover.sh.
set -eu

app_dir=$(CDPATH='' cd -- "$(dirname -- "$(readlink -f -- "$0")")/.." && pwd)
cd "$app_dir"
exec node --import tsx scripts/admin-recover.ts "$@"
