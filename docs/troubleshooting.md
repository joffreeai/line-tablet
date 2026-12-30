# Troubleshooting

For the coding agent. A command that fails prints an `error`, with a `code`, a `message`, an `action` and often `details`. Do what `action` says first: this page has what needs more than that. [When a send fails](../SKILL.md#when-a-send-fails), see `SKILL.md`. The errors of the second tool are on [the Mac app's page](mac-app.md#errors).

**User:** marks what only the user can do.

## The tablet does not start

Google's emulator needs the right to run a virtual computer. It says itself whether it has it: run the last line of [step 2](setup.md#2-install-androids-tools) for this system again, the one with `-accel-check`.

| It says | Why | Do |
|---|---|---|
| **On Linux:** `This user doesn't have permissions to use KVM (/dev/kvm).` | Your sandbox forbids it. Or the user is not in the group `kvm`, or has not logged in again since | Run it outside the sandbox. If it says the same there, **User:** `sudo gpasswd -a "$USER" kvm`, then log out of the computer and in again. If that does not help, restart it |
| `/dev/kvm is not found: VT disabled in BIOS or KVM kernel module not loaded`, or `KVM requires a CPU that supports vmx or svm` | Virtualization is off in the computer's firmware. Or this Linux is itself a virtual computer, and its host does not pass virtualization on | **User:** turn it on in the firmware (BIOS or UEFI). It is called VT-x with Intel, and SVM or AMD-V with AMD. For a virtual computer, turn on "nested virtualization" in its host |
| `error while loading shared libraries: libX11.so.6`, or in `details.said` of a command `Could not open libX11-xcb.so.1, give up` | A Linux without a desktop does not have these libraries | **User:** `sudo apt install libx11-6 libx11-xcb1` |
| **On Windows:** `Android Emulator hypervisor driver is not installed on this machine`, `WHPX is either not available or not installed.`, or something with `Hyper-V detected` | "Windows Hypervisor Platform" is off, or Windows has not restarted since it was turned on | **User:** the line for Windows in [Before you start](setup.md#before-you-start), and then a restart |
| `WHPX: No accelerator found`, or `Android Emulator requires an Intel or AMD processor with virtualization extension support.` | Virtualization is off in the computer's firmware. The Task Manager shows it: **Performance**, **CPU**, "Virtualization" | **User:** turn it on in the firmware, as above |
| `… is installed and usable.`, or on a Mac `Hypervisor.Framework …` | This part is in order | See below |

When that is in order, and a command still says `TABLET_START_FAILED`, the end of `details.said` tells why:

| It says | Why | Do |
|---|---|---|
| `Not enough space to create userdata partition. Available: 6754.43 MB …, need 9830.40 MB.` | For its first start, the tablet wants 10 GB free on the disk with the user's home folder | **User:** make room. Then run the command again |
| `Running multiple emulators with the same AVD is an experimental feature` | Something else has started this tablet already, such as Android Studio | End it there |
| `Available system RAM is not enough to run avd` | The memory is full | **User:** close some programs |

`TIMEOUT` means that the start took more than 8 minutes, so it was ended. The computer was too busy: try again when it is calmer.

## Setting up

| You see | Why | Do |
|---|---|---|
| `EPERM`, `Operation not permitted`, or no connection to `127.0.0.1` or to `dl.google.com` | Your sandbox forbids it | Run the command outside the sandbox, with the user's yes. Each later command needs that too |
| `UNSUPPORTED_PLATFORM` on a Mac with Apple silicon | This Node is made for Intel processors: `node -p process.arch` says `x64` | Install the one for Apple silicon (arm64) |
| `TABLET_TOOLS_MISSING`, with `…/cmdline-tools/latest/bin/android` | That folder is from before Google had this program | Rename `latest` to `old`, and do [step 2](setup.md#2-install-androids-tools) again |
| `TABLET_TOOLS_MISSING`, with something about Java | There is no Java, or one before 17. On a Mac, `/usr/bin/java` alone is none | Install one, as in [Before you start](setup.md#before-you-start). If it is in an unusual place, set `JAVA_HOME` to its folder |
| `TABLET_EXISTS` | The tablet is there already, maybe with LINE signed in | Don't delete it. [See where to go on](setup.md#where-to-go-on) |
| `LINE_PACKAGE_REFUSED`: `not signed with a certificate that LINE publishes` | The file is not LINE's own | Don't try to get around this. **User:** download the one of [step 4](setup.md#4-install-line) |
| `LINE_PACKAGE_REFUSED`: `no APK provides arm64-v8a native code` | It is a variant for other devices | **User:** as above |
| `LINE_PACKAGE_REFUSED`: `could not unpack archive`, or `apksigner verification failed` | The download is not whole | **User:** download it again |
| `TABLET_FAILED`, with `INSTALL_FAILED_VERSION_DOWNGRADE` | The LINE on the tablet is newer than this one | Keep the newer one |

## Signing in

| You see | Why | Do |
|---|---|---|
| The link does not open | It opens on this computer only, and only while `line-tablet sign-in` runs | Run it again, in the background, and give the user the new link |
| The page says "Starting the tablet" for a long time | The computer is busy | Wait. When the tablet gives no answer for two minutes, the page says so, and the command ends with the reason |
| "Still there?" | LINE has made 40 codes, and nobody has scanned one | **User:** click the button |
| LINE on the phone refuses | **Allow login** is off there | **User:** turn it on, as in [step 5](setup.md#5-sign-in) |
| LINE on the phone says that the code is not valid | It has just changed, as it does every 30 seconds | **User:** scan the one that the page shows now |
| The page shows a number, but the phone does not ask for one | LINE on the phone has missed it | **User:** close LINE on the phone, open it again, and scan the code once more |
| The page shows LINE's screen in place of a code | LINE wants something more, such as a number on the phone | **User:** do what it says there, on the phone |
| LINE is gone from the user's Android tablet | LINE allows one Android device besides the phone | The user chooses which of the two has it |

## Reading and sending

| You see | Why | Do |
|---|---|---|
| `CHAT_NOT_FOUND`, but the chat is there on the phone | The title is not exactly the same: a space, an emoji, or a name that the user gave this friend | Take the title from `line-tablet list-chats --query`, to the letter |
| `CHAT_AMBIGUOUS` | Two chats or friends have this title | Use `--id` or `--link`. Or the user gives one of the two another name in LINE on the phone |
| Messages are missing | The tablet has only those from two weeks before the sign-in on. Or it was off, and LINE is still fetching the new ones | Look again after a minute. For older ones, the user looks on the phone, or on a Mac you use [`line-desktop`](mac-app.md) |
| `TABLET_OFFLINE` | The computer is offline, or something such as a VPN keeps the tablet from the internet | See that the computer is online, run `line-tablet stop`, and try again. If it comes again, the user turns the VPN off for a try |
| `TABLET_SCREEN`, again and again | LINE shows something new: a notice, or a screen of another version | Look at the picture in `details.screenshot`. If LINE says that this version has ended, see [A newer LINE](setup.md#later). Otherwise the program needs a change: send a report, or repair it by the rules in [AGENTS.md](../AGENTS.md) |
| `TABLET_FAILED` or `TIMEOUT`, again and again | The computer is too busy, or the tablet hangs | Run `line-tablet stop`, and try again |
| `LOG_DIR_NOT_IGNORED` | The folder is in a Git repository, and Git would keep what is in it | Take a folder outside, such as `~/line-tablet-log` |

## Still stuck

Open a [setup report](https://github.com/joffreeai/line-tablet/issues/new?template=setup-report.md) with the `code`, the `message` and the `details`, if the user agrees. Everybody can read it. So first take out names, titles of chats, words from messages, LINE IDs, phone numbers and private paths, and never add a picture of LINE.
