import { runTests } from '@vscode/test-electron';
import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';

/**
 * Runs the integration suite in a real VS Code, in a throwaway workspace with a `pockagent`
 * command naming a socket the suite answers on, as pockagent's app would. The suite records the
 * pockagent:// links it would open rather than opening them. Set VSCODE_EXECUTABLE to use an
 * installed VS Code rather than downloading one, or VSCODE_VERSION to download that version
 * (such as 1.90.0, the oldest the extension supports) rather than the latest stable.
 */
async function main(): Promise<void> {
  // Short: a Unix socket's path can't be much over 100 characters on macOS.
  const tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ap-')));
  const workspace = path.join(tmp, 'workspace');
  const socket = path.join(tmp, 'p.sock');
  const command = path.join(tmp, 'pockagent');

  const files: Record<string, string> = {
    'src/auth/session.ts': [
      'export interface Session {',
      '  expiresAt: number;',
      '}',
      '',
      'export function isExpired(session: Session): boolean {',
      '  return session.expiresAt < Date.now();',
      '}',
      '',
    ].join('\n'),
    'docs/release notes.md': '# Release notes\n\nFirst.\n',
    'R&D/a+b.ts': 'export const a = 1;\nexport const b = 2;\nexport const c = 3;\n',
    'README.md': '# Fixture\n',
    '.vscode/settings.json': JSON.stringify({
      'agentPath.pockagent.show': 'always',
      'agentPath.pockagent.command': command,
    }),
  };
  for (const [name, content] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(workspace, name)), { recursive: true });
    await fs.writeFile(path.join(workspace, name), content);
  }
  await fs.writeFile(command, `#!/bin/sh\nPOCKAGENT_SOCKET='${socket}' exec false\n`, { mode: 0o755 });

  const root = path.resolve(__dirname, '../../..');
  try {
    await runTests({
      vscodeExecutablePath: process.env.VSCODE_EXECUTABLE,
      version: process.env.VSCODE_VERSION || undefined,
      extensionDevelopmentPath: root,
      extensionTestsPath: path.join(__dirname, 'suite'),
      launchArgs: [
        workspace,
        '--disable-extensions',
        '--disable-workspace-trust',
        '--skip-welcome',
        '--skip-release-notes',
        `--user-data-dir=${path.join(tmp, 'user')}`,
      ],
      extensionTestsEnv: {
        AGENTPATH_TEST_SOCKET: socket,
        AGENTPATH_TEST_SCREENSHOT: process.env.AGENTPATH_TEST_SCREENSHOT ?? '',
      },
    });
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
