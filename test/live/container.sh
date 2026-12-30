#!/bin/bash
# Goes through docs/setup.md on a Debian or Ubuntu that has only its base system, as a user with sudo: first the guide's
# own lines for what it needs, and then setup-guide.js. Only for a container: .github/workflows/test.yml runs it.
set -euo pipefail

apt-get update
apt-get install --yes sudo
groupadd --non-unique --gid "$(stat --format %g /dev/kvm)" kvm # it is there wherever a kernel has /dev/kvm
useradd --create-home anna
echo 'anna ALL=(ALL) NOPASSWD: ALL' > /etc/sudoers.d/anna

# Runs the guide's line that begins like this, as if anna had just logged in. Nobody is here to answer apt.
as_anna() {
  line=$(grep "^$1" /repo/docs/setup.md)
  sudo --login --user anna bash -c "${line/apt install/apt install --yes}"
}

. /etc/os-release
as_anna 'sudo apt update '
[ "$VERSION_ID" = 26.04 ] || as_anna 'curl .*nodesource' # the guide says that its own Node is new enough
as_anna 'sudo apt install nodejs$'
as_anna 'sudo gpasswd '
sudo --login --user anna env CI=true node /repo/test/live/setup-guide.js
