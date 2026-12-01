#!/usr/bin/env bash
set -euo pipefail

# Playwright invokes apt through sudo, which clears APT_CONFIG.
# A job-local drop-in reaches both apt update and apt install.
test -s /usr/share/keyrings/ubuntu-archive-keyring.gpg
sources=$(sudo mktemp /etc/apt/vibecore-browser-XXXXXXXX.list)
config=$(sudo mktemp /etc/apt/apt.conf.d/zz-vibecore-browser-XXXXXXXX.conf)
echo "sources=$sources" >> "$GITHUB_OUTPUT"
echo "config=$config" >> "$GITHUB_OUTPUT"
# https://ubuntu.com/project/docs/how-ubuntu-is-made/concepts/package-archive/
# Ubuntu documents both names as the primary archive. Keep security first;
# APT itself retries a failed acquisition against the second official origin.
printf '%s\tpriority:%s\n' https://security.ubuntu.com/ubuntu 1 https://archive.ubuntu.com/ubuntu 2 |
  sudo tee "${sources}.mirrors" >/dev/null
sed "s|https://security.ubuntu.com/ubuntu |mirror+file:${sources}.mirrors |" .github/scripts/browser-noble.list |
  sudo tee "${sources}.canonical" >/dev/null
sudo chmod 0644 "${sources}.mirrors" "${sources}.canonical"
sudo install -m 0644 "${sources}.canonical" "$sources"
printf 'Dir::Etc::sourcelist "%s";\nDir::Etc::sourceparts "-";\nAPT::Update::Error-Mode "any";\n' "$sources" | sudo tee "$config" >/dev/null
# Retry an idle HTTPS transfer inside the existing install-deps watchdog.
if [[ "${BROWSER_APT_RETRY_STALLS:-}" == 1 ]]; then
  printf '%s\n' 'Acquire::https::Timeout "30";' 'Acquire::Retries "1";' | sudo tee -a "$config" >/dev/null
fi
sudo chmod 0644 "$config"
