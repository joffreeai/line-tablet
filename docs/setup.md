# Set up

For a coding agent that sets this up with its user, on a Mac, Windows or Linux. It takes about half an hour, and most of that is downloads. First install [what it needs](#before-you-start), then do six steps: [get the program](#1-get-the-program), [install Android's tools](#2-install-androids-tools), [make the tablet](#3-make-the-tablet), [install LINE](#4-install-line), [sign in](#5-sign-in), and [try it](#6-try-it).

- **Do the steps in their order, one at a time.** Say in a sentence what each is for. A step is over when what stands behind **Done when** is true: check it before you begin the next one.
- **Agent:** marks what you do. **User:** marks what only the user may do: ask for it, and wait until it is done. When a command needs `sudo` or an administrator, the user runs it.
- **Speak the user's language.** What this program prints is in English, so say what it means. The settings on the user's screen have names in their language: [here they are in Traditional Chinese](#names-in-traditional-chinese).
- **After a restart, or in a new session,** see [where to go on](#where-to-go-on).

In these steps, `line-tablet` stands for this. It is the same in bash, zsh, PowerShell and Git Bash:

```
node "$HOME/.agents/skills/line-tablet/bin/line-tablet"
```

Each of its commands prints one JSON object. When `ok` is `false`, `error.action` says what to do. Some commands take minutes, so give them your shell's longest time limit, or run them in the background.

## Can it work here?

**Agent:** find out before you install anything. In these cases, stop, and tell the user why:

- **The processor is another one.** A Mac needs Apple silicon (`uname -sm` says `Darwin arm64`). Linux and Windows need an Intel or AMD processor (`uname -sm` says `Linux x86_64`, or `$env:PROCESSOR_ARCHITECTURE` in PowerShell `AMD64`).
- **You run in the cloud or in a container,** and not on the user's own computer. The tablet keeps the user's chats where it runs. The user needs an agent on their own computer.
- **You run in WSL,** the Linux inside Windows (`uname -r` says `microsoft`). It is not tested. The user needs an agent in Windows itself.
- **There is too little room.** It needs 16 GB free on the disk. When it is set up, it takes some 8 GB of them. While the tablet is on, it takes 2 GB of memory on a Mac, and 3 GB on Windows and Linux.
- **Other people use this computer too.** While the tablet is on, [every program and user of the computer can work it](security.md#on-your-computer).

And three things may be in the way. Ask the user about them:

- **LINE on an Android tablet.** LINE allows an account one Android device beside the phone. If the user has LINE on an Android tablet, or on a second Android phone, that one gets signed out. LINE on an iPad, a Mac or Windows stays signed in.
- **LINE's terms.** LINE does not support emulators, and its terms let it close an account that is used in a way it does not allow. Show the user [what they say](security.md#lines-terms), and let them decide.
- **Your sandbox.** Codex, for one, runs your commands without the network, and lets them write only inside the project. These steps need the network, `127.0.0.1` and, on Linux, `/dev/kvm`. They write into the system's temporary folder and, in the user's home folder, into `.agents`, `.claude`, `.android` and the folder of Android's tools. Each later command of `line-tablet` needs the same. Ask the user to approve them.

## Where to go on

**Agent:** run `line-tablet list-chats --limit 1`. It opens no chat, and changes nothing.

| What it says | Go on with |
|---|---|
| There is no `node`, or no such file | [Before you start](#before-you-start), and then step 1 |
| `NODE_TOO_OLD` | [Before you start](#before-you-start): a newer Node |
| `UNSUPPORTED_PLATFORM` | [It can't work here](#can-it-work-here) |
| `TABLET_TOOLS_MISSING` | [Step 2](#2-install-androids-tools) |
| `TABLET_MISSING` | [Step 3](#3-make-the-tablet) |
| `TABLET_NO_LINE` | [Step 4](#4-install-line) |
| `TABLET_SIGNED_OUT` | [Step 5](#5-sign-in) |
| `"ok": true`, with a chat | [Step 6](#6-try-it) |
| Something else | [Troubleshooting](troubleshooting.md) |

## Before you start

**Agent:** check what is there, and install the rest, but for what the table gives to the **User**. When an installer asks something, the user answers.

| Needed | On a Mac | On Windows | On Debian and Ubuntu |
|---|---|---|---|
| **Git.** `git --version` | **User:** a window asks to install the command line developer tools. Click **Install** | `winget install Git.Git` | The line below |
| **Node 22** or newer. `node --version` | `brew install node`, or its installer from [nodejs.org](https://nodejs.org/en/download) | `winget install OpenJS.NodeJS.LTS` | As [nodejs.org](https://nodejs.org/en/download) says. The one that `apt` has is new enough on Ubuntu 26.04, but not on Ubuntu 24.04 and Debian 13 |
| **Java 17** or newer. `java -version` | `brew install openjdk`. After that, `java` still says that there is none, but `line-tablet` finds it. Or the installer from [adoptium.net](https://adoptium.net) | `winget install EclipseAdoptium.Temurin.21.JRE` | The line below |
| **curl, unzip,** and two libraries: **libX11** for Google's emulator, **libatomic** for Node 26 | They are there | It needs no more | The line below |
| **The right to run a virtual computer** | It is there | **User:** see below | **User:** see below |

On Windows, only a new terminal finds a program that was just installed. In PowerShell, this line has the same effect:

```powershell
$env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')
```

**User, on Debian and Ubuntu:** this line installs all of it but Node. Other systems have the same under other names.

```bash
sudo apt install git curl unzip default-jre-headless libx11-6 libatomic1
```

**User, on Windows:** press Windows+X, choose **Terminal (Admin)**, and click **Yes** when Windows asks. Run the line below there. It turns on "Windows Hypervisor Platform", a part of Windows that lets a virtual computer use the processor directly. Then Windows asks whether to restart the computer: save your work first, and answer `Y`.

```powershell
Enable-WindowsOptionalFeature -Online -All -FeatureName HypervisorPlatform
```

**User, on Linux:** if `[ -w /dev/kvm ] && echo yes` does not say `yes`, run this line. Then log out of the computer and in again.

```bash
sudo gpasswd -a "$USER" kvm
```

If there is no `/dev/kvm` at all, virtualization is off in the computer's firmware (BIOS or UEFI). Only the user can turn it on there. It is called VT-x with Intel, and SVM or AMD-V with AMD. A Linux that is itself a virtual computer has it only when its host passes it on.

**Done when** `git --version` answers, `node --version` says 22 or newer, and `java -version` says 17 or newer (after `brew`, `/opt/homebrew/opt/openjdk/bin/java -version`). Step 2 checks the virtual computer.

## 1. Get the program

**Agent:** clone it into this folder. Codex and other agents find the skill there.

```bash
git clone https://github.com/joffreeai/line-tablet "$HOME/.agents/skills/line-tablet"
```

If you cloned it somewhere else already, move that clone here instead. If the user has Claude Code, link it for that one too. On a Mac or Linux:

```bash
mkdir -p ~/.claude/skills && ln -sfn ~/.agents/skills/line-tablet ~/.claude/skills/line-tablet
```

On Windows, in PowerShell:

```powershell
New-Item -ItemType Directory -Force "$HOME/.claude/skills"
New-Item -ItemType Junction "$HOME/.claude/skills/line-tablet" -Target "$HOME/.agents/skills/line-tablet"
```

**Done when** `line-tablet help` prints its commands. For Claude Code, `~/.claude/skills/line-tablet/SKILL.md` is there too.

## 2. Install Android's tools

They are Google's own, and free. The download is 1.4 GB on a Mac, and 2.2 GB on Windows and Linux.

**User:** read [the licence of Android's tools](https://developer.android.com/studio/terms), and say whether you accept it. The next command accepts it for you, without asking.

**Agent:** run the lines for this system, all together. They put the tools where Android Studio has them too, so what is there already stays. They can be run twice without harm.

**On a Mac:**

```bash
sdk="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
tools="$sdk/cmdline-tools"
if [ ! -e "$tools/latest" ]; then
  mkdir -p "$tools"
  curl -fLo "$tools/tools.zip" https://dl.google.com/android/repository/commandlinetools-mac_arm64-17093898_latest.zip
  unzip -qo "$tools/tools.zip" -d "$tools" && mv "$tools/cmdline-tools" "$tools/latest" && rm "$tools/tools.zip"
fi
"$tools/latest/bin/android" --no-metrics --sdk="$sdk" sdk install platform-tools emulator "build-tools;36.1.0" "system-images;android-34;default;arm64-v8a"
"$sdk/emulator/emulator" -accel-check
```

**On Linux:**

```bash
sdk="${ANDROID_HOME:-$HOME/Android/Sdk}"
tools="$sdk/cmdline-tools"
if [ ! -e "$tools/latest" ]; then
  mkdir -p "$tools"
  curl -fLo "$tools/tools.zip" https://dl.google.com/android/repository/commandlinetools-linux-17093898_latest.zip
  unzip -qo "$tools/tools.zip" -d "$tools" && mv "$tools/cmdline-tools" "$tools/latest" && rm "$tools/tools.zip"
fi
"$tools/latest/bin/android" --no-metrics --sdk="$sdk" sdk install platform-tools emulator "build-tools;36.1.0" "system-images;android-34;google_apis;x86_64"
"$sdk/emulator/emulator" -accel-check
```

**On Windows, in PowerShell:**

```powershell
$sdk = if ($env:ANDROID_HOME) { $env:ANDROID_HOME } else { "$env:LOCALAPPDATA\Android\Sdk" }
$tools = "$sdk\cmdline-tools"
if (-not (Test-Path "$tools\latest")) {
  New-Item -ItemType Directory -Force $tools | Out-Null
  curl.exe -fLo "$tools\tools.zip" https://dl.google.com/android/repository/commandlinetools-win-17093898_latest.zip
  & "$env:SystemRoot\System32\tar.exe" -xf "$tools\tools.zip" -C $tools
  Rename-Item "$tools\cmdline-tools" latest
  Remove-Item "$tools\tools.zip"
}
& "$tools\latest\bin\android.exe" --no-metrics "--sdk=$sdk" sdk install platform-tools emulator "build-tools;36.1.0" "system-images;android-34;google_apis;x86_64"
& "$sdk\emulator\emulator.exe" -accel-check
```

- **It says that there is no `android`:** an older `latest` is there, from Android Studio for example. Rename that folder to `old`, and run the lines again.
- **On Windows it says `Cannot convert VM option string`:** the name of the user's folder has letters, such as Chinese ones, that this Windows does not take in its programs' settings. Google's tool can't run there. The user needs a Windows account whose name has only the letters A to Z.

**Done when** the last line's answer names what runs the virtual computer: `Hypervisor.Framework` on a Mac, `KVM (version 12) is installed and usable.` on Linux, `WHPX(10.0.26100) is installed and usable.` on Windows, or the same with other numbers. If it says something else, see [Troubleshooting](troubleshooting.md#the-tablet-does-not-start).

## 3. Make the tablet

**Agent:** run `line-tablet create`. It makes a virtual tablet with Android, starts it for the first time, and sets it up. No window opens. It takes a minute on a Mac and on Linux, and up to five on Windows.

**Done when** it says `"ok": true`.

## 4. Install LINE

The tablet has no app store, so LINE comes from a file.

**User:** download **LINE 15.6.0** in a browser, from [its page on APKMirror](https://www.apkmirror.com/apk/line-corporation/line/line-calls-messages-15-6-0-release/). There is one variant, a bundle for `arm64-v8a + armeabi-v7a`. You need the file only, and not the app that the page offers for installing it. Then tell your agent where the file is.

This program knows the screens of that version, of May 2025. It is not tested with a newer one.

**Agent:** run `line-tablet install --from "/path/to/the/file.apkm"`. It takes an `.apkm`, `.xapk`, `.apks` or `.apk` file, or a folder with them. It doesn't matter where the file comes from: before anything is installed, Google's tool checks that LINE itself has signed each part, by [the certificates that LINE publishes](https://line.me/.well-known/assetlinks.json).

**Done when** it says `"ok": true` and `"line": "15.6.0"`.

## 5. Sign in

The tablet becomes a second device of the user's LINE account, as LINE on a computer is one. The phone stays the main device.

**Agent:** run `line-tablet sign-in` in the background. It prints a link at once, and ends when LINE is signed in. Give the user that link. It opens on this computer only.

**User:**
1. On the phone, in LINE, open **Home**, the settings, **Account**, and see that **Allow login** is on.
2. Open the link, and wait for the code: a minute or two, or up to three on Windows. It changes every 30 seconds.
3. In LINE on the phone, tap the scan icon in the search box, scan the code, and tap **Log in**.
4. If the phone asks for a number, type the one that the page shows, within three minutes. Then tick the box, and tap **Verify**.

**When the user sits at another computer,** for example because this one is a server: run `line-tablet sign-in --port 8765` here. The user runs `ssh -L 8765:127.0.0.1:8765 THIS-COMPUTER` there, and opens the link there.

**When the user can't do it now,** stop the command. As long as it runs, no other one can use the tablet.

**Done when** the command ends with `"status": "signed-in"`.

## 6. Try it

**Agent:** run `line-tablet list-chats --limit 5`. It opens no chat, so nothing is marked as read. Ask the user whether these are the newest chats on the phone too. The tablet has only the messages from two weeks before the sign-in on, so an older chat shows here without its last message.

Then ask whether you may send a test to the user's own chat with themselves, **Keep Memo**. On a Mac:

```bash
line-tablet send-text --chat "Keep Memo" --text "A test from the tablet" --key "set-up-test-1" --log-dir "$HOME/line-tablet-log"
```

On Linux, add `--experimental`: nobody has sent a message from there yet, or told us. On Windows add that too, and give the text in a file:

```powershell
Set-Content -Encoding utf8 "$HOME\set-up-test.txt" "A test from the tablet"
line-tablet send-text --chat "Keep Memo" --text-file "$HOME\set-up-test.txt" --key "set-up-test-1" --log-dir "$HOME\line-tablet-log" --experimental
```

If it says `CHAT_NOT_FOUND`, the user writes something into Keep Memo on the phone first.

**User:** look on the phone whether the message is there.

**Done when** the command says `"status": "sent"`, and the user sees the message.

**Agent:** then tell the user these things:

- They can ask in their own words, such as "Did the print shop answer on LINE?" [SKILL.md](../SKILL.md) tells you how to do it.
- You send only what they have approved.
- When you open a chat, its messages count as read, and the other person can see that.
- The chats stay on this computer, but what you read of them goes to the maker of your AI model.
- **On Windows and Linux:** they are among the first who got this far. A [setup report](https://github.com/joffreeai/line-tablet/issues/new?template=setup-report.md) lets `--experimental` go for everybody. Write one only if they want that, and show it to them before it goes out.

## Names in Traditional Chinese

For a user whose phone and computer are set to 繁體中文. LINE on the tablet stays in English, because this program reads its words. So Keep Memo keeps its English name in your commands.

| In these steps | On the user's screen |
|---|---|
| In LINE on the phone: **Home**, the settings, **Account**, **Allow login** | 「主頁」>「設定」>「我的帳號」>「允許自其他裝置登入」 |
| The code, the scan icon | 「行動條碼」、搜尋欄裡的掃描圖示 |
| **Log in** | 「登入」 |
| The number that the phone asks for, and **Verify** after it | 「認證碼」、「用戶確認」 |
| Main device, sub device | 「主要裝置」、「追加裝置」 |
| **Devices**, the list of the devices that are signed in | 「登入中的裝置」 |
| Keep Memo | 「Keep筆記」 |
| **Terminal (Admin)**, after Windows+X | 「終端機 (系統管理員)」. The words differ a little between versions of Windows |

## Later

- **Update this program:** `git -C "$HOME/.agents/skills/line-tablet" pull --ff-only`. The tablet stays as it is.
- **LINE signed the tablet out,** as it does with a device that is not used for long: do [step 5](#5-sign-in) again.
- **A newer LINE.** LINE on the tablet never updates by itself. From time to time LINE ends old versions: in November 2026, those before 14.4.6. When it ends this one, update this program first, and see here which version it knows then. `line-tablet install --from` puts a newer one over the old one, and LINE stays signed in.
- **Another computer:** do all the steps there. LINE allows one Android device beside the phone, so the tablet here is signed out then.
- **Remove it all:**
  1. **User:** in LINE on the phone, open **Home**, the settings, **Account**, **Devices**, and sign the tablet out. It is called `Android SDK built for arm64` or `sdk_gphone64_x86_64`.
  2. **Agent:** run `line-tablet stop`. Then delete the tablet with LINE and its chats: `line-tablet.avd` and `line-tablet.ini` in `~/.android/avd`.
  3. Delete `~/.agents/skills/line-tablet`, the link in `~/.claude/skills`, and the folder `line-tablet` in the system's temporary folder (on Linux in `~/.local/state`).
  4. The folders that you gave with `--log-dir` hold the log of what was sent, and maybe pictures of chats. Ask the user what to do with them.
  5. If nothing else needs them, also remove Android's tools (the folder in `$sdk` of step 2), what is left of `~/.android`, and Java and Node.
