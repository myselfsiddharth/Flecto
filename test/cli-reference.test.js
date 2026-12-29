import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const indexPath = fileURLToPath(new URL('../index.js', import.meta.url));
const referencePath = new URL('../docs/cli-reference.md', import.meta.url);
const commands = [
  'watch', 'history', 'report', 'ci', 'explain', 'plan', 'compare', 'init',
  'mcp', 'lsp', 'doctor', 'policies list', 'policies test', 'policies add',
];

function documentedFlags(reference, command) {
  const section = reference.split(/(?=^## )/m).find((part) => {
    const heading = part.match(/^## `flecto ([^`]+)`/m)?.[1];
    return heading === command || heading?.startsWith(`${command} `);
  });
  assert.ok(section, `Missing CLI reference section for ${command}`);

  const flags = new Set();
  for (const line of section.split(/\r?\n/)) {
    const cell = line.match(/^\s*\|\s*([^|]+)\|/)?.[1];
    if (cell) {
      for (const code of cell.match(/`[^`]+`/g) ?? []) {
        for (const flag of code.match(/--[a-z][a-z0-9-]*/g) ?? []) flags.add(flag);
      }
    }
  }
  return flags;
}

test('every CLI help flag has a row in its reference section', () => {
  const reference = readFileSync(referencePath, 'utf8');
  const missing = [];
  for (const command of commands) {
    const result = spawnSync(process.execPath, [indexPath, ...command.split(' '), '--help'], {
      encoding: 'utf8',
      env: { ...process.env, NO_COLOR: '1' },
    });
    assert.equal(result.status, 0, `Failed to get help for ${command}: ${result.stderr}`);
    const options = result.stdout.split('Options:')[1];
    assert.ok(options, `No Options section for ${command}`);
    const documented = documentedFlags(reference, command);
    for (const line of options.split(/\r?\n/)) {
      const flag = line.match(/^  (?:-\w,\s*)?(--[a-z][a-z0-9-]*)(?=\s|,|$)/)?.[1];
      if (flag && flag !== '--help' && !documented.has(flag)) missing.push(`${command}: ${flag}`);
    }
  }
  assert.deepEqual(missing, [], 'CLI flags missing from reference table rows');
});
