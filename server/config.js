// The configuration the server runs with: the settings (see settings.js) plus the host
// password, which is generated on the very first run when nobody set one (see
// hostPassword.js). Importing this module therefore may write config/config.json once.
import { loadSettings } from './settings.js';
import { resolveHostPassword } from './hostPassword.js';

const settings = loadSettings();
const hostPassword = resolveHostPassword({ env: process.env, fileConfig: settings.fileConfig, configPath: settings.configPath });

if (hostPassword.generated) {
  console.log(`[config] A host password was generated and saved in ${settings.configPath} (field "hostPassword"). Open that file to read it.`);
} else if (hostPassword.weak) {
  console.warn('[config] The host password is short: use at least 12 characters, especially if Sofacrew is reachable from the internet.');
}

// fileConfig stays out of the exported object: it may hold the password.
const { fileConfig, ...publicSettings } = settings; // eslint-disable-line no-unused-vars

export const config = {
  ...publicSettings,
  hostPassword: hostPassword.password,
  hostPasswordSource: hostPassword.source,
  hostPasswordIsWeak: hostPassword.weak,
};
