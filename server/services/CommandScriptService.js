import fs from 'fs/promises';
import { AppError } from '../http/AppError.js';
import { findStep, pathExists } from './PackageManifest.js';
import { resolvePackagePath } from './PathPolicy.js';

function commandForType(step, type) {
  return (step.commands || []).find(cmd => cmd && (cmd.type === type || cmd.id === type));
}

function commandScriptPath(tutorialDir, step, type) {
  const command = commandForType(step, type);
  if (!command?.script) return null;
  return resolvePackagePath(tutorialDir, command.script);
}

export class CommandScriptService {
  constructor({ packageService }) {
    this.packageService = packageService;
  }

  async getStepCommandScript(tutorialKey, stepId, commandIdOrType) {
    const { cfg, tutorialDir } = await this.packageService.loadTutorialConfig(tutorialKey);
    const step = findStep(cfg, stepId);
    const command = commandForType(step, commandIdOrType);
    if (!command) {
      throw new AppError('command_not_found', `command not found: ${commandIdOrType}`, { statusCode: 404 });
    }
    const scriptPath = commandScriptPath(tutorialDir, step, commandIdOrType);
    if (!scriptPath || !(await pathExists(scriptPath))) {
      throw new AppError('command_script_missing', `command script not found: ${commandIdOrType}`, { statusCode: 404 });
    }
    return {
      cfg,
      step,
      command,
      script: await fs.readFile(scriptPath, 'utf8'),
    };
  }
}
