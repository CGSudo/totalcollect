// Run log: timestamped entries for one Analyse/Collect/Resume run, rendered as readable text.
const levels = { debug: 'DEBUG', info: 'INFO ', warn: 'WARN ', error: 'ERROR' };

export function createRunLog(now = () => new Date()) {
  const entries = [];
  const started = now();
  return {
    entries,
    started,
    add(level, phase, message, data) {
      entries.push({ time: now().toISOString(), level, phase: phase || '', message: String(message ?? ''),
        ...(data === undefined ? {} : { data }) });
    },
    text() {
      return entries.map(({ time, level, phase, message, data }) => time + '  ' + (levels[level] ?? level) + '  '
        + (phase ? '[' + phase + '] ' : '') + message + (data === undefined ? '' : '  ' + JSON.stringify(data)))
        .join('\n') + '\n';
    },
    // File-name-safe stamp, e.g. 2026-12-07_12-40-52-123.
    stamp: () => started.toISOString().slice(0, 23).replace('T', '_').replace(/[:.]/g, '-'),
  };
}

export const readmeName = 'READ ME - TotalCollect.txt';

export function packageReadme({ source, projectFile, started, plan, copies, fonts = [], failures, verification, aeRelink }) {
  const statuses = new Map(copies.map(({ dest, status }) => [dest, status]));
  const included = (status) => ['copied', 'skipped', 'in-place'].includes(status);
  const byStatus = (status) => copies.filter((entry) => entry.status === status).length;
  const lines = [
    'TotalCollect package', '',
    'Project: ' + source.split(/[\\/]/).at(-1).replace(/\.prproj$/i, ''),
    'Date: ' + new Date(started).toISOString(),
    'Files: ' + byStatus('copied') + ' copied, ' + byStatus('skipped') + ' reused, '
      + byStatus('in-place') + ' already in place, ' + byStatus('failed') + ' copy failures.',
  ];
  function list(heading, items) {
    lines.push('', heading, ...(items.length ? [...new Set(items)].map((item) => '- ' + item) : ['- None']));
  }
  lines.push('', 'Folders',
    '- Project folders contain media organized by the selected layout. HTML pointers identify shared copies.',
    '- (Footage) folders hold After Effects dependencies. Fonts, LUTs, graphics and previews have dedicated folders when collected.',
    '- .totalcollect contains packaging metadata. TotalCollect-report contains the run details.');
  list('After Effects projects', plan.copies.filter(({ dest, isFolder }) => !isFolder && /\.aepx?$/i.test(dest))
    .map(({ dest }) => {
      const status = statuses.get(dest);
      const reason = verification?.problems.some(({ project }) =>
        project.replaceAll('\\', '/').endsWith('/' + dest));
      return dest + ' — ' + (!included(status) ? status ?? 'pending'
        : /\.aepx$/i.test(dest) || !aeRelink ? 'included, not relinked'
          : reason ? 'included, verification failed'
            : verification ? 'included, links verified' : 'included, verification pending');
    }));
  list('Fonts copied', (plan.copyGroups?.fonts ?? []).filter((dest) => included(statuses.get(dest))));
  lines.push('Install or share font files only as permitted by their licenses.');
  list('Adobe Fonts to activate', fonts.filter(({ status }) => status?.startsWith('Activate via Adobe Fonts'))
    .map(({ postScriptName, family, name }) => postScriptName ?? family ?? name).filter(Boolean));
  list('Missing, offline or affected items', [
    ...plan.warnings.filter((warning) => /^(?:missing|offline|unavailable|not needed|unscanned After Effects)/i.test(warning)),
    ...failures.map(({ path, error }) => path + ' — ' + error),
  ]);
  lines.push('', 'How to open',
    '- Open ' + projectFile + ' in Premiere Pro.',
    '- In Premiere Pro, use Edit Original on a Dynamic Link comp to open its project in After Effects.', '');
  return lines.join('\r\n');
}
