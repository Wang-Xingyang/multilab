/**
 * Player-host platform facts. The lab machine is separate: Linux this-computer
 * when the player itself is Linux; otherwise the student connects a lab over SSH.
 */

export function localLabSupported(platform = process.platform) {
  return platform === 'linux';
}

export function describePlayer(platform = process.platform) {
  return {
    platform,
    local_lab_supported: localLabSupported(platform),
  };
}
