import * as vscode from 'vscode';

// Minimal slice of the built-in git extension's API (extensions/git/src/api/git.d.ts).
interface GitExtension {
  readonly enabled: boolean;
  getAPI(version: 1): GitAPI;
}

interface GitAPI {
  readonly state: 'uninitialized' | 'initialized';
  readonly onDidChangeState: vscode.Event<'uninitialized' | 'initialized'>;
  getRepository(uri: vscode.Uri): Repository | null;
}

interface Repository {
  readonly rootUri: vscode.Uri;
  readonly state: {
    readonly HEAD:
      | { readonly name?: string; readonly commit?: string; readonly upstream?: { readonly remote: string } }
      | undefined;
    readonly remotes: readonly { readonly name: string; readonly fetchUrl?: string; readonly pushUrl?: string }[];
  };
  diffWithHEAD(path: string): Promise<string>;
}

const INIT_TIMEOUT_MS = 5000;

export interface GitContext {
  branch: string;
  commit: string;
  shortCommit: string;
  root: vscode.Uri;
  /** The upstream's remote, else `origin`, else the first remote. */
  remoteUrl: string | undefined;
  /** Working tree vs HEAD for one file. */
  diff(uri: vscode.Uri): Promise<string>;
}

export async function getGitContext(uri: vscode.Uri): Promise<GitContext | undefined> {
  const extension = vscode.extensions.getExtension<GitExtension>('vscode.git');
  if (!extension) {
    return undefined;
  }
  const git = extension.isActive ? extension.exports : await extension.activate();
  if (!git.enabled) {
    return undefined;
  }
  const api = git.getAPI(1);
  if (api.state === 'uninitialized') {
    // Right after startup the git extension is still discovering repositories. If it never finishes
    // (git missing, broken install), give up so the copy still happens, just without git info.
    await new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        listener.dispose();
        resolve();
      };
      const timer = setTimeout(done, INIT_TIMEOUT_MS);
      const listener = api.onDidChangeState((state) => state === 'initialized' && done());
    });
  }
  const repository = api.getRepository(uri);
  const head = repository?.state.HEAD;
  if (!repository || !head) {
    return undefined;
  }

  const { remotes } = repository.state;
  const remote =
    remotes.find((r) => r.name === head.upstream?.remote) ?? remotes.find((r) => r.name === 'origin') ?? remotes[0];
  const commit = head.commit ?? '';
  return {
    branch: head.name ?? 'detached',
    commit,
    shortCommit: commit.slice(0, 7),
    root: repository.rootUri,
    remoteUrl: remote?.fetchUrl ?? remote?.pushUrl,
    diff: (file) => repository.diffWithHEAD(file.fsPath),
  };
}
