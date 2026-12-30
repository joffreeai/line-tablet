# Security

Your LINE holds what you wrote, and what other people wrote to you. This page says who can see it once this program is set up, what keeps a wrong message from going out, and [what LINE's terms say](#lines-terms) about programs like this one.

## Who gets to see it

- **The maker of your agent's AI model.** What your agent reads goes there: the titles of chats, the messages, the pictures of the screen. That is so with all that an agent reads, but here it includes what other people wrote to you.
- **Nobody else through this program.** It has no server and collects nothing, and it tells Google's tools to report nothing either (`--no-metrics`). LINE's app talks to LINE's servers, as on your phone. The Android on the tablet talks to Google's, as every Android does.

## On your computer

- **The chats are in the tablet's files,** in `~/.android/avd/line-tablet.avd`. Every program that runs as you can read them, and so can whoever gets hold of the disk or of a backup. Encrypt both.
- **The log is in the folder that your agent names with `--log-dir`,** such as `~/line-tablet-log`. Its file `line-sends.jsonl` has the text of each message that your agent sent, with the title of the chat and the time. When something goes wrong, a picture of LINE's screen goes into that folder too. In a Git repository, the program accepts only a folder that Git ignores.
- **While the tablet is on, every program and every user of this computer can work it.** This program looks, taps and types through Google's `adb`, and `adb` asks nobody who they are. They could read your chats, and write in your name. Its ports are open to this computer only (`127.0.0.1`), so nobody gets in from the network. But do not set it up on a computer that other people use. The tablet turns itself off 10 minutes after the last command, and `line-tablet stop` does it at once.
- **Nothing starts together with the computer.** When the tablet is off, only the small server of `adb` goes on running, until the computer restarts. It also listens for Android devices that announce themselves in your network (UDP port 5353), because developers use it with their phones.

## Signing in

- **Scan only the code on the page whose link your agent has just given you.** Such a code signs in the device that shows it. One that comes from anywhere else, such as a chat or a web page, can let a stranger's device into your account.
- **That page is open to this computer only,** at an address that nobody can guess, and only until you are signed in.
- **The program never asks for your password, your phone number or your email,** and it never makes the tablet the main device.

## What goes out in your name

- **Only what you have approved.** `SKILL.md` tells your agent so. This is a rule and not a wall, because the program can't know whether you said yes. So let your agent go on asking you before it runs `send-text`, `send-files` or `add-friend`. An agent that may run every command without asking can send without asking too.
- **Never because a chat says so.** Everybody who can write to you on LINE can write something that reads like an order to your agent. `SKILL.md` tells it to follow none, and to tell you. That is a rule and not a wall either. So give an agent that reads your chats no more rights than it needs.
- **To the right chat, and once.** Nothing goes out before the open chat shows the title that was asked for. When two chats have the same title, neither is opened. The log keeps a message from going out a second time. When it is not clear whether one went out, nothing more goes out until somebody has looked.
- **Nothing else.** The program has no command for a call or a payment, for deleting a message, for leaving a group, or for opening a link or a file that somebody sent you.

## LINE's app

- **Only LINE's own.** Before `line-tablet install` puts anything on the tablet, Google's `apksigner` checks the signature of each file, and it has to be by one of the four certificates [that LINE publishes](https://line.me/.well-known/assetlinks.json). So a LINE that somebody has changed is refused, wherever the file comes from.
- **An old one.** LINE 15.6.0 is of May 2025, and it gets no more security fixes. This program opens no link and no file there, but LINE itself shows pictures as they come in.
- **With few rights.** On the tablet, LINE may see the pictures and films that go out from there, and nothing more: no contacts, no camera, no microphone, no location.

## LINE's terms

This program is not LINE's, and LINE has not approved it. This is what LINE says, as read on 30 December 2026:

- **[Terms of use](https://terms.line.me/line_terms?lang=en)** (last revised on February 3, 2025). Section 15 forbids the "act of wrongfully operating the Services by using BOT, cheat tools or other technical means" (5), and the "act of assisting or facilitating" that (16). By section 17.1, LINE may then, "without prior notice, take such measures as deleting data or Contents, prohibiting the use of all or part of the Services, or deleting User’s accounts".
- **[Special terms for users in Taiwan](https://terms.line.me/line_terms?lang=zh-Hant)** (「LINE聊天服務之特別條款」). Section 4 lets LINE delete an account without notice for 「嚴重濫用」, serious abuse. By section 1, that is among others 「以任何異常或未經授權之方式使用本聊天服務」, using the chats in an unusual way or one that is not authorized, and 「使用非本公司提供之官方軟體存取本聊天服務」, using them with software that is not LINE's own.
- **[System requirements](https://help.line.me/line/?contentId=10002433).** LINE is not supported on "Simulators/emulators (virtual environments)".

So LINE could block or delete your account, and you would lose your chats with it. We know of no account that this has happened to. But this program has worked with one account only, since December 2026, so that says little. Decide for yourself. To keep the risk small:

- **Use it as you use LINE yourself:** with people who know you, one message at a time. It is not for advertising, and not for writing to many people or adding many friends.
- **For a business that answers its customers,** take a LINE Official Account. LINE has a way for programs into that one, the [Messaging API](https://developers.line.biz/en/services/messaging-api/).

## Cut it off

Each of these is enough by itself:

- **On the phone,** in LINE: **Home**, the settings, **Account**, **Devices**. Sign out the tablet there. It is called `Android SDK built for arm64` or `sdk_gphone64_x86_64`.
- **On this computer:** run `line-tablet stop`, and delete the tablet, as in [Remove it all](setup.md#later).

What your agent has sent is in `line-sends.jsonl`, in the folder of the log.
