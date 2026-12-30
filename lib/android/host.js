import os from 'node:os';
import path from 'node:path';
import { LineError } from '../errors.js';

// The computer that the tablet runs on. Whatever differs between macOS, Linux and Windows is in this file, and it
// starts no program: what has to be run is given as [program, arguments], for device.js and setup.js.

// The Android on the tablet has to be made for the computer's own processor, or it would crawl. LINE's package holds
// code for ARM processors only, and of the Androids for Intel and AMD, Google's own ("google_apis") runs that too.
// Google's apps come with that one, so it needs more memory (`ram`, in MB): with 1536, LINE's first page left some
// 200 to 400 MB of it free, where the ARM tablet has 650 with LINE signed in.
const ARM = { tag: 'default', abi: 'arm64-v8a', cpu: 'arm64', ram: 1536 };
const X86 = { tag: 'google_apis', abi: 'x86_64', cpu: 'x86_64', ram: 2048 };

// The processor that each system needs, in Node's words. For another one Google has no emulator, or, as for a Mac with an
// Intel processor, nobody has tried it.
const PROCESSORS = { darwin: 'arm64', linux: 'x64', win32: 'x64' };

const unzip = (archive, dir) => ['/usr/bin/unzip', ['-j', '-o', '-qq', archive, '*.apk', '-d', dir]];
const kill = (pid) => ['/bin/sh', ['-c', `kill -9 ${pid}`]]; // a small Linux has no program for it, but its shell can

// sdk      where Android Studio puts Google's tools
// exe      what the name of a program ends with
// java     a folder with Java that is not on the PATH
// gpu      who draws the tablet's screen, in the emulator's words
// nameOf   prints the path of the program that runs as this pid, or on Windows a line that begins with its name
// end      ends a process at once
// unpack   puts the packages from an archive into a folder
const HOSTS = {
  darwin: ({ home }) => ({
    ...ARM,
    name: 'macOS',
    sdk: path.join(home, 'Library/Android/sdk'),
    exe: '',
    java: '/opt/homebrew/opt/openjdk/libexec/openjdk.jdk/Contents/Home/bin',
    gpu: 'host',
    nameOf: (pid) => ['/bin/ps', ['-o', 'comm=', '-p', pid]],
    end: kill,
    unpack: unzip,
  }),
  linux: ({ home }) => ({
    ...X86,
    name: 'Linux',
    sdk: path.join(home, 'Android/Sdk'),
    exe: '',
    gpu: 'auto',
    nameOf: (pid) => ['/bin/readlink', [`/proc/${pid}/exe`]], // `ps` cuts a name off after 15 characters there
    end: kill,
    unpack: unzip,
  }),
  win32: ({ env }) => {
    const system = (name) => path.join(env.SystemRoot, 'System32', name);
    return {
      ...X86,
      name: 'Windows',
      sdk: path.join(env.LOCALAPPDATA, 'Android/Sdk'),
      exe: '.exe',
      gpu: 'auto',
      nameOf: (pid) => [system('tasklist.exe'), ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH']],
      end: (pid) => [system('taskkill.exe'), ['/PID', pid, '/T', '/F']],
      unpack: (archive, dir) => [system('tar.exe'), ['-xf', archive, '-C', dir, '--include=*.apk']],
    };
  },
};

export function hostOf({ platform = process.platform, arch = process.arch, env = process.env, home = os.homedir() } = {}) {
  if (arch !== PROCESSORS[platform]) throw new LineError('UNSUPPORTED_PLATFORM', `no virtual tablet runs on ${platform} with ${arch}`);
  const host = HOSTS[platform]({ env, home });
  return {
    ...host,
    sdk: env.ANDROID_HOME || host.sdk,
    // Where Google's tools keep the virtual tablets.
    avdHome: env.ANDROID_AVD_HOME || path.join(home, '.android/avd'),
    // The Android on the tablet: its folder in the SDK, and with ";" for "/" its name for Google's tools.
    image: `system-images/android-34/${host.tag}/${host.abi}`,
  };
}
