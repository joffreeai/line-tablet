#!/bin/bash
# Makes a Debian or Ubuntu that has only its base system ready for docs/setup.md: a user with sudo runs the guide's own
# lines for it. Then setup-guide.js goes through the rest. Only for a container: .github/workflows/test.yml runs it.
set -euo pipefail

apt-get update
apt-get install --yes sudo
groupadd --non-unique --gid "$(stat --format %g /dev/kvm)" kvm # it is there wherever a kernel has /dev/kvm
useradd --create-home anna
echo 'anna ALL=(ALL) NOPASSWD: ALL' > /etc/sudoers.d/anna

# Each time as if anna had just logged in.
as_anna() { sudo --login --user anna env CI=true PATH="/node/bin:$PATH" bash -c "$1"; }

line=$(grep '^sudo apt install ' /repo/docs/setup.md)
as_anna "${line/apt install/apt install --yes}"
as_anna "$(grep '^sudo gpasswd ' /repo/docs/setup.md)"
as_anna 'node /repo/test/live/setup-guide.js'
