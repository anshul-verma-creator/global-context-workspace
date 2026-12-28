/** One word of a command. The shell replaces a part of it when it is not plain, so nobody knows it beforehand. */
export interface Word {
  text: string;
  isPlain: boolean;
}

/** What a script passes to a program as text, such as a commit message, is not run. */
const HERE_DOCUMENT = /(<<-?\s*(['"]?)(\w+)\2[^\n]*\n)[\s\S]*?\n[ \t]*\3(?![\w-])/g;
const SPACE = /\s/;
/** Before anything else a backslash is a part of a Windows path. */
const ESCAPED = /[\s"'`$&|;()<>\\#]/;

/**
 * The simple commands of a command line in their order, for sh and PowerShell. It is made for finding a known program
 * and its arguments, not for running anything: what it does not know ends up as a word.
 */
export function statementsOf(commandLine: string): Word[][] {
  const text = commandLine.replace(HERE_DOCUMENT, '$1');
  const statements: Word[][] = [];
  let at = 0;

  /** Up to the end, or the bracket that closes `$(`. */
  function read(isNested: boolean): void {
    let words: Word[] = [];
    let word: Word | undefined;
    let isFileName = false;

    const add = (part: string): void => {
      word = { text: (word?.text ?? '') + part, isPlain: word?.isPlain ?? true };
    };
    const replaced = (): void => {
      word = { text: word?.text ?? '', isPlain: false };
    };
    const endWord = (): void => {
      if (word !== undefined && !isFileName) words.push(word);
      if (word !== undefined) isFileName = false;
      word = undefined;
    };
    const endStatement = (): void => {
      endWord();
      isFileName = false;
      if (words.length > 0) statements.push(words);
      words = [];
    };
    /** `$name`, `${name}` or `$(command)`. */
    const variable = (): void => {
      replaced();
      if (text[at] !== '(') return;
      at++;
      read(true);
    };
    const quoted = (): void => {
      add('');
      for (; at < text.length && text[at] !== '"'; at++) {
        const next = text[at + 1] ?? '';
        if (text[at] === '\\' && /["\\$`]/.test(next)) add(text[++at] ?? '');
        else if (text[at] === '`') replaced();
        else if (text[at] === '$') {
          at++;
          variable();
          at--;
        } else add(text[at] ?? '');
      }
      at++;
    };

    while (at < text.length) {
      const char = text[at++] ?? '';
      const next = text[at] ?? '';
      if (char === "'") {
        const end = text.indexOf("'", at);
        add(text.slice(at, end === -1 ? undefined : end));
        at = end === -1 ? text.length : end + 1;
      } else if (char === '"') quoted();
      else if (char === '$') variable();
      else if ((char === '\\' || char === '`') && /[\r\n]/.test(next)) at += next === '\r' ? 2 : 1;
      else if (char === '\\' && ESCAPED.test(next)) add(text[at++] ?? '');
      else if (char === '`') replaced();
      else if (char === ')' && isNested) break;
      else if (/[\n;|&()]/.test(char) || (/[{}]/.test(char) && word === undefined)) endStatement();
      else if (/[<>]/.test(char)) {
        // The number before it is one of a stream, and the word after it a file.
        if (/^[\d*]$/.test(word?.text ?? '')) word = undefined;
        endWord();
        while (/[<>&]/.test(text[at] ?? '')) at++;
        isFileName = true;
      } else if (char === '#' && word === undefined) {
        while (at < text.length && text[at] !== '\n') at++;
      } else if (SPACE.test(char)) endWord();
      else add(char);
    }
    endStatement();
  }

  read(false);
  return statements;
}
