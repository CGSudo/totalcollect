import { pathKey } from '../../src/core/planner.js';
import { isAbsolute, nativePath } from './paths.js';

export function premiereHost(api) {
  async function savedProject() {
    const project = await api.Project.getActiveProject();
    if (!isAbsolute(project?.path) || !/\.prproj$/i.test(project.path)) {
      throw new Error('Open a saved standalone Premiere project. Save an untitled project before packaging.');
    }
    return project;
  }
  async function activePath() {
    return (await savedProject()).path;
  }
  async function saveActive(stat) {
    const project = await savedProject();
    const path = project.path;
    try {
      if (await project.save() !== true) throw new Error('Premiere did not save the project.');
    } catch (error) {
      throw new Error('Could not save the active Premiere project: ' + error.message);
    }

    const deadline = Date.now() + 5000;
    const unsettled = () => new Error('The saved Premiere project did not settle on disk within 5 seconds: ' + path);
    async function poll() {
      let last;
      let stableSince;
      while (Date.now() < deadline) {
        const info = await stat(path).catch(() => null);
        const now = Date.now();
        if (now >= deadline) break;
        if (info?.isFile() && info.size > 0 && Number.isFinite(info.mtimeMs)) {
          const next = info.size + ':' + info.mtimeMs;
          if (next !== last) stableSince = now;
          else if (now - stableSince >= 300) return path;
          last = next;
        } else {
          last = undefined;
        }
        await new Promise((done) => setTimeout(done, Math.min(75, Math.max(0, deadline - Date.now()))));
      }
      throw unsettled();
    }
    let timer;
    const expiration = new Promise((_, reject) => {
      timer = setTimeout(() => reject(unsettled()), 5000);
    });
    try {
      return await Promise.race([poll(), expiration]);
    } finally {
      clearTimeout(timer);
    }
  }
  // Frame size and length by sequence id, for the sequence list. Missing values are left out.
  async function sequenceDetails() {
    const project = await api.Project.getActiveProject();
    const details = {};
    const active = await project?.getActiveSequence?.().catch(() => null);
    for (const sequence of await project?.getSequences?.() ?? []) {
      const size = await sequence.getFrameSize?.().catch(() => null);
      const end = await sequence.getEndTime?.().catch(() => null);
      details[String(sequence.guid).toLowerCase()] = { width: size?.width, height: size?.height, seconds: end?.seconds,
        active: Boolean(active) && String(active.guid) === String(sequence.guid) };
    }
    return details;
  }
  async function requireActive(expected) {
    const project = await api.Project.getActiveProject();
    if (!project?.path || pathKey(project.path) !== pathKey(expected)) {
      throw new Error('Activate this Premiere project before continuing: ' + expected);
    }
    return project;
  }
  async function open(target) {
    const options = api.OpenProjectOptions ? new api.OpenProjectOptions() : undefined;
    options?.setShowLocateFileDialog(false);
    const project = await api.Project.open(nativePath(target), options);
    if (!project?.path || pathKey(project.path) !== pathKey(target)) {
      throw new Error('Premiere could not open the collected project: ' + target);
    }
  }
  return { activePath, saveActive, sequenceDetails, requireActive, open };
}
