FROM ubuntu:24.04@sha256:b70dd3c4c01054b2d52f59986b17a9b070612a0a8eee1bc8a8dde885bd120e18
ENV DEBIAN_FRONTEND=noninteractive
RUN set -eu; \
    test "$(dpkg --print-architecture)" = amd64; \
    apt-get update; \
    apt-get install -y --no-install-recommends ca-certificates curl git xz-utils fonts-liberation; \
    fetch() { \
        curl -fsSL --proto '=https' --proto-redir '=https' --retry 3 "$1" -o "$2" || return 1; \
        printf '%s  %s\n' "$3" "$2" | sha256sum --check --strict -; \
    }; \
    verify_deb() { \
        test "$(dpkg-deb -f "$1" Package)" = "$2" && \
        test "$(dpkg-deb -f "$1" Version)" = "$3" && \
        test "$(dpkg-deb -f "$1" Architecture)" = amd64; \
    }; \
    fetch https://nodejs.org/dist/v24.22.1/node-v24.22.1-linux-x64.tar.xz /tmp/node.tar.xz 6c172a9ab6718f7b801fb5a7bd486af2ee5e32758086a04b84fcce2aa77095e6; \
    fetch https://github.com/PowerShell/PowerShell/releases/download/v7.6.10/powershell_7.6.10-1.deb_amd64.deb /tmp/powershell.deb 81a5a944702b116ea74c88b01ba5f1f46b1cd7c42c36d85e1bae90de1230b4d1; \
    fetch https://dl.google.com/linux/chrome/deb/pool/main/g/google-chrome-stable/google-chrome-stable_159.0.8154.112-1_amd64.deb /tmp/chrome.deb 41145cd1d7b45a1e6138cb5dd57af3ceadd500693c011638c9befc8be8cede84; \
    verify_deb /tmp/powershell.deb powershell 7.6.10-1.deb; \
    verify_deb /tmp/chrome.deb google-chrome-stable 159.0.8154.112-1; \
    tar -xJf /tmp/node.tar.xz --strip-components=1 -C /usr/local; \
    printf 'repo_add_once="false"\nrepo_reenable_on_distupgrade="false"\n' > /etc/default/google-chrome; \
    apt-get install -y --no-install-recommends /tmp/powershell.deb /tmp/chrome.deb; \
    rm -f /tmp/node.tar.xz /tmp/powershell.deb /tmp/chrome.deb; \
    rm -rf /var/lib/apt/lists/*; \
    test "$(node --version)" = v24.22.1; \
    pwsh -NoProfile -Command 'if ($PSVersionTable.PSVersion.ToString() -ne "7.6.10") {exit 1}'; \
    test "$(google-chrome --product-version)" = 159.0.8154.112
USER ubuntu
WORKDIR /home/ubuntu
CMD ["node","--version"]
