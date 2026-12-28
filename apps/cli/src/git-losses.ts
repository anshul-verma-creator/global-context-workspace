import path from 'node:path';
import { statementsOf } from './shell-words.js';
import type { Word } from './shell-words.js';

/** What a git command throws away or puts aside without asking: changes that are not committed. */
export interface Loss {
  /** As it was written. */
  command: string;
  /** Where it runs. */
  cwd: string;
  /** Of these files, as git understands them. Empty means the whole checkout. */
  paths: string[];
  /** Changes in files git knows. */
  tracked: boolean;
  /** New files. */
  untracked: boolean;
}

/** Cheap, for a hook that runs before every terminal command: most of them need no more. */
export const MAY_LOSE_WORK = /\bgit\b[\s\S]*\b(stash|checkout|restore|reset|clean|switch)\b/i;

const LONGEST_COMMAND = 80;
/** What may stand before a program. */
const PREFIX = /^(\w+=.*|sudo|command|exec|env|time|nohup|if|then|else|elif|while|until|do|!)$/;
const CHANGE_FOLDER = /^(cd|chdir|pushd|sl|set-location|push-location)$/i;
const GIT = /(^|[\\/])git(\.exe)?$/i;
const GIT_OPTIONS_WITH_VALUE = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--config-env', '--exec-path']);

interface Options {
  /** Letters and long names, without dashes. */
  names: Set<string>;
  /** Everything else, before and after `--`. */
  before: Word[];
  after?: Word[];
}

function optionsOf(args: Word[], withValue: string[]): Options {
  const options: Options = { names: new Set(), before: [] };
  for (let i = 0; i < args.length; i++) {
    const word = args[i];
    if (word === undefined) break;
    const { text } = word;
    if (text === '--') {
      options.after = args.slice(i + 1);
      break;
    }
    if (text.startsWith('--')) {
      const [name = '', value] = text.slice(2).split('=', 2);
      options.names.add(name);
      if (value === undefined && withValue.includes(name)) i++;
    } else if (/^-./.test(text)) {
      const letters = text.slice(1).split(/(?=.)/);
      const last = letters.findIndex((letter) => withValue.includes(letter));
      for (const letter of last === -1 ? letters : letters.slice(0, last + 1)) options.names.add(letter);
      if (last === letters.length - 1) i++;
    } else options.before.push(word);
  }
  return options;
}

type Lost = Omit<Loss, 'command' | 'cwd'>;

const EVERYTHING: Lost = { paths: [], tracked: true, untracked: false };

/** The whole checkout when a name is not known beforehand. */
function lostIn(files: Word[], names: Set<string>): Lost {
  const isKnown = files.every((file) => file.isPlain) && !names.has('pathspec-from-file');
  return { ...EVERYTHING, paths: isKnown ? files.map((file) => file.text) : [] };
}

function lostBy(command: string, args: Word[]): Lost | undefined {
  const has = (names: Set<string>, ...any: string[]): boolean => any.some((name) => names.has(name));
  switch (command) {
    case 'stash': {
      const verb = args[0]?.text ?? 'push';
      const isShort = verb.startsWith('-');
      if (!isShort && verb !== 'push' && verb !== 'save') return undefined;
      const { names, before, after = [] } = optionsOf(isShort ? args : args.slice(1), ['m', 'message', 'pathspec-from-file']);
      // What follows `save` is a message.
      const lost = lostIn(verb === 'save' ? [] : [...before, ...after], names);
      return { ...lost, untracked: has(names, 'u', 'include-untracked', 'a', 'all') };
    }
    case 'checkout': {
      const { names, before, after } = optionsOf(args, ['b', 'B', 'orphan', 'conflict', 'pathspec-from-file']);
      if (after !== undefined && after.length > 0) return lostIn(after, names);
      if (has(names, 'f', 'force', 'pathspec-from-file')) return EVERYTHING;
      if (has(names, 'b', 'B', 'orphan')) return undefined;
      // The name of a branch or of files. Git keeps changes when it goes to a branch, and no file is called like one.
      const files = before.filter((word) => word.isPlain);
      return files.length === 0 ? undefined : lostIn(files, names);
    }
    case 'restore': {
      const { names, before, after = [] } = optionsOf(args, ['s', 'source', 'conflict', 'pathspec-from-file']);
      // Only takes files out of the next commit.
      if (has(names, 'S', 'staged') && !has(names, 'W', 'worktree')) return undefined;
      return lostIn([...before, ...after], names);
    }
    case 'reset':
      return has(optionsOf(args, ['pathspec-from-file']).names, 'hard', 'merge') ? EVERYTHING : undefined;
    case 'switch':
      return has(optionsOf(args, ['c', 'C', 'create', 'force-create', 'orphan', 'conflict']).names, 'f', 'force', 'discard-changes') ? EVERYTHING : undefined;
    case 'clean': {
      const { names, before, after = [] } = optionsOf(args, ['e', 'exclude']);
      if (!has(names, 'f', 'force') || has(names, 'n', 'dry-run')) return undefined;
      const files = [...before, ...after];
      // Unlike the others it stays in its folder.
      const { paths } = lostIn(files, names);
      return { paths: files.length === 0 ? ['.'] : paths, tracked: false, untracked: true };
    }
    default:
      return undefined;
  }
}

/** Git Bash writes `/c/folder` for `C:\folder`. */
function goTo(from: string, folder: string): string {
  return path.resolve(from, process.platform === 'win32' ? folder.replace(/^\/([a-z])(?=\/|$)/i, '$1:/') : folder);
}

/** What the git commands in a command line would throw away, in their order. */
export function lossesOf(commandLine: string, cwd: string): Loss[] {
  let folder = cwd;
  return statementsOf(commandLine).flatMap((statement) => {
    const start = statement.findIndex((word) => !PREFIX.test(word.text));
    const [program, ...args] = start === -1 ? [] : statement.slice(start);
    if (program === undefined) return [];
    if (CHANGE_FOLDER.test(program.text)) {
      const target = args.find((word) => !word.text.startsWith('-'));
      if (target?.isPlain === true && !target.text.startsWith('~')) folder = goTo(folder, target.text);
      return [];
    }
    if (!GIT.test(program.text)) return [];

    let here = folder;
    let i = 0;
    for (let option = args[i]; option?.text.startsWith('-') === true; option = args[i]) {
      if (option.text === '-C' && args[i + 1]?.isPlain === true) here = goTo(here, args[i + 1]?.text ?? '');
      i += GIT_OPTIONS_WITH_VALUE.has(option.text) ? 2 : 1;
    }
    const lost = lostBy(args[i]?.text ?? '', args.slice(i + 1));
    if (lost === undefined) return [];
    const written = ['git', ...args.map((word) => word.text)].join(' ');
    return [{ command: written.length > LONGEST_COMMAND ? `${written.slice(0, LONGEST_COMMAND)}…` : written, cwd: here, ...lost }];
  });
}
