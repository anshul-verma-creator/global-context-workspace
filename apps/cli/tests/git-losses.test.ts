import { describe, expect, it } from 'vitest';
import path from 'node:path';
import { MAY_LOSE_WORK, lossesOf } from '../src/git-losses.js';

const CWD = path.resolve('/project');
/** Per loss: its files, or `*` for all, then whether new files are lost instead of or besides changed ones. */
function lost(command: string): string[] {
  const losses = lossesOf(command, CWD);
  if (losses.length > 0) expect(command).toMatch(MAY_LOSE_WORK);
  return losses.map(({ cwd, paths, tracked, untracked }) => {
    const folder = path.relative(CWD, cwd).replace(/\\/g, '/');
    return `${folder === '' ? '' : `${folder}: `}${paths.length === 0 ? '*' : paths.join(' ')}${untracked ? (tracked ? ' +new' : ' new') : ''}`;
  });
}

describe('lossesOf', () => {
  it.each([
    ['git stash', ['*']],
    ['git stash -u', ['* +new']],
    ['git stash push --include-untracked -m "half done"', ['* +new']],
    ['git stash push -m "a b" -- src/a.ts "src/b c.ts"', ['src/a.ts src/b c.ts']],
    ['git stash -um wip', ['* +new']],
    ['git stash save work in progress', ['*']],
    ['git stash push $FILES', ['*']],
    ['git checkout .', ['.']],
    ['git checkout -- .', ['.']],
    ['git checkout HEAD~1 -- src/a.ts', ['src/a.ts']],
    ['git checkout -f main', ['*']],
    ['git checkout -- "$FILE"', ['*']],
    ['git restore .', ['.']],
    ['git restore --source=HEAD~1 src', ['src']],
    ['git restore -s HEAD -SW a.ts', ['a.ts']],
    ['git reset --hard', ['*']],
    ['git reset --hard origin/main', ['*']],
    ['git switch --discard-changes main', ['*']],
    ['git clean -fd', ['. new']],
    ['git clean -f -x src', ['src new']],
  ])('%s', (command, expected) => {
    expect(lost(command)).toEqual(expected);
  });

  it.each([
    'git stash list',
    'git stash pop',
    'git stash show -p stash@{0}',
    'git checkout -b feature/new origin/main',
    'git checkout $BRANCH',
    'git restore --staged .',
    'git reset',
    'git reset --soft HEAD~1',
    'git switch main',
    'git switch -c feature',
    'git clean -nfd',
    'git status',
    'git commit -m "git stash and git reset --hard are refused"',
    "echo 'git reset --hard'",
    '# git stash',
    'git log --grep stash',
    'grep -rn "git checkout ." src',
    'git commit -m "$(cat <<\'EOF\'\nfix: no more\n\ngit stash\nEOF\n)"',
    "cat > notes.md <<'EOF'\ngit reset --hard\nEOF",
  ])('nothing by %s', (command) => {
    expect(lost(command)).toEqual([]);
  });

  it.each([
    ['cd src && git checkout .', ['src: .']],
    ['cd "my folder"; git stash', ['my folder: *']],
    ['git -C lib -c core.x=1 stash', ['lib: *']],
    ['npm test || git reset --hard', ['*']],
    ['git add a.ts && git stash && npm test && git stash pop', ['*']],
    ['git stash 2>&1 | tail -1', ['*']],
    ['git stash push 2>/dev/null', ['*']],
    ['git stash > /dev/null; echo done', ['*']],
    ['FORCE=1 git reset --hard', ['*']],
    ['if true; then git stash; fi', ['*']],
    ['if ($?) { git stash }', ['*']],
    ['& "C:\\Program Files\\Git\\bin\\git.exe" stash', ['*']],
    ['git checkout src\\a.ts', ['src\\a.ts']],
    ['git stash push `\n  -- a.ts', ['a.ts']],
    ['git reset \\\n  --hard', ['*']],
    ['echo "$(git stash)"', ['*']],
    ['git checkout $(git merge-base main HEAD) -- a.ts', ['a.ts']],
    ['git reset --hard && git clean -fd', ['*', '. new']],
  ])('finds it in %s', (command, expected) => {
    expect(lost(command)).toEqual(expected);
  });

  it('names a branch that may be a file, which only git can tell', () => {
    expect(lost('git checkout main')).toEqual(['main']);
  });

  it('shows what was written, not all of it', () => {
    expect(lossesOf('cd x && git checkout -- a.ts', CWD)[0]?.command).toBe('git checkout -- a.ts');
    expect(lossesOf(`git checkout -- ${'a'.repeat(200)}`, CWD)[0]?.command).toHaveLength(81);
  });
});
