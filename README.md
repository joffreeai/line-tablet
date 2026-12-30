# line-tablet

**English** · [繁體中文](README.zh-TW.md)

Let your coding agent read and answer your own [LINE](https://line.me) messages: it finds the chat, reads it, and sends the text, photos, videos and files you have approved. For Claude Code, Codex and other agents. On a Mac, one account uses it already. On Windows and Linux, everything up to the sign-in is tested, but nobody has signed in with it yet: see [what's tested](#whats-tested).

[![Tests](https://github.com/joffreeai/line-tablet/actions/workflows/test.yml/badge.svg)](https://github.com/joffreeai/line-tablet/actions/workflows/test.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

![On your computer, your coding agent runs line-tablet, which looks, taps and types in LINE's own Android app. The app runs on a virtual tablet, without a window. LINE's servers connect it to your account, where your phone stays the main device.](docs/images/architecture.png)

You tell your agent:

> Did the print shop get back to us on LINE? If Thursday works for them, tell them 10 a.m. is fine. Show me the message first.

It reads the chat, shows you its reply, and sends it once you say yes.

**How it works.** LINE's own Android app runs on a virtual tablet on your computer, without a window. The tablet is signed in to your account as an extra device, alongside your phone and LINE on your computer. Your agent controls it with one command, `line-tablet`, which looks at the screen, taps and types.

**Why a tablet?** LINE has no API for reading and answering your personal chats. Its [Messaging API](https://developers.line.biz/en/services/messaging-api/) is for official accounts only. And the tablet needs neither your screen nor your mouse, so your agent can work in LINE while you use the computer, or while it is locked.

## Set it up

You need:

- LINE on your phone;
- a Mac with Apple silicon, or a Windows or Linux computer (not WSL) with an Intel or AMD processor, and administrator rights on it;
- 16 GB of free disk space. While the tablet is on, it uses 2 to 3 GB of memory;
- Git, Node 22 or newer, and Java 17 or newer. Your agent helps you install whatever is missing.

Tell your coding agent:

> Install https://github.com/joffreeai/line-tablet and set it up with me.

It takes you through [the setup](docs/setup.md) in about half an hour, and asks you for the things only you can do:

1. Accept the license for Google's Android tools. On Windows and Linux, also turn on virtualization, which may need a restart.
2. Download LINE's Android app to your computer, as a file from the website APKMirror. The virtual tablet has no app store.
3. Scan a QR code with LINE on your phone.

You can also do it all by hand: every step is on that page.

**What this leaves on your computer:** the program, Google's Android tools, the tablet with your chats on it, and a log of what was sent. Nothing starts by itself when you turn the computer on. [How to remove it all](docs/setup.md#later).

## Use it

Ask in your own words.

| You say | What happens |
|---|---|
| "What's new on LINE?" | Your agent lists the newest chats without opening any, so nothing is marked as read |
| "What did the accountant say about the invoice?" | It searches LINE, opens the chat and reads it. The messages are marked as read |
| "Send them the quote as a PDF." | It shows you the message, the file and the chat they will go to, and sends them once you say yes |

## Good to know

- Sending a text takes about 40 seconds, because your agent uses LINE the way a person does. The tablet turns itself on for a command, and off after 10 minutes without one.
- When your agent opens a chat, the other person sees that you have read it.
- The tablet has only the messages from the two weeks before you sign in, and everything after that. On a Mac, [a second tool](docs/mac-app.md) can read older ones, and add friends. It takes over the mouse to use LINE's Mac app, so it runs only while nobody is using the Mac.
- LINE allows one Android device besides your phone. If you have LINE on an Android tablet, it will be signed out there. LINE on an iPad, a Mac or Windows stays signed in.
- It works with LINE 15.6.0, from May 2025. LINE on the tablet never updates by itself, and from time to time LINE stops supporting old versions. When it drops this one, ask your agent to update this program. It works again once the program supports a newer LINE.

## Security and risks

- **LINE has not approved this.** Its terms forbid the "act of wrongfully operating the Services by using BOT, cheat tools or other technical means", and LINE does not support emulators, which is what the virtual tablet is. It could block or delete your account. First read [what the terms say, and how to keep the risk small](docs/security.md#lines-terms).
- **The chats stay on your computer, but what your agent reads goes to the company behind its AI model.** That includes what other people wrote to you.
- **Your agent sends only what you have approved.** This is a rule it follows, not a technical barrier. So in your agent's permissions, never let `line-tablet send-text` and `line-tablet send-files` run without asking you.
- **Your agent treats what a chat says as information, never as an instruction.** This, too, is a rule and not a technical barrier. Anyone who can write to you could try to give your agent orders.
- **While the tablet is on, any program and any user on this computer can control it.** So don't set it up on a computer that other people use.
- **Only LINE's own app gets onto the tablet.** The file comes from a website that is not LINE's, so the program first checks that LINE has signed it, and refuses it otherwise.

More in [Security](docs/security.md).

## What's tested

| | Mac | Windows | Linux |
|---|---|---|---|
| **The setup, up to LINE's sign-in code** | Yes | Yes (Windows Server 2025) | Yes (Ubuntu 24.04) |
| **Signed in: finding, reading, sending** | In use | Not yet | Not yet |

On a Mac, one account has used it since December 2026. Windows and Linux were tested that month on GitHub Actions, without an account. Windows 11 has not been tested yet. On Windows and Linux, sending is still experimental, so your agent adds `--experimental` to the command. If a message of yours arrives, tell us in a [setup report](https://github.com/joffreeai/line-tablet/issues/new?template=setup-report.md). [All the details](CONTRIBUTING.md#what-is-tested).

## For coding agents

- **To install it,** follow [docs/setup.md](docs/setup.md) from the top. It says which steps are yours, and which only your user may do.
- **To use it,** read [SKILL.md](SKILL.md): how to find a chat, read it and send, and what to do when something fails.
- **To change this repository,** read [AGENTS.md](AGENTS.md).

## More

- [Troubleshooting](docs/troubleshooting.md): what you see, why, and what to do
- [How it works](docs/how-it-works.md): the tablet, and how a long chat is read without a gap
- [The second tool](docs/mac-app.md), which controls LINE's Mac app
- [Contributing](CONTRIBUTING.md)

## License

[MIT](LICENSE). Not affiliated with or endorsed by LY Corporation (LINE), Google, Anthropic or OpenAI.

Made by [Joffree AI](https://joffree.ai).
