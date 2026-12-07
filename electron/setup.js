'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { needsSecretReentry } = require('./migrate');

/**
 * First-run state and completion. A migrated profile skips setup entirely: its
 * name came over with the files. A fresh profile has to answer.
 */
function createSetup({ userData, profile, projects, now = Date.now, fsModule = fs } = {}) {
  const file = path.join(userData, 'setup.json');
  const marker = path.join(userData, 'migration.json');
  const readJson = (p) => { try { return JSON.parse(fsModule.readFileSync(p, 'utf8')); } catch { return null; } };
  const read = () => readJson(file);
  const migration = () => readJson(marker);

  const state = () => {
    const done = !!read();
    const mig = migration();
    return {
      needed: !done && !mig,
      done,
      migrated: !!mig,
      needsReentry: needsSecretReentry(mig),
      userName: profile.info().userName,
    };
  };

  const complete = ({ userName, projectPath } = {}) => {
    const current = state();
    if (current.migrated) return { ...current, error: 'migrated data skips setup' };
    let project = null;
    try {
      if (userName != null) profile.setUserName(userName);
      if (projectPath) project = projects.add(projectPath);
      const record = {
        at: new Date(now()).toISOString(),
        userName: profile.info().userName,
        projectPath: project ? project.path : null,
      };
      fsModule.mkdirSync(userData, { recursive: true });
      fsModule.writeFileSync(file, `${JSON.stringify(record, null, 2)}\n`);
    } catch (e) {
      return { ...state(), error: e && e.message ? e.message : String(e) };
    }
    return state();
  };

  return { state, complete };
}

module.exports = { createSetup };
