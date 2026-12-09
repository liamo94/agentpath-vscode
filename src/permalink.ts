import { LineRange } from './format';

/** Turns a git remote (https, ssh:// or scp-style) into the repository's web URL. */
export function webUrlFor(remote: string): string | undefined {
  const patterns = [
    // An http(s) port is part of the web address; an ssh port isn't.
    /^https?:\/\/(?:[^@/]+@)?([^/]+)\/(.+?)(?:\.git)?\/?$/,
    /^ssh:\/\/(?:[^@/]+@)?([^/:]+)(?::\d+)?\/(.+?)(?:\.git)?\/?$/,
    // user@host:owner/repo. The host must be longer than one character so Windows paths (C:\repo) don't match.
    /^(?:[^@/]+@)?([^:/\\]{2,}):(?!\/\/)([^\\]+?)(?:\.git)?\/?$/,
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(remote.trim());
    if (match) {
      const scheme = remote.trim().startsWith('http://') ? 'http' : 'https';
      return `${scheme}://${match[1]}/${match[2]}`;
    }
  }
  return undefined;
}

/** A link to the file at a specific commit, using the host's line-anchor style. Unknown hosts get GitHub's style. */
export function permalink(remote: string, commit: string, repoPath: string, range?: LineRange): string | undefined {
  const web = webUrlFor(remote);
  if (!web || !commit) {
    return undefined;
  }
  const host = new URL(web).hostname;
  const file = repoPath.split('/').map(encodeURIComponent).join('/');
  const multi = range && range.end !== range.start;

  if (host.includes('gitlab')) {
    return `${web}/-/blob/${commit}/${file}` + (range ? `#L${range.start}${multi ? `-${range.end}` : ''}` : '');
  }
  if (host.includes('bitbucket')) {
    return `${web}/src/${commit}/${file}` + (range ? `#lines-${range.start}${multi ? `:${range.end}` : ''}` : '');
  }
  return `${web}/blob/${commit}/${file}` + (range ? `#L${range.start}${multi ? `-L${range.end}` : ''}` : '');
}
